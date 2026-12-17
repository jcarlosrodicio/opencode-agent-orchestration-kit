/**
 * What an agent may do, read from its own frontmatter, and the limits its role
 * must keep. `check-harness.mjs` applies it to the kit and `oak doctor` to an
 * installation, so there is no second description of the permissions.
 *
 * It reproduces how OpenCode resolves one permission of one agent: ordered
 * rules, the last match wins, and `*` and `?` as wildcards. Without a match it is
 * OpenCode's own default: ask to read `.env` files, allow the rest.
 * It does not merge configuration layers (an `agent` entry of `opencode.json`,
 * a project's configuration or `OPENCODE_CONFIG_CONTENT`) and does not split a
 * compound command. `scripts/first-session-smoke.mjs` compares it with the real
 * binary.
 */
const DECISION = /^(["']?)(allow|ask|deny)\1\s*(?:#.*)?$/;
const KEY = `(?:"([^"]+)"|'([^']+)'|([^"'\\s:]+))`;

/** `{ name: "deny" }` or `{ name: { pattern: "allow" } }`. Throws on a form it cannot read. */
export function agentPermissions(text) {
  const lines = (/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "").split(/\r?\n/);
  const unreadable = (line) => {
    throw new Error(`cannot check its permissions: write one rule per line, as the kit's agents do (found ${line.trim()})`);
  };
  const tools = lines.find((line) => /^["']?tools["']?\s*:/.test(line));
  if (tools) unreadable(tools);
  const native = lines.map((line) => /^["']?(permissions|request|system|disabled)["']?\s*:/.exec(line)?.[1]).find(Boolean);
  if (native) throw new Error(`loses its permission block: OpenCode 2 ignores it in an agent that has \`${native}\`, so remove that field`);
  const start = lines.findIndex((line) => /^["']?permission["']?\s*:/.test(line));
  if (start === -1) return {};
  if (!/:\s*(?:#.*)?$/.test(lines[start])) unreadable(lines[start]);
  const permissions = {};
  let rules = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const entry = line.match(new RegExp(`^(  |    )${KEY}:\\s*(.*)$`));
    if (!entry) unreadable(line);
    const key = entry[2] ?? entry[3] ?? entry[4];
    const decision = DECISION.exec(entry[5])?.[2];
    const owner = entry[1].length === 2 ? permissions : rules;
    if (!owner || Object.hasOwn(owner, key)) unreadable(line);
    if (decision) owner[key] = decision;
    else if (owner === permissions && /^(?:#.*)?$/.test(entry[5])) owner[key] = {};
    else unreadable(line);
    if (owner === permissions) {
      if (/[*?]/.test(key)) unreadable(line);
      rules = decision ? null : owner[key];
    }
  }
  return permissions;
}

/** The decision for one value. A final " *" also matches the command without arguments. */
export function resolvePermission(rules, value, action = "allow") {
  for (const [pattern, decision] of Object.entries(typeof rules === "string" ? { "*": rules } : rules ?? {})) {
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*").replaceAll("?", ".").replace(/ \.\*$/, "( .*)?");
    if (new RegExp(`^${source}$`, "s").test(value)) action = decision;
  }
  return action;
}

const SPECIALISTS = ["review_api", "review_coordinator", "review_quality", "review_security", "review_tests"];
// Roles that judge or coordinate. `--auto` approves every `ask`, so what they
// must not do has to resolve to `deny`.
const READ_ONLY = ["lead", "reviewer", ...SPECIALISTS];
export const CLOSED_SHELL = [...READ_ONLY, "researcher", "specifier"];

const ENVIRONMENT_FILES = [".env", "app/.env", ".env.local", "app/.env.production"];
// RTK runs any program through these, `rtk lint` included.
const RTK_WRAPPED = ["proxy", "run", "test", "err", "summary", "lint", "npx", "npm exec --"].map((wrapper) => `rtk ${wrapper} touch out.txt`);
const CODE_FILES = ["src/a.js", "lib/a.ts", "a.py", "test/a.test.js", "package.json"];
const SHELL_WRITES = [
  "touch out.txt",
  "find . -name x -exec touch out.txt ;",
  "rg --pre ./tool x",
  "git status > out.txt",
  "git diff --output=out.txt",
  "git difftool -y -x ./tool",
  "npm test > out.txt",
  "node -e 1 scripts/mission-status.mjs",
  "node scripts/preflight-audit.mjs --iteration x --output-dir out",
  ...RTK_WRAPPED,
  "rtk git diff --output=out.txt",
  "rtk git -c alias.x=!./tool x",
];
const SESSION_STARTERS = ["opencode_session_create", "opencode_session_prompt", "automation_create", "automation_update"];
// `developer` stages by name, commits with the hooks on and leaves delivery to
// `oak deliver`.
const DEVELOPER_REFUSED = [
  ...["-A", "--all", "--al", "-u", "--update", "--up", ".", ". -v", "./", "./ -v", ":/", "-vA", "-vu", "-vf", "-f a", "--force a", "--fo a",
    "a -A", "a .", "a -f", "a --force"].map((rest) => `git add ${rest}`),
  ...["-a", "-am x", "-n", "--all", "--amend", "-m x -a", "-m x --all", "-m x -n", "-m x --no-verify", "-m x --amend", "-m x -va", "-m x -vn",
    "-m x .", "-m x -- a"].map((rest) => `git commit ${rest}`),
  "git push", "git push origin main", "git merge x", "git reset --hard", "git -C x push", "git -c x=y push",
  "git branch -d x", "git branch -D x", "git branch --delete x", "gh pr merge 1",
  "rm -r .opencode/loops",
];

/** The limits of a role that this agent file breaks, in words for a person. */
export function roleViolations(agent, text) {
  let permissions;
  try {
    permissions = agentPermissions(text);
  } catch (error) {
    return [error.message];
  }
  const violations = [];
  const decide = (name, value) => resolvePermission(permissions[name], value);
  for (const file of ENVIRONMENT_FILES) {
    if (resolvePermission(permissions.read, file, "ask") === "allow") violations.push(`reads ${file} without asking`);
  }
  if (decide("bash", "unlisted-command") === "allow") violations.push("runs any command without asking");
  for (const command of RTK_WRAPPED) {
    if (decide("bash", command) === "allow") violations.push(`runs any command through RTK without asking: \`${command}\``);
  }
  const open = (name) => {
    const rules = permissions[name] ?? {};
    return Object.values(typeof rules === "string" ? { "*": rules } : { "*": "allow", ...rules }).find((decision) => decision !== "deny");
  };
  if (decide("bash", "opencode run --agent developer x") === "allow") violations.push("starts any agent without asking: `opencode run`");
  const edits = agent === "developer" ? [] : CODE_FILES.filter((file) => decide("edit", file) === "allow");
  if (edits.length > 0) violations.push(`edits the code without asking: ${edits[0]}`);
  // A subagent works with its own permissions, not with those of its caller.
  const coordinates = ["lead", "scoper", "review_coordinator"].includes(agent);
  if (!coordinates && open("task")) violations.push(`can delegate to an agent that writes: task must be deny, not ${open("task")}`);
  for (const target of coordinates ? ["general", "build", ...(agent === "lead" ? [] : ["developer", "designer", "debugger", "evaluator", "evolver"])] : []) {
    const action = decide("task", target);
    if (action !== "deny") violations.push(`can delegate to ${target}, which writes: task must be deny, not ${action}`);
  }
  // In Code Mode (`execute`), OpenCode 2 can open a session of any agent without
  // asking. `designer` needs it for the Open Design tools.
  for (const tool of agent === "designer" ? SESSION_STARTERS : ["execute"]) {
    if (open(tool)) violations.push(`can start a session of another agent: ${tool} must be deny, not ${open(tool)}`);
  }
  if (decide("external_directory", "/outside/file") === "allow") violations.push("leaves the project without asking");
  if (READ_ONLY.includes(agent) && open("edit")) violations.push(`can edit files: edit must be deny, not ${open("edit")}`);
  if (agent === "developer" && open("external_directory")) {
    violations.push(`external_directory must be deny, not ${open("external_directory")}: evidence stays in the project`);
  }
  for (const tool of ["webfetch", "websearch"]) {
    const decision = decide(tool, "https://example.com");
    if (SPECIALISTS.includes(agent) ? decision !== "deny" : agent === "reviewer" && decision === "allow") {
      violations.push(`${tool} must not be ${decision}`);
    }
  }
  for (const command of CLOSED_SHELL.includes(agent) ? SHELL_WRITES : []) {
    const action = decide("bash", command);
    if (action !== "deny") violations.push(`shell can write: \`${command}\` resolves to ${action}, and --auto approves an ask`);
  }
  for (const refused of agent === "developer" ? DEVELOPER_REFUSED : []) {
    // RTK rewrites `git` and `gh` before OpenCode reads the permission.
    for (const command of /^(?:git|gh) /.test(refused) ? [refused, `rtk ${refused}`] : [refused]) {
      const action = decide("bash", command);
      if (action !== "deny") violations.push(`shell must refuse \`${command}\`, which resolves to ${action}`);
    }
  }
  return violations;
}
