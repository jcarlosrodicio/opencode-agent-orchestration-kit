# Change report - limited-agent-tools-1-7-1 (OAK 1.7.1)

## Identity

- Base: `1438db4` (OAK 1.7.0). Branch `fix/limited-agent-tools-1.7.1`.
- Runner: Norma 0.30.0. `verify --changed` selects FULL because `package.json`
  changes. Review tier: deep.
- Scope: a security backport. The roles that judge, research or coordinate start
  their permissions from `"*": deny`; `oak check` and `oak doctor` report an
  agent of those roles without it. Nothing else of 2.0.0 is carried over: no
  checker, architecture or OpenCode 1 retirement change. The release note is the
  public description.

## Change

- `"*": deny` first in `lead`, `reviewer`, `review_api`, `review_quality`,
  `review_security`, `review_tests`, `review_coordinator`, `researcher`,
  `specifier` and `scoper`, then `doom_loop: ask`, OpenCode's own default for
  that question. Taken from the 2.0.0 candidate, without its `question: allow`
  and its `edit` change of `researcher` and `specifier`.
- The permission reader refuses the YAML forms it does not follow: an escaped
  or bare-wildcard key, a second top-level field, a lone carriage return. Taken
  from 2.0.0.
- `runtime-permission-policy.mjs`: `DEFAULT_DENY` and its check in
  `roleViolations`, which `oak check` and `oak doctor` already use. The message
  says that the file lacks the fix of OAK 1.7.1.
- Tests: a role without the rule, the agents as 1.7.0 had them (built from the
  current ones, so a shallow clone runs it), the YAML forms above, a rule that
  is not first or a later wildcard that reopens it, a tool the user allows by
  name, and `oak doctor` with an agent kept from 1.7.0 with `--keep`. The older
  cases that look for a rule behind the default deny start from the agent
  without it, as in 2.0.0.
- Version 1.7.1, release note, `docs/security.md` and `docs/opencode-v2.md`.

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --changed` (FULL), once per commit | passed; 1,595 + 11 tests on the final tree |
| `npm run check:release` | passed on `481c8b8` and on the final `4eea0ee` |
| `npm pack`, twice | identical tarball (below) |
| `first-session-smoke.mjs` on 1.19.6 and 2.6.4 | passed, on `481c8b8`; the later change does not touch the shell rules it compares |

The dependency audit of the typecheck workspace reports `semver`
(GHSA-rfgr-cjwv-66j6, moderate). It is the same as in 1.7.0, it is a development
dependency and the package does not contain it; this backport does not change it.

Package: `opencode-agent-orchestration-kit-1.7.1.tgz`, sha256
`67305df55e7a17405801ce5a937e5080c699fe7b8e4524d021b02d1d8f86eb37`, 829,335
bytes, 402 entries, from commit `4eea0ee` (tree `f14f330`). This report and the
run summary are outside the package.

## Runtime verification

A scripted local provider, a local test MCP server, synthetic data and isolated
homes with the network blocked; no model was called.

- The tools sent to the model for each restricted role, and for `developer`, on
  OpenCode 1.19.6, 2.6.0 and 2.6.4, with the agents of 1.7.0 and of 1.7.1: with
  1.7.0 every restricted role receives the test server's tools and the Open
  Design tools; with 1.7.1 none does, and `developer` is unchanged.
- The same roles keep the tools their work needs. They lose `todowrite` on
  OpenCode 1, except `lead` and `scoper`, and `question` on OpenCode 2 (checked
  again on the final agents for `lead`, `reviewer`, `review_coordinator` and
  `scoper`); no prompt of theirs uses them. `doom_loop` keeps OpenCode's `ask`:
  read from the 1.19.6 and 2.6.4 binaries, not triggered in a run.
- Giving one tool to `lead` by name: it works in the agent's own file on
  1.19.6 and 2.6.4, which `docs/security.md` documents.
- From the 1.7.0 package on npm to the packed 1.7.1, on 1.19.6 and 2.6.4: clean
  install healthy; upgrade of the twelve files with no change on `--dry-run`, and
  rollback to the same tree; with an edited `reviewer`, the upgrade stops,
  `--keep` keeps it byte for byte, and `oak doctor` and `oak check` say that it
  lacks the fix until `"*": deny` is added. Repeated on 2.6.4 with the package
  of `b99d026`; `4eea0ee` changes only a test and two lines of docs.
- Two OpenCode labs ran at the same time once, against the plan of one heavy
  task at a time: a run thought stopped was not. Their results were identical.

## Independent review

Fresh sessions in isolated worktrees, given the patch and the brief, not the
reasoning. The first, on Codex, stopped at its usage limit before any finding;
the owner chose Claude Opus 5.5 (high) for both rounds.

- Round 1: one blocking, six should-fix, six nits (two of them earlier gaps).
  Blocking: a test read 1.7.0 from Git history, which a shallow CI clone lacks;
  the agents of 1.7.0 are now built from the current ones. Accepted: the reader
  gaps (an escaped key, a second `permission` field, a bare `*`), the test gaps,
  `doom_loop`, a separate message for a reopening wildcard, and the wording of
  the docs. The detail of which configuration layer wins was removed from the
  docs before disclosure. Not taken: `codesearch`, which OpenCode 1.19.6 does
  not have.
- Round 2: no blocking, one should-fix (a test for an escaped top-level key,
  added; the mutation now fails), four nits and one earlier gap. Two nits were
  applied to the docs; the others are below. The reviewer ran
  `opencode --version` once, against a brief that said not to run OpenCode; it
  opened no session.
- Owner criterion applied after round 1: `question: allow` was not carried over
  from 2.0.0, because no prompt of these roles uses it and OpenCode 1 refuses it
  by default.

## Limitations

- OpenCode 1 releases other than 1.19.6, and OpenCode 2 releases other than
  2.6.0 and 2.6.4, were not run.
- `"*": deny` refuses a tool whose permission has no rule; a tool OpenCode files
  under a permission the role has follows that permission.
- `oak doctor` reads the agent files, not rules added by a project's
  `opencode.json` or `OPENCODE_CONFIG_CONTENT`.
- The permission reader refuses some valid but unusual YAML outside the
  `permission` block (a sequence at column 0, a key that starts with a digit or
  `$`, `...`): `oak doctor` and `oak check` then report the agent, on the safe
  side, with a message about the permission block.
- An agent file saved with a UTF-8 byte order mark is read as having no
  frontmatter, so `oak doctor` says that it lacks the fix. Earlier than this
  change; not measured how OpenCode reads such a file.
- `todowrite` is an experimental, opt-in tool on OpenCode 2.6.4; with it on, the
  restricted roles other than `lead` and `scoper` do not receive it either.
