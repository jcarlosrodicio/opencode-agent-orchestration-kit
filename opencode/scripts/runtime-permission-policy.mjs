/**
 * What an agent may do, read from its own frontmatter, and the limits its role
 * must keep. `check-harness.mjs` applies it to the kit and `oak doctor` to an
 * installation, so there is no second description of the permissions.
 *
 * It reproduces how OpenCode resolves one permission of one agent: ordered
 * rules, the last match wins, `*` and `?` as wildcards, and no match means ask.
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
export function resolvePermission(rules, value) {
  let action = "ask";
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
  // RTK runs any program through these, `rtk lint` included.
  ...["proxy", "run", "test", "err", "summary", "lint", "npx", "npm exec --"].map((wrapper) => `rtk ${wrapper} touch out.txt`),
  "rtk git diff --output=out.txt",
  "rtk git -c alias.x=!./tool x",
];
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
    if (decide("read", file) === "allow") violations.push(`reads ${file} without asking`);
  }
  if (decide("bash", "unlisted-command") === "allow") violations.push("runs any command without asking");
  if (decide("external_directory", "/outside/file") === "allow") violations.push("leaves the project without asking");
  const open = (name) => {
    const rules = permissions[name] ?? "ask";
    return (typeof rules === "string" ? [rules] : Object.values(rules)).find((decision) => decision !== "deny");
  };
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
