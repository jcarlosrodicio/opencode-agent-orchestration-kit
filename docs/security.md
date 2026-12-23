# Security

The canonical [threat model](threat-model.md) documents the system boundaries,
abuse cases, control evidence, and residual risks. This page keeps the concise
operational guidance.

- Do not expose Open Design directly to the Internet without protection.
- Do not commit auth files, sessions, `.env`, logs, or provider credentials.
- Do not commit private product/design docs unless intended.
- Open Design can execute agent CLIs and write files in project workspaces.
- The Docker default publishes Open Design on loopback only. LAN access is an
  explicit `lan` profile that publishes only the token gateway port, binds
  host loopback by default, requires `OD_LAN_TOKEN`, and never mounts
  `opencode-auth`. The daemon binds the container interfaces, so the Docker
  host and containers on that network are trusted. For remote use, front the
  loopback gateway with an encrypted tunnel or an authenticated HTTPS proxy;
  never publish plain HTTP directly.
- Open Design base URLs from configuration are trusted; per-call `baseUrl`
  values and HTTP redirects are treated as untrusted and validated against
  loopback, link-local, metadata, and private address ranges. Per-call
  overrides also require `OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1` plus an origin
  in `OPEN_DESIGN_ALLOWED_BASE_URLS`.
- Prefer localhost, VPN, Tailscale, WireGuard, or authenticated HTTPS reverse proxy.
- Review generated files before copying them into application code.
- The installed kit ships no npm manifest: OpenCode provides what the plugins
  import, and the supply-chain check refuses a package import in `opencode/`.
  The type workspace `typecheck/v2` is installed with `npm ci --ignore-scripts`
  and is never published. Review every lockfile `resolved` URL, integrity change,
  lifecycle script, and non-registry dependency when updating it.
- Run the low-threshold dependency audit and `npm audit signatures` before a
  release. A registry or network failure blocks that release attempt.
- Publish only the exact package-smoked tarball after verifying its canonical
  SHA-256 checksum. Checks never publish; npm publication and GitHub Release
  upload each require separate explicit authorization. See
  [the supply-chain policy](supply-chain.md).

## What the agent permissions guarantee

These rules hold with and without `--auto`, because they are `deny` and `--auto`
only approves what would ask:

- **The roles that judge, research or coordinate start from deny.** `lead`,
  `reviewer`, the focused reviewers, `review_coordinator`, `researcher`,
  `specifier` and `scoper` begin their `permission` block with `"*": deny`, so
  they receive only the tools they name. OpenCode otherwise allows a tool that
  has no rule, which is how the tools of a plugin or an MCP server reached them
  up to OAK 1.7.0, as Code Mode (`execute`) and OpenCode's own session and
  automation tools did before 1.7.0.
- `lead`, `reviewer`, `review_coordinator` and the focused reviewers cannot edit
  files with OpenCode's tools, and their shell runs only a short list: Git reads,
  a few read-only `oak` queries, the kit's own preparation scripts, and test,
  lint and typecheck commands for the reviewers that need them.
- `researcher` and `specifier` run only Git reads. Their edits ask, and `--auto`
  approves those.
- No agent of the kit can remove a worktree **outside the checkout its session
  works in, named by its real path**, with OpenCode's tool for it,
  `opencode_worktree_remove`. That checkout is the root of the Git working tree,
  even when the session starts in a subfolder. OpenCode checks that tool against
  `edit`, on the absolute path of such a worktree, and every agent that can edit
  refuses absolute paths (`"/*": deny`). Files of the project are checked on
  their relative path, so editing them works as before, with a relative or an
  absolute path. The rule relies on the path starting with `/`, as it does on
  macOS and Linux. Other worktrees are not covered; see below.
- In `lead`, the reviewers, `researcher` and `specifier`, redirection and
  Git's `--output` are refused. The kit commands they may run change no project
  file: they write the review workspace, under `.opencode/runs/`, and Git
  objects inside `.git/`.
- Only `lead`, `scoper` and `review_coordinator` start other agents, and only the
  ones their role names: a subagent works with its own permissions, not with
  those of its caller. OpenCode 2 also has tools that open a session of any
  agent without a question, or schedule work that outlives the session. Every
  agent is refused them (`opencode_*` and `automation_*`), and all but `designer`,
  which needs it for Open Design, are refused Code Mode (`execute`).
- The roles that start from deny do not receive OpenCode's `question` tool: an
  open question goes in their result.

The tools each one receives, measured on OpenCode 2.6.0 and 2.6.7 with the kit's
plugins and an MCP server loaded; the lists were identical on both versions:

| Agent | Tools it receives |
|---|---|
| `lead` | `glob`, `grep`, `read`, `shell`, `skill`, `subagent`, `webfetch`, `websearch` |
| `reviewer` | `glob`, `grep`, `read`, `shell`, `skill`, `webfetch`, `websearch` |
| `review_coordinator` | `glob`, `grep`, `read`, `shell`, `skill`, `subagent` |
| focused reviewers | `glob`, `grep`, `read`, `shell`, `skill` |
| `researcher`, `specifier` | `edit`, `glob`, `grep`, `opencode_worktree_remove`, `read`, `shell`, `skill`, `webfetch`, `websearch`, `write` |
| `scoper` | `edit`, `glob`, `grep`, `opencode_worktree_remove`, `read`, `shell`, `skill`, `subagent`, `webfetch`, `websearch`, `write` |

`opencode_worktree_remove` is in the list because OpenCode files it under
`edit`; a call follows that permission.

What they do not guarantee:

- **The worktree a session works in, and those reached from inside it.**
  OpenCode checks these on a relative path, as any other file, so `"/*": deny`
  does not reach them: the session's own worktree, one inside the project such
  as `.worktrees/x`, and any worktree named through a symbolic link in it.
  `developer` can remove one with `opencode_worktree_remove` without a question,
  and `researcher`, `specifier` and `designer` after one, which `--auto`
  approves; uncommitted changes are lost. `scoper` refuses it, except under
  `docs/ai/`, where it asks. OpenCode removes only the worktrees it has
  registered for the project, whoever created them. A rule for those paths would
  also stop the agents from editing the files there, so the kit has none: push
  or copy work you cannot lose. The shell is not covered either: `git worktree
  remove` asks in `developer` and `designer`, and `--auto` approves it.
- **That every new tool is refused.** `"*": deny` refuses a tool whose
  permission has no rule. A tool that OpenCode files under a permission the
  agent already has, as it files `opencode_worktree_remove` under `edit`,
  follows that permission. A later OpenCode can add such a tool, and only
  measuring what the agent receives shows it.
- **Isolation from the code under review.** Running a project's tests runs its
  code, and that code can write files or reach the network. A list of commands
  is not a sandbox. The options of a test or lint command, such as `--fix` or a
  report path, can also write files. To review code you do not trust, run
  OpenCode in a container or a virtual machine.
- **Limits on the other agents.** `developer`, `designer`, `debugger`,
  `evaluator` and `evolver` ask for anything outside their list, and `scoper` for
  a shell command outside its list or an edit under `docs/ai/`, so with
  `--auto` they can run any command that is not denied, `git worktree remove`
  included. The five that are not `scoper` do not start from deny, so they
  receive the tools of your MCP servers and plugins.
- **Secrets.** A Git read can print a file, `.env` included.
- **Your own configuration.** A rule in the project's `opencode.json` or in
  `OPENCODE_CONFIG_CONTENT` applies after the agent's file. `oak check` and
  `oak doctor` read the agent files, not those layers.

### Give one MCP tool to one agent

The roles that start from deny receive no MCP or plugin tool. MCP tools are
named `<server>_<tool>`. Allow the exact tool for the agent that needs it, in a
place OpenCode reads after the agent's `"*": deny`:

- The agent's own file, after `"*": deny`:

  ```yaml
  permission:
    "*": deny
    # ...the kit's rules...
    github_search_issues: allow
  ```

  The file then differs from the kit's: keep it with `oak upgrade --keep` and
  merge the kit's changes when `oak doctor` reports them.
- The `OPENCODE_CONFIG_CONTENT` variable:

  ```bash
  export OPENCODE_CONFIG_CONTENT='{
    "agent": { "lead": { "permission": { "github_search_issues": "allow" } } }
  }'
  ```

The global `opencode.json`, in the folder that holds the kit's agents, does not
work: OpenCode applies the agent's file after it, and `"*": deny` refuses
the tool. `"github_*": allow` would give every tool of that server, including
those that write.

Measured on OpenCode 2.6.0 and 2.6.7: with the rule in either place, `lead`
received and ran the allowed tool, and was not offered the server's other tool.

If your project uses a test command that is not in the list, `reviewer` reports
it as a limitation. Allow the exact command, without a wildcard, so it cannot be
combined with a redirection:

```bash
export OPENCODE_CONFIG_CONTENT='{
  "agent": { "reviewer": { "permission": { "bash": { "just test": "allow" } } } }
}'
```

`review_tests` takes the same rule.

### With RTK

RTK is optional. Its plugin rewrites a command before OpenCode checks the
permission: `npm run test` is checked as `rtk npm run test`. The kit therefore
lists the forms RTK 0.42.0 produces for what `developer` and the agents that
refuse by default may already run, and refuses to `developer` the RTK form of
every Git and GitHub command it refuses without RTK.

RTK saves nothing on OpenCode 2 today. Its plugin has the OpenCode 1 format,
and OpenCode 2 never calls it: with the plugin of RTK 0.42.0 installed, OpenCode
2.6.0 and 2.6.4 ran `git log -1` as written, while `rtk git log -1` prints a
different, shorter form. The rules below still apply to an adapted plugin, and
no wrapper may allow what the agent refuses without it.

- **Never allow `rtk *`, `rtk lint *`, `rtk proxy *`, `rtk run *`, `rtk test *`,
  `rtk err *`, `rtk summary *` or `rtk npx *`.** They run whatever program they
  are given: `rtk lint touch file` creates the file. With one of those rules an
  agent that cannot write can. `oak check` and `oak doctor` report it.
- **`rtk lint` is not allowed.** RTK turns `npm run lint` into it, and it runs
  ESLint instead of the project's `lint` script, so its result says nothing about
  that script. A reviewer refuses it and reports the limitation; `developer`
  asks. Exclude the command in RTK to lint without a question, as below.
- `designer`, `scoper`, `debugger`, `evaluator` and `evolver` ask for the RTK
  form of a command they run without asking otherwise.
- Another version of RTK may produce other forms. They are refused or asked
  for, never allowed by default.

To leave a command as it is, list it in RTK's own configuration file:

```toml
[hooks]
exclude_commands = ["npm run lint", "pnpm run lint"]
```

## `.env` files

Every agent asks before its `read` tool opens `*.env` or `*.env.*`;
`*.env.example` is allowed. This is OpenCode's own default, stated in each agent
because OAK's agent rules replace it. Other secret files, such as `*.pem` or
`credentials.json`, are read without asking.

What the rule does not cover:

- `--auto` approves every `ask`, including this one.
- Shell commands you allow, such as `cat .env`, are governed by the `bash` rules.
- The end of a failed command's output, which `oak verify verify` prints to the
  agent: a test that prints a secret shows it.
- `grep` results. It skips files that Git ignores, so keep `.env`
  in `.gitignore`.
- In a non-interactive `opencode run` nobody can answer. Recent versions reject
  the read; some older ones wait until you stop the run.

For unattended runs, turn the question into a refusal for that run. A `deny` is
the only answer `--auto` does not approve. Name each agent that will work
unattended; `/autonomous`, for example, uses `lead`, `developer` and `reviewer`:

```bash
export OPENCODE_CONFIG_CONTENT='{
  "agent": {
    "lead": { "permission": { "read": { "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" } } },
    "developer": { "permission": { "read": { "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" } } },
    "reviewer": { "permission": { "read": { "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" } } }
  }
}'
```

Use the variable, not the project's `.opencode/opencode.json`: OpenCode 2
applies an agent rule from the variable after the kit's agent file, which is
measured; the order of a project file against a custom `OPENCODE_CONFIG_DIR` is
not.

This closes the `read` tool only. To keep a secret from an unattended agent, do
not leave it in the workspace.
