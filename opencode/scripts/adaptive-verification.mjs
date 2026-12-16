#!/usr/bin/env node
/**
 * Adaptive verification for a worktree.
 *
 * One question, answered from repository state instead of from a hand-typed
 * command: *what does this change actually need verified, and was it?* The
 * answer is a plan (what must run) and an evidence file (what ran, against
 * which tree, base and policy). Nothing here trusts the working tree to widen
 * or narrow its own run.
 *
 * ## Public API
 *
 *   verificationPlan({ root })                  -> plan object, never throws for
 *                                                  a missing policy (manual plan)
 *   verify({ root, slug })                      -> evidence object, throws on
 *                                                  any failure (evidence is
 *                                                  written first when a policy
 *                                                  is configured)
 *   inspectVerification({ root, slug })         -> evidence object, `null` when
 *                                                  no policy and no evidence,
 *                                                  throws when stale, absent,
 *                                                  failed or corrupt
 *
 *   node adaptive-verification.mjs plan|verify|inspect --root . --slug X
 *
 * `verify` and `inspect` require a slug: it is the durable identity of the
 * evidence file (`.opencode/loops/<slug>.verification.json`).
 *
 * ## Modes, in this order
 *
 *   norma   The base commit's `.opencode/verification.json` is exactly
 *           `{"version":1,"runner":"norma"}` and its runner
 *           (`scripts/harness/verify`) is a 0.30.x version. That marker is the
 *           only opt-in: an executable on disk never activates the gate. The
 *           runner is the only selector: `scripts/harness/verify --changed`
 *           runs, and its `norma.stamp/2` is validated here. The JSON policy is
 *           ignored for selection - two selectors in one worktree is exactly
 *           the parallel narrowing this mode refuses. A stamp that is missing,
 *           not rewritten by this run, bound to another base or tree, or from a
 *           runner that moved is a failure: a runner that exits 0 inherits
 *           nothing. A platform the runner cannot serve plans a documented
 *           manual full run instead.
 *   policy  The base commit carries `.opencode/verification.json` with checks,
 *           a full command and a prefix map to scoped use cases. The working
 *           tree's policy never narrows: any difference (an edit, a deletion, a
 *           symlink) runs the base `full` command, so a change cannot get its
 *           own new commands executed by editing the policy it is verified
 *           under. A policy the base itself cannot parse blocks instead of
 *           guessing.
 *   manual  No trusted policy and no committed Norma opt-in. The plan says FULL
 *           and `verify` refuses (`verification_manual_full`): the module cannot
 *           know the full command, and it never fabricates a pass. Even a pull
 *           request that *adds* the policy is manual until the policy is on the
 *           base.
 *
 * ## The policy (`.opencode/verification.json`, read from the base commit)
 *
 *   { "version": 1, "runner": "norma" }
 *
 *   {
 *     "version": 1,
 *     "checks": [["npm", "run", "typecheck"]],
 *     "full": [["npm", "test"]],
 *     "use_cases": {
 *       "scripts": { "commands": [["node", "--test", "opencode/scripts/x.test.mjs"]] }
 *     },
 *     "map": [
 *       { "prefix": "opencode/scripts/", "use_cases": ["scripts"] }
 *     ]
 *   }
 *
 * Commands are argv arrays and are spawned with `shell: false`: no string is
 * ever handed to a shell. A prefix is a path or a directory prefix on a path
 * segment boundary (`src` matches `src/a.js`, not `srcx/a.js`). Unknown keys,
 * relative escapes (`..`), absolute prefixes, empty argv elements and control
 * characters make the policy invalid.
 *
 * ## Plan and evidence shapes
 *
 * A plan carries `schema`, `mode`, `base`, `base_ref`, `profile` (checks,
 * scoped, full, or delegated when the runner decides), `manual`, `blocked`,
 * `block_reason`, `full_reason`, `checks`, `commands`, `required`, `use_cases`,
 * `changed`, `changed_count`, `limitations` and `runner`.
 *
 * Evidence carries `schema: "oak.verification/1"`, `slug`, `created_at`,
 * `mode`, `profile`, `base`, `tree`, `required`, `executed`, `use_cases`,
 * `limitations`, `result` (`passed`, `failed`, `blocked` or `stale`),
 * `changed_count`, and the identity of what produced it: `policy`
 * (`{path, source: "base", blob, head}`) or `runner`
 * (`{path, version, blob, head, mode, profile, selection, targets, tree, base}`).
 * `required` and `executed` are argv arrays in policy mode; in Norma mode each
 * entry is a single-element array holding one target identifier, because the
 * runner's targets are opaque strings.
 *
 * ## The change set
 *
 * The real diff between the base (the effective tip of the first existing ref
 * among `origin/HEAD`, `origin/main`, `origin/master`, `main` and `master`,
 * which must be an ancestor of HEAD; a diverged ref is a clear failure rather
 * than a silent fallback) and the working tree, untracked files included.
 * `.harness/`, `.opencode/loops/` and `.opencode/runs/` are runtime state: an
 * *untracked* path there is never part of the tree or the change set, but a
 * runtime path git already tracks is real content and is never hidden. Deleted
 * files, renames, copies, unmerged entries, unknown statuses, unsafe paths and
 * paths no prefix maps force the full command: a selection that cannot classify
 * a path is not a selection, it is a guess.
 *
 * ## Evidence
 *
 * `.opencode/loops/<slug>.verification.json`, written through a regular file
 * beside the target and renamed into place (0600), never through a symlink and
 * never with a slug that can leave the workspace. It holds the tree identity,
 * base commit, profile, required and executed commands, use cases, limitations,
 * result and the identity of the policy or runner it was made under. Stdout,
 * stderr, environment and credentials are never written.
 *
 * A `passed` record must have executed exactly what it required, and no policy
 * record can pass with an empty plan. `inspect` recomputes the obligations from
 * the current tree, base and policy instead of trusting the file, and a failed
 * delegated run records `delegated` rather than inventing a profile.
 *
 * Before running, the previous evidence is removed even when this attempt then
 * fails: stale evidence that looks fresh is worse than no evidence. After a
 * command fails, the tree, base, policy or runner moved, or the target was
 * replaced by a symlink, nothing passing is published. `inspect` recomputes the
 * same identities before delivery and refuses when they moved.
 *
 * ## Limits
 *
 * - Identity ignores submodule *contents* (their checked-out commit is
 *   recorded, exactly like Norma's tree) and assumes a non-sparse worktree.
 * - Norma mode runs the runner with `sh`, so it is POSIX-only; Windows plans a
 *   documented manual full run instead, and `inspect` raises no obligation
 *   there. Norma also requires its runtime state to be ignored by git; this
 *   module reports the paths to ignore and never edits the user's configuration.
 * - A merge in progress plans the full command in policy mode and blocks
 *   Norma mode: the authority the merge will bring in is not decidable here.
 */

import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isEntrypoint } from "./entrypoint.mjs";

export const PLAN_SCHEMA = "oak.verification.plan/1";
export const EVIDENCE_SCHEMA = "oak.verification/1";
export const POLICY_PATH = ".opencode/verification.json";
export const EVIDENCE_DIR = ".opencode/loops";
export const NORMA_RUNNER_PATH = "scripts/harness/verify";
export const NORMA_VERSION_PATH = "scripts/harness/VERSION";
export const RUNTIME_PREFIXES = Object.freeze([".harness/", ".opencode/loops/", ".opencode/runs/"]);
const RUNTIME_DIRS = Object.freeze(RUNTIME_PREFIXES.map((prefix) => prefix.slice(0, -1)));

const POLICY_VERSION = 1;
const POLICY_LIMIT = 256 * 1024;
const LOCK_NAME = ".verification.lock";
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const USE_CASE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const HEX_TREE_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NORMA_VERSION_PATTERN = /^0\.30\.\d+$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const SAFE_FIELD_PATTERN = /^[^\u0000-\u001f\u007f]{1,400}$/;
const RESULT_VALUES = new Set(["passed", "failed", "blocked", "stale"]);

export class VerificationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "VerificationError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new VerificationError(code, message, details);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, keys) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function unique(values) {
  return [...new Set(values)];
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function lstatIfPresent(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Every repository fact is read through one git runner, with output captured
// in memory and never written to disk.
function gitRun(root, args, { env, encoding = "utf8" } = {}) {
  return spawnSync("git", args, {
    cwd: root,
    encoding,
    stdio: ["ignore", "pipe", "pipe"],
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function gitText(root, args, options = {}) {
  const result = gitRun(root, args, options);
  if (result.error) {
    fail("git_unavailable", `git ${args[0]} could not run: ${result.error.message}`);
  }
  return result;
}

function gitBuffer(root, args, options = {}) {
  const result = gitRun(root, args, { ...options, encoding: null });
  if (result.error) {
    fail("git_unavailable", `git ${args[0]} could not run: ${result.error.message}`);
  }
  return result;
}

function contextFor(root) {
  if (typeof root !== "string" || root.length === 0) fail("invalid_argument", "root is required");
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(root));
  } catch {
    fail("unsafe_path", "root must exist");
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    fail("unsafe_path", "root must exist");
  }
  if (!stat.isDirectory()) fail("unsafe_path", "root must be a directory");
  const context = { root: resolved, git: false };
  const top = gitText(resolved, ["rev-parse", "--show-toplevel"]);
  if (top.status === 0) {
    const topPath = fs.realpathSync(top.stdout.trim());
    if (topPath !== resolved) {
      fail("invalid_argument", "root must be the root of the worktree, not a directory inside it");
    }
    context.git = true;
  }
  return context;
}

function currentBranch(root) {
  const result = gitText(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : "HEAD";
}

function mergeInProgress(root) {
  const file = gitText(root, ["rev-parse", "--git-path", "MERGE_HEAD"]);
  if (file.status !== 0) return false;
  const resolved = path.isAbsolute(file.stdout.trim()) ? file.stdout.trim() : path.join(root, file.stdout.trim());
  return fs.existsSync(resolved);
}

// The base is the effective tip of the first existing candidate ref; it must be
// contained by this history, or the change and its policy cannot be compared.
function resolveBase(context) {
  if (!context.git) return null;
  const resolved = resolveBaseRef((args) => gitText(context.root, args));
  if (resolved.state === "diverged") {
    fail(
      "base_diverged",
      `${resolved.ref} is not an ancestor of HEAD; rebase or merge onto it before verifying ` +
      "(refusing to fall back to another base branch)",
    );
  }
  if (resolved.state === "invalid") {
    fail("base_invalid", `${resolved.ref} does not name a commit`);
  }
  return resolved.state === "found" ? { sha: resolved.sha, ref: resolved.ref } : null;
}

// The first ref that exists decides the base: origin/HEAD, then the usual
// default branches. It is the *current tip* of that ref, never an older merge
// base, and it must be an ancestor of HEAD. A ref that exists but diverged is a
// clear failure: falling back to another branch would verify against a base
// this change never came from.
export const BASE_CANDIDATES = Object.freeze(["origin/main", "origin/master", "main", "master"]);

export function resolveBaseRef(exec) {
  const candidates = [];
  const symbolic = exec(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  if (symbolic.status === 0 && symbolic.stdout.trim()) candidates.push(symbolic.stdout.trim());
  candidates.push(...BASE_CANDIDATES);
  for (const ref of unique(candidates)) {
    const tip = exec(["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
    if (tip.status !== 0) continue;
    const sha = tip.stdout.trim();
    if (!HEX_TREE_PATTERN.test(sha)) return { state: "invalid", ref };
    const ancestor = exec(["merge-base", "--is-ancestor", sha, "HEAD"]);
    if (ancestor.status === 0) return { state: "found", sha, ref };
    return { state: "diverged", ref };
  }
  return { state: "absent" };
}

export function isRuntimePath(file) {
  const normalized = file.replaceAll("\\", "/");
  // A loop rooted in a subdirectory (a monorepo package) keeps its state there.
  return RUNTIME_PREFIXES.some(
    (prefix) => normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)
      || normalized.endsWith(`/${prefix.slice(0, -1)}`) || normalized.includes(`/${prefix}`),
  );
}

// A porcelain `-z` status is only ignorable when the entry is untracked runtime
// state. A tracked runtime path is a real change and is never hidden.
export function porcelainStates(stdout) {
  const entries = [];
  const tokens = String(stdout).split("\u0000");
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    const code = token.slice(0, 2);
    entries.push({ code, path: token.slice(3) });
    if (code[0] === "R" || code[0] === "C") index += 1;
  }
  return entries;
}

export function isIgnorableRuntimeStatus(code, file) {
  return code === "??" && isRuntimePath(file);
}

function isSafeRelativePath(file) {
  if (typeof file !== "string" || file.length === 0) return false;
  if (CONTROL_PATTERN.test(file)) return false;
  if (file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.includes("\\")) return false;
  return !file.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function parseChangeSet(stdout) {
  const records = String(stdout).split("\u0000");
  const changes = [];
  let index = 0;
  while (index < records.length) {
    const token = records[index];
    if (!token) break;
    index += 1;
    const code = token[0];
    if (code === "R" || code === "C") {
      const from = records[index];
      const to = records[index + 1];
      index += 2;
      if (from === undefined || to === undefined) {
        fail("git_failed", "git returned a rename without both paths");
      }
      changes.push({ path: to, previous: from, status: code });
      continue;
    }
    const file = records[index];
    index += 1;
    if (file === undefined) fail("git_failed", "git returned a status without a path");
    changes.push({ path: file, status: code });
  }
  return changes;
}

const STATUS_RANK = new Map([["M", 1], ["A", 2], ["T", 3], ["D", 4], ["R", 5], ["C", 6], ["U", 7], ["X", 8]]);

// Runtime state that git already tracks is real content: it is never filtered
// out of the change set or the tree identity. Only untracked runtime state is
// noise (evidence and run journals written by this harness).
function trackedRuntimePaths(context, base) {
  // Every path is listed, not only the root prefixes: runtime state may also
  // live under a subdirectory (a loop rooted in a monorepo package).
  const tracked = new Set();
  const index = gitText(context.root, ["ls-files", "-z"]);
  if (index.status !== 0) fail("git_failed", "git could not list tracked runtime state");
  for (const file of String(index.stdout).split("\u0000")) if (file && isRuntimePath(file)) tracked.add(file);
  if (base) {
    const committed = gitText(context.root, ["ls-tree", "-r", "--name-only", "-z", base.sha]);
    if (committed.status !== 0) fail("git_failed", "git could not read runtime state at the base");
    for (const file of String(committed.stdout).split("\u0000")) if (file && isRuntimePath(file)) tracked.add(file);
  }
  return tracked;
}

// The real change set: committed, staged and unstaged differences from the
// base, plus untracked files. Untracked runtime state is filtered out; tracked
// runtime state stays, because hiding a change already in git would be a lie.
function changeSet(context, base) {
  if (!base) return [];
  const diff = gitText(context.root, [
    "-c",
    "core.quotepath=false",
    "diff",
    "-M",
    "--name-status",
    "-z",
    "--no-ext-diff",
    "--ignore-submodules=none",
    base.sha,
    "--",
  ]);
  if (diff.status !== 0) fail("git_failed", "git could not compute the change set");
  const untracked = gitText(context.root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0) fail("git_failed", "git could not list untracked files");
  const tracked = trackedRuntimePaths(context, base);

  const byPath = new Map();
  const record = (change) => {
    if (!change.path) return;
    if (isRuntimePath(change.path) && !tracked.has(change.path)) return;
    const previous = byPath.get(change.path);
    if (!previous || (STATUS_RANK.get(change.status) ?? 9) > (STATUS_RANK.get(previous.status) ?? 9)) {
      byPath.set(change.path, change);
    }
  };
  for (const change of parseChangeSet(diff.stdout)) record(change);
  for (const file of String(untracked.stdout).split("\u0000")) {
    if (file) record({ path: file, status: "A" });
  }
  return [...byPath.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

// The identity of what would be committed if every non-ignored file were
// added: index, unstaged and untracked alike, computed in a copy of the index
// beside the real one. Runtime state is removed from the copy afterwards.
// Submodule contents are not part of a tree; their checked-out commit is.
function treeIdentity(context) {
  if (!context.git) fail("identity_unavailable", "the worktree is not a git checkout");
  const rawIndex = gitText(context.root, ["rev-parse", "--git-path", "index"]);
  if (rawIndex.status !== 0) fail("identity_unavailable", "git cannot name this worktree's index");
  const indexPath = path.isAbsolute(rawIndex.stdout.trim())
    ? rawIndex.stdout.trim()
    : path.join(context.root, rawIndex.stdout.trim());
  const directory = path.dirname(indexPath);
  const temporary = path.join(
    directory,
    `oak-adaptive-index.${process.pid}.${randomBytes(6).toString("hex")}`,
  );
  // Literal pathspecs: an untracked file named like a glob must never remove
  // tracked content from the temporary index.
  const indexEnv = { GIT_INDEX_FILE: temporary, GIT_LITERAL_PATHSPECS: "1" };
  try {
    if (fs.existsSync(indexPath)) {
      fs.copyFileSync(indexPath, temporary);
      const stat = fs.statSync(indexPath);
      fs.utimesSync(temporary, stat.atime, stat.mtime);
    } else {
      const empty = gitText(context.root, ["read-tree", "--empty"], { env: indexEnv });
      if (empty.status !== 0) fail("identity_unavailable", "git could not start an empty index");
    }
    const add = gitText(context.root, ["-c", "advice.addEmbeddedRepo=false", "add", "-A"], { env: indexEnv });
    if (add.status !== 0) fail("identity_unavailable", "git could not add the worktree to a temporary index");
    // The same rule as the change set: untracked runtime state at any depth
    // (a loop rooted in a monorepo package) is not part of the identity.
    const pending = gitText(context.root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    if (pending.status !== 0) fail("identity_unavailable", "git could not list untracked runtime state");
    const undoCandidates = String(pending.stdout).split("\u0000").filter((file) => file && isRuntimePath(file));
    for (let start = 0; start < undoCandidates.length; start += 200) {
      const batch = undoCandidates.slice(start, start + 200);
      const remove = gitText(
        context.root,
        ["rm", "-q", "--cached", "--ignore-unmatch", "--", ...batch],
        { env: indexEnv },
      );
      if (remove.status !== 0) {
        fail("identity_unavailable", "git could not remove untracked runtime state from the temporary index");
      }
    }
    const tree = gitText(context.root, ["write-tree"], { env: indexEnv });
    if (tree.status !== 0 || !HEX_TREE_PATTERN.test(tree.stdout.trim())) {
      fail("identity_unavailable", "git could not write the tree of this worktree");
    }
    return tree.stdout.trim();
  } finally {
    fs.rmSync(temporary, { force: true });
    fs.rmSync(`${temporary}.lock`, { force: true });
  }
}

// --- policy ----------------------------------------------------------------

function validateArgv(value, label) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    fail("policy_invalid", `${label} must be a non-empty array of at most 64 arguments`, { policy: true });
  }
  const argv = [];
  for (const argument of value) {
    if (typeof argument !== "string" || argument.length === 0 || argument.length > 4096) {
      fail("policy_invalid", `${label} must hold non-empty strings`, { policy: true });
    }
    if (CONTROL_PATTERN.test(argument)) {
      fail("policy_invalid", `${label} holds a control character`, { policy: true });
    }
    argv.push(argument);
  }
  return argv;
}

function validateArgvList(value, label, { allowEmpty = false } = {}) {
  if (!Array.isArray(value)) fail("policy_invalid", `${label} must be an array of commands`, { policy: true });
  if (!allowEmpty && value.length === 0) {
    fail("policy_invalid", `${label} must name at least one command`, { policy: true });
  }
  if (value.length > 256) fail("policy_invalid", `${label} names too many commands`, { policy: true });
  return value.map((command, index) => validateArgv(command, `${label}[${index}]`));
}

function validatePrefix(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.length > 400) {
    fail("policy_invalid", `${label} must be a non-empty relative path`, { policy: true });
  }
  if (CONTROL_PATTERN.test(value) || value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\\")) {
    fail("policy_invalid", `${label} must be a relative POSIX path`, { policy: true });
  }
  const segments = value.split("/").filter((segment) => segment !== "");
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    fail("policy_invalid", `${label} must not escape the worktree`, { policy: true });
  }
  return segments.join("/");
}

function parsePolicy(text) {
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    fail("policy_invalid", "the policy is not valid JSON", { policy: true });
  }
  // Explicit opt-in to Norma: the marker, and nothing else, hands selection to
  // the committed runner. Detecting an executable never activates the gate.
  if (hasExactKeys(document, ["version", "runner"])) {
    if (document.version !== POLICY_VERSION || document.runner !== "norma") {
      fail("policy_invalid", 'the runner policy must be {"version":1,"runner":"norma"}', { policy: true });
    }
    return { kind: "norma" };
  }
  if (!hasExactKeys(document, ["version", "checks", "full", "use_cases", "map"])) {
    fail("policy_invalid", "the policy must have exactly version, checks, full, use_cases and map", { policy: true });
  }
  if (document.version !== POLICY_VERSION) {
    fail("policy_invalid", `the policy version must be ${POLICY_VERSION}`, { policy: true });
  }
  const checks = validateArgvList(document.checks, "checks", { allowEmpty: true });
  const full = validateArgvList(document.full, "full");
  if (!isObject(document.use_cases)) fail("policy_invalid", "use_cases must be an object", { policy: true });
  if (!Array.isArray(document.map) || document.map.length > 1000) {
    fail("policy_invalid", "map must be an array of prefix entries", { policy: true });
  }
  const useCases = new Map();
  for (const [id, definition] of Object.entries(document.use_cases)) {
    if (!USE_CASE_PATTERN.test(id)) {
      fail("policy_invalid", `use case ${JSON.stringify(id)} is not a valid id`, { policy: true });
    }
    if (!hasExactKeys(definition, ["commands"])) {
      fail("policy_invalid", `use case ${id} must have exactly commands`, { policy: true });
    }
    useCases.set(id, validateArgvList(definition.commands, `use_cases.${id}.commands`));
  }
  const rules = [];
  for (const [index, entry] of document.map.entries()) {
    if (!hasExactKeys(entry, ["prefix", "use_cases"])) {
      fail("policy_invalid", `map[${index}] must have exactly prefix and use_cases`, { policy: true });
    }
    const prefix = validatePrefix(entry.prefix, `map[${index}].prefix`);
    if (!Array.isArray(entry.use_cases) || entry.use_cases.length === 0) {
      fail("policy_invalid", `map[${index}] must name at least one use case`, { policy: true });
    }
    const ids = [];
    for (const id of entry.use_cases) {
      if (typeof id !== "string" || !useCases.has(id)) {
        fail("policy_invalid", `map[${index}] names an undefined use case`, { policy: true });
      }
      if (!ids.includes(id)) ids.push(id);
    }
    rules.push({ prefix, useCases: ids });
  }
  return { kind: "policy", version: POLICY_VERSION, checks, full, useCases, map: rules };
}

function readBasePolicy(context, base) {
  if (!base) return { present: false, blob: null, bytes: null, policy: null, error: null };
  const oid = gitText(context.root, ["rev-parse", "-q", "--verify", `${base.sha}:${POLICY_PATH}`]);
  if (oid.status !== 0) return { present: false, blob: null, bytes: null, policy: null, error: null };
  const blob = oid.stdout.trim();
  const content = gitBuffer(context.root, ["cat-file", "-p", blob]);
  if (content.status !== 0) return { present: true, blob, bytes: null, policy: null, error: "unreadable" };
  if (content.stdout.length > POLICY_LIMIT) return { present: true, blob, bytes: null, policy: null, error: "too_large" };
  try {
    return {
      present: true,
      blob,
      bytes: content.stdout,
      policy: parsePolicy(content.stdout.toString("utf8")),
      error: null,
    };
  } catch (error) {
    if (!(error instanceof VerificationError)) throw error;
    return { present: true, blob, bytes: content.stdout, policy: null, error: error.message };
  }
}

function readHeadPolicy(context) {
  const file = path.join(context.root, POLICY_PATH);
  const stat = lstatIfPresent(file);
  if (!stat) return { presence: "absent", hash: null, policy: null };
  if (stat.isSymbolicLink() || !stat.isFile()) return { presence: "unsafe", hash: null, policy: null };
  if (stat.size > POLICY_LIMIT) return { presence: "invalid", hash: null, policy: null };
  const bytes = fs.readFileSync(file);
  try {
    return { presence: "present", hash: sha256(bytes), policy: parsePolicy(bytes.toString("utf8")) };
  } catch {
    return { presence: "invalid", hash: sha256(bytes), policy: null };
  }
}

// --- Norma ----------------------------------------------------------------

function blobAt(context, base, file) {
  if (!base) return null;
  const oid = gitText(context.root, ["rev-parse", "-q", "--verify", `${base.sha}:${file}`]);
  return oid.status === 0 ? oid.stdout.trim() : null;
}

function readBaseRunner(context, base) {
  if (!base) return { present: false };
  const runner = blobAt(context, base, NORMA_RUNNER_PATH);
  const versionBlob = blobAt(context, base, NORMA_VERSION_PATH);
  if (!runner || !versionBlob) return { present: false };
  const version = gitBuffer(context.root, ["cat-file", "-p", versionBlob]);
  if (version.status !== 0) return { present: false };
  return { present: true, blob: runner, versionBlob, version: version.stdout.toString("utf8").trim() };
}

function worktreeBlob(context, file) {
  const absolute = path.join(context.root, file);
  const stat = lstatIfPresent(absolute);
  if (!stat) return { presence: "absent", blob: null };
  if (!stat.isFile() || stat.isSymbolicLink()) return { presence: "unsafe", blob: null };
  const result = gitText(context.root, ["hash-object", "--", file]);
  if (result.status !== 0) return { presence: "invalid", blob: null };
  return { presence: "present", blob: result.stdout.trim() };
}

function readWorktreeRunner(context) {
  return {
    runner: worktreeBlob(context, NORMA_RUNNER_PATH),
    version: worktreeBlob(context, NORMA_VERSION_PATH),
  };
}

function notSupportedPlatform() {
  return process.platform === "win32";
}

// Norma writes its stamp and this module writes evidence beside the worktree.
// Both directories must be ignored by git (any ignore source counts) or the
// runner's own clean-tree check can never be trusted. This module never edits
// the user's ignore configuration: it refuses with the exact paths to ignore.
function unignoredRuntimePaths(context) {
  const result = [];
  for (const probe of RUNTIME_DIRS.map((directory) => `${directory}/oak-probe`)) {
    const ignored = gitText(context.root, ["check-ignore", "-q", "--", probe]);
    if (ignored.status !== 0) result.push(probe.slice(0, probe.lastIndexOf("/")));
  }
  return result;
}

// --- analysis -------------------------------------------------------------

function analyse(context, identity) {
  const base = context.git ? resolveBase(context) : null;
  const tree = identity === undefined ? (context.git ? treeIdentity(context) : null) : identity;
  const changes = base && tree ? changeSet(context, base) : [];
  const basePolicy = readBasePolicy(context, base);
  const headPolicy = context.git ? readHeadPolicy(context) : { presence: "absent", hash: null, policy: null };
  const baseRunner = readBaseRunner(context, base);
  const headRunner = context.git ? readWorktreeRunner(context) : { runner: { presence: "absent" }, version: { presence: "absent" } };
  return {
    context,
    base,
    identity: tree,
    changes,
    basePolicy,
    headPolicy,
    baseRunner,
    headRunner,
    merging: context.git ? mergeInProgress(context.root) : false,
  };
}

function policySnapshot(analysis) {
  return {
    base: analysis.basePolicy.present ? analysis.basePolicy.blob : null,
    head: analysis.headPolicy.hash,
    presence: analysis.headPolicy.presence,
  };
}

function runnerSnapshot(analysis) {
  return {
    base: analysis.baseRunner.present ? analysis.baseRunner.blob : null,
    versionBase: analysis.baseRunner.present ? analysis.baseRunner.versionBlob : null,
    head: analysis.headRunner.runner.blob,
    versionHead: analysis.headRunner.version.blob,
    presence: `${analysis.headRunner.runner.presence}/${analysis.headRunner.version.presence}`,
  };
}

function sameSnapshot(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function runnerChanged(analysis) {
  const base = analysis.baseRunner;
  if (!base.present) return false;
  const { runner, version } = analysis.headRunner;
  return runner.presence !== "present" || version.presence !== "present"
    || runner.blob !== base.blob || version.blob !== base.versionBlob;
}

function useCasesFor(policy, file) {
  if (!policy) return [];
  const ids = [];
  for (const rule of policy.map) {
    if (file === rule.prefix || file.startsWith(`${rule.prefix}/`)) {
      for (const id of rule.useCases) if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function fullReasonFor(changes) {
  for (const change of changes) {
    if (!isSafeRelativePath(change.path)) return `unsafe:${change.path}`;
    if (change.status === "D") return `deleted:${change.path}`;
    if (change.status === "R") return `renamed:${change.path}`;
    if (change.status === "C") return `copied:${change.path}`;
    if (change.status !== "A" && change.status !== "M") return `status:${change.path}`;
  }
  return null;
}

function buildPolicyPlan(analysis) {
  const limitations = [];
  const basePolicy = analysis.basePolicy;
  const head = analysis.headPolicy;
  // A policy that changed in the working tree is never used to narrow: the
  // full command from the base is the only thing that cannot be a lie. New
  // commands in the head policy are never executed.
  const policyMoved = head.presence !== "present"
    || head.hash !== sha256(basePolicy.bytes);
  if (policyMoved) {
    limitations.push(head.presence === "absent" ? "policy_removed_at_head" : "policy_changed");
    if (head.presence === "unsafe") limitations.push("policy_head_unsafe");
    if (head.presence === "invalid") limitations.push("policy_head_invalid");
  }

  const fullReason = fullReasonFor(analysis.changes);
  if (fullReason || policyMoved) {
    return {
      mode: "policy",
      profile: "full",
      manual: false,
      blocked: false,
      block_reason: null,
      full_reason: fullReason ?? "policy_changed",
      commands: basePolicy.policy.full,
      checks: basePolicy.policy.checks,
      use_cases: [],
      limitations,
    };
  }

  const ids = [];
  let reason = null;
  for (const change of analysis.changes) {
    if (change.path === POLICY_PATH) continue;
    const union = useCasesFor(basePolicy.policy, change.path);
    if (union.length === 0) {
      reason = reason ?? `unmapped:${change.path}`;
      continue;
    }
    for (const id of union) if (!ids.includes(id)) ids.push(id);
  }
  if (reason) {
    return {
      mode: "policy",
      profile: "full",
      manual: false,
      blocked: false,
      block_reason: null,
      full_reason: reason,
      commands: basePolicy.policy.full,
      checks: basePolicy.policy.checks,
      use_cases: [],
      limitations,
    };
  }
  const commands = [];
  const seen = new Set();
  for (const id of ids) {
    for (const argv of basePolicy.policy.useCases.get(id)) {
      const key = JSON.stringify(argv);
      if (seen.has(key)) continue;
      seen.add(key);
      commands.push(argv);
    }
  }
  return {
    mode: "policy",
    profile: ids.length === 0 ? "checks" : "scoped",
    manual: false,
    blocked: false,
    block_reason: null,
    full_reason: null,
    commands,
    checks: basePolicy.policy.checks,
    use_cases: ids,
    limitations,
  };
}

function blockedPlan(reason, profile = "full") {
  return {
    mode: "norma",
    profile,
    manual: false,
    blocked: true,
    block_reason: reason,
    full_reason: reason,
    commands: [],
    checks: [],
    use_cases: [],
    limitations: [reason],
  };
}

function normaPlan(analysis) {
  const baseRunner = analysis.baseRunner;
  // The runner is the only selector once the marker is committed. A platform
  // the runner cannot serve falls back to a documented manual full run: never
  // a fabricated pass, never an obligation the runner cannot meet.
  if (notSupportedPlatform()) {
    return {
      mode: "manual",
      profile: "full",
      manual: true,
      blocked: false,
      block_reason: null,
      full_reason: "runner_unsupported_platform",
      commands: [],
      checks: [],
      use_cases: [],
      limitations: ["runner_unsupported_platform"],
    };
  }
  if (!baseRunner.present) return blockedPlan("runner_missing");
  if (!NORMA_VERSION_PATTERN.test(baseRunner.version)) return blockedPlan("runner_version");
  const unignored = unignoredRuntimePaths(analysis.context);
  if (unignored.length > 0) {
    return {
      ...blockedPlan("runtime_not_ignored"),
      limitations: ["runtime_not_ignored", ...unignored.map((directory) => `ignore:${directory}`)],
    };
  }
  if (analysis.merging) return blockedPlan("merge_in_progress");
  if (runnerChanged(analysis)) return blockedPlan("runner_changed");
  return {
    mode: "norma",
    profile: "delegated",
    manual: false,
    blocked: false,
    block_reason: null,
    full_reason: null,
    commands: [[NORMA_RUNNER_PATH, "--changed"]],
    checks: [],
    use_cases: [],
    limitations: [],
  };
}

function buildPlan(analysis) {
  const limitations = [];
  let plan;
  const base = analysis.base;
  const policy = analysis.basePolicy.present ? analysis.basePolicy.policy : null;

  if (policy?.kind === "norma") {
    plan = normaPlan(analysis);
  } else if (analysis.basePolicy.present) {
    if (!policy) {
      plan = {
        mode: "policy",
        profile: "full",
        manual: false,
        blocked: true,
        block_reason: "policy_invalid",
        full_reason: "policy_invalid",
        commands: [],
        checks: [],
        use_cases: [],
        limitations: ["policy_invalid"],
      };
    } else {
      plan = buildPolicyPlan(analysis);
      if (analysis.merging) {
        plan = {
          ...plan,
          profile: "full",
          full_reason: plan.full_reason ?? "merge_in_progress",
          commands: policy.full,
          use_cases: [],
          limitations: unique([...plan.limitations, "merge_in_progress"]),
        };
      }
      if (!plan.blocked && plan.profile !== "full" && plan.checks.length + plan.commands.length === 0) {
        plan = {
          ...plan,
          blocked: true,
          block_reason: "empty_plan",
          full_reason: "empty_plan",
          limitations: unique([...plan.limitations, "empty_plan"]),
        };
      }
    }
  } else {
    if (analysis.headPolicy.presence === "present" || analysis.headPolicy.presence === "unsafe") {
      limitations.push("policy_untrusted");
    }
    if (!base) limitations.push("no_base");
    if (notSupportedPlatform() && analysis.baseRunner.present) limitations.push("runner_unsupported_platform");
    plan = {
      mode: "manual",
      profile: "full",
      manual: true,
      blocked: false,
      block_reason: null,
      full_reason: limitations[0] ?? "no_policy",
      commands: [],
      checks: [],
      use_cases: [],
      limitations: unique([...limitations, "no_policy"]),
    };
  }


  const required = [...plan.checks, ...plan.commands];
  return {
    schema: PLAN_SCHEMA,
    mode: plan.mode,
    base: base ? base.sha : null,
    base_ref: base ? base.ref : null,
    profile: plan.profile,
    manual: plan.manual,
    blocked: plan.blocked,
    block_reason: plan.block_reason,
    full_reason: plan.full_reason,
    checks: plan.checks,
    commands: plan.commands,
    required: plan.mode === "norma" ? [] : required,
    use_cases: plan.use_cases,
    changed: analysis.changes.map(({ path: file, status }) => ({ path: file, status })),
    changed_count: analysis.changes.length,
    limitations: plan.limitations,
    runner: plan.mode === "norma"
      ? {
        path: NORMA_RUNNER_PATH,
        version: analysis.baseRunner.version,
        args: ["--changed"],
      }
      : null,
    // Kept out of the public shape: verify needs the facts it validated.
    context: analysis.context,
  };
}

function publicPlan(plan) {
  const { context, ...rest } = plan;
  return rest;
}

/**
 * What this change requires, without running anything.
 *
 * Never throws because a policy is missing: a repository without a trusted
 * policy gets a `manual` plan whose `verify` refuses. Invalid committed policy
 * is different: it is configured, and a plan that guessed past it would be the
 * bug.
 */
export function verificationPlan({ root } = {}) {
  const context = contextFor(root);
  if (!context.git) {
    return publicPlan({
      schema: PLAN_SCHEMA,
      mode: "manual",
      base: null,
      base_ref: null,
      profile: "full",
      manual: true,
      blocked: false,
      block_reason: null,
      full_reason: "not_a_git_repository",
      checks: [],
      commands: [],
      required: [],
      use_cases: [],
      changed: [],
      changed_count: 0,
      limitations: ["not_a_git_repository"],
      runner: null,
      context,
    });
  }
  const analysis = analyse(context);
  return publicPlan(buildPlan(analysis));
}

// --- evidence -------------------------------------------------------------

function requireSlug(slug) {
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug) || slug === "." || slug === "..") {
    fail("invalid_argument", "slug must match [A-Za-z0-9][A-Za-z0-9._-]{0,119}");
  }
}

function requireRealDirectory(directory, create) {
  if (create) {
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const stat = lstatIfPresent(directory);
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    fail("unsafe_path", `${path.basename(directory)} must be a real directory`);
  }
  return true;
}

function evidencePathFor(context, slug, { create = false } = {}) {
  requireSlug(slug);
  const opencode = path.join(context.root, ".opencode");
  if (create) requireRealDirectory(opencode, true);
  else if (!requireRealDirectory(opencode, false)) return { path: null, exists: false };
  const loops = path.join(opencode, "loops");
  if (create) requireRealDirectory(loops, true);
  else if (!requireRealDirectory(loops, false)) return { path: null, exists: false };
  const target = path.join(loops, `${slug}.verification.json`);
  const stat = lstatIfPresent(target);
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    fail("unsafe_path", "evidence must be a regular file, not a symlink or directory");
  }
  return { path: target, exists: Boolean(stat) };
}

function readEvidenceFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) fail("unsafe_path", "evidence must be a regular file");
  if (stat.size > 4 * 1024 * 1024) fail("verification_corrupt", "evidence is too large");
  let document;
  try {
    document = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    fail("verification_corrupt", "evidence is not valid JSON");
  }
  return document;
}

function isArgvList(value) {
  return Array.isArray(value) && value.every(
    (argv) => Array.isArray(argv) && argv.length > 0
      && argv.every((argument) => typeof argument === "string" && argument.length > 0 && !CONTROL_PATTERN.test(argument)),
  );
}

function isStringList(value) {
  return Array.isArray(value) && value.every(
    (item) => typeof item === "string" && item.length > 0 && SAFE_FIELD_PATTERN.test(item) && !CONTROL_PATTERN.test(item),
  );
}

function validateEvidence(document, slug) {
  if (!hasExactKeys(document, [
    "schema", "slug", "created_at", "mode", "profile", "base", "tree", "required",
    "executed", "use_cases", "limitations", "result", "changed_count", "policy", "runner",
  ])) {
    fail("verification_corrupt", "evidence has an invalid field set");
  }
  if (document.schema !== EVIDENCE_SCHEMA) fail("verification_corrupt", "evidence schema is not supported");
  if (document.slug !== slug) fail("verification_corrupt", "evidence belongs to another slug");
  if (typeof document.created_at !== "string" || Number.isNaN(Date.parse(document.created_at))) {
    fail("verification_corrupt", "evidence.created_at is invalid");
  }
  if (document.mode !== "policy" && document.mode !== "norma") {
    fail("verification_corrupt", "evidence.mode is invalid");
  }
  if (!["checks", "scoped", "full", "delegated"].includes(document.profile)) {
    fail("verification_corrupt", "evidence.profile is invalid");
  }
  if (document.mode === "policy" && document.runner !== null) {
    fail("verification_corrupt", "policy evidence must not carry a runner identity");
  }
  if (document.mode === "norma" && document.runner === null && document.result !== "blocked") {
    fail("verification_corrupt", "runner evidence must carry its runner identity");
  }
  if (typeof document.base !== "string" || !HEX_TREE_PATTERN.test(document.base)) {
    fail("verification_corrupt", "evidence.base is invalid");
  }
  if (typeof document.tree !== "string" || !HEX_TREE_PATTERN.test(document.tree)) {
    fail("verification_corrupt", "evidence.tree is invalid");
  }
  if (!isArgvList(document.required) || !isArgvList(document.executed)) {
    fail("verification_corrupt", "evidence commands are invalid");
  }
  if (!Array.isArray(document.use_cases) || !document.use_cases.every(
    (id) => typeof id === "string" && USE_CASE_PATTERN.test(id),
  )) {
    fail("verification_corrupt", "evidence.use_cases is invalid");
  }
  if (!isStringList(document.limitations)) {
    fail("verification_corrupt", "evidence.limitations is invalid");
  }
  if (!RESULT_VALUES.has(document.result)) fail("verification_corrupt", "evidence.result is invalid");
  if (document.result === "passed") {
    if (JSON.stringify(document.required) !== JSON.stringify(document.executed)) {
      fail("verification_corrupt", "evidence claims a pass without executing what it required");
    }
    if (document.required.length === 0 && document.mode === "policy") {
      fail("verification_corrupt", "evidence claims a pass from an empty plan");
    }
  } else if (document.executed.length > document.required.length) {
    fail("verification_corrupt", "evidence executed more than it required");
  }
  if (!Number.isInteger(document.changed_count) || document.changed_count < 0) {
    fail("verification_corrupt", "evidence.changed_count is invalid");
  }
  if (document.policy !== null) {
    if (!hasExactKeys(document.policy, ["path", "source", "blob", "head"])) {
      fail("verification_corrupt", "evidence.policy is invalid");
    }
    if (document.policy.path !== POLICY_PATH || document.policy.source !== "base") {
      fail("verification_corrupt", "evidence.policy is invalid");
    }
    if (document.policy.blob !== null && !HEX_TREE_PATTERN.test(document.policy.blob)) {
      fail("verification_corrupt", "evidence.policy.blob is invalid");
    }
    if (document.policy.head !== null && !/^[0-9a-f]{64}$/.test(document.policy.head)) {
      fail("verification_corrupt", "evidence.policy.head is invalid");
    }
  }
  if (document.runner !== null) {
    if (!hasExactKeys(document.runner, ["path", "version", "blob", "head", "mode", "profile", "selection", "targets", "tree", "base"])) {
      fail("verification_corrupt", "evidence.runner is invalid");
    }
    const runner = document.runner;
    if (runner.path !== NORMA_RUNNER_PATH || typeof runner.version !== "string" || !SAFE_FIELD_PATTERN.test(runner.version)) {
      fail("verification_corrupt", "evidence.runner is invalid");
    }
    if (runner.blob !== null && !HEX_TREE_PATTERN.test(runner.blob)) {
      fail("verification_corrupt", "evidence.runner.blob is invalid");
    }
    if (runner.head !== null && !HEX_TREE_PATTERN.test(runner.head)) {
      fail("verification_corrupt", "evidence.runner.head is invalid");
    }
    if (!["changed", "full", "docs-only"].includes(runner.mode)) {
      fail("verification_corrupt", "evidence.runner.mode is invalid");
    }
    if (!["checks", "scoped", "full"].includes(runner.profile)) {
      fail("verification_corrupt", "evidence.runner.profile is invalid");
    }
    if (typeof runner.selection !== "string" || !SAFE_FIELD_PATTERN.test(runner.selection)) {
      fail("verification_corrupt", "evidence.runner.selection is invalid");
    }
    if (!isStringList(runner.targets)) {
      fail("verification_corrupt", "evidence.runner.targets is invalid");
    }
    if (runner.tree !== null && !HEX_TREE_PATTERN.test(runner.tree)) {
      fail("verification_corrupt", "evidence.runner.tree is invalid");
    }
    if (runner.base !== null && !HEX_TREE_PATTERN.test(runner.base)) {
      fail("verification_corrupt", "evidence.runner.base is invalid");
    }
  }
  return document;
}

function writeEvidence(context, file, record) {
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(record, null, 2)}\n`);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function evidenceRecord({ slug, plan, identity, base, executed, result, policy, runner, now }) {
  return {
    schema: EVIDENCE_SCHEMA,
    slug,
    created_at: now().toISOString(),
    mode: plan.mode,
    profile: plan.profile,
    base,
    tree: identity,
    required: plan.mode === "norma" ? runner?.required ?? [] : plan.required,
    executed,
    use_cases: plan.mode === "norma" ? [] : plan.use_cases,
    limitations: plan.limitations.length > 0 ? plan.limitations : ["none"],
    result,
    changed_count: plan.changed_count,
    policy,
    runner: runner?.record ?? null,
  };
}

// --- lock -----------------------------------------------------------------

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function acquireLock(context, slug, now) {
  const evidence = evidencePathFor(context, slug, { create: true });
  const lock = path.join(path.dirname(evidence.path), LOCK_NAME);
  const payload = `${JSON.stringify({ pid: process.pid, slug, acquired_at: now().toISOString() })}\n`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let descriptor;
    try {
      descriptor = fs.openSync(lock, "wx", 0o600);
      fs.writeFileSync(descriptor, payload);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      return { path: lock };
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
        } finally {
          fs.rmSync(lock, { force: true });
        }
      }
      if (error.code !== "EEXIST") throw error;
      const stat = lstatIfPresent(lock);
      if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
        fail("unsafe_path", "the verification lock must be a regular file");
      }
      const locked = (holder) => fail(
        "verification_locked",
        `another verification is running in this worktree${holder?.pid ? ` (pid ${holder.pid})` : ""}; ` +
        `wait for it, or remove ${path.relative(context.root, lock)} only if it is stale`,
        { pid: holder?.pid ?? null },
      );
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(lock, "utf8"));
      } catch {
        holder = null;
      }
      if (holder === null || processAlive(holder.pid)) locked(holder);
      // Re-read right before unlink: never delete a lock that has just been
      // claimed by another process in the window since it was read.
      let current = null;
      try {
        current = JSON.parse(fs.readFileSync(lock, "utf8"));
      } catch {
        current = null;
      }
      if ((current?.pid ?? null) !== holder.pid) locked(current);
      // The holder is gone: its lock is debris, and this attempt reclaims it.
      fs.rmSync(lock, { force: true });
    }
  }
  fail("verification_locked", "another verification is running in this worktree");
}

function releaseLock(lock) {
  if (!lock) return;
  let holder = null;
  try {
    holder = JSON.parse(fs.readFileSync(lock.path, "utf8"));
  } catch {
    return;
  }
  if (holder?.pid === process.pid) fs.rmSync(lock.path, { force: true });
}

function invalidateEvidence(file) {
  if (!file) return;
  const stat = lstatIfPresent(file);
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail("unsafe_path", "evidence must be a regular file, not a symlink or directory");
  }
  fs.rmSync(file, { force: true });
}

// --- commands -------------------------------------------------------------

const OUTPUT_TAIL_BYTES = 4096;

/**
 * Run a command and keep only the end of its output, for the failure message.
 * The output goes to a file that is unlinked as soon as it is open: nothing
 * stays on disk, and a background process that inherits it cannot block the
 * run the way an open pipe would.
 */
function runWithTail(context, command, args) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "oak-verify-"));
  const file = path.join(directory, "output");
  const fd = fs.openSync(file, "wx+", 0o600);
  fs.rmSync(directory, { recursive: true, force: true });
  try {
    const result = spawnSync(command, args, {
      cwd: context.root,
      stdio: ["ignore", fd, fd],
      shell: false,
      env: process.env,
    });
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, OUTPUT_TAIL_BYTES));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    return { result, output: stripVTControlCharacters(tail.toString("utf8")).trim() };
  } finally {
    fs.closeSync(fd);
  }
}

function runCommand(context, argv) {
  const { result, output } = runWithTail(context, argv[0], argv.slice(1));
  if (result.error) return { ok: false, code: "spawn_error", output: result.error.message };
  if (result.signal) return { ok: false, code: "signaled", output };
  return { ok: result.status === 0, code: result.status === 0 ? null : `exit_${result.status}`, output };
}

function runNorma(context) {
  if (notSupportedPlatform()) return { ok: false, code: "unsupported_platform" };
  const runner = path.join(context.root, NORMA_RUNNER_PATH);
  const { result, output } = runWithTail(context, "sh", [runner, "--changed"]);
  if (result.error) return { ok: false, code: "runner_unavailable", output: result.error.message };
  if (result.signal) return { ok: false, code: "runner_signaled", output };
  return { ok: result.status === 0, code: result.status === 0 ? null : `runner_exit_${result.status}`, output };
}

// --- stamp ----------------------------------------------------------------

function parseStamp(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length === 0 || lines[0] !== "norma.stamp/2") return { ok: false, error: "schema" };
  const fields = new Map();
  const targets = [];
  for (const line of lines.slice(1)) {
    const separator = line.indexOf("=");
    if (separator <= 0) return { ok: false, error: "line" };
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!SAFE_FIELD_PATTERN.test(value) && key !== "at") return { ok: false, error: "value" };
    if (key === "target") {
      if (!value || value.length > 400 || CONTROL_PATTERN.test(value)) return { ok: false, error: "target" };
      targets.push(value);
      continue;
    }
    if (!/^[a-z_]+$/.test(key)) return { ok: false, error: "key" };
    if (fields.has(key)) return { ok: false, error: `duplicate:${key}` };
    fields.set(key, value);
  }
  for (const required of ["at", "branch", "mode", "profile", "selection", "base", "tree"]) {
    if (!fields.has(required)) return { ok: false, error: `missing:${required}` };
  }
  if (Number.isNaN(Date.parse(fields.get("at")))) return { ok: false, error: "at" };
  const mode = fields.get("mode");
  const profile = fields.get("profile");
  if (!["changed", "full", "docs-only"].includes(mode)) return { ok: false, error: "mode" };
  if (mode === "full" && profile !== "full") return { ok: false, error: "profile" };
  if (mode === "docs-only" && profile !== "checks") return { ok: false, error: "profile" };
  if (mode === "changed" && profile !== "scoped") return { ok: false, error: "profile" };
  if (!HEX_TREE_PATTERN.test(fields.get("base"))) return { ok: false, error: "base" };
  if (!HEX_TREE_PATTERN.test(fields.get("tree"))) return { ok: false, error: "tree" };
  if (mode === "changed" && targets.length === 0) return { ok: false, error: "targets" };
  if (new Set(targets).size !== targets.length) return { ok: false, error: "targets" };
  return {
    ok: true,
    stamp: {
      at: fields.get("at"),
      branch: fields.get("branch"),
      mode,
      profile,
      selection: fields.get("selection"),
      base: fields.get("base"),
      tree: fields.get("tree"),
      targets,
    },
  };
}

function readStamp(context) {
  const file = path.join(context.root, ".harness", "stamp");
  const stat = lstatIfPresent(file);
  if (!stat) return { ok: false, error: "stamp_missing" };
  if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, error: "stamp_unsafe" };
  if (stat.size > 64 * 1024) return { ok: false, error: "stamp_large" };
  const parsed = parseStamp(fs.readFileSync(file, "utf8"));
  if (!parsed.ok) return parsed;
  if (parsed.stamp.branch !== currentBranch(context.root)) return { ok: false, error: "stamp_branch" };
  const object = gitText(context.root, ["cat-file", "-t", parsed.stamp.tree]);
  if (object.status !== 0 || object.stdout.trim() !== "tree") return { ok: false, error: "stamp_tree" };
  return parsed;
}

function validateStampForPlan(stamp, base, tree) {
  if (stamp.base !== base) return "stamp_base";
  if (stamp.tree !== tree) return "stamp_tree";
  return null;
}

// The marker proves the stamp on disk was written by this execution: its inode,
// size and nanosecond mtime must differ from what was there before the runner
// started. A stamp that merely has a recent timestamp inherits nothing.
function stampMarker(context) {
  try {
    const stat = fs.lstatSync(path.join(context.root, ".harness", "stamp"), { bigint: true });
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function runnerRecord(analysis, stamp) {
  return {
    path: NORMA_RUNNER_PATH,
    version: analysis.baseRunner.version,
    blob: analysis.baseRunner.blob,
    head: analysis.headRunner.runner.blob,
    mode: stamp.mode,
    profile: stamp.profile,
    selection: stamp.selection,
    targets: stamp.targets,
    tree: stamp.tree,
    base: stamp.base,
  };
}

// --- verify ---------------------------------------------------------------

function evidenceForPlan(analysis, plan) {
  if (plan.mode !== "policy") return null;
  return {
    path: POLICY_PATH,
    source: "base",
    blob: analysis.basePolicy.blob,
    head: analysis.headPolicy.hash,
  };
}

function writeAndMaybeThrow({ context, file, slug, plan, identity, base, executed, result, policy, runner, now, error }) {
  const record = evidenceRecord({ slug, plan, identity, base, executed, result, policy, runner, now });
  writeEvidence(context, file, record);
  if (error) {
    error.details = { ...error.details, evidence: record };
    throw error;
  }
  return record;
}

/**
 * Run what the plan requires and record the evidence.
 *
 * The previous evidence is removed before anything runs. A failed command,
 * a moved tree/base/policy/runner, an invalid stamp or a runner that refuses
 * never publishes a pass; the evidence left behind says what happened.
 */
export function verify({ root, slug, now = () => new Date() } = {}) {
  const context = contextFor(root);
  requireSlug(slug);
  if (!context.git) {
    fail("verification_manual_full", "this is not a git checkout; name the tests and run the full gate");
  }
  const evidence = evidencePathFor(context, slug, { create: true });
  const lock = acquireLock(context, slug, now);
  try {
    invalidateEvidence(evidence.path);
    const identity = treeIdentity(context);
    const analysis = analyse(context, identity);
    const plan = buildPlan(analysis);
    const base = plan.base;

    if (plan.manual) {
      fail(
        "verification_manual_full",
        `no trusted policy and no Norma 0.30 runner (${plan.limitations.join(", ")}); ` +
        "the full command is unknown here - name the tests or run the full gate",
      );
    }

    if (plan.blocked) {
      const detail = plan.block_reason === "policy_invalid"
        ? ` (${analysis.basePolicy.error ?? "invalid"})`
        : "";
      writeAndMaybeThrow({
        context,
        file: evidence.path,
        slug,
        plan,
        identity,
        base,
        executed: [],
        result: "blocked",
        policy: evidenceForPlan(analysis, plan),
        runner: null,
        now,
        error: new VerificationError(
          "verification_blocked",
          `verification cannot be narrowed: ${plan.block_reason}${detail}`,
        ),
      });
    }

    const executed = [];
    if (plan.mode === "norma") {
      // The evidence written by a failed delegated run says `delegated`: the
      // runner never produced a profile, so claiming one would be invented.
      const failNorma = (message, extra = {}) => writeAndMaybeThrow({
        context,
        file: evidence.path,
        slug,
        plan: extra.plan ?? plan,
        identity: extra.identity ?? identity,
        base: extra.base ?? base,
        executed: extra.executed ?? [],
        result: extra.result ?? "failed",
        policy: null,
        runner: extra.runner ?? null,
        now,
        error: new VerificationError(extra.code ?? "verification_failed", message, { output: extra.output }),
      });

      const before = stampMarker(context);
      const startedMs = Date.now();
      const run = runNorma(context);
      if (!run.ok) failNorma(`scripts/harness/verify --changed failed (${run.code})`, { output: run.output });
      const read = readStamp(context);
      if (!read.ok) failNorma(`the runner left no usable stamp (${read.error})`);
      // Exit 0 without writing inherits nothing: the stamp must be new on disk.
      if (stampMarker(context) === before) {
        failNorma("the runner exited without rewriting the stamp, so nothing here proves it ran");
      }
      const mismatch = validateStampForPlan(read.stamp, base, identity);
      if (mismatch) failNorma(`the runner's stamp is invalid (${mismatch})`);
      if (Date.parse(read.stamp.at) < startedMs - 5000) {
        failNorma("the runner left a stamp older than this run, so nothing here proves it ran");
      }
      const stamp = read.stamp;
      const record = runnerRecord(analysis, stamp);
      const targets = stamp.targets.map((target) => [target]);
      const verifiedPlan = { ...plan, profile: stamp.profile };
      const afterIdentity = treeIdentity(context);
      const afterAnalysis = analyse(context, afterIdentity);
      const moved = afterIdentity !== identity
        || (afterAnalysis.base ? afterAnalysis.base.sha : null) !== base
        || !sameSnapshot(runnerSnapshot(analysis), runnerSnapshot(afterAnalysis));
      if (moved) {
        failNorma("the tree, base or runner moved while scripts/harness/verify ran", {
          plan: verifiedPlan,
          identity: afterIdentity,
          base: afterAnalysis.base ? afterAnalysis.base.sha : null,
          executed: targets,
          result: "stale",
          runner: { record, required: targets },
          code: "verification_stale",
        });
      }
      return writeAndMaybeThrow({
        context,
        file: evidence.path,
        slug,
        plan: verifiedPlan,
        identity,
        base,
        executed: targets,
        result: "passed",
        policy: null,
        runner: { record, required: targets },
        now,
      });
    }

    for (const argv of plan.required) {
      const run = runCommand(context, argv);
      if (!run.ok) {
        writeAndMaybeThrow({
          context,
          file: evidence.path,
          slug,
          plan,
          identity,
          base,
          executed,
          result: "failed",
          policy: evidenceForPlan(analysis, plan),
          runner: null,
          now,
          error: new VerificationError("verification_failed", `a required command failed (${run.code})`, {
            command: argv,
            output: run.output,
          }),
        });
      }
      executed.push(argv);
    }

    const afterIdentity = treeIdentity(context);
    const afterAnalysis = analyse(context, afterIdentity);
    const treeMoved = afterIdentity !== identity;
    const baseMoved = (afterAnalysis.base ? afterAnalysis.base.sha : null) !== base;
    const policyMovedAgain = !sameSnapshot(policySnapshot(analysis), policySnapshot(afterAnalysis));
    if (treeMoved || baseMoved || policyMovedAgain) {
      const reasons = [
        treeMoved ? "tree" : "",
        baseMoved ? "base" : "",
        policyMovedAgain ? "policy" : "",
      ].filter(Boolean).join(", ");
      writeAndMaybeThrow({
        context,
        file: evidence.path,
        slug,
        plan,
        identity: afterIdentity,
        base: afterAnalysis.base ? afterAnalysis.base.sha : null,
        executed,
        result: "stale",
        policy: evidenceForPlan(analysis, plan),
        runner: null,
        now,
        error: new VerificationError(
          "verification_stale",
          `the change moved while the verification ran: ${reasons}`,
        ),
      });
    }

    return writeAndMaybeThrow({
      context,
      file: evidence.path,
      slug,
      plan,
      identity,
      base,
      executed,
      result: "passed",
      policy: evidenceForPlan(analysis, plan),
      runner: null,
      now,
    });
  } finally {
    releaseLock(lock);
  }
}

// --- inspect --------------------------------------------------------------

function policyConfigured(context) {
  if (!context.git) return false;
  const resolved = resolveBaseRef((args) => gitText(context.root, args));
  if (resolved.state !== "found") return false;
  const policy = readBasePolicy(context, { sha: resolved.sha, ref: resolved.ref });
  if (!policy.present) return false;
  // A runner the platform cannot serve is a documented manual full run, so it
  // is not an obligation that inspect should enforce.
  if (policy.policy?.kind === "norma") return !notSupportedPlatform();
  return true;
}

function stale(message) {
  fail("verification_stale", message);
}

/**
 * Revalidate the evidence for delivery.
 *
 * Returns `null` only when there is neither evidence nor a base policy that
 * could have produced it: a repository that never opted in, including one whose
 * working tree merely adds a policy. With a base policy or the committed Norma
 * marker, absent evidence is `verification_missing`; evidence whose tree, base,
 * policy or runner moved, or that no longer matches the recomputed obligations,
 * is `verification_stale`; evidence from a run that did not pass is
 * `verification_failed`.
 */
export function inspectVerification({ root, slug } = {}) {
  const context = contextFor(root);
  requireSlug(slug);
  const found = evidencePathFor(context, slug, { create: false });
  if (!found.path || !found.exists) {
    if (!policyConfigured(context)) return null;
    fail("verification_missing", `no verification evidence for ${slug}; run verify first`);
  }
  const document = validateEvidence(readEvidenceFile(found.path), slug);
  if (document.result !== "passed") {
    fail("verification_failed", `the verification on record is ${document.result}`, { evidence: document });
  }
  if (!context.git) stale("the worktree is no longer a git checkout");
  const base = resolveBase(context);
  if (!base) stale("this checkout knows no default branch to compare the evidence with");
  if (base.sha !== document.base) stale("the base moved since the verification ran");
  const identity = treeIdentity(context);
  if (identity !== document.tree) stale("the tree changed since the verification ran");
  // Obligations are recomputed from the current tree, base and policy. A file
  // that names its own requirements is never authority for them.
  const analysis = analyse(context, identity);
  const plan = buildPlan(analysis);

  if (document.mode === "policy") {
    if (document.policy === null) stale("policy evidence without a policy identity");
    const policy = readBasePolicy(context, base);
    if (!policy.present || policy.blob !== document.policy.blob) {
      stale("the policy at the base changed since the verification ran");
    }
    const head = readHeadPolicy(context);
    if (head.hash !== document.policy.head) {
      stale("the working tree's policy changed since the verification ran");
    }
    if (
      plan.mode !== "policy"
      || plan.blocked
      || plan.profile !== document.profile
      || JSON.stringify(plan.required) !== JSON.stringify(document.required)
      || JSON.stringify(plan.use_cases) !== JSON.stringify(document.use_cases)
    ) {
      stale("the verification no longer matches what this change requires");
    }
  } else {
    if (document.runner === null) stale("runner evidence without a runner identity");
    if (!analysis.baseRunner.present || analysis.baseRunner.version !== document.runner.version) {
      stale("the runner version at the base changed since the verification ran");
    }
    if (analysis.baseRunner.blob !== document.runner.blob) {
      stale("the runner at the base changed since the verification ran");
    }
    if (analysis.headRunner.runner.blob !== document.runner.head) {
      stale("the runner in the working tree changed since the verification ran");
    }
    if (analysis.headRunner.version.blob !== analysis.baseRunner.versionBlob) {
      stale("the runner version in the working tree changed since the verification ran");
    }
    if (plan.mode !== "norma" || plan.blocked) {
      stale("the runner no longer governs this change");
    }
    const read = readStamp(context);
    if (!read.ok) stale(`the runner's stamp is gone or invalid (${read.error})`);
    const stamp = read.stamp;
    if (stamp.base !== document.runner.base || stamp.tree !== document.runner.tree
      || stamp.mode !== document.runner.mode || stamp.profile !== document.runner.profile
      || stamp.selection !== document.runner.selection
      || JSON.stringify(stamp.targets) !== JSON.stringify(document.runner.targets)) {
      stale("the runner's stamp no longer describes the verification on record");
    }
  }
  return structuredClone(document);
}

// --- CLI ------------------------------------------------------------------

function usage() {
  return [
    "usage: node adaptive-verification.mjs plan|verify|inspect --root <dir> [--slug <slug>]",
    "",
    "  plan     print what this change requires; runs nothing",
    "  verify   run it and write .opencode/loops/<slug>.verification.json",
    "  inspect  revalidate that evidence for delivery (null when nothing is configured)",
  ].join("\n");
}

function parseArguments(argv) {
  if (argv.length === 0) fail("invalid_argument", usage());
  const [command, ...rest] = argv;
  if (!["plan", "verify", "inspect"].includes(command)) {
    fail("invalid_argument", `unknown command ${JSON.stringify(command)}\n${usage()}`);
  }
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "--help" || token === "-h") return { command: "help", flags: {} };
    if (!token.startsWith("--")) fail("invalid_argument", `unexpected argument ${JSON.stringify(token)}\n${usage()}`);
    const key = token.slice(2);
    if (!["root", "slug"].includes(key)) fail("invalid_argument", `unknown flag --${key}\n${usage()}`);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) fail("invalid_argument", `--${key} needs a value`);
    flags[key] = value;
    index += 1;
  }
  if (command !== "plan" && !flags.slug) fail("invalid_argument", `--slug is required for ${command}\n${usage()}`);
  return { command, flags };
}

export function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  try {
    const { command, flags } = parseArguments(argv);
    if (command === "help") {
      io.stdout.write(`${usage()}\n`);
      return 0;
    }
    const root = flags.root ?? ".";
    let result;
    if (command === "plan") result = verificationPlan({ root });
    else if (command === "verify") result = verify({ root, slug: flags.slug });
    else result = inspectVerification({ root, slug: flags.slug });
    io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    const code = error instanceof VerificationError ? error.code : "error";
    io.stderr.write(`${code}: ${error.message}\n`);
    const { command: failed, output } = error.details ?? {};
    if (failed) io.stderr.write(`command: ${JSON.stringify(failed)}\n`);
    if (output) io.stderr.write(`end of its output (not recorded in the evidence):\n${output}\n`);
    return code === "invalid_argument" ? 2 : 1;
  }
}

const isDirect = isEntrypoint(import.meta.url);
if (isDirect) {
  process.exitCode = main();
}
