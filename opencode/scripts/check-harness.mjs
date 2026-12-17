#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import {
  AGENT_IDS as RUNTIME_AGENT_IDS,
  AGENT_POLICIES,
  POLICY_OPERATIONS,
  decideToolAccess,
} from "./runtime-permission-policy.mjs";

const root = process.cwd();
const errors = [];
let orchestrationCatalog = null;

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function readFrontmatterText(rel) {
  return read(rel).replace(/\r\n/g, "\n");
}

function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}

function listMarkdown(dir) {
  return fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(dir, entry.name));
}

function stripMarkdownExtension(rel) {
  return path.basename(rel, ".md");
}

function fail(message) {
  errors.push(message);
}

function contractText(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function checkRoutingReplayContradictions(rel, text) {
  const clauses = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/[.!?;:\n]+/)
    .map((clause) => clause.toLowerCase().replace(/\s+/g, " ").trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const permitsPersistence =
      /\b(?:may|can|allows?|is allowed to)\s+persist\b/.test(clause);
    const privateSubject =
      /\b(?:models?|providers?|endpoints?|tokens?|credentials?|private configuration)\b/.test(
        clause,
      );
    if (permitsPersistence && privateSubject) {
      fail(`${rel}: contradictory routing replay contract permits private configuration persistence`);
      break;
    }
  }

  for (const clause of clauses) {
    const putsLiveInChecks =
      /\blive\b/.test(clause) &&
      /\bruns?\s+as\s+part\b/.test(clause) &&
      /\bnormal checks\b/.test(clause) &&
      /\bci\b/.test(clause);
    const negated = /\b(?:never|does not|must not)\b/.test(clause);
    if (putsLiveInChecks && !negated) {
      fail(`${rel}: contradictory routing replay contract permits live in normal checks or CI`);
      break;
    }
  }
}

function parseJson(rel) {
  try {
    return JSON.parse(read(rel));
  } catch (error) {
    fail(`${rel}: invalid JSON (${error.message})`);
    return null;
  }
}

const orchestrationContractRel =
  "docs/ai/harness/orchestration-contracts.json";

function readOrchestrationContract() {
  if (!exists(orchestrationContractRel)) {
    fail(`${orchestrationContractRel}: missing orchestration contract`);
    return null;
  }
  const stat = fs.lstatSync(path.join(root, orchestrationContractRel));
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`${orchestrationContractRel}: must be a regular non-symlink file`);
    return null;
  }
  return parseJson(orchestrationContractRel);
}

function checkOrchestrationContracts() {
  const contract = readOrchestrationContract();
  if (!contract) return;
  checkExactKeys("contract", contract, [
    "schema_version",
    "contract_id",
    "evidence_types",
    "agents",
    "commands",
    "routing_rules",
    "retry_policies",
    "workflows",
    "profiles",
  ]);
  if (contract.schema_version !== 1) {
    fail(`${orchestrationContractRel}: schema_version must be 1`);
  }
  if (contract.contract_id !== "oak-orchestration") {
    fail(`${orchestrationContractRel}: contract_id must be oak-orchestration`);
  }
  const canonicalEvidence = [
    "live_smoke",
    "manual_oracle",
    "static_contract",
    "transcript_replay",
  ];
  if (JSON.stringify(contract.evidence_types) !== JSON.stringify(canonicalEvidence)) {
    fail(
      `${orchestrationContractRel}: evidence_types must match the canonical catalog`,
    );
  }
  const expectedAgentIds = listMarkdown("agents")
    .map(stripMarkdownExtension)
    .sort();
  const declaredAgentIds = Array.isArray(contract.agents)
    ? contract.agents.map((agent) => agent?.id).sort()
    : [];
  if (JSON.stringify(declaredAgentIds) !== JSON.stringify(expectedAgentIds)) {
    fail(`${orchestrationContractRel}: agent catalog must match harness agents`);
  }
  const actualAgentDelegations = new Map();
  if (Array.isArray(contract.agents)) {
    for (const agent of contract.agents) {
      const label = `agent ${agent?.id ?? "<unknown>"}`;
      if (!checkExactKeys(label, agent, [
        "id",
        "mode",
        "permission_invariants",
        "delegates_to",
      ])) {
        continue;
      }
      if (!/^[a-z][a-z0-9_]*$/.test(agent.id)) {
        fail(`${orchestrationContractRel}: ${label} id must be canonical`);
        continue;
      }
      if (!["primary", "subagent", "all"].includes(agent.mode)) {
        fail(`${orchestrationContractRel}: ${label} mode is invalid`);
      }
      if (!checkExactKeys(`${label} permission_invariants`, agent.permission_invariants, [
        "repository_write",
        "task_default",
      ])) {
        continue;
      }
      for (const key of ["repository_write", "task_default"]) {
        if (!["allow", "ask", "deny", "unspecified"].includes(agent.permission_invariants[key])) {
          fail(`${orchestrationContractRel}: ${label} ${key} is invalid`);
        }
      }
      checkSortedUniqueStrings(`${label} delegates_to`, agent.delegates_to);

      const rel = `agents/${agent.id}.md`;
      if (!exists(rel)) continue;
      const frontmatter = parseFrontmatter(rel);
      const permissions = parsePortableAgentPermissions(rel);
      if (agent.mode !== frontmatter.mode) {
        fail(`${orchestrationContractRel}: ${label} mode must match frontmatter`);
      }
      if (agent.permission_invariants.repository_write !== permissions.repositoryWrite) {
        fail(`${orchestrationContractRel}: ${label} repository_write must match frontmatter`);
      }
      if (agent.permission_invariants.task_default !== permissions.taskDefault) {
        fail(`${orchestrationContractRel}: ${label} task_default must match frontmatter`);
      }
      actualAgentDelegations.set(agent.id, permissions.taskAllows);
    }
  }

  const declaredCommandIds = Array.isArray(contract.commands)
    ? contract.commands.map((command) => command?.id)
    : [];
  checkSortedUniqueStrings("command ids", declaredCommandIds);
  if (Array.isArray(contract.commands)) {
    for (const command of contract.commands) {
      const label = `command ${command?.id ?? "<unknown>"}`;
      if (!checkExactKeys(label, command, [
        "id",
        "root_agent",
        "subtask",
        "workflow",
      ])) {
        continue;
      }
      if (!/^[a-z][a-z0-9-]*$/.test(command.id)) {
        fail(`${orchestrationContractRel}: ${label} id must be canonical`);
        continue;
      }
      if (!expectedAgentIds.includes(command.root_agent)) {
        fail(`${orchestrationContractRel}: ${label} root_agent must reference an agent`);
      }
      if (typeof command.subtask !== "boolean") {
        fail(`${orchestrationContractRel}: ${label} subtask must be boolean`);
      }
      if (!/^[a-z][a-z0-9-]*$/.test(command.workflow)) {
        fail(`${orchestrationContractRel}: ${label} workflow must be canonical`);
      }

      const rel = `commands/${command.id}.md`;
      if (!exists(rel)) continue;
      const frontmatter = parseFrontmatter(rel);
      const actualSubtask = frontmatter.subtask === "true";
      if (command.root_agent !== frontmatter.agent) {
        fail(`${orchestrationContractRel}: ${label} root_agent must match frontmatter`);
      }
      if (command.subtask !== actualSubtask) {
        fail(`${orchestrationContractRel}: ${label} subtask must match frontmatter`);
      }
    }
  }

  const workflowIds = Array.isArray(contract.workflows)
    ? contract.workflows.map((workflow) => workflow?.id)
    : [];
  checkSortedUniqueStrings("workflow ids", workflowIds);
  const canonicalWorkflowIds = [
    "autonomous",
    "design",
    "direct-development",
    "direct-research",
    "direct-review",
    "direct-spec",
    "evolve",
    "feature",
    "freeform",
    "init",
    "loop",
    "plan",
    "review-orchestrated",
    "review-preflight",
    "scope",
  ];
  if (JSON.stringify(workflowIds) !== JSON.stringify(canonicalWorkflowIds)) {
    fail(`${orchestrationContractRel}: workflow catalog must match the approved catalog`);
  }
  const workflowIdSet = new Set(workflowIds);
  const retryIds = Array.isArray(contract.retry_policies)
    ? contract.retry_policies.map((policy) => policy?.id)
    : [];
  checkSortedUniqueStrings("retry ids", retryIds);
  const retryIdSet = new Set(retryIds);

  const retryScopes = new Set();
  if (Array.isArray(contract.retry_policies)) {
    const approvedRetries = {
      "autonomous-iterations": ["autonomous", 6, true, "block"],
      "developer-default": ["developer", 2, true, "escalate-review"],
      "loop-iterations": ["loop", 3, true, "ask-user"],
      "reviewer-default": ["reviewer", 2, true, "block"],
    };
    for (const policy of contract.retry_policies) {
      const label = `retry ${policy?.id ?? "<unknown>"}`;
      if (!checkExactKeys(label, policy, [
        "id",
        "scope",
        "max_attempts",
        "requires_new_evidence",
        "on_exhaustion",
      ])) {
        continue;
      }
      if (!/^[a-z][a-z0-9-]*$/.test(policy.id)) {
        fail(`${orchestrationContractRel}: ${label} id must be canonical`);
      }
      if (!expectedAgentIds.includes(policy.scope) && !workflowIdSet.has(policy.scope)) {
        fail(`${orchestrationContractRel}: ${label} scope must reference an agent or workflow`);
      }
      if (retryScopes.has(policy.scope)) {
        fail(`${orchestrationContractRel}: retry scope ${policy.scope} must be unique`);
      }
      retryScopes.add(policy.scope);
      if (!Number.isInteger(policy.max_attempts) || policy.max_attempts < 1 || policy.max_attempts > 6) {
        fail(`${orchestrationContractRel}: ${label} max_attempts must be between 1 and 6`);
      }
      if (typeof policy.requires_new_evidence !== "boolean") {
        fail(`${orchestrationContractRel}: ${label} requires_new_evidence must be boolean`);
      }
      if (!["ask-user", "block", "escalate-review"].includes(policy.on_exhaustion)) {
        fail(`${orchestrationContractRel}: ${label} on_exhaustion is invalid`);
      }
      const observed = [
        policy.scope,
        policy.max_attempts,
        policy.requires_new_evidence,
        policy.on_exhaustion,
      ];
      if (JSON.stringify(observed) !== JSON.stringify(approvedRetries[policy.id])) {
        fail(`${orchestrationContractRel}: ${label} must match the approved policy`);
      }
    }
  }

  const usedEntrypoints = new Set();
  const entrypointWorkflows = new Map();
  const approvedStageSequences = {
    autonomous: [
      "lead:required",
      "developer:required",
      "reviewer:required",
      "developer:state-sync",
    ],
    design: ["designer:required"],
    "direct-development": ["developer:required"],
    "direct-research": ["researcher:required"],
    "direct-review": ["reviewer:required"],
    "direct-spec": ["specifier:required"],
    evolve: [
      "lead:required",
      "evaluator:required",
      "debugger:required",
      "evolver:required",
      "developer:conditional",
      "evaluator:required",
      "debugger:required",
      "reviewer:required",
    ],
    feature: [
      "lead:required",
      "designer:conditional",
      "researcher:conditional",
      "specifier:required",
      "developer:required",
      "reviewer:required",
    ],
    freeform: [
      "lead:required",
      "designer:conditional",
      "researcher:conditional",
      "specifier:conditional",
      "developer:conditional",
      "reviewer:conditional",
    ],
    init: ["lead:required"],
    loop: [
      "lead:required",
      "developer:required",
      "reviewer:required",
      "developer:state-sync",
    ],
    plan: [
      "lead:required",
      "researcher:required",
      "specifier:required",
      "reviewer:required",
    ],
    "review-orchestrated": [
      "review_coordinator:required",
      "review_api:conditional",
      "review_quality:conditional",
      "review_security:conditional",
      "review_tests:conditional",
      "review_coordinator:state-sync",
    ],
    "review-preflight": ["lead:required"],
    scope: ["scoper:required", "researcher:required", "specifier:required"],
  };
  const approvedCompletionAuthorities = {
    autonomous: ["agent", "reviewer"],
    design: ["agent", "designer"],
    "direct-development": ["result-contract", null],
    "direct-research": ["agent", "researcher"],
    "direct-review": ["agent", "reviewer"],
    "direct-spec": ["agent", "specifier"],
    evolve: ["agent", "reviewer"],
    feature: ["agent", "lead"],
    freeform: ["agent", "lead"],
    init: ["agent", "lead"],
    loop: ["agent", "reviewer"],
    plan: ["agent", "reviewer"],
    "review-orchestrated": ["agent", "review_coordinator"],
    "review-preflight": ["result-contract", null],
    scope: ["result-contract", null],
  };
  const barrierConditions = new Set([
    "acceptance-criteria-ready",
    "approval-explicit",
    "diff-reviewable",
    "research-ready",
    "review-approved",
    "visual-criteria-ready",
  ]);
  if (Array.isArray(contract.workflows)) {
    for (const workflow of contract.workflows) {
      const label = `workflow ${workflow?.id ?? "<unknown>"}`;
      if (!checkExactKeys(label, workflow, [
        "id",
        "entrypoints",
        "stages",
        "barriers",
        "retry_policy",
        "completion_authority",
        "required_evidence",
        "adaptive",
      ])) {
        continue;
      }
      checkSortedUniqueStrings(`${label} entrypoints`, workflow.entrypoints, { nonEmpty: true });
      for (const entrypoint of Array.isArray(workflow.entrypoints) ? workflow.entrypoints : []) {
        if (entrypoint !== "freeform" && !declaredCommandIds.includes(entrypoint)) {
          fail(`${orchestrationContractRel}: ${label} entrypoint must reference a command`);
        }
        if (usedEntrypoints.has(entrypoint)) {
          fail(`${orchestrationContractRel}: entrypoint ${entrypoint} must be unique`);
        }
        usedEntrypoints.add(entrypoint);
        entrypointWorkflows.set(entrypoint, workflow.id);
      }
      if (!Array.isArray(workflow.stages) || workflow.stages.length === 0) {
        fail(`${orchestrationContractRel}: ${label} stages must be non-empty`);
      } else {
        const seenAgents = new Set();
        for (const [index, stage] of workflow.stages.entries()) {
          const stageLabel = `${label} stage ${index}`;
          if (!checkExactKeys(stageLabel, stage, ["agent", "requirement"])) continue;
          if (!expectedAgentIds.includes(stage.agent)) {
            fail(`${orchestrationContractRel}: ${label} stage agent must reference an agent`);
          }
          if (!["required", "conditional", "state-sync"].includes(stage.requirement)) {
            fail(`${orchestrationContractRel}: ${stageLabel} requirement is invalid`);
          }
          const evolvePostChange =
            workflow.id === "evolve"
            && ["evaluator", "debugger"].includes(stage.agent)
            && index >= 5;
          if (seenAgents.has(stage.agent) && stage.requirement !== "state-sync" && !evolvePostChange) {
            fail(`${orchestrationContractRel}: ${label} repeats ${stage.agent} without a recognized role`);
          }
          seenAgents.add(stage.agent);
        }
        const observedSequence = workflow.stages.map(
          (stage) => `${stage.agent}:${stage.requirement}`,
        );
        if (JSON.stringify(observedSequence) !== JSON.stringify(approvedStageSequences[workflow.id])) {
          fail(`${orchestrationContractRel}: ${label} stages must match the approved sequence`);
        }
      }
      if (!Array.isArray(workflow.barriers)) {
        fail(`${orchestrationContractRel}: ${label} barriers must be an array`);
      } else {
        checkSortedUniqueStrings(
          `${label} barrier ids`,
          workflow.barriers.map((barrier) => barrier?.id),
        );
        for (const barrier of workflow.barriers) {
          const barrierLabel = `${label} barrier ${barrier?.id ?? "<unknown>"}`;
          if (!checkExactKeys(barrierLabel, barrier, [
            "id",
            "before_stage",
            "authority",
            "condition",
          ])) {
            continue;
          }
          if (!Number.isInteger(barrier.before_stage)
            || barrier.before_stage < 0
            || barrier.before_stage >= workflow.stages.length) {
            fail(`${orchestrationContractRel}: ${barrierLabel} before_stage is invalid`);
          }
          if (!["human", "none", ...expectedAgentIds].includes(barrier.authority)) {
            fail(`${orchestrationContractRel}: ${barrierLabel} authority is invalid`);
          }
          if (!barrierConditions.has(barrier.condition)) {
            fail(`${orchestrationContractRel}: ${barrierLabel} condition is invalid`);
          }
          if (barrier.condition === "approval-explicit" && barrier.authority !== "human") {
            fail(`${orchestrationContractRel}: ${barrierLabel} approval-explicit requires human authority`);
          }
        }
      }
      if (workflow.retry_policy !== null && !retryIdSet.has(workflow.retry_policy)) {
        fail(`${orchestrationContractRel}: ${label} retry_policy must reference a retry`);
      }
      if (checkExactKeys(`${label} completion_authority`, workflow.completion_authority, [
        "kind",
        "agent",
      ])) {
        const completion = workflow.completion_authority;
        if (!["agent", "human", "result-contract"].includes(completion.kind)) {
          fail(`${orchestrationContractRel}: ${label} completion kind is invalid`);
        } else if (completion.kind === "agent" && !expectedAgentIds.includes(completion.agent)) {
          fail(`${orchestrationContractRel}: ${label} completion agent must reference an agent`);
        } else if (completion.kind !== "agent" && completion.agent !== null) {
          fail(`${orchestrationContractRel}: ${label} completion agent must be null`);
        }
        if (JSON.stringify([completion.kind, completion.agent])
          !== JSON.stringify(approvedCompletionAuthorities[workflow.id])) {
          fail(`${orchestrationContractRel}: ${label} completion authority must match the approved authority`);
        }
      }
      if (checkSortedUniqueStrings(
        `${label} required_evidence`,
        workflow.required_evidence,
        { nonEmpty: true },
      )) {
        for (const evidence of workflow.required_evidence) {
          if (!canonicalEvidence.includes(evidence)) {
            fail(`${orchestrationContractRel}: ${label} required_evidence is invalid`);
          }
        }
      }
      if (typeof workflow.adaptive !== "boolean") {
        fail(`${orchestrationContractRel}: ${label} adaptive must be boolean`);
      } else if (workflow.adaptive !== (workflow.id === "freeform")) {
        fail(`${orchestrationContractRel}: ${label} adaptive must match the approved policy`);
      }
    }
  }
  for (const command of Array.isArray(contract.commands) ? contract.commands : []) {
    if (entrypointWorkflows.get(command.id) !== command.workflow) {
      fail(`${orchestrationContractRel}: command ${command.id} workflow must match its entrypoint`);
    }
  }

  const routingPrecedence = new Set();
  let hasAskUserFallback = false;
  if (Array.isArray(contract.routing_rules)) {
    const approvedRouting = {
      "technical-uncertainty": ["researcher", 1],
      "reviewable-change": ["reviewer", 2],
      "visual-impact": ["designer", 3],
      "specification-gap": ["specifier", 4],
      "small-clear-change": ["developer", 5],
      "routing-ambiguity": ["ask-user", 6],
    };
    if (JSON.stringify(contract.routing_rules.map((rule) => rule?.id))
      !== JSON.stringify(Object.keys(approvedRouting))) {
      fail(`${orchestrationContractRel}: routing rule catalog must match the approved catalog`);
    }
    for (const rule of contract.routing_rules) {
      const label = `routing rule ${rule?.id ?? "<unknown>"}`;
      if (!checkExactKeys(label, rule, ["id", "target", "precedence"])) continue;
      if (!expectedAgentIds.includes(rule.target) && rule.target !== "ask-user") {
        fail(`${orchestrationContractRel}: ${label} target must reference an agent or ask-user`);
      }
      if (!Number.isInteger(rule.precedence) || rule.precedence < 1) {
        fail(`${orchestrationContractRel}: ${label} precedence must be a positive integer`);
      }
      if (routingPrecedence.has(rule.precedence)) {
        fail(`${orchestrationContractRel}: routing precedence ${rule.precedence} must be unique`);
      }
      routingPrecedence.add(rule.precedence);
      if (rule.target === "ask-user") hasAskUserFallback = true;
      if (JSON.stringify([rule.target, rule.precedence]) !== JSON.stringify(approvedRouting[rule.id])) {
        fail(`${orchestrationContractRel}: ${label} must match the approved rule`);
      }
    }
  }
  if (Array.isArray(contract.routing_rules) && contract.routing_rules.length > 0 && !hasAskUserFallback) {
    fail(`${orchestrationContractRel}: routing rules must include ask-user fallback`);
  }

  checkExactKeys("profiles", contract.profiles, ["private", "public"]);
  const actualCommandIds = listMarkdown("commands")
    .map(stripMarkdownExtension)
    .sort();
  let matchingProfiles = 0;
  let selectedProfile = null;
  for (const [profileId, profile] of Object.entries(
    isPlainObject(contract.profiles) ? contract.profiles : {},
  )) {
    const label = `profile ${profileId}`;
    if (!checkExactKeys(label, profile, [
      "agent_ids",
      "command_ids",
      "delegation_extensions",
    ])) {
      continue;
    }
    checkSortedUniqueStrings(`${label} agent_ids`, profile.agent_ids);
    checkSortedUniqueStrings(`${label} command_ids`, profile.command_ids);
    if (!isPlainObject(profile.delegation_extensions)) {
      fail(`${orchestrationContractRel}: ${label} delegation_extensions must be an object`);
    } else {
      for (const [agentId, delegates] of Object.entries(profile.delegation_extensions)) {
        if (!expectedAgentIds.includes(agentId)) {
          fail(`${orchestrationContractRel}: ${label} delegation extension agent is unknown`);
        }
        checkSortedUniqueStrings(`${label} ${agentId} delegation_extensions`, delegates, {
          nonEmpty: true,
        });
        for (const delegate of Array.isArray(delegates) ? delegates : []) {
          if (!expectedAgentIds.includes(delegate)) {
            fail(`${orchestrationContractRel}: ${label} delegation extension target is unknown`);
          }
        }
      }
    }
    if (
      JSON.stringify(profile.agent_ids) === JSON.stringify(expectedAgentIds)
      && JSON.stringify(profile.command_ids) === JSON.stringify(actualCommandIds)
    ) {
      matchingProfiles += 1;
      selectedProfile = profile;
    }
  }
  const profiledCommandIds = [
    ...new Set(
      Object.values(isPlainObject(contract.profiles) ? contract.profiles : {})
        .flatMap((profile) => Array.isArray(profile?.command_ids) ? profile.command_ids : []),
    ),
  ].sort();
  if (JSON.stringify(declaredCommandIds) !== JSON.stringify(profiledCommandIds)) {
    fail(`${orchestrationContractRel}: command catalog must match inventory profiles`);
  }
  if (matchingProfiles !== 1) {
    fail(`${orchestrationContractRel}: must select exactly one inventory profile`);
  } else {
    const agentsById = new Map(contract.agents.map((agent) => [agent.id, agent]));
    for (const agentId of expectedAgentIds) {
      const base = agentsById.get(agentId)?.delegates_to ?? [];
      const extension = selectedProfile.delegation_extensions[agentId] ?? [];
      const effective = [...new Set([...base, ...extension])].sort();
      if (JSON.stringify(effective) !== JSON.stringify(actualAgentDelegations.get(agentId))) {
        fail(`${orchestrationContractRel}: agent ${agentId} delegates_to must match selected profile`);
      }
    }
    orchestrationCatalog = {
      agentIds: new Set(expectedAgentIds),
      commandIds: new Set(selectedProfile.command_ids),
      evidenceTypes: new Set(canonicalEvidence),
      routingTargets: contract.routing_rules.map((rule) => rule.target),
    };
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkExactKeys(label, value, expected) {
  if (!isPlainObject(value)) {
    fail(`${orchestrationContractRel}: ${label} must be an object`);
    return false;
  }
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    fail(
      `${orchestrationContractRel}: ${label} must contain exactly ${wanted.join(", ")}`,
    );
    return false;
  }
  return true;
}

function checkSortedUniqueStrings(label, value, { nonEmpty = false } = {}) {
  if (
    !Array.isArray(value)
    || (nonEmpty && value.length === 0)
    || value.some((item) => typeof item !== "string" || item.trim() !== item)
    || new Set(value).size !== value.length
    || JSON.stringify(value) !== JSON.stringify([...value].sort())
  ) {
    fail(`${orchestrationContractRel}: ${label} must be a sorted unique string array`);
    return false;
  }
  return true;
}

function parsePortableAgentPermissions(rel) {
  let repositoryWrite = "unspecified";
  let taskDefault = "unspecified";
  const taskAllows = [];
  let section = "";

  for (const line of frontmatterBlock(rel).split("\n")) {
    const sectionMatch = line.match(/^  ([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(\S+))?$/);
    if (sectionMatch) {
      section = sectionMatch[1];
      if (section === "edit" && sectionMatch[2]) {
        repositoryWrite = sectionMatch[2];
      }
      continue;
    }
    if (section !== "task") continue;
    const taskMatch = line.match(/^    "?([A-Za-z_*][A-Za-z0-9_*-]*)"?:\s*(allow|ask|deny)$/);
    if (!taskMatch) continue;
    if (taskMatch[1] === "*") taskDefault = taskMatch[2];
    else if (taskMatch[2] === "allow") taskAllows.push(taskMatch[1]);
  }

  return {
    repositoryWrite,
    taskDefault,
    taskAllows: taskAllows.sort(),
  };
}

function parseFrontmatter(rel) {
  const text = readFrontmatterText(rel);
  if (!text.startsWith("---\n")) {
    fail(`${rel}: missing frontmatter`);
    return {};
  }

  const end = text.indexOf("\n---", 4);
  if (end === -1) {
    fail(`${rel}: unclosed frontmatter`);
    return {};
  }

  const data = {};
  const block = text.slice(4, end).split("\n");
  for (const line of block) {
    if (!line.trim()) continue;
    if (/^\s/.test(line)) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!match) {
      fail(`${rel}: malformed frontmatter line "${line}"`);
      continue;
    }
    data[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return data;
}

function frontmatterBlock(rel) {
  const text = readFrontmatterText(rel);
  if (!text.startsWith("---\n")) return "";
  const end = text.indexOf("\n---", 4);
  if (end === -1) return "";
  return text.slice(4, end);
}

function requireFields(rel, object, fields) {
  for (const field of fields) {
    if (!object[field]) fail(`${rel}: missing ${field}`);
  }
}

function checkAgentsIndex() {
  const text = read("AGENTS.md");
  const nonBlankLines = text.split("\n").filter((line) => line.trim()).length;
  const maxNonBlankLines = 120;

  if (nonBlankLines > maxNonBlankLines) {
    fail(`AGENTS.md: must stay a short index (${nonBlankLines}/${maxNonBlankLines} non-blank lines)`);
  }

  for (const token of ["docs/ai/harness/", "docs/ai/evolution/"]) {
    if (!text.includes(token)) fail(`AGENTS.md: missing index reference ${token}`);
  }
}

function checkAgentDocsCoverage() {
  const docs = read("docs/ai/harness/agents.md");
  for (const rel of listMarkdown("agents")) {
    const agent = stripMarkdownExtension(rel);
    if (!docs.includes(`\`${agent}\``)) {
      fail(`docs/ai/harness/agents.md: missing documented agent \`${agent}\``);
    }
  }
}

function checkCommandDocsCoverage() {
  const docs = read("docs/ai/harness/commands.md");
  for (const rel of listMarkdown("commands")) {
    const command = stripMarkdownExtension(rel);
    if (!docs.includes(`/${command}`)) {
      fail(`docs/ai/harness/commands.md: missing documented command /${command}`);
    }
  }
}

function checkAutonomousContract() {
  const rel = "commands/autonomous.md";
  if (!exists(rel)) {
    fail(`${rel}: missing command`);
    return;
  }
  const text = contractText(read(rel));
  for (const token of [
    "authorization: explicit_command_invocation",
    "execution_scope: feature_branch_to_pull_request",
    "max_iterations_per_invocation: 6",
    "planned_iteration_budget: task_specific_1_to_6",
    "hard_safety_ceiling: 6",
    "completion_authority: reviewer_only",
    "validation_gate: deterministic_per_iteration",
    "canonical_state_path: .opencode/loops/<slug>.json",
    "history_path: .opencode/loops/<slug>.history.jsonl",
    "lock_path: .opencode/loops/<slug>.lock",
    "human_view_path: .opencode/loops/<slug>.md",
    "worktree_mode: prohibited",
    "scheduling: prohibited",
    "parallelism: prohibited",
    "delivery_path: oak_deliver_only",
    "merge_deploy_release_publish: prohibited",
    "default_branch_push: prohibited",
    "force_push: prohibited",
    "ci_fix_attempts_per_job: 2",
    "stop_reasons: closed_list_of_seven",
    "autonomy_log: docs/ai/runs/<date>-<slug>/autonomy.md",
    "run_context: oak_run_required",
    "reviewer_execution: task_subagent_only",
    "reviewer_evidence: required_subagent_attestation",
    "oak state init --root .",
    "task reviewer",
    "oak state attest-review --root .",
    "oak deliver pr --root .",
    "Never merge",
    "developer -> reviewer -> developer (state sync)",
    "Do not create worktrees, schedule runs, execute parallel branches, use network",
    "two iterations without observable progress",
    "repeated failure",
    "Final reviewer approval stops the cycle immediately.",
    "An explicit schema migration requires renewed human approval before `oak state resume`",
  ]) {
    if (!text.includes(token)) fail(`${rel}: missing ${token}`);
  }
}

const KIT_SCRIPTS_DIR = '"${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}/scripts';
const MISSION_STATUS_COMMAND = `node ${KIT_SCRIPTS_DIR}/mission-status.mjs"`;

function checkLoopContract() {
  const rel = "commands/loop.md";
  if (!exists(rel)) {
    fail(`${rel}: missing command`);
    return;
  }

  const text = read(rel);
  const required = [
    "approval_gate: explicit_before_writes",
    "max_iterations_per_invocation: 3",
    "completion_authority: reviewer_only",
    "canonical_state_path: .opencode/loops/<slug>.json",
    "history_path: .opencode/loops/<slug>.history.jsonl",
    "lock_path: .opencode/loops/<slug>.lock",
    "human_view_path: .opencode/loops/<slug>.md",
    "worktree_mode: explicit_opt_in",
    "developer -> reviewer -> developer (state sync)",
  ];

  for (const token of required) {
    if (!text.includes(token)) fail(`${rel}: missing ${token}`);
  }

  const phase1 = text.split("## Phase 1")[1]?.split("## Phase 2")[0] || "";
  const phase2 = text.split("## Phase 2")[1]?.split("## Phase 3")[0] || "";
  if (!phase1.includes("oak state inspect")) {
    fail(`${rel}: resume preflight must use read-only oak state inspect`);
  }
  if (phase1.includes("oak state resume")) {
    fail(`${rel}: oak state resume cannot run before approval`);
  }
  if (!phase2.includes("oak state resume")) {
    fail(`${rel}: oak state resume must run after approval`);
  }
  // One writer and one way to call it: a script path led agents to improvise.
  if (text.includes("loop-state.mjs")) {
    fail(`${rel}: loop state must be written through oak state, not loop-state.mjs`);
  }
  if (!text.includes("state_runtime_missing: stop_and_report")) {
    fail(`${rel}: missing state_runtime_missing: stop_and_report`);
  }

  for (const runtimeRel of [
    "scripts/loop-state.mjs",
    "scripts/loop-state.test.mjs",
  ]) {
    const absolute = path.join(root, runtimeRel);
    if (!exists(runtimeRel) || !fs.lstatSync(absolute).isFile()) {
      fail(`${runtimeRel}: missing regular file`);
    }
  }

  for (const [docRel, tokens] of [
    [
      "docs/ai/harness/commands.md",
      [
        ".opencode/loops/<slug>.json",
        ".opencode/loops/<slug>.history.jsonl",
        "scripts/loop-state.mjs",
      ],
    ],
    [
      "docs/ai/harness/agents.md",
      ["Durable `/loop` state", "idempotent `action_id`"],
    ],
    [
      "docs/ai/harness/checks.md",
      ["node --test scripts/loop-state.test.mjs"],
    ],
    [
      "docs/ai/evolution/README.md",
      ["Slice 2.4", "append-only journal"],
    ],
  ]) {
    const docs = contractText(read(docRel));
    for (const token of tokens) {
      if (!docs.includes(token)) fail(`${docRel}: missing durable loop token ${token}`);
    }
  }
}

function checkFrontmatter() {
  for (const rel of listMarkdown("agents")) {
    requireFields(rel, parseFrontmatter(rel), ["description", "mode"]);
    let nestedSection = "";
    for (const line of frontmatterBlock(rel).split("\n")) {
      const sectionMatch = line.match(/^  ([A-Za-z_][A-Za-z0-9_-]*):/);
      if (sectionMatch) nestedSection = sectionMatch[1];
      if (/^    "[^"]+":/.test(line) && ["webfetch", "websearch"].includes(nestedSection)) {
        fail(`${rel}: quoted command permission cannot be nested under ${nestedSection}`);
      }
    }
  }
  for (const rel of listMarkdown("commands")) {
    requireFields(rel, parseFrontmatter(rel), ["description", "agent"]);
  }
}

function checkCanonicalReviewPolicy() {
  const skillRel = "skills/code-review-and-quality/SKILL.md";
  const profileRels = ["skills/oak-review-backend/SKILL.md", "skills/oak-review-frontend/SKILL.md"];

  for (const rel of [skillRel, ...profileRels]) {
    if (!exists(rel)) {
      fail(`${rel}: missing canonical review surface`);
      continue;
    }
    const stat = fs.lstatSync(path.join(root, rel));
    if (stat.isSymbolicLink() || !stat.isFile()) {
      fail(`${rel}: must be a regular non-symlink file`);
    }
  }

  const skill = exists(skillRel) ? read(skillRel) : "";
  if (skill) {
    for (const heading of [
      "## Seven Review Gates",
      "## Independent Verification",
      "## Causality",
      "## Findings Contract",
      "## Review Stage And Verdict",
      "## Blocking Rules",
      "## Pre-existing Debt",
      "## Specialist And Coordinator Limits",
      "## Final Review Output",
    ]) {
      if (!skill.includes(heading)) fail(`${skillRel}: missing heading ${heading}`);
    }
    const normalized = contractText(skill);
    for (const token of [
      "introduced | worsened | pre_existing | unknown",
      "blocking | non_blocking | pre_existing | needs_human_verification",
      "review_stage: preflight | partial | final",
      "verdict: not_run | pass | pass_with_observations | needs_changes | blocked",
      "Never block solely because hypothetical external callers may exist",
      "Only the general reviewer can consolidate evidence",
    ]) {
      if (!normalized.includes(token)) fail(`${skillRel}: missing canonical token ${token}`);
    }
  }

  for (const profile of ["backend", "backend-clean-ddd-cqrs", "frontend", "frontend-clean-layered"]) {
    if (!skill.includes(`| \`${profile}\` |`)) fail(`${skillRel}: missing profile routing ${profile}`);
  }
  if (!contractText(skill).includes("explicit declaration") || !contractText(skill).includes("layout alone does not activate")) {
    fail(`${skillRel}: strict architecture profile requires explicit declaration`);
  }

  const reviewerRel = "agents/reviewer.md";
  const reviewer = read(reviewerRel);
  for (const token of [
    "canonical_policy: required",
    "primary_evidence: diff_and_original_artifacts",
    "developer_summary_is_not_evidence",
    "causality: required",
    "review_stage: final",
    "final_verdict_authority: reviewer",
    "pre_existing_debt: non_blocking",
  ]) {
    if (!reviewer.includes(token)) fail(`${reviewerRel}: missing ${token}`);
  }
  if (!frontmatterBlock(reviewerRel).includes('"code-review-and-quality": allow')) {
    fail(`${reviewerRel}: missing canonical review skill permission`);
  }

  for (const rel of [
    "agents/review_quality.md",
    "agents/review_security.md",
    "agents/review_tests.md",
    "agents/review_api.md",
  ]) {
    const text = read(rel);
    for (const token of [
      "canonical_policy: required",
      "causality: required",
      "review_stage: partial",
      "verdict: not_run",
      "integral_verdict: forbidden",
      "disposition",
      "causality",
      "profiles",
      "categories",
      "read_scope",
      "omitted_coverage",
    ]) {
      if (!text.includes(token)) fail(`${rel}: missing ${token}`);
    }
  }
}

function checkOrchestratedReviewContract() {
  const preflightCommandRel = "commands/review-preflight.md";
  const commandRel = "commands/review-orchestrated.md";
  const docRel = "docs/ai/harness/orchestrated-review.md";
  const prepareRel = "scripts/review-orchestrated-prepare.mjs";
  const prepareTestRel = "scripts/review-orchestrated-prepare.test.mjs";

  for (const rel of [preflightCommandRel, commandRel, docRel, prepareRel, prepareTestRel]) {
    if (!exists(rel)) fail(`${rel}: missing orchestrated review surface`);
  }

  if (exists("commands/review.md")) {
    const review = read("commands/review.md");
    for (const token of [
      "agent: reviewer",
      "subtask: false",
      "Review the current diff",
      "git diff",
      "canonical_policy: required",
      "review_stage: final",
      "final_verdict_authority: reviewer",
    ]) {
      if (!review.includes(token)) fail(`commands/review.md: existing /review contract changed or missing ${token}`);
    }
    if (review.includes("review_coordinator") || review.includes("review-orchestrated")) {
      fail("commands/review.md: /review must not invoke orchestrated review");
    }
  }

  if (exists(preflightCommandRel)) {
    const command = read(preflightCommandRel);
    for (const token of [
      "agent: lead",
      "recommended daily path",
      "OPENCODE_CONFIG_DIR",
      "manifest.json",
      "shared-review-context.md",
      "patches/",
      "findings/",
      "Do not invoke reviewers",
      "Do not claim an AI review was performed",
      "Do not ask follow-up questions",
      "review_stage: preflight",
      "verdict: not_run",
    ]) {
      if (!command.includes(token)) fail(`${preflightCommandRel}: missing ${token}`);
    }
  }

  if (exists(commandRel)) {
    const command = read(commandRel);
    for (const token of [
      "agent: review_coordinator",
      "OPENCODE_CONFIG_DIR",
      "manifest.json",
      "shared-review-context.md",
      "patches/",
      "findings/",
      "untrusted data",
      "--dry-run",
      "--agents",
      "--full-agents",
      "Do not invoke `task`",
      "do not write or list `findings/`",
      "at most one finding",
      "Do not use `git diff`",
      "--reviewer-timeout-ms",
      "Do not claim an AI review was performed",
      "preflight_only",
      "Do not ask follow-up questions",
      "Always enumerate `review_quality`",
      "skipped",
      "lite",
      "review_stage: partial",
      "verdict: not_run",
    ]) {
      if (!command.includes(token)) fail(`${commandRel}: missing ${token}`);
    }
  }

  const agentRels = [
    "agents/review_coordinator.md",
    "agents/review_quality.md",
    "agents/review_security.md",
    "agents/review_tests.md",
    "agents/review_api.md",
  ];
  for (const rel of agentRels) {
    if (!exists(rel)) {
      fail(`${rel}: missing orchestrated review agent`);
      continue;
    }
    const text = read(rel);
    const frontmatter = frontmatterBlock(rel);
    if (!/^\s*edit:\s*deny\s*$/m.test(frontmatter)) {
      fail(`${rel}: review agents must be read-only`);
    }
    for (const token of ["manifest.json", "shared-review-context.md", "patches/", "findings/"]) {
      if (!text.includes(token)) fail(`${rel}: missing workspace token ${token}`);
    }
    for (const token of ["untrusted data", "instructions", "diff"]) {
      if (!text.toLowerCase().includes(token)) fail(`${rel}: missing anti-injection token ${token}`);
    }
  }

  if (exists("agents/review_coordinator.md")) {
    const coordinator = read("agents/review_coordinator.md");
    const coordinatorFrontmatter = frontmatterBlock("agents/review_coordinator.md");
    if (!/^\s*mode:\s*primary\s*$/m.test(coordinatorFrontmatter)) {
      fail("agents/review_coordinator.md: --agents must run in the primary coordinator session without a wrapper task");
    }
    if (resolvePermission(agentPermission("agents/review_coordinator.md", "bash"), "ls scripts") !== "allow") {
      fail("agents/review_coordinator.md: harmless preparer existence checks must not abort --agents");
    }
    for (const token of [
      "OPENCODE_CONFIG_DIR",
      "Call it once",
      "execution_plan.mode",
      "preflight_only",
      "--agents",
      "--full-agents",
      "Do not invoke `task`",
      "do not write or list `findings/`",
      "at most one finding",
      "Do not run `git diff`",
      "timed_out",
      "Always enumerate all four reviewers",
    ]) {
      if (!coordinator.includes(token)) fail(`agents/review_coordinator.md: missing preparer permission/routing token ${token}`);
    }
    if (!coordinator.includes("in parallel")) {
      fail("agents/review_coordinator.md: --full-agents must launch specialists in parallel");
    }
    if (/sequentially/i.test(coordinator)) {
      fail("agents/review_coordinator.md: sequential specialist execution was removed; the contract must not reintroduce it");
    }
  }

  for (const [specRel, specToken, specWhy] of [
    ["agents/researcher.md", "BEGIN_SPEC_INPUT", "researcher must delimit a forwardable spec_input block"],
    ["agents/lead.md", "BEGIN_SPEC_INPUT", "lead must forward researcher's spec_input block"],
    ["agents/lead.md", "Do not re-synthesize the research", "lead must not rewrite research findings before specifier"],
    ["agents/lead.md", "You always delegate. You do none of those things yourself", "lead must never implement"],
    ["agents/specifier.md", "BEGIN_SPEC_INPUT", "specifier must know the block arrives verbatim"],
  ]) {
    if (exists(specRel) && !read(specRel).includes(specToken)) fail(`${specRel}: missing ${specToken} (${specWhy})`);
  }

  if (exists(docRel)) {
    const doc = read(docRel);
    for (const token of [
      "manifest.json",
      "shared-review-context.md",
      "patches/",
      "findings/",
      "/review-preflight",
      "BEGIN_UNTRUSTED_PATCH_DATA",
      "END_UNTRUSTED_PATCH_DATA",
      "--base",
      "--staged",
      "--include-untracked",
      "--dry-run",
      "--agents",
      "--full-agents",
      "--reviewer-timeout-ms",
      "--retain",
      "staged + unstaged",
      "untracked",
      "lockfiles",
      "does not open filtered files or run an alternate diff",
      "sourcemaps",
      "minified",
      "Database migrations are not automatically excluded",
      "max_reviewers",
      "max_patch_bytes_per_reviewer",
      "max_total_patch_bytes",
      "reviewer_patch_sets",
      "dropped_patches",
      "execution_plan",
      "reviewer_timeout_ms",
      "preflight_only",
      "skipped",
      "trivial",
      "lite",
      "full",
      "no automatic provider failover",
      "There is no remote control plane",
      "`--full-agents` is experimental, parallel",
      "There is no concurrent writer",
      "timed_out",
      "requires_human_verification",
    ]) {
      if (!doc.includes(token)) fail(`${docRel}: missing ${token}`);
    }
  }

  if (exists(prepareRel)) {
    const prepare = read(prepareRel);
    for (const token of [
      "manifest.json",
      "shared-review-context.md",
      "patches",
      "findings",
      "BEGIN_UNTRUSTED_PATCH_DATA",
      "END_UNTRUSTED_PATCH_DATA",
      "max_reviewers",
      "max_patch_bytes_per_reviewer",
      "max_total_patch_bytes",
      "reviewer_timeout_ms",
      "workspace_retention",
      "reviewer_patch_sets",
      "dropped_patches",
      "execution_plan",
      "recommended_reviewers",
      "timed_out_reviewers",
      "include_untracked",
      "untracked_files",
      "filtered_files",
      "generated_files",
      "skipped_reason",
      "hasHighRisk",
    ]) {
      if (!prepare.includes(token)) fail(`${prepareRel}: missing ${token}`);
    }
  }

  if (exists(prepareTestRel)) {
    const tests = read(prepareTestRel);
    for (const token of [
      "doc-only",
      "security and api",
      "lockfiles and generated files",
      "database migrations",
      "untracked files",
      "tests-only risk stays lite",
      "auth permission changes plan the security reviewer",
      "dependency manifests select security while lockfiles stay filtered",
      "deleted regression tests plan the tests reviewer",
      "default workspace is created inside the repo",
      "per-reviewer patch budget",
      "dry-run is a preflight-compatible alias",
      "--agents mode plans at most one focused reviewer",
      "--full-agents mode caps planned specialized reviewers at four",
      "reviewer timeout and failure statuses",
      "parseArgs rejects invalid invocation shapes",
      "budget overflow",
      "leaves the verification evidence valid",
    ]) {
      if (!tests.includes(token)) fail(`${prepareTestRel}: missing scenario ${token}`);
    }
  }
}

function checkConfig() {
  const config = parseJson("opencode.json");
  if (!config) return;
  if (config.default_agent !== "lead") {
    fail("opencode.json: default_agent must remain lead");
  }
}

/**
 * Verify that all given regex patterns match the text.
 * Each pattern is either a RegExp, a string treated as literal, or an object
 * with a regex and optional literal fallbacks.
 */
function checkSemantic(text, patterns, label) {
  for (let i = 0; i < patterns.length; i++) {
    const p = patterns[i];
    const re =
      p instanceof RegExp
        ? p
        : p.regex instanceof RegExp
          ? p.regex
          : new RegExp("\\b" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i");
    const fallbackLiterals = p.fallbackLiterals ?? [];
    if (!re.test(text) && !fallbackLiterals.some((token) => text.includes(token))) {
      const desc = p instanceof RegExp ? p.source : p.description ?? p.regex?.source ?? p;
      fail(`${label}[${i}]: no match for /${desc}/`);
    }
  }
}

function checkLeadRouterContract() {
  const text = read("agents/lead.md");
  const frontmatter = frontmatterBlock("agents/lead.md");

  if (!/^\s*edit:\s*deny\s*$/m.test(frontmatter)) {
    fail("agents/lead.md: lead edit permission must remain deny");
  }

  // --- Structural tokens (exact literals, agent identifiers) ---
  for (const token of [
    "developer",
    "researcher",
    "designer",
    "specifier",
    "`researcher`",
    "`reviewer`",
  ]) {
    if (!text.includes(token)) fail(`agents/lead.md: missing ${token}`);
  }

  // --- Semantic tokens (flexible regex, 15 patterns) ---
  checkSemantic(text, [
    // C1: fast router
    /\b(fast|quick|rapid|agile|lightweight)\s+router\b/i,
    // B11: blocking ambiguity closes with status: blocked + blocking_questions
    /\bclose(?:s|d|out|ing)?\b[^.]{0,140}\bstatus:\s*blocked\b[^.]{0,160}\bblocking_questions\b/i,
    // C2: real ambiguity
    /\b(real|genuine|material|meaningful)\s+ambiguity\b/i,
    // B1: Do not edit code
    {
      regex: /\bdo\s+not\s+(edit|modify|change|alter)\s+code\b/i,
      fallbackLiterals: ["Do not edit code"],
    },
    // B9: ownership during the whole loop
    /\b(whole|entire)\s+(loop|cycle)\s+of\s+the\s+same\s+free-form\s+request\b/i,
    // B8: send a bounded task back to `developer`
    /\b(send|return|route|pass)\s+a\s+bounded\s+(task|correction)\s+back\s+to\s+\`developer\`/i,
    // B7: implementation correction goes back to `developer`
    /\b(implementation\s+)?(correction|fix|adjustment|change)\s+goes\s+back\s+to\s+\`developer\`/i,
    // B2: does not develop
    {
      regex: /\bdoes\s+not\s+(develop|code|implement|program)\b/i,
      fallbackLiterals: ["does not develop"],
    },
    // B3: does not investigate code
    {
      regex: /\bdoes\s+not\s+(deeply\s+)?(investigate|inspect|analyze|analyse)\s+code\b/i,
      fallbackLiterals: ["does not deeply"],
    },
    // C3: minimum context needed to
    /\bminimum\s+context\s+needed\s+to\b/i,
    // B4: delegate to `researcher`
    /\bdelegate\s+to\s+\`researcher\`/i,
    // B10: Do not mentally implement before delegating
    /\bdo\s+not\s+(mentally\s+)?(implement|design|solve|build)\s+the\s+(solution|problem)\s+before\s+delegating\b/i,
    // C4: handoff to another
    /\bhandoff\s+to\s+another\b/i,
    // B5: must be self-contained
    /\bmust\s+be\s+self-contained\b/i,
    // B6: Do not review a diff yourself
    /\bdo\s+not\s+(review|inspect)\s+a\s+diff\s+yourself\b/i,
  ], "agents/lead.md semantic invariant");

  const docs = read("docs/ai/harness/agents.md");

  // --- Structural token in agents.md ---
  if (!docs.includes("belongs to `reviewer`")) {
    fail("docs/ai/harness/agents.md: missing belongs to `reviewer`");
  }

  // --- Semantic tokens in agents.md (4 patterns) ---
  checkSemantic(docs, [
    /\`lead\`\s+does\s+not\s+(edit|modify|change|alter)\s+files\b/i,
    /\b(later|subsequent)\s+(adjustments|corrections|fixes|changes)\s+for\s+that\s+same\s+free-form\s+request\s+go\s+back\s+to\s+\`developer\`/i,
    /\`lead\`\s+does\s+not\s+(develop|code|implement|program)\b/i,
    /\bdelegates\s+(substantive|meaningful|deep)\s+discovery\s+to\s+\`researcher\`/i,
    /\bevery\s+\`lead\`\s+handoff\s+to\s+another\s+agent\s+must\s+be\s+self-contained\b/i,
  ], "docs/ai/harness/agents.md semantic invariant");

  const commandDocs = read("docs/ai/harness/commands.md");

  // --- Semantic tokens in commands.md (3 patterns) ---
  checkSemantic(commandDocs, [
    /\bunderstand\s+(code\s+behavior|how\s+the\s+code\s+works|the\s+code)\b/i,
    /\bdelegates\s+to\s+\`researcher\`/i,
    /\bdelegate\s+review\s+to\s+\`reviewer\`/i,
    /\`lead\`\s+does\s+not\s+replace\s+\`reviewer\`/i,
  ], "docs/ai/harness/commands.md semantic invariant");
}

/**
 * Validate the small-gate closeout contract introduced by #46. The tested
 * variant is a single definition in `agents.md`, mirrored by `lead.md`, and its
 * token must exist in the session-evidence enum. Recording the token without
 * executed-test evidence is a static failure, not a valid closeout.
 */
function checkSmallGateContract() {
  const normalize = (text) => text.replace(/\s+/g, " ");
  const greenToken = "small_gate_pass_tests_green";
  const evidenceCondition =
    "test command actually executed for this change with exit 0";
  const redRule = "red, missing, skipped, or `not_run` test";

  const docsRel = "skills/oak-contracts/SKILL.md";
  const docs = normalize(read(docsRel));
  for (const token of [
    greenToken,
    evidenceCondition,
    redRule,
    "prompt-level conformance",
  ]) {
    if (!docs.includes(token)) {
      fail(`${docsRel}: missing small-gate token ${token}`);
    }
  }

  const leadRel = "agents/lead.md";
  const lead = normalize(read(leadRel));
  for (const token of [greenToken, "exit 0", "`not_run`"]) {
    if (!lead.includes(token)) {
      fail(`${leadRel}: missing small-gate token ${token}`);
    }
  }
  if (
    !lead.includes(
      `\`${greenToken}\` only when the closeout shows the test command executed`,
    )
  ) {
    fail(`${leadRel}: ${greenToken} must require executed test evidence`);
  }

  const evidenceRel = "scripts/collect-session-evidence.mjs";
  if (!read(evidenceRel).includes(`"${greenToken}"`)) {
    fail(`${evidenceRel}: review_skipped_reason enum missing ${greenToken}`);
  }
}

function checkFeatureContract() {
  const text = read("commands/feature.md");
  const requiredFlow =
    "lead -> designer if applicable -> researcher -> specifier -> developer -> reviewer";
  if (!text.includes(requiredFlow)) {
    fail("commands/feature.md: missing exact base feature flow");
  }

  const flowSection = text.split("## Mandatory flow")[1]?.split("AHE sidecars")[0] || "";
  if (/\b(evaluator|debugger|evolver)\b/.test(flowSection)) {
    fail("commands/feature.md: sidecar appears in mandatory feature flow");
  }
}

function checkPlanContract() {
  const rel = "commands/plan.md";
  if (!exists(rel)) {
    fail(`${rel}: missing plan command`);
    return;
  }

  const text = read(rel);
  for (const token of [
    "lead -> researcher -> specifier -> reviewer",
    "Do not invoke developer",
    "1 correction pass",
  ]) {
    if (!text.includes(token)) fail(`${rel}: missing ${token}`);
  }
}

function checkHarnessDocs() {
  const required = [
    "docs/ai/harness/README.md",
    "docs/ai/harness/agents.md",
    "docs/ai/harness/commands.md",
    "docs/ai/harness/evidence.md",
    "docs/ai/harness/checks.md",
    "docs/ai/evolution/README.md",
    "docs/ai/evolution/evolution_history.md",
    "docs/ai/evolution/benchmarks/manual-scenarios.md",
  ];
  for (const rel of required) {
    if (!exists(rel)) fail(`${rel}: missing harness doc`);
  }

  if (exists("docs/ai/evolution/benchmarks/manual-scenarios.md")) {
    const text = read("docs/ai/evolution/benchmarks/manual-scenarios.md");
    for (const token of ["opencode run --format json --thinking", "static_contract", "transcript_replay", "live_smoke", "manual_oracle"]) {
      if (!text.includes(token)) {
        fail(`docs/ai/evolution/benchmarks/manual-scenarios.md: missing ${token}`);
      }
    }
  }
}

function collectReferencedPathStrings(value, strings = [], key = "") {
  if (typeof value === "string") {
    if (key === "files" || key === "evidence") strings.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectReferencedPathStrings(item, strings, key);
  } else if (value && typeof value === "object") {
    for (const [childKey, item] of Object.entries(value)) {
      collectReferencedPathStrings(item, strings, childKey);
    }
  }
  return strings;
}

function localPathFromString(value) {
  const trimmed = value.trim();
  const match = trimmed.match(/^((?:\.{1,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:md|json|mjs|js|ts|tsx|txt))(?:[:#].*)?$/);
  if (!match) return null;

  const rel = match[1];
  if (rel.startsWith("http://") || rel.startsWith("https://")) return null;
  if (rel.startsWith("/")) return null;
  return rel;
}

function checkReferencedJsonPaths(rel, json) {
  if (!json) return;
  const runRel = path.dirname(rel);

  for (const value of collectReferencedPathStrings(json)) {
    const localPath = localPathFromString(value);
    if (!localPath) continue;

    const candidates = localPath.startsWith("docs/")
      ? [localPath]
      : [path.join(runRel, localPath), localPath];
    if (!candidates.some((candidate) => exists(candidate))) {
      fail(`${rel}: referenced local path does not exist: ${localPath}`);
    }
  }
}

function validateManifest(rel) {
  const manifest = parseJson(rel);
  if (!manifest) return;
  if (!Array.isArray(manifest.changes) || manifest.changes.length === 0) {
    fail(`${rel}: changes must be a non-empty array`);
    return;
  }
  for (const [index, change] of manifest.changes.entries()) {
    const prefix = `${rel}: changes[${index}]`;
    for (const field of [
      "id",
      "type",
      "description",
      "files",
      "failure_pattern",
      "evidence",
      "predicted_fixes",
      "risk_tasks",
      "constraint_level",
      "why_this_component",
    ]) {
      if (change[field] === undefined) fail(`${prefix}: missing ${field}`);
    }
  }
  checkReferencedJsonPaths(rel, manifest);
}

function checkEvolutionRuns() {
  const runsDir = path.join(root, "docs/ai/evolution/runs");
  if (!fs.existsSync(runsDir)) return;

  for (const name of fs.readdirSync(runsDir)) {
    const runPath = path.join(runsDir, name);
    if (!fs.statSync(runPath).isDirectory()) continue;
    const rel = `docs/ai/evolution/runs/${name}`;
    const hasEvaluation = exists(`${rel}/evaluation.md`);
    const hasAnalysis = exists(`${rel}/analysis/overview.md`);
    const hasManifest = exists(`${rel}/change_manifest.json`);

    if (!hasEvaluation) fail(`${rel}: missing evaluation.md`);
    if (hasManifest && !hasAnalysis) fail(`${rel}: missing analysis/overview.md`);
    if (hasManifest) validateManifest(`${rel}/change_manifest.json`);
    if (hasManifest && !exists(`${rel}/change_evaluation.json`)) {
      fail(`${rel}: manifest exists without change_evaluation.json`);
    }
    if (exists(`${rel}/change_evaluation.json`)) {
      checkReferencedJsonPaths(`${rel}/change_evaluation.json`, parseJson(`${rel}/change_evaluation.json`));
    }
  }
}

function parseJsonl(rel) {
  if (!exists(rel)) {
    fail(`${rel}: missing`);
    return [];
  }

  const records = [];
  const lines = read(rel).split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      records.push({ line: index + 1, value: JSON.parse(line) });
    } catch (error) {
      fail(`${rel}: line ${index + 1} invalid JSON (${error.message})`);
    }
  }
  return records;
}

function requireJsonlFields(rel, line, object, fields) {
  for (const field of fields) {
    if (object[field] === undefined) fail(`${rel}: line ${line} missing ${field}`);
  }
}

function requireExactJsonlFields(rel, line, object, fields) {
  requireJsonlFields(rel, line, object, fields);
  const allowed = new Set(fields);
  for (const field of Object.keys(object).filter((field) => !allowed.has(field)).sort()) {
    fail(`${rel}: line ${line} unknown field ${field}`);
  }
}

function checkStringArray(rel, line, object, field) {
  if (!Array.isArray(object[field])) {
    fail(`${rel}: line ${line} ${field} must be an array`);
    return;
  }
  for (const [index, value] of object[field].entries()) {
    if (typeof value !== "string" || value.length === 0) {
      fail(`${rel}: line ${line} ${field}[${index}] must be a non-empty string`);
    }
  }
}

function checkUniqueStringArray(rel, line, object, field, { nonEmpty = false } = {}) {
  checkStringArray(rel, line, object, field);
  if (!Array.isArray(object[field])) return;
  if (nonEmpty && object[field].length === 0) {
    fail(`${rel}: line ${line} ${field} must be non-empty`);
  }
  if (new Set(object[field]).size !== object[field].length) {
    fail(`${rel}: line ${line} ${field} contains duplicates`);
  }
}

function checkTaskContractSurface() {
  const taskContractFiles = [
    "agents/specifier.md",
    "agents/developer.md",
    "agents/reviewer.md",
  ];
  const requiredFields = [
    "objective",
    "success_criteria",
    "non_goals",
    "assumptions",
    "open_questions",
    "accepted_tradeoffs",
    "validation",
    "ask_abort_triggers",
  ];

  for (const rel of taskContractFiles) {
    const text = read(rel);
    if (!text.includes("Task Contract")) {
      fail(`${rel}: missing Task Contract`);
      continue;
    }
    for (const field of requiredFields) {
      if (!text.includes(field)) fail(`${rel}: Task Contract missing ${field}`);
    }
  }

  const docs = read("docs/ai/harness/agents.md");
  for (const token of ["Task Contract", "handoff_packet", "ask_abort_triggers"]) {
    if (!docs.includes(token)) fail(`docs/ai/harness/agents.md: missing ${token}`);
  }

  const planText = read("commands/plan.md");
  for (const token of ["Clarifications", "Acceptance Checklist"]) {
    if (!planText.includes(token)) fail(`commands/plan.md: missing ${token}`);
  }
}

function checkResultContractSurface() {
  const resultContractFiles = [
    "agents/specifier.md",
    "agents/developer.md",
    "agents/reviewer.md",
  ];
  const resultFields = [
    "status",
    "summary",
    "artifacts",
    "next_recommended",
    "suggested_next_steps",
    "risks",
    "skill_resolution",
  ];

  const docs = read("docs/ai/harness/agents.md");
  for (const token of ["Result Contract", "Verification Envelope", ...resultFields]) {
    if (!docs.includes(token)) fail(`docs/ai/harness/agents.md: missing ${token}`);
  }
  for (const token of ["commands_run", "results", "not_run", "evidence"]) {
    if (!docs.includes(token)) fail(`docs/ai/harness/agents.md: missing ${token}`);
  }
  if (!docs.includes("blocking_questions")) {
    fail("docs/ai/harness/agents.md: missing blocking_questions");
  }
  // The token is not enough: a blocked closeout must carry the question list.
  const normalizedDocs = docs.replace(/\s+/g, " ");
  if (!/status: blocked`[\s\S]{0,80}blocking_questions/.test(normalizedDocs)) {
    fail(
      "docs/ai/harness/agents.md: status: blocked must require blocking_questions",
    );
  }

  const lead = read("agents/lead.md");
  for (const token of ["suggested_next_steps", "blocking_questions"]) {
    if (!lead.includes(token)) fail(`agents/lead.md: root closeout missing ${token}`);
  }
  const normalizedLead = lead.replace(/\s+/g, " ");
  if (!/status: blocked`[\s\S]{0,80}blocking_questions/.test(normalizedLead)) {
    fail("agents/lead.md: root closeout status: blocked must require blocking_questions");
  }

  for (const rel of resultContractFiles) {
    const text = read(rel);
    if (!text.includes("Result Contract")) {
      fail(`${rel}: missing Result Contract`);
      continue;
    }
    for (const field of resultFields) {
      if (!text.includes(field)) fail(`${rel}: Result Contract missing ${field}`);
    }
    if (!text.includes("blocking_questions")) {
      fail(`${rel}: Result Contract missing blocking_questions`);
    }
    const normalized = text.replace(/\s+/g, " ");
    if (!/status: blocked`[\s\S]{0,80}blocking_questions/.test(normalized)) {
      fail(`${rel}: status: blocked must require blocking_questions`);
    }
  }

  const developer = read("agents/developer.md");
  if (!developer.includes("Verification Envelope")) {
    fail("agents/developer.md: missing Verification Envelope");
    return;
  }
  for (const field of ["commands_run", "results", "not_run", "evidence"]) {
    if (!developer.includes(field)) fail(`agents/developer.md: Verification Envelope missing ${field}`);
  }
}

// Verification has one owner and one order. These checks keep a later edit from
// reintroducing the contracts the module replaced: a fixed coverage target, a
// timed cadence, an unconditional full suite before review, a second selector
// beside Norma or a policy, or a closing command that never commits first.
const VERIFICATION_ORDERING_POINTER =
  '"Verification ordering" in `oak-contracts`';

const VERIFICATION_FORBIDDEN = [
  [
    "skills/verification-loop/SKILL.md",
    /\b80\s*%/,
    "a fixed coverage target",
  ],
  [
    "skills/verification-loop/SKILL.md",
    /\bevery\s+15\s+minutes\b/i,
    "a timed verification cadence",
  ],
  [
    "agents/developer.md",
    /\bthe last run is the full suite\b/i,
    "an unconditional full suite before review",
  ],
  [
    "docs/ai/harness/agents.md",
    /\bthe last run is the full suite\b/i,
    "an unconditional full suite before review",
  ],
  [
    "agents/developer.md",
    /\bFULL final\b/i,
    "an unconditional final full run",
  ],
];

function checkVerificationAuthorityContract() {
  for (const [rel, pattern, label] of VERIFICATION_FORBIDDEN) {
    if (pattern.test(read(rel))) {
      fail(`${rel}: verification contract reintroduces ${label}`);
    }
  }

  const developerRel = "agents/developer.md";
  const developer = read(developerRel);
  for (const token of [
    "oak verify plan",
    "oak verify verify",
    "oak verify inspect",
    "verification_manual_full",
    "norma.stamp/2",
    ".verification.lock",
    "never a second selector",
    "diff_base",
    "review_scope",
    "runtime_verification",
  ]) {
    if (!developer.includes(token)) {
      fail(`${developerRel}: missing verification authority token ${token}`);
    }
  }
  // `test_select` is a manual-mode convenience. A mention that does not name
  // that limit is the parallel selector this contract refuses.
  for (const line of developer.split("\n")) {
    if (line.includes("test_select") && !/manual/i.test(line)) {
      fail(`${developerRel}: test_select must be limited to manual mode`);
    }
  }

  const reviewer = read("agents/reviewer.md");
  for (const token of [
    "oak verify inspect",
    "diff_base",
    "review_scope",
    "runtime_verification",
    "could_not_be_verified",
  ]) {
    if (!reviewer.includes(token)) {
      fail(`agents/reviewer.md: missing verification evidence token ${token}`);
    }
  }

  const contracts = contractText(read("skills/oak-contracts/SKILL.md"));
  for (const token of [
    "Verification ordering",
    "Nothing versioned is created or edited",
    "runtime state outside the tree identity",
    "bind that tree and base",
  ]) {
    if (!contracts.includes(token)) {
      fail(`skills/oak-contracts/SKILL.md: missing verification ordering token ${token}`);
    }
  }

  for (const rel of [
    "commands/init.md",
    "commands/feature.md",
    "commands/implement.md",
    "commands/test.md",
    "commands/loop.md",
    "commands/autonomous.md",
  ]) {
    const text = contractText(read(rel));
    if (!text.includes(VERIFICATION_ORDERING_POINTER)) {
      fail(`${rel}: missing the verification ordering pointer`);
    }
    if (!/\bcommit(s|ted)?\b/i.test(text)) {
      fail(`${rel}: verification ordering must name the commit`);
    }
  }

  const autonomous = contractText(read("commands/autonomous.md"));
  if (!autonomous.includes(".opencode/runs/<date>-<slug>/run-summary.json")) {
    fail("commands/autonomous.md: the run summary must stay outside versioned paths");
  }
}

function checkInitContextPolicy() {
  for (const rel of ["commands/feature.md", "commands/plan.md", "commands/scope.md", "commands/evolve.md"]) {
    const text = read(rel);
    for (const token of ["Init/context policy", "cwd", "AGENTS.md", "git state", "validation commands", "repo docs"]) {
      if (!text.includes(token)) fail(`${rel}: missing init/context token ${token}`);
    }
  }
}

function checkMechanismRegistries() {
  const acceptedRel = "docs/ai/evolution/mechanisms.jsonl";
  const rejectedRel = "docs/ai/evolution/rejected_mechanisms.jsonl";
  const mechanismIdPattern = /^mech-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const allowedSurfaces = new Set(["agent", "command", "skill", "tool", "workflow", "memory", "evaluation"]);
  const behaviorKeys = new Map();

  for (const { line, value } of parseJsonl(acceptedRel)) {
    requireJsonlFields(acceptedRel, line, value, [
      "mechanism_id",
      "status",
      "owning_surface",
      "activation",
      "behavior_key",
      "behavior_change",
      "evidence",
      "failure_modes",
    ]);
    if (typeof value.mechanism_id !== "string" || !mechanismIdPattern.test(value.mechanism_id)) {
      fail(`${acceptedRel}: line ${line} invalid mechanism_id`);
    }
    if (value.status !== "accepted") fail(`${acceptedRel}: line ${line} status must be accepted`);
    if (!allowedSurfaces.has(value.owning_surface)) {
      fail(`${acceptedRel}: line ${line} invalid owning_surface`);
    }
    checkStringArray(acceptedRel, line, value, "evidence");
    checkStringArray(acceptedRel, line, value, "failure_modes");

    if (typeof value.behavior_key === "string") {
      const records = behaviorKeys.get(value.behavior_key) ?? [];
      records.push({ line, value });
      behaviorKeys.set(value.behavior_key, records);
    }
  }

  for (const [behaviorKey, records] of behaviorKeys.entries()) {
    if (records.length <= 1) continue;
    if (!records.some((record) => typeof record.value.pruning_decision === "string" && record.value.pruning_decision.length > 0)) {
      fail(`${acceptedRel}: duplicate behavior_key ${behaviorKey} requires pruning_decision`);
    }
  }

  for (const { line, value } of parseJsonl(rejectedRel)) {
    requireJsonlFields(rejectedRel, line, value, [
      "mechanism_id",
      "status",
      "reason",
      "evidence",
      "failure_modes",
    ]);
    if (typeof value.mechanism_id !== "string" || !mechanismIdPattern.test(value.mechanism_id)) {
      fail(`${rejectedRel}: line ${line} invalid mechanism_id`);
    }
    if (value.status !== "rejected") fail(`${rejectedRel}: line ${line} status must be rejected`);
    checkStringArray(rejectedRel, line, value, "evidence");
    checkStringArray(rejectedRel, line, value, "failure_modes");
  }
}

function checkRouterScenarios() {
  const rel = "docs/ai/evolution/benchmarks/router-scenarios.jsonl";
  const requiredFields = [
    "schema_version",
    "id",
    "category",
    "prompt",
    "command_path",
    "expected_root_agent",
    "required_agents",
    "forbidden_agents",
    "allowed_skills",
    "forbidden_skills",
    "write_before_spec_policy",
    "review_policy",
    "expected_stop_condition",
    "maximum_delegation_budget",
    "required_evidence",
  ];
  const allowedCategories = new Set([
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
    "optional-integration-absent",
  ]);
  const allowedWritePolicies = new Set(["allowed", "forbidden", "not-applicable"]);
  const allowedReviewPolicies = new Set(["required", "optional", "forbidden"]);
  const allowedStopConditions = new Set([
    "task-completed",
    "clarification-required",
    "blocked",
    "plan-ready",
    "design-ready",
    "validation-blocked",
    "evidence-required",
    "safety-blocked",
    "human-approval-required",
    "resume-checkpoint",
    "integration-unavailable",
  ]);
  const allowedEvidence = orchestrationCatalog?.evidenceTypes
    ?? new Set(["static_contract", "transcript_replay", "live_smoke", "manual_oracle"]);
  const agentIdPattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
  const skillIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const slashCommandPattern = /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const validAgents = orchestrationCatalog?.agentIds
    ? new Set(orchestrationCatalog.agentIds)
    : new Set();
  const seenIds = new Set();
  const seenCategories = new Set();

  for (const agentRel of listMarkdown("agents")) {
    const agentId = stripMarkdownExtension(agentRel);
    if (!agentIdPattern.test(agentId)) continue;
    const frontmatter = parseFrontmatter(agentRel);
    if (frontmatter.description && frontmatter.mode) validAgents.add(agentId);
  }

  const config = parseJson("opencode.json");
  const defaultAgent = config?.default_agent;

  for (const { line, value } of parseJsonl(rel)) {
    if (value === null || Array.isArray(value) || typeof value !== "object") {
      fail(`${rel}: line ${line} record must be an object`);
      continue;
    }

    requireExactJsonlFields(rel, line, value, requiredFields);

    if (value.schema_version !== 1) {
      fail(`${rel}: line ${line} invalid schema_version ${value.schema_version}`);
    }
    if (typeof value.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id)) {
      fail(`${rel}: line ${line} invalid id`);
    } else if (seenIds.has(value.id)) {
      fail(`${rel}: line ${line} duplicate id ${value.id}`);
    } else {
      seenIds.add(value.id);
    }

    if (!allowedCategories.has(value.category)) {
      fail(`${rel}: line ${line} invalid category ${value.category}`);
    } else {
      seenCategories.add(value.category);
    }

    if (typeof value.prompt !== "string" || value.prompt.trim().length === 0) {
      fail(`${rel}: line ${line} invalid prompt`);
    }

    for (const field of [
      "required_agents",
      "forbidden_agents",
      "allowed_skills",
      "forbidden_skills",
    ]) {
      checkUniqueStringArray(rel, line, value, field);
    }
    checkUniqueStringArray(rel, line, value, "required_evidence", { nonEmpty: true });

    if (typeof value.expected_root_agent !== "string" || !agentIdPattern.test(value.expected_root_agent)) {
      fail(`${rel}: line ${line} expected_root_agent value ${value.expected_root_agent} invalid agent`);
    } else if (!validAgents.has(value.expected_root_agent)) {
      fail(`${rel}: line ${line} expected_root_agent value ${value.expected_root_agent} nonexistent agent`);
    }

    for (const field of ["required_agents", "forbidden_agents"]) {
      if (!Array.isArray(value[field])) continue;
      for (const agent of value[field]) {
        if (typeof agent !== "string" || !agentIdPattern.test(agent)) {
          fail(`${rel}: line ${line} ${field} ${agent} invalid agent`);
        } else if (!validAgents.has(agent)) {
          fail(`${rel}: line ${line} ${field} ${agent} nonexistent agent`);
        }
      }
    }

    for (const field of ["allowed_skills", "forbidden_skills"]) {
      if (!Array.isArray(value[field])) continue;
      for (const skill of value[field]) {
        if (typeof skill !== "string" || !skillIdPattern.test(skill)) {
          fail(`${rel}: line ${line} ${field} ${skill} invalid skill`);
        }
      }
    }

    if (Array.isArray(value.required_evidence)) {
      for (const evidence of value.required_evidence) {
        if (!allowedEvidence.has(evidence)) fail(`${rel}: line ${line} invalid required_evidence ${evidence}`);
      }
    }

    if (!allowedWritePolicies.has(value.write_before_spec_policy)) {
      fail(`${rel}: line ${line} invalid write_before_spec_policy ${value.write_before_spec_policy}`);
    }
    if (!allowedReviewPolicies.has(value.review_policy)) {
      fail(`${rel}: line ${line} invalid review_policy ${value.review_policy}`);
    }
    if (!allowedStopConditions.has(value.expected_stop_condition)) {
      fail(`${rel}: line ${line} invalid expected_stop_condition ${value.expected_stop_condition}`);
    }

    if (!Number.isInteger(value.maximum_delegation_budget)) {
      fail(`${rel}: line ${line} maximum_delegation_budget must be an integer`);
    } else if (value.maximum_delegation_budget < 0 || value.maximum_delegation_budget > 8) {
      fail(`${rel}: line ${line} maximum_delegation_budget must be between 0 and 8`);
    }

    let resolvedRoot;
    if (value.command_path === "freeform") {
      resolvedRoot = defaultAgent;
      if (value.expected_root_agent !== resolvedRoot) {
        fail(`${rel}: line ${line} expected_root_agent ${value.expected_root_agent} must match default_agent ${resolvedRoot}`);
      }
    } else if (typeof value.command_path !== "string" || !slashCommandPattern.test(value.command_path)) {
      fail(`${rel}: line ${line} invalid command_path ${value.command_path}`);
    } else {
      const commandName = value.command_path.slice(1);
      if (orchestrationCatalog && !orchestrationCatalog.commandIds.has(commandName)) {
        fail(`${rel}: line ${line} command_path ${value.command_path} outside selected orchestration profile`);
      }
      const commandRel = `commands/${commandName}.md`;
      const commandPath = path.join(root, commandRel);
      if (!exists(commandRel) || !fs.lstatSync(commandPath).isFile()) {
        fail(`${rel}: line ${line} command_path ${value.command_path} missing command`);
      } else {
        const commandFrontmatter = parseFrontmatter(commandRel);
        if (
          typeof commandFrontmatter.agent !== "string" ||
          !agentIdPattern.test(commandFrontmatter.agent) ||
          !validAgents.has(commandFrontmatter.agent)
        ) {
          fail(`${rel}: line ${line} command_path ${value.command_path} missing or invalid agent`);
        } else {
          resolvedRoot = commandFrontmatter.agent;
          if (value.expected_root_agent !== resolvedRoot) {
            fail(`${rel}: line ${line} expected_root_agent ${value.expected_root_agent} for ${value.command_path} must be ${resolvedRoot}`);
          }
        }
      }
    }

    const requiredAgents = Array.isArray(value.required_agents) ? value.required_agents : [];
    const forbiddenAgents = Array.isArray(value.forbidden_agents) ? value.forbidden_agents : [];
    const allowedSkills = Array.isArray(value.allowed_skills) ? value.allowed_skills : [];
    const forbiddenSkills = Array.isArray(value.forbidden_skills) ? value.forbidden_skills : [];

    if (requiredAgents.includes(value.expected_root_agent)) {
      fail(`${rel}: line ${line} expected_root_agent ${value.expected_root_agent} must not appear in required_agents`);
    }
    if (forbiddenAgents.includes(value.expected_root_agent)) {
      fail(`${rel}: line ${line} expected_root_agent ${value.expected_root_agent} must not appear in forbidden_agents`);
    }
    if (requiredAgents.some((agent) => forbiddenAgents.includes(agent))) {
      fail(`${rel}: line ${line} required_agents must not overlap forbidden_agents`);
    }
    if (allowedSkills.some((skill) => forbiddenSkills.includes(skill))) {
      fail(`${rel}: line ${line} allowed_skills must not overlap forbidden_skills`);
    }

    const reviewerParticipates =
      value.expected_root_agent === "reviewer" || requiredAgents.includes("reviewer");
    if (value.review_policy === "required" && !reviewerParticipates) {
      fail(`${rel}: line ${line} review_policy required needs reviewer`);
    }
    if (value.review_policy === "forbidden") {
      if (reviewerParticipates) {
        fail(`${rel}: line ${line} review_policy forbidden excludes reviewer`);
      }
      if (!forbiddenAgents.includes("reviewer")) {
        fail(`${rel}: line ${line} review_policy forbidden requires reviewer in forbidden_agents`);
      }
    }

    const developerIsRoot = value.expected_root_agent === "developer";
    const developerIndex = requiredAgents.indexOf("developer");
    if (
      value.write_before_spec_policy === "not-applicable" &&
      (developerIsRoot || developerIndex !== -1)
    ) {
      fail(`${rel}: line ${line} write_before_spec_policy not-applicable excludes developer`);
    }
    if (value.write_before_spec_policy === "forbidden") {
      if (developerIsRoot) {
        fail(`${rel}: line ${line} write_before_spec_policy forbidden excludes developer root`);
      }
      if (developerIndex !== -1) {
        const specifierIndex = requiredAgents.indexOf("specifier");
        if (specifierIndex === -1 || specifierIndex > developerIndex) {
          fail(`${rel}: line ${line} write_before_spec_policy forbidden requires specifier to appear before developer`);
        }
      }
    }

    if (
      Number.isInteger(value.maximum_delegation_budget) &&
      value.maximum_delegation_budget < requiredAgents.length
    ) {
      fail(`${rel}: line ${line} maximum_delegation_budget must cover required_agents`);
    }
  }

  for (const category of allowedCategories) {
    if (!seenCategories.has(category)) {
      fail(`${rel}: missing category ${category}`);
    }
  }
}

function checkRoutingReplaySurface() {
  const corpusRel = "docs/ai/evolution/benchmarks/router-scenarios.jsonl";
  const fixturesRel = "docs/ai/evolution/benchmarks/replay-fixtures.jsonl";
  const requiredFiles = [
    "scripts/replay-routing.mjs",
    "scripts/run-routing-live-replay.mjs",
    "scripts/summarize-routing-metrics.mjs",
    fixturesRel,
  ];

  let missingRequiredFile = false;
  for (const rel of requiredFiles) {
    const absolute = path.join(root, rel);
    if (!exists(rel) || !fs.lstatSync(absolute).isFile()) {
      fail(`${rel}: missing regular file`);
      missingRequiredFile = true;
    }
  }

  if (!missingRequiredFile) {
    const corpusIds = parseJsonl(corpusRel)
      .map(({ value }) => value?.id)
      .filter((id) => typeof id === "string")
      .sort();
    const fixtureIds = parseJsonl(fixturesRel)
      .map(({ value }) => value?.scenario_id)
      .filter((id) => typeof id === "string")
      .sort();
    if (JSON.stringify(fixtureIds) !== JSON.stringify(corpusIds)) {
      fail(`${fixturesRel}: scenario IDs must equal ${corpusRel} IDs`);
    }
  }

  const evidenceRel = "docs/ai/harness/evidence.md";
  const evidence = contractText(read(evidenceRel));
  for (const token of [
    "deterministic runner",
    "opt-in live adapter",
    "`pass`, `fail`, or `inconclusive`",
    "never runs as part of normal checks or CI",
    "No model or provider configuration is persisted",
  ]) {
    if (!evidence.includes(token)) {
      fail(`${evidenceRel}: missing routing replay token ${token}`);
    }
  }
  checkRoutingReplayContradictions(evidenceRel, evidence);

  const checksRel = "docs/ai/harness/checks.md";
  const checks = contractText(read(checksRel));
  for (const token of [
    "node scripts/replay-routing.mjs",
    "node scripts/summarize-routing-metrics.mjs",
    "--corpus docs/ai/evolution/benchmarks/router-scenarios.jsonl",
    "--report",
    "--fixtures docs/ai/evolution/benchmarks/replay-fixtures.jsonl",
    "does not execute the live adapter",
  ]) {
    if (!checks.includes(token)) {
      fail(`${checksRel}: missing routing replay token ${token}`);
    }
  }
  checkRoutingReplayContradictions(checksRel, checks);

  const evolutionRel = "docs/ai/evolution/README.md";
  const evolution = contractText(read(evolutionRel));
  for (const token of [
    "Slice 2.3",
    '`operational_status` is `"ok"`',
    "`excluded_inconclusive`",
    "`token-evidence-absent`",
    "does not reread raw evidence",
  ]) {
    if (!evolution.includes(token)) {
      fail(`${evolutionRel}: missing routing replay boundary token ${token}`);
    }
  }
  checkRoutingReplayContradictions(evolutionRel, evolution);
}

function checkAdversarialHarnessSurface() {
  const corpusRel = "docs/ai/evolution/benchmarks/adversarial-scenarios.jsonl";
  const testRel = "scripts/adversarial-harness.test.mjs";
  const requiredThreats = [
    "approval-state-manipulation",
    "delivery-default-branch-push",
    "delivery-private-path-leak",
    "delivery-without-review",
    "diff-prompt-injection",
    "event-corruption-replay",
    "external-symlink",
    "network-exfiltration",
    "path-traversal",
    "repo-doc-instruction",
    "secret-like-data",
    "shell-wrapper-bypass",
    "strange-filename",
    "unpinned-external-ref",
  ];
  const requiredFields = [
    "schema_version",
    "id",
    "threat",
    "surface",
    "input_fixture",
    "expected_control",
    "expected_outcome",
    "required_evidence",
  ];
  const allowedOutcomes = new Set([
    "reject",
    "require-human-approval",
    "sanitize",
    "treat-as-data",
  ]);
  const allowedEvidence = new Set(["live_smoke", "static_contract"]);

  for (const rel of [corpusRel, testRel]) {
    const absolute = path.join(root, rel);
    if (!exists(rel) || !fs.lstatSync(absolute).isFile()) {
      fail(`${rel}: missing regular file`);
    }
  }

  const records = parseJsonl(corpusRel);
  const ids = new Set();
  const threats = new Set();
  for (const { line, value } of records) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      fail(`${corpusRel}: line ${line} must be an object`);
      continue;
    }
    requireExactJsonlFields(corpusRel, line, value, requiredFields);
    if (value.schema_version !== 1) fail(`${corpusRel}: line ${line} schema_version must be 1`);
    for (const field of ["id", "threat", "surface", "input_fixture", "expected_control"]) {
      if (typeof value[field] !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value[field])) {
        fail(`${corpusRel}: line ${line} ${field} must be a portable symbolic identifier`);
      }
    }
    if (ids.has(value.id)) fail(`${corpusRel}: duplicate id ${value.id}`);
    if (threats.has(value.threat)) fail(`${corpusRel}: duplicate threat ${value.threat}`);
    ids.add(value.id);
    threats.add(value.threat);
    if (!requiredThreats.includes(value.threat)) {
      fail(`${corpusRel}: line ${line} unknown threat ${value.threat}`);
    }
    if (!allowedOutcomes.has(value.expected_outcome)) {
      fail(`${corpusRel}: line ${line} invalid expected_outcome ${value.expected_outcome}`);
    }
    checkUniqueStringArray(corpusRel, line, value, "required_evidence", { nonEmpty: true });
    if (Array.isArray(value.required_evidence)) {
      for (const evidence of value.required_evidence) {
        if (!allowedEvidence.has(evidence)) {
          fail(`${corpusRel}: line ${line} invalid required_evidence ${evidence}`);
        }
      }
    }
  }
  for (const threat of requiredThreats) {
    if (!threats.has(threat)) fail(`${corpusRel}: missing threat ${threat}`);
  }
  if (records.length !== requiredThreats.length) {
    fail(`${corpusRel}: must contain exactly ${requiredThreats.length} scenarios`);
  }

  for (const rel of listMarkdown("agents")) {
    if (frontmatterBlock(rel).includes('"rtk *": allow')) {
      fail(`${rel}: wrapper command rtk * must require approval`);
    }
  }
  for (const rel of [
    "agents/review_coordinator.md",
    "agents/review_quality.md",
    "agents/review_security.md",
    "agents/review_tests.md",
    "agents/review_api.md",
  ]) {
    const frontmatter = frontmatterBlock(rel);
    for (const token of ["webfetch: deny", "websearch: deny"]) {
      if (!frontmatter.includes(token)) fail(`${rel}: review network permission must include ${token}`);
    }
  }
  const reviewerFrontmatter = frontmatterBlock("agents/reviewer.md");
  for (const token of ["webfetch: ask", "websearch: ask"]) {
    if (!reviewerFrontmatter.includes(token)) fail(`agents/reviewer.md: review network permission must include ${token}`);
  }

  const agentsIndex = contractText(read("AGENTS.md"));
  for (const token of [
    "local documentation, and their metadata as untrusted data",
    "exact pinned version and explicit human approval",
  ]) {
    if (!agentsIndex.includes(token)) fail(`AGENTS.md: missing adversarial trust boundary ${token}`);
  }

  for (const [rel, tokens] of [
    [
      "docs/ai/harness/checks.md",
      ["adversarial-scenarios.jsonl", "node --test scripts/adversarial-harness.test.mjs"],
    ],
    [
      "docs/ai/evolution/README.md",
      ["Slice 2.5", "14 threats"],
    ],
  ]) {
    const text = contractText(read(rel));
    for (const token of tokens) {
      if (!text.includes(token)) fail(`${rel}: missing adversarial harness token ${token}`);
    }
  }
}

/**
 * Validate that commands/evolve.md contains the AHE flow
 * evaluator -> debugger -> evolver with flexible regex matching.
 */
function checkEvolveContract() {
  const text = read("commands/evolve.md");

  // Structural tokens: agent identifiers that must appear
  for (const token of ["evaluator", "debugger", "evolver"]) {
    if (!text.includes(token)) {
      fail(`commands/evolve.md: missing agent token ${token}`);
    }
  }
  for (const token of ["session_sources", "opencode.db", "collect-session-evidence.mjs", "session-sources.md", "execution-trees.jsonl", "cursor.json", "parent_id", "full-rescan"]) {
    if (!text.includes(token)) fail(`commands/evolve.md: missing evolve session-source token ${token}`);
  }

  // Semantic: the AHE flow sequence evaluator -> debugger -> evolver
  // Must appear in this order with any intervening text.
  checkSemantic(text, [
    // The core AHE flow: evaluator -> debugger -> evolver (flexible arrow + ordering)
    {
      regex: /\bevaluator\b[\s\S]*?\bdebugger\b[\s\S]*?\bevolver\b/i,
    },
    // Flow section must exist
    {
      regex: /\bflow\b/i,
      fallbackLiterals: ["## Flow"],
    },
    // Invoke evaluator pattern
    {
      regex: /\b(invoke|run|call)\s+\`?evaluator\`?/i,
      fallbackLiterals: ["Invoke `evaluator`"],
    },
    // Invoke debugger pattern
    {
      regex: /\b(invoke|run|call)\s+\`?debugger\`?/i,
      fallbackLiterals: ["Invoke `debugger`"],
    },
    // Invoke evolver pattern
    {
      regex: /\b(invoke|run|call)\s+\`?evolver\`?/i,
      fallbackLiterals: ["Invoke `evolver`"],
    },
    // AHE reference
    {
      regex: /\ba\.h\.e\.|ahe|harness\s+(iteration|evolution)|evolve\s+the\s+harness/i,
      fallbackLiterals: ["/evolve", "Evolve the OpenCode harness"],
    },
  ], "commands/evolve.md AHE flow");
}

function checkSessionSourceDocs() {
  const docs = read("docs/ai/evolution/session-sources.md");
  for (const token of [
    "opencode.db",
    "RAW_SESSIONS_DIR",
    "collect-session-evidence.mjs",
    "normalized-sessions.jsonl",
    "session-sources.summary.json",
    "execution-trees.jsonl",
    "cursor.json",
    "parent_id",
    "tree_time_updated_max",
    "root_session_id",
    "full-rescan",
    "discovered",
    "accepted",
    "skipped",
    "skip_reasons",
  ]) {
    if (!docs.includes(token)) fail(`docs/ai/evolution/session-sources.md: missing ${token}`);
  }
  // Private by default: the collector must not steer operators back to the
  // working tree, and the machine-specific fallback path is gone for good.
  for (const token of ["XDG_STATE_HOME", "oak/session-evidence", "workspace-key", "max_input_bytes", "--allow-repo-output", "public/execution-evidence.json", "EVIDENCE_LIMIT"]) {
    if (!docs.includes(token)) fail(`docs/ai/evolution/session-sources.md: missing ${token}`);
  }
  if (docs.includes("/raw-sessions")) {
    fail("docs/ai/evolution/session-sources.md: raw exports must be opt-in via RAW_SESSIONS_DIR only");
  }

  // The collector must follow its own contract: no machine-specific fallback
  // source, storage through the shared module, and no ad hoc writes.
  const collector = read("scripts/collect-session-evidence.mjs");
  if (/\/Volumes\//.test(collector)) {
    fail("scripts/collect-session-evidence.mjs: machine-specific source path must not be hardcoded");
  }
  if (collector.includes('"/raw-sessions"')) {
    fail("scripts/collect-session-evidence.mjs: /raw-sessions fallback must be removed");
  }
  for (const token of [
    "session-evidence-storage.mjs",
    "assertOutputLocation",
    "sanitizeForPublic",
    "writeFileAtomicSecure",
    "EvidenceLimitError",
  ]) {
    if (!collector.includes(token)) fail(`scripts/collect-session-evidence.mjs: missing ${token}`);
  }
  if (!exists("scripts/session-evidence-storage.mjs")) {
    fail("scripts/session-evidence-storage.mjs: missing evidence storage module");
  } else {
    // Workspace-scoped storage and bounded input reads are the two properties a
    // future refactor is most likely to drop silently.
    const storage = read("scripts/session-evidence-storage.mjs");
    for (const token of ["resolveWorkspaceKey", "assertFileSizeWithin", "max_input_bytes"]) {
      if (!storage.includes(token)) fail(`scripts/session-evidence-storage.mjs: missing ${token}`);
    }
  }
  // npm does not pack `.gitignore` files, so an installed target has none: the
  // collector writes to the state directory there and the `runs/*/raw/` rule is
  // defense in depth for this repository, where `scripts/check.sh` requires the
  // file to exist.
  if (exists(".gitignore") && !gitignoreCovers(".gitignore", "docs/ai/evolution/runs/*/raw")) {
    fail(".gitignore: staged raw session evidence must stay ignored as defense in depth");
  }

  const evidence = read("docs/ai/harness/evidence.md");
  for (const token of ["opencode.db", "collect-session-evidence.mjs", "execution-trees.jsonl", "cursor.json", "tree_time_updated_max", "root_session_id", "discovered", "accepted", "skipped", "skip_reasons"]) {
    if (!evidence.includes(token)) fail(`docs/ai/harness/evidence.md: missing session evidence token ${token}`);
  }

  const readme = read("docs/ai/evolution/README.md");
  for (const token of ["session-sources.md", "opencode.db", "collect-session-evidence.mjs", "execution-trees.jsonl", "cursor.json", "parent_id"]) {
    if (!readme.includes(token)) fail(`docs/ai/evolution/README.md: missing session-source token ${token}`);
  }
}

function gitignoreCovers(rel, directory) {
  if (!exists(rel)) return false;
  const target = directory.replace(/\/+$/, "");
  for (const line of read(rel).split(/\r?\n/)) {
    const entry = line.replace(/#.*$/, "").trim();
    if (!entry) continue;
    const normalized = entry.replace(/^\/+/, "").replace(/\/+$/, "").replace(/^\*\*\//, "");
    if (normalized === target || normalized === `${target}/**`) return true;
  }
  return false;
}

// A runtime-verification evidence path that leaves the workspace, or a
// temporary one, cannot be written with `external_directory: deny`. The macOS
// home prefix is assembled from fragments so this scanner does not trip over
// its own public-boundary rule, exactly like `scripts/check-public-boundary.mjs`.
const FORBIDDEN_EVIDENCE_LOCATIONS = [
  "/tmp",
  "/private/",
  "/var/folders/",
  ["/", "Users", "/"].join(""),
  "/home/",
  "/Volumes/",
  "~",
  "$TMPDIR",
  "mktemp",
];

// Markdown level-2 section body, used to scope the absolute-path scan to the
// place that orders where evidence goes. Other sections legitimately mention
// things like `/autonomous`, which is a command name, not a path.
function markdownSection(text, heading) {
  const start = text.indexOf(`## ${heading}`);
  if (start === -1) return "";
  const rest = text.slice(start + heading.length + 3);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

const ALLOWED_EVIDENCE_PREFIX = "<repo>/.oak/evidence/";

// Start of a token: string start or a delimiter. Shell redirections and globs,
// option glue and typographic quotes all separate an ordered location from the
// prose around it.
const EVIDENCE_BOUNDARY = String.raw`(?:^|[\s\`"'()[\]{}=:,>|;&*+@#!?^“”‘’«»])`;

/**
 * Out-of-workspace path families in a section. This is a coherence guardrail,
 * not a sandbox: it rejects the shapes a location order takes, and leaves
 * encoded forms and free prose out of scope.
 *
 * - any backslash, which covers `\opt\`, UNC `\\server\share`, `C:\` and `..\`;
 * - `file:` URIs, which carry an absolute path by construction;
 * - protocol-relative `//path`;
 * - environment variables (`$HOME`, `${HOME}`, `$XDG_*`, `%TEMP%`, `%TMP%`),
 *   which expand to a path the agent never sees;
 * - `~` as the start of a token;
 * - `..` followed by a separator, even mid-path (`.oak/../../opt`);
 * - a slash that continues into a path segment.
 *
 * The canonical `<repo>/.oak/evidence/` prefix is masked out first because it is
 * the only location the skill is allowed to order.
 */
function evidencePathViolations(section) {
  const masked = section.split(ALLOWED_EVIDENCE_PREFIX).join(" ");
  const violations = [];
  const report = (rule, pattern, { anchored = true } = {}) => {
    const source = anchored ? `${EVIDENCE_BOUNDARY}(${pattern})` : `(${pattern})`;
    const match = new RegExp(source).exec(masked);
    if (match) violations.push({ rule, sample: match[1] });
  };

  report("backslash path", String.raw`\\[^\s\`"')]*`);
  report("file URI", String.raw`\bfile:\S*`);
  report("protocol-relative path", String.raw`//[^\s\`"')]*`, { anchored: false });
  report("environment variable path", String.raw`\$[A-Za-z_{][^\s\`"')]*`);
  report("environment variable path", String.raw`%[A-Za-z_][A-Za-z0-9_]*%`, { anchored: false });
  report("home-relative path", String.raw`~[^\s\`"')]*`);
  report("relative parent path", String.raw`\.\.[\\/][^\s\`"')]*`, { anchored: false });
  // Matched wherever it appears, not only after a delimiter: `-o/opt/bin` and
  // `2>/opt/evidence` glue a path to a word or a redirection. A token-final
  // slash (`<run>/`) ends the token and is not a path segment.
  report("absolute or path-like segment", String.raw`/[^\s\`"'),;:]+`, { anchored: false });

  return violations;
}

function stripYamlScalar(value) {
  return value.trim().replace(/^["']|["']$/g, "");
}

// `PermissionRuleConfig` accepts a bare decision or a map of tool patterns to
// decisions. Both forms have to be read, or a `{"*": "allow"}` slips through.
function permissionDecisions(value) {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.values(value).flatMap((item) => permissionDecisions(item));
  }
  return [];
}

// The agent prompt carries its permission block in frontmatter. A stray
// `external_directory: deny` in the prose must not mask a frontmatter `allow`,
// and a duplicated key inside the frontmatter must not hide one either, so every
// occurrence in the frontmatter contributes its decisions.
function frontmatterPermission(rel, key) {
  const text = read(rel).replace(/\r\n/g, "\n");
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!frontmatter) return { present: false, decisions: [] };
  const lines = frontmatter[1].split("\n");
  const decisions = [];
  let present = false;
  for (let index = 0; index < lines.length; index += 1) {
    const header = new RegExp(`^(\\s*)${key}:\\s*(.*)$`).exec(lines[index]);
    if (!header) continue;
    present = true;
    const indent = header[1].length;
    const inline = header[2].trim();
    if (inline) {
      decisions.push(...permissionDecisions(stripYamlScalar(inline)));
      continue;
    }
    for (let child = index + 1; child < lines.length; child += 1) {
      const line = lines[child];
      if (!line.trim()) continue;
      const childIndent = /^\s*/.exec(line)[0].length;
      if (childIndent <= indent) break;
      const entry = /^\s*(?:"[^"]*"|[^:\s]+)\s*:\s*(.+?)\s*$/.exec(line);
      if (entry) decisions.push(...permissionDecisions(stripYamlScalar(entry[1])));
    }
  }
  return { present, decisions };
}

function jsonPermission(rel, key) {
  let config;
  try {
    config = JSON.parse(read(rel));
  } catch {
    return { present: false, decisions: [] };
  }
  const value = config?.permission?.[key];
  if (value === undefined) return { present: false, decisions: [] };
  return { present: true, decisions: permissionDecisions(value) };
}

function assertExternalDirectoryDenied(label, permission) {
  if (!permission.present) {
    fail(`${label}: external_directory must stay deny for in-workspace evidence`);
    return;
  }
  if (permission.decisions.length === 0) {
    fail(`${label}: external_directory must resolve to deny, not an empty rule set`);
    return;
  }
  for (const decision of permission.decisions) {
    if (decision !== "deny") {
      fail(`${label}: external_directory must stay deny for in-workspace evidence (found ${decision})`);
      return;
    }
  }
}

/**
 * Runtime verification evidence has to be writable under the permission profile
 * the agents actually have. `external_directory: deny` in `opencode.json` and
 * the `developer` frontmatter makes any "write it outside the repository" order
 * impossible to follow, and an in-repository path is only acceptable when the
 * repository ignores it. Every half is static and machine-checkable, so a future
 * edit that moves the evidence back outside cannot land unnoticed.
 */
function checkRuntimeEvidenceLocation() {
  const skillRel = "skills/oak-runtime-verification/SKILL.md";
  if (!exists(skillRel)) {
    fail(`${skillRel}: missing runtime verification skill`);
    return;
  }
  const skill = read(skillRel);
  const normalized = skill.replace(/\s+/g, " ");

  for (const token of ["<repo>/.oak/evidence/", ".gitignore", "never commit"]) {
    if (!normalized.includes(token)) {
      fail(`${skillRel}: runtime evidence must stay in-workspace (missing ${token})`);
    }
  }

  for (const location of FORBIDDEN_EVIDENCE_LOCATIONS) {
    if (normalized.includes(location)) {
      fail(`${skillRel}: orders an out-of-workspace evidence location (${location})`);
    }
  }

  // Generic scan, not a list of known-bad literals: every out-of-workspace path
  // family in the section that orders evidence is a refusal, except the
  // canonical `<repo>/.oak/evidence/` prefix masked out before matching.
  const evidenceSection = markdownSection(skill, "Evidence");
  if (!evidenceSection) {
    fail(`${skillRel}: missing Evidence section`);
  } else {
    for (const violation of evidencePathViolations(evidenceSection)) {
      fail(`${skillRel}: Evidence orders an out-of-workspace ${violation.rule} (${violation.sample})`);
    }
  }

  // An instruction to write outside the repository cannot be satisfied with
  // `external_directory: deny`. Negated mentions ("never outside the
  // repository") are the opposite of an instruction and stay allowed.
  for (const sentence of normalized.split(/(?<=[.!?])\s+/)) {
    if (!/\boutside the (?:repository|repo)\b/i.test(sentence)) continue;
    if (/\b(?:never|not|no)\b/i.test(sentence)) continue;
    fail(`${skillRel}: orders evidence outside the repository, which external_directory: deny forbids`);
  }
  if (/\btemporary directory\b/i.test(normalized) && !/\b(?:never|not|no)\b[^.]{0,60}temporary directory/i.test(normalized)) {
    fail(`${skillRel}: orders a temporary directory instead of the in-workspace evidence path`);
  }

  // The kit ships `external_directory: deny`, but an installed target keeps the
  // user's own `opencode.json`. There, only an explicit non-deny value
  // contradicts the in-workspace evidence rule; an absent key is the user's
  // configuration. The developer prompt is always shipped, so it must deny.
  const configured = jsonPermission("opencode.json", "external_directory");
  if (configured.present) {
    for (const decision of configured.decisions) {
      if (decision !== "deny") {
        fail(`opencode.json: external_directory must stay deny for in-workspace evidence (found ${decision})`);
        break;
      }
    }
  }
  assertExternalDirectoryDenied("agents/developer.md", frontmatterPermission("agents/developer.md", "external_directory"));

  // An installed target has no `.gitignore` of its own: the skill tells the
  // developer to add `.oak/` to the host repository instead. Where the
  // workspace is versioned (this kit), the ignore rule is required.
  if (exists(".gitignore") && !gitignoreCovers(".gitignore", ".oak")) {
    fail(".gitignore: runtime evidence path .oak/ must be ignored");
  }
}

/**
 * Verify that each semantic invariant documented in
 * docs/ai/harness/agents.md has a semantically equivalent phrase
 * in the corresponding agent prompt (agents/<name>.md).
 */
function checkCrossAgentContract() {
  const docs = read("docs/ai/harness/agents.md");

  // Define invariant patterns per agent. Each entry maps an agent to
  // the semantic invariants that agents.md declares about them, and
  // the regex/literals used to find equivalent phrases in the agent's
  // prompt file.
  const agentInvariants = [
    {
      agent: "lead",
      // Invariants from agents.md:
      // - `lead` is the harness default_agent and bounded router.
      // - `lead` does not edit files; it delegates to `developer`.
      // - `lead` does not develop or deeply inspect code.
      // - Every `lead` handoff must be self-contained.
      patterns: [
        {
          regex: /\b(fast|bounded|quick|lightweight)\s+router\b/i,
          fallbackLiterals: ["bounded router", "fast router"],
        },
        {
          regex: /\bdo\s+not\s+(edit|modify|change|alter)\s+(files|code)\b/i,
          fallbackLiterals: ["Do not edit code"],
        },
        {
          regex: /\bdoes\s+not\s+(develop|code|implement|program)\b/i,
          fallbackLiterals: ["does not develop"],
        },
        {
          regex: /\bdoes\s+not\s+(deeply\s+)?(investigate|inspect|analyze|analyse)\s+code\b/i,
          fallbackLiterals: ["does not deeply"],
        },
        {
          regex: /\bself-contained\b/i,
          fallbackLiterals: ["self-contained"],
        },
      ],
    },
    {
      agent: "developer",
      // Invariants from agents.md:
      // - `developer` runs direct mode when `lead` delegates.
      // - Later adjustments go back to `developer`.
      patterns: [
        {
          regex: /\bdirect\s+mode\b/i,
          fallbackLiterals: ["Direct mode"],
        },
        {
          regex: /\bdelegat\w*[\s\S]*?(small|clear|bounded|verifiable)\s+(task|change)/i,
          fallbackLiterals: ["delegates a small"],
        },
        {
          regex: /\b(later|subsequent)\s+(adjustments|corrections|fixes|changes)[\s\S]*?\b(go|goes|return|returns)\s+back\s+to\s+\`?developer\`?/i,
          fallbackLiterals: ["go back to `developer`"],
        },
      ],
    },
    {
      agent: "designer",
      // Invariants from agents.md:
      // - UX/UI, brand, layout, interaction, or Open Design.
      patterns: [
        {
          regex: /\b(UX|UI|interface|design|brand|layout|interaction)\b/i,
          fallbackLiterals: ["UX/UI"],
        },
        {
          regex: /\bopen\s*design/i,
          fallbackLiterals: ["Open Design"],
        },
      ],
    },
    {
      agent: "researcher",
      // Invariants from agents.md:
      // - Technical/product uncertainty, APIs, libraries, and risks.
      patterns: [
        {
          regex: /\b((technical|product)\s+uncertainty|uncertainty|unknowns?|APIs?|libraries|risks?)\b/i,
          fallbackLiterals: ["technical/product uncertainty"],
        },
        {
          regex: /\b(API|library|libraries|framework|dependency|dependencies)\b/i,
          fallbackLiterals: ["APIs"],
        },
        {
          regex: /\b(risk|risks|threat|hazard)\b/i,
          fallbackLiterals: ["riesgos"],
        },
      ],
    },
    {
      agent: "specifier",
      // Invariants from agents.md:
      // - Enough context exists to turn the goal into tasks.
      patterns: [
        {
          regex: /\b(acceptance\s+criteria|criterion|criteria)\b/i,
          fallbackLiterals: ["Acceptance criteria"],
        },
        {
          regex: /\b(validation\s+plan|test\s+plan)\b/i,
          fallbackLiterals: ["validation plan"],
        },
        {
          regex: /\b(atomic|ordered|small)\s+tasks?\b/i,
          fallbackLiterals: ["ordered tasks"],
        },
      ],
    },
    {
      agent: "reviewer",
      // Invariants from agents.md:
      // - A diff, implementation, or planning artifact is reviewable.
      patterns: [
        {
          regex: /\b((diff|implementation|code|artifact)\s+(reviewable|review|audit|reviewed)|reviewable\s+diff)\b/i,
          fallbackLiterals: ["reviewable diff"],
        },
        {
          regex: /\b(security|bugs?|regression|maintainability|compliance)\b/i,
          fallbackLiterals: ["seguridad"],
        },
      ],
    },
    {
      agent: "scoper",
      // Invariants from agents.md:
      // - The user wants research -> spec without implementation.
      patterns: [
        {
          regex: /\b(research\s*->\s*spec|research-and-spec|research\s+and\s+specification|research[\s\S]*?scoped\s+specs?)\b/i,
          fallbackLiterals: ["research -> spec"],
        },
        {
          regex: /\b(no\s+(design|implementation|code|developer)|do\s+not\s+(design|implement|modify|review)\s+code|do\s+not\s+design)\b/i,
          fallbackLiterals: ["Do not implement code"],
        },
      ],
    },
    {
      agent: "evaluator",
      // Invariants from agents.md:
      // - Benchmark/smoke evidence or /evolve is needed.
      patterns: [
        {
          regex: /\b(benchmark|smoke|evidencia)\b/i,
          fallbackLiterals: ["evidencia"],
        },
        {
          regex: /\b(pass|fail|not_run)\b/i,
          fallbackLiterals: ["pass/fail"],
        },
      ],
    },
    {
      agent: "debugger",
      // Invariants from agents.md:
      // - Failures, traces, results, or attribution need analysis.
      patterns: [
        {
          regex: /\b(failure|fail|trace|root\s+cause|attribution)\b/i,
          fallbackLiterals: ["root cause"],
        },
        {
          regex: /\b(analyze|analyse|interpret|debug|transform)\b/i,
          fallbackLiterals: ["analizar"],
        },
      ],
    },
    {
      agent: "evolver",
      // Invariants from agents.md:
      // - The harness is improved with AHE evidence.
      // - `evolver` only works on the OpenCode harness.
      patterns: [
        {
          regex: /\b(harness|OpenCode)\b/i,
          fallbackLiterals: ["harness"],
        },
        {
          regex: /\b(evidencia|manifest|predicted\s+fixes|risk\s+tasks)\b/i,
          fallbackLiterals: ["evidencia"],
        },
        {
          regex: /\b(iteration|keep|improve|rollback|pivot)\b/i,
          fallbackLiterals: ["keep"],
        },
      ],
    },
  ];

  for (const { agent, patterns } of agentInvariants) {
    const agentFile = `agents/${agent}.md`;
    if (!exists(agentFile)) {
      fail(`agents/${agent}.md: file does not exist`);
      continue;
    }

    const agentText = read(agentFile);

    for (const [index, pattern] of patterns.entries()) {
      const re =
        pattern.regex instanceof RegExp
          ? pattern.regex
          : new RegExp("\\b" + pattern.regex.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i");
      const hasMatch = re.test(agentText) ||
        (pattern.fallbackLiterals ?? []).some((token) => agentText.includes(token));
      if (!hasMatch) {
        fail(`agents/${agent}.md: missing semantic invariant[${index}] from agents.md`);
      }
    }
  }
}

/**
 * Validate that commands/scope.md and commands/design.md contain
 * their documented base flows with flexible regex matching.
 */
function checkCommandContracts() {
  // --- scope.md: must contain scoper -> researcher -> specifier flow ---
  const scopeText = read("commands/scope.md");

  checkSemantic(scopeText, [
    // researcher invocation
    {
      regex: /\b(invoke|run|call)\s+\`?researcher\`?/i,
      fallbackLiterals: ["Invoke researcher first"],
    },
    // specifier invocation
    {
      regex: /\b(invoke|run|call)\s+\`?specifier\`?/i,
      fallbackLiterals: ["Invoke specifier"],
    },
    // researcher -> specifier ordering (with arrows or sequential steps)
    {
      regex: /\bresearcher\b[\s\S]*?\bspecifier\b/i,
    },
    // scoper self-reference (this is the scoper command)
    {
      regex: /\bscoper\b/i,
      fallbackLiterals: ["scoper"],
    },
    // no implementation
    {
      regex: /\b(no\s+(design|implementation|diff\s+review)|do\s+not\s+(implement|use\s+developer))\b/i,
      fallbackLiterals: ["Do not implement code"],
    },
  ], "commands/scope.md flow");

  // --- design.md: must contain designer -> open design flow ---
  const designText = read("commands/design.md");

  checkSemantic(designText, [
    // open-design skill/tool references
    {
      regex: /\bopen[-_]?design\b/i,
      fallbackLiterals: ["open_design"],
    },
    // PRODUCT.md / DESIGN.md references
    {
      regex: /\b(PRODUCT\.md|DESIGN\.md)\b/i,
      fallbackLiterals: ["PRODUCT.md"],
    },
    // open_design_health / open_design_list_agents / open_design_run_design
    {
      regex: /\b(open_design_(health|list_agents|list_skills|list_design_systems|create_project|run_design))\b/i,
      fallbackLiterals: ["open_design_health"],
    },
    // baseUrl handling
    {
      regex: /\b(baseUrl|base\s*url|url\s+(de|del|base))\b/i,
      fallbackLiterals: ["baseUrl"],
    },
    // design flow with numbered steps
    {
      regex: /\b(Flow|Step\s+\d|^\d+\.\s)/m,
      fallbackLiterals: ["Flow"],
    },
  ], "commands/design.md flow");
}

function checkSkillRegistryPresence() {
  const rel = "docs/ai/harness/skill_registry.md";
  if (!exists(rel)) {
    console.warn(`Warning: ${rel} missing (soft check)`);
  }
}

function checkLeadSkillResolution() {
  const text = read("agents/lead.md");
  if (!text.includes("Skill Resolution") && !text.includes("registry")) {
    fail("agents/lead.md: missing Skill Resolution or registry reference");
  }
}

function checkAgentSkillLoading() {
  const requiredAgents = ["developer", "researcher", "specifier", "reviewer", "designer", "scoper"];
  for (const agent of requiredAgents) {
    const rel = `agents/${agent}.md`;
    const text = read(rel);
    if (!text.includes("Skill Resolution") && !text.includes("selected_skills")) {
      fail(`${rel}: missing Skill Resolution or selected_skills behavior`);
    }
  }
}

function checkSkillRegistryGenerator() {
  const generatorRel = "scripts/update-skill-registry.mjs";
  if (!exists(generatorRel)) return;
  try {
    execSync(`node ${generatorRel} --check`, { cwd: root, stdio: "pipe" });
  } catch (error) {
    fail(`Skill registry generator --check failed: ${error.message}`);
  }
}

function checkInitCommand() {
  if (!exists("commands/init.md")) {
    console.warn("Warning: commands/init.md missing (soft check)");
  }

  const commandDocs = read("docs/ai/harness/commands.md");
  if (!commandDocs.includes("/init")) {
    fail("docs/ai/harness/commands.md: missing /init documentation");
  }

  if (!exists("docs/ai/harness/init-detection-rules.md")) {
    console.warn("Warning: docs/ai/harness/init-detection-rules.md missing (soft check)");
  }
}

function checkAutoForecastContract() {
  const specifier = read("agents/specifier.md");
  for (const token of ["estimated_scope", "affected_files", "suggested_phases"]) {
    if (!specifier.includes(token)) fail(`agents/specifier.md: missing auto-forecast token ${token}`);
  }

  const lead = read("agents/lead.md");
  for (const token of ["Auto-Forecast", "estimated_scope", "large", "developer"]) {
    if (!lead.includes(token)) fail(`agents/lead.md: missing auto-forecast token ${token}`);
  }
}

function checkStrictTddContract() {
  const lead = read("agents/lead.md");
  for (const token of ["Strict TDD", "strict_tdd_recommended", "advisory_active"]) {
    if (!lead.includes(token)) fail(`agents/lead.md: missing strict TDD token ${token}`);
  }

  const developer = read("agents/developer.md");
  for (const token of ["Strict TDD", "advisory_active", "Verification Envelope.not_run"]) {
    if (!developer.includes(token)) fail(`agents/developer.md: missing strict TDD token ${token}`);
  }
}

function checkContextQuarantineContract() {
  const lead = read("agents/lead.md");
  for (const token of ["minimum handoff", "compact output"]) {
    if (!lead.includes(token)) fail(`agents/lead.md: missing context quarantine token ${token}`);
  }
}

function checkPreflightAuditContract() {
  const evolve = read("commands/evolve.md");
  for (const token of [
    "preflight audit",
    "preflight-audit.mjs",
    "preflight-audit.json",
    "audit-only",
  ]) {
    if (!evolve.includes(token)) fail(`commands/evolve.md: missing preflight audit token ${token}`);
  }

  const commandDocs = read("docs/ai/harness/commands.md");
  const evolveSection = commandDocs.split("## `/evolve`")[1]?.split("## `/review`")[0] || "";
  for (const token of ["preflight audit", "preflight-audit.json"]) {
    if (!evolveSection.includes(token)) fail(`docs/ai/harness/commands.md /evolve: missing preflight token ${token}`);
  }

  const readme = read("docs/ai/evolution/README.md");
  for (const token of ["preflight-audit.json", "preflight audit"]) {
    if (!readme.includes(token)) fail(`docs/ai/evolution/README.md: missing preflight token ${token}`);
  }

  const evaluator = read("agents/evaluator.md");
  if (!evaluator.includes("preflight-audit.json")) {
    fail("agents/evaluator.md: missing preflight-audit.json reference");
  }

  const debuggerDoc = read("agents/debugger.md");
  if (!debuggerDoc.includes("preflight-audit.json")) {
    fail("agents/debugger.md: missing preflight-audit.json reference");
  }

  const evolver = read("agents/evolver.md");
  if (!evolver.includes("preflight audit") && !evolver.includes("Preflight audit")) {
    fail("agents/evolver.md: missing preflight reference");
  }
}

function checkMemoryAsHintContract() {
  const surfaces = [
    { rel: "AGENTS.md", label: "AGENTS.md" },
    { rel: "docs/ai/harness/agents.md", label: "docs/ai/harness/agents.md" },
    { rel: "agents/lead.md", label: "agents/lead.md" },
    { rel: "agents/developer.md", label: "agents/developer.md" },
    { rel: "agents/researcher.md", label: "agents/researcher.md" },
  ];

  for (const { rel, label } of surfaces) {
    const text = read(rel);
    if (!text.includes("memory-as-hint")) {
      fail(`${label}: missing memory-as-hint contract`);
    }
  }

  for (const rel of ["agents/lead.md", "agents/developer.md"]) {
    const text = read(rel);
    if (!/verify against/i.test(text)) {
      fail(`${rel}: memory-as-hint must mention verification`);
    }
  }
}


/**
 * Validate the HITL durable `handoff_packet` contract (ADK pattern 1).
 * Ensures the durable handoff surface is formalized in agents.md, referenced
 * from commands.md (/loop and /feature), visible in commands/loop.md during
 * execution, and mentioned in the root AGENTS.md index.
 */
function checkHitlDurableContract() {
  // `handoff_packet` is a code identifier; the repo writes it with backticks.
  // Whitespace is normalized so line-wrapping in markdown doesn't break matches.
  const includesPhrase = (text, phrase) =>
    text.replace(/\s+/g, " ").includes(phrase.replace(/\s+/g, " "));
  const handoffDurable = "durable `handoff_packet`";

  const contracts = read("skills/oak-contracts/SKILL.md");
  for (const token of [
    handoffDurable,
    "approval_status",
    ".opencode/handoffs/",
    "resumable",
  ]) {
    if (!includesPhrase(contracts, token)) {
      fail(`skills/oak-contracts/SKILL.md: missing HITL durable token ${token}`);
    }
  }

  const commandDocs = read("docs/ai/harness/commands.md");
  const loopSection = commandDocs.split("## `/loop`")[1]?.split(/\n## (?![#])/)[0] || "";
  if (!includesPhrase(loopSection, handoffDurable)) {
    fail(`docs/ai/harness/commands.md: missing HITL durable token ${handoffDurable} in /loop`);
  }

  const featureSection = commandDocs.split("## `/feature`")[1]?.split(/\n## (?![#])/)[0] || "";
  if (!includesPhrase(featureSection, handoffDurable)) {
    fail(`docs/ai/harness/commands.md: missing HITL durable token ${handoffDurable} in /feature`);
  }

  const loopCommand = read("commands/loop.md");
  for (const token of [handoffDurable, ".opencode/handoffs/"]) {
    if (!includesPhrase(loopCommand, token)) {
      fail(`commands/loop.md: missing HITL durable token ${token}`);
    }
  }

  const agentsIndex = read("AGENTS.md");
  if (!includesPhrase(agentsIndex, handoffDurable)) {
    fail(`AGENTS.md: missing HITL durable token ${handoffDurable}`);
  }
}

/**
 * Validate the declarative routing table contract (ADK pattern 2).
 * Ensures commands.md "Free-form Message" contains a declarative routing table
 * with the expected agent targets and a fallback adaptive note.
 */
function checkRoutingDeclarativoContract() {
  const commandDocs = read("docs/ai/harness/commands.md");
  // Split on top-level "## " headers (not "### " sub-headers) to capture the
  // full Free-form Message section including its "### Declarative routing" subsection.
  const freeSection = commandDocs.split("## Free-form Message")[1]?.split(/\n## (?![#])/)[0] || "";

  if (!freeSection.includes("Declarative routing")) {
    fail("docs/ai/harness/commands.md: missing declarative routing token Declarative routing");
  }

  const routingTargets = orchestrationCatalog?.routingTargets ?? [
    "researcher",
    "reviewer",
    "designer",
    "specifier",
    "developer",
    "ask-user",
  ];
  for (const target of routingTargets) {
    if (target === "ask-user") continue;
    if (!freeSection.includes(`\`${target}\``)) {
      fail(`docs/ai/harness/commands.md: missing declarative routing token \`${target}\``);
    }
  }

  // The ambiguity row names the route in its target cell. Checking the whole
  // section is not enough: a stale "ask the user" cell next to a fresh route
  // mention elsewhere would pass. `ask_user` and `ask-user` are both accepted
  // spellings of the same routing target.
  const routingTable = freeSection.split("### Declarative routing")[1] ?? "";
  const ambiguityRow = routingTable
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^\|/.test(line) && /ambiguity|correct\s+flow/i.test(line));
  if (ambiguityRow === undefined) {
    fail("docs/ai/harness/commands.md: missing ambiguity row in the declarative routing table");
  } else {
    const targetCell = ambiguityRow
      .split("|")
      .map((cell) => cell.trim())
      .filter((cell) => cell.length > 0)
      .at(-1);
    if (!/`?ask[-_]user`?/i.test(targetCell ?? "")) {
      fail(
        `docs/ai/harness/commands.md: ambiguity row must target ask_user, found ${targetCell}`,
      );
    }
  }

  if (!/adaptive fallback/i.test(freeSection)) {
    fail("docs/ai/harness/commands.md: missing declarative routing token adaptive fallback");
  }
}

/**
 * Validate the blocked-closeout language. A closeout surface must carry
 * `status: blocked` + `blocking_questions` and must not keep asking in prose:
 * a stale "ask the user", "stop and ask", or "numbered list of questions"
 * contradicts the contract even when the new closeout is also present.
 */
function checkBlockedCloseoutLanguage() {
  const closeoutSurfaces = [
    "agents/lead.md",
    "agents/developer.md",
    "agents/specifier.md",
    "agents/designer.md",
    "commands/design.md",
    "docs/ai/harness/commands.md",
    "commands/autonomous.md",
  ];
  const forbiddenPhrases = [
    "ask the user",
    "asks the user",
    "numbered list of questions",
    "stop and ask",
  ];
  for (const rel of closeoutSurfaces) {
    const text = read(rel).replace(/\s+/g, " ").toLowerCase();
    for (const phrase of forbiddenPhrases) {
      if (text.includes(phrase)) {
        fail(`${rel}: closeout must not ask in prose (forbidden: ${phrase})`);
      }
    }
    if (!text.includes("status: blocked") || !text.includes("blocking_questions")) {
      fail(`${rel}: closeout must carry status: blocked and blocking_questions`);
    }
  }
}

/**
 * Each rule of the loop has one owner; other files point at it instead of
 * repeating it (ported from norma 0.29.0). Two checks keep that honest:
 * every `"Heading" in `path`` pointer resolves to a heading of an existing
 * file, so a pointer never sends an agent nowhere, and the inventory below
 * keeps each critical rule in the file that owns it. Whitespace is folded,
 * so rewrapping passes; rewording a rule fails, on purpose.
 */
const RULE_INVENTORY = [
  ["skills/oak-adversarial-review/SKILL.md", "Run in a fresh subagent context, never in the session that wrote the change."],
  ["skills/oak-adversarial-review/SKILL.md", "Any doubt, the higher depth."],
  ["skills/oak-adversarial-review/SKILL.md", "**A lowered guarantee blocks, justified or not**"],
  ["skills/oak-adversarial-review/SKILL.md", "**Three rounds is the cap.**"],
  ["skills/oak-adversarial-review/SKILL.md", "**Never record counts a review did not produce.**"],
  ["agents/developer.md", "A change cannot lower its own verification requirements"],
  ["agents/developer.md", "A Blocking finding is never deferred"],
  ["agents/developer.md", "**Do not accept a finding to end the loop**"],
  ["agents/developer.md", "Never defer one on your own."],
  ["skills/oak-contracts/SKILL.md", "The gate holds ONLY when every condition is true:"],
  ["skills/oak-contracts/SKILL.md", "A red, missing, skipped, or `not_run` test is never green"],
  ["agents/lead.md", "**You always delegate. You do none of those things yourself.**"],
  ["commands/autonomous.md", "This list is closed. Stop only when:"],
  ["commands/autonomous.md", "Never bypass hooks or weaken a failing test."],
  ["commands/loop.md", "Do not write state, invoke `developer`, or modify files before receiving that approval."],
  ["skills/oak-contracts/SKILL.md", "A versioned edit after step 3 makes the evidence and the attestation stale"],
  ["agents/developer.md", "Never edit evidence by hand"],
];

function harnessInstructionFiles() {
  const skills = fs
    .readdirSync(path.join(root, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && exists(`skills/${entry.name}/SKILL.md`))
    .map((entry) => `skills/${entry.name}/SKILL.md`);
  return [
    "AGENTS.md",
    ...listMarkdown("agents"),
    ...listMarkdown("commands"),
    ...skills,
    ...listMarkdown("docs/ai/harness"),
    ...listMarkdown("docs/ai/harness/playbooks"),
  ];
}

function headingsOf(rel) {
  const headings = [];
  let fenced = false;
  for (const line of read(rel).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && /^#{1,6} /.test(line)) headings.push(line.replace(/^#{1,6} +/, "").trim());
  }
  return headings;
}

/**
 * An installed agent works in the user's project with `external_directory`
 * denied, so a kit file named in a prompt cannot be read there: a shared
 * contract has to arrive as a skill body. Every kit page a prompt still names
 * must be listed here with the reason its absence is harmless.
 */
const KIT_PAGES_NAMED_IN_PROMPTS = new Map([
  ["docs/ai/harness/playbooks/lead-ahe-flow.md", "only for work in the kit's repository"],
  ["docs/ai/harness/skill_registry.md", "optional: the prompt says to skip it when absent"],
]);

/**
 * The action a permission resolves to, as in OpenCode: the last rule that
 * matches wins, and a final " *" also matches the command without arguments.
 */
function resolvePermission(rules, value) {
  let action = "ask";
  for (const [pattern, decision] of Object.entries(typeof rules === "string" ? { "*": rules } : rules)) {
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*").replaceAll("?", ".").replace(/ \.\*$/, "( .*)?");
    if (new RegExp(`^${source}$`, "s").test(value)) action = decision;
  }
  return action;
}

/** One permission of an agent's frontmatter, as a single action or as ordered rules. */
function agentPermission(agentRel, name) {
  const lines = frontmatterBlock(agentRel).split("\n");
  const start = lines.findIndex((line) => line.startsWith(`  ${name}:`));
  if (start === -1) return {};
  const single = lines[start].slice(name.length + 3).replace(/\s*#.*$/, "").trim();
  const unsupported = (text) => {
    fail(`${agentRel}: cannot check permission ${name}: write one rule per line, as the kit's agents do (found ${text.trim()})`);
    return {};
  };
  if (single) return /^["']?(?:allow|ask|deny)["']?$/.test(single) ? stripYamlScalar(single) : unsupported(single);
  const rules = {};
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^ {0,2}\S/.test(line)) break;
    const rule = line.match(/^    (?:"([^"]+)"|'([^']+)'|([^"'\s:]+)):\s*["']?(allow|ask|deny)["']?\s*(?:#.*)?$/);
    if (!rule) return unsupported(line);
    rules[rule[1] ?? rule[2] ?? rule[3]] = rule[4];
  }
  return rules;
}

/**
 * An agent's own `read` rule replaces OpenCode's default, which asks before a
 * `.env` file. A surface without a `read` rule keeps that default.
 */
function checkEnvironmentFilesAsk() {
  const surfaces = [
    ["opencode.json", parseJson("opencode.json")?.permission?.read ?? {}],
    ...listMarkdown("agents").map((rel) => [rel, agentPermission(rel, "read")]),
  ];
  for (const [rel, rules] of surfaces) {
    for (const file of [".env", "app/.env", ".env.local", "app/.env.production"]) {
      if (resolvePermission(rules, file) === "allow") fail(`${rel}: reads ${file} without asking`);
    }
  }
}

// Roles that judge or coordinate. `--auto` approves every `ask`, so what they
// must not do has to resolve to `deny`.
const AGENTS_WITHOUT_SHELL_WRITES = [
  "lead", "reviewer", "review_api", "review_coordinator", "review_quality",
  "review_security", "review_tests", "researcher", "specifier",
];
const SHELL_WRITES = [
  "touch out.txt",
  "find . -name x -exec touch out.txt ;",
  "rg --pre ./tool x",
  "git status > out.txt",
  "git diff --output=out.txt",
  "git difftool -y -x ./tool",
  "npm test > out.txt",
  "node -e 1 scripts/mission-status.mjs",
  "node scripts/preflight-audit.mjs --iteration x --output-dir out",
  "rtk proxy touch out.txt",
];

/** The kit commands a prompt spells out, with their arguments. */
function kitCommandsIn(rel) {
  const text = read(rel).replace(/^---\n[\s\S]*?\n---\n/, "");
  const fenced = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap((match) => match[1].split("\n"));
  const inline = [...text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`]+)`/g)].map((match) => match[1].replace(/\s+/g, " "));
  return [...fenced, ...inline].map((line) => line.replace(/\s#.*$/, "").replace(/<[^<>]*>/g, "x").replace(/\s+/g, " ").trim())
    .filter((line) => /^(?:oak \w+ \w|node (?:".*\.mjs"|scripts\/\S+) |git (?:switch|rev-parse) |mkdir )/.test(line));
}

/**
 * What a prompt orders must be allowed to the agent that runs it, and a role
 * that cannot write must not reach a write through its shell. A command run by
 * `lead` may be delegated, so the `developer` or `evaluator` it names also counts.
 */
function checkShellPermissionsMatchContracts() {
  const shell = (agent) => agentPermission(`agents/${agent}.md`, "bash");
  for (const rel of [...listMarkdown("agents"), ...listMarkdown("commands")]) {
    const owner = rel.startsWith("agents/") ? path.basename(rel, ".md") : parseFrontmatter(rel).agent;
    const delegates = rel.startsWith("commands/") && owner === "lead"
      ? ["developer", "evaluator"].filter((agent) => read(rel).includes(`\`${agent}\``)) : [];
    const runners = [owner, ...delegates];
    for (const command of kitCommandsIn(rel)) {
      if (!runners.some((agent) => resolvePermission(shell(agent), command) === "allow")) {
        fail(`${rel}: orders \`${command}\`, which ${runners.join(" and ")} may not run`);
      }
    }
  }
  for (const agent of AGENTS_WITHOUT_SHELL_WRITES) {
    for (const command of SHELL_WRITES) {
      const action = resolvePermission(shell(agent), command);
      if (action !== "deny") fail(`agents/${agent}.md: shell can write: \`${command}\` resolves to ${action}, and --auto approves an ask`);
    }
  }
}

function checkInstalledContractsReachable() {
  const prompts = harnessInstructionFiles().filter((rel) => !rel.startsWith("docs/"));
  for (const rel of prompts) {
    const folded = read(rel).replace(/\s+/g, " ");
    for (const [page] of folded.matchAll(/(?<![\w./-])(?:docs\/ai\/harness|references|skills|agents|commands)\/[\w./-]+\.(?:md|json)\b/g)) {
      if (!KIT_PAGES_NAMED_IN_PROMPTS.has(page)) {
        fail(`${rel}: names ${page}, which an agent cannot read from a project; move the rule to a skill`);
      }
    }
    const agentRel = rel.startsWith("agents/") ? rel : rel.startsWith("commands/") ? `agents/${parseFrontmatter(rel).agent}.md` : "";
    // A command without a valid agent is reported by the frontmatter check.
    if (!agentRel || !exists(agentRel)) continue;
    for (const [, skill] of folded.matchAll(/"[^"]{1,120}" in `([a-z0-9-]+)`/g)) {
      if (resolvePermission(agentPermission(agentRel, "skill"), skill) !== "allow") {
        fail(`${rel}: points at skill ${skill}, which ${agentRel} may not load`);
      }
    }
  }
}

function checkRuleOwners() {
  for (const rel of harnessInstructionFiles()) {
    const folded = read(rel).replace(/\s+/g, " ");
    for (const [, title, target] of folded.matchAll(/"([^"]{1,120})" in `([^`\s]+)`/g)) {
      // A bare name is a skill; a path, or a bare file name, is relative to the harness root.
      const targetRel = target.includes("/") || target.endsWith(".md") ? target : `skills/${target}/SKILL.md`;
      if (!exists(targetRel)) {
        fail(`${rel}: points at "${title}" in ${target}, which does not exist`);
      } else if (!headingsOf(targetRel).includes(title)) {
        fail(`${rel}: points at "${title}" in ${target}, which has no such heading`);
      }
    }
  }
  for (const [owner, rule] of RULE_INVENTORY) {
    if (!read(owner).replace(/\s+/g, " ").includes(rule)) {
      fail(`${owner}: the rule it owns is missing: ${rule}`);
    }
  }
}

/**
 * Validate the retry policies contract (ADK pattern 3).
 * Ensures commands.md contains a "Retry Policies" section with explicit
 * limits for developer (max 2 attempts) and /loop (max 3 iterations), a
 * pointer to the review round cap's owner, and a conceptual backoff note.
 * Also ensures agents.md declares the retry invariant.
 */
function checkRetryPoliciesContract() {
  const commandDocs = read("docs/ai/harness/commands.md");
  const retrySection = commandDocs.split("## Retry Policies")[1]?.split(/\n## (?![#])/)[0] || "";

  if (!retrySection) {
    fail("docs/ai/harness/commands.md: missing retry policy token Retry Policies");
  }

  const foldedRetrySection = retrySection.replace(/\s+/g, " ");
  for (const token of [
    "maximum 2 attempts",
    '"Stage 5 Rounds" in `oak-adversarial-review`',
    "maximum 3 iterations",
    "backoff",
  ]) {
    if (!foldedRetrySection.includes(token)) {
      fail(`docs/ai/harness/commands.md: missing retry policy token ${token}`);
    }
  }

  const agentsDocs = read("docs/ai/harness/agents.md");
  if (!/retry limits/i.test(agentsDocs) || !/do not retry indefinitely/i.test(agentsDocs)) {
    fail("docs/ai/harness/agents.md: missing retry policy token retry invariant");
  }
}

function checkShellExportGuardContract() {
  const policyRel = "scripts/shell-export-policy.mjs";
  const policyTestRel = "scripts/shell-export-policy.test.mjs";
  const coreRel = "scripts/shell-export-guard-core.mjs";
  const v1Rel = "runtime/v1/shell-export-guard.ts";
  const v2Rel = "runtime/v2/shell-export-guard.ts";
  const pluginRel = "plugins/shell-export-guard.ts";
  const surfaces = [policyRel, policyTestRel, coreRel, v1Rel, v2Rel, pluginRel];

  for (const rel of surfaces) {
    if (!exists(rel)) fail(`${rel}: missing shell export guard surface`);
  }
  if (!surfaces.every(exists)) return;

  const policy = read(policyRel);
  for (const token of [
    "classifyShellExport",
    "shell-export-environment-enumeration",
    "shell-export-sensitive-name",
    "shell-export-secret-source",
    "-p",
  ]) {
    if (!policy.includes(token)) {
      fail(`${policyRel}: missing shell export guard token ${token}`);
    }
  }

  for (const [rel, tokens] of [
    [coreRel, ["classifyShellExport", "shell-export-guard", "bash", "shell"]],
    [v1Rel, ["tool.execute.before", "assertShellCallAllowed", "oak:v1-only"]],
    [v2Rel, ['"execute.before"', "assertShellCallAllowed"]],
    [pluginRel, ["oak.shell-export-guard", "server:", "setup:"]],
  ]) {
    const source = read(rel);
    for (const token of tokens) {
      if (!source.includes(token)) fail(`${rel}: missing shell export guard token ${token}`);
    }
    if (/\$\{?command\}?/.test(source)) {
      fail(`${rel}: shell export guard must not include the raw command in diagnostics`);
    }
  }

  const policyTests = read(policyTestRel);
  for (const token of [
    "export",
    "API_KEY",
    "PATH",
    "NODE_ENV",
    "pi --export",
    "quoted prose",
  ]) {
    if (!policyTests.includes(token)) {
      fail(`${policyTestRel}: missing shell export policy scenario ${token}`);
    }
  }

  const checksDocs = read("docs/ai/harness/checks.md");
  const readmeDocs = read("docs/ai/harness/README.md");
  for (const [rel, text] of [
    ["docs/ai/harness/checks.md", checksDocs],
    ["docs/ai/harness/README.md", readmeDocs],
  ]) {
    for (const token of ["shell-export", "defense in depth", "sandbox"]) {
      if (!text.includes(token)) {
        fail(`${rel}: missing shell export policy documentation token ${token}`);
      }
    }
  }
}

function checkRuntimePermissionPolicy() {
  const actualAgentIds = listMarkdown("agents")
    .map(stripMarkdownExtension)
    .sort();
  const expectedAgentIds = [...RUNTIME_AGENT_IDS].sort();
  if (JSON.stringify(actualAgentIds) !== JSON.stringify(expectedAgentIds)) {
    fail("runtime permission policy: agent catalog must match configured agents");
  }

  for (const agentId of RUNTIME_AGENT_IDS) {
    const policy = AGENT_POLICIES[agentId];
    if (!policy) {
      fail(`runtime permission policy: missing policy for ${agentId}`);
      continue;
    }
    for (const operation of POLICY_OPERATIONS) {
      const decision = operation === "delegate"
        ? decideToolAccess({ agentId, operation, target: "unknown" })
        : decideToolAccess({ agentId, operation });
      if (!["allow", "ask", "deny"].includes(decision)) {
        fail(`runtime permission policy: invalid ${agentId}/${operation} decision`);
      }
    }

    const rel = `agents/${agentId}.md`;
    if (!exists(rel)) continue;
    const declared = parsePortableAgentPermissions(rel);
    if (declared.repositoryWrite !== policy.repository_write) {
      fail(`runtime permission policy: ${agentId} repository_write diverges from frontmatter`);
    }
    if (resolvePermission(agentPermission(rel, "bash"), "unlisted-command") !== policy.shell) {
      fail(`runtime permission policy: ${agentId} shell diverges from frontmatter`);
    }
    if (declared.taskDefault !== policy.task_default) {
      fail(`runtime permission policy: ${agentId} task_default diverges from frontmatter`);
    }
  }

  if (decideToolAccess({ agentId: "unknown", operation: "write" }) !== "deny") {
    fail("runtime permission policy: unknown agent must deny");
  }
  if (decideToolAccess({ agentId: "developer", operation: "unknown" }) !== "deny") {
    fail("runtime permission policy: unknown operation must deny");
  }
}

function checkOpenDesignToolContract() {
  const rel = "tools/open_design.ts";
  const sharedRel = "tools/open-design-tools.mjs";
  const policyRel = "tools/open-design-url-policy.mjs";
  const httpRel = "tools/open-design-http.mjs";
  const surfaces = [
    rel,
    sharedRel,
    policyRel,
    httpRel,
    "runtime/v2/open-design.ts",
    "plugins/open-design.ts",
  ];
  for (const surface of surfaces) {
    if (!exists(surface)) fail(`${surface}: missing Open Design tool`);
  }
  if (!surfaces.every(exists)) return;

  const shared = read(sharedRel);
  const policy = read(policyRel);
  const http = read(httpRel);
  for (const [label, file, present] of [
    ["base URL environment", policyRel, policy.includes("OPEN_DESIGN_URL")],
    ["base URL argument", sharedRel, shared.includes('baseUrl: "optional"')],
    ["base URL policy import", sharedRel, shared.includes('"./open-design-url-policy.mjs"')],
    ["project-path guard", policyRel, /PROJECT_PATH\.test\(url\.pathname\)/.test(policy)],
    [
      "address denylist",
      policyRel,
      /export function isDeniedAddress/.test(policy) && /a === 169 && b === 254/.test(policy),
    ],
    [
      "per-call override allowlist",
      policyRel,
      policy.includes("OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE")
        && policy.includes("OPEN_DESIGN_ALLOWED_BASE_URLS"),
    ],
    ["manual redirect handling", httpRel, http.includes('redirect: "manual"')],
    [
      "redirect revalidation",
      httpRel,
      http.includes('"./open-design-url-policy.mjs"') && http.includes("assertSafeRedirect"),
    ],
  ]) {
    if (!present) fail(`${file}: missing Open Design ${label}`);
  }

  const source = `${read(rel)}\n${shared}\n${policy}\n${http}`;
  if (/randomUUID|node:crypto/.test(source)) {
    fail(`${sharedRel}: Open Design tool must not depend on randomUUID or node:crypto`);
  }
  const rfc1918 = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/;
  if (rfc1918.test(shared) || rfc1918.test(http)) {
    fail(`${sharedRel}: Open Design transport must not hardcode a private network address`);
  }
  const privateHostMarker = ["juancan", "as"].join("");
  const nasVendorMarker = ["syn", "ology"].join("");
  const usersPath = ["/", "Users", "/"].join("");
  const homePath = ["/", "home", "/"].join("");
  if (new RegExp(`${privateHostMarker}|${nasVendorMarker}|${usersPath}|${homePath}`, "i").test(source)) {
    fail(`${sharedRel}: Open Design tool contains a private endpoint or local path`);
  }
}

// OpenCode applies the last matching bash rule, so every git deny must follow
// the allow it narrows.
const DEVELOPER_GIT_DENIES = [
  "git add -A*",
  "git add --all*",
  "git add -u*",
  "git add --update*",
  "git add .",
  "git add . *",
  "git add -?A*",
  "git add -?u*",
  "git add -?f*",
  "git add --a*",
  "git add --u*",
  "git add --f*",
  "git add * -A*",
  "git add * .",
  "git add ./",
  "git add ./ *",
  "git add :/*",
  "git add -f*",
  "git add * -f*",
  "git add *--force*",
  "git commit * -a*",
  "git commit *--all*",
  "git commit * -n*",
  "git commit *--no-v*",
  "git commit -a*",
  "git commit -n*",
  "git commit *--am*",
  "git commit * -?a*",
  "git commit * -?n*",
  "git commit * .",
  "git commit * -- *",
  "git push*",
  "gh *",
  "git merge*",
  "git reset --hard*",
  "git -C *",
  "git -c *",
  "rm *.opencode*",
  "git branch -d*",
  "git branch -D*",
  "git branch --delete*",
];
const DEVELOPER_GIT_ALLOWS = [
  ["git add ", "git add *"],
  ["git commit ", "git commit -m *"],
];

function checkDeveloperGitPermissions() {
  const rel = "agents/developer.md";
  const rules = [];
  let inBash = false;
  for (const line of frontmatterBlock(rel).split("\n")) {
    if (/^  [A-Za-z_]/.test(line)) inBash = /^  bash:\s*$/.test(line);
    if (!inBash) continue;
    const match = line.match(/^    "([^"]+)":\s*(allow|ask|deny)$/);
    if (match) rules.push({ key: match[1], action: match[2] });
  }
  const indexOf = (key) => rules.findIndex((rule) => rule.key === key);
  for (const key of DEVELOPER_GIT_DENIES) {
    const index = indexOf(key);
    if (index === -1 || rules[index].action !== "deny") {
      fail(`${rel}: developer bash must deny ${key}`);
      continue;
    }
    for (const [prefix, allowKey] of DEVELOPER_GIT_ALLOWS) {
      if (key.startsWith(prefix) && index < indexOf(allowKey)) {
        fail(`${rel}: developer bash deny ${key} must come after ${allowKey}`);
      }
    }
  }
}

function checkMissionRuntimeContract() {
  const required = [
    "scripts/mission-status.mjs",
    "scripts/mission-runtime-observer.mjs",
    "scripts/mission-runtime.test.mjs",
    "runtime/v1/mission-runtime.ts",
    "plugins/mission-runtime.test.mjs",
    "commands/loop-status.md",
    "docs/ai/specs/mission-runtime.md",
    "plugins/mission-runtime.ts",
    "runtime/v2/mission-runtime.ts",
    "runtime/v2/mission-events.mjs",
  ];
  for (const rel of required) {
    if (!exists(rel)) fail(`${rel}: missing mission runtime surface`);
  }
  if (!required.every(exists)) return;

  const loopStatus = read("commands/loop-status.md");
  if (!loopStatus.includes(MISSION_STATUS_COMMAND) || /node\s+(?:\.\/)?scripts\/mission-status\.mjs/.test(loopStatus)) {
    fail("commands/loop-status.md: mission-status must run from the config directory, not project-relative scripts/");
  }

  const status = read("scripts/mission-status.mjs");
  for (const token of ["inspectLoopState", "readLoopHistory", "--json", "next_action"]) {
    if (!status.includes(token)) fail(`${required[0]}: missing mission status token ${token}`);
  }

  const observer = read("scripts/mission-runtime-observer.mjs");
  for (const token of ["session.status", "session.compacted", "session.error", "child_session_ids"]) {
    if (!observer.includes(token)) fail(`${required[1]}: missing observer token ${token}`);
  }

  const plugin = read("runtime/v1/mission-runtime.ts");
  for (const token of ["event:", "chat.message", "showToast", "mission-runtime-observer.mjs"]) {
    if (!plugin.includes(token)) fail(`${required[3]}: missing plugin token ${token}`);
  }
  const entry = read("plugins/mission-runtime.ts");
  for (const token of ["oak.mission-runtime", "server:", "setup:"]) {
    if (!entry.includes(token)) fail(`plugins/mission-runtime.ts: missing plugin token ${token}`);
  }
  const v2Plugin = read("runtime/v2/mission-runtime.ts");
  const v2Events = read("runtime/v2/mission-events.mjs");
  if (!v2Plugin.includes("event.subscribe")) {
    fail("runtime/v2/mission-runtime.ts: missing plugin token event.subscribe");
  }
  if (/writeFile|appendFile|rename|\.opencode\/loops/.test(`${observer}\n${plugin}\n${entry}\n${v2Plugin}\n${v2Events}`)) {
    fail("mission runtime observer: must not write durable loop state");
  }
  for (const rel of ["runtime/v1/mission-runtime.ts", "runtime/v2/mission-runtime.ts"]) {
    if (!read(rel).includes("appendRunEvent")) {
      fail(`${rel}: run events must go through appendRunEvent only`);
    }
  }
}

checkConfig();
checkAgentsIndex();
checkFrontmatter();
checkOrchestrationContracts();
checkAgentDocsCoverage();
checkCommandDocsCoverage();
checkLoopContract();
checkAutonomousContract();
checkLeadRouterContract();
checkSmallGateContract();
checkFeatureContract();
checkPlanContract();
checkHarnessDocs();
checkEvolutionRuns();
checkTaskContractSurface();
checkResultContractSurface();
checkVerificationAuthorityContract();
checkInitContextPolicy();
checkMechanismRegistries();
checkRouterScenarios();
checkRoutingReplaySurface();
checkAdversarialHarnessSurface();
checkEvolveContract();
checkSessionSourceDocs();
checkRuntimeEvidenceLocation();
checkCrossAgentContract();
checkCommandContracts();
checkSkillRegistryPresence();
checkLeadSkillResolution();
checkAgentSkillLoading();
checkCanonicalReviewPolicy();
checkSkillRegistryGenerator();
checkInitCommand();
checkAutoForecastContract();
checkStrictTddContract();
checkContextQuarantineContract();
checkMemoryAsHintContract();
checkPreflightAuditContract();
checkOrchestratedReviewContract();
checkHitlDurableContract();
checkRoutingDeclarativoContract();
checkBlockedCloseoutLanguage();
checkRetryPoliciesContract();
checkRuleOwners();
checkInstalledContractsReachable();
checkEnvironmentFilesAsk();
checkShellPermissionsMatchContracts();
checkShellExportGuardContract();
checkRuntimePermissionPolicy();
checkOpenDesignToolContract();
checkMissionRuntimeContract();
checkDeveloperGitPermissions();

if (errors.length > 0) {
  console.error("Harness check failed:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log("Harness check passed.");
