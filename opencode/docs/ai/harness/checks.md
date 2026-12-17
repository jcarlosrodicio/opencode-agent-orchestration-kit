# Checks and Doc Gardening

## Local Check

From the OpenCode config root, run:

```bash
node scripts/check-harness.mjs
```

This is the cheap local smoke check for the harness. It should remain the
default low-cost validation before closing small documentation or structural
changes.

For all bundled script tests from this public repository, run:

```bash
npm run unit-and-script-tests
```

Slice 3.3 adds `docs/ai/harness/orchestration-contracts.json` as the portable
authority for mechanical relationships between agents, commands, workflows,
barriers, retries, and evidence. The checker selects exactly one inventory
profile (`private` or `public`), then cross-checks the contract with
frontmatter, the routing corpus, and narrative documentation. Frontmatter
remains the effective OpenCode configuration, while Markdown retains rules
that do not belong in the schema. Version 1 validates only; it does not
generate or rewrite agents, commands, or docs.

The normal local check combines both paths:

```bash
npm run check
```

Deterministic routing replay is part of normal validation:

```bash
node scripts/replay-routing.mjs \
  --corpus docs/ai/evolution/benchmarks/router-scenarios.jsonl \
  --fixtures docs/ai/evolution/benchmarks/replay-fixtures.jsonl
```

The contract checker validates the replay surface and scenario-ID
correspondence but does not execute the live adapter. Live replay requires
`--confirm-live`, can consume tokens, and remains outside normal checks and CI.

Slice 2.3 aggregates one or more sanitized reports without rereading raw
evidence:

```bash
node scripts/summarize-routing-metrics.mjs \
  --corpus docs/ai/evolution/benchmarks/router-scenarios.jsonl \
  --report /path/to/routing-replay-report.json
```

The aggregator requires `operational_status: "ok"` and the same
`corpus_digest`. It writes deterministic JSON to stdout, does not call models,
and does not make automatic harness-optimization decisions.

Slice 2.4 adds durable structured state for `/loop`. Run its focused tests with:

```bash
node --test scripts/loop-state.test.mjs
```

The mission runtime projection is read-only: `mission-status.mjs` validates
the canonical snapshot and history, while `mission-runtime` observes ephemeral
events without writing an alternative state. The Open Design boundary requires
`OPEN_DESIGN_URL` to be a base URL and rejects project or file URLs; the checker
also rejects private endpoints and UUID-specific crypto dependencies.

The dependency-free runtime maintains a JSON snapshot, append-only JSONL
history, and exclusive lock. Tests cover crash recovery, same-session
contention, symlink boundaries, journal continuity, migration, and explicit
repair.

Use `npm run check:quick` when only the fast contract checker is needed. Use
`npm run check:release` for a clean dependency install followed by contracts,
all script tests, typechecking, dependency audit, and installation smoke.

The harness check validates:

- `opencode.json`;
- `default_agent: lead`;
- `AGENTS.md` as a short index pointing to `docs/ai/harness/` and
  `docs/ai/evolution/`;
- minimum frontmatter in `agents/*.md` and `commands/*.md`;
- documentation coverage for every `agents/*.md` file in
  `docs/ai/harness/agents.md`;
- documentation coverage for every `commands/*.md` file in
  `docs/ai/harness/commands.md`;
- local `/feature` contract;
- local `/plan` contract;
- local `/evolve` contract;
- minimum consistency between agent contracts and prompts in `agents/*.md`;
- local `/scope` and `/design` contracts;
- durable `/loop` runtime, tests, and canonical JSON/JSONL/lock paths;
- one owner per loop rule: every pointer to a section of another file (a
  quoted heading followed by `in` and the file's path) in the agents, commands,
  skills and harness docs resolves to a heading of an existing file,
  and each critical rule listed in `RULE_INVENTORY` is still in the file that
  owns it;
- main docs in `docs/ai/harness/`;
- benchmark references to replay and evidence taxonomy;
- AHE run lifecycle under `docs/ai/evolution/runs/`;
- AHE manifests when present.
- local paths referenced by `change_manifest.json` and
  `change_evaluation.json`.
- `Task Contract`, `Clarifications`, `Acceptance Checklist`,
  `handoff_packet`, and init/context policy in the surfaces that require them;
- `memory-as-hint` contract: persistent memory/MCP context is a hint and must be
  verified against current state;
- accepted/rejected mechanism JSONL registries;
- router/skill scenarios in
  `docs/ai/evolution/benchmarks/router-scenarios.jsonl`: exact schema v1 keys
  (`schema_version`, `id`, `category`, `prompt`, `command_path`,
  `expected_root_agent`, `required_agents`, `forbidden_agents`,
  `allowed_skills`, `forbidden_skills`, `write_before_spec_policy`,
  `review_policy`, `expected_stop_condition`, `maximum_delegation_budget`, and
  `required_evidence`); agents derived from regular `agents/*.md` files that
  satisfy the existing frontmatter contract; root-agent consistency with
  `default_agent` or the selected command; unique IDs and array entries, with
  disjoint required/forbidden and allowed/forbidden lists; coverage of all 12
  categories; and invariants for review, pre-spec writes, delegation budget,
  and evidence. This is a static check and does not execute replays;
- routing replay surface: deterministic/live runners and the metrics aggregator
  as regular files, one synthetic fixture per corpus ID, and documented
  tri-state, opt-in, and privacy contracts;
- effective permissions: `scripts/runtime-permission-policy.mjs` resolves the
  rules written in each agent as OpenCode does (the last match wins) and reports
  any agent that goes beyond its role. No second list of permissions exists.
  `oak doctor` applies the same limits to an installed agent that differs from
  the kit's. It reads one agent file at a time: rules merged from another
  configuration layer are outside it;
- portable adversarial corpus at
  `docs/ai/evolution/benchmarks/adversarial-scenarios.jsonl`, with exactly
  fourteen threats and one real defense per scenario;
- `node --test scripts/adversarial-harness.test.mjs` verifies review
  boundaries, paths and symlinks, shell/network permissions, durable approval,
  canaries, supply-chain rules, corrupt or repeated events, and the
  `oak deliver` refusals;
- `scripts/shell-export-policy.mjs`, its test suite, and
  `plugins/shell-export-guard.ts` provide defense in depth at the shell
  boundary against environment enumeration and high-risk exports. The policy
  allows ordinary setup such as `PATH` and `NODE_ENV`, never logs commands or
  values, is not a sandbox, and keeps its rule IDs aligned with the derived Pi
  extension;
- that shell guard filters exports, not filesystem access, and nothing else here
  sandboxes the workspace. Runtime verification evidence therefore stays inside
  the workspace by design, under `<repo>/.oak/evidence/<run>/`, which is
  writable while `external_directory: deny` holds. The checker requires the
  literal `<repo>/.oak/evidence/` path. Inside its Evidence section, with that
  prefix masked out, a coherence guardrail rejects these path families:
  backslash paths (Windows drives, UNC, escaped separators), `file:` URIs,
  protocol-relative `//path`, `$VAR`/`${VAR}`/`%VAR%` environment variables,
  `~` at the start of a token, `..` followed by a separator (including mid-path,
  as in `.oak/../../opt`), and a slash that continues into a path segment. A
  token-final slash (`<run>/`) or a fragment inside a word (`.oak/`) is not a
  segment, so the skill's own sentence keeps passing. Shaped tokens are
  recognised at these delimiters: whitespace, backtick, `"`, `'`, `(`, `[`,
  `{`, `=`, `:`, `,`, `>`, `|`, `;`, `&`, `*`, `+`, `@`, `#`, `!`, `?`, `^`, and
  the typographic quotes `“ ” ‘ ’ « »`; the slash rule itself is
  matched anywhere, so glued forms such as `-o/opt/bin` or `2>/opt/evidence` are
  covered too. This is a coherence guardrail, not a sandbox: encoded or
  obfuscated forms, free prose without separators, and paths glued to delimiters
  outside that list are out of scope. The real write control is
  `external_directory: deny`, which the checker also enforces. The scan is
  scoped to the Evidence section because other sections legitimately name things
  like `/autonomous`; outside Evidence only the document-wide literal list of
  known temp, home and volume roots applies. A versioned workspace must also
  ignore `.oak/`. Every `external_directory` rule must be `deny`, in
  `opencode.json` and in the `agents/developer.md` frontmatter. An
  installed target keeps the user's own `opencode.json` and `.gitignore`, so
  there the skill's instruction to ignore `.oak/` is the contract;
- session evidence is private by default:
  `scripts/collect-session-evidence.mjs --iteration` writes to
  `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/<iteration>/`
  with `0700` directories and `0600` files, only
  `public/execution-evidence.json` is sanitized for publication, `--output-dir`
  inside a git working tree requires `--allow-repo-output`, and `runs/*/raw/`
  stays ignored as defense in depth;
- presence of `docs/ai/harness/skill_registry.md` (soft check; warns when missing);
- `agents/lead.md` contains `Skill Resolution` or a registry reference;
- `developer`, `researcher`, `specifier`, `reviewer`, `designer`, and `scoper`
  mention selected-skill behavior;
- if `scripts/update-skill-registry.mjs` exists, its `--check` mode passes;
- `commands/init.md` exists (soft check);
- `docs/ai/harness/commands.md` documents `/init`;
- `docs/ai/harness/init-detection-rules.md` exists (soft check);
- `specifier` contains the Auto-Forecast contract (`estimated_scope`,
  `affected_files`, `suggested_phases`);
- `lead` contains the Auto-Forecast gate for `large`, the advisory `Strict TDD`
  block, and context quarantine wording (`minimum handoff` + `compact output`);
- `developer` honors the `Strict TDD` block when it appears in a handoff.
- verification has one authority: `agents/developer.md` documents the exact
  `oak verify plan|verify|inspect` contract, the base, the three modes and their
  precedence, the profiles, the evidence and lock, and the manual fallback; no
  harness surface reintroduces a fixed coverage target, a timed cadence, an
  unconditional full suite before review, or a second selector beside Norma or a
  policy;
- `agents/reviewer.md` consumes `diff_base`, `review_scope`, `verification` and
  `runtime_verification` from the envelope and confirms the evidence tree and
  base with `oak verify inspect`;
- every closing command (`/init`, `/feature`, `/implement`, `/test`, `/loop`,
  `/autonomous`) points at "Verification ordering" in
  `docs/ai/harness/agents.md` and names the commit that precedes the run; the
  `/autonomous` run summary stays under `.opencode/runs/`.
- `/review-preflight` exists as the deterministic daily path and runs no AI.
- `/review-orchestrated` exposes explicit `--agents` and experimental
  `--full-agents` modes without changing `/review`.
- The canonical review policy and backend/frontend profiles are present;
  strict architecture profiles require explicit declaration, partial reviews
  cannot pass, and only introduced or worsened findings may block.
- The orchestrated-review contract covers the temporary workspace,
  anti-injection boundary, classification, budgets, filtered lockfiles and
  generated files, timeout, partial failure, workspace retention, and deferred
  concurrency.
- Sensitive fixtures validate `auth/permissions -> review_security`,
  `dependencies + filtered lockfile -> review_security`, and
  `logic + deleted test -> review_tests`.
- In `--agents`, the primary coordinator uses no `task`, reads only assigned
  patches, and does not reconstruct the diff to inspect filtered files.

## AHE Run Lifecycle

- A run with `evaluation.md` but no `analysis/overview.md` and no
  `change_manifest.json` is a valid evaluator -> debugger intermediate state.
  The check must not reject it as a completed run.
- Once `change_manifest.json` exists, the run has entered proposal or apply
  phase: the check requires `analysis/overview.md`, validates the manifest, and
  requires `change_evaluation.json` so shape or closure errors are not hidden.

## Lightweight Doc Gardening

Before closing an AHE iteration:

- keep `AGENTS.md` as an index, not a long manual;
- check that commands and harness docs do not diverge;
- review incomplete runs in `docs/ai/evolution/runs/`;
- verify every manifest has predicted fixes, risk tasks, and component level;
- add `change_evaluation.json` when evaluating a previous change.

## Mechanical Doc Gardening

The local check turns the cheapest maintenance rules into mechanical checks:

- `AGENTS.md` must stay a short map, not a long manual;
- new agents and commands must appear in the harness docs;
- manifests and evaluations must not point to missing local artifacts.
- mechanisms and router scenarios must be parseable JSONL with their required
  schema and invariants.

Budget rule:

- If `node --test scripts/check-harness.test.mjs` is used in an AHE iteration,
  the run should record the time budget and observed runtime so operational
  timeout is not confused with a functional checker regression.

Do not make doc gardening mandatory for normal features.
