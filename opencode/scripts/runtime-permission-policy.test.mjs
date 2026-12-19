import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CLOSED_SHELL, agentPermissions, resolvePermission, roleViolations } from "./runtime-permission-policy.mjs";

const agentsDir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "agents");
const agent = (id) => fs.readFileSync(path.join(agentsDir, `${id}.md`), "utf8");
const everyAgent = fs.readdirSync(agentsDir).filter((name) => name.endsWith(".md")).map((name) => path.basename(name, ".md"));
const bash = (id, command) => resolvePermission(agentPermissions(agent(id)).bash, command);

const DEFAULT_DENY_RULE = /\n  # Deny by default:[^\n]*\n(?:  #[^\n]*\n)*  "\*": deny\n/;

/** The agent without its first rule, as an installation kept from OAK 1 has it. */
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
    ["researcher", "edits without asking", '    "*": ask\n    # OpenCode', '    "*": allow\n    # OpenCode', /edits the code without asking/],
    ["researcher", "removes a worktree after asking", '    "/*": deny\n', "", /can remove an OpenCode worktree: edit resolves to ask for an absolute path \(\*\)/],
    ["specifier", "edits anything after asking", /\n  edit:\n(?:    .*\n)+/, "\n  edit: ask\n", /can remove an OpenCode worktree/],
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
    ["developer", "removes a worktree", '    "/*": deny\n', "", /can remove an OpenCode worktree: edit resolves to allow for an absolute path \(\*\)/],
    ["designer", "removes a worktree after asking", '    "/*": deny\n', "", /can remove an OpenCode worktree: edit resolves to ask/],
    ["review_tests", "a shell rule under another tool", "  websearch: deny", '  websearch: deny\n    "shell canary*": allow', /write one rule per line/],
    ["reviewer", "a field of OpenCode 2's own format", "mode: subagent", "mode: subagent\nrequest:\n  body:\n    temperature: 0.1", /OpenCode 2 ignores it in an agent that has `request`/],
    ["developer", "the older tools block", "mode: all", "mode: all\ntools:\n  bash: true", /write one rule per line/],
    ["reviewer", "no default deny", DEFAULT_DENY_RULE, "\n", /allows a tool it does not name: start its permission block with "\*": deny/],
    ["scoper", "a default that asks", '  "*": deny\n  read:', '  "*": ask\n  read:', /allows a tool it does not name/],
    ["researcher", "a deny of one tool in place of the default", '  "*": deny\n  read:', "  oak_unlisted_tool: deny\n  read:", /allows a tool it does not name/],
    ["review_tests", "a default deny that is not the first rule", "  external_directory: deny\n", '  external_directory: deny\n  "*": deny\n', /allows a tool it does not name/, true],
    ["researcher", "a deny of Linux paths only", '    "/*": deny\n', '    "/home/*": deny\n', /can remove an OpenCode worktree: edit resolves to ask for an absolute path \(\*\)/],
    ["specifier", "a later rule for another absolute path", '    "/*": deny\n', '    "/*": deny\n    "/opt/*": ask\n', /can remove an OpenCode worktree: edit resolves to ask for an absolute path \(\/opt\/\*\)/],
    ["researcher", "a later rule for the home folder", '    "/*": deny\n', '    "/*": deny\n    "~/*": ask\n', /can remove an OpenCode worktree/],
    ["researcher", "a later wildcard of any length with two named refusals", '  "*": deny\n  read:', '  "*": deny\n  "**": allow\n  oak_unlisted_tool: deny\n  unlisted: deny\n  read:', /allows a tool it does not name: `\*\*` needs a tool name/],
    ["reviewer", "a wildcard for every long name", "  external_directory: deny\n", '  external_directory: deny\n  "??????????????????*": allow\n', /allows a tool it does not name: `\?+\*` needs/],
    ["researcher", "an escaped slash in a quoted key", '    "/*": deny\n', '    "/*": deny\n    "\\u002fopt/*": ask\n', /write one rule per line/],
    ["specifier", "an escaped slash YAML also decodes", '    "/*": deny\n', '    "/*": deny\n    "\\/opt/*": ask\n', /write one rule per line/],
    ["reviewer", "an escaped field OpenCode 2 reads as request", "\npermission:\n", '\n"\\u0072equest": {}\npermission:\n', /write one rule per line/],
    ["reviewer", "an explicit key OpenCode 2 reads as request", "\npermission:\n", "\n? request\n: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a field after a lone carriage return", "\npermission:\n", "\n# note\rrequest: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a tagged key", "\npermission:\n", "\n!!str request: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "an anchored key", "\npermission:\n", "\n&field request: {}\npermission:\n", /write one rule per line/],
    ["reviewer", "a second permission block", "\npermission:\n", '\npermission:\n  "*": allow\npermission:\n', /write one rule per line/],
    ["lead", "a default deny that a later wildcard undoes", "  external_directory: deny\n", '  external_directory: deny\n  "*tool": allow\n', /allows a tool it does not name: `\*tool`/],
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
