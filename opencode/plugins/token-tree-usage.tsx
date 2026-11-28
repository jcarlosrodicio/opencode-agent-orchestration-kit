/** @jsxImportSource @opentui/solid */
// oak:v1-only — whole file
import type { TuiPlugin, TuiPluginApi, TuiTheme } from '@opencode-ai/plugin/tui';
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { createUsageCache, sumMessages } from '../runtime/v1/token-tree-usage-core.mjs';
import type { UsageSnapshot } from '../runtime/v1/token-tree-usage-core.mjs';

const id = 'token-tree-usage' as const;

interface SidebarUsageProps {
  api: TuiPluginApi;
  sessionId: string;
  theme: TuiTheme;
}

interface RefreshScope {
  sessionId: string;
  controller: AbortController;
}

const EMPTY_USAGE: UsageSnapshot = { tokens: 0, sessions: 0, partial: false };

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function SidebarUsage(props: SidebarUsageProps) {
  const [refreshCounter, setRefreshCounter] = createSignal(0);
  const [childUsage, setChildUsage] = createSignal<UsageSnapshot>(EMPTY_USAGE);
  const [loading, setLoading] = createSignal(true);

  const theme = () => props.theme.current;

  // The cache owns discovery, request budgeting and aborting; the plugin only
  // decides when a session became stale.
  const cache = createUsageCache({
    children: (input, options) => props.api.client.session.children(input, options),
    messages: (input, options) => props.api.client.session.messages(input, options),
    // One line per session and invalidation, not one per five-second tick.
    report: failure => {
      console.warn(
        `[token-tree-usage] ${failure.operation} failed for session ${failure.sessionID}`,
        failure.error
      );
    },
  });

  const leadTokens = createMemo(() => {
    refreshCounter();
    return sumMessages(props.api.state.session.messages(props.sessionId));
  });

  const totalTokens = createMemo(() => leadTokens() + childUsage().tokens);

  let scope: RefreshScope | undefined;
  let requestId = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const refresh = async () => {
    const current = scope;
    if (!current) return;

    const currentRequest = ++requestId;
    setLoading(true);

    try {
      const usage = await cache.get(current.sessionId, {
        signal: current.controller.signal,
      });
      if (currentRequest !== requestId) return;
      setChildUsage(usage);
    } catch {
      if (currentRequest !== requestId) return;
      if (current.controller.signal.aborted) return;
      // The cache already traced the failing fetch once; here we only mark the
      // total as partial so a broken session does not spam the sidebar log.
      setChildUsage(previous => ({ ...previous, partial: true }));
    } finally {
      if (currentRequest === requestId) setLoading(false);
    }
  };

  const scheduleRefresh = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void refresh();
    }, 250);
  };

  // Session events only invalidate the session they name. Every other cached
  // session keeps its entry, so the following read re-requests nothing else.
  const invalidateSession = (sessionId: string | undefined) => {
    if (!sessionId) return;
    if (sessionId === scope?.sessionId) setRefreshCounter(counter => counter + 1);
    cache.invalidate(sessionId);
    scheduleRefresh();
  };

  createEffect(() => {
    const sessionId = props.sessionId;
    const controller = new AbortController();

    scope = { sessionId, controller };
    setChildUsage(EMPTY_USAGE);
    void refresh();

    onCleanup(() => controller.abort());
  });

  const unsubMessageUpdated = props.api.event.on('message.updated', event =>
    invalidateSession(event.properties.sessionID)
  );
  const unsubMessageRemoved = props.api.event.on('message.removed', event =>
    invalidateSession(event.properties.sessionID)
  );
  const unsubSessionStatus = props.api.event.on('session.status', event =>
    invalidateSession(event.properties.sessionID)
  );
  // A new or removed subagent changes the shape of the tree, not its tokens.
  const unsubSessionCreated = props.api.event.on('session.created', event => {
    const parentId = event.properties.info.parentID;
    if (!parentId) return;
    cache.invalidate(parentId, { children: true });
    scheduleRefresh();
  });
  const unsubSessionDeleted = props.api.event.on('session.deleted', event => {
    const parentId = event.properties.info.parentID;
    if (!parentId) return;
    cache.invalidate(parentId, { children: true });
    cache.invalidate(event.properties.sessionID);
    scheduleRefresh();
  });

  const interval = setInterval(scheduleRefresh, 5_000);

  onCleanup(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
    clearInterval(interval);
    unsubMessageUpdated();
    unsubMessageRemoved();
    unsubSessionStatus();
    unsubSessionCreated();
    unsubSessionDeleted();
    scope?.controller.abort();
    scope = undefined;
    cache.dispose();
  });

  return (
    <box flexDirection="column" paddingTop={1}>
      <text fg={theme().textMuted}>
        <b>Tokens</b>
      </text>
      <text fg={theme().text}>
        Lead {formatTokens(leadTokens())} | Total {formatTokens(totalTokens())}
      </text>
      <Show when={childUsage().sessions > 0}>
        <text fg={theme().textMuted}>
          Subagents +{formatTokens(childUsage().tokens)} | {childUsage().sessions}
        </text>
      </Show>
      <Show when={loading()}>
        <text fg={theme().textMuted}>Updating...</text>
      </Show>
      <Show when={childUsage().partial}>
        <text fg={theme().warning}>Partial total</text>
      </Show>
    </box>
  );
}

const tui: TuiPlugin = async api => {
  api.slots.register({
    order: 900,
    slots: {
      sidebar_content: (ctx, props) => (
        <SidebarUsage api={api} sessionId={props.session_id} theme={ctx.theme} />
      ),
    },
  });
};

// oak:v1-only — whole file (loaded through tui.json). The no-op `setup` keeps
// OpenCode 2 quiet if it migrates tui.json; its sidebar lives in plugins/oak-tui.
export default { id, tui, setup() {} };
