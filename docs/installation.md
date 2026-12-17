# Installation lifecycle

Prerequisites include Node.js `^22.9.0 || ^24.0.0` and npm. See the
[compatibility matrix](compatibility.md) for supported OpenCode versions,
platform status, exact integration pins, and evidence.
OpenCode 2 (`>=2.0.18 <3.0.0`) is supported experimentally; see
[OpenCode 2 support](opencode-v2.md).

## Install the published CLI package

The npm package exposes the dependency-free `oak` lifecycle CLI and the
`oc-switch` model selector:

```bash
npm install --global opencode-agent-orchestration-kit
oak version
oak install --dry-run
oak install
```

`npm install` does not mutate OpenCode configuration: the package declares no
`preinstall`, `install`, or `postinstall` lifecycle script. `oak install`
remains an explicit operation with the ownership, collision, backup, and
rollback rules documented below.

On native Windows, direct `oak` commands are best-effort: regular-file fsync is
retained, but directory-entry durability cannot match the POSIX protocol. The
Bash lifecycle wrappers remain unsupported; use WSL2 for the supported wrapper
path.

Installing from a cloned checkout remains supported through `./install.sh` or
`npm install --global .` followed by `oak install`.

## Test without a global install

This loads the kit from a checkout and leaves your own configuration alone:

```bash
git clone https://github.com/jcarlosrodicio/opencode-agent-orchestration-kit.git
cd opencode-agent-orchestration-kit
export OPENCODE_CONFIG_DIR="$PWD/opencode"
opencode
```

The agents call `oak` by name in the longer flows, so those also need the
command on `PATH`: `npm install --global .`

## Target selection

Every lifecycle command resolves its target in the same order:

1. `--target PATH`;
2. a non-empty `OPENCODE_CONFIG_DIR`;
3. `$HOME/.config/opencode`.

An explicitly empty configured value or missing required `HOME` is invalid. Argument values are literal, so `~` is not shell-expanded by the manager.

## Commands

```text
./install.sh [--dry-run] [--force] [--target PATH]
./upgrade.sh [--dry-run] [--keep FILE]... [--target PATH]
./doctor.sh [--accept-preserved PATH] [--target PATH]
./uninstall.sh [--dry-run] [--yes] [--target PATH]
./rollback.sh [--dry-run] [--target PATH]
```

Each wrapper also accepts `--version` by itself. It prints the same identity as
`node scripts/version.mjs`; combining `--version` with another argument is an
invalid invocation.

Start mutating workflows with the corresponding `--dry-run`. A preview computes the complete plan and performs zero writes: it creates no target, `.oak`, lock, manifest, journal, or backup. Apply recomputes the plan after acquiring the lock; a changed fingerprint aborts.

## Ownership and protected files

Managed state is stored under `TARGET/.oak/`. `manifest.json` lists only kit-owned files and source-overlapping files deliberately preserved as user-owned. Arbitrary target files and `node_modules` are never claimed.

These pre-existing root files remain user-owned by default when they differ:

```text
AGENTS.md
opencode.json
tui.json
package.json
package-lock.json
```

An exact initial match may be adopted without rewriting. A differing protected file is preserved with source and user baselines so `doctor` can report later changes. A legacy install with no manifest is treated as an initial install.

Initial `install --force` is narrow overwrite authorization for colliding regular files. It first stores exact bytes and modes in the rollback point. It cannot replace directories or symlinks, traverse unsafe paths, overwrite `.oak`, bypass locks/corrupt state, force an upgrade, or delete a user-modified file.

Release packages add a `release_provenance` block to the manifest: the source
and public commits, the kit version, the payload digest and a marker for the
checks that passed. It holds no path, provider setting or credential. A manifest
without it is valid.

## Version identity

The root `package.json` is the only editable kit-version source. `kit_version`
in a manifest identifies the kit release whose payload and ownership state it
describes. `schema_version` identifies the manifest format; the two values are
independent. Every complete previous or next manifest snapshot records a
canonical stable `kit_version`.

Use these read-only checks from the repository root:

```bash
node scripts/version.mjs
npm run check:version
node scripts/version.mjs --check-tag v1.0.33
```

The tag check validates only the supplied value. It does not inspect the
network, create a tag, or publish a release.

## Upgrade and conflicts

`upgrade` requires a valid manifest. It may add new files, update unchanged owned files, remove unchanged obsolete owned files, and remove obsolete preserved metadata without touching user bytes.

The complete upgrade aborts before mutation for:

- modified or missing owned files;
- modified obsolete owned files;
- unowned collisions;
- unsafe paths, symlinks, or file/directory collisions;
- invalid manifest, journal, lock, or rollback state;
- a post-lock fingerprint change.

Version comparison is an additional pre-lock gate:

- source greater than installed: normal upgrade planning continues, including
  a manifest-only version transition when the payload is unchanged;
- equal version and equal payload: no-op;
- equal version and different payload: the complete upgrade is blocked with
  `same-version-different-payload`;
- source lower than installed: the complete upgrade is blocked with
  `source-older`; arbitrary downgrade is unsupported.

Preserved user changes and pending protected-file merges are warnings, not authorization to overwrite those paths.

### Keep a kit file you changed

An upgrade stops when you have edited a kit file, such as an agent, and names
it. `--keep` upgrades everything else and leaves that file as it is, byte for
byte:

```bash
oak upgrade --dry-run --keep agents/designer.md
oak upgrade --keep agents/designer.md --keep agents/reviewer.md
```

- Name each file; there is no option to keep them all. A file you did not name
  still stops the upgrade, and nothing is written.
- Only a kit file with changes, or a file of yours where the new version
  installs one, can be kept. Symlinks and paths outside the kit are refused.
- The file becomes yours: later upgrades leave it alone without `--keep`, and
  `oak uninstall` does not delete it. `oak rollback` restores the previous
  ownership too.
- When the kit changes a file you keep, `oak upgrade` and `oak doctor` say so
  until you merge the change and
  [acknowledge it](#doctor-and-preserved-merge-acknowledgement). OAK does not
  merge for you.
- To go back to the kit's file, copy it over yours and run `oak upgrade`.

A kept agent does not receive the kit's fixes. If it allows something this
version refuses to its role, `oak doctor` reports `agent-permissions` with the
file and the rule, `oak check` fails, and the installation is not healthy until
you merge it.

Do not add `permissions`, `request`, `system` or `disabled` to an agent of the
kit: OpenCode 2 then ignores its whole `permission` block. `oak doctor` reports
it.

### A configuration OAK did not install

A copy or a fork of the kit has no `.oak/manifest.json`, so OAK does not know
which version each file comes from. `oak upgrade` does not apply to it, and
`oak install` finds a conflict in each file that differs. `oak install --force`
resolves them by replacing your files: only the next `oak rollback` brings them
back. To move without losing your changes:

```bash
oak install --target ./oak-compare
diff -ru ~/.config/opencode ./oak-compare
```

Then bring your changes to the new copy, or the kit's to yours. A copy
installed this way is managed from then on; point OpenCode at it with
`OPENCODE_CONFIG_DIR`, or put it in place of the old one after saving that.

## Doctor and preserved merge acknowledgement

Ordinary `doctor` is lock-free and read-only. Exit codes are:

- `0`: no finding requires action; informational and not-applicable findings are allowed;
- `1`: one or more findings require safe operator action, including incompatible
  runtimes, incomplete dependencies or configuration, owned drift, a pending
  merge, unsafe permissions, stale generated registries, legacy residue, stale
  locks, interrupted transactions, rollback conflicts, or cleanup residue;
- `2`: invalid invocation, corrupt/unknown state, unsafe path/symlink, structural collision, or a filesystem error that prevents safe analysis.

The human-readable report has a deterministic headline, fifteen ordered checks,
an immediate action beneath every `action-required` finding, and a final
summary. Check statuses are `pass`, `info`, `action-required`, or
`not-applicable`. The stable check order is `opencode-version`,
`node-version`, `dependencies`, `installed-files`, `file-drift`,
`required-configuration`, `optional-plugins`, `plugin-entries`, `permissions`,
`agent-permissions`, `executable-scripts`, `oak-command`, `skill-registry`,
`compatibility`, and `legacy-residue`.

`permissions` is about file modes. `agent-permissions` is about what each agent
may do: it reads the agents that differ from the kit's and reports one that goes
beyond its role. It does not see rules added by another configuration layer, such
as `OPENCODE_CONFIG_CONTENT`. `oak-command` looks for `oak` on `PATH`, without
running it.

`plugin-entries` is `not-applicable` outside OpenCode 2. On OpenCode 2 it
inspects, without executing them, the local `./...` plugin references from
`opencode.json`, `tui.json` and `cli.json`, and the `plugins/` entry files that
OpenCode 2 will load. The legacy `plugin` key holds reference strings only; the
native OpenCode 2 `plugins` key holds reference strings or
`[reference, options]` tuples. The check reports a file whose default export has
neither `setup` nor `server`, a missing reference, or a directory that is not a
scanned plugin entry, as `action-required`. Findings name the entry's
repository-relative path, never an absolute path or its contents.

Exit codes follow the same split as the rest of this section. An invalid-JSON
`cli.json` becomes an actionable finding and the report still renders with exit
`1`. An invalid `opencode.json` or `tui.json`, a tuple under the legacy `plugin`
key, and filesystem errors (permission denied, symlink, non-regular file) for
any of these files stop the analysis with exit `2` and no report.

External pinned plugins are reported as `info` when they cannot be verified
offline; missing local plugin files are actionable. Ordinary doctor does not
run npm, access the network, inspect models, authentication, or caches, repair
files, delete legacy state, or adopt unmanaged files. It never prints
configuration contents, subprocess stderr, environment values, credentials, or
lifecycle backup bytes. Only the explicit `--accept-preserved` workflow below
can mutate state.

The report retains `sourceVersion`, `installedVersion`, and `versionState`.
The state is exactly one of:

- `not-installed`: manifest absent;
- `current`: version and payload match;
- `upgrade-available`: the local source checkout is newer;
- `source-older`: the local source checkout is older;
- `same-version-different-payload`: release identity contradicts payload;
- `invalid-version-state`: a present manifest or canonical source version is
  invalid.

`sourceVersion` is null only when the source identity is invalid.
`installedVersion` is null when the manifest is absent or cannot supply a valid
version. A present invalid manifest is never reported as `not-installed`.
Version state does not hide ownership drift, preserved-file warnings, locks,
transactions, rollback conflicts, or cleanup residue.

To record that one preserved file has been manually merged:

```bash
./doctor.sh --accept-preserved opencode.json
```

The command displays:

```text
ACK-PRESERVED <path> <target-sha256> <target-mode> <source-sha256> <source-mode>
```

Paste that exact line to stdin. Hashes are full lowercase SHA-256 values; modes are four octal digits. `yes`, the path alone, partial values, EOF, or any stale tuple cancels without persistent mutation. A valid acknowledgement updates only manifest baselines and acknowledgement metadata; it never changes file bytes, mode, ownership, or preservation reason. It is rollbackable.

## Uninstall

`uninstall` plans before prompting. It removes only `owned-unchanged` files and proven-empty directories. Modified, missing, preserved, and unrelated user files survive. `--yes` skips the confirmation only; it changes no ownership rule. The active manifest is removed after the planned file removals commit, while `.oak/rollback/` remains for one rollback.

## Rollback and interrupted recovery

`rollback` validates the current manifest presence/digest and every operation after-state before inverse writes. It restores exact previous bytes and modes, or only manifest ownership metadata for adoption, preservation, acknowledgement, and obsolete-preserved cleanup. A later user edit blocks rollback.

When `.oak/transaction.json` records an interrupted forward operation or rollback, `rollback` resumes its deterministic recovery instead of selecting another point. Backups for interrupted forward recovery are resolved only below `rollback.next/`; committed rollback uses only `rollback/`. A stale lock is replaced only when it matches the recoverable journal and its PID is no longer alive.

The manager retains one committed rollback generation. Post-commit `rollback.next/` or `rollback.previous/` directories are cleanup residue, never additional rollback choices.

Do not delete or edit `.oak` manually. Rollback backups may contain exact prior configuration bytes, including sensitive values, and are created with restrictive permissions.

An unpublished experimental manifest with `schema_version: 1` but no
`kit_version` has no automatic migration: `doctor` reports invalid state and
mutations fail closed. A developer repairing that experimental state must first
back up the complete target, inspect the exact `.oak` path and its recovery
artifacts, and only then explicitly remove that experimental `.oak` state and
reinstall. Never authorize broad deletion or invent a version for an invalid
manifest.

An older installation with no ownership manifest follows the normal initial
install path described in
[A configuration OAK did not install](#a-configuration-oak-did-not-install).

## After installation

```bash
opencode auth login
opencode models openai --refresh
```

Nothing else is required. The Open Design tools are the only part of the kit
that needs npm dependencies; without them those tools answer with this same
instruction and everything else works. To enable them:

```bash
(cd "${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}" && npm ci --ignore-scripts)
```

Use `npm ci --ignore-scripts` only when the target's shipped `package.json` and
`package-lock.json` remain intact. If either protected manifest was preserved
because it differs, review and merge required dependencies into the user-owned
manifests before choosing an install command; the kit lockfile does not control
that target.

If a protected `opencode.json` or `tui.json` was preserved, merge the relevant plugin entries manually and use `doctor --accept-preserved` only after reviewing the complete tuple.
