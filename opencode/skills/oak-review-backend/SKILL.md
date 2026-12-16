---
name: oak-review-backend
description: Backend review profiles. Load with code-review-and-quality when the diff touches server, worker, persistence or backend API code.
phase: review
domains:
  - review
  - backend
stacks:
  - any
allowed_agents:
  - reviewer
  - lead
surfaces:
  - diff-review
skill_source: built-in
origin: null
status: active
---

# OAK Backend Review Profiles

Two profiles of the canonical policy in `code-review-and-quality`. The first is
generic; the second applies only under its own activation rule.

## Backend Review Profile

### Activation

Activate for server-side code, workers, consumers, scheduled jobs, persistence,
or backend-facing contracts. This profile is architecture-neutral. It does not
require DDD, CQRS, hexagonal layers, repositories, aggregates, or particular
folder names.

### Questions

- Are untrusted inputs validated at the boundary and translated into stable
  application/business types?
- Does every operation enforce authentication, authorization, tenant/owner
  isolation, and least privilege where applicable?
- Are transactions and consistency boundaries correct across writes, events,
  caches, and retries?
- Can retries, duplicate messages, concurrent requests, or partial failures
  duplicate effects or corrupt state?
- Are database queries parameterized, bounded, ordered, and free of obvious
  N+1 or lock-contention regressions?
- Are errors mapped deliberately without leaking secrets or infrastructure
  details?
- Are public API/event/schema changes traced to known consumers?
- Will logs, metrics, and traces make important runtime failures attributable
  without exposing sensitive data?

### Required Evidence By Risk

- Pure policy: focused unit tests and static analysis.
- Database/adapters: relevant integration tests against realistic semantics.
- Concurrency/idempotency: repeat or parallel-path regression evidence.
- Public contracts: producer/schema/consumer trace and compatibility checks.
- Security boundaries: negative authorization/input tests.
- Performance-sensitive IO: query plan, measurement, or bounded-operation proof
  proportional to the claim.

### Typical Blocking Findings

- Introduced authorization bypass or cross-tenant access.
- Transaction boundary that can persist partial state or publish an impossible
  fact.
- Duplicate effects under a plausible retry or concurrent request.
- Unbounded query/list operation on a production path.
- Introduced breaking contract with a known consumer left incompatible.
- Business or consistency rule placed where the project's architecture cannot
  enforce or test it safely.

### Non-blocking Or Contextual Findings

- Pre-existing architectural debt not worsened by the diff.
- Alternative naming or layering preferences unsupported by project rules.
- Performance speculation without a plausible hot path or evidence.
- DDD/CQRS recommendations when the strict backend profile is not active.

## Declared Clean DDD CQRS Backend Profile

### Activation

Activate only when the task, applicable instructions, ADR, specification, or
architecture documentation explicitly declares Clean Architecture, DDD,
hexagonal architecture, and/or CQRS. Apply only the declared parts. Layout
alone does not activate this profile.

Local declarations and canonical examples control exact vocabulary, package
structure, naming, HTTP conventions, migration practices, and tactical DDD
depth.

### Questions

- Do dependencies point toward the declared domain/application core?
- Can domain rules run without framework, ORM, HTTP, broker, storage, or UI
  startup?
- Are business invariants owned by the declared aggregate/entity/value-object
  boundaries instead of controllers or adapters?
- Do application/use-case handlers orchestrate policy through declared ports
  rather than constructing infrastructure clients?
- If CQRS is declared, do writes use the domain model and reads use the
  project's declared projection path without leaking write-side rules?
- Are adapters thin translations, and are ORM/transport types prevented from
  becoming domain or public-contract types?
- Are domain events, public events, mappings, and known consumers propagated
  through the complete declared chain?
- If atomic state plus message publication is required, does the change preserve
  the declared outbox or equivalent guarantee?
- Are bounded contexts protected by explicit translations rather than shared
  mutable models?

### Required Evidence By Risk

- Domain rules: pure unit tests with no framework boot.
- Use cases: port doubles or in-memory fakes following local convention.
- Adapters: contract/integration tests for the declared port behavior.
- Dependency direction: architecture/import-rule checks when the project has
  them, otherwise direct import evidence.
- Events/contracts: mapping and known-consumer compatibility evidence.

### Typical Blocking Findings

- Newly introduced outer-layer dependency in a declared inner layer.
- Business invariant bypassed or moved into a transport/persistence adapter.
- Use case coupled directly to an ORM, broker, HTTP client, or framework type
  contrary to the declared architecture.
- Public contract exposing an internal domain/persistence model contrary to the
  declared anti-corruption boundary.
- Declared write/read or event-publication guarantee broken by the diff.

### Non-blocking Or Contextual Findings

- Pre-existing dependency violations not worsened or required by the change.
- Missing tactical DDD building blocks the project does not declare.
- Preferences for value objects, repository names, controllers, or package
  layout that conflict with the project's canonical example.
- A migration toward this profile when the task only requested a safe local
  change.
