# Contributing

Thanks for considering a contribution.

This repository is a starter kit, so changes should stay small, portable, and safe for public reuse.

## Two things kept apart

- **The portable product:** `opencode/`, the lifecycle scripts, `docs/`, and the
  `oak` and `oc-switch` CLIs. It has to work on someone else's machine, so it
  never depends on this repository's development tooling.
- **The development harness:** the vendored copy of Norma 0.30.0 under
  `.agents/`, `.claude/`, `.githooks/`, `docs/harness/` and `scripts/harness/`,
  plus `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `impact.map` and `openspec/`. It
  decides how changes are verified, reviewed and landed here, and never reaches
  the published package.

A product change that only works because of the harness is not portable.

## Good contributions

- Fix unclear documentation.
- Improve install or uninstall safety.
- Add missing troubleshooting cases.
- Tighten agent or command prompts without changing public contracts unexpectedly.
- Improve Docker/Open Design setup while keeping secrets out of git.
- Add validation checks to `scripts/check.sh`.

## Before opening a PR

1. Keep the change focused.
2. Avoid committing credentials, auth files, sessions, logs, private product docs, or local paths.
3. Set up the hooks once per clone and start a run context for the task:

   ```bash
   git config core.hooksPath .githooks
   scripts/harness/run start <slug>
   ```

4. Verify the change the way the gate will:

   ```bash
   scripts/harness/verify --explain   # what --changed would select, and why
   scripts/harness/verify --changed   # static gates plus the tests this change needs
   ```

   `--full` is for cross-cutting changes and `--docs-only` for one that touches
   no code. The full procedure is
   in the checkout under `docs/harness/mandatory-steps.md`.

5. Run the repository checks when you need the complete suite rather than a
   selection:

   ```bash
   npm run check
   ```

   This runs the contract checker and all bundled `node:test` suites. Use
   `npm run check:quick` for a fast contract-only iteration and
   `npm run check:release` before preparing a release. Both work in a plain
   clone, with or without the harness.

6. If you changed Docker files, also run:

   ```bash
   docker compose -f docker/open-design/docker-compose.yml config
   ```

7. Update README or docs when behavior changes.

8. Close the run before delivery with `scripts/harness/run close <report-path>`
   and inspect the summary for anything private. Committing, tagging,
   publishing, deploying and merging are the owner's unless an approval says
   otherwise.

## What the checks need and cover

Using the kit needs no SQLite client. The complete suite does, because the
session-evidence tests create real databases:

```bash
sudo apt-get install -y sqlite3   # Ubuntu or Debian; macOS has it
```

| Command | What it does |
| --- | --- |
| `npm run check:quick` | The contract checks: configuration, frontmatter, agent permissions, commands and documents |
| `npm run check` | The same, and every bundled `node:test` suite |
| `npm run check:release` | Adds a frozen `npm ci --ignore-scripts` in `opencode/` and `typecheck/v2`, both typechecks, audits and signatures, the installation smoke, and the exact package smoke |
| `npm run check:version` | The version and its release note |
| `npm run first-session-smoke -- VERSION` | Installs the packed kit in an empty `HOME` and opens real OpenCode sessions against a scripted local provider. No account, no model |
| `node scripts/version.mjs --check-tag vX.Y.Z` | Compares a tag with the package version. It creates nothing |

None of them publishes. Publication follows
[the supply-chain runbook](docs/supply-chain.md) and needs its own approval.

The routing examples replay without a model with `oak replay`.
`opencode/scripts/summarize-routing-metrics.mjs` aggregates its reports. A live
replay exists behind an explicit flag; it spends model tokens, so no check runs
it.

## Structure of the repository

| Path | Contents |
| --- | --- |
| `opencode/` | What is installed: agents, commands, skills, plugins, tools, contracts and their scripts |
| `scripts/` | The `oak` and `oc-switch` commands, the lifecycle manager and the checks |
| `install.sh`, `upgrade.sh`, `doctor.sh`, `uninstall.sh`, `rollback.sh` | Wrappers for a checkout |
| `docs/` | Documentation for people |
| `docker/open-design/` | Optional Open Design service |
| `typecheck/v2/` | Types of OpenCode 2, for the typecheck only |
| `.agents/`, `.claude/`, `.githooks/`, `docs/harness/`, `scripts/harness/`, `openspec/`, `impact.map`, `REVIEW.md` | Development harness; not published |

[Configuration](docs/configuration.md) describes the contents of `opencode/`.

## Project conventions

- `open-design` is the only skill wrapper bundled locally.
- Impeccable is optional and user-installed.
- Free-form messages should use direct developer mode for small changes.
- Slash commands are explicit workflow contracts.
- AHE sidecars are optional and should not be inserted into normal feature flow.
- For the public product, verification has one authority, `oak verify`: do not add a second selector, a
  fixed coverage target or a verification cadence beside it.

## Pull request checklist

- [ ] The change is scoped and documented.
- [ ] `scripts/harness/verify --changed` passes on the final tree.
- [ ] `npm run check` passes, including all bundled `node:test` suites.
- [ ] No secrets, auth files, sessions, logs, or private paths are included.
- [ ] Public behavior changes are reflected in README/docs.
