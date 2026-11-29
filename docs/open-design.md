# Open Design

Open Design is an optional workbench for editable design projects and generated visual artifacts.

This kit integrates through `opencode/tools/open_design.ts` and `opencode/skills/open-design/SKILL.md`.
The tool definitions live in `opencode/tools/open-design-tools.mjs`. OpenCode 2
registers the same `open_design_*` tools from `opencode/plugins/open-design.ts`.

## OPEN_DESIGN_URL

Use the base URL:

- `https://open-design.example.com`
- `http://127.0.0.1:7456` (Docker default, loopback only)

Do not use project or file URLs.

## Base URL policy

`OPEN_DESIGN_URL` is trusted operator configuration and is validated for
structure only: `http` or `https`, no embedded credentials, no fragment, and no
project or file path. Loopback and private deployments are legitimate when the
operator configures them.

A per-call `baseUrl` argument is model or user input, so it is fail-closed:

- passing the same value as `OPEN_DESIGN_URL` is accepted;
- any other value is rejected unless `OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1` is set;
- the requested origin must also appear in `OPEN_DESIGN_ALLOWED_BASE_URLS`
  (comma-separated list of origins);
- without those, the call fails before any network request.

The policy module `opencode/tools/open-design-url-policy.mjs` also rejects
loopback, link-local, cloud metadata, RFC1918, CGNAT, ULA, and IPv4-mapped
addresses for untrusted URLs, normalizes decimal, hexadecimal, octal, and
trailing-dot host forms, and resolves hostnames through DNS before accepting
them. A name that cannot be resolved, or that resolves to a denied address,
fails closed. A name that is not an IP and has no resolver also fails closed.

HTTP redirects are never followed blindly: `requestJson` and
`streamOpenDesignChat` use `redirect: "manual"`, follow at most five hops,
revalidate every `Location` with the same policy, and cancel the redirect body
when a hop is rejected.

Residual risk, accepted: validation resolves a name and the request later
connects by hostname, so a DNS answer can change between the two steps
(rebinding). Closing that gap needs a custom transport or dispatcher, which
this kit deliberately avoids. Keep the allowlist narrow and use the
authenticated LAN profile over an encrypted tunnel or an HTTPS proxy for
remote access.

## Deployment options

- localhost
- Docker local (loopback published by default)
- Docker LAN profile with token authentication
- HTTPS reverse proxy

## Security

Do not expose Open Design directly to the Internet without authentication,
VPN, Tailscale, WireGuard, or a secure reverse proxy. The Docker default
publishes the daemon on `127.0.0.1`; LAN exposure is an explicit `lan` profile
that publishes only the token gateway port, binds host loopback by default,
requires `OD_LAN_TOKEN`, and never mounts `opencode-auth`. The daemon is
unpublished but binds the container interfaces, so the Docker host and
containers on that network are trusted; the token protects against untrusted
LAN clients. Keep the bind on loopback and front remote use with an encrypted
tunnel or an authenticated HTTPS proxy; never expose the gateway's plain HTTP
port directly.

## Runtime budgets

The Open Design client uses fixed safety budgets for remote calls: 5 seconds to
receive response headers, 15 seconds of read-idle time, 120 seconds total per
request, 1 MiB for JSON responses, 8 MiB for SSE responses, 2 MiB per stdout or
stderr channel, and 10,000 SSE events. Oversized, stalled, or incomplete
responses fail with a bounded diagnostic instead of being retained indefinitely.
