---
name: oak-contracts
description: Shared run-time contracts - small-gate closeout without review, verification ordering, condensed card and durable handoff. Load it when a prompt points here.
phase: operate
domains:
  - orchestration
  - review
stacks:
  - any
allowed_agents:
  - lead
  - developer
  - reviewer
surfaces:
  - quality-gates
skill_source: built-in
origin: null
status: active
---

# OAK Contracts

The only definition of each rule below. Prompts, commands and other skills point
at a heading here instead of restating it.

## Small-gate closeout without review

This is the unique, computable definition of "small" that may skip final
review. `lead` and the condensed Task Contract card consume this SAME
definition; no second definition exists in other contracts. The gate holds
ONLY when every condition is true:

1. Scope declared `small` in the handoff or Task Contract.
2. `diff_files_changed <= 2` counted against the real diff base.
3. No file touches a protected path: auth/sessions, secrets/.env, exported
   public API, migrations, CI, or the harness itself (`agents/**`,
   `commands/**`, `docs/ai/harness/**`, `scripts/**`, `AGENTS.md`,
   `docs/ai/evolution/benchmarks/**`, `skills/**`).
4. Diff is not destructive: no mass deletes, no reverts of others' work, no
   permission or security-config changes.
5. The touched surface does not require new or mandatory tests, unless the
   change touched testable behavior and the Result Contract / Verification
   Envelope records the test command actually executed for this change with
   exit 0.
6. A red, missing, skipped, or `not_run` test is never green: it forces a
   `review_stage: final` with `reviewer`, even inside a two-file diff.

Point-3 exclusions beat any size or prompt-length heuristic. When closing
through this gate, `lead` records the reason that applies:

- `review_skipped_reason: small_gate_pass` when the change involves no new or
  mandatory tests;
- `review_skipped_reason: small_gate_pass_tests_green` only when a testable
  behavior changed and the closeout shows the executed test command with
  exit 0 for this same change.

`small_gate_pass_tests_green` is prompt-level conformance: `lead` and
`developer` follow it in the Result Contract / Verification Envelope they
write, and the harness checks that the contract is documented. It does not
enforce runtime exit codes and never injects telemetry into handoffs.

The closed enum is: `small_gate_pass | small_gate_pass_tests_green |
protected_surface | destructive_diff | tests_required | scope_not_small |
human_decision`; the other values document why the fast path did not apply, or
an explicit human decision.

This gate does not reduce `reviewer` authority: medium/large work and every
sensitive surface keep a full `review_stage: final` with a single final
`reviewer` verdict. It does not apply retroactively to work already reviewed.

## Condensed card for small scope

When the change meets "Small-gate closeout without review" above (same unique definition), `lead` may delegate and `developer`
may close with a condensed 6-field card instead of the full Task Contract,
`handoff_packet`, and separate Result Contract / Verification Envelope stack.
This is an activation exemption, not a new contract: for non-trivial work every
prior block remains mandatory. Canonical audited example, exactly 6 fields:

```text
small-card:
  objective: rename the Save button to Save changes
  success: visible label changed in the UI
  validation: grep the literal + local render smoke
  diff_base: working tree on HEAD (1 file)
  constraints: do not touch other literals or tests
  output: short summary with the applied diff
```

When closing this way, `lead` records `review_skipped_reason` from the gate
enum. Telemetry (turn ids, timestamps, diff size) ALWAYS stays out of the
card: it lives only in evidence-collector output.

## Verification ordering

A change is verified and reviewed on the tree it will be delivered as, never on
a tree that is still moving. The order is the same in `/init`, `/feature`,
`/implement`, `/test`, `/loop` and `/autonomous`; every one of them points here
instead of restating it:

1. `developer` implements the brief `lead` wrote at preflight, and updates the
   documentation the change made stale.
2. Code and every versioned artifact - docs, the autonomy log - are committed
   with `oak-commit`: explicit paths only, hooks never bypassed. Loop and run
   state (`.opencode/loops/`, `.opencode/runs/`) stays untracked: it keeps
   changing after this point, and tracked runtime state counts as a change.
3. `git status` is clean on that HEAD. Nothing versioned is created or edited
   after this point.
4. The verification runs on that tree: `oak verify plan --root .` and
   `oak verify verify --root . --slug <slug>`, whose exact contract is
   "Verification authority" in the `developer` prompt. Its evidence binds the
   tree and the base it ran against.
5. Only then the final `reviewer` pass sees that HEAD, the brief, the diff base
   and the verification evidence. Its verdict, and the `oak state
   attest-review` record, bind that tree and base: a summary of the tree is not
   the tree.
6. Closing artifacts a later reader needs only locally, such as the run summary
   and a final review round, are written under `.opencode/runs/`, which is
   runtime state outside the tree identity, so writing them after the
   verification moves nothing. A project that versions them writes and commits
   them in step 2 instead.

A versioned edit after step 3 makes the evidence and the attestation stale:
commit it, run the verification again and ask for the review again. This
ordering changes when each role acts, never what a role may do: `developer`
still implements, `reviewer` still issues the only final verdict, and `lead`
still delegates.

## Durable `handoff_packet` (resumable HITL)

The durable `handoff_packet` persists human approval state so it survives
session restarts in commands that require HITL (`/loop`, `/feature` with
`estimated_scope: large`). It is not a runtime primitive: persistence is
markdown and resumption depends on the LLM reading the `handoff_packet`.

- **Path**: `.opencode/handoffs/<slug>.md`. The slug is kebab-case from the first
  5-10 words of the objective, prefixed by the command when applicable (e.g.
  `feature-migrate-esm`, `loop-simplify-check-harness`).
  `.opencode/handoffs/` is the durable mechanism for `/feature` with
  `estimated_scope: large` and other commands with human approval outside
  `/loop`.
- **Minimum content**: current objective, decisions made, files read/touched,
  validation state, blockers, next action, and `approval_status`: `pending` |
  `approved` | `rejected`.
- **Resumption protocol**: when starting a new session, if
  `.opencode/handoffs/<slug>.md` exists with `approval_status: pending`, `lead`
  reads it first and presents the summary to the user before continuing or
  discarding.
