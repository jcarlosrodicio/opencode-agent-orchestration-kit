#!/usr/bin/env node

// Static contract for the Docker Open Design surface.
//
// The checked-out compose file must keep the default service on loopback,
// make LAN exposure an explicit profile that requires a token and never mounts
// the container's OpenCode auth, and keep private network literals out of the
// public documentation and examples.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const COMPOSE = "docker/open-design/docker-compose.yml";
const ENV_EXAMPLE = "docker/open-design/.env.example";
const GATEWAY = "docker/open-design/auth-gateway.mjs";
const ENTRYPOINT = "docker/open-design/entrypoint.mjs";
const SURFACES = [
  "README.md",
  "docs",
  "opencode/skills",
  COMPOSE,
  ENV_EXAMPLE,
  "docker/open-design/Dockerfile",
];

const LOOPBACK_PORT = /^127\.0\.0\.1:(?:\$\{OD_PORT:-\d+\}|\d+):\d+$/;
const LAN_PORT = /:7457$/;
// RFC1918 literals are fine inside tests and the URL policy module, which
// exists precisely to reject them. Every public surface must stay generic.
const RFC1918 = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?![\d.])/;

function fail(message) {
  throw new Error(message);
}

function readText(root, relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

export function parseComposeServices(text) {
  const services = {};
  let insideServices = false;
  let current = null;

  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const indent = /^\s*/.exec(line)[0].length;
    if (indent === 0) {
      insideServices = /^services:\s*$/.test(line);
      current = null;
      continue;
    }
    if (!insideServices) continue;
    if (indent === 2) {
      const name = /^\s*([A-Za-z0-9_.-]+):\s*(?:#.*)?$/.exec(line);
      current = name ? name[1] : null;
      if (current) services[current] = { lines: [], blocks: {} };
      continue;
    }
    if (!current) continue;
    services[current].lines.push(line);
    if (indent === 4) {
      const key = /^\s*([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      services[current].activeBlock = key ? key[1] : null;
      if (key) services[current].blocks[key[1]] = key[2].trim() ? [key[2].trim()] : [];
      continue;
    }
    const block = services[current].activeBlock;
    if (block) services[current].blocks[block].push(line.trim());
  }

  return services;
}

function blockEntries(service, block) {
  return (service.blocks[block] ?? []).map((entry) => entry.replace(/^-\s*/, "").replace(/^["']|["']$/g, ""));
}

function walkFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function scanPrivateLiterals(root) {
  const findings = [];
  for (const relative of SURFACES) {
    const full = path.join(root, relative);
    if (!fs.existsSync(full)) continue;
    const files = fs.statSync(full).isDirectory()
      ? walkFiles(full).filter((file) => /\.(?:md|ya?ml|example|mjs|json)$/.test(file))
      : [full];
    for (const file of files) {
      const match = RFC1918.exec(fs.readFileSync(file, "utf8"));
      if (match) {
        findings.push({ path: path.relative(root, file), literal: match[0] });
      }
    }
  }
  return findings;
}

export function validateOpenDesignCompose(root = ROOT) {
  const compose = readText(root, COMPOSE);
  const services = parseComposeServices(compose);
  const local = services["open-design"];
  if (!local) fail(`${COMPOSE}: missing the default open-design service`);
  if (blockEntries(local, "profiles").length > 0) {
    fail(`${COMPOSE}: the default service must not require a profile`);
  }

  const localPorts = blockEntries(local, "ports");
  if (localPorts.length === 0) fail(`${COMPOSE}: the default service must publish a port`);
  for (const port of localPorts) {
    if (port === "7456:7456") {
      fail(`${COMPOSE}: the default service must not publish 7456 on every interface`);
    }
    if (/^0\.0\.0\.0:/.test(port) || !LOOPBACK_PORT.test(port)) {
      fail(`${COMPOSE}: the default service must publish only on 127.0.0.1 (found "${port}")`);
    }
  }

  // OD_HOST and OD_PUBLIC_HOST are not read by the pinned upstream daemon.
  // Keeping them would advertise a bind boundary this adapter does not
  // enforce, so the compose file must not set them in any form.
  for (const [serviceName, service] of Object.entries(services)) {
    for (const entry of blockEntries(service, "environment")) {
      if (/^OD_HOST(?::|=)/.test(entry) || /^OD_PUBLIC_HOST(?::|=)/.test(entry)) {
        fail(`${COMPOSE}: ${serviceName} must not set the inert OD_HOST or OD_PUBLIC_HOST`);
      }
    }
  }

  const envExample = readText(root, ENV_EXAMPLE);
  if (/^OD_HOST=/m.test(envExample) || /^OD_PUBLIC_HOST=/m.test(envExample)) {
    fail(`${ENV_EXAMPLE}: must not document the inert OD_HOST or OD_PUBLIC_HOST`);
  }

  const lan = services["open-design-lan"];
  if (!lan) fail(`${COMPOSE}: missing the opt-in open-design-lan profile service`);
  if (!blockEntries(lan, "profiles").some((entry) => /\blan\b/.test(entry))) {
    fail(`${COMPOSE}: the LAN service must be gated by profiles: ["lan"]`);
  }

  const lanEnvironment = blockEntries(lan, "environment");
  if (!lanEnvironment.some((entry) => /^OD_LAN_TOKEN(?::|=)/.test(entry))) {
    fail(`${COMPOSE}: the LAN service must pass OD_LAN_TOKEN to the authentication gateway`);
  }
  if (!lanEnvironment.some((entry) => /^OD_LAN_MODE(?::|=)\s*["']?1["']?$/.test(entry))) {
    fail(`${COMPOSE}: the LAN service must set OD_LAN_MODE=1 to fail closed without a token`);
  }

  const lanVolumes = blockEntries(lan, "volumes");
  if (lanVolumes.some((volume) => volume.includes("opencode-auth"))) {
    fail(`${COMPOSE}: the LAN service must not mount opencode-auth`);
  }

  const lanPorts = blockEntries(lan, "ports");
  if (lanPorts.length === 0 || !lanPorts.every((port) => LAN_PORT.test(port))) {
    fail(`${COMPOSE}: the LAN service must publish the authentication gateway port 7457`);
  }

  const gateway = readText(root, GATEWAY);
  if (!gateway.includes("timingSafeEqual") || !gateway.includes("401")) {
    fail(`${GATEWAY}: the gateway must compare the token in constant time and answer 401`);
  }
  if (!/OD_LAN_TOKEN is required/.test(gateway)) {
    fail(`${GATEWAY}: the gateway must refuse to start without OD_LAN_TOKEN`);
  }

  const entrypoint = readText(root, ENTRYPOINT);
  if (!entrypoint.includes("./auth-gateway.mjs") || !entrypoint.includes("startAuthGateway")) {
    fail(`${ENTRYPOINT}: the entrypoint must start the authentication gateway in LAN mode`);
  }
  if (!entrypoint.includes("daemonEnvironment(process.env)")) {
    fail(`${ENTRYPOINT}: the daemon must not inherit the LAN token`);
  }

  const dockerfile = readText(root, "docker/open-design/Dockerfile");
  if (dockerfile.includes("0.0.0.0")) {
    fail("docker/open-design/Dockerfile: must not bind or rewrite to 0.0.0.0");
  }
  if (/OD_HOST|OD_PUBLIC_HOST/.test(dockerfile)) {
    fail("docker/open-design/Dockerfile: must not set the inert OD_HOST or OD_PUBLIC_HOST");
  }

  const findings = scanPrivateLiterals(root);
  if (findings.length > 0) {
    fail(`${findings[0].path}: public surface contains the private address literal ${findings[0].literal}`);
  }

  return { services: Object.keys(services), surfaces: SURFACES.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    validateOpenDesignCompose();
    process.stdout.write("Open Design compose check passed.\n");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "open design compose check failed"}\n`);
    process.exitCode = 1;
  }
}
