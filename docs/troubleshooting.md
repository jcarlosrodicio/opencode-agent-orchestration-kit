# Troubleshooting

## oak upgrade stops with a conflict

You changed a kit file. The message names it and prints the command that keeps
it: see [Keep a kit file you changed](installation.md#keep-a-kit-file-you-changed).

## oak upgrade says it requires a valid active manifest

OAK did not install that configuration: see
[A configuration OAK did not install](installation.md#a-configuration-oak-did-not-install).

## OpenCode starts with its own agent instead of lead

Your own `opencode.json` was kept. Add `"default_agent": "lead"` to it.

## An agent cannot find oak

The agents call `oak` by name. Install it with
`npm install --global opencode-agent-orchestration-kit` and check `oak version`
in the same terminal that starts OpenCode.

## OPEN_DESIGN_URL is empty

Export the base URL:

```bash
export OPEN_DESIGN_URL="https://open-design.example.com"
```

## curl /api/health fails

Check Open Design is running and reachable:

```bash
curl -sS "$OPEN_DESIGN_URL/api/health"
```

## opencode does not appear in /api/agents

Install OpenCode, ensure it is on `PATH`, and run `opencode auth login`.

## crypto.randomUUID fails on HTTP LAN

Prefer HTTPS. Browser secure-context rules can block APIs on plain HTTP remote hosts.

## jq is broken by another distribution

Use system package manager jq, or avoid jq in scripts. This kit's checks do not require jq.

## designer cannot see open-design

Verify `opencode/skills/open-design/SKILL.md` exists and `OPEN_DESIGN_URL` is set.

## tool accepts invented URL

It should not by default. The Open Design tools read `OPEN_DESIGN_URL` and exposes an
optional per-call `baseUrl` only for explicit overrides. A per-call value is
rejected unless `OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1` and its origin is listed
in `OPEN_DESIGN_ALLOWED_BASE_URLS`.

## Open Design redirects to a private address

The HTTP client follows at most five redirects and revalidates every
`Location`. Loopback, link-local, metadata, and private targets are rejected
with a bounded diagnostic. If you run Open Design behind a proxy that redirects
to another host, add that host to your own infrastructure instead of weakening
the client policy.

## Plugin shows as failed

Run `opencode plugin list`. A plugin listed with the ID `-` failed to load.
For details, run `opencode api plugin.list`, find the entry whose
`source.path` matches, and read its `state`. Right after the server starts,
the list can be empty until plugins activate; run the command again.

## Token usage does not appear in the TUI

The sidebar plugin loads from `plugins/oak-tui/` without any entry; restart
OpenCode. Run `oak doctor`: `plugin-entries` names a `cli.json` entry that
points at a file OAK no longer ships, such as `./plugins/token-tree-usage.tsx`
from OAK 1.7. The totals depend on OpenCode exposing child sessions to plugins.

## Docker permissions

Ensure mounted directories are writable by the container user.

## Auth in container

Run:

```bash
docker exec -it open-design bash
opencode auth login
```
