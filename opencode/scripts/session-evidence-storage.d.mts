export type EvidenceLimits = {
  max_stdout_bytes: number;
  max_input_bytes: number;
  max_trees: number;
  max_sessions: number;
  max_output_bytes: number;
};

export const EVIDENCE_LIMITS: Readonly<EvidenceLimits>;

export class EvidenceLimitError extends Error {
  readonly code: "EVIDENCE_LIMIT";
  readonly limit: number;
  readonly actual: number | null;
  readonly scope: string;
  constructor(limit: number, scope: string, actual?: number | null);
}

export class EvidenceLocationError extends Error {
  readonly code: "EVIDENCE_REPO_OUTPUT";
  readonly outputDir: string;
  readonly repoRoot: string;
  constructor(outputDir: string, repoRoot: string);
}

export function resolveEvidenceLimits(env?: Record<string, string | undefined> | null): EvidenceLimits;

/**
 * Stable workspace key derived from the real repository path. Two repositories
 * that use the same iteration name never share an evidence root.
 */
export function resolveWorkspaceKey(options?: { cwd?: string }): string;

export function resolveEvidenceRoot(options?: {
  iteration?: string;
  env?: Record<string, string | undefined> | null;
  home?: string;
  workspaceKey?: string;
  cwd?: string;
}): string;

export function assertOutputLocation(options: {
  outputDir: string;
  allowRepoOutput?: boolean;
  cwd?: string;
}): string;

export function repositoryRootFor(dir: string): string | null;

export function assertFileSizeWithin(file: string, limit: number, scope: string): number;

export function ensurePrivateDir(dir: string): string;

export function writeFileAtomicSecure(
  file: string,
  data: string | Buffer,
  mode?: number,
): string;

export function hashSessionId(sessionId: string): string;

/**
 * Deep copy with private fields removed. The result is structurally different
 * from the input: `model`, `directory`, `path`, `raw_path`, prompts, summaries
 * and titles are dropped, and session ids and turn ids are replaced by stable
 * hashes. Callers in JavaScript treat it as the public artifact shape.
 */
export function sanitizeForPublic(value: unknown, key?: string): unknown;
