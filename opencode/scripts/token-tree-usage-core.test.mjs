import assert from "node:assert/strict";
import test from "node:test";

import {
  createUsageCache,
  messageTokens,
  sumMessages,
} from "../runtime/v1/token-tree-usage-core.mjs";

const assistant = tokens => ({ role: "assistant", tokens });

function deferred() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function nextTurn() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// Mock OpenCode client: counts every `children`/`messages` request and can hold
// a session answer open so a test can abort or overlap traversals.
function createMockClient({ tree = {}, messages = {}, hold = {}, fail = {}, delay = 0 } = {}) {
  const calls = { children: [], messages: [] };
  const state = { active: 0, peak: 0 };

  async function track(task) {
    state.active += 1;
    state.peak = Math.max(state.peak, state.active);
    try {
      return await task();
    } finally {
      state.active -= 1;
    }
  }

  async function pause(sessionID) {
    const gate = hold[sessionID];
    if (gate) await gate.promise;
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }

  function answer(sessionID, data) {
    if (fail[sessionID]) return { data: undefined, error: { message: "boom" } };
    return { data, error: undefined };
  }

  return {
    calls,
    state,
    tree,
    messages,
    children: ({ sessionID }) =>
      track(async () => {
        calls.children.push(sessionID);
        await pause(sessionID);
        return answer(sessionID, (tree[sessionID] ?? []).map(id => ({ id })));
      }),
    messages: ({ sessionID }) =>
      track(async () => {
        calls.messages.push(sessionID);
        await pause(sessionID);
        return answer(sessionID, messages[sessionID] ?? []);
      }),
  };
}

function createCache(mock, options = {}) {
  return createUsageCache({
    children: mock.children,
    messages: mock.messages,
    ...options,
  });
}

test("a second read reuses the cache and issues no requests", async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: ["b"], b: [] },
    messages: { a: [assistant({ input: 100 })], b: [assistant({ total: 50 })] },
  });
  const cache = createCache(mock, { now: () => 42 });

  const first = await cache.get("root");
  assert.deepEqual(first, { tokens: 150, sessions: 2, partial: false });
  assert.deepEqual(mock.calls.children, ["root", "a", "b"]);
  assert.deepEqual(mock.calls.messages, ["a", "b"]);
  assert.deepEqual(cache.peek("a"), {
    tokens: 100,
    childIds: ["b"],
    partial: false,
    fetchedAt: 42,
  });

  const requests = mock.calls.children.length + mock.calls.messages.length;
  const second = await cache.get("root");

  assert.deepEqual(second, first);
  assert.equal(mock.calls.children.length + mock.calls.messages.length, requests);
});

test("invalidating one child refetches only that child's messages", async () => {
  const mock = createMockClient({
    tree: { root: ["a", "b"], a: [], b: [] },
    messages: { a: [assistant({ input: 100 })], b: [assistant({ input: 50 })] },
  });
  const cache = createCache(mock);

  await cache.get("root");
  assert.deepEqual(mock.calls.messages, ["a", "b"]);
  const childrenCalls = mock.calls.children.length;

  // Exactly what `message.updated` for a subagent session does.
  cache.invalidate("a");
  const usage = await cache.get("root");

  assert.deepEqual(mock.calls.messages, ["a", "b", "a"]);
  assert.equal(mock.calls.children.length, childrenCalls);
  assert.equal(usage.tokens, 150);
  assert.equal(usage.partial, false);
});

test("five concurrent reads of one root share a single traversal", async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: [] },
    messages: { a: [assistant({ input: 10 })] },
    delay: 1,
  });
  const cache = createCache(mock);

  const results = await Promise.all(Array.from({ length: 5 }, () => cache.get("root")));

  assert.deepEqual(results, Array.from({ length: 5 }, () => ({ tokens: 10, sessions: 1, partial: false })));
  assert.deepEqual(mock.calls.children, ["root", "a"]);
  assert.deepEqual(mock.calls.messages, ["a"]);
});

test("aborting stops the traversal and writes nothing into the cache", async () => {
  const gate = deferred();
  const mock = createMockClient({
    tree: { root: ["child"] },
    messages: { child: [assistant({ input: 10 })] },
    hold: { root: gate },
  });
  const cache = createCache(mock);
  const controller = new AbortController();

  const pending = cache.get("root", { signal: controller.signal });
  await nextTurn();
  controller.abort();
  gate.resolve();

  await assert.rejects(pending, error => error.name === "AbortError");
  assert.deepEqual(cache.peek("root"), {
    tokens: null,
    childIds: null,
    partial: false,
    fetchedAt: 0,
  });
  assert.equal(cache.peek("child"), undefined);
  assert.deepEqual(mock.calls.messages, []);

  // Nothing was cached, so the next read walks the tree again.
  const usage = await cache.get("root");
  assert.deepEqual(usage, { tokens: 10, sessions: 1, partial: false });
  assert.deepEqual(mock.calls.children, ["root", "root", "child"]);
  assert.deepEqual(mock.calls.messages, ["child"]);
});

test("a tree deeper than maxDepth reports partial without descending", async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: ["b"], b: ["c"], c: ["d"] },
    messages: {
      a: [assistant({ input: 10 })],
      b: [assistant({ input: 10 })],
      c: [assistant({ input: 10 })],
      d: [assistant({ input: 10 })],
    },
  });
  const cache = createCache(mock, { maxDepth: 2 });

  const usage = await cache.get("root");

  assert.deepEqual(usage, { tokens: 20, sessions: 3, partial: true });
  assert.deepEqual(mock.calls.children, ["root", "a", "b"]);
  assert.deepEqual(mock.calls.messages, ["a", "b"]);
  assert.equal(cache.peek("b").partial, true);
});

test("an abort keeps queued fetchers from running", async () => {
  const gate = deferred();
  const mock = createMockClient({
    tree: { root: ["a", "b"] },
    messages: { a: [assistant({ input: 10 })], b: [assistant({ input: 10 })] },
    hold: { a: gate },
  });
  const reports = [];
  const cache = createCache(mock, {
    maxConcurrency: 1,
    report: failure => reports.push(failure),
  });
  const controller = new AbortController();

  const pending = cache.get("root", { signal: controller.signal });
  // The permit is held by the first child, so the second one is still queued.
  await nextTurn();
  controller.abort();
  gate.resolve();

  await assert.rejects(pending, error => error.name === "AbortError");
  await nextTurn();

  assert.deepEqual(mock.calls.messages, ["a"]);
  assert.deepEqual(mock.calls.children, ["root"]);
  assert.deepEqual(reports, []);
});

test("one aborted subscriber does not cancel the shared traversal", async () => {
  const gate = deferred();
  const mock = createMockClient({
    tree: { root: ["a"], a: [] },
    messages: { a: [assistant({ input: 10 })] },
    hold: { root: gate },
  });
  const cache = createCache(mock);
  const abandoned = new AbortController();
  const kept = new AbortController();

  const rejected = cache.get("root", { signal: abandoned.signal });
  const shared = cache.get("root", { signal: kept.signal });
  await nextTurn();
  abandoned.abort();
  gate.resolve();

  await assert.rejects(rejected, error => error.name === "AbortError");
  assert.deepEqual(await shared, { tokens: 10, sessions: 1, partial: false });
  assert.deepEqual(mock.calls.children, ["root", "a"]);
  assert.deepEqual(mock.calls.messages, ["a"]);
});

test("a persistently failing fetch reports once per session and generation", async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: [] },
    messages: { a: [assistant({ input: 10 })] },
    fail: { a: true },
  });
  const reports = [];
  const cache = createCache(mock, { report: failure => reports.push(failure) });

  for (let tick = 0; tick < 3; tick += 1) await cache.get("root");

  assert.equal(reports.length, 1);
  assert.equal(reports[0].sessionID, "a");
  assert.equal(reports[0].generation, 0);
  assert.equal(reports[0].operation, "messages");

  cache.invalidate("a");
  await cache.get("root");

  assert.equal(reports.length, 2);
  assert.equal(reports[1].generation, 1);
});

test("a session cycle terminates", { timeout: 2000 }, async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: ["b"], b: ["a"] },
    messages: { a: [assistant({ input: 10 })], b: [assistant({ input: 5 })] },
  });
  const cache = createCache(mock);

  const usage = await cache.get("root");

  assert.deepEqual(usage, { tokens: 15, sessions: 2, partial: false });
  assert.deepEqual(mock.calls.children, ["root", "a", "b"]);
});

test("invalidating children rediscovers a new subagent", async () => {
  const mock = createMockClient({
    tree: { root: ["a"], a: [] },
    messages: { a: [assistant({ input: 10 })], b: [assistant({ input: 5 })] },
  });
  const cache = createCache(mock);

  await cache.get("root");
  mock.tree.root = ["a", "b"];

  // What `session.created` for a child does.
  cache.invalidate("root", { children: true });
  const usage = await cache.get("root");

  assert.deepEqual(usage, { tokens: 15, sessions: 2, partial: false });
  assert.deepEqual(mock.calls.children, ["root", "a", "root", "b"]);
  assert.deepEqual(mock.calls.messages, ["a", "b"]);
});

test("maxConcurrency bounds parallel requests", async () => {
  const mock = createMockClient({
    tree: { root: ["a", "b", "c", "d", "e", "f"] },
    messages: {},
    delay: 1,
  });
  const cache = createCache(mock, { maxConcurrency: 2 });

  await cache.get("root");

  assert.equal(mock.state.peak, 2);
});

test("a failed request degrades to a partial total instead of throwing", async () => {
  const mock = createMockClient({
    tree: { root: ["a", "b"], a: [], b: [] },
    messages: { a: [assistant({ total: 10 })] },
    fail: { b: true },
  });
  const cache = createCache(mock);

  const usage = await cache.get("root");

  assert.deepEqual(usage, { tokens: 10, sessions: 2, partial: true });
});

test("dispose aborts the traversal and clears the cache", async () => {
  const gate = deferred();
  const mock = createMockClient({ tree: { root: [] }, hold: { root: gate } });
  const cache = createCache(mock);

  const pending = cache.get("root");
  await nextTurn();
  cache.dispose();
  gate.resolve();

  await assert.rejects(pending, error => error.name === "AbortError");
  assert.equal(cache.peek("root"), undefined);
  await assert.rejects(cache.get("root"), /disposed/);
  assert.equal(mock.calls.messages.length, 0);
});

test("message tokens count assistant totals only", () => {
  assert.equal(messageTokens({ role: "user", tokens: { total: 5 } }), 0);
  assert.equal(messageTokens({ role: "assistant" }), 0);
  assert.equal(messageTokens({ role: "assistant", tokens: { total: 30, input: 1 } }), 30);
  assert.equal(
    messageTokens({ info: { role: "assistant", tokens: { input: 1, output: 2, reasoning: 3 } } }),
    6
  );
  assert.equal(
    sumMessages([
      assistant({ total: 4 }),
      { role: "user" },
      { info: assistant({ input: 2, output: 3, reasoning: 5 }) },
    ]),
    14
  );
  assert.equal(sumMessages(undefined), 0);
});

test("options are validated eagerly", () => {
  assert.throws(() => createUsageCache({ messages: () => [] }), /children\(\)/);
  assert.throws(() => createUsageCache({ children: () => [] }), /messages\(\)/);
  assert.throws(() => createCache(createMockClient(), { maxDepth: -1 }), /maxDepth/);
  assert.throws(() => createCache(createMockClient(), { maxConcurrency: 0 }), /maxConcurrency/);
});
