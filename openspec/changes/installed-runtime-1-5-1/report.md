# Change report - installed-runtime-1-5-1 (OAK 1.5.1)

## Identity

- Base: `master` at `7e73b1a` (OAK 1.5.0).
- Runner: Norma 0.30.0. `verify --changed` selects FULL because `impact.map`
  changes. Review tier: deep.
- Scope: how the kit behaves once installed and opened from another project.
  The release note is the public description of each fix.

## Verification

| Command | Result |
|---|---|
| `scripts/harness/verify --changed` (FULL) | passed |
| `scripts/install-smoke.sh` | passed |
| `npm run typecheck`, `npm run typecheck:v2` | passed |
| `npm run first-session-smoke` on 1.18.4, 1.19.6, 2.0.18, 2.4.1, 2.5.1 | passed; default and custom configuration directory |

`first-session-smoke` run against the 1.5.0 package fails on 1.19.6 and 2.5.1,
so it detects the defects this change fixes.

## Runtime verification

All of it used a scripted local provider, synthetic secrets and isolated homes;
no model was called.

- Start without `npm ci`: 1.5.0 fails on 1.18.4 and 1.19.6; this change starts on
  1.14.41, 1.18.4 and 1.19.6. The token sidebar renders in the real TUI without
  dependencies on those three and on 2.0.18 and 2.5.1.
- Open Design tools without dependencies answer with the command to run; with
  them they work (1.18.4, 1.19.6).
- Contracts: 39 references were unreachable from a foreign project; none is now.
- `.env`: rejected or waiting for an answer instead of read. `--auto` still
  approves it, and shell and `grep` are outside the rule.
- First request on 1.19.6, 1.5.0 to 1.5.1: lead 53,759 to 55,017 bytes,
  developer 45,411 to 46,120, reviewer 34,323 to 35,491.

## Independent review

Two rounds in fresh sessions on a different model. No blocking finding.

- Round 1: nine should-fix. Six fixed; three dismissed with evidence.
- Round 2: two should-fix and three nits. Fixed: a crash of `oak check` on an
  unparsable `opencode.json`, gaps in how it reads an agent's rules, and two
  messages. Dismissed: `oak check` fails on an explicit `read: "allow"` in
  `opencode.json`. 1.5.0 shipped that value, so the check is how a preserved
  configuration learns about it; an absent rule is accepted.

- Round 3, limited to the fixes after round 2 and to the `semver` update: no
  blocking or should-fix finding. One nit corrected the release note. The other
  is left for 1.6.0: `oak check` does not understand an inline permission map or
  one with another indentation, and accepts it. No shipped agent uses either.

`run-summary.md` was closed before round 3 and records the first two.

## Dependency update

GHSA-rfgr-cjwv-66j6, published on 2026-12-15, covers `semver` 6.3.1 and makes
the release audit fail. Only that entry of `opencode/package-lock.json` changes,
to 6.3.2, inside the `^6.3.1` range its parents declare. `npm audit` reports no
vulnerability afterwards.

## Accepted cost

The owner accepted the growth of the first request, including 1,258 bytes for
`lead` against an initial target of 1 KB.

## Removed check

`check-harness` no longer requires the "Declarative routing" text in
`commands/feature.md`. The text pointed at a page no installed agent can read;
routing lives in `agents/lead.md`, and the new reachability check covers the
pointer itself.

## Not covered

- With a custom configuration directory, the first session on OpenCode 1.18.4
  takes one to four minutes once, while OpenCode installs its plugin package. It
  took over 90 seconds with 1.5.0 as well. The smoke's 180 s limit failed on it
  in two of five runs; with 360 s it passed four of four.
- The `deny` recipe was not measured on 1.18.4 with a custom directory.
- Customised kit files still block `oak upgrade`; the release note has the
  manual procedure.
- Child sessions waiting for an answer hang on OpenCode 1.18.4 and 2.0.18. This
  is OpenCode's behaviour, fixed in later versions.
