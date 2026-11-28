import assert from "node:assert/strict";
import test from "node:test";
import {
  EXPECTED_LOCAL_PLUGINS,
  assertPluginsActive,
  catalogWrapper,
  parseCatalogCount,
  parseSmokeArgs,
  parseVersion,
  shouldVerifyCatalog,
} from "./opencode-v2-smoke.mjs";

const active = (id, type = "local") => ({
  id,
  source: { type },
  features: id === "oak.tui" ? { server: true, tui: true } : { server: true },
  state: { status: "active" },
});

test("parses mode and version", () => {
  assert.deepEqual(parseSmokeArgs(["core", "2.0.18"]), { mode: "core", request: "2.0.18" });
  assert.deepEqual(parseSmokeArgs(["core", "latest"]), { mode: "core", request: "latest" });
  assert.deepEqual(parseSmokeArgs(["default", "2.0.18"]), { mode: "default", request: "2.0.18" });
  assert.deepEqual(parseSmokeArgs(["default", "2.4.1"]), { mode: "default", request: "2.4.1" });
  for (const argv of [[], ["core"], ["other", "2.0.18"], ["core", "2.0"], ["default", "latest"]]) {
    assert.throws(() => parseSmokeArgs(argv), /usage:/);
  }
});

test("runs the oc-switch catalog check only on the tested stable boundary", () => {
  assert.equal(shouldVerifyCatalog("default", "2.4.1", "2.4.1"), true);
  assert.equal(shouldVerifyCatalog("default", "2.0.18", "2.4.1"), false);
  assert.equal(shouldVerifyCatalog("core", "2.4.1", "2.4.1"), false);
  assert.equal(shouldVerifyCatalog("core", "2.0.18", "2.4.1"), false);
  assert.equal(shouldVerifyCatalog("default", "latest", "2.4.1"), false);
});

test("wraps the requested OpenCode binary for the catalog check", () => {
  const wrapper = catalogWrapper("2.4.1");
  assert.match(wrapper, /^#!\/bin\/sh\n/);
  assert.match(wrapper, /--package @opencode\/cli@2\.4\.1 opencode "\$@"/);
});

test("reads the oc-switch catalog count strictly", () => {
  assert.equal(parseCatalogCount("catalog models=11\n"), 11);
  assert.equal(parseCatalogCount("catalog models=0"), 0);
  for (const output of ["", "models=2", "catalog models=many", "path catalog models=2"]) {
    assert.throws(() => parseCatalogCount(output), /did not report a model count/);
  }
});

test("reads the version from the OpenCode 2 banner", () => {
  assert.equal(parseVersion("opencode v2.0.18\n"), "2.0.18");
  assert.equal(parseVersion("2.1.0"), "2.1.0");
  assert.equal(parseVersion("opencode vnext"), null);
});

test("accepts a bare array or a data envelope with every OAK plugin active", () => {
  const list = [...EXPECTED_LOCAL_PLUGINS.map((id) => active(id)), active("opencode.agent", "builtin")];
  assert.deepEqual(assertPluginsActive(list).sort(), [...EXPECTED_LOCAL_PLUGINS].sort());
  assert.deepEqual(assertPluginsActive({ data: list }).sort(), [...EXPECTED_LOCAL_PLUGINS].sort());
});

test("rejects a failed or missing OAK plugin without echoing error text or paths", () => {
  const list = EXPECTED_LOCAL_PLUGINS.map((id) => active(id));
  list[0] = { ...list[0], state: { status: "failed", error: "/private/path boom" } };
  assert.throws(
    () => assertPluginsActive(list),
    (error) => /failed/.test(error.message) && !error.message.includes("/private/path"),
  );
  assert.throws(() => assertPluginsActive(list.slice(1)), /missing/);
});

test("rejects a local plugin that failed before it reported an id", () => {
  const list = [
    ...EXPECTED_LOCAL_PLUGINS.slice(1).map((id) => active(id)),
    { source: { type: "local", path: "/private/cfg/plugins/mission-runtime.ts" }, state: { status: "failed" } },
  ];
  assert.throws(
    () => assertPluginsActive(list),
    (error) => /mission-runtime\.ts failed/.test(error.message) && !error.message.includes("/private/cfg"),
  );
});

test("rejects an oak.tui plugin without its CLI entry", () => {
  const list = EXPECTED_LOCAL_PLUGINS.map((id) => active(id));
  const tui = list.find((plugin) => plugin.id === "oak.tui");
  tui.features = { server: true };
  assert.throws(() => assertPluginsActive(list), /oak\.tui has no CLI entry/);
});
