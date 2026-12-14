---
name: verification-loop
description: Comprehensive multi-phase verification system. Use after completing a feature, before creating a PR, when ensuring quality gates pass, or after refactoring.
phase: verify
domains:
  - testing
  - evaluation
  - release
stacks:
  - any
allowed_agents:
  - lead
  - developer
  - reviewer
  - evaluator
surfaces:
  - quality-gates
  - pre-pr-checks
skill_source: external
origin: affaan-m/ecc
status: active
---

# Verification Loop

The checklist that surrounds the one verification authority: `oak verify`
(`plan`, `verify`, `inspect`). The command decides what runs; this skill only
makes sure nothing around it is skipped.

## When to Use

- Before closing a non-trivial change and before its final review.
- When a handoff asks for explicit validation evidence.
- After refactoring or fixing a bug whose behavior must be proven, not asserted.

## The Loop

1. **Read what the change requires.** `oak verify plan --root .`. Read `mode`,
   `profile` (`checks`, `scoped`, `full`), `manual`, `blocked`, `full_reason`
   and the change set. A `manual` plan is the full gate the repository
   documents: `verify` refuses to invent the full command, and so do you.
2. **Commit first.** The change and its versioned artifacts are committed before
   the run (`oak-commit`, explicit paths, hooks intact), so the run verifies that
   clean HEAD.
3. **Run it.** For manual mode, run the documented full gate and report its
   outcomes directly in step 5. For an automated, unblocked plan run `oak verify verify --root . --slug <slug>`. Do not skip selected commands: a `scoped` run is
   complete for its selection, and only the plan can ask for `full`. A failure
   stops the loop.
4. **Revalidate before the review.** `oak verify inspect --root . --slug <slug>`.
   It refuses when the tree, base, policy or runner moved since the run.
5. **Report.** The developer's `Verification Envelope` carries the profile, the
   evidence path, the tree, the base and `not_run`. The reviewer consumes that
   envelope instead of re-running what it already covers.

Build, typecheck and lint run when the repository puts them in its `checks` or
`full` command. When it defines none, that is a limitation to report, not a
phase to invent.

## What Is Never a Phase Here

- A fixed coverage percentage: coverage is a repository decision, and a number
  this skill picked is not a gate.
- A timer: verification runs at the boundaries above, not on a cadence.
- An unconditional full suite before every review: the plan already decides when
  the full command runs (`full_reason`), and `scoped` is a real run.
- A second selector beside Norma or a policy: `test_select` only helps name
  tests in `manual` mode.
- A reviewer re-running a suite the envelope already covers at quick or standard
  depth (see "Proportional review by scope" in `agents/reviewer.md`).

## Verification

After the loop:

- [ ] `oak verify plan` was read and its profile matched the change.
- [ ] The change was committed before the run, and the tree was clean.
- [ ] `oak verify verify` ran and its evidence is for that tree and base.
- [ ] `oak verify inspect` passed before the review or delivery.
- [ ] The envelope records profile, evidence, tree, base and `not_run`.
- [ ] No secret, credential or environment value entered the evidence.
