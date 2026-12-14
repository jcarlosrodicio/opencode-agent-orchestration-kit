# Stack adapter for scripts/harness/verify. This is the ONE file per project that
# the harness does not own: edit it freely, it is never overwritten by an upgrade.
#
# Contract:
#   HARNESS_CODE_PATHS      space-separated paths that hold code - a top-level
#                           directory, or a single file at the root. A
#                           --docs-only run refuses the moment it sees a change
#                           under one of them.
#   harness_gates()         static gates. Fast, and they must fail loudly.
#   harness_test_selected()  run ONLY the targets passed as "$@".
#   harness_test_all()      the full suite (--full, for cross-cutting changes).
#
# Optional - a selector, so `verify --changed` computes the targets itself:
#   harness_select()        reads the change set on stdin (`verify --files`
#                           prints it) and prints the targets it needs, one per
#                           line, or `FULL <reason>`. It takes effect once it is
#                           on the default branch.
#   HARNESS_FULL_PATHS      patterns, GitHub syntax: a change matching one runs
#                           the full suite, and --docs-only refuses it.
#   HARNESS_SELECT_PATHS    patterns: the files harness_select depends on beyond
#                           this one - same treatment.
# Keep each list on one line, double-quoted: the hook reads it with sed rather
# than sourcing this file.
#
# Use `run` for every command: it executes it and hands back its exit status,
# which is what the gate decides on. Filtering the output here is fine; changing
# the status is not, and a wrapper that swallowed one is why this is spelled out.

# What OAK tests: the kit's scripts, the public OpenCode payload, the Open Design
# container, the v2 typecheck workspace, the use-case fixtures, and the
# documentation some checks read. An entry is a directory prefix or an exact
# file, and nested prefixes (`docs/use-cases`) work as well as top-level ones.
# README, the harness docs and the agent skills are documentation: a change
# there runs the static gates only.
HARNESS_CODE_PATHS="scripts opencode docker typecheck docs/use-cases docs/ai docs/releases docs/threat-model.md docs/supply-chain.md docs/docker-open-design.md .github install.sh uninstall.sh upgrade.sh doctor.sh rollback.sh env.example compatibility.json supply-chain.json"

# The selector is the declarative impact map at the repository root: it maps
# changed paths to use cases. Only the default branch's copy enables it, so a
# change cannot narrow its own run. A path no rule classifies is `FULL
# unmapped`; the base map is the floor and this branch's rules can only add.
HARNESS_IMPACT_MAP="impact.map"

# Changes no selection can see past: manifests, lockfiles, the v2 typecheck
# project, and the attributes that normalize the checkout. The map is a selector
# path instead: a change to it is never documentation, and it runs the full
# suite too, because a selector cannot be trusted to judge its own edit.
HARNESS_FULL_PATHS="package.json package-lock.json opencode/package.json opencode/package-lock.json typecheck/v2/package.json typecheck/v2/package-lock.json typecheck/v2/tsconfig.json .gitattributes"
HARNESS_SELECT_PATHS="impact.map"

# Landing policy (step 9, including its Landing section, in
# docs/harness/mandatory-steps.md):
# - local verification is what land accepts; it waits for no CI (HARNESS_LAND_NO_CI
#   is not consulted in this mode). CI stays a backstop until the owner retires it.
# - Landing: agent is bounded: the harness's own paths and every path below stay
#   the owner's, and a passing review verdict on the head is required. This list
#   is the project's own limit, added to the harness's paths, never replacing them.
# - HARNESS_LAND_FIXED_PATHS is deliberately unset: scripts/harness/, .githooks/,
#   docs/harness/ and .github/workflows/ remain the owner's to land.
# - HARNESS_REVIEW_TIERS makes every verdict name deep/standard/quick; deep wins
#   over quick when both match.
HARNESS_LAND_VERIFY="local"
HARNESS_LAND_REVIEW="required"
HARNESS_LAND_OWNER_PATHS="impact.map opencode/scripts/adaptive-verification* scripts/check-*.mjs scripts/check.sh supply-chain.json docs/threat-model.md docs/supply-chain.md docker/open-design/** opencode/agents/** opencode/commands/** opencode/skills/** opencode/scripts/runtime-permission-policy.mjs opencode/**/shell-export-guard.ts install.sh uninstall.sh upgrade.sh doctor.sh rollback.sh"
HARNESS_REVIEW_TIERS="on"
HARNESS_REVIEW_DEEP_PATHS="impact.map package.json compatibility.json scripts/version.mjs scripts/manage-installation.mjs scripts/package-smoke* opencode/scripts/adaptive-verification* opencode/scripts/deliver* opencode/scripts/loop-state* opencode/scripts/task-run* opencode/scripts/mission-* opencode/scripts/session-* opencode/runtime/** opencode/plugins/** opencode/tools/** opencode/docs/ai/harness/** scripts/harness/** .githooks/** .github/** docs/harness/** REVIEW.md scripts/check-*.mjs scripts/check.sh docker/open-design/** opencode/agents/** opencode/commands/** opencode/skills/** opencode/scripts/runtime-permission-policy.mjs opencode/**/shell-export-guard.ts supply-chain.json docs/threat-model.md docs/supply-chain.md install.sh uninstall.sh upgrade.sh doctor.sh rollback.sh"
HARNESS_REVIEW_QUICK_PATHS="**/*.md"

# check:release stays separate: it installs dependencies and runs the dependency
# audits, the installation smoke and the package smoke, which need network and a
# registry. The local gate reuses the fast contract check and the suites below.
harness_gates() {
  echo "harness: static gates"
  run npm run contract-check
}

# The targets are use-case groups, not files: the map names a group and this is
# where the group becomes test files. Keeping the two together means a suite can
# move without editing impact.map. `typecheck` and `typecheck-v2` are commands,
# run only when a matching TypeScript source changed.
harness_group_files() {
  case $1 in
    docs) printf '%s\n' scripts/check-use-cases.test.mjs ;;
    harness) printf '%s\n' opencode/scripts/check-harness.test.mjs opencode/scripts/skill-resolver.test.mjs ;;
    open-design) printf '%s\n' scripts/open-design-*.test.mjs scripts/check-open-design-compose.test.mjs ;;
    cli) printf '%s\n' scripts/oak.test.mjs scripts/oc-switch.test.mjs scripts/version.test.mjs scripts/benchmark-tool-paths.test.mjs ;;
    runtime) printf '%s\n' opencode/plugins/mission-runtime.test.mjs opencode/scripts/mission-runtime.test.mjs opencode/scripts/project-capability-snapshot.test.mjs opencode/scripts/token-tree-usage-core.test.mjs opencode/scripts/token-tree-usage.test.mjs opencode/runtime/v2/mission-events.test.mjs opencode/runtime/v2/token-usage.test.mjs ;;
    delivery) printf '%s\n' opencode/scripts/adaptive-verification.test.mjs opencode/scripts/adversarial-harness.test.mjs opencode/scripts/collect-session-evidence.test.mjs opencode/scripts/deliver.test.mjs opencode/scripts/loop-state.test.mjs opencode/scripts/mission-status.test.mjs opencode/scripts/preflight-audit.test.mjs opencode/scripts/replay-routing.test.mjs opencode/scripts/review-orchestrated-prepare.test.mjs opencode/scripts/run-routing-live-replay.test.mjs opencode/scripts/session-evidence-storage.test.mjs opencode/scripts/session-sources.test.mjs opencode/scripts/summarize-routing-metrics.test.mjs opencode/scripts/task-run.test.mjs ;;
    install) printf '%s\n' scripts/manage-installation.test.mjs scripts/package-smoke.test.mjs ;;
    security) printf '%s\n' scripts/check-public-boundary.test.mjs scripts/check-supply-chain.test.mjs scripts/check-threat-model.test.mjs opencode/scripts/runtime-permission-policy.test.mjs opencode/scripts/shell-export-guard-core.test.mjs opencode/scripts/shell-export-policy.test.mjs ;;
    cross) printf '%s\n' scripts/check-compatibility.test.mjs scripts/opencode-v2-smoke.test.mjs ;;
    *) return 1 ;;
  esac
}

harness_test_selected() {
  ht_files=""
  ht_cmds=""
  for ht_target in "$@"; do
    case $ht_target in
      typecheck|typecheck-v2) ht_cmds="$ht_cmds $ht_target" ;;
      *)
        if ht_group=$(harness_group_files "$ht_target"); then
          ht_files="$ht_files
$ht_group"
        elif [ -f "$ht_target" ]; then
          ht_files="$ht_files
$ht_target"
        else
          echo "harness: '$ht_target' is not a use-case group or a test file" >&2
          echo "  groups:  docs harness open-design cli runtime delivery install security cross" >&2
          echo "  targets: typecheck typecheck-v2" >&2
          return 2
        fi ;;
    esac
  done
  ht_files=$(printf '%s\n' "$ht_files" | awk 'NF && !seen[$0]++')
  if [ -n "$ht_files" ]; then
    run node --test $ht_files || return $?
  fi
  for ht_cmd in $ht_cmds; do
    case $ht_cmd in
      typecheck) run npm run typecheck || return $? ;;
      typecheck-v2) run npm run typecheck:v2 || return $? ;;
    esac
  done
}

# contract-check already executes all before/expected use-case fixtures.
harness_test_all() {
  run npm run typecheck || return $?
  run npm run typecheck:v2 || return $?
  run npm run unit-and-script-tests || return $?
  run node --test scripts/harness/impact-map.test.mjs || return $?
}
