#!/usr/bin/env bash
set -euo pipefail

root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$root"

kit_version="$(node -p "require('./package.json').version")"

required_files="
README.md
LICENSE
NOTICE.md
SECURITY.md
.gitignore
env.example
install.sh
uninstall.sh
upgrade.sh
doctor.sh
rollback.sh
package.json
compatibility.json
supply-chain.json
scripts/version.mjs
scripts/version.test.mjs
scripts/check-compatibility.mjs
scripts/check-compatibility.test.mjs
scripts/check-supply-chain.mjs
scripts/check-supply-chain.test.mjs
scripts/check-threat-model.mjs
scripts/check-threat-model.test.mjs
scripts/check-use-cases.mjs
scripts/check-use-cases.test.mjs
scripts/package-smoke.sh
scripts/package-smoke.mjs
scripts/first-session-smoke.mjs
scripts/package-smoke.test.mjs
scripts/benchmark-tool-paths.mjs
scripts/benchmark-tool-paths.test.mjs
scripts/opencode-compat-smoke.sh
scripts/opencode-v2-smoke.mjs
scripts/opencode-v2-smoke.test.mjs
.github/workflows/opencode-v2.yml
scripts/manage-installation.mjs
scripts/manage-installation.test.mjs
scripts/oak.mjs
scripts/oak.test.mjs
docs/releases/v${kit_version}.md
opencode/AGENTS.md
opencode/opencode.json
opencode/tui.json
opencode/.gitignore
opencode/package.json
opencode/package-lock.json
opencode/plugins/token-tree-usage.tsx
opencode/runtime/v1/token-tree-usage-core.mjs
opencode/runtime/v1/token-tree-usage-core.d.mts
opencode/scripts/token-tree-usage-core.test.mjs
opencode/scripts/token-tree-usage.test.mjs
opencode/plugins/oak-tui/server.ts
opencode/plugins/oak-tui/tui.tsx
opencode/runtime/v2/token-usage.mjs
opencode/runtime/v2/token-usage.d.mts
opencode/runtime/v2/token-usage.test.mjs
opencode/plugins/shell-export-guard.ts
opencode/runtime/v1/shell-export-guard.ts
opencode/runtime/v2/shell-export-guard.ts
opencode/scripts/shell-export-guard-core.mjs
opencode/scripts/shell-export-guard-core.d.mts
opencode/scripts/shell-export-guard-core.test.mjs
opencode/scripts/session-sources.mjs
opencode/scripts/session-sources.d.mts
opencode/scripts/session-evidence-storage.mjs
opencode/scripts/session-evidence-storage.d.mts
opencode/scripts/session-evidence-storage.test.mjs
typecheck/v2/package.json
typecheck/v2/package-lock.json
typecheck/v2/tsconfig.json
opencode/plugins/mission-runtime.ts
opencode/runtime/v1/mission-runtime.ts
opencode/runtime/v2/mission-runtime.ts
opencode/runtime/v2/mission-events.mjs
opencode/runtime/v2/mission-events.d.mts
opencode/runtime/v2/mission-events.test.mjs
opencode/plugins/mission-runtime.test.mjs
opencode/tools/open_design.ts
opencode/tools/plugin-sdk.mjs
opencode/tools/plugin-sdk.d.mts
opencode/tools/open-design-http.mjs
opencode/tools/open-design-tools.mjs
opencode/tools/open-design-tools.d.mts
opencode/tools/open-design-url-policy.mjs
opencode/tools/open-design-url-policy.d.mts
opencode/runtime/v2/open-design.ts
opencode/plugins/open-design.ts
scripts/open-design-tools.test.mjs
scripts/open-design-http.test.mjs
scripts/open-design-url-policy.test.mjs
scripts/open-design-auth-gateway.test.mjs
scripts/open-design-entrypoint.test.mjs
scripts/check-open-design-compose.mjs
scripts/check-open-design-compose.test.mjs
scripts/check-public-boundary.mjs
scripts/check-public-boundary.test.mjs
opencode/tools/open-design-http.d.mts
opencode/scripts/check-harness.mjs
opencode/scripts/mission-runtime-observer.mjs
opencode/scripts/mission-runtime-observer.d.mts
opencode/scripts/mission-runtime.test.mjs
opencode/scripts/mission-status.mjs
opencode/scripts/mission-status.test.mjs
opencode/scripts/runtime-permission-policy.mjs
opencode/scripts/runtime-permission-policy.test.mjs
opencode/scripts/shell-export-policy.mjs
opencode/scripts/shell-export-policy.d.mts
opencode/scripts/shell-export-policy.test.mjs
opencode/scripts/task-run.mjs
opencode/scripts/task-run.d.mts
opencode/scripts/task-run.test.mjs
opencode/scripts/entrypoint.mjs
opencode/scripts/deliver.mjs
opencode/scripts/deliver.d.mts
opencode/scripts/deliver.test.mjs
opencode/commands/loop.md
opencode/commands/loop-status.md
opencode/commands/plan.md
opencode/commands/test.md
opencode/commands/code-simplify.md
opencode/docs/ai/harness/README.md
opencode/docs/ai/harness/agents.md
opencode/skills/oak-contracts/SKILL.md
opencode/skills/oak-review-backend/SKILL.md
opencode/skills/oak-review-frontend/SKILL.md
opencode/docs/ai/harness/commands.md
opencode/docs/ai/harness/evidence.md
opencode/docs/ai/harness/checks.md
opencode/docs/ai/harness/orchestration-contracts.json
opencode/docs/ai/specs/mission-runtime.md
opencode/docs/ai/evolution/README.md
opencode/docs/ai/evolution/evolution_history.md
opencode/docs/ai/evolution/mechanisms.jsonl
opencode/docs/ai/evolution/rejected_mechanisms.jsonl
opencode/docs/ai/evolution/benchmarks/manual-scenarios.md
opencode/docs/ai/evolution/benchmarks/router-scenarios.jsonl
docker/open-design/Dockerfile
docker/open-design/docker-compose.yml
docker/open-design/.dockerignore
docker/open-design/.env.example
docker/open-design/auth-gateway.mjs
docker/open-design/entrypoint.mjs
docker/open-design/opencode-od/opencode.json
docs/supply-chain.md
docs/performance/native-tools-benchmark.md
docs/threat-model.md
docs/use-cases/README.md
docs/use-cases/direct-label-change/README.md
docs/use-cases/direct-label-change/case.json
docs/use-cases/direct-label-change/before/package.json
docs/use-cases/direct-label-change/before/src/settings-label.mjs
docs/use-cases/direct-label-change/before/test/settings-label.test.mjs
docs/use-cases/direct-label-change/expected/package.json
docs/use-cases/direct-label-change/expected/src/settings-label.mjs
docs/use-cases/direct-label-change/expected/test/settings-label.test.mjs
docs/use-cases/feature-tag-normalizer/README.md
docs/use-cases/feature-tag-normalizer/case.json
docs/use-cases/feature-tag-normalizer/before/package.json
docs/use-cases/feature-tag-normalizer/before/src/normalize-tags.mjs
docs/use-cases/feature-tag-normalizer/before/test/normalize-tags.test.mjs
docs/use-cases/feature-tag-normalizer/expected/package.json
docs/use-cases/feature-tag-normalizer/expected/src/normalize-tags.mjs
docs/use-cases/feature-tag-normalizer/expected/test/normalize-tags.test.mjs
docs/cli.md
CODE_OF_CONDUCT.md
CONTRIBUTING.md
.github/PULL_REQUEST_TEMPLATE.md
.github/CODEOWNERS
.github/workflows/check.yml
.github/workflows/compatibility-canary.yml
.github/ISSUE_TEMPLATE/config.yml
.github/ISSUE_TEMPLATE/bug_report.yml
.github/ISSUE_TEMPLATE/feature_request.yml
.github/ISSUE_TEMPLATE/documentation.yml
"

for file in $required_files; do
  test -f "$file" || { echo "Missing required file: $file" >&2; exit 1; }
done

for file in install.sh uninstall.sh upgrade.sh doctor.sh rollback.sh scripts/check.sh scripts/oak.mjs scripts/opencode-compat-smoke.sh scripts/package-smoke.sh; do
  test -x "$file" || { echo "Not executable: $file" >&2; exit 1; }
done

node scripts/version.mjs --check
node scripts/check-compatibility.mjs
node scripts/check-supply-chain.mjs
node scripts/check-threat-model.mjs
node scripts/check-use-cases.mjs

node <<'NODE'
const fs = require('fs')
const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'))
if (JSON.stringify(packageJson.bin) !== JSON.stringify({ oak: 'scripts/oak.mjs', 'oc-switch': 'scripts/oc-switch.mjs' })) {
  throw new Error('package.json must expose exactly bin.oak and bin.oc-switch')
}
NODE

grep -q '"install"' scripts/oak.mjs
grep -q '"replay"' scripts/oak.mjs
grep -q 'shell: false' scripts/oak.mjs
! grep -q 'run-routing-live-replay' scripts/oak.mjs
! grep -q '"benchmark"' scripts/oak.mjs

node -e "JSON.parse(require('fs').readFileSync('opencode/opencode.json','utf8')); JSON.parse(require('fs').readFileSync('docker/open-design/opencode-od/opencode.json','utf8')); console.log('json ok')"
(cd opencode && node scripts/check-harness.mjs)

node <<'NODE'
const fs = require('fs')
const path = require('path')
for (const dir of ['opencode/agents', 'opencode/commands', ...fs.readdirSync('opencode/skills').map((name) => path.join('opencode/skills', name))]) {
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.md'))) {
    const full = path.join(dir, file)
    const text = fs.readFileSync(full, 'utf8')
    if (!text.startsWith('---\n')) throw new Error(`${full} missing frontmatter start`)
    if (text.indexOf('\n---\n', 4) === -1) throw new Error(`${full} missing frontmatter end`)
  }
}
console.log('frontmatter ok')
NODE

grep -q '"default_agent": "lead"' opencode/opencode.json
grep -q './plugins/token-tree-usage.tsx' opencode/tui.json

grep -q 'Open Design' README.md
grep -q 'oak check' README.md
grep -q 'oak replay' README.md
grep -q 'OPENCODE_CONFIG_DIR' docs/cli.md
grep -q 'benchmark' docs/cli.md
grep -q 'Live replay' docs/cli.md
grep -q 'Impeccable' README.md

grep -q '"open-design": allow' opencode/agents/designer.md
grep -q '"impeccable": allow' opencode/agents/designer.md
! grep -qi 'superpowers' opencode/agents/*.md opencode/AGENTS.md opencode/opencode.json || { echo 'Superpowers must not be referenced by OAK agents or config' >&2; exit 1; }
grep -q 'mode: all' opencode/agents/developer.md
grep -q 'Direct mode without slash commands' opencode/agents/developer.md
grep -q 'Default behavior without slash commands' opencode/agents/lead.md
grep -q 'fast router' opencode/agents/lead.md
# W3 replaced "Ask the user" prose with the blocked closeout contract: a root
# agent that cannot proceed closes with `status: blocked` plus `blocking_questions`.
grep -q 'status: blocked' opencode/agents/lead.md
grep -q 'blocking_questions' opencode/agents/lead.md
node -e "
const text = require('fs').readFileSync('opencode/agents/lead.md','utf8').replace(/\s+/g,' ')
if (!/status: blocked\`[\s\S]{0,120}blocking_questions/.test(text)) {
  console.error('agents/lead.md must close blocked with status: blocked + blocking_questions')
  process.exit(1)
}
"
grep -q 'edit: deny' opencode/agents/lead.md
grep -Fq '"cd *": allow' opencode/agents/lead.md
grep -Fq '"which *": allow' opencode/agents/lead.md

grep -q 'researcher: allow' opencode/agents/scoper.md
grep -q 'specifier: allow' opencode/agents/scoper.md
! grep -q 'developer: allow' opencode/agents/scoper.md
! grep -q 'designer: allow' opencode/agents/scoper.md

grep -q 'Never invoke `developer` before' opencode/agents/lead.md
grep -q 'Never invoke `reviewer` before' opencode/agents/lead.md
grep -q 'agent: lead' opencode/commands/feature.md
grep -q 'agent: lead' opencode/commands/plan.md
grep -q 'approval_gate: explicit_before_writes' opencode/commands/loop.md
grep -q 'max_iterations_per_invocation: 3' opencode/commands/loop.md
grep -q 'completion_authority: reviewer_only' opencode/commands/loop.md
grep -q 'agent: scoper' opencode/commands/scope.md
grep -q 'agent: designer' opencode/commands/design.md
grep -q 'agent: developer' opencode/commands/test.md
grep -q 'agent: developer' opencode/commands/code-simplify.md
grep -q 'evaluator' opencode/commands/evolve.md
grep -q 'debugger' opencode/commands/evolve.md
grep -q 'evolver' opencode/commands/evolve.md

grep -q 'OPEN_DESIGN_URL' opencode/tools/open-design-url-policy.mjs
grep -q 'baseUrl: "optional"' opencode/tools/open-design-tools.mjs
! grep -q 'randomUUID' opencode/tools/open-design-tools.mjs opencode/tools/open_design.ts
! grep -q 'from "node:crypto"' opencode/tools/open-design-tools.mjs opencode/tools/open_design.ts

node <<'NODE'
const fs = require('fs')
const rootPackage = JSON.parse(fs.readFileSync('package.json', 'utf8'))
if (rootPackage.dependencies?.['@opencode-ai/plugin']) {
  throw new Error('package.json should not carry @opencode-ai/plugin; keep it scoped to opencode/package.json')
}

const opencodePackage = JSON.parse(fs.readFileSync('opencode/package.json', 'utf8'))
if (opencodePackage.dependencies?.['@opencode-ai/plugin'] !== '1.14.41') {
  throw new Error('opencode/package.json must pin @opencode-ai/plugin to 1.14.41')
}
if (opencodePackage.dependencies?.['@opentui/core'] !== '0.2.5') {
  throw new Error('opencode/package.json must pin @opentui/core to 0.2.5')
}
if (opencodePackage.dependencies?.['@opentui/solid'] !== '0.2.5') {
  throw new Error('opencode/package.json must pin @opentui/solid to 0.2.5')
}
if (opencodePackage.dependencies?.['solid-js'] !== '1.9.12') {
  throw new Error('opencode/package.json must pin solid-js to 1.9.12')
}
if (opencodePackage.overrides?.['brace-expansion'] !== '5.0.12') {
  throw new Error('opencode/package.json must override brace-expansion to 5.0.12')
}
NODE

grep -q 'Lead' opencode/plugins/token-tree-usage.tsx
grep -q 'Subagents' opencode/plugins/token-tree-usage.tsx
grep -q 'Partial total' opencode/plugins/token-tree-usage.tsx
grep -q 'sidebar.content' opencode/plugins/oak-tui/tui.tsx
grep -q 'Subagents' opencode/plugins/oak-tui/tui.tsx
grep -q 'setup() {}' opencode/plugins/token-tree-usage.tsx

node scripts/check-public-boundary.mjs
node scripts/check-open-design-compose.mjs

grep -q 'Apache License' LICENSE
grep -q 'OpenCode' NOTICE.md
grep -q 'Open Design' NOTICE.md
grep -q 'Impeccable' NOTICE.md

echo 'check ok'
