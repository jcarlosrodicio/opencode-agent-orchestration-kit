# Quickstart

## 1. Configure models

```bash
cp env.example .env
source .env
export OPENCODE_CONFIG_DIR="$PWD/opencode"
opencode auth login
opencode
```

## 2. Try scope

```text
/scope Research whether this repo should use Stripe Checkout or Payment Element and produce an MVP spec
```

Expected flow: researcher -> scoper synthesis -> specifier.

## 3. Try plan

```text
/plan Add a dry-run flag to the harness check without implementing it yet
```

Expected flow: lead -> researcher -> specifier -> reviewer, with no implementation.

## 4. Try bounded direct routing

```text
Change the Settings heading to Account settings and run the smallest relevant validation.
```

Expected flow: lead chooses the direct path and delegates the small change to developer. No full feature orchestration.

## 5. Try design (optional)

Needs a running Open Design, its base URL and the tool dependencies:

```bash
export OPEN_DESIGN_URL="https://open-design.example.com"
(cd opencode && npm ci --ignore-scripts)
```

```text
/design Read PRODUCT.md and DESIGN.md, create an editable Open Design project for onboarding, and return the URL
```

Expected flow: designer checks docs, optionally uses Impeccable, then uses Open Design.

## 6. Try feature

```text
/feature Add a small settings page with a saved theme preference
```

Expected flow: lead decides research/design needs, then specifier -> developer -> reviewer.

## 7. Validate the harness

```bash
node scripts/version.mjs
npm run check:version
npm run check
```

The check validates the contracts and runs every bundled `node:test` suite. Use
`npm run check:quick` for the contract-only path or `npm run check:release` for
the dependency install, typecheck, audit, and installation smoke used for
release readiness. It verifies dependency audits/signatures and smokes the
exact package artifact; it never publishes. Artifact publication and GitHub
Release upload require separate authorization and follow
[the supply-chain runbook](supply-chain.md).

For an explicitly planned release tag, validate it locally with
`node scripts/version.mjs --check-tag v1.5.1`. This check does not create,
push, or publish the tag or a hosted release.
