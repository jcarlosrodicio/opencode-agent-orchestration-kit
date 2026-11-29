# Security

The canonical [threat model](threat-model.md) documents the system boundaries,
abuse cases, control evidence, and residual risks. This page keeps the concise
operational guidance.

- Do not expose Open Design directly to the Internet without protection.
- Do not commit auth files, sessions, `.env`, logs, or provider credentials.
- Do not commit private product/design docs unless intended.
- Open Design can execute agent CLIs and write files in project workspaces.
- The Docker default publishes Open Design on loopback only. LAN access is an
  explicit `lan` profile that publishes only the token gateway port, binds
  host loopback by default, requires `OD_LAN_TOKEN`, and never mounts
  `opencode-auth`. The daemon binds the container interfaces, so the Docker
  host and containers on that network are trusted. For remote use, front the
  loopback gateway with an encrypted tunnel or an authenticated HTTPS proxy;
  never publish plain HTTP directly.
- Open Design base URLs from configuration are trusted; per-call `baseUrl`
  values and HTTP redirects are treated as untrusted and validated against
  loopback, link-local, metadata, and private address ranges. Per-call
  overrides also require `OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1` plus an origin
  in `OPEN_DESIGN_ALLOWED_BASE_URLS`.
- Prefer localhost, VPN, Tailscale, WireGuard, or authenticated HTTPS reverse proxy.
- Review generated files before copying them into application code.
- Keep shipped npm manifests together and use `npm ci --ignore-scripts` for
  automated installs. Review every lockfile `resolved` URL, integrity change,
  lifecycle script, and non-registry dependency when updating it.
- Run the low-threshold dependency audit and `npm audit signatures` before a
  release. A registry or network failure blocks that release attempt.
- Publish only the exact package-smoked tarball after verifying its canonical
  SHA-256 checksum. Checks never publish; npm publication and GitHub Release
  upload each require separate explicit authorization. See
  [the supply-chain policy](supply-chain.md).
