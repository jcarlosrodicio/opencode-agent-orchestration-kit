---
name: oak-review-frontend
description: Frontend review profiles. Load with code-review-and-quality when the diff touches UI, client state, navigation or client network code.
phase: review
domains:
  - review
  - frontend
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

# OAK Frontend Review Profiles

Two profiles of the canonical policy in `code-review-and-quality`. The first is
generic; the second applies only under its own activation rule.

## Frontend Review Profile

### Activation

Activate for web, mobile, desktop, UI components, client state, navigation,
local storage, client networking, or user-visible behavior. This profile is
framework-neutral and does not require a domain layer, repository pattern,
specific state manager, or feature-folder structure.

### Questions

- Does every async path represent loading, success, empty when meaningful, and
  error/retry behavior without impossible boolean combinations?
- Can double taps, repeated submits, stale responses, cancellation, navigation,
  or lifecycle changes duplicate effects or update disposed/stale UI?
- Is there one owned source of truth, with derived state instead of manual
  duplication?
- Does the UI expose correct semantics, focus/keyboard behavior, labels,
  contrast, text scaling, and assistive-technology behavior for the platform?
- Does it remain usable at applicable viewport sizes, orientations, input
  methods, and platform constraints?
- Are navigation, deep links, restoration, and back behavior correct when they
  are affected?
- Are user-visible strings, dates, numbers, currencies, pluralization, and RTL
  behavior handled through project localization conventions?
- Are secrets and authorization decisions kept out of the client security
  boundary, and is local sensitive data minimized/protected?
- Does the change introduce unnecessary rerenders, unbounded lists, main-thread
  work, oversized assets, layout shifts, or resource leaks?
- Is the real rendered behavior verified when static/component tests cannot
  prove it?

### Required Evidence By Risk

- State/domain logic: focused unit tests.
- Loading/error/empty/data UI: component or widget tests for affected states.
- Visual/layout change: runtime render, screenshot, or equivalent visual
  evidence at relevant sizes/themes.
- Interaction/navigation: runtime flow or integration evidence.
- Accessibility: semantic/focus checks plus manual/runtime evidence when tools
  cannot prove behavior.
- Remote/local contract changes: DTO/storage compatibility and upgrade path.
- Performance claim: profile/measurement before and after.

### Typical Blocking Findings

- New async flow with no reachable error state or recovery.
- Duplicate submission or stale-response race with real user-visible effects.
- Inaccessible primary action, missing semantics, broken focus, or unreadable
  content introduced by the change.
- Visual change not verified in a runtime where layout behavior is acceptance
  critical.
- Direct exposure of sensitive data or reliance on client-only authorization.
- Breaking remote/local data compatibility for installed clients.

### Non-blocking Or Contextual Findings

- Pre-existing visual/accessibility debt not worsened by the diff.
- A preferred state-management library or component decomposition unsupported
  by local conventions.
- Strict layering suggestions when the declared frontend profile is inactive.
- Hypothetical device/layout cases outside the product's supported matrix.

## Declared Clean Layered Frontend Profile

### Activation

Activate only when the task, applicable instructions, ADR, specification, or
architecture documentation explicitly declares a layered/Clean client
architecture, feature boundaries, pure domain, unidirectional state, ports, or
repositories. Apply only the declared parts. Layout alone does not activate
this profile.

Local conventions control the state manager, folder names, DTO style, use-case
shape, dependency injection, navigation, and test vocabulary.

### Questions

- Do dependencies point toward the declared domain/application layers?
- Can declared domain rules run without UI framework, HTTP, storage, or native
  plugin startup?
- Does presentation render prepared state and dispatch actions instead of
  owning business decisions or calling infrastructure directly?
- Are screen states immutable and explicit enough to prevent impossible
  combinations?
- Is data flow unidirectional according to the project's state model?
- Do declared repositories/use cases expose business operations instead of
  transport verbs and types?
- Are API/storage DTOs mapped explicitly at the infrastructure boundary rather
  than deserialized into domain models?
- Are network/storage/plugin errors translated before reaching presentation?
- Is composition/wiring outside the declared domain and application core?
- Does shared code represent a real stable cross-feature concept rather than
  coupling unrelated features prematurely?

### Required Evidence By Risk

- Domain/use-case/state logic: pure focused tests.
- DTO mapping: tolerant-read and strict-write contract tests where applicable.
- Presentation states: component/widget tests for explicit state variants.
- Infrastructure adapters: integration/contract tests through declared seams.
- Dependency direction: architecture/import checks or direct import evidence.
- Core user flow: runtime/integration evidence with external network mocked.

### Typical Blocking Findings

- Newly introduced framework/network/storage dependency in a declared pure
  inner layer.
- Presentation calling an API/repository directly contrary to declared flow.
- Business rule implemented only in a component and bypassable from another
  entry point.
- Impossible state combinations introduced where closed states are declared.
- API DTO or transport error leaking into domain/presentation contrary to the
  declared boundary.
- Duplicate source of truth that can produce divergent visible state.

### Non-blocking Or Contextual Findings

- Pre-existing boundary drift not worsened by the task.
- Missing value objects, repositories, use-case classes, or feature folders not
  required by the project's declaration.
- Alternative state-management or DI preferences.
- Broad architecture migration outside the requested feature.
