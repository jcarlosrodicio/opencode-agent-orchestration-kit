#!/usr/bin/env node

import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "./check-compatibility.mjs";
import { parseStableVersion, readCanonicalVersion, formatVersion, compareStableVersions } from "./version.mjs";
import { isEntrypoint } from "../opencode/scripts/entrypoint.mjs";
import { roleViolations } from "../opencode/scripts/runtime-permission-policy.mjs";

export const SCHEMA_VERSION = 1;
export const PROTECTED_ROOT_FILES = [
  "AGENTS.md",
  "opencode.json",
  "package.json",
  "package-lock.json",
  "tui.json",
];

const DOCTOR_CHECK_IDS = [
  "opencode-version",
  "node-version",
  "dependencies",
  "installed-files",
  "file-drift",
  "required-configuration",
  "optional-plugins",
  "plugin-entries",
  "permissions",
  "agent-permissions",
  "executable-scripts",
  "oak-command",
  "skill-registry",
  "compatibility",
  "legacy-residue",
];

function doctorCheck(id, status, summary, action = null) {
  if (!DOCTOR_CHECK_IDS.includes(id)) throw invalid("doctor check id is invalid");
  if (!["pass", "info", "action-required", "not-applicable"].includes(status)) {
    throw invalid("doctor check status is invalid");
  }
  if (typeof summary !== "string" || summary.length === 0 || summary.includes("\n")) {
    throw invalid("doctor check summary must be one non-empty line");
  }
  if (status === "action-required") {
    if (typeof action !== "string" || action.length === 0 || action.includes("\n")) {
      throw invalid("action-required doctor check must have one action line");
    }
  } else if (action !== null) {
    throw invalid("non-actionable doctor check action must be null");
  }
  return { id, status, summary, action };
}

function summarizeDoctorChecks(checks) {
  const summary = { pass: 0, info: 0, actionRequired: 0, notApplicable: 0 };
  const keys = {
    pass: "pass",
    info: "info",
    "action-required": "actionRequired",
    "not-applicable": "notApplicable",
  };
  for (const check of checks) summary[keys[check.status]] += 1;
  return summary;
}

const PLUGIN_ENTRY_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs"]);
const PLUGIN_ENTRY_NAMES = new Set(["server", "index"]);
const PLUGIN_ENTRY_RUNTIME_EXPORT = /(?:^|[{,\s])["']?(?:setup|server)["']?\s*[:(]/;

// Static, best-effort view of a plugin entry's default export. It never runs
// the file; a default export it cannot follow is treated as missing.
function defaultExportObject(text) {
  const marker = /\bexport\s+default\s*/.exec(text);
  if (!marker) return null;
  const tail = text.slice(marker.index + marker[0].length).trimStart();
  let object;
  if (tail.startsWith("{")) {
    object = tail.slice(tail.indexOf("{"));
  } else {
    const identifier = /^([A-Za-z_$][\w$]*)/.exec(tail);
    if (!identifier) return null;
    const declaration = new RegExp(`(?:const|let|var)\\s+${identifier[1]}\\b[^=]*=\\s*\\{`).exec(text);
    if (!declaration) return null;
    object = text.slice(declaration.index + declaration[0].length - 1);
  }
  let depth = 0;
  for (let index = 0; index < object.length; index += 1) {
    if (object[index] === "{") depth += 1;
    else if (object[index] === "}") {
      depth -= 1;
      if (depth === 0) return object.slice(0, index + 1);
    }
  }
  return object;
}

function pluginEntryExposesRuntime(text) {
  const object = defaultExportObject(text);
  return object !== null && PLUGIN_ENTRY_RUNTIME_EXPORT.test(object);
}

// Keep filesystem failures actionable without echoing absolute paths: the
// plugin entry check names the configuration file relative to the target.
function pluginConfigReadError(relative, error) {
  if (error?.code === "INVALID_INVOCATION") return error;
  const reason = {
    EACCES: "permission denied",
    EPERM: "permission denied",
    ENOENT: "missing",
    EISDIR: "not a regular file",
  }[error?.code] ?? "unreadable";
  return invalid(`${relative} cannot be read: ${reason}`);
}

/** A few names and the count of the rest, on one line. */
function nameFiles(paths) {
  const shown = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}

/**
 * What the user can do about files that no longer match the manifest: first what
 * blocks an upgrade, then the kept files whose kit version has moved on.
 */
function fileDriftDoctorCheck(plan) {
  const named = (list, ...classes) => list.filter((entry) => classes.includes(entry.classification)).map((entry) => entry.path);
  const edited = named(plan.blockers, "owned-modified", "obsolete-modified");
  const collisions = named(plan.blockers, "unowned-conflict");
  const missing = [...named(plan.blockers, "owned-missing"), ...named(plan.warnings, "preserved-missing")];
  const outdated = named(plan.warnings, "preserved-source-changed", "preserved-both-changed");
  const obsolete = named(plan.warnings, "obsolete-preserved-present", "obsolete-preserved-missing");
  const actionRequired = (summary, action) => doctorCheck("file-drift", "action-required", summary, action);
  if (edited.length > 0) {
    return actionRequired(
      `local changes in kit files: ${nameFiles(edited)}`,
      "run oak upgrade --dry-run; oak upgrade --keep FILE keeps your version of a file and updates the rest",
    );
  }
  if (collisions.length > 0) {
    return actionRequired(
      `your own files are where this version installs its own: ${nameFiles(collisions)}`,
      "rename them, or keep them with oak upgrade --keep FILE",
    );
  }
  if (missing.length > 0) {
    return actionRequired(`missing kit files: ${nameFiles(missing)}`, "copy them back from the kit, then run oak upgrade");
  }
  if (outdated.length > 0) {
    return actionRequired(
      `the kit changed files you keep: ${nameFiles(outdated)}`,
      `merge the kit's version of ${outdated[0]} into yours, then run oak doctor --accept-preserved ${outdated[0]} and type the line it prints`,
    );
  }
  if (obsolete.length > 0) {
    return actionRequired(`files you keep that the kit no longer has: ${nameFiles(obsolete)}`, "run oak upgrade to stop tracking them; it does not delete them");
  }
  if (plan.blockers.length > 0) {
    return actionRequired("the kit and the installation have incompatible versions", "see the version state above");
  }
  return plan.warnings.some((warning) => warning.classification === "preserved-user-changed")
    ? doctorCheck("file-drift", "info", "preserved user configuration changed without source drift")
    : doctorCheck("file-drift", "pass", "managed file hashes match their approved state");
}

function renderDoctorReport(report) {
  const actions = {
    "not-installed": "run install --dry-run",
    current: "none",
    "upgrade-available": "run upgrade --dry-run",
    "source-older": "use a source checkout at least as new as the installation",
    "same-version-different-payload": "fix the release identity mismatch",
    "invalid-version-state": "repair the invalid version state",
  };
  const expectedSummary = summarizeDoctorChecks(report.checks);
  if (JSON.stringify(expectedSummary) !== JSON.stringify(report.summary)) {
    throw invalid("doctor report summary is inconsistent");
  }
  const lifecycleActionable = report.versionState !== "current"
    || report.blockers.length > 0
    || report.activeTransaction
    || report.activeLock
    || report.cleanupResidue.length > 0;
  const actionable = lifecycleActionable
    || report.checks.some((check) => check.status === "action-required");
  const lines = [
    `doctor: ${actionable ? "action required" : "healthy"}; source=${report.sourceVersion ?? "invalid"}; installed=${report.installedVersion ?? "none"}; version=${report.versionState}; action=${actionable && report.versionState === "current" ? "see below" : actions[report.versionState]}`,
  ];
  for (const check of report.checks) {
    lines.push(`[${check.status}] ${check.id}: ${check.summary}`);
    if (check.status === "action-required") lines.push(`  action: ${check.action}`);
  }
  lines.push(
    `summary: pass=${report.summary.pass} info=${report.summary.info} action-required=${report.summary.actionRequired} not-applicable=${report.summary.notApplicable}`,
  );
  return `${lines.join("\n")}\n`;
}

function parseRuntimeVersion(value, label) {
  if (typeof value !== "string") throw invalid(`${label} version is invalid`);
  const canonical = value.trim().replace(/^v(?=\d)/, "");
  try {
    return parseStableVersion(canonical);
  } catch {
    throw invalid(`${label} version is invalid`);
  }
}

function nodeSatisfiesCanonicalEngines(versionValue, engines) {
  const version = parseRuntimeVersion(versionValue, "Node");
  if (typeof engines !== "string") throw invalid("Node compatibility contract is invalid");
  const ranges = engines.split(" || ");
  if (ranges.length === 0) throw invalid("Node compatibility contract is invalid");
  return ranges.some((range) => {
    if (!range.startsWith("^")) throw invalid("Node compatibility contract is invalid");
    const floor = parseRuntimeVersion(range.slice(1), "Node compatibility");
    return version.major === floor.major && compareStableVersions(version.canonical, floor.canonical) >= 0;
  });
}

function versionInRange(canonical, range, minimum, label) {
  const match = /^>=(\d+\.\d+\.\d+) <(\d+\.\d+\.\d+)$/.exec(range);
  if (!match) throw invalid("OpenCode compatibility contract is invalid");
  const lower = parseRuntimeVersion(match[1], label);
  const upper = parseRuntimeVersion(match[2], label);
  if (lower.canonical !== parseRuntimeVersion(minimum, label).canonical) {
    throw invalid("OpenCode compatibility contract is invalid");
  }
  return compareStableVersions(canonical, lower.canonical) >= 0
    && compareStableVersions(canonical, upper.canonical) < 0;
}

function opencodeCompatibilityLine(versionValue, compatibility) {
  const version = parseRuntimeVersion(versionValue, "OpenCode");
  const v1 = compatibility.opencode; // oak:v1-only
  if (versionInRange(version.canonical, v1.supported_range, v1.minimum_tested, "OpenCode compatibility")) return "v1"; // oak:v1-only
  const v2 = compatibility.opencode_v2;
  if (v2 && versionInRange(version.canonical, v2.supported_range, v2.minimum_tested, "OpenCode 2 compatibility")) return "v2";
  return null;
}

const COMMAND_FLAGS = {
  install: new Set(["dryRun", "force", "target", "help"]),
  upgrade: new Set(["dryRun", "keep", "target", "help"]),
  doctor: new Set(["acceptPreserved", "target", "help"]),
  uninstall: new Set(["dryRun", "yes", "target", "help"]),
  rollback: new Set(["dryRun", "target", "help"]),
};

const USAGE = {
  install: "Usage: ./install.sh [--dry-run] [--force] [--target PATH]",
  upgrade: "Usage: ./upgrade.sh [--dry-run] [--keep FILE]... [--target PATH]",
  doctor: "Usage: ./doctor.sh [--accept-preserved PATH] [--target PATH]",
  uninstall: "Usage: ./uninstall.sh [--dry-run] [--yes] [--target PATH]",
  rollback: "Usage: ./rollback.sh [--dry-run] [--target PATH]",
};

function invalid(message) {
  const error = new Error(message);
  error.code = "INVALID_INVOCATION";
  return error;
}

export function parseCliArgs(command, argv) {
  const allowed = COMMAND_FLAGS[command];
  if (!allowed) throw invalid(`Unknown command: ${command ?? ""}`);

  const options = {
    command,
    dryRun: false,
    force: false,
    yes: false,
    help: false,
    target: undefined,
    acceptPreserved: undefined,
    keep: [],
  };

  const flagSpecs = {
    "--dry-run": ["dryRun", false],
    "--force": ["force", false],
    "--yes": ["yes", false],
    "-y": ["yes", false],
    "--help": ["help", false],
    "-h": ["help", false],
    "--target": ["target", true],
    "--accept-preserved": ["acceptPreserved", true],
    "--keep": ["keep", true],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const spec = flagSpecs[argument];
    if (!spec) throw invalid(`Unknown argument: ${argument}`);
    const [name, takesValue] = spec;
    if (!allowed.has(name)) throw invalid(`${argument} is not valid for ${command}`);
    if (takesValue) {
      if (index + 1 >= argv.length || argv[index + 1].startsWith("--")) {
        throw invalid(`${argument} requires a path`);
      }
      if (name === "keep") options.keep.push(argv[index + 1]);
      else options[name] = argv[index + 1];
      index += 1;
    } else {
      options[name] = true;
    }
  }

  return options;
}

export function resolveTarget(options, env = process.env) {
  if (options.target !== undefined) {
    if (options.target.length === 0) throw invalid("--target must not be empty");
    return options.target;
  }
  if (Object.hasOwn(env, "OPENCODE_CONFIG_DIR")) {
    if (!env.OPENCODE_CONFIG_DIR) throw invalid("OPENCODE_CONFIG_DIR must not be empty");
    return env.OPENCODE_CONFIG_DIR;
  }
  if (!env.HOME) throw invalid("HOME is required when no target is configured");
  return path.join(env.HOME, ".config", "opencode");
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function normalizeManagedPath(value) {
  if (typeof value !== "string" || value.length === 0) throw invalid("managed path must be non-empty");
  if (/[\0-\x1f\x7f]/.test(value)) throw invalid("managed path contains control characters");
  if (value.includes("\\") || path.posix.isAbsolute(value)) throw invalid("managed path must be relative POSIX syntax");
  const normalized = path.posix.normalize(value);
  if (normalized !== value || value.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw invalid(`managed path is not normalized: ${value}`);
  }
  if (value === ".oak" || value.startsWith(".oak/")) throw invalid(`managed path uses reserved .oak namespace: ${value}`);
  return value;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function inventorySource(sourceRoot, deps = {}) {
  const fsOps = deps.fsOps ?? fs;
  const entries = [];

  function walk(directory, prefix = "") {
    const names = fsOps.readdirSync(directory).sort();
    for (const name of names) {
      if (prefix === "" && name === "node_modules") continue;
      const relative = prefix ? `${prefix}/${name}` : name;
      if (relative === ".oak" || relative.startsWith(".oak/")) {
        throw invalid(`source payload uses reserved .oak namespace: ${relative}`);
      }
      const fullPath = path.join(directory, name);
      const stat = fsOps.lstatSync(fullPath);
      if (stat.isSymbolicLink()) throw invalid(`source symlink is not allowed: ${relative}`);
      if (stat.isDirectory()) {
        walk(fullPath, relative);
        continue;
      }
      if (!stat.isFile()) throw invalid(`source entry is not a regular file: ${relative}`);
      const managedPath = normalizeManagedPath(relative);
      const bytes = fsOps.readFileSync(fullPath);
      entries.push({ path: managedPath, sha256: sha256(bytes), mode: stat.mode & 0o777 });
    }
  }

  const rootStat = fsOps.lstatSync(sourceRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw invalid("source payload root must be a non-symlink directory");
  walk(sourceRoot);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return {
    entries,
    payloadSha256: sha256(Buffer.from(`${canonicalJson(entries)}\n`, "utf8")),
  };
}

function isInside(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveExistingComponents(absolutePath, fsOps = fs) {
  let existing = absolutePath;
  const suffix = [];
  while (!lstatIfExists(existing, fsOps)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    suffix.unshift(path.basename(existing));
    existing = parent;
  }
  const resolved = fsOps.realpathSync(existing);
  return path.join(resolved, ...suffix);
}

export function assertSafeTarget({ targetRoot, repositoryRoot, sourceRoot, fsOps = fs }) {
  const target = resolveExistingComponents(path.resolve(targetRoot), fsOps);
  const repository = resolveExistingComponents(path.resolve(repositoryRoot), fsOps);
  const source = resolveExistingComponents(path.resolve(sourceRoot), fsOps);
  if (target === path.parse(target).root) throw invalid("target filesystem root is unsafe");

  if (target === repository || isInside(repository, target)) {
    throw invalid("target must not equal or contain the repository root");
  }
  const targetStat = lstatIfExists(target, fsOps);
  const sourceStat = lstatIfExists(source, fsOps);
  const sameSourceNode = targetStat && sourceStat && targetStat.dev === sourceStat.dev && targetStat.ino === sourceStat.ino;
  if (target === source || sameSourceNode || isInside(target, source) || isInside(source, target)) {
    throw invalid("target must not equal, contain, or be inside the source payload");
  }
  if (isInside(target, repository)) {
    throw invalid("target must not be inside the repository root");
  }
  return target;
}

function assertExactKeys(value, expected, label, options = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  const optional = new Set(options.optional ?? []);
  const unknown = actual.filter((key) => !wanted.includes(key));
  const missing = wanted.filter((key) => !actual.includes(key) && !optional.has(key));
  if (unknown.length > 0) throw invalid(`${label} has unknown field: ${unknown[0]}`);
  if (missing.length > 0) throw invalid(`${label} is missing field: ${missing[0]}`);
}

function assertCommit(value, label) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) {
    throw invalid(`${label} must be a lowercase Git commit`);
  }
}

function assertHash(value, label) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw invalid(`${label} must be a lowercase SHA-256 digest`);
}

function assertMode(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 0o777) throw invalid(`${label} mode must be an integer from 0000 through 0777`);
}

function assertTimestamp(value, label) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw invalid(`${label} must be an ISO-8601 timestamp`);
}

const MANIFEST_KEYS = [
  "schema_version", "manager", "kit_version", "payload_sha256", "created_at", "updated_at",
  "last_transaction_id", "owned_files", "preserved_files",
];
const OPTIONAL_MANIFEST_KEYS = ["release_provenance"];
const RELEASE_CONTEXT_KEYS = ["source_commit", "public_commit", "checks_result"];
const RELEASE_PROVENANCE_KEYS = [
  "source_commit", "public_commit", "kit_version", "payload_sha256", "checks_result",
];
const OWNED_KEYS = ["path", "sha256", "mode"];
const PRESERVED_KEYS = [
  "path", "observed_sha256", "observed_mode", "source_sha256", "source_mode",
  "reason", "merge_acknowledgement",
];
const ACK_KEYS = [
  "target_sha256", "target_mode", "source_sha256", "source_mode", "acknowledged_at",
];

export function validateManifest(manifest) {
  assertExactKeys(manifest, [...MANIFEST_KEYS, ...OPTIONAL_MANIFEST_KEYS], "manifest", { optional: OPTIONAL_MANIFEST_KEYS });
  if (manifest.schema_version !== SCHEMA_VERSION) throw invalid("manifest schema_version must be 1");
  if (manifest.manager !== "opencode-agent-orchestration-kit") throw invalid("manifest manager is invalid");
  try {
    parseStableVersion(manifest.kit_version);
  } catch (error) {
    throw invalid(`manifest kit_version is invalid: ${error.message}`);
  }
  assertHash(manifest.payload_sha256, "manifest payload_sha256");
  assertTimestamp(manifest.created_at, "manifest created_at");
  assertTimestamp(manifest.updated_at, "manifest updated_at");
  if (typeof manifest.last_transaction_id !== "string" || manifest.last_transaction_id.length === 0) {
    throw invalid("manifest last_transaction_id must be non-empty");
  }
  if (!Array.isArray(manifest.owned_files) || !Array.isArray(manifest.preserved_files)) {
    throw invalid("manifest ownership lists must be arrays");
  }
  if (manifest.release_provenance !== undefined) {
    validateReleaseProvenance(manifest.release_provenance, {
      kitVersion: manifest.kit_version,
      payloadSha256: manifest.payload_sha256,
    });
  }

  const allPaths = new Set();
  let previousPath = null;
  for (const entry of manifest.owned_files) {
    assertExactKeys(entry, OWNED_KEYS, "owned_files entry");
    normalizeManagedPath(entry.path);
    if (previousPath !== null && previousPath.localeCompare(entry.path) >= 0) {
      throw invalid(previousPath === entry.path ? `duplicate manifest path: ${entry.path}` : "owned_files must be sorted by path");
    }
    previousPath = entry.path;
    allPaths.add(entry.path);
    assertHash(entry.sha256, `owned_files ${entry.path} sha256`);
    assertMode(entry.mode, `owned_files ${entry.path}`);
  }

  previousPath = null;
  for (const entry of manifest.preserved_files) {
    assertExactKeys(entry, PRESERVED_KEYS, "preserved_files entry");
    normalizeManagedPath(entry.path);
    if (previousPath !== null && previousPath.localeCompare(entry.path) >= 0) {
      throw invalid(previousPath === entry.path ? `duplicate manifest path: ${entry.path}` : "preserved_files must be sorted by path");
    }
    previousPath = entry.path;
    if (allPaths.has(entry.path)) throw invalid(`owned and preserved paths overlap: ${entry.path}`);
    allPaths.add(entry.path);
    assertHash(entry.observed_sha256, `preserved_files ${entry.path} observed_sha256`);
    assertMode(entry.observed_mode, `preserved_files ${entry.path} observed`);
    assertHash(entry.source_sha256, `preserved_files ${entry.path} source_sha256`);
    assertMode(entry.source_mode, `preserved_files ${entry.path} source`);
    if (!["preexisting-user-file", "preexisting-exact-match"].includes(entry.reason)) {
      throw invalid(`preserved_files ${entry.path} reason is invalid`);
    }
    if (entry.merge_acknowledgement !== null) {
      assertExactKeys(entry.merge_acknowledgement, ACK_KEYS, "merge_acknowledgement");
      assertHash(entry.merge_acknowledgement.target_sha256, "merge_acknowledgement target_sha256");
      assertMode(entry.merge_acknowledgement.target_mode, "merge_acknowledgement target");
      assertHash(entry.merge_acknowledgement.source_sha256, "merge_acknowledgement source_sha256");
      assertMode(entry.merge_acknowledgement.source_mode, "merge_acknowledgement source");
      assertTimestamp(entry.merge_acknowledgement.acknowledged_at, "merge_acknowledgement acknowledged_at");
    }
  }
  return manifest;
}

export function validateReleaseProvenance(provenance, expected = {}) {
  assertExactKeys(provenance, RELEASE_PROVENANCE_KEYS, "release_provenance");
  assertCommit(provenance.source_commit, "release_provenance source_commit");
  assertCommit(provenance.public_commit, "release_provenance public_commit");
  try {
    parseStableVersion(provenance.kit_version);
  } catch (error) {
    throw invalid(`release_provenance kit_version is invalid: ${error.message}`);
  }
  assertHash(provenance.payload_sha256, "release_provenance payload_sha256");
  if (provenance.checks_result !== "passed") {
    throw invalid("release_provenance checks_result must be passed");
  }
  if (expected.kitVersion !== undefined && provenance.kit_version !== expected.kitVersion) {
    throw invalid("release_provenance kit_version does not match manifest");
  }
  if (expected.payloadSha256 !== undefined && provenance.payload_sha256 !== expected.payloadSha256) {
    throw invalid("release_provenance payload_sha256 does not match manifest");
  }
  return provenance;
}

function readReleaseContext(environment) {
  const values = {
    source_commit: environment.OAK_RELEASE_SOURCE_COMMIT,
    public_commit: environment.OAK_RELEASE_PUBLIC_COMMIT,
    checks_result: environment.OAK_RELEASE_CHECKS_RESULT,
  };
  const present = Object.values(values).some((value) => value !== undefined && value !== "");
  if (!present) return null;
  assertExactKeys(values, RELEASE_CONTEXT_KEYS, "release context");
  if (RELEASE_CONTEXT_KEYS.some((key) => typeof values[key] !== "string" || values[key].length === 0)) {
    throw invalid("release context must provide source, public, and checks identities");
  }
  assertCommit(values.source_commit, "release context source_commit");
  assertCommit(values.public_commit, "release context public_commit");
  if (values.checks_result !== "passed") throw invalid("release context checks_result must be passed");
  return values;
}

export function canonicalManifestBytes(manifest) {
  validateManifest(manifest);
  return Buffer.from(`${canonicalJson(manifest)}\n`, "utf8");
}

const TRANSACTION_KEYS = [
  "schema_version", "transaction_id", "command", "status", "rollback_origin",
  "created_at", "source_payload_sha256", "previous_manifest", "next_manifest",
  "previous_manifest_sha256", "next_manifest_sha256", "lock", "operations",
  "completed_operation_indexes", "rollback_completed_operation_indexes",
  "manifest_write_completed", "rollback_manifest_write_completed",
];
const LOCK_KEYS = ["transaction_id", "pid", "command", "created_at"];
const OPERATION_KEYS = [
  "index", "kind", "path", "before_sha256", "before_mode", "after_sha256",
  "after_mode", "backup_path",
];

function assertNullableStatePair(hash, mode, label) {
  if ((hash === null) !== (mode === null)) throw invalid(`${label} hash and mode must both be null or both be present`);
  if (hash !== null) {
    assertHash(hash, `${label} hash`);
    assertMode(mode, label);
  }
}

function validateManifestPair(transaction, name) {
  const manifest = transaction[`${name}_manifest`];
  const digest = transaction[`${name}_manifest_sha256`];
  if (manifest === null) {
    if (digest !== null) throw invalid(`${name}_manifest_sha256 must be null when ${name}_manifest is null`);
    return false;
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw invalid(`${name}_manifest must be null or a complete manifest`);
  try {
    validateManifest(manifest);
  } catch (error) {
    throw invalid(`${name}_manifest is invalid: ${error.message}`);
  }
  assertHash(digest, `${name}_manifest_sha256`);
  if (sha256(canonicalManifestBytes(manifest)) !== digest) throw invalid(`${name}_manifest_sha256 does not match canonical manifest bytes`);
  return true;
}

function validateBackupPath(value, label) {
  if (typeof value !== "string" || !value.startsWith("files/")) throw invalid(`${label} backup must be below files/`);
  normalizeManagedPath(value);
  if (value.split("/").includes(".oak")) throw invalid(`${label} backup uses reserved .oak component`);
}

export function validateTransaction(transaction) {
  assertExactKeys(transaction, TRANSACTION_KEYS, "transaction");
  if (transaction.schema_version !== SCHEMA_VERSION) throw invalid("transaction schema_version must be 1");
  if (typeof transaction.transaction_id !== "string" || transaction.transaction_id.length === 0) throw invalid("transaction_id must be non-empty");
  if (!["install", "upgrade", "accept-preserved", "uninstall"].includes(transaction.command)) throw invalid("transaction command is invalid");
  assertTimestamp(transaction.created_at, "transaction created_at");
  assertHash(transaction.source_payload_sha256, "source_payload_sha256");

  const statusOrigins = new Set([
    "planned:none", "applying:none", "committed:none",
    "rolling-back:interrupted-forward", "rolled-back:interrupted-forward",
    "rolling-back:committed-operation", "rolled-back:committed-operation",
  ]);
  if (!statusOrigins.has(`${transaction.status}:${transaction.rollback_origin}`)) {
    throw invalid("transaction status and rollback_origin combination is invalid");
  }

  const hasPrevious = validateManifestPair(transaction, "previous");
  const hasNext = validateManifestPair(transaction, "next");
  const expectedPresence = {
    install: [false, true],
    upgrade: [true, true],
    "accept-preserved": [true, true],
    uninstall: [true, false],
  }[transaction.command];
  if (hasPrevious !== expectedPresence[0] || hasNext !== expectedPresence[1]) {
    throw invalid(`transaction manifest presence pair is invalid for ${transaction.command}`);
  }

  assertExactKeys(transaction.lock, LOCK_KEYS, "transaction lock");
  if (transaction.lock.transaction_id !== transaction.transaction_id) throw invalid("transaction lock transaction_id mismatch");
  if (!Number.isInteger(transaction.lock.pid) || transaction.lock.pid <= 0) throw invalid("transaction lock pid is invalid");
  if (![transaction.command, "rollback"].includes(transaction.lock.command)) throw invalid("transaction lock command is invalid");
  assertTimestamp(transaction.lock.created_at, "transaction lock created_at");

  if (!Array.isArray(transaction.operations)) throw invalid("transaction operations must be an array");
  const paths = new Set();
  for (let index = 0; index < transaction.operations.length; index += 1) {
    const operation = transaction.operations[index];
    assertExactKeys(operation, OPERATION_KEYS, "transaction operation");
    if (operation.index !== index) throw invalid("operation indexes must be unique and consecutive");
    if (!["add", "update", "remove"].includes(operation.kind)) throw invalid(`operation kind is invalid: ${operation.kind}`);
    normalizeManagedPath(operation.path);
    if (paths.has(operation.path)) throw invalid(`duplicate operation path: ${operation.path}`);
    paths.add(operation.path);
    assertNullableStatePair(operation.before_sha256, operation.before_mode, `${operation.kind} before-state`);
    assertNullableStatePair(operation.after_sha256, operation.after_mode, `${operation.kind} after-state`);
    if (operation.kind === "add") {
      if (operation.before_sha256 !== null) throw invalid("add before-state must be absent");
      if (operation.after_sha256 === null) throw invalid("add after-state is required");
      if (operation.backup_path !== null) throw invalid("add operation cannot have a backup");
    } else if (operation.kind === "update") {
      if (operation.before_sha256 === null || operation.after_sha256 === null) throw invalid("update before and after states are required");
      if (operation.backup_path === null) throw invalid("update operation requires a backup");
      validateBackupPath(operation.backup_path, "update");
    } else {
      if (operation.before_sha256 === null) throw invalid("remove before-state is required");
      if (operation.after_sha256 !== null) throw invalid("remove after-state must be absent");
      if (operation.backup_path === null) throw invalid("remove operation requires a backup");
      validateBackupPath(operation.backup_path, "remove");
    }
  }

  const validateIndexes = (values, label) => {
    if (!Array.isArray(values) || values.some((value) => !Number.isInteger(value))) throw invalid(`${label} must be an integer array`);
    if (new Set(values).size !== values.length || values.some((value) => value < 0 || value >= transaction.operations.length)) {
      throw invalid(`${label} contains invalid completed indexes`);
    }
  };
  validateIndexes(transaction.completed_operation_indexes, "completed_operation_indexes");
  validateIndexes(transaction.rollback_completed_operation_indexes, "rollback_completed_operation_indexes");
  if (transaction.rollback_completed_operation_indexes.some((value) => !transaction.completed_operation_indexes.includes(value))) {
    throw invalid("rollback progress may reference only forward-completed operations");
  }
  if (transaction.rollback_completed_operation_indexes.length > 0 && !["rolling-back", "rolled-back"].includes(transaction.status)) {
    throw invalid("rollback progress requires a rolling-back status");
  }
  if (typeof transaction.manifest_write_completed !== "boolean" || typeof transaction.rollback_manifest_write_completed !== "boolean") {
    throw invalid("manifest progress fields must be boolean");
  }
  if (transaction.rollback_manifest_write_completed && (!transaction.manifest_write_completed || !["rolling-back", "rolled-back"].includes(transaction.status))) {
    throw invalid("rollback manifest progress is inconsistent");
  }
  if (transaction.command === "accept-preserved") {
    if (transaction.operations.length !== 0) throw invalid("accept-preserved must be manifest-only");
    if (canonicalJson(transaction.previous_manifest.owned_files) !== canonicalJson(transaction.next_manifest.owned_files)) {
      throw invalid("accept-preserved cannot change owned files");
    }
    const previousByPath = new Map(transaction.previous_manifest.preserved_files.map((entry) => [entry.path, entry]));
    const changed = transaction.next_manifest.preserved_files.filter((entry) => canonicalJson(entry) !== canonicalJson(previousByPath.get(entry.path)));
    if (changed.length !== 1 || transaction.next_manifest.preserved_files.length !== transaction.previous_manifest.preserved_files.length) {
      throw invalid("accept-preserved must change exactly one preserved entry");
    }
    const nextEntry = changed[0];
    const previousEntry = previousByPath.get(nextEntry.path);
    const acknowledgement = nextEntry.merge_acknowledgement;
    if (!previousEntry || nextEntry.reason !== previousEntry.reason || !acknowledgement
      || acknowledgement.target_sha256 !== nextEntry.observed_sha256
      || acknowledgement.target_mode !== nextEntry.observed_mode
      || acknowledgement.source_sha256 !== nextEntry.source_sha256
      || acknowledgement.source_mode !== nextEntry.source_mode) {
      throw invalid("accept-preserved acknowledgement must match next-manifest baselines and preserve reason");
    }
  }
  return transaction;
}

function lstatIfExists(fullPath, fsOps = fs) {
  try {
    return fsOps.lstatSync(fullPath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function inspectTargetPath(targetRoot, relative, fsOps = fs) {
  const parts = relative.split("/");
  let current = targetRoot;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    const stat = lstatIfExists(current, fsOps);
    if (!stat) return { kind: "absent" };
    if (stat.isSymbolicLink()) throw invalid(`target symlink is not allowed: ${relative}`);
    if (index < parts.length - 1) {
      if (!stat.isDirectory()) throw invalid(`target parent is not a directory: ${relative}`);
      continue;
    }
    if (stat.isDirectory()) return { kind: "directory" };
    if (!stat.isFile()) throw invalid(`target entry is not a regular file: ${relative}`);
    const bytes = fsOps.readFileSync(current);
    return { kind: "file", sha256: sha256(bytes), mode: stat.mode & 0o777 };
  }
  return { kind: "absent" };
}

function readManifest(targetRoot, fsOps = fs) {
  const oakPath = path.join(targetRoot, ".oak");
  const oakStat = lstatIfExists(oakPath, fsOps);
  if (!oakStat) return null;
  if (oakStat.isSymbolicLink() || !oakStat.isDirectory()) throw invalid("target .oak must be a non-symlink directory");
  const manifestPath = path.join(oakPath, "manifest.json");
  const manifestStat = lstatIfExists(manifestPath, fsOps);
  if (!manifestStat) return null;
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) throw invalid("manifest.json must be a non-symlink regular file");
  let manifest;
  try {
    manifest = JSON.parse(fsOps.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw invalid(`manifest JSON is corrupt: ${error.message}`);
  }
  validateManifest(manifest);
  return manifest;
}

export function inspectInstallation({ sourceRoot, targetRoot, deps = {} }) {
  const fsOps = deps.fsOps ?? fs;
  const repositoryRoot = deps.repositoryRoot ?? path.dirname(sourceRoot);
  const safeTarget = assertSafeTarget({ targetRoot, repositoryRoot, sourceRoot, fsOps });
  const targetStat = lstatIfExists(safeTarget, fsOps);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
    throw invalid("target root must be a non-symlink directory or absent");
  }
  const source = inventorySource(sourceRoot, { fsOps });
  const manifest = targetStat ? readManifest(safeTarget, fsOps) : null;
  const paths = new Set(source.entries.map((entry) => entry.path));
  for (const entry of manifest?.owned_files ?? []) paths.add(entry.path);
  for (const entry of manifest?.preserved_files ?? []) paths.add(entry.path);
  const target = {};
  for (const relative of [...paths].sort()) target[relative] = targetStat ? inspectTargetPath(safeTarget, relative, fsOps) : { kind: "absent" };
  const fingerprint = sha256(Buffer.from(`${canonicalJson({ source, manifest, target })}\n`, "utf8"));
  return { sourceRoot, targetRoot: safeTarget, repositoryRoot, source, manifest, target, fingerprint };
}

function sameState(left, right) {
  return left?.kind === "file" && left.sha256 === right.sha256 && left.mode === right.mode;
}

function manifestEntryState(entry) {
  return { kind: "file", sha256: entry.sha256, mode: entry.mode };
}

function preservedEntry(source, target, reason) {
  return {
    path: source.path,
    observed_sha256: target.sha256,
    observed_mode: target.mode,
    source_sha256: source.sha256,
    source_mode: source.mode,
    reason,
    merge_acknowledgement: null,
  };
}

function makeNextManifest({ inspection, ownedFiles, preservedFiles, options }) {
  const now = (options.clock?.() ?? new Date()).toISOString();
  const kitVersion = parseStableVersion(options.kitVersion).canonical;
  const manifest = {
    schema_version: SCHEMA_VERSION,
    manager: "opencode-agent-orchestration-kit",
    kit_version: kitVersion,
    payload_sha256: inspection.source.payloadSha256,
    created_at: inspection.manifest?.created_at ?? now,
    updated_at: now,
    last_transaction_id: options.transactionId ?? "pending",
    owned_files: ownedFiles.sort((left, right) => left.path.localeCompare(right.path)),
    preserved_files: preservedFiles.sort((left, right) => left.path.localeCompare(right.path)),
  };
  if (options.releaseProvenance) {
    const releaseProvenance = {
      ...options.releaseProvenance,
      kit_version: kitVersion,
      payload_sha256: inspection.source.payloadSha256,
    };
    validateReleaseProvenance(releaseProvenance, {
      kitVersion,
      payloadSha256: inspection.source.payloadSha256,
    });
    manifest.release_provenance = releaseProvenance;
  }
  return manifest;
}

function classifyVersionState(sourceVersion, manifest, sourcePayloadSha256) {
  const source = parseStableVersion(sourceVersion).canonical;
  if (!manifest) return "not-installed";
  const installed = parseStableVersion(manifest.kit_version).canonical;
  const comparison = compareStableVersions(source, installed);
  if (comparison > 0) return "upgrade-available";
  if (comparison < 0) return "source-older";
  return manifest.payload_sha256 === sourcePayloadSha256
    ? "current"
    : "same-version-different-payload";
}

export function buildPlan({ command, inspection, options = {} }) {
  if (!["install", "upgrade", "uninstall", "accept-preserved"].includes(command)) throw invalid(`cannot build plan for ${command}`);
  if (command === "install" && inspection.manifest) throw invalid("install requires absent manifest; use upgrade");
  if (command !== "install" && !inspection.manifest) {
    throw invalid(`${command} requires a valid active manifest: OAK did not install this configuration. Run oak doctor to see its state, or oak install --dry-run to see what an installation would change`);
  }

  const sourceByPath = new Map(inspection.source.entries.map((entry) => [entry.path, entry]));
  const ownedByPath = new Map((inspection.manifest?.owned_files ?? []).map((entry) => [entry.path, entry]));
  const preservedByPath = new Map((inspection.manifest?.preserved_files ?? []).map((entry) => [entry.path, entry]));
  const entries = [];
  const blockers = [];
  const warnings = [];
  const nextOwned = [];
  const nextPreserved = [];
  const allPaths = new Set([...sourceByPath.keys(), ...ownedByPath.keys(), ...preservedByPath.keys()]);
  const keep = new Set((options.keep ?? []).map(normalizeManagedPath));
  for (const managedPath of keep) {
    if (!allPaths.has(managedPath)) throw invalid(`--keep ${managedPath}: OAK does not manage this file`);
    const target = inspection.target[managedPath];
    if (target?.kind !== "file") throw invalid(`--keep ${managedPath}: there is no file to keep`);
    const unchanged = ownedByPath.has(managedPath) ? manifestEntryState(ownedByPath.get(managedPath)) : null;
    if (unchanged && sameState(target, unchanged)) throw invalid(`--keep ${managedPath}: the file has no local changes`);
  }
  const versionState = command === "upgrade"
    ? classifyVersionState(options.kitVersion, inspection.manifest, inspection.source.payloadSha256)
    : null;
  if (versionState === "source-older" || versionState === "same-version-different-payload") {
    blockers.push({ path: "kit_version", classification: versionState });
  }

  for (const managedPath of [...allPaths].sort()) {
    const source = sourceByPath.get(managedPath);
    const owned = ownedByPath.get(managedPath);
    const preserved = preservedByPath.get(managedPath);
    const target = inspection.target[managedPath] ?? { kind: "absent" };

    if (command === "install") {
      if (target.kind === "absent") {
        entries.push({ kind: "add", path: managedPath, before: null, after: source, reason: "new" });
        nextOwned.push(source);
      } else if (target.kind !== "file") {
        blockers.push({ path: managedPath, classification: "unowned-conflict", reason: "structural-collision" });
      } else if (sameState(target, source)) {
        entries.push({ kind: "adopt", path: managedPath, before: target, after: source, reason: "unowned-match" });
        nextOwned.push(source);
      } else if (PROTECTED_ROOT_FILES.includes(managedPath)) {
        if (options.force) {
          entries.push({ kind: "update", path: managedPath, before: target, after: source, reason: "force-authorized" });
          nextOwned.push(source);
        } else {
          entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "preexisting-user-file" });
          nextPreserved.push(preservedEntry(source, target, "preexisting-user-file"));
          warnings.push({ path: managedPath, classification: "preserved-user" });
        }
      } else if (options.force) {
        entries.push({ kind: "update", path: managedPath, before: target, after: source, reason: "force-authorized" });
        nextOwned.push(source);
      } else {
        blockers.push({ path: managedPath, classification: "unowned-conflict" });
      }
      continue;
    }

    if (command === "uninstall") {
      if (owned) {
        if (sameState(target, manifestEntryState(owned))) {
          entries.push({ kind: "remove", path: managedPath, before: target, after: null, reason: "owned-unchanged" });
        } else {
          warnings.push({ path: managedPath, classification: target.kind === "absent" ? "owned-missing" : "owned-modified" });
        }
      } else if (preserved) {
        warnings.push({ path: managedPath, classification: "preserved-user" });
      }
      continue;
    }

    if (owned) {
      const installed = manifestEntryState(owned);
      if (!source) {
        if (sameState(target, installed)) {
          entries.push({ kind: "remove", path: managedPath, before: target, after: null, reason: "obsolete-unchanged" });
        } else if (keep.has(managedPath)) {
          entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "source-removed" });
          warnings.push({ path: managedPath, classification: "obsolete-preserved-present" });
        } else {
          blockers.push({ path: managedPath, classification: target.kind === "absent" ? "owned-missing" : "obsolete-modified" });
          nextOwned.push(owned);
        }
      } else if (sameState(target, installed)) {
        if (sameState(target, source)) {
          nextOwned.push(source);
        } else {
          entries.push({ kind: "update", path: managedPath, before: target, after: source, reason: "owned-unchanged" });
          nextOwned.push(source);
        }
      } else if (sameState(target, source)) {
        // Already the kit's new file, for example copied by hand to drop an edit.
        nextOwned.push(source);
      } else if (keep.has(managedPath)) {
        // The baseline is the kit's file this edit started from, so a kit change
        // the user has not merged stays visible as `preserved-source-changed`.
        entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "kept-by-user" });
        nextPreserved.push(preservedEntry(owned, target, "preexisting-user-file"));
        warnings.push({ path: managedPath, classification: sameState(manifestEntryState(source), installed) ? "preserved-stable" : "preserved-source-changed" });
      } else {
        blockers.push({ path: managedPath, classification: target.kind === "absent" ? "owned-missing" : "owned-modified" });
        nextOwned.push(owned);
      }
      continue;
    }

    if (preserved) {
      if (!source) {
        entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "source-removed" });
        warnings.push({ path: managedPath, classification: target.kind === "absent" ? "obsolete-preserved-missing" : "obsolete-preserved-present" });
      } else if (preserved.reason === "preexisting-user-file" && sameState(target, source)) {
        // The user took the kit's file back: adopt it, as a new installation does.
        entries.push({ kind: "adopt", path: managedPath, before: target, after: source, reason: "unowned-match" });
        nextOwned.push(source);
      } else {
        nextPreserved.push(preserved);
        const targetChanged = target.kind !== "file" || target.sha256 !== preserved.observed_sha256 || target.mode !== preserved.observed_mode;
        const sourceChanged = source.sha256 !== preserved.source_sha256 || source.mode !== preserved.source_mode;
        const classification = target.kind === "absent" ? "preserved-missing"
          : sourceChanged ? (targetChanged ? "preserved-both-changed" : "preserved-source-changed")
            : targetChanged ? "preserved-user-changed" : "preserved-stable";
        warnings.push({ path: managedPath, classification });
      }
      continue;
    }

    if (source) {
      if (target.kind === "absent") {
        entries.push({ kind: "add", path: managedPath, before: null, after: source, reason: "new" });
        nextOwned.push(source);
      } else if (target.kind === "file" && sameState(target, source)) {
        entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "preexisting-exact-match" });
        nextPreserved.push(preservedEntry(source, target, "preexisting-exact-match"));
        warnings.push({ path: managedPath, classification: "preserved-user" });
      } else if (target.kind === "file" && keep.has(managedPath)) {
        entries.push({ kind: "preserve", path: managedPath, before: target, after: target, reason: "kept-by-user" });
        nextPreserved.push(preservedEntry(source, target, "preexisting-user-file"));
        warnings.push({ path: managedPath, classification: "preserved-user" });
      } else {
        blockers.push({ path: managedPath, classification: "unowned-conflict" });
      }
    }
  }

  entries.sort((left, right) => left.path.localeCompare(right.path));
  blockers.sort((left, right) => left.path.localeCompare(right.path));
  warnings.sort((left, right) => left.path.localeCompare(right.path));
  const operations = entries.filter((entry) => ["add", "update", "remove"].includes(entry.kind));
  const nextManifest = command === "uninstall" ? null : makeNextManifest({ inspection, ownedFiles: nextOwned, preservedFiles: nextPreserved, options });
  const hasWork = command !== "upgrade"
    || entries.length > 0
    || inspection.manifest.payload_sha256 !== inspection.source.payloadSha256
    || versionState === "upgrade-available";
  return {
    command,
    entries,
    operations,
    blockers,
    warnings,
    canApply: blockers.length === 0,
    hasWork,
    sourceRoot: inspection.sourceRoot,
    previousManifest: inspection.manifest,
    nextManifest,
    fingerprint: inspection.fingerprint,
  };
}

function ensureDirectory(fullPath, mode, fsOps = fs) {
  const existing = lstatIfExists(fullPath, fsOps);
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) throw invalid(`directory path is unsafe: ${fullPath}`);
    return;
  }
  fsOps.mkdirSync(fullPath, { recursive: true, mode });
  fsOps.chmodSync(fullPath, mode);
}

export function fsyncDirectory(fullPath, fsOps = fs, platform = process.platform) {
  if (platform === "win32") return;
  const descriptor = fsOps.openSync(fullPath, "r");
  try {
    while (true) {
      try {
        fsOps.fsyncSync(descriptor);
        break;
      } catch (error) {
        if (error.code !== "EINTR") throw error;
      }
    }
  } finally {
    fsOps.closeSync(descriptor);
  }
}

function durableUnlink(fullPath, fsOps = fs) {
  fsOps.unlinkSync(fullPath);
  fsyncDirectory(path.dirname(fullPath), fsOps);
}

function durableRmdir(fullPath, fsOps = fs) {
  fsOps.rmdirSync(fullPath);
  fsyncDirectory(path.dirname(fullPath), fsOps);
}

function durableRemoveTree(fullPath, fsOps = fs) {
  const stat = lstatIfExists(fullPath, fsOps);
  if (!stat) return;
  if (stat.isSymbolicLink()) throw invalid(`refusing to remove unsafe state symlink: ${fullPath}`);
  if (!stat.isDirectory()) {
    durableUnlink(fullPath, fsOps);
    return;
  }
  for (const entry of fsOps.readdirSync(fullPath)) durableRemoveTree(path.join(fullPath, entry), fsOps);
  durableRmdir(fullPath, fsOps);
}

function durableRename(from, to, fsOps = fs) {
  fsOps.renameSync(from, to);
  fsyncDirectory(path.dirname(to), fsOps);
  if (path.dirname(from) !== path.dirname(to)) fsyncDirectory(path.dirname(from), fsOps);
}

function atomicWrite(fullPath, bytes, mode, fsOps = fs) {
  const temporary = path.join(path.dirname(fullPath), `.${path.basename(fullPath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let descriptor;
  let renamed = false;
  try {
    descriptor = fsOps.openSync(temporary, "wx", mode);
    let offset = 0;
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    while (offset < buffer.length) offset += fsOps.writeSync(descriptor, buffer, offset, buffer.length - offset);
    fsOps.fsyncSync(descriptor);
    fsOps.closeSync(descriptor);
    descriptor = undefined;
    fsOps.chmodSync(temporary, mode);
    fsOps.renameSync(temporary, fullPath);
    renamed = true;
    fsyncDirectory(path.dirname(fullPath), fsOps);
  } catch (error) {
    if (descriptor !== undefined) {
      try { fsOps.closeSync(descriptor); } catch {}
    }
    if (!renamed && lstatIfExists(temporary, fsOps)) {
      try { durableUnlink(temporary, fsOps); } catch {}
    }
    throw error;
  }
}

function writeJsonState(fullPath, value, fsOps = fs) {
  atomicWrite(fullPath, Buffer.from(`${canonicalJson(value)}\n`, "utf8"), 0o600, fsOps);
}

function removeIfExists(fullPath, fsOps = fs) {
  try {
    durableRemoveTree(fullPath, fsOps);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function removeEmptyManagedParents(targetRoot, relative, fsOps = fs) {
  let current = path.dirname(path.join(targetRoot, relative));
  while (current !== targetRoot && isInside(current, targetRoot)) {
    try {
      durableRmdir(current, fsOps);
    } catch (error) {
      if (!["ENOTEMPTY", "ENOENT"].includes(error.code)) throw error;
      break;
    }
    current = path.dirname(current);
  }
}

function buildJournal({ command, plan, transactionId, lock, createdAt, targetRoot, fsOps }) {
  const operations = plan.operations.map((entry, index) => {
    const backupPath = entry.kind === "add" ? null : `files/${String(index).padStart(6, "0")}`;
    if (backupPath) {
      const sourcePath = path.join(targetRoot, entry.path);
      const backupFullPath = path.join(targetRoot, ".oak", "rollback.next", backupPath);
      ensureDirectory(path.dirname(backupFullPath), 0o700, fsOps);
      atomicWrite(backupFullPath, fsOps.readFileSync(sourcePath), 0o600, fsOps);
    }
    return {
      index,
      kind: entry.kind,
      path: entry.path,
      before_sha256: entry.before?.sha256 ?? null,
      before_mode: entry.before?.mode ?? null,
      after_sha256: entry.after?.sha256 ?? null,
      after_mode: entry.after?.mode ?? null,
      backup_path: backupPath,
    };
  });
  const previous = plan.previousManifest;
  const next = plan.nextManifest;
  return {
    schema_version: SCHEMA_VERSION,
    transaction_id: transactionId,
    command,
    status: "planned",
    rollback_origin: "none",
    created_at: createdAt,
    source_payload_sha256: plan.nextManifest?.payload_sha256 ?? plan.previousManifest.payload_sha256,
    previous_manifest: previous,
    next_manifest: next,
    previous_manifest_sha256: previous ? sha256(canonicalManifestBytes(previous)) : null,
    next_manifest_sha256: next ? sha256(canonicalManifestBytes(next)) : null,
    lock,
    operations,
    completed_operation_indexes: [],
    rollback_completed_operation_indexes: [],
    manifest_write_completed: false,
    rollback_manifest_write_completed: false,
  };
}

function writeManagedFile(targetRoot, sourceRoot, operation, fsOps = fs) {
  const destination = path.join(targetRoot, operation.path);
  const source = path.join(sourceRoot, operation.path);
  ensureDirectory(path.dirname(destination), 0o755, fsOps);
  atomicWrite(destination, fsOps.readFileSync(source), operation.after_mode, fsOps);
}

function applyForwardOperation(targetRoot, sourceRoot, operation, fsOps = fs) {
  if (operation.kind === "add" || operation.kind === "update") {
    writeManagedFile(targetRoot, sourceRoot, operation, fsOps);
  } else {
    durableUnlink(path.join(targetRoot, operation.path), fsOps);
    removeEmptyManagedParents(targetRoot, operation.path, fsOps);
  }
}

function readJsonState(fullPath, label, fsOps = fs) {
  const stat = lstatIfExists(fullPath, fsOps);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) throw invalid(`${label} is missing or unsafe`);
  try {
    return JSON.parse(fsOps.readFileSync(fullPath, "utf8"));
  } catch (error) {
    throw invalid(`${label} JSON is corrupt: ${error.message}`);
  }
}

function currentManifestDigest(targetRoot, fsOps = fs) {
  const fullPath = path.join(targetRoot, ".oak", "manifest.json");
  if (!lstatIfExists(fullPath, fsOps)) return null;
  const manifest = readJsonState(fullPath, "manifest", fsOps);
  validateManifest(manifest);
  return sha256(canonicalManifestBytes(manifest));
}

export function createInstallationManager(options) {
  const sourceRoot = options.sourceRoot;
  const fsOps = options.fsOps ?? fs;
  const repositoryRoot = options.repositoryRoot ?? path.dirname(sourceRoot);
  const commandRunner = options.commandRunner ?? spawnSync;
  const nodeVersionProvider = options.nodeVersionProvider ?? (() => process.version);
  const compatibilityProvider = options.compatibilityProvider
    ?? (() => checkCompatibility(repositoryRoot, { fsOps, surfaces: false }));
  const clock = options.clock ?? (() => new Date());
  const newTransactionId = options.transactionId ?? (() => crypto.randomUUID());
  const failpoint = options.failpoint ?? (() => {});
  const pidProbe = options.pidProbe ?? ((lockPid) => {
    process.kill(lockPid, 0);
    return { alive: true };
  });
  const pid = options.pid ?? process.pid;
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const versionProvider = options.versionProvider ?? (() => {
    throw invalid("canonical kit version provider is required");
  });
  const releaseProvenance = Object.hasOwn(options, "releaseProvenance")
    ? options.releaseProvenance
    : readReleaseContext(options.environment ?? process.env);
  if (releaseProvenance !== null && releaseProvenance !== undefined) {
    assertExactKeys(releaseProvenance, RELEASE_CONTEXT_KEYS, "release context");
    assertCommit(releaseProvenance.source_commit, "release context source_commit");
    assertCommit(releaseProvenance.public_commit, "release context public_commit");
    if (releaseProvenance.checks_result !== "passed") {
      throw invalid("release context checks_result must be passed");
    }
  }

  function currentKitVersion() {
    return parseStableVersion(versionProvider()).canonical;
  }

  function acquireLock(targetRoot, transactionId, command) {
    const oakPath = path.join(targetRoot, ".oak");
    ensureDirectory(oakPath, 0o700, fsOps);
    const lock = { transaction_id: transactionId, pid, command, created_at: clock().toISOString() };
    const lockPath = path.join(oakPath, "lock.json");
    let descriptor;
    let lockCreated = false;
    try {
      descriptor = fsOps.openSync(lockPath, "wx", 0o600);
      lockCreated = true;
      fsOps.writeFileSync(descriptor, `${canonicalJson(lock)}\n`);
      fsOps.fsyncSync(descriptor);
      fsOps.closeSync(descriptor);
      descriptor = undefined;
      fsyncDirectory(oakPath, fsOps);
      return lock;
    } catch (error) {
      if (descriptor !== undefined) {
        try { fsOps.closeSync(descriptor); } catch {}
      }
      if (lockCreated) {
        try { fsOps.unlinkSync(lockPath); } catch {}
      }
      throw error;
    }
  }

  function releaseLock(targetRoot) {
    const lockPath = path.join(targetRoot, ".oak", "lock.json");
    if (lstatIfExists(lockPath, fsOps)) {
      durableUnlink(lockPath, fsOps);
    }
  }

  function commitForward(command, targetRoot, plan, transactionId) {
    const oakPath = path.join(targetRoot, ".oak");
    const nextPath = path.join(oakPath, "rollback.next");
    const previousPath = path.join(oakPath, "rollback.previous");
    const rollbackPath = path.join(oakPath, "rollback");
    failpoint("before-journal-create");
    removeIfExists(nextPath, fsOps);
    ensureDirectory(path.join(nextPath, "files"), 0o700, fsOps);
    const lock = readJsonState(path.join(oakPath, "lock.json"), "lock", fsOps);
    const journal = buildJournal({
      command, plan, transactionId, lock, targetRoot, fsOps,
      createdAt: clock().toISOString(),
    });
    validateTransaction(journal);
    writeJsonState(path.join(oakPath, "transaction.json"), journal, fsOps);
    failpoint("after-journal-create");
    journal.status = "applying";
    writeJsonState(path.join(oakPath, "transaction.json"), journal, fsOps);
    for (const operation of journal.operations) {
      applyForwardOperation(targetRoot, sourceRoot, operation, fsOps);
      failpoint("after-operation-write-before-progress");
      journal.completed_operation_indexes.push(operation.index);
      writeJsonState(path.join(oakPath, "transaction.json"), journal, fsOps);
      failpoint("after-operation-progress");
    }
    const manifestPath = path.join(oakPath, "manifest.json");
    if (journal.next_manifest) atomicWrite(manifestPath, canonicalManifestBytes(journal.next_manifest), 0o600, fsOps);
    else if (lstatIfExists(manifestPath, fsOps)) durableUnlink(manifestPath, fsOps);
    journal.manifest_write_completed = true;
    writeJsonState(path.join(oakPath, "transaction.json"), journal, fsOps);

    const committed = { ...journal, status: "committed" };
    writeJsonState(path.join(nextPath, "transaction.json"), committed, fsOps);
    removeIfExists(previousPath, fsOps);
    if (lstatIfExists(rollbackPath, fsOps)) durableRename(rollbackPath, previousPath, fsOps);
    fsOps.cpSync(nextPath, rollbackPath, { recursive: true, errorOnExist: true, force: false });
    fsOps.chmodSync(rollbackPath, 0o700);
    fsOps.chmodSync(path.join(rollbackPath, "files"), 0o700);
    fsOps.chmodSync(path.join(rollbackPath, "transaction.json"), 0o600);
    for (const operation of committed.operations) {
      if (operation.backup_path) fsOps.chmodSync(path.join(rollbackPath, operation.backup_path), 0o600);
    }
    fsyncDirectory(oakPath, fsOps);
    failpoint("after-rollback-publication");
    durableUnlink(path.join(oakPath, "transaction.json"), fsOps);
    failpoint("after-commit-boundary");
    removeIfExists(previousPath, fsOps);
    removeIfExists(nextPath, fsOps);
    releaseLock(targetRoot);
    return committed;
  }

  function inverseOperation(targetRoot, rollbackRoot, operation) {
    const destination = path.join(targetRoot, operation.path);
    if (operation.kind === "add") {
      durableUnlink(destination, fsOps);
      removeEmptyManagedParents(targetRoot, operation.path, fsOps);
      return;
    }
    const backup = path.join(rollbackRoot, operation.backup_path);
    ensureDirectory(path.dirname(destination), 0o755, fsOps);
    atomicWrite(destination, fsOps.readFileSync(backup), operation.before_mode, fsOps);
  }

  function rollbackCommitted(targetRoot, dryRun) {
    const oakPath = path.join(targetRoot, ".oak");
    const rollbackRoot = path.join(oakPath, "rollback");
    const committed = readJsonState(path.join(rollbackRoot, "transaction.json"), "rollback transaction", fsOps);
    validateTransaction(committed);
    if (committed.status !== "committed") throw invalid("rollback transaction is not committed");
    const currentDigest = currentManifestDigest(targetRoot, fsOps);
    if (currentDigest !== committed.next_manifest_sha256) return { exitCode: 1, conflicts: ["manifest"] };
    for (const operation of committed.operations) {
      const current = inspectTargetPath(targetRoot, operation.path, fsOps);
      const expected = operation.after_sha256 === null ? { kind: "absent" } : { kind: "file", sha256: operation.after_sha256, mode: operation.after_mode };
      if (expected.kind === "absent" ? current.kind !== "absent" : !sameState(current, expected)) {
        return { exitCode: 1, conflicts: [operation.path] };
      }
    }
    if (dryRun) return { exitCode: 0, transaction: committed };
    const lock = acquireLock(targetRoot, committed.transaction_id, "rollback");
    const active = {
      ...committed,
      status: "rolling-back",
      rollback_origin: "committed-operation",
      lock,
      rollback_completed_operation_indexes: [],
      rollback_manifest_write_completed: false,
    };
    writeJsonState(path.join(oakPath, "transaction.json"), active, fsOps);
    failpoint("after-rollback-journal");
    for (const operation of [...active.operations].reverse()) {
      inverseOperation(targetRoot, rollbackRoot, operation);
      failpoint("after-inverse-write-before-progress");
      active.rollback_completed_operation_indexes.push(operation.index);
      writeJsonState(path.join(oakPath, "transaction.json"), active, fsOps);
    }
    const manifestPath = path.join(oakPath, "manifest.json");
    if (active.previous_manifest) atomicWrite(manifestPath, canonicalManifestBytes(active.previous_manifest), 0o600, fsOps);
    else if (lstatIfExists(manifestPath, fsOps)) durableUnlink(manifestPath, fsOps);
    active.rollback_manifest_write_completed = true;
    active.status = "rolled-back";
    writeJsonState(path.join(oakPath, "transaction.json"), active, fsOps);
    durableUnlink(path.join(oakPath, "transaction.json"), fsOps);
    removeIfExists(rollbackRoot, fsOps);
    removeIfExists(path.join(oakPath, "rollback.next"), fsOps);
    removeIfExists(path.join(oakPath, "rollback.previous"), fsOps);
    releaseLock(targetRoot);
    return { exitCode: 0, transaction: active };
  }

  function lockAppearsAlive(lock) {
    try {
      const result = pidProbe(lock.pid);
      if (result && typeof result === "object" && Object.hasOwn(result, "alive")) return result.alive !== false;
      return true;
    } catch (error) {
      if (error.code === "ESRCH") return false;
      return true;
    }
  }

  function validateLock(lock) {
    assertExactKeys(lock, LOCK_KEYS, "lock");
    if (typeof lock.transaction_id !== "string" || lock.transaction_id.length === 0) throw invalid("lock transaction_id is invalid");
    if (!Number.isInteger(lock.pid) || lock.pid <= 0) throw invalid("lock pid is invalid");
    if (!["install", "upgrade", "doctor", "accept-preserved", "uninstall", "rollback"].includes(lock.command)) throw invalid("lock command is invalid");
    assertTimestamp(lock.created_at, "lock created_at");
    return lock;
  }

  function operationalState(targetRoot) {
    const oakPath = path.join(targetRoot, ".oak");
    const oakStat = lstatIfExists(oakPath, fsOps);
    if (!oakStat) return { lock: null, transaction: null };
    if (oakStat.isSymbolicLink() || !oakStat.isDirectory()) throw invalid("target .oak is unsafe");
    const lockPath = path.join(oakPath, "lock.json");
    const transactionPath = path.join(oakPath, "transaction.json");
    const lock = lstatIfExists(lockPath, fsOps) ? validateLock(readJsonState(lockPath, "lock", fsOps)) : null;
    const transaction = lstatIfExists(transactionPath, fsOps) ? readJsonState(transactionPath, "active transaction", fsOps) : null;
    if (transaction) validateTransaction(transaction);
    return { lock, transaction };
  }

  function classifyExistingLock(lock) {
    if (!lock) return null;
    try {
      const result = pidProbe(lock.pid);
      if (result && typeof result === "object" && result.alive === false) return "stale";
      return "live";
    } catch (error) {
      if (error.code === "ESRCH") return "stale";
      if (error.code === "EPERM") return "live";
      throw invalid(`PID probe failed conservatively: ${error.code ?? error.message}`);
    }
  }

  function recoverInterrupted(targetRoot, dryRun) {
    const oakPath = path.join(targetRoot, ".oak");
    const activePath = path.join(oakPath, "transaction.json");
    const active = readJsonState(activePath, "active transaction", fsOps);
    validateTransaction(active);
    if (!["planned", "applying", "rolling-back"].includes(active.status)) throw invalid("active transaction is not recoverable");
    const committedRollback = active.status === "rolling-back" && active.rollback_origin === "committed-operation";
    if (active.status === "rolling-back" && !["interrupted-forward", "committed-operation"].includes(active.rollback_origin)) throw invalid("active transaction rollback origin is invalid");

    const expectedManifestDigest = active.rollback_manifest_write_completed
      ? active.previous_manifest_sha256
      : active.manifest_write_completed || committedRollback
        ? active.next_manifest_sha256
        : active.previous_manifest_sha256;
    if (currentManifestDigest(targetRoot, fsOps) !== expectedManifestDigest) {
      throw invalid("current manifest presence or digest does not match the recorded recovery phase");
    }

    if (!committedRollback && active.rollback_origin === "none") {
      for (const operation of active.operations) {
        if (active.completed_operation_indexes.includes(operation.index)) continue;
        const current = inspectTargetPath(targetRoot, operation.path, fsOps);
        const before = operation.before_sha256 === null ? { kind: "absent" } : { kind: "file", sha256: operation.before_sha256, mode: operation.before_mode };
        const after = operation.after_sha256 === null ? { kind: "absent" } : { kind: "file", sha256: operation.after_sha256, mode: operation.after_mode };
        const matches = (state, expected) => expected.kind === "absent" ? state.kind === "absent" : sameState(state, expected);
        if (matches(current, after)) active.completed_operation_indexes.push(operation.index);
        else if (!matches(current, before)) throw invalid(`operation state is inconsistent during recovery: ${operation.path}`);
      }
    }
    const staleLock = validateLock(readJsonState(path.join(oakPath, "lock.json"), "lock", fsOps));
    const exactSnapshot = canonicalJson(staleLock) === canonicalJson(active.lock);
    const successorSnapshot = !exactSnapshot
      && staleLock.transaction_id === active.transaction_id
      && staleLock.command === "rollback";
    if (!exactSnapshot && !successorSnapshot) throw invalid("stale lock and transaction lock snapshot do not match");
    if (lockAppearsAlive(staleLock)) return { exitCode: 1, state: "live-lock" };
    if (dryRun) return { exitCode: 0, transaction: active };
    if (successorSnapshot) {
      active.lock = staleLock;
      writeJsonState(activePath, active, fsOps);
    }
    durableUnlink(path.join(oakPath, "lock.json"), fsOps);
    const replacementLock = acquireLock(targetRoot, active.transaction_id, "rollback");
    active.lock = replacementLock;
    active.status = "rolling-back";
    active.rollback_origin = committedRollback ? "committed-operation" : "interrupted-forward";
    writeJsonState(activePath, active, fsOps);
    const backupRoot = path.join(oakPath, committedRollback ? "rollback" : "rollback.next");
    const completed = [...active.completed_operation_indexes].sort((left, right) => right - left);
    for (const index of completed) {
      if (active.rollback_completed_operation_indexes.includes(index)) continue;
      inverseOperation(targetRoot, backupRoot, active.operations[index]);
      failpoint("after-inverse-write-before-progress");
      active.rollback_completed_operation_indexes.push(index);
      writeJsonState(activePath, active, fsOps);
    }
    if (active.manifest_write_completed && !active.rollback_manifest_write_completed) {
      const manifestPath = path.join(oakPath, "manifest.json");
      if (active.previous_manifest) atomicWrite(manifestPath, canonicalManifestBytes(active.previous_manifest), 0o600, fsOps);
      else if (lstatIfExists(manifestPath, fsOps)) durableUnlink(manifestPath, fsOps);
      active.rollback_manifest_write_completed = true;
      writeJsonState(activePath, active, fsOps);
    }
    active.status = "rolled-back";
    writeJsonState(activePath, active, fsOps);
    durableUnlink(activePath, fsOps);
    const rollback = path.join(oakPath, "rollback");
    const previous = path.join(oakPath, "rollback.previous");
    if (committedRollback) {
      removeIfExists(rollback, fsOps);
      removeIfExists(previous, fsOps);
    } else if (lstatIfExists(previous, fsOps)) {
      removeIfExists(rollback, fsOps);
      durableRename(previous, rollback, fsOps);
    } else if (lstatIfExists(rollback, fsOps)) {
      const candidate = readJsonState(path.join(rollback, "transaction.json"), "rollback candidate", fsOps);
      if (candidate.transaction_id === active.transaction_id) removeIfExists(rollback, fsOps);
    }
    removeIfExists(path.join(oakPath, "rollback.next"), fsOps);
    releaseLock(targetRoot);
    return { exitCode: 0, transaction: active };
  }

  function readTargetJson(targetRoot, relative, { required = false } = {}) {
    const state = inspectTargetPath(targetRoot, relative, fsOps);
    if (state.kind === "absent") {
      if (required) throw invalid(`${relative} is missing`);
      return null;
    }
    if (state.kind !== "file") throw invalid(`${relative} must be a regular file`);
    try {
      return JSON.parse(fsOps.readFileSync(path.join(targetRoot, relative), "utf8"));
    } catch {
      throw invalid(`${relative} is invalid JSON`);
    }
  }

  function dependencyDoctorCheck(targetRoot) {
    const packageJson = readTargetJson(targetRoot, "package.json");
    const packageLock = readTargetJson(targetRoot, "package-lock.json");
    if (!packageJson && !packageLock) {
      return doctorCheck("dependencies", "not-applicable", "no dependency contract is installed");
    }
    if (!packageJson || !packageLock) {
      return doctorCheck(
        "dependencies",
        "action-required",
        "the installed package and lockfile are incomplete",
        "review package.json and package-lock.json before installing dependencies",
      );
    }
    const dependencies = packageJson.dependencies;
    const lockRoot = packageLock.packages?.[""];
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)
      || !lockRoot || typeof lockRoot !== "object" || Array.isArray(lockRoot)
      || !lockRoot.dependencies || typeof lockRoot.dependencies !== "object") {
      throw invalid("installed dependency contract is invalid");
    }
    const problems = [];
    const uninstalled = inspectTargetPath(targetRoot, "node_modules", fsOps).kind === "absent";
    for (const name of Object.keys(dependencies).sort()) {
      const expected = dependencies[name];
      const locked = lockRoot.dependencies[name];
      const lockEntry = packageLock.packages?.[`node_modules/${name}`];
      const installed = readTargetJson(targetRoot, `node_modules/${name}/package.json`);
      if (typeof expected !== "string" || locked !== expected
        || lockEntry?.version !== expected || (!uninstalled && installed?.version !== expected)) {
        problems.push(name);
      }
    }
    if (uninstalled && problems.length === 0) {
      return doctorCheck("dependencies", "info", "not installed; OAK needs them only for the optional Open Design tools");
    }
    return problems.length === 0
      ? doctorCheck("dependencies", "pass", `${Object.keys(dependencies).length} direct dependencies are installed`)
      : doctorCheck(
        "dependencies",
        "action-required",
        `${problems.length} direct dependencies require attention`,
        "review package manifests, then run npm ci --ignore-scripts",
      );
  }

  function configurationAndPluginDoctorChecks(targetRoot, sourceRoot) {
    let sourceConfig;
    try {
      sourceConfig = readTargetJson(sourceRoot, "opencode.json");
    } catch {
      sourceConfig = null;
    }
    if (typeof sourceConfig?.default_agent !== "string" || sourceConfig.default_agent.length === 0) {
      return {
        configuration: doctorCheck(
          "required-configuration",
          "not-applicable",
          "no semantic OpenCode configuration contract is installed",
        ),
        plugins: doctorCheck("optional-plugins", "not-applicable", "no optional plugin contract is installed"),
      };
    }
    const config = readTargetJson(targetRoot, "opencode.json");
    const tui = readTargetJson(targetRoot, "tui.json");
    if (!config) {
      return {
        configuration: doctorCheck(
          "required-configuration",
          "not-applicable",
          "no OpenCode configuration is installed",
        ),
        plugins: doctorCheck("optional-plugins", "not-applicable", "no optional plugins are configured"),
      };
    }
    const defaultAgent = config.default_agent;
    const agentState = typeof defaultAgent === "string" && defaultAgent.length > 0
      ? inspectTargetPath(targetRoot, `agents/${defaultAgent}.md`, fsOps)
      : { kind: "absent" };
    const configuration = typeof defaultAgent === "string"
      && defaultAgent.length > 0
      && agentState.kind === "file"
      ? doctorCheck("required-configuration", "pass", `default agent ${defaultAgent} is available`)
      : doctorCheck(
        "required-configuration",
        "action-required",
        "the required default agent configuration is incomplete",
        'add "default_agent": "lead" to opencode.json, or the name of another installed agent; without it OpenCode starts with its own agent',
      );
    const references = [];
    // The legacy `plugin` key holds strings only; the native OpenCode 2
    // `plugins` key also accepts `[reference, options]` tuples.
    for (const [key, value, allowsTuples] of [
      ["plugin", config.plugin, false],
      ["plugins", config.plugins, true],
      ["plugin", tui?.plugin, false],
      ["plugins", tui?.plugins, true],
    ]) {
      if (value === undefined) continue;
      if (!Array.isArray(value)) throw invalid(`${key} configuration must be an array`);
      for (const entry of value) {
        if (typeof entry === "string" && entry.length > 0) {
          references.push(entry);
          continue;
        }
        if (allowsTuples && Array.isArray(entry) && typeof entry[0] === "string" && entry[0].length > 0) {
          references.push(entry[0]);
          continue;
        }
        throw invalid(allowsTuples
          ? "plugins configuration must use non-empty reference strings or [reference, options] tuples"
          : "plugin configuration must be an array of non-empty reference strings");
      }
    }
    if (references.length === 0) {
      return {
        configuration,
        plugins: doctorCheck("optional-plugins", "not-applicable", "no optional plugins are configured"),
      };
    }
    let externalPinned = 0;
    const broken = [];
    for (const reference of references) {
      if (reference.startsWith("./")) {
        try {
          const relative = normalizeManagedPath(reference.slice(2));
          if (inspectTargetPath(targetRoot, relative, fsOps).kind !== "file") broken.push(relative);
        } catch {
          broken.push("local-plugin");
        }
      } else if (/#([0-9a-f]{40})$/.test(reference)) {
        externalPinned += 1;
      } else {
        broken.push("external-plugin");
      }
    }
    const plugins = broken.length > 0
      ? doctorCheck(
        "optional-plugins",
        "action-required",
        `${broken.length} configured plugin references require attention`,
        "repair local plugin paths or pin external executable references",
      )
      : externalPinned > 0
        ? doctorCheck(
          "optional-plugins",
          "info",
          `${externalPinned} pinned external plugin references are not verified offline`,
        )
        : doctorCheck("optional-plugins", "pass", "configured local plugins are available");
    return { configuration, plugins };
  }

  function pluginEntryDoctorCheck(targetRoot, opencodeLine) {
    if (opencodeLine !== "v2") {
      return doctorCheck(
        "plugin-entries",
        "not-applicable",
        opencodeLine === "v1"
          ? "OpenCode 1 evaluates plugin entries at runtime"
          : "the OpenCode runtime is not established",
      );
    }
    const referenced = new Set();
    const configProblems = [];
    for (const configFile of ["opencode.json", "tui.json", "cli.json"]) {
      let config;
      try {
        config = readTargetJson(targetRoot, configFile);
      } catch (error) {
        // Only invalid JSON degrades to a finding; structural and filesystem
        // failures keep exit 2 with a relative-path message.
        if (/ is invalid JSON$/.test(String(error?.message ?? ""))) {
          configProblems.push(configFile);
          continue;
        }
        throw pluginConfigReadError(configFile, error);
      }
      // `plugins` is the native OpenCode 2 key and accepts tuples; the legacy
      // `plugin` key holds reference strings only.
      for (const [key, allowsTuples] of [["plugin", false], ["plugins", true]]) {
        if (!Array.isArray(config?.[key])) continue;
        for (const entry of config[key]) {
          const reference = typeof entry === "string"
            ? entry
            : allowsTuples && Array.isArray(entry) && typeof entry[0] === "string"
              ? entry[0]
              : null;
          if (reference === null || !reference.startsWith("./")) continue;
          try {
            referenced.add(normalizeManagedPath(reference.slice(2)));
          } catch {
            // Unsafe references are already actionable in optional-plugins.
          }
        }
      }
    }
    const scanned = new Set();
    const walk = (directory, nested) => {
      let names;
      try {
        names = fsOps.readdirSync(path.join(targetRoot, directory));
      } catch {
        return;
      }
      for (const name of [...names].sort()) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const relative = `${directory}/${name}`;
        const stat = lstatIfExists(path.join(targetRoot, relative), fsOps);
        if (!stat || stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          walk(relative, true);
          continue;
        }
        if (!stat.isFile() || name.includes(".test.") || /\.d\.[cm]?ts$/.test(name)) continue;
        const extension = path.extname(name);
        if (!PLUGIN_ENTRY_EXTENSIONS.has(extension)) continue;
        // A plugin directory is one plugin whose entry is server.* or index.*;
        // its other files are support files for that entry.
        if (nested && !PLUGIN_ENTRY_NAMES.has(path.basename(name, extension))) continue;
        scanned.add(relative);
      }
    };
    walk("plugins", false);
    if (referenced.size === 0 && scanned.size === 0 && configProblems.length === 0) {
      return doctorCheck("plugin-entries", "not-applicable", "no plugin entry files are installed");
    }
    const absent = [];
    const incomplete = [];
    const directories = [];
    const unreadable = [];
    let inspected = 0;
    for (const relative of [...new Set([...referenced, ...scanned])].sort()) {
      let text;
      try {
        const state = inspectTargetPath(targetRoot, relative, fsOps);
        if (state.kind === "absent") {
          absent.push(relative);
          continue;
        }
        if (state.kind === "directory") {
          // A covered directory is already checked through its scanned entry;
          // an unsearched directory cannot be verified as an entry file.
          if (![...scanned].some((candidate) => candidate.startsWith(`${relative}/`))) {
            directories.push(relative);
          }
          continue;
        }
        text = fsOps.readFileSync(path.join(targetRoot, relative), "utf8");
      } catch {
        unreadable.push(relative);
        continue;
      }
      inspected += 1;
      if (!pluginEntryExposesRuntime(text)) incomplete.push(relative);
    }
    if (configProblems.length > 0) {
      return doctorCheck(
        "plugin-entries",
        "action-required",
        configProblems.length === 1
          ? `${configProblems[0]} cannot be read`
          : `${configProblems.length} plugin configuration files cannot be read`,
        `restore or fix ${configProblems[0]}`,
      );
    }
    if (unreadable.length > 0) {
      return doctorCheck(
        "plugin-entries",
        "action-required",
        `${unreadable.length} plugin entries cannot be read for OpenCode 2`,
        `review ${unreadable[0]}`,
      );
    }
    const faults = [
      ...absent.map((relative) => `restore ${relative}`),
      ...directories.map((relative) => `point ${relative} at a plugin entry file`),
      ...incomplete.map((relative) => `add setup or server to ${relative}`),
    ];
    if (faults.length > 0) {
      return doctorCheck(
        "plugin-entries",
        "action-required",
        faults.length === 1
          ? "1 plugin entry requires attention"
          : `${faults.length} plugin entries require attention`,
        faults[0],
      );
    }
    return doctorCheck(
      "plugin-entries",
      "pass",
      `${inspected} plugin entries expose setup or server`,
    );
  }

  function ownershipDoctorChecks(targetRoot, inspection, plan) {
    const wrappers = [
      "install.sh",
      "uninstall.sh",
      "upgrade.sh",
      "doctor.sh",
      "rollback.sh",
      "scripts/check.sh",
      "scripts/opencode-compat-smoke.sh",
      "scripts/package-smoke.sh",
    ];
    const rootPackage = lstatIfExists(path.join(repositoryRoot, "package.json"), fsOps);
    const sourceExecutablesEvaluable = rootPackage?.isFile() && !rootPackage.isSymbolicLink();
    const brokenWrappers = sourceExecutablesEvaluable
      ? wrappers.filter((relative) => {
        const stat = lstatIfExists(path.join(repositoryRoot, relative), fsOps);
        return !stat?.isFile() || stat.isSymbolicLink() || (stat.mode & 0o111) === 0;
      })
      : [];
    if (!inspection?.manifest) {
      const notApplicable = (id, summary) => doctorCheck(id, "not-applicable", summary);
      return {
        installed: notApplicable("installed-files", "no ownership manifest is installed"),
        drift: notApplicable("file-drift", "file drift cannot be evaluated without an ownership manifest"),
        permissions: notApplicable("permissions", "managed permissions cannot be evaluated without an ownership manifest"),
        executables: sourceExecutablesEvaluable
          ? brokenWrappers.length === 0
            ? doctorCheck("executable-scripts", "pass", "expected source executable scripts retain approved modes")
            : doctorCheck(
              "executable-scripts",
              "action-required",
              "one or more source executable scripts require attention",
              `inspect ${brokenWrappers[0]}`,
            )
          : notApplicable("executable-scripts", "no executable script group is evaluable"),
      };
    }
    const managedEntries = [
      ...inspection.manifest.owned_files,
      ...inspection.manifest.preserved_files,
    ];
    const unsafe = managedEntries.filter((entry) => inspection.target[entry.path]?.kind !== "file");
    const installed = unsafe.length === 0
      ? doctorCheck("installed-files", "pass", `${managedEntries.length} managed paths are regular files`)
      : doctorCheck(
        "installed-files",
        "action-required",
        `${unsafe.length} managed paths are missing or unsafe`,
        `inspect ${unsafe[0].path}`,
      );
    const drift = fileDriftDoctorCheck(plan);
    const ownedModeDrift = inspection.manifest.owned_files.filter((entry) => {
      const expectedMode = Object.hasOwn(entry, "mode") ? entry.mode : entry.observed_mode;
      return inspection.target[entry.path]?.kind === "file"
        && inspection.target[entry.path].mode !== expectedMode;
    });
    const preservedModeDrift = inspection.manifest.preserved_files.filter((entry) => (
      inspection.target[entry.path]?.kind === "file"
        && inspection.target[entry.path].mode !== entry.observed_mode
    ));
    const oakStat = lstatIfExists(path.join(targetRoot, ".oak"), fsOps);
    const stateFiles = [
      ".oak/manifest.json",
      ".oak/lock.json",
      ".oak/transaction.json",
      ".oak/rollback/transaction.json",
      ".oak/rollback.next/transaction.json",
      ".oak/rollback.previous/transaction.json",
    ];
    const unsafeStateFile = stateFiles.find((relative) => {
      const stat = lstatIfExists(path.join(targetRoot, relative), fsOps);
      return stat && (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o777) !== 0o600);
    });
    const stateModeUnsafe = !oakStat?.isDirectory()
      || oakStat.isSymbolicLink()
      || (oakStat.mode & 0o777) !== 0o700
      || unsafeStateFile;
    const permissions = ownedModeDrift.length > 0 || stateModeUnsafe
      ? doctorCheck(
        "permissions",
        "action-required",
        "managed or lifecycle permissions require attention",
        `inspect ${ownedModeDrift[0]?.path ?? unsafeStateFile ?? ".oak"}`,
      )
      : preservedModeDrift.length > 0
        ? doctorCheck("permissions", "info", "preserved user file modes differ from their recorded baselines")
        : doctorCheck("permissions", "pass", "managed and lifecycle permissions match");
    const executableEntries = inspection.manifest.owned_files.filter((entry) => (entry.mode & 0o111) !== 0);
    const brokenExecutable = executableEntries.filter((entry) => {
      const current = inspection.target[entry.path];
      return current?.kind !== "file" || (current.mode & entry.mode & 0o111) !== (entry.mode & 0o111);
    });
    const executables = brokenExecutable.length === 0 && brokenWrappers.length === 0
      ? doctorCheck("executable-scripts", "pass", "expected executable scripts retain approved modes")
      : doctorCheck(
        "executable-scripts",
        "action-required",
        "one or more executable scripts require attention",
        `inspect ${brokenExecutable[0]?.path ?? brokenWrappers[0]}`,
      );
    return { installed, drift, permissions, executables };
  }

  /**
   * A kept or edited agent may lack the limits this version gives its role. A
   * file equal to the kit's was checked when the kit was built.
   */
  function agentPermissionsDoctorCheck(targetRoot) {
    const broken = [];
    let compared = 0;
    for (const entry of inventorySource(sourceRoot, { fsOps }).entries) {
      const agent = /^agents\/([^/]+)\.md$/.exec(entry.path)?.[1];
      if (!agent) continue;
      const state = inspectTargetPath(targetRoot, entry.path, fsOps);
      if (state.kind !== "file") continue;
      compared += 1;
      if (state.sha256 === entry.sha256) continue;
      const [problem] = roleViolations(agent, fsOps.readFileSync(path.join(targetRoot, entry.path), "utf8"));
      if (problem) broken.push({ path: entry.path, problem });
    }
    if (compared === 0) return doctorCheck("agent-permissions", "not-applicable", "no OAK agent is installed");
    return broken.length === 0
      ? doctorCheck("agent-permissions", "pass", "the agents keep the limits of their role")
      : doctorCheck(
        "agent-permissions",
        "action-required",
        `less protection than this version of OAK gives in ${nameFiles(broken.map((entry) => entry.path))}; ${broken[0].path} ${broken[0].problem.replace(/\s+/g, " ")}`,
        `correct that in your ${broken[0].path}; if it lacks a rule, copy the permission block of the kit's file and add your rules to it`,
      );
  }

  /** The agents call `oak` by name. It is looked up, never executed. */
  function oakCommandDoctorCheck() {
    const directories = ((options.environment ?? process.env).PATH ?? "").split(path.delimiter).filter(Boolean);
    return directories.some((directory) => ["oak", "oak.cmd"].some((name) => fs.existsSync(path.join(directory, name))))
      ? doctorCheck("oak-command", "pass", "oak is on PATH")
      : doctorCheck(
        "oak-command",
        "info",
        "oak is not on PATH; /loop, /autonomous and the recorded verification need it: npm install --global opencode-agent-orchestration-kit",
      );
  }

  function skillRegistryDoctorCheck(targetRoot, inspection) {
    const relative = "scripts/update-skill-registry.mjs";
    const expected = [
      ...(inspection?.manifest?.owned_files ?? []),
      ...(inspection?.manifest?.preserved_files ?? []),
    ].some((entry) => entry.path === relative);
    let state;
    try {
      state = inspectTargetPath(targetRoot, relative, fsOps);
    } catch {
      state = { kind: "unsafe" };
    }
    if (state.kind !== "file") {
      return expected
        ? doctorCheck(
          "skill-registry",
          "action-required",
          "the installed skill registry checker is unavailable",
          "restore scripts/update-skill-registry.mjs from a reviewed kit source",
        )
        : doctorCheck("skill-registry", "not-applicable", "no portable skill registry checker is installed");
    }
    let observed;
    try {
      observed = commandRunner(process.execPath, [path.join(targetRoot, relative), "--check"], {
        cwd: targetRoot,
        encoding: "utf8",
        env: { ...process.env, OPENCODE_INCLUDE_USER_SKILLS: "0" },
        maxBuffer: 64 * 1024,
        shell: false,
        timeout: 5_000,
      });
    } catch {
      observed = null;
    }
    return observed?.status === 0 && !observed.error
      ? doctorCheck("skill-registry", "pass", "the portable skill registry is current")
      : doctorCheck(
        "skill-registry",
        "action-required",
        "the portable skill registry requires attention",
        "run node scripts/update-skill-registry.mjs after reviewing local changes",
      );
  }

  function legacyResidueDoctorCheck(targetRoot, inspection, common, plan) {
    if (inspection?.manifest) {
      const obsolete = plan?.warnings.some((warning) => warning.classification.startsWith("obsolete-"))
        || plan?.blockers.some((blocker) => blocker.classification.startsWith("obsolete-"));
      const actionable = common.activeTransaction
        || common.activeLock === "stale"
        || common.cleanupResidue.length > 0
        || obsolete;
      return actionable
        ? doctorCheck(
          "legacy-residue",
          "action-required",
          "lifecycle residue or obsolete managed state requires attention",
          "review rollback and recovery state before changing the installation",
        )
        : doctorCheck("legacy-residue", "pass", "no legacy or lifecycle residue was found");
    }
    const markers = [
      lstatIfExists(path.join(targetRoot, "AGENTS.md"), fsOps)?.isFile(),
      lstatIfExists(path.join(targetRoot, "opencode.json"), fsOps)?.isFile(),
      lstatIfExists(path.join(targetRoot, "agents"), fsOps)?.isDirectory(),
      lstatIfExists(path.join(targetRoot, "commands"), fsOps)?.isDirectory(),
    ];
    return markers.every(Boolean)
      ? doctorCheck(
        "legacy-residue",
        "action-required",
        "OAK did not install this configuration, so oak upgrade does not apply to it",
        "run oak install --dry-run: it changes nothing, lists the conflicts and says what to do",
      )
      : doctorCheck("legacy-residue", "not-applicable", "no managed or legacy harness state was detected");
  }

  function doctorReport(targetRoot) {
    const oakPath = path.join(targetRoot, ".oak");
    const manifestPath = path.join(oakPath, "manifest.json");
    const manifestPresent = Boolean(lstatIfExists(manifestPath, fsOps));
    const operation = operationalState(targetRoot);
    const activeTransaction = operation.transaction;
    const activeLock = operation.lock;
    const residue = ["rollback.next", "rollback.previous"].filter((name) => lstatIfExists(path.join(oakPath, name), fsOps));
    const common = {
      blockers: [],
      warnings: [],
      activeTransaction: Boolean(activeTransaction),
      activeLock: activeLock ? classifyExistingLock(activeLock) : null,
      rollbackAvailable: Boolean(lstatIfExists(path.join(oakPath, "rollback", "transaction.json"), fsOps)),
      cleanupResidue: residue,
    };
    const compatibility = compatibilityProvider();
    const nodeVersion = nodeVersionProvider();
    const nodeCompatible = nodeSatisfiesCanonicalEngines(nodeVersion, compatibility.node.engines);
    const nodeCheck = nodeCompatible
      ? doctorCheck("node-version", "pass", `Node ${parseRuntimeVersion(nodeVersion, "Node").canonical} is supported`)
      : doctorCheck(
        "node-version",
        "action-required",
        `Node ${parseRuntimeVersion(nodeVersion, "Node").canonical} is outside the supported range`,
        `use Node ${compatibility.node.engines}`,
      );
    let opencodeCheck;
    let opencodeLine = null;
    try {
      const observed = commandRunner("opencode", ["--version"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024,
        shell: false,
        timeout: 5_000,
      });
      if (observed?.status !== 0 || observed?.error) {
        opencodeCheck = doctorCheck(
          "opencode-version",
          "action-required",
          "OpenCode version could not be determined",
          "install OpenCode or correct PATH",
        );
      } else {
        // OpenCode 2 prefixes its version with `opencode v`; OpenCode 1 prints it bare.
        const banner = String(observed.stdout ?? "").split(/\r?\n/, 1)[0].trim().replace(/^opencode\s+/, "");
        const parsed = parseRuntimeVersion(banner, "OpenCode");
        const line = opencodeCompatibilityLine(parsed.canonical, compatibility);
        opencodeLine = line;
        opencodeCheck = line === "v1" || (line === "v2" && compatibility.opencode_v2.status === "supported")
          ? doctorCheck("opencode-version", "pass", `OpenCode ${parsed.canonical} is supported`)
          : line === "v2"
            ? doctorCheck("opencode-version", "info", `OpenCode ${parsed.canonical} is supported experimentally`)
            : doctorCheck(
              "opencode-version",
              "action-required",
              `OpenCode ${parsed.canonical} is outside the supported range`,
              `use OpenCode ${compatibility.opencode.supported_range} or ${compatibility.opencode_v2?.supported_range ?? "a supported release"}`,
            );
      }
    } catch {
      opencodeCheck = doctorCheck(
        "opencode-version",
        "action-required",
        "OpenCode version could not be determined",
        "install OpenCode or correct PATH",
      );
    }
    const attachDoctorChecks = (report, { inspection = null, plan = null } = {}) => {
      const dependencies = dependencyDoctorCheck(targetRoot);
      const configuration = configurationAndPluginDoctorChecks(targetRoot, inspection?.sourceRoot ?? sourceRoot);
      const pluginEntries = pluginEntryDoctorCheck(targetRoot, opencodeLine);
      const ownership = ownershipDoctorChecks(targetRoot, inspection, plan);
      const agentPermissions = agentPermissionsDoctorCheck(targetRoot);
      const registry = skillRegistryDoctorCheck(targetRoot, inspection);
      const legacy = legacyResidueDoctorCheck(targetRoot, inspection, common, plan);
      const checks = [
        opencodeCheck,
        nodeCheck,
        dependencies,
        ownership.installed,
        ownership.drift,
        configuration.configuration,
        configuration.plugins,
        pluginEntries,
        ownership.permissions,
        agentPermissions,
        ownership.executables,
        oakCommandDoctorCheck(),
        registry,
        nodeCheck.status === "pass"
          && ["pass", "info"].includes(opencodeCheck.status)
          && dependencies.status !== "action-required"
          ? opencodeCheck.status === "pass"
            ? doctorCheck("compatibility", "pass", "runtime compatibility is satisfied")
            : doctorCheck("compatibility", "info", "runtime compatibility is experimental")
          : doctorCheck(
            "compatibility",
            "action-required",
            "runtime compatibility requires action",
            "resolve the runtime findings above",
          ),
        legacy,
      ];
      return { ...report, checks, summary: summarizeDoctorChecks(checks) };
    };
    let sourceVersion = null;
    let sourceInvalid = false;
    try {
      sourceVersion = parseStableVersion(currentKitVersion()).canonical;
    } catch (error) {
      if (error.code !== "INVALID_VERSION") throw error;
      sourceInvalid = true;
    }
    let validatedManifest = null;
    try {
      validatedManifest = readManifest(targetRoot, fsOps);
    } catch (error) {
      if (!manifestPresent || error.code !== "INVALID_INVOCATION") throw error;
      return {
        exitCode: 2,
        report: {
          ...attachDoctorChecks(common),
          manifest: "invalid",
          blockers: [{ path: "kit_version", classification: "invalid-installed-version-state" }],
          sourceVersion,
          installedVersion: null,
          versionState: "invalid-version-state",
        },
      };
    }
    const installedVersion = validatedManifest?.kit_version ?? null;
    if (sourceInvalid) return {
      exitCode: 2,
      report: {
        ...attachDoctorChecks(common),
        manifest: validatedManifest ? "valid" : "absent",
        blockers: [{ path: "package.json", classification: "invalid-source-version-state" }],
        sourceVersion: null,
        installedVersion,
        versionState: "invalid-version-state",
      },
    };
    const inspection = inspectInstallation({ sourceRoot, targetRoot, deps: { fsOps } });
    if (!inspection.manifest) return {
      exitCode: 1,
      report: {
        ...attachDoctorChecks(common),
        manifest: "absent",
        sourceVersion,
        installedVersion: null,
        versionState: "not-installed",
      },
    };
    const versionState = classifyVersionState(sourceVersion, inspection.manifest, inspection.source.payloadSha256);
    const plan = buildPlan({ command: "upgrade", inspection, options: { clock, transactionId: "doctor-read-only", kitVersion: sourceVersion } });
    const actionableWarnings = new Set([
      "preserved-source-changed", "preserved-both-changed", "preserved-missing",
      "obsolete-preserved-present", "obsolete-preserved-missing",
    ]);
    const actionable = versionState !== "current"
      || plan.blockers.length > 0
      || plan.warnings.some((warning) => actionableWarnings.has(warning.classification))
      || activeTransaction || activeLock || residue.length > 0;
    const report = {
      ...attachDoctorChecks({}, { inspection, plan }),
      manifest: "valid",
      blockers: plan.blockers,
      warnings: plan.warnings,
      activeTransaction: Boolean(activeTransaction),
      activeLock: activeLock ? classifyExistingLock(activeLock) : null,
      rollbackAvailable: Boolean(lstatIfExists(path.join(oakPath, "rollback", "transaction.json"), fsOps)),
      cleanupResidue: residue,
      sourceVersion,
      installedVersion,
      versionState,
    };
    return {
      exitCode: actionable || report.checks.some((check) => check.status === "action-required") ? 1 : 0,
      report,
    };
  }

  async function readAuthorizationLine() {
    let collected = "";
    for await (const chunk of stdin) {
      collected += chunk.toString();
      const newline = collected.indexOf("\n");
      if (newline !== -1) return collected.slice(0, newline);
    }
    return collected.length === 0 ? null : collected;
  }

  async function acceptPreserved(targetRoot, preservedPath) {
    normalizeManagedPath(preservedPath);
    const transactionId = newTransactionId();
    const inspection = inspectInstallation({ sourceRoot, targetRoot, deps: { fsOps } });
    if (!inspection.manifest) throw invalid("accept-preserved requires a valid manifest");
    const versionState = classifyVersionState(currentKitVersion(), inspection.manifest, inspection.source.payloadSha256);
    if (versionState !== "current") return { exitCode: 1, versionState };
    const preserved = inspection.manifest.preserved_files.find((entry) => entry.path === preservedPath);
    if (!preserved) throw invalid("accept-preserved path is not preserved");
    const source = inspection.source.entries.find((entry) => entry.path === preservedPath);
    const target = inspection.target[preservedPath];
    if (!source || target?.kind !== "file") throw invalid("accept-preserved requires current regular target and source files");
    const mode = (value) => value.toString(8).padStart(4, "0");
    const authorization = `ACK-PRESERVED ${preservedPath} ${target.sha256} ${mode(target.mode)} ${source.sha256} ${mode(source.mode)}`;
    stdout.write(`${authorization}\n`);
    const supplied = await readAuthorizationLine();
    if (supplied !== authorization) return { exitCode: 1, authorization };
    failpoint("after-ack-confirmation");
    const globalPlan = buildPlan({ command: "upgrade", inspection, options: { clock, transactionId, kitVersion: currentKitVersion() } });
    if (!globalPlan.canApply) return { exitCode: 1, plan: globalPlan, authorization };
    acquireLock(targetRoot, transactionId, "accept-preserved");
    try {
      const lockedInspection = inspectInstallation({ sourceRoot, targetRoot, deps: { fsOps } });
      const lockedSource = lockedInspection.source.entries.find((entry) => entry.path === preservedPath);
      const lockedTarget = lockedInspection.target[preservedPath];
      if (lockedInspection.fingerprint !== inspection.fingerprint
        || !sameState(lockedTarget, target)
        || lockedSource.sha256 !== source.sha256 || lockedSource.mode !== source.mode) {
        releaseLock(targetRoot);
        return { exitCode: 1, authorization };
      }
      const nextManifest = structuredClone(lockedInspection.manifest);
      const nextEntry = nextManifest.preserved_files.find((entry) => entry.path === preservedPath);
      nextEntry.observed_sha256 = lockedTarget.sha256;
      nextEntry.observed_mode = lockedTarget.mode;
      nextEntry.source_sha256 = lockedSource.sha256;
      nextEntry.source_mode = lockedSource.mode;
      nextEntry.merge_acknowledgement = {
        target_sha256: lockedTarget.sha256,
        target_mode: lockedTarget.mode,
        source_sha256: lockedSource.sha256,
        source_mode: lockedSource.mode,
        acknowledged_at: clock().toISOString(),
      };
      nextManifest.payload_sha256 = lockedInspection.source.payloadSha256;
      nextManifest.updated_at = clock().toISOString();
      nextManifest.last_transaction_id = transactionId;
      validateManifest(nextManifest);
      const plan = {
        command: "accept-preserved",
        entries: [{ kind: "preserve", path: preservedPath, before: target, after: target, reason: "manual-merge-acknowledged" }],
        operations: [],
        blockers: [],
        warnings: globalPlan.warnings,
        canApply: true,
        previousManifest: lockedInspection.manifest,
        nextManifest,
        fingerprint: lockedInspection.fingerprint,
      };
      const transaction = commitForward("accept-preserved", targetRoot, plan, transactionId);
      return { exitCode: 0, plan, transaction, authorization };
    } catch (error) {
      const transactionPath = path.join(targetRoot, ".oak", "transaction.json");
      if (!lstatIfExists(transactionPath, fsOps)) {
        removeIfExists(path.join(targetRoot, ".oak", "rollback.next"), fsOps);
        releaseLock(targetRoot);
      }
      throw error;
    }
  }

  async function run(command, runOptions) {
    const targetRoot = runOptions.targetRoot;
    const targetExisted = Boolean(lstatIfExists(targetRoot, fsOps));
    const oakPath = path.join(targetRoot, ".oak");
    const oakExisted = Boolean(lstatIfExists(oakPath, fsOps));
    let invocationLockOwned = false;
    try {
      if (command === "doctor") {
        return runOptions.acceptPreserved
          ? await acceptPreserved(targetRoot, runOptions.acceptPreserved)
          : doctorReport(targetRoot);
      }
      if (command === "rollback") {
        const activePath = path.join(targetRoot, ".oak", "transaction.json");
        return lstatIfExists(activePath, fsOps)
          ? recoverInterrupted(targetRoot, runOptions.dryRun === true)
          : rollbackCommitted(targetRoot, runOptions.dryRun === true);
      }
      const state = operationalState(targetRoot);
      if (state.lock || state.transaction) {
        return { exitCode: 1, state: state.lock ? classifyExistingLock(state.lock) : "interrupted-transaction" };
      }
      const transactionId = newTransactionId();
      const inspection = inspectInstallation({ sourceRoot, targetRoot, deps: { fsOps } });
      const kitVersion = currentKitVersion();
      const plan = buildPlan({ command, inspection, options: { ...runOptions, clock, transactionId, kitVersion, releaseProvenance } });
      if (!plan.canApply) return { exitCode: 1, plan };
      if (runOptions.dryRun) return { exitCode: 0, plan };
      if (command === "upgrade" && !plan.hasWork) return { exitCode: 0, plan };
      ensureDirectory(targetRoot, 0o755, fsOps);
      acquireLock(targetRoot, transactionId, command);
      invocationLockOwned = true;
      const lockedInspection = inspectInstallation({ sourceRoot, targetRoot, deps: { fsOps } });
      const lockedPlan = buildPlan({ command, inspection: lockedInspection, options: { ...runOptions, clock, transactionId, kitVersion, releaseProvenance } });
      if (lockedPlan.fingerprint !== plan.fingerprint || !lockedPlan.canApply) {
        releaseLock(targetRoot);
        return { exitCode: 1, plan: lockedPlan };
      }
      const transaction = commitForward(command, targetRoot, lockedPlan, transactionId);
      invocationLockOwned = false;
      return { exitCode: 0, plan: lockedPlan, transaction };
    } catch (error) {
      try {
        const transactionPath = path.join(oakPath, "transaction.json");
        if (invocationLockOwned && lstatIfExists(oakPath, fsOps) && !lstatIfExists(transactionPath, fsOps)) {
          const rollbackNext = path.join(oakPath, "rollback.next");
          if (!lstatIfExists(path.join(rollbackNext, "transaction.json"), fsOps)) removeIfExists(rollbackNext, fsOps);
          releaseLock(targetRoot);
          if (!oakExisted && fsOps.readdirSync(oakPath).length === 0) {
            durableRmdir(oakPath, fsOps);
            try { failpoint("after-bootstrap-oak-rmdir"); } catch {}
          }
          if (!targetExisted && lstatIfExists(targetRoot, fsOps) && fsOps.readdirSync(targetRoot).length === 0) {
            durableRmdir(targetRoot, fsOps);
            try { failpoint("after-bootstrap-target-rmdir"); } catch {}
          }
        }
      } catch {
        // Preserve the original failure and any state needed for diagnosis.
      }
      return { exitCode: error.code === "INVALID_INVOCATION" ? 2 : 2, error };
    }
  }

  return { run };
}

const shellWord = (value) => (/^[\w./-]+$/.test(value) ? value : JSON.stringify(value));

const targetFlag = (parsed) => (parsed.target === undefined ? "" : ` --target ${shellWord(parsed.target)}`);

/** Why nothing was changed and how to go on without losing a file. */
function renderConflicts(command, plan, parsed, targetRoot) {
  const lines = plan.blockers.map((blocker) => `Conflict: ${blocker.path} (${blocker.classification})`);
  const target = targetFlag(parsed);
  lines.push("Nothing was changed.");
  if (command === "install") {
    lines.push(
      `OAK did not install the configuration in ${targetRoot}, so it cannot tell your changes from an old kit file.`,
      "To keep it as it is, install the kit in another directory, compare the two and copy what you want:",
      "  oak install --target ./oak-compare",
      `  diff -ru ${shellWord(targetRoot)} ./oak-compare`,
      "oak install --force replaces the files above, and your AGENTS.md, opencode.json, package.json, package-lock.json and tui.json, with the kit's.",
      "Only the next oak rollback brings them back, so make your own copy first.",
    );
    return lines.join("\n");
  }
  const keepable = plan.blockers.filter((blocker) => ["owned-modified", "obsolete-modified", "unowned-conflict"].includes(blocker.classification));
  const missing = plan.blockers.filter((blocker) => blocker.classification === "owned-missing");
  if (keepable.length > 0) {
    const files = [...new Set([...parsed.keep, ...keepable.map((blocker) => blocker.path)])];
    lines.push(
      "To keep your version of these files and upgrade the rest:",
      `  oak upgrade${target} ${files.map((file) => `--keep ${shellWord(file)}`).join(" ")}`,
      "Add --dry-run to see the changes first. To drop your version of a file instead, copy the kit's over it.",
    );
  }
  if (missing.length > 0) lines.push("Copy the missing files from the kit and run oak upgrade again.");
  if (keepable.length + missing.length > 0) lines.push(`The kit's files are in ${plan.sourceRoot}`);
  return lines.join("\n");
}

/** The files an upgrade changes, for a dry run, and those it leaves to the user. */
function renderUpgrade(plan, parsed, targetRoot) {
  const lines = parsed.dryRun ? plan.entries.map((entry) => `  ${entry.kind === "preserve" ? "keep" : entry.kind} ${entry.path}`) : [];
  for (const { path: file, classification } of plan.warnings) {
    if (["preserved-source-changed", "preserved-both-changed"].includes(classification)) {
      lines.push(
        `warning: ${file} is your version, and the kit has changed this file. It may lack fixes, security ones included. Compare, merge and confirm:`,
        `  diff -u ${shellWord(path.join(targetRoot, file))} ${shellWord(path.join(plan.sourceRoot, file))}`,
        `  oak doctor --accept-preserved ${shellWord(file)}${targetFlag(parsed)}`,
      );
    } else if (classification === "obsolete-preserved-present") {
      lines.push(`warning: the kit no longer has ${file}. It stays as your own file and OAK stops tracking it.`);
    }
  }
  return lines.map((line) => `${line}\n`).join("");
}

// What to do after an installation. The kit starts without dependencies; only the optional Open Design tools need
// them on OpenCode 1. A user-owned package.json gets no command that could not match it.
function nextStep(sourceRoot, targetRoot) {
  const manifests = [sourceRoot, targetRoot].map((root) => path.join(root, "package.json"));
  const next = "next: start OpenCode, or restart it if it is open. oak doctor checks the installation.";
  if (fs.existsSync(path.join(targetRoot, "node_modules")) || !manifests.every((file) => fs.existsSync(file))) return `${next}\n`;
  const [source, target] = manifests.map((file) => fs.readFileSync(file));
  if (!source.equals(target)) return `${next}\n`;
  return `${next} Optional, for the Open Design tools: run npm ci --ignore-scripts in ${JSON.stringify(targetRoot)}\n`;
}

export async function main(argv, options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const input = options.stdin ?? process.stdin;
  try {
    const directVersion = argv[0] === "--version";
    const wrapperVersion = Object.hasOwn(USAGE, argv[0]) && argv[1] === "--version";
    if (directVersion || wrapperVersion) {
      const expectedLength = directVersion ? 1 : 2;
      if (argv.length !== expectedLength) throw invalid("--version must be used alone");
      const repositoryRoot = options.sourceRoot
        ? path.dirname(options.sourceRoot)
        : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const version = options.versionProvider?.() ?? readCanonicalVersion(repositoryRoot);
      stdout.write(`${formatVersion(version)}\n`);
      return 0;
    }
    const [command, ...arguments_] = argv;
    const parsed = parseCliArgs(command, arguments_);
    if (parsed.help) {
      stdout.write(`${USAGE[command]}\n`);
      return 0;
    }
    const targetRoot = resolveTarget(parsed, options.env ?? process.env);
    const sourceRoot = options.sourceRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "opencode");
    const repositoryRoot = path.dirname(sourceRoot);
    const manager = createInstallationManager({
      sourceRoot,
      versionProvider: options.versionProvider ?? (() => readCanonicalVersion(repositoryRoot)),
      clock: options.clock,
      transactionId: options.transactionId,
      pidProbe: options.pidProbe,
      failpoint: options.failpoint,
      fsOps: options.fsOps,
      repositoryRoot: options.repositoryRoot ?? repositoryRoot,
      commandRunner: options.commandRunner,
      nodeVersionProvider: options.nodeVersionProvider,
      compatibilityProvider: options.compatibilityProvider,
      stdin: input,
      stdout,
      stderr,
    });
    if (command === "uninstall" && !parsed.yes && !parsed.dryRun) {
      const preview = await manager.run(command, { ...parsed, targetRoot, dryRun: true });
      if (preview.exitCode !== 0) return preview.exitCode;
      stdout.write(`This will remove unchanged kit-owned files from: ${targetRoot}\nContinue? [y/N] `);
      let answer = "";
      for await (const chunk of input) {
        answer += chunk.toString();
        if (answer.includes("\n")) break;
      }
      answer = answer.split("\n", 1)[0];
      if (!new Set(["y", "Y", "yes", "YES"]).has(answer)) {
        stdout.write("Aborted.\n");
        return 0;
      }
      parsed.yes = true;
    }
    const result = await manager.run(command, { ...parsed, targetRoot });
    if (result.error) stderr.write(`${result.error.message}\n`);
    else if (result.exitCode === 1 && result.plan?.blockers?.length) {
      stderr.write(`${renderConflicts(command, result.plan, parsed, targetRoot)}\n`);
    } else if (command === "doctor" && !parsed.acceptPreserved && result.report) {
      stdout.write(renderDoctorReport(result.report));
    } else if (command !== "doctor" || !parsed.acceptPreserved) {
      const changes = result.plan?.entries?.length ?? 0;
      stdout.write(`${command}: ${result.exitCode === 0 ? "ok" : "action required"}${result.plan ? ` (${changes} planned changes)` : ""}\n`);
      const own = command === "install" ? (result.plan?.warnings ?? []).map((warning) => warning.path) : [];
      if (result.exitCode === 0 && own.length > 0) {
        stdout.write(`kept as your own files, without the kit's content: ${own.join(", ")}. oak doctor says if something is missing in them.\n`);
      }
      if (result.exitCode === 0 && command === "upgrade") stdout.write(renderUpgrade(result.plan, parsed, targetRoot));
      if (result.exitCode === 0 && !parsed.dryRun && ["install", "upgrade"].includes(command)) {
        stdout.write(nextStep(sourceRoot, targetRoot));
      }
    }
    return result.exitCode;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return error.code === "INVALID_INVOCATION" ? 2 : 2;
  }
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
