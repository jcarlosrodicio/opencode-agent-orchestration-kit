#!/usr/bin/env node
/**
 * Project Capability Snapshot
 *
 * Detects stacks, domains, and work surfaces from repo structure.
 * Used by the lead agent's skill resolution prefilter.
 *
 * Usage:
 *   node scripts/project-capability-snapshot.mjs [--dir /path] [--output path]
 *
 * If --dir is omitted, uses current working directory.
 * If --output is omitted, prints JSON to stdout.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  EVIDENCE_DIR,
  NORMA_RUNNER_PATH,
  NORMA_VERSION_PATH,
  POLICY_PATH,
  VerificationError,
  verificationPlan,
} from "./adaptive-verification.mjs";

// ── Directories to always skip ──────────────────────────────────────────

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".nuxt",
  "dist",
  "build",
  ".cache",
  "__pycache__",
  ".venv",
  "coverage",
  ".turbo",
  ".vercel",
]);

// ── Stack detection rules ───────────────────────────────────────────────

const STACK_RULES = [
  { file: "package.json", id: "node", confidence: "high" },
  { glob: "scripts/*.mjs", id: "node", confidence: "medium" },
  { file: "tsconfig.json", id: "typescript", confidence: "high" },
  { file: "next.config.mjs", id: "nextjs", confidence: "high" },
  { file: "next.config.js", id: "nextjs", confidence: "high" },
  { file: "next.config.ts", id: "nextjs", confidence: "high" },
  { file: "vite.config.mjs", id: "node", confidence: "medium" },
  { file: "vite.config.js", id: "node", confidence: "medium" },
  { file: "vite.config.ts", id: "typescript", confidence: "medium" },
  { file: "pubspec.yaml", id: "flutter", confidence: "high" },
  { file: "go.mod", id: "go", confidence: "high" },
  { file: "Cargo.toml", id: "rust", confidence: "high" },
  { file: "pyproject.toml", id: "python", confidence: "high" },
  { file: "requirements.txt", id: "python", confidence: "medium" },
  { file: "poetry.lock", id: "python", confidence: "high" },
  { file: "manage.py", id: "python", confidence: "medium" },
  { file: "Gemfile", id: "ruby", confidence: "high" },
  { file: "composer.json", id: "php", confidence: "high" },
  { file: "pom.xml", id: "java", confidence: "high" },
  { file: "Dockerfile", id: "infra", confidence: "medium" },
];

// ── Domain detection rules (directory/file patterns) ────────────────────

const DOMAIN_RULES = [
  {
    id: "orchestration",
    confidence: "high",
    globs: ["agents/*.md", "docs/ai/harness/**", "skills/**/SKILL.md"],
  },
  {
    id: "documentation",
    confidence: "high",
    globs: ["docs/**/*.md", "docs/decisions/**", "docs/adr/**", "ADR*.md"],
  },
  {
    id: "testing",
    confidence: "high",
    globs: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**"],
  },
  {
    id: "specification",
    confidence: "high",
    globs: ["docs/ai/specs/**"],
  },
  {
    id: "security",
    confidence: "medium",
    globs: ["**/*security*", "**/*security*/**/*", "**/*auth*", "**/*auth*/**/*"],
  },
  {
    id: "api-design",
    confidence: "medium",
    globs: ["**/routes/**", "**/api/**", "**/endpoints/**", "**/controllers/**"],
  },
  {
    id: "ui-ux",
    confidence: "medium",
    globs: ["**/components/**", "**/pages/**", "**/views/**", "**/ui/**"],
  },
  {
    id: "evolution",
    confidence: "high",
    globs: ["docs/ai/evolution/**"],
  },
  {
    id: "debugging",
    confidence: "medium",
    globs: ["**/*debug*", "**/*debug*/**/*", "**/diagnostics/**"],
  },
  {
    id: "release",
    confidence: "medium",
    globs: [".github/workflows/**", "**/releases/**", "**/changelog*"],
  },
];

// ── Surface detection rules ─────────────────────────────────────────────

const SURFACE_RULES = [
  {
    id: "harness",
    confidence: "high",
    globs: ["AGENTS.md", "docs/ai/harness/**", "scripts/check-harness*"],
  },
  {
    id: "skills-catalog",
    confidence: "high",
    globs: ["skills/**/SKILL.md", "scripts/update-skill-registry*"],
  },
  {
    id: "automation",
    confidence: "medium",
    globs: ["scripts/**"],
  },
  {
    id: "monorepo",
    confidence: "medium",
    globs: ["apps/**", "packages/**"],
  },
];

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Recursively walk a directory, respecting skip rules and depth limit.
 * Returns relative paths of all files found.
 */
function walkDir(root, relDir, maxDepth = 6, currentDepth = 0) {
  if (currentDepth > maxDepth) return [];

  const absDir = path.join(root, relDir);
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      files.push(...walkDir(root, childRel, maxDepth, currentDepth + 1));
    } else {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      files.push(rel);
    }
  }
  return files;
}

/**
 * Simple glob-to-regex converter for the limited patterns we use.
 * Supports: **, *, ?, and literal paths.
 */
function globToRegex(glob) {
  let re = "";
  let i = 0;

  while (i < glob.length) {
    if (glob[i] === "*" && glob[i + 1] === "*") {
      // ** matches any number of path segments
      if (glob[i + 2] === "/") {
        // **/ matches zero or more segments followed by /
        re += "(?:[^/]+/)*";
        i += 3;
      } else if (i + 2 >= glob.length) {
        // ** at end matches everything
        re += ".*";
        i += 2;
      } else {
        // ** between chars (rare) — match anything
        re += ".*";
        i += 2;
      }
    } else if (glob[i] === "*") {
      // * matches within a single segment
      re += "[^/]*";
      i += 1;
    } else if (glob[i] === "?") {
      re += "[^/]";
      i += 1;
    } else if (glob[i] === ".") {
      re += "\\.";
      i += 1;
    } else if ("+^${}()|[\\".includes(glob[i])) {
      re += "\\" + glob[i];
      i += 1;
    } else {
      re += glob[i];
      i += 1;
    }
  }

  return new RegExp("^" + re + "$");
}

/**
 * Check if any file in the repo matches any of the given glob patterns.
 * Returns matched file paths (relative to repo root).
 */
function matchGlobs(files, globs) {
  const matched = [];
  const regexes = globs.map((g) => ({ glob: g, re: globToRegex(g) }));

  for (const file of files) {
    for (const { glob, re } of regexes) {
      if (re.test(file)) {
        matched.push(file);
        break;
      }
    }
  }
  return matched;
}

// ── Detection functions ─────────────────────────────────────────────────

export function detectStacks(repoRoot) {
  const files = walkDir(repoRoot, "");
  const detected = [];
  const seen = new Map();

  for (const rule of STACK_RULES) {
    const matches = matchGlobs(files, [rule.file ?? rule.glob]);
    if (matches.length > 0) {
      const existing = seen.get(rule.id);
      if (!existing) {
        const entry = {
          id: rule.id,
          confidence: rule.confidence,
          evidence: matches,
        };
        detected.push(entry);
        seen.set(rule.id, entry);
      } else {
        // Merge evidence and keep highest confidence
        existing.evidence.push(...matches);
        existing.evidence = [...new Set(existing.evidence)];
        if (rule.confidence === "high" && existing.confidence !== "high") {
          existing.confidence = "high";
        }
      }
    }
  }

  return detected;
}

export function detectDomains(repoRoot) {
  const files = walkDir(repoRoot, "");
  const byDomain = new Map();

  for (const rule of DOMAIN_RULES) {
    const matches = matchGlobs(files, rule.globs);
    if (matches.length > 0) {
      const existing = byDomain.get(rule.id);
      if (!existing) {
        byDomain.set(rule.id, {
          id: rule.id,
          confidence: rule.confidence,
          evidence: matches,
        });
      } else {
        // Merge evidence and keep highest confidence
        existing.evidence.push(...matches);
        // Deduplicate evidence
        existing.evidence = [...new Set(existing.evidence)];
        // Upgrade confidence if needed
        if (rule.confidence === "high" && existing.confidence !== "high") {
          existing.confidence = "high";
        }
      }
    }
  }

  return [...byDomain.values()];
}

export function detectSurfaces(repoRoot) {
  const files = walkDir(repoRoot, "");
  const bySurface = new Map();

  for (const rule of SURFACE_RULES) {
    const matches = matchGlobs(files, rule.globs);
    if (matches.length > 0) {
      const existing = bySurface.get(rule.id);
      if (!existing) {
        bySurface.set(rule.id, {
          id: rule.id,
          confidence: rule.confidence,
          evidence: matches,
        });
      } else {
        existing.evidence.push(...matches);
        existing.evidence = [...new Set(existing.evidence)];
        if (rule.confidence === "high" && existing.confidence !== "high") {
          existing.confidence = "high";
        }
      }
    }
  }

  return [...bySurface.values()];
}

// ── Verification authority detection ────────────────────────────────────
//
// Two files can look like a verification setup: `.opencode/verification.json`
// and a Norma 0.30 runner under `scripts/harness/`. Neither is authority by
// existing: what governs a change is the copy at the base commit, and a policy
// or runner only in the working tree is the change trying to grade itself. The
// mode therefore comes from `verificationPlan`, which reads the base, and the
// files in the working tree are reported separately as what they are - presence.
//
// Norma is also a capability until the base policy opts in with
// `{"version":1,"runner":"norma"}`. A runner and a `VERSION` on disk authorize
// nothing on their own: they only make the mode `norma` when the base carries
// that marker, so a repository with a runner and no opt-in reports `manual` and
// this detector never claims authority the contract did not grant.

const DETECTION_SCHEMA = "oak.verification.detection/1";
const DETECTION_NOTE =
  "presence in the working tree is never authority: the mode is the base commit's, and Norma needs the committed opt-in {\"version\":1,\"runner\":\"norma\"} there";

function presenceOf(root, file) {
  try {
    const stat = fs.lstatSync(path.join(root, file));
    if (stat.isSymbolicLink() || !stat.isFile()) return "unsafe";
    return "present";
  } catch (error) {
    return error.code === "ENOENT" ? "absent" : "unsafe";
  }
}

function realDirectoryOrNull(root) {
  try {
    return fs.realpathSync(root);
  } catch {
    return null;
  }
}

// Where the base commit lives. Git is plumbing here, not project code: no
// script of the analysed repository is ever executed.
function worktreeRootOf(root) {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    return top ? realDirectoryOrNull(top) : null;
  } catch {
    return null;
  }
}

function verificationSignals(absRoot) {
  const runner = presenceOf(absRoot, NORMA_RUNNER_PATH);
  const version = presenceOf(absRoot, NORMA_VERSION_PATH);
  const norma =
    runner === "present" && version === "present"
      ? "present"
      : runner === "absent" && version === "absent"
        ? "absent"
        : "incomplete";
  return {
    policy: { path: POLICY_PATH, at_head: presenceOf(absRoot, POLICY_PATH), is_authority: false },
    norma: {
      runner_path: NORMA_RUNNER_PATH,
      version_path: NORMA_VERSION_PATH,
      evidence_dir: `${EVIDENCE_DIR}/<slug>.verification.json`,
      at_head: norma,
      is_authority: false,
    },
  };
}

function unknownDetection(signals, reason) {
  return {
    schema: DETECTION_SCHEMA,
    state: "unknown",
    mode: null,
    profile: null,
    authority: "unverified",
    trusted: false,
    reason,
    signals,
    note: DETECTION_NOTE,
  };
}

/**
 * Which verification mode governs a change in this repository, and whether the
 * authority behind it is the base commit or nothing at all.
 *
 * Never throws and never runs a command from the project: when the base cannot
 * be read, the answer is `state: "unknown"` with a reason, never a guess.
 */
export function detectVerification(repoRoot) {
  const absRoot = path.resolve(repoRoot);
  const worktreeRoot = worktreeRootOf(absRoot);
  if (worktreeRoot && worktreeRoot !== realDirectoryOrNull(absRoot)) {
    return unknownDetection(verificationSignals(absRoot), "not_a_worktree_root");
  }

  let plan;
  try {
    plan = verificationPlan({ root: absRoot });
  } catch (error) {
    return unknownDetection(
      verificationSignals(absRoot),
      error instanceof VerificationError ? error.code : "detection_failed",
    );
  }

  const signals = verificationSignals(absRoot);
  const limitations = plan.limitations ?? [];
  const presenceWithoutAuthority =
    plan.mode === "manual" &&
    limitations.some((limitation) =>
      ["policy_untrusted", "policy_head_unsafe", "policy_head_invalid", "runner_unsupported_platform", "no_base"].includes(limitation),
    );
  const presenceAtHead =
    signals.policy.at_head !== "absent" || signals.norma.at_head !== "absent";
  let authority;
  let reason = null;
  if (plan.mode !== "manual") {
    authority = plan.base ? "base" : "unverified";
    if (authority !== "base") reason = "base_unreadable";
  } else if (presenceWithoutAuthority) {
    authority = "unverified";
    reason = "presence_without_base_authority";
  } else if (presenceAtHead) {
    // A runner without the committed opt-in lands here: presence, never
    // authority. The mode is `manual` because nothing was authorized.
    authority = "unverified";
    reason = "presence_at_head_only";
  } else {
    authority = "none";
  }

  return {
    schema: DETECTION_SCHEMA,
    state: "detected",
    mode: plan.mode,
    profile: plan.profile,
    blocked: plan.blocked,
    block_reason: plan.block_reason,
    full_reason: plan.full_reason,
    base: plan.base,
    base_ref: plan.base_ref,
    use_cases: plan.use_cases,
    required_count: plan.required.length,
    limitations,
    authority,
    // Trust is about provenance and usability together: a blocked plan has the
    // base behind it but nothing it can run, so it is never reported as trusted.
    trusted: authority === "base" && !plan.blocked,
    reason,
    signals: {
      ...signals,
      policy: { ...signals.policy, is_authority: plan.mode === "policy" },
      norma: { ...signals.norma, is_authority: plan.mode === "norma" },
    },
    note: DETECTION_NOTE,
  };
}

export function generateSnapshot(repoRoot) {
  const absRoot = path.resolve(repoRoot);

  const stacks = detectStacks(absRoot);
  const domains = detectDomains(absRoot);
  const surfaces = detectSurfaces(absRoot);
  const verification = detectVerification(absRoot);

  // Determine unknowns: if all arrays are empty, note it
  const unknowns = [];
  if (stacks.length === 0) unknowns.push("no_stacks_detected");
  if (domains.length === 0) unknowns.push("no_domains_detected");
  if (surfaces.length === 0) unknowns.push("no_surfaces_detected");
  if (verification.state !== "detected") unknowns.push("no_verification_mode_detected");

  return {
    schema_version: 1,
    repo_root: absRoot,
    stacks_detected: stacks,
    domains_detected: domains,
    surfaces_detected: surfaces,
    verification,
    unknowns,
    generated_by: "lead prefilter",
    generated_at: new Date().toISOString(),
  };
}

// ── CLI ─────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = argv.slice(2);
  let dir = process.cwd();
  let output = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dir" && args[i + 1]) {
      dir = path.resolve(args[++i]);
    } else if (args[i] === "--output" && args[i + 1]) {
      output = args[++i];
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(
        "Usage: node project-capability-snapshot.mjs [--dir /path] [--output path]\n\n" +
          "Options:\n" +
          "  --dir <path>     Repository root to analyze (default: cwd)\n" +
          "  --output <path>  Write JSON to file instead of stdout\n" +
          "  -h, --help       Show this help",
      );
      process.exit(0);
    }
  }

  return { dir, output };
}

function main() {
  const { dir, output } = parseArgs(process.argv);

  if (!fs.existsSync(dir)) {
    console.error(`Error: directory does not exist: ${dir}`);
    process.exit(1);
  }

  const snapshot = generateSnapshot(dir);
  const json = JSON.stringify(snapshot, null, 2);

  if (output) {
    const outDir = path.dirname(output);
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    fs.writeFileSync(output, json + "\n");
  } else {
    console.log(json);
  }
}

// Run CLI when invoked directly (not imported as module)
const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main();
}
