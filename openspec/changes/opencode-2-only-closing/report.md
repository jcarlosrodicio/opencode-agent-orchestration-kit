# Closing report - opencode-2-only (OAK 2.0.0)

What changed after [the first report](../opencode-2-only/report.md), whose
candidate was `20a2fa6`, and the evidence for the final one.

## Identity

- Base: `master` at `669a856` (OAK 1.7.1), merged in `cf471bd`.
- Candidate: `6ab12d3`, tree `c987418b0d73c3601d4fb4f24413540bd2971ebf`.
  Package `opencode-agent-orchestration-kit-2.0.0.tgz`: sha256
  `3659d305b527445d6c226bb52dfc47e5893f0f0beaa4368b5928524626fd8576`, 804,365
  bytes, 3,168,344 unpacked, 389 entries; two `npm pack` give the same bytes.
  This report and the run summary are committed after it and are not in the
  package.
- Runner: Norma 0.30.0, `verify --changed` selects FULL. Review tier: deep.

## Changes since `20a2fa6`

- 1.7.1 merged by meaning. Its permission checker rules and test cases are all
  here, with the `edit` rule of 2.0.0 on top. `researcher` and `specifier`
  keep `edit: {"*": ask, "/*": deny}`, stricter than the `edit: ask` of 1.7.1.
- OpenCode 2.6.7 replaces 2.6.4 as the stable tested version. The minimum stays
  at 2.6.0, and the type workspace stays on the minimum's API. A copy with the
  2.6.7 types also passes the typecheck.
- `parse5` 8.1.1 is an exact override in `typecheck/v2`: `npm audit` reported
  five high findings through `babel-preset-solid`, and reports none with it. The
  audit threshold is the same. The kit does not ship this workspace.
- `question` is gone from `lead`, `scoper` and `review_coordinator`: no prompt
  uses the tool.
- D7 is documented as what OpenCode does. No rule changed.

## Verification

macOS arm64, Node 24.14.1. The lab uses a scripted provider on loopback, an
isolated HOME and XDG folders, synthetic data and no external network. It runs
the extracted candidate tarball, not the working tree.

| Check | 2.6.0 | 2.6.7 |
|---|---|---|
| Clean install, default and custom configuration folder | pass | pass |
| Upgrade from 1.7.1 and from 1.7.0: dry run, upgrade, identical rollback, uninstall | pass | pass |
| Kept agent byte for byte, and its diagnosis | pass | pass |
| `package.json` and lock: original, one changed, no lock | pass | pass |
| Tools of the 15 agents with an MCP server and Open Design, refusals under `--auto`, positive controls, export guard (359 checks) | pass | pass |
| Worktree removal outside and inside the project, five agents, with and without `--auto` (50 checks) | pass | pass |
| One MCP tool given to one agent | pass | pass |
| Session evidence collected from a delegation | pass | pass |
| Sidebar and mission toasts in a terminal, clean and upgraded from 1.7.1 | pass | pass |

- Refused before any write, target not created: OpenCode 1.19.6, 2.5.1 and the
  other unsupported answers (50 checks).
- A session database created by 2.6.0 works after moving to 2.6.7.
- On the candidate commit: `first-session-smoke.mjs` on 2.6.0 and 2.6.7, and `opencode-v2-smoke.mjs` core
  2.6.0, core 2.6.7 and default 2.6.7: pass.
- `scripts/harness/verify --changed` on the candidate: pass, 1,596 + 36 + 11
  tests, 135 s. An earlier commit of this run, `9e425cc`, passed in 141 s.
- `npm run check:release` on the candidate: pass, 185 s; 0 vulnerabilities,
  294 signatures, and a package with the same sha256.

### Worktree removal, measured

The worktrees are registered with OpenCode and hold an uncommitted file.

| Worktree | `developer` | `researcher`, `specifier`, `designer` | `scoper` |
|---|---|---|---|
| Outside the checkout, by its real path | refused | refused | refused |
| Inside the project | removed without a question | asks; `--auto` removes it | refused; asks under `docs/ai/` |
| The session's own | removed without a question | asks; `--auto` removes it | refused |
| Outside, through a symbolic link in the project | removed without a question | asks; `--auto` removes it | refused |

The last two rows were run for the five agents with `--auto` on 2.6.0 and 2.6.7,
and for `developer` also without it. The `docs/ai/` exception was run on 2.6.7.

## Independent review

A fresh session, read-only, given the brief and the diff. Scope: the delta from
`20a2fa6` and how the merge was resolved.

- Round 1, on `9e425cc`: one blocking, one should-fix, one nit, all accepted. The
  documents promised that no agent could remove a worktree outside the project;
  the session's own worktree and one reached through a symbolic link can be. The
  should-fix is this report. The nit was a claim about the prompts.
- Round 2: the corrected boundary was still wrong for a session that starts in a
  subfolder, and `scoper` asks under `docs/ai/`. Both corrected: the boundary is
  the checkout.
- Round 3: `safe_to_commit`, nothing blocking, with this report left to write.

The reviewer used the model that wrote the change, as the owner asked, not a
different one as the review skill advises.

## Measurements

From Git and the npm packages, 1.7.1 (`669a856`) against `6ab12d3`. Production
is every script and source that is not a test.

| | 1.7.1 | 2.0.0 |
|---|---|---|
| Production | 72 files, 26,053 lines | 66, 24,889 |
| Tests | 50 files, 24,838 lines | 49, 24,231 |
| Packages in lockfiles: payload, types | 117, 354 | 0, 301 |
| npm overrides: payload, types | 8, 9 | 0, 4 |
| Jobs per pull request | 11 | 7 |
| npm package: packed, unpacked, entries | 829,335, 3,273,472, 402 | 804,365, 3,168,344, 389 |
| Full verify on this machine | 177-219 s (its run summary) | 135-141 s |

## For the owner

- Required checks: consider adding `opencode-compatibility (core, 2.6.0)`,
  `(core, 2.6.7)` and `(default, 2.6.7)` to the ruleset. The names carry the
  version, so they change when another version is promoted.
- The optional Open Design container still installs OpenCode 1
  (`opencode-ai` 1.14.31), as the agent Open Design runs inside it.
- To watch: `researcher` depends on OpenCode's `webfetch`.

## Not covered

- OpenCode versions other than 2.6.0 and 2.6.7, Linux, a real MCP server and
  real models.
- The remote CI matrix, which runs on the pull request.
