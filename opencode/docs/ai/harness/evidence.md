# Harness Evidence

## Types

| Type | What it proves | When it is enough |
| --- | --- | --- |
| `static_contract` | Files, frontmatter, declared flows, manifests | Docs, contracts, and checks without behavior change |
| `transcript_replay` | JSON events from `opencode run --format json --thinking` | Agent routing or orchestration changes |
| `live_smoke` | Real behavior in repo, app, browser, or runtime | Changes that promise observable external behavior |
| `manual_oracle` | Documented human judgment | Initial exploration or product judgment that is not useful to automate |

## Thresholds

- Documentation change: `static_contract`.
- Command/agent routing change: `static_contract` + `transcript_replay`.
- Tool or runtime change: `static_contract` + `live_smoke`.
- Design/UX change: visual evidence or verifiable handoff.
- Medium/large AHE change: evaluation, debugger overview, manifest, and later
  change evaluation.

## Replays

Base command:

```bash
opencode run --format json --thinking --command <command> --dir <dir> <prompt>
```

For free-form messages:

```bash
opencode run --format json --thinking --dir <dir> <prompt>
```

Record:

- command used;
- objective;
- observed result;
- limitations;
- evaluation artifact path.

### Routing Replay

Slice 2.2 separates two surfaces: a deterministic runner for synthetic fixtures
and an opt-in live adapter for one isolated real execution. Both use the same
evaluator and produce a `pass`, `fail`, or `inconclusive` verdict. Missing
evidence is never interpreted as success.

The deterministic replay uses no network or models:

```bash
node scripts/replay-routing.mjs \
  --corpus docs/ai/evolution/benchmarks/router-scenarios.jsonl \
  --fixtures docs/ai/evolution/benchmarks/replay-fixtures.jsonl
```

Live replay requires explicit confirmation:

```bash
node scripts/run-routing-live-replay.mjs \
  --scenario <id> \
  --confirm-live
```

Live execution can consume tokens, is variable, and never runs as part of
normal checks or CI. Raw live evidence is temporary and private. The sanitized
report omits model, provider, paths, prompt, and reasoning. No model or provider
configuration is persisted in this repository, whose replay fixtures are
synthetic only.

## Session Evidence

When `/evolve` uses OpenCode session evidence, `evaluator` first collects and
normalizes sources with:

```bash
node scripts/collect-session-evidence.mjs --iteration iteration-XXX
```

Local default source:

- `~/.local/share/opencode/opencode.db`

Optional raw sources are opt-in only:

- `RAW_SESSIONS_DIR`

`--iteration` writes to the private state directory, outside any working tree
and scoped to the workspace by a stable key derived from the real repository
path (`sha256("oak-workspace:" + realpath(repo root))`, first 16 hex chars; the
working directory is resolved through symlinks first), so two repositories that
use the same iteration name never share raw artifacts or an incremental cursor:

- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/raw/`
- `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/public/`

Directories are `0700` and files are `0600`. `--output-dir` is available for
throwaway runs, but a destination inside a git working tree requires the
explicit `--allow-repo-output` flag, and even then it is never committed. The
repository keeps a `runs/*/raw/` ignore rule as defense in depth; that rule only
covers the canonical layout, so any other in-repo destination must be ignored by
the caller.

The collector records, per source:

- `discovered`
- `accepted`
- `skipped`
- `skip_reasons`

The primary `/evolve` evidence should be written as execution trees:

- `execution-trees.jsonl`
- `cursor.json`

Only the sanitized artifact is meant to travel:

- `public/execution-evidence.json` keeps agents, tokens, durations, `run_id`
  and `review_skipped_reason`, and drops models, absolute paths, prompts,
  session titles and raw paths, replacing session ids with a stable hash.

Rules:

- each execution tree groups one root session and all descendants linked by `parent_id`
- `normalized-sessions.jsonl` remains a secondary diagnostic view
- the canonical cursor uses `tree_time_updated_max` and `root_session_id`
- raw exports are supplemental only and do not advance the cursor
- a full-rescan mode should remain available for audits and recovery
- the raw artifacts are private working data and are not committed by default;
  the sanitized artifact is the only one safe to publish
- deterministic caps (`max_stdout_bytes`, `max_input_bytes`, `max_trees`,
  `max_sessions`, `max_output_bytes`) fail the run with `EVIDENCE_LIMIT` before
  anything is written or read, so a failed collection leaves no partial
  iteration
- `debugger` and `evolver` should consume these staged artifacts first rather
  than recalculating mechanical metrics with ad hoc scripting, unless a
  limitation is made explicit
- if a metric or summary is useful repeatedly, move it into the collector or an
  auditable repo script instead of leaving it as an improvised session command
