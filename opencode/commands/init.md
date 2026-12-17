---
description: "Calibrate the current repo: detect stack, tests, conventions, and persist reusable PROJECT_CONTEXT.md."
agent: lead
---

# /init

Contract: `lead` runs lightweight repository calibration and delegates saving the context.

## Init/context policy

1. Confirm `cwd` and target repository.
2. Detect stack, test runner, conventions, and tooling from config-file signals.
3. Optionally ask user preferences such as interactive mode, context-file location, or review budget.
4. Read `oak verify plan --root .` and record `verification: norma | policy | manual`
   following "Verification Configuration Detection" below. A detected
   runner alone does not activate verification. Report blocked plans.
5. Delegate one write to `developer`: the complete content of `PROJECT_CONTEXT.md`
   at the repo root, or `docs/ai/project-context.md` if the user prefers. `lead`
   cannot edit files.
6. Return detection summary, confidence, and next action.

## Criteria

- `/init` is idempotent: rewrite without duplicating sections.
- Detection is based on real config files, not guesses.
- Ambiguous items are marked `unknown` or confidence `low`.
- Do not mutate project files except the context file.
- If `PROJECT_CONTEXT.md` already exists, overwrite it with updated detection.
- Strict TDD is recommended, advisory only, when tests are detected with high confidence.
- `test_select` (an optional convenience command that names the tests a change
  needs) is recorded only from a high-confidence signal in the
  detection rules below, otherwise `unknown`. It is used
  only in `manual` verification mode and is never a second selector beside a
  Norma runner or a `.opencode/verification.json` policy.
  `full_suite_paths` is left for the user to fill: paths where any change needs
  the full suite.
- The generated file is compact, about 80 lines max, markdown bullet-list, optimized for agent reading.
- The generated context file is a versioned artifact: it is committed before the
  verification and review of the change that produced it ("Verification
  ordering" in `oak-contracts`). `init` itself writes only that file.

## Detection rules

### Stack Detection

| Signal File | Detected Stack |
| --- | --- |
| `package.json` | Node.js |
| `pnpm-lock.yaml` / `pnpm-workspace.yaml` | pnpm |
| `yarn.lock` | Yarn |
| `package-lock.json` | npm |
| `turbo.json` | Turborepo |
| `nx.json` | Nx |
| `tsconfig.json` | TypeScript |
| `next.config.*` | Next.js |
| `vite.config.*` | Vite |
| `astro.config.*` | Astro |
| `nuxt.config.*` | Nuxt |
| `svelte.config.*` | Svelte/SvelteKit |
| `angular.json` | Angular |
| `go.mod` | Go |
| `Cargo.toml` | Rust |
| `pyproject.toml` | Python |
| `poetry.lock` | Poetry |
| `uv.lock` | uv |
| `requirements.txt` | Python deps |
| `manage.py` | Django signal |
| `Gemfile` | Ruby |
| `composer.json` | PHP |
| `pom.xml` / `build.gradle*` | Java/Kotlin |
| `Dockerfile` | Containerization |

### Test Capability Detection

#### Node.js
Priority:
1. `vitest.config.*` or `vitest` in deps → Vitest
2. `jest.config.*` or `jest` in deps → Jest
3. `playwright.config.*` or `@playwright/test` → Playwright
4. `cypress.config.*` or `cypress` in deps → Cypress

Command inference:
1. `package.json` scripts: `test`, `test:unit`, `test:ci`
2. Package-manager-prefixed: `pnpm test`, `npm test`, `yarn test`

Selective command (`test_select` in the context file), recorded only from a
high-confidence signal and used only in `manual` verification mode, otherwise
`unknown`:
- Vitest → `npx vitest related --run <paths>`
- Jest → `npx jest --findRelatedTests <paths>`
- Nx → `npx nx affected -t test --base=<base>`

#### Python
1. `pytest.ini`, `conftest.py`, `[tool.pytest]` → pytest
2. `tox.ini` → tox
3. `noxfile.py` → nox

Command: `pytest` or `python -m pytest`

#### Go
- `go.mod` present → `go test ./...`

#### Rust
- `Cargo.toml` → `cargo test`

#### Java/Kotlin
- `pom.xml` → `mvn test`
- `build.gradle*` → `gradle test` or `./gradlew test`

### Verification Configuration Detection

Read the base commit, the same way `oak verify plan --root .` does, and record
exactly one mode with the file that decided it. The working tree never decides:

1. **Norma** - the base `.opencode/verification.json` is exactly
   `{"version":1,"runner":"norma"}`, and the base carries
   `scripts/harness/verify` with a `scripts/harness/VERSION` of 0.30.x. Its
   runner is the only selector. A runner and a `VERSION` on disk are a
   capability, not authorization: without the committed opt-in the mode is
   `manual`.
2. **Policy** - the base `.opencode/verification.json` is a native version 1 map
   (`version`, `checks`, `full`, `use_cases`, `map`).
3. **Manual** - no policy at the base, including the introduction of one.

Do not create a policy, enable a parallel selector or write `.harness/` during
detection, and do not run the project's verification. Keep `.harness/`,
`.opencode/loops/` and `.opencode/runs/` ignored and untracked. Record the mode,
the limitations and any blocker.

### Convention Detection

| Signal | Detected |
| --- | --- |
| `eslint.config.*`, `.eslintrc*` | ESLint |
| `.prettierrc*` | Prettier |
| `biome.json` | Biome |
| `ruff.toml`, `[tool.ruff]` | Ruff |
| `mypy.ini`, `[tool.mypy]` | mypy |
| `pyrightconfig.json` | pyright |
| `.golangci.*` | golangci-lint |
| `rustfmt.toml` | rustfmt |

### Confidence Model

- `high`: explicit config file found with clear signals
- `medium`: inferred from related files but no direct config
- `low`: weak signal, multiple possibilities
- `unknown`: no signal found — record as `unknown`, do not guess

### Precedence

When multiple signals conflict:
1. Explicit tool config wins over implicit deps
2. Lock file wins over bare config
3. Package manager scripts win over direct runner invocation

## Result Contract

- `status`: pass | needs_changes | blocked
- `summary`: short summary of what was detected
- `artifacts`: path of the written file
- `next_recommended`: next step
- `risks`: low-confidence detections or unknowns
