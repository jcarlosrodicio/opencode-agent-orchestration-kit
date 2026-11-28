// Storage rules for `/evolve` session evidence.
//
// Raw session exports contain model identifiers, absolute directories and the
// first user prompt of every session. They are private working data: they live
// outside the repository under the user's state directory, they are written
// with 0700/0600 permissions, and they never reach a commit. The public view of
// the same evidence is a separate, sanitized artifact.
//
// Every function here is pure enough to test without a database or a real
// OpenCode install, which is what keeps the collector's contract checkable.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Deterministic caps. A real corpus can be large (a 1GB OpenCode database
// produced a ~180MB parts result), so the defaults leave room while still
// refusing unbounded accumulation. Operators with a legitimately larger corpus
// raise them explicitly through `resolveEvidenceLimits`.
export const EVIDENCE_LIMITS = Object.freeze({
  max_stdout_bytes: 512 * 1024 * 1024,
  max_trees: 200_000,
  max_sessions: 1_000_000,
  max_output_bytes: 1024 * 1024 * 1024,
});

const LIMIT_ENV = {
  max_stdout_bytes: "OAK_EVIDENCE_MAX_STDOUT_BYTES",
  max_trees: "OAK_EVIDENCE_MAX_TREES",
  max_sessions: "OAK_EVIDENCE_MAX_SESSIONS",
  max_output_bytes: "OAK_EVIDENCE_MAX_OUTPUT_BYTES",
};

/** A deterministic limit was exceeded; nothing partial is kept on disk. */
export class EvidenceLimitError extends Error {
  constructor(limit, scope, actual = null) {
    super(`EVIDENCE_LIMIT: ${scope} exceeds the ${limit} limit${actual === null ? "" : ` (observed ${actual})`}`);
    this.name = "EvidenceLimitError";
    this.code = "EVIDENCE_LIMIT";
    this.limit = limit;
    this.actual = actual;
    this.scope = scope;
  }
}

/** Evidence would be written inside a git working tree without permission. */
export class EvidenceLocationError extends Error {
  constructor(outputDir, repoRoot) {
    super(
      `evidence output ${outputDir} is inside the git repository at ${repoRoot}; ` +
        "pass --allow-repo-output to keep private session data in the working tree",
    );
    this.name = "EvidenceLocationError";
    this.code = "EVIDENCE_REPO_OUTPUT";
    this.outputDir = outputDir;
    this.repoRoot = repoRoot;
  }
}

function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

/** Resolve the deterministic limits, optionally overridden by the environment. */
export function resolveEvidenceLimits(env = process.env) {
  const limits = { ...EVIDENCE_LIMITS };
  for (const [key, variable] of Object.entries(LIMIT_ENV)) {
    const raw = env?.[variable];
    if (raw === undefined || raw === null || String(raw).trim() === "") continue;
    const parsed = Number(raw);
    limits[key] = positiveInteger(parsed, variable);
  }
  return limits;
}

/**
 * Private evidence root for an iteration:
 * `${XDG_STATE_HOME:-~/.local/state}/oak/session-evidence/<iteration>`.
 * It is outside the working tree on purpose, so a normal run cannot commit it.
 */
export function resolveEvidenceRoot({ iteration, env = process.env, home = os.homedir() } = {}) {
  if (typeof iteration !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(iteration)) {
    throw new Error("iteration must be a non-empty name without path separators");
  }
  const configured = typeof env?.XDG_STATE_HOME === "string" ? env.XDG_STATE_HOME.trim() : "";
  const stateHome = configured || path.join(home, ".local", "state");
  return path.join(stateHome, "oak", "session-evidence", iteration);
}

function findRepositoryRoot(startDir) {
  let current = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Refuse to write private session data inside a git working tree unless the
 * caller opted in. The destination may not exist yet: the walk-up starts at the
 * resolved path and inspects existing ancestors.
 */
export function assertOutputLocation({ outputDir, allowRepoOutput = false, cwd = process.cwd() }) {
  const resolved = path.resolve(cwd, outputDir);
  if (allowRepoOutput === true) return resolved;
  const repoRoot = findRepositoryRoot(resolved);
  if (repoRoot) throw new EvidenceLocationError(resolved, repoRoot);
  return resolved;
}

/** Create a private directory (0700), ignoring the process umask. */
export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

/**
 * Write `data` atomically: a temporary file in the same directory, fsync, then
 * rename over the destination. A failure leaves no temporary file behind.
 */
export function writeFileAtomicSecure(file, data, mode = 0o600) {
  const resolved = path.resolve(file);
  const dir = path.dirname(resolved);
  ensurePrivateDir(dir);
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const temporary = path.join(dir, `.${path.basename(resolved)}.${suffix}.tmp`);
  let descriptor = null;
  try {
    descriptor = fs.openSync(temporary, "wx", mode);
    fs.writeFileSync(descriptor, data);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(temporary, resolved);
    // A pre-existing destination keeps its old mode through rename; force it.
    fs.chmodSync(resolved, mode);
  } catch (error) {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The original failure is the useful one.
      }
    }
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Nothing was created, or it is already gone.
    }
    throw error;
  }
  return resolved;
}

// The public artifact keeps behavior (agents, tokens, durations, run ids and
// review markers) and drops everything that can identify a person or a machine:
// models, absolute paths, prompts, summaries and session titles (a title is a
// truncated prompt). Session identifiers are replaced by a stable hash so trees
// stay internally consistent across artifacts.
const DROPPED_KEYS = new Set([
  "model",
  "directory",
  "path",
  "raw_path",
  "user_prompt",
  "assistant_summary",
  "representative_user_prompt",
  "representative_assistant_summary",
  "root_directory",
  "title",
  "root_title",
]);

const SESSION_ID_KEYS = new Set([
  "session_id",
  "parent_session_id",
  "root_session_id",
  "execution_tree_id",
]);

const SESSION_ID_LIST_KEYS = new Set(["session_ids", "supplemental_raw_session_ids"]);

const TURN_ID_KEYS = new Set(["turn_id", "request_turn_id"]);

export function hashSessionId(sessionId) {
  return createHash("sha256").update(`oak-session-id:${sessionId}`).digest("hex").slice(0, 20);
}

function hashTurnId(turnId) {
  const match = /^(.*):t(\d+)$/.exec(turnId);
  if (!match) return hashSessionId(turnId);
  return `${hashSessionId(match[1])}:t${match[2]}`;
}

/**
 * Deep-copy `tree` (or any evidence structure) with private fields removed.
 * Sources lose their `path`; trees and sessions keep their shape otherwise.
 */
export function sanitizeForPublic(value, key = "") {
  if (Array.isArray(value)) {
    if (SESSION_ID_LIST_KEYS.has(key)) return value.map((item) => hashSessionId(String(item)));
    return value.map((item) => sanitizeForPublic(item, key));
  }
  if (value && typeof value === "object") {
    const sanitized = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      if (DROPPED_KEYS.has(childKey)) continue;
      sanitized[childKey] = sanitizeForPublic(childValue, childKey);
    }
    return sanitized;
  }
  if (typeof value === "string") {
    if (SESSION_ID_KEYS.has(key)) return hashSessionId(value);
    if (TURN_ID_KEYS.has(key)) return hashTurnId(value);
  }
  return value;
}
