# Init Detection Rules

The rules `/init` applies are "Detection rules" in `commands/init.md`. This page
documents the snapshot script that shares their signals.

## Project Capability Snapshot

The script `scripts/project-capability-snapshot.mjs` generates a snapshot of the project that the `lead` agent uses before resolving skills.

### Usage

```bash
node scripts/project-capability-snapshot.mjs --dir /path/to/repo
```

Options:
- `--dir <path>` — Repository root to analyze (default: cwd)
- `--output <path>` — Write JSON to file instead of stdout

### Output

JSON with `stacks_detected`, `domains_detected`, `surfaces_detected`, each with `id`, `confidence`, and `evidence`, plus the `verification` block.

```json
{
  "schema_version": 1,
  "repo_root": "/abs/path",
  "stacks_detected": [{ "id": "node", "confidence": "high", "evidence": ["package.json"] }],
  "domains_detected": [{ "id": "orchestration", "confidence": "high", "evidence": ["agents/*.md"] }],
  "surfaces_detected": [{ "id": "harness", "confidence": "high", "evidence": ["AGENTS.md"] }],
  "verification": {
    "state": "detected",
    "mode": "norma",
    "blocked": false,
    "authority": "base",
    "trusted": true,
    "reason": null
  },
  "unknowns": [],
  "generated_by": "lead prefilter",
  "generated_at": "ISO-8601"
}
```

`verification` reports the base mode and whether its authority is the base
commit. A policy or runner that only exists in the working tree is presence, not
authority: a runner without the committed `{"version":1,"runner":"norma"}`
opt-in reports `mode: "manual"` with `authority: "unverified"`. A repository
whose base cannot be read reports `state: "unknown"` with a reason, never a
guess. Reading the snapshot runs no command of the analysed project; it only
reads Git plumbing for the base.

### Module API

The script is also importable as an ES module:

```js
import { generateSnapshot, detectStacks, detectDomains, detectSurfaces } from "./scripts/project-capability-snapshot.mjs";
const snapshot = generateSnapshot("/path/to/repo");
```

### Integration with Skill Resolution

The snapshot is used as input for the prefilter in the Skill Resolution Upgrade (Phase C) to filter skills by compatible stack and domain. The `lead` consults the snapshot before delegating work to select 0-3 relevant skills per handoff.

### Detection rules

**Stacks** — the signal files of "Stack Detection" in `commands/init.md` (package.json → node, tsconfig.json → typescript, etc.)

**Domains** — directory/file patterns:
- `agents/*.md`, `docs/ai/harness/**`, `skills/**/SKILL.md` → orchestration (high)
- `docs/decisions/**`, `docs/adr/**` → documentation (high)
- `**/*.test.*`, `**/*.spec.*` → testing (high)
- `docs/ai/specs/**` → specification (high)
- `docs/ai/evolution/**` → evolution (high)
- `**/*security*`, `**/*auth*` → security (medium)
- `**/routes/**`, `**/api/**` → api-design (medium)
- `**/components/**`, `**/pages/**` → ui-ux (medium)

**Surfaces** — purpose detection:
- `AGENTS.md` + `docs/ai/harness/**` → harness (high)
- `skills/**/SKILL.md` → skills-catalog (high)
- `scripts/**` → automation (medium)
- `apps/` or `packages/` → monorepo (medium)

### Confidence model

- `high`: explicit signal file or multiple convergent signals
- `medium`: single indirect signal
- `low`: weak inference (not included in output by default)
- `unknown`: no evidence; recorded in `unknowns` array
