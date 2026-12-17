# Change report - stabilization-1-7-0 (OAK 1.7.0)

## Identity

- Base: `master` at `45ec240` (OAK 1.6.0).
- Runner: Norma 0.30.0. `verify --changed` selects FULL because `check.sh` and
  `package.json` change. Review tier: deep.
- Scope: upgrades that keep edited files, one source for the permission checks,
  RTK, who can start another agent, README, quickstart and CLI messages. The
  release note is the public description.

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --changed` (FULL), once per commit | passed |
| `npm run check:release` | passed |
| `npm run first-session-smoke` on 1.14.41, 1.18.4, 1.19.6, 2.0.18, 2.4.1, 2.5.1, 2.6.0, 2.6.1 | passed; default and custom configuration directory, external network blocked |

OpenCode 1.14.41 ran from a locally re-signed copy: macOS refuses the signature
of the published binary.

## Checker simplification

A text check was removed only when breaking what it named made a behaviour test
fail. Four mutations survived and got an assertion.

| Removed | Replaced by |
|---|---|
| A second table of permissions, four readers of the frontmatter and the Git tables of `developer` | `roleViolations` on the resolved permissions |
| Words about RTK, `webfetch` and `edit` in the agents | `roleViolations` and the RTK forms test |
| Words in the source of the preparer, shell policy, mission, Open Design, collector and storage modules | The tests of each module |
| 14 of 24 patterns across agents | The other 10 and the resolved permissions |
| About 25 `grep` lines of `check.sh` | The checker and its tests |

Kept because no test covers them: the wiring of the `.ts` plugins, the private
endpoint check, the `randomUUID` check and eight lines of `check.sh`.

| | 1.6.0 | 1.7.0 |
|---|---|---|
| `check-harness.mjs` | 3,979 lines | 3,303 |
| `check-harness.test.mjs` | 3,042 lines, 210 tests, 56.4 s | 2,879 lines, 197 tests, 53.1 s |
| `runtime-permission-policy.mjs` | 72 lines | 178 |
| `runtime-permission-policy.test.mjs` | 90 lines, 6 tests | 137 lines, 49 tests |
| `check.sh` | 328 lines | 292 |

## Runtime verification

A scripted local provider, synthetic data and isolated homes; no model was
called. The smoke stops if another provider is available.

- From the 1.6.0 package on npm to the packed 1.7.0: clean upgrade and rollback
  to the same tree; with an edited agent, refused without `--keep`, byte for byte
  with it, its missing limits reported by `oak doctor` and `oak check`.
- `opencode-v2-smoke.mjs default` on 2.0.18, 2.4.1, 2.6.0 and 2.6.1, and
  `opencode-compat-smoke.sh default` on 1.18.4 and 1.19.6: passed.
- RTK 0.42.0 with its plugin, OpenCode 1.19.6 and `--auto`: the Git and GitHub
  commands `developer` must refuse are refused, and `reviewer` runs its tests.
- Delegation, Code Mode and OpenCode's session tools on 2.0.18, 2.4.1, 2.5.1,
  2.6.0 and 2.6.1: the list of tools sent to the model has none of them for
  `reviewer`, `developer` and `designer`, except Code Mode for `designer`, and
  calling them fails. With the rules before round 5, `reviewer` opened a session of
  `developer` on 2.6.0 and 2.6.1.
- RTK's plugin on OpenCode 2.0.18 and 2.6.1: the file is loaded and never
  called; on 1.19.6 it rewrites every command.
- The quickstart, from an empty HOME with the packed tarball.

## Independent review

Fresh sessions on a different model.

- Round 1: one blocking, two should-fix, two nits, all accepted. The rewrite had
  lost the ban on `rtk *` for the agents that ask, and the checker read "no rule"
  as ask when OpenCode allows. Testing that default with real binaries showed
  that agents without a `task` rule could start a writing agent, and that Code
  Mode could too.
- Round 2: no blocking, five should-fix, one nit. Four accepted: `evaluator` no
  longer runs `opencode run` without asking, and the edit, delegation and Code
  Mode checks cover any pattern. One dismissed: OpenCode 2 allows
  `external_directory` by default, so a missing rule is reported. The nit stands:
  the smoke covers `lead` and `developer`, the other roles are checked by rule.
- Round 3, on the fixes of round 2: no blocking finding, safe to commit. Three
  minor ones stay: the checker reports a rule that a later `"*": deny` cancels,
  tries five kinds of code file, and does not recognise `npx opencode`.
- Round 4, on the report of agents whose `permission` block OpenCode 2 ignores:
  no blocking finding, safe to commit. Two minor ones, both fixed: the action
  that `oak doctor` suggested did not fit this case, and a paragraph of the
  installation guide was out of place.

- Round 5: after round 4, reading the tools OpenCode really offers showed that the
  fix for Code Mode was incomplete and that the previous statement in this report
  was wrong. Without Code Mode, OpenCode offers its session and automation tools
  directly. Every agent now refuses them, the checker requires it and reads
  wildcards in tool names, and the smoke looks for them in the list of tools. The
  review found the agents safe and three should-fix in the checks, all accepted:
  the checker accepted the four tools of today instead of the two prefixes, did
  not read a rule under another name of the same permission (`write` or `patch` for
  `edit`, `shell` for `bash`, `subagent` for `task`; it now asks for the first), and
  the smoke looked for too few names. A second look at the fixes found them safe.

## Decisions

- `rtk lint` is refused: it runs ESLint, not the project's script.
- Code Mode is refused by role, and OpenCode's own tools by prefix, because the
  list grows between OpenCode versions.
- Adopting a configuration OAK did not install is out of scope; the upgrade
  explains how to compare and move.

## Not covered

- RTK versions other than 0.42.0.
- MCP servers with `codemode: false` were not run on 2.0.18; it is OpenCode's
  documented option. One real server was listed without it on 2.4.1 and later.
- `/evolve` was checked by rule, not end to end.
