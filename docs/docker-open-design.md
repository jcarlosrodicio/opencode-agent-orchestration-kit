# Docker Open Design

```bash
cd docker/open-design
cp .env.example .env
docker compose up -d --build
```

The default service publishes the daemon on `127.0.0.1:${OD_PORT:-7456}`
only. It is reachable from the host that runs Docker and from nowhere else.

The Docker image pins upstream build inputs by default:

- `node:24-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d`
- `OPEN_DESIGN_REF=1592beb96134f9d49b8a90dc6a359b94a69af57e`
- `OPENCODE_AI_VERSION=1.14.31`
- `pnpm@10.33.2` with `pnpm install --frozen-lockfile`

Update them intentionally when you want a newer Open Design or OpenCode CLI build:

```bash
docker compose build \
  --build-arg OPEN_DESIGN_REF=<commit-sha> \
  --build-arg OPENCODE_AI_VERSION=<version>
docker compose up -d
```

Treat changes to any of these values as reviewed supply-chain updates and
follow [the per-surface checklist](supply-chain.md). The image digest,
upstream commit, tool versions, and JavaScript lockfile are fixed. Debian APT
repository state and BuildKit metadata are not fixed, so this experimental
adapter does not promise a bit-for-bit Docker rebuild.

Authenticate OpenCode inside the container:

```bash
docker exec -it open-design bash
opencode auth login
opencode models openai --refresh
exit
```

The default compose service mounts:

- `./data` for Open Design runtime data;
- `./opencode-od` for isolated OpenCode config;
- `./opencode-auth` for container-local OpenCode auth.

Do not commit `data` or `opencode-auth`.

`OD_PORT` must be a decimal TCP port from `1` to `65535`; it defaults to
`7456`. The image validates this value before starting the daemon and passes it
as a separate argument without a shell. Invalid values stop the container with
a deterministic startup error. The image does not rewrite upstream loopback
constants: the internal bind stays on `127.0.0.1`, and the compose file decides
what is published.

## LAN profile (opt-in)

LAN exposure is a separate service behind an authentication gateway:

```bash
cd docker/open-design
printf 'OD_LAN_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose --profile lan up -d
```

What the profile guarantees:

- the daemon still listens on loopback inside its container;
- only the gateway port (container `7457`, host `OD_LAN_PORT`, default `7458`)
  is published on the LAN;
- every request must send `Authorization: Bearer <OD_LAN_TOKEN>`; the gateway
  answers `401` otherwise and compares the token in constant time;
- the LAN service never mounts `opencode-auth`, and it uses its own
  `./data-lan` directory, so it is an independent instance with its own
  credentials (`docker exec -it open-design-lan bash`, then `opencode auth login`);
- an empty or missing `OD_LAN_TOKEN` makes the gateway exit at startup, so the
  container fails closed instead of exposing an unauthenticated daemon.

Browsers cannot add a bearer header to a page load by themselves. Use the LAN
profile from a client that can send it, or put a reverse proxy in front that
injects the header after its own authentication. For interactive browser use,
prefer a VPN or an authenticated HTTPS reverse proxy.

Set `OD_PUBLIC_HOST` to the URL your clients use when the daemon derives links
from it; it defaults to the loopback URL and never grants access on its own.

## HTTP LAN and crypto.randomUUID

Some browser APIs require a secure context. If Open Design frontend code calls
`crypto.randomUUID` and your browser blocks it over plain HTTP, prefer HTTPS.
Only patch upstream frontend code as a local operational workaround.
