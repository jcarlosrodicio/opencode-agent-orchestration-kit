import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { scanPublicLeaks, validatePublicBoundary } from "./check-public-boundary.mjs";

test("the checked-out public boundary is complete and leak-free", () => {
  assert.doesNotThrow(() => validatePublicBoundary());
});

test("the boundary scan reports a private marker without echoing its value", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "public-boundary-"));
  try {
    const leaked = ["/", "Users", "example", "secret"].join("/");
    fs.writeFileSync(path.join(root, "leak.txt"), leaked);
    const findings = scanPublicLeaks(root);
    assert.deepEqual(findings, [{ path: "leak.txt", marker: "private-marker" }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the boundary scan skips the local CodeGraph index", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "public-boundary-codegraph-"));
  try {
    const leaked = ["/", "Users", "example", "secret"].join("/");
    fs.mkdirSync(path.join(root, ".codegraph"));
    fs.writeFileSync(path.join(root, ".codegraph", "daemon.log"), leaked);
    assert.deepEqual(scanPublicLeaks(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing boundary documentation fails closed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "public-boundary-missing-"));
  try {
    assert.throws(() => validatePublicBoundary(root), /docs\/sync-boundary\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the boundary scan reports a private network literal without echoing it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "public-boundary-rfc1918-"));
  try {
    const address = ["192", "168", "10", "20"].join(".");
    fs.writeFileSync(path.join(root, "endpoint.md"), `http://${address}:7456`);
    assert.deepEqual(scanPublicLeaks(root), [
      { path: "endpoint.md", marker: "private-network-address" },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the boundary scan skips test fixtures and the URL policy module", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "public-boundary-exempt-"));
  try {
    const address = ["10", "20", "30", "40"].join(".");
    fs.mkdirSync(path.join(root, "scripts"));
    fs.mkdirSync(path.join(root, "opencode", "tools"), { recursive: true });
    fs.writeFileSync(path.join(root, "scripts", "fixture.test.mjs"), address);
    fs.writeFileSync(path.join(root, "opencode", "tools", "open-design-url-policy.mjs"), address);
    assert.deepEqual(scanPublicLeaks(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
