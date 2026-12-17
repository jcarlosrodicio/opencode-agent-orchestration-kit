# Change report - agent-permissions-and-workflows (OAK 1.6.0)

## Identity

- Base: `master` at `94532a0` (OAK 1.5.1).
- Runner: Norma 0.30.0. `verify --changed` selects FULL because `package.json`
  changes. Review tier: deep.
- Scope: each agent's effective shell permissions, the commands its prompts
  order, `/loop` completion, the review workspace, `oc-switch` and the mission
  observer. The release note is the public description of each fix.

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --changed` (FULL) | passed |
| `npm run check:release` | passed |
| `npm run first-session-smoke` on 1.18.4, 1.19.6, 2.0.18, 2.5.1 | passed; default and custom configuration directory |

The new tests for `/loop`, the review workspace, `oc-switch` and the mission
observer fail on the 1.5.1 code. The new permission check reports the 1.5.1
agents. `check-harness` resolves each agent's rules as OpenCode does and
replaces the fixed lists of permission texts it used to look for.

## Runtime verification

All of it used a scripted local provider, synthetic data and isolated homes, from
a project outside this repository; no model was called. Same result on
1.18.4, 1.19.6, 2.0.18 and 2.5.1 unless stated.

| Agent | 1.5.1 | 1.6.0 |
|---|---|---|
| `lead --auto` | writes through `git difftool`, `--output`, `>` and `find -delete`; refused `oak verify plan` and the preflight | the reverse |
| `reviewer --auto`, delegated | 1.19.6 and 2.5.1: creates files. 1.18.4 and 2.0.18: waits without ending | refuses writes; runs tests and `oak verify inspect` |
| `review_quality`, `review_security`, `review_api`, `review_tests` with `--auto`, delegated | same as `reviewer` | refuse writes; only `review_tests` runs tests |
| `developer`, delegated, without `--auto` | `oak verify plan` and `git rev-parse` rejected, or waits (1.18.4) | run |

- `/loop`: the sequence of its own prompt, run by a delegated `developer`,
  refuses to complete without the attestation and ends as `completed`.
- Leaving the project with `cd` before an allowed command is refused by
  `external_directory`.
- An exact extra command allowed through `OPENCODE_CONFIG_CONTENT` works with the
  default and a custom configuration directory, and does not allow a redirection.
- First request on 1.19.6, 1.5.1 to 1.6.0: lead +152 bytes, reviewer +277,
  developer unchanged.

## Independent review

Fresh sessions on a different model.

- Round 1: two blocking, four should-fix. `lead` kept two scripts that write
  evidence, now run by `evaluator`; the preflight let its caller choose where to
  write, and the option is gone. Two should-fix documented or fixed, one reverted
  (an unrelated note), one dismissed: `developer` keeps the test runners `/init`
  can record, and it may already edit files.
- Round 2: one blocking, four should-fix. `--base --output=<file>` reached Git as
  an option and overwrote the file; `--base` now has to be a ref. The `/evolve`
  documents and two claims about RTK and writes were corrected, and the checker
  only accepts a delegate that the prompt names. `cd *` stays in `lead`, with the
  evidence above.
- Round 3: no blocking finding, safe to commit. One should-fix and one nit, both
  in the documents: the kit commands also write Git objects, and the RTK note
  named only the reviewers. Both corrected after the round, with no code change.
  `run-summary.md` was first recorded with 14 files for this round; the right
  count, 11, was corrected by hand.

## Decisions

- `researcher` and `specifier` also refuse unlisted shell commands: they read
  web content, and `--auto` approves every `ask`. Their edits still ask.
- `debugger`, `evaluator`, `evolver`, `designer` and `scoper` keep `ask`: their
  work needs commands that cannot be listed in advance.
- The rules are not extended to every shell form that could write. The limits are
  in `docs/security.md`.

## Not covered

- Test, lint and typecheck commands run project code and accept options that
  write. This is documented, not prevented.
- Test runners other than Node's and npm's were checked by rule, not run.
- `/evolve` was checked by rule and by running its permission, not end to end.
- Customised kit files still block `oak upgrade`; the release note has the
  manual procedure.
- Child sessions waiting for an answer hang on OpenCode 1.18.4 and 2.0.18.
