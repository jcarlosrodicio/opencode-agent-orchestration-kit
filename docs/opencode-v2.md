# OpenCode 2 support

## Status

OpenCode 2 support is **experimental**. The supported range is
`>=2.0.18 <3.0.0`, recorded as `opencode_v2` in `compatibility.json`.
`2.0.18` is the minimum tested boundary and `2.4.1` is the pinned tested
boundary. Its CI runs in `.github/workflows/opencode-v2.yml` and is
non-blocking: do not mark it as a required status check while the status is
`experimental`.

OpenCode 1 (`>=1.14.41 <2.0.0`) remains the supported, release-blocking line.
One repository and one installed payload serve both lines.

## What works

- Config, agents, commands and skills keep their OpenCode 1 shape. OpenCode 2
  translates that shape in memory when it loads the config directory.
- The shell export guard, the Open Design tools and the task-run session
  links run as OpenCode 2 core plugins.
- The mission toasts and the token sidebar run as the OpenCode 2 CLI plugin
  in `opencode/plugins/oak-tui/`.
- The session evidence collector reads the OpenCode 2 tables `session_v2`
  and `session_message`.

## Known differences

- OpenCode 2 does not send per-agent `temperature` to models yet.
- `compaction.prune` is ignored.
- `lsp`, `list` and `todowrite` are not OpenCode 2 tools.
- MCP tools default to Code Mode, which the kit refuses to every agent except
  `designer` ([why](security.md#what-the-agent-permissions-guarantee)). OpenCode
  2.4.1 and later then offer them directly. On 2.0.18, set `codemode: false` on a
  server to give its tools to the agents. The roles that start from deny receive
  only the MCP tools you [allow them](security.md#give-one-mcp-tool-to-one-agent).
- The kit refuses OpenCode's own `opencode_*` and `automation_*` tools, so an
  agent cannot rename or move the session, create a worktree, list models or read
  MCP resources with them. Removing a worktree follows the `edit` permission.
- `tui.json` is replaced by the global `cli.json`.
- The `instructions` array is accepted but not applied.
- Commands with `subtask: true` run as background child sessions.
- OpenCode 2 renames `task` to `subagent` and `bash` to `shell`.
  `opencode/AGENTS.md` maps the names for every agent.
- The shell export guard checks calls to the `shell` tool, as it checks the
  `bash` tool on OpenCode 1. It does not hook the OpenCode 2 shell service, so
  a shell that does not come from the `shell` tool is not checked.
- One OpenCode 2 server can serve several projects, and its event stream
  covers all of them. Task-run session links skip a session once an event
  places it in another directory; a session whose events carried no location
  before that can still be linked, for example one created before the plugin
  subscribed. The CLI plugin shows mission toasts for every session its server
  reports.

## Switching between OpenCode 1 and 2

- Both lines use the `opencode` binary, the same config directory and the same
  database. The OpenCode 2 installer replaces OpenCode 1.
- Going from OpenCode 1 to OpenCode 2 and back works: on first start OpenCode 2
  imports the OpenCode 1 sessions and leaves the OpenCode 1 tables in place.
  OpenCode 1 cannot open a database that OpenCode 2 created from scratch; it
  fails with `Database is not empty and has no session table`.
- Run `oak doctor` after switching. On an OpenCode 2 release inside the
  supported range it reports `info` for `opencode-version` and
  `compatibility`, and `plugin-entries` checks that every OpenCode 2 plugin
  entry exposes `setup` or `server`.
- To try OpenCode 2 without touching your setup, isolate it: point
  `OPENCODE_CONFIG_DIR` and the XDG directories (`XDG_CONFIG_HOME`,
  `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`) at temporary
  directories. `opencode api --standalone` answers before plugins activate,
  so query plugins through `opencode plugin list` or a running server.
- `oc-switch --check-catalog` is a non-interactive check: it resolves the
  OpenCode binary, reads the model catalog and prints `catalog models=<n>`.
  It exits `1` when the catalog is empty, and it never writes `state.json` or
  shell startup files. Only the `default` smoke pinned to
  `opencode_v2.stable_tested` (currently `2.4.1`) runs it; older OpenCode 2
  releases do not list models through `opencode models`, so their default
  smoke stays catalog-free.

## Layout rules

Both runtimes scan the same `plugins/` folder. OpenCode 1 loads only
`plugins/*.{ts,js}` files; OpenCode 2 also loads plugin directories. Each
plugin entry file default-exports one object: OpenCode 1 calls `server`,
OpenCode 2 calls `setup`.

```
opencode/
  plugins/
    shell-export-guard.ts      entry: { id, server: v1, setup: v2 }
    open-design.ts             entry: { id, server: no-op (v1 uses tools/), setup: v2 }
    mission-runtime.ts         entry: { id, server: v1, setup: v2 }
    token-tree-usage.tsx       OpenCode 1 CLI plugin (loaded through tui.json); no-op setup
    oak-tui/                   OpenCode 2 CLI plugin package (OpenCode 1 ignores directories)
      server.ts                { id: "oak.tui", setup() {} }, required so OpenCode 2 loads the tui entry
      tui.tsx                  token sidebar and mission toasts
  runtime/
    v1/                        OpenCode 1 adapters only
      shell-export-guard.ts
      mission-runtime.ts
      token-tree-usage-core.mjs  session-tree usage cache behind the TUI sidebar
    v2/                        OpenCode 2 adapters and their runtime-neutral helpers
      shell-export-guard.ts
      open-design.ts
      mission-runtime.ts
      mission-events.mjs, token-usage.mjs (with .d.mts and .test.mjs)
  scripts/
    shell-export-guard-core.mjs   shared shell export decision
    session-sources.mjs           OpenCode 1 and 2 session SQL
  tools/
    open_design.ts             OpenCode 1 file-tool wrapper
    open-design-tools.mjs      shared Open Design tool definitions
typecheck/v2/                  OpenCode 2 type workspace, never shipped
scripts/opencode-v2-smoke.mjs  OpenCode 2 runtime smoke
```

Rules:

- OpenCode-1-only code lives in `opencode/runtime/v1/`, or carries the marker
  `oak:v1-only` on the line or at the top of the file.
- Unit-tested behavior lives in `.mjs` files with a sibling `.d.mts`. The
  `.ts` and `.tsx` files stay thin adapters.
- Support modules never sit at the top of `plugins/`: the OpenCode 2 doctor
  scans `plugins/*.{ts,tsx,js,mjs}` for a `setup` or `server` export, so a
  helper module there is reported as a broken plugin entry.
- The OpenCode 2 core adapters use `import type` only, so the harness ships no
  OpenCode 2 dependency. The CLI plugin `oak-tui/tui.tsx` imports `solid-js`
  and the `@opentui/solid` JSX runtime at runtime. They resolve from the
  shipped `opencode/package.json`, which pins the OpenCode 1 versions today,
  while `typecheck/v2/` checks the plugin against the OpenCode 2 versions.
- Types are checked in `typecheck/v2/` with `npm run typecheck:v2`.

## Retiring OpenCode 1 (checklist)

1. Delete `opencode/runtime/v1/` (with the token usage cache it hosts),
   `opencode/plugins/token-tree-usage.tsx`, `opencode/tui.json` and
   `opencode/tools/open_design.ts`.
2. Remove every line marked `oak:v1-only`, and every block between
   `oak:v1-only — start` and `oak:v1-only — end`: `rg -n "oak:v1-only"`. This
   drops the `server` keys from the plugin entries, the OpenCode 1 branch in
   `opencode/scripts/session-sources.mjs` and the OpenCode 1 line in the
   doctor.
3. Remove the `opencode` key from `compatibility.json` and rename
   `opencode_v2` to `opencode`. Fold the OpenCode 2 code of
   `scripts/check-compatibility.mjs` into its main path, and point the doctor
   in `scripts/manage-installation.mjs` (which reads `compatibility.opencode_v2`)
   and its test fixtures at the renamed key.
4. In `opencode/package.json`, drop `@opencode-ai/plugin` and move
   `@opentui/core` and `@opentui/solid` to the pins in `typecheck/v2`: the CLI
   plugin `oak-tui/tui.tsx` imports them at runtime. Update the `sdk` pins in
   `compatibility.json`, delete the root `typecheck` script and make
   `typecheck:v2` the only type check.
5. Remove the deleted files from the contract checks: the required files and
   the `tui.json` and `token-tree-usage` greps in `scripts/check.sh`,
   `REQUIRED_FILES` in `scripts/check-public-boundary.mjs`, and the shell
   export guard, Open Design and mission runtime surfaces in
   `opencode/scripts/check-harness.mjs`.
6. Retire or port the tests built on OpenCode 1: the OpenCode 1 fixtures in
   `opencode/scripts/collect-session-evidence.test.mjs`, the 1.x doctor cases,
   the check-harness tests of the removed surfaces, and the mission runtime
   tests that read `runtime/v1/mission-runtime.ts`.
7. Replace `scripts/opencode-compat-smoke.sh` with
   `scripts/opencode-v2-smoke.mjs`, merge `.github/workflows/opencode-v2.yml`
   into `check.yml` as blocking jobs, and move the workflow guards in
   `scripts/check-compatibility.mjs` with them.
8. Rewrite the prompts to `subagent` and `shell`, update the pinned tokens in
   `opencode/scripts/check-harness.mjs`, and delete the tool-name glossary in
   `opencode/AGENTS.md`.
9. Convert `opencode.json` and the agent frontmatter to native OpenCode 2 keys
   (`agents`, `permissions` arrays, `plugins`) only after OpenCode 1 is gone.
   Never mix OpenCode 1 and OpenCode 2 keys inside one agent file.

## Evidence

Results recorded on 2026-09-27 on macOS (arm64) with Node.js 24.14.1.

- `bash scripts/opencode-compat-smoke.sh default 1.18.4` and
  `bash scripts/opencode-compat-smoke.sh default 1.14.41`: ok. Every server
  plugin file imported with the Bun runtime embedded in the OpenCode binary,
  and the designer agent listed `open_design_health`. Negative controls
  failed as expected: a plugin with a broken import (`an OAK plugin failed to
  import`) and a plugin whose `server` hook throws (`an OAK or configured
  plugin failed to load`).
- `node scripts/opencode-v2-smoke.mjs core 2.0.18` and
  `node scripts/opencode-v2-smoke.mjs default 2.0.18`: ok, with
  `oak.mission-runtime`, `oak.open-design`, `oak.shell-export-guard` and
  `oak.tui` active. A plugin with a broken import failed the smoke.
- `node scripts/opencode-v2-smoke.mjs core latest`: ok (resolved 2.0.18).
- `bash scripts/opencode-compat-smoke.sh core 1.14.41` and `core 1.18.4`: ok.

Recorded again on 2026-11-28 with the pinned `2.4.1` boundary:
`node scripts/opencode-v2-smoke.mjs default 2.4.1` passed. That pinned default
smoke also runs `oc-switch --check-catalog` against the same binary and
requires a non-empty catalog; the step reported `catalog models=12`. Only this
`opencode_v2.stable_tested` default smoke runs the catalog step and declares
the local `oak-catalog` provider (no credentials), so the check does not depend
on a model registry login and older OpenCode 2 default smokes stay unchanged.

Manual sessions ran in an isolated config installed with `oak install`, with
an OpenAI-compatible provider model, on OpenCode 2.0.18 and OpenCode 1.18.4:

| Check | OpenCode 2.0.18 | OpenCode 1.18.4 |
|---|---|---|
| Sidebar shows `Tokens` and `Lead … \| Total …`, and `Subagents +… \| 1` after a delegation | pass | partial: `Tokens` renders but the values stay 0 in a scripted terminal; release 1.0.45 behaves the same |
| A mission toast appears when a session starts (`running`) and finishes (`idle`) | pass | pass |
| `lead` delegates `export -p` to `developer`, and the guard blocks it with `[shell-export-guard:shell-export-environment-enumeration]` | pass (`shell`) | pass (`bash`) |
| `designer` calls `open_design_health` without `OPEN_DESIGN_URL` and gets `OPEN_DESIGN_URL is not set` | pass (through Code Mode) | pass |
| `lead` cannot create a file: it has no edit tool and its shell redirection is denied | pass | pass |
| An open task run records `agent_session` events for the root and child sessions | pass | pass |
| `collect-session-evidence.mjs --run` rebuilds the execution trees from the database | pass (`session_v2`) | covered by unit tests |

Evidence collection itself is version-agnostic but its destination is not: with
`--iteration iteration-XXX` the collector now writes to the private state
directory,
`${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<workspace-key>/iteration-XXX/`
(workspace-scoped, `raw/` at `0700`/`0600` plus `public/execution-evidence.json`). `--output-dir`
redirects that root, and a destination inside a git working tree is refused
without `--allow-repo-output`. Only the sanitized public artifact is safe to
publish; the raw artifacts carry models, prompts and absolute paths and are not
committed.

OpenCode 2 behavior that shaped the smoke:

- `opencode --version` prints `opencode v2.0.18`.
- `opencode api --standalone plugin.list` answers before plugins activate, so
  it returns an empty list. The smoke therefore starts a private
  `opencode serve` with `OPENCODE_PASSWORD` and queries it until the plugins
  settle.
- A local plugin that fails to import is listed without an `id`, with
  `state.status` set to `failed`.
