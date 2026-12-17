# Review decisions

What this project decided about reviewing its changes. How to review is in
`.agents/skills/adversarial-review/SKILL.md`, not here; this file holds only what
that skill cannot know about this project.

## What blocks here

- **A lowered guarantee**: a test made easier, a checker silenced, a threshold
  moved, a gate or a suite made smaller. Keep this line.
- A credential, private URL or absolute local path in a new public surface that
  the boundary scan does not recognize (a new format or provider): the kit ships
  to other people's machines.
- A dependency the owner did not approve, even when pinned, or a lockfile
  regenerated outside the canonical install path.
- A widened agent permission: write, delegate or network for a reviewer, a
  speculative `scoper` write, or a limit
  removed from `opencode/scripts/runtime-permission-policy.mjs` without saying so
  in the agents' contracts.
- An Open Design change that loosens the LAN fail-closed rule, the auth gateway,
  the token handling or the URL policy (loopback, private ranges, redirects).
- An installation lifecycle change (`install.sh`, `uninstall.sh`, `upgrade.sh`,
  `doctor.sh`, `rollback.sh`, `scripts/manage-installation.mjs`) that can delete
  or overwrite a user file without the existing backup/refusal guard.
- A release note, version or workflow change that breaks the version, tag or
  compatibility contract (`scripts/version.mjs`, `compatibility.json`,
  `.github/workflows/`).

## Already checked by a machine - do not report it again

`harness_gates` runs `npm run contract-check`: required files and executable
bits, version and release-note consistency, compatibility pins, supply-chain
pins, threat-model shape, use-case manifests, public boundary, Open Design
compose, agent/command/skill frontmatter and the harness orchestration contract.
The selected run adds the use-case groups of `impact.map` and,
when TypeScript changed, `npm run typecheck` and/or `npm run typecheck:v2`.
The gate's floor guard reports skip/focus markers, suppressions, stubs, deleted
tests, net-removed assertions and a changed gate config. CI repeats the main
matrix as a backstop; do not re-derive what it or the local stamp already proved.

## Noise

- `docs/use-cases/**/before/**` is the stored starting fixture, not a second
  implementation: its tests are expected to differ from `expected/`.
- The `package.json` files under `docs/use-cases/` are fixture manifests, not the
  published package.
- `.agents/` and `.claude/` are vendored skills with their own wording and
  licenses; review them as third-party text unless the change edits OAK policy.
- `opencode/docs/ai/evolution/**/*.jsonl` are evidence corpora; a change there is
  data, and the replay suites are what check its shape.

## Generated or ignored paths

The review skips `node_modules/`, `typecheck/v2/node_modules/`, `.harness/`
(stamp and lock), `.oak/` (runtime evidence), `.worktrees/`, `dist/`, `build/`,
`.codegraph/`, `.tgrep/`, `.seo-cache/`, `docker/open-design/data*/`,
`docker/open-design/opencode-auth/`, `logs/`, `.DS_Store`, `*.backup`, and
`docs/ai/evolution/runs/*/raw/`, naming this file as the reason.

## Review tiers

Whether tiers are on, and which paths are reviewed deep or quick, is set in
`scripts/harness/config.sh`, not here.

## What the owner wants to see

Every report names the `verify` command it ran, the selected groups and why
(`--explain` output is enough), and any `FULL` reason. It states the runtime
evidence for a change with a surface, or why the change has none, and names the
risks that remain. A change to a path in `HARNESS_LAND_OWNER_PATHS` says so
explicitly, because the owner lands it. Reports never carry personal data,
credentials or absolute local paths.
