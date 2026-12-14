import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { acquireLoop, attestReview, initLoopState, inspectLoopState, recordLoopAction } from "./loop-state.mjs";
import { inspectVerification, verify } from "./adaptive-verification.mjs";
import { DeliverError, deliver, prChecks } from "./deliver.mjs";

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return String(result.stdout ?? "").trim();
}

// Use a real local tracking ref. Push and gh are faked by the runner,
// so the delivery path exercises git itself without reaching the network.
function completedLoop({ attest = true, complete = true, branch = "feat/x", commitsAhead = 1, baseRef = "main", trackedRuntime = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-deliver-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "Test");
  fs.writeFileSync(path.join(root, ".gitignore"), "pr-body.md\nsub\n");
  fs.writeFileSync(path.join(root, "app.txt"), "initial\n");
  const initial = [".gitignore", "app.txt"];
  if (trackedRuntime) {
    fs.mkdirSync(path.join(root, ".opencode", "loops"), { recursive: true });
    fs.writeFileSync(path.join(root, ".opencode", "loops", "keep.json"), "{}\n");
    initial.push(".opencode/loops/keep.json");
  }
  git(root, "add", ...initial);
  git(root, "commit", "-q", "-m", "initial");
  fs.mkdirSync(path.join(root, ".opencode", "runs"), { recursive: true });
  const baseCommit = git(root, "rev-parse", "main");
  git(root, "update-ref", `refs/remotes/origin/${baseRef}`, baseCommit);
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${baseRef}`);
  if (baseRef !== "main") git(root, "update-ref", "-d", "refs/remotes/origin/main");
  if (branch !== "main") git(root, "switch", "-q", "-c", branch);
  for (let index = 0; index < commitsAhead; index += 1) {
    fs.appendFileSync(path.join(root, "app.txt"), `${branch} ${index}\n`);
    git(root, "add", "app.txt");
    git(root, "commit", "-q", "-m", `change ${index}`);
  }
  const contractPath = path.join(root, ".opencode", "loops", "task.md");
  fs.mkdirSync(path.dirname(contractPath), { recursive: true });
  fs.writeFileSync(contractPath, "# Contract\n");
  initLoopState({
    root,
    slug: "task",
    contractPath,
    gitBaseline: git(root, "rev-parse", "HEAD"),
    sessionId: "s1",
    actionId: "a1",
    plannedIterations: 2,
  });
  acquireLoop({ root, slug: "task", contractPath, sessionId: "s1", actionId: "a2" });
  if (attest) {
    attestReview({ root, slug: "task", reviewerSessionId: "child", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
  }
  if (complete) {
    recordLoopAction({ root, slug: "task", sessionId: "s1", actionId: "a3", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" });
  }
  fs.writeFileSync(path.join(root, "pr-body.md"), "## What\nA change.\n");
  return root;
}

function reply(value) {
  if (value === undefined) return { status: 1, stdout: "", stderr: "" };
  if (typeof value === "string") return { status: 0, stdout: `${value}\n`, stderr: "" };
  return value;
}

function deliveryRunner({ overrides = {}, gh = {} } = {}) {
  const calls = [];
  const runner = (command, args, root) => {
    calls.push([command, args]);
    if (command === "git") {
      const full = `git ${args.join(" ")}`;
      const short = `git ${args[0]}`;
      if (Object.hasOwn(overrides, full)) return reply(overrides[full]);
      if (Object.hasOwn(overrides, short)) return reply(overrides[short]);
      if (args[0] === "push") return { status: 0, stdout: "", stderr: "" };
      return spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 120_000 });
    }
    if (command === "gh") {
      const key = `gh ${args[0]} ${args[1]}`;
      if (Object.hasOwn(gh, key)) return reply(gh[key]);
      if (args[0] === "pr" && args[1] === "list") return { status: 1, stdout: "", stderr: "" };
      if (args[0] === "pr" && args[1] === "create") {
        return { status: 0, stdout: "https://github.com/example/repo/pull/7\n", stderr: "" };
      }
      return { status: 1, stdout: "", stderr: "unexpected gh command" };
    }
    return { status: 1, stdout: "", stderr: "unexpected command" };
  };
  return { runner, calls };
}

const pushedOrOpened = (calls) => calls.some(([command, args]) => (command === "git" && args[0] === "push") || command === "gh");

const VERIFICATION_POLICY = {
  version: 1,
  checks: [],
  full: [["node", "-e", "0"]],
  use_cases: { app: { commands: [["node", "-e", "0"]] } },
  map: [{ prefix: "app.txt", use_cases: ["app"] }],
};

// The same real repository, but opted into adaptive verification: the policy is
// committed on the base, the evidence is produced on the working tree before the
// reviewed commit, and completion/delivery revalidate both.
function completedVerifyLoop({ verifyRun = true, complete = true, attest = true, loopDir = ".", afterVerify } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oak-deliver-verify-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "Test");
  fs.mkdirSync(path.join(root, ".opencode"), { recursive: true });
  fs.writeFileSync(path.join(root, ".gitignore"), "pr-body.md\nsub\n");
  fs.writeFileSync(path.join(root, "app.txt"), "initial\n");
  fs.writeFileSync(path.join(root, ".opencode", "verification.json"), `${JSON.stringify(VERIFICATION_POLICY, null, 2)}\n`);
  git(root, "add", ".gitignore", "app.txt", ".opencode/verification.json");
  git(root, "commit", "-q", "-m", "initial");
  fs.mkdirSync(path.join(root, ".opencode", "runs"), { recursive: true });
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(root, "switch", "-q", "-c", "feat/x");
  fs.appendFileSync(path.join(root, "app.txt"), "reviewed\n");
  if (verifyRun) verify({ root, slug: "task" });
  if (afterVerify) afterVerify(root);
  git(root, "add", "app.txt");
  git(root, "commit", "-q", "-m", "reviewed change");

  const loopRoot = path.join(root, loopDir);
  const contractPath = path.join(loopRoot, ".opencode", "loops", "task.md");
  fs.mkdirSync(path.dirname(contractPath), { recursive: true });
  fs.writeFileSync(contractPath, "# Contract\n");
  initLoopState({
    root: loopRoot,
    slug: "task",
    contractPath,
    gitBaseline: git(root, "rev-parse", "HEAD"),
    sessionId: "s1",
    actionId: "a1",
    plannedIterations: 2,
  });
  acquireLoop({ root: loopRoot, slug: "task", contractPath, sessionId: "s1", actionId: "a2" });
  if (attest) {
    attestReview({ root: loopRoot, slug: "task", reviewerSessionId: "child", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
  }
  if (complete && attest) {
    recordLoopAction({ root: loopRoot, slug: "task", sessionId: "s1", actionId: "a3", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" });
  }
  fs.writeFileSync(path.join(root, "pr-body.md"), "## What\nA change.\n");
  return root;
}

function evidenceFile(root) {
  return path.join(root, ".opencode", "loops", "task.verification.json");
}

function refusal(t, code, { loop = {}, runner = {}, input = {}, gh = {} } = {}) {
  const root = completedLoop(loop);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner({ overrides: runner, gh });
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner, ...input }),
    (error) => error instanceof DeliverError && error.code === code,
  );
  assert.equal(pushedOrOpened(fake.calls), false);
}

test("refuses when the loop is not completed", (t) => {
  const root = completedLoop({ complete: false });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner();
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }), (error) => error.code === "not_completed");
  assert.equal(fake.calls.length, 0);
});
test("refuses on the default branch", (t) => refusal(t, "default_branch", { loop: { branch: "main" } }));
test("refuses master even when origin/HEAD is unknown", (t) => refusal(t, "default_branch", { loop: { branch: "master" }, runner: { "git symbolic-ref": undefined } }));
test("refuses a dirty tree", (t) => refusal(t, "dirty_tree", { runner: { "git status": " M src/a.js" } }));
test("refuses a branch with no commits ahead of base", (t) => refusal(t, "no_commits", { loop: { commitsAhead: 0 } }));
test("refuses a body file outside the root", (t) => refusal(t, "unsafe_body", { input: { bodyFile: "../outside.md" } }));

test("refuses a body that leaks an absolute home path", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "pr-body.md"), "Evidence at /home/someone/tmp/shot.png\n");
  const fake = deliveryRunner();
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }), (error) => error.code === "unsafe_body");
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("pushes without force and opens the PR against the default branch", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const head = git(root, "rev-parse", "HEAD");
  const fake = deliveryRunner();
  const result = deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner });
  assert.deepEqual(result, { branch: "feat/x", base: "main", pr_url: "https://github.com/example/repo/pull/7" });
  assert.deepEqual(
    fake.calls.find(([command, args]) => command === "git" && args[0] === "push"),
    ["git", ["push", "--set-upstream", "origin", `${head}:refs/heads/feat/x`]],
    "the reviewed commit is pushed, never a mutable HEAD",
  );
  const pr = fake.calls.find(([command, args]) => command === "gh" && args[1] === "create");
  assert.deepEqual(pr[1].slice(0, 8), ["pr", "create", "--base", "main", "--head", "feat/x", "--title", "Add x"]);
  const flat = fake.calls.flatMap(([command, args]) => [command, ...args]);
  for (const forbidden of ["--force", "--force-with-lease", "merge", "--auto"]) assert.equal(flat.includes(forbidden), false, forbidden);
});

test("delivers against the reviewed base branch instead of a guessed default", (t) => {
  const root = completedLoop({ baseRef: "trunk" });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner();
  const result = deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner });
  assert.equal(result.base, "trunk");
  const pr = fake.calls.find(([command, args]) => command === "gh" && args[1] === "create");
  assert.equal(pr[1][pr[1].indexOf("--base") + 1], "trunk");
  assert.deepEqual(
    fake.calls.find(([command, args]) => command === "git" && args[0] === "rev-list")[1],
    ["rev-list", "--count", `${git(root, "rev-parse", "origin/trunk")}..${git(root, "rev-parse", "HEAD")}`],
  );
});

test("refuses a reviewed base branch that is not a safe branch name", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, ".opencode/loops/task.review.json");
  const attestation = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...attestation, git: { ...attestation.git, base_branch: "-f" } }));
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "unsafe_branch",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("checks returns gh JSON, tolerates pending status 8 and never merges", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const runner = (command, args) => {
    calls.push([command, args]);
    return { status: 8, stdout: '[{"name":"check","state":"PENDING","bucket":"pending","link":"https://example.test"}]', stderr: "" };
  };
  assert.deepEqual(prChecks({ root, pr: 7, runner }), [{ name: "check", state: "PENDING", bucket: "pending", link: "https://example.test" }]);
  assert.deepEqual(calls, [["gh", ["pr", "checks", "7", "--json", "name,state,bucket,link"]]]);
  assert.throws(() => prChecks({ root, pr: "7; rm -rf /", runner }), /pr must be a number/);
});

test("the dirty-tree check ignores only untracked OAK state", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner();
  deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner });
  const status = fake.calls.find(([command, args]) => command === "git" && args[0] === "status");
  assert.deepEqual(status[1], ["status", "--porcelain", "-z", "--untracked-files=all"]);
});

test("refuses a dirty tree when tracked runtime state changed", (t) => {
  const root = completedLoop({ trackedRuntime: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".opencode/loops/keep.json"), "{\"changed\":true}\n");
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "dirty_tree",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("refuses a malformed attestation file", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".opencode/loops/task.review.json"), "{not json");
  const fake = deliveryRunner();
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }), (error) => error.code === "attestation_missing");
  assert.equal(fake.calls.length, 0);
});

test("refuses a missing body file", (t) => refusal(t, "unsafe_body", { input: { bodyFile: "missing.md" } }));

test("refuses to deliver a tree that changed after the review", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.appendFileSync(path.join(root, "app.txt"), "not reviewed\n");
  git(root, "commit", "-q", "-am", "unreviewed");
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "attestation_stale",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("refuses to deliver when the review base moved", (t) => {
  const root = completedLoop({ commitsAhead: 2 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "update-ref", "refs/remotes/origin/main", git(root, "rev-parse", "HEAD~1"));
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "attestation_stale",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("refuses to deliver when origin advances without changing the merge base", (t) => {
  const root = completedLoop({ commitsAhead: 2 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "update-ref", "refs/remotes/origin/main", git(root, "commit-tree", "main^{tree}", "-p", "main", "-m", "new base policy"));
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "attestation_stale",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("refuses a legacy attestation without a git tree", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, ".opencode/loops/task.review.json");
  const valid = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...valid, schema_version: 1 }));
  const fake = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }),
    (error) => error instanceof DeliverError && error.code === "attestation_unbound",
  );
  assert.equal(pushedOrOpened(fake.calls), false);
});

test("a second delivery pushes to the existing pull request instead of opening another", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner({ gh: { "gh pr list": "https://github.com/example/repo/pull/7" } });
  const result = deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner });
  assert.equal(result.pr_url, "https://github.com/example/repo/pull/7");
  assert.equal(fake.calls.some(([command, args]) => command === "gh" && args[1] === "create"), false);
  assert.deepEqual(fake.calls.find(([command, args]) => command === "gh" && args[1] === "list")[1], ["pr", "list", "--head", "feat/x", "--state", "open", "--json", "url,isCrossRepository", "--jq", ".[] | select(.isCrossRepository | not) | .url"]);
  assert.ok(fake.calls.some(([command, args]) => command === "git" && args[0] === "push"));
});

for (const branch of ["+main", "-f", "feat/../main", "feat x", "feat/x.lock", "feat//x", "feat/x/", "@{-1}"]) {
  test(`refuses the unsafe branch name ${JSON.stringify(branch)}`, (t) => refusal(t, "unsafe_branch", { runner: { "git rev-parse --abbrev-ref HEAD": branch } }));
}

test("refuses a body file reached through a symlinked directory outside the root", (t) => {
  const root = completedLoop();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "oak-deliver-outside-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outside, "body.md"), "## What\nOutside.\n");
  fs.symlinkSync(outside, path.join(root, "sub"));
  const fake = deliveryRunner();
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "sub/body.md", runner: fake.runner }), (error) => error.code === "unsafe_body");
  assert.equal(pushedOrOpened(fake.calls), false);
});

for (const leak of ["file:///home/someone/x.png", "see ~/notes.md", "at /root/secret", "C:\\Users\\someone\\x"]) {
  test(`refuses a body that leaks ${JSON.stringify(leak)}`, (t) => {
    const root = completedLoop();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, "pr-body.md"), `Evidence ${leak}\n`);
    const fake = deliveryRunner();
    assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }), (error) => error.code === "unsafe_body");
    assert.equal(pushedOrOpened(fake.calls), false);
  });
}

test("gh receives a private copy of the validated body, not the repository file", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let seen = null;
  const fake = deliveryRunner();
  const runner = (command, args, cwd) => {
    if (command === "gh" && args[1] === "create") {
      const file = args[args.indexOf("--body-file") + 1];
      seen = { file, text: fs.readFileSync(file, "utf8") };
    }
    return fake.runner(command, args, cwd);
  };
  deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner });
  assert.equal(seen.text, "## What\nA change.\n");
  assert.notEqual(path.dirname(seen.file), root);
  assert.equal(fs.existsSync(seen.file), false, "the private copy is removed after delivery");
});

test("refuses an attestation with the wrong schema or reached through a symlink", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, ".opencode/loops/task.review.json");
  const valid = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...valid, schema_version: 3 }));
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: deliveryRunner().runner }), (error) => error.code === "attestation_missing");
  const elsewhere = path.join(root, "elsewhere.json");
  fs.writeFileSync(elsewhere, JSON.stringify(valid));
  fs.rmSync(file);
  fs.symlinkSync(elsewhere, file);
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: deliveryRunner().runner }), (error) => error.code === "attestation_missing");
});

test("a failed command reports its first stderr line", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner({
    overrides: {
      "git rev-parse --abbrev-ref HEAD": { status: 128, stdout: "", stderr: "fatal: not a git repository\nmore" },
    },
  });
  assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner }), /git rev-parse failed: fatal: not a git repository$/);
});

for (const leak of ["[shot](/home/someone/x.png)", "</home/someone/x>", "path=/home/someone", "|/home/someone|", "C:\\users\\someone"]) {
  test(`refuses a body that leaks ${JSON.stringify(leak)} in markup`, (t) => {
    const root = completedLoop();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, "pr-body.md"), `Evidence ${leak}\n`);
    assert.throws(() => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: deliveryRunner().runner }), (error) => error.code === "unsafe_body");
  });
}

test("checks attaches the reason of a failing GitHub Actions job from its annotations", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const link = "https://github.com/example/repo/actions/runs/36336266127/job/108667575936";
  const runner = (command, args) => {
    calls.push([command, args]);
    if (args[0] === "pr") {
      return { status: 0, stdout: JSON.stringify([
        { name: "test", state: "FAILURE", bucket: "fail", link },
        { name: "lint", state: "SUCCESS", bucket: "pass", link: "https://github.com/example/repo/actions/runs/1/job/2" },
      ]) };
    }
    return { status: 0, stdout: "The job was not started because recent account payments have failed.\nThe ubuntu-latest label will migrate.\n" };
  };
  const checks = prChecks({ root, pr: 7, runner });
  assert.equal(checks[0].reason, "The job was not started because recent account payments have failed. | The ubuntu-latest label will migrate.");
  assert.equal(Object.hasOwn(checks[1], "reason"), false);
  assert.deepEqual(calls[1], ["gh", ["api", "repos/example/repo/check-runs/108667575936/annotations", "--jq", ".[].message"]]);
  assert.equal(calls.length, 2, "annotations are fetched only for failing checks");
});

test("checks never builds an API path from an unexpected link", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const runner = (command, args) => {
    calls.push(args);
    return { status: 0, stdout: JSON.stringify([{ name: "x", state: "FAILURE", bucket: "fail", link: "https://evil.test/a/b/actions/runs/1/job/2" }]) };
  };
  assert.equal(prChecks({ root, pr: 7, runner })[0].reason, undefined);
  assert.equal(calls.length, 1);
});

test("a project without a verification policy keeps the full manual review", (t) => {
  const root = completedLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(inspectVerification({ root, slug: "task" }), null);
});

test("a loop rooted in a monorepo package binds to the worktree's policy evidence", (t) => {
  const root = completedVerifyLoop({ loopDir: "pkg" });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = inspectLoopState({ root: path.join(root, "pkg"), slug: "task" });
  assert.equal(state.status, "completed");
});

test("attestation requires the policy evidence before vouching for a tree", (t) => {
  const root = completedVerifyLoop({ verifyRun: false, attest: false });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(
    () => attestReview({ root, slug: "task", reviewerSessionId: "child", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" }),
    (error) => error.code === "verification_required",
  );
});

test("completion refuses evidence whose tree identity moved", (t) => {
  const root = completedVerifyLoop({ complete: false });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = evidenceFile(root);
  const evidence = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...evidence, tree: "0".repeat(40) }));
  assert.throws(
    () => recordLoopAction({ root, slug: "task", sessionId: "s1", actionId: "a4", iteration: 2, completedStep: "reviewer_approved", blockingCause: null, status: "completed" }),
    (error) => error.code === "verification_required",
  );
});

test("delivery rechecks a valid policy evidence and refuses a stale one", (t) => {
  const root = completedVerifyLoop();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = deliveryRunner();
  const result = deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: fake.runner });
  assert.equal(result.pr_url, "https://github.com/example/repo/pull/7");

  const file = evidenceFile(root);
  const evidence = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...evidence, base: "0".repeat(40) }));
  const refused = deliveryRunner();
  assert.throws(
    () => deliver({ root, slug: "task", title: "Add x", bodyFile: "pr-body.md", runner: refused.runner }),
    (error) => error instanceof DeliverError && error.code === "verification_required",
  );
  assert.equal(pushedOrOpened(refused.calls), false);
});
