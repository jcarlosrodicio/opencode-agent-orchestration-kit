#!/usr/bin/env node

// Authentication gateway for the opt-in `lan` Docker profile.
//
// The Open Design daemon binds the container interfaces, so the Docker host
// and any container joined to this Docker network can reach it directly. This
// process is the only listener the compose file publishes, and it refuses
// every request that does not carry the configured bearer token. The token
// protects against untrusted LAN clients, not against the host. No
// dependencies beyond Node's standard library.

import { createServer, request as httpRequest } from "node:http";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_GATEWAY_PORT = 7457;
export const DEFAULT_UPSTREAM_HOST = "127.0.0.1";

export function extractBearerToken(headerValue) {
  if (typeof headerValue !== "string") return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : null;
}

export function tokenMatches(presented, expected) {
  if (typeof presented !== "string" || presented === "") return false;
  if (typeof expected !== "string" || expected === "") return false;
  const left = Buffer.from(presented, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function deny(response) {
  response.writeHead(401, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "www-authenticate": 'Bearer realm="open-design"',
  });
  response.end('{"error":"unauthorized"}');
}

export function startAuthGateway({
  token,
  port = DEFAULT_GATEWAY_PORT,
  host = "0.0.0.0",
  upstreamHost = DEFAULT_UPSTREAM_HOST,
  upstreamPort,
}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("OD_LAN_TOKEN is required for the LAN profile");
  }
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
    throw new Error("OD internal daemon port must be a decimal TCP port between 1 and 65535");
  }

  const server = createServer((incoming, outgoing) => {
    if (!tokenMatches(extractBearerToken(incoming.headers.authorization), token)) {
      deny(outgoing);
      incoming.resume();
      return;
    }

    const headers = { ...incoming.headers };
    delete headers.authorization;
    delete headers.connection;
    headers.host = `${upstreamHost}:${upstreamPort}`;

    const upstream = httpRequest(
      {
        host: upstreamHost,
        port: upstreamPort,
        method: incoming.method,
        path: incoming.url,
        headers,
      },
      (upstreamResponse) => {
        outgoing.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(outgoing);
      },
    );

    upstream.on("error", () => {
      if (!outgoing.headersSent) {
        outgoing.writeHead(502, { "content-type": "application/json" });
      }
      outgoing.end('{"error":"open-design upstream unreachable"}');
    });

    incoming.pipe(upstream);
  });

  server.listen(port, host);
  return server;
}

function main() {
  let upstreamPort;
  let port;
  try {
    upstreamPort = Number(process.env.OD_PORT ?? "7456");
    port = Number(process.env.OD_GATEWAY_PORT ?? String(DEFAULT_GATEWAY_PORT));
    const server = startAuthGateway({
      token: process.env.OD_LAN_TOKEN,
      port,
      upstreamPort,
    });
    server.on("error", (error) => {
      console.error(`Open Design auth gateway failed: ${error.message}`);
      process.exitCode = 1;
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    console.error(`Open Design auth gateway failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
