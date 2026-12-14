#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.dirname(path.dirname(SCRIPT_PATH));
const REQUIRED_FILES = [
  "package/package.json",
  "package/supply-chain.json",
  "package/install.sh",
  "package/scripts/manage-installation.mjs",
  "package/scripts/oak.mjs",
  "package/scripts/oc-switch.mjs",
  "package/scripts/package-smoke.sh",
  "package/scripts/package-smoke.mjs",
  "package/opencode/opencode.json",
  "package/opencode/package.json",
  "package/opencode/package-lock.json",
  "package/opencode/agents/lead.md",
  "package/opencode/docs/ai/harness/orchestration-contracts.json",
  "package/docs/installation.md",
  "package/docs/threat-model.md",
  "package/docs/use-cases/README.md",
  "package/docs/use-cases/direct-label-change/case.json",
  "package/docs/use-cases/feature-tag-normalizer/case.json",
  "package/LICENSE",
  "package/NOTICE.md",
];

function smokeError(message) {
  const error = new Error(message);
  error.code = "INVALID_PACKAGE";
  return error;
}

export function parseChecksumFile(text, basename) {
  if (typeof text !== "string" || typeof basename !== "string" || path.basename(basename) !== basename) {
    throw smokeError("checksum basename is invalid");
  }
  const match = text.match(/^([0-9a-f]{64})  ([^\s/\\]+)\n?$/);
  if (!match) throw smokeError("checksum file must contain one canonical SHA-256 line");
  if (match[2] !== basename) throw smokeError("checksum basename does not match the tarball basename");
  return match[1];
}

function archiveNames(text) {
  return text.split("\n").filter((line) => line !== "");
}

export function validateArchiveEntries(names, verboseLines) {
  if (!Array.isArray(names) || !Array.isArray(verboseLines) || names.length !== verboseLines.length) {
    throw smokeError("archive name and verbose listings disagree");
  }
  if (names.length === 0) throw smokeError("archive listing is empty");

  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const type = verboseLines[index]?.[0];
    if (typeof name !== "string" || name.includes("\\") || name.includes("\0")) {
      throw smokeError("archive contains an unsafe entry name");
    }
    const components = name.split("/");
    if (
      name.startsWith("/")
      || /^[A-Za-z]:/.test(name)
      || components.includes("..")
      || (name !== "package" && name !== "package/" && !name.startsWith("package/"))
    ) {
      throw smokeError("archive entry must stay below the single package/ root");
    }
    if (type !== "-" && type !== "d") {
      throw smokeError(`archive entry type is forbidden for ${name}`);
    }
    if (type === "d" && !name.endsWith("/")) {
      throw smokeError(`archive directory entry is malformed for ${name}`);
    }
  }
}

// The kit's own development harness (vendored from Norma) lives at the
// repository root and is never part of the published package or an
// installation. `docs/harness/` and `scripts/harness/` fall inside whitelisted
// `files` roots so package.json negates them; the root entries sit outside it
// already. This list keeps a future `files` change from quietly packing any of
// them again. `opencode/AGENTS.md` is the kit payload and stays; only the root
// AGENTS.md is development tooling.
const DEVELOPMENT_HARNESS_FILES = new Set(["AGENTS.md", "CLAUDE.md", "REVIEW.md"]);
const DEVELOPMENT_HARNESS_DIRECTORIES = [
  "docs/harness",
  "scripts/harness",
  ".agents",
  ".claude",
  ".githooks",
  ".harness",
  "openspec",
];

export function isDevelopmentHarnessPath(relative) {
  if (DEVELOPMENT_HARNESS_FILES.has(relative)) return true;
  return DEVELOPMENT_HARNESS_DIRECTORIES.some(
    (directory) => relative === directory || relative.startsWith(`${directory}/`),
  );
}

function forbiddenPackedName(name) {
  const relative = name.startsWith("package/") ? name.slice("package/".length) : name;
  if (isDevelopmentHarnessPath(relative)) return true;
  const components = relative.split("/").filter(Boolean);
  if (["dist", "release", "releases", "artifacts"].includes(components[0]?.toLowerCase())) return true;
  return components.some((component) => {
    const lower = component.toLowerCase();
    return lower === ".env"
      || (lower.startsWith(".env.") && lower !== ".env.example")
      || lower.includes("credential")
      || lower === ".npmrc"
      || lower === ".gitignore"
      || lower === ".npmignore"
      || lower.includes("npm-token")
      || lower === ".git"
      || lower === ".github"
      || lower === ".oak"
      || lower === "node_modules"
      || lower === ".cache"
      || lower === "cache"
      || lower === "caches"
      || lower === ".npm"
      || lower === "npm-cache"
      || lower === ".pnpm-store"
      || lower === "dist";
  });
}

export function validatePackedFileSet(names) {
  const files = new Set(names.filter((name) => !name.endsWith("/")));
  for (const required of REQUIRED_FILES) {
    if (!files.has(required)) throw smokeError(`packed file set is missing ${required.slice("package/".length)}`);
  }
  for (const name of names) {
    if (forbiddenPackedName(name)) throw smokeError(`packed file set contains forbidden state: ${name}`);
  }
}

// Every packed file must be one git tracks. npm packs whatever `files` matches
// on disk, git-ignored local state included - v1.0.44 shipped docker/open-design
// runtime databases that way - and a denylist of names cannot anticipate the
// next local file. The tracked set can.
export function validateTrackedFileSet(names, tracked) {
  for (const name of names) {
    if (name.endsWith("/")) continue;
    const relative = name.startsWith("package/") ? name.slice("package/".length) : name;
    if (!tracked.has(relative)) throw smokeError(`packed file is not tracked by git: ${relative}`);
  }
}

export function validatePackedOak({ packed, packedRoot, fsOps = fs }) {
  if (
    !packed?.bin
    || typeof packed.bin !== "object"
    || Array.isArray(packed.bin)
    || JSON.stringify(Object.keys(packed.bin).sort()) !== JSON.stringify(["oak", "oc-switch"])
    || packed.bin.oak !== "scripts/oak.mjs"
    || packed.bin["oc-switch"] !== "scripts/oc-switch.mjs"
  ) {
    throw smokeError("packed package bin must expose oak and oc-switch at their scripts entrypoints");
  }
  let stat;
  try {
    stat = fsOps.lstatSync(path.join(packedRoot, packed.bin.oak));
  } catch {
    throw smokeError("packed oak entrypoint is missing");
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw smokeError("packed oak entrypoint must be a regular non-symlink file");
  }
  if ((stat.mode & 0o111) === 0) {
    throw smokeError("packed oak entrypoint must be executable");
  }
  let switchStat;
  try {
    switchStat = fsOps.lstatSync(path.join(packedRoot, packed.bin["oc-switch"]));
  } catch {
    throw smokeError("packed oc-switch entrypoint is missing");
  }
  if (switchStat.isSymbolicLink() || !switchStat.isFile()) {
    throw smokeError("packed oc-switch entrypoint must be a regular non-symlink file");
  }
  if ((switchStat.mode & 0o111) === 0) {
    throw smokeError("packed oc-switch entrypoint must be executable");
  }
}

function inspectRegularFile(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw smokeError(`${path.basename(file)} must be an existing regular file`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw smokeError(`${path.basename(file)} must be a regular non-symlink file`);
  }
  return stat;
}

function captureRegularFile(source, destination) {
  let sourceFd;
  let destinationFd;
  try {
    const initialStat = fs.lstatSync(source);
    if (initialStat.isSymbolicLink() || !initialStat.isFile()) {
      throw smokeError(`${path.basename(source)} must be a regular non-symlink file`);
    }
    sourceFd = fs.openSync(
      source,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
    );
    const stat = fs.fstatSync(sourceFd);
    if (!stat.isFile() || stat.dev !== initialStat.dev || stat.ino !== initialStat.ino) {
      throw smokeError(`${path.basename(source)} changed before it could be captured safely`);
    }
    destinationFd = fs.openSync(
      destination,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600,
    );
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const bytesRead = fs.readSync(sourceFd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        written += fs.writeSync(destinationFd, buffer, written, bytesRead - written);
      }
    }
    return fs.fstatSync(destinationFd);
  } catch (error) {
    if (error.code === "INVALID_PACKAGE") throw error;
    throw smokeError(`${path.basename(source)} must be an existing regular non-symlink file`);
  } finally {
    if (destinationFd !== undefined) fs.closeSync(destinationFd);
    if (sourceFd !== undefined) fs.closeSync(sourceFd);
  }
}

function hashFile(file) {
  const contents = fs.readFileSync(file);
  return {
    sha256: crypto.createHash("sha256").update(contents).digest("hex"),
    sha1: crypto.createHash("sha1").update(contents).digest("hex"),
    sha512: crypto.createHash("sha512").update(contents).digest("hex"),
  };
}

function safeEnvironment(tempRoot, extra = {}) {
  const home = path.join(tempRoot, "home");
  const cache = path.join(tempRoot, "npm-cache");
  fs.mkdirSync(home);
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(home, ".npmrc"), "");
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    npm_config_cache: cache,
    npm_config_userconfig: path.join(home, ".npmrc"),
    CI: "true",
    LANG: process.env.LANG ?? "C",
    ...extra,
  };
}

function readGitCommit(repositoryRoot) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const commit = result.status === 0 ? result.stdout.trim() : "";
  if (!/^[0-9a-f]{40}$/.test(commit)) throw smokeError("release provenance requires a checked-out public commit");
  return commit;
}

function readProjectionSourceCommit(repositoryRoot) {
  let boundary;
  try {
    boundary = fs.readFileSync(path.join(repositoryRoot, "docs", "sync-boundary.md"), "utf8");
  } catch {
    throw smokeError("release provenance source commit marker is missing");
  }
  const match = boundary.match(/<!--\s*projection-source-commit:\s*([0-9a-f]{40})\s*-->/);
  if (!match) throw smokeError("release provenance source commit marker is invalid");
  return match[1];
}

function readReleaseProvenance(repositoryRoot) {
  const sourceCommit = process.env.OAK_RELEASE_SOURCE_COMMIT ?? readProjectionSourceCommit(repositoryRoot);
  const publicCommit = process.env.OAK_RELEASE_PUBLIC_COMMIT ?? readGitCommit(repositoryRoot);
  const checksResult = process.env.OAK_RELEASE_CHECKS_RESULT ?? "passed";
  if (!/^[0-9a-f]{40}$/.test(sourceCommit) || !/^[0-9a-f]{40}$/.test(publicCommit)) {
    throw smokeError("release provenance commit identities are invalid");
  }
  if (checksResult !== "passed") throw smokeError("release provenance checks result must be passed");
  return {
    OAK_RELEASE_SOURCE_COMMIT: sourceCommit,
    OAK_RELEASE_PUBLIC_COMMIT: publicCommit,
    OAK_RELEASE_CHECKS_RESULT: checksResult,
  };
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw smokeError(options.label ?? `${command} failed`);
  return { stdout: result.stdout, stderr: result.stderr };
}

function makeTempRoot() {
  const parent = (process.env.TMPDIR ?? os.tmpdir()).replace(/\/$/, "");
  const root = fs.mkdtempSync(path.join(parent, "oak-package-smoke."));
  return { parent, root };
}

function removeTempRoot(parent, root) {
  const relative = path.relative(parent, root);
  if (!relative.startsWith("oak-package-smoke.") || relative.includes(path.sep) || path.isAbsolute(relative)) {
    throw smokeError("refusing unsafe package smoke cleanup");
  }
  fs.rmSync(root, { recursive: true, force: true });
}

function readRootPackage(repositoryRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  } catch {
    throw smokeError("canonical package.json could not be read");
  }
}

export async function smokeTarball(options = {}) {
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT;
  const input = options.tarball;
  if (typeof input !== "string" || input === "") throw smokeError("tarball input is required");
  const basename = path.basename(input);
  const inspect = options.inspectRegularFile ?? inspectRegularFile;
  const capture = options.captureTarball ?? captureRegularFile;
  const hasher = options.hashFile ?? hashFile;
  const run = options.run ?? ((command, args, commandOptions = {}) => runCommand(command, args, commandOptions));

  const canonical = readRootPackage(repositoryRoot);
  const releaseProvenance = readReleaseProvenance(repositoryRoot);
  const expectedBasename = `${canonical.name}-${canonical.version}.tgz`;
  if (basename !== expectedBasename) throw smokeError(`tarball filename must be ${expectedBasename}`);

  const temporary = makeTempRoot();
  try {
    const capturedTarball = path.join(temporary.root, "captured.tgz");
    const stat = capture(input, capturedTarball);
    const hashes = hasher(capturedTarball);

    if (options.checksumFile !== undefined) {
      inspect(options.checksumFile);
      let checksumText;
      try {
        checksumText = fs.readFileSync(options.checksumFile, "utf8");
      } catch {
        throw smokeError("checksum file could not be read");
      }
      const expected = parseChecksumFile(checksumText, basename);
      if (expected !== hashes.sha256) throw smokeError("checksum mismatch; archive was not inspected or extracted");
    }

    const listing = run("tar", ["-tzf", capturedTarball], { label: "archive listing failed" });
    const verbose = run("tar", ["-tvzf", capturedTarball], { label: "archive verbose listing failed" });
    const names = archiveNames(listing.stdout);
    const verboseLines = archiveNames(verbose.stdout);
    validateArchiveEntries(names, verboseLines);
    validatePackedFileSet(names);
    const tracked = run("git", ["-C", repositoryRoot, "ls-files", "-z"], { label: "git ls-files failed" });
    validateTrackedFileSet(names, new Set(tracked.stdout.split("\0").filter(Boolean)));

    const extracted = path.join(temporary.root, "extracted");
    fs.mkdirSync(extracted);
    const environment = safeEnvironment(temporary.root, releaseProvenance);
    run("tar", ["-xzf", capturedTarball, "-C", extracted], { label: "archive extraction failed" });

    let packed;
    try {
      packed = JSON.parse(fs.readFileSync(path.join(extracted, "package/package.json"), "utf8"));
    } catch {
      throw smokeError("packed package.json could not be read");
    }
    if (packed.name !== canonical.name || packed.version !== canonical.version) {
      throw smokeError("packed package name and version must match the canonical package.json");
    }

    const packedRoot = path.join(extracted, "package");
    validatePackedOak({ packed, packedRoot });
    const opencodeRoot = path.join(packedRoot, "opencode");
    const { inventorySource } = await import(pathToFileURL(path.join(packedRoot, "scripts", "manage-installation.mjs")).href);
    const packedPayload = inventorySource(opencodeRoot).payloadSha256;
    environment.OAK_RELEASE_PAYLOAD_SHA256 = packedPayload;
    run("npm", ["ci", "--ignore-scripts"], {
      cwd: opencodeRoot,
      env: environment,
      label: "packed npm ci failed",
    });
    run(process.execPath, ["--input-type=module", "-e", "import('@opencode-ai/plugin')"], {
      cwd: opencodeRoot,
      env: environment,
      label: "packed SDK import failed",
    });
    run("bash", ["scripts/install-smoke.sh"], {
      cwd: packedRoot,
      env: environment,
      label: "packed installation smoke failed",
    });
    const version = run(process.execPath, ["scripts/oak.mjs", "--version"], {
      cwd: packedRoot,
      env: environment,
      label: "packed oak version failed",
    });
    if (version.stdout !== `${canonical.name} ${canonical.version}\n`) {
      throw smokeError("packed oak version output is invalid");
    }
    const help = run(process.execPath, ["scripts/oak.mjs", "--help"], {
      cwd: packedRoot,
      env: environment,
      label: "packed oak help failed",
    });
    if (!help.stdout.startsWith("Usage: oak <command>")) {
      throw smokeError("packed oak help output is invalid");
    }
    run(process.execPath, ["scripts/oak.mjs", "check", "--target", "opencode"], {
      cwd: packedRoot,
      env: environment,
      label: "packed oak check failed",
    });
    run(process.execPath, ["scripts/oak.mjs", "replay"], {
      cwd: packedRoot,
      env: environment,
      label: "packed oak replay failed",
    });
    return {
      basename,
      size: stat.size,
      sha256: hashes.sha256,
      sha1: hashes.sha1,
      sha512: hashes.sha512,
      release_provenance: {
        source_commit: releaseProvenance.OAK_RELEASE_SOURCE_COMMIT,
        public_commit: releaseProvenance.OAK_RELEASE_PUBLIC_COMMIT,
        kit_version: canonical.version,
        payload_sha256: packedPayload,
        checks_result: releaseProvenance.OAK_RELEASE_CHECKS_RESULT,
      },
    };
  } finally {
    removeTempRoot(temporary.parent, temporary.root);
  }
}

async function main(args) {
  if (!(args.length === 0 || args.length === 1 || (args.length === 3 && args[0] === "--checksum"))) {
    console.error("usage: package-smoke.sh [TARBALL | --checksum SHA256SUMS TARBALL]");
    process.exitCode = 2;
    return;
  }

  let temporary;
  try {
    let tarball;
    let checksumFile;
    if (args.length === 0) {
      temporary = makeTempRoot();
      const destination = path.join(temporary.root, "pack");
      fs.mkdirSync(destination);
      const environment = safeEnvironment(temporary.root);
      const result = runCommand("npm", ["pack", "--json", "--pack-destination", destination], {
        cwd: REPOSITORY_ROOT,
        env: environment,
        label: "npm pack failed",
      });
      let entries;
      try {
        entries = JSON.parse(result.stdout);
      } catch {
        throw smokeError("npm pack returned invalid JSON");
      }
      if (!Array.isArray(entries) || entries.length !== 1 || path.basename(entries[0]?.filename ?? "") !== entries[0]?.filename) {
        throw smokeError("npm pack must report exactly one public tarball basename");
      }
      tarball = path.join(destination, entries[0].filename);
    } else if (args.length === 1) {
      [tarball] = args;
    } else {
      [, checksumFile, tarball] = args;
    }
    const evidence = await smokeTarball({ repositoryRoot: REPOSITORY_ROOT, tarball, checksumFile });
    process.stdout.write(`${JSON.stringify(evidence)}\n`);
  } catch (error) {
    console.error(`package smoke failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (temporary) removeTempRoot(temporary.parent, temporary.root);
  }
}

if (path.resolve(process.argv[1] ?? "") === SCRIPT_PATH) {
  await main(process.argv.slice(2));
}
