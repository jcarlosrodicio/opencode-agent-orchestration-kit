# OpenCode 2 runtime

OAK 2 runs on OpenCode 2 only. The supported and tested versions are in
[compatibility](compatibility.md#versions); this page explains how the kit
runs there, what differs from OpenCode 1, and how to move from OAK 1.7.

## Moving from OAK 1.7

OAK 1.7 runs on OpenCode 1 and on OpenCode 2, so upgrade OpenCode first.

1. Install OpenCode 2.6.0 or later and check the version in the shell you use
   for OAK: `opencode --version`. `oak` reads the first `opencode` on `PATH`; a
   shell alias or function of that name is not seen.
2. Install OAK 2 and look before you change anything:

   ```bash
   npm install --global opencode-agent-orchestration-kit@2
   oak upgrade --dry-run
   ```

   The plan removes what OpenCode 1 needed: `tui.json`,
   `plugins/token-tree-usage.tsx`, `runtime/v1/`, `tools/open_design.ts`,
   `tools/plugin-sdk.*`, `package.json` and `package-lock.json`. If you changed
   a kit file, the dry run names it; `oak upgrade --keep FILE` keeps your
   version, as in [the installation guide](installation.md#keep-a-kit-file-you-changed).
3. Run `oak upgrade`, restart OpenCode and run `oak doctor`.

What `oak doctor` may ask for afterwards:

- **`cli.json` names `./plugins/token-tree-usage.tsx`.** OpenCode 2 copied the
  OAK 1 `tui.json` into its own `cli.json` the first time it started. OpenCode
  ignores the missing file, but remove the entry: the OAK 2 sidebar is
  `plugins/oak-tui/` and loads without it.
- **`node_modules` is left over.** OAK 2 installs no npm dependencies and does
  not delete `node_modules`, in case you added your own. Remove it if you did
  not.
- **A `package.json` you kept** becomes your own file, and so does its
  `package-lock.json`: `--keep` on either keeps both as they are, when either
  changed or the lock is gone, and a `package.json` kept on an earlier upgrade
  keeps its lock too. OAK does not create a lock you removed and does not run
  npm. When neither changed, the
  upgrade removes both; if you create them again, `oak rollback` refuses until
  you move yours aside.
- **An agent you kept** (`--keep agents/....md`) lacks the OAK 2 permission
  rules: `"*": deny` at the top of every role that judges, researches or
  coordinates, and no rule under `edit` that allows an absolute path, which the
  kit's agents get with a final `"/*": deny`.
  `oak doctor` and `oak check` name the rule; copy the kit's `permission` block
  into your file and add your own rules to it.

`oak rollback` returns to OAK 1.7 exactly as it was, your kept files and their
ownership included: the state format did not change. OAK does not touch
OpenCode's session database, so sessions are not migrated, moved or deleted by
an upgrade or a rollback.

To stay on OpenCode 1, keep OAK 1.7:
`npm install --global opencode-agent-orchestration-kit@1`. It receives fixes
for confirmed high and critical vulnerabilities for six months from the
publication of OAK 2.0.0, and nothing else.

## What runs where

- Config, agents, commands and skills keep the shape they had for OpenCode 1
  (`permission` blocks, `opencode.json`). OpenCode 2 translates that shape in
  memory when it loads the config directory. The kit does not use OpenCode 2's
  own format (`agents`, `permissions` arrays, `plugins`), and an agent must not
  mix the two: one native field makes OpenCode 2 ignore the whole `permission`
  block, which `oak check` and `oak doctor` report.
- The shell export guard, the Open Design tools and the task-run session links
  run as OpenCode 2 core plugins.
- The mission toasts and the token sidebar run as the CLI plugin in
  `opencode/plugins/oak-tui/`. OpenCode registers it from the plugin folder;
  it needs no `tui.json` or `cli.json` entry.
- The session evidence collector reads the OpenCode 2 tables `session_v2` and
  `session_message`. It still reads the OpenCode 1 tables of a database that
  has them, as historical data: OpenCode 2 keeps them when it imports the
  OpenCode 1 sessions.

## Known differences

- OpenCode 2 does not send per-agent `temperature` to models yet.
- `compaction.prune` is ignored.
- `lsp`, `list` and `todowrite` are not OpenCode 2 tools.
- OpenCode 2 renames `task` to `subagent` and `bash` to `shell`. The
  permission blocks keep the configuration names, and `opencode/AGENTS.md`
  tells every agent that they are the same tools.
- The roles that judge, research or coordinate refuse every tool they do not
  name, so MCP tools, plugin tools, Code Mode and OpenCode's own session and
  automation tools stay off for them. `developer`, `designer`, `debugger`,
  `evaluator` and `evolver` refuse Code Mode (except `designer`) and the
  session and automation tools by name, and receive the tools of your MCP
  servers. [Security](security.md#what-the-agent-permissions-guarantee) says
  what this covers and what it does not, and how to give one MCP tool to one
  agent.
- Removing a worktree with `opencode_worktree_remove` follows the `edit`
  permission: on the absolute path of a worktree outside the checkout the
  session works in, which the kit refuses, and on a relative path for the
  others, which it does not
  ([security](security.md#what-the-agent-permissions-guarantee)). A shell
  command such as `git worktree remove` follows the shell rules instead.
- The `instructions` array is accepted but not applied.
- Commands with `subtask: true` run as background child sessions.
- The shell export guard checks calls to the `shell` tool. It does not hook the
  OpenCode 2 shell service, so a shell that does not come from the `shell`
  tool is not checked.
- One OpenCode 2 server can serve several projects, and its event stream
  covers all of them. Task-run session links skip a session once an event
  places it in another directory; a session whose events carried no location
  before that can still be linked, for example one created before the plugin
  subscribed. The CLI plugin shows mission toasts for every session its server
  reports.
- RTK's OpenCode plugin does not run on OpenCode 2, so RTK saves nothing there.
  The agents keep their RTK permission rules, which only allow what the same
  command allows without RTK ([with RTK](security.md#with-rtk)).

## Trying OpenCode 2 without touching your setup

- Isolate it: point `OPENCODE_CONFIG_DIR` and the XDG directories
  (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`) at
  temporary directories. `opencode api --standalone` answers before plugins
  activate, so query plugins through `opencode plugin list` or a running
  server.
- `oc-switch --check-catalog` is a non-interactive check: it resolves the
  OpenCode binary, reads the model catalog and prints `catalog models=<n>`.
  It exits `1` when the catalog is empty, and it never writes `state.json` or
  shell startup files.

## Layout rules

```
opencode/
  plugins/
    shell-export-guard.ts      entry: { id, setup }
    open-design.ts             entry: { id, setup }
    mission-runtime.ts         entry: { id, setup }
    oak-tui/                   CLI plugin package
      server.ts                { id: "oak.tui", setup() {} }, required so OpenCode 2 loads the tui entry
      tui.tsx                  token sidebar and mission toasts
  runtime/
    v2/                        OpenCode 2 adapters and their runtime-neutral helpers
      shell-export-guard.ts
      open-design.ts
      mission-runtime.ts
      mission-events.mjs, token-usage.mjs (with .d.mts and .test.mjs)
  scripts/
    shell-export-guard-core.mjs   shared shell export decision
    session-sources.mjs           session SQL, OpenCode 2 and historical OpenCode 1 tables
  tools/
    open-design-tools.mjs      Open Design tool definitions
typecheck/v2/                  type workspace, never shipped
scripts/opencode-v2-smoke.mjs  OpenCode runtime smoke
```

Rules:

- Unit-tested behavior lives in `.mjs` files with a sibling `.d.mts`. The
  `.ts` and `.tsx` files stay thin adapters.
- Support modules never sit at the top of `plugins/`: the doctor scans
  `plugins/*.{ts,tsx,js,mjs}` for a `setup` or `server` export, so a helper
  module there is reported as a broken plugin entry.
- The kit ships no npm dependencies. The core adapters import
  `@opencode/plugin` for types only. The CLI plugin `oak-tui/tui.tsx` imports
  `solid-js` and uses the `@opentui/solid` JSX runtime, which OpenCode provides
  to the plugins it loads.
- Types are checked in `typecheck/v2/` with `npm run typecheck`, against the
  versions pinned there. The same command reads every payload source with the
  TypeScript parser and fails on a load of anything else, on `require`, on
  `node:module`, on an `import()` whose name is not a string literal, and on
  JSX in a file that does not open with
  `/** @jsxImportSource @opentui/solid */` as its only `@jsx` pragma.

## Evidence

Recorded on 2026-12-23 on macOS (arm64) with Node.js 24.14.1, OpenCode
binaries installed from npm, a scripted provider on loopback, an isolated
`HOME` and XDG directories, and external network blocked:

| Check | 2.6.0 | 2.6.7 |
|---|---|---|
| Sidebar shows `Tokens`, `Lead 49k \| Total 62k` and `Subagents +12k \| 1` after a delegation, without `node_modules` | pass | pass |
| A mission toast appears when the session goes `idle` | pass | pass |
| The same after an upgrade from OAK 1.7.1 that left its `node_modules` and a `cli.json` naming the removed plugin | pass | pass |
| `scripts/first-session-smoke.mjs` (default and custom config directory) | pass | pass |
| `researcher`, `specifier`, `developer` and `designer` cannot remove a worktree outside the session's checkout, named by its real path, under `--auto`, and still write files | pass | pass |

The tools each agent receives were identical on both versions.

OpenCode 2 behavior that shaped the smoke:

- `opencode --version` prints `opencode v2.6.7`.
- `opencode api --standalone plugin.list` answers before plugins activate, so
  it returns an empty list. The smoke therefore starts a private
  `opencode serve` with `OPENCODE_PASSWORD` and queries it until the plugins
  settle.
- A local plugin that fails to import is listed without an `id`, with
  `state.status` set to `failed`.

Evidence collection itself is version-agnostic but its destination is not: with
`--iteration iteration-XXX` the collector writes to the private state
directory,
`${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/`
(workspace-scoped, `raw/` at `0700`/`0600` plus `public/execution-evidence.json`). `--output-dir`
redirects that root, and a destination inside a git working tree is refused
without `--allow-repo-output`. Only the sanitized public artifact is safe to
publish; the raw artifacts carry models, prompts and absolute paths and are not
committed.
