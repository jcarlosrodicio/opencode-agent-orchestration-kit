# Docker Open Design

```bash
cd docker/open-design
umask 077
cp .env.example .env
docker compose up -d --build
```

`umask 077` creates `.env` with mode `0600`, because the LAN profile later adds
the bearer token to that file.

The default service publishes the daemon on `127.0.0.1:${OD_PORT:-7456}`
only, on the Docker host loopback interface. The daemon itself binds the
container interfaces, so the Docker host and containers on that Docker network
are trusted; nothing outside the host is published.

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
a deterministic startup error. The image does not rewrite upstream code and
does not set `OD_HOST` or `OD_PUBLIC_HOST`, because the pinned daemon ignores
them: it calls `app.listen(port)` and binds the container interfaces. The
compose port mapping is the only thing that decides what is reachable from the
host.

## LAN profile (opt-in)

LAN exposure is a separate service behind an authentication gateway:

```bash
cd docker/open-design
umask 077
touch .env && chmod 600 .env
printf 'OD_LAN_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose --profile lan up -d
```

`OD_LAN_BIND` defaults to `127.0.0.1`, so selecting the profile still binds the
gateway to the Docker host loopback. To serve clients on another machine, keep
that default and put an encrypted tunnel (SSH, WireGuard, Tailscale) or an
authenticated HTTPS reverse proxy in front. Setting `OD_LAN_BIND` to a host
address publishes the gateway's plain HTTP port, so do it only behind such a
proxy and never as direct Internet access.

The token step never truncates `.env`: `touch` preserves existing content,
`chmod 600` restricts a pre-existing file before the secret is appended, and
the command itself does not print the token.

What the profile guarantees:

- only the gateway port (container `7457`, host `OD_LAN_PORT`, default `7458`)
  is published, and on host loopback by default; the daemon port is not
  published;
- the daemon still binds the container interfaces, so the Docker host and any
  container joined to that Docker network can reach it directly. The token
  protects against untrusted LAN clients, not against the host;
- every request must send `Authorization: Bearer <OD_LAN_TOKEN>`; the gateway
  answers `401` otherwise and compares the token in constant time;
- the LAN service never mounts `opencode-auth`, and it uses its own
  `./data-lan` directory, so it is an independent instance with its own
  credentials (`docker exec -it open-design-lan bash`, then `opencode auth login`);
- `OD_LAN_MODE=1` makes the entrypoint exit with status `1` when
  `OD_LAN_TOKEN` is empty or missing, so the container never starts an
  unauthenticated daemon. Docker's restart policy retries the container, the
  port stays closed, and the logs show the startup error;
- the profile service runs next to the default one with its own `./data-lan`
  directory and host port, so selecting the profile does not disturb the
  loopback service.

Browsers cannot add a bearer header to a page load by themselves. Use the LAN
profile from a client that can send it, or put a reverse proxy in front that
injects the header after its own authentication. For interactive browser use,
prefer an encrypted tunnel or an authenticated HTTPS reverse proxy; do not
expose the gateway's plain HTTP port directly.

## HTTP LAN and crypto.randomUUID

Some browser APIs require a secure context. If Open Design frontend code calls
`crypto.randomUUID` and your browser blocks it over plain HTTP, prefer HTTPS.
Only patch upstream frontend code as a local operational workaround.
