# Evaluating the review

How to tell whether a change to `SKILL.md` - or to a project's `REVIEW.md` - makes
the review catch more, or only makes it louder. Read it before changing either on
the strength of one review that went well or badly: one run is an anecdote.

This is a procedure, not a tool. norma ships no corpus and no runner; a project
that wants numbers keeps its own cases, wherever it keeps its reports.

## First question for every new case

**Can a deterministic check catch this class?** A test, a lint rule, a type, a
step in `harness_gates`, a pattern in `verify --floor`. If it can, that is where it
goes, and `REVIEW.md` names it under the checks a machine already runs. A review is
the most expensive and the least repeatable way to catch anything; it keeps only
the classes nothing cheaper can.

## A case

A defect that reached a commit and was fixed later. One entry each:

| Field | What it holds |
|---|---|
| `id` | short and stable, e.g. `billing-412-retry` |
| `fix` | the commit that fixed it |
| `range` | what the review sees: `<base>..fix~1`, `base` the merge base of the change that carried the defect with the default branch. A defect fixed only after that change merged names the change's own range, `<base>..<its head>`, instead |
| `class` | the defect class, in the words `SKILL.md` or `REVIEW.md` uses - "a weakened bar", "authorisation", a blocking class of the project |
| `rule` | the rule or the check that should have caught it - a dimension of `SKILL.md`, a line of `REVIEW.md`, a gate that failed to |
| `severity` | the severity a correct review gives it: blocking, should fix, nit |
| `where` | `file:line` of the defect at the end of the range |

A **control** is a merged pull request nothing was later fixed in, nor reverted:
`id`, `range`, and nothing to find. A control a review blocks is either a false
positive or an uncaught defect; if the defect is real and confirmed, it becomes a
case.

## Replay

1. A clean worktree at the end of the range - `fix~1`, the last tree that still
   had the defect, whenever the fix landed in the change that carried it.
2. A **fresh reviewer**: a new session that has not seen the case, the fix, the
   author's notes or this table. It gets the range and the skill, as any review
   does, and the `REVIEW.md` of the default branch at that point.
3. The tier the change would have had - `land --tier` on the original pull
   request, or the rules in `SKILL.md` applied to the range.
4. Run the review as written, to its verdict and its report.
5. **A hit** is a finding at the case's `where` - same file, the defect described -
   of the case's class, at its severity or higher. The right file for the wrong
   reason is a miss.
6. The controls, the same way, in the same run: a version that catches more only
   because it blocks everything is not better.

Replay each case more than once when the numbers will decide something: the same
review twice does not report the same findings.

## Metrics

- **Recall** - hits over cases, per class and per tier.
- **False positives** - findings on controls, by severity.
- **Wrong blockings** - blocking findings that are false, on cases or on controls.
  This is the one that costs a round, and a human's patience with the next one.
- **Rounds** to a safe verdict, where the replay ran the fix loop.
- **Duration and tokens**, when the runtime reports them.

Compare two versions on the same cases and controls, never on different ones, and
report every metric - a recall gained with wrong blockings doubled is not a gain.
