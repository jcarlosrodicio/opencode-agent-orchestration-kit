---
description: Implement an approved task.
agent: developer
---


Implement this approved task:

$ARGUMENTS

Respect the spec, keep changes small, run validation, and summarize the diff. Use TDD when feasible.

A task that will be reviewed or delivered follows "Verification ordering" in
`docs/ai/harness/agents.md`: commit the code and its versioned artifacts first
(`oak-commit`, explicit paths), run `oak verify` on that clean HEAD, and hand
the committed tree to the review. Nothing versioned changes after that
verification; a closing artifact needed only locally goes under
`.opencode/runs/`.
