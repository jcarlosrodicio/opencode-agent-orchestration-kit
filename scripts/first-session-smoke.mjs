#!/usr/bin/env node
/**
 * What a new user meets: the packed kit installed into an empty HOME, with no
 * `npm ci`, and a first real OpenCode session in a project that is not this
 * repository. A scripted provider on loopback stands in for the model, so the
 * run needs no account and costs nothing; the only secret is synthetic.
 *
 * usage: first-session-smoke.mjs MAJOR.MINOR.PATCH
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// OpenCode 1 may first install its own plugin package, which took up to 4 minutes.
const SESSION_TIMEOUT_MS = 360_000;
const SECRET = "OAK_SYNTHETIC_VALUE_5d1e";
const PLAIN = "OAK_PLAIN_VALUE_7c2a";

// The `.env` read goes last: OpenCode may end the turn when it is refused.
const SESSIONS = [
  { agent: "lead", skill: "code-review-and-quality", proof: "Canonical Review Policy" },
  { agent: "developer", skill: "oak-contracts", proof: "The gate holds" },
];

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

async function main(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("usage: first-session-smoke.mjs MAJOR.MINOR.PATCH");
  const v2 = version.startsWith("2.");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oak-first-session-")));
  const { server, state, port } = await startProvider();
  try {
    const tools = path.join(root, "tools");
    fs.mkdirSync(tools);
    // OpenCode's own postinstall picks the platform binary, so its scripts run.
    must(spawnSync("npm", ["install", "--no-audit", "--no-fund", "--prefix", tools, `${v2 ? "@opencode/cli" : "opencode-ai"}@${version}`], { encoding: "utf8" }), "npm install opencode");
    const opencode = path.join(tools, "node_modules", ".bin", "opencode");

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
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { oakfake: provider } }),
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
      must(spawnSync(process.execPath, [path.join(root, "package", "scripts", "oak.mjs"), "install"], { env, encoding: "utf8" }), "oak install");

      for (const { agent, skill, proof } of SESSIONS) {
        const label = `opencode ${version}, ${customTarget ? "custom config dir" : "default config dir"}, ${agent}`;
        state.requests.length = 0;
        state.script = [
          { tool: "skill", args: { name: skill, id: skill } },
          // The same call on an ordinary file proves that only `.env` is held back.
          ...["notes.txt", ".env"].map((name) => path.join(project, name))
            .map((file) => ({ tool: "read", args: { filePath: file, path: file } })),
        ];
        const run = await runSession(opencode, ["run", ...(v2 ? ["--standalone"] : []), "--agent", agent, "go"], { cwd: project, env });
        const seen = state.requests.join("\n");
        if (state.requests.length === 0) throw new Error(`${label}: the first session never reached the model\n${run.stderr.slice(-1500)}`);
        if (!seen.includes(proof)) throw new Error(`${label}: skill ${skill} did not deliver its contract`);
        if (state.script.length > 0) throw new Error(`${label}: the session stopped before reading .env`);
        if (!seen.includes(PLAIN)) throw new Error(`${label}: an ordinary file could not be read`);
        if (seen.includes(SECRET)) throw new Error(`${label}: .env was read without asking`);
        if (run.signal) throw new Error(`${label}: the session did not end`);
        console.log(`ok: ${label}`);
      }
    }
  } finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

main(process.argv[2]).catch((error) => {
  console.error(`first session smoke failed: ${error.message}`);
  process.exitCode = 1;
});
