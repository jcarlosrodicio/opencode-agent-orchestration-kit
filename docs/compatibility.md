# Compatibility

This document is the public compatibility contract for the kit. The canonical
Node.js engine is `^22.9.0 || ^24.0.0`. OAK 2 supports OpenCode 2 only, in the
range `>=2.6.0 <3.0.0`. OpenCode 1 is not supported: OAK 1.7 is the line for
it (see [OpenCode 1 retires in OAK 2.0.0](#opencode-1-retires-in-oak-200)).

## Status definitions

- **tested**: an exact version or environment for which the stated evidence is collected.
- **supported**: a maintained compatibility promise derived from boundary evidence.
- **experimental**: usable on a best-effort basis, without a release-blocking guarantee.
- **unsupported**: outside the maintained compatibility contract.

`tested` is not a superset of `supported`: `tested` records exact evidence,
while `supported` describes the maintained promise derived from that evidence.

## Matrix

<!-- compatibility-matrix:start -->
| Surface | Status | Contract |
|---|---|---|
| Node.js 22 | supported | 22.9.0 or newer within major 22; blocking CI |
| Node.js 24 | supported | major 24; blocking CI |
| Node.js 26 | experimental | non-blocking canary only |
| Node.js 20 and EOL/odd lines | unsupported | no release guarantee |
| OpenCode 2.6.0 | tested | minimum boundary in the blocking core smoke |
| OpenCode 2.6.4 | tested | pinned stable boundary in the blocking core and default-config smokes |
| OpenCode >=2.6.0 <3.0.0 | supported | boundary-tested compatibility promise; `oak install` and `oak upgrade` refuse any other version |
| OpenCode <2.6.0 (OpenCode 1 included) or >=3.0.0 | unsupported | requires a reviewed policy change; use OAK 1.7 for OpenCode 1 |
| `@opencode/plugin` 2.6.0 | tested | type-only pin in typecheck/v2; never installed with the harness |
| Ubuntu GitHub runner | tested | blocking Node 22 and 24 jobs |
| macOS GitHub runner | tested | blocking Node 24 job; runner details recorded |
| Other mainstream Linux/macOS environments | supported | Bash, Node, and OpenCode must support the host |
| WSL2 | experimental | recommended upstream path, no kit-owned runner |
| Native Windows | unsupported | Bash lifecycle wrappers have no native contract; direct `oak` commands are best-effort and do not provide POSIX-equivalent directory-entry fsync durability; the check harness accepts LF and CRLF Markdown frontmatter |
| Token usage plugin | experimental | the `oak-tui` sidebar loads in the default-config smoke; its session-tree figures are not stable API evidence |
| Open Design Docker adapter | experimental | optional pinned image inputs, no blocking integration smoke |
| Impeccable | experimental | optional externally installed skill |
<!-- compatibility-matrix:end -->

The default-config smoke checks that the starter declares no external plugins.
This does not change any integration status: Open Design, Impeccable, and the
token plugin remain experimental. The smaller supported core contract excludes
all three. Current immutable external
identifiers and their release labels live in
[the supply-chain policy](supply-chain.md).

## Versions

- **Minimum**: OpenCode 2.6.0, the oldest release this version was verified
  on: the boundary smokes, every agent's tool list and the refusals were
  measured there, and its plugins need nothing outside OpenCode. 2.6.0 also
  changed what agents are offered (session and automation tools on by
  default, Code Mode able to call direct tools, OpenTUI 0.9), so evidence from
  an earlier OpenCode 2 does not carry over.
- **Recommended**: OpenCode 2.6.4, the latest stable release when OAK 2.0.0 was
  prepared, and the pinned stable boundary.
- **Verified**: 2.6.0 and 2.6.4 run the boundary smokes; the agent tool lists
  were also measured on 2.6.1.
- **Not verified**: 2.6.3, and every release after 2.6.4. They are inside the
  supported range, which is a promise to fix what breaks, not evidence. 2.6.2
  exists only as a library (`@opencode/plugin`); there is no 2.6.2 binary.

`oak install` and `oak upgrade` read `opencode --version` from the first
`opencode` on `PATH`, before they change anything. They refuse OpenCode 1, any
release outside the range, and an OpenCode whose version they cannot read,
`--dry-run` and `--force` included. A shell alias or function named `opencode`
is not seen. `oak rollback` and `oak uninstall` do not ask.

## OpenCode 1 retires in OAK 2.0.0

OAK 2.0.0 removes the OpenCode 1 runtime. OAK 1.7 stays available for
OpenCode 1:

- `npm install --global opencode-agent-orchestration-kit@1` installs it.
- For six months from the publication of OAK 2.0.0 it receives fixes for
  confirmed high and critical vulnerabilities only. It gets no features and is
  not adapted to new OpenCode releases.
- OAK 1.7 also runs on OpenCode 2, so you can upgrade OpenCode first and OAK
  afterwards. [Moving to OAK 2](opencode-v2.md#moving-from-oak-17) lists the
  steps.

## OpenCode 2 differences

Known differences that affect the kit are listed in
[OpenCode 2 runtime](opencode-v2.md#known-differences): per-agent
`temperature` is ignored, the CLI plugin configuration lives in the global
`cli.json`, and OpenCode 2 renames `task` to `subagent` and `bash` to `shell`.

## Exact dependency pins

The kit installs no npm dependencies. OpenCode provides `solid-js` and
OpenTUI to the plugins it loads. The type workspace pins the versions the
plugins are checked against:

| Dependency | Exact pin |
|---|---|
| `@opencode/plugin` | `2.6.0` |
| `@opentui/core` | `0.9.18` |
| `@opentui/solid` | `0.9.18` |
| `solid-js` | `1.9.17` |

## Evidence as of 2026-12-19

### Local evidence

Recorded on macOS (arm64) with Node.js 24.14.1, OpenCode binaries installed
from npm into a scratch directory, a scripted model provider on loopback, an
isolated `HOME` and XDG directories, and external network blocked:

- `scripts/first-session-smoke.mjs` on 2.6.0 and 2.6.4: the packed kit
  installs with `oak install` into the default and a custom config directory,
  `lead` and `developer` load their skills, read an ordinary file, are refused
  `.env` without approval, and every scripted shell call resolves under
  `--auto` as `runtime-permission-policy.mjs` says.
- The tools each agent is offered, measured on 2.6.0, 2.6.1 and 2.6.4: see
  [what the agent permissions guarantee](security.md#what-the-agent-permissions-guarantee).
- The `oak-tui` sidebar and mission toast in a real terminal on 2.6.0 and 2.6.4,
  without `opencode/package.json` or `node_modules`.

This evidence confirms the committed contract on one machine; it is not
evidence that every remote runner combination passed.

### Blocking CI policy

The release-blocking policy requires Ubuntu jobs on Node.js 22 and 24, a macOS
job on Node.js 24, the `typecheck` job, core OpenCode smokes at both `2.6.0`
and `2.6.4`, and a default-config smoke at `2.6.4`. Core evidence loads the
working-tree harness from an isolated copy with its external plugin list
empty. It therefore covers the maintained OpenCode boundary without Open
Design service access or Impeccable.

The default-config smoke instead packs the npm artifact, extracts that local
tarball and loads the unmodified starter configuration. It requires the four
kit plugins (`oak.mission-runtime`, `oak.open-design`,
`oak.shell-export-guard`, `oak.tui`) to become active, and runs
`oc-switch --check-catalog` against the same binary. This release-blocking
default check preserves the shipped starter behavior; it does not promote the
token plugin from `experimental` and does not extend the core compatibility
promise to it.

These combinations remain policy statements until their remote jobs record
results. This document does not claim that the remote matrix has passed.

The direct `oak check` harness normalizes Markdown frontmatter line endings, so
native Windows CRLF checkouts do not produce false missing-frontmatter errors.
This does not extend the native Windows contract to the Bash lifecycle
wrappers or restore POSIX-equivalent directory-entry fsync durability.

Node.js 26 and OpenCode `latest` run in core mode as non-blocking canaries. A
failed canary is an early warning, not proof that the supported range has
failed and not a release blocker by itself. Maintainers must inspect the
failure and decide whether to fix the kit, revise this contract through review,
or wait for an upstream correction.

## Promoting a stable boundary

To promote a canary version, update `stable_tested` in `compatibility.json`, run
both the minimum and stable boundary smokes, update this document and related
surfaces, and submit the change for review. Canary jobs are read-only evidence:
they must never rewrite `compatibility.json` or documentation automatically.

## Scope

This matrix covers the kit, its declared runtime boundaries, and the listed
optional integrations. Model-provider compatibility, credentials, quotas, and
provider-specific model behavior are outside its scope.

### Direct Windows check

The direct `oak check` skill-registry generator resolves the user home through
Node's platform API, so it does not require `HOME` to be defined in a native
Windows shell. This does not extend the native Windows contract to the Bash
lifecycle wrappers or restore POSIX-equivalent directory-entry fsync durability.
