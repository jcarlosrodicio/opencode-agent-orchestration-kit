{
  "schema": "norma.run.summary/1",
  "run": {
    "schema": "norma.run/1",
    "run_id": "nr_20261216T160250Z_082c824b",
    "kind": "production",
    "change": "installed-runtime-1-5-1",
    "branch": "fix/installed-runtime-1.5.1",
    "repo": "opencode-agent-orchestration-kit",
    "started_at": "2026-12-16T16:02:50Z",
    "norma_version": "0.30.0"
  },
  "closed_at": "2026-12-16T17:47:43Z",
  "events": [
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T16:19:50Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:06:01Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "fail", "exit_code": 1, "duration_clock": "realtime_ns", "tree": "76ae7825cabdb2af956dbb1d55f306c66dd2972f", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 98266, "duration_s": 98},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:09:15Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "fail", "exit_code": 1, "duration_clock": "realtime_ns", "tree": "4e5f4704c943957c2a344183e3c4a597e83a453d", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 148177, "duration_s": 148},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:12:01Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:12:01Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "063791151ccdc8f2bea5697d515ad8a9bff59a46", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 156318, "duration_s": 156},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:28:13Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "fail", "exit_code": 1, "duration_clock": "realtime_ns", "tree": "fc283aedc9bd551061e02c1714b629604b2603ee", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 134430, "duration_s": 134},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:32:26Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:32:27Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "ad2a53bffa3c865555b062de7281c848f4c1ab97", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 192603, "duration_s": 192},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:36:57Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:42:17Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:42:17Z", "type": "verify", "mode": "full", "selection": "FULL impact.map", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "e57bbc464eaf59d5b357a8dc4d2c5a3ec0382a30", "base": "7e73b1aa62fb9517326e4fcaae43849d86e2d2c0", "source": "changed", "computed": "FULL", "full_reason": "impact.map", "policy": "same", "trust": "authority", "duration_ms": 194392, "duration_s": 194},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:47:43Z", "type": "review", "review": "adversarial", "round": 1, "tier": "deep", "blocking": 0, "should_fix": 9, "verdict": "safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T160250Z_082c824b", "at": "2026-12-16T17:47:43Z", "type": "review", "review": "adversarial", "round": 2, "tier": "deep", "blocking": 0, "should_fix": 2, "nit": 3, "unresolved": 0, "verdict": "safe_to_commit"}
  ]
}
