import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LoopStateError,
  acquireLoop,
  attestReview,
  initLoopState,
  inspectGitBinding,
  inspectLoopState,
  migrateLoopState,
  readLoopHistory,
  recordLoopAction,
  releaseLoop,
  repairLoopState,
} from "./loop-state.mjs";

const scriptPath = fileURLToPath(new URL("./loop-state.mjs", import.meta.url));

function withRepo(callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-state-"));
  try {
    fs.mkdirSync(path.join(root, ".opencode/loops"), { recursive: true });
    const contractPath = path.join(root, ".opencode/loops/example.md");
    fs.writeFileSync(contractPath, "# Approved loop\n\nObjective: ship safely.\n");
    return callback({ root, contractPath });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function initExample(root, contractPath, plannedIterations = 6) {
  return initLoopState({
    root,
    slug: "example",
    contractPath,
    gitBaseline: "abc123",
    sessionId: "session-1",
    actionId: "approve-1",
    plannedIterations,
  });
}

test("initializes canonical state and append-only history without replacing markdown", () => {
  withRepo(({ root, contractPath }) => {
    const markdown = fs.readFileSync(contractPath, "utf8");
    const state = initExample(root, contractPath, 1);

    assert.equal(state.schema_version, 2);
    assert.equal(state.slug, "example");
    assert.match(state.contract_hash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(state.approval.status, "approved");
    assert.equal(state.approval.contract_hash, state.contract_hash);
    assert.equal(state.git_baseline, "abc123");
    assert.equal(state.session_id, "session-1");
    assert.equal(state.lease, null);
    assert.equal(state.status, "approved");
    assert.equal(state.current_iteration, 0);
    assert.equal(state.planned_iterations, 1);
    assert.equal(state.last_completed_step, null);
    assert.equal(state.blocking_cause, null);
    assert.equal(state.last_action_id, "approve-1");
    assert.equal(fs.readFileSync(contractPath, "utf8"), markdown);

    const history = fs
      .readFileSync(path.join(root, ".opencode/loops/example.history.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.equal(history.length, 1);
    assert.equal(history[0].type, "initialized");
    assert.equal(history[0].action_id, "approve-1");
  });
});

test("acquires one durable lease and rejects a simultaneous resume", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });
    assert.equal(inspectLoopState({ root, slug: "example" }).status, "running");

    assert.throws(
      () => acquireLoop({
        root,
        slug: "example",
        contractPath,
        sessionId: "session-2",
        actionId: "resume-2",
      }),
      (error) => error instanceof LoopStateError && error.code === "loop_locked",
    );
  });
});

test("rejects action records above the persisted iteration budget", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath, 1);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });

    assert.throws(
      () => recordLoopAction({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "iteration-2",
        iteration: 2,
        completedStep: "developer_change",
        blockingCause: null,
      }),
      (error) => error instanceof LoopStateError && error.code === "iteration_budget_exceeded",
    );
  });
});

test("serializes transitions even when processes share the same session id", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });
    assert.throws(
      () => repairLoopState({ root, slug: "example" }),
      (error) => error instanceof LoopStateError && error.code === "loop_locked",
    );
    fs.writeFileSync(
      path.join(root, ".opencode/loops/example.lock/transition.lock"),
      '{"session_id":"session-1"}\n',
    );

    assert.throws(
      () => recordLoopAction({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "iteration-1",
        iteration: 1,
        completedStep: "developer_change",
        blockingCause: null,
      }),
      (error) => error instanceof LoopStateError && error.code === "transition_locked",
    );

    const historyLines = fs
      .readFileSync(path.join(root, ".opencode/loops/example.history.jsonl"), "utf8")
      .trim()
      .split("\n");
    assert.equal(historyLines.length, 2);
  });
});

test("rejects approval bound to a changed contract", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });
    fs.appendFileSync(contractPath, "\nChanged after approval.\n");

    assert.throws(
      () => acquireLoop({
        root,
        slug: "example",
        contractPath,
        sessionId: "session-1",
        actionId: "resume-1",
      }),
      (error) => error instanceof LoopStateError && error.code === "contract_mismatch",
    );
  });
});

test("records actions idempotently and rejects action-id reuse with different content", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });
    const action = {
      root,
      slug: "example",
      sessionId: "session-1",
      actionId: "iteration-1",
      iteration: 1,
      completedStep: "developer_change",
      blockingCause: null,
    };

    const first = recordLoopAction(action);
    const duplicate = recordLoopAction(action);
    assert.deepEqual(duplicate, first);

    attestReview({ root, slug: "example", reviewerSessionId: "child-1", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    const later = recordLoopAction({
      ...action,
      actionId: "iteration-2",
      iteration: 2,
      completedStep: "reviewer_approved",
      status: "completed",
    });
    const delayedRetry = recordLoopAction(action);
    assert.deepEqual(delayedRetry, later);
    assert.equal(later.status, "completed");

    assert.throws(
      () => recordLoopAction({ ...action, completedStep: "reviewer_approved" }),
      (error) => error instanceof LoopStateError && error.code === "action_conflict",
    );

    const released = releaseLoop({
      root,
      slug: "example",
      sessionId: "session-1",
      actionId: "release-1",
    });
    assert.deepEqual(recordLoopAction(action), released);

    const historyLines = fs
      .readFileSync(path.join(root, ".opencode/loops/example.history.jsonl"), "utf8")
      .trim()
      .split("\n");
    assert.equal(historyLines.length, 5);
  });
});

test("recovers a snapshot left behind by a crash after the journal append", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });

    assert.throws(
      () => recordLoopAction({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "iteration-1",
        iteration: 1,
        completedStep: "developer_change",
        blockingCause: null,
        failpoint: "after_journal",
      }),
      (error) => error instanceof LoopStateError && error.code === "simulated_crash",
    );

    const staleSnapshot = JSON.parse(
      fs.readFileSync(path.join(root, ".opencode/loops/example.json"), "utf8"),
    );
    assert.equal(staleSnapshot.current_iteration, 0);

    assert.throws(
      () => recordLoopAction({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "iteration-1",
        iteration: 1,
        completedStep: "developer_change",
        blockingCause: null,
      }),
      (error) => error instanceof LoopStateError && error.code === "recovery_required",
    );

    const repaired = repairLoopState({
      root,
      slug: "example",
      releaseLock: true,
    });
    assert.equal(repaired.current_iteration, 1);
    assert.equal(repaired.last_completed_step, "developer_change");

    const resumed = acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-2",
      actionId: "resume-2",
    });
    assert.equal(resumed.session_id, "session-2");
  });
});

test("does not report a release retry as committed while crash locks remain", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });

    assert.throws(
      () => releaseLoop({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "release-1",
        failpoint: "after_snapshot",
      }),
      (error) => error instanceof LoopStateError && error.code === "simulated_crash",
    );
    assert.throws(
      () => releaseLoop({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "release-1",
      }),
      (error) => error instanceof LoopStateError && error.code === "recovery_required",
    );
    fs.rmSync(
      path.join(root, ".opencode/loops/example.lock/transition.lock"),
    );
    assert.throws(
      () => releaseLoop({
        root,
        slug: "example",
        sessionId: "session-1",
        actionId: "release-1",
      }),
      (error) => error instanceof LoopStateError && error.code === "recovery_required",
    );
    assert.equal(
      fs.existsSync(path.join(root, ".opencode/loops/example.lock")),
      true,
    );

    const repaired = repairLoopState({
      root,
      slug: "example",
      releaseLock: true,
    });
    assert.equal(repaired.lease, null);
  });
});

test("detects corrupt snapshots and repairs them from intact history", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    const statePath = path.join(root, ".opencode/loops/example.json");
    fs.writeFileSync(statePath, "{broken");

    assert.throws(
      () => inspectLoopState({ root, slug: "example" }),
      (error) => error instanceof LoopStateError && error.code === "state_corrupt",
    );

    const repaired = repairLoopState({ root, slug: "example" });
    assert.equal(repaired.slug, "example");
    assert.equal(repaired.last_action_id, "approve-1");
  });
});

test("rejects structurally valid history that changes immutable state", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });
    const historyPath = path.join(root, ".opencode/loops/example.history.jsonl");
    const events = fs
      .readFileSync(historyPath, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    events[1].state_after.git_baseline = "tampered";
    fs.writeFileSync(
      historyPath,
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );

    assert.throws(
      () => repairLoopState({ root, slug: "example", releaseLock: true }),
      (error) => error instanceof LoopStateError && error.code === "history_corrupt",
    );
  });
});

test("repairs only an incomplete trailing journal record and rejects middle corruption", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    const historyPath = path.join(root, ".opencode/loops/example.history.jsonl");
    fs.appendFileSync(historyPath, '{"sequence":2');

    const repaired = repairLoopState({ root, slug: "example", truncateTail: true });
    assert.equal(repaired.last_action_id, "approve-1");
    assert.ok(fs.readFileSync(historyPath, "utf8").endsWith("\n"));

    fs.writeFileSync(
      historyPath,
      '{"sequence":1,"broken":true}\n{"sequence":2}\n',
    );
    assert.throws(
      () => repairLoopState({ root, slug: "example", truncateTail: true }),
      (error) => error instanceof LoopStateError && error.code === "history_corrupt",
    );
  });
});

test("migrates a schema v0 snapshot only with explicit renewed approval", () => {
  withRepo(({ root, contractPath }) => {
    const statePath = path.join(root, ".opencode/loops/example.json");
    fs.writeFileSync(
      statePath,
      `${JSON.stringify({
        schema_version: 0,
        slug: "example",
        git_baseline: "old123",
        current_iteration: 2,
        last_completed_step: "reviewer_rejected",
        blocking_cause: "needs_changes",
      })}\n`,
    );

    assert.throws(
      () => migrateLoopState({
        root,
        slug: "example",
        contractPath,
        sessionId: "session-2",
        actionId: "migrate-1",
        approvalStatus: "pending",
        plannedIterations: 3,
      }),
      (error) => error instanceof LoopStateError && error.code === "approval_required",
    );

    const migrated = migrateLoopState({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-2",
      actionId: "migrate-1",
      approvalStatus: "approved",
      plannedIterations: 3,
    });
    assert.equal(migrated.schema_version, 2);
    assert.equal(migrated.planned_iterations, 3);
    assert.equal(migrated.current_iteration, 2);
    assert.equal(migrated.last_completed_step, "reviewer_rejected");
    assert.equal(migrated.approval.status, "approved");
    assert.equal(migrated.status, "approved");
  });
});

test("migrates schema v1 only with renewed approval and an explicit budget", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    const statePath = path.join(root, ".opencode/loops/example.json");
    const historyPath = path.join(root, ".opencode/loops/example.history.jsonl");
    const legacyState = JSON.parse(fs.readFileSync(statePath, "utf8"));
    legacyState.schema_version = 1;
    delete legacyState.planned_iterations;
    fs.writeFileSync(statePath, `${JSON.stringify(legacyState)}\n`);
    const [legacyEvent] = fs.readFileSync(historyPath, "utf8").trim().split("\n").map(JSON.parse);
    legacyEvent.schema_version = 1;
    legacyEvent.state_after = legacyState;
    fs.writeFileSync(historyPath, `${JSON.stringify(legacyEvent)}\n`);

    assert.throws(
      () => migrateLoopState({
        root,
        slug: "example",
        contractPath,
        sessionId: "session-2",
        actionId: "migrate-1",
        approvalStatus: "approved",
      }),
      (error) => error instanceof LoopStateError && error.code === "invalid_argument",
    );

    const migrated = migrateLoopState({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-2",
      actionId: "migrate-1",
      approvalStatus: "approved",
      plannedIterations: 3,
    });
    assert.equal(migrated.schema_version, 2);
    assert.equal(migrated.planned_iterations, 3);
    assert.equal(inspectLoopState({ root, slug: "example" }).planned_iterations, 3);
  });
});

test("releases only the owning session lease", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({
      root,
      slug: "example",
      contractPath,
      sessionId: "session-1",
      actionId: "resume-1",
    });

    assert.throws(
      () => releaseLoop({
        root,
        slug: "example",
        sessionId: "session-2",
        actionId: "release-2",
      }),
      (error) => error instanceof LoopStateError && error.code === "lease_mismatch",
    );

    const released = releaseLoop({
      root,
      slug: "example",
      sessionId: "session-1",
      actionId: "release-1",
    });
    assert.equal(released.lease, null);
  });
});

test("exposes the durable operations through the portable CLI", () => {
  withRepo(({ root, contractPath }) => {
    const init = spawnSync(
      process.execPath,
      [
        scriptPath,
        "init",
        "--root",
        root,
        "--slug",
        "example",
        "--contract",
        contractPath,
        "--git-baseline",
        "abc123",
        "--session-id",
        "session-1",
        "--action-id",
        "approve-1",
        "--planned-iterations",
        "1",
      ],
      { encoding: "utf8" },
    );
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).schema_version, 2);
    assert.equal(JSON.parse(init.stdout).planned_iterations, 1);

    const inspect = spawnSync(
      process.execPath,
      [scriptPath, "inspect", "--root", root, "--slug", "example"],
      { encoding: "utf8" },
    );
    assert.equal(inspect.status, 0, inspect.stderr);
    assert.equal(JSON.parse(inspect.stdout).last_action_id, "approve-1");
  });
});

test("readLoopHistory returns validated append-only events without changing state", () => {
  withRepo(({ root, contractPath }) => {
    const before = initExample(root, contractPath, 1);
    const history = readLoopHistory({ root, slug: "example" });

    assert.equal(history.length, 1);
    assert.equal(history[0].type, "initialized");
    assert.equal(history[0].state_after.last_action_id, before.last_action_id);
    assert.deepEqual(inspectLoopState({ root, slug: "example" }), before);
  });
});

test("rejects a symlinked state ancestor that escapes the root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-root-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-outside-"));
  try {
    fs.mkdirSync(path.join(outside, "loops"));
    fs.writeFileSync(
      path.join(outside, "loops/example.md"),
      "# Approved loop\n",
    );
    fs.symlinkSync(outside, path.join(root, ".opencode"));

    assert.throws(
      () => initLoopState({
        root,
        slug: "example",
        contractPath: path.join(root, ".opencode/loops/example.md"),
        gitBaseline: "abc123",
        sessionId: "session-1",
        actionId: "approve-1",
        plannedIterations: 1,
      }),
      (error) => error instanceof LoopStateError && error.code === "unsafe_path",
    );
    assert.equal(
      fs.existsSync(path.join(outside, "loops/example.json")),
      false,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("does not follow a broken history symlink during initialization", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-root-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-outside-"));
  try {
    fs.mkdirSync(path.join(root, ".opencode/loops"), { recursive: true });
    const contractPath = path.join(root, ".opencode/loops/example.md");
    const outsideTarget = path.join(outside, "created.jsonl");
    fs.writeFileSync(contractPath, "# Approved loop\n");
    fs.symlinkSync(
      outsideTarget,
      path.join(root, ".opencode/loops/example.history.jsonl"),
    );

    assert.throws(
      () => initLoopState({
        root,
        slug: "example",
        contractPath,
        gitBaseline: "abc123",
        sessionId: "session-1",
        actionId: "approve-1",
        plannedIterations: 1,
      }),
      (error) => error instanceof LoopStateError && error.code === "state_exists",
    );
    assert.equal(fs.existsSync(outsideTarget), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("completion fails closed without a reviewer attestation bound to the contract", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    const complete = { root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" };
    assert.throws(() => recordLoopAction(complete), (error) => error instanceof LoopStateError && error.code === "review_attestation_required");

    assert.throws(() => attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "developer", reviewerVerdict: "APPROVE" }), /reviewer_agent/);
    assert.throws(() => attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "REJECT" }), /reviewer_verdict/);

    const attestation = attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    assert.equal(attestation.contract_hash, inspectLoopState({ root, slug: "example" }).approval.contract_hash);
    assert.equal(recordLoopAction(complete).status, "completed");
  });
});

test("an attestation for another contract does not complete the loop", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    const file = path.join(root, ".opencode/loops/example.review.json");
    const tampered = { ...JSON.parse(fs.readFileSync(file, "utf8")), contract_hash: `sha256:${"0".repeat(64)}` };
    fs.writeFileSync(file, JSON.stringify(tampered));
    assert.throws(
      () => recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" }),
      (error) => error.code === "review_attestation_required",
    );
  });
});

function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return String(result.stdout ?? "").trim();
}

// A real repository with a real base origin, so the binding is proven against
// git itself instead of a scripted string.
function withGitRepo(callback) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-loop-git-"));
  const root = path.join(base, "repo");
  fs.mkdirSync(root);
  try {
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "test@example.test");
    git(root, "config", "user.name", "Test");
    fs.writeFileSync(path.join(root, "file.txt"), "initial\n");
    git(root, "add", "file.txt");
    git(root, "commit", "-q", "-m", "initial");
    const origin = path.join(base, "origin.git");
    git(base, "init", "-q", "--bare", "--initial-branch=main", origin);
    git(root, "remote", "add", "origin", origin);
    git(root, "push", "-q", "origin", "main");
    git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git(root, "switch", "-q", "-c", "feat/example");
    fs.writeFileSync(path.join(root, "file.txt"), "initial\nreviewed\n");
    git(root, "commit", "-q", "-am", "reviewed change");
    fs.mkdirSync(path.join(root, ".opencode/loops"), { recursive: true });
    const contractPath = path.join(root, ".opencode/loops/example.md");
    fs.writeFileSync(contractPath, "# Approved loop\n");
    return callback({ root, contractPath, base });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test("binds the review attestation to the reviewed tree, base, slug and contract", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    const attestation = attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });

    assert.equal(attestation.schema_version, 2);
    assert.equal(attestation.slug, "example");
    assert.equal(attestation.git.branch, "feat/example");
    assert.equal(attestation.git.tree, git(root, "rev-parse", "HEAD^{tree}"));
    assert.equal(attestation.git.base_branch, "main");
    assert.equal(attestation.git.base_commit, git(root, "rev-parse", "origin/main"));

    const completed = recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" });
    assert.equal(completed.status, "completed");
  });
});

// The sequence is read from each prompt, so a prompt that documents commands the
// runtime refuses fails here and not in the middle of somebody's loop.
function documentedStateCommands(command) {
  const prompt = fs.readFileSync(new URL(`../commands/${command}.md`, import.meta.url), "utf8");
  return prompt.split("\n").filter((line) => /^oak state /.test(line));
}

for (const command of ["loop", "autonomous"]) {
  test(`the state commands /${command} documents finish an approved loop`, () => {
    withGitRepo(({ root }) => {
      const steps = documentedStateCommands(command);
      assert.deepEqual(steps.map((line) => line.split(" ")[2]), ["init", "resume", "record", "attest-review", "record", "release"]);
      const execute = (line) => spawnSync(process.execPath, [scriptPath, ...line
        .replaceAll("<slug>", "example")
        .replace("<BASE>", git(root, "rev-parse", "HEAD"))
        .replace(/<(?:SESSION|RUN)>/, "session-1")
        .replace(/<(?:N|1-6)>/, "2")
        .replaceAll("<n>", "1")
        .replace("<step>", "implemented")
        .replace("<reviewer child session id>", "child-9")
        .split(" ").slice(2)], { cwd: root, encoding: "utf8" });

      for (const line of steps.slice(0, 3)) assert.equal(execute(line).status, 0, line);
      const unattested = execute(steps[4]);
      assert.notEqual(unattested.status, 0);
      assert.equal(inspectLoopState({ root, slug: "example" }).status, "running");
      for (const line of steps.slice(3)) {
        const result = execute(line);
        assert.equal(result.status, 0, `${line}\n${result.stderr}`);
      }
      assert.equal(inspectLoopState({ root, slug: "example" }).status, "completed");
    });
  });
}

test("a loop rooted in a subdirectory of a repository without policy still completes", () => {
  withGitRepo(({ root }) => {
    const packageRoot = path.join(root, "packages/app");
    fs.mkdirSync(path.join(packageRoot, ".opencode/loops"), { recursive: true });
    fs.writeFileSync(path.join(packageRoot, "index.js"), "export {};\n");
    git(root, "add", "packages/app/index.js");
    git(root, "commit", "-q", "-m", "add package");
    const contractPath = path.join(packageRoot, ".opencode/loops/example.md");
    fs.writeFileSync(contractPath, "# Approved loop\n");
    initExample(packageRoot, contractPath);
    acquireLoop({ root: packageRoot, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    attestReview({ root: packageRoot, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });

    const completed = recordLoopAction({ root: packageRoot, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" });
    assert.equal(completed.status, "completed");
  });
});

test("refuses to attest unreviewed changes but ignores OAK's own state", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    fs.writeFileSync(path.join(root, "src.js"), "not reviewed\n");
    assert.throws(
      () => attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" }),
      (error) => error instanceof LoopStateError && error.code === "unreviewed_changes",
    );

    fs.rmSync(path.join(root, "src.js"));
    fs.appendFileSync(contractPath, "\nState update.\n");
    const attestation = attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    assert.equal(attestation.git.tree, git(root, "rev-parse", "HEAD^{tree}"));
  });
});

test("completion refuses a tree that changed after the review", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    fs.appendFileSync(path.join(root, "file.txt"), "unreviewed\n");
    git(root, "commit", "-q", "-am", "after review");

    assert.throws(
      () => recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" }),
      (error) => error instanceof LoopStateError && error.code === "review_attestation_required",
    );
  });
});

test("completion refuses a review base that moved after the review", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    git(root, "update-ref", "refs/remotes/origin/main", git(root, "rev-parse", "HEAD"));

    assert.throws(
      () => recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" }),
      (error) => error instanceof LoopStateError && error.code === "review_attestation_required",
    );
  });
});

test("a git project cannot complete on a legacy attestation without a tree", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    const file = path.join(root, ".opencode/loops/example.review.json");
    const { git: _git, ...legacy } = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...legacy, schema_version: 1 }));

    assert.throws(
      () => recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" }),
      (error) => error instanceof LoopStateError && error.code === "review_attestation_required",
    );
  });
});

test("a project without git keeps local completion but records no delivery binding", () => {
  withRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    const attestation = attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" });
    assert.equal(attestation.git, null);
    const completed = recordLoopAction({ root, slug: "example", sessionId: "session-1", actionId: "done-1", iteration: 1, completedStep: "reviewer_approved", blockingCause: null, status: "completed" });
    assert.equal(completed.status, "completed");
  });
});

test("the git binding ignores untracked runtime state but not tracked runtime state", () => {
  withGitRepo(({ root }) => {
    fs.mkdirSync(path.join(root, ".opencode/loops"), { recursive: true });
    fs.writeFileSync(path.join(root, ".opencode/loops/keep.json"), "{}\n");
    git(root, "add", ".opencode/loops/keep.json");
    git(root, "commit", "-q", "-m", "track runtime state");

    fs.mkdirSync(path.join(root, ".opencode/runs"), { recursive: true });
    fs.writeFileSync(path.join(root, ".opencode/runs/notes.txt"), "not code\n");
    assert.equal(inspectGitBinding({ root }).clean, true, "untracked runtime state is noise");

    fs.writeFileSync(path.join(root, ".opencode/loops/keep.json"), "{\"changed\":true}\n");
    assert.equal(inspectGitBinding({ root }).clean, false, "a tracked runtime change is real");
  });
});

test("a diverged base is reported instead of silently binding another branch", () => {
  withGitRepo(({ root, contractPath }) => {
    initExample(root, contractPath);
    acquireLoop({ root, slug: "example", contractPath, sessionId: "session-1", actionId: "resume-1" });
    const side = git(root, "commit-tree", "main^{tree}", "-p", "main", "-m", "unrelated base");
    git(root, "update-ref", "refs/remotes/origin/main", side);

    const snapshot = inspectGitBinding({ root });
    assert.equal(snapshot.base_status, "diverged");
    assert.equal(snapshot.base_branch, null);
    assert.equal(snapshot.base_commit, null);
    assert.throws(
      () => attestReview({ root, slug: "example", reviewerSessionId: "child-9", reviewerAgent: "reviewer", reviewerVerdict: "APPROVE" }),
      (error) => error instanceof LoopStateError && error.code === "base_diverged",
    );
  });
});
