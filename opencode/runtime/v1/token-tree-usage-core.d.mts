export interface UsageSessionRequest {
  sessionID: string;
}

export interface UsageFetchOptions {
  signal?: AbortSignal;
}

export type UsageFetcher = (
  input: UsageSessionRequest,
  options?: UsageFetchOptions
) => unknown;

export interface UsageMessageTokens {
  total?: number;
  input?: number;
  output?: number;
  reasoning?: number;
}

export interface UsageMessage {
  role?: string;
  tokens?: UsageMessageTokens;
}

export type UsageMessageEntry = UsageMessage | { info?: UsageMessage };

export interface UsageCacheEntry {
  tokens: number | null;
  childIds: readonly string[] | null;
  partial: boolean;
  fetchedAt: number;
}

export interface UsageSnapshot {
  tokens: number;
  sessions: number;
  partial: boolean;
}

export interface UsageFetchFailure {
  sessionID: string;
  generation: number;
  operation: "children" | "messages";
  error: unknown;
}

export interface UsageCacheOptions {
  children: UsageFetcher;
  messages: UsageFetcher;
  maxDepth?: number;
  maxConcurrency?: number;
  now?: () => number;
  report?: (failure: UsageFetchFailure) => void;
}

export interface UsageCache {
  get(rootSessionID: string, options?: UsageFetchOptions): Promise<UsageSnapshot>;
  invalidate(sessionID: string, options?: { children?: boolean }): void;
  peek(sessionID: string): UsageCacheEntry | undefined;
  dispose(): void;
}

export function createUsageCache(options: UsageCacheOptions): UsageCache;
export function messageTokens(entry: UsageMessageEntry): number;
export function sumMessages(messages: readonly UsageMessageEntry[]): number;
