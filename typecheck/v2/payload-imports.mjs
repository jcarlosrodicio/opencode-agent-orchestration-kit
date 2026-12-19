/**
 * What the payload loads, read with the TypeScript parser that type-checks it.
 * OAK installs no npm dependencies, so a source under `opencode/` may load only
 * relative files, Node built-ins and what OpenCode 2 provides to the plugins it
 * runs. The payload loads modules with `import`, `export ... from` and `import()`
 * of a string literal, JSDoc types included, and JSX through the
 * `@opentui/solid` runtime OpenCode provides. It never uses `require`,
 * `process.getBuiltinModule` or `node:module`, so any of those is refused rather
 * than followed. It reads the source and is no sandbox: the code it reads is
 * reviewed.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const PROVIDED = new Set(["solid-js"]);
const TYPES_ONLY = new Set(["@opencode/plugin", "@opencode/plugin/tui"]);
const JSX_SOURCE = "@opentui/solid";
const PRAGMA = `/** @jsxImportSource ${JSX_SOURCE} */`;
const LOADERS = new Set(["require", "getBuiltinModule"]);

/** `[{ name, typeOnly }]` for one source file. Throws on a load it cannot read. */
export function moduleLoads(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const loads = [];
  let jsx = false;
  const add = (node, typeOnly) => {
    if (!node || !ts.isStringLiteralLike(node)) throw new Error(`${fileName} loads a module whose name is not a string literal, so the check cannot read it`);
    loads.push({ name: node.text, typeOnly });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, Boolean(node.importClause?.isTypeOnly));
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier, node.isTypeOnly);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, node.isTypeOnly);
    else if (ts.isJSDocImportTag(node)) add(node.moduleSpecifier, true);
    else if (ts.isImportTypeNode(node)) add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, true);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], false);
    else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && LOADERS.has(node.text)) throw new Error(`${fileName} uses ${node.text}: the payload loads modules with import`);
    else if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) jsx = true;
    // The parser keeps JSDoc beside the node, outside its children.
    for (const doc of node.jsDoc ?? []) ts.forEachChild(doc, visit);
    ts.forEachChild(node, visit);
  };
  visit(source);
  // JSX loads `<source>/jsx-runtime`, and pragmas choose the source. Rather than
  // read pragmas, one form is accepted: the file opens with PRAGMA, and no other
  // `@jsx` appears in it.
  const pragmas = text.match(/@jsx/gi)?.length ?? 0;
  const canonical = text.startsWith(`${PRAGMA}\n`) || text.startsWith(`${PRAGMA}\r\n`);
  if (pragmas > (canonical ? 1 : 0) || (jsx && !canonical)) {
    throw new Error(`${fileName} must name its JSX runtime with one first line, ${PRAGMA}, and no other @jsx pragma`);
  }
  if (jsx) loads.push({ name: `${JSX_SOURCE}/jsx-runtime`, typeOnly: false });
  return loads;
}

/** Throws on the first load of something OpenCode does not provide. */
export function checkPayloadImports(root) {
  for (const relative of sourceFiles(root, "opencode")) {
    for (const { name, typeOnly } of moduleLoads(relative, fs.readFileSync(path.join(root, relative), "utf8"))) {
      if (name === "node:module" || name === "module") throw new Error(`${relative} imports ${name}, which can load a module by another name`);
      if (name.startsWith(".") || name.startsWith("node:") || PROVIDED.has(name) || name === `${JSX_SOURCE}/jsx-runtime`) continue;
      if (typeOnly && TYPES_ONLY.has(name)) continue;
      throw new Error(`${relative} imports ${name}, which OpenCode does not provide to OAK`);
    }
  }
}

function sourceFiles(root, relative) {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(root, child);
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [child] : [];
  });
}
