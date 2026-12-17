{
  "schema": "norma.run.summary/1",
  "run": {
    "schema": "norma.run/1",
    "run_id": "nr_20261216T192629Z_e81e65dc",
    "kind": "production",
    "change": "agent-permissions-and-workflows",
    "branch": "fix/agent-permissions-and-workflows",
    "repo": "opencode-agent-orchestration-kit",
    "started_at": "2026-12-16T19:26:29Z",
    "norma_version": "0.30.0"
  },
  "closed_at": "2026-12-17T11:04:31Z",
  "events": [
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:37:15Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:52:33Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:53:38Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:53:38Z", "type": "verify", "mode": "changed", "selection": "security harness delivery runtime cli", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "53d0bef54ec4aed818dfc1dd9957aa2d1db95740", "base": "94532a044f1c6f3ae565d16dd67af33a5325b11d", "source": "changed", "computed": 5, "policy": "same", "trust": "authority", "duration_ms": 78374, "duration_s": 78},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:53:59Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-16T19:56:00Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T09:55:02Z", "type": "agent_session", "runtime": "claude-code", "session_id": "138fb43b-0258-40d9-8a53-a4729dd55964"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:25:12Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:25:12Z", "type": "verify", "mode": "full", "selection": "FULL package.json", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "4dbcf6017f6a9d20015db88bd262e1ecfef4fe17", "base": "94532a044f1c6f3ae565d16dd67af33a5325b11d", "source": "changed", "computed": "FULL", "full_reason": "package.json", "policy": "same", "trust": "authority", "duration_ms": 256377, "duration_s": 256},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:38:17Z", "type": "review", "review": "adversarial", "round": 1, "tier": "deep", "files_in_change": 48, "files_reviewed": 48, "files_skipped": 0, "blocking": 2, "should_fix": 4, "nit": 4, "pre_existing": 3, "verdict": "not_safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:41:25Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:41:26Z", "type": "verify", "mode": "full", "selection": "FULL package.json", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "a9afaa65356ef50df9dbbaf76a355e42f62da17b", "base": "94532a044f1c6f3ae565d16dd67af33a5325b11d", "source": "changed", "computed": "FULL", "full_reason": "package.json", "policy": "same", "trust": "authority", "duration_ms": 188571, "duration_s": 188},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:54:03Z", "type": "review", "review": "adversarial", "round": 2, "tier": "deep", "files_in_change": 14, "files_reviewed": 14, "files_skipped": 0, "blocking": 1, "should_fix": 4, "nit": 2, "pre_existing": 0, "unresolved": 1, "verdict": "not_safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:57:03Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T10:57:03Z", "type": "verify", "mode": "full", "selection": "FULL package.json", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "c08e5cb83f681e9410290f55a3902aad64279943", "base": "94532a044f1c6f3ae565d16dd67af33a5325b11d", "source": "changed", "computed": "FULL", "full_reason": "package.json", "policy": "same", "trust": "authority", "duration_ms": 179392, "duration_s": 179},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T11:01:33Z", "type": "review", "review": "adversarial", "round": 3, "tier": "deep", "files_in_change": 14, "files_reviewed": 14, "files_skipped": 0, "blocking": 0, "should_fix": 1, "nit": 1, "pre_existing": 0, "unresolved": 0, "verdict": "safe_to_commit"},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T11:04:30Z", "type": "floor", "outcome": "clean", "findings": 0},
    {"schema": "norma.event/1", "run_id": "nr_20261216T192629Z_e81e65dc", "at": "2026-12-17T11:04:31Z", "type": "verify", "mode": "full", "selection": "FULL package.json", "outcome": "pass", "exit_code": 0, "duration_clock": "realtime_ns", "tree": "009e7be08df15b3a337ca5286a9cbb528247d585", "base": "94532a044f1c6f3ae565d16dd67af33a5325b11d", "source": "changed", "computed": "FULL", "full_reason": "package.json", "policy": "same", "trust": "authority", "duration_ms": 177210, "duration_s": 177}
  ]
}
