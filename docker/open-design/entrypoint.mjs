#!/usr/bin/env node

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_GATEWAY_PORT, startAuthGateway } from "./auth-gateway.mjs";

const DEFAULT_PORT = "7456";
const DAEMON_ENTRYPOINT = "apps/daemon/dist/cli.js";

export function parsePort(rawPort) {
  if (typeof rawPort !== "string" || !/^[0-9]+$/.test(rawPort)) {
    throw new Error("OD_PORT must be a decimal TCP port between 1 and 65535");
  }

  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("OD_PORT must be a decimal TCP port between 1 and 65535");
  }

  return port;
}

export function daemonArguments(port) {
  return [DAEMON_ENTRYPOINT, "--port", String(port), "--no-open"];
}

// The LAN profile is opt-in through OD_LAN_MODE. A token by itself also
// enables it for backwards compatibility, and the gateway refuses to start
// without one.
export function lanMode(env) {
  if (String(env?.OD_LAN_MODE ?? "").trim() === "1") return true;
  return typeof env?.OD_LAN_TOKEN === "string" && env.OD_LAN_TOKEN.trim() !== "";
}

// The daemon never needs the LAN token: keeping it out of the child
// environment stops an inherited secret from reaching the upstream process.
export function daemonEnvironment(env = {}) {
  const { OD_LAN_TOKEN: _token, ...rest } = env;
  return rest;
}

function main() {
  let port;
  let gatewayPort;
  try {
    port = parsePort(process.env.OD_PORT ?? DEFAULT_PORT);
    gatewayPort = parsePort(process.env.OD_GATEWAY_PORT ?? String(DEFAULT_GATEWAY_PORT));
  } catch (error) {
    console.error(`Open Design startup failed: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  let gateway = null;
  if (lanMode(process.env)) {
    if (!process.env.OD_LAN_TOKEN || process.env.OD_LAN_TOKEN.trim() === "") {
      console.error("Open Design startup failed: OD_LAN_TOKEN is required for the LAN profile");
      process.exitCode = 1;
      return;
    }
    try {
      // The daemon listens on the container interfaces; the compose file only
      // publishes the authenticated gateway port, never the daemon port.
      gateway = startAuthGateway({
        token: process.env.OD_LAN_TOKEN,
        port: gatewayPort,
        upstreamPort: port,
      });
    } catch (error) {
      console.error(`Open Design startup failed: ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }

  const daemon = spawn(process.execPath, daemonArguments(port), {
    stdio: "inherit",
    env: daemonEnvironment(process.env),
  });
  const forwardSignal = (signal) => {
    daemon.kill(signal);
    gateway?.close();
  };
  const cleanup = () => {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  };
  const onSigint = () => forwardSignal("SIGINT");
  const onSigterm = () => forwardSignal("SIGTERM");

  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  daemon.once("error", (error) => {
    cleanup();
    gateway?.close();
    console.error(`Open Design daemon failed to start: ${error.message}`);
    process.exitCode = 1;
  });
  daemon.once("exit", (code, signal) => {
    cleanup();
    gateway?.close();
    process.exitCode = signal ? 1 : (code ?? 1);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
