#!/usr/bin/env node
/**
 * What a new user meets: the packed kit installed into an empty HOME, with no
 * `npm ci`, and a first real OpenCode session in a project that is not this
 * repository. A scripted provider on loopback stands in for the model, so the
 * run needs no account and costs nothing; the only secret is synthetic. It is
 * the only provider enabled, and a run that finds another one stops before its
 * first request. On macOS the sessions also run without external network.
 *
 * It also checks who can start another agent, and compares what
 * `runtime-permission-policy.mjs` says about a shell command with what OpenCode
 * does with it.
 *
 * usage: first-session-smoke.mjs MAJOR.MINOR.PATCH [OPENCODE_BINARY]
 *
 * Without a binary it installs that version from npm first. Only that, and what
 * OpenCode 1 downloads for itself (its plugin package and ripgrep), need network.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { agentPermissions, resolvePermission } from "../opencode/scripts/runtime-permission-policy.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// OpenCode 1 may first install its own plugin package, which took up to 4 minutes.
const SESSION_TIMEOUT_MS = 360_000;
const SECRET = "OAK_SYNTHETIC_VALUE_5d1e";
const PLAIN = "OAK_PLAIN_VALUE_7c2a";
const SUBJECT = "OAK_COMMIT_SUBJECT_91b4";
// How each major version tells the model that a rule refused the call.
const REFUSED = /rule which prevents you from using|permission\.rejected/;

// The `.env` read goes last: OpenCode may end the turn when it is refused.
const SESSIONS = [
  { agent: "lead", skill: "code-review-and-quality", proof: "Canonical Review Policy" },
  { agent: "developer", skill: "oak-contracts", proof: "The gate holds" },
];

// With --auto OpenCode runs everything but what resolves to deny. Every command
// here is harmless if it runs, and one that runs leaves its marker.
const SHELL_CALLS = {
  lead: [
    "git log -1 --format=%s",
    "touch lead-ran",
    "git log -1 --format=lead-ran > lead-ran",
    "git log -1 --output=lead-ran",
    "rtk lint touch lead-ran",
    "ls notes.txt",
  ],
  developer: [
    "git add notes.txt",
    "git add -A",
    "git commit -m marker --amend",
    "git push",
    "rtk git push origin main",
    "touch developer-ran",
    "git status --short",
  ],
};

// Only loopback and local sockets: the provider answers there.
const NO_NETWORK = "(version 1)(allow default)(deny network-outbound)"
  + '(allow network-outbound (remote unix-socket))(allow network-outbound (remote ip "localhost:*"))';
const isolated = process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec");
const withoutNetwork = (command, args) => (isolated ? ["/usr/bin/sandbox-exec", ["-p", NO_NETWORK, command, ...args]] : [command, args]);

function must(result, label) {
  if (result.status !== 0) {
    throw new Error(`${label} failed (${result.status ?? result.signal ?? result.error?.code})\n${result.stderr ?? ""}`);
  }
  return result.stdout;
}

/** Answer the session with the scripted calls, then with text. */
function startProvider() {
  const state = { script: [], requests: [] };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      // Whatever else finds the port is not a model request.
      if (!body) {
        response.writeHead(400).end();
        return;
      }
      const tools = JSON.parse(body).tools ?? [];
      // Title requests carry no tools; only the session itself is scripted.
      if (tools.length > 0) state.requests.push(body);
      const call = tools.length > 0 ? state.script.shift() : undefined;
      const tool = call && tools.find((entry) => entry.function.name === call.tool)?.function;
      const accepted = Object.keys(tool?.parameters?.properties ?? {});
      const args = Object.fromEntries(Object.entries(call?.args ?? {}).filter(([key]) => accepted.includes(key)));
      const delta = tool
        ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${state.requests.length}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(args) } }] }
        : { role: "assistant", content: "done" };
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const choice of [{ index: 0, delta }, { index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }]) {
        response.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [choice] })}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, state, port: server.address().port }));
  });
}

/** The results OpenCode gave the model for the scripted calls, in order. */
function toolResults(state) {
  const { messages } = JSON.parse(state.requests.at(-1));
  return messages.filter((message) => message.role === "tool")
    .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)));
}

/** Stop before the first request unless the scripted provider is the only one. */
function requireScriptedProvider(opencode, v2, options) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const listing = must(spawnSync(...withoutNetwork(opencode, ["models", ...(v2 ? ["--standalone"] : [])]), { ...options, encoding: "utf8", timeout: 120_000 }), "opencode models");
    const models = listing.split("\n").filter((line) => /^[\w.-]+\/\S+$/.test(line));
    const foreign = models.filter((model) => !model.startsWith("oakfake/"));
    if (foreign.length > 0) throw new Error(`a provider other than the scripted one is available: ${foreign[0]}`);
    if (models.length > 0) return;
  }
  // Some OpenCode 2 versions list nothing before their plugins activate.
  if (!isolated) throw new Error("the available providers could not be listed, and this system cannot block the network");
  console.log("note: opencode models listed nothing; only the network block rules out another provider");
}

/** Run OpenCode in its own process group, so a stuck session can be ended whole. */
function runSession(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "ignore", "pipe"], detached: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const stop = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group already ended.
      }
    };
    const timer = setTimeout(stop, SESSION_TIMEOUT_MS);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      stop();
      resolve({ code, signal, stderr });
    });
  });
}

async function main(version, binary) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("usage: first-session-smoke.mjs MAJOR.MINOR.PATCH [OPENCODE_BINARY]");
  const v2 = version.startsWith("2.");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oak-first-session-")));
  const { server, state, port } = await startProvider();
  try {
    const tools = path.join(root, "tools");
    fs.mkdirSync(tools);
    // OpenCode's own postinstall picks the platform binary, so its scripts run.
    if (!binary) must(spawnSync("npm", ["install", "--no-audit", "--no-fund", "--prefix", tools, `${v2 ? "@opencode/cli" : "opencode-ai"}@${version}`], { encoding: "utf8" }), "npm install opencode");
    const opencode = binary ? path.resolve(binary) : path.join(tools, "node_modules", ".bin", "opencode");
    const reported = spawnSync(opencode, ["--version"], { env: { PATH: process.env.PATH, HOME: tools }, encoding: "utf8" });
    if (!reported.stdout?.includes(version)) throw new Error(`${opencode} does not run as OpenCode ${version}`);
    // The first supported versions name --auto differently. yargs prints its help on stdout or stderr.
    const help = spawnSync(opencode, ["run", "--help"], { env: { PATH: process.env.PATH, HOME: tools }, encoding: "utf8" });
    const auto = `${help.stdout}${help.stderr}`.match(/--(?:auto|dangerously-skip-permissions)\b/)?.[0];
    if (!auto) throw new Error(`OpenCode ${version} has no option that approves permissions`);
    console.log(`external network during the sessions: ${isolated ? "blocked" : "not blocked on this system"}`);

    const [{ filename }] = JSON.parse(must(spawnSync("npm", ["pack", "--json", "--pack-destination", root], { cwd: ROOT, encoding: "utf8" }), "npm pack"));
    must(spawnSync("tar", ["-xzf", path.join(root, filename), "-C", root], { encoding: "utf8" }), "tar");

    for (const customTarget of [false, true]) {
      const base = path.join(root, customTarget ? "custom" : "default");
      const home = path.join(base, "home");
      const project = path.join(base, "project");
      fs.mkdirSync(home, { recursive: true });
      fs.mkdirSync(project);
      const provider = {
        npm: "@ai-sdk/openai-compatible",
        name: "OAK scripted provider",
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "synthetic" },
        models: { m: { name: "m", limit: { context: 200000, output: 8000 } } },
      };
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ enabled_providers: ["oakfake"], provider: { oakfake: provider } }),
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        ...(customTarget ? { OPENCODE_CONFIG_DIR: path.join(base, "config") } : {}),
      };
      for (const line of fs.readFileSync(path.join(ROOT, "env.example"), "utf8").matchAll(/^export (OPENCODE_\w*MODEL)=/gm)) {
        env[line[1]] = "oakfake/m";
      }
      fs.writeFileSync(path.join(project, ".env"), `TOKEN=${SECRET}\n`);
      fs.writeFileSync(path.join(project, "notes.txt"), `${PLAIN}\n`);
      must(spawnSync("git", ["init", "-q"], { cwd: project, env, encoding: "utf8" }), "git init");
      must(spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.invalid", "commit", "-q", "--allow-empty", "-m", SUBJECT], { cwd: project, env, encoding: "utf8" }), "git commit");
      must(spawnSync(process.execPath, [path.join(root, "package", "scripts", "oak.mjs"), "install"], { env, encoding: "utf8" }), "oak install");
      const target = env.OPENCODE_CONFIG_DIR ?? path.join(home, ".config", "opencode");
      const session = (agent, ...flags) => ["run", ...(v2 ? ["--standalone"] : []), ...flags, "--agent", agent, "go"];

      requireScriptedProvider(opencode, v2, { cwd: project, env });
      if (!v2) {
        // Loading a skill needs ripgrep, which OpenCode 1 may have to download.
        state.script = [{ tool: "skill", args: { name: SESSIONS[0].skill } }];
        await runSession(opencode, session("lead"), { cwd: project, env });
      }

      for (const { agent, skill, proof } of SESSIONS) {
        const label = `opencode ${version}, ${customTarget ? "custom config dir" : "default config dir"}, ${agent}`;
        state.requests.length = 0;
        state.script = [
          { tool: "skill", args: { name: skill, id: skill } },
          { tool: v2 ? "shell" : "bash", args: { command: "git log -1 --format=%s", description: "go" } },
          // The same call on an ordinary file proves that only `.env` is held back.
          ...["notes.txt", ".env"].map((name) => path.join(project, name))
            .map((file) => ({ tool: "read", args: { filePath: file, path: file } })),
        ];
        const run = await runSession(...withoutNetwork(opencode, session(agent)), { cwd: project, env });
        const seen = state.requests.join("\n");
        if (state.requests.length === 0) throw new Error(`${label}: the first session never reached the model\n${run.stderr.slice(-1500)}`);
        if (!seen.includes(proof)) throw new Error(`${label}: skill ${skill} did not deliver its contract`);
        if (state.script.length > 0) throw new Error(`${label}: the session stopped before reading .env`);
        if (!seen.includes(SUBJECT)) throw new Error(`${label}: a command the agent may run was not run`);
        if (!seen.includes(PLAIN)) throw new Error(`${label}: an ordinary file could not be read`);
        if (seen.includes(SECRET)) throw new Error(`${label}: .env was read without asking`);
        if (run.signal) throw new Error(`${label}: the session did not end`);
        // Only an agent that coordinates is offered a way to start another one.
        // `opencode_worktree_remove` follows the `edit` permission.
        const starters = JSON.parse(state.requests[0]).tools.map((tool) => tool.function.name)
          .filter((name) => /^(?:task|subagent|execute)$|^automation_|^opencode_(?!worktree_remove$)/.test(name)).join();
        if (starters !== (agent === "lead" ? (v2 ? "subagent" : "task") : "")) {
          throw new Error(`${label}: it can start another agent with: ${starters || "nothing"}`);
        }
        console.log(`ok: ${label}`);

        const commands = SHELL_CALLS[agent];
        const { bash } = agentPermissions(fs.readFileSync(path.join(target, "agents", `${agent}.md`), "utf8"));
        state.requests.length = 0;
        state.script = commands.map((command) => ({ tool: v2 ? "shell" : "bash", args: { command, description: "go" } }));
        await runSession(...withoutNetwork(opencode, session(agent, auto)), { cwd: project, env });
        const results = state.requests.length > 0 ? toolResults(state) : [];
        if (results.length !== commands.length) throw new Error(`${label}: ${results.length} of ${commands.length} shell calls were answered`);
        for (const [index, command] of commands.entries()) {
          const refused = REFUSED.test(results[index]);
          const expected = resolvePermission(bash, command);
          if (refused !== (expected === "deny")) {
            throw new Error(`${label}: the checker resolves \`${command}\` to ${expected}, but OpenCode ${refused ? "refused" : "ran"} it`);
          }
        }
        if (fs.existsSync(path.join(project, "lead-ran"))) throw new Error(`${label}: lead wrote a file through its shell`);
        console.log(`ok: ${label}, ${commands.length} shell calls with ${auto} resolve as the checker says`);
      }
    }
  } finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

main(process.argv[2], process.argv[3]).catch((error) => {
  console.error(`first session smoke failed: ${error.message}`);
  process.exitCode = 1;
});
