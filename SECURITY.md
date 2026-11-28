# Security Policy

This kit configures coding agents and an optional Open Design workbench. Treat both as powerful developer tools.

## Supported use

- Use Open Design on localhost, a trusted LAN, VPN, Tailscale, WireGuard, or behind an authenticated reverse proxy.
- The Docker default publishes Open Design on `127.0.0.1` only. The opt-in `lan` profile publishes only the token gateway port, leaves the daemon unpublished, never mounts container auth, and refuses to start without `OD_LAN_TOKEN`. The daemon binds the container interfaces, so the Docker host and any container joined to that network are trusted; the token protects against untrusted LAN clients, not against the host.
- Open Design per-call base URLs and HTTP redirects are untrusted: the tool rejects loopback, link-local, metadata, and private targets, and per-call overrides need an explicit opt-in plus an allowlist.
- Do not expose Open Design directly to the public Internet without authentication and network controls.
- Keep OpenCode auth files, provider credentials, sessions, logs, and `.env` files out of git.

## Threat model

The canonical [threat model](docs/threat-model.md) inventories protected
assets, trust boundaries, agent capabilities, abuse cases, controls, evidence,
and residual risks. OpenCode permissions are policy controls, not an
operating-system sandbox.

## Report a vulnerability

Open an issue with a minimal reproduction and no secrets. If the report contains sensitive information, contact the maintainer privately before publishing details.

## Local risks

Open Design can run agent CLIs that read and write files in the project workspace. Review prompts and target directories before running generation on private repositories.
