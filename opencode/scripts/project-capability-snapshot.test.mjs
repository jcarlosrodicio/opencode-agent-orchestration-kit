import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(scriptDir, "project-capability-snapshot.mjs");

function runSnapshot(dir, extraArgs = []) {
  const args = [scriptPath, "--dir", dir, ...extraArgs];
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 10000,
  });
  return result;
}

function parseOutput(result) {
  assert.equal(result.status, 0, `Script failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function makeEmptyDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "opencode-snapshot-empty-"));
}

function makeRepoWith(files) {
  const tmp = makeEmptyDir();
  for (const [rel, content] of Object.entries(files)) {
    const fullPath = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }
  return tmp;
}

// ── Test 1: Current repo detects Node/TypeScript/harness ────────────────

test("current repo detects node stack", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const stackIds = snapshot.stacks_detected.map((s) => s.id);
  assert.ok(stackIds.includes("node"), "should detect node stack");
});

test("current repo detects orchestration and documentation domains", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const domainIds = snapshot.domains_detected.map((d) => d.id);
  assert.ok(domainIds.includes("orchestration"), "should detect orchestration domain");
  assert.ok(domainIds.includes("documentation"), "should detect documentation domain");
});

test("current repo detects harness, skills-catalog surfaces", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const surfaceIds = snapshot.surfaces_detected.map((s) => s.id);
  assert.ok(surfaceIds.includes("harness"), "should detect harness surface");
  assert.ok(surfaceIds.includes("skills-catalog"), "should detect skills-catalog surface");
});

// ── Test 2: Empty repo produces empty arrays with unknowns ──────────────

test("empty repo produces snapshot with empty arrays and unknowns", () => {
  const tmp = makeEmptyDir();
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    assert.equal(snapshot.stacks_detected.length, 0, "stacks should be empty");
    assert.equal(snapshot.domains_detected.length, 0, "domains should be empty");
    assert.equal(snapshot.surfaces_detected.length, 0, "surfaces should be empty");
    assert.ok(Array.isArray(snapshot.unknowns), "unknowns should be an array");
    assert.ok(snapshot.unknowns.length > 0, "unknowns should be populated for empty repo");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 3: Determinism ────────────────────────────────────────────────

test("two consecutive runs produce identical output except generated_at", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result1 = runSnapshot(repoRoot);
  const result2 = runSnapshot(repoRoot);

  const snapshot1 = parseOutput(result1);
  const snapshot2 = parseOutput(result2);

  // Compare everything except generated_at
  const { generated_at: _, ...rest1 } = snapshot1;
  const { generated_at: __, ...rest2 } = snapshot2;

  // Sort arrays by id for stable comparison
  const sortById = (arr) => [...arr].sort((a, b) => (a.id || "").localeCompare(b.id || ""));
  const sortEvidence = (arr) =>
    [...arr].map((item) => ({
      ...item,
      evidence: [...(item.evidence || [])].sort(),
    }));

  assert.deepEqual(
    sortById(sortEvidence(rest1.stacks_detected)),
    sortById(sortEvidence(rest2.stacks_detected)),
    "stacks_detected should be deterministic",
  );
  assert.deepEqual(
    sortById(sortEvidence(rest1.domains_detected)),
    sortById(sortEvidence(rest2.domains_detected)),
    "domains_detected should be deterministic",
  );
  assert.deepEqual(
    sortById(sortEvidence(rest1.surfaces_detected)),
    sortById(sortEvidence(rest2.surfaces_detected)),
    "surfaces_detected should be deterministic",
  );
  assert.deepEqual(rest1.unknowns.sort(), rest2.unknowns.sort(), "unknowns should be deterministic");
});

// ── Test 4: Every detection has evidence ────────────────────────────────

test("every detection has at least one evidence file", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  for (const item of snapshot.stacks_detected) {
    assert.ok(item.evidence && item.evidence.length > 0, `stack ${item.id} missing evidence`);
  }
  for (const item of snapshot.domains_detected) {
    assert.ok(item.evidence && item.evidence.length > 0, `domain ${item.id} missing evidence`);
  }
  for (const item of snapshot.surfaces_detected) {
    assert.ok(item.evidence && item.evidence.length > 0, `surface ${item.id} missing evidence`);
  }
});

// ── Test 5: Schema version is 1 ────────────────────────────────────────

test("snapshot has schema_version 1", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  assert.equal(snapshot.schema_version, 1);
});

// ── Test 6: repo_root is absolute path ──────────────────────────────────

test("repo_root is an absolute path", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  assert.ok(path.isAbsolute(snapshot.repo_root), "repo_root should be absolute");
  assert.equal(snapshot.repo_root, repoRoot);
});

// ── Test 7: Module export works ─────────────────────────────────────────

test("script exports generateSnapshot function", async () => {
  const mod = await import("./project-capability-snapshot.mjs");
  assert.equal(typeof mod.generateSnapshot, "function");
});

// ── Test 8: Generated-by and generated-at ───────────────────────────────

test("snapshot has generated_by and generated_at fields", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  assert.equal(typeof snapshot.generated_by, "string");
  assert.ok(snapshot.generated_by.length > 0, "generated_by should not be empty");
  assert.equal(typeof snapshot.generated_at, "string");
  // Validate ISO-8601-ish format
  assert.ok(!isNaN(Date.parse(snapshot.generated_at)), "generated_at should be a valid date");
});

// ── Test 9: Custom repo with Flutter signals ────────────────────────────

test("repo with pubspec.yaml detects flutter stack", () => {
  const tmp = makeRepoWith({
    "pubspec.yaml": "name: my_app\ndependencies:\n  flutter:\n    sdk: flutter\n",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const stackIds = snapshot.stacks_detected.map((s) => s.id);
    assert.ok(stackIds.includes("flutter"), "should detect flutter stack");

    const flutter = snapshot.stacks_detected.find((s) => s.id === "flutter");
    assert.equal(flutter.confidence, "high");
    assert.ok(flutter.evidence.includes("pubspec.yaml"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 10: Custom repo with Go signals ────────────────────────────────

test("repo with go.mod detects go stack", () => {
  const tmp = makeRepoWith({
    "go.mod": "module example.com/foo\n\ngo 1.21\n",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const stackIds = snapshot.stacks_detected.map((s) => s.id);
    assert.ok(stackIds.includes("go"), "should detect go stack");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("repo with Node scripts detects node stack without a package manifest", () => {
  const tmp = makeRepoWith({
    "scripts/tool.mjs": "#!/usr/bin/env node\nconsole.log('ok');\n",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const node = snapshot.stacks_detected.find((stack) => stack.id === "node");
    assert.ok(node, "should detect node stack");
    assert.equal(node.confidence, "medium");
    assert.ok(node.evidence.includes("scripts/tool.mjs"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 11: Custom repo with test files detects testing domain ─────────

test("repo with test files detects testing domain", () => {
  const tmp = makeRepoWith({
    "src/utils.test.js": "test('works', () => {})",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const domainIds = snapshot.domains_detected.map((d) => d.id);
    assert.ok(domainIds.includes("testing"), "should detect testing domain");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("repo with docs/ai/specs detects specification domain", () => {
  const tmp = makeRepoWith({
    "docs/ai/specs/example.md": "# Example spec\n",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const domainIds = snapshot.domains_detected.map((d) => d.id);
    assert.ok(domainIds.includes("specification"), "should detect specification domain");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 11b: Custom repo with tsconfig detects typescript ─────────────

test("repo with tsconfig.json detects typescript stack", () => {
  const tmp = makeRepoWith({
    "tsconfig.json": '{"compilerOptions": {"target": "ES2020"}}',
    "src/index.ts": "export const x = 1;",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const stackIds = snapshot.stacks_detected.map((s) => s.id);
    assert.ok(stackIds.includes("typescript"), "should detect typescript stack");

    const ts = snapshot.stacks_detected.find((s) => s.id === "typescript");
    assert.equal(ts.confidence, "high");
    assert.ok(ts.evidence.includes("tsconfig.json"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 12: Output written to file with --output ──────────────────────

test("--output writes JSON to file", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const outFile = path.join(os.tmpdir(), `opencode-snapshot-test-${Date.now()}.json`);
  try {
    const result = runSnapshot(repoRoot, ["--output", outFile]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fs.existsSync(outFile), "output file should exist");

    const content = fs.readFileSync(outFile, "utf8");
    const snapshot = JSON.parse(content);
    assert.equal(snapshot.schema_version, 1);
  } finally {
    fs.rmSync(outFile, { force: true });
  }
});

// ── Verification authority detection ────────────────────────────────────

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" },
  });
}

function makeGitRepoWith(files) {
  const tmp = makeRepoWith(files);
  git(tmp, ["init", "-q", "."]);
  git(tmp, ["add", "-A"]);
  git(tmp, ["commit", "-qm", "base"]);
  return tmp;
}

function snapshotOf(dir) {
  return parseOutput(runSnapshot(dir));
}

test("a policy that only exists in the working tree is not authority", () => {
  const tmp = makeGitRepoWith({ "README.md": "# Fixture\n" });
  try {
    const policy = JSON.stringify({
      version: 1,
      checks: [["true"]],
      full: [["true"]],
      use_cases: {},
      map: [],
    });
    fs.mkdirSync(path.join(tmp, ".opencode"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".opencode", "verification.json"), `${policy}\n`);

    const { verification } = snapshotOf(tmp);
    assert.equal(verification.state, "detected");
    assert.equal(verification.mode, "manual");
    assert.equal(verification.authority, "unverified");
    assert.equal(verification.trusted, false);
    assert.equal(verification.reason, "presence_without_base_authority");
    assert.equal(verification.signals.policy.at_head, "present");
    assert.equal(verification.signals.policy.is_authority, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a Norma runner at the base is a capability, never authority without the opt-in", () => {
  const tmp = makeGitRepoWith({
    "README.md": "# Fixture\n",
    "scripts/harness/VERSION": "0.30.1\n",
    "scripts/harness/verify": "#!/bin/sh\nprintf 'EXECUTED\\n' > runner-canary.txt\nexit 0\n",
  });
  try {
    fs.chmodSync(path.join(tmp, "scripts", "harness", "verify"), 0o755);
    const { verification } = snapshotOf(tmp);
    assert.equal(verification.mode, "manual");
    assert.equal(verification.signals.norma.at_head, "present");
    assert.equal(verification.authority, "unverified");
    assert.equal(verification.trusted, false);
    assert.equal(verification.reason, "presence_at_head_only");
    assert.equal(verification.signals.norma.is_authority, false);
    // Reading the repository never runs the project's runner.
    assert.equal(fs.existsSync(path.join(tmp, "runner-canary.txt")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the committed opt-in is what makes Norma authority, and it still runs nothing", () => {
  const tmp = makeGitRepoWith({
    "README.md": "# Fixture\n",
    ".gitignore": ".harness/\n.opencode/loops/\n.opencode/runs/\n",
    ".opencode/verification.json": '{"version":1,"runner":"norma"}\n',
    "scripts/harness/VERSION": "0.30.1\n",
    "scripts/harness/verify": "#!/bin/sh\nprintf 'EXECUTED\\n' > runner-canary.txt\nexit 0\n",
  });
  try {
    fs.chmodSync(path.join(tmp, "scripts", "harness", "verify"), 0o755);
    const { verification } = snapshotOf(tmp);
    assert.equal(verification.mode, "norma");
    assert.equal(verification.authority, "base");
    assert.equal(verification.trusted, true);
    assert.equal(verification.reason, null);
    assert.equal(verification.signals.norma.at_head, "present");
    assert.equal(verification.signals.norma.is_authority, true);
    assert.equal(fs.existsSync(path.join(tmp, "runner-canary.txt")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an opted-in runner over unignored runtime state is reported blocked, not trusted", () => {
  const tmp = makeGitRepoWith({
    "README.md": "# Fixture\n",
    ".opencode/verification.json": '{"version":1,"runner":"norma"}\n',
    "scripts/harness/VERSION": "0.30.1\n",
    "scripts/harness/verify": "#!/bin/sh\nexit 0\n",
  });
  try {
    fs.chmodSync(path.join(tmp, "scripts", "harness", "verify"), 0o755);
    const { verification } = snapshotOf(tmp);
    assert.equal(verification.mode, "norma");
    assert.equal(verification.blocked, true);
    assert.equal(verification.block_reason, "runtime_not_ignored");
    assert.equal(verification.trusted, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a native map at the base is authority without an opt-in", () => {
  const tmp = makeGitRepoWith({
    "README.md": "# Fixture\n",
    ".opencode/verification.json": `${JSON.stringify({
      version: 1,
      checks: [["true"]],
      full: [["true"]],
      use_cases: {},
      map: [],
    })}\n`,
  });
  try {
    const { verification } = snapshotOf(tmp);
    assert.equal(verification.mode, "policy");
    assert.equal(verification.authority, "base");
    assert.equal(verification.trusted, true);
    assert.equal(verification.signals.policy.is_authority, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a directory inside a worktree reports the mode as unknown, not guessed", () => {
  const tmp = makeGitRepoWith({ "README.md": "# Fixture\n" });
  try {
    const nested = path.join(tmp, "nested");
    fs.mkdirSync(nested);
    const { verification, unknowns } = snapshotOf(nested);
    assert.equal(verification.state, "unknown");
    assert.equal(verification.mode, null);
    assert.equal(verification.authority, "unverified");
    assert.equal(verification.trusted, false);
    assert.equal(verification.reason, "not_a_worktree_root");
    assert.ok(unknowns.includes("no_verification_mode_detected"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a repository without a trusted policy reports manual with no authority", () => {
  const tmp = makeEmptyDir();
  try {
    const { verification } = snapshotOf(tmp);
    assert.equal(verification.state, "detected");
    assert.equal(verification.mode, "manual");
    assert.equal(verification.authority, "none");
    assert.equal(verification.trusted, false);
    assert.equal(verification.reason, null);
    assert.equal(verification.signals.norma.at_head, "absent");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


// ── Test 13: Security domain detects SKILL.md in directory with keyword ──

test("security domain detects skills/security-and-hardening/SKILL.md", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const sec = snapshot.domains_detected.find((d) => d.id === "security");
  assert.ok(sec, "should detect security domain");
  const skillFiles = sec.evidence.filter((e) => e.includes("SKILL.md"));
  assert.ok(
    skillFiles.some((f) => f.includes("security-and-hardening")),
    `security domain should include SKILL.md from security-and-hardening directory, got: ${JSON.stringify(skillFiles)}`,
  );
});

// ── Test 14: Debugging domain detects SKILL.md in directory with keyword ──

test("debugging domain detects skills/debugging-and-error-recovery/SKILL.md", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const dbg = snapshot.domains_detected.find((d) => d.id === "debugging");
  assert.ok(dbg, "should detect debugging domain");
  const skillFiles = dbg.evidence.filter((e) => e.includes("SKILL.md"));
  assert.ok(
    skillFiles.some((f) => f.includes("debugging-and-error-recovery")),
    `debugging domain should include SKILL.md from debugging-and-error-recovery directory, got: ${JSON.stringify(skillFiles)}`,
  );
});

// ── Test 15: Documentation domain is not duplicated ───────────────────────

test("documentation domain appears exactly once in domains_detected", () => {
  const repoRoot = path.resolve(scriptDir, "..");
  const result = runSnapshot(repoRoot);
  const snapshot = parseOutput(result);

  const docCount = snapshot.domains_detected.filter((d) => d.id === "documentation").length;
  assert.equal(docCount, 1, "documentation should appear exactly once");
});

// ── Test 16: Custom repo with security dir detects security domain ────────

test("repo with security-and-hardening dir detects security domain with SKILL.md", () => {
  const tmp = makeRepoWith({
    "skills/security-and-hardening/SKILL.md": "# Security and Hardening",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const sec = snapshot.domains_detected.find((d) => d.id === "security");
    assert.ok(sec, "should detect security domain");
    assert.ok(
      sec.evidence.some((e) => e.includes("SKILL.md")),
      `security evidence should include SKILL.md, got: ${JSON.stringify(sec.evidence)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── Test 17: Custom repo with debugging dir detects debugging domain ──────

test("repo with debugging-and-error-recovery dir detects debugging domain with SKILL.md", () => {
  const tmp = makeRepoWith({
    "skills/debugging-and-error-recovery/SKILL.md": "# Debugging and Error Recovery",
  });
  try {
    const result = runSnapshot(tmp);
    const snapshot = parseOutput(result);

    const dbg = snapshot.domains_detected.find((d) => d.id === "debugging");
    assert.ok(dbg, "should detect debugging domain");
    assert.ok(
      dbg.evidence.some((e) => e.includes("SKILL.md")),
      `debugging evidence should include SKILL.md, got: ${JSON.stringify(dbg.evidence)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
