import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseComposeServices, parseDockerignore, parseTopLevelNetworks, validateOpenDesignCompose } from "./check-open-design-compose.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXTURE_FILES = [
  "docker/open-design/docker-compose.yml",
  "docker/open-design/.env.example",
  "docker/open-design/.dockerignore",
  "docker/open-design/auth-gateway.mjs",
  "docker/open-design/entrypoint.mjs",
  "docker/open-design/Dockerfile",
  "README.md",
];

function makeFixture(mutate = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "open-design-compose-"));
  for (const relative of FIXTURE_FILES) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(ROOT, relative), target);
  }
  mutate(root);
  return root;
}

function edit(root, relative, transform) {
  const file = path.join(root, relative);
  fs.writeFileSync(file, transform(fs.readFileSync(file, "utf8")));
}

test("the checked-out compose surface is loopback-first and LAN-gated", () => {
  assert.doesNotThrow(() => validateOpenDesignCompose());
});

test("parses services and their blocks textually", () => {
  const services = parseComposeServices(`
services:
  web:
    ports:
      - "127.0.0.1:7456:7456"
    environment:
      A: "1"
  lan:
    profiles: ["lan"]
    volumes:
      - ./data:/app/data
`);
  assert.deepEqual(Object.keys(services), ["web", "lan"]);
  assert.deepEqual(services.web.blocks.ports, ['- "127.0.0.1:7456:7456"']);
  assert.deepEqual(services.lan.blocks.profiles, ['["lan"]']);
});

test("rejects a default publish on every interface", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "- \"127.0.0.1:${OD_PORT:-7456}:7456\"",
      "- \"7456:7456\"",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must not publish 7456 on every interface/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects an OD_HOST binding in map form", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "    environment:\n      OD_PORT:",
      "    environment:\n      OD_HOST: 0.0.0.0\n      OD_PORT:",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must not set the inert OD_HOST or OD_PUBLIC_HOST/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects an OD_HOST binding in list form", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      `    environment:
      OD_PORT: \${OD_PORT:-7456}
      OPENCODE_CONFIG_DIR: \${OPENCODE_CONFIG_DIR:-/home/opencode/.config/opencode}
      OPENCODE_MODEL: \${OPENCODE_MODEL:-openai/gpt-5.5}
      OPENCODE_SMALL_MODEL: \${OPENCODE_SMALL_MODEL:-openai/gpt-5.5}
`,
      `    environment:
      - OD_HOST=0.0.0.0
      - OD_PORT=7456
`,
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must not set the inert OD_HOST or OD_PUBLIC_HOST/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a LAN profile without the explicit fail-closed mode", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "      OD_LAN_MODE: \"1\"\n",
      "",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must set OD_LAN_MODE=1/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a LAN profile without the token or with container auth", () => {
  const withoutToken = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "      OD_LAN_TOKEN: ${OD_LAN_TOKEN:-}\n",
      "",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(withoutToken), /must pass OD_LAN_TOKEN/);
  } finally {
    fs.rmSync(withoutToken, { recursive: true, force: true });
  }

  const withAuth = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "      - ./data-lan:/app/open-design/.od",
      "      - ./data-lan:/app/open-design/.od\n      - ./opencode-auth:/home/opencode/.local/share/opencode",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(withAuth), /must not mount opencode-auth/);
  } finally {
    fs.rmSync(withAuth, { recursive: true, force: true });
  }
});

test("rejects a LAN profile published without the gateway port", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "- \"${OD_LAN_BIND:-127.0.0.1}:${OD_LAN_PORT:-7458}:7457\"",
      "- \"${OD_LAN_BIND:-127.0.0.1}:${OD_LAN_PORT:-7458}:7456\"",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /authentication gateway port 7457/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects the legacy every-interface LAN bind default", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      '"${OD_LAN_BIND:-127.0.0.1}:${OD_LAN_PORT:-7458}:7457"',
      '"${OD_LAN_BIND:-0.0.0.0}:${OD_LAN_PORT:-7458}:7457"',
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /LAN bind.*127\.0\.0\.1|127\.0\.0\.1.*LAN bind/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects documenting an every-interface LAN bind", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/.env.example", (text) => text.replace(
      "# OD_LAN_BIND=127.0.0.1",
      "OD_LAN_BIND=0.0.0.0",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /OD_LAN_BIND.*127\.0\.0\.1|127\.0\.0\.1.*OD_LAN_BIND/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects services sharing a Docker network", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "      - od-local",
      "      - od-lan",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must not share a network/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a service that falls back to the implicit default network", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "    networks:\n      - od-lan\n",
      "",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /dedicated network/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a service network that is not declared at the top level", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      /^  od-lan:\n/m,
      "",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must be declared at the top level/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects an internal network that would block provider egress", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/docker-compose.yml", (text) => text.replace(
      "networks:\n  od-local:\n  od-lan:\n",
      "networks:\n  od-local:\n    internal: true\n  od-lan:\n",
    ));
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /internal: true/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const DOCKERIGNORE = "docker/open-design/.dockerignore";

test("parses the adapter build-context filter", () => {
  const patterns = parseDockerignore(fs.readFileSync(path.join(ROOT, DOCKERIGNORE), "utf8"));
  assert.equal(patterns[0], "*");
  assert.deepEqual(patterns.slice(1), ["!Dockerfile", "!entrypoint.mjs", "!auth-gateway.mjs"]);
});

test("the build context keeps only the files the image copies", () => {
  const patterns = parseDockerignore(fs.readFileSync(path.join(ROOT, DOCKERIGNORE), "utf8"));
  const included = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  for (const required of ["Dockerfile", "entrypoint.mjs", "auth-gateway.mjs"]) {
    assert.ok(included.includes(required), required);
  }
  for (const excluded of ["docker-compose.yml", ".env", ".env.example", "data/app.sqlite", "opencode-auth/state.json", "unknown.txt"]) {
    assert.equal(included.includes(excluded), false, excluded);
  }
});

test("rejects a build-context exception the image does not need", () => {
  const root = makeFixture((dir) => {
    edit(dir, DOCKERIGNORE, (text) => `${text}\n!env.local\n`);
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /unexpected build-context exception/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the published package keeps the build-context filter", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("docker/"));
  assert.equal(pkg.files.some((entry) => entry.startsWith("!docker/open-design/.dockerignore")), false);
});

test("rejects private address literals on public surfaces", () => {
  const root = makeFixture((dir) => {
    edit(dir, "README.md", (text) => `${text}\nhttp://192.168.1.50:7456\n`);
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /private address literal 192\.168\.1\.50/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a Dockerfile that rewrites loopback to 0.0.0.0", () => {
  const root = makeFixture((dir) => {
    edit(dir, "docker/open-design/Dockerfile", (text) => `${text}\nENV OD_HOST=0.0.0.0\n`);
  });
  try {
    assert.throws(() => validateOpenDesignCompose(root), /must not bind or rewrite to 0\.0\.0\.0/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
