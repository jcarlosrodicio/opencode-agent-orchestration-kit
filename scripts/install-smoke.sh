#!/usr/bin/env bash
set -euo pipefail

root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
smoke_parent="${TMPDIR:-/tmp}"
smoke_parent="${smoke_parent%/}"
smoke_root="$(mktemp -d "$smoke_parent/oak-install-smoke.XXXXXX")"
target="$smoke_root/opencode"

cleanup() {
  case "$smoke_root" in
    "$smoke_parent"/oak-install-smoke.*) rm -rf -- "$smoke_root" ;;
    *) echo "Refusing unsafe smoke cleanup: $smoke_root" >&2; return 1 ;;
  esac
}
trap cleanup EXIT

# install and upgrade read `opencode --version` first: give them the minimum OpenCode 2.
fake_bin="$smoke_root/bin"
mkdir -p "$fake_bin"
cat >"$fake_bin/opencode" <<'SH'
#!/usr/bin/env bash
test "$#" -eq 1
test "$1" = "--version"
printf '%s\n' "${OAK_SMOKE_OPENCODE_VERSION:-opencode v2.6.0}"
SH
chmod 755 "$fake_bin/opencode"
export PATH="$fake_bin:$PATH"

cd "$root"
expected_version="$(node -p "require('./package.json').version")"

# OpenCode 1 is refused before anything is written.
refused_target="$smoke_root/refused"
if refused_output="$(OAK_SMOKE_OPENCODE_VERSION=1.19.6 ./install.sh --target "$refused_target" 2>&1)"; then
  echo "install accepted OpenCode 1" >&2
  exit 1
fi
grep -q 'OpenCode 1.19.6 is OpenCode 1' <<<"$refused_output"
test ! -e "$refused_target"
expected_line="opencode-agent-orchestration-kit $expected_version"

mkdir -p "$target"
printf '%s\n' '{"default_agent":"lead"}' > "$target/opencode.json"

for wrapper in install.sh upgrade.sh doctor.sh uninstall.sh rollback.sh; do
  test "$("./$wrapper" --version)" = "$expected_line"
done

node --input-type=module - "$root/opencode" "$target" <<'NODE'
import { createInstallationManager } from "./scripts/manage-installation.mjs"
const [, , sourceRoot, targetRoot] = process.argv
const result = await createInstallationManager({
  sourceRoot,
  versionProvider: () => "1.0.26",
  releaseProvenance: null,
}).run("install", { targetRoot })
if (result.exitCode !== 0) throw result.error ?? new Error("smoke install failed")
NODE

test -f "$target/AGENTS.md"
test -f "$target/opencode.json"
test -f "$target/scripts/check-harness.mjs"
test -f "$target/.oak/manifest.json"
test -f "$target/.oak/rollback/transaction.json"
test "$(cat "$target/opencode.json")" = '{"default_agent":"lead"}'

node --input-type=module - "$target" <<'NODE'
import fs from "node:fs"
import path from "node:path"
const target = process.argv[2]
const manifest = JSON.parse(fs.readFileSync(path.join(target, ".oak", "manifest.json"), "utf8"))
const rollback = JSON.parse(fs.readFileSync(path.join(target, ".oak", "rollback", "transaction.json"), "utf8"))
if (manifest.kit_version !== "1.0.26") throw new Error("initial manifest version mismatch")
if (rollback.previous_manifest !== null || rollback.next_manifest?.kit_version !== "1.0.26") {
  throw new Error("initial rollback snapshot version mismatch")
}
NODE

manifest_before="$(shasum -a 256 "$target/.oak/manifest.json" | awk '{print $1}')"
./upgrade.sh --dry-run --target "$target" >/dev/null
manifest_after="$(shasum -a 256 "$target/.oak/manifest.json" | awk '{print $1}')"
test "$manifest_before" = "$manifest_after"

./upgrade.sh --target "$target" >/dev/null
node --input-type=module - "$target" "$expected_version" <<'NODE'
import fs from "node:fs"
import path from "node:path"
const [, , target, expected] = process.argv
const manifest = JSON.parse(fs.readFileSync(path.join(target, ".oak", "manifest.json"), "utf8"))
const rollback = JSON.parse(fs.readFileSync(path.join(target, ".oak", "rollback", "transaction.json"), "utf8"))
if (manifest.kit_version !== expected) throw new Error("upgraded manifest version mismatch")
if (rollback.previous_manifest?.kit_version !== "1.0.26" || rollback.next_manifest?.kit_version !== expected) {
  throw new Error("upgrade snapshot version mismatch")
}
if (process.env.OAK_RELEASE_SOURCE_COMMIT) {
  const provenance = manifest.release_provenance
  if (!provenance
    || provenance.source_commit !== process.env.OAK_RELEASE_SOURCE_COMMIT
    || provenance.public_commit !== process.env.OAK_RELEASE_PUBLIC_COMMIT
    || provenance.kit_version !== expected
    || provenance.payload_sha256 !== manifest.payload_sha256
    || provenance.payload_sha256 !== process.env.OAK_RELEASE_PAYLOAD_SHA256
    || provenance.checks_result !== process.env.OAK_RELEASE_CHECKS_RESULT) {
    throw new Error("release provenance mismatch")
  }
}
NODE

./uninstall.sh --yes --target "$target" >/dev/null
test ! -e "$target/AGENTS.md"
test ! -e "$target/.oak/manifest.json"
test -f "$target/.oak/rollback/transaction.json"

node --input-type=module - "$target" "$expected_version" <<'NODE'
import fs from "node:fs"
import path from "node:path"
const [, , target, expected] = process.argv
const rollback = JSON.parse(fs.readFileSync(path.join(target, ".oak", "rollback", "transaction.json"), "utf8"))
if (rollback.previous_manifest?.kit_version !== expected || rollback.next_manifest !== null) {
  throw new Error("uninstall snapshot version mismatch")
}
NODE

./rollback.sh --target "$target" >/dev/null
test -f "$target/AGENTS.md"
test -f "$target/.oak/manifest.json"
node --input-type=module - "$target" "$expected_version" <<'NODE'
import fs from "node:fs"
import path from "node:path"
const [, , target, expected] = process.argv
const manifest = JSON.parse(fs.readFileSync(path.join(target, ".oak", "manifest.json"), "utf8"))
if (manifest.kit_version !== expected) throw new Error("rollback-restored manifest version mismatch")
NODE

if find "$smoke_root" -maxdepth 1 -name "$(basename "$target").backup.*" -print -quit | grep -q .; then
  echo "Unexpected sibling backup directory" >&2
  exit 1
fi

(
  cd "$target"
  node scripts/check-harness.mjs
)

node scripts/oak.mjs check --target "$target"
node scripts/oak.mjs replay >/dev/null

doctor_output="$(./doctor.sh --target "$target")"
grep -q '^doctor: healthy;' <<<"$doctor_output"
for check in \
  opencode-version node-version dependencies installed-files file-drift \
  required-configuration optional-plugins plugin-entries permissions \
  agent-permissions executable-scripts oak-command skill-registry compatibility legacy-residue
do
  grep -Eq "^\[(pass|info|not-applicable)\] $check:" <<<"$doctor_output"
done
grep -Eq '^\[pass\] plugin-entries:' <<<"$doctor_output"
grep -Eq '^summary: .*action-required=0 ' <<<"$doctor_output"

echo "installation smoke ok"
