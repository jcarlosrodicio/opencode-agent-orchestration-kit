# Change report - norma-adaptive-verification (OAK 1.5.0)

## Identity

- Base: `master` at `761045c` (OAK 1.4.0).
- Verified tree: `49424f9808607bf71f5664dd86c37515b434f1f1` (Norma stamp in `.harness/stamp`).
- Runner: Norma 0.30.0 (`scripts/harness/VERSION`).
- Profile: `full`. `verify --explain` selects FULL because `.githooks/pre-commit`
  is a mandatory trigger; the impact map cannot narrow this change anyway,
  because the base does not contain it yet.

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --full` (contract-check + every suite + selector test) | 1519/1519 + 11/11, 138 s |
| `npm run typecheck`, `npm run typecheck:v2` | passed |
| `npm run dependency-audit`, `npm run dependency-signature-audit` | 0 vulnerabilities; 112 verified signatures |
| `npm run installation-smoke` | passed |
| `npm run package-smoke` | passed; 1.5.0 tarball, no `scripts/harness/` or `docs/harness/` |

Together these cover the `check:release` contract on this tree. Raw logs stay
under the ignored `.harness/` directory.

## Runtime verification

- `oak verify plan|verify|inspect` were run against a temporary project with
  real Norma 0.30.0 and an explicit opt-in. `scoped` passed and the stamp tree
  matched `HEAD`. Editing a verified file made `inspect` return
  `verification_stale`.
- `oak install --dry-run` did not create its target.
- Loops rooted in a monorepo package were exercised with and without a base
  policy (deliver and loop-state tests).

## Measurements

Baseline 1.4.0: 1405 tests, every PR ran the whole suite on 3 CI runners.

The 1519 tests are partitioned into nine use-case groups (each suite belongs to
exactly one group). Each group was run alone on an M1 Mac:

| Group | Tests | Time |
|---|---:|---:|
| docs | 18 | 2 s |
| harness | 196 | 41 s |
| open-design | 84 | 1 s |
| cli | 67 | <1 s |
| runtime | 70 | 4 s |
| delivery | 432 | 49 s |
| install | 287 | 97 s |
| security | 169 | 1 s |
| cross | 196 | 10 s |
| full | 1519 | 138 s |

A documentation-only change runs the static gates (`contract-check`, about
2 s) instead of the full suite. An Open Design, CLI or security change runs
under 7 % of the suite in about 1 s. The suite grew by 114 tests. These are
new negative cases for evidence, policy authority and delivery. No test was
removed for being slow.

## Independent review

A fresh Opus reviewer did three rounds. The original three blockers were
resolved: one base resolver, verification and review measured on different
trees, and obligations a project could not meet. The review then found two
more blockers, each reproduced with a failing test first:

- A loop rooted in a monorepo subdirectory could not complete.
- In such a loop, the evidence tree never matched the reviewed tree.

Also fixed:

- The review brief defaulted to an empty `HEAD` range.
- `attest-review` did not recheck the evidence.
- An untracked file named like a glob could drop tracked content from the tree
  identity.

The final round reported no open blockers.

## Accepted limitations

- The base is read from local refs. A stale or rewritten
  `origin/<default>` is not detected locally. The pull request's required
  checks and human review remain the boundary (`docs/cli.md`, "Limits of local
  evidence").
- A runner upgrade, or a repair of an invalid base policy, fails closed and is
  delivered as an owner change.
- Stamps and attestations detect drift; they are not a security boundary against
  a hostile agent.
- Windows takes the manual full path for a Norma policy; that branch is not
  exercised on this machine.
- Remote CI still runs on every pull request. It is retired only after this
  policy is on `master` and the owner validates the local gate.
