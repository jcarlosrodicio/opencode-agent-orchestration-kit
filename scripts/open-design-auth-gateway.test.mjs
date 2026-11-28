import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import {
  extractBearerToken,
  startAuthGateway,
  tokenMatches,
} from "../docker/open-design/auth-gateway.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("the gateway extracts and compares bearer tokens in constant time", () => {
  assert.equal(extractBearerToken("Bearer abc123"), "abc123");
  assert.equal(extractBearerToken("bearer   abc123  "), "abc123");
  assert.equal(extractBearerToken("Basic abc123"), null);
  assert.equal(extractBearerToken(undefined), null);

  assert.equal(tokenMatches("abc123", "abc123"), true);
  assert.equal(tokenMatches("abc123", "abc124"), false);
  assert.equal(tokenMatches("abc123", "abc1234"), false);
  assert.equal(tokenMatches("", "abc123"), false);
  assert.equal(tokenMatches(undefined, "abc123"), false);
});

test("the gateway refuses to start without a token", () => {
  assert.throws(() => startAuthGateway({ token: "", upstreamPort: 7456 }), /OD_LAN_TOKEN is required/);
  assert.throws(() => startAuthGateway({ token: "   ", upstreamPort: 7456 }), /OD_LAN_TOKEN is required/);
  assert.throws(() => startAuthGateway({ token: "secret" }), /internal daemon port/);
});

test("the gateway rejects unauthenticated requests and forwards authorized ones", async () => {
  const upstream = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null }));
  });
  const upstreamPort = await listen(upstream);
  const gateway = startAuthGateway({ token: "correct-horse", port: 0, host: "127.0.0.1", upstreamPort });
  await new Promise((resolve) => {
    if (gateway.listening) return resolve();
    gateway.once("listening", resolve);
    return undefined;
  });
  const gatewayPort = gateway.address().port;

  try {
    const denied = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("www-authenticate")?.startsWith("Bearer"), true);
    await denied.text();

    const wrong = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`, {
      headers: { authorization: "Bearer wrong" },
    });
    assert.equal(wrong.status, 401);
    await wrong.text();

    const allowed = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`, {
      headers: { authorization: "Bearer correct-horse" },
    });
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.path, "/api/health");
    assert.equal(body.authorization, null);
  } finally {
    await close(gateway);
    await close(upstream);
  }
});
