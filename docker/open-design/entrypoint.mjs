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

// The LAN profile is opt-in: it is active only when a non-empty token is
// supplied, and the gateway refuses to start without one.
export function lanMode(env) {
  return typeof env?.OD_LAN_TOKEN === "string" && env.OD_LAN_TOKEN.trim() !== "";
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
    try {
      // The daemon listens on loopback inside the container; only the
      // authenticated gateway is published to the host.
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

  const daemon = spawn(process.execPath, daemonArguments(port), { stdio: "inherit" });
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
