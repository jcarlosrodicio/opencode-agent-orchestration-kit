# OAK architecture rules

The public contracts in opencode/docs/ai/harness/, docs/sync-boundary.md,
docs/threat-model.md and compatibility.json take precedence over generic
architecture-guidelines examples. Follow the nearest existing Node helper
and its node:test suite. Keep one owner per rule.

- scripts/ owns the CLI, installation lifecycle and packaging. Root package.json
  is the only OAK version. scripts/harness/ is vendored contributor tooling,
  not a public dependency. Change its adapter, not its upstream gate.
- opencode/ is installed separately. Public Node helpers must not import
  maintainer tooling, require POSIX by default or assume a personal home.
  It targets OpenCode 2 only and ships no npm dependencies. Preserve least privilege,
  explicit approvals, private evidence boundaries and rollback.
- Keep process execution, storage and network access at existing boundaries.
  Exercise errors with synthetic fixtures. Do not add a framework, server,
  database layer or generic repository abstraction to this CLI and prompt kit.

Use npm run contract-check for contract, public boundary and supply-chain
checks, and the verification procedure in mandatory-steps.md for impact,
typechecks, runtime smokes and release validation.
