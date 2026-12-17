---
description: Fast deterministic review preparation without reviewer execution.
agent: lead
---

Run only deterministic preflight for the current diff.
This is the recommended daily path when deterministic preparation is enough.

User arguments:

$ARGUMENTS

## Contract

- Write nothing in the reviewed repository except that workspace.
- Run:
  `node "${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}/scripts/review-orchestrated-prepare.mjs" --dry-run $ARGUMENTS`
- Generate the workspace, `manifest.json`, `shared-review-context.md`,
  `verification-brief.md`, `patches/`, and `findings/`.
- Pass `--slug <slug>` when the task already has one, so the brief reports the
  verification evidence of this tree. Never invent a slug, and never run the
  verification from here.
- The brief is generated input for whoever reviews next: read it, do not rebuild
  its plan or evidence.
- Do not invoke reviewers, subagents, or additional review.
- Return `review_stage: preflight` and `verdict: not_run`; never imply
  approval or final review.
- Do not claim an AI review was performed. Do not ask follow-up questions.
- The workspace stays under `.opencode/runs/`, outside the verified tree. Do not
  try to delete it.

Return level, risk flags, considered and filtered files, minimum review tier,
verification and evidence state, recommended reviewers clearly marked not
executed, budgets, and the workspace path.
