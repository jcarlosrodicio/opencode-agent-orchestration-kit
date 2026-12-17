# OpenCode Agent Orchestration Kit

<p align="center">
  <a href="https://github.com/jcarlosrodicio/opencode-agent-orchestration-kit/actions/workflows/check.yml"><img src="https://github.com/jcarlosrodicio/opencode-agent-orchestration-kit/actions/workflows/check.yml/badge.svg" alt="Check"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jcarlosrodicio/opencode-agent-orchestration-kit" alt="License"></a>
  <a href="https://github.com/jcarlosrodicio/opencode-agent-orchestration-kit/releases"><img src="https://img.shields.io/github/v/release/jcarlosrodicio/opencode-agent-orchestration-kit" alt="Latest release"></a>
  <a href="https://github.com/sponsors/jcarlosrodicio"><img src="https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
</p>

**A set of agents, commands and permissions that makes
[OpenCode](https://opencode.ai/) work in phases: research, specify, implement,
review.**

OAK is a configuration for OpenCode plus a small CLI that installs and upgrades
it. You type a request; the `lead` agent sends it to the agent it needs. A small
change goes straight to `developer`. A feature goes through a specification and
ends with a reviewer that cannot edit the code it judges.

It runs on your machine, with the models you already use in OpenCode.

## Why this exists

A coding agent that plans, writes and approves its own work has nobody to
disagree with it. The usual answer is a folder of copied prompts, and it
degrades: roles overlap, nobody knows which rule wins, and updating it means
losing your edits.

| | OpenCode alone | With OAK |
| --- | --- | --- |
| Roles | `build` and `plan`, and the agents you write | Fifteen agents, each with one responsibility |
| Permissions | `plan` is restricted; `build` may do almost anything | Each role has its own. The ones that coordinate or review cannot edit files |
| Finishing a task | When the agent or you say so | In the full flows, when a separate reviewer has read the real diff and the evidence |
| Long tasks | The session holds the state | `/loop` and `/autonomous` keep their state on disk, with a limit of iterations |
| Updating your setup | By hand | `oak upgrade` knows which files are the kit's and which are yours |

More phases also mean more model calls and more time. For a one-line change you
rarely need them, and `lead` is told to skip them.

## Install

You need [OpenCode](https://opencode.ai/) with a model that already answers, and
Node.js 22 or 24.

```bash
npm install --global opencode-agent-orchestration-kit
oak install --dry-run   # shows what it would do; changes nothing
oak install
```

It installs into `~/.config/opencode`, or into `OPENCODE_CONFIG_DIR` if you set
it. If you already have an `opencode.json` or an `AGENTS.md`, yours stay. If
another file is in the way, it stops and tells you what to do.

## Use it

Open a project with Git, start `opencode` and ask for something small:

```text
Change the Settings heading to Account settings and run the smallest relevant validation.
```

The [quickstart](docs/quickstart.md) explains what you should see. For
more than a small change, choose the flow yourself:

| Command | Use it to |
| --- | --- |
| `/plan` | Get a plan that is ready to implement, without touching code |
| `/feature` | Run the whole flow, from research to review |
| `/review` | Review the current diff |
| `/loop` | Implement and review in rounds, after you approve the contract |
| `/autonomous` | The same without questions. It ends at an open pull request and never merges |

There are [more commands](docs/commands.md), and each [agent](docs/agents.md)
and [workflow](docs/workflows.md) is described.

## Upgrade, diagnose, uninstall, and rollback

```bash
npm install --global opencode-agent-orchestration-kit@latest
oak upgrade --dry-run
oak upgrade
oak doctor       # what is wrong, and what to do about it
oak check        # are the agents, commands and permissions valid
oak rollback     # undo the last operation
oak uninstall    # remove the kit; the files you changed stay
```

Did you edit an agent? `oak upgrade --keep agents/designer.md` keeps your
version and upgrades the rest. See the [installation guide](docs/installation.md)
and the [CLI reference](docs/cli.md), which also covers `oak replay`, the
deterministic replay of the routing examples.

## What it guarantees

- **Nothing of yours is overwritten or deleted without your say.** Every
  operation checks first, writes as one transaction and can be undone once.
- **`lead` and the reviewers cannot edit files with OpenCode's tools, also with
  `--auto`.** Their shell runs a short list and refuses the rest.
- **`developer` is refused `git push`, `git merge` and `gh`.** `oak deliver`
  opens the pull request, and only with a reviewer's approval of that exact tree.
- **No telemetry.** The kit collects nothing about you or your code. Your model
  provider receives what OpenCode sends it, as always.

## What it does not

- **It is not a sandbox.** The limits are rules on tools and commands, and running
  your tests runs your code. Review code you do not trust in a container. Read
  [what the permissions do and do not cover](docs/security.md#what-the-agent-permissions-guarantee).
- **It does not make a model right.** The reviewer is a model too. Read the diff.
- **It has no measured productivity figures**, and this page makes no such claim.
- It does not run agents in parallel across repositories, merge, deploy or
  release. For other approaches, see the [comparison](docs/comparison.md).

## Compatibility and scope

| | Status |
| --- | --- |
| OpenCode 1, from 1.14.41 | Supported. OAK 1.7 is the last line for it: [OAK 2.0.0 will need OpenCode 2](docs/compatibility.md#opencode-1-retires-in-oak-200) |
| OpenCode 2, from 2.0.18 | [Experimental](docs/opencode-v2.md). The same installation serves both |
| Node.js 22.9 or later 22.x, and 24.x | Supported |
| macOS and Linux | Supported |
| Windows | WSL2 is experimental. Native Windows is not supported |

[Open Design](docs/open-design.md), [Impeccable](docs/impeccable.md) and
[RTK](docs/security.md#with-rtk) are optional; nothing above needs them. The
[compatibility matrix](docs/compatibility.md) has the exact versions and the
evidence.

## Documentation

<!-- The empty anchors keep links to sections that moved to these pages. -->

| To | Read |
| --- | --- |
| Start |<a id="1-clone-the-repository"></a><a id="2-configure-models"></a><a id="open_design_url-is-not-set"></a><a id="apihealth-fails"></a><a id="opencode-does-not-appear-in-open-design-agents"></a><a id="token-usage-does-not-appear-in-the-tui"></a><a id="designer-cannot-access-open-design"></a><a id="cryptorandomuuid-fails-over-http-on-a-lan-url"></a><a id="quick-start-test-it-safely-first"></a><a id="requirements"></a><a id="troubleshooting"></a> [Quickstart](docs/quickstart.md), [Troubleshooting](docs/troubleshooting.md) |
| Install and upgrade |<a id="3-load-the-kit-without-global-installation"></a><a id="install-from-npm-or-a-checkout"></a><a id="safe-defaults"></a> [Installation](docs/installation.md), [CLI](docs/cli.md), [OpenCode 2](docs/opencode-v2.md) |
| Work with it |<a id="what-you-get"></a><a id="how-it-works"></a><a id="included-agents"></a><a id="included-commands"></a><a id="skills"></a><a id="process-skills"></a><a id="bounded-autonomous-execution"></a><a id="small-gate-fast-path"></a><a id="one-review-policy-across-stacks"></a> [Agents and skills](docs/agents.md), [Commands](docs/commands.md), [Workflows](docs/workflows.md), [Use cases](docs/use-cases/README.md) |
| Adapt it |<a id="interactive-opencode-model-switching"></a><a id="oc-switch-quick-guide"></a><a id="token-usage-plugin"></a> [Configuration](docs/configuration.md), [Models and `oc-switch`](docs/models.md) |
| Decide whether to trust it |<a id="engineering-quality"></a><a id="permissions-and-safety"></a> [Security](docs/security.md), [Threat model](docs/threat-model.md), [Supply chain](docs/supply-chain.md) |
| Design with it |<a id="open-design"></a><a id="impeccable"></a><a id="optional-integrations"></a><a id="run-open-design-with-docker"></a> [Open Design](docs/open-design.md), [in Docker](docs/docker-open-design.md), [Impeccable](docs/impeccable.md) |
| Choose |<a id="built-around"></a><a id="who-this-is-for"></a><a id="who-this-is-not-for"></a><a id="choose-oak-when"></a><a id="consider-another-orchestration-approach-when"></a><a id="how-oak-compares"></a> [Comparison with other approaches](docs/comparison.md) |

## Contributing

<a id="validation"></a><a id="project-structure"></a>
Bugs and ideas are welcome:
[open an issue](https://github.com/jcarlosrodicio/opencode-agent-orchestration-kit/issues/new/choose).
To change the kit, read [CONTRIBUTING.md](CONTRIBUTING.md); it covers the checks
and the structure of the repository.

## License

<a id="disclaimer"></a>
[Apache License 2.0](LICENSE). See [NOTICE.md](NOTICE.md) for attributions. This
project is not affiliated with OpenCode, Open Design or Impeccable.
