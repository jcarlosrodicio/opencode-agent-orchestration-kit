// Session-tree token usage for the TUI sidebar. Framework-free on purpose: the
// plugin passes the OpenCode client in, so `node --test` can drive the cache
// with mock fetchers. It lives in runtime/v1/ rather than plugins/, because the
// OpenCode 2 doctor reports every top-level plugins/*.mjs as a plugin entry.
//
// Before this module the sidebar walked every descendant on each message
// event, status event and five-second tick, and a discarded request kept
// running. The cache keeps one entry per session, collapses concurrent reads
// of the same root into one traversal, and stops on abort, on the depth limit
// and on cycles.

const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_CONCURRENCY = 4;

const ABORT_MESSAGE = "token usage traversal aborted";

function abortError() {
  const error = new Error(ABORT_MESSAGE);
  error.name = "AbortError";
  return error;
}

function abortReason(signal) {
  return signal?.reason ?? abortError();
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function messageInfo(entry) {
  if (entry && typeof entry === "object" && "info" in entry && entry.info) {
    return entry.info;
  }
  return entry;
}

export function messageTokens(entry) {
  const info = messageInfo(entry);
  if (!info || info.role !== "assistant") return 0;

  const tokens = info.tokens;
  if (!tokens) return 0;

  if (Number.isFinite(tokens.total)) return tokens.total;

  return (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0);
}

export function sumMessages(messages) {
  if (!messages) return 0;

  let total = 0;
  for (const message of messages) total += messageTokens(message);
  return total;
}

// Fetchers follow the OpenCode client shape `{ data, error }`; a plain array is
// accepted too so the cache stays usable without the SDK.
function readList(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    if (result.error) throw new Error("token usage request failed");
    if (Array.isArray(result.data)) return result.data;
  }
  throw new Error("token usage request returned no list");
}

function childIdsFrom(list) {
  const ids = [];
  for (const child of list) {
    const id = child && typeof child === "object" ? child.id : undefined;
    if (typeof id === "string" && id.length > 0 && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// Counted semaphore: a released permit is handed to the next waiter, so the
// number of tasks in flight never exceeds the limit.
function createLimiter(limit) {
  let active = 0;
  const waiting = [];

  function release() {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }

  return async function run(task) {
    if (active < limit) active += 1;
    else await new Promise(resolve => waiting.push(resolve));

    try {
      return await task();
    } finally {
      release();
    }
  };
}

export function createUsageCache(options = {}) {
  const children = options.children;
  const messages = options.messages;

  if (typeof children !== "function") {
    throw new TypeError("createUsageCache requires a children() fetcher");
  }
  if (typeof messages !== "function") {
    throw new TypeError("createUsageCache requires a messages() fetcher");
  }

  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxConcurrency = options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;

  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new TypeError("maxDepth must be a non-negative integer");
  }
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new TypeError("maxConcurrency must be a positive integer");
  }

  const now = typeof options.now === "function" ? options.now : Date.now;
  const report = typeof options.report === "function" ? options.report : undefined;

  // sessionID -> { tokens, childIds, partial, fetchedAt }
  //   tokens:    own assistant tokens, null while unknown
  //   childIds:  discovered direct children, null while unknown
  //   partial:   subtree known to be truncated (depth limit)
  //   fetchedAt: last successful write, 0 while never fetched
  const entries = new Map();
  const generations = new Map();
  const inflight = new Map();
  // sessionID -> generation already reported, so a persistently failing fetch
  // traces once instead of once per five-second tick.
  const reported = new Map();
  let disposed = false;

  function entryFor(sessionID) {
    let entry = entries.get(sessionID);
    if (!entry) {
      entry = { tokens: null, childIds: null, partial: false, fetchedAt: 0 };
      entries.set(sessionID, entry);
    }
    return entry;
  }

  function generationOf(sessionID) {
    return generations.get(sessionID) ?? 0;
  }

  function bumpGeneration(sessionID) {
    generations.set(sessionID, generationOf(sessionID) + 1);
    reported.delete(sessionID);
  }

  function reportFailure(sessionID, operation, error) {
    if (!report) return;

    const generation = generationOf(sessionID);
    if (reported.get(sessionID) === generation) return;

    reported.set(sessionID, generation);
    report({ sessionID, generation, operation, error });
  }

  async function ensureChildIds(sessionID, signal, run) {
    const entry = entryFor(sessionID);
    if (entry.childIds !== null) return entry.childIds;

    const generation = generationOf(sessionID);
    let ids;
    try {
      const list = await run(() => {
        // A task that waited for a permit must not reach the fetcher once the
        // traversal was aborted.
        throwIfAborted(signal);
        return children({ sessionID }, { signal });
      });
      throwIfAborted(signal);
      ids = childIdsFrom(readList(list));
    } catch (error) {
      if (!signal?.aborted) reportFailure(sessionID, "children", error);
      throw error;
    }

    // The session was invalidated while its child list was in flight: return
    // the fresh answer to this caller but never resurrect it into the cache.
    if (generationOf(sessionID) !== generation) return ids;

    entry.childIds = ids;
    entry.fetchedAt = now();
    return ids;
  }

  async function ensureTokens(sessionID, signal, run) {
    const entry = entryFor(sessionID);
    if (entry.tokens !== null) return;

    const generation = generationOf(sessionID);
    let tokens;
    try {
      const result = await run(() => {
        throwIfAborted(signal);
        return messages({ sessionID }, { signal });
      });
      throwIfAborted(signal);
      tokens = sumMessages(readList(result));
    } catch (error) {
      if (!signal?.aborted) reportFailure(sessionID, "messages", error);
      throw error;
    }

    if (generationOf(sessionID) !== generation) return;

    entry.tokens = tokens;
    entry.fetchedAt = now();
  }

  function aggregate(rootSessionID) {
    const root = entries.get(rootSessionID);
    if (!root) return { tokens: 0, sessions: 0, partial: true };

    let tokens = 0;
    let sessions = 0;
    let partial = root.partial || root.childIds === null;

    const visited = new Set([rootSessionID]);
    const queue = root.childIds === null ? [] : [...root.childIds];

    for (let index = 0; index < queue.length; index += 1) {
      const sessionID = queue[index];
      if (visited.has(sessionID)) continue;
      visited.add(sessionID);
      sessions += 1;

      const entry = entries.get(sessionID);
      if (!entry) {
        partial = true;
        continue;
      }

      if (entry.tokens === null) partial = true;
      else tokens += entry.tokens;

      if (entry.partial) partial = true;
      if (entry.childIds === null) partial = true;
      else queue.push(...entry.childIds);
    }

    return { tokens, sessions, partial };
  }

  // Level-by-level walk. Each level fetches the child lists of the current
  // frontier, then the messages of the sessions discovered at that level, so
  // the semaphore bounds every request of the level and no recursion depth
  // depends on the session tree.
  async function traverse(rootSessionID, signal) {
    const run = createLimiter(maxConcurrency);
    const visited = new Set([rootSessionID]);

    entryFor(rootSessionID);

    let frontier = [rootSessionID];
    let level = 0;

    while (frontier.length > 0) {
      throwIfAborted(signal);

      const childLists = await Promise.all(
        frontier.map(sessionID =>
          ensureChildIds(sessionID, signal, run).catch(() => {
            if (signal?.aborted) throw abortReason(signal);
            return null;
          })
        )
      );

      const next = [];
      const parents = [];
      for (let index = 0; index < childLists.length; index += 1) {
        const ids = childLists[index];
        if (ids === null) continue;

        let fresh = 0;
        for (const id of ids) {
          if (visited.has(id)) continue;
          visited.add(id);
          next.push(id);
          fresh += 1;
        }
        if (fresh > 0) parents.push(frontier[index]);
      }

      if (level >= maxDepth) {
        // Children past the depth limit stay unpriced on purpose: the total is
        // reported as partial instead of fetching messages nobody asked for.
        if (next.length > 0) {
          for (const sessionID of parents) entryFor(sessionID).partial = true;
        }
        break;
      }

      if (next.length === 0) break;

      await Promise.all(
        next.map(sessionID =>
          ensureTokens(sessionID, signal, run).catch(() => {
            if (signal?.aborted) throw abortReason(signal);
          })
        )
      );

      frontier = next;
      level += 1;
    }

    return aggregate(rootSessionID);
  }

  function join(shared, signal) {
    shared.waiting += 1;

    return new Promise((resolve, reject) => {
      let settled = false;

      function finish() {
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        shared.waiting -= 1;
      }

      function onAbort() {
        if (settled) return;

        // The last caller leaving stops the traversal, so a stale walk cannot
        // keep issuing requests or write into the cache.
        if (shared.waiting === 1) {
          shared.controller.abort(abortReason(signal));
          if (inflight.get(shared.rootSessionID) === shared) {
            inflight.delete(shared.rootSessionID);
          }
        }

        const reason = abortReason(signal);
        finish();
        reject(reason);
      }

      signal?.addEventListener("abort", onAbort, { once: true });

      shared.promise.then(
        value => {
          if (settled) return;
          finish();
          resolve(value);
        },
        error => {
          if (settled) return;
          finish();
          reject(error);
        }
      );
    });
  }

  function get(rootSessionID, options = {}) {
    if (disposed) return Promise.reject(new Error("token usage cache is disposed"));
    if (typeof rootSessionID !== "string" || rootSessionID.length === 0) {
      return Promise.reject(new TypeError("get requires a root session id"));
    }

    const signal = options?.signal;
    if (signal?.aborted) return Promise.reject(abortReason(signal));

    let shared = inflight.get(rootSessionID);
    if (!shared) {
      const controller = new AbortController();
      shared = { rootSessionID, controller, waiting: 0, promise: undefined };
      shared.promise = traverse(rootSessionID, controller.signal).finally(() => {
        if (inflight.get(rootSessionID) === shared) inflight.delete(rootSessionID);
      });
      // Subscribers observe the traversal through join(), so a traversal every
      // subscriber abandoned must not surface as an unhandled rejection.
      shared.promise.catch(() => {});
      inflight.set(rootSessionID, shared);
    }

    return join(shared, signal);
  }

  function invalidate(sessionID, options = {}) {
    if (typeof sessionID !== "string" || sessionID.length === 0) return;

    bumpGeneration(sessionID);

    const entry = entries.get(sessionID);
    if (!entry) return;

    entry.tokens = null;
    entry.partial = false;
    entry.fetchedAt = 0;
    if (options?.children === true) entry.childIds = null;
  }

  function peek(sessionID) {
    const entry = entries.get(sessionID);
    if (!entry) return undefined;

    return {
      tokens: entry.tokens,
      childIds: entry.childIds === null ? null : [...entry.childIds],
      partial: entry.partial,
      fetchedAt: entry.fetchedAt,
    };
  }

  function dispose() {
    disposed = true;

    for (const shared of inflight.values()) shared.controller.abort(abortError());
    inflight.clear();
    entries.clear();
    generations.clear();
    reported.clear();
  }

  return { get, invalidate, peek, dispose };
}
