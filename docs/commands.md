# Commands

- `/feature`: full feature orchestration.
- `/plan`: research, implementation-ready spec, and reviewer pass with no implementation.
- `/scope`: research plus scoped spec, no implementation.
- `/loop`: explicitly approved, resumable developer-review loop with durable state and bounded iterations.
- `/autonomous`: explicitly requested developer-review cycle with deterministic validation and a one-to-six iteration budget that ends at an open pull request through `oak deliver`; it never merges, deploys, releases or publishes.
- `/mvp-spec`: strict MVP spec with small tasks and clear out of scope.
- `/design`: design via PRODUCT.md/DESIGN.md, optional Impeccable, and Open Design.
- `/research`: direct researcher task.
- `/spec`: direct specifier task.
- `/implement`: direct developer task for approved work.
- `/test`: focused validation or test-driven bug reproduction through `developer`.
- `/code-simplify`: bounded behavior-preserving simplification through `developer`.
- `/review`: direct reviewer task for current diff.
- `/evolve`: optional AHE harness evolution flow.

- `/review-preflight`: prepares the review workspace without calling a reviewer.
- `/review-orchestrated`: partial findings from focused reviewers.
- `/loop-status`: the state of a loop, read-only.
- `/init`: project context for the workflow.

## Examples

```text
/feature Create onboarding with plan selection and welcome screen

/plan Add a dry-run flag to the harness check without implementing it yet

/scope Research Stripe Checkout integration and generate an MVP spec

/loop Add request retries with focused tests and independent review

/loop resume request-retries

/mvp-spec Email notifications when an agent finishes a task

/design Read PRODUCT.md and DESIGN.md, create an editable Open Design project, and generate a first version

/test Reproduce the checkout regression with a focused test

/code-simplify Simplify the parser branch without changing behavior
```

Detailed command contracts live in `opencode/docs/ai/harness/commands.md`.
