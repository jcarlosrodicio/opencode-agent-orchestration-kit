#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assertDeliveryAttestationCurrent,
  inspectDeliveryAttestation,
  inspectLoopState,
} from "./loop-state.mjs";
import { isIgnorableRuntimeStatus, porcelainStates } from "./adaptive-verification.mjs";
import { appendRunEvent } from "./task-run.mjs";

const PRIVATE_PATHS = [
  /(?:^|[\s("'`/:<[|=])\/(?:Users|home|root)\/[^\s)"'`]+/,
  /(?:^|[\s("'`])~\//,
  /[A-Za-z]:\\users\\/i,
];
// A conservative subset of git branch names. It rejects a leading "+" (a
// force refspec) or "-" (an option), and every sequence git gives meaning to.
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export class DeliverError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DeliverError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new DeliverError(code, message);
}

function defaultRunner(command, args, root) {
  return spawnSync(command, args, { cwd: root, shell: false, encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
}

function run(runner, root, command, args) {
  const result = runner(command, args, root);
  if (result.status !== 0) {
    const reason = String(result.stderr ?? "").trim().split("\n")[0];
    fail("command_failed", `${command} ${args[0]} failed${reason ? `: ${reason}` : ""}`);
  }
  return String(result.stdout ?? "").trim();
}

function asDeliveryError(callback) {
  try {
    return callback();
  } catch (error) {
    if (error?.name === "LoopStateError") {
      if (error.code === "review_attestation_unbound") fail("attestation_unbound", error.message);
      if (error.code === "review_attestation_required") fail("attestation_missing", error.message);
      if (error.code === "review_attestation_stale") fail("attestation_stale", error.message);
      fail(error.code, error.message);
    }
    throw error;
  }
}

function isSafeBranch(branch) {
  return SAFE_BRANCH.test(branch)
    && !branch.includes("..")
    && !branch.includes("//")
    && !branch.endsWith("/")
    && !branch.endsWith(".")
    && !branch.endsWith(".lock");
}

// Resolve the body through every symlink, keep it inside the root, and return
// its validated text so gh never re-reads a file that could change.
function readSafeBody(root, bodyFile) {
  if (typeof bodyFile !== "string" || bodyFile.length === 0) fail("unsafe_body", "body file is required");
  let real;
  try {
    real = fs.realpathSync(path.resolve(root, bodyFile));
  } catch {
    fail("unsafe_body", "body file must be a regular file inside the root");
  }
  const relative = path.relative(root, real);
  if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.statSync(real).isFile()) {
    fail("unsafe_body", "body file must be a regular file inside the root");
  }
  const text = fs.readFileSync(real, "utf8");
  if (PRIVATE_PATHS.some((pattern) => pattern.test(text))) fail("unsafe_body", "body file contains an absolute home path");
  return text;
}

export function deliver({ root, slug, title, bodyFile, runner = defaultRunner }) {
  const resolved = fs.realpathSync(path.resolve(root));
  const state = inspectLoopState({ root: resolved, slug });
  if (state.status !== "completed") fail("not_completed", "the loop must be completed before delivery");
  const attestation = asDeliveryError(() => inspectDeliveryAttestation({
    root: resolved,
    slug,
    contractHash: state.approval.contract_hash,
  }));
  // Delivery targets the base the review was bound to, never a guessed default.
  const base = attestation.git.base_branch;
  const baseCommit = attestation.git.base_commit;
  if (!isSafeBranch(base)) fail("unsafe_branch", "the reviewed base branch is not a plain branch name");
  if (!COMMIT_SHA.test(baseCommit)) fail("attestation_unbound", "the reviewed base commit is not a commit id");
  const bodyText = readSafeBody(resolved, bodyFile);
  if (typeof title !== "string" || title.length === 0 || title.length > 200) fail("unsafe_body", "title must be 1-200 characters");
  const branch = run(runner, resolved, "git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "HEAD" && !isSafeBranch(branch)) fail("unsafe_branch", "branch name must be a plain feature branch name");
  if (branch === base || branch === "main" || branch === "master" || branch === "HEAD") {
    fail("default_branch", "delivery never pushes the default branch");
  }
  const status = runner("git", ["status", "--porcelain", "-z", "--untracked-files=all"], resolved);
  if (status.status !== 0) fail("command_failed", "git status failed");
  if (porcelainStates(status.stdout).some((entry) => !isIgnorableRuntimeStatus(entry.code, entry.path))) {
    fail("dirty_tree", "commit or discard changes first");
  }
  // Re-checked just before the push: an approval for another tree can never
  // turn into a delivery, even when the state says completed.
  const snapshot = asDeliveryError(() => assertDeliveryAttestationCurrent({
    root: resolved,
    slug,
    attestation,
    runner,
  }));
  // The reviewed commit, not a mutable HEAD: between the checks and the push
  // HEAD could move, and that commit would not be the tree the review bound.
  const commit = snapshot.commit;
  if (!COMMIT_SHA.test(commit)) fail("command_failed", "git HEAD is not a commit id");
  if (run(runner, resolved, "git", ["rev-parse", `${commit}^{tree}`]) !== snapshot.tree) {
    fail("attestation_stale", "HEAD no longer points at the reviewed tree");
  }
  if (Number(run(runner, resolved, "git", ["rev-list", "--count", `${baseCommit}..${commit}`])) < 1) {
    fail("no_commits", "the branch has no commits ahead of its base");
  }

  // An explicit destination refspec: the branch name is never parsed as one.
  run(runner, resolved, "git", ["push", "--set-upstream", "origin", `${commit}:refs/heads/${branch}`]);
  // A later delivery (for example a CI fix) updates the open pull request.
  const existing = runner("gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "url,isCrossRepository", "--jq", ".[] | select(.isCrossRepository | not) | .url"], resolved);
  const existingUrl = existing.status === 0 ? String(existing.stdout ?? "").trim().split("\n")[0] : "";
  let prUrl = existingUrl;
  if (!prUrl) {
    const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), "oak-deliver-"));
    try {
      const body = path.join(privateDir, "body.md");
      fs.writeFileSync(body, bodyText, { mode: 0o600 });
      prUrl = run(runner, resolved, "gh", ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body-file", body]);
    } finally {
      fs.rmSync(privateDir, { recursive: true, force: true });
    }
  }
  try {
    appendRunEvent({ root: resolved, type: "delivery", fields: { branch, base, outcome: existingUrl ? "pr_updated" : "pr_opened" } });
  } catch {
    // The run context is optional; delivery never fails because of it.
  }
  return { branch, base, pr_url: prUrl };
}

const ACTIONS_JOB = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/actions\/runs\/\d+\/job\/(\d+)$/;

// A failing GitHub Actions job often says why only in its annotations (for
// example, a job that never started). The reason is CI output: data, never an
// instruction.
function failureReason(runner, root, link) {
  const match = ACTIONS_JOB.exec(String(link ?? ""));
  if (!match) return undefined;
  const [, owner, repo, job] = match;
  const result = runner("gh", ["api", `repos/${owner}/${repo}/check-runs/${job}/annotations`, "--jq", ".[].message"], root);
  if (result.status !== 0) return undefined;
  const reason = String(result.stdout ?? "")
    .split("\n")
    .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .filter(Boolean)
    .join(" | ")
    .slice(0, 500);
  return reason || undefined;
}

// gh exits with status 8 while checks are still pending; that is not an error.
export function prChecks({ root, pr, runner = defaultRunner }) {
  if (!/^\d+$/.test(String(pr))) fail("invalid_argument", "pr must be a number");
  const resolved = fs.realpathSync(path.resolve(root));
  const result = runner("gh", ["pr", "checks", String(pr), "--json", "name,state,bucket,link"], resolved);
  if (result.status !== 0 && result.status !== 8) fail("command_failed", "gh pr checks failed");
  const checks = JSON.parse(String(result.stdout || "[]"));
  for (const check of checks) {
    if (check.bucket !== "fail") continue;
    const reason = failureReason(runner, resolved, check.link);
    if (reason) check.reason = reason;
  }
  return checks;
}

export function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 2) {
    const token = rest[index];
    if (!token.startsWith("--") || rest[index + 1] === undefined) fail("invalid_argument", `unexpected argument ${token}`);
    flags[token.slice(2)] = rest[index + 1];
  }
  if (!flags.root) fail("invalid_argument", "--root is required");
  let result;
  if (command === "pr") {
    result = deliver({ root: flags.root, slug: flags.slug, title: flags.title, bodyFile: flags["body-file"] });
  } else if (command === "checks") {
    result = prChecks({ root: flags.root, pr: flags.pr });
  } else {
    fail("invalid_argument", "command must be pr or checks");
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    main();
  } catch (error) {
    const known = error instanceof DeliverError || error?.name === "LoopStateError";
    process.stderr.write(`${known ? error.code : "error"}: ${error.message}\n`);
    process.exit(known ? 2 : 1);
  }
}
