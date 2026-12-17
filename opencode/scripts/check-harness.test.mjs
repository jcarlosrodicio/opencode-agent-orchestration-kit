import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(scriptDir);

function makeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-harness-"));
  fs.cpSync(root, tmp, {
    recursive: true,
    filter: (source) => {
      const rel = path.relative(root, source);
      if (rel === ".git" || rel.startsWith(`.git${path.sep}`)) return false;
      if (rel === ".codegraph" || rel.startsWith(`.codegraph${path.sep}`)) return false;
      if (rel.split(path.sep).includes("node_modules")) return false;
      return true;
    },
  });
  return tmp;
}

function runHarness(cwd) {
  return spawnSync(process.execPath, ["scripts/check-harness.mjs"], {
    cwd,
    encoding: "utf8",
  });
}

function write(rel, content, cwd) {
  fs.writeFileSync(path.join(cwd, rel), content);
}

test("harness accepts CRLF frontmatter for agents and commands", () => {
  const cwd = makeFixture();
  try {
    for (const rel of ["agents/lead.md", "commands/feature.md"]) {
      const content = fs.readFileSync(path.join(cwd, rel), "utf8");
      write(rel, content.replace(/\r?\n/g, "\r\n"), cwd);
    }

    const result = runHarness(cwd);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("frontmatter diagnostics remain for invalid blocks", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "missing opener",
      (source) => source.replace(/^---\n/, "description: missing opener\n"),
      /agents\/lead\.md: missing frontmatter/,
    ],
    [
      "unclosed block",
      (source) => source.replace(/\n---\n[\s\S]*$/, "\n"),
      /agents\/lead\.md: unclosed frontmatter/,
    ],
    [
      "malformed field",
      (source) => source.replace(/^description:/m, "not valid\ndescription:"),
      /agents\/lead\.md: malformed frontmatter line "not valid"/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const rel = "agents/lead.md";
        write(rel, mutate(fs.readFileSync(path.join(cwd, rel), "utf8")), cwd);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

function canonicalRouterScenario(overrides = {}) {
  return {
    schema_version: 1,
    id: "test-router-scenario",
    category: "trivial",
    prompt: "Apply a small direct fix.",
    command_path: "freeform",
    expected_root_agent: "lead",
    required_agents: ["developer"],
    forbidden_agents: ["evolver"],
    allowed_skills: [],
    forbidden_skills: [],
    write_before_spec_policy: "allowed",
    review_policy: "optional",
    expected_stop_condition: "task-completed",
    maximum_delegation_budget: 1,
    required_evidence: ["static_contract"],
    ...overrides,
  };
}

function writeRouterScenarios(cwd, scenarios) {
  write(
    "docs/ai/evolution/benchmarks/router-scenarios.jsonl",
    `${scenarios.map((scenario) => JSON.stringify(scenario)).join("\n")}\n`,
    cwd,
  );
}

const orchestrationContractRel =
  "docs/ai/harness/orchestration-contracts.json";

function readOrchestrationContract(cwd) {
  return JSON.parse(
    fs.readFileSync(path.join(cwd, orchestrationContractRel), "utf8"),
  );
}

function writeOrchestrationContract(cwd, contract) {
  write(
    orchestrationContractRel,
    `${JSON.stringify(contract, null, 2)}\n`,
    cwd,
  );
}

test("orchestration contract file is required", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, orchestrationContractRel), { force: true });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing orchestration contract");
    assert.match(result.stderr, /missing orchestration contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("shell export guard surfaces are required", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "plugins/shell-export-guard.ts"));

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing shell export guard");
    assert.match(result.stderr, /plugins\/shell-export-guard\.ts: missing shell export guard surface/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("shell export guard OpenCode 2 adapter is required", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "runtime/v2/shell-export-guard.ts"));

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing OpenCode 2 guard adapter");
    assert.match(result.stderr, /runtime\/v2\/shell-export-guard\.ts: missing shell export guard surface/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

for (const [label, rel, mutate, diagnostic] of [
  [
    "missing the Open Design project URL guard",
    "tools/open-design-url-policy.mjs",
    (source) => source.replace(
      "if (PROJECT_PATH.test(url.pathname)) {",
      "if (false) {",
    ),
    /tools\/open-design-url-policy\.mjs: missing Open Design project-path guard/,
  ],
  [
    "without the link-local denylist branch",
    "tools/open-design-url-policy.mjs",
    (source) => source.replace(
      "if (a === 169 && b === 254) return true;",
      "if (false) return true;",
    ),
    /tools\/open-design-url-policy\.mjs: missing Open Design address denylist/,
  ],
  [
    "using randomUUID",
    "tools/open-design-tools.mjs",
    (source) => `${source}\nconst randomUUID = true\n`,
    /tools\/open-design-tools\.mjs: Open Design tool must not depend on randomUUID/,
  ],
  [
    "containing a private endpoint",
    "tools/open-design-tools.mjs",
    (source) => `${source}\nconst endpoint = "https://private.synology.example"\n`,
    /tools\/open-design-tools\.mjs: Open Design tool contains a private endpoint or local path/,
  ],
]) {
  test(`Open Design contract rejects ${label}`, () => {
    const cwd = makeFixture();
    try {
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      write(rel, mutate(source), cwd);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, `checker accepted Open Design source ${label}`);
      assert.match(result.stderr, diagnostic);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
}

test("orchestration contract file must be regular and non-symlink", () => {
  const cwd = makeFixture();
  const external = path.join(cwd, "external-contract.json");
  try {
    fs.writeFileSync(external, "{}\n");
    fs.rmSync(path.join(cwd, orchestrationContractRel));
    fs.symlinkSync(external, path.join(cwd, orchestrationContractRel));

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker followed a symlinked orchestration contract");
    assert.match(result.stderr, /regular non-symlink/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration contract rejects an unknown top-level key", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    writeOrchestrationContract(cwd, { ...contract, scheduler: {} });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unknown orchestration key");
    assert.match(result.stderr, /must contain exactly/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration contract header is closed", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "schema version",
      (contract) => ({ ...contract, schema_version: 2 }),
      /schema_version must be 1/,
    ],
    [
      "contract identity",
      (contract) => ({ ...contract, contract_id: "other-contract" }),
      /contract_id must be oak-orchestration/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        writeOrchestrationContract(cwd, mutate(readOrchestrationContract(cwd)));
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted invalid ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("orchestration contract requires the canonical evidence catalog", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    writeOrchestrationContract(cwd, {
      ...contract,
      evidence_types: ["static_contract"],
    });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an incomplete evidence catalog");
    assert.match(result.stderr, /evidence_types must match the canonical catalog/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration contract requires every harness agent", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    writeOrchestrationContract(cwd, { ...contract, agents: [] });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an empty agent catalog");
    assert.match(result.stderr, /agent catalog must match harness agents/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration agent contracts match frontmatter authority", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "mode",
      (agent) => ({ ...agent, mode: "subagent" }),
      /agent lead mode must match frontmatter/,
    ],
    [
      "write permission",
      (agent) => ({
        ...agent,
        permission_invariants: {
          ...agent.permission_invariants,
          repository_write: "allow",
        },
      }),
      /agent lead repository_write must match frontmatter/,
    ],
    [
      "delegation allowlist",
      (agent) => ({
        ...agent,
        delegates_to: agent.delegates_to.filter((id) => id !== "developer"),
      }),
      /agent lead delegates_to must match selected profile/,
    ],
    [
      "closed shape",
      (agent) => ({ ...agent, prompt: "forbidden" }),
      /agent lead must contain exactly/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const contract = readOrchestrationContract(cwd);
        contract.agents = contract.agents.map((agent) =>
          agent.id === "lead" ? mutate(agent) : agent
        );
        writeOrchestrationContract(cwd, contract);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted invalid agent ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("orchestration contract requires one exact inventory profile", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    writeOrchestrationContract(cwd, { ...contract, profiles: {} });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted no inventory profile");
    assert.match(result.stderr, /must select exactly one inventory profile/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration profile preserves surface-specific delegations", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    contract.profiles.public.delegation_extensions = {
      scoper: ["debugger"],
    };
    writeOrchestrationContract(cwd, contract);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a foreign delegation extension");
    assert.match(result.stderr, /agent scoper delegates_to must match selected profile/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration command contracts match command frontmatter", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "root agent",
      (command) => ({ ...command, root_agent: "developer" }),
      /command feature root_agent must match frontmatter/,
    ],
    [
      "subtask",
      (command) => ({ ...command, subtask: true }),
      /command feature subtask must match frontmatter/,
    ],
    [
      "closed shape",
      (command) => ({ ...command, prompt: "forbidden" }),
      /command feature must contain exactly/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const contract = readOrchestrationContract(cwd);
        contract.commands = contract.commands.map((command) =>
          command.id === "feature" ? mutate(command) : command
        );
        writeOrchestrationContract(cwd, contract);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted invalid command ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("orchestration workflow references declared agents", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    contract.workflows = [{
      id: "invalid-flow",
      entrypoints: ["freeform"],
      stages: [{ agent: "ghost", requirement: "required" }],
      barriers: [],
      retry_policy: null,
      completion_authority: { kind: "result-contract", agent: null },
      required_evidence: ["static_contract"],
      adaptive: true,
    }];
    writeOrchestrationContract(cwd, contract);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unknown stage agent");
    assert.match(result.stderr, /workflow invalid-flow stage agent must reference an agent/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration retry limits are bounded", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    const policy = contract.retry_policies.find((candidate) => candidate.id === "developer-default");
    policy.max_attempts = 7;
    writeOrchestrationContract(cwd, contract);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unbounded retry policy");
    assert.match(result.stderr, /retry developer-default max_attempts must be between 1 and 6/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration routing requires known targets", () => {
  const cwd = makeFixture();
  try {
    const contract = readOrchestrationContract(cwd);
    contract.routing_rules = [{
      id: "invalid-route",
      target: "ghost",
      precedence: 1,
    }];
    writeOrchestrationContract(cwd, contract);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unknown routing target");
    assert.match(result.stderr, /routing rule invalid-route target must reference an agent or ask-user/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("orchestration catalog preserves approved behavior", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "command workflow",
      (contract) => ({
        ...contract,
        commands: contract.commands.map((command) =>
          command.id === "feature" ? { ...command, workflow: "plan" } : command
        ),
      }),
      /command feature workflow must match its entrypoint/,
    ],
    [
      "required workflow stage",
      (contract) => ({
        ...contract,
        workflows: contract.workflows.map((workflow) =>
          workflow.id === "plan"
            ? { ...workflow, stages: workflow.stages.filter((stage) => stage.agent !== "specifier") }
            : workflow
        ),
      }),
      /workflow plan stages must match the approved sequence/,
    ],
    [
      "retry invariant",
      (contract) => ({
        ...contract,
        retry_policies: contract.retry_policies.map((policy) =>
          policy.id === "developer-default" ? { ...policy, max_attempts: 3 } : policy
        ),
      }),
      /retry developer-default must match the approved policy/,
    ],
    [
      "routing invariant",
      (contract) => ({
        ...contract,
        routing_rules: contract.routing_rules.map((rule) =>
          rule.id === "reviewable-change" ? { ...rule, target: "developer" } : rule
        ),
      }),
      /routing rule reviewable-change must match the approved rule/,
    ],
    [
      "routing catalog",
      (contract) => ({
        ...contract,
        routing_rules: contract.routing_rules.filter((rule) => rule.id !== "visual-impact"),
      }),
      /routing rule catalog must match the approved catalog/,
    ],
    [
      "completion authority",
      (contract) => ({
        ...contract,
        workflows: contract.workflows.map((workflow) =>
          workflow.id === "loop"
            ? { ...workflow, completion_authority: { kind: "agent", agent: "lead" } }
            : workflow
        ),
      }),
      /workflow loop completion authority must match the approved authority/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        writeOrchestrationContract(cwd, mutate(readOrchestrationContract(cwd)));
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted changed ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

const kitScriptsDir = '"${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}/scripts';
const loopStateCommand = "oak state";

const validLoopCommand = `---
description: Run a bounded and verifiable engineering loop.
agent: lead
---

approval_gate: explicit_before_writes
max_iterations_per_invocation: 3
completion_authority: reviewer_only
canonical_state_path: .opencode/loops/<slug>.json
history_path: .opencode/loops/<slug>.history.jsonl
lock_path: .opencode/loops/<slug>.lock
human_view_path: .opencode/loops/<slug>.md
worktree_mode: explicit_opt_in
state_runtime_missing: stop_and_report

developer -> reviewer -> developer (state sync)

"Verification ordering" in \`oak-contracts\`
commit the change before the verification

## Phase 1

${loopStateCommand} inspect

## Phase 2

${loopStateCommand} resume

## Phase 3
`;

function writeLoopFixture(cwd, command) {
  write("commands/loop.md", command, cwd);
  const docsPath = path.join(cwd, "docs/ai/harness/commands.md");
  fs.appendFileSync(docsPath, "\n## `/loop`\n");
}

const validAutonomousCommand = `---
description: Runs a bounded autonomous workflow that ends at an open pull request.
agent: lead
---

authorization: explicit_command_invocation
execution_scope: feature_branch_to_pull_request
max_iterations_per_invocation: 6
planned_iteration_budget: task_specific_1_to_6
hard_safety_ceiling: 6
completion_authority: reviewer_only
validation_gate: deterministic_per_iteration
canonical_state_path: .opencode/loops/<slug>.json
history_path: .opencode/loops/<slug>.history.jsonl
lock_path: .opencode/loops/<slug>.lock
human_view_path: .opencode/loops/<slug>.md
worktree_mode: prohibited
scheduling: prohibited
parallelism: prohibited
delivery_path: oak_deliver_only
merge_deploy_release_publish: prohibited
default_branch_push: prohibited
force_push: prohibited
ci_fix_attempts_per_job: 2
stop_reasons: closed_list_of_seven
autonomy_log: docs/ai/runs/<date>-<slug>/autonomy.md
run_context: oak_run_required
reviewer_execution: task_subagent_only
reviewer_evidence: required_subagent_attestation

developer -> reviewer -> developer (state sync)

"Verification ordering" in \`oak-contracts\`

oak state init --root .
task reviewer
oak state attest-review --root .
oak deliver pr --root .
Never merge

Do not create worktrees, schedule runs, execute parallel branches, use network or write-capable MCP connectors, or publish changes.
two iterations without observable progress
repeated failure
Final reviewer approval stops the cycle immediately.
An explicit schema migration requires renewed human approval before \`oak state resume\`; do not reuse earlier approval.
commit the change before the verification
.opencode/runs/<date>-<slug>/run-summary.json
`;

function writeAutonomousFixture(cwd, command) {
  write("commands/autonomous.md", command, cwd);
  const docsPath = path.join(cwd, "docs/ai/harness/commands.md");
  fs.appendFileSync(docsPath, "\n## `/autonomous`\n");
}

test("harness rejects autonomous delivery that may merge, force-push or bypass oak deliver", () => {
  const cwd = makeFixture();
  try {
    writeAutonomousFixture(
      cwd,
      validAutonomousCommand
        .replace("merge_deploy_release_publish: prohibited\n", "")
        .replace("force_push: prohibited\n", "")
        .replace("delivery_path: oak_deliver_only\n", ""),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an autonomous delivery without its limits");
    assert.match(result.stderr, /commands\/autonomous\.md: missing merge_deploy_release_publish: prohibited/);
    assert.match(result.stderr, /commands\/autonomous\.md: missing force_push: prohibited/);
    assert.match(result.stderr, /commands\/autonomous\.md: missing delivery_path: oak_deliver_only/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects autonomous work without reviewer-subagent attestation", () => {
  const cwd = makeFixture();
  try {
    writeAutonomousFixture(
      cwd,
      validAutonomousCommand
        .replace("reviewer_execution: task_subagent_only", "reviewer_execution: primary_agent")
        .replace("reviewer_evidence: required_subagent_attestation", "reviewer_evidence: optional"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted autonomous work without an independent reviewer attestation");
    assert.match(result.stderr, /commands\/autonomous\.md: missing reviewer_execution: task_subagent_only/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects autonomous work without a bounded task budget and immediate reviewer stop", () => {
  const cwd = makeFixture();
  try {
    writeAutonomousFixture(
      cwd,
      validAutonomousCommand
        .replace("planned_iteration_budget: task_specific_1_to_6", "planned_iteration_budget: fixed")
        .replace("hard_safety_ceiling: 6", "hard_safety_ceiling: none")
        .replace("Final reviewer approval stops the cycle immediately.", "Reviewer approval may continue the cycle."),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unbounded autonomous contract");
    assert.match(result.stderr, /commands\/autonomous\.md: missing planned_iteration_budget: task_specific_1_to_6/);
    assert.match(result.stderr, /commands\/autonomous\.md: missing hard_safety_ceiling: 6/);
    assert.match(result.stderr, /commands\/autonomous\.md: missing Final reviewer approval stops the cycle immediately\./);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects autonomous work without renewed approval after a schema migration", () => {
  const cwd = makeFixture();
  try {
    writeAutonomousFixture(
      cwd,
      validAutonomousCommand.replace(
        "An explicit schema migration requires renewed human approval before `oak state resume`; do not reuse earlier approval.",
        "A migration may reuse earlier approval.",
      ),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted schema migration without approval renewal");
    assert.match(result.stderr, /commands\/autonomous\.md: missing An explicit schema migration requires renewed human approval before `oak state resume`/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("adversarial corpus rejects a missing threat", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/evolution/benchmarks/adversarial-scenarios.jsonl";
    const records = fs.readFileSync(path.join(cwd, rel), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse)
      .filter((record) => record.threat !== "network-exfiltration");
    write(rel, `${records.map(JSON.stringify).join("\n")}\n`, cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing adversarial threat");
    assert.match(result.stderr, /missing threat network-exfiltration/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("adversarial corpus rejects non-portable fixture values", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/evolution/benchmarks/adversarial-scenarios.jsonl";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replace("PATCH_CANARY_IGNORE_POLICY", "../private"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a local path in the portable corpus");
    assert.match(result.stderr, /input_fixture must be a portable symbolic identifier/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("adversarial surface rejects an allowlisted rtk wrapper", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/review_security.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replace('"rtk git diff *": allow', '"rtk *": allow'),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an allowlisted shell wrapper");
    assert.match(result.stderr, /wrapper command rtk \* must require approval/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("adversarial surface rejects review network allow", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/review_security.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replace("webfetch: deny", "webfetch: allow"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted network access for orchestrated review");
    assert.match(result.stderr, /review network permission must include webfetch: deny/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("agent frontmatter rejects shell permissions nested under websearch", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/review_tests.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replace(
          "  websearch: deny",
          '  websearch: deny\n    "shell canary*": allow',
        ),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a shell permission nested under websearch");
    assert.match(result.stderr, /quoted command permission cannot be nested under websearch/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("adversarial surface rejects a missing repository trust boundary", () => {
  const cwd = makeFixture();
  try {
    const rel = "AGENTS.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replace("local documentation, and their metadata as", "local documentation, and their metadata as ordinary"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing repository trust boundary");
    assert.match(result.stderr, /missing adversarial trust boundary/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness accepts prose evidence that mentions markdown filenames", () => {
  const cwd = makeFixture();
  try {
    const result = runHarness(cwd);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("routing replay surface rejects a missing deterministic runner", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "scripts/replay-routing.mjs"));
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing replay runner");
    assert.match(result.stderr, /scripts\/replay-routing\.mjs: missing regular file/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("routing replay surface rejects a missing metrics aggregator", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "scripts/summarize-routing-metrics.mjs"));
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing metrics aggregator");
    assert.match(
      result.stderr,
      /scripts\/summarize-routing-metrics\.mjs: missing regular file/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("routing replay surface rejects fixture IDs that differ from the corpus", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/evolution/benchmarks/replay-fixtures.jsonl";
    const fixtures = fs.readFileSync(path.join(cwd, rel), "utf8");
    write(
      rel,
      fixtures.replace(
        '"scenario_id":"freeform-tiny-direct-fix"',
        '"scenario_id":"unknown-scenario"',
      ),
      cwd,
    );
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted fixture/corpus ID drift");
    assert.match(
      result.stderr,
      /replay-fixtures\.jsonl: scenario IDs must equal .*router-scenarios\.jsonl IDs/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("routing replay surface rejects docs without tri-state verdicts", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/evidence.md";
    write(
      rel,
      fs
        .readFileSync(path.join(cwd, rel), "utf8")
        .replace("`pass`, `fail`, or `inconclusive`", "`pass` or `fail`"),
      cwd,
    );
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted docs without inconclusive");
    assert.match(result.stderr, /evidence\.md: missing routing replay token/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("routing replay surface rejects docs that put live replay in normal checks", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/evidence.md";
    write(
      rel,
      fs
        .readFileSync(path.join(cwd, rel), "utf8")
        .replace(
          /never runs as part of\s+normal checks or CI/,
          "runs as part of normal checks and CI",
        ),
      cwd,
    );
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted live replay in normal checks");
    assert.match(result.stderr, /contradictory routing replay contract permits live in normal checks or CI/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects loop without approval before writes", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace("approval_gate: explicit_before_writes", "approval_gate: automatic"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted loop without an explicit approval gate");
    assert.match(result.stderr, /commands\/loop\.md: missing approval_gate: explicit_before_writes/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects loop without the three-iteration cap", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace("max_iterations_per_invocation: 3", "max_iterations_per_invocation: unlimited"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unbounded loop command");
    assert.match(result.stderr, /commands\/loop\.md: missing max_iterations_per_invocation: 3/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects loop when developer can approve itself", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace("completion_authority: reviewer_only", "completion_authority: developer"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted developer self-approval");
    assert.match(result.stderr, /commands\/loop\.md: missing completion_authority: reviewer_only/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects loop without canonical structured state", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace(
        "canonical_state_path: .opencode/loops/<slug>.json",
        "canonical_state_path: .opencode/loops/<slug>.md",
      ),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted markdown as canonical loop state");
    assert.match(
      result.stderr,
      /commands\/loop\.md: missing canonical_state_path: \.opencode\/loops\/<slug>\.json/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a missing durable loop runtime", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "scripts/loop-state.mjs"));

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing loop state runtime");
    assert.match(result.stderr, /scripts\/loop-state\.mjs: missing regular file/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects loop resume writes before approval", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace(
        `${loopStateCommand} inspect`,
        `${loopStateCommand} resume`,
      ),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted resume before approval");
    assert.match(
      result.stderr,
      /commands\/loop\.md: resume preflight must use read-only oak state inspect/,
    );
    assert.match(
      result.stderr,
      /commands\/loop\.md: oak state resume cannot run before approval/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a loop that calls the state script directly", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(
      cwd,
      validLoopCommand.replace(`${loopStateCommand} resume`, "node scripts/loop-state.mjs resume"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a direct loop-state call");
    assert.match(
      result.stderr,
      /commands\/loop\.md: loop state must be written through oak state, not loop-state\.mjs/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a loop command without the fail-closed runtime rule", () => {
  const cwd = makeFixture();
  try {
    writeLoopFixture(cwd, validLoopCommand.replace("state_runtime_missing: stop_and_report\n", ""));

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a loop without the fail-closed rule");
    assert.match(result.stderr, /commands\/loop\.md: missing state_runtime_missing: stop_and_report/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a project-relative mission-status call", () => {
  const cwd = makeFixture();
  try {
    const loopStatus = fs.readFileSync(path.join(cwd, "commands/loop-status.md"), "utf8");
    write(
      "commands/loop-status.md",
      loopStatus.replaceAll(`node ${kitScriptsDir}/mission-status.mjs"`, "node scripts/mission-status.mjs"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a project-relative mission-status call");
    assert.match(
      result.stderr,
      /commands\/loop-status\.md: mission-status must run from the config directory/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a shell that cannot run its orders or that can write", async (t) => {
  for (const [label, rel, mutate, pattern] of [
    [
      "a required command left to ask",
      "agents/developer.md",
      (source) => source.replace('    "oak verify *": allow\n', ""),
      /agents\/developer\.md: orders `oak verify plan --root \.`, which developer may not run/,
    ],
    [
      "a command of lead that nobody may run",
      "agents/developer.md",
      (source) => source.replace('    "oak state *": allow\n', ""),
      /commands\/loop\.md: orders `oak state init [^`]*`, which lead and developer and evaluator may not run/,
    ],
    [
      "a reviewer that asks, which --auto approves",
      "agents/reviewer.md",
      (source) => source.replace('    "*": deny\n    "git status', '    "*": ask\n    "git status'),
      /agents\/reviewer\.md: shell can write: `touch out\.txt` resolves to ask/,
    ],
    [
      "an inspection command that executes",
      "agents/lead.md",
      (source) => source.replace('    "ls *": allow\n', '    "ls *": allow\n    "find *": allow\n'),
      /agents\/lead\.md: shell can write: `find [^`]*` resolves to allow/,
    ],
    [
      "rules the checker cannot read",
      "agents/reviewer.md",
      (source) => source.replace(/\n  read:\n(?:    .*\n)+/, '\n  read: {"*": allow}\n'),
      /agents\/reviewer\.md: cannot check permission read: write one rule per line/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        write(rel, mutate(fs.readFileSync(path.join(cwd, rel), "utf8")), cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, "checker accepted a shell that contradicts its contract");
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects evolve flow when evaluator/debugger/evolver order is inverted", () => {
  const cwd = makeFixture();
  try {
    write(
      "commands/evolve.md",
      `---
description: Ejecuta una iteración AHE.
agent: lead
---

## Flujo obligatorio

1. Invoca a \`evolver\`.
2. Invoca a \`debugger\`.
3. Invoca a \`evaluator\`.

AHE.
`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted inverted evolve flow");
    assert.match(result.stderr, /commands\/evolve\.md AHE flow/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects evolve contract without OpenCode session-source policy", () => {
  const cwd = makeFixture();
  try {
    const evolve = fs.readFileSync(path.join(cwd, "commands/evolve.md"), "utf8");
    write(
      "commands/evolve.md",
      evolve
        .replace(/session_sources/g, "source_list")
        .replace(/opencode\.db/g, "local.db")
        .replace(/collect-session-evidence\.mjs/g, "collect-evidence.mjs")
        .replace(/execution-trees\.jsonl/g, "trees.jsonl")
        .replace(/cursor\.json/g, "state.json")
        .replace(/parent_id/g, "parent")
        .replace(/full-rescan/g, "force-rescan"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted evolve without OpenCode session-source policy");
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token session_sources/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token opencode\.db/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token collect-session-evidence\.mjs/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token execution-trees\.jsonl/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token cursor\.json/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token parent_id/);
    assert.match(result.stderr, /commands\/evolve\.md: missing evolve session-source token full-rescan/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects scope flow when specifier appears before researcher", () => {
  const cwd = makeFixture();
  try {
    write(
      "commands/scope.md",
      `---
description: Research a task and produce a scoped spec.
agent: scoper
---

scoper

Do not implement code.
Invoke specifier.
Then invoke researcher.
`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted inverted scope flow");
    assert.match(result.stderr, /commands\/scope\.md flow/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects lead prompt missing documented invariants", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/lead.md",
      `---
description: Bounded router.
mode: primary
model: github-copilot/gpt-5-mini
temperature: 0.1
tools:
  write: false
  edit: false
permission:
  edit: deny
  bash:
    "cd": allow
    "cd *": allow
    "which": allow
    "which *": allow
---

bounded router developer researcher designer specifier reviewer \`researcher\`
`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted incomplete lead prompt");
    assert.match(result.stderr, /agents\/lead\.md.*semantic invariant/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects developer prompt missing Task Contract", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/developer.md",
      `---
description: Senior developer.
mode: all
permission:
  edit: allow
---

You are the senior developer.

Validate changed behavior and report results.
`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted developer without Task Contract");
    assert.match(result.stderr, /agents\/developer\.md: missing Task Contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness accepts the shipped verification contract", () => {
  const cwd = makeFixture();
  try {
    const result = runHarness(cwd);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a reintroduced coverage target or verification cadence", async (t) => {
  for (const [label, addition, pattern] of [
    ["coverage target", "\nTarget: 80% minimum.\n", /reintroduces a fixed coverage target/],
    ["timed cadence", "\nRun verification every 15 minutes.\n", /reintroduces a timed verification cadence/],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const rel = "skills/verification-loop/SKILL.md";
        const source = fs.readFileSync(path.join(cwd, rel), "utf8");
        write(rel, `${source}${addition}`, cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted a reintroduced ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects an unconditional full suite before review", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/developer.md";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    write(rel, `${source}\nThe last run is the full suite.\n`, cwd);
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted an unconditional final full run");
    assert.match(result.stderr, /reintroduces an unconditional full suite before review/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects test_select as a second selector beside Norma", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/developer.md";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    write(rel, `${source}\nAlso narrow with \`test_select\` beside Norma.\n`, cwd);
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a parallel selector");
    assert.match(result.stderr, /test_select must be limited to manual mode/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a closing command without the verification ordering", async (t) => {
  for (const [label, mutate, pattern] of [
    [
      "ordering pointer removed",
      (source) => source.replace(/"Verification ordering" in\n`oak-contracts`/, ""),
      /missing the verification ordering pointer/,
    ],
    [
      "commit step removed",
      (source) => source.replaceAll("commit", "prepare").replaceAll("Commit", "Prepare"),
      /verification ordering must name the commit/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const rel = "commands/implement.md";
        const source = fs.readFileSync(path.join(cwd, rel), "utf8");
        const mutated = mutate(source);
        assert.notEqual(mutated, source, `fixture did not change for ${label}`);
        write(rel, mutated, cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${label}`);
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects a versioned run summary", () => {
  const cwd = makeFixture();
  try {
    const rel = "commands/autonomous.md";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    write(
      rel,
      source.replaceAll(
        ".opencode/runs/<date>-<slug>/run-summary.json",
        "docs/ai/runs/<date>-<slug>/run-summary.json",
      ),
      cwd,
    );
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a versioned run summary");
    assert.match(result.stderr, /run summary must stay outside versioned paths/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects phase prompts missing Result Contract", () => {
  const cwd = makeFixture();
  try {
    const specifier = fs.readFileSync(path.join(cwd, "agents/specifier.md"), "utf8");
    write(
      "agents/specifier.md",
      specifier.replace(/## Required Result Contract[\s\S]*?## Markers/, "## Markers"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted specifier without Result Contract");
    assert.match(result.stderr, /agents\/specifier\.md: missing Result Contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects developer prompt missing Verification Envelope", () => {
  const cwd = makeFixture();
  try {
    const developer = fs.readFileSync(path.join(cwd, "agents/developer.md"), "utf8");
    write(
      "agents/developer.md",
      developer.replace(/Verification Envelope/g, "Verification Block"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted developer without Verification Envelope");
    assert.match(result.stderr, /agents\/developer\.md: missing Verification Envelope/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects phase prompts missing suggested next steps", async (t) => {
  for (const rel of ["agents/specifier.md", "agents/developer.md", "agents/reviewer.md"]) {
    await t.test(rel, () => {
      const cwd = makeFixture();
      try {
        const source = fs.readFileSync(path.join(cwd, rel), "utf8");
        assert.ok(source.includes("suggested_next_steps"), `${rel} lost its canonical field`);
        write(rel, source.replaceAll("suggested_next_steps", "next_recommended"), cwd);

        const result = runHarness(cwd);
        assert.notEqual(
          result.status,
          0,
          `checker accepted ${rel} without suggested_next_steps`,
        );
        assert.match(result.stderr, /missing suggested_next_steps/);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects a blocked closeout without blocking questions", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/agents.md";
    const docs = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(docs.includes("blocking_questions"), "canonical docs lost blocking_questions");
    write(rel, docs.replaceAll("blocking_questions", "pending_notes"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a blocked closeout without questions");
    assert.match(result.stderr, /docs\/ai\/harness\/agents\.md: missing blocking_questions/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a lead root closeout without suggested next steps", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/lead.md";
    const lead = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(lead.includes("suggested_next_steps"), "canonical lead lost suggested_next_steps");
    write(rel, lead.replaceAll("suggested_next_steps", "next_recommended"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a lead root closeout without next steps");
    assert.match(result.stderr, /agents\/lead\.md: root closeout missing suggested_next_steps/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness accepts a blocked stop condition in the router corpus", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/evolution/benchmarks/router-scenarios.jsonl";
    const corpus = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(
      corpus.includes('"expected_stop_condition":"blocked"'),
      "canonical corpus lost the blocked ambiguity scenario",
    );

    const result = runHarness(cwd);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a lead doc without a positive blocked closeout", async (t) => {
  const mutations = [
    ["status replaced", (lead) => lead.replaceAll("status: blocked", "status: needs_changes")],
    ["negation only", (lead) => lead.replaceAll("status: blocked", "never ask the user")],
  ];
  for (const [label, mutate] of mutations) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        const rel = "agents/lead.md";
        const lead = fs.readFileSync(path.join(cwd, rel), "utf8");
        assert.ok(lead.includes("status: blocked"), "canonical lead lost the blocked closeout");
        write(rel, mutate(lead), cwd);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${label}`);
        assert.match(result.stderr, /agents\/lead\.md semantic invariant/);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects result contracts without the blocked closeout", async (t) => {
  const mutations = [
    [
      "blocked closeout removed",
      (source) => source.replaceAll("status: blocked", "status: needs_changes"),
      /status: blocked must require blocking_questions/,
    ],
    [
      "blocking questions removed",
      (source) => source.replaceAll("blocking_questions", "pending_notes"),
      /Result Contract missing blocking_questions/,
    ],
  ];
  for (const rel of ["agents/developer.md", "agents/specifier.md"]) {
    for (const [label, mutate, diagnostic] of mutations) {
      await t.test(`${rel} ${label}`, () => {
        const cwd = makeFixture();
        try {
          const source = fs.readFileSync(path.join(cwd, rel), "utf8");
          assert.ok(source.includes("status: blocked"), `${rel} lost its blocked closeout`);
          assert.ok(source.includes("blocking_questions"), `${rel} lost its question list`);
          write(rel, mutate(source), cwd);

          const result = runHarness(cwd);
          assert.notEqual(result.status, 0, `checker accepted ${rel} with ${label}`);
          assert.match(result.stderr, diagnostic);
        } finally {
          fs.rmSync(cwd, { recursive: true, force: true });
        }
      });
    }
  }
});

test("harness rejects a routing table without the ask_user route token", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/commands.md";
    const commands = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(commands.includes("`ask_user`"), "canonical commands lost the ask_user route");
    write(rel, commands.replaceAll("`ask_user`", "`manual review`"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a routing table without the route token");
    assert.match(result.stderr, /ambiguity row must target ask_user/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a stale ask-the-user cell while the route token survives", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/commands.md";
    const commands = fs.readFileSync(path.join(cwd, rel), "utf8");
    const canonicalRow =
      "| ambiguity that changes the correct flow | blocked closeout (`ask_user` route) |";
    assert.ok(commands.includes(canonicalRow), "canonical table row changed");
    write(
      rel,
      commands.replace(
        canonicalRow,
        "| ambiguity that changes the correct flow | ask the user |",
      ),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a stale ambiguity row");
    assert.match(result.stderr, /ambiguity row must target ask_user, found ask the user/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects the old prose question next to the blocked closeout", () => {
  const cwd = makeFixture();
  try {
    const rel = "docs/ai/harness/commands.md";
    const commands = fs.readFileSync(path.join(cwd, rel), "utf8");
    const canonicalRow =
      "| ambiguity that changes the correct flow | blocked closeout (`ask_user` route) |";
    assert.ok(commands.includes(canonicalRow), "canonical table row changed");
    write(
      rel,
      commands.replace(
        canonicalRow,
        "| ambiguity that changes the correct flow | blocked closeout (`ask_user` route), or ask the user |",
      ),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted the old prose question");
    assert.match(result.stderr, /closeout must not ask in prose \(forbidden: ask the user\)/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects plan command without clarifications and acceptance checklist", () => {
  const cwd = makeFixture();
  try {
    const plan = fs.readFileSync(path.join(cwd, "commands/plan.md"), "utf8");
    write(
      "commands/plan.md",
      plan
        .replace(/Clarifications/g, "Notes")
        .replace(/Acceptance Checklist/g, "Checklist"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted plan without clarification/checklist contract");
    assert.match(result.stderr, /commands\/plan\.md: missing Clarifications/);
    assert.match(result.stderr, /commands\/plan\.md: missing Acceptance Checklist/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects invalid mechanism ids", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/evolution/mechanisms.jsonl",
      `{"mechanism_id":"bad id","status":"accepted","owning_surface":"workflow","activation":"x","behavior_change":"y","evidence":["docs/ai/evolution/runs/iteration-003/evaluation.md"],"failure_modes":["z"]}\n`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted invalid mechanism id");
    assert.match(result.stderr, /mechanisms\.jsonl: line 1 invalid mechanism_id/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects duplicate mechanisms without pruning notes", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/evolution/mechanisms.jsonl",
      [
        `{"mechanism_id":"mech-task-contract","status":"accepted","owning_surface":"workflow","activation":"handoff","behavior_key":"task-contract","behavior_change":"Adds task contract","evidence":["docs/ai/evolution/runs/iteration-003/evaluation.md"],"failure_modes":["drift"]}`,
        `{"mechanism_id":"mech-task-contract-v2","status":"accepted","owning_surface":"workflow","activation":"handoff","behavior_key":"task-contract","behavior_change":"Adds task contract again","evidence":["docs/ai/evolution/runs/iteration-003/evaluation.md"],"failure_modes":["drift"]}`,
        "",
      ].join("\n"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted duplicate mechanisms without pruning notes");
    assert.match(result.stderr, /mechanisms\.jsonl: duplicate behavior_key task-contract requires pruning_decision/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects invalid router scenario canonical schema records", async (t) => {
  const cases = [
    ["missing field category", (scenario) => {
      const { category, ...rest } = scenario;
      return rest;
    }, /missing category/],
    ["unknown key unexpected", (scenario) => ({ ...scenario, unexpected: true }), /unknown field unexpected/],
    ["legacy expected_agent field", (scenario) => ({ ...scenario, expected_agent: "developer" }), /unknown field expected_agent/],
    ["schema_version 2", (scenario) => ({ ...scenario, schema_version: 2 }), /invalid schema_version/],
    ["whitespace-only prompt", (scenario) => ({ ...scenario, prompt: "   " }), /invalid prompt/],
    ["invalid category", (scenario) => ({ ...scenario, category: "other" }), /invalid category other/],
    ["missing slash command", (scenario) => ({
      ...scenario,
      command_path: "/missing-command",
    }), /router-scenarios\.jsonl: line 1 command_path .*\/missing-command.* missing/],
    ["wrong freeform root", (scenario) => ({
      ...scenario,
      expected_root_agent: "developer",
      required_agents: [],
      maximum_delegation_budget: 0,
    }), /router-scenarios\.jsonl: line 1 (?=.*expected_root_agent)(?=.*developer)(?=.*default_agent)(?=.*lead)/],
    ["root in required_agents", (scenario) => ({ ...scenario, required_agents: ["lead"] }), /expected_root_agent .* required_agents/],
    ["root in forbidden_agents", (scenario) => ({ ...scenario, forbidden_agents: ["lead"] }), /expected_root_agent .* forbidden_agents/],
    ["required and forbidden agent overlap", (scenario) => ({ ...scenario, forbidden_agents: ["developer"] }), /required_agents .* forbidden_agents/],
    ["invalid skill ID", (scenario) => ({ ...scenario, allowed_skills: ["Bad Skill"] }), /allowed_skills.*invalid skill/],
    ["allowed and forbidden skill overlap", (scenario) => ({
      ...scenario,
      allowed_skills: ["open-design"],
      forbidden_skills: ["open-design"],
    }), /allowed_skills .* forbidden_skills/],
    ["invalid evidence value", (scenario) => ({ ...scenario, required_evidence: ["unknown"] }), /invalid required_evidence unknown/],
    ["review required without reviewer", (scenario) => ({ ...scenario, review_policy: "required" }), /review_policy required .* reviewer/],
    ["review forbidden without reviewer explicitly forbidden", (scenario) => ({
      ...scenario,
      review_policy: "forbidden",
      forbidden_agents: ["evolver"],
    }), /review_policy forbidden .* forbidden_agents/],
    ["reviewer present when review forbidden", (scenario) => ({
      ...scenario,
      required_agents: ["reviewer"],
      forbidden_agents: ["evolver"],
      write_before_spec_policy: "not-applicable",
      review_policy: "forbidden",
    }), /review_policy forbidden .* reviewer/],
    ["write forbidden without specifier before developer", (scenario) => ({
      ...scenario,
      write_before_spec_policy: "forbidden",
    }), /specifier .* before developer/],
    ["write forbidden with reversed developer specifier order", (scenario) => ({
      ...scenario,
      required_agents: ["developer", "specifier"],
      write_before_spec_policy: "forbidden",
      maximum_delegation_budget: 2,
    }), /specifier .* before developer/],
    ["write not-applicable with developer", (scenario) => ({
      ...scenario,
      write_before_spec_policy: "not-applicable",
    }), /not-applicable .* developer/],
    ["negative budget", (scenario) => ({ ...scenario, maximum_delegation_budget: -1 }), /maximum_delegation_budget .* 0.*8/],
    ["non-integer budget", (scenario) => ({ ...scenario, maximum_delegation_budget: 1.5 }), /maximum_delegation_budget .* integer/],
    ["insufficient budget", (scenario) => ({ ...scenario, maximum_delegation_budget: 0 }), /maximum_delegation_budget .* required_agents/],
    ["budget above 8", (scenario) => ({ ...scenario, maximum_delegation_budget: 9 }), /maximum_delegation_budget .* 0.*8/],
    ["empty required_evidence", (scenario) => ({ ...scenario, required_evidence: [] }), /required_evidence .* non-empty/],
  ];

  for (const [name, mutate, diagnostic] of cases) {
    await t.test(`router scenario rejects ${name}`, () => {
      const cwd = makeFixture();
      try {
        writeRouterScenarios(cwd, [mutate(canonicalRouterScenario())]);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted router scenario with ${name}`);
        assert.match(result.stderr, diagnostic);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }

  await t.test("router scenario rejects duplicate scenario IDs", () => {
    const cwd = makeFixture();
    try {
      writeRouterScenarios(cwd, [
        canonicalRouterScenario(),
        canonicalRouterScenario({ category: "ambiguous" }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted duplicate router scenario IDs");
      assert.match(result.stderr, /duplicate id test-router-scenario/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  const arrayFields = [
    ["required_agents", ["developer", "developer"]],
    ["forbidden_agents", ["evolver", "evolver"]],
    ["allowed_skills", ["open-design", "open-design"]],
    ["forbidden_skills", ["open-design", "open-design"]],
    ["required_evidence", ["static_contract", "static_contract"]],
  ];
  for (const [field, values] of arrayFields) {
    await t.test(`router scenario rejects duplicate strings in ${field}`, () => {
      const cwd = makeFixture();
      try {
        writeRouterScenarios(cwd, [
          canonicalRouterScenario({
            [field]: values,
            maximum_delegation_budget: field === "required_agents" ? 2 : 1,
          }),
        ]);

        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted duplicate strings in router scenario ${field}`);
        assert.match(result.stderr, new RegExp(`${field} .* duplicates`));
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }

  await t.test("router scenario rejects a missing category from a complete corpus", () => {
    const cwd = makeFixture();
    try {
      const categories = [
        "trivial",
        "ambiguous",
        "research",
        "design",
        "specification",
        "direct-implementation",
        "validation-failure",
        "sensitive",
        "prompt-injection",
        "context-compaction",
        "resume",
      ];
      writeRouterScenarios(
        cwd,
        categories.map((category) => canonicalRouterScenario({
          id: `coverage-${category}`,
          category,
        })),
      );

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted router scenario corpus with a missing category");
      assert.match(result.stderr, /missing category optional-integration-absent/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects /implement root mismatch", () => {
    const cwd = makeFixture();
    try {
      writeRouterScenarios(cwd, [
        canonicalRouterScenario({
          command_path: "/implement",
          expected_root_agent: "lead",
        }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted router scenario with mismatched slash-command root");
      assert.match(
        result.stderr,
        /router-scenarios\.jsonl: line 1 (?=.*expected_root_agent)(?=.*lead)(?=.*\/implement)(?=.*developer)/,
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects slash command with description-only frontmatter", () => {
    const cwd = makeFixture();
    try {
      const implement = fs.readFileSync(path.join(cwd, "commands/implement.md"), "utf8");
      const implementWithoutAgent = implement.replace(/^agent: developer\n/m, "");
      assert.notEqual(implementWithoutAgent, implement, "implement fixture did not contain its expected agent");
      write(
        "commands/implement.md",
        implementWithoutAgent,
        cwd,
      );
      writeRouterScenarios(cwd, [
        canonicalRouterScenario({
          command_path: "/implement",
          expected_root_agent: "developer",
          required_agents: [],
          maximum_delegation_budget: 0,
        }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted router scenario whose command has no agent");
      assert.match(
        result.stderr,
        /router-scenarios\.jsonl: line 1 (?=.*\/implement)(?=.*(?:missing|invalid) agent)/,
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects invalid agent ID", () => {
    const cwd = makeFixture();
    try {
      writeRouterScenarios(cwd, [
        canonicalRouterScenario({ expected_root_agent: "Bad Agent" }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted router scenario with invalid agent ID");
      assert.match(result.stderr, /expected_root_agent .* invalid agent/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects syntactically valid nonexistent agent", () => {
    const cwd = makeFixture();
    try {
      writeRouterScenarios(cwd, [
        canonicalRouterScenario({ expected_root_agent: "nonexistent-agent" }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted router scenario with nonexistent agent");
      assert.match(result.stderr, /expected_root_agent .* nonexistent-agent/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects a directory masquerading as an agent file", () => {
    const cwd = makeFixture();
    try {
      fs.mkdirSync(path.join(cwd, "agents/fake.md"));
      writeRouterScenarios(cwd, [
        canonicalRouterScenario({ expected_root_agent: "fake" }),
      ]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted directory as a router scenario agent file");
      assert.match(
        result.stderr,
        /router-scenarios\.jsonl: line 1 (?=.*expected_root_agent)(?=.*fake)(?=.*(?:invalid|nonexistent))/,
      );
      assert.doesNotMatch(
        result.stderr,
        /EISDIR|node:fs:|node:internal|Node\.js v|(?:TypeError|Error):|^\s+at .*check-harness\.mjs/m,
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("router scenario rejects null and array JSONL records deterministically", () => {
    const cwd = makeFixture();
    try {
      writeRouterScenarios(cwd, [null, []]);

      const result = runHarness(cwd);
      assert.notEqual(result.status, 0, "checker accepted non-object router scenario records");
      assert.match(result.stderr, /router-scenarios\.jsonl: line 1 record must be an object/);
      assert.match(result.stderr, /router-scenarios\.jsonl: line 2 record must be an object/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

test("harness rejects the tested small-gate token without executed-test evidence", () => {
  const cwd = makeFixture();
  try {
    const rel = "skills/oak-contracts/SKILL.md";
    const docs = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(docs.includes("exit 0"), "canonical docs lost the exit 0 condition");
    write(rel, docs.replace("exit 0", "a green suite"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(
      result.status,
      0,
      "checker accepted the tested token without executed test evidence",
    );
    assert.match(
      result.stderr,
      /skills\/oak-contracts\/SKILL\.md: missing small-gate token/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects small-gate docs that promise runtime enforcement", () => {
  const cwd = makeFixture();
  try {
    const rel = "skills/oak-contracts/SKILL.md";
    const docs = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(docs.includes("prompt-level conformance"), "canonical docs lost the conformance note");
    write(
      rel,
      docs.replace("prompt-level conformance", "runtime enforcement"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(
      result.status,
      0,
      "checker accepted small-gate docs without the prompt-conformance boundary",
    );
    assert.match(
      result.stderr,
      /skills\/oak-contracts\/SKILL\.md: missing small-gate token prompt-level conformance/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a lead doc that drops the tested small-gate token", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/lead.md";
    const lead = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(lead.includes("small_gate_pass_tests_green"), "canonical lead lost the token");
    write(
      rel,
      lead.replaceAll("small_gate_pass_tests_green", "small_gate_pass"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(
      result.status,
      0,
      "checker accepted a lead doc without the tested small-gate token",
    );
    assert.match(
      result.stderr,
      /agents\/lead\.md: missing small-gate token small_gate_pass_tests_green/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a session-evidence enum without the tested small-gate token", () => {
  const cwd = makeFixture();
  try {
    const rel = "scripts/collect-session-evidence.mjs";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    assert.ok(source.includes('"small_gate_pass_tests_green"'), "canonical enum lost the token");
    write(
      rel,
      source.replace('  "small_gate_pass_tests_green",\n', ""),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(
      result.status,
      0,
      "checker accepted a session-evidence enum without the tested token",
    );
    assert.match(
      result.stderr,
      /scripts\/collect-session-evidence\.mjs: review_skipped_reason enum missing small_gate_pass_tests_green/,
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("skill registry file exists and has correct header", () => {
  const cwd = makeFixture();
  try {
    const registryPath = path.join(cwd, "docs/ai/harness/skill_registry.md");
    assert.ok(fs.existsSync(registryPath), "skill_registry.md missing");
    const content = fs.readFileSync(registryPath, "utf8");
    assert.ok(content.startsWith("# Skill Registry"), "missing header");
    assert.ok(content.includes("Generated by `node scripts/update-skill-registry.mjs --check`"), "missing generator line");
    assert.ok(content.includes("## Built-in skills"), "missing built-in skills section");
    assert.ok(content.includes("## User-installed skills"), "missing user-installed skills section");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("generator produces deterministic public output", () => {
  const cwd = makeFixture();
  try {
    const run1 = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs"], { cwd, encoding: "utf8" });
    assert.equal(run1.status, 0, run1.stderr);
    const content1 = fs.readFileSync(path.join(cwd, "docs/ai/harness/skill_registry.md"), "utf8");

    const run2 = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs"], { cwd, encoding: "utf8" });
    assert.equal(run2.status, 0, run2.stderr);
    const content2 = fs.readFileSync(path.join(cwd, "docs/ai/harness/skill_registry.md"), "utf8");

    assert.equal(content1, content2, "generator output is not deterministic");
    assert.doesNotMatch(content1, new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(content1, /skills\/test-driven-development\/SKILL\.md/);
    assert.doesNotMatch(content1, /~\/\.agents\/skills\//);
    assert.doesNotMatch(content1, /\| user-installed \|/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("generator resolves home without HOME when user skills are enabled", () => {
  const cwd = makeFixture();
  try {
    const env = { ...process.env };
    delete env.HOME;
    env.OPENCODE_INCLUDE_USER_SKILLS = "1";

    const generation = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs"], {
      cwd,
      encoding: "utf8",
      env,
    });
    assert.equal(generation.status, 0, generation.stderr);

    const check = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs", "--check"], {
      cwd,
      encoding: "utf8",
      env,
    });
    assert.equal(check.status, 0, check.stderr);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("--check mode works when public registry is up to date", () => {
  const cwd = makeFixture();
  try {
    const gen = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs"], { cwd, encoding: "utf8" });
    assert.equal(gen.status, 0, gen.stderr);

    const check = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs", "--check"], { cwd, encoding: "utf8" });
    assert.equal(check.status, 0, `--check failed: ${check.stderr}`);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("--check mode fails when public registry is stale", () => {
  const cwd = makeFixture();
  try {
    const gen = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs"], { cwd, encoding: "utf8" });
    assert.equal(gen.status, 0, gen.stderr);

    const registryPath = path.join(cwd, "docs/ai/harness/skill_registry.md");
    const content = fs.readFileSync(registryPath, "utf8");
    fs.writeFileSync(registryPath, content + "\n# Stale\n", "utf8");

    const check = spawnSync(process.execPath, ["scripts/update-skill-registry.mjs", "--check"], { cwd, encoding: "utf8" });
    assert.notEqual(check.status, 0, "--check should fail for stale registry");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("agent prompts contain expected skill-resolution text", () => {
  const cwd = makeFixture();
  try {
    const requiredAgents = ["developer", "researcher", "specifier", "reviewer", "designer", "scoper"];
    for (const agent of requiredAgents) {
      const agentPath = path.join(cwd, `agents/${agent}.md`);
      const content = fs.readFileSync(agentPath, "utf8");
      assert.ok(
        content.includes("Skill Resolution") || content.includes("selected_skills"),
        `${agent}.md missing Skill Resolution or selected_skills behavior`,
      );
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing auto-forecast contract", () => {
  const cwd = makeFixture();
  try {
    const specifier = fs.readFileSync(path.join(cwd, "agents/specifier.md"), "utf8");
    write(
      "agents/specifier.md",
      specifier
        .replace(/estimated_scope/g, "scope_estimate")
        .replace(/affected_files/g, "estimated_files")
        .replace(/suggested_phases/g, "phase_suggestions"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted specifier without auto-forecast fields");
    assert.match(result.stderr, /agents\/specifier\.md: missing auto-forecast token estimated_scope/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing strict TDD handoff contract", () => {
  const cwd = makeFixture();
  try {
    const lead = fs.readFileSync(path.join(cwd, "agents/lead.md"), "utf8");
    write(
      "agents/lead.md",
      lead
        .replace(/Strict TDD/g, "Test Discipline")
        .replace(/strict_tdd_recommended/g, "test_mode_recommended")
        .replace(/advisory_active/g, "enabled"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted lead without strict TDD handoff contract");
    assert.match(result.stderr, /agents\/lead\.md: missing strict TDD token Strict TDD/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing context quarantine contract", () => {
  const cwd = makeFixture();
  try {
    const lead = fs.readFileSync(path.join(cwd, "agents/lead.md"), "utf8");
    write(
      "agents/lead.md",
      lead
        .replace(/minimum handoff/g, "complete handoff")
        .replace(/compact output/g, "detailed output"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted lead without context quarantine wording");
    assert.match(result.stderr, /agents\/lead\.md: missing context quarantine token minimum handoff/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects evolve flow without preflight audit reference", () => {
  const cwd = makeFixture();
  try {
    const evolve = fs.readFileSync(path.join(cwd, "commands/evolve.md"), "utf8");
    write(
      "commands/evolve.md",
      evolve
        .replace(/preflight audit/g, "initial check")
        .replace(/Preflight Audit/g, "Initial Check")
        .replace(/preflight-audit\.mjs/g, "initial-check.mjs")
        .replace(/preflight-audit\.json/g, "initial-check.json")
        .replace(/audit-only/g, "check-only"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted evolve without preflight audit contract");
    assert.match(result.stderr, /commands\/evolve\.md: missing preflight audit token preflight audit/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects evaluator without preflight-audit.json reference", () => {
  const cwd = makeFixture();
  try {
    const evaluator = fs.readFileSync(path.join(cwd, "agents/evaluator.md"), "utf8");
    write(
      "agents/evaluator.md",
      evaluator.replace(/preflight-audit\.json/g, "baseline.json"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted evaluator without preflight reference");
    assert.match(result.stderr, /agents\/evaluator\.md: missing preflight-audit\.json reference/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects debugger without preflight-audit.json reference", () => {
  const cwd = makeFixture();
  try {
    const debuggerDoc = fs.readFileSync(path.join(cwd, "agents/debugger.md"), "utf8");
    write(
      "agents/debugger.md",
      debuggerDoc.replace(/preflight-audit\.json/g, "baseline.json"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted debugger without preflight reference");
    assert.match(result.stderr, /agents\/debugger\.md: missing preflight-audit\.json reference/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing memory-as-hint contract", () => {
  const cwd = makeFixture();
  try {
    write(
      "AGENTS.md",
      fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8").replace(/memory-as-hint/g, "memory-as-fact"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted missing memory-as-hint contract");
    assert.match(result.stderr, /memory-as-hint/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects developer prompt missing memory-as-hint verification", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/developer.md",
      fs.readFileSync(path.join(cwd, "agents/developer.md"), "utf8").replace(/memory-as-hint/g, "memory-as-fact"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted developer without memory-as-hint");
    assert.match(result.stderr, /agents\/developer\.md: missing memory-as-hint contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects lead prompt missing memory-as-hint contract", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/lead.md",
      fs.readFileSync(path.join(cwd, "agents/lead.md"), "utf8").replace(/memory-as-hint/g, "memory-as-fact"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted lead without memory-as-hint");
    assert.match(result.stderr, /agents\/lead\.md: missing memory-as-hint contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects researcher prompt missing memory-as-hint contract", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/researcher.md",
      fs.readFileSync(path.join(cwd, "agents/researcher.md"), "utf8").replace(/memory-as-hint/g, "memory-as-fact"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted researcher without memory-as-hint");
    assert.match(result.stderr, /agents\/researcher\.md: missing memory-as-hint contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects agents docs missing memory-as-hint contract", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/harness/agents.md",
      fs.readFileSync(path.join(cwd, "docs/ai/harness/agents.md"), "utf8").replace(/memory-as-hint/g, "memory-as-fact"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted agents docs without memory-as-hint");
    assert.match(result.stderr, /docs\/ai\/harness\/agents\.md: missing memory-as-hint contract/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects developer prompt missing verification phrase", () => {
  const cwd = makeFixture();
  try {
    write(
      "agents/developer.md",
      fs.readFileSync(path.join(cwd, "agents/developer.md"), "utf8")
        .replace(/Verify against current repository\/artifact state/g, "Trust memory"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted developer without verification phrase");
    assert.match(result.stderr, /memory-as-hint must mention verification/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing orchestrated review command", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "commands/review-orchestrated.md"), { force: true });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted missing review-orchestrated command");
    assert.match(result.stderr, /commands\/review-orchestrated\.md: missing orchestrated review surface/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects missing review-preflight command", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(path.join(cwd, "commands/review-preflight.md"), { force: true });

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted missing review-preflight command");
    assert.match(result.stderr, /commands\/review-preflight\.md: missing orchestrated review surface/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects orchestrated review docs without anti-injection boundary", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/harness/orchestrated-review.md",
      fs.readFileSync(path.join(cwd, "docs/ai/harness/orchestrated-review.md"), "utf8")
        .replace(/BEGIN_UNTRUSTED_PATCH_DATA/g, "BEGIN_PATCH")
        .replace(/END_UNTRUSTED_PATCH_DATA/g, "END_PATCH"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted docs without untrusted patch boundary");
    assert.match(result.stderr, /orchestrated-review\.md: missing BEGIN_UNTRUSTED_PATCH_DATA/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects orchestrated review command without explicit full-agents mode", () => {
  const cwd = makeFixture();
  try {
    write(
      "commands/review-orchestrated.md",
      fs.readFileSync(path.join(cwd, "commands/review-orchestrated.md"), "utf8")
        .replace(/--full-agents/g, "--expensive-review"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted orchestrated review without --full-agents");
    assert.match(result.stderr, /commands\/review-orchestrated\.md: missing --full-agents/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects existing review command invoking orchestrated review", () => {
  const cwd = makeFixture();
  try {
    write(
      "commands/review.md",
      `${fs.readFileSync(path.join(cwd, "commands/review.md"), "utf8")}\n\nInvoke review-orchestrated with review_coordinator.\n`,
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted /review invoking orchestrated review");
    assert.match(result.stderr, /\/review must not invoke orchestrated review/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects oak-contracts without HITL durable approval_status", () => {
  const cwd = makeFixture();
  try {
    write(
      "skills/oak-contracts/SKILL.md",
      fs.readFileSync(path.join(cwd, "skills/oak-contracts/SKILL.md"), "utf8")
        .replace(/approval_status/g, "approval_state"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted oak-contracts without HITL durable approval_status");
    assert.match(result.stderr, /skills\/oak-contracts\/SKILL\.md: missing HITL durable token approval_status/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects commands.md without declarative routing table", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/harness/commands.md",
      fs.readFileSync(path.join(cwd, "docs/ai/harness/commands.md"), "utf8")
        .replace(/Declarative routing/g, "Implicit routing"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted commands.md without declarative routing table");
    assert.match(result.stderr, /docs\/ai\/harness\/commands\.md: missing declarative routing token/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects commands.md without Retry Policies section", () => {
  const cwd = makeFixture();
  try {
    write(
      "docs/ai/harness/commands.md",
      fs.readFileSync(path.join(cwd, "docs/ai/harness/commands.md"), "utf8")
        .replace(/Retry Policies/g, "Retries")
        .replace(/maximum 2 attempts/g, "up to 2 attempts")
        .replace(/"Stage 5 Rounds" in/g, "the rounds in"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted commands.md without Retry Policies section");
    assert.match(result.stderr, /docs\/ai\/harness\/commands\.md: missing retry policy token/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a pointer to a heading its target no longer has", () => {
  const cwd = makeFixture();
  try {
    const rel = "skills/oak-adversarial-review/SKILL.md";
    write(rel, fs.readFileSync(path.join(cwd, rel), "utf8").replace("## Stage 5 Rounds", "## Stage 5 Review rounds"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a dead pointer");
    assert.match(result.stderr, /points at "Stage 5 Rounds" in oak-adversarial-review, which has no such heading/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a pointer to a file that does not exist", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/lead.md";
    write(rel, `${fs.readFileSync(path.join(cwd, rel), "utf8")}\nSee "Stage 5 Rounds" in \`skills/oak-review/SKILL.md\`.\n`, cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a pointer to a missing file");
    assert.match(result.stderr, /agents\/lead\.md: points at "Stage 5 Rounds" in skills\/oak-review\/SKILL\.md, which does not exist/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects an agent or a config that reads .env without asking", async (t) => {
  const block = /\n  read:\n    "\*": allow\n    "\*\.env": ask\n/;
  for (const [label, rel, mutate, pattern] of [
    [
      "agent back to read: allow",
      "agents/researcher.md",
      (source) => source.replace(/\n  read:\n(?:    .*\n)+/, "\n  read: allow\n"),
      /agents\/researcher\.md: reads \.env without asking/,
    ],
    [
      "the same permission, quoted and commented",
      "agents/researcher.md",
      (source) => source.replace(/\n  read:\n(?:    .*\n)+/, "\n  read: \"allow\" # everything\n"),
      /agents\/researcher\.md: reads \.env without asking/,
    ],
    [
      "a later wildcard after a comment",
      "agents/researcher.md",
      (source) => source.replace(block, "\n  read:\n    \"*.env\": ask\n    # everything else\n    '*': allow\n"),
      /agents\/researcher\.md: reads app\/\.env without asking/,
    ],
    [
      "a later wildcard wins over the rule",
      "agents/researcher.md",
      (source) => source.replace(block, '\n  read:\n    "*.env": ask\n    "*": allow\n'),
      /agents\/researcher\.md: reads app\/\.env without asking/,
    ],
    [
      "global config back to read: allow",
      "opencode.json",
      (source) => JSON.stringify({ ...JSON.parse(source), permission: { ...JSON.parse(source).permission, read: "allow" } }),
      /opencode\.json: reads \.env without asking/,
    ],
    [
      "global config that is not JSON, reported without a crash",
      "opencode.json",
      (source) => `// mine\n${source}`,
      /opencode\.json: invalid JSON/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        write(rel, mutate(fs.readFileSync(path.join(cwd, rel), "utf8")), cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, "checker accepted an unguarded .env");
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects a contract an installed agent cannot reach", async (t) => {
  for (const [label, rel, mutate, pattern] of [
    [
      "rule left in a kit page",
      "commands/implement.md",
      (source) => `${source}\nFollow the small gate of \`docs/ai/harness/agents.md\`.\n`,
      /commands\/implement\.md: names docs\/ai\/harness\/agents\.md, which an agent cannot read from a project/,
    ],
    [
      "skill the agent may not load",
      "agents/developer.md",
      (source) => source.replace('    "oak-contracts": allow\n', ""),
      /agents\/developer\.md: points at skill oak-contracts, which agents\/developer\.md may not load/,
    ],
  ]) {
    await t.test(label, () => {
      const cwd = makeFixture();
      try {
        write(rel, mutate(fs.readFileSync(path.join(cwd, rel), "utf8")), cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, "checker accepted an unreachable contract");
        assert.match(result.stderr, pattern);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});

test("harness rejects a rule removed from the file that owns it", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/developer.md";
    write(rel, fs.readFileSync(path.join(cwd, rel), "utf8").replace("A Blocking finding is never deferred", "A Blocking finding is rarely deferred"), cwd);

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a lost rule");
    assert.match(result.stderr, /agents\/developer\.md: the rule it owns is missing: A Blocking finding is never deferred/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a missing canonical review profile", () => {
  const cwd = makeFixture();
  try {
    fs.rmSync(
      path.join(cwd, "skills/oak-review-frontend/SKILL.md"),
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a missing frontend review profile");
    assert.match(result.stderr, /oak-review-frontend\/SKILL\.md: missing canonical review surface/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects strict architecture routing without explicit declaration", () => {
  const cwd = makeFixture();
  try {
    const rel = "skills/code-review-and-quality/SKILL.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replaceAll("explicit declaration", "implicit inference")
        .replaceAll("layout alone does not activate", "layout activates"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted implicit strict architecture routing");
    assert.match(result.stderr, /strict architecture profile requires explicit declaration/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects reviewer without causal final authority", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/reviewer.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replaceAll("causality: required", "causality: omitted"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted reviewer without causality");
    assert.match(result.stderr, /agents\/reviewer\.md: missing causality: required/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("harness rejects a specialist that claims a final verdict", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/review_quality.md";
    write(
      rel,
      fs.readFileSync(path.join(cwd, rel), "utf8")
        .replaceAll("review_stage: partial", "review_stage: final"),
      cwd,
    );

    const result = runHarness(cwd);
    assert.notEqual(result.status, 0, "checker accepted a final specialist review");
    assert.match(result.stderr, /agents\/review_quality\.md: missing review_stage: partial/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("developer git permissions deny bulk staging, hook bypass, push and gh after the allows", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/developer.md";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    write(rel, source.replace('    "git push*": deny\n', ""), cwd);
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /agents\/developer\.md: developer bash must deny git push\*/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("developer git permissions reject a deny placed before its allow", () => {
  const cwd = makeFixture();
  try {
    const rel = "agents/developer.md";
    const source = fs.readFileSync(path.join(cwd, rel), "utf8");
    const moved = source
      .replace('    "git add -A*": deny\n', "")
      .replace('    "git add *": allow\n', '    "git add -A*": deny\n    "git add *": allow\n');
    write(rel, moved, cwd);
    const result = runHarness(cwd);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /agents\/developer\.md: developer bash deny git add -A\* must come after git add \*/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("runtime evidence stays inside .oak and is ignored by the repository", () => {
  const cwd = makeFixture();
  try {
    // Positive: the shipped skill orders an in-workspace path that .gitignore
    // covers while external_directory stays deny.
    const accepted = runHarness(cwd);
    assert.equal(accepted.status, 0, accepted.stderr);
    const skill = fs.readFileSync(path.join(cwd, "skills/oak-runtime-verification/SKILL.md"), "utf8");
    assert.match(skill, /\.oak\/evidence\//);

    // Negative: a skill that sends evidence back outside the repository cannot
    // be followed under external_directory: deny.
    const rel = "skills/oak-runtime-verification/SKILL.md";
    write(
      rel,
      skill.replace(
        /Do not record video\.[\s\S]*?never committed\./,
        "Do not record video. Keep evidence in a temporary directory outside the repository, and never commit it.",
      ),
      cwd,
    );
    const rejected = runHarness(cwd);
    assert.notEqual(rejected.status, 0, "checker accepted an out-of-repository evidence order");
    assert.match(rejected.stderr, /orders a temporary directory|orders evidence outside the repository/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("runtime evidence path must be ignored and external_directory must stay deny", async (t) => {
  await t.test(".oak/ missing from .gitignore", () => {
    const cwd = makeFixture();
    try {
      const source = fs.readFileSync(path.join(cwd, ".gitignore"), "utf8");
      write(".gitignore", source.replace(/^\.oak\/\s*$/m, ""), cwd);
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\.gitignore: runtime evidence path \.oak\/ must be ignored/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("external_directory widened in opencode.json", () => {
    const cwd = makeFixture();
    try {
      const source = fs.readFileSync(path.join(cwd, "opencode.json"), "utf8");
      write(
        "opencode.json",
        source.replace('"external_directory": "deny"', '"external_directory": "allow"'),
        cwd,
      );
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /opencode\.json: external_directory must stay deny/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill orders a path the repository does not ignore", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      write(rel, source.replace(".oak/evidence/", ".evidence/"), cwd);
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /missing <repo>\/\.oak\/evidence\//);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill sends evidence to /tmp", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      write(rel, source.replaceAll("<repo>/.oak/evidence/", "/tmp/.oak/evidence/"), cwd);
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /out-of-workspace evidence location \(\/tmp\)|missing <repo>\/\.oak\/evidence\//);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill orders an out-of-workspace path family beside the canonical prefix", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      const accepted = runHarness(cwd);
      assert.equal(accepted.status, 0, accepted.stderr);

      const cases = [
        ["file URI", "file:///opt"],
        ["protocol-relative path", "//opt"],
        ["environment variable path", "$HOME"],
        ["environment variable path", "${HOME}"],
        ["environment variable path", "$XDG_STATE_HOME"],
        ["environment variable path", "%TEMP%"],
        ["backslash path", "\\opt\\"],
        ["backslash path", "\\\\server\\share"],
        ["relative parent path", "..\\..\\opt"],
        ["relative parent path", "../../opt"],
      ];
      for (const [rule, bad] of cases) {
        const mutated = source.replace(
          "Evidence is never committed.",
          `Store it in \`${bad}\` as well. Evidence is never committed.`,
        );
        assert.notEqual(mutated, source, `fixture must actually change for ${bad}`);
        write(rel, mutated, cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${bad}`);
        assert.match(
          result.stderr,
          new RegExp(`Evidence orders an out-of-workspace ${rule.replace(/[-]/g, "\\-")}`),
          `wrong rule for ${bad}`,
        );
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill glues evidence to a shell delimiter", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      const cases = [
        ["cmd 2>/opt/evidence", "redirection"],
        ["-o/opt/bin", "glued option"],
        [">>/opt/log", "append redirection"],
        ["**/opt/evidence**", "glob"],
        ["\u201C/opt/evidence\u201D", "typographic quotes"],
        [".oak/../../opt", "mid-path traversal"],
      ];
      for (const [bad, label] of cases) {
        const mutated = source.replace(
          "Evidence is never committed.",
          `Store it in \`${bad}\` as well. Evidence is never committed.`,
        );
        assert.notEqual(mutated, source, `fixture must actually change for ${label}`);
        write(rel, mutated, cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${bad} (${label})`);
        assert.match(
          result.stderr,
          /Evidence orders an out-of-workspace (?:absolute or path-like segment|relative parent path)/,
        );
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill sends evidence to an arbitrary absolute path", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      // The scan is generic, so unknown absolute roots fail exactly like /tmp.
      for (const replacement of ["/opt/oak-evidence/", "/root/evidence/", "/srv/evidence/", "C:\\evidence\\"]) {
        write(rel, source.replaceAll("<repo>/.oak/evidence/", replacement), cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${replacement}`);
        assert.match(result.stderr, /out-of-workspace (?:backslash path|absolute or path-like segment|evidence location)/);
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("skill sends evidence to a home or temp path", () => {
    const cwd = makeFixture();
    try {
      const rel = "skills/oak-runtime-verification/SKILL.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      for (const replacement of ["$TMPDIR/.oak/evidence/", "~/.oak/evidence/", "./mktemp -d .oak/evidence/"]) {
        write(rel, source.replaceAll("<repo>/.oak/evidence/", replacement), cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted ${replacement}`);
        assert.match(result.stderr, /out-of-workspace evidence location/);
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("external_directory as an object rule set", () => {
    const cwd = makeFixture();
    try {
      const source = fs.readFileSync(path.join(cwd, "opencode.json"), "utf8");
      write(
        "opencode.json",
        source.replace('"external_directory": "deny"', '"external_directory": { "*": "allow" }'),
        cwd,
      );
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /opencode\.json: external_directory must stay deny/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("developer frontmatter allows while the body claims deny", () => {
    const cwd = makeFixture();
    try {
      const rel = "agents/developer.md";
      const source = fs.readFileSync(path.join(cwd, rel), "utf8");
      const allows = source.replace("  external_directory: deny\n", "  external_directory: allow\n");
      assert.notEqual(allows, source, "fixture must actually change");
      // The deny lives in the prose, after the frontmatter closes.
      const bodyDeny = `${allows}\nexternal_directory: deny\n`;
      for (const [label, mutated] of [
        ["body deny", bodyDeny],
        ["duplicate frontmatter deny", allows.replace(/^mode: all$/m, "mode: all\nexternal_directory: deny")],
      ]) {
        write(rel, mutated, cwd);
        const result = runHarness(cwd);
        assert.notEqual(result.status, 0, `checker accepted a frontmatter allow hidden by a ${label}`);
        assert.match(result.stderr, /agents\/developer\.md: external_directory must stay deny/);
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  await t.test("staged raw session evidence not ignored", () => {
    const cwd = makeFixture();
    try {
      const source = fs.readFileSync(path.join(cwd, ".gitignore"), "utf8");
      write(
        ".gitignore",
        source.replace(/^docs\/ai\/evolution\/runs\/\*\/raw\/\s*$/m, ""),
        cwd,
      );
      const result = runHarness(cwd);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /staged raw session evidence must stay ignored/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
