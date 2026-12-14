---
description: Orchestrate a complete feature through discovery, spec, implementation, and review.
agent: lead
---


Objective:

$ARGUMENTS

Run the feature flow with explicit barriers.

> Routing: for free-form messages without a command, `lead` uses the declarative
> routing table in `docs/ai/harness/commands.md` (section "Declarative routing").
> In `/feature` the mandatory flow below applies and takes precedence.

## Init/context policy

Before the first handoff, confirm only what is needed for correct routing:

- `cwd`: current repository or user-provided target directory.
- `AGENTS.md`: applicable local rules when present.
- `git state`: clean/dirty state if the change will touch files.
- `validation commands`: likely repo checks, without running them yet unless
  needed to classify.
- `repo docs`: local docs that are named or obvious.

Keep this policy lightweight. Small free-form work keeps the fast path; do not
turn init into technical discovery.

## Mandatory flow

1. Analyze the objective only enough to classify scope, uncertainty, and
   handoffs; do not turn this phase into technical discovery or broad
   repository/config inspection.
2. Apply the base flow: `lead -> designer if applicable -> researcher -> specifier -> developer -> reviewer`.
3. Decide whether design and/or research are needed with minimal routing
   context. Lead's pre-handoff inspection is limited to obvious signals needed
   to choose the next agent.
4. If the request states or reveals UX, brand, layout, interaction, or visual
   acceptance-criteria uncertainty, invoke `designer` before the first
   substantive discovery on those topics and wait for handoff.
5. If the request states or reveals technical/product/API/library/risk/
   architecture uncertainty, invoke `researcher` before the first substantive
   discovery, broad implementation/config reading, or technical conclusion by
   `lead`, then wait for output.
6. The early handoff to `researcher`/`designer` must include the objective,
   detected uncertainty, constraints, and expected evidence; it must not
   pre-resolve the question that motivated delegation.
7. Do not make `researcher` universal: if the feature is simple, clear, and has
   no relevant uncertainty, keep fast routing toward spec/implementation as
   appropriate.
8. Parallelize designer and researcher only if their results are independent.
9. Synthesize required design/research before invoking `specifier`.
10. Invoke `developer` only for sufficiently specified tasks, with the preflight
    brief `lead` wrote: objective, `diff_base`, `review_scope`, acceptance
    criteria and review tier. `lead` writes the brief; another agent implements
    it.
11. The handoff to review follows "Verification ordering" in
    `docs/ai/harness/agents.md`: `developer` commits the code and every
    versioned artifact, runs `oak verify` on that clean HEAD, and only then
    invites the review.
12. Invoke `reviewer` after implementation with the task/spec, the brief, diff
    base, and original validation evidence. Require `review_stage: final` and a
    canonical verdict before closure.
13. If reviewer returns `needs_changes`, route only the blocking findings through
    lead back to developer, then review the corrected tree again. If it returns
    `blocked`, obtain the required evidence or human decision. Non-blocking
    observations are reported, not reopened.
14. Close with changes, validation, and risks.

AHE sidecars are optional and must not be inserted unless evidence is needed or this request changes the harness itself.

## Expected output

Deliver phase, agents used, decisions made, spec or tasks generated with
`Task Contract` when implementation is involved, changes if any, validation,
sidecar evidence if used, risks, and `handoff_packet` for long or multi-agent
work.
