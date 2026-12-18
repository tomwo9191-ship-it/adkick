// Biblioteka scriptletów uBlock Origin (GPL-3.0) odczytana STATYCZNIE z plików źródłowych
// (vendor/ubo-resources/*.js) – parser składni (acorn), bez uruchamiania kodu uBO w Node.
// Wynik: Map nazwa/alias -> { name, code (źródła funkcji z zależnościami), fnName, world, requiresTrust }.
import fs from "node:fs";
import path from "node:path";
import * as acorn from "acorn";
import * as OVERRIDES from "./scriptlet-overrides.mjs";

const lit = (n) => {
  if (!n) return undefined;
  if (n.type === "Literal") return n.value;
  if (n.type === "TemplateLiteral" && n.expressions.length === 0) return n.quasis.map((q) => q.value.cooked).join("");
  if (n.type === "ArrayExpression") return n.elements.map((e) => (e && e.type === "Identifier" ? { ident: e.name } : lit(e)));
  if (n.type === "UnaryExpression" && n.operator === "!" && n.argument.type === "Literal") return !n.argument.value;
  return undefined;
};
const objProps = (o) => {
  const r = {};
  for (const p of o.properties || []) {
    if (p.type !== "Property") continue;
    const k = p.key.type === "Identifier" ? p.key.name : p.key.value;
    r[k] = p.value.type === "Identifier" ? { ident: p.value.name } : lit(p.value);
  }
  return r;
};

export function loadUboScriptlets(dir) {
  const funcs = new Map(); // nazwa funkcji -> kod źródłowy
  const regs = []; // { name, fnName, aliases, dependencies, world, requiresTrust }
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    let ast;
    try { ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module" }); } catch (e) { console.log("ubo-scriptlets: błąd składni", f, e.message); continue; }
    for (let node of ast.body) {
      if (node.type === "ExportNamedDeclaration" && node.declaration) node = node.declaration;
      if (node.type === "FunctionDeclaration" && node.id) funcs.set(node.id.name, src.slice(node.start, node.end));
      if (node.type !== "ExpressionStatement" || node.expression.type !== "CallExpression") continue;
      const c = node.expression, cal = c.callee;
      // registerScriptlet(fn, { name, ... })
      if (cal.type === "Identifier" && cal.name === "registerScriptlet" && c.arguments[0]?.type === "Identifier" && c.arguments[1]?.type === "ObjectExpression") {
        regs.push({ fnName: c.arguments[0].name, ...objProps(c.arguments[1]) });
      }
      // builtinScriptlets.push({ name, fn: ident, ... })
      if (cal.type === "MemberExpression" && cal.property.name === "push" && /^(builtinScriptlets|registeredScriptlets)$/.test(cal.object.name)) {
        for (const a of c.arguments) {
          if (a.type !== "ObjectExpression") continue;
          const p = objProps(a);
          if (p.fn && p.fn.ident) regs.push({ ...p, fnName: p.fn.ident });
        }
      }
    }
  }
  // własne wersje wybranych funkcji (powody w scriptlet-overrides.mjs)
  for (const [n, src] of Object.entries(OVERRIDES)) if (funcs.has(n)) funcs.set(n, src);
  const byToken = new Map(regs.filter((r) => typeof r.name === "string").map((r) => [r.name, r]));
  const byFn = new Map(regs.map((r) => [r.fnName, r]));
  const out = new Map();
  for (const r of regs) {
    if (typeof r.name !== "string" || r.name.endsWith(".fn") || !funcs.has(r.fnName)) continue;
    // zależności (rekurencyjnie) -> kod
    const seen = new Set(), code = [], parts = [];
    // zależność: nazwa ('safe-self.fn') albo bezpośrednio funkcja (safeSelf)
    const add = (tok) => {
      const fnName = tok && tok.ident ? tok.ident : byToken.get(tok)?.fnName;
      if (!fnName || seen.has(fnName)) return;
      seen.add(fnName);
      if (funcs.has(fnName)) { code.push(funcs.get(fnName)); parts.push([fnName, funcs.get(fnName)]); }
      for (const x of byFn.get(fnName)?.dependencies || []) add(x);
    };
    code.push(funcs.get(r.fnName));
    parts.push([r.fnName, funcs.get(r.fnName)]);
    seen.add(r.fnName);
    for (const x of r.dependencies || []) add(x);
    const entry = { name: r.name, fnName: r.fnName, code: code.join("\n"), parts, world: r.world === "ISOLATED" ? "ISOLATED" : "MAIN", requiresTrust: !!r.requiresTrust };
    const keys = [r.name, ...(Array.isArray(r.aliases) ? r.aliases : [])];
    for (const k of keys) { out.set(k, entry); out.set(k.replace(/\.js$/, ""), entry); }
  }
  return out;
}
