export type OpenDesignLookupRecord = { address?: string; family?: number } | string;

export type OpenDesignLookup = (
  hostname: string,
  options?: { all?: boolean },
) => Promise<OpenDesignLookupRecord[] | OpenDesignLookupRecord>;

export type OpenDesignUrlPolicyOptions = {
  lookup?: OpenDesignLookup | null;
};

export const OPEN_DESIGN_URL_POLICY_LIMITS: Readonly<{ maxRedirects: number }>;

export function isDeniedAddress(address: string): boolean;

export function assertSafeBaseUrl(
  url: string,
  options?: OpenDesignUrlPolicyOptions,
): Promise<string>;

export function assertSafeRedirect(
  from: string,
  to: string,
  options?: OpenDesignUrlPolicyOptions,
): Promise<string>;

export function resolveAllowedBaseUrl(
  input: string | null | undefined,
  env?: Record<string, string | undefined>,
): Promise<string>;
