import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EVIDENCE_SCHEMA,
  PLAN_SCHEMA,
  POLICY_PATH,
  VerificationError,
  inspectVerification,
  isIgnorableRuntimeStatus,
  main,
  verificationPlan,
  verify,
} from "./adaptive-verification.mjs";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "adaptive-verification.mjs");

test("only untracked runtime state is ignorable, at the root or under a subdirectory", () => {
  assert.equal(isIgnorableRuntimeStatus("??", ".opencode/loops/task.md"), true);
  assert.equal(isIgnorableRuntimeStatus("??", "packages/app/.opencode/runs/x.json"), true);
  assert.equal(isIgnorableRuntimeStatus("??", "packages/app/.harness"), true);
  assert.equal(isIgnorableRuntimeStatus(" M", "packages/app/.opencode/loops/task.md"), false);
  assert.equal(isIgnorableRuntimeStatus("??", "packages/app/x.opencode/loops/task.md"), false);
  assert.equal(isIgnorableRuntimeStatus("??", "packages/app/.opencode/verification.json"), false);
});


function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-adaptive-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "adaptive@example.invalid"]);
  git(root, ["config", "user.name", "Adaptive Verification"]);
  return root;
}

function write(root, file, content) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function commitAll(root, message = "base") {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", message]);
  return git(root, ["rev-parse", "HEAD"]).trim();
}

function marker(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "oak-adaptive-marker-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "runs.log");
}

function append(file, text) {
  return [
    process.execPath,
    "-e",
    "require('node:fs').appendFileSync(process.argv[1], process.argv[2] + '\\n')",
    file,
    text,
  ];
}

function failing() {
  return [process.execPath, "-e", "process.exit(1)"];
}

function quiet() {
  return [process.execPath, "-e", "process.exit(0)"];
}

function failIfFile(file) {
  return [
    process.execPath,
    "-e",
    "process.exit(require('node:fs').existsSync(process.argv[1]) ? 1 : 0)",
    file,
  ];
}

function policy(overrides = {}) {
  return {
    version: 1,
    checks: [],
    full: [quiet()],
    use_cases: {},
    map: [],
    ...overrides,
  };
}

function putPolicy(root, document) {
  write(root, POLICY_PATH, `${JSON.stringify(document, null, 2)}\n`);
}

function evidencePath(root, slug) {
  return path.join(root, ".opencode/loops", `${slug}.verification.json`);
}

function readEvidence(root, slug) {
  return JSON.parse(fs.readFileSync(evidencePath(root, slug), "utf8"));
}

function evidenceText(root, slug) {
  return fs.readFileSync(evidencePath(root, slug), "utf8");
}

function assertCode(expected) {
  return (error) => {
    assert.ok(error instanceof VerificationError, `expected VerificationError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, expected, `expected ${expected}, got ${error.code}: ${error.message}`);
    return true;
  };
}

// A base repository whose policy maps src/ to one scoped use case.
function policyRepo(t, { checks = [quiet()], full = [quiet()], unit = quiet(), extra = {} } = {}) {
  const root = repo(t);
  const log = marker(t);
  const mapped = (argv) => argv.map((part) => (part === ":log" ? log : part));
  putPolicy(root, policy({
    checks: checks.map(mapped),
    full: full.map(mapped),
    use_cases: { unit: { commands: [mapped(unit)] } },
    map: [{ prefix: "src", use_cases: ["unit"] }],
    ...extra,
  }));
  write(root, "src/a.js", "export const a = 1;\n");
  const base = commitAll(root);
  return { root, log, base };
}

test("an untracked runtime file named like a glob never hides tracked content from the tree identity", (t) => {
  const { root } = policyRepo(t);
  write(root, ".opencode/runs/a", "tracked\n");
  commitAll(root, "tracked runtime file");
  write(root, ".opencode/runs/[a]", "untracked\n");

  const evidence = verify({ root, slug: "glob-name" });
  assert.equal(evidence.tree, git(root, ["rev-parse", "HEAD^{tree}"]).trim());
});

// --- policy mode: positive path -------------------------------------------

test("scoped plan selects the union of mapped use cases and verify records a pass", (t) => {
  const { root, log } = policyRepo(t, {
    checks: [append(":log", "checks")],
    full: [append(":log", "full")],
    unit: append(":log", "unit"),
  });
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.schema, PLAN_SCHEMA);
  assert.equal(plan.mode, "policy");
  assert.equal(plan.profile, "scoped");
  assert.deepEqual(plan.use_cases, ["unit"]);
  assert.equal(plan.blocked, false);
  assert.equal(plan.manual, false);
  assert.equal(plan.changed_count, 1);
  assert.deepEqual(plan.changed, [{ path: "src/a.js", status: "M" }]);
  assert.equal(plan.required.length, 2, "checks plus the scoped command");
  assert.equal(plan.required[0][0], process.execPath);
  assert.equal(plan.required[1][3], log);

  const evidence = verify({ root, slug: "task-one" });
  assert.equal(evidence.schema, EVIDENCE_SCHEMA);
  assert.equal(evidence.slug, "task-one");
  assert.equal(evidence.mode, "policy");
  assert.equal(evidence.profile, "scoped");
  assert.equal(evidence.result, "passed");
  assert.deepEqual(evidence.use_cases, ["unit"]);
  assert.equal(evidence.required.length, 2);
  assert.deepEqual(evidence.executed, evidence.required);
  assert.match(evidence.tree, /^[0-9a-f]{40,64}$/);
  assert.match(evidence.base, /^[0-9a-f]{40,64}$/);
  assert.equal(evidence.policy.path, POLICY_PATH);
  assert.match(evidence.policy.blob, /^[0-9a-f]{40,64}$/);
  assert.equal(fs.readFileSync(log, "utf8"), "checks\nunit\n");
  assert.deepEqual(evidence.limitations, ["none"]);
});

test("inspect revalidates a passing run and ignores runtime evidence directories", (t) => {
  const { root } = policyRepo(t, { checks: [quiet()], unit: quiet() });
  write(root, "src/a.js", "export const a = 3;\n");
  const evidence = verify({ root, slug: "delivery" });

  const inspected = inspectVerification({ root, slug: "delivery" });
  assert.deepEqual(inspected, evidence);

  // Evidence and runs are runtime state: writing more of it must not stale the run.
  write(root, ".opencode/loops/notes.txt", "not code\n");
  write(root, ".opencode/runs/active.json", "{}\n");
  assert.deepEqual(inspectVerification({ root, slug: "delivery" }), evidence);

  // Running again on the same tree is a pass, not a "nothing to verify".
  assert.equal(verify({ root, slug: "delivery" }).result, "passed");
  fs.writeFileSync(path.join(root, "src/a.js"), "export const a = 4;\n");
  assert.throws(() => inspectVerification({ root, slug: "delivery" }), assertCode("verification_stale"));
});

test("a second mapped prefix is unioned across the changed paths", (t) => {
  const { root } = policyRepo(t, {
    checks: [quiet()],
    unit: append(":log", "shared"),
  });
  const document = JSON.parse(fs.readFileSync(path.join(root, POLICY_PATH), "utf8"));
  document.use_cases.shared = { commands: [append(":log", "shared")] };
  document.use_cases.other = { commands: [append(":log", "other")] };
  document.map.push({ prefix: "lib", use_cases: ["shared", "other"] });
  document.map.push({ prefix: "lib/deep", use_cases: ["other"] });
  putPolicy(root, document);
  commitAll(root, "map");

  write(root, "lib/deep/b.js", "export const b = 2;\n");
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.profile, "scoped");
  assert.deepEqual(plan.use_cases.sort(), ["other", "shared", "unit"]);
  assert.equal(plan.commands.length, 3, "one duplicated command collapses");
});

// --- policy mode: manual compatibility ------------------------------------

test("without a policy the plan is FULL manual and verify never fabricates a pass", (t) => {
  const root = repo(t);
  write(root, "src/a.js", "export const a = 1;\n");
  commitAll(root);
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "manual");
  assert.equal(plan.manual, true);
  assert.equal(plan.profile, "full");
  assert.deepEqual(plan.required, []);
  assert.equal(plan.blocked, false);
  assert.equal(inspectVerification({ root, slug: "legacy" }), null);

  assert.throws(() => verify({ root, slug: "legacy" }), assertCode("verification_manual_full"));
  assert.equal(fs.existsSync(evidencePath(root, "legacy")), false);
});

test("a policy only in the working tree is untrusted and plans a manual full run", (t) => {
  const root = repo(t);
  write(root, "src/a.js", "export const a = 1;\n");
  commitAll(root);
  putPolicy(root, policy({ full: [failing()] }));
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "manual");
  assert.equal(plan.manual, true);
  assert.ok(plan.limitations.includes("policy_untrusted"));
  assert.equal(plan.blocked, false);
  assert.equal(inspectVerification({ root, slug: "untrusted" }), null, "a policy only at head raises no obligation");
  assert.throws(() => verify({ root, slug: "untrusted" }), assertCode("verification_manual_full"));
});

test("outside a git checkout the plan is manual instead of an exception", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "oak-adaptive-nogit-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const plan = verificationPlan({ root: directory });
  assert.equal(plan.mode, "manual");
  assert.equal(plan.manual, true);
  assert.ok(plan.limitations.includes("not_a_git_repository"));
  assert.equal(inspectVerification({ root: directory, slug: "x" }), null);
});

// --- policy mode: invalidation, failures, staleness -----------------------

test("a failed command invalidates the previous pass and records the failure", (t) => {
  const flag = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oak-adaptive-flag-")), "fail");
  t.after(() => fs.rmSync(path.dirname(flag), { recursive: true, force: true }));
  const { root, log } = policyRepo(t, { checks: [append(":log", "checks")], unit: failIfFile(flag) });
  write(root, "src/a.js", "export const a = 2;\n");
  assert.equal(verify({ root, slug: "task" }).result, "passed");
  assert.match(fs.readFileSync(log, "utf8"), /checks/);

  // The scoped command now fails, after the checks already ran.
  fs.writeFileSync(flag, "fail\n");

  assert.throws(() => verify({ root, slug: "task" }), assertCode("verification_failed"));
  const evidence = readEvidence(root, "task");
  assert.equal(evidence.result, "failed");
  assert.equal(evidence.executed.length, 1, "the checks ran; the scoped command did not");
  assert.deepEqual(evidence.executed, evidence.required.slice(0, 1));
  assert.throws(() => inspectVerification({ root, slug: "task" }), assertCode("verification_failed"));
});

test("a command that writes a tracked file plans and runs, but publishes no pass", (t) => {
  const { root } = policyRepo(t, {
    checks: [quiet()],
    unit: [process.execPath, "-e", "require('node:fs').writeFileSync('src/a.js', 'mutated\\n')"],
  });  write(root, "src/a.js", "export const a = 2;\n");

  assert.throws(() => verify({ root, slug: "mutating" }), assertCode("verification_stale"));
  const evidence = readEvidence(root, "mutating");
  assert.equal(evidence.result, "stale");
  assert.throws(() => inspectVerification({ root, slug: "mutating" }), assertCode("verification_failed"));
});

test("missing evidence with a policy is refused, and a corrupt file is refused", (t) => {
  const { root } = policyRepo(t);
  assert.throws(() => inspectVerification({ root, slug: "absent" }), assertCode("verification_missing"));

  fs.mkdirSync(path.join(root, ".opencode/loops"), { recursive: true });
  fs.writeFileSync(evidencePath(root, "absent"), "{ not json\n");
  assert.throws(() => inspectVerification({ root, slug: "absent" }), assertCode("verification_corrupt"));
});

test("inspect refuses evidence for another slug and a symlinked evidence file", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "one" });
  assert.throws(() => inspectVerification({ root, slug: "two" }), assertCode("verification_missing"));

  fs.symlinkSync(evidencePath(root, "one"), evidencePath(root, "two"));
  assert.throws(() => verify({ root, slug: "two" }), assertCode("unsafe_path"));
  assert.throws(() => inspectVerification({ root, slug: "two" }), assertCode("unsafe_path"));
});

test("the loops directory may not be a symlink", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "oak-adaptive-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, ".opencode/loops"));
  assert.throws(() => verify({ root, slug: "x" }), assertCode("unsafe_path"));
});

test("a failed command is named with the end of its output, outside the evidence", (t) => {
  const { root } = policyRepo(t, {
    unit: [
      process.execPath,
      "-e",
      "console.log('FIRST-LINE'); console.log('x'.repeat(20000)); console.error('\\u001b[31mgot ' + (40 + 2) + '\\u001b[0m'); process.exit(3)",
    ],
  });
  write(root, "src/a.js", "export const a = 2;\n");
  let stderr = "";
  const io = { stdout: { write() {} }, stderr: { write: (text) => { stderr += text; } } };

  assert.equal(main(["verify", "--root", root, "--slug", "diagnosis"], io), 1);
  assert.match(stderr, /^verification_failed: a required command failed \(exit_3\)\ncommand: \[.*process\.exit\(3\)/);
  assert.match(stderr, /\nx+\ngot 42\n$/);
  assert.equal(stderr.includes("FIRST-LINE\n"), false);
  assert.ok(stderr.length < 5000);
  assert.equal(evidenceText(root, "diagnosis").includes("got 42"), false);
  assert.equal(readEvidence(root, "diagnosis").result, "failed");
});

test("output and environment are never persisted", (t) => {
  const secret = "OAK_SECRET_VALUE_9f3c";
  process.env.OAK_TEST_SECRET = secret;
  t.after(() => {
    delete process.env.OAK_TEST_SECRET;
  });
  const { root } = policyRepo(t, {
    checks: [[process.execPath, "-e", "process.stdout.write(process.env.OAK_TEST_SECRET || '')"]],
    unit: [process.execPath, "-e", "process.stderr.write(process.env.OAK_TEST_SECRET || '')"],
  });
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "quiet" });
  assert.equal(evidenceText(root, "quiet").includes(secret), false);
});

test("inspect refuses evidence once the base moved", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "moved-base" });
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "land the change"]);
  assert.throws(() => inspectVerification({ root, slug: "moved-base" }), assertCode("verification_stale"));
});

// --- policy mode: lock ----------------------------------------------------

test("a live lock refuses the run and leaves the previous pass alone", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  const previous = verify({ root, slug: "locked" });
  const lock = path.join(root, ".opencode/loops/.verification.lock");
  fs.writeFileSync(lock, `${JSON.stringify({ pid: process.pid, slug: "other", acquired_at: new Date().toISOString() })}\n`);

  assert.throws(() => verify({ root, slug: "locked" }), assertCode("verification_locked"));
  assert.deepEqual(inspectVerification({ root, slug: "locked" }), previous);
});

test("a lock from a dead process is reclaimed", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  const lock = path.join(root, ".opencode/loops/.verification.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, `${JSON.stringify({ pid: 2 ** 22 + 7, slug: "gone", acquired_at: new Date().toISOString() })}\n`);
  assert.equal(verify({ root, slug: "reclaimed" }).result, "passed");
  assert.equal(fs.existsSync(lock), false);
});

// --- policy mode: full fallbacks -----------------------------------------

test("a deleted file, an unmapped path and a staged rename all fall back to full", (t) => {
  const { root } = policyRepo(t, {
    full: [append(":log", "full")],
    unit: append(":log", "unit"),
  });

  fs.rmSync(path.join(root, "src/a.js"));
  let plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.equal(plan.full_reason, "deleted:src/a.js");

  git(root, ["checkout", "--", "src/a.js"]);
  write(root, "other/b.js", "export const b = 1;\n");
  plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.equal(plan.full_reason, "unmapped:other/b.js");

  fs.rmSync(path.join(root, "other/b.js"));
  git(root, ["mv", "src/a.js", "src/c.js"]);
  plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.equal(plan.full_reason, "renamed:src/c.js");
});

test("an unmapped path runs checks plus the base full command", (t) => {
  const { root, log } = policyRepo(t, {
    checks: [append(":log", "checks")],
    full: [append(":log", "full")],
  });
  write(root, "other/b.js", "export const b = 1;\n");
  const evidence = verify({ root, slug: "full-run" });
  assert.equal(evidence.profile, "full");
  assert.equal(fs.readFileSync(log, "utf8"), "checks\nfull\n");
});

test("a changed policy is never used to narrow or to add commands", (t) => {
  const { root, log } = policyRepo(t, {
    checks: [append(":log", "base-checks")],
    full: [append(":log", "base-full")],
    unit: append(":log", "base-unit"),
  });
  const head = JSON.parse(fs.readFileSync(path.join(root, POLICY_PATH), "utf8"));
  head.checks = [append(":log", "head-checks")];
  head.full = [append(":log", "head-full")];
  head.use_cases.unit.commands = [append(":log", "head-unit")];
  putPolicy(root, head);
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.equal(plan.full_reason, "policy_changed");
  assert.ok(plan.limitations.includes("policy_changed"));
  assert.deepEqual(plan.commands, [append(log, "base-full")]);

  const evidence = verify({ root, slug: "policy-change" });
  assert.equal(evidence.profile, "full");
  assert.equal(fs.readFileSync(log, "utf8"), "base-checks\nbase-full\n");
});

test("a policy deleted in the working tree still leaves the base policy in charge", (t) => {
  const { root, log } = policyRepo(t, {
    checks: [append(":log", "checks")],
    full: [append(":log", "full")],
  });
  fs.rmSync(path.join(root, POLICY_PATH));
  write(root, "src/a.js", "export const a = 2;\n");
  const plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.ok(plan.limitations.includes("policy_removed_at_head"));
  verify({ root, slug: "removed" });
  assert.equal(fs.readFileSync(log, "utf8"), "checks\nfull\n");
  assert.equal(readEvidence(root, "removed").policy.head, null);
});

test("an invalid policy at the base blocks instead of guessing", (t) => {
  const root = repo(t);
  putPolicy(root, { version: 1, checks: [], full: [quiet()], use_cases: {}, map: [], unknown: true });
  write(root, "src/a.js", "export const a = 1;\n");
  commitAll(root);
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = verificationPlan({ root });
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "policy_invalid");
  assert.throws(() => verify({ root, slug: "broken" }), assertCode("verification_blocked"));
  assert.equal(readEvidence(root, "broken").result, "blocked");
  assert.throws(() => inspectVerification({ root, slug: "broken" }), assertCode("verification_failed"));
});

test("an invalid policy only at the head falls back to the base full command", (t) => {
  const { root, log } = policyRepo(t, { checks: [append(":log", "checks")], full: [append(":log", "full")] });
  write(root, POLICY_PATH, "{ broken\n");
  write(root, "src/a.js", "export const a = 2;\n");
  const plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
  assert.ok(plan.limitations.includes("policy_changed"));
  verify({ root, slug: "head-broken" });
  assert.equal(fs.readFileSync(log, "utf8"), "checks\nfull\n");
});

test("the policy is read from origin/HEAD, not from a moved local main", (t) => {
  const root = repo(t);
  const log = marker(t);
  putPolicy(root, policy({
    checks: [append(log, "old-checks")],
    full: [append(log, "old-full")],
    use_cases: { unit: { commands: [append(log, "old-unit")] } },
    map: [{ prefix: "src", use_cases: ["unit"] }],
  }));
  write(root, "src/a.js", "export const a = 1;\n");
  const base = commitAll(root);
  git(root, ["update-ref", "refs/remotes/origin/main", base]);
  git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);

  const head = JSON.parse(fs.readFileSync(path.join(root, POLICY_PATH), "utf8"));
  head.checks = [append(log, "new-checks")];
  head.full = [append(log, "new-full")];
  putPolicy(root, head);
  write(root, "src/a.js", "export const a = 2;\n");
  commitAll(root, "policy moved on main");

  const plan = verificationPlan({ root });
  assert.equal(plan.base, base);
  assert.equal(plan.base_ref, "origin/main");
  verify({ root, slug: "origin" });
  assert.equal(fs.readFileSync(log, "utf8"), "old-checks\nold-full\n");
});

test("a base ref that is not an ancestor fails clearly instead of using an old merge base", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  git(root, ["switch", "-q", "-c", "side"]);
  write(root, "src/a.js", "export const a = 'side';\n");
  const side = commitAll(root, "side");
  git(root, ["switch", "-q", "main"]);
  git(root, ["update-ref", "refs/remotes/origin/main", side]);

  assert.throws(() => verificationPlan({ root }), assertCode("base_diverged"));
  assert.throws(() => verify({ root, slug: "diverged" }), assertCode("base_diverged"));
});

test("a diverged origin/HEAD never falls back to a local main that is still an ancestor", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  git(root, ["switch", "-q", "-c", "side"]);
  write(root, "src/a.js", "export const a = 'side';\n");
  const side = commitAll(root, "side");
  git(root, ["switch", "-q", "main"]);
  git(root, ["update-ref", "refs/remotes/origin/side", side]);
  git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/side"]);

  assert.throws(() => verificationPlan({ root }), assertCode("base_diverged"));
});

test("tracked runtime state is a real change; untracked runtime state is ignored", (t) => {
  const { root } = policyRepo(t, { checks: [quiet()], unit: quiet() });
  write(root, ".opencode/runs/state.json", "{}\n");
  commitAll(root, "track runtime state");
  write(root, ".opencode/loops/notes.txt", "not code\n");
  write(root, ".opencode/runs/state.json", "{\"changed\":true}\n");

  const plan = verificationPlan({ root });
  assert.deepEqual(
    plan.changed.map((change) => change.path),
    [".opencode/runs/state.json"],
    "only the tracked runtime file is a change",
  );
  assert.equal(plan.profile, "full", "an unmapped tracked runtime file cannot be narrowed");
});

test("identity includes tracked runtime state instead of hiding it", (t) => {
  const { root } = policyRepo(t, { checks: [quiet()], unit: quiet() });
  write(root, ".opencode/runs/state.json", "{}\n");
  commitAll(root, "track runtime state");
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "tracked-runtime" });

  write(root, ".opencode/runs/state.json", "{\"changed\":true}\n");
  assert.throws(() => inspectVerification({ root, slug: "tracked-runtime" }), assertCode("verification_stale"));
  const plan = verificationPlan({ root });
  assert.equal(plan.profile, "full");
});


// --- Norma mode -----------------------------------------------------------

const FAKE_RUNNER = `#!/bin/sh
set -eu
mkdir -p .harness
fake=.harness/fake
get() { if [ -f "$fake" ]; then sed -n "s/^$1=//p" "$fake" | head -n 1; fi; }
mode=$(get mode); [ -n "$mode" ] || mode=changed
profile=$(get profile); [ -n "$profile" ] || profile=scoped
selection=$(get selection); [ -n "$selection" ] || selection=scripts/a.test.mjs
targets=$(get targets); [ -n "$targets" ] || targets=scripts/a.test.mjs
[ "$targets" = none ] && targets=""
base=$(get base)
[ -n "$base" ] || base=$(git rev-parse HEAD)
tree=$(get tree)
[ -n "$tree" ] || tree=$(git rev-parse 'HEAD^{tree}')
marker=$(get marker)
if [ -n "$marker" ]; then printf 'ran\\n' >> "$marker"; fi
if [ "$(get stamp)" = bad ]; then printf 'not a stamp\\n' > .harness/stamp; exit 0; fi
if [ "$(get stamp)" = skip ]; then exit 0; fi
schema=norma.stamp/2
[ "$(get schema)" = bad ] && schema=bad.schema
{
  printf '%s\\n' "$schema"
  printf 'at=%s\\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf 'branch=%s\\n' "$(git symbolic-ref -q --short HEAD || echo HEAD)"
  printf 'mode=%s\\n' "$mode"
  printf 'profile=%s\\n' "$profile"
  printf 'selection=%s\\n' "$selection"
  for target in $targets; do printf 'target=%s\\n' "$target"; done
  printf 'base=%s\\n' "$base"
  printf 'tree=%s\\n' "$tree"
  printf 'evidence=%s\\n' "$tree"
  printf 'run_id=-\\n'
} > .harness/stamp
exit_code=$(get exit)
[ -z "$exit_code" ] || { echo "fake runner refused"; exit "$exit_code"; }
`;

function normaRepo(t, { version = "0.30.0", optIn = true, ignored = true, runner = true } = {}) {
  const root = repo(t);
  const log = marker(t);
  write(root, "scripts/harness/verify", FAKE_RUNNER);
  fs.chmodSync(path.join(root, "scripts/harness/verify"), 0o755);
  write(root, "scripts/harness/VERSION", `${version}\n`);
  write(root, "scripts/a.test.mjs", "// test\n");
  if (ignored) write(root, ".gitignore", ".harness/\n.opencode/loops/\n.opencode/runs/\n");
  if (optIn) write(root, POLICY_PATH, `${JSON.stringify({ version: 1, runner: "norma" }, null, 2)}\n`);
  if (!runner) fs.rmSync(path.join(root, "scripts/harness/verify"));
  commitAll(root);
  write(root, ".harness/fake", `marker=${log}\n`);
  return { root, log };
}

function setFake(root, values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  write(root, ".harness/fake", lines.join(""));
}

test("Norma 0.30 delegates to verify --changed and records the stamp", (t) => {
  const { root, log } = normaRepo(t);
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "norma");
  assert.equal(plan.profile, "delegated");
  assert.equal(plan.blocked, false);
  assert.equal(plan.runner.version, "0.30.0");
  assert.deepEqual(plan.required, []);

  const evidence = verify({ root, slug: "norma" });
  assert.equal(evidence.mode, "norma");
  assert.equal(evidence.profile, "scoped");
  assert.deepEqual(evidence.required, [["scripts/a.test.mjs"]]);
  assert.deepEqual(evidence.executed, [["scripts/a.test.mjs"]]);
  assert.equal(evidence.runner.mode, "changed");
  assert.equal(evidence.runner.version, "0.30.0");
  assert.match(evidence.runner.tree, /^[0-9a-f]{40,64}$/);
  assert.equal(fs.readFileSync(log, "utf8"), "ran\n");

  assert.deepEqual(inspectVerification({ root, slug: "norma" }), evidence);
  write(root, "scripts/a.test.mjs", "// changed\n");
  assert.throws(() => inspectVerification({ root, slug: "norma" }), assertCode("verification_stale"));
});

test("a runner changed on the branch blocks before anything runs", (t) => {
  const { root, log } = normaRepo(t);
  fs.appendFileSync(path.join(root, "scripts/harness/verify"), "\n# edit\n");
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "norma");
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "runner_changed");

  assert.throws(() => verify({ root, slug: "blocked" }), assertCode("verification_blocked"));
  assert.equal(readEvidence(root, "blocked").result, "blocked");
  assert.throws(() => inspectVerification({ root, slug: "blocked" }), assertCode("verification_failed"));
  assert.equal(fs.existsSync(log), false, "the untrusted runner never ran");
});

test("lowering the runner version on the branch blocks instead of narrowing", (t) => {
  const { root, log } = normaRepo(t);
  write(root, "scripts/harness/VERSION", "0.29.0\n");
  const plan = verificationPlan({ root });
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "runner_changed");
  assert.throws(() => verify({ root, slug: "lowered" }), assertCode("verification_blocked"));
  assert.equal(fs.existsSync(log), false);
});

test("inspect refuses evidence once the runner changed", (t) => {
  const { root } = normaRepo(t);
  verify({ root, slug: "runner-moved" });
  assert.equal(inspectVerification({ root, slug: "runner-moved" }).result, "passed");
  fs.appendFileSync(path.join(root, "scripts/harness/verify"), "\n# edit\n");
  assert.throws(() => inspectVerification({ root, slug: "runner-moved" }), assertCode("verification_stale"));
});

test("a runner exit code or an unusable stamp is a failed run, not a pass", (t) => {
  const { root } = normaRepo(t);
  setFake(root, { marker: marker(t), exit: 1 });
  let stderr = "";
  const io = { stdout: { write() {} }, stderr: { write: (text) => { stderr += text; } } };
  assert.equal(main(["verify", "--root", root, "--slug", "exit"], io), 1);
  assert.match(stderr, /runner_exit_1[\s\S]*not recorded in the evidence\):\nfake runner refused\n$/);
  assert.equal(readEvidence(root, "exit").result, "failed");

  setFake(root, { marker: marker(t), stamp: "bad" });
  assert.throws(() => verify({ root, slug: "exit" }), assertCode("verification_failed"));
  assert.equal(readEvidence(root, "exit").result, "failed");
});

test("a stamp with a foreign base or a missing tree is refused", (t) => {
  const { root } = normaRepo(t);
  setFake(root, { marker: marker(t), base: "0".repeat(40) });
  assert.throws(() => verify({ root, slug: "foreign" }), assertCode("verification_failed"));

  const head = git(root, ["rev-parse", "HEAD"]).trim();
  setFake(root, { marker: marker(t), base: head, tree: "0".repeat(40) });
  assert.throws(() => verify({ root, slug: "foreign" }), assertCode("verification_failed"));
});

test("a runner that exits 0 without writing a fresh stamp does not pass", (t) => {
  const { root } = normaRepo(t);
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const tree = git(root, ["rev-parse", "HEAD^{tree}"]).trim();
  write(root, ".harness/stamp", [
    "norma.stamp/2",
    "at=2020-01-01T00:00:00Z",
    "branch=main",
    "mode=changed",
    "profile=scoped",
    "selection=scripts/a.test.mjs",
    "target=scripts/a.test.mjs",
    `base=${head}`,
    `tree=${tree}`,
    `evidence=${tree}`,
    "run_id=-",
    "",
  ].join("\n"));
  setFake(root, { marker: marker(t), stamp: "skip" });
  assert.throws(() => verify({ root, slug: "stale-stamp" }), assertCode("verification_failed"));
  assert.equal(readEvidence(root, "stale-stamp").result, "failed");
});

test("a full or docs-only stamp shapes the evidence profile", (t) => {
  const { root } = normaRepo(t);
  setFake(root, { marker: marker(t), mode: "full", profile: "full", selection: "FULL impact_map", targets: "none" });
  const full = verify({ root, slug: "full" });
  assert.equal(full.profile, "full");
  assert.deepEqual(full.required, []);
  assert.equal(full.runner.selection, "FULL impact_map");

  setFake(root, { marker: marker(t), mode: "docs-only", profile: "checks", selection: "docs-only", targets: "none" });
  const docs = verify({ root, slug: "docs" });
  assert.equal(docs.profile, "checks");
  assert.equal(docs.runner.mode, "docs-only");
});

test("a runner that exits 0 without rewriting the stamp fails even when its timestamp is fresh", (t) => {
  const { root } = normaRepo(t);
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const tree = git(root, ["rev-parse", "HEAD^{tree}"]).trim();
  write(root, ".harness/stamp", [
    "norma.stamp/2",
    `at=${new Date().toISOString()}`,
    "branch=main",
    "mode=changed",
    "profile=scoped",
    "selection=scripts/a.test.mjs",
    "target=scripts/a.test.mjs",
    `base=${head}`,
    `tree=${tree}`,
    `evidence=${tree}`,
    "run_id=-",
    "",
  ].join("\n"));
  setFake(root, { marker: marker(t), stamp: "skip" });
  assert.throws(() => verify({ root, slug: "fresh-stamp" }), assertCode("verification_failed"));
  assert.equal(readEvidence(root, "fresh-stamp").result, "failed");
});

test("a stamp for another tree is refused even when base and branch match", (t) => {
  const { root } = normaRepo(t);
  write(root, "scripts/a.test.mjs", "// uncommitted change\n");
  setFake(root, { marker: marker(t) });
  assert.throws(() => verify({ root, slug: "tree-mismatch" }), assertCode("verification_failed"));
  assert.equal(readEvidence(root, "tree-mismatch").result, "failed");
});

test("a failed delegated run records its real profile instead of inventing full", (t) => {
  const { root } = normaRepo(t);
  setFake(root, { marker: marker(t), exit: 1 });
  assert.throws(() => verify({ root, slug: "failed-profile" }), assertCode("verification_failed"));
  const evidence = readEvidence(root, "failed-profile");
  assert.equal(evidence.result, "failed");
  assert.equal(evidence.profile, "delegated");
  assert.equal(evidence.runner, null);
});

test("a policy plan with nothing required is blocked instead of passing empty", (t) => {
  const root = repo(t);
  putPolicy(root, policy({ checks: [], full: [quiet()], use_cases: {}, map: [] }));
  write(root, "src/a.js", "export const a = 1;\n");
  commitAll(root);

  const plan = verificationPlan({ root });
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "empty_plan");
  assert.throws(() => verify({ root, slug: "empty" }), assertCode("verification_blocked"));
  assert.equal(readEvidence(root, "empty").result, "blocked");
});

test("evidence that claims a pass with unexecuted commands is corrupt", (t) => {
  const { root } = policyRepo(t, { checks: [quiet()], unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "tampered" });
  const evidence = readEvidence(root, "tampered");
  fs.writeFileSync(
    evidencePath(root, "tampered"),
    JSON.stringify({ ...evidence, executed: evidence.executed.slice(0, 1) }),
  );
  assert.throws(() => inspectVerification({ root, slug: "tampered" }), assertCode("verification_corrupt"));
});

test("inspect recomputes the required commands instead of trusting the file", (t) => {
  const { root } = policyRepo(t, { checks: [append(":log", "checks")], unit: append(":log", "unit") });
  write(root, "src/a.js", "export const a = 2;\n");
  verify({ root, slug: "recomputed" });
  const evidence = readEvidence(root, "recomputed");
  const swapped = [...evidence.required].reverse();
  fs.writeFileSync(
    evidencePath(root, "recomputed"),
    JSON.stringify({ ...evidence, required: swapped, executed: swapped }),
  );
  assert.throws(() => inspectVerification({ root, slug: "recomputed" }), assertCode("verification_stale"));
});

test("an unreadable lock held by another process is never deleted", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");
  const lock = path.join(root, ".opencode/loops/.verification.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, "not json from someone else\n");

  assert.throws(
    () => verify({ root, slug: "garbage-lock" }),
    (error) => error instanceof VerificationError && error.code === "verification_locked" && /verification\.lock/.test(error.message),
  );
  assert.equal(fs.existsSync(lock), true);
});

test("a base runner without the opt-in marker stays a manual full run", (t) => {
  const { root } = normaRepo(t, { optIn: false });
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "manual");
  assert.equal(plan.manual, true);
  assert.equal(inspectVerification({ root, slug: "old" }), null);
  assert.throws(() => verify({ root, slug: "old" }), assertCode("verification_manual_full"));
});

test("the opt-in marker with a runner older than 0.30 blocks instead of running", (t) => {
  const { root, log } = normaRepo(t, { version: "0.29.0" });
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "norma");
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "runner_version");
  assert.throws(() => verify({ root, slug: "old" }), assertCode("verification_blocked"));
  assert.equal(fs.existsSync(log), false, "an uncredited runner never runs");
});

test("an opted-in repository whose runner is missing blocks instead of guessing", (t) => {
  const { root } = normaRepo(t, { runner: false });
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "norma");
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "runner_missing");
});

test("Norma refuses to run when its runtime state is not ignored by git", (t) => {
  const { root, log } = normaRepo(t, { ignored: false });
  const plan = verificationPlan({ root });
  assert.equal(plan.mode, "norma");
  assert.equal(plan.blocked, true);
  assert.equal(plan.block_reason, "runtime_not_ignored");
  assert.ok(plan.limitations.includes("runtime_not_ignored"));
  assert.throws(() => verify({ root, slug: "ignored" }), assertCode("verification_blocked"));
  assert.equal(fs.existsSync(log), false);
});

const realHarness = path.resolve(path.dirname(scriptPath), "../../scripts/harness");
const realRunner = path.join(realHarness, "verify");

test(
  "the real Norma 0.30 runner writes a stamp this module accepts",
  { skip: fs.existsSync(realRunner) ? false : "the vendored harness runner is not present beside these scripts" },
  (t) => {
    const root = repo(t);
    fs.mkdirSync(path.join(root, "scripts/harness"), { recursive: true });
    fs.copyFileSync(realRunner, path.join(root, "scripts/harness/verify"));
    fs.chmodSync(path.join(root, "scripts/harness/verify"), 0o755);
    fs.copyFileSync(path.join(realHarness, "VERSION"), path.join(root, "scripts/harness/VERSION"));
    // A selector that names one target, and test functions that run nothing:
    // the real runner executes its whole gate without the project's full suite.
    write(root, "scripts/harness/config.sh", [
      'HARNESS_CODE_PATHS="src"',
      "harness_gates() { :; }",
      "harness_test_selected() { :; }",
      "harness_test_all() { :; }",
      "harness_select() { echo src; }",
      "",
    ].join("\n"));
    write(root, ".gitignore", ".harness/\n.opencode/loops/\n.opencode/runs/\n");
    write(root, POLICY_PATH, `${JSON.stringify({ version: 1, runner: "norma" })}\n`);
    write(root, "src/a.js", "export const a = 1;\n");
    const base = commitAll(root);
    git(root, ["update-ref", "refs/remotes/origin/main", base]);
    git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    write(root, "src/a.js", "export const a = 2;\n");

    assert.equal(verificationPlan({ root }).mode, "norma");
    const evidence = verify({ root, slug: "real-runner" });
    assert.equal(evidence.result, "passed");
    assert.equal(evidence.profile, "scoped");
    assert.deepEqual(evidence.executed, [["src"]]);
    assert.match(evidence.runner.version, /^0\.30\./);
    assert.equal(evidence.runner.mode, "changed");
    assert.deepEqual(inspectVerification({ root, slug: "real-runner" }), evidence);
  },
);


// --- CLI ------------------------------------------------------------------

test("CLI prints plan, verify and inspect JSON and uses exit 2 for usage errors", (t) => {
  const { root } = policyRepo(t, { unit: quiet() });
  write(root, "src/a.js", "export const a = 2;\n");

  const plan = spawnSync(process.execPath, [scriptPath, "plan", "--root", root], { encoding: "utf8" });
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).schema, PLAN_SCHEMA);

  const missingSlug = spawnSync(process.execPath, [scriptPath, "verify", "--root", root], { encoding: "utf8" });
  assert.equal(missingSlug.status, 2);
  assert.match(missingSlug.stderr, /--slug is required/);

  const verified = spawnSync(process.execPath, [scriptPath, "verify", "--root", root, "--slug", "cli"], { encoding: "utf8" });
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).result, "passed");

  const inspected = spawnSync(process.execPath, [scriptPath, "inspect", "--root", root, "--slug", "cli"], { encoding: "utf8" });
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.equal(JSON.parse(inspected.stdout).slug, "cli");

  const bad = spawnSync(process.execPath, [scriptPath, "verify", "--root", root, "--slug", "../x"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /invalid_argument/);

  const code = main(["plan", "--root", root], { stdout: { write() {} }, stderr: { write() {} } });
  assert.equal(code, 0);
});

test("the root must be the worktree root, never a directory inside it", (t) => {
  const { root } = policyRepo(t);
  write(root, "src/a.js", "export const a = 2;\n");
  assert.throws(() => verificationPlan({ root: path.join(root, "src") }), assertCode("invalid_argument"));
});
