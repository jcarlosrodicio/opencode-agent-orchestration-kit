---
description: "Calibrate the current repo: detect stack, tests, conventions, and persist reusable PROJECT_CONTEXT.md."
agent: lead
---

# /init

Contract: `lead` runs lightweight repository calibration and persists context.

## Init/context policy

1. Confirm `cwd` and target repository.
2. Detect stack, test runner, conventions, and tooling from config-file signals.
3. Optionally ask user preferences such as interactive mode, context-file location, or review budget.
4. Read `oak verify plan --root .` and record `verification: norma | policy | manual`
   following "Verification authority" in `agents/developer.md`. A detected
   runner alone does not activate verification. Report blocked plans.
5. Write `PROJECT_CONTEXT.md` at the repo root, or `docs/ai/project-context.md` if the user prefers.
6. Return detection summary, confidence, and next action.

## Criteria

- `/init` is idempotent: rewrite without duplicating sections.
- Detection is based on real config files, not guesses.
- Ambiguous items are marked `unknown` or confidence `low`.
- Do not mutate project files except the context file.
- If `PROJECT_CONTEXT.md` already exists, overwrite it with updated detection.
- Strict TDD is recommended, advisory only, when tests are detected with high confidence.
- `test_select` (an optional convenience command that names the tests a change
  needs) is recorded only from a high-confidence signal in
  `docs/ai/harness/init-detection-rules.md`, otherwise `unknown`. It is used
  only in `manual` verification mode and is never a second selector beside a
  Norma runner or a `.opencode/verification.json` policy.
  `full_suite_paths` is left for the user to fill: paths where any change needs
  the full suite.
- The generated file is compact, about 80 lines max, markdown bullet-list, optimized for agent reading.
- The generated context file is a versioned artifact: it is committed before the
  verification and review of the change that produced it ("Verification
  ordering" in `docs/ai/harness/agents.md`). `init` itself writes only that file.

## Result Contract

- `status`: pass | needs_changes | blocked
- `summary`: short summary of what was detected
- `artifacts`: path of the written file
- `next_recommended`: next step
- `risks`: low-confidence detections or unknowns
