# Configuration

The kit is organized as an OpenCode config directory:

- `AGENTS.md`: global behavior rules.
- `opencode.json`: models, permissions, plugin registration, default agent.
- `agents/`: role prompts.
- `commands/`: slash commands.
- `docs/ai/harness/`: agent-readable contracts for agents, commands, evidence, and checks.
- `docs/ai/evolution/`: AHE benchmark and evolution records.
- `plugins/`: bundled OpenCode/TUI plugins.
- `references/`: checklists for people; agents work from the skills and do not read them.
- `skills/`: local skills, including `open-design`.
- `scripts/check-harness.mjs`: local harness validator.
- `tools/`: custom TypeScript tools.

The default permissions are conservative: reads are allowed, edits and bash ask by default, and external directories are denied. Agents that coordinate, review or research refuse every shell command outside a short list; see [what the agent permissions guarantee](security.md#what-the-agent-permissions-guarantee).

The default agent is `lead`, acting as a bounded router for free-form messages. For small, clear, low-risk work, lead delegates direct mode to `developer`; for technical uncertainty it delegates to `researcher`; for visual or interaction work it delegates to `designer`; and for planning gaps it delegates to `specifier`. Slash commands still route to their explicit agents, for example `/feature` and `/plan` to `lead`, `/scope` to `scoper`, and `/design` to `designer`.

Run `node scripts/check-harness.mjs` from an installed OpenCode config directory
to validate the core harness contracts. In this repository,
`npm run check:quick` runs the contract path against `opencode/`, while
`npm run check` also runs every bundled `node:test` suite. Use
`npm run check:release` for the complete release-readiness path.

The sidebar plugin in `plugins/oak-tui/` shows lead token usage and the total
across child sessions. OpenCode 2 loads it from the `plugins/` directory, so it
needs no registration and no npm install: OpenCode provides `solid-js` and
OpenTUI. OpenCode 2 copies an OAK 1.7 `tui.json` into `cli.json` the first time
it starts; an entry left there for `./plugins/token-tree-usage.tsx` points at a
file OAK 2.0.0 no longer ships, and `oak doctor` reports it.
