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
const DOCKERIGNORE = "docker/open-design/.dockerignore";
const GATEWAY = "docker/open-design/auth-gateway.mjs";
const ENTRYPOINT = "docker/open-design/entrypoint.mjs";
const BUILD_CONTEXT_FILES = ["Dockerfile", "entrypoint.mjs", "auth-gateway.mjs"];
const SURFACES = [
  "README.md",
  "docs",
  "opencode/skills",
  COMPOSE,
  ENV_EXAMPLE,
  "docker/open-design/Dockerfile",
];

const LOOPBACK_PORT = /^127\.0\.0\.1:(?:\$\{OD_PORT:-\d+\}|\d+):\d+$/;
// The LAN gateway must stay on host loopback unless the operator opts into a
// different bind address on purpose. An implicit 0.0.0.0 publishes plain HTTP
// on every host interface.
const LAN_PORT = /^(?:\$\{OD_LAN_BIND:-127\.0\.0\.1\}|127\.0\.0\.1):(?:\$\{OD_LAN_PORT:-\d+\}|\d+):7457$/;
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

export function parseTopLevelNetworks(text) {
  const networks = [];
  let insideNetworks = false;

  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const indent = /^\s*/.exec(line)[0].length;
    if (indent === 0) {
      insideNetworks = /^networks:\s*$/.test(line);
      continue;
    }
    if (!insideNetworks || indent !== 2) continue;
    const name = /^\s*([A-Za-z0-9_.-]+):\s*(?:#.*)?$/.exec(line);
    if (name) networks.push(name[1]);
  }

  return networks;
}

function serviceNetworks(service) {
  return blockEntries(service, "networks")
    .map((entry) => {
      const key = /^([A-Za-z0-9_.-]+)\s*:/.exec(entry);
      return (key ? key[1] : entry).trim();
    })
    .filter(Boolean);
}

export function parseDockerignore(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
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

function validateBuildContext(root) {
  const patterns = parseDockerignore(readText(root, DOCKERIGNORE));
  if (patterns.length === 0 || patterns[0] !== "*") {
    fail(`${DOCKERIGNORE}: must start with a blanket "*" exclusion`);
  }
  const extraRules = patterns.filter((pattern) => pattern !== "*" && !pattern.startsWith("!"));
  if (extraRules.length > 0) {
    fail(`${DOCKERIGNORE}: must stay default-deny, so it must not add the exclusion "${extraRules[0]}"`);
  }
  const exceptions = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  for (const name of BUILD_CONTEXT_FILES) {
    if (!exceptions.includes(name)) {
      fail(`${DOCKERIGNORE}: must allow the required build file "${name}"`);
    }
  }
  for (const name of exceptions) {
    if (!BUILD_CONTEXT_FILES.includes(name)) {
      fail(`${DOCKERIGNORE}: unexpected build-context exception "${name}"`);
    }
  }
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
  const activeLanBind = /^OD_LAN_BIND=(.*)$/m.exec(envExample);
  if (activeLanBind && activeLanBind[1].trim() !== "127.0.0.1") {
    fail(`${ENV_EXAMPLE}: OD_LAN_BIND must default to 127.0.0.1, never every interface`);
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
  if (lanPorts.length === 0) {
    fail(`${COMPOSE}: the LAN service must publish the authentication gateway port 7457`);
  }
  for (const port of lanPorts) {
    if (/^(?:0\.0\.0\.0|\$\{OD_LAN_BIND:-0\.0\.0\.0\}):/.test(port)) {
      fail(`${COMPOSE}: the LAN bind must default to 127.0.0.1, not every interface (found "${port}")`);
    }
    if (!LAN_PORT.test(port)) {
      fail(`${COMPOSE}: the LAN service must publish only the authentication gateway port 7457 on 127.0.0.1 (found "${port}")`);
    }
  }

  // The two profiles must not be able to reach each other over a shared Docker
  // network, and a service without an explicit network would silently join the
  // implicit default one.
  const localNetworks = serviceNetworks(local);
  const lanNetworks = serviceNetworks(lan);
  if (localNetworks.length === 0) {
    fail(`${COMPOSE}: the default service must declare a dedicated network`);
  }
  if (lanNetworks.length === 0) {
    fail(`${COMPOSE}: the LAN service must declare a dedicated network`);
  }
  const sharedNetwork = localNetworks.find((name) => lanNetworks.includes(name));
  if (sharedNetwork) {
    fail(`${COMPOSE}: services must not share a network (found "${sharedNetwork}")`);
  }
  const allNetworks = [...localNetworks, ...lanNetworks];
  if (allNetworks.includes("default")) {
    fail(`${COMPOSE}: services must not use the implicit default network`);
  }
  for (const service of Object.values(services)) {
    if ("network_mode" in service.blocks) {
      fail(`${COMPOSE}: services must declare explicit networks, not network_mode`);
    }
  }
  const declaredNetworks = parseTopLevelNetworks(compose);
  for (const name of allNetworks) {
    if (!declaredNetworks.includes(name)) {
      fail(`${COMPOSE}: network "${name}" must be declared at the top level`);
    }
  }
  // internal: true would cut the services off from the model providers they
  // need, so it is not a valid way to isolate them.
  if (/^\s*internal:\s*true\s*$/m.test(compose)) {
    fail(`${COMPOSE}: services need provider egress, so networks must not use internal: true`);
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

  validateBuildContext(root);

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
