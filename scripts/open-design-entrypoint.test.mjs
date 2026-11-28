import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { daemonArguments, daemonEnvironment, lanMode, parsePort } from "../docker/open-design/entrypoint.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENTRYPOINT = path.join(ROOT, "docker/open-design/entrypoint.mjs");
const DOCKERFILE = path.join(ROOT, "docker/open-design/Dockerfile");

test("[OD001] parsePort accepts decimal ports in the valid range", () => {
  for (const [raw, expected] of [["1", 1], ["7456", 7456], ["65535", 65535], ["07456", 7456]]) {
    assert.equal(parsePort(raw), expected, raw);
  }
});

for (const raw of ["", "0", "65536", "7456 ", " 7456", "+7456", "7456; touch marker", "7456\n--help"]) {
  test(`[OD002] parsePort rejects unsafe value ${JSON.stringify(raw)}`, () => {
    assert.throws(() => parsePort(raw), /OD_PORT.*1 and 65535/);
  });
}

test("[OD003] daemon arguments keep the port as one argument", () => {
  assert.deepEqual(daemonArguments(parsePort("7456")), [
    "apps/daemon/dist/cli.js",
    "--port",
    "7456",
    "--no-open",
  ]);
});

test("[OD004] a shell metacharacter fails before any daemon can start", () => {
  const marker = path.join(os.tmpdir(), `open-design-entrypoint-${process.pid}-marker`);
  const result = spawnSync(process.execPath, [ENTRYPOINT], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, OD_PORT: `7456; touch ${marker}` },
  });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /OD_PORT/);
  assert.equal(fs.existsSync(marker), false);
});

test("[OD005] Docker uses an exec-form Node entrypoint without shell interpolation", () => {
  const dockerfile = fs.readFileSync(DOCKERFILE, "utf8");
  assert.match(dockerfile, /COPY entrypoint\.mjs \/usr\/local\/bin\/open-design-entrypoint\.mjs/);
  assert.match(dockerfile, /COPY auth-gateway\.mjs \/usr\/local\/bin\/auth-gateway\.mjs/);
  assert.match(dockerfile, /ENTRYPOINT \["node", "\/usr\/local\/bin\/open-design-entrypoint\.mjs"\]/);
  assert.doesNotMatch(dockerfile, /sh\s+-lc|\$\{OD_PORT/);
});

test("[OD006] the LAN gateway mode is opt-in through OD_LAN_MODE or a token", () => {
  assert.equal(lanMode({}), false);
  assert.equal(lanMode({ OD_LAN_TOKEN: "" }), false);
  assert.equal(lanMode({ OD_LAN_TOKEN: "   " }), false);
  assert.equal(lanMode({ OD_LAN_TOKEN: "secret" }), true);
  assert.equal(lanMode({ OD_LAN_MODE: "0" }), false);
  assert.equal(lanMode({ OD_LAN_MODE: "1" }), true);
});

test("[OD007] the image does not publish inert host overrides", () => {
  const dockerfile = fs.readFileSync(DOCKERFILE, "utf8");
  assert.doesNotMatch(dockerfile, /0\.0\.0\.0/);
  assert.doesNotMatch(dockerfile, /OD_HOST|OD_PUBLIC_HOST/);
  assert.match(dockerfile, /ENV OD_PORT=7456/);
});

test("[OD008] the daemon does not inherit the LAN token", () => {
  const environment = daemonEnvironment({ PATH: "/bin", OD_LAN_TOKEN: "secret" });
  assert.deepEqual(environment, { PATH: "/bin" });
  assert.equal("OD_LAN_TOKEN" in environment, false);
});

test("[OD009] LAN mode without a token fails closed before the daemon starts", () => {
  const env = { ...process.env, OD_PORT: "7456", OD_LAN_MODE: "1", OD_LAN_TOKEN: "" };
  const result = spawnSync(process.execPath, [ENTRYPOINT], {
    cwd: ROOT,
    encoding: "utf8",
    env,
  });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /OD_LAN_TOKEN is required for the LAN profile/);
});
