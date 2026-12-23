{
  "schema": "norma.run.summary/1",
  "run": {
    "schema": "norma.run/1",
    "run_id": "nr_20261223T113755Z_e25bf4b1",
    "kind": "production",
    "change": "opencode-2-only",
    "branch": "feat/opencode-2-only",
    "repo": "oak-2.0.0",
    "started_at": "2026-12-23T11:37:55Z",
    "norma_version": "0.30.0"
  },
  "closed_at": "2026-12-23T12:35:58Z",
  "events": [
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T11:58:58Z", "type": "agent_session", "runtime": "claude-code", "session_id": "c799557f-d89f-470f-8186-ddbb04778fd2"},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:01:26Z", "type": "floor", "outcome": "weakened", "findings": 7, "skip": 0, "suppression": 0, "stub": 0, "deleted_test": 2, "assertions": 4, "gate_config": 1},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:01:26Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "8c7f9065e1843c7b088646e15ae808672334de57", "base": "669a85620df4f3b5027b3d24f3b4d84e3ba6b9a9", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "changed", "trust": "authority", "duration_ms": 141286, "duration_s": 141},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:15:02Z", "type": "review", "review": "adversarial", "round": 1, "tier": "deep", "files_in_change": 35, "files_reviewed": 34, "files_skipped": 1, "blocking": 1, "should_fix": 1, "nit": 1, "pre_existing": 0, "verdict": "not_safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:16:48Z", "type": "review", "review": "adversarial", "round": 2, "tier": "deep", "files_in_change": 4, "files_reviewed": 4, "files_skipped": 0, "blocking": 1, "should_fix": 1, "nit": 1, "pre_existing": 0, "unresolved": 2, "verdict": "not_safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:19:17Z", "type": "floor", "outcome": "weakened", "findings": 7, "skip": 0, "suppression": 0, "stub": 0, "deleted_test": 2, "assertions": 4, "gate_config": 1},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:19:18Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "c987418b0d73c3601d4fb4f24413540bd2971ebf", "base": "669a85620df4f3b5027b3d24f3b4d84e3ba6b9a9", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "changed", "trust": "authority", "duration_ms": 134685, "duration_s": 134},
    {"schema": "norma.event/1", "run_id": "nr_20261223T113755Z_e25bf4b1", "at": "2026-12-23T12:19:28Z", "type": "review", "review": "adversarial", "round": 3, "tier": "deep", "files_in_change": 4, "files_reviewed": 4, "files_skipped": 0, "blocking": 0, "should_fix": 1, "nit": 0, "pre_existing": 0, "unresolved": 1, "verdict": "safe_to_commit"}
  ]
}
