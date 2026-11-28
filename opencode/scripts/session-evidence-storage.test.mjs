import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  EVIDENCE_LIMITS,
  EvidenceLimitError,
  EvidenceLocationError,
  assertOutputLocation,
  hashSessionId,
  resolveEvidenceLimits,
  resolveEvidenceRoot,
  sanitizeForPublic,
  writeFileAtomicSecure,
} from "./session-evidence-storage.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "session-evidence-storage-"));
}

test("resolveEvidenceRoot uses XDG_STATE_HOME and keeps the iteration name", () => {
  const stateHome = path.join(os.tmpdir(), "oak-state");
  assert.equal(
    resolveEvidenceRoot({ iteration: "iteration-042", env: { XDG_STATE_HOME: stateHome }, home: "/srv/example/home" }),
    path.join(stateHome, "oak", "session-evidence", "iteration-042"),
  );
});

test("resolveEvidenceRoot falls back to the home state directory", () => {
  assert.equal(
    resolveEvidenceRoot({ iteration: "iteration-001", env: {}, home: "/srv/example/home" }),
    path.join("/srv/example/home", ".local", "state", "oak", "session-evidence", "iteration-001"),
  );
});

test("resolveEvidenceRoot refuses iteration names that escape the root", () => {
  for (const iteration of ["../escape", "a/b", "", ".hidden", 42]) {
    assert.throws(() => resolveEvidenceRoot({ iteration, env: {}, home: "/srv/example/home" }), /iteration must be/);
  }
});

test("assertOutputLocation refuses a repository destination without the flag", () => {
  const tmp = makeTempDir();
  try {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(repo, "nested", "deeper"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".git"));

    assert.throws(
      () => assertOutputLocation({ outputDir: path.join(repo, "nested", "deeper", "raw"), cwd: repo }),
      (error) => {
        assert.ok(error instanceof EvidenceLocationError);
        assert.equal(error.code, "EVIDENCE_REPO_OUTPUT");
        return true;
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("assertOutputLocation accepts a repository destination with the flag", () => {
  const tmp = makeTempDir();
  try {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(repo, "raw"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".git"));
    assert.equal(
      assertOutputLocation({ outputDir: path.join(repo, "raw"), allowRepoOutput: true, cwd: repo }),
      path.join(repo, "raw"),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("assertOutputLocation accepts a destination outside any repository", () => {
  const tmp = makeTempDir();
  try {
    const outside = path.join(tmp, "state", "iteration-001");
    assert.equal(assertOutputLocation({ outputDir: outside, cwd: tmp }), outside);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeFileAtomicSecure writes 0600 files in 0700 directories with no temporaries", () => {
  const tmp = makeTempDir();
  try {
    const target = path.join(tmp, "evidence", "raw", "cursor.json");
    writeFileAtomicSecure(target, '{"ok":true}\n');

    assert.equal(fs.readFileSync(target, "utf8"), '{"ok":true}\n');
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(target)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.dirname(path.dirname(target))).mode & 0o777, 0o700);

    const leftovers = fs.readdirSync(path.dirname(target)).filter((entry) => entry.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeFileAtomicSecure tightens an existing destination and replaces it", () => {
  const tmp = makeTempDir();
  try {
    const target = path.join(tmp, "execution-trees.jsonl");
    fs.writeFileSync(target, "old\n", { mode: 0o644 });
    writeFileAtomicSecure(target, "new\n");
    assert.equal(fs.readFileSync(target, "utf8"), "new\n");
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeFileAtomicSecure leaves no temporary file when the rename fails", () => {
  const tmp = makeTempDir();
  try {
    // A directory at the destination makes the final rename fail after the
    // temporary file has been written and fsynced.
    const target = path.join(tmp, "cursor.json");
    fs.mkdirSync(target);
    assert.throws(() => writeFileAtomicSecure(target, "{}\n"));
    const leftovers = fs.readdirSync(tmp).filter((entry) => entry.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
    assert.ok(fs.statSync(target).isDirectory());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveEvidenceLimits uses deterministic defaults and explicit overrides", () => {
  assert.deepEqual(resolveEvidenceLimits({}), { ...EVIDENCE_LIMITS });
  assert.equal(
    resolveEvidenceLimits({ OAK_EVIDENCE_MAX_STDOUT_BYTES: "1024" }).max_stdout_bytes,
    1024,
  );
  assert.throws(() => resolveEvidenceLimits({ OAK_EVIDENCE_MAX_TREES: "0" }), /positive integer/);
  assert.throws(() => resolveEvidenceLimits({ OAK_EVIDENCE_MAX_SESSIONS: "many" }), /positive integer/);
});

test("EvidenceLimitError carries the EVIDENCE_LIMIT code and the exceeded limit", () => {
  const error = new EvidenceLimitError(EVIDENCE_LIMITS.max_stdout_bytes, "stdout", 99);
  assert.equal(error.code, "EVIDENCE_LIMIT");
  assert.match(error.message, /^EVIDENCE_LIMIT: stdout exceeds/);
  assert.equal(error.limit, EVIDENCE_LIMITS.max_stdout_bytes);
  assert.equal(error.actual, 99);
});

test("hashSessionId is stable and does not keep the original identifier", () => {
  assert.equal(hashSessionId("ses_root_1"), hashSessionId("ses_root_1"));
  assert.notEqual(hashSessionId("ses_root_1"), hashSessionId("ses_root_2"));
  assert.doesNotMatch(hashSessionId("ses_root_1"), /ses_root_1/);
});

const privateTree = {
  execution_tree_id: "ses_root_1",
  root_session_id: "ses_root_1",
  root_agent: "lead",
  root_title: "Investigate a private prompt",
  root_directory: "/srv/example/repo",
  participating_agents: ["lead", "developer"],
  session_count: 2,
  aggregate_tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
  aggregate_cost: 0.25,
  representative_user_prompt: "a private prompt",
  representative_assistant_summary: "a private answer",
  content_filtered: false,
  session_ids: ["ses_root_1", "ses_child_1"],
  supplemental_raw_session_ids: ["ses_child_1"],
  source_formats: ["opencode-sqlite"],
  run_id: "oak_20260101T000000Z_deadbeef",
  root_session: {
    session_id: "ses_root_1",
    parent_session_id: null,
    title: "Investigate a private prompt",
    agent: "lead",
    model: { id: "private-model", providerID: "private-provider" },
    directory: "/srv/example/repo",
    path: "/srv/example/repo",
    tokens: { input: 10, output: 5 },
    user_prompt: "a private prompt",
    assistant_summary: "a private answer",
  },
  child_sessions: [
    {
      session_id: "ses_child_1",
      parent_session_id: "ses_root_1",
      raw_path: "/mnt/private/raw/ses_child_1.json",
      raw_shape: "object",
      model: null,
    },
  ],
  telemetry: {
    method_version: 1,
    request_turns: [{ turn_id: "ses_root_1:t1", t_start: 1000 }],
    handoffs: [
      { sequence: 1, agent: "developer", session_id: "ses_child_1", request_turn_id: "ses_root_1:t1", gap_ms: 100 },
    ],
    review_skipped_reason: "small_gate_pass_tests_green",
    diff_size: { available: true, files_changed: 1, insertions: 2, deletions: 0, captured_at: "collection" },
  },
};

test("sanitizeForPublic drops identifying fields and keeps behavior", () => {
  const sanitized = sanitizeForPublic(privateTree);
  const text = JSON.stringify(sanitized);

  for (const forbidden of [
    "private-model",
    "private-provider",
    "/srv/example",
    "/mnt/private",
    "a private prompt",
    "a private answer",
    "Investigate a private prompt",
    "ses_root_1",
    "ses_child_1",
  ]) {
    assert.equal(text.includes(forbidden), false, `public tree still contains ${forbidden}`);
  }

  assert.equal(sanitized.root_agent, "lead");
  assert.deepEqual(sanitized.participating_agents, ["lead", "developer"]);
  assert.deepEqual(sanitized.aggregate_tokens, privateTree.aggregate_tokens);
  assert.equal(sanitized.aggregate_cost, 0.25);
  assert.equal(sanitized.run_id, "oak_20260101T000000Z_deadbeef");
  assert.equal(sanitized.telemetry.review_skipped_reason, "small_gate_pass_tests_green");
  assert.equal(sanitized.execution_tree_id, hashSessionId("ses_root_1"));
  assert.deepEqual(sanitized.session_ids, [hashSessionId("ses_root_1"), hashSessionId("ses_child_1")]);
  assert.equal(sanitized.telemetry.request_turns[0].turn_id, `${hashSessionId("ses_root_1")}:t1`);
  assert.equal(sanitized.telemetry.handoffs[0].session_id, hashSessionId("ses_child_1"));
  assert.equal(sanitized.child_sessions[0].parent_session_id, hashSessionId("ses_root_1"));
  assert.equal(sanitized.child_sessions[0].raw_shape, "object");
});

test("sanitizeForPublic removes a source path and keeps its counters", () => {
  const sanitized = sanitizeForPublic({
    label: "local-opencode-db",
    path: "/srv/example/home/.local/share/opencode/opencode.db",
    format: "opencode-sqlite",
    discovered: 4,
    accepted: 4,
    skipped: 0,
    skip_reasons: {},
  });
  assert.equal(sanitized.path, undefined);
  assert.equal(sanitized.label, "local-opencode-db");
  assert.equal(sanitized.accepted, 4);
});
