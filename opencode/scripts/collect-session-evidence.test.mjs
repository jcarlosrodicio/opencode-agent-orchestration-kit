import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectExecutionTreeByRoot } from "./collect-session-evidence.mjs";
import { hashSessionId, resolveWorkspaceKey } from "./session-evidence-storage.mjs";

// collect-session-evidence.mjs exposes only async streamSqliteJson; sync runSqliteJson was removed.

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(scriptDir);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}\n${result.stderr}`);
  }
  return result;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "collect-session-evidence-"));
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

function createFixtureDb(dbPath) {
  run("sqlite3", [
    dbPath,
    `
    create table session (
      id text primary key,
      project_id text not null,
      parent_id text,
      slug text not null,
      directory text not null,
      title text not null,
      version text not null,
      share_url text,
      summary_additions integer,
      summary_deletions integer,
      summary_files integer,
      summary_diffs text,
      revert text,
      permission text,
      time_created integer not null,
      time_updated integer not null,
      time_compacting integer,
      time_archived integer,
      workspace_id text,
      path text,
      agent text,
      model text,
      cost real default 0 not null,
      tokens_input integer default 0 not null,
      tokens_output integer default 0 not null,
      tokens_reasoning integer default 0 not null,
      tokens_cache_read integer default 0 not null,
      tokens_cache_write integer default 0 not null
    );
    create table message (
      id text primary key,
      session_id text not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );
    create table part (
      id text primary key,
      message_id text not null,
      session_id text not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );

    insert into session (
      id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, path, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write
    ) values
      ('ses_root_1', 'proj_1', null, 'steady-otter', '/tmp/repo', 'Investigate harness issue', '1.15.12', 1000, 2000, '', 'lead', '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 1.5, 120, 45, 3, 10, 0),
      ('ses_child_1', 'proj_1', 'ses_root_1', 'curious-otter', '/tmp/repo', 'Research harness issue (@researcher subagent)', '1.15.12', 1100, 2100, '', 'researcher', '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 0.5, 50, 10, 1, 0, 0),
      ('ses_grandchild_1', 'proj_1', 'ses_child_1', 'quiet-otter', '/tmp/repo', 'Review harness issue (@reviewer subagent)', '1.15.12', 1150, 2200, '', 'reviewer', '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 0.25, 25, 15, 2, 0, 0),
      ('ses_root_2', 'proj_1', null, 'brisk-otter', '/tmp/repo', 'Independent direct session', '1.15.12', 3000, 3000, '', 'developer', '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 0.75, 90, 20, 0, 0, 0);

    insert into message (id, session_id, time_created, time_updated, data) values
      ('msg_user_root_1', 'ses_root_1', 1000, 1000, '{"role":"user","time":{"created":1000}}'),
      ('msg_assistant_root_1', 'ses_root_1', 1200, 1300, '{"role":"assistant","time":{"created":1200,"completed":1300},"finish":"stop"}'),
      ('msg_user_child_1', 'ses_child_1', 1100, 1100, '{"role":"user","time":{"created":1100}}'),
      ('msg_assistant_child_1', 'ses_child_1', 1400, 1500, '{"role":"assistant","time":{"created":1400,"completed":1500},"finish":"stop"}'),
      ('msg_user_grandchild_1', 'ses_grandchild_1', 1150, 1150, '{"role":"user","time":{"created":1150}}'),
      ('msg_assistant_grandchild_1', 'ses_grandchild_1', 1500, 1600, '{"role":"assistant","time":{"created":1500,"completed":1600},"finish":"stop"}'),
      ('msg_user_root_2', 'ses_root_2', 3000, 3000, '{"role":"user","time":{"created":3000}}'),
      ('msg_assistant_root_2', 'ses_root_2', 3200, 3300, '{"role":"assistant","time":{"created":3200,"completed":3300},"finish":"stop"}');

    insert into part (id, message_id, session_id, time_created, time_updated, data) values
      ('prt_user_root_1', 'msg_user_root_1', 'ses_root_1', 1000, 1000, '{"type":"text","text":"Investigate the harness issue carefully."}'),
      ('prt_assistant_root_1', 'msg_assistant_root_1', 'ses_root_1', 1200, 1300, '{"type":"text","text":"Lead summary for the harness issue."}'),
      ('prt_user_child_1', 'msg_user_child_1', 'ses_child_1', 1100, 1100, '{"type":"text","text":"Research the harness issue in depth."}'),
      ('prt_assistant_child_1', 'msg_assistant_child_1', 'ses_child_1', 1400, 1500, '{"type":"text","text":"Research findings for the harness issue."}'),
      ('prt_user_grandchild_1', 'msg_user_grandchild_1', 'ses_grandchild_1', 1150, 1150, '{"type":"text","text":"Review the harness issue findings."}'),
      ('prt_assistant_grandchild_1', 'msg_assistant_grandchild_1', 'ses_grandchild_1', 1500, 1600, '{"type":"text","text":"Reviewer findings for the harness issue."}'),
      ('prt_user_root_2', 'msg_user_root_2', 'ses_root_2', 3000, 3000, '{"type":"text","text":"Implement a direct fix."}'),
      ('prt_assistant_root_2', 'msg_assistant_root_2', 'ses_root_2', 3200, 3300, '{"type":"text","text":"Direct fix implemented."}');
    `,
  ]);
}

function createLargeFixtureDb(dbPath, repeatCount = 400000) {
  const chunk = "Evidence payload ";
  const targetLength = chunk.length * repeatCount;
  run("sqlite3", [
    dbPath,
    `
    create table session (
      id text primary key,
      project_id text not null,
      parent_id text,
      slug text not null,
      directory text not null,
      title text not null,
      version text not null,
      share_url text,
      summary_additions integer,
      summary_deletions integer,
      summary_files integer,
      summary_diffs text,
      revert text,
      permission text,
      time_created integer not null,
      time_updated integer not null,
      time_compacting integer,
      time_archived integer,
      workspace_id text,
      path text,
      agent text,
      model text,
      cost real default 0 not null,
      tokens_input integer default 0 not null,
      tokens_output integer default 0 not null,
      tokens_reasoning integer default 0 not null,
      tokens_cache_read integer default 0 not null,
      tokens_cache_write integer default 0 not null
    );
    create table message (
      id text primary key,
      session_id text not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );
    create table part (
      id text primary key,
      message_id text not null,
      session_id text not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );
    insert into session (
      id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, path, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write
    ) values (
      'ses_large_1', 'proj_1', null, 'steady-otter', '/tmp/repo', 'Large evidence session', '1.15.12', 1000, 2000, '', 'developer',
      '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 0, 120, 45, 3, 10, 0
    );
    insert into message (id, session_id, time_created, time_updated, data) values
      ('msg_user_large_1', 'ses_large_1', 1100, 1100, '{"role":"user","time":{"created":1100}}'),
      ('msg_assistant_large_1', 'ses_large_1', 1200, 1300, '{"role":"assistant","time":{"created":1200,"completed":1300},"finish":"stop"}');
    with large_text(value) as (
      select substr(replace(hex(zeroblob(${repeatCount})), '00', '${chunk}'), 1, ${targetLength})
    )
    insert into part (id, message_id, session_id, time_created, time_updated, data) values
      ('prt_user_large_1', 'msg_user_large_1', 'ses_large_1', 1100, 1100, json_object('type', 'text', 'text', (select value from large_text))),
      ('prt_assistant_large_1', 'msg_assistant_large_1', 'ses_large_1', 1200, 1300, json_object('type', 'text', 'text', (select value from large_text)));
    `,
  ]);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readJsonl(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line));
}

test("exact root collector returns only the requested execution tree", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(tree.root_session_id, "ses_root_1");
    assert.deepEqual(
      tree.child_sessions.map((row) => row.session_id),
      ["ses_child_1", "ses_grandchild_1"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector returns null for an unknown root", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    assert.equal(await collectExecutionTreeByRoot(dbPath, "ses_unknown"), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector does not promote a child session to root", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    assert.equal(await collectExecutionTreeByRoot(dbPath, "ses_child_1"), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector does not promote an orphan session to root", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [dbPath, "update session set parent_id = 'ses_missing' where id = 'ses_child_1';"]);
    assert.equal(await collectExecutionTreeByRoot(dbPath, "ses_child_1"), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector does not promote a cyclic session to root", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `
      update session set parent_id = 'ses_grandchild_1' where id = 'ses_child_1';
      update session set parent_id = 'ses_child_1' where id = 'ses_grandchild_1';
      `,
    ]);
    assert.equal(await collectExecutionTreeByRoot(dbPath, "ses_child_1"), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector neither loads raw external sources nor writes files", async () => {
  const tmp = makeTempDir();
  const previousRawSessionsDir = process.env.RAW_SESSIONS_DIR;
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const rawDir = path.join(tmp, "raw");
    fs.mkdirSync(rawDir);
    createFixtureDb(dbPath);
    writeJson(path.join(rawDir, "ses_root_1.json"), [{ file: "external-canary.txt" }]);
    process.env.RAW_SESSIONS_DIR = rawDir;
    const before = fs.readdirSync(tmp, { recursive: true }).sort();
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.deepEqual(tree.supplemental_raw_session_ids, []);
    assert.deepEqual(tree.source_formats, ["opencode-sqlite"]);
    assert.deepEqual(fs.readdirSync(tmp, { recursive: true }).sort(), before);
  } finally {
    if (previousRawSessionsDir === undefined) {
      delete process.env.RAW_SESSIONS_DIR;
    } else {
      process.env.RAW_SESSIONS_DIR = previousRawSessionsDir;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector rejects an empty or non-string root session ID", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    for (const rootSessionId of ["", null, undefined, 1]) {
      await assert.rejects(
        collectExecutionTreeByRoot(dbPath, rootSessionId),
        new Error("rootSessionId must be a non-empty string"),
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector rejects a missing database without creating it", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "missing.db");
    await assert.rejects(
      collectExecutionTreeByRoot(dbPath, "ses_root_1"),
      new Error("dbPath must reference an existing regular file"),
    );
    assert.equal(fs.existsSync(dbPath), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exact root collector rejects a non-regular database path", async () => {
  const tmp = makeTempDir();
  try {
    await assert.rejects(
      collectExecutionTreeByRoot(tmp, "ses_root_1"),
      new Error("dbPath must reference an existing regular file"),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("collector stages execution trees, per-session detail, and cursor artifacts", () => {
  const tmp = makeTempDir();
  const dbPath = path.join(tmp, "opencode.db");
  const rawDir = path.join(tmp, "raw");
  const outDir = path.join(tmp, "out");
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  createFixtureDb(dbPath);
  writeJson(path.join(rawDir, "ses_root_1.json"), [
    {
      file: "lib/example.dart",
      patch: "Index: lib/example.dart",
    },
  ]);
  fs.writeFileSync(path.join(rawDir, "ses_noise.json"), "[]", "utf8");

  const result = spawnSync(
    process.execPath,
    [
      "scripts/collect-session-evidence.mjs",
      "--output-dir",
      outDir,
      "--source",
      dbPath,
      "--source",
      rawDir,
    ],
    {
      cwd: root,
      encoding: "utf8",
    },
  );

  assert.equal(result.status, 0, result.stderr);

  const summary = readJson(path.join(outDir, "raw", "session-sources.summary.json"));
  const sessions = readJsonl(path.join(outDir, "raw", "normalized-sessions.jsonl"));
  const trees = readJsonl(path.join(outDir, "raw", "execution-trees.jsonl"));
  const cursor = readJson(path.join(outDir, "raw", "cursor.json"));

  assert.equal(summary.sources.length, 2);
  assert.equal(summary.sources[0].format, "opencode-sqlite");
  assert.equal(summary.sources[0].accepted, 4);
  assert.equal(summary.sources[1].format, "opencode-raw-json");
  assert.equal(summary.sources[1].accepted, 1);
  assert.equal(summary.sources[1].skipped, 1);
  assert.equal(summary.sources[1].skip_reasons.empty_array, 1);

  assert.equal(sessions.length, 4);
  assert.deepEqual(
    sessions.map((row) => row.session_id).sort(),
    ["ses_child_1", "ses_grandchild_1", "ses_root_1", "ses_root_2"],
  );

  assert.equal(trees.length, 2);
  const treeOne = trees.find((row) => row.execution_tree_id === "ses_root_1");
  const treeTwo = trees.find((row) => row.execution_tree_id === "ses_root_2");
  assert.ok(treeOne);
  assert.ok(treeTwo);

  assert.equal(treeOne.session_count, 3);
  assert.deepEqual(treeOne.participating_agents, ["lead", "researcher", "reviewer"]);
  assert.equal(treeOne.tree_time_created_min, 1000);
  assert.equal(treeOne.tree_time_updated_max, 2200);
  assert.equal(treeOne.aggregate_cost, 2.25);
  assert.equal(treeOne.aggregate_tokens.input, 195);
  assert.equal(treeOne.aggregate_tokens.output, 70);
  assert.equal(treeOne.root_session.session_id, "ses_root_1");
  assert.equal(treeOne.child_sessions.length, 2);
  assert.deepEqual(
    treeOne.child_sessions.map((row) => row.session_id),
    ["ses_child_1", "ses_grandchild_1"],
  );
  assert.equal(treeOne.representative_user_prompt, "Investigate the harness issue carefully.");
  assert.equal(treeOne.representative_assistant_summary, "Reviewer findings for the harness issue.");
  assert.deepEqual(treeOne.supplemental_raw_session_ids, ["ses_root_1"]);

  assert.equal(treeTwo.session_count, 1);
  assert.deepEqual(treeTwo.participating_agents, ["developer"]);
  assert.equal(treeTwo.tree_time_updated_max, 3000);
  assert.deepEqual(treeTwo.supplemental_raw_session_ids, []);

  assert.equal(cursor.cursor_mode, "execution_tree_incremental");
  assert.equal(cursor.cursor_start, null);
  assert.equal(cursor.cursor_end_time_updated_max, 3000);
  assert.equal(cursor.cursor_end_root_session_id, "ses_root_2");
  assert.equal(cursor.trees_discovered, 2);
  assert.equal(cursor.trees_accepted, 2);
  assert.equal(cursor.trees_skipped, 0);
  assert.equal(cursor.supplemental_raw_summary.accepted, 1);
  assert.equal(cursor.supplemental_raw_summary.unmatched, 0);
});

test("collector uses prior iteration cursor to ingest only updated execution trees", () => {
  const tmp = makeTempDir();
  const dbPath = path.join(tmp, "opencode.db");
  const stateHome = path.join(tmp, "state");
  const evidenceRoot = path.join(stateHome, "oak", "session-evidence", resolveWorkspaceKey({ cwd: tmp }));
  const iterationTwo = path.join(evidenceRoot, "iteration-002", "raw");
  const runEnv = { ...process.env, XDG_STATE_HOME: stateHome };

  createFixtureDb(dbPath);

  const firstRun = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "collect-session-evidence.mjs"),
      "--iteration",
      "iteration-001",
      "--source",
      dbPath,
    ],
    {
      cwd: tmp,
      env: runEnv,
      encoding: "utf8",
    },
  );
  assert.equal(firstRun.status, 0, firstRun.stderr);

  run("sqlite3", [
    dbPath,
    `
    update session set time_updated = 3400 where id = 'ses_child_1';
    insert into session (
      id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, path, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write
    ) values (
      'ses_root_3', 'proj_1', null, 'fresh-otter', '/tmp/repo', 'Brand new orchestration', '1.15.12', 4000, 4000, '', 'lead',
      '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 1.0, 30, 5, 0, 0, 0
    );
    insert into message (id, session_id, time_created, time_updated, data) values
      ('msg_user_root_3', 'ses_root_3', 4000, 4000, '{"role":"user","time":{"created":4000}}'),
      ('msg_assistant_root_3', 'ses_root_3', 4100, 4200, '{"role":"assistant","time":{"created":4100,"completed":4200},"finish":"stop"}');
    insert into part (id, message_id, session_id, time_created, time_updated, data) values
      ('prt_user_root_3', 'msg_user_root_3', 'ses_root_3', 4000, 4000, '{"type":"text","text":"Investigate the newest run."}'),
      ('prt_assistant_root_3', 'msg_assistant_root_3', 'ses_root_3', 4100, 4200, '{"type":"text","text":"Newest run summarized."}');
    `,
  ]);

  const secondRun = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "collect-session-evidence.mjs"),
      "--iteration",
      "iteration-002",
      "--source",
      dbPath,
    ],
    {
      cwd: tmp,
      env: runEnv,
      encoding: "utf8",
    },
  );
  assert.equal(secondRun.status, 0, secondRun.stderr);

  const trees = readJsonl(path.join(iterationTwo, "execution-trees.jsonl"));
  const cursor = readJson(path.join(iterationTwo, "cursor.json"));

  assert.equal(trees.length, 2);
  assert.deepEqual(
    trees.map((row) => row.execution_tree_id).sort(),
    ["ses_root_1", "ses_root_3"],
  );

  const updatedTree = trees.find((row) => row.execution_tree_id === "ses_root_1");
  assert.equal(updatedTree.tree_time_updated_max, 3400);
  assert.deepEqual(
    updatedTree.child_sessions.map((row) => row.session_id),
    ["ses_child_1", "ses_grandchild_1"],
  );

  // M1 guard: a re-activated tree whose sessions were created before the cursor
  // has its messages/parts dropped by the SQL cutoff filter. The collector must
  // mark this explicitly so consumers don't trust incomplete content:
  //   - message_count is null (not 0) for filtered sessions
  //   - content_filtered: true on the row and the tree
  //   - representative prompts stay null
  // Without this guard, message_count: 0 reads as "no messages" instead of
  // "filtered by cutoff", silently degrading evidence.
  const sessions = readJsonl(path.join(iterationTwo, "normalized-sessions.jsonl"));
  const reactivatedSessionIds = ["ses_root_1", "ses_child_1", "ses_grandchild_1"];
  const reactivatedRows = sessions.filter((row) => reactivatedSessionIds.includes(row.session_id));
  assert.equal(reactivatedRows.length, 3);
  for (const row of reactivatedRows) {
    assert.equal(row.content_filtered, true, `${row.session_id} should be content_filtered`);
    assert.equal(row.message_count, null, `${row.session_id} message_count should be null, not 0`);
    assert.equal(row.user_prompt, null);
    assert.equal(row.assistant_summary, null);
  }
  assert.equal(updatedTree.content_filtered, true);
  assert.equal(updatedTree.representative_user_prompt, null);
  assert.equal(updatedTree.representative_assistant_summary, null);

  // ses_root_3 was created after the cursor: content is complete, not filtered.
  const freshTree = trees.find((row) => row.execution_tree_id === "ses_root_3");
  assert.ok(freshTree);
  assert.equal(freshTree.content_filtered, false);
  assert.equal(freshTree.representative_user_prompt, "Investigate the newest run.");
  const freshSession = sessions.find((row) => row.session_id === "ses_root_3");
  assert.equal(freshSession.content_filtered, false);
  assert.equal(freshSession.message_count, 2);

  assert.deepEqual(cursor.cursor_start, {
    time_updated_max: 3000,
    root_session_id: "ses_root_2",
  });
  assert.equal(cursor.cursor_end_time_updated_max, 4000);
  assert.equal(cursor.cursor_end_root_session_id, "ses_root_3");
  assert.equal(cursor.trees_discovered, 3);
  assert.equal(cursor.trees_accepted, 2);
  assert.equal(cursor.trees_skipped, 1);
  assert.equal(cursor.tree_skip_reasons.before_cursor, 1);
});

test("collector handles larger sqlite JSON payloads without buffer failure", () => {
  const tmp = makeTempDir();
  const dbPath = path.join(tmp, "opencode.db");
  const outDir = path.join(tmp, "out");
  fs.mkdirSync(outDir, { recursive: true });

  createLargeFixtureDb(dbPath);

  const result = spawnSync(process.execPath, ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath], {
    cwd: root,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const trees = readJsonl(path.join(outDir, "raw", "execution-trees.jsonl"));
  assert.equal(trees.length, 1);
  assert.equal(trees[0].execution_tree_id, "ses_large_1");
  assert.match(trees[0].representative_user_prompt, /^Evidence payload /);
});

test("streamSqliteJson rejects on sqlite3 runtime error (non-zero exit)", async () => {
  // Invoke the collector with a DB that has no session table — sqlite3 will exit 1.
  const tmp = makeTempDir();
  const dbPath = path.join(tmp, "empty.db");
  run("sqlite3", [dbPath, "create table dummy(id text);"]);
  const outDir = path.join(tmp, "out");
  fs.mkdirSync(outDir, { recursive: true });

  const result = spawnSync(
    process.execPath,
    ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath],
    { cwd: root, encoding: "utf8" },
  );

  // The script should exit non-zero because the session table is missing.
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sqlite3 runtime error|session/);
});

test("execution trees expose phase-0 telemetry with paired handoff timestamps and turn correlation", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);

    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");

    const telemetry = tree.telemetry;
    assert.ok(telemetry, "tree must carry phase-0 telemetry");
    assert.equal(telemetry.method_version, 1);
    assert.deepEqual(telemetry.request_turns, [
      { turn_id: "ses_root_1:t1", t_start: 1000 },
    ]);

    assert.equal(telemetry.handoffs.length, 2);
    const [handoffOne, handoffTwo] = telemetry.handoffs;
    assert.deepEqual(handoffOne, {
      sequence: 1,
      agent: "researcher",
      session_id: "ses_child_1",
      request_turn_id: "ses_root_1:t1",
      t_handoff_start: 1000,
      t_handoff_end: 1100,
      gap_ms: 100,
      t_spawn: 1100,
      t_complete: 2100,
    });
    // paired spawn -> completion of predecessor; overlap shows up as negative gap
    assert.deepEqual(handoffTwo, {
      sequence: 2,
      agent: "reviewer",
      session_id: "ses_grandchild_1",
      request_turn_id: "ses_root_1:t1",
      t_handoff_start: 2100,
      t_handoff_end: 1150,
      gap_ms: -950,
      t_spawn: 1150,
      t_complete: 2200,
    });

    assert.deepEqual(telemetry.diff_size, {
      available: false,
      files_changed: null,
      insertions: null,
      deletions: null,
      captured_at: "collection",
    });
    assert.equal(telemetry.review_skipped_reason, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("phase-0 telemetry maps spawns to the latest root user turn", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `
      insert into message (id, session_id, time_created, time_updated, data) values
        ('msg_user_root_1b', 'ses_root_1', 1500, 1500, '{"role":"user","time":{"created":1500}}'),
        ('msg_user_child_2', 'ses_child_1', 1600, 1600, '{"role":"user","time":{"created":1600}}');
      insert into part (id, message_id, session_id, time_created, time_updated, data) values
        ('prt_user_root_1b', 'msg_user_root_1b', 'ses_root_1', 1500, 1500, '{"type":"text","text":"Follow-up request on the harness issue."}'),
        ('prt_user_child_2', 'msg_user_child_2', 'ses_child_1', 1600, 1600, '{"type":"text","text":"Second research pass."}');
      insert into session (
        id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, path, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write
      ) values (
        'ses_child_2', 'proj_1', 'ses_root_1', 'bold-otter', '/tmp/repo', 'Research follow-up (@researcher subagent)', '1.15.12', 1700, 1900, '', 'researcher',
        '{"id":"synthetic-model","providerID":"synthetic-provider","variant":"synthetic-variant"}', 0.1, 10, 5, 0, 0, 0
      );
      `,
    ]);

    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");

    assert.deepEqual(tree.telemetry.request_turns, [
      { turn_id: "ses_root_1:t1", t_start: 1000 },
      { turn_id: "ses_root_1:t2", t_start: 1500 },
    ]);
    const bySession = new Map(
      tree.telemetry.handoffs.map((handoff) => [handoff.session_id, handoff]),
    );
    assert.equal(bySession.get("ses_child_1").request_turn_id, "ses_root_1:t1");
    assert.equal(bySession.get("ses_grandchild_1").request_turn_id, "ses_root_1:t1");
    assert.equal(bySession.get("ses_child_2").request_turn_id, "ses_root_1:t2");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("phase-0 telemetry captures enum-valid review_skipped_reason and rejects unknown tokens", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `update part set data = json_object('type','text','text','Closed with review skipped. review_skipped_reason: small_gate_pass')
       where id = 'prt_assistant_root_1';`,
    ]);

    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(tree.telemetry.review_skipped_reason, "small_gate_pass");

    run("sqlite3", [
      dbPath,
      `update part set data = json_object('type','text','text','Closed with review skipped and green tests. review_skipped_reason: small_gate_pass_tests_green')
       where id = 'prt_assistant_root_1';`,
    ]);
    const testedTree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(testedTree.telemetry.review_skipped_reason, "small_gate_pass_tests_green");

    run("sqlite3", [
      dbPath,
      `update part set data = json_object('type','text','text','review_skipped_reason: because_i_said_so')
       where id = 'prt_assistant_root_1';`,
    ]);
    const rejectTree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(rejectTree.telemetry.review_skipped_reason, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("phase-0 telemetry measures diff size for a real local git repo", async () => {
  const tmp = makeTempDir();
  try {
    const repoDir = path.join(tmp, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    run("git", ["init", "-q", repoDir]);
    run("git", ["-C", repoDir, "config", "user.email", "test@example.invalid"]);
    run("git", ["-C", repoDir, "config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repoDir, "a.txt"), "one\n");
    run("git", ["-C", repoDir, "add", "."]);
    run("git", ["-C", repoDir, "commit", "-qm", "base"]);
    fs.writeFileSync(path.join(repoDir, "a.txt"), "one\ntwo\nthree\n");
    fs.writeFileSync(path.join(repoDir, "b.txt"), "new\n");

    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [dbPath, `update session set directory = '${repoDir}' where id in ('ses_root_1','ses_child_1','ses_grandchild_1');`]);

    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.deepEqual(tree.telemetry.diff_size, {
      available: true,
      files_changed: 2,
      insertions: 2,
      deletions: 0,
      captured_at: "collection",
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("collector tags execution trees with the run that recorded their sessions", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    const summaryPath = path.join(tmp, "run-summary.json");
    writeJson(summaryPath, {
      schema: "oak.run.summary/1",
      run: { run_id: "oak_20260926T100000Z_a1b2c3d4" },
      events: [{ type: "agent_session", session_id: "ses_child_1" }],
    });
    const outDir = path.join(tmp, "out");
    run(process.execPath, ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath, "--full-rescan", "--run", summaryPath], { cwd: root });
    const trees = fs.readFileSync(path.join(outDir, "raw", "execution-trees.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(trees.find((tree) => tree.root_session_id === "ses_root_1").run_id, "oak_20260926T100000Z_a1b2c3d4");
    assert.equal(trees.find((tree) => tree.root_session_id === "ses_root_2").run_id, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function createV2FixtureDb(dbPath, { withV1Tables = false, v1CopyUpdated = 1900 } = {}) {
  if (withV1Tables) {
    // OpenCode 2 imported ses_v2_root from these tables; ses_root_1 was created by
    // OpenCode 1 after switching back, so it exists only here.
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `
      insert into session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, path, agent, model) values
        ('ses_v2_root', 'proj_1', null, 'calm-otter', '/tmp/repo', 'V1 copy', '1.18.4', 1000, ${v1CopyUpdated}, '', 'lead', '{"id":"m","providerID":"p"}');
      insert into message (id, session_id, time_created, time_updated, data) values
        ('msg_v1_copy_user', 'ses_v2_root', 1000, 1000, '{"role":"user"}');
      insert into part (id, message_id, session_id, time_created, time_updated, data) values
        ('prt_v1_copy_user', 'msg_v1_copy_user', 'ses_v2_root', 1000, 1000, '{"type":"text","text":"OpenCode 1 copy."}');
      `,
    ]);
  }
  const content = Array.from({ length: 11 }, (_, index) =>
    index === 2 ? { type: "text", text: "First text part." }
      : index === 10 ? { type: "text", text: "Eleventh content part." }
        : { type: "reasoning", text: "hidden" },
  );
  run("sqlite3", [
    dbPath,
    `
    create table session_v2 (
      id text primary key, project_id text not null, workspace_id text, parent_id text,
      slug text not null, directory text not null, path text, title text, version text not null,
      cost real default 0 not null, tokens_input integer default 0 not null,
      tokens_output integer default 0 not null, tokens_reasoning integer default 0 not null,
      tokens_cache_read integer default 0 not null, tokens_cache_write integer default 0 not null,
      agent text, model text, time_created integer not null, time_updated integer not null
    );
    create table session_message (
      id text primary key, session_id text not null, type text not null, seq integer not null,
      time_created integer not null, time_updated integer not null, data text not null
    );
    insert into session_v2 (id, project_id, parent_id, slug, directory, path, title, version, agent, model, cost, tokens_input, tokens_output, time_created, time_updated) values
      ('ses_v2_root', 'proj_1', null, 'calm-otter', '/tmp/repo', '', 'V2 root', '2.0.18', 'lead', '{"id":"m","providerID":"p"}', 1, 100, 20, 1000, 2000),
      ('ses_v2_child', 'proj_1', 'ses_v2_root', 'keen-otter', '/tmp/repo', '', 'V2 child (@researcher subagent)', '2.0.18', 'researcher', '{"id":"m","providerID":"p"}', 0.5, 10, 5, 1100, 2100),
      ('ses_v2_many', 'proj_1', null, 'busy-otter', '/tmp/repo', '', 'V2 many parts', '2.0.18', 'lead', '{"id":"m","providerID":"p"}', 0, 1, 1, 5000, 5100);
    insert into session_message (id, session_id, type, seq, time_created, time_updated, data) values
      ('msg_v2_user_root', 'ses_v2_root', 'user', 1, 1000, 1000, '{"text":"Investigate the v2 issue.","time":{"created":1000}}'),
      ('msg_v2_reasoning_root', 'ses_v2_root', 'assistant', 2, 1200, 1300, '{"agent":"lead","content":[{"type":"reasoning","text":"hidden"},{"type":"text","text":"Lead summary for the v2 issue."}]}'),
      ('msg_v2_shell_root', 'ses_v2_root', 'shell', 3, 1250, 1250, '{"command":"ls"}'),
      ('msg_v2_user_child', 'ses_v2_child', 'user', 1, 1100, 1100, '{"text":"Research the v2 issue."}'),
      ('msg_v2_assistant_child', 'ses_v2_child', 'assistant', 2, 1400, 1500, '{"agent":"researcher","content":[{"type":"text","text":"Research findings for v2."}]}'),
      ('msg_v2_many', 'ses_v2_many', 'assistant', 1, 5000, 5100, '${JSON.stringify({ agent: "lead", content })}');
    `,
  ]);
}

test("exact root collector reads an OpenCode 2 database", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createV2FixtureDb(dbPath);
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_v2_root");
    assert.equal(tree.root_session_id, "ses_v2_root");
    assert.deepEqual(tree.child_sessions.map((row) => row.session_id), ["ses_v2_child"]);
    assert.equal(tree.root_session.user_prompt, "Investigate the v2 issue.");
    assert.equal(tree.root_session.assistant_summary, "Lead summary for the v2 issue.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("OpenCode 2 rows win for a session that is in both schemas", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createV2FixtureDb(dbPath, { withV1Tables: true });
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_v2_root");
    assert.equal(tree.root_session_id, "ses_v2_root");
    assert.equal(tree.root_session.title, "V2 root");
    assert.equal(tree.root_session.version, "2.0.18");
    assert.equal(tree.root_session.user_prompt, "Investigate the v2 issue.");
    assert.equal(tree.root_session.message_count, 2);
    assert.deepEqual(tree.child_sessions.map((row) => row.session_id), ["ses_v2_child"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an imported session that OpenCode 1 kept using is read from the OpenCode 1 tables", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createV2FixtureDb(dbPath, { withV1Tables: true, v1CopyUpdated: 9000 });
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_v2_root");
    assert.equal(tree.root_session.title, "V1 copy");
    assert.equal(tree.root_session.user_prompt, "OpenCode 1 copy.");
    assert.equal(tree.root_session.message_count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a database with more parts than a call can spread is collected", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 200000)
      insert into part (id, message_id, session_id, time_created, time_updated, data)
      select 'prt_bulk_' || i, 'msg_assistant_root_2', 'ses_root_2', 3300, 3300, '{"type":"step-start"}' from n;
      `,
    ]);
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(tree.root_session.user_prompt, "Investigate the harness issue carefully.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("OpenCode 1 sessions missing from the OpenCode 2 tables are still collected", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createV2FixtureDb(dbPath, { withV1Tables: true });
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_root_1");
    assert.equal(tree.root_session.user_prompt, "Investigate the harness issue carefully.");
    assert.deepEqual(tree.child_sessions.map((row) => row.session_id).sort(), ["ses_child_1", "ses_grandchild_1"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("OpenCode 2 content parts keep their numeric order", async () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    createV2FixtureDb(dbPath);
    const tree = await collectExecutionTreeByRoot(dbPath, "ses_v2_many");
    assert.equal(tree.root_session.assistant_summary, "First text part.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("--iteration writes private evidence under XDG_STATE_HOME with 0700/0600 permissions", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const stateHome = path.join(tmp, "state");
    const repoDir = path.join(tmp, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    run("git", ["init", "-q", repoDir]);
    createFixtureDb(dbPath);

    const result = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "collect-session-evidence.mjs"), "--iteration", "iteration-007", "--source", dbPath],
      { cwd: repoDir, env: { ...process.env, XDG_STATE_HOME: stateHome }, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);

    const evidenceRoot = path.join(
      stateHome,
      "oak",
      "session-evidence",
      resolveWorkspaceKey({ cwd: repoDir }),
      "iteration-007",
    );
    for (const dir of [evidenceRoot, path.join(evidenceRoot, "raw"), path.join(evidenceRoot, "public")]) {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700, `${dir} must be private`);
    }
    for (const file of [
      path.join(evidenceRoot, "raw", "session-sources.summary.json"),
      path.join(evidenceRoot, "raw", "normalized-sessions.jsonl"),
      path.join(evidenceRoot, "raw", "execution-trees.jsonl"),
      path.join(evidenceRoot, "raw", "cursor.json"),
      path.join(evidenceRoot, "public", "execution-evidence.json"),
    ]) {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, `${file} must be 0600`);
    }
    // The working tree stays untouched: only git's own metadata exists.
    assert.deepEqual(fs.readdirSync(repoDir).filter((entry) => entry !== ".git"), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("--output-dir inside a repository demands --allow-repo-output", () => {
  const tmp = makeTempDir();
  try {
    const repoDir = path.join(tmp, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    run("git", ["init", "-q", repoDir]);
    const dbPath = path.join(tmp, "opencode.db");
    createFixtureDb(dbPath);
    const outDir = path.join(repoDir, "evidence");

    const refused = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "collect-session-evidence.mjs"), "--output-dir", outDir, "--source", dbPath],
      { cwd: repoDir, encoding: "utf8" },
    );
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /--allow-repo-output/);
    assert.equal(fs.existsSync(outDir), false);

    const allowed = spawnSync(
      process.execPath,
      [
        path.join(root, "scripts", "collect-session-evidence.mjs"),
        "--output-dir",
        outDir,
        "--allow-repo-output",
        "--source",
        dbPath,
      ],
      { cwd: repoDir, encoding: "utf8" },
    );
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.ok(fs.existsSync(path.join(outDir, "raw", "execution-trees.jsonl")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the public artifact omits private fields, paths and raw session ids", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const outDir = path.join(tmp, "out");
    createFixtureDb(dbPath);
    run("sqlite3", [
      dbPath,
      `update part set data = json_object('type','text','text','Closed. review_skipped_reason: small_gate_pass_tests_green')
       where id = 'prt_assistant_root_1';`,
    ]);

    const result = spawnSync(
      process.execPath,
      ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath, "--full-rescan"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);

    const publicPath = path.join(outDir, "public", "execution-evidence.json");
    const text = fs.readFileSync(publicPath, "utf8");
    const artifact = JSON.parse(text);
    assert.equal(artifact.schema, "oak.session-evidence.public/1");

    for (const forbidden of [
      "synthetic-model",
      "synthetic-provider",
      "/tmp/repo",
      "Investigate the harness issue",
      "Investigate the harness issue carefully.",
      "ses_root_1",
      "ses_child_1",
      "raw_path",
      "user_prompt",
      "assistant_summary",
      '"model"',
      '"directory"',
      '"path"',
    ]) {
      assert.equal(text.includes(forbidden), false, `public artifact still contains ${forbidden}`);
    }
    // No string value starts with an absolute path.
    assert.doesNotMatch(text, /:\s*"\//);

    const tree = artifact.execution_trees.find((row) => row.root_agent === "lead");
    assert.ok(tree);
    assert.equal(tree.execution_tree_id, hashSessionId("ses_root_1"));
    assert.equal(tree.root_session_id, hashSessionId("ses_root_1"));
    assert.deepEqual(tree.participating_agents, ["lead", "researcher", "reviewer"]);
    assert.deepEqual(
      tree.child_sessions.map((row) => row.session_id),
      [hashSessionId("ses_child_1"), hashSessionId("ses_grandchild_1")],
    );
    assert.equal(tree.session_count, 3);
    assert.equal(tree.aggregate_tokens.input, 195);
    assert.equal(tree.telemetry.request_turns[0].turn_id, `${hashSessionId("ses_root_1")}:t1`);
    assert.equal(tree.telemetry.review_skipped_reason, "small_gate_pass_tests_green");
    assert.equal("model" in tree.root_session, false);

    // The private raw artifact keeps the detail the public one drops.
    const rawText = fs.readFileSync(path.join(outDir, "raw", "execution-trees.jsonl"), "utf8");
    assert.match(rawText, /synthetic-model/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exceeding max_stdout_bytes fails with EVIDENCE_LIMIT and leaves no partial output", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const outDir = path.join(tmp, "out");
    createFixtureDb(dbPath);

    const result = spawnSync(
      process.execPath,
      ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, OAK_EVIDENCE_MAX_STDOUT_BYTES: "512" },
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /EVIDENCE_LIMIT/);
    assert.equal(fs.existsSync(outDir), false);
    assert.deepEqual(fs.readdirSync(tmp).filter((entry) => entry.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("two workspaces with the same iteration keep separate evidence and cursors", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const stateHome = path.join(tmp, "state");
    const runEnv = { ...process.env, XDG_STATE_HOME: stateHome };
    createFixtureDb(dbPath);

    const workspaces = ["workspace-one", "workspace-two"];
    for (const name of workspaces) {
      const repo = path.join(tmp, name);
      fs.mkdirSync(repo, { recursive: true });
      run("git", ["init", "-q", repo]);
      const result = spawnSync(
        process.execPath,
        [path.join(root, "scripts", "collect-session-evidence.mjs"), "--iteration", "iteration-001", "--source", dbPath],
        { cwd: repo, env: runEnv, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
    }

    const roots = fs
      .readdirSync(path.join(stateHome, "oak", "session-evidence"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(stateHome, "oak", "session-evidence", entry.name, "iteration-001", "raw"));
    assert.equal(roots.length, 2, "each workspace must get its own evidence root");

    for (const rawDir of roots) {
      const trees = readJsonl(path.join(rawDir, "execution-trees.jsonl"));
      // The second workspace must not inherit the first workspace's cursor,
      // which would otherwise drop every tree and still exit 0.
      assert.equal(trees.length, 2, `${rawDir} must not be filtered by another workspace's cursor`);
      const cursor = readJson(path.join(rawDir, "cursor.json"));
      assert.equal(cursor.trees_accepted, 2);
    }
    assert.notEqual(fs.readFileSync(path.join(roots[0], "cursor.json"), "utf8"), "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("oversized raw input fails with EVIDENCE_LIMIT before it is read", () => {
  const tmp = makeTempDir();
  try {
    const rawDir = path.join(tmp, "raw");
    const outDir = path.join(tmp, "out");
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(
      path.join(rawDir, "ses_big.json"),
      JSON.stringify({ info: { id: "ses_big", title: "x".repeat(4096) } }),
      "utf8",
    );

    const result = spawnSync(
      process.execPath,
      ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", rawDir],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, OAK_EVIDENCE_MAX_INPUT_BYTES: "1024" },
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /EVIDENCE_LIMIT/);
    assert.equal(fs.existsSync(outDir), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an oversized run summary fails with EVIDENCE_LIMIT before it is read", () => {
  const tmp = makeTempDir();
  try {
    const dbPath = path.join(tmp, "opencode.db");
    const outDir = path.join(tmp, "out");
    const summaryPath = path.join(tmp, "run-summary.json");
    createFixtureDb(dbPath);
    fs.writeFileSync(summaryPath, `{"schema":"oak.run.summary/1","pad":"${"x".repeat(4096)}"`, "utf8");

    const result = spawnSync(
      process.execPath,
      ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath, "--run", summaryPath],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, OAK_EVIDENCE_MAX_INPUT_BYTES: "1024" },
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /EVIDENCE_LIMIT/);
    assert.equal(fs.existsSync(outDir), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the corpus and output caps fail with EVIDENCE_LIMIT and write nothing", async (t) => {
  for (const [label, env, pattern] of [
    ["max_trees", { OAK_EVIDENCE_MAX_TREES: "1" }, /execution trees/],
    ["max_sessions", { OAK_EVIDENCE_MAX_SESSIONS: "3" }, /sessions/],
    ["max_output_bytes", { OAK_EVIDENCE_MAX_OUTPUT_BYTES: "128" }, /output bytes/],
  ]) {
    await t.test(label, () => {
      const tmp = makeTempDir();
      try {
        const dbPath = path.join(tmp, "opencode.db");
        const outDir = path.join(tmp, "out");
        createFixtureDb(dbPath);
        const result = spawnSync(
          process.execPath,
          ["scripts/collect-session-evidence.mjs", "--output-dir", outDir, "--source", dbPath],
          { cwd: root, encoding: "utf8", env: { ...process.env, ...env } },
        );
        assert.notEqual(result.status, 0, `${label} did not fail`);
        assert.match(result.stderr, /EVIDENCE_LIMIT/);
        assert.match(result.stderr, pattern);
        assert.equal(fs.existsSync(outDir), false, `${label} left output behind`);
        assert.deepEqual(fs.readdirSync(tmp).filter((entry) => entry.endsWith(".tmp")), []);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
});
