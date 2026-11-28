export type EvidenceLimits = {
  max_stdout_bytes: number;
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

export function resolveEvidenceRoot(options?: {
  iteration?: string;
  env?: Record<string, string | undefined> | null;
  home?: string;
}): string;

export function assertOutputLocation(options: {
  outputDir: string;
  allowRepoOutput?: boolean;
  cwd?: string;
}): string;

export function ensurePrivateDir(dir: string): string;

export function writeFileAtomicSecure(
  file: string,
  data: string | Buffer,
  mode?: number,
): string;

export function hashSessionId(sessionId: string): string;

export function sanitizeForPublic<T>(value: T, key?: string): T;
