import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createUsageCache, sumMessages } from "../runtime/v1/token-tree-usage-core.mjs";

const opencodeRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pluginSource = fs.readFileSync(path.join(opencodeRoot, "plugins/token-tree-usage.tsx"), "utf8");

test("the plugin delegates the traversal to the usage cache core", () => {
  assert.match(pluginSource, /from '\.\.\/runtime\/v1\/token-tree-usage-core\.mjs'/);
  assert.match(pluginSource, /createUsageCache\(/);
  assert.match(pluginSource, /cache\.get\(current\.sessionId, \{/);
  assert.match(pluginSource, /signal: current\.controller\.signal/);
  assert.match(pluginSource, /cache\.invalidate\(/);
  assert.match(pluginSource, /cache\.dispose\(\)/);
});

test("the recursive walk and its request-id discard are gone", () => {
  assert.doesNotMatch(pluginSource, /loadChildUsage/);
  assert.doesNotMatch(pluginSource, /const visit = async/);
  assert.doesNotMatch(pluginSource, /api\.client\.session\.messages\(\{\s*sessionID: child\.id/);
});

test("the plugin invalidates only the session an event names", () => {
  assert.match(pluginSource, /'message\.updated', event =>/);
  assert.match(pluginSource, /'message\.removed', event =>/);
  assert.match(pluginSource, /'session\.status', event =>/);
  assert.match(pluginSource, /invalidateSession\(event\.properties\.sessionID\)/);
  assert.match(pluginSource, /invalidate\(parentId, \{ children: true \}\)/);
});

test("the plugin aborts on cleanup", () => {
  assert.match(pluginSource, /onCleanup\(\(\) => controller\.abort\(\)\)/);
  assert.match(pluginSource, /scope\?\.controller\.abort\(\)/);
});

test("the sidebar still renders the documented lines", () => {
  assert.match(pluginSource, /Lead \{formatTokens\(leadTokens\(\)\)\}/);
  assert.match(pluginSource, /Subagents \+/);
  assert.match(pluginSource, /Partial total/);
  assert.match(pluginSource, /setup\(\) \{\}/);
});

test("the core export the plugin imports is usable without the SDK", async () => {
  assert.equal(typeof sumMessages, "function");

  const calls = [];
  const cache = createUsageCache({
    children: ({ sessionID }) => {
      calls.push(`children:${sessionID}`);
      return { data: sessionID === "root" ? [{ id: "child" }] : [], error: undefined };
    },
    messages: ({ sessionID }) => {
      calls.push(`messages:${sessionID}`);
      return { data: [{ role: "assistant", tokens: { input: 7 } }], error: undefined };
    },
  });

  assert.deepEqual(await cache.get("root"), { tokens: 7, sessions: 1, partial: false });
  assert.deepEqual(calls, ["children:root", "messages:child", "children:child"]);

  await cache.get("root");
  assert.equal(calls.length, 3);
  cache.dispose();
});
