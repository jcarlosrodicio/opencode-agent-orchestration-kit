# Quickstart

Four steps, from nothing to a first reviewed change. You need Node.js 22 or 24,
Git and [OpenCode](https://opencode.ai/). Nothing else: no Docker, no design
tools, no particular model or provider.

## 1. Install

```bash
npm install --global opencode-agent-orchestration-kit
oak install --dry-run
oak install
```

The first `oak` command changes nothing; it says how many files it would write.
If it finds files of yours in the way, it names them and says how to go on. See
[A configuration OAK did not install](installation.md#a-configuration-oak-did-not-install).

## 2. Prepare OpenCode

If OpenCode already answers you, skip this step. If not, connect a provider and
choose a model:

```bash
opencode auth login
opencode
```

Inside OpenCode, `/models` chooses the model. Every agent uses it unless you
[give one its own](models.md).

Then check the installation:

```bash
oak doctor
```

The first line says `healthy`, or `action required` with the action under each
problem.

## 3. Ask for something small

In a project with Git:

```bash
cd my-project
opencode
```

`lead` is the agent you talk to. Type a small change:

```text
Change the Settings heading to Account settings and run the smallest relevant validation.
```

## 4. Understand what happened

You should see `lead` pass the task to `developer`, without a plan or a
specification. `developer` makes the change, runs a check, and answers with what
it changed, what it ran and what it could not check. OpenCode asks you before
commands that are not on the agent's list.

Read the diff, then go on:

- **It is right.** Type `/review` for an independent review, or commit it.
- **It is not.** Say what is wrong in the same conversation; `lead` sends it back
  to `developer`.
- **The next task is bigger.** `/plan` gives you a plan without touching code,
  and `/feature` runs the whole flow. See [workflows](workflows.md).
- **You want to undo the installation.** `oak rollback`, or `oak uninstall`.

If something did not go like this, see [troubleshooting](troubleshooting.md).

To try the kit from a checkout without installing it, see
[Test without a global install](installation.md#test-without-a-global-install).
