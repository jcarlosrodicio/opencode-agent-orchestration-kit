import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkPayloadImports } from "./payload-imports.mjs";

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function withPayload(file, source, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-payload-imports-"));
  try {
    fs.mkdirSync(path.join(root, "opencode/plugins"), { recursive: true });
    fs.writeFileSync(path.join(root, "opencode/plugins", file), source);
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the shipped payload imports only what OpenCode provides", () => {
  assert.doesNotThrow(() => checkPayloadImports(REPOSITORY));
});

for (const [label, source, name] of [
  ["a value import of the plugin SDK", 'import { tool } from "@opencode/plugin"\n', "@opencode/plugin"],
  ["a type import of another package", 'import type { Client } from "@opencode/sdk"\n', "@opencode/sdk"],
  ["a value import of an npm package", 'import lodash from "lodash"\n', "lodash"],
  ["a re-export of an npm package", 'export { z } from "zod"\n', "zod"],
  ["a side-effect import", 'import "left-pad"\n', "left-pad"],
  ["a dynamic import", 'const pad = await import("left-pad")\n', "left-pad"],
  ["a multiline import", 'import {\n  a,\n  b,\n} from "lodash"\n', "lodash"],
  ["an import without spaces", 'import{foo}from "some-package"\n', "some-package"],
  ["a dynamic import of a template literal", "await import(`left-pad`)\n", "left-pad"],
  ["a second import on the same line", 'import {} from "solid-js"; import "unapproved";\n', "unapproved"],
  ["a comment before the module", 'import /* comment */ "left-pad"\n', "left-pad"],
  ["a comment before from", 'export {default as pad} /* comment */ from "left-pad"\n', "left-pad"],
  ["a name that is not ASCII", 'import μ from "left-pad"\n', "left-pad"],
  ["a value named type", 'import type from "@opencode/plugin"; console.log(type)\n', "@opencode/plugin"],
  ["a value whose name starts with type", 'import typeΩ from "@opencode/plugin"; console.log(typeΩ)\n', "@opencode/plugin"],
  ["a quoted import name", 'import { "default" as pad } from "left-pad"\n', "left-pad"],
  ["an import in a template", "const x = `pad: ${await import(\"left-pad\")}`\n", "left-pad"],
  ["an import type of another package", 'type T = typeof import("left-pad")\n', "left-pad"],
  ["node:module", 'import { createRequire } from "node:module"\n', "node:module"],
  ["a JSDoc type of another package", '/** @type {import("left-pad").Options} */\nexport const config = {};\n', "left-pad"],
  ["a JSDoc @import of another package", '/** @import { Options } from "left-pad" */\nexport const config = {};\n', "left-pad"],
]) {
  test(`payload imports reject ${label}`, () => {
    withPayload("extra.ts", source, (root) => {
      assert.throws(() => checkPayloadImports(root), { message: new RegExp(`^opencode/plugins/extra\\.ts imports ${name.replace("/", "\\/")}, which `) });
    });
  });
}

for (const [label, source] of [
  ["a require", 'const dep = require("unapproved")\n'],
  ["a require with a comment", 'require/* optional */("left-pad")\n'],
  ["a require in a template", 'const x = `pad: ${require("left-pad")}`\n'],
  ["a spread require", 'const y = {...require("left-pad")}\n'],
  ["module.require", 'module.require("left-pad")\n'],
  ["process.getBuiltinModule", 'const load = process.getBuiltinModule("module").createRequire(import.meta.url)\nload("left-pad")\n'],
  ["a loader read by name", 'process["getBuiltinModule"]("module").createRequire(import.meta.url)("left-pad")\n'],
]) {
  test(`payload imports reject ${label}`, () => {
    withPayload("extra.ts", source, (root) => {
      assert.throws(() => checkPayloadImports(root), /^Error: opencode\/plugins\/extra\.ts uses (?:require|getBuiltinModule)/);
    });
  });
}

test("payload imports accept JSX only under the one pragma OpenCode's runtime answers", () => {
  for (const source of [
    "/** @jsxImportSource react */\nexport const Item = () => <div/>;\n",
    "export const Item = () => <box/>;\n",
    'const docs = "@jsxImportSource @opentui/solid ";\nexport const Item = () => <box/>;\n',
    "// Example: @jsxImportSource @opentui/solid\nexport const Item = () => <box/>;\n",
    "/** @jsxImportSource @opentui/solid */\n/** @jsximportsource preact */\nexport const Item = () => <box/>;\n",
    "/** @jsxImportSource @opentui/solid */\n/** @jsxRuntime classic */\nexport const Item = () => <box/>;\n",
  ]) {
    withPayload("extra.tsx", source, (root) => {
      assert.throws(() => checkPayloadImports(root), /extra\.tsx must name its JSX runtime with one first line/, source);
    });
  }
  withPayload("extra.tsx", "/** @jsxImportSource @opentui/solid */\nexport const Item = () => <box/>;\n", (root) => {
    assert.doesNotThrow(() => checkPayloadImports(root));
  });
});

for (const [label, source] of [
  ["a dynamic import of a variable", "const name = 'x'\nawait import(name)\n"],
  ["a dynamic import of an expression", 'await import("left" + "-pad")\n'],
  ["a template with a substitution", "await import(`${base}/x`)\n"],
  ["a comment before a dynamic import of a variable", "await import/* comment */(pkg)\n"],
]) {
  test(`payload imports reject ${label}`, () => {
    withPayload("extra.ts", source, (root) => {
      assert.throws(() => checkPayloadImports(root), /loads a module whose name is not a string literal/);
    });
  });
}

test("payload imports read .jsx and .mjs files", () => {
  for (const file of ["extra.jsx", "extra.mjs"]) {
    withPayload(file, 'import pad from "left-pad"\n', (root) => {
      assert.throws(() => checkPayloadImports(root), new RegExp(`${file.replace(".", "\\.")} imports left-pad`));
    });
  }
});

test("payload imports ignore comments, strings and regular expressions that name a loader", () => {
  withPayload(
    "extra.ts",
    '// The API is import(name)\nconst text = "require(name)"\nconst file = await import("./my$file.js")\n/* import "left-pad" */\nconst re = /import "left-pad"/\nimport type { Plugin } from "@opencode/plugin"\nimport { createSignal } from "solid-js"\nimport fs from "node:fs"\n/** @type {import("./types.mjs").T} */\nexport const value = 1\n',
    (root) => assert.doesNotThrow(() => checkPayloadImports(root)),
  );
});
