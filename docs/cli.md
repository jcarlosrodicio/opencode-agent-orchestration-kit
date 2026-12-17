# `oak` CLI

`oak` is the dependency-free command-line frontend for the kit's existing
lifecycle, validation, and deterministic replay tools. It delegates to the same
engines as the shell wrappers; it does not add a second implementation.

## Commands

| Command | Behavior |
| --- | --- |
| `oak install` | Install the portable harness with the existing ownership-safe lifecycle |
| `oak upgrade` | Preview or apply a compatible upgrade; `--keep FILE` [keeps a kit file you changed](installation.md#keep-a-kit-file-you-changed) |
| `oak doctor` | Run actionable environment and installation diagnostics |
| `oak check` | Validate an installed harness with the checker shipped by this package |
| `oak replay` | Run the packaged deterministic routing corpus and fixtures |
| `oak state` | Run the packaged durable loop-state runtime against an explicit project root |
| `oak run` | Open, record, inspect, and close the task run context of an explicit project root |
| `oak deliver` | Push a reviewed feature branch and open its pull request, or read its CI checks |
| `oak verify` | Plan, run, or revalidate the adaptive verification of an explicit project root |
| `oak uninstall` | Remove only unchanged files owned by the lifecycle manifest |
| `oak rollback` | Reverse the most recent committed lifecycle operation |
| `oak version` | Print the canonical package identity |

Use `oak --help` or `oak <command> --help` for the closed option set. The
existing `install.sh`, `upgrade.sh`, `doctor.sh`, `uninstall.sh`, and
`rollback.sh` wrappers remain supported.

## Installed harness check

```bash
oak check
oak check --target /path/to/opencode-config
```

The target precedence is:

1. `--target`;
2. `OPENCODE_CONFIG_DIR`;
3. `$HOME/.config/opencode`.

The target must be an existing non-symlink directory. `oak check` runs the
checker included in the package with the target as its working directory. It
never executes a checker supplied by the target and does not repair or write
files.

## Deterministic replay

```bash
oak replay
oak replay --corpus scenarios.jsonl --fixtures fixtures.jsonl
oak replay --output report.json
```

With no overrides, replay uses the static public corpus and synthetic fixtures
included in the same package version. Overrides accept only `--corpus`,
`--fixtures`, and `--output`.

Replay preserves the engine's exit codes:

- `0`: pass;
- `1`: fail;
- `2`: invalid input or operational error;
- `3`: inconclusive.

Live replay is deliberately excluded because it requires an explicit OpenCode
runtime and session boundary. `oak benchmark` is also excluded until the kit
defines one canonical meaning rather than conflating metrics aggregation,
adversarial tests, and other evaluator workflows.

## Durable loop state

`oak state` delegates to the packaged loop-state runtime and requires a
non-implicit `--root PATH`. It supports `init`, `resume`, `record`, `release`,
`inspect`, `attest-review`, `repair`, and `migrate`; its remaining flags are exactly those of
the runtime.

```bash
oak state inspect --root /path/to/project --slug task-slug
```

The runtime keeps its JSON snapshot, append-only history, and lease lock under
`<root>/.opencode/loops/`. It does not copy its implementation into that
project. State operations may write those durable artifacts; they do not
commit, publish, access the network, or execute a target-provided script.

Before a loop can record `status: completed`, it needs a reviewer attestation:

```bash
oak state attest-review --root /path/to/project --slug task-slug \
  --reviewer-session-id reviewer-session-id \
  --reviewer-agent reviewer --reviewer-verdict APPROVE
```

This stores `<slug>.review.json`, bound to the approved contract and, in Git,
the reviewed branch, clean tree and base. Completion
fails closed unless the attestation identifies the `reviewer` subagent and an
`APPROVE` verdict. `migrate` keeps the status of a legacy loop, so a loop completed
before attestations existed stays `completed`; `oak deliver` still refuses it
without an attestation.

## Task run context

A task run spans the sessions, subagents, and reviews that deliver one change.
`oak run` keeps its identity in the working tree, next to the loop state:

```bash
oak run start --root /path/to/project --slug task-slug [--kind production|benchmark]
oak run status --root /path/to/project
oak run event --root /path/to/project --type review blocking=0 verdict=safe_to_commit
oak run close --root /path/to/project --output .opencode/runs/2026-09-27-task-slug/run-summary.json
```

- `start` writes `<root>/.opencode/runs/active.json` (schema `oak.run/1`) with
  a `run_id` of the form `oak_<YYYYMMDDTHHMMSSZ>_<8 hex>`, the change slug, the
  current branch, and the repository name. It is idempotent on the same branch
  and refuses while a run for another branch or another change is open. The directory
  carries its own `.gitignore`, so the context never shows up in `git status`.
- `event` appends one `oak.event/1` line to `active.events.jsonl`. The type
  is one of `agent_session`, `review`, `runtime_verification`, `verify`,
  `delivery`, or `ci`; keys are lowercase; integer values stay numbers and
  control characters are stripped. Other values must be symbolic (ids, enums,
  branch names), never prose or absolute paths. Without an open run it
  succeeds and records nothing.
- `status` reports the run and its event count, and flags it as stale when it
  belongs to another branch or is older than seven days.
- `close` writes an `oak.run.summary/1` file inside the root and removes the
  active context. Keep it in local runtime state after review. If a summary must
  be versioned, commit it before final verification and review.

The run context is optional and gates nothing: a stale run is only reported. It
uses no network and no subprocess. Events carry counts and enums only, never
prose, prompts, output, secrets, or absolute paths; the words belong in the
task reports.

## Delivery

`oak deliver` is the only path from a finished loop to a remote. Agents are
denied `git push` and `gh`; this command runs them itself with `shell: false`.

```bash
oak deliver pr --root /path/to/project --slug task-slug --title "feat: add x" --body-file .opencode/runs/pr-body.md
oak deliver checks --root /path/to/project --pr 7
```

`pr` refuses before touching the remote unless:

1. the loop `<slug>` is `completed`;
2. its `<slug>.review.json` attestation is a reviewer `APPROVE` bound to the
   approved contract, current branch, tree and up-to-date base; any configured
   verification evidence must still pass inspection;
3. the current branch is a plain feature branch name (no leading `+` or `-`)
   and not the default branch, `main`, `master`, or a detached `HEAD`;
4. the working tree is clean, apart from untracked runtime state;
5. the branch has at least one commit ahead of `origin/<default>`;
6. the body file is a regular file inside the root with no absolute home path,
   and the title has 1-200 characters.

It then runs `git push --set-upstream origin <verified-commit>:refs/heads/<branch>`, never
forced, and `gh pr create` against the default branch with a private copy of
the validated body, or reuses the branch's open pull request when a later delivery (such as a CI fix) finds one. It records a
`delivery` event when a task run is open. `checks` returns `gh pr checks` as JSON and treats
the pending exit status 8 as success.

There is no merge, auto-merge, release, or deploy action, by design.

## Adaptive verification

`oak verify` is the frontend of the packaged adaptive-verification module: one
engine, one selector, and no copy supplied by the target. `plan` and `inspect`
run no command from the project; `verify` runs exactly what the base commit
selects and never chooses tests by itself.

```bash
oak verify plan --root /path/to/project
oak verify verify --root /path/to/project --slug task-slug
oak verify inspect --root /path/to/project --slug task-slug
```

`--root` is mandatory and must be an existing non-symlink directory, so the
command never guesses the project. `--slug` is the durable identity of the
evidence file: `verify` and `inspect` require it, and `plan` rejects it.

The **base** is the first local default-branch ref (`origin/HEAD`,
`origin/main`, `origin/master`, `main`, `master`) that is an ancestor of `HEAD`.
Fetch it before verifying or delivering: a change measured against a stale base
can select the wrong commands, and local checks cannot see an unfetched one.

- `plan` prints what the change requires and runs nothing: the mode, the
  profile, the use cases, the limitations and the reason for them.
- `inspect` revalidates the evidence against the tree, the base, the policy and
  the runner before a review or a delivery. It fails closed when the evidence is
  absent, stale, failed or corrupt, and prints `null` when the project
  configures nothing at all.

### Configuration: one of these, never two at once

The mode comes from the base commit, never from the working tree, and never from
a file simply being present.

1. **Norma** - opt in by committing `.opencode/verification.json` with exactly
   `{"version":1,"runner":"norma"}` on the base branch. The base must then
   supply Norma 0.30.x (`scripts/harness/VERSION`) and
   `scripts/harness/verify`; `scripts/harness/verify --changed` becomes the only
   selector, and a fresh `norma.stamp/2` for the same branch, tree and base is
   required. A `VERSION` and a runner on disk authorize nothing by themselves:
   without the committed opt-in the mode is `manual`. Keep `.harness/`,
   `.opencode/loops/` and `.opencode/runs/` ignored and untracked before opting
   in: the runner's stamp lives there, and a runtime directory that Git does not
   ignore blocks the mode instead of being silently committed.
2. **Policy** - a native map committed at `.opencode/verification.json` on the
   base. Minimal valid version 1:

   ```json
   {
     "version": 1,
     "checks": [["npm", "run", "typecheck"]],
     "full": [["npm", "test"]],
     "use_cases": {
       "scripts": { "commands": [["node", "--test", "scripts/task.test.mjs"]] }
     },
     "map": [{ "prefix": "scripts/", "use_cases": ["scripts"] }]
   }
   ```

   A change runs the union of the use cases its paths map to, plus `checks`. A
   deleted, renamed, copied, unmerged, unsafe or unmapped path, a merge in
   progress, or any edit to the policy itself falls back to `full` from the
   base. An invalid base policy blocks instead of guessing.
3. **Manual** - no policy at the base, including the introduction of one.
   `plan` answers `full` and `verify` refuses with `verification_manual_full`:
   the module cannot know the full command and never fabricates a pass. Run the
   gate the project documents and report that run.

### Execution boundary

Commands are argv arrays and are spawned with `shell: false`; a string is never
handed to a shell and standard input is never read. The policy and its commands
are trusted code, because `verify` executes them: review what you commit before
committing it. Never put credentials in an argument - the evidence records the
required and executed `argv`.

Untracked `.harness/`, `.opencode/loops/` and `.opencode/runs/` - at the root
or under a subdirectory - are runtime state: never part of the change set and
never part of the tree identity. Once git tracks a file there, it is ordinary
content and counts as a change.

The evidence is `.opencode/loops/<slug>.verification.json`, written `0600`. It
binds the tree, the base, the profile, the required and executed commands, the
use cases and the limitations - never standard output, standard error,
environment or credentials. The previous evidence is removed before a run, so a
pass is never inherited and a moved tree, base, policy or runner cannot
produce a pass.

Exit codes are the engine's: `0` for a plan or a pass, `1` for a failed, stale,
missing or corrupt verification, an untrusted policy or a manual repository, and
`2` for an invalid invocation.

### Limits of local evidence

- The base is read from local refs. Fetch before verifying: a stale or
  rewritten `origin/<default>` is a different base, and local evidence cannot
  tell. The pull request against the real default branch, its required checks
  and its human review remain the boundary against a branch that lowers its own
  obligations. Local evidence detects drift; it does not prevent deliberate
  falsification.
- A change that upgrades the runner (`scripts/harness/VERSION` or
  `scripts/harness/verify`) or repairs an invalid policy already on the base
  fails closed (`runner_changed`, `runner_version`, policy errors): OAK cannot
  verify it against the policy it replaces. Deliver it the way the repository
  delivers owner changes, outside `oak deliver`.

## Safety boundary

The dispatcher uses Node directly with `shell: false`. Network access for delivery is explicit. Installing the npm package alone
does not change OpenCode settings or run project verification. Lifecycle commands retain their existing
confirmation, dry-run, ownership, and rollback contracts.

`oak verify verify` runs the commands the project's own policy or runner selects:
those commands are the project's, and the dispatcher neither adds nor replaces
them.
