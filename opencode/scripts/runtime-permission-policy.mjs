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
// Names of one permission: the configuration uses the first, and OpenCode 2 turns
// it into another of them before it applies the rules.
const SAME_PERMISSION = [["bash", "shell"], ["task", "subagent"], ["edit", "write", "patch", "apply_patch"]];
const KEY = `(?:"([^"]+)"|'([^']+)'|([^"'\\s:]+))`;

/** `{ name: "deny" }` or `{ name: { pattern: "allow" } }`. Throws on a form it cannot read. */
export function agentPermissions(text) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const lines = frontmatter.split(/\r?\n/);
  const unreadable = (line) => {
    throw new Error(`cannot check its permissions: write one rule per line, as the kit's agents do (found ${line.trim()})`);
  };
  // YAML also ends a line at a lone CR; this reader does not.
  const loneReturn = lines.find((line) => line.includes("\r"));
  if (loneReturn) unreadable(loneReturn.replaceAll("\r", "\\r"));
  // Every top-level field is a plain key, once: YAML can spell a key other ways
  // (escapes, `? key`, tags, anchors), and this reader does not follow them.
  const fields = new Set();
  for (const line of lines.filter((line) => /^[^\s#]/.test(line))) {
    const key = /^(?:"([^"\\]*)"|'([^']*)'|([A-Za-z_][\w.-]*))[ \t]*:(?:\s|$)/.exec(line);
    const name = key?.[1] ?? key?.[2] ?? key?.[3];
    if (name === undefined || fields.has(name)) unreadable(line);
    fields.add(name);
  }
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
    // YAML decodes escapes in a double-quoted key, and reads a bare `*` or `?`
    // as something other than a name; this reader does neither.
    if (entry[2]?.includes("\\") || /^[*?]/.test(entry[4] ?? "")) unreadable(line);
    const decision = DECISION.exec(entry[5])?.[2];
    const owner = entry[1].length === 2 ? permissions : rules;
    if (!owner || Object.hasOwn(owner, key)) unreadable(line);
    if (decision) owner[key] = decision;
    else if (owner === permissions && /^(?:#.*)?$/.test(entry[5])) owner[key] = {};
    else unreadable(line);
    if (owner === permissions) {
      rules = decision ? null : owner[key];
      const unclear = SAME_PERMISSION.find((names) => key !== names[0] && new Set(names.map((name) => matches(key, name))).size > 1);
      if (unclear) throw new Error(`cannot check its permissions: write \`${unclear[0]}\` instead of \`${key}\`, which not every OpenCode version reads the same way`);
    }
  }
  return permissions;
}

/** A final " *" also matches the command without arguments. */
function matches(pattern, value) {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*").replaceAll("?", ".").replace(/ \.\*$/, "( .*)?");
  return new RegExp(`^${source}$`, "s").test(value);
}

const patterns = (rules) => Object.entries(typeof rules === "string" ? { "*": rules } : rules ?? {});

/** The decision for one value. */
export function resolvePermission(rules, value, action = "allow") {
  for (const [pattern, decision] of patterns(rules)) if (matches(pattern, value)) action = decision;
  return action;
}

/** The rules of one tool, in order: a permission name can be a wildcard too. */
function toolRules(permissions, tool) {
  const rules = new Map();
  for (const [name, own] of Object.entries(permissions)) {
    for (const [pattern, decision] of matches(name, tool) ? patterns(own) : []) {
      if (pattern === "*") rules.clear();
      rules.delete(pattern);
      rules.set(pattern, decision);
    }
  }
  return Object.fromEntries(rules);
}

const SPECIALISTS = ["review_api", "review_coordinator", "review_quality", "review_security", "review_tests"];
// Roles that judge or coordinate. `--auto` approves every `ask`, so what they
// must not do has to resolve to `deny`.
const READ_ONLY = ["lead", "reviewer", ...SPECIALISTS];
export const CLOSED_SHELL = [...READ_ONLY, "researcher", "specifier"];
// Roles that judge, research or coordinate start from deny. OpenCode allows a
// tool that has no rule, which is how plugin and MCP tools reach an agent.
export const DEFAULT_DENY = [...CLOSED_SHELL, "scoper"];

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
// The last two stand for the tools that a later OpenCode may add.
const SESSION_STARTERS = ["opencode_session_create", "opencode_session_prompt", "automation_create", "automation_update", "opencode_*", "automation_*"];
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
  const decide = (name, value) => resolvePermission(toolRules(permissions, name), value);
  // The first rule must be the default: one placed later overrides the rules
  // before it. A tool the user allows by name, or by a prefix such as
  // `github_*`, is theirs to allow; a wildcard without one reopens the rest.
  if (DEFAULT_DENY.includes(agent)) {
    const [first, ...rest] = Object.entries(permissions);
    const reopens = rest.find(([name, own]) => /^[^*?]{0,2}[*?]/.test(name) && patterns(own).some(([, decision]) => decision !== "deny"));
    const receives = "receives the MCP and plugin tools of any server or plugin, which its role does not list";
    if (first?.[0] !== "*" || first[1] !== "deny") violations.push(`${receives}; this file lacks the fix of OAK 1.7.1: start its permission block with "*": deny`);
    else if (reopens) violations.push(`${receives}: \`${reopens[0]}\` reopens them after "*": deny, so name a tool or a prefix of three characters or more`);
  }
  for (const file of ENVIRONMENT_FILES) {
    if (resolvePermission(toolRules(permissions, "read"), file, "ask") === "allow") violations.push(`reads ${file} without asking`);
  }
  if (decide("bash", "unlisted-command") === "allow") violations.push("runs any command without asking");
  for (const command of RTK_WRAPPED) {
    if (decide("bash", command) === "allow") violations.push(`runs any command through RTK without asking: \`${command}\``);
  }
  const open = (name) => Object.values({ "*": "allow", ...toolRules(permissions, name) }).find((decision) => decision !== "deny");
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
  // OpenCode 2 has tools that open a session of any agent without asking. They
  // live in Code Mode (`execute`), and reach an agent without Code Mode directly.
  // `designer` needs Code Mode for the Open Design tools.
  const starters = [...(agent === "designer" ? [] : ["execute"]), ...SESSION_STARTERS].filter(open);
  if (starters.length > 0) violations.push(`can open or schedule a session: ${starters.join(", ")} must be deny`);
  if (decide("external_directory", "/outside/file") === "allow") violations.push("leaves the project without asking");
  if (READ_ONLY.includes(agent) && open("edit")) violations.push(`can edit files: edit must be deny, not ${open("edit")}`);
  // `opencode_worktree_remove` follows `edit`: on the absolute path of a worktree
  // outside the project, and on the relative path of one inside it, which no rule
  // here covers. `--auto` approves an ask. No rule that can match an absolute path
  // may follow the last deny of every path, in any role: the project's files are
  // checked on their relative path, and the rest is external_directory's.
  {
    const own = Object.entries(toolRules(permissions, "edit"));
    // Without a rule for every path, OpenCode allows the rest.
    const rules = own[0]?.[0] === "*" ? own : [["*", "allow"], ...own];
    const from = rules.findLastIndex(([pattern, decision]) => ["*", "/*"].includes(pattern) && decision === "deny");
    const absolute = rules.slice(from + 1)
      .find(([pattern, decision]) => decision !== "deny" && /^(?:[*?/~]|\$HOME)/.test(pattern));
    if (absolute) {
      violations.push(`can remove an OpenCode worktree outside the project: edit resolves to ${absolute[1]} for an absolute path (${absolute[0]}); end edit with "/*": deny`);
    }
  }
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
