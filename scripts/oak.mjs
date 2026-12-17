#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { resolveTarget } from "./manage-installation.mjs";

export const OAK_COMMANDS = [
  "install",
  "upgrade",
  "doctor",
  "check",
  "replay",
  "state",
  "run",
  "deliver",
  "verify",
  "uninstall",
  "rollback",
  "version",
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.dirname(path.dirname(SCRIPT_PATH));

export const OAK_ENTRYPOINTS = Object.freeze({
  manager: path.join(REPOSITORY_ROOT, "scripts", "manage-installation.mjs"),
  version: path.join(REPOSITORY_ROOT, "scripts", "version.mjs"),
  check: path.join(REPOSITORY_ROOT, "opencode", "scripts", "check-harness.mjs"),
  replay: path.join(REPOSITORY_ROOT, "opencode", "scripts", "replay-routing.mjs"),
  state: path.join(REPOSITORY_ROOT, "opencode", "scripts", "loop-state.mjs"),
  run: path.join(REPOSITORY_ROOT, "opencode", "scripts", "task-run.mjs"),
  deliver: path.join(REPOSITORY_ROOT, "opencode", "scripts", "deliver.mjs"),
  verify: path.join(REPOSITORY_ROOT, "opencode", "scripts", "adaptive-verification.mjs"),
});

export const OAK_REPLAY_DEFAULTS = Object.freeze({
  corpus: path.join(
    REPOSITORY_ROOT,
    "opencode",
    "docs",
    "ai",
    "evolution",
    "benchmarks",
    "router-scenarios.jsonl",
  ),
  fixtures: path.join(
    REPOSITORY_ROOT,
    "opencode",
    "docs",
    "ai",
    "evolution",
    "benchmarks",
    "replay-fixtures.jsonl",
  ),
});

const HELP = {
  install: "Usage: oak install [--dry-run] [--force] [--target PATH]",
  upgrade: "Usage: oak upgrade [--dry-run] [--keep FILE]... [--target PATH]",
  doctor: "Usage: oak doctor [--accept-preserved PATH] [--target PATH]",
  check: "Usage: oak check [--target PATH]",
  replay: "Usage: oak replay [--corpus PATH] [--fixtures PATH] [--output PATH]",
  state: "Usage: oak state <init|resume|record|release|inspect|attest-review|repair|migrate> --root PATH [options]",
  run: "Usage: oak run <start|status|event|close> --root PATH [options]",
  deliver: "Usage: oak deliver <pr|checks> --root PATH [options]",
  verify: "Usage: oak verify <plan|verify|inspect> --root PATH [--slug SLUG]",
  uninstall: "Usage: oak uninstall [--dry-run] [--yes] [--target PATH]",
  rollback: "Usage: oak rollback [--dry-run] [--target PATH]",
  version: "Usage: oak version",
};
const ABOUT = {
  install: "Copy the kit into your OpenCode configuration. Your own files stay",
  upgrade: "Update an installation. --keep FILE keeps a kit file you changed",
  doctor: "Check the installation and say what to do about each problem",
  check: "Validate the installed agents, commands and permissions",
  replay: "Replay the routing examples of the kit, without a model",
  state: "Record the state of a /loop or /autonomous task",
  run: "Tie the sessions of one task together",
  deliver: "Push a reviewed branch and open its pull request",
  verify: "Plan, run or inspect the checks a change needs",
  uninstall: "Remove the kit. Files you changed stay",
  rollback: "Undo the last install, upgrade or uninstall",
  version: "Print the version of the kit",
};
const LIFECYCLE_COMMANDS = new Set([
  "install",
  "upgrade",
  "doctor",
  "uninstall",
  "rollback",
]);

export function renderOakHelp(command) {
  if (command) return `${HELP[command]}\n\n${ABOUT[command]}.\n`;
  return `Usage: oak <command> [options]

Commands:
${OAK_COMMANDS.map((name) => `  ${name.padEnd(10)} ${ABOUT[name]}`).join("\n")}

First time: oak install --dry-run, then oak install, then start opencode.
Options of a command: oak <command> --help
`;
}

function runNode(entrypoint, args, options, runtime) {
  const result = runtime.run(process.execPath, [entrypoint, ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: "inherit",
    shell: false,
  });
  if (result?.error || result?.signal || !Number.isInteger(result?.status)) {
    runtime.stderr.write(`oak: unable to run ${options.label}\n`);
    return 2;
  }
  return result.status;
}

function invalid(stderr, message) {
  stderr.write(`oak: ${message}\n`);
  return 2;
}

export function resolveCheckTarget(options, env = process.env) {
  return resolveTarget(options, env);
}

function dispatchCheck(args, runtime) {
  let target;
  if (args.length === 0) {
    target = undefined;
  } else if (args.length === 2 && args[0] === "--target" && args[1] && !args[1].startsWith("--")) {
    target = args[1];
  } else {
    return invalid(runtime.stderr, "invalid check arguments");
  }
  let absoluteTarget;
  let stat;
  try {
    absoluteTarget = path.resolve(resolveCheckTarget({ target }, runtime.env));
    stat = runtime.fsOps.lstatSync(absoluteTarget);
  } catch {
    return invalid(runtime.stderr, "check target is unavailable: run oak install first, or pass --target PATH");
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return invalid(runtime.stderr, "check target must be a non-symlink directory");
  }
  return runNode(
    OAK_ENTRYPOINTS.check,
    [],
    { cwd: absoluteTarget, env: runtime.env, label: "check" },
    runtime,
  );
}

function dispatchReplay(args, runtime) {
  const values = new Map();
  const allowed = new Set(["--corpus", "--fixtures", "--output"]);
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!allowed.has(flag) || values.has(flag) || !value || value.startsWith("--")) {
      return invalid(runtime.stderr, "invalid replay arguments");
    }
    values.set(flag, value);
  }
  const replayArgs = [
    "--corpus",
    values.get("--corpus") ?? OAK_REPLAY_DEFAULTS.corpus,
    "--fixtures",
    values.get("--fixtures") ?? OAK_REPLAY_DEFAULTS.fixtures,
  ];
  if (values.has("--output")) replayArgs.push("--output", values.get("--output"));
  return runNode(
    OAK_ENTRYPOINTS.replay,
    replayArgs,
    { cwd: runtime.cwd, env: runtime.env, label: "replay" },
    runtime,
  );
}

function dispatchState(args, runtime) {
  const [action, ...options] = args;
  const actions = new Set(["init", "resume", "record", "release", "inspect", "attest-review", "repair", "migrate"]);
  const valueFlags = new Set([
    "--root",
    "--slug",
    "--contract",
    "--git-baseline",
    "--session-id",
    "--action-id",
    "--planned-iterations",
    "--iteration",
    "--completed-step",
    "--blocking-cause",
    "--status",
    "--approval-status",
    "--reviewer-session-id",
    "--reviewer-agent",
    "--reviewer-verdict",
  ]);
  const booleanFlags = new Set(["--release-lock", "--truncate-tail"]);
  if (!actions.has(action)) return invalid(runtime.stderr, "invalid state action");

  let root;
  for (let index = 0; index < options.length; index += 1) {
    const flag = options[index];
    if (booleanFlags.has(flag)) continue;
    if (!valueFlags.has(flag)) return invalid(runtime.stderr, "invalid state arguments");
    const value = options[index + 1];
    if (!value || value.startsWith("--")) return invalid(runtime.stderr, "invalid state arguments");
    if (flag === "--root") {
      if (root !== undefined) return invalid(runtime.stderr, "invalid state arguments");
      root = value;
    }
    index += 1;
  }
  if (root === undefined) return invalid(runtime.stderr, "state requires --root PATH");
  return runNode(
    OAK_ENTRYPOINTS.state,
    args,
    { cwd: path.resolve(root), env: runtime.env, label: "state" },
    runtime,
  );
}

function dispatchRun(args, runtime) {
  const [action, ...options] = args;
  const actions = new Set(["start", "status", "event", "close"]);
  const valueFlags = new Set(["--root", "--slug", "--kind", "--type", "--output"]);
  if (!actions.has(action)) return invalid(runtime.stderr, "invalid run action");

  let root;
  for (let index = 0; index < options.length; index += 1) {
    const token = options[index];
    if (!token.startsWith("--")) {
      if (action !== "event" || token.indexOf("=") <= 0) return invalid(runtime.stderr, "invalid run arguments");
      continue;
    }
    if (!valueFlags.has(token)) return invalid(runtime.stderr, "invalid run arguments");
    const value = options[index + 1];
    if (!value || value.startsWith("--")) return invalid(runtime.stderr, "invalid run arguments");
    if (token === "--root") {
      if (root !== undefined) return invalid(runtime.stderr, "invalid run arguments");
      root = value;
    }
    index += 1;
  }
  if (root === undefined) return invalid(runtime.stderr, "run requires --root PATH");
  return runNode(
    OAK_ENTRYPOINTS.run,
    args,
    { cwd: path.resolve(root), env: runtime.env, label: "run" },
    runtime,
  );
}

// There is no merge action, by design: delivery ends at an open pull request.
function dispatchDeliver(args, runtime) {
  const [action, ...options] = args;
  const actions = new Set(["pr", "checks"]);
  const valueFlags = new Set(["--root", "--slug", "--title", "--body-file", "--pr"]);
  if (!actions.has(action)) return invalid(runtime.stderr, "invalid deliver action");

  let root;
  for (let index = 0; index < options.length; index += 1) {
    const flag = options[index];
    if (!valueFlags.has(flag)) return invalid(runtime.stderr, "invalid deliver arguments");
    const value = options[index + 1];
    if (!value || value.startsWith("--")) return invalid(runtime.stderr, "invalid deliver arguments");
    if (flag === "--root") {
      if (root !== undefined) return invalid(runtime.stderr, "invalid deliver arguments");
      root = value;
    }
    index += 1;
  }
  if (root === undefined) return invalid(runtime.stderr, "deliver requires --root PATH");
  return runNode(
    OAK_ENTRYPOINTS.deliver,
    args,
    { cwd: path.resolve(root), env: runtime.env, label: "deliver" },
    runtime,
  );
}

// Verification has exactly one engine: the packaged adaptive-verification
// module, never a copy supplied by the target. `plan` and `inspect` run no
// command from the project - they read the tree, the base and the evidence -
// and `verify` runs only what the base policy or the base Norma runner selects,
// through that module. `oak verify` never selects, runs or narrows anything
// itself: it validates the closed argument shape and delegates.
function dispatchVerify(args, runtime) {
  const [action, ...options] = args;
  const actions = new Set(["plan", "verify", "inspect"]);
  if (!actions.has(action)) return invalid(runtime.stderr, "invalid verify arguments");

  let root;
  let slug;
  for (let index = 0; index < options.length; index += 1) {
    const flag = options[index];
    if (flag !== "--root" && flag !== "--slug") return invalid(runtime.stderr, "invalid verify arguments");
    const value = options[index + 1];
    if (!value || value.startsWith("--")) return invalid(runtime.stderr, "invalid verify arguments");
    if (flag === "--root") {
      if (root !== undefined) return invalid(runtime.stderr, "invalid verify arguments");
      root = value;
    } else {
      if (slug !== undefined) return invalid(runtime.stderr, "invalid verify arguments");
      slug = value;
    }
    index += 1;
  }
  if (root === undefined) return invalid(runtime.stderr, "verify requires --root PATH");
  // `plan` reads the change set and the policy; it never reads or writes
  // evidence, so a slug there would suggest an authority it does not have.
  if (action === "plan" && slug !== undefined) return invalid(runtime.stderr, "invalid verify arguments");
  if (action !== "plan" && slug === undefined) return invalid(runtime.stderr, `verify ${action} requires --slug SLUG`);

  let absoluteRoot;
  try {
    absoluteRoot = path.resolve(root);
    const stat = runtime.fsOps.lstatSync(absoluteRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("not a directory");
  } catch {
    return invalid(runtime.stderr, "verify root must be a non-symlink directory");
  }

  const forwarded = [action, "--root", absoluteRoot];
  if (slug !== undefined) forwarded.push("--slug", slug);
  return runNode(
    OAK_ENTRYPOINTS.verify,
    forwarded,
    { cwd: absoluteRoot, env: runtime.env, label: "verify" },
    runtime,
  );
}

export function dispatchOak(argv, deps = {}) {
  const runtime = {
    run: deps.run ?? spawnSync,
    stdout: deps.stdout ?? process.stdout,
    stderr: deps.stderr ?? process.stderr,
    env: deps.env ?? process.env,
    cwd: deps.cwd ?? process.cwd(),
    fsOps: deps.fsOps ?? fs,
  };

  if (argv.length === 1 && ["--help", "help"].includes(argv[0])) {
    runtime.stdout.write(renderOakHelp());
    return 0;
  }
  if (argv.length === 1 && ["--version", "version"].includes(argv[0])) {
    return runNode(
      OAK_ENTRYPOINTS.version,
      [],
      { cwd: runtime.cwd, env: runtime.env, label: "version" },
      runtime,
    );
  }
  const [command, ...rest] = argv;
  if (!OAK_COMMANDS.includes(command)) return invalid(runtime.stderr, "unknown or missing command; run oak --help");
  if (rest.length === 1 && rest[0] === "--help") {
    runtime.stdout.write(renderOakHelp(command));
    return 0;
  }
  if (command === "version") return invalid(runtime.stderr, "version accepts no arguments");
  if (command === "check") return dispatchCheck(rest, runtime);
  if (command === "replay") return dispatchReplay(rest, runtime);
  if (command === "state") return dispatchState(rest, runtime);
  if (command === "run") return dispatchRun(rest, runtime);
  if (command === "deliver") return dispatchDeliver(rest, runtime);
  if (command === "verify") return dispatchVerify(rest, runtime);
  if (LIFECYCLE_COMMANDS.has(command)) {
    return runNode(
      OAK_ENTRYPOINTS.manager,
      [command, ...rest],
      { cwd: runtime.cwd, env: runtime.env, label: command },
      runtime,
    );
  }
  return invalid(runtime.stderr, `${command} is not implemented`);
}

const isEntrypoint = process.argv[1]
  && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
if (isEntrypoint) process.exitCode = dispatchOak(process.argv.slice(2));
