import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSafeBaseUrl,
  assertSafeRedirect,
  isDeniedAddress,
  resolveAllowedBaseUrl,
} from "../opencode/tools/open-design-url-policy.mjs";

const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
const publicLookup = async () => PUBLIC;
const privateLookup = async () => [{ address: "10.1.2.3", family: 4 }];

test("accepts a public https base URL after resolution", async () => {
  assert.equal(
    await assertSafeBaseUrl("https://open-design.example.com/", { lookup: publicLookup }),
    "https://open-design.example.com",
  );
  assert.equal(
    await assertSafeBaseUrl("http://open-design.example.com:8080/base", { lookup: publicLookup }),
    "http://open-design.example.com:8080/base",
  );
});

test("rejects loopback host forms, including obfuscated IPv4", async () => {
  for (const url of [
    "http://127.0.0.1:7456",
    "http://127.1:7456",
    "http://2130706433:7456",
    "http://0x7f000001:7456",
    "http://0177.0.0.1:7456",
    "http://localhost:7456",
    "http://design.localhost:7456",
    "http://[::1]:7456",
    "http://[::ffff:127.0.0.1]:7456",
    "http://0.0.0.0:7456",
  ]) {
    await assert.rejects(
      assertSafeBaseUrl(url, { lookup: publicLookup }),
      /not allowed|disallowed/,
      url,
    );
  }
});

test("rejects link-local, metadata, RFC1918, CGNAT and ULA targets", async () => {
  for (const url of [
    "http://169.254.1.1",
    "http://169.254.169.254/latest/meta-data",
    "http://metadata.google.internal/computeMetadata/v1",
    "http://10.0.0.5",
    "http://172.16.4.2",
    "http://172.31.255.1",
    "http://192.168.1.50:7456",
    "http://100.64.0.1",
    "http://[fe80::1]",
    "http://[fd00::1]",
    "http://[fc00::1]",
  ]) {
    await assert.rejects(
      assertSafeBaseUrl(url, { lookup: publicLookup }),
      /not allowed|disallowed/,
      url,
    );
  }
});

test("rejects a name that resolves to a private address", async () => {
  await assert.rejects(
    assertSafeBaseUrl("https://internal.example.com", { lookup: privateLookup }),
    /resolves to a disallowed address/,
  );
  await assert.rejects(
    assertSafeBaseUrl("https://internal.example.com", {
      lookup: async () => [{ address: "93.184.216.34" }, { address: "192.168.0.10" }],
    }),
    /resolves to a disallowed address/,
  );
});

test("fails closed when a name cannot be resolved or no resolver exists", async () => {
  await assert.rejects(
    assertSafeBaseUrl("https://unresolvable.example.com", {
      lookup: async () => {
        throw new Error("ENOTFOUND");
      },
    }),
    /could not be resolved/,
  );
  await assert.rejects(
    assertSafeBaseUrl("https://open-design.example.com", { lookup: null }),
    /no DNS resolver available/,
  );
  await assert.rejects(
    assertSafeBaseUrl("https://open-design.example.com", { lookup: async () => [] }),
    /did not resolve/,
  );
});

test("rejects unsupported schemes, credentials, fragments and project URLs", async () => {
  for (const url of [
    "file:///etc/passwd",
    "data:text/html,hi",
    "ftp://open-design.example.com",
    "https://user:secret@open-design.example.com",
    "https://open-design.example.com/#frag",
    "https://open-design.example.com/projects/my-project",
    "https://open-design.example.com/projects/my-project/files/index.html",
    "https://open-design.example.com/%2e/projects/x",
  ]) {
    await assert.rejects(assertSafeBaseUrl(url, { lookup: publicLookup }), undefined, url);
  }
});

test("isDeniedAddress is total over malformed and mapped input", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "fd12::1",
    "fe80::1",
    "not-an-ip",
    "",
  ]) {
    assert.equal(isDeniedAddress(address), true, address);
  }
  assert.equal(isDeniedAddress("93.184.216.34"), false);
  assert.equal(isDeniedAddress("2606:4700:4700::1111"), false);
});

test("redirects keep the validated origin and revalidate everything else", async () => {
  assert.equal(
    await assertSafeRedirect("https://open-design.example.com/api/health", "/api/agents", {
      lookup: publicLookup,
    }),
    "https://open-design.example.com/api/agents",
  );
  assert.equal(
    await assertSafeRedirect("https://open-design.example.com/api/health", "/app#route", {
      lookup: publicLookup,
    }),
    "https://open-design.example.com/app",
  );
  await assert.rejects(
    assertSafeRedirect("https://open-design.example.com/api/health", "http://169.254.169.254/", {
      lookup: publicLookup,
    }),
    /disallowed/,
  );
  await assert.rejects(
    assertSafeRedirect("https://open-design.example.com/api/health", "http://192.168.1.50/", {
      lookup: publicLookup,
    }),
    /not allowed|disallowed/,
  );
  await assert.rejects(
    assertSafeRedirect("https://open-design.example.com/api/health", 42, { lookup: publicLookup }),
    /missing a Location/,
  );
  await assert.rejects(
    assertSafeRedirect("https://open-design.example.com/api/health", "", { lookup: publicLookup }),
    /missing a Location/,
  );
});

test("per-call baseUrl overrides are fail-closed and allowlisted", async () => {
  const env = {
    OPEN_DESIGN_URL: "https://open-design.example.com",
    OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE: "0",
    OPEN_DESIGN_ALLOWED_BASE_URLS: "https://staging.example.com",
  };

  await assert.rejects(
    resolveAllowedBaseUrl("https://staging.example.com", env),
    /OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1/,
  );

  const optedIn = { ...env, OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE: "1" };
  assert.equal(
    await resolveAllowedBaseUrl("https://staging.example.com/", optedIn),
    "https://staging.example.com",
  );

  await assert.rejects(
    resolveAllowedBaseUrl("https://evil.example.net", optedIn),
    /not listed in OPEN_DESIGN_ALLOWED_BASE_URLS/,
  );
});

test("the environment base URL is trusted operator configuration", async () => {
  assert.equal(
    await resolveAllowedBaseUrl(undefined, { OPEN_DESIGN_URL: "http://127.0.0.1:7456/" }),
    "http://127.0.0.1:7456",
  );
  await assert.rejects(resolveAllowedBaseUrl(undefined, {}), /OPEN_DESIGN_URL is not set/);
  await assert.rejects(
    resolveAllowedBaseUrl(undefined, { OPEN_DESIGN_URL: "https://cert.example.com/projects/x" }),
    /must be the Open Design base URL/,
  );
  await assert.rejects(
    resolveAllowedBaseUrl(undefined, { OPEN_DESIGN_URL: "file:///tmp/open-design" }),
    /http or https/,
  );
});

test("passing the configured base URL explicitly needs no override", async () => {
  const env = { OPEN_DESIGN_URL: "https://open-design.example.com/" };
  assert.equal(
    await resolveAllowedBaseUrl("https://open-design.example.com", env),
    "https://open-design.example.com",
  );
  await assert.rejects(
    resolveAllowedBaseUrl("https://other.example.com", env),
    /OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1/,
  );
});

test("rejects special-purpose IPv4 ranges", async () => {
  for (const url of [
    "http://192.0.0.8",
    "http://198.18.0.1",
    "http://198.19.255.254",
    "http://224.0.0.1",
    "http://239.255.255.250",
    "http://240.0.0.1",
    "http://255.255.255.255",
  ]) {
    await assert.rejects(
      assertSafeBaseUrl(url, { lookup: publicLookup }),
      /disallowed/,
      url,
    );
  }
  for (const address of ["192.0.0.8", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255"]) {
    assert.equal(isDeniedAddress(address), true, address);
  }
  assert.equal(isDeniedAddress("198.20.0.1"), false);
  assert.equal(isDeniedAddress("192.0.2.10"), false);
});

test("rejects IPv6 multicast and 6to4 ranges at the boundary", async () => {
  for (const url of [
    "http://[ff00::1]",
    "http://[ff02::1]",
    "http://[2002:7f00:1::]",
    "http://[2002:a9fe:a9fe::]",
  ]) {
    await assert.rejects(
      assertSafeBaseUrl(url, { lookup: publicLookup }),
      /disallowed/,
      url,
    );
  }
  for (const address of ["ff00::1", "ff02::1", "2002:7f00:1::", "[2002:a9fe:a9fe::]"]) {
    assert.equal(isDeniedAddress(address), true, address);
  }
  assert.equal(isDeniedAddress("2001:db8::1"), false);
  assert.equal(isDeniedAddress("2606:4700:4700::1111"), false);
});
