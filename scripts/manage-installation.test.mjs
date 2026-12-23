import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  assertSafeTarget,
  buildPlan,
  canonicalManifestBytes,
  createInstallationManager,
  fsyncDirectory,
  inventorySource,
  inspectInstallation,
  main,
  normalizeManagedPath,
  parseCliArgs,
  resolveTarget,
  validateManifest,
  validateReleaseProvenance,
  validateTransaction,
} from "./manage-installation.mjs";

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-manager-test-"));
  const sourceRoot = path.join(root, "repo", "opencode");
  const targetRoot = path.join(root, "target");
  fs.mkdirSync(sourceRoot, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, sourceRoot, targetRoot };
}

function deterministicDeps(overrides = {}) {
  return {
    clock: () => new Date("2026-07-20T00:00:00.000Z"),
    transactionId: () => "tx-0001",
    pidProbe: () => ({ alive: false, code: "ESRCH" }),
    failpoint: () => {},
    ...overrides,
  };
}

function capture() {
  let value = "";
  return {
    stream: { write(chunk) { value += String(chunk); return true; } },
    read: () => value,
  };
}

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const REPOSITORY_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function validManifest(overrides = {}) {
  return {
    schema_version: 1,
    manager: "opencode-agent-orchestration-kit",
    kit_version: "1.0.27",
    payload_sha256: HASH_A,
    created_at: "2026-07-20T00:00:00.000Z",
    updated_at: "2026-07-20T00:00:00.000Z",
    last_transaction_id: "tx-0001",
    owned_files: [{ path: "agents/lead.md", sha256: HASH_A, mode: 0o644 }],
    preserved_files: [{
      path: "opencode.json",
      observed_sha256: HASH_A,
      observed_mode: 0o600,
      source_sha256: HASH_B,
      source_mode: 0o644,
      reason: "preexisting-user-file",
      merge_acknowledgement: null,
    }],
    ...overrides,
  };
}

function manifestDigest(manifest) {
  return crypto.createHash("sha256").update(canonicalManifestBytes(manifest)).digest("hex");
}

function validTransaction({ command = "install", operation = null } = {}) {
  const previous = command === "install" ? null : validManifest();
  const next = command === "uninstall" ? null : validManifest();
  const operations = operation ? [{ index: 0, ...operation }] : [];
  return {
    schema_version: 1,
    transaction_id: "tx-0001",
    command,
    status: "planned",
    rollback_origin: "none",
    created_at: "2026-07-20T00:00:00.000Z",
    source_payload_sha256: HASH_A,
    previous_manifest: previous,
    next_manifest: next,
    previous_manifest_sha256: previous ? manifestDigest(previous) : null,
    next_manifest_sha256: next ? manifestDigest(next) : null,
    lock: {
      transaction_id: "tx-0001",
      pid: 1234,
      command,
      created_at: "2026-07-20T00:00:00.000Z",
    },
    operations,
    completed_operation_indexes: [],
    rollback_completed_operation_indexes: [],
    manifest_write_completed: false,
    rollback_manifest_write_completed: false,
  };
}

function validAcknowledgementTransaction() {
  const transaction = validTransaction({ command: "accept-preserved" });
  const next = structuredClone(transaction.next_manifest);
  const entry = next.preserved_files[0];
  entry.observed_sha256 = HASH_A;
  entry.observed_mode = 0o600;
  entry.source_sha256 = HASH_B;
  entry.source_mode = 0o644;
  entry.merge_acknowledgement = {
    target_sha256: HASH_A,
    target_mode: 0o600,
    source_sha256: HASH_B,
    source_mode: 0o644,
    acknowledged_at: "2026-07-20T00:00:00.000Z",
  };
  transaction.next_manifest = next;
  transaction.next_manifest_sha256 = manifestDigest(next);
  return transaction;
}

function put(root, relative, bytes, mode = 0o644) {
  const fullPath = path.join(root, relative);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, bytes);
  fs.chmodSync(fullPath, mode);
  return {
    path: relative,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    mode,
  };
}

function snapshotTree(root) {
  const entries = [];
  function walk(directory, prefix = "") {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const fullPath = path.join(directory, name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isDirectory()) {
        entries.push({ relative, kind: "directory", mode: stat.mode & 0o777 });
        walk(fullPath, relative);
      } else if (stat.isFile()) {
        entries.push({
          relative,
          kind: "file",
          mode: stat.mode & 0o777,
          sha256: crypto.createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex"),
        });
      } else if (stat.isSymbolicLink()) {
        entries.push({ relative, kind: "symlink", target: fs.readlinkSync(fullPath) });
      } else {
        entries.push({ relative, kind: "other", mode: stat.mode & 0o777 });
      }
    }
  }
  if (fs.existsSync(root)) walk(root);
  return entries;
}

function persistManifest(targetRoot, manifest) {
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), canonicalManifestBytes(manifest), { mode: 0o600 });
}

function planFixture(command, sourceRoot, targetRoot, options = {}) {
  const inspection = inspectInstallation({ sourceRoot, targetRoot });
  return buildPlan({
    command,
    inspection,
    options: {
      clock: () => new Date("2026-07-20T00:00:00.000Z"),
      transactionId: "tx-plan",
      kitVersion: command === "upgrade" ? "1.0.28" : "1.0.27",
      ...options,
    },
  });
}

function managerFixture(sourceRoot, overrides = {}) {
  return createInstallationManager({
    sourceRoot,
    versionProvider: () => "1.0.27",
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: successfulDoctorCommand,
    nodeVersionProvider: () => "v24.14.1",
    ...deterministicDeps(),
    ...overrides,
  });
}

function doctorCompatibility(overrides = {}) {
  return {
    schema_version: 2,
    node: {
      engines: "^22.9.0 || ^24.0.0",
      blocking_majors: [22, 24],
      canary_major: 26,
    },
    opencode: {
      supported_range: ">=2.6.0 <3.0.0",
      minimum_tested: "2.6.0",
      stable_tested: "2.6.7",
      canary: "latest",
      plugin_sdk: "2.6.0",
    },
    ...overrides,
  };
}

function successfulDoctorCommand(command, args) {
  if (command === "opencode" && args.length === 1 && args[0] === "--version") {
    return { status: 0, stdout: "opencode v2.6.7\n", stderr: "" };
  }
  return { status: 0, stdout: "", stderr: "" };
}

const privatePathCanary = ["", "Users", "private-example"].join("/");

function writeDoctorPayload(sourceRoot, { executable = false } = {}) {
  put(sourceRoot, "AGENTS.md", "# Agent map\n");
  put(sourceRoot, "agents/lead.md", "---\ndescription: Lead\nmode: primary\n---\n");
  put(sourceRoot, "commands/feature.md", "---\ndescription: Feature\nagent: lead\n---\n");
  put(sourceRoot, "opencode.json", `${JSON.stringify({
    default_agent: "lead",
    plugin: ["superpowers@git+https://github.com/example/superpowers.git#d884ae04edebef577e82ff7c4e143debd0bbec99"],
  }, null, 2)}\n`);
  put(sourceRoot, "plugins/oak-tui/server.ts", "export default { id: \"oak.tui\", setup() {} }\n");
  put(sourceRoot, "scripts/update-skill-registry.mjs", "process.exit(0)\n");
  put(sourceRoot, "docs/ai/harness/skill_registry.md", "# Skill Registry\n");
  put(sourceRoot, "docs/ai/harness/skill_registry.json", '{"schema_version":2,"skills":[]}\n');
  put(sourceRoot, "skills/example/SKILL.md", "---\nname: example\ndescription: Example\n---\n");
  if (executable) put(sourceRoot, "scripts/run.sh", "#!/usr/bin/env bash\nexit 0\n", 0o755);
}

async function installedDoctorFixture(t, options = {}) {
  const fixture = makeFixture(t);
  writeDoctorPayload(fixture.sourceRoot, options);
  const manager = managerFixture(fixture.sourceRoot);
  const installed = await manager.run("install", { targetRoot: fixture.targetRoot });
  assert.equal(installed.exitCode, 0);
  return { ...fixture, manager };
}

test("[D001] doctor diagnostic report exposes the closed schema in canonical order", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot, {
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: successfulDoctorCommand,
    nodeVersionProvider: () => "v24.14.1",
  }).run("doctor", { targetRoot });

  assert.deepEqual(result.report.checks.map((check) => check.id), [
    "opencode-version",
    "node-version",
    "dependencies",
    "installed-files",
    "file-drift",
    "required-configuration",
    "optional-plugins",
    "plugin-entries",
    "permissions",
    "agent-permissions",
    "executable-scripts",
    "oak-command",
    "skill-registry",
    "compatibility",
    "legacy-residue",
  ]);
  for (const check of result.report.checks) {
    assert.deepEqual(Object.keys(check).sort(), ["action", "id", "status", "summary"]);
    assert.match(check.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.match(check.status, /^(pass|info|action-required|not-applicable)$/);
    assert.equal(check.summary.includes("\n"), false);
    if (check.status === "action-required") {
      assert.equal(typeof check.action, "string");
      assert.ok(check.action.length > 0);
    } else {
      assert.equal(check.action, null);
    }
  }
  assert.deepEqual(Object.keys(result.report.summary).sort(), [
    "actionRequired",
    "info",
    "notApplicable",
    "pass",
  ]);
  assert.equal(Object.values(result.report.summary).reduce((sum, value) => sum + value, 0), 15);
});

test("[D002] doctor diagnostic node-version uses the canonical engine", async (t) => {
  for (const [version, expected] of [
    ["v22.9.0", "pass"],
    ["v22.99.0", "pass"],
    ["v24.0.0", "pass"],
    ["v24.14.1", "pass"],
    ["v22.8.9", "action-required"],
    ["v23.0.0", "action-required"],
    ["v26.0.0", "action-required"],
  ]) {
    await t.test(version, async (child) => {
      const { sourceRoot, targetRoot } = makeFixture(child);
      put(sourceRoot, "agents/lead.md", "lead\n");
      const result = await managerFixture(sourceRoot, {
        compatibilityProvider: () => doctorCompatibility(),
        commandRunner: successfulDoctorCommand,
        nodeVersionProvider: () => version,
      }).run("doctor", { targetRoot });
      const check = result.report.checks.find((entry) => entry.id === "node-version");
      assert.equal(check.status, expected);
    });
  }
});

test("[D003] doctor tells an OpenCode 1 user how to go on", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "1.19.6\n", stderr: "" }),
  }).run("doctor", { targetRoot });
  const check = result.report.checks.find((entry) => entry.id === "opencode-version");
  assert.equal(check.status, "action-required");
  assert.match(check.action, />=2\.6\.0 <3\.0\.0/);
  assert.match(check.action, /opencode-agent-orchestration-kit@1/);
});

test("[D003] doctor diagnostic opencode-version is bounded and sanitized", async (t) => {
  for (const [version, expected] of [
    ["1.18.4", "action-required"],
    ["1.14.41", "action-required"],
    ["2.0.18", "action-required"],
    ["2.5.1", "action-required"],
    ["2.6.0", "pass"],
    ["opencode v2.6.7", "pass"],
    ["2.9.1", "pass"],
    ["3.0.0", "action-required"],
    ["invalid", "action-required"],
  ]) {
    await t.test(version, async (child) => {
      const { sourceRoot, targetRoot } = makeFixture(child);
      put(sourceRoot, "agents/lead.md", "lead\n");
      const calls = [];
      const canary = `${privatePathCanary} provider-canary stderr-canary`;
      const result = await managerFixture(sourceRoot, {
        compatibilityProvider: () => doctorCompatibility(),
        nodeVersionProvider: () => "v24.14.1",
        commandRunner(command, args, options) {
          calls.push({ command, args, options });
          return { status: 0, stdout: `${version}\n`, stderr: canary };
        },
      }).run("doctor", { targetRoot });
      const check = result.report.checks.find((entry) => entry.id === "opencode-version");
      assert.equal(check.status, expected);
      const compatibility = result.report.checks.find((entry) => entry.id === "compatibility");
      assert.equal(compatibility.status, expected);
      assert.equal(JSON.stringify(result.report).includes(canary), false);
      assert.equal(calls[0].command, "opencode");
      assert.deepEqual(calls[0].args, ["--version"]);
      assert.equal(calls[0].options.shell, false);
      assert.ok(calls[0].options.timeout > 0);
      assert.ok(calls[0].options.maxBuffer > 0);
    });
  }
});

test("[D004] doctor diagnostic dependencies names what OAK 1 left behind", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const fresh = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(fresh.report.checks.find((entry) => entry.id === "dependencies").status, "not-applicable");

  // OAK 1 shipped a package.json, and npm ci added node_modules.
  put(fixture.targetRoot, "package.json", "{}\n");
  put(fixture.targetRoot, "node_modules/solid-js/package.json", "{}\n");
  const leftover = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  const check = leftover.report.checks.find((entry) => entry.id === "dependencies");
  assert.equal(check.status, "info");
  assert.match(check.summary, /package\.json, node_modules can be removed/);
  assert.equal(leftover.exitCode, 0);
});

test("[D005] doctor diagnostic required-configuration accepts valid managed configuration", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const passing = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(passing.report.checks.find((entry) => entry.id === "required-configuration").status, "pass");

  fs.writeFileSync(path.join(fixture.targetRoot, "opencode.json"), "{bad\n");
  const invalid = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(invalid.exitCode, 2);
});

test("[D006] doctor diagnostic optional-plugins distinguishes pinned external and broken local references", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const informational = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(informational.report.checks.find((entry) => entry.id === "optional-plugins").status, "info");

  put(fixture.targetRoot, "opencode.json", `${JSON.stringify({ default_agent: "lead", plugin: ["./plugins/absent.ts"] })}\n`);
  const broken = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(broken.report.checks.find((entry) => entry.id === "optional-plugins").status, "action-required");
});

test("[D006] doctor names the OAK 1 sidebar plugin that OpenCode 2 copied into cli.json", async (t) => {
  const fixture = await installedDoctorFixture(t);
  // OpenCode 2 copies the OAK 1 tui.json into its own cli.json; OAK 2 no longer ships that plugin.
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: ["./plugins/token-tree-usage.tsx"] })}\n`);
  const result = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /restore plugins\/token-tree-usage\.tsx, or remove it from the plugin configuration/);
});

test("[D015] doctor diagnostic plugin-entries is not applicable on OpenCode 1", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const result = await managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "1.19.6\n", stderr: "" }),
  }).run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(result.report.checks.find((entry) => entry.id === "plugin-entries").status, "not-applicable");
  assert.equal(result.report.checks.find((entry) => entry.id === "optional-plugins").status, "info");
  assert.deepEqual(result.report.warnings, []);
});

test("[D016] doctor diagnostic plugin-entries accepts OpenCode 2 entry shapes", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "plugins/dual-entry.ts", 'export default { id: "oak.dual", server: async () => ({}), setup() {} }\n');
  put(fixture.targetRoot, "plugins/mission-runtime.ts", [
    'const plugin = {',
    '  id: "oak.mission-runtime",',
    '  server: () => ({}),',
    '  setup() {},',
    '}',
    '',
    'export default plugin satisfies Pick<unknown, "id" | "setup">',
    '',
  ].join("\n"));
  put(fixture.targetRoot, "plugins/server-only.ts", 'export default { id: "oak.server-only", server: async () => ({}) }\n');
  put(fixture.targetRoot, "plugins/oak-tui/server.ts", 'export default { id: "oak.tui", setup() {} }\n');
  put(fixture.targetRoot, "plugins/oak-tui/tui.tsx", "export default plugin\n");
  put(fixture.targetRoot, "plugins/dual-entry.test.ts", "export default {}\n");
  put(fixture.targetRoot, "plugins/types.d.ts", "export type Note = string\n");
  put(fixture.targetRoot, "plugins/support/notes.d.mts", "export type Note = string\n");
  put(fixture.targetRoot, "plugins/support/legacy.d.cts", "export type Legacy = string\n");
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(result.report.checks.find((entry) => entry.id === "plugin-entries").status, "pass");
  assert.equal(result.report.checks.find((entry) => entry.id === "opencode-version").status, "pass");
});

test("[D017] doctor diagnostic plugin-entries reports an OpenCode 2 directory entry without setup or server", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "plugins/oak-broken/server.ts", 'export default { id: "oak.broken" }\n');
  const calls = [];
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner(command, args) {
      calls.push({ command, args });
      return { status: 0, stdout: "opencode v2.6.7\n", stderr: "" };
    },
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /plugins\/oak-broken\/server\.ts/);
  assert.equal(result.exitCode, 1);
  assert.equal(JSON.stringify(result.report).includes(fixture.targetRoot), false);
  assert.equal(
    calls.some(({ args }) => args.some((argument) => String(argument).includes("oak-broken"))),
    false,
  );
});

test("[D018] doctor diagnostic plugin-entries rejects a named-only export", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "plugins/named-only.ts", 'export const id = "oak.named"\nexport const setup = () => {}\n');
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /plugins\/named-only\.ts/);
});

test("[D019] doctor diagnostic plugin-entries reads OpenCode 2 cli.json references", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "tools/cli-only.ts", 'export default { id: "oak.cli-only" }\n');
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugin: ["./tools/cli-only.ts"] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /tools\/cli-only\.ts/);
});

test("[D020] doctor diagnostic plugin-entries reports a referenced entry that is missing", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugin: ["./tools/absent.ts"] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.equal(entries.summary, "1 plugin entry requires attention");
  assert.match(entries.action, /restore tools\/absent\.ts/);
  assert.equal(JSON.stringify(result.report).includes(fixture.targetRoot), false);
});

test("doctor says whether the agents can call oak, without running it", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const bin = path.join(path.dirname(targetRoot), "bin");
  const status = async () => {
    const { report } = await managerFixture(sourceRoot, { environment: { PATH: bin } }).run("doctor", { targetRoot });
    return report.checks.find((check) => check.id === "oak-command");
  };
  const missing = await status();
  assert.equal(missing.status, "info");
  assert.match(missing.summary, /npm install --global opencode-agent-orchestration-kit/);
  put(bin, "oak", "#!/bin/sh\nexit 1\n");
  assert.equal((await status()).status, "pass");
});

test("[D021] doctor diagnostic plugin-entries degrades an unreadable cli.json instead of aborting", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "cli.json", "{bad\n");
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.equal(entries.summary, "cli.json cannot be read");
  assert.match(entries.action, /restore or fix cli\.json/);
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.checks.length, 15);
  assert.equal(result.report.checks.find((entry) => entry.id === "dependencies").status, "not-applicable");
  assert.equal(JSON.stringify(result.report).includes(fixture.targetRoot), false);
});

test("[D022] doctor diagnostic plugin-entries reads the native plugins key", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: ["./tools/absent.ts"] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /restore tools\/absent\.ts/);
  assert.equal(JSON.stringify(result.report).includes(fixture.targetRoot), false);
});

test("[D023] doctor diagnostic plugin-entries accepts plugin tuples", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "tools/tuple.ts", 'export default { id: "oak.tuple", setup() {} }\n');
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({
    plugins: [["./tools/tuple.ts", { enabled: true }], [42, {}]],
  })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(result.report.checks.find((entry) => entry.id === "plugin-entries").status, "pass");
});

test("[D024] doctor diagnostic plugin-entries inspects a tuple entry without setup or server", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "tools/tuple-invalid.ts", 'export default { id: "oak.tuple-invalid" }\n');
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: [["./tools/tuple-invalid.ts", {}]] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /add setup or server to tools\/tuple-invalid\.ts/);
});

test("[D025] doctor diagnostic plugin-entries accepts a covered plugin directory reference", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "plugins/oak-tui/server.ts", 'export default { id: "oak.tui", setup() {} }\n');
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: ["./plugins/oak-tui"] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "pass");
});

test("[D026] doctor diagnostic plugin-entries asks an uncovered directory to point at an entry", async (t) => {
  const fixture = await installedDoctorFixture(t);
  fs.mkdirSync(path.join(fixture.targetRoot, "tools", "empty-dir"), { recursive: true });
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: ["./tools/empty-dir"] })}\n`);
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const entries = result.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /point tools\/empty-dir at a plugin entry file/);
  assert.equal(JSON.stringify(result.report).includes(fixture.targetRoot), false);
});

test("[D027] doctor diagnostic plugin-entries keeps an unsafe cli.json at exit 2", async (t) => {
  const fixture = await installedDoctorFixture(t);
  fs.symlinkSync("tui.json", path.join(fixture.targetRoot, "cli.json"));
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(result.exitCode, 2);
  assert.ok(result.error);
});

test("[D028] doctor diagnostic plugin-entries keeps an invalid opencode.json at exit 2", async (t) => {
  for (const configFile of ["opencode.json"]) {
    await t.test(configFile, async (child) => {
      const fixture = await installedDoctorFixture(child);
      put(fixture.targetRoot, configFile, "{bad\n");
      const result = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
      assert.equal(result.exitCode, 2);
      assert.ok(result.error);
      assert.equal(result.report?.checks ?? undefined, undefined);
    });
  }
});

test("[D029] doctor diagnostic optional-plugins accepts native plugin tuples but not legacy ones", async (t) => {
  const accepted = await installedDoctorFixture(t);
  put(accepted.targetRoot, "opencode.json", `${JSON.stringify({
    default_agent: "lead",
    plugins: [["./plugins/oak-tui/server.ts", {}]],
  })}\n`);
  const acceptedResult = await accepted.manager.run("doctor", { targetRoot: accepted.targetRoot });
  assert.equal(acceptedResult.report.checks.find((entry) => entry.id === "optional-plugins").status, "pass");

  const legacy = await installedDoctorFixture(t);
  put(legacy.targetRoot, "opencode.json", `${JSON.stringify({
    default_agent: "lead",
    plugin: [["./plugins/oak-tui/server.ts", {}]],
  })}\n`);
  const result = await legacy.manager.run("doctor", { targetRoot: legacy.targetRoot });
  assert.equal(result.exitCode, 2);
  assert.ok(result.error);
});

test("[D030] doctor diagnostic plugin-entries sanitizes filesystem errors", async (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("root bypasses file permission checks");
    return;
  }
  const fixture = await installedDoctorFixture(t);
  const cliPath = path.join(fixture.targetRoot, "cli.json");
  put(fixture.targetRoot, "cli.json", "{}\n");
  fs.chmodSync(cliPath, 0o000);
  t.after(() => { try { fs.chmodSync(cliPath, 0o600); } catch { /* fixture cleanup */ } });

  const stdout = capture();
  const stderr = capture();
  const exitCode = await main(["doctor", "--target", fixture.targetRoot], {
    sourceRoot: fixture.sourceRoot,
    versionProvider: () => "1.0.27",
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
    nodeVersionProvider: () => "v24.14.1",
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(exitCode, 2);
  assert.match(stderr.read(), /cli\.json cannot be read: permission denied/);
  assert.equal(stderr.read().includes(fixture.targetRoot), false);
  assert.equal(stdout.read(), "");
});

test("[D031] doctor diagnostic optional-plugins pins native plugin references", async (t) => {
  const unpinned = await installedDoctorFixture(t);
  put(unpinned.targetRoot, "opencode.json", `${JSON.stringify({
    default_agent: "lead",
    plugins: ["pkg@git+https://github.com/example/x.git"],
  })}\n`);
  const unpinnedResult = await unpinned.manager.run("doctor", { targetRoot: unpinned.targetRoot });
  assert.equal(unpinnedResult.report.checks.find((entry) => entry.id === "optional-plugins").status, "action-required");

  const pinned = await installedDoctorFixture(t);
  put(pinned.targetRoot, "opencode.json", `${JSON.stringify({
    default_agent: "lead",
    plugins: [`pkg@git+https://github.com/example/x.git#${"a".repeat(40)}`],
  })}\n`);
  const pinnedResult = await pinned.manager.run("doctor", { targetRoot: pinned.targetRoot });
  assert.equal(pinnedResult.report.checks.find((entry) => entry.id === "optional-plugins").status, "info");
  assert.equal(
    pinnedResult.report.checks.some((entry) => entry.id === "optional-plugins" && entry.status === "action-required"),
    false,
  );
});

test("[D032] doctor diagnostic plugin-entries ignores support modules outside plugins", async (t) => {
  const clean = await installedDoctorFixture(t);
  put(clean.targetRoot, "runtime/v1/token-tree-usage-core.mjs", "export function createUsageCache() { return {} }\n");
  put(clean.targetRoot, "runtime/v1/token-tree-usage-core.d.mts", "export function createUsageCache(): unknown;\n");
  const cleanManager = managerFixture(clean.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const cleanResult = await cleanManager.run("doctor", { targetRoot: clean.targetRoot });
  assert.equal(cleanResult.report.checks.find((entry) => entry.id === "plugin-entries").status, "pass");

  const broken = await installedDoctorFixture(t);
  put(broken.targetRoot, "plugins/token-tree-usage-core.mjs", "export function createUsageCache() { return {} }\n");
  const brokenManager = managerFixture(broken.sourceRoot, {
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.7\n", stderr: "" }),
  });
  const brokenResult = await brokenManager.run("doctor", { targetRoot: broken.targetRoot });
  const entries = brokenResult.report.checks.find((entry) => entry.id === "plugin-entries");
  assert.equal(entries.status, "action-required");
  assert.match(entries.action, /plugins\/token-tree-usage-core\.mjs/);
});

test("[D007] doctor diagnostic installed-files and file-drift preserve lifecycle evidence", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const passing = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(passing.report.checks.find((entry) => entry.id === "installed-files").status, "pass");
  assert.equal(passing.report.checks.find((entry) => entry.id === "file-drift").status, "pass");

  fs.writeFileSync(path.join(fixture.targetRoot, "agents", "lead.md"), "changed\n");
  const drifted = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(drifted.report.checks.find((entry) => entry.id === "file-drift").status, "action-required");
});

test("[D008] doctor diagnostic permissions reports managed mode drift", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const passing = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(passing.report.checks.find((entry) => entry.id === "permissions").status, "pass");

  fs.chmodSync(path.join(fixture.targetRoot, "agents", "lead.md"), 0o600);
  const drifted = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(drifted.report.checks.find((entry) => entry.id === "permissions").status, "action-required");

  const preserved = preservedFixture(t);
  fs.chmodSync(path.join(preserved.targetRoot, "opencode.json"), 0o644);
  const preservedMode = await managerFixture(preserved.sourceRoot).run("doctor", { targetRoot: preserved.targetRoot });
  assert.equal(preservedMode.report.checks.find((entry) => entry.id === "permissions").status, "info");

  const state = await installedDoctorFixture(t);
  fs.chmodSync(path.join(state.targetRoot, ".oak", "manifest.json"), 0o644);
  const permissiveState = await state.manager.run("doctor", { targetRoot: state.targetRoot });
  assert.equal(permissiveState.report.checks.find((entry) => entry.id === "permissions").status, "action-required");
});

test("[D009] doctor diagnostic executable-scripts follows approved manifest modes", async (t) => {
  const sourceOnly = makeFixture(t);
  put(sourceOnly.sourceRoot, "agents/lead.md", "lead\n");
  put(path.join(sourceOnly.root, "repo"), "package.json", "{}\n");
  for (const relative of [
    "install.sh",
    "uninstall.sh",
    "upgrade.sh",
    "doctor.sh",
    "rollback.sh",
    "scripts/check.sh",
    "scripts/package-smoke.sh",
  ]) {
    put(path.join(sourceOnly.root, "repo"), relative, "#!/usr/bin/env bash\n", 0o755);
  }
  const sourceManager = managerFixture(sourceOnly.sourceRoot, {
    repositoryRoot: path.join(sourceOnly.root, "repo"),
  });
  const sourcePassing = await sourceManager.run("doctor", { targetRoot: sourceOnly.targetRoot });
  assert.equal(sourcePassing.report.checks.find((entry) => entry.id === "executable-scripts").status, "pass");
  fs.chmodSync(path.join(sourceOnly.root, "repo", "doctor.sh"), 0o644);
  const sourceBroken = await sourceManager.run("doctor", { targetRoot: sourceOnly.targetRoot });
  assert.equal(sourceBroken.report.checks.find((entry) => entry.id === "executable-scripts").status, "action-required");

  const fixture = await installedDoctorFixture(t, { executable: true });
  const passing = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(passing.report.checks.find((entry) => entry.id === "executable-scripts").status, "pass");

  fs.chmodSync(path.join(fixture.targetRoot, "scripts", "run.sh"), 0o644);
  const drifted = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(drifted.report.checks.find((entry) => entry.id === "executable-scripts").status, "action-required");
});

test("[D010] doctor diagnostic skill-registry is bounded and local", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const passing = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(passing.report.checks.find((entry) => entry.id === "skill-registry").status, "pass");

  const failingManager = managerFixture(fixture.sourceRoot, {
    commandRunner(command, args) {
      if (command === "opencode") return { status: 0, stdout: "1.18.4\n", stderr: "" };
      assert.equal(command, process.execPath);
      assert.equal(args.at(-1), "--check");
      return { status: 1, stdout: "", stderr: "registry-canary" };
    },
  });
  const failing = await failingManager.run("doctor", { targetRoot: fixture.targetRoot });
  assert.equal(failing.report.checks.find((entry) => entry.id === "skill-registry").status, "action-required");
  assert.equal(JSON.stringify(failing.report).includes("registry-canary"), false);
});

test("[D011] doctor diagnostic legacy-residue recognizes an unmanaged harness without mutation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  put(targetRoot, "AGENTS.md", "map\n");
  put(targetRoot, "opencode.json", '{"default_agent":"lead"}\n');
  fs.mkdirSync(path.join(targetRoot, "agents"), { recursive: true });
  fs.mkdirSync(path.join(targetRoot, "commands"), { recursive: true });
  const before = fs.readdirSync(targetRoot).sort();
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  const unmanaged = result.report.checks.find((entry) => entry.id === "legacy-residue");
  assert.equal(unmanaged.status, "action-required");
  assert.match(unmanaged.summary, /OAK did not install this configuration, so oak upgrade does not apply/);
  assert.match(unmanaged.action, /oak install --dry-run/);
  assert.deepEqual(fs.readdirSync(targetRoot).sort(), before);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak")), false);
});

test("[D012] doctor diagnostic CLI renders ordered findings and immediate actions", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const stdout = capture();
  const stderr = capture();
  const exitCode = await main(["doctor", "--target", fixture.targetRoot], {
    sourceRoot: fixture.sourceRoot,
    versionProvider: () => "1.0.27",
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: successfulDoctorCommand,
    nodeVersionProvider: () => "v24.14.1",
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(exitCode, 0);
  assert.match(stdout.read(), /^doctor: healthy;/);
  let previous = -1;
  for (const id of [
    "opencode-version",
    "node-version",
    "dependencies",
    "installed-files",
    "file-drift",
    "required-configuration",
    "optional-plugins",
    "plugin-entries",
    "permissions",
    "agent-permissions",
    "executable-scripts",
    "oak-command",
    "skill-registry",
    "compatibility",
    "legacy-residue",
  ]) {
    const index = stdout.read().indexOf(`] ${id}:`);
    assert.ok(index > previous, `${id} must appear in canonical order`);
    previous = index;
  }
  assert.match(stdout.read(), /^summary: pass=\d+ info=\d+ action-required=\d+ not-applicable=\d+$/m);
  assert.equal(stderr.read(), "");
});

test("[D013] doctor diagnostic never renders private subprocess or configuration material", async (t) => {
  const fixture = await installedDoctorFixture(t);
  const configPath = path.join(fixture.targetRoot, "opencode.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.unrelated_secret = "config-secret-canary";
  fs.writeFileSync(configPath, `${JSON.stringify(config)}\n`);
  const commandCanary = `${privatePathCanary} provider-canary model-canary stderr-canary`;
  const manager = managerFixture(fixture.sourceRoot, {
    commandRunner(command) {
      return command === "opencode"
        ? { status: 0, stdout: "1.18.4\n", stderr: commandCanary }
        : { status: 1, stdout: commandCanary, stderr: commandCanary };
    },
  });
  const result = await manager.run("doctor", { targetRoot: fixture.targetRoot });
  const serialized = JSON.stringify(result.report);
  for (const canary of ["config-secret-canary", privatePathCanary, "provider-canary", "model-canary", "stderr-canary"]) {
    assert.equal(serialized.includes(canary), false);
  }
});

test("[D014] actionable ordinary doctor leaves the complete target unchanged", async (t) => {
  const fixture = await installedDoctorFixture(t);
  put(fixture.targetRoot, "cli.json", `${JSON.stringify({ plugins: ["./plugins/token-tree-usage.tsx"] })}\n`);
  const before = snapshotTree(fixture.targetRoot);
  const result = await fixture.manager.run("doctor", { targetRoot: fixture.targetRoot });
  const after = snapshotTree(fixture.targetRoot);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(after, before);
  assert.equal(fs.existsSync(path.join(fixture.targetRoot, ".oak", "lock.json")), false);
});

test("[S020] CLI parsing, help, target precedence, and exit codes are deterministic", async (t) => {
  await t.test("explicit target wins without tilde expansion", () => {
    const parsed = parseCliArgs("install", ["--dry-run", "--target", "~/oak"]);
    assert.equal(parsed.dryRun, true);
    assert.equal(resolveTarget(parsed, { OPENCODE_CONFIG_DIR: "/env", HOME: "/home" }), "~/oak");
  });

  await t.test("environment target wins over HOME", () => {
    assert.equal(resolveTarget(parseCliArgs("doctor", []), {
      OPENCODE_CONFIG_DIR: "/env/config",
      HOME: "/home/user",
    }), "/env/config");
  });

  await t.test("HOME fallback is deterministic", () => {
    assert.equal(resolveTarget(parseCliArgs("rollback", []), { HOME: "/home/user" }), "/home/user/.config/opencode");
  });

  await t.test("empty configured target and missing HOME fail", () => {
    assert.throws(() => resolveTarget(parseCliArgs("install", []), {
      OPENCODE_CONFIG_DIR: "",
      HOME: "/home/user",
    }), /OPENCODE_CONFIG_DIR must not be empty/);
    assert.throws(() => resolveTarget(parseCliArgs("install", []), {}), /HOME is required/);
  });

  await t.test("command-specific flags are strict", () => {
    assert.equal(parseCliArgs("install", ["--force"]).force, true);
    assert.equal(parseCliArgs("uninstall", ["--yes"]).yes, true);
    assert.equal(parseCliArgs("doctor", ["--accept-preserved", "opencode.json"]).acceptPreserved, "opencode.json");
    assert.throws(() => parseCliArgs("upgrade", ["--force"]), /not valid for upgrade/);
    assert.throws(() => parseCliArgs("install", ["--yes"]), /not valid for install/);
    assert.throws(() => parseCliArgs("doctor", ["--target"]), /--target requires a path/);
    assert.throws(() => parseCliArgs("doctor", ["--wat"]), /Unknown argument/);
  });

  await t.test("help returns zero and invalid invocation returns two", async () => {
    const stdout = capture();
    const stderr = capture();
    assert.equal(await main(["install", "--help"], { stdout: stdout.stream, stderr: stderr.stream }), 0);
    assert.match(stdout.read(), /^Usage: \.\/install\.sh/);
    assert.equal(stderr.read(), "");

    const invalidError = capture();
    assert.equal(await main(["upgrade", "--force"], { stdout: capture().stream, stderr: invalidError.stream }), 2);
    assert.match(invalidError.read(), /not valid for upgrade/);
  });

  await t.test("all public wrappers are thin and propagate deterministic CLI exits", () => {
    const usages = {
      install: "Usage: ./install.sh [--dry-run] [--force] [--target PATH]",
      upgrade: "Usage: ./upgrade.sh [--dry-run] [--keep FILE]... [--target PATH]",
      doctor: "Usage: ./doctor.sh [--accept-preserved PATH] [--target PATH]",
      uninstall: "Usage: ./uninstall.sh [--dry-run] [--yes] [--target PATH]",
      rollback: "Usage: ./rollback.sh [--dry-run] [--target PATH]",
    };
    for (const [command, usage] of Object.entries(usages)) {
      const wrapper = path.join(REPOSITORY_ROOT, `${command}.sh`);
      const help = spawnSync(wrapper, ["--help"], { cwd: REPOSITORY_ROOT, encoding: "utf8" });
      assert.equal(help.status, 0, `${command} help`);
      assert.equal(help.stdout.trim(), usage);
      const invalid = spawnSync(wrapper, ["--unknown"], { cwd: REPOSITORY_ROOT, encoding: "utf8" });
      assert.equal(invalid.status, 2, `${command} invalid exit`);
      const body = fs.readFileSync(wrapper, "utf8");
      assert.match(body, new RegExp(`manage-installation\\.mjs" ${command} "\\$@"`));
      assert.equal(body.includes("manifest.json"), false);
    }
  });
});

test("[S019] source symlinks are rejected without being followed", (t) => {
  const { sourceRoot } = makeFixture(t);
  fs.writeFileSync(path.join(sourceRoot, "real.md"), "safe");
  fs.symlinkSync("real.md", path.join(sourceRoot, "linked.md"));
  assert.throws(() => inventorySource(sourceRoot), /symlink.*linked\.md/i);
});

test("[S033] source inventory is sorted and preserves executable modes", (t) => {
  const { sourceRoot } = makeFixture(t);
  fs.mkdirSync(path.join(sourceRoot, "scripts"));
  fs.writeFileSync(path.join(sourceRoot, "z.md"), "z");
  fs.writeFileSync(path.join(sourceRoot, "scripts", "run.sh"), "#!/bin/sh\n");
  fs.mkdirSync(path.join(sourceRoot, "node_modules", ".bin"), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, "node_modules", "package.js"), "ignored");
  fs.symlinkSync("../package.js", path.join(sourceRoot, "node_modules", ".bin", "package"));
  fs.chmodSync(path.join(sourceRoot, "z.md"), 0o640);
  fs.chmodSync(path.join(sourceRoot, "scripts", "run.sh"), 0o751);

  const inventory = inventorySource(sourceRoot);
  assert.deepEqual(inventory.entries.map((entry) => [entry.path, entry.mode]), [
    ["scripts/run.sh", 0o751],
    ["z.md", 0o640],
  ]);
  assert.match(inventory.entries[0].sha256, /^[0-9a-f]{64}$/);
  assert.match(inventory.payloadSha256, /^[0-9a-f]{64}$/);
  assert.equal(inventory.entries.some((entry) => entry.path.startsWith("node_modules/")), false);
});

test("[S061] every source payload entry under the reserved .oak namespace is rejected", (t) => {
  const { sourceRoot } = makeFixture(t);
  fs.mkdirSync(path.join(sourceRoot, ".oak"));
  fs.writeFileSync(path.join(sourceRoot, ".oak", "manifest.json"), "{}");
  assert.throws(() => inventorySource(sourceRoot), /reserved.*\.oak/i);
});

test("[S063] target equal to repository root is rejected", (t) => {
  const { root, sourceRoot } = makeFixture(t);
  const repositoryRoot = path.dirname(sourceRoot);
  assert.throws(() => assertSafeTarget({ targetRoot: repositoryRoot, repositoryRoot, sourceRoot }), /repository/i);
});

test("[S064] target ancestor of repository root is rejected", (t) => {
  const { root, sourceRoot } = makeFixture(t);
  assert.throws(() => assertSafeTarget({ targetRoot: root, repositoryRoot: path.dirname(sourceRoot), sourceRoot }), /repository/i);
});

test("[S065] target descendant of repository root is rejected", (t) => {
  const { sourceRoot } = makeFixture(t);
  const repositoryRoot = path.dirname(sourceRoot);
  assert.throws(() => assertSafeTarget({ targetRoot: path.join(repositoryRoot, "target"), repositoryRoot, sourceRoot }), /repository/i);
});

test("[S066] target related to source payload is rejected", (t) => {
  const { sourceRoot } = makeFixture(t);
  const repositoryRoot = path.dirname(sourceRoot);
  assert.throws(() => assertSafeTarget({ targetRoot: path.join(sourceRoot, "nested"), repositoryRoot, sourceRoot }), /source payload/i);
});

test("[S067] normalization cannot hide a dangerous target relationship", (t) => {
  const { sourceRoot } = makeFixture(t);
  const repositoryRoot = path.dirname(sourceRoot);
  const disguised = path.join(repositoryRoot, "outside", "..", "opencode", "nested");
  assert.throws(() => assertSafeTarget({ targetRoot: disguised, repositoryRoot, sourceRoot }), /source payload/i);
  assert.throws(() => normalizeManagedPath("agents/../secrets.md"), /normalized/i);
});

test("[S014] manifest validation rejects malformed and ambiguous ownership state", () => {
  assert.throws(() => validateManifest({}), /manifest/);
  assert.throws(() => validateManifest(validManifest({ schema_version: 2 })), /schema_version/);
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: "agents/lead.md", sha256: HASH_A, mode: 0o644 },
    { path: "agents/lead.md", sha256: HASH_A, mode: 0o644 },
  ] })), /duplicate/i);
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: "z.md", sha256: HASH_A, mode: 0o644 },
    { path: "a.md", sha256: HASH_A, mode: 0o644 },
  ] })), /sorted/i);
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: "opencode.json", sha256: HASH_A, mode: 0o644 },
  ] })), /overlap/i);
  assert.throws(() => validateManifest({ ...validManifest(), extra: true }), /unknown field/i);
});

test("[S046] persisted modes outside 0000 through 0777 fail closed", () => {
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: "agents/lead.md", sha256: HASH_A, mode: 0o1000 },
  ] })), /mode/i);
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: "agents/lead.md", sha256: HASH_A, mode: 420.5 },
  ] })), /mode/i);
});

test("[S062] manifest ownership cannot include the reserved .oak namespace", () => {
  assert.throws(() => validateManifest(validManifest({ owned_files: [
    { path: ".oak/manifest.json", sha256: HASH_A, mode: 0o600 },
  ] })), /reserved.*\.oak/i);
});

test("[S124] partial merge acknowledgement fails manifest validation", () => {
  const manifest = validManifest();
  manifest.preserved_files[0].merge_acknowledgement = { target_sha256: HASH_A };
  assert.throws(() => validateManifest(manifest), /merge_acknowledgement/i);
});

test("[S125] accept-preserved rejects acknowledgement tuples that differ from next baselines", () => {
  const transaction = validAcknowledgementTransaction();
  transaction.next_manifest.preserved_files[0].merge_acknowledgement.target_mode = 0o644;
  transaction.next_manifest_sha256 = manifestDigest(transaction.next_manifest);
  assert.throws(() => validateTransaction(transaction), /acknowledgement.*baseline/i);
});

test("[S128] canonical manifest bytes are stable, sorted, and newline terminated", () => {
  const manifest = validManifest();
  validateManifest(manifest);
  const first = canonicalManifestBytes(manifest);
  const second = canonicalManifestBytes(structuredClone(manifest));
  assert.deepEqual(first, second);
  assert.equal(first.at(-1), 0x0a);
  assert.equal(first.includes(Buffer.from("\n ")), false);
});

test("[S072] adopt is forbidden in transaction operations", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "adopt", path: "agents/a.md", before_sha256: null, before_mode: null,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: null,
  } })), /operation kind/i);
});

test("[S073] preserve is forbidden in transaction operations", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "preserve", path: "agents/a.md", before_sha256: null, before_mode: null,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: null,
  } })), /operation kind/i);
});

test("[S074] add cannot carry a backup", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "add", path: "agents/a.md", before_sha256: null, before_mode: null,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: "files/000000",
  } })), /add.*backup/i);
});

test("[S075] update requires a valid backup", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "update", path: "agents/a.md", before_sha256: HASH_B, before_mode: 0o600,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: null,
  } })), /update.*backup/i);
});

test("[S076] remove requires a valid backup", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "remove", path: "agents/a.md", before_sha256: HASH_B, before_mode: 0o600,
    after_sha256: null, after_mode: null, backup_path: null,
  } })), /remove.*backup/i);
});

test("[S085] add requires an absent before-state", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "add", path: "agents/a.md", before_sha256: HASH_B, before_mode: 0o600,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: null,
  } })), /add.*before/i);
});

test("[S086] remove requires an absent after-state", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "remove", path: "agents/a.md", before_sha256: HASH_B, before_mode: 0o600,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: "files/000000",
  } })), /remove.*after/i);
});

test("[S087] update requires complete before and after pairs", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "update", path: "agents/a.md", before_sha256: HASH_B, before_mode: null,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: "files/000000",
  } })), /hash and mode/i);
});

test("[S088] every operation hash and mode form an inseparable pair", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "add", path: "agents/a.md", before_sha256: null, before_mode: null,
    after_sha256: HASH_A, after_mode: null, backup_path: null,
  } })), /hash and mode/i);
});

test("[S089] unknown journal operation kinds fail closed", () => {
  assert.throws(() => validateTransaction(validTransaction({ operation: {
    kind: "copy", path: "agents/a.md", before_sha256: null, before_mode: null,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: null,
  } })), /operation kind/i);
});

test("[S095] install transaction requires null previous and complete next manifest", () => {
  assert.doesNotThrow(() => validateTransaction(validTransaction({ command: "install" })));
});

test("[S096] uninstall transaction requires complete previous and null next manifest", () => {
  assert.doesNotThrow(() => validateTransaction(validTransaction({ command: "uninstall" })));
});

test("[S097] manifest objects cannot be paired with null digests", () => {
  const transaction = validTransaction({ command: "upgrade" });
  transaction.previous_manifest_sha256 = null;
  assert.throws(() => validateTransaction(transaction), /previous_manifest_sha256/i);
});

test("[S098] null manifests cannot be paired with non-null digests", () => {
  const transaction = validTransaction({ command: "install" });
  transaction.previous_manifest_sha256 = HASH_A;
  assert.throws(() => validateTransaction(transaction), /previous_manifest_sha256/i);
});

test("[S129] an empty object never represents an absent manifest", () => {
  const transaction = validTransaction({ command: "install" });
  transaction.previous_manifest = {};
  assert.throws(() => validateTransaction(transaction), /previous_manifest/i);
});

test("[S130] both transaction manifests cannot be null", () => {
  const transaction = validTransaction({ command: "uninstall" });
  transaction.previous_manifest = null;
  transaction.previous_manifest_sha256 = null;
  assert.throws(() => validateTransaction(transaction), /presence/i);
});

test("[S134] upgrade accepts only two complete matching manifests", () => {
  assert.doesNotThrow(() => validateTransaction(validTransaction({ command: "upgrade" })));
});

test("[S135] accept-preserved accepts valid complete matching manifests", () => {
  assert.doesNotThrow(() => validateTransaction(validAcknowledgementTransaction()));
});

test("[S136] every transaction command rejects undeclared manifest presence pairs", () => {
  for (const command of ["install", "upgrade", "accept-preserved", "uninstall"]) {
    const transaction = validTransaction({ command });
    transaction.previous_manifest = null;
    transaction.previous_manifest_sha256 = null;
    transaction.next_manifest = null;
    transaction.next_manifest_sha256 = null;
    assert.throws(() => validateTransaction(transaction), /presence/i);
  }
});

test("[S003] initial install preserves differing protected configuration", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "opencode.json", "source\n");
  const user = put(targetRoot, "opencode.json", "user\n", 0o600);
  const plan = planFixture("install", sourceRoot, targetRoot);
  assert.equal(plan.blockers.length, 0);
  assert.deepEqual(plan.entries.map(({ kind, path: entryPath }) => [kind, entryPath]), [["preserve", "opencode.json"]]);
  assert.equal(plan.nextManifest.preserved_files[0].observed_sha256, user.sha256);
  assert.equal(plan.nextManifest.preserved_files[0].reason, "preexisting-user-file");
});

test("[S004] arbitrary unrelated target files and directory modes remain untouched", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  put(targetRoot, "notes/private.txt", "mine\n");
  fs.chmodSync(targetRoot, 0o750);
  const plan = planFixture("install", sourceRoot, targetRoot);
  assert.equal(plan.entries.some((entry) => entry.path === "notes/private.txt"), false);
  assert.equal((await managerFixture(sourceRoot).run("install", { targetRoot })).exitCode, 0);
  assert.equal(fs.statSync(targetRoot).mode & 0o777, 0o750);
  assert.equal(fs.readFileSync(path.join(targetRoot, "notes/private.txt"), "utf8"), "mine\n");
});

test("[S005] an unowned differing managed collision blocks the whole install", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "source\n");
  put(targetRoot, "agents/lead.md", "user\n");
  const before = fs.readFileSync(path.join(targetRoot, "agents/lead.md"));
  const plan = planFixture("install", sourceRoot, targetRoot);
  assert.deepEqual(plan.blockers.map((entry) => entry.classification), ["unowned-conflict"]);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, "agents/lead.md")), before);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak")), false);
});

test("[S007] exact initial matches are adopted without a file operation", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const existing = put(targetRoot, "agents/lead.md", "same\n", 0o640);
  put(sourceRoot, "agents/lead.md", "same\n", 0o640);
  const plan = planFixture("install", sourceRoot, targetRoot);
  assert.equal(plan.entries[0].kind, "adopt");
  assert.deepEqual(plan.operations, []);
  assert.deepEqual(plan.nextManifest.owned_files, [existing]);
});

test("[S008] upgrade plans sorted add, update, and remove operations", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const oldUpdate = put(targetRoot, "agents/update.md", "old\n");
  const oldRemove = put(targetRoot, "agents/remove.md", "remove\n");
  const newUpdate = put(sourceRoot, "agents/update.md", "new\n");
  const newAdd = put(sourceRoot, "agents/add.md", "add\n");
  persistManifest(targetRoot, validManifest({
    payload_sha256: HASH_A,
    owned_files: [oldRemove, oldUpdate],
    preserved_files: [],
  }));
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.equal(plan.blockers.length, 0);
  assert.deepEqual(plan.operations.map(({ kind, path: entryPath }) => [kind, entryPath]), [
    ["add", newAdd.path],
    ["remove", oldRemove.path],
    ["update", newUpdate.path],
  ]);
});

test("[S009] modified owned files block every otherwise-safe upgrade operation", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const installed = put(targetRoot, "agents/lead.md", "installed\n");
  persistManifest(targetRoot, validManifest({ owned_files: [installed], preserved_files: [] }));
  put(sourceRoot, "agents/lead.md", "new\n");
  put(sourceRoot, "agents/other.md", "other\n");
  fs.writeFileSync(path.join(targetRoot, "agents/lead.md"), "user edit\n");
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.deepEqual(plan.blockers.map((entry) => entry.classification), ["owned-modified"]);
  assert.equal(plan.canApply, false);
});

test("[S010] modified obsolete owned files block upgrade", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const installed = put(targetRoot, "agents/old.md", "installed\n");
  persistManifest(targetRoot, validManifest({ owned_files: [installed], preserved_files: [] }));
  fs.writeFileSync(path.join(targetRoot, "agents/old.md"), "user edit\n");
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.deepEqual(plan.blockers.map((entry) => entry.classification), ["obsolete-modified"]);
});

test("[S024] upgrade leaves an exact pre-existing new path user-owned", (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const exact = put(sourceRoot, "agents/new.md", "same\n");
  put(targetRoot, "agents/new.md", "same\n");
  persistManifest(targetRoot, validManifest({ owned_files: [], preserved_files: [] }));
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.equal(plan.entries[0].kind, "preserve");
  assert.equal(plan.nextManifest.preserved_files[0].reason, "preexisting-exact-match");
  assert.equal(plan.nextManifest.preserved_files[0].source_sha256, exact.sha256);
});

test("[S001] clean install dry-run performs zero writes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot, dryRun: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.plan.operations.length, 1);
  assert.equal(fs.existsSync(targetRoot), false);
});

test("[V012] initial install persists kit version in active and rollback manifests", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 0);
  const active = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  const rollback = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json"), "utf8"));
  assert.equal(active.kit_version, "1.0.27");
  assert.equal(rollback.next_manifest.kit_version, "1.0.27");
});

test("[V013] install dry-run reports kit version and leaves target absent", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot, dryRun: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.plan.nextManifest.kit_version, "1.0.27");
  assert.equal(fs.existsSync(targetRoot), false);
});

test("[V014] manifest kit version is required and canonical", () => {
  const missing = validManifest();
  delete missing.kit_version;
  assert.throws(() => validateManifest(missing), /kit_version/i);
  for (const kitVersion of ["v1.0.27", "01.0.27", "1.0.27-rc.1", "1.0"]) {
    assert.throws(() => validateManifest(validManifest({ kit_version: kitVersion })), /version/i);
  }
});

test("[V015] manifest digest includes kit version", () => {
  assert.notEqual(
    manifestDigest(validManifest({ kit_version: "1.0.26" })),
    manifestDigest(validManifest({ kit_version: "1.0.27" })),
  );
});

test("release provenance is optional for old state and bound to new payloads", async (t) => {
  const provenance = {
    source_commit: COMMIT_A,
    public_commit: COMMIT_B,
    kit_version: "1.0.27",
    payload_sha256: HASH_A,
    checks_result: "passed",
  };
  validateReleaseProvenance(provenance, { kitVersion: "1.0.27", payloadSha256: HASH_A });
  validateManifest(validManifest({ release_provenance: provenance }));
  assert.throws(() => validateManifest(validManifest({
    release_provenance: { ...provenance, payload_sha256: HASH_B },
  })), /payload_sha256 does not match manifest/i);
  assert.throws(() => validateManifest(validManifest({
    release_provenance: { ...provenance, checks_result: "failed" },
  })), /checks_result/i);

  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot, {
    releaseProvenance: {
      source_commit: COMMIT_A,
      public_commit: COMMIT_B,
      checks_result: "passed",
    },
  }).run("install", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.plan.nextManifest.release_provenance, {
    ...provenance,
    payload_sha256: result.plan.nextManifest.payload_sha256,
  });
});

test("[V016] a newer source version commits a manifest-only upgrade", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("install", { targetRoot });

  const result = await managerFixture(sourceRoot).run("upgrade", { targetRoot });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.transaction.operations, []);
  assert.equal(result.plan.hasWork, true);
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(manifest.kit_version, "1.0.27");
});

test("[V017] equal version and payload is a no-op", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));

  const result = await manager.run("upgrade", { targetRoot });

  assert.equal(result.exitCode, 0);
  assert.equal(result.plan.hasWork, false);
  assert.equal(result.transaction, undefined);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
});

test("[V018] equal version with different payload blocks before writes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "old\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const manifestPath = path.join(targetRoot, ".oak", "manifest.json");
  const rollbackPath = path.join(targetRoot, ".oak", "rollback", "transaction.json");
  const beforeManifest = fs.readFileSync(manifestPath);
  const beforeRollback = fs.readFileSync(rollbackPath);
  put(sourceRoot, "agents/lead.md", "new\n");

  const result = await manager.run("upgrade", { targetRoot });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.plan.blockers.map((entry) => entry.classification), ["same-version-different-payload"]);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "old\n");
  assert.deepEqual(fs.readFileSync(manifestPath), beforeManifest);
  assert.deepEqual(fs.readFileSync(rollbackPath), beforeRollback);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "lock.json")), false);
});

test("[V019] an older source version blocks before writes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot).run("install", { targetRoot });
  const manifestPath = path.join(targetRoot, ".oak", "manifest.json");
  const before = fs.readFileSync(manifestPath);

  const result = await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("upgrade", { targetRoot });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.plan.blockers.map((entry) => entry.classification), ["source-older"]);
  assert.deepEqual(fs.readFileSync(manifestPath), before);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "lock.json")), false);
});

test("[V021] doctor reports deterministic version states with additive safe fields", async (t) => {
  const cases = [
    { name: "current", installed: "1.0.27", source: "1.0.27", mutateSource: false, exitCode: 0 },
    { name: "upgrade-available", installed: "1.0.26", source: "1.0.27", mutateSource: false, exitCode: 1 },
    { name: "source-older", installed: "1.0.27", source: "1.0.26", mutateSource: false, exitCode: 1 },
    { name: "same-version-different-payload", installed: "1.0.27", source: "1.0.27", mutateSource: true, exitCode: 1 },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async (child) => {
      const { sourceRoot, targetRoot } = makeFixture(child);
      put(sourceRoot, "agents/lead.md", "old\n");
      await managerFixture(sourceRoot, { versionProvider: () => scenario.installed }).run("install", { targetRoot });
      if (scenario.mutateSource) put(sourceRoot, "agents/lead.md", "new\n");

      const result = await managerFixture(sourceRoot, { versionProvider: () => scenario.source }).run("doctor", { targetRoot });

      assert.equal(result.exitCode, scenario.exitCode);
      assert.equal(result.report.sourceVersion, scenario.source);
      assert.equal(result.report.installedVersion, scenario.installed);
      assert.equal(result.report.versionState, scenario.name);
      for (const key of ["manifest", "blockers", "warnings", "activeTransaction", "activeLock", "rollbackAvailable", "cleanupResidue"]) {
        assert.ok(Object.hasOwn(result.report, key), `missing safe report key ${key}`);
      }
    });
  }

  await t.test("invalid-version-state", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    put(sourceRoot, "agents/lead.md", "lead\n");
    await managerFixture(sourceRoot).run("install", { targetRoot });
    const result = await managerFixture(sourceRoot, { versionProvider: () => "v1.0.27" }).run("doctor", { targetRoot });
    assert.equal(result.exitCode, 2);
    assert.equal(result.report.sourceVersion, null);
    assert.equal(result.report.installedVersion, "1.0.27");
    assert.equal(result.report.versionState, "invalid-version-state");
  });
});

test("[V022] doctor distinguishes absent from present invalid manifests", async (t) => {
  await t.test("absent", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    put(sourceRoot, "agents/lead.md", "lead\n");
    const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
    assert.equal(result.exitCode, 1);
    assert.equal(result.report.manifest, "absent");
    assert.equal(result.report.sourceVersion, "1.0.27");
    assert.equal(result.report.installedVersion, null);
    assert.equal(result.report.versionState, "not-installed");
  });

  for (const [name, bytes] of [["malformed", "{bad\n"], ["invalid-version", `${JSON.stringify(validManifest({ kit_version: "v1.0.27" }))}\n`]]) {
    await t.test(name, async (child) => {
      const { sourceRoot, targetRoot } = makeFixture(child);
      put(sourceRoot, "agents/lead.md", "lead\n");
      fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
      fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), bytes);
      const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
      assert.equal(result.exitCode, 2);
      assert.equal(result.report.manifest, "invalid");
      assert.equal(result.report.sourceVersion, "1.0.27");
      assert.equal(result.report.installedVersion, null);
      assert.equal(result.report.versionState, "invalid-version-state");
      assert.notEqual(result.report.versionState, "not-installed");
    });
  }
});

test("[V020] acknowledgement cannot bypass a newer source transition", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const source = put(sourceRoot, "opencode.json", "source\n");
  const target = put(targetRoot, "opencode.json", "user\n", 0o600);
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("install", { targetRoot });
  const manifestPath = path.join(targetRoot, ".oak", "manifest.json");
  const before = fs.readFileSync(manifestPath);
  const output = capture();

  const result = await managerFixture(sourceRoot, {
    stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: output.stream,
  }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });

  assert.equal(result.exitCode, 1);
  assert.equal(result.versionState, "upgrade-available");
  assert.equal(output.read(), "");
  assert.deepEqual(fs.readFileSync(manifestPath), before);
});

test("[V023] version upgrade snapshots record both identities", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("install", { targetRoot });
  const result = await managerFixture(sourceRoot).run("upgrade", { targetRoot });
  const rollback = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json"), "utf8"));

  assert.equal(result.transaction.previous_manifest.kit_version, "1.0.26");
  assert.equal(result.transaction.next_manifest.kit_version, "1.0.27");
  assert.equal(rollback.previous_manifest.kit_version, "1.0.26");
  assert.equal(rollback.next_manifest.kit_version, "1.0.27");
});

test("[V024] rollback restores the previous kit version", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("install", { targetRoot });
  await managerFixture(sourceRoot).run("upgrade", { targetRoot });

  const result = await managerFixture(sourceRoot).run("rollback", { targetRoot });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));

  assert.equal(result.exitCode, 0);
  assert.equal(manifest.kit_version, "1.0.26");
});

test("[V025] rollback of the initial versioned install restores manifest absence", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });

  assert.equal((await manager.run("rollback", { targetRoot })).exitCode, 0);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "manifest.json")), false);
});

test("[V026] interrupted recovery uses journal versions when the provider changes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.26" }).run("install", { targetRoot });
  const interrupted = await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-journal-create") throw new Error("crash"); },
  }).run("upgrade", { targetRoot });
  assert.equal(interrupted.exitCode, 2);

  const recovered = await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("rollback", { targetRoot });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(recovered.exitCode, 0);
  assert.equal(manifest.kit_version, "1.0.26");
});

test("[V027] corrupt version state remains fail-closed across diagnostics and recovery", async (t) => {
  await t.test("doctor retains lock evidence", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    put(sourceRoot, "agents/lead.md", "lead\n");
    fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
    fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), `${JSON.stringify(validManifest({ kit_version: "v1.0.27" }))}\n`);
    fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), `${JSON.stringify({
      transaction_id: "tx-live", pid: process.pid, command: "upgrade", created_at: "2026-07-20T00:00:00.000Z",
    })}\n`);
    const result = await managerFixture(sourceRoot, { pidProbe: () => ({ alive: true }) }).run("doctor", { targetRoot });
    assert.equal(result.exitCode, 2);
    assert.equal(result.report.versionState, "invalid-version-state");
    assert.ok(result.report.activeLock);
  });

  await t.test("rollback rejects a version-corrupted journal digest", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    put(sourceRoot, "agents/lead.md", "lead\n");
    const manager = managerFixture(sourceRoot);
    await manager.run("install", { targetRoot });
    const transactionPath = path.join(targetRoot, ".oak", "rollback", "transaction.json");
    const transaction = JSON.parse(fs.readFileSync(transactionPath, "utf8"));
    transaction.next_manifest.kit_version = "1.0.26";
    fs.writeFileSync(transactionPath, `${JSON.stringify(transaction)}\n`);
    const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));
    const result = await manager.run("rollback", { targetRoot });
    assert.equal(result.exitCode, 2);
    assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
  });

  await t.test("unsafe target state is not mislabeled as a version error", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    const owned = put(sourceRoot, "agents/lead.md", "lead\n");
    persistManifest(targetRoot, validManifest({
      payload_sha256: inventorySource(sourceRoot).payloadSha256,
      owned_files: [owned],
      preserved_files: [],
    }));
    fs.mkdirSync(path.join(targetRoot, "agents"), { recursive: true });
    fs.symlinkSync(path.join(sourceRoot, "agents", "lead.md"), path.join(targetRoot, "agents", "lead.md"));
    const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
    assert.equal(result.exitCode, 2);
    assert.match(result.error.message, /symlink/i);
    assert.equal(result.report, undefined);
  });

  await t.test("source provider I/O failure remains a generic error", async (child) => {
    const { sourceRoot, targetRoot } = makeFixture(child);
    put(sourceRoot, "agents/lead.md", "lead\n");
    await managerFixture(sourceRoot).run("install", { targetRoot });
    const ioError = Object.assign(new Error("source read failed"), { code: "EACCES" });
    const result = await managerFixture(sourceRoot, { versionProvider() { throw ioError; } }).run("doctor", { targetRoot });
    assert.equal(result.exitCode, 2);
    assert.equal(result.error, ioError);
    assert.equal(result.report, undefined);
  });
});

test("[S002] clean install writes owned files and a valid sorted manifest", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const lead = put(sourceRoot, "agents/lead.md", "lead\n", 0o640);
  put(sourceRoot, "commands/feature.md", "feature\n", 0o644);
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "lead\n");
  assert.equal(fs.statSync(path.join(targetRoot, "agents/lead.md")).mode & 0o777, 0o640);
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  validateManifest(manifest);
  assert.deepEqual(manifest.owned_files.map((entry) => entry.path), ["agents/lead.md", "commands/feature.md"]);
  assert.equal(manifest.owned_files[0].sha256, lead.sha256);
});

test("[S006] initial force captures rollback bytes before replacement", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old-secret\n", 0o600);
  const result = await managerFixture(sourceRoot).run("install", { targetRoot, force: true });
  assert.equal(result.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "new\n");
  const journal = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json"), "utf8"));
  assert.equal(journal.operations[0].kind, "update");
  assert.equal(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", journal.operations[0].backup_path), "utf8"), "old-secret\n");
});

test("[S011] uninstall removes unchanged owned files and preserves later user edits", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/keep.md", "original\n");
  put(sourceRoot, "agents/remove.md", "remove\n");
  const manager = managerFixture(sourceRoot);
  assert.equal((await manager.run("install", { targetRoot })).exitCode, 0);
  fs.writeFileSync(path.join(targetRoot, "agents/keep.md"), "user edit\n");
  assert.equal((await manager.run("uninstall", { targetRoot, yes: true })).exitCode, 0);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/keep.md"), "utf8"), "user edit\n");
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/remove.md")), false);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "manifest.json")), false);
});

test("[S012] one committed rollback reverses install, upgrade, and uninstall", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "v1\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  assert.equal((await manager.run("rollback", { targetRoot })).exitCode, 0);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), false);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "manifest.json")), false);

  await manager.run("install", { targetRoot });
  fs.writeFileSync(path.join(sourceRoot, "agents/lead.md"), "v2\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "v2\n");
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "v1\n");

  await manager.run("uninstall", { targetRoot, yes: true });
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "v1\n");
});

test("[S015] simulated interruption leaves a valid recoverable journal", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-journal-create") throw new Error("simulated crash"); },
  });
  const result = await manager.run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  const journal = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "transaction.json"), "utf8"));
  validateTransaction(journal);
  assert.equal(journal.status, "planned");
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "lock.json")), true);
});

test("[S016] rollback recovers an interrupted forward operation to exact pre-state", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-journal-create") throw new Error("simulated crash"); },
  }).run("install", { targetRoot });

  const result = await managerFixture(sourceRoot).run("rollback", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), false);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "transaction.json")), false);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "lock.json")), false);
});

// OAK 2 files break an OpenCode 1 setup, so install and upgrade check the runtime before anything else.
test("install and upgrade refuse an unsupported OpenCode before changing anything", async (t) => {
  const runners = {
    "OpenCode 1": [() => ({ status: 0, stdout: "1.19.6\n", stderr: "" }), /OpenCode 1\.19\.6 is OpenCode 1[\s\S]*opencode-agent-orchestration-kit@1/],
    "OpenCode 2.5.1": [() => ({ status: 0, stdout: "opencode v2.5.1\n", stderr: "" }), /OpenCode 2\.5\.1 is outside the range/],
    "OpenCode 3": [() => ({ status: 0, stdout: "opencode v3.0.0\n", stderr: "" }), /OpenCode 3\.0\.0 is outside the range/],
    "no binary": [() => ({ status: null, error: Object.assign(new Error("spawn opencode ENOENT"), { code: "ENOENT" }) }), /could not read the OpenCode version/],
    "failing binary": [() => ({ status: 1, stdout: "", stderr: "crash" }), /could not read the OpenCode version/],
    "unreadable banner": [() => ({ status: 0, stdout: "opencode dev\n", stderr: "" }), /could not read the OpenCode version/],
    "two versions": [() => ({ status: 0, stdout: "opencode v2.6.7\n1.18.4\n", stderr: "" }), /could not read the OpenCode version/],
    "a version and more text": [() => ({ status: 0, stdout: "opencode v2.6.7\nupdate available\n", stderr: "" }), /could not read the OpenCode version/],
    "runner throws": [() => { throw new Error("timeout"); }, /could not read the OpenCode version/],
  };
  for (const [label, [commandRunner, message]] of Object.entries(runners)) {
    await t.test(label, async (child) => {
      const fixture = makeFixture(child);
      put(fixture.sourceRoot, "agents/lead.md", "lead\n");
      let version = "2.0.0";
      const cli = async (args, runner) => {
        const stdout = capture();
        const stderr = capture();
        const code = await main([...args, "--target", fixture.targetRoot], {
          sourceRoot: fixture.sourceRoot,
          versionProvider: () => version,
          compatibilityProvider: () => doctorCompatibility(),
          commandRunner: runner,
          stdout: stdout.stream,
          stderr: stderr.stream,
        });
        return { code, stdout: stdout.read(), stderr: stderr.read() };
      };
      for (const args of [["install"], ["install", "--dry-run"], ["install", "--force"]]) {
        const refused = await cli(args, commandRunner);
        assert.equal(refused.code, 1, args.join(" "));
        assert.match(refused.stderr, message);
        assert.match(refused.stderr, /needs OpenCode >=2\.6\.0 <3\.0\.0\. Nothing was changed\./);
        // The guide is named by its path in the installed package, wherever npm put it.
        assert.ok(refused.stderr.includes(`Migration guide: ${path.join(path.dirname(fixture.sourceRoot), "docs", "opencode-v2.md")}`));
        assert.equal(fs.existsSync(fixture.targetRoot), false, "the target directory is not created");
      }
      // An existing installation is left byte for byte, with no lock.
      assert.equal((await cli(["install"], successfulDoctorCommand)).code, 0);
      put(fixture.sourceRoot, "agents/lead.md", "lead v2\n");
      version = "2.0.1";
      const before = snapshotTree(fixture.targetRoot);
      for (const args of [["upgrade"], ["upgrade", "--dry-run"]]) {
        const refused = await cli(args, commandRunner);
        assert.equal(refused.code, 1, args.join(" "));
        assert.match(refused.stderr, message);
        assert.deepEqual(snapshotTree(fixture.targetRoot), before);
      }
      // Leaving OAK is never blocked: uninstall and rollback do not ask OpenCode.
      assert.equal((await cli(["upgrade"], successfulDoctorCommand)).code, 0);
      assert.equal((await cli(["rollback"], commandRunner)).code, 0);
      assert.equal(fs.readFileSync(path.join(fixture.targetRoot, "agents", "lead.md"), "utf8"), "lead\n");
      assert.equal((await cli(["uninstall", "--yes"], commandRunner)).code, 0);
    });
  }
});

test("install accepts the minimum supported OpenCode", async (t) => {
  const fixture = makeFixture(t);
  put(fixture.sourceRoot, "agents/lead.md", "lead\n");
  const code = await main(["install", "--target", fixture.targetRoot], {
    sourceRoot: fixture.sourceRoot,
    versionProvider: () => "2.0.0",
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: () => ({ status: 0, stdout: "opencode v2.6.0\n", stderr: "" }),
    stdout: capture().stream,
    stderr: capture().stream,
  });
  assert.equal(code, 0);
});

test("install names no dependency step", async (t) => {
  const fixture = makeFixture(t);
  put(fixture.sourceRoot, "agents/lead.md", "lead\n");
  const stdout = capture();
  const code = await main(["install", "--target", fixture.targetRoot], {
    sourceRoot: fixture.sourceRoot,
    versionProvider: () => "1.0.0",
    compatibilityProvider: () => doctorCompatibility(),
    commandRunner: successfulDoctorCommand,
    stdout: stdout.stream,
    stderr: capture().stream,
  });
  assert.equal(code, 0);
  assert.match(stdout.read(), /^next: start OpenCode/m);
  assert.doesNotMatch(stdout.read(), /npm/);
});

// An installation of 1.0.27 whose source has moved on to 1.0.28, driven through
// the CLI. `lead.md` and `designer.md` change in the kit; `stable.md` does not.
async function customisedFixture(t, files = {}) {
  const fixture = makeFixture(t);
  const { sourceRoot, targetRoot } = fixture;
  let version = "1.0.27";
  for (const name of ["designer", "lead", "stable"]) put(sourceRoot, `agents/${name}.md`, `${name} v1\n`);
  for (const [relative, content] of Object.entries(files)) put(sourceRoot, relative, content);
  const run = async (...args) => {
    const stdout = capture();
    const stderr = capture();
    const code = await main([...args, "--target", targetRoot], {
      sourceRoot,
      versionProvider: () => version,
      compatibilityProvider: () => doctorCompatibility(),
      commandRunner: successfulDoctorCommand,
      nodeVersionProvider: () => "v24.14.1",
      ...deterministicDeps(),
      stdin: Readable.from([]),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    return { code, stdout: stdout.read(), stderr: stderr.read() };
  };
  const release = (next, changed) => {
    version = next;
    for (const name of changed) put(sourceRoot, `agents/${name}.md`, `${name} ${next}\n`);
  };
  const text = (name) => fs.readFileSync(path.join(targetRoot, "agents", `${name}.md`), "utf8");
  const manifest = () => JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  const doctor = async (id) => (await run("doctor")).stdout.split("\n").find((line) => line.includes(`] ${id}:`));
  assert.equal((await run("install")).code, 0);
  return { ...fixture, run, release, text, manifest, doctor };
}

test("upgrade --keep updates the rest, keeps the file byte for byte and rolls back", async (t) => {
  const kit = await customisedFixture(t);
  put(kit.targetRoot, "agents/designer.md", "mine\n");
  put(kit.targetRoot, "agents/stable.md", "mine too\n");
  kit.release("1.0.28", ["designer", "lead"]);
  const before = snapshotTree(kit.targetRoot);

  const refused = await kit.run("upgrade");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /^Conflict: agents\/designer\.md \(owned-modified\)$/m);
  assert.match(refused.stderr, /oak upgrade --target \S+ --keep agents\/designer\.md --keep agents\/stable\.md$/m);
  const partial = await kit.run("upgrade", "--keep", "agents/designer.md");
  assert.equal(partial.code, 1);
  assert.match(partial.stderr, /--keep agents\/designer\.md --keep agents\/stable\.md$/m);
  assert.match(await kit.doctor("file-drift"), /action-required.*agents\/designer\.md, agents\/stable\.md/);

  const keep = ["--keep", "agents/designer.md", "--keep", "agents/stable.md"];
  const preview = await kit.run("upgrade", "--dry-run", ...keep);
  assert.equal(preview.code, 0);
  assert.match(preview.stdout, /^  keep agents\/designer\.md\n  update agents\/lead\.md\n  keep agents\/stable\.md$/m);
  assert.deepEqual(snapshotTree(kit.targetRoot), before, "a refusal or a dry run wrote something");

  const upgraded = await kit.run("upgrade", ...keep);
  assert.equal(upgraded.code, 0);
  assert.match(upgraded.stdout, /warning: agents\/designer\.md is your version/);
  assert.doesNotMatch(upgraded.stdout, /warning: agents\/stable\.md/);
  assert.deepEqual(["designer", "stable", "lead"].map(kit.text), ["mine\n", "mine too\n", "lead 1.0.28\n"]);
  assert.deepEqual(kit.manifest().owned_files.map((entry) => entry.path), ["agents/lead.md"]);
  assert.deepEqual(kit.manifest().preserved_files.map((entry) => entry.path), ["agents/designer.md", "agents/stable.md"]);
  assert.equal(kit.manifest().kit_version, "1.0.28");
  assert.match(await kit.doctor("file-drift"), /action-required.*the kit changed files you keep: agents\/designer\.md$/);

  put(kit.targetRoot, "agents/designer.md", "mine, edited again\n");
  assert.equal((await kit.run("rollback")).code, 0);
  assert.equal(kit.text("lead"), "lead v1\n");
  assert.equal(kit.text("designer"), "mine, edited again\n");
  assert.equal(kit.manifest().kit_version, "1.0.27");
  assert.equal(kit.manifest().preserved_files.length, 0);
});

test("a kept file stays kept on the next upgrades, and the kit's copy makes it managed again", async (t) => {
  const kit = await customisedFixture(t);
  put(kit.targetRoot, "agents/designer.md", "mine\n");
  kit.release("1.0.28", ["designer"]);
  assert.equal((await kit.run("upgrade", "--keep", "agents/designer.md")).code, 0);

  kit.release("1.0.29", ["lead"]);
  assert.equal((await kit.run("upgrade", "--keep", "agents/designer.md")).code, 0, "repeating --keep must be harmless");
  kit.release("1.0.30", ["designer", "lead"]);
  const plain = await kit.run("upgrade");
  assert.equal(plain.code, 0);
  assert.match(plain.stdout, /warning: agents\/designer\.md is your version/);
  assert.deepEqual([kit.text("designer"), kit.text("lead")], ["mine\n", "lead 1.0.30\n"]);

  put(kit.targetRoot, "agents/designer.md", "designer 1.0.30\n");
  assert.equal((await kit.run("upgrade")).code, 0);
  assert.equal(kit.manifest().preserved_files.length, 0);
  kit.release("1.0.31", ["designer"]);
  // The same way out of a conflict: take the new file instead of keeping yours.
  put(kit.targetRoot, "agents/lead.md", "mine\n");
  assert.equal((await kit.run("upgrade")).code, 1);
  put(kit.targetRoot, "agents/lead.md", "lead 1.0.30\n");
  assert.equal((await kit.run("upgrade")).code, 0);
  assert.equal(kit.text("designer"), "designer 1.0.31\n");
});

test("upgrade --keep covers a file the kit drops and a file of the user it would overwrite", async (t) => {
  const kit = await customisedFixture(t);
  put(kit.targetRoot, "agents/stable.md", "mine\n");
  put(kit.targetRoot, "agents/new.md", "my own agent\n");
  fs.rmSync(path.join(kit.sourceRoot, "agents", "stable.md"));
  kit.release("1.0.28", ["new"]);
  assert.equal((await kit.run("upgrade")).code, 1);
  const kept = await kit.run("upgrade", "--keep", "agents/stable.md", "--keep", "agents/new.md");
  assert.equal(kept.code, 0);
  assert.match(kept.stdout, /the kit no longer has agents\/stable\.md/);
  assert.deepEqual([kit.text("stable"), kit.text("new")], ["mine\n", "my own agent\n"]);
  assert.deepEqual(kit.manifest().preserved_files.map((entry) => entry.path), ["agents/new.md"]);
});

// OAK 1.7 shipped package.json and package-lock.json; OAK 2 ships neither.
async function npmFixture(t, { lock = true } = {}) {
  const kit = await customisedFixture(t, {
    "package.json": '{"dependencies":{"solid-js":"1.9.12"}}\n',
    ...(lock ? { "package-lock.json": '{"lockfileVersion":3}\n' } : {}),
  });
  const read = (relative) => (fs.existsSync(path.join(kit.targetRoot, relative)) ? fs.readFileSync(path.join(kit.targetRoot, relative), "utf8") : null);
  const drop = () => {
    for (const relative of ["package.json", "package-lock.json"]) fs.rmSync(path.join(kit.sourceRoot, relative), { force: true });
    kit.release("1.0.28", ["lead"]);
  };
  return { ...kit, read, drop };
}

test("upgrade removes the kit's npm manifest and lock when neither changed", async (t) => {
  const kit = await npmFixture(t);
  kit.drop();
  assert.equal((await kit.run("upgrade")).code, 0);
  assert.deepEqual([kit.read("package.json"), kit.read("package-lock.json")], [null, null]);
});

test("upgrade --keep package.json keeps its lock too, and rollback and uninstall respect both", async (t) => {
  const kit = await npmFixture(t);
  put(kit.targetRoot, "package.json", '{"dependencies":{"solid-js":"1.9.12","left-pad":"1.3.0"}}\n');
  kit.drop();
  const before = snapshotTree(kit.targetRoot);
  const refused = await kit.run("upgrade");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /^Conflict: package\.json \(obsolete-modified\)$/m);
  assert.deepEqual(snapshotTree(kit.targetRoot), before, "a refused upgrade removed the lock");

  const kept = await kit.run("upgrade", "--keep", "package.json");
  assert.equal(kept.code, 0);
  assert.match(kit.read("package.json"), /left-pad/);
  assert.equal(kit.read("package-lock.json"), '{"lockfileVersion":3}\n', "the lock goes with its manifest");
  const tracked = [...kit.manifest().owned_files, ...kit.manifest().preserved_files].map((entry) => entry.path);
  assert.ok(!tracked.includes("package.json") && !tracked.includes("package-lock.json"), "both are the user's now");

  // Rollback has nothing to restore at a kept path, so a lock rewritten after
  // the upgrade stays as the user left it.
  put(kit.targetRoot, "package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
  assert.equal((await kit.run("rollback")).code, 0);
  assert.equal(kit.read("package-lock.json"), '{"lockfileVersion":3,"packages":{}}\n');
  put(kit.targetRoot, "package-lock.json", '{"lockfileVersion":3}\n');
  const files = (tree) => tree.filter((entry) => !entry.relative.startsWith(".oak/"));
  assert.deepEqual(files(snapshotTree(kit.targetRoot)), files(before));
  assert.deepEqual(kit.manifest().owned_files.map((entry) => entry.path).filter((name) => name.startsWith("package")), ["package-lock.json", "package.json"]);
  assert.equal((await kit.run("upgrade", "--keep", "package.json")).code, 0);
  assert.equal((await kit.run("uninstall", "--yes")).code, 0);
  assert.match(kit.read("package.json"), /left-pad/);
  assert.equal(kit.read("package-lock.json"), '{"lockfileVersion":3}\n');
});

test("a lock the user changed stops the upgrade, and keeping it keeps its manifest", async (t) => {
  const kit = await npmFixture(t);
  put(kit.targetRoot, "package-lock.json", '{"lockfileVersion":3,"packages":{"":{}}}\n');
  kit.drop();
  const refused = await kit.run("upgrade");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /^Conflict: package-lock\.json \(obsolete-modified\)$/m);
  assert.equal((await kit.run("upgrade", "--keep", "package-lock.json")).code, 0);
  assert.equal(kit.read("package.json"), '{"dependencies":{"solid-js":"1.9.12"}}\n');
  assert.match(kit.read("package-lock.json"), /packages/);
});

test("keeping package.json does not create a lock the user removed", async (t) => {
  const kit = await npmFixture(t);
  put(kit.targetRoot, "package.json", '{"dependencies":{"left-pad":"1.3.0"}}\n');
  fs.rmSync(path.join(kit.targetRoot, "package-lock.json"));
  kit.drop();
  assert.equal((await kit.run("upgrade", "--keep", "package.json")).code, 0);
  assert.equal(kit.read("package-lock.json"), null);
  assert.match(kit.read("package.json"), /left-pad/);
});

test("a change to the lock alone lets either name keep the pair", async (t) => {
  for (const name of ["package.json", "package-lock.json"]) {
    const kit = await npmFixture(t);
    put(kit.targetRoot, "package-lock.json", '{"lockfileVersion":3,"packages":{"":{}}}\n');
    kit.drop();
    const result = await kit.run("upgrade", "--keep", name);
    assert.equal(result.code, 0, `${name}: ${result.stderr}`);
    assert.equal(kit.read("package.json"), '{"dependencies":{"solid-js":"1.9.12"}}\n');
    assert.match(kit.read("package-lock.json"), /packages/);
  }
});

test("a lock the user deleted lets either name keep the manifest, and stops a plain upgrade", async (t) => {
  for (const name of ["package.json", "package-lock.json"]) {
    const kit = await npmFixture(t);
    fs.rmSync(path.join(kit.targetRoot, "package-lock.json"));
    kit.drop();
    const refused = await kit.run("upgrade");
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^Conflict: package-lock\.json \(owned-missing\)$/m);
    const result = await kit.run("upgrade", "--keep", name);
    assert.equal(result.code, 0, `${name}: ${result.stderr}`);
    assert.equal(kit.read("package.json"), '{"dependencies":{"solid-js":"1.9.12"}}\n');
    assert.equal(kit.read("package-lock.json"), null);
  }
});

test("a manifest kept on an earlier upgrade keeps the kit's unchanged lock when the kit retires both", async (t) => {
  const kit = await npmFixture(t);
  put(kit.targetRoot, "package.json", '{"dependencies":{"left-pad":"1.3.0"}}\n');
  kit.release("1.0.28", ["lead"]);
  assert.equal((await kit.run("upgrade", "--keep", "package.json")).code, 0);
  assert.deepEqual(kit.manifest().preserved_files.map((entry) => entry.path), ["package.json"]);
  assert.ok(kit.manifest().owned_files.some((entry) => entry.path === "package-lock.json"));
  for (const relative of ["package.json", "package-lock.json"]) fs.rmSync(path.join(kit.sourceRoot, relative));
  kit.release("1.0.29", ["lead"]);
  assert.equal((await kit.run("upgrade")).code, 0);
  assert.match(kit.read("package.json"), /left-pad/);
  assert.equal(kit.read("package-lock.json"), '{"lockfileVersion":3}\n');
});

test("upgrade --keep refuses a path it cannot keep and writes nothing", async (t) => {
  const kit = await customisedFixture(t);
  put(kit.targetRoot, "agents/designer.md", "mine\n");
  put(kit.targetRoot, "agents/other.md", "not in the kit\n");
  fs.rmSync(path.join(kit.targetRoot, "agents", "stable.md"));
  kit.release("1.0.28", ["designer"]);
  const before = snapshotTree(kit.targetRoot);
  for (const [file, reason] of [
    [path.join(kit.targetRoot, "agents/designer.md"), /relative POSIX/],
    ["../outside.md", /not normalized/],
    [".oak/manifest.json", /reserved/],
    ["agents/other.md", /does not manage this file/],
    ["agents/lead.md", /no local changes/],
    ["agents/stable.md", /no file to keep/],
  ]) {
    const result = await kit.run("upgrade", "--keep", "agents/designer.md", "--keep", file);
    assert.equal(result.code, 2, file);
    assert.match(result.stderr, reason);
  }
  assert.deepEqual(snapshotTree(kit.targetRoot), before);

  fs.rmSync(path.join(kit.targetRoot, "agents", "designer.md"));
  fs.symlinkSync("other.md", path.join(kit.targetRoot, "agents", "designer.md"));
  const linked = await kit.run("upgrade", "--keep", "agents/designer.md");
  assert.equal(linked.code, 2);
  assert.match(linked.stderr, /symlink is not allowed: agents\/designer\.md/);
});

test("doctor reports a kept agent without the limits of its role, even once it is acknowledged", async (t) => {
  const kit = await customisedFixture(t);
  const agent = (shell) => `---\nmode: subagent\npermission:\n  "*": deny\n  edit: deny\n  webfetch: deny\n  websearch: deny\n  task: deny\n  execute: deny\n  "opencode_*": deny\n  "automation_*": deny\n  external_directory: deny\n  bash:\n    "*": ${shell}\n---\n`;
  put(kit.sourceRoot, "agents/review_api.md", agent("deny"));
  kit.release("1.0.28", []);
  assert.equal((await kit.run("upgrade")).code, 0);
  assert.match(await kit.doctor("agent-permissions"), /^\[pass\]/);

  put(kit.targetRoot, "agents/review_api.md", `${agent("deny")}mine\n`);
  assert.equal((await kit.run("upgrade", "--keep", "agents/review_api.md")).code, 0);
  assert.match((await kit.run("doctor")).stdout, /^\[pass\] file-drift:/m);
  assert.match(await kit.doctor("agent-permissions"), /^\[pass\]/);

  put(kit.targetRoot, "agents/review_api.md", agent("ask"));
  const unsafe = await kit.run("doctor");
  assert.equal(unsafe.code, 1);
  assert.match(unsafe.stdout, /^doctor: action required;/);
  assert.match(unsafe.stdout, /^\[action-required\] agent-permissions: .*agents\/review_api\.md shell can write: `touch out\.txt` resolves to ask/m);

  // A reviewer customised under OAK 1.7.0 and kept has no default deny.
  put(kit.targetRoot, "agents/review_api.md", `${agent("deny").replace('  "*": deny\n', "")}mine\n`);
  assert.equal((await kit.run("upgrade", "--keep", "agents/review_api.md")).code, 0);
  const kept = await kit.run("doctor");
  assert.equal(kept.code, 1);
  assert.match(kept.stdout, /^\[action-required\] agent-permissions: .*agents\/review_api\.md receives the MCP and plugin tools of any server or plugin, which its role does not list; this file lacks the fix of OAK 1\.7\.1: start its permission block with "\*": deny/m);

  put(kit.targetRoot, "agents/review_api.md", agent("deny").replace("permission:", "request: {}\npermission:"));
  const mixed = (await kit.run("doctor")).stdout;
  assert.match(mixed, /agent that has `request`, so remove that field\n.*correct that in your agents\/review_api\.md/);
});

test("a configuration OAK did not install is left alone, with a way to go on", async (t) => {
  const kit = await customisedFixture(t);
  fs.rmSync(path.join(kit.targetRoot, ".oak"), { recursive: true });
  put(kit.targetRoot, "agents/lead.md", "my fork\n");
  put(kit.sourceRoot, "opencode.json", "{}\n");
  put(kit.targetRoot, "opencode.json", '{"mine":true}\n');
  const before = snapshotTree(kit.targetRoot);
  const upgrade = await kit.run("upgrade");
  assert.equal(upgrade.code, 2);
  assert.match(upgrade.stderr, /OAK did not install this configuration/);
  const install = await kit.run("install", "--dry-run");
  assert.equal(install.code, 1);
  assert.match(install.stderr, /^Conflict: agents\/lead\.md \(unowned-conflict\)\nNothing was changed\./m);
  assert.match(install.stderr, /oak install --target \.\/oak-compare/);
  assert.match(install.stderr, /--force replaces the files above/);
  assert.deepEqual(snapshotTree(kit.targetRoot), before);

  put(kit.targetRoot, "agents/lead.md", "lead v1\n");
  assert.match((await kit.run("install")).stdout, /^kept as your own files, without the kit's content: opencode\.json\./m);
});

function preservedFixture(t) {
  const { sourceRoot, targetRoot } = makeFixture(t);
  // OpenCode 2 reads opencode.json for plugin entries, so the content must be JSON.
  const source = put(sourceRoot, "opencode.json", '{"source":1}\n', 0o644);
  const target = put(targetRoot, "opencode.json", '{"user":1}\n', 0o600);
  const manifest = validManifest({
    payload_sha256: inventorySource(sourceRoot).payloadSha256,
    owned_files: [],
    preserved_files: [{
      path: "opencode.json",
      observed_sha256: target.sha256,
      observed_mode: target.mode,
      source_sha256: source.sha256,
      source_mode: source.mode,
      reason: "preexisting-user-file",
      merge_acknowledgement: null,
    }],
  });
  persistManifest(targetRoot, manifest);
  return { sourceRoot, targetRoot, source, target, manifest };
}

function ackLine(source, target, relative = "opencode.json") {
  return `ACK-PRESERVED ${relative} ${target.sha256} ${target.mode.toString(8).padStart(4, "0")} ${source.sha256} ${source.mode.toString(8).padStart(4, "0")}`;
}

test("[S021] stable preserved configuration is doctor-healthy", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.report.warnings.map((warning) => warning.classification), ["preserved-stable"]);
});

test("[S022] source-only protected change creates a manual-merge warning", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.writeFileSync(path.join(sourceRoot, "opencode.json"), "source-v2\n");
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.report.warnings.map((warning) => warning.classification), ["preserved-source-changed"]);
});

test("[S023] user and source changes remain merge-pending on both sides", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.writeFileSync(path.join(sourceRoot, "opencode.json"), "source-v2\n");
  fs.writeFileSync(path.join(targetRoot, "opencode.json"), "user-v2\n");
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.report.warnings.map((warning) => warning.classification), ["preserved-both-changed"]);
});

test("[S080] doctor reports user-only evolution without refreshing baselines", async (t) => {
  const { sourceRoot, targetRoot, manifest } = preservedFixture(t);
  fs.writeFileSync(path.join(targetRoot, "opencode.json"), '{"user":2}\n');
  const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.report.warnings.map((warning) => warning.classification), ["preserved-user-changed"]);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
  assert.equal(JSON.parse(before).preserved_files[0].observed_sha256, manifest.preserved_files[0].observed_sha256);
});

test("[S111] generic yes is not preserved-merge authorization", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from(["yes\n"]), stdout: capture().stream }).run("doctor", {
    targetRoot,
    acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8")).preserved_files[0].merge_acknowledgement, null);
});

test("[S115] exact ACK through non-interactive stdin commits acknowledgement", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const line = `ACK-PRESERVED opencode.json ${target.sha256} 0600 ${source.sha256} 0644`;
  const stdout = capture();
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${line}\n`]), stdout: stdout.stream });
  const result = await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 0);
  assert.match(stdout.read(), new RegExp(`${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(manifest.preserved_files[0].reason, "preexisting-user-file");
  assert.deepEqual(manifest.preserved_files[0].merge_acknowledgement, {
    target_sha256: target.sha256,
    target_mode: 0o600,
    source_sha256: source.sha256,
    source_mode: 0o644,
    acknowledged_at: "2026-07-20T00:00:00.000Z",
  });
});

test("[S017] apparently live lock rejects a second mutation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), JSON.stringify({
    transaction_id: "other",
    pid: 4321,
    command: "install",
    created_at: "2026-07-20T00:00:00.000Z",
  }));
  const result = await managerFixture(sourceRoot, { pidProbe: () => ({ alive: true }) }).run("install", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), false);
});

test("[S018] stale lock plus corrupt transaction is reported without mutation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), JSON.stringify({
    transaction_id: "other", pid: 4321, command: "install", created_at: "2026-07-20T00:00:00.000Z",
  }));
  fs.writeFileSync(path.join(targetRoot, ".oak", "transaction.json"), "{not-json");
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), false);
});

test("[S079] EPERM from PID probe blocks conservatively", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), JSON.stringify({
    transaction_id: "other", pid: 4321, command: "install", created_at: "2026-07-20T00:00:00.000Z",
  }));
  const result = await managerFixture(sourceRoot, { pidProbe() { const error = new Error("denied"); error.code = "EPERM"; throw error; } }).run("install", { targetRoot });
  assert.equal(result.exitCode, 1);
});

test("[S094] ambiguous PID-probe errors fail closed", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), JSON.stringify({
    transaction_id: "other", pid: 4321, command: "install", created_at: "2026-07-20T00:00:00.000Z",
  }));
  const result = await managerFixture(sourceRoot, { pidProbe() { const error = new Error("ambiguous"); error.code = "EIO"; throw error; } }).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "lock.json")), true);
});

test("[S137] Windows directory fsync skips directory handles", () => {
  let opened = false;
  const fsOps = {
    openSync() {
      opened = true;
      throw new Error("directory handles are not supported");
    },
  };

  assert.doesNotThrow(() => fsyncDirectory("/tmp/oak", fsOps, "win32"));
  assert.equal(opened, false);
});

test("[S138] failed lock acquisition cleans only its own published lock", async (t) => {
  const first = makeFixture(t);
  put(first.sourceRoot, "agents/lead.md", "lead\n");
  const oakPath = path.join(first.targetRoot, ".oak");
  let regularFileFsyncs = 0;
  const failingFs = new Proxy(fs, {
    get(target, property) {
      if (property === "openSync") {
        return (fullPath, ...args) => {
          if (fullPath === oakPath) throw Object.assign(new Error("directory fsync failed"), { code: "EIO" });
          return target.openSync(fullPath, ...args);
        };
      }
      if (property === "fsyncSync") {
        return (descriptor) => {
          regularFileFsyncs += 1;
          return target.fsyncSync(descriptor);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const failed = await managerFixture(first.sourceRoot, { fsOps: failingFs }).run("install", {
    targetRoot: first.targetRoot,
  });
  assert.equal(failed.exitCode, 2);
  assert.equal(regularFileFsyncs, 1);
  assert.equal(fs.existsSync(path.join(first.targetRoot, ".oak", "lock.json")), false);
  assert.equal(fs.existsSync(path.join(first.targetRoot, ".oak", "transaction.json")), false);

  const second = makeFixture(t);
  put(second.sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(second.targetRoot, ".oak"), { recursive: true });
  const lockPath = path.join(second.targetRoot, ".oak", "lock.json");
  fs.writeFileSync(lockPath, `${JSON.stringify({
    transaction_id: "existing", pid: 4321, command: "install", created_at: "2026-07-20T00:00:00.000Z",
  })}\n`);
  const before = fs.readFileSync(lockPath);
  const blocked = await managerFixture(second.sourceRoot, { fsOps: failingFs }).run("install", {
    targetRoot: second.targetRoot,
  });
  assert.equal(blocked.exitCode, 1);
  assert.deepEqual(fs.readFileSync(lockPath), before);
});

test("[S043] failure before journal creation leaves zero persistent state", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const result = await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "before-journal-create") throw new Error("stop"); },
  }).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.existsSync(targetRoot), false);

  const second = makeFixture(t);
  put(second.sourceRoot, "agents/lead.md", "new\n");
  put(second.targetRoot, "agents/lead.md", "old-secret\n");
  const failingFs = new Proxy(fs, {
    get(target, property) {
      if (property === "renameSync") {
        return (from, to) => {
          if (to === path.join(second.targetRoot, ".oak", "transaction.json")) throw Object.assign(new Error("journal rename failed"), { code: "EIO" });
          return target.renameSync(from, to);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const failedPublication = await managerFixture(second.sourceRoot, { fsOps: failingFs }).run("install", {
    targetRoot: second.targetRoot,
    force: true,
  });
  assert.equal(failedPublication.exitCode, 2);
  assert.equal(fs.readFileSync(path.join(second.targetRoot, "agents/lead.md"), "utf8"), "old-secret\n");
  assert.equal(fs.existsSync(path.join(second.targetRoot, ".oak")), false);
});

test("[S092] no-op upgrade leaves manifest and preserved baselines byte-for-byte unchanged", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "same\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));
  const result = await manager.run("upgrade", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.equal(result.plan.hasWork, false);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
});

test("[S103] obsolete preserved present is classified without becoming owned", (t) => {
  const { sourceRoot, targetRoot, manifest } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.equal(plan.warnings[0].classification, "obsolete-preserved-present");
  assert.equal(plan.nextManifest.owned_files.some((entry) => entry.path === "opencode.json"), false);
});

test("[S104] obsolete preserved missing is classified distinctly", (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  fs.unlinkSync(path.join(targetRoot, "opencode.json"));
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.equal(plan.warnings[0].classification, "obsolete-preserved-missing");
});

test("[S105] upgrade cleans obsolete-preserved metadata without touching present user bytes", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  const before = fs.readFileSync(path.join(targetRoot, "opencode.json"));
  const result = await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, "opencode.json")), before);
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.deepEqual(manifest.preserved_files, []);
});

test("[S106] upgrade cleans obsolete-preserved metadata without recreating a missing file", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  fs.unlinkSync(path.join(targetRoot, "opencode.json"));
  const result = await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.equal(fs.existsSync(path.join(targetRoot, "opencode.json")), false);
});

test("[S107] rollback of obsolete cleanup restores metadata only", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  const before = fs.readFileSync(path.join(targetRoot, "opencode.json"));
  const manager = managerFixture(sourceRoot, { versionProvider: () => "1.0.28" });
  await manager.run("upgrade", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, "opencode.json")), before);
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(manifest.preserved_files[0].path, "opencode.json");
});

test("[S108] doctor reports obsolete preservation as actionable and offers no ACK", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.warnings[0].classification, "obsolete-preserved-present");
});

test("[S109] obsolete cleanup commits as a manifest-only upgrade", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(sourceRoot, "opencode.json"));
  const result = await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.transaction.operations, []);
});

test("[S110] accept-preserved requires and displays the complete canonical ACK line", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const stdout = capture();
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([]), stdout: stdout.stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout.read(), `${ackLine(source, target)}\n`);
});

test("[S112] path-only preserved confirmation is rejected", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from(["opencode.json\n"]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
});

test("[S113] truncated hashes in preserved confirmation are rejected", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target).slice(0, -8)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
});

test("[S114] EOF cancels acknowledgement with zero persistent mutation", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
});

test("[S116] tuple change after confirmation aborts before transaction state", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, {
    stdin: Readable.from([`${ackLine(source, target)}\n`]),
    stdout: capture().stream,
    failpoint(name) {
      if (name === "after-ack-confirmation") fs.writeFileSync(path.join(targetRoot, "opencode.json"), "raced\n");
    },
  }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "transaction.json")), false);
});

test("[S117] acknowledgement path absent from preserved_files is invalid invocation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const source = put(sourceRoot, "agents/lead.md", "lead\n");
  put(targetRoot, "agents/lead.md", "lead\n");
  persistManifest(targetRoot, validManifest({
    payload_sha256: inventorySource(sourceRoot).payloadSha256,
    owned_files: [source],
    preserved_files: [],
  }));
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "agents/lead.md",
  });
  assert.equal(result.exitCode, 2);
});

test("[S118] unrelated owned drift blocks acknowledgement", async (t) => {
  const { sourceRoot, targetRoot, source, target, manifest } = preservedFixture(t);
  const owned = put(sourceRoot, "agents/lead.md", "owned\n");
  put(targetRoot, "agents/lead.md", "modified\n");
  manifest.owned_files = [owned];
  persistManifest(targetRoot, manifest);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 1);
});

test("[S119] warning on another preserved file does not block acknowledgement", async (t) => {
  const { sourceRoot, targetRoot, source, target, manifest } = preservedFixture(t);
  const otherSource = put(sourceRoot, "tui.json", "source\n");
  manifest.preserved_files.push({
    path: "tui.json", observed_sha256: HASH_A, observed_mode: 0o600,
    source_sha256: otherSource.sha256, source_mode: otherSource.mode,
    reason: "preexisting-user-file", merge_acknowledgement: null,
  });
  manifest.payload_sha256 = inventorySource(sourceRoot).payloadSha256;
  persistManifest(targetRoot, manifest);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  assert.equal(result.exitCode, 0);
});

test("[S120] acknowledgement preserves original provenance reason", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(manifest.preserved_files[0].reason, "preexisting-user-file");
});

test("[S121] acknowledgement matches committed baselines", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  const entry = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8")).preserved_files[0];
  assert.equal(entry.merge_acknowledgement.target_sha256, entry.observed_sha256);
  assert.equal(entry.merge_acknowledgement.source_sha256, entry.source_sha256);
});

test("[S122] acknowledgement timestamp uses injectable clock", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", {
    targetRoot, acceptPreserved: "opencode.json",
  });
  const entry = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8")).preserved_files[0];
  assert.equal(entry.merge_acknowledgement.acknowledged_at, "2026-07-20T00:00:00.000Z");
});

test("[S123] rollback restores prior acknowledgement object", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  await manager.run("rollback", { targetRoot });
  const entry = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8")).preserved_files[0];
  assert.equal(entry.merge_acknowledgement, null);
});

test("[S126] source change leaves acknowledgement historical and merge-pending", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  fs.writeFileSync(path.join(sourceRoot, "opencode.json"), "source-v2\n");
  const result = await manager.run("doctor", { targetRoot });
  assert.equal(result.report.warnings[0].classification, "preserved-source-changed");
});

test("[S127] target change leaves acknowledgement historical and user-only", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  fs.writeFileSync(path.join(targetRoot, "opencode.json"), "user-v2\n");
  const result = await manager.run("doctor", { targetRoot });
  assert.equal(result.report.warnings[0].classification, "preserved-user-changed");
});

test("[S025] source-file target-directory collision fails without mutation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, "agents", "lead.md"), { recursive: true });
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.statSync(path.join(targetRoot, "agents", "lead.md")).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak")), false);
});

test("[S026] source-directory target-file collision fails closed", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  put(targetRoot, "agents", "user-file\n");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents"), "utf8"), "user-file\n");
});

test("[S027] .oak as regular file fails closed", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  put(targetRoot, ".oak", "user\n");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.readFileSync(path.join(targetRoot, ".oak"), "utf8"), "user\n");
});

test("[S028] .oak as symlink fails closed", async (t) => {
  const { root, sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(targetRoot, { recursive: true });
  fs.mkdirSync(path.join(root, "outside"));
  fs.symlinkSync(path.join(root, "outside"), path.join(targetRoot, ".oak"));
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.deepEqual(fs.readdirSync(path.join(root, "outside")), []);
});

test("[S036] force cannot replace a directory", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, "agents", "lead.md"), { recursive: true });
  const result = await managerFixture(sourceRoot).run("install", { targetRoot, force: true });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.statSync(path.join(targetRoot, "agents", "lead.md")).isDirectory(), true);
});

test("[S037] force cannot traverse or replace a symlink", async (t) => {
  const { root, sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, "agents"), { recursive: true });
  put(root, "outside.md", "outside\n");
  fs.symlinkSync(path.join(root, "outside.md"), path.join(targetRoot, "agents", "lead.md"));
  const result = await managerFixture(sourceRoot).run("install", { targetRoot, force: true });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.readFileSync(path.join(root, "outside.md"), "utf8"), "outside\n");
});

test("[S038] state, backups, and temporaries use restrictive permissions", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old\n");
  await managerFixture(sourceRoot).run("install", { targetRoot, force: true });
  const mode = (relative) => fs.statSync(path.join(targetRoot, relative)).mode & 0o777;
  assert.equal(mode(".oak"), 0o700);
  assert.equal(mode(".oak/manifest.json"), 0o600);
  assert.equal(mode(".oak/rollback"), 0o700);
  assert.equal(mode(".oak/rollback/transaction.json"), 0o600);
  assert.equal(mode(".oak/rollback/files/000000"), 0o600);
});

test("[S081] nested .oak source payload path is rejected", (t) => {
  const { sourceRoot } = makeFixture(t);
  fs.mkdirSync(path.join(sourceRoot, ".oak"));
  fs.writeFileSync(path.join(sourceRoot, ".oak", "manifest.json"), "{}");
  assert.throws(() => inventorySource(sourceRoot), /reserved.*\.oak/i);
});

test("[S082] target relationship hidden through an ancestor symlink is rejected", async (t) => {
  const { root, sourceRoot } = makeFixture(t);
  const link = path.join(root, "link");
  fs.symlinkSync(path.dirname(sourceRoot), link);
  const targetRoot = path.join(link, "opencode", "nested-target");
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(result.exitCode, 2);
  assert.equal(fs.existsSync(path.join(sourceRoot, "nested-target")), false);
});

test("[S083] backup paths containing a reserved .oak component are rejected", () => {
  const transaction = validTransaction({ operation: {
    kind: "update", path: "agents/a.md", before_sha256: HASH_B, before_mode: 0o600,
    after_sha256: HASH_A, after_mode: 0o644, backup_path: "files/.oak/secret",
  } });
  assert.throws(() => validateTransaction(transaction), /reserved.*\.oak/i);
});

test("[S013] user modification after commit blocks rollback", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "installed\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  fs.writeFileSync(path.join(targetRoot, "agents/lead.md"), "user edit\n");
  const result = await manager.run("rollback", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "user edit\n");
});

test("[S031] bootstrap cleanup never removes a pre-existing target", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  fs.mkdirSync(targetRoot);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { failpoint(name) { if (name === "before-journal-create") throw new Error("stop"); } }).run("install", { targetRoot });
  assert.equal(fs.existsSync(targetRoot), true);
  assert.deepEqual(fs.readdirSync(targetRoot), []);
});

test("[S032] bootstrap cleanup removes an empty target created by the invocation", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { failpoint(name) { if (name === "before-journal-create") throw new Error("stop"); } }).run("install", { targetRoot });
  assert.equal(fs.existsSync(targetRoot), false);
});

test("[S034] upgrade preserves changed executable modes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "scripts/run.sh", "v1\n", 0o700);
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  put(sourceRoot, "scripts/run.sh", "v2\n", 0o755);
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  assert.equal(fs.statSync(path.join(targetRoot, "scripts/run.sh")).mode & 0o777, 0o755);
});

test("[S035] rollback restores executable modes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "scripts/run.sh", "v1\n", 0o700);
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  put(sourceRoot, "scripts/run.sh", "v2\n", 0o755);
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.28" }).run("upgrade", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.statSync(path.join(targetRoot, "scripts/run.sh")).mode & 0o777, 0o700);
});

test("[S039] an apparently live PID blocks conservatively", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  fs.mkdirSync(path.join(targetRoot, ".oak"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "lock.json"), JSON.stringify({ transaction_id: "live", pid: 9, command: "install", created_at: "2026-07-20T00:00:00.000Z" }));
  const result = await managerFixture(sourceRoot, { pidProbe: () => ({ alive: true }) }).run("install", { targetRoot });
  assert.equal(result.exitCode, 1);
});

test("[S040] journal completed indexes must refer to real operations", () => {
  const transaction = validTransaction();
  transaction.completed_operation_indexes = [0];
  assert.throws(() => validateTransaction(transaction), /completed indexes/i);
});

test("[S041] missing preserved source-overlapping file makes doctor actionable without recreation", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.unlinkSync(path.join(targetRoot, "opencode.json"));
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.existsSync(path.join(targetRoot, "opencode.json")), false);
});

test("[S042] stable preserved file is not an upgrade blocker", (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const plan = planFixture("upgrade", sourceRoot, targetRoot);
  assert.equal(plan.canApply, true);
  assert.equal(plan.blockers.length, 0);
});

test("[S044] post-journal interruption yields a deterministic doctor recovery report", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { failpoint(name) { if (name === "after-journal-create") throw new Error("stop"); } }).run("install", { targetRoot });
  const result = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.activeTransaction, true);
  assert.equal(result.report.activeLock, "stale");
});

test("[S045] interrupted-forward recovery retains the earlier committed rollback point", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "v1\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const prior = fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json"));
  put(sourceRoot, "agents/lead.md", "v2\n");
  await managerFixture(sourceRoot, {
    versionProvider: () => "1.0.28",
    transactionId: () => "tx-upgrade",
    failpoint(name) { if (name === "after-journal-create") throw new Error("stop"); },
  }).run("upgrade", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json")), prior);
});

test("[S047] errors never include sensitive rollback backup bytes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  const sentinel = "SENSITIVE-BACKUP-SENTINEL";
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", `${sentinel}\n`);
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot, force: true });
  fs.writeFileSync(path.join(targetRoot, "agents/lead.md"), "conflict\n");
  const result = await manager.run("rollback", { targetRoot });
  assert.equal(JSON.stringify(result).includes(sentinel), false);
});

test("[S049] invalid transaction status-origin combination fails closed", () => {
  const transaction = validTransaction();
  transaction.status = "mystery";
  assert.throws(() => validateTransaction(transaction), /status.*rollback_origin/i);
});

test("[S052] acknowledgement updates both baselines without changing ownership", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  await managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  assert.equal(manifest.owned_files.length, 0);
  assert.equal(manifest.preserved_files[0].observed_sha256, target.sha256);
  assert.equal(manifest.preserved_files[0].source_sha256, source.sha256);
});

test("[S055] acknowledgement of a non-preserved path fails closed", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot).run("install", { targetRoot });
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([]), stdout: capture().stream }).run("doctor", { targetRoot, acceptPreserved: "agents/lead.md" });
  assert.equal(result.exitCode, 2);
});

test("[S056] source change after acknowledgement is merge-pending again", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  fs.writeFileSync(path.join(sourceRoot, "opencode.json"), "new source\n");
  assert.equal((await manager.run("doctor", { targetRoot })).exitCode, 1);
});

test("[S057] user change after acknowledgement remains user-only evolution", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  fs.writeFileSync(path.join(targetRoot, "opencode.json"), '{"user":"new"}\n');
  assert.equal((await manager.run("doctor", { targetRoot })).exitCode, 0);
});

test("[S068] adoption changes ownership without rewriting the existing file", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "same\n");
  put(targetRoot, "agents/lead.md", "same\n");
  const before = fs.statSync(path.join(targetRoot, "agents/lead.md")).mtimeMs;
  await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.equal(fs.statSync(path.join(targetRoot, "agents/lead.md")).mtimeMs, before);
});

test("[S069] rollback of adoption removes ownership without deleting the file", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "same\n");
  put(targetRoot, "agents/lead.md", "same\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "same\n");
});

test("[S070] preservation creates no filesystem operation or backup", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.rmSync(path.join(targetRoot, ".oak"), { recursive: true });
  const result = await managerFixture(sourceRoot).run("install", { targetRoot });
  assert.deepEqual(result.transaction.operations, []);
  assert.deepEqual(fs.readdirSync(path.join(targetRoot, ".oak", "rollback", "files")), []);
});

test("[S071] rollback of preservation restores metadata without changing user bytes", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  fs.rmSync(path.join(targetRoot, ".oak"), { recursive: true });
  const before = fs.readFileSync(path.join(targetRoot, "opencode.json"));
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, "opencode.json")), before);
});

test("[S077] manifest-only adoption commits and rolls back with zero operations", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "same\n");
  put(targetRoot, "agents/lead.md", "same\n");
  const manager = managerFixture(sourceRoot);
  const installed = await manager.run("install", { targetRoot });
  assert.deepEqual(installed.transaction.operations, []);
  assert.equal((await manager.run("rollback", { targetRoot })).exitCode, 0);
});

test("[S078] acknowledgement is a rollbackable manifest-only transaction", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const manager = managerFixture(sourceRoot, { stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream });
  const result = await manager.run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.deepEqual(result.transaction.operations, []);
  assert.equal((await manager.run("rollback", { targetRoot })).exitCode, 0);
});

test("[S084] case-equivalent target relationships are rejected on case-insensitive filesystems", (t) => {
  const { sourceRoot } = makeFixture(t);
  const upper = sourceRoot.toUpperCase();
  if (upper === sourceRoot || !fs.existsSync(upper)) return t.skip("fixture filesystem is case-sensitive");
  assert.throws(() => assertSafeTarget({ targetRoot: upper, repositoryRoot: path.dirname(sourceRoot), sourceRoot }), /source payload/i);
});

test("[S090] path-only authorization cannot acknowledge preserved state", async (t) => {
  const { sourceRoot, targetRoot } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, { stdin: Readable.from(["opencode.json\n"]), stdout: capture().stream }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 1);
});

test("[S091] any mismatched ACK tuple field is rejected", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const bad = ackLine(source, target).replace(" 0600 ", " 0644 ");
  const result = await managerFixture(sourceRoot, { stdin: Readable.from([`${bad}\n`]), stdout: capture().stream }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 1);
});

test("[S099] rollback of install restores manifest absence", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.existsSync(path.join(targetRoot, ".oak", "manifest.json")), false);
});

test("[S100] rollback of uninstall restores the prior manifest", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const before = fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"));
  await manager.run("uninstall", { targetRoot, yes: true });
  await manager.run("rollback", { targetRoot });
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json")), before);
});

test("[S131] committed rollback rejects manifest presence mismatch before inverse writes", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  fs.unlinkSync(path.join(targetRoot, ".oak", "manifest.json"));
  const result = await manager.run("rollback", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), true);
});

test("[S132] committed rollback rejects wrong current manifest digest", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  manifest.updated_at = "2026-07-21T00:00:00.000Z";
  fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), canonicalManifestBytes(manifest));
  const result = await manager.run("rollback", { targetRoot });
  assert.equal(result.exitCode, 1);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), true);
});

test("[S029] interruption after managed rename but before progress publication remains recoverable", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old\n");
  await managerFixture(sourceRoot, {
    transactionId: () => "tx-interrupted",
    failpoint(name) { if (name === "after-operation-write-before-progress") throw new Error("lost parent fsync acknowledgement"); },
  }).run("install", { targetRoot, force: true });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "new\n");
  const result = await managerFixture(sourceRoot).run("rollback", { targetRoot });
  assert.equal(result.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "old\n");
});

test("[S030] failure while publishing a new rollback point preserves the previous point", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "v1\n");
  await managerFixture(sourceRoot, { transactionId: () => "tx-install" }).run("install", { targetRoot });
  const prior = fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json"));
  put(sourceRoot, "agents/lead.md", "v2\n");
  await managerFixture(sourceRoot, {
    versionProvider: () => "1.0.28",
    transactionId: () => "tx-upgrade",
    failpoint(name) { if (name === "after-rollback-publication") throw new Error("crash"); },
  }).run("upgrade", { targetRoot });
  const recovered = await managerFixture(sourceRoot).run("rollback", { targetRoot });
  assert.equal(recovered.exitCode, 0);
  assert.deepEqual(fs.readFileSync(path.join(targetRoot, ".oak", "rollback", "transaction.json")), prior);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "v1\n");
});

test("[S048] bootstrap removal interruption still completes required sync and zero-state cleanup", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const seen = [];
  await managerFixture(sourceRoot, {
    failpoint(name) {
      seen.push(name);
      if (name === "before-journal-create" || name === "after-bootstrap-oak-rmdir") throw new Error(name);
    },
  }).run("install", { targetRoot });
  assert.equal(seen.includes("after-bootstrap-oak-rmdir"), true);
  assert.equal(fs.existsSync(targetRoot), false);
});

test("[S050] recovery resumes only remaining inverse operations after interruption", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old\n");
  await managerFixture(sourceRoot, {
    transactionId: () => "tx-forward",
    failpoint(name) { if (name === "after-operation-progress") throw new Error("forward crash"); },
  }).run("install", { targetRoot, force: true });
  const firstRecovery = await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-inverse-write-before-progress") throw new Error("inverse crash"); },
  }).run("rollback", { targetRoot });
  assert.equal(firstRecovery.exitCode, 2);
  const resumed = await managerFixture(sourceRoot).run("rollback", { targetRoot });
  assert.equal(resumed.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "old\n");
});

test("[S051] interrupted committed rollback resumes with matching rollback lock snapshot", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const manager = managerFixture(sourceRoot, { transactionId: () => "tx-install" });
  await manager.run("install", { targetRoot });
  const interrupted = await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-rollback-journal") throw new Error("rollback crash"); },
  }).run("rollback", { targetRoot });
  assert.equal(interrupted.exitCode, 2);
  const active = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "transaction.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "lock.json"), "utf8"));
  assert.equal(active.lock.transaction_id, lock.transaction_id);
  assert.equal(active.lock.command, "rollback");
  assert.equal((await managerFixture(sourceRoot).run("rollback", { targetRoot })).exitCode, 0);

  const successor = makeFixture(t);
  put(successor.sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(successor.sourceRoot, {
    transactionId: () => "tx-successor",
    failpoint(name) { if (name === "after-journal-create") throw new Error("forward crash"); },
  }).run("install", { targetRoot: successor.targetRoot });
  const successorLock = {
    transaction_id: "tx-successor",
    pid: 9876,
    command: "rollback",
    created_at: "2026-07-20T00:01:00.000Z",
  };
  fs.writeFileSync(path.join(successor.targetRoot, ".oak", "lock.json"), `${JSON.stringify(successorLock)}\n`);
  const recovered = await managerFixture(successor.sourceRoot, { pidProbe: () => ({ alive: false, code: "ESRCH" }) }).run("rollback", {
    targetRoot: successor.targetRoot,
  });
  assert.equal(recovered.exitCode, 0);
  assert.equal(fs.existsSync(path.join(successor.targetRoot, ".oak", "transaction.json")), false);
});

test("[S053] acknowledgement aborts when target changes after confirmation", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, {
    stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream,
    failpoint(name) { if (name === "after-ack-confirmation") fs.writeFileSync(path.join(targetRoot, "opencode.json"), "race\n"); },
  }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 1);
});

test("[S054] acknowledgement aborts when source changes after confirmation", async (t) => {
  const { sourceRoot, targetRoot, source, target } = preservedFixture(t);
  const result = await managerFixture(sourceRoot, {
    stdin: Readable.from([`${ackLine(source, target)}\n`]), stdout: capture().stream,
    failpoint(name) { if (name === "after-ack-confirmation") fs.writeFileSync(path.join(sourceRoot, "opencode.json"), "race\n"); },
  }).run("doctor", { targetRoot, acceptPreserved: "opencode.json" });
  assert.equal(result.exitCode, 1);
});

test("[S058] interrupted-forward recovery resolves backup only from rollback.next", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old\n");
  await managerFixture(sourceRoot, {
    transactionId: () => "tx-forward",
    failpoint(name) { if (name === "after-operation-progress") throw new Error("crash"); },
  }).run("install", { targetRoot, force: true });
  fs.mkdirSync(path.join(targetRoot, ".oak", "rollback", "files"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "rollback", "files", "000000"), "wrong-root\n");
  await managerFixture(sourceRoot).run("rollback", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "old\n");
});

test("[S059] committed rollback resolves backup only from rollback", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "new\n");
  put(targetRoot, "agents/lead.md", "old\n");
  const manager = managerFixture(sourceRoot);
  await manager.run("install", { targetRoot, force: true });
  fs.mkdirSync(path.join(targetRoot, ".oak", "rollback.next", "files"), { recursive: true });
  fs.writeFileSync(path.join(targetRoot, ".oak", "rollback.next", "files", "000000"), "wrong-root\n");
  await manager.run("rollback", { targetRoot });
  assert.equal(fs.readFileSync(path.join(targetRoot, "agents/lead.md"), "utf8"), "old\n");
});

test("[S060] inconsistent rollback origin and status fail validation", () => {
  const transaction = validTransaction();
  transaction.status = "rolling-back";
  transaction.rollback_origin = "none";
  assert.throws(() => validateTransaction(transaction), /status.*rollback_origin/i);
});

test("[S093] post-commit residue never supersedes the active rollback point", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  const committed = await managerFixture(sourceRoot, {
    failpoint(name) { if (name === "after-commit-boundary") throw new Error("cleanup crash"); },
  }).run("install", { targetRoot });
  assert.equal(committed.exitCode, 2);
  const doctor = await managerFixture(sourceRoot).run("doctor", { targetRoot });
  assert.equal(doctor.exitCode, 1);
  assert.equal(doctor.report.rollbackAvailable, true);
  assert.equal((await managerFixture(sourceRoot).run("rollback", { targetRoot })).exitCode, 0);
  assert.equal(fs.existsSync(path.join(targetRoot, "agents/lead.md")), false);
});

test("[S101] recovery rejects manifest presence when recorded phase expects absence", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "lead\n");
  await managerFixture(sourceRoot, { failpoint(name) { if (name === "after-journal-create") throw new Error("crash"); } }).run("install", { targetRoot });
  const journal = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "transaction.json"), "utf8"));
  fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), canonicalManifestBytes(journal.next_manifest));
  assert.equal((await managerFixture(sourceRoot).run("rollback", { targetRoot })).exitCode, 2);
});

test("[S102] recovery rejects manifest absence when recorded phase expects presence", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "v1\n");
  await managerFixture(sourceRoot).run("install", { targetRoot });
  put(sourceRoot, "agents/lead.md", "v2\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.28", transactionId: () => "tx-upgrade", failpoint(name) { if (name === "after-journal-create") throw new Error("crash"); } }).run("upgrade", { targetRoot });
  fs.unlinkSync(path.join(targetRoot, ".oak", "manifest.json"));
  assert.equal((await managerFixture(sourceRoot).run("rollback", { targetRoot })).exitCode, 2);
});

test("[S133] recovery rejects wrong canonical manifest digest for its recorded phase", async (t) => {
  const { sourceRoot, targetRoot } = makeFixture(t);
  put(sourceRoot, "agents/lead.md", "v1\n");
  await managerFixture(sourceRoot).run("install", { targetRoot });
  put(sourceRoot, "agents/lead.md", "v2\n");
  await managerFixture(sourceRoot, { versionProvider: () => "1.0.28", transactionId: () => "tx-upgrade", failpoint(name) { if (name === "after-journal-create") throw new Error("crash"); } }).run("upgrade", { targetRoot });
  const manifest = JSON.parse(fs.readFileSync(path.join(targetRoot, ".oak", "manifest.json"), "utf8"));
  manifest.updated_at = "2026-07-22T00:00:00.000Z";
  fs.writeFileSync(path.join(targetRoot, ".oak", "manifest.json"), canonicalManifestBytes(manifest));
  assert.equal((await managerFixture(sourceRoot).run("rollback", { targetRoot })).exitCode, 2);
});

export { deterministicDeps, makeFixture };
