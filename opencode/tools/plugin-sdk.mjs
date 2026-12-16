// oak:v1-only — OpenCode 1 imports every file in tools/ before the first session,
// so a missing SDK must disable the optional tools that need it, not stop OpenCode.
export const sdk = await import("@opencode-ai/plugin").catch(() => undefined);
