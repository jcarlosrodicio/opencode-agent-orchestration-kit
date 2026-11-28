# Session Sources for AHE

`/evolve` is OpenCode-first. The primary local session source is:

- `$HOME/.local/share/opencode/opencode.db`

Optional secondary raw exports (opt-in only):

- `RAW_SESSIONS_DIR`

No machine-specific fallback path is built into the collector: if
`RAW_SESSIONS_DIR` is unset or missing, the raw export is simply skipped.

## Priority

1. Local OpenCode SQLite storage
2. Optional raw-session exports

If no external raw export is available, `/evolve` still works from local OpenCode
storage.

## Evidence unit

`/evolve` should not treat each `session_id` as a primary standalone evidence unit.

The primary unit is an `execution tree`:

- a root session with `parent_id = null`
- all child sessions and descendants linked by `parent_id`

Sidecars should review the full tree first and only descend to individual child
sessions for fine-grained diagnosis.

An execution tree carries `run_id` when collected with
`--run <run-summary.json>` and any of its sessions was recorded by the
mission-runtime plugin while that run was open. Trees from other work get
`run_id: null`; without `--run` the field is omitted.

## Supported formats

- `opencode-sqlite`: local SQLite with `session`, `message`, and `part`
- `opencode-raw-json`: `ses_*.json` raw exports

OpenCode 2 stores sessions in `session_v2` and messages in `session_message`.
`collect-session-evidence.mjs` reads both schemas when a database has both,
because OpenCode 2 imports OpenCode 1 sessions on first start and OpenCode 1
keeps writing only its own tables after switching back. A session present in
both schemas is read from the copy with the latest `time_updated`; on a tie the
OpenCode 2 copy wins.

## Collection and staging

Before `evaluator`, stage session evidence with:

```bash
node scripts/collect-session-evidence.mjs --iteration iteration-XXX
```

or use `--full-rescan` for audits and recovery.

`--iteration` is private by default: it writes outside any working tree, under

- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/raw/session-sources.summary.json`
- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/raw/normalized-sessions.jsonl`
- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/raw/execution-trees.jsonl`
- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/raw/cursor.json`

`<workspace-key>` is `sha256("oak-workspace:" + realpath(repository root)).slice(0, 16)`,
falling back to the resolved working directory when there is no repository. The
working directory is resolved through symlinks before the repository walk-up, so
a symlinked path into a subdirectory maps to the repository key. Two workspaces
that both use `iteration-001` therefore never share raw or public artifacts, and
one workspace's incremental cursor cannot filter another workspace's trees down
to zero. Worktrees of the same repository get distinct keys because their real
paths differ.

Directories are created `0700` and files `0600`, and each file is written with a
temporary file, `fsync` and a rename, so an interrupted run never leaves a
half-written artifact. One iteration has a single writer: the next write of the
same target reclaims only temporaries older than an hour, so a concurrent run of
the same iteration is unsupported but cannot lose a live writer's temporary.

`--output-dir <dir>` redirects the evidence root, and the repository walk-up
resolves symlinks first, so a linked path into a repository still counts as a
repository destination. If the destination is inside a git working tree the
collector refuses to run unless `--allow-repo-output` is passed. That flag only
lifts the refusal: the kit `.gitignore` covers the canonical
`docs/ai/evolution/runs/<iteration>/raw/` layout only, so any other in-repo
destination must be ignored by the caller, and the collector warns when it is
not. Raw artifacts are private working data: they keep models, prompts and
absolute paths and are never committed.

The sanitized view lives beside them:

- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/public/execution-evidence.json`

It keeps agents, tokens, durations, `run_id` and `review_skipped_reason`, drops
models, absolute paths, prompts, session titles and `raw_path`, and replaces
session ids with a stable hash so trees stay internally consistent.

Sidecars should consume staged artifacts instead of reading external directories
directly.

## Limits

The collector enforces deterministic caps and fails with `EVIDENCE_LIMIT`
before writing anything:

- `max_stdout_bytes`: no unbounded `sqlite3` buffer, and no unbounded
  `JSON.parse` of it;
- `max_input_bytes`: raw exports and `--run` summaries are `stat`-checked before
  they are read;
- `max_trees` and `max_sessions`: bounded corpus per run;
- `max_output_bytes`: bounded serialized output.

Overrides use `OAK_EVIDENCE_MAX_STDOUT_BYTES`, `OAK_EVIDENCE_MAX_INPUT_BYTES`,
`OAK_EVIDENCE_MAX_TREES`, `OAK_EVIDENCE_MAX_SESSIONS` and
`OAK_EVIDENCE_MAX_OUTPUT_BYTES`.

## Incremental cursor

The canonical cursor is tree-based, not flat-session based:

- boundary: `tree_time_updated_max`
- tie-breaker: `root_session_id`

Each iteration should:

- find the latest valid prior iteration
- read its `cursor.json`
- treat trees with newer `tree_time_updated_max` as new evidence
- or, on equal timestamps, use `root_session_id` as the tie-breaker

If no prior valid cursor exists, the run falls back to a baseline full tree scan.

## Minimum filtering

The collector should:

- discard `[]`
- discard invalid JSON
- keep SQLite sessions when the session row is valid even if long text is missing
- record `discovered`, `accepted`, `skipped`, and `skip_reasons` per source

## Dedupe

If the same `session_id` appears in SQLite and raw export, SQLite is canonical
by default and the raw export is reported as a duplicate.

Raw exports are supplemental:

- they may enrich replay/debug coverage
- they do not advance the canonical cursor
- they do not replace `opencode.db` as the source of truth
