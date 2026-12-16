import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { OPEN_DESIGN_TOOLS, openDesignJsonSchema } = await import("../opencode/tools/open-design-tools.mjs");

test("defines the six Open Design tools in their historical order", () => {
  assert.deepEqual(
    OPEN_DESIGN_TOOLS.map((definition) => definition.name),
    ["health", "list_agents", "list_skills", "list_design_systems", "create_project", "run_design"],
  );
});

test("every tool accepts an optional baseUrl", () => {
  for (const definition of OPEN_DESIGN_TOOLS) {
    assert.equal(definition.args.baseUrl, "optional", definition.name);
  }
});

test("run_design requires name, prompt and skillId", () => {
  const runDesign = OPEN_DESIGN_TOOLS.find((definition) => definition.name === "run_design");
  assert.deepEqual(openDesignJsonSchema(runDesign.args).required, ["name", "prompt", "skillId"]);
});

test("JSON schema is a closed object of strings", () => {
  assert.deepEqual(openDesignJsonSchema({ baseUrl: "optional", name: "required" }), {
    type: "object",
    properties: { baseUrl: { type: "string" }, name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  });
});

test("rejects a project URL as the base URL before any network call", async () => {
  const health = OPEN_DESIGN_TOOLS.find((definition) => definition.name === "health");
  await assert.rejects(
    health.execute({ baseUrl: "https://open-design.example.com/projects/abc" }),
    /must be the Open Design base URL/,
  );
});

test("requires OPEN_DESIGN_URL when no baseUrl is given", async (t) => {
  const previous = process.env.OPEN_DESIGN_URL;
  delete process.env.OPEN_DESIGN_URL;
  t.after(() => {
    if (previous !== undefined) process.env.OPEN_DESIGN_URL = previous;
  });
  const health = OPEN_DESIGN_TOOLS.find((definition) => definition.name === "health");
  await assert.rejects(health.execute({}), /OPEN_DESIGN_URL is not set/);
});

test("rejects a per-call baseUrl unless the override is explicitly enabled", async () => {
  const health = OPEN_DESIGN_TOOLS.find((definition) => definition.name === "health");
  const previous = process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE;
  const previousList = process.env.OPEN_DESIGN_ALLOWED_BASE_URLS;
  delete process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE;
  process.env.OPEN_DESIGN_ALLOWED_BASE_URLS = "https://staging.example.com";
  try {
    await assert.rejects(
      health.execute({ baseUrl: "https://staging.example.com" }),
      /OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1/,
    );
  } finally {
    if (previous === undefined) delete process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE;
    else process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE = previous;
    if (previousList === undefined) delete process.env.OPEN_DESIGN_ALLOWED_BASE_URLS;
    else process.env.OPEN_DESIGN_ALLOWED_BASE_URLS = previousList;
  }
});

test("rejects a per-call baseUrl outside the allowlist even when the override is on", async () => {
  const health = OPEN_DESIGN_TOOLS.find((definition) => definition.name === "health");
  const previous = process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE;
  const previousList = process.env.OPEN_DESIGN_ALLOWED_BASE_URLS;
  process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE = "1";
  process.env.OPEN_DESIGN_ALLOWED_BASE_URLS = "https://staging.example.com";
  try {
    await assert.rejects(
      health.execute({ baseUrl: "https://evil.example.net" }),
      /not listed in OPEN_DESIGN_ALLOWED_BASE_URLS/,
    );
  } finally {
    if (previous === undefined) delete process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE;
    else process.env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE = previous;
    if (previousList === undefined) delete process.env.OPEN_DESIGN_ALLOWED_BASE_URLS;
    else process.env.OPEN_DESIGN_ALLOWED_BASE_URLS = previousList;
  }
});

// OpenCode 1 imports every file in tools/ before the first session, so this
// optional integration must load on an install without dependencies.
test("OpenCode 1 wrapper loads without the plugin SDK and says how to enable it", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-open-design."));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(import.meta.dirname, "../opencode/tools"), path.join(root, "tools"), { recursive: true });
  const { run_design: runDesign } = await import(pathToFileURL(path.join(root, "tools/open_design.ts")).href);
  assert.deepEqual(runDesign.args, {});
  assert.match(await runDesign.execute({}), /npm ci --ignore-scripts/);
});
