import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CLOSED_SHELL, DEFAULT_DENY, agentPermissions, resolvePermission, roleViolations } from "./runtime-permission-policy.mjs";

const agentsDir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "agents");
const agent = (id) => fs.readFileSync(path.join(agentsDir, `${id}.md`), "utf8");
const everyAgent = fs.readdirSync(agentsDir).filter((name) => name.endsWith(".md")).map((name) => path.basename(name, ".md"));
const bash = (id, command) => resolvePermission(agentPermissions(agent(id)).bash, command);

const DEFAULT_DENY_RULE = /\n  # Deny by default:[^\n]*\n(?:  #[^\n]*\n)*  "\*": deny\n/;

/** The agent without its first rule, as an installation kept from OAK 1.7.0 has it. */
function withoutDefaultDeny(id) {
  const text = agent(id).replace(DEFAULT_DENY_RULE, "\n");
  assert.notEqual(text, agent(id), `${id} has no default deny`);
  return text;
}

/** Apply one edit that must really change the file. */
function edited(id, from, to, text = agent(id)) {
  const changed = text.replace(from, to);
  assert.notEqual(changed, text, `${id}: the edit did not change the file`);
  return changed;
}

test("no agent of the kit breaks a limit of its role, with either line ending", () => {
  for (const id of everyAgent) {
    assert.deepEqual(roleViolations(id, agent(id)), [], id);
    assert.deepEqual(roleViolations(id, agent(id).replaceAll("\n", "\r\n")), [], `${id} with CRLF`);
  }
});

test("the last matching rule wins, and a final wildcard is optional", () => {
  const rules = { "*": "deny", "git status *": "allow", "git status --x*": "deny" };
  assert.equal(resolvePermission(rules, "git status"), "allow");
  assert.equal(resolvePermission(rules, "git status -s\n-b"), "allow");
  assert.equal(resolvePermission(rules, "git statusx"), "deny");
  assert.equal(resolvePermission(rules, "git status --xy"), "deny");
  assert.equal(resolvePermission("allow", "anything"), "allow");
  assert.equal(resolvePermission(undefined, "anything"), "allow", "OpenCode allows what no rule mentions");
  assert.equal(resolvePermission({ "git *": "deny" }, "ls"), "allow");
  const unstated = edited("researcher", /\n  read:\n(?:    .*\n)+/, "\n");
  assert.deepEqual(roleViolations("researcher", unstated), [], "OpenCode asks to read .env on its own");
});

test("a wildcard in the name of a tool keeps the order of the rules", () => {
  const own = edited("reviewer", "  external_directory: deny\n", '  external_directory: deny\n  "xcodebuild_*": allow\n');
  assert.deepEqual(roleViolations("reviewer", own), [], "a tool of the user's own is theirs to allow");
  const denied = edited("debugger", "  task: deny\n", '  task:\n    explore: allow\n  "*": deny\n');
  assert.deepEqual(roleViolations("debugger", denied), [], "a later deny of the whole tool wins");
});

test("an edited agent that breaks a limit is reported", async (t) => {
  const read = /\n  read:\n(?:    .*\n)+/;
  for (const [id, label, from, to, expected, open] of [
    ["researcher", "reads everything", read, "\n  read: allow\n", /reads \.env without asking/],
    ["researcher", "quoted and commented", read, "\n  read: \"allow\" # everything\n", /reads \.env without asking/],
    ["researcher", "a later wildcard wins", read, "\n  read:\n    \"*.env\": ask\n    # everything else\n    '*': allow\n", /reads app\/\.env without asking/],
    ["reviewer", "asks, which --auto approves", '    "*": deny\n    "git status', '    "*": ask\n    "git status', /`touch out\.txt` resolves to ask/],
    ["reviewer", "no shell rules left", /\n  bash:\n(?:    .*\n)+/, "\n", /`touch out\.txt` resolves to allow/, true],
    ["debugger", "no permission block", /\npermission:\n(?: .*\n)+/, "\n", /runs any command without asking[\s\S]*edits the code[\s\S]*delegate to an agent that writes/],
    ["designer", "every RTK command", '    "ls *": allow\n', '    "ls *": allow\n    "rtk *": allow\n', /through RTK without asking: `rtk proxy/],
    ["developer", "every RTK command, before its refusals", '    "*": ask\n', '    "*": ask\n    "rtk *": allow\n', /through RTK without asking: `rtk proxy/],
    ["researcher", "edits without asking", '    "*": ask\n    # Refuses', '    "*": allow\n    # Refuses', /edits the code without asking/],
    ["researcher", "removes a worktree after asking", '    "/*": deny\n', "", /can remove an OpenCode worktree outside the project: edit resolves to ask for an absolute path \(\*\)/],
    ["specifier", "edits anything after asking", /\n  edit:\n(?:    .*\n)+/, "\n  edit: ask\n", /can remove an OpenCode worktree outside the project/],
    ["reviewer", "no rule about delegation", "  task: deny\n", "", /delegate to an agent that writes/, true],
    ["reviewer", "refuses only one delegate", "  task: deny\n", "  task:\n    developer: deny\n", /delegate to an agent that writes/, true],
    ["reviewer", "delegates to one agent", "  task: deny\n", '  task:\n    "*": deny\n    explore: allow\n', /delegate to an agent that writes/],
    ["debugger", "edits one kind of file", '  edit:\n    "*": deny\n', '  edit:\n    "*": deny\n    "*.ts": allow\n', /edits the code without asking: lib\/a\.ts/],
    ["evaluator", "opens OpenCode with any agent", '    "npm test*": allow\n', '    "npm test*": allow\n    "opencode run *": allow\n', /starts any agent without asking/],
    ["scoper", "delegates to an agent that writes", "    specifier: allow\n", "    specifier: allow\n    developer: allow\n", /delegate to developer, which writes/],
    ["lead", "delegates to an agent outside the kit", '  task:\n    "*": deny', '  task:\n    "*": allow', /delegate to general, which writes/],
    ["review_security", "Code Mode", "  execute: deny\n", "", /open or schedule a session: execute must be deny/, true],
    ["reviewer", "sessions without Code Mode", '  "opencode_*": deny\n', "", /open or schedule a session: opencode_session_create, opencode_session_prompt, opencode_\* must be deny/, true],
    ["lead", "an automation that asks", '"automation_*": deny', '"automation_*": ask', /open or schedule a session: automation_create, automation_update, automation_\* must be deny/],
    ["reviewer", "only the session tools of today", '  "opencode_*": deny\n', "  opencode_session_create: deny\n  opencode_session_prompt: deny\n", /open or schedule a session: opencode_\* must be deny/, true],
    ["reviewer", "a name that only OpenCode 2 reads as edit", "  edit: deny\n", "  edit: deny\n  write: allow\n", /write `edit` instead of `write`/],
    ["reviewer", "a wildcard that OpenCode 2 does not apply to bash", "  edit: deny\n", '  edit: deny\n  "ba*": deny\n', /write `bash` instead of `ba\*`/],
    ["researcher", "a later wildcard that allows a session", '  "automation_*": deny\n', '  "automation_*": deny\n  "*_session_create": allow\n', /open or schedule a session: opencode_session_create must be deny/],
    ["designer", "sessions from Code Mode", '  "opencode_*": deny\n', "", /open or schedule a session: opencode_session_create/],
    ["lead", "an inspection command that executes", '    "ls *": allow\n', '    "ls *": allow\n    "find *": allow\n', /`find [^`]*` resolves to allow/],
    ["review_security", "every RTK command", '"rtk git diff *": allow', '"rtk *": allow', /`rtk proxy touch out\.txt` resolves to allow/],
    ["reviewer", "RTK's lint with arguments", '    "*>*": deny\n', '    "rtk lint *": allow\n    "*>*": deny\n', /`rtk lint touch out\.txt` resolves to allow/],
    ["review_security", "network", "webfetch: deny", "webfetch: allow", /webfetch must not be allow/],
    ["reviewer", "network", "websearch: ask", "websearch: allow", /websearch must not be allow/],
    ["review_api", "edits", "  edit: deny", "  edit: ask", /can edit files/],
    ["lead", "edits in one folder", "  edit: deny", '  edit:\n    "*": deny\n    "docs/**": allow', /can edit files/],
    ["designer", "any command", '  bash:\n    "*": ask', '  bash:\n    "*": allow', /runs any command without asking/],
    ["designer", "any folder", "external_directory: deny", "external_directory: allow", /leaves the project without asking/],
    ["developer", "evidence outside, with a deny in the prose", /  external_directory: deny([\s\S]*)$/, "  external_directory: allow$1\nexternal_directory: deny\n", /external_directory must be deny, not allow/],
    ["developer", "evidence in one outside folder", "  external_directory: deny", '  external_directory:\n    "*": deny\n    "/tmp/*": allow', /external_directory must be deny, not allow/],
    ["developer", "push through RTK", '    "rtk git push*": deny\n', "", /must refuse `rtk git push`, which resolves to ask/],
    ["developer", "push", '    "git push*": deny\n', "", /must refuse `git push`/],
    ["developer", "a refusal placed before its allow", /^([\s\S]*)    "git add \*": allow\n([\s\S]*)    "git add -A\*": deny\n/, '$1    "git add -A*": deny\n    "git add *": allow\n$2', /must refuse `git add -A`/],
    ["developer", "a whole permission on one line", read, '\n  read: {"*": allow}\n', /write one rule per line/],
    ["reviewer", "a last wildcard that allows every tool", "  external_directory: deny\n", '  external_directory: deny\n  "*": allow\n', /delegate to an agent that writes/, true],
    ["developer", "the same permission twice", "  external_directory: deny", "  external_directory: deny\n  external_directory: allow", /write one rule per line/],
    ["developer", "removes a worktree", '    "/*": deny\n', "", /can remove an OpenCode worktree outside the project: edit resolves to allow for an absolute path \(\*\)/],
    ["designer", "removes a worktree after asking", '    "/*": deny\n', "", /can remove an OpenCode worktree outside the project: edit resolves to ask/],
    ["review_tests", "a shell rule under another tool", "  websearch: deny", '  websearch: deny\n    "shell canary*": allow', /write one rule per line/],
    ["reviewer", "a field of OpenCode 2's own format", "mode: subagent", "mode: subagent\nrequest:\n  body:\n    temperature: 0.1", /OpenCode 2 ignores it in an agent that has `request`/],
    ["developer", "the older tools block", "mode: all", "mode: all\ntools:\n  bash: true", /write one rule per line/],
    ["reviewer", "no default deny", DEFAULT_DENY_RULE, "\n", /lacks the fix of OAK 1\.7\.1: start its permission block with "\*": deny/],
    ["scoper", "a default that asks", /\n  "\*": deny\n/, '\n  "*": ask\n', /receives the MCP and plugin tools/],
    ["researcher", "a deny of one tool in place of the default", /\n  "\*": deny\n/, "\n  oak_unlisted_tool: deny\n", /receives the MCP and plugin tools/],
    ["review_tests", "a default deny that is not the first rule", "  external_directory: deny\n", '  external_directory: deny\n  "*": deny\n', /receives the MCP and plugin tools/, true],
    ["researcher", "a deny of Linux paths only", '    "/*": deny\n', '    "/home/*": deny\n', /can remove an OpenCode worktree outside the project: edit resolves to ask for an absolute path \(\*\)/],
    ["specifier", "a later rule for another absolute path", '    "/*": deny\n', '    "/*": deny\n    "/opt/*": ask\n', /can remove an OpenCode worktree outside the project: edit resolves to ask for an absolute path \(\/opt\/\*\)/],
    ["researcher", "a later rule for the home folder", '    "/*": deny\n', '    "/*": deny\n    "~/*": ask\n', /can remove an OpenCode worktree outside the project/],
    ["researcher", "a later wildcard of any length with two named refusals", /\n  "\*": deny\n/, '\n  "*": deny\n  "**": allow\n  oak_unlisted_tool: deny\n  unlisted: deny\n', /`\*\*` reopens them/],
    ["reviewer", "a wildcard for every long name", "  external_directory: deny\n", '  external_directory: deny\n  "??????????????????*": allow\n', /`\?+\*` reopens them/],
    ["researcher", "an escaped slash in a quoted key", '    "/*": deny\n', '    "/*": deny\n    "\\u002fopt/*": ask\n', /write one rule per line/],
    ["specifier", "an escaped slash YAML also decodes", '    "/*": deny\n', '    "/*": deny\n    "\\/opt/*": ask\n', /write one rule per line/],
    ["reviewer", "an escaped field OpenCode 2 reads as request", "\npermission:\n", '\n"\\u0072equest": {}\npermission:\n', /write one rule per line/],
    ["reviewer", "an explicit key OpenCode 2 reads as request", "\npermission:\n", "\n? request\n: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a field after a lone carriage return", "\npermission:\n", "\n# note\rrequest: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a tagged key", "\npermission:\n", "\n!!str request: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "an anchored key", "\npermission:\n", "\n&field request: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a second permission block", "\npermission:\n", '\npermission:\n  "*": allow\npermission:\n', /write one rule per line/],
    ["lead", "a default deny that a later wildcard undoes", "  external_directory: deny\n", '  external_directory: deny\n  "*tool": allow\n', /`\*tool` reopens them/],
  ]) {
    // The last column starts from the agent without its default deny, to reach
    // the rule behind it.
    await t.test(`${id}: ${label}`, () => {
      const text = open ? withoutDefaultDeny(id) : agent(id);
      assert.match(roleViolations(id, edited(id, from, to, text)).join("\n"), expected);
    });
  }
});

// What RTK 0.42.0 turns each command into (`rtk rewrite`), before OpenCode
// checks the permission.
const RTK_FORMS = [
  ["git status --short", "rtk git status --short"],
  ["git diff HEAD", "rtk git diff HEAD"],
  ["git log -1", "rtk git log -1"],
  ["git show HEAD", "rtk git show HEAD"],
  ["git add src/a.js", "rtk git add src/a.js"],
  ["git commit -m 'feat: x'", "rtk git commit -m 'feat: x'"],
  ["ls src", "rtk ls src"],
  ["wc -l a.txt", "rtk wc -l a.txt"],
  ["npm run test", "rtk npm run test"],
  ["npm run test:unit -- a", "rtk npm run test:unit -- a"],
  ["pnpm run test", "rtk pnpm run test"],
  ["pytest -q", "rtk pytest -q"],
  ["python -m pytest -q", "rtk pytest -q"],
  ["go test ./...", "rtk go test ./..."],
  ["cargo test", "rtk cargo test"],
  ["gradle test", "rtk gradlew test"],
  ["./gradlew test", "rtk gradlew test"],
  ["npm run typecheck", "rtk npm run typecheck"],
  ["pnpm run typecheck", "rtk pnpm run typecheck"],
];

test("a command keeps its permission when RTK rewrites it", () => {
  for (const id of [...CLOSED_SHELL, "developer"]) {
    for (const [command, rewritten] of RTK_FORMS) {
      if (bash(id, command) === "allow") assert.equal(bash(id, rewritten), "allow", `${id}: ${command} -> ${rewritten}`);
      if (bash(id, command) === "deny" && !RTK_FORMS.some(([other, same]) => same === rewritten && bash(id, other) === "allow")) {
        assert.equal(bash(id, rewritten), "deny", `${id}: ${command} -> ${rewritten}`);
      }
    }
    // RTK turns `npm run lint` into this, which runs ESLint and not the script.
    assert.notEqual(bash(id, "rtk lint"), "allow", id);
  }
});

// 1.7.1: the roles that judge, research or coordinate start from deny, so the
// tools of an MCP server or a plugin reach them only when a rule names them.
const MISSING_FIX = /lacks the fix of OAK 1\.7\.1/;

test("a role that must start from deny is reported without its default, and names the missing fix", () => {
  for (const id of DEFAULT_DENY) {
    const text = edited(id, DEFAULT_DENY_RULE, "\n");
    const found = roleViolations(id, text).join("\n");
    assert.match(found, MISSING_FIX, id);
    assert.match(found, /start its permission block with "\*": deny/, id);
  }
});

test("the 1.7.0 agents are reported, and the roles that build are not asked for a default deny", () => {
  for (const id of everyAgent) {
    // An agent of 1.7.0 is the one of 1.7.1 without its default deny.
    const before = DEFAULT_DENY.includes(id) ? withoutDefaultDeny(id) : agent(id);
    const found = roleViolations(id, before).join("\n");
    if (DEFAULT_DENY.includes(id)) assert.match(found, MISSING_FIX, id);
    else assert.doesNotMatch(found, MISSING_FIX, id);
  }
});

test("a default deny that is not first, or that a later wildcard reopens, is reported", async (t) => {
  for (const [id, label, from, to, expected] of [
    ["scoper", "a default that asks", '  "*": deny\n', '  "*": ask\n', /start its permission block/],
    ["researcher", "a deny of one tool in place of the default", '  "*": deny\n', "  oak_unlisted_tool: deny\n", /start its permission block/],
    ["reviewer", "a later wildcard of any length", '  external_directory: deny\n', '  external_directory: deny\n  "**": allow\n', /`\*\*` reopens them/],
    ["review_tests", "a wildcard for every long name", '  external_directory: deny\n', '  external_directory: deny\n  "??????????????????*": allow\n', /`\?+\*` reopens them/],
    ["lead", "a wildcard that starts the name", '  external_directory: deny\n', '  external_directory: deny\n  "*tool": allow\n', /`\*tool` reopens them/],
    ["reviewer", "a prefix of two characters", '  external_directory: deny\n', '  external_directory: deny\n  "ab*": allow\n', /`ab\*` reopens them/],
    ["reviewer", "a wildcard that asks, which --auto approves", '  external_directory: deny\n', '  external_directory: deny\n  "*x": ask\n', /`\*x` reopens them/],
    ["reviewer", "a wildcard with rules of its own", '  external_directory: deny\n', '  external_directory: deny\n  "*x":\n    foo: allow\n', /`\*x` reopens them/],
    ["reviewer", "an escaped key that YAML reads as a wildcard", '  external_directory: deny\n', '  external_directory: deny\n  "\\x2a\\x2a": allow\n', /cannot check its permissions/],
    ["reviewer", "an escaped top-level key that YAML reads as tools", "mode: subagent\n", 'mode: subagent\n"tool\\x73":\n  github_x: true\n', /cannot check its permissions/],
    ["reviewer", "a second permission block", /\n---\n/, '\npermission:\n  "*": allow\n---\n', /cannot check its permissions/],
    ["reviewer", "a bare wildcard that YAML does not read as a name", '  "*": deny\n', "  *: deny\n", /cannot check its permissions/],
    ["reviewer", "a lone carriage return that hides a second block", "mode: subagent\n", 'mode: subagent\rpermission:\r  "*": allow\n', /cannot check its permissions/],
  ]) {
    await t.test(`${id}: ${label}`, () => {
      assert.match(roleViolations(id, edited(id, from, to)).join("\n"), expected);
    });
  }
  const last = edited("review_tests", DEFAULT_DENY_RULE, "\n").replace("  external_directory: deny\n", '  external_directory: deny\n  "*": deny\n');
  assert.match(roleViolations("review_tests", last).join("\n"), /start its permission block/, "a default deny placed last");
});

test("the roles that start from deny do not list OpenCode's question tool", () => {
  for (const id of DEFAULT_DENY) assert.equal(agentPermissions(agent(id)).question, undefined, id);
});

test("a tool the user allows by name or by a prefix of three characters is theirs to allow", () => {
  for (const rule of ["  fk_lookup: allow\n", '  "github_*": allow\n', '  "abc*": allow\n']) {
    assert.deepEqual(roleViolations("reviewer", edited("reviewer", "  external_directory: deny\n", `  external_directory: deny\n${rule}`)), []);
  }
});
