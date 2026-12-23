# Change report - opencode-2-only (OAK 2.0.0)

> This report describes `20a2fa6` of 2026-12-19, before 1.7.1 was merged. The
> candidate that replaced it is in
> [the closing report](../opencode-2-only-closing/report.md), which also
> corrects D7: the kit refuses removing a worktree outside the session's
> checkout, not every worktree.

## Identity

- Base: `master` at `1438db4` (OAK 1.7.0, tree `9916b33`).
- Candidate: `20a2fa6`, tree `990f07b6465d8b9f3b44c42c7cf855b0cafa9b9b`.
  Package `opencode-agent-orchestration-kit-2.0.0.tgz`: sha256
  `fffd756b87d4c59366d72834d5cb59d7235b52f5660b945f7aba0efa94e27b2e`, 801,285
  bytes, 3,155,054 unpacked, 388 entries; `npm pack` and the package smoke give
  the same bytes. This report and the run summary are committed after it and
  are not in the package.
- Runner: Norma 0.30.0. `verify --changed` selects FULL because `package.json`
  and the gate config change. Review tier: deep.
- Scope: OpenCode 2 only, no npm dependencies in the installed kit, one
  typecheck, deny by default for the roles that judge, research or coordinate,
  and the refusal of an unsupported OpenCode before any change. The release
  note is the public description.

## Versions of OpenCode

| Version | Use |
|---|---|
| 2.6.0 | Minimum: the oldest release tested with this kit, and the plugin API the typecheck pins. 2.0.18 to 2.5.1 were tested only with 1.7.0. First session, core smoke, tool lists, worktree removal, TUI |
| 2.6.1 | Tool lists only |
| 2.6.3 | Not tested. There is no CLI 2.6.2 on npm |
| 2.6.4 | Recommended and stable tested: first session, default and core smokes, tool lists, worktree removal, TUI, lifecycle lab |

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --changed` (FULL), per commit | passed: 1,547 tests on `4be5798`, 1,568 on `b46a003`, 1,574 plus 36 import checks on `20a2fa6`; 164-173 s |
| `npm run check:release` | passed: `4be5798` in 247 s, `20a2fa6` in 201 s; audit 0, 294 signatures |
| `npm run first-session-smoke` on 2.6.0 and 2.6.4 | passed on `4be5798` and `20a2fa6` (24-26 s); default and custom configuration directory, external network blocked |
| `opencode-v2-smoke.mjs` core 2.6.0, default 2.6.4 | passed on `4be5798` and `20a2fa6`; default packs the commit and loads the extracted payload (11 models, 4 plugins) |
| Typecheck from `git archive` of `4be5798`, no `node_modules` | `npm --prefix typecheck/v2 ci` 7.9 s, lock unchanged, typecheck 2.2 s, audit 0, 294 signatures; a wrong prop type fails with TS2322 |

The floor guard names what OpenCode 1 took with it: the token-tree tests, 34
assertions about the 1.x line of `compatibility.json`, 6 and 1 about
`runtime/v1/mission-runtime.ts`, and 2 about the OpenCode 1 Open Design wrapper.
The gate config drops `typecheck:v2` and the token-tree tests; `typecheck-v2`
stays as an alias of `typecheck`, the name the 1.7 map uses.

## What the agents receive

Listed from the request OpenCode sends to a scripted provider, on 2.6.0, 2.6.1
and 2.6.4, with a synthetic MCP server that offers `lookup` and `mutate` and
the Open Design plugin installed.

- 1.7.0: `lead`, `reviewer`, `researcher`, `specifier`, `scoper` and the
  `review_*` agents received `open_design_*` and both MCP tools; `lead` ran
  `mutate`. The server was the lab's, not OAK's: OAK ships no MCP server. No
  rule granted the tools; OpenCode allows a tool that no rule names, so any
  server's tools reached every agent without `"*": deny`. That contradicted the
  read-only contract of `lead` and the reviewers.
- 2.0.0: none of them receives a tool its role does not list. `developer`
  still receives both (control). A user rule `agent.lead.permission.fk_lookup:
  allow` gives `lead` `lookup` and not `mutate`.
- `opencode_worktree_remove` follows `edit` on the worktree's absolute path.
  It removes any worktree OpenCode manages for the project, whoever created it,
  with `force` and uncommitted changes; OpenCode refuses one of another
  project. In 1.7.0 `developer` (`edit: allow`) removed one without a question,
  `designer` (through Code Mode), `researcher` and `specifier` after one, which
  `--auto` approves. With `"/*": deny` under `edit` all of them keep it, on
  2.6.0 and 2.6.4, and still write project files by relative and absolute path:
  OpenCode checks those on their relative path, and `external_directory: deny`
  already covers the rest.

## Lifecycle, on the packed tarball

From the 1.7.0 package on npm (integrity checked) to the packed 2.0.0, isolated
HOME, real OpenCode 2.6.4. Run first on the `4be5798` tarball and again, all
cases, on the candidate tarball `fffd756b`; the results below are the
candidate's unless marked.

- Plain upgrade: the dry run writes nothing; the upgrade removes the OpenCode 1
  files and the managed `package.json` and lock, keeps `node_modules` and
  `cli.json`; doctor names the `cli.json` entry and the residue; rollback gives
  the 1.7.0 tree back; upgrading again gives the same tree.
- Customised: `--keep package.json --keep agents/reviewer.md` keeps both byte
  for byte, `node_modules` (7,361 files) and an agent of the user's own; doctor
  asks for `"*": deny` in the kept agent; rollback gives the customised tree
  back; uninstall leaves the user's files.
- `package.json` and its lock (D8): a 1.7 user who changed only the lock is
  refused by a plain upgrade, tree unchanged; `--keep package-lock.json` keeps
  both byte for byte; rollback gives the customised tree back; uninstall leaves
  both. With `--keep package.json`, a lock the user rewrites after the upgrade
  survives rollback and the rest of the tree is the customised 1.7.0 one. (On
  `4be5798`, before D8, the lock was removed and a new one made rollback
  refuse.)
- Refused before any change, target not created: OpenCode 1 in both banner
  forms, 2.5.1, 3.0.0, unreadable output, a failing binary, no binary, and
  OpenCode 1 first on `PATH` with 2.6.4 behind it (`upgrade` and
  `install --force`). Rollback and uninstall need no OpenCode.
- Clean install and a custom `OPENCODE_CONFIG_DIR`: doctor passes.
- The sidebar shows the token totals on 2.6.0 and 2.6.4, clean and after an
  upgrade that left `node_modules` and the `cli.json` entry (on `4be5798`; no
  plugin changed after it, and the candidate's smokes load all four plugins).
- Worktree removal (D7), on the candidate payload with `--auto`: `developer`
  and `designer` on 2.6.0 and 2.6.4 get `Permission denied: edit` for
  `opencode_worktree_remove`, the worktree stays, and both still write a note
  by relative and by absolute path.

## Measurements

Lines and files from Git, `1438db4` against `20a2fa6`.

| | 1.7.0 | 2.0.0 |
|---|---|---|
| Production code | 78 files, 24,612 lines | 71, 23,711 |
| Tests | 55 files, 25,962 lines | 53, 25,058 |
| Documentation | 145 files, 21,946 lines | 146, 22,202 |
| Lockfiles | 2 files, 6,503 lines | 1, 4,233 |
| CI | 9 files, 339 lines | 8, 283 |
| Packages in lockfiles: payload, types | 117, 354 | 0, 301 |
| npm overrides: payload, types | 8, 9 | 0, 3 |
| npm package: packed, unpacked, entries | 825,289, 3,257,809, 401 | 801,285, 3,155,054, 388 |
| node:test tests | 1,578 | 1,574, plus 36 in the typecheck |
| Jobs per pull request | 11 | 7 |
| Full verify on this machine | 172-202 s (1.7.0 run summary) | 164-173 s |

## Independent review

Fresh sessions on a different model, read-only, on the commit.

- Round 1 on `4be5798`: three blocking, four should-fix, one nit, all accepted.
  The default smoke no longer loaded the packed artifact; the permission check
  probed one tool name and one Linux path, so three edits of `researcher`
  passed; the payload import check missed ordinary forms. Also: a two-line
  `--version` was read as its first line, optional and peer dependencies were
  not refused, the migration guide led to a rollback refusal, and the
  retired-path exemption was global.
- Round 2 on `b46a003`: three blocking, two should-fix, one nit. A later
  wildcard (`"**": allow`) with denies for the probe names passed the default
  deny check: probes were replaced by a rule on the names, the first rule must
  be `"*": deny` and a later wildcard needs three literal characters. A
  double-quoted key with an escape (`"\/opt/*"`) is decoded by YAML and not by
  the reader: such keys are refused. Comments between tokens and Unicode names
  hid imports from the payload check, and `import type from` is a value: a
  small pass now drops comments and masks strings before matching, which also
  removes the false positives in comments and strings. `bundleDependencies:
  true` is refused. The nit (blank lines around the one version line) stays:
  one non-empty line is the contract.
- Round 3 on `b46a003` with the round-2 patch: two blocking, two should-fix,
  one nit. The masking pass hid `require` inside a template expression and
  after a dot or a spread, and read `typeΩ` as the keyword `type`: rather than
  grow it, the hand-written scanner is gone and the pinned TypeScript parser
  reads the payload (below). An escaped top-level key (`"\u0072equest"`) hid the
  field that makes OpenCode 2 ignore the permission block: escaped keys are
  refused at every level. D8 paired the files after checking each alone, so a
  changed lock could not be kept by `--keep package.json`, a deleted lock could
  not be kept at all, and a `package.json` kept on an earlier upgrade lost its
  lock: the pair is now decided first, and earlier ownership counts. The D7
  documents said no agent removes a worktree; they now name
  `opencode_worktree_remove` and say that `git worktree remove` asks in the
  shell of `developer` and `designer`, which `--auto` approves.
- Round 4 on the round-3 patch: two blocking, four should-fix. `? request`, a
  tag or an anchor spelled the field that disables the permission block: the
  reader now refuses any top-level line that is not a plain key, and a key
  twice, instead of learning more YAML. The import check had left the local
  static gate: `impact.map` now selects `typecheck` for the payload sources.
  The AST walk skipped JSDoc types and the JSX runtime a pragma names, and
  `process.getBuiltinModule` can build a `require`: JSDoc is walked, a pragma
  counts as a load of its runtime (only `@opentui/solid`), JSX without one is
  refused, and `getBuiltinModule` is refused like `require`. Two sentences of
  the security documents were scoped to the roles they describe.
- Round 5 on the round-4 patch: two blocking, two should-fix. A lone carriage
  return ends a YAML line and hid a field: the reader refuses one. A new source
  under a payload folder mapped only to other suites (`opencode/skills/**`) did
  not select `typecheck`: the rules for payload sources add it, the folders of
  documents add it for `*.*s` and `*.*sx` files only, and an unmapped path is
  still the full suite. A pragma inside a string passed for
  JSX: only the comments that open the file name its runtime, and a pragma
  anywhere else can only add a load to refuse. `process["getBuiltinModule"]`
  is refused like the identifier.
- Round 6, a narrow confirmation of the round-5 fixes: one should-fix. A
  pragma in a line comment or a second pragma in another case still decided
  the JSX runtime. Rather than read pragmas, one form is accepted: a file with
  JSX opens with `/** @jsxImportSource @opentui/solid */` and holds no other
  `@jsx`. The other three fixes were confirmed, with no false positive on the
  15 agents (LF and CRLF) or the 71 payload sources.

Round 6 appears twice in the run events: once with a verdict word the
review skill does not define, and again after the fix with `unresolved=0` and
`safe_to_commit`, as the skill asks.

## Decisions

- OpenCode 1 session tables are still read, so evidence from sessions that
  OpenCode 2 imported keeps working.
- The agent reader accepts the frontmatter the kit writes: plain top-level
  keys, once each, and one rule per line. Other YAML spellings are refused as
  unreadable rather than interpreted.
- A tool the user allows by name, or by a prefix of three characters or more,
  is theirs; anything wider after `"*": deny` is reported.
- The payload import check reads every source with the TypeScript parser that
  `typecheck/v2` already pins, so it understands the language instead of
  imitating it: imports, re-exports, import types (JSDoc too), the JSX runtime
  and `import()` of a string literal are checked; `require`,
  `getBuiltinModule`, `node:module` and an `import()` of anything else are
  refused, since the payload uses none. It runs in `npm run
  typecheck` (the required `typecheck` job, `check:release`, and a local verify
  that selects it). `check:supply-chain` needs no dependency and keeps the part
  that needs no parser: no `opencode/package.json` and no lock. Before, the scan ran in every
  local verify through `contract-check`; `impact.map` now selects `typecheck` for
  every source under `opencode/`, so a scoped verify still runs it.
- D7 (owner): `developer` and `designer` keep their editing and refuse absolute
  paths under `edit`, so no agent removes an OpenCode worktree with
  `opencode_worktree_remove`. Every agent is checked for it. The shell is not:
  `git worktree remove` asks in `developer` and `designer`, as any command
  outside their list, and `--auto` approves it.
- D8 (owner): `package.json` and `package-lock.json` are one unit on upgrade:
  keeping one keeps the other if it exists, a change to either (a deleted lock
  included) lets either name be kept, a `package.json` kept on an earlier
  upgrade keeps its lock, unchanged ones are removed together, a missing lock
  is not created and npm is never run. A deleted lock with no `--keep` stops
  the upgrade, as any missing owned file does. A lock changed
  after keeping it is left as it is by rollback.
- Bun 1.5: OpenCode 2.6.0 and 2.6.4 run the plugins on Bun 1.4.4, in their own
  process, with no child process. To check when OpenCode moves to 1.5: plugins
  loaded from disk by a compiled binary, `solid-js` and OpenTUI resolved for
  them, and the Solid JSX of `plugins/oak-tui/`.

## Residual limits

- The import check reads source: a module name built at run time (a computed
  property, `eval`) is outside it, as documented; the code is reviewed.
- The agent reader accepts the kit's frontmatter form only; `oak doctor` does
  not read `opencode.json` agent entries or `OPENCODE_CONFIG_CONTENT`, so a
  rule given there is the user's.
- `git worktree remove` in the shell asks in `developer` and `designer`, and
  `--auto` approves it; deny by default does not cover a tool OpenCode files
  under a permission the role already has.
- A tool the user allows by name or by a prefix of three characters or more
  reaches a deny-by-default role.
- `oak rollback` says "action required" without naming the file when a file
  written after the upgrade blocks it.
- RTK saves nothing on OpenCode 2: its OpenCode plugin does not run there.
- The first-session smoke runs `lead` and `developer`; the other roles are
  checked by their rules and by the tool lists.

## Not covered

- OpenCode 2.6.3 and versions after 2.6.4.
- MCP tools of a real server; a synthetic one was used.
- The remote CI matrix runs on the pull request.
