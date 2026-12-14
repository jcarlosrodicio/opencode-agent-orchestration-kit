---
name: harness-setup
description: Use to install or finish setting up the task harness in a repository - it detects the stack, interviews the human for every decision the installer cannot infer, and writes the gate config, the mandatory loop, the architecture adoption map, the review decisions and the index. Use it on a repository with no harness, and on one where docs/harness or REVIEW.md still contains TODO(harness) markers.
metadata:
  version: "1.2.0"
---

# harness-setup

`norma install` puts the mechanical half in place: the gate, the hook, the skills,
and templates full of `TODO(harness)` markers. Those markers are the half that
encodes decisions - your layers, your commands, your conventions - and no installer
can infer them. This procedure fills them by asking.

A harness left half-installed is worse than none: the loop points at documents that
say `TODO`, and every agent that reads them learns that the rules are decoration.

## Portability

This procedure references files **by path**, never by an agent-specific shortcut, so
it runs identically whichever agent executes it. If you are Claude Code it is also
invocable as `/harness-setup`; any other agent reads this file.

## The two rules

1. **Detect first, then ask.** Never ask what you can read. Come to the human with
   *proposals* - "your gates look like `pnpm lint && pnpm typecheck`, right?" - not
   with a blank form. An interview that makes them type what is already in
   `package.json` will be abandoned halfway.
2. **Never invent a decision.** If they do not answer something, write the question
   into the document as an explicit open question, marked as unanswered. A guessed
   convention that everybody then follows is worse than an admitted gap.

## 0. Locate the harness

```
norma doctor
```

- Command not found: the harness repository is not installed on this machine. Ask
  the human for its location, then tell them the two commands (clone it, and
  `ln -s <repo>/bin/norma ~/.local/bin/norma`). Do not clone anything yourself
  without being asked.
- It reports no harness in this repository: run `norma install --dry-run`, show
  the human what it would do, and run `norma install` once they agree.
- It reports TODOs or missing pieces: that list is your worklist.
- It reports no `REVIEW.md` - a harness installed before the file existed, since
  `upgrade` never writes a file the project owns: copy
  `$(norma home)/templates/REVIEW.md` to the repository root, and round 6 fills it.
  Only on that report: when it says `REVIEW.md` is not a regular file, or that a
  `review.md` in another case is there, copy nothing - ask the human, because
  writing there would follow a link or land on their file.

## 1. Read the repository before asking anything

Build a findings sheet. Look for:

- **Build and test commands** - the package manifest's scripts, the CI workflow (it
  is the most honest statement of what must pass), the README's contributing notes.
- **What already enforces the architecture** - a dependency linter, a boundary
  check, an architecture test suite, a lint config with import rules. This is the
  single most important thing to find: it goes into `harness_gates`, and it means
  you must **not** add a second mechanism that competes with it.
- **The layer layout** - the directory structure, and any document that describes
  it. Prefer the document.
- **Branch and roadmap conventions** - `git branch -a` for the naming pattern in
  use, plus any roadmap or phase documents.
- **Where decisions live** - an ADR directory, a decision log, a spec registry.
- **The default branch name**, so the hook's refusal matches reality.

Report the sheet to the human in a few lines before the first question. It shows
them what you already know and what you are about to ask about.

## 2. Interview, in rounds

Ask in **six rounds**, in this order. Each round is a handful of questions with
your proposed answer attached. **STOP after each round and wait**: a wrong answer in
round 1 is copied into every document you write later.

Keep every question concrete. "What are your layers?" gets a vague answer; "I see
`packages/domain`, `packages/application`, `packages/adapters` - does application
depend only on domain and ports?" gets a decision.

### Round 1 - the gate (`scripts/harness/config.sh`)

1. The static gates, in order, and which of them are fast enough to run on every
   verification.
2. Whether the architecture check you found in step 1 belongs in the gates. If the
   repository has one and it only runs in CI, say so plainly: with the
   "only the tests involved" rule, CI becomes the *only* place it ever runs.
3. The command that runs **one** named test target, and the one that runs
   everything.
4. The top-level directories that count as code, for `HARNESS_CODE_PATHS`.
5. Only if the owner asks for it: `HARNESS_REUSE_INERT_PATHS`, the paths whose
   change lets `verify --reuse` keep the last verification - the gates run, the
   tests do not. Empty is the default and leaves reuse off. Declare only outputs
   nothing reads - reports, run summaries, archived change folders - never a file
   a test opens. Check the list once before writing it: in a scratch worktree,
   alter or delete those paths and run `verify --full`; the result must not
   change. It counts once it is on the default branch.

### Round 2 - the loop (`docs/harness/mandatory-steps.md`)

1. The default branch name, and the branch naming convention.
2. Where the roadmap lives, and whether work is organised in phases.
3. Where tests live per layer, and which runner or flag each needs.
4. Which areas are sensitive enough to also require `code-auditing`:
   authentication, credentials, payments, personal data.
5. Which documents own which topic, and where a new decision is registered.
6. Whether CI runs the full suite on the pull request. That is the backstop for
   `git commit --no-verify`, the one hole the hook cannot close - if CI does not do
   it, say so, because then the hole is real.
7. Who lands a pull request once its CI is green - the `Landing:` line in step 9.
   Propose `owner`: it changes nothing for a project that never thinks about it.
   `agent` is the owner handing the merge to whichever agent opened the pull
   request, through `scripts/harness/land`; say what that commits the agent to, as
   the template does. **`agent` comes only from the owner's explicit word to this
   question.** No answer, a vague one, or a run with nobody to ask leaves
   `Landing: owner` exactly as the template ships it - never write `agent` on your
   own reading of the project.

   Only after an explicit `agent`, ask a **separate** question: whether to add
   `Bash(scripts/harness/land:*)` to the `allow` list in `.claude/settings.json`,
   showing the exact JSON you would write. Claude Code's auto mode otherwise
   refuses the merge as unreviewed, so the decision would be written down and never
   carried out; but the rule lets any agent in the repository run `land` on any
   pull request, which is a wider grant than the `Landing:` answer, and the owner
   says yes to it on its own or not at all.

   Under `agent`, some pull requests stay the owner's: the harness's own paths
   always, and whichever paths the owner names here. Ask which parts of this
   project an agent should never land on its own - migrations, payments,
   authentication, infrastructure, CI configured outside `.github/workflows/`,
   the settings of an agent the harness does not name - and write them, in
   GitHub's path syntax, into `HARNESS_LAND_OWNER_PATHS` in `config.sh`. None is a valid answer; the harness's
   paths and the floor guard still apply. Tell the owner, too, that they can take
   any one pull request back by commenting on it with a first line that starts
   `Owner review`: `land` then refuses it to an agent whatever the verdict, and
   only `land --owner` lands it.
8. For `land`, whichever the answer: if the CI workflow has a `paths-ignore`, the
   same paths go into `HARNESS_LAND_NO_CI` in `config.sh` - in GitHub's syntax, as
   the workflow writes them - or a pull request touching only those waits for
   checks that never come. Ask whether `land` should require a passing review
   verdict on the head it merges - `HARNESS_LAND_REVIEW=required`: every pull
   request then needs `land --review` posted on its last commit, by the agent's
   review or by the owner who read it. Propose it with `Landing: agent`, where it
   is the one record a review happened before an unattended merge. `land` reads
   these settings from `config.sh` on the
   default branch, so they apply from the first pull request after this setup is
   merged, not to the one that writes them. The merge method, if the repository does not merge
   commits (`HARNESS_LAND_METHOD`). And if CI runs on one shared or slow runner,
   recommend a `concurrency` group in the workflow that cancels a pull request's
   superseded runs; on the default branch, let the run in progress finish. With
   several agents pushing, superseded runs are what the queue is made of.

### Round 3 - how the project is exercised for real (`docs/harness/mandatory-steps.md`, Step 5)

`.agents/skills/runtime-verification/SKILL.md` is the procedure, and it arrives
with every upgrade. What it cannot know is the commands, and it looks for them
here first - a Step 5 left on its `TODO(harness)` marker means every run has to
rediscover them. Ask until you can write it down:

1. The command that boots this project the way a person uses it, and anything it
   needs first - a container, a seed, a build.
2. Where it surfaces: a URL and a screen, an endpoint, the packed CLI, a
   simulator and which device.
3. The account, fixture or sample payload to exercise it with.
   Never a real credential - name where the human keeps it instead.
4. How the effect is observed: the log to read, the row to look at, the response
   to inspect. The layer you can see is not evidence on its own.
5. How the failure path is reached deliberately. That is half the step, and it is
   the half nobody documents.
6. Whether this project migrates a data store, and if so the commands to bring
   the real engine up, apply a migration twice, and apply it to a store that
   already has data. If it does not migrate anything, record that too, so nobody
   goes looking for it.
7. When the step does not apply at all - a library with no runtime surface of its
   own - and why.

### Round 4 - the architecture criteria (`docs/harness/architecture-rules.md`)

1. Which reference applies - `references/backend.md`, `references/frontend.md`, or
   both on different directories.
2. The precedence order: name this repository's own architecture documents, because
   they win over the shared reference.
3. Which sections the project **adopts**, and specifically which rules its own
   documents do not state yet. Those are the ones worth writing down.
4. Which sections are **not applicable, and why**. This is the half that stops a
   shared guideline from fighting the project, and the reason matters as much as the
   decision - without it, the next reader re-adopts what you dropped.
5. Anything the reference asks for that this project deliberately does the other
   way. Record it as a deliberate exception, not as debt.

### Round 5 - the index and the extras

1. If `AGENTS.md` does not exist or does not mention the harness, propose the
   section; if it already documents the harness, leave it alone and say so.
2. Confirm `CLAUDE.md` is a symlink to `AGENTS.md`. Without it, Claude Code loads
   nothing and the whole harness is dead letter.
3. Whether the linter or formatter excludes `.agents/**`. Vendored skills carry
   third-party files, and a linter will report them as the project's own.
4. Optional per-agent extras the human may want: an indexed search server, a
   token-cutting proxy, a code graph, MCP servers. Ask, do not install.

### Round 6 - what the review decides here (`REVIEW.md`)

`.agents/skills/adversarial-review/SKILL.md` is the method, and it arrives with
every upgrade. `REVIEW.md` holds only what this project decided - never how to
review. Propose from what you found in step 1, and ask:

1. The failure classes that block here, beyond the ones the skill blocks
   everywhere - a migration that cannot run twice, a field clients read dropped,
   money as a float. Keep the "lowered guarantee" line the template ships with:
   it is what catches a change that weakens the suite it is verified by.
2. What a machine already checks - the gates from round 1, the CI - named one line
   each, so the review does not repeat their findings.
3. The noise: what looks wrong here and is not, each with its reason.
4. The generated or ignored paths the review should skip.
5. What the owner wants every review report to say.
6. The review tiers, which live in `config.sh`, not in `REVIEW.md`: whether to
   turn on `HARNESS_REVIEW_TIERS`, and which paths are reviewed deep
   (`HARNESS_REVIEW_DEEP_PATHS`) - propose the sensitive areas of round 2, and the
   files the suite is made of: the runner's configuration, the scripts
   `config.sh` calls - and which only ever quick (`HARNESS_REVIEW_QUICK_PATHS`).
   `land` reads them from the default branch, like the settings of round 2.

## 3. Write

Now write the answers into the files, replacing every `TODO(harness)` you touched:

- `scripts/harness/config.sh` - the contract is `HARNESS_CODE_PATHS`,
  `harness_gates`, `harness_test_selected`, `harness_test_all`. Use `run` for every
  command. Keep the comment block at the top.
- `docs/harness/mandatory-steps.md` - stack-specific, in the project's language and
  with its real commands. Never leave a generic step that names no command. The
  `Landing:` line holds the owner's answer, `owner` or `agent`, nothing else.
- `.claude/settings.json` - only the `land` permission, and only if the owner said
  yes to that separate question in round 2. Not on the `Landing:` answer alone. The
  CI workflow is the owner's to change; propose the `concurrency` block, do not
  write it.
- `docs/harness/architecture-rules.md` - the adoption map, including the
  not-applicable section with reasons.
- `openspec/config.yaml` - the `context` block, if the project uses OpenSpec.
- `REVIEW.md` - the decisions of round 6, pointing at the `config.sh` lists
  rather than repeating them. The tier settings go into `config.sh`.
- `AGENTS.md` - only if round 5 said so.

Anything unanswered stays in the file as a marked open question. Do not quietly
drop it, and do not answer it yourself.

## 4. Verify, then report

Prove the harness works rather than asserting it:

```
norma doctor
scripts/harness/verify --full
```

`doctor` must be clean, and the gate must actually run the project's real gates and
its suite, and record a stamp. It is `--full` because the change is the harness
itself, which `--docs-only` refuses. If the gates or the suite fail, that is a
finding about the repository, not about the harness - report it, do not paper over
it by weakening the gates.

Then confirm the two refusals hold, because they are what makes the loop binding:

```
scripts/harness/verify              # must refuse: no test target
```

Report to the human:

- which files you wrote, and which questions they answered;
- what `doctor` says now;
- what remains open, and what will not work until they answer it;
- what you deliberately did not do - anything you were asked not to install, and
  any decision you left as an open question.

Finally: **stop**. Do not commit. Setting up the harness is a change like any other,
and the harness itself says the human reviews before delivery.
