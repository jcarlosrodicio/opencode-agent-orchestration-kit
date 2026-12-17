# Agents

## Core agents

- `lead`: default free-form router, feature orchestrator, and phase-barrier owner.
- `scoper`: lightweight research -> spec orchestrator.
- `designer`: uses PRODUCT.md/DESIGN.md, optional Impeccable, and Open Design.
- `researcher`: verifies code, docs, APIs, alternatives, and risks.
- `specifier`: produces specs, tasks, acceptance criteria, and validation plans.
- `developer`: implements approved tasks, including direct-mode work delegated by lead, and validates changes.
- `reviewer`: reviews diffs against spec and returns verdicts.

## Optional AHE sidecars

- `evaluator`: captures benchmark/smoke evidence.
- `debugger`: turns results and traces into root causes.
- `evolver`: proposes harness changes only with evidence.

Sidecars are not part of the normal feature flow.

## Focused reviewers

`review_coordinator`, `review_quality`, `review_security`, `review_tests` and
`review_api` work for `/review-orchestrated`. They give partial findings and
never a final verdict.

## Skills

Skills are checklists an agent loads when the task needs them. They live in
`opencode/skills/`. OAK's own ones belong to the agent of each phase:

| Skill | Agent | When |
|---|---|---|
| `oak-enrich-task` | `lead`, `scoper`, `specifier` | A vague request becomes a specification with its open questions sorted |
| `oak-adversarial-review` | `reviewer` | Every final review, with a line per file covered |
| `oak-runtime-verification` | `developer` | Before the final review of a change with a runtime surface |
| `oak-update-docs` | `developer` | Before closing, when the change made documentation stale |
| `oak-commit` | `developer` | Only when you ask, or when `/autonomous` delivers |

The others cover API design, code review, simplification, context, debugging,
documentation, performance, security, source checks, test-driven development,
verification and Open Design. None needs an external plugin.

Detailed agent contracts live in `opencode/docs/ai/harness/agents.md`.
