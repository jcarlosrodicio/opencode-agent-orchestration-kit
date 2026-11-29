import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The LAN token is a bearer credential. The documented steps must create
// `.env` with mode 0600, restrict a pre-existing file before appending, keep
// its content, and never print the secret.

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ACTIVE_GUIDES = ["docs/docker-open-design.md", "README.md"];
const TOKEN = "0123456789abcdef".repeat(4);
const TOKEN_STEP = [
  "umask 077",
  "touch .env && chmod 600 .env",
  "printf 'OD_LAN_TOKEN=%s\\n' \"$(openssl rand -hex 32)\" >> .env",
];

function fencedBlocks(relative) {
  const text = fs.readFileSync(path.join(ROOT, relative), "utf8");
  return [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]);
}

function tokenBlock(relative) {
  const block = fencedBlocks(relative).find((candidate) => candidate.includes("OD_LAN_TOKEN="));
  assert.ok(block, `${relative}: missing a bash block that adds OD_LAN_TOKEN`);
  return block;
}

function runTokenStep(prepare = () => {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "open-design-env-"));
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "openssl"), `#!/bin/sh\nprintf '%s\\n' '${TOKEN}'\n`, { mode: 0o755 });
  prepare(directory);
  const result = spawnSync("bash", ["-c", ["umask 022", ...TOKEN_STEP].join("\n")], {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  return { directory, result };
}

for (const relative of ACTIVE_GUIDES) {
  test(`${relative} hardens the LAN token step`, () => {
    const block = tokenBlock(relative);
    for (const line of TOKEN_STEP) {
      assert.ok(block.includes(line), `${relative}: missing "${line}"`);
    }
    assert.doesNotMatch(block, /(?:^|[^>])>\s*\.env\b/m, "must append, never truncate .env");
    assert.doesNotMatch(block, /cat\s+\.env|echo\s+["']?\$[({]?OD_LAN_TOKEN/m, "must not print the token");
  });

  test(`${relative} creates .env with mode 0600`, () => {
    const block = fencedBlocks(relative).find((candidate) => candidate.includes("cp .env.example .env"));
    assert.ok(block, `${relative}: missing the .env setup step`);
    assert.ok(block.includes("umask 077"), `${relative}: .env setup must lower the umask`);
  });
}

test("creates an empty .env with mode 0600", () => {
  const { directory, result } = runTokenStep();
  try {
    assert.equal(result.status, 0, result.stderr);
    const file = path.join(directory, ".env");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(file, "utf8"), `OD_LAN_TOKEN=${TOKEN}\n`);
    assert.equal(result.stdout, "", "the step must not print anything");
    assert.equal(result.stderr.includes(TOKEN), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("restricts a pre-existing .env without dropping its content", () => {
  const { directory, result } = runTokenStep((dir) => {
    const file = path.join(dir, ".env");
    fs.writeFileSync(file, "OD_PORT=7456\n", { mode: 0o644 });
    fs.chmodSync(file, 0o644);
  });
  try {
    assert.equal(result.status, 0, result.stderr);
    const file = path.join(directory, ".env");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(file, "utf8"), `OD_PORT=7456\nOD_LAN_TOKEN=${TOKEN}\n`);
    assert.equal(result.stdout, "", "the step must not print anything");
    assert.equal(result.stdout.includes(TOKEN), false);
    assert.equal(result.stderr.includes(TOKEN), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
