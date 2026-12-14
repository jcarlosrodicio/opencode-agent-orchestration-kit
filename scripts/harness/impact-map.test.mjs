// The selector is configuration, and configuration that is wrong only at the
// moment somebody runs `verify --changed` is worthless. This test asks the real
// scripts/harness/verify, in a throwaway repository, what a handful of fixture
// changes select, and it holds impact.map and harness_group_files to the suite
// they claim to cover.
//
// It is inside scripts/harness/ on purpose: scripts/harness/** is a verification
// mechanism, so any change to the map, the config or this test runs the full
// suite, and `harness_test_all` names this file.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HARNESS = path.join(ROOT, "scripts/harness");
const MAP_FILE = path.join(ROOT, "impact.map");
const CONFIG_FILE = path.join(HARNESS, "config.sh");

const GROUPS = [
  "docs",
  "harness",
  "open-design",
  "cli",
  "runtime",
  "delivery",
  "install",
  "security",
  "cross",
];
const COMMANDS = ["typecheck", "typecheck-v2"];

function sh(cwd, args, env = {}) {
  return execFileSync("sh", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "OAK impact test",
      GIT_AUTHOR_EMAIL: "impact@example.test",
      GIT_COMMITTER_NAME: "OAK impact test",
      GIT_COMMITTER_EMAIL: "impact@example.test",
    },
  });
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oak-impact-map-"));
  fs.mkdirSync(path.join(dir, "scripts/harness"), { recursive: true });
  for (const name of ["verify", "config.sh"]) {
    fs.copyFileSync(path.join(HARNESS, name), path.join(dir, "scripts/harness", name));
  }
  fs.copyFileSync(MAP_FILE, path.join(dir, "impact.map"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.name", "OAK impact test"]);
  git(dir, ["config", "user.email", "impact@example.test"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  git(dir, ["switch", "-q", "-c", "feature"]);
  return dir;
}

function touch(dir, relative) {
  const full = path.join(dir, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, "");
}

function explain(dir) {
  const out = sh(dir, ["scripts/harness/verify", "--explain"]);
  const lines = out
    .split("\n")
    .filter((line) => line.startsWith("harness: selection: "));
  assert.ok(lines.length > 0, `no selection in --explain output:\n${out}`);
  return lines.at(-1).slice("harness: selection: ".length).trim();
}

function selected(selection) {
  if (selection.startsWith("FULL")) return null;
  return new Set(selection.split(/\s+/).filter(Boolean));
}

test("a documentation change is docs-only", () => {
  const dir = fixture();
  try {
    touch(dir, "README.md");
    assert.match(explain(dir), /^docs-only/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("one use case selects only its group", () => {
  const dir = fixture();
  try {
    touch(dir, "opencode/agents/lead.md");
    assert.deepEqual([...selected(explain(dir))], ["harness"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("independent paths take the union of their groups", () => {
  const dir = fixture();
  try {
    touch(dir, "opencode/agents/lead.md");
    touch(dir, "opencode/runtime/v2/mission-events.mjs");
    const got = selected(explain(dir));
    assert.ok(got.has("harness"), "agent change lost");
    assert.ok(got.has("runtime"), "runtime change lost");
    assert.ok(got.has("typecheck-v2"), "v2 typecheck lost");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the mapped domains stay mapped", () => {
  const cases = [
    ["docker/open-design/entrypoint.mjs", ["open-design", "security"]],
    ["scripts/oak.mjs", ["cli"]],
    ["scripts/check-public-boundary.mjs", ["security"]],
    ["install.sh", ["install"]],
    ["compatibility.json", ["cross"]],
    ["docs/use-cases/direct-label-change/expected/test/settings-label.test.mjs", ["docs"]],
    ["docs/ai/harness/agents.md", ["harness"]],
    ["opencode/runtime/v1/shell-export-guard.ts", ["runtime", "typecheck", "security"]],
  ];
  const dir = fixture();
  try {
    for (const [relative, expected] of cases) {
      touch(dir, relative);
      const got = selected(explain(dir));
      fs.unlinkSync(path.join(dir, relative));
      for (const group of expected) {
        assert.ok(got.has(group), `${group} missing from ${[...got]}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unclassified path and a manifest both run the full suite", () => {
  const dir = fixture();
  try {
    touch(dir, "scripts/brand-new-tool.mjs");
    assert.match(explain(dir), /^FULL unmapped:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const manifestDir = fixture();
  try {
    touch(manifestDir, "package.json");
    assert.match(explain(manifestDir), /^FULL /);
  } finally {
    fs.rmSync(manifestDir, { recursive: true, force: true });
  }
});

test("a harness change is a mandatory full trigger", () => {
  const dir = fixture();
  try {
    touch(dir, "scripts/harness/selector-note");
    assert.match(explain(dir), /^FULL /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a change to the selector itself runs the full suite", () => {
  const dir = fixture();
  try {
    touch(dir, "impact.map");
    assert.match(explain(dir), /^FULL /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an existing test file can still be named directly", () => {
  const dir = fixture();
  try {
    touch(dir, "scripts/oak.test.mjs");
    assert.deepEqual([...selected(explain(dir))], ["cli"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function mapRules() {
  return fs
    .readFileSync(MAP_FILE, "utf8")
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
}

test("every map use case is a known target and every target is defined", () => {
  const rules = mapRules();
  const useCases = new Map();
  const known = new Set([...GROUPS, ...COMMANDS]);
  for (const fields of rules) {
    if (fields[0] !== "uc") continue;
    assert.ok(!useCases.has(fields[1]), `uc ${fields[1]} defined twice`);
    assert.ok(fields.length > 2, `uc ${fields[1]} has no target`);
    useCases.set(fields[1], fields.slice(2));
  }
  for (const [name, targets] of useCases) {
    for (const target of targets) {
      assert.ok(known.has(target), `uc ${name} names unknown target ${target}`);
    }
  }
  for (const fields of rules) {
    if (fields[0] !== "path") continue;
    const targets = fields.slice(2);
    if (targets[0] === "FULL" || targets[0] === "NONE") continue;
    for (const target of targets) {
      assert.ok(useCases.has(target), `path ${fields[1]} names undefined uc ${target}`);
    }
  }
});

function groupFiles() {
  const script = `. "$1"; shift; for group in "$@"; do harness_group_files "$group" || exit 1; done`;
  const out = sh(ROOT, ["-c", script, "sh", CONFIG_FILE, ...GROUPS]);
  return out.split("\n").filter(Boolean);
}

test("groups cover the npm suites once; contract-check runs docs fixtures", () => {
  const files = groupFiles();
  const unique = new Set(files);
  assert.equal(files.length, unique.size, "a suite appears in two groups");

  const tracked = execFileSync("git", ["ls-files", "scripts/*.test.mjs", "opencode/*.test.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .filter((file) => file !== "scripts/harness/impact-map.test.mjs")
    .sort();
  assert.deepEqual([...unique].sort(), tracked);
});

// Mirror of the documented glob syntax (verify's glob_re): `**` any depth, `*`
// and `?` within a directory. Kept here so a map rule that only looks right is
// still checked against the tracked tree.
function globRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === "*" && glob.slice(i + 1, i + 3) === "*/") {
      out += "(.*/)?";
      i += 2;
    } else if (char === "*" && glob[i + 1] === "*") {
      out += ".*";
      i += 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (".+(){}|$".includes(char)) {
      out += `[${char}]`;
    } else {
      out += char;
    }
  }
  return new RegExp(`^${out}$`);
}

function configList(name) {
  const match = fs
    .readFileSync(CONFIG_FILE, "utf8")
    .match(new RegExp(`^${name}="(.*)"$`, "m"));
  return match ? match[1].split(/\s+/).filter(Boolean) : [];
}

test("every tracked code path is classified by a rule or is a full trigger", () => {
  const codePaths = configList("HARNESS_CODE_PATHS");
  const fullPatterns = configList("HARNESS_FULL_PATHS").map(globRegExp);
  const mechanism = [/^scripts\/harness\//, /^\.githooks\//];
  const rules = mapRules()
    .filter((fields) => fields[0] === "path")
    .map((fields) => ({ glob: globRegExp(fields[1]), full: fields[2] === "FULL" }));

  const isCode = (file) =>
    codePaths.some((entry) => file === entry || file.startsWith(`${entry}/`));
  const isFull = (file) => fullPatterns.some((pattern) => pattern.test(file));
  const isMechanism = (file) => mechanism.some((pattern) => pattern.test(file));

  const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((file) => isCode(file) && !isFull(file) && !isMechanism(file));

  const unmapped = tracked.filter(
    (file) => !rules.some((rule) => rule.glob.test(file)),
  );
  assert.deepEqual(unmapped, [], `unmapped tracked paths: ${unmapped.join(", ")}`);
});
