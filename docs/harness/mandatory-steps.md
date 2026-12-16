# OAK contributor procedure

## Step 0 - Feature branch

Inspect `git status -sb`, worktrees and the diff against the updated default branch.
Preserve unrelated work. Create a feature branch with `git switch -c feat/<slug>`,
run `scripts/harness/run start <slug>` and restore hooks after cloning with
`git config core.hooksPath .githooks`. Never commit directly to master.

## Step 1 - Plan

Use the task acceptance criteria, risk and affected use cases. Name the files
owned by each worker and serialize overlapping edits and heavy verification.
Follow [architecture rules](architecture-rules.md).

## Step 2 - Tests first

Reproduce the failing behavior with a focused `node --test <file.test.mjs>`.
Prefer observable outcomes, negative inputs and recovery to implementation details.
For a refactor, establish the passing baseline first.

## Step 3 - Implement

Keep public helpers portable and contributor machinery outside the npm payload.
Use synthetic inputs, never real sessions or credentials. Update impact.map
and the group in scripts/harness/config.sh when adding a test surface.

## Step 4 - Verification gate

Install the two type workspaces when needed with `npm --prefix opencode ci --ignore-scripts`
and `npm --prefix typecheck/v2 ci --ignore-scripts`. Stage all intended files,
including new files checked by the package smoke. Inspect
`scripts/harness/verify --explain`, then run `scripts/harness/verify --changed`.
Use `scripts/harness/verify --full` for bootstrap before the base has a selector,
cross-cutting changes or uncertainty. The base sets the minimum; additional
named groups may increase it. Never run two heavy suites together.

All profiles run `npm run contract-check` including the use-case fixtures.
The map selects node:test groups and typechecks. Unmapped code falls back to
FULL. A checks-only result is not proof of runtime behavior. Do not mark
documentation inert: package and compatibility checks consume it. Reuse an
existing valid stamp on the identical tree and base, not one from a different
checkout. After any edits verify the final tree again. Never bypass hooks.

## Step 5 - Runtime verification

Follow the runtime-verification skill. Exercise the changed CLI against a
temporary project, use deterministic replays for routing, and run
`npm run installation-smoke` or `npm run package-smoke` for lifecycle changes
in isolated homes. For state changes test recovery from synthetic prior state.
Do not run live replays without explicit approval. Record any untested surface.

## Step 6 - Report

Record base, tree, profile, selection reasons, commands, results, omissions and
limitations in the change report. Keep raw logs under ignored .harness/ only.

## Step 7 - Independent review

The orchestrator prepares `scripts/harness/run brief` for a fresh independent
reviewer. Follow the adversarial-review skill and REVIEW.md. Apply the minimum
from `scripts/harness/land --tier`; audit credentials, authorization, privacy,
gates and distribution deeply. Resolve blockers and recheck affected behavior.
Do not start a new round for preferences. Never self-approve.

## Step 8 - Documentation and close

Update the affected public contract, docs/cli.md or release notes, not a second
copy of a rule. Close with `scripts/harness/run close <report-path>` and inspect
the summary for privacy before staging. Verify and review the exact final tree.

## Step 9 - Delivery

Stop before committing or opening a PR without explicit authorization.
Publication is a separate authorized operation following docs/supply-chain.md.
Run `npm run check:release` for the release candidate, not every edit.

### Landing

Landing: agent

Consult `scripts/harness/land --landing <pr>` on every PR. Only when it returns
agent may an agent use `scripts/harness/land <pr>`. Otherwise hand the operation
to the owner. Never pass the owner flag as an agent. Record the independent
verdict via `scripts/harness/land --review` on the reviewed head. Local stamps
and commit statuses are coordination evidence, not tamper-proof attestations.
The `norma/review` status, current base, strict required checks and resolved
conversations remain mandatory; do not disable protections to land a change.
