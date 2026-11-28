// SSRF-conscious policy for every Open Design URL the tools touch.
//
// The operator sets OPEN_DESIGN_URL and that value is trusted configuration.
// A per-call `baseUrl` argument is model or user input, so it is rejected
// unless the operator opts in with OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1 and
// the exact origin appears in OPEN_DESIGN_ALLOWED_BASE_URLS.
//
// Denial covers loopback, link-local (including the 169.254.169.254 metadata
// address), cloud metadata hostnames, RFC1918, CGNAT, ULA and IPv4-mapped
// addresses, after normalizing decimal, hexadecimal, octal and trailing-dot
// host forms. Names are resolved through an injectable resolver
// because the tools run inside OpenCode, not inside this repository.
//
// Residual TOCTOU, accepted deliberately: this module resolves and validates a
// name, then the request layer connects by hostname again. Between those two
// steps DNS could answer differently (DNS rebinding). Closing that gap needs a
// custom HTTP dispatcher pinned to the validated address, which would add a
// dependency or a non-standard transport. The exposure is bounded by the
// operator allowlist and by the LAN profile's authentication gateway.

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

const PROJECT_PATH = /\/projects(?:\/|$)/;
const DENIED_HOSTNAMES = ["localhost", "metadata.google.internal"];

export const OPEN_DESIGN_URL_POLICY_LIMITS = Object.freeze({
  maxRedirects: 5,
});

function stripBrackets(value) {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}

function normalizedHostname(hostname) {
  return stripBrackets(String(hostname ?? "").trim().toLowerCase()).replace(/\.+$/, "");
}

function deny(message) {
  const error = new Error(message);
  error.code = "OPEN_DESIGN_UNSAFE_URL";
  return error;
}

function ipv4Octets(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^[0-9]{1,3}$/.test(part) ? Number(part) : NaN));
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : null;
}

function isDeniedIpv4(address) {
  const octets = ipv4Octets(address);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0 and 0.0.0.0/8
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 169 && b === 254) return true; // link-local and cloud metadata
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking range
  if (a >= 224) return true; // multicast, reserved and broadcast
  return false;
}

function expandDottedIpv6(address) {
  const match = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (!match) return address;
  const octets = ipv4Octets(match[2]);
  if (!octets) return address;
  const high = ((octets[0] << 8) | octets[1]).toString(16);
  const low = ((octets[2] << 8) | octets[3]).toString(16);
  return `${match[1]}${high}:${low}`;
}

function ipv6Groups(address) {
  const [head, tail] = expandDottedIpv6(address).split("::");
  if (tail === undefined) {
    const groups = address.split(":");
    return groups.length === 8 ? groups.map((group) => Number.parseInt(group, 16)) : null;
  }
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const fill = 8 - left.length - right.length;
  if (fill < 1) return null;
  const groups = [...left, ...Array.from({ length: fill }, () => "0"), ...right]
    .map((group) => Number.parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group)) ? groups : null;
}

function groupsToIpv4(high, low) {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isDeniedIpv6(address) {
  const groups = ipv6Groups(address);
  if (!groups) return true;
  const [first] = groups;
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2002) return true; // 2002::/16 6to4, embeds an IPv4 address
  const mapped = groups.slice(0, 5).every((group) => group === 0);
  if (mapped && groups[5] === 0xffff) {
    return isDeniedIpv4(groupsToIpv4(groups[6], groups[7])); // ::ffff:a.b.c.d
  }
  if (mapped && groups[5] === 0) {
    return isDeniedIpv4(groupsToIpv4(groups[6], groups[7])); // IPv4-compatible
  }
  return false;
}

// Synchronous and total: any value that is not a well-formed address is denied.
export function isDeniedAddress(address) {
  if (typeof address !== "string") return true;
  const value = normalizedHostname(address);
  if (value === "") return true;
  const version = isIP(value);
  if (version === 4) return isDeniedIpv4(value);
  if (version === 6) return isDeniedIpv6(value);
  return true;
}

function parseBaseUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw deny("Open Design base URL must be a non-empty http(s) URL");
  }

  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw deny("Open Design base URL is not a valid URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw deny("Open Design base URL must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw deny("Open Design base URL must not embed credentials");
  }
  if (url.hash !== "") {
    throw deny("Open Design base URL must not contain a fragment");
  }
  if (url.hostname === "") {
    throw deny("Open Design base URL must include a host");
  }
  if (PROJECT_PATH.test(url.pathname)) {
    throw deny("OPEN_DESIGN_URL must be the Open Design base URL, not a project or file URL.");
  }

  return url;
}

function normalizeBase(url) {
  return url.href.replace(/\/+$/, "");
}

async function resolveHost(address, lookup) {
  const resolver = lookup === undefined ? dnsLookup : lookup;
  if (typeof resolver !== "function") {
    throw deny("Open Design base URL host cannot be verified: no DNS resolver available");
  }

  let records;
  try {
    records = await resolver(address, { all: true });
  } catch {
    throw deny("Open Design base URL host could not be resolved");
  }

  const list = Array.isArray(records) ? records : [records];
  if (list.length === 0) throw deny("Open Design base URL host did not resolve to any address");

  for (const record of list) {
    const value = typeof record === "string" ? record : record?.address;
    if (!value || isDeniedAddress(value)) {
      throw deny("Open Design base URL host resolves to a disallowed address");
    }
  }
}

// Strict validation for a URL that may come from untrusted input.
export async function assertSafeBaseUrl(raw, { lookup } = {}) {
  const url = parseBaseUrl(raw);
  const hostname = normalizedHostname(url.hostname);

  if (DENIED_HOSTNAMES.includes(hostname) || hostname.endsWith(".localhost")) {
    throw deny("Open Design base URL host is not allowed");
  }

  if (isIP(hostname)) {
    if (isDeniedAddress(hostname)) {
      throw deny("Open Design base URL points at a disallowed address");
    }
    return normalizeBase(url);
  }

  await resolveHost(hostname, lookup);
  return normalizeBase(url);
}

// Redirect targets are revalidated on every hop. A hop that stays on the
// already-validated origin is accepted; anything else must pass the strict
// policy above.
export async function assertSafeRedirect(from, to, { lookup } = {}) {
  if (typeof to !== "string" || to.trim() === "") {
    throw deny("Open Design redirect is missing a Location header");
  }

  let base;
  let target;
  try {
    base = new URL(from);
    target = new URL(to.trim(), base);
  } catch {
    throw deny("Open Design redirect Location is not a valid URL");
  }

  target.hash = "";
  parseBaseUrl(target.href);

  if (target.origin === base.origin) return target.href;
  return assertSafeBaseUrl(target.href, { lookup });
}

function parseAllowlist(env) {
  return String(env.OPEN_DESIGN_ALLOWED_BASE_URLS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      try {
        return new URL(entry);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export async function resolveAllowedBaseUrl(input, env = {}) {
  const raw = input || env.OPEN_DESIGN_URL;
  if (!raw) {
    throw new Error(
      "OPEN_DESIGN_URL is not set. Example: export OPEN_DESIGN_URL='https://open-design.example.com'",
    );
  }

  const url = parseBaseUrl(raw);
  if (!input) return normalizeBase(url); // trusted operator configuration

  // Passing the already-configured base URL explicitly is harmless: it is the
  // same trusted value the operator set.
  if (env.OPEN_DESIGN_URL) {
    let configured = null;
    try {
      configured = parseBaseUrl(env.OPEN_DESIGN_URL);
    } catch {
      configured = null;
    }
    if (configured && normalizeBase(configured) === normalizeBase(url)) {
      return normalizeBase(url);
    }
  }

  if (String(env.OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE ?? "").trim() !== "1") {
    throw deny(
      "Per-call Open Design baseUrl requires OPEN_DESIGN_ALLOW_BASE_URL_OVERRIDE=1",
    );
  }

  const allowed = parseAllowlist(env).some((entry) => entry.origin === url.origin);
  if (!allowed) {
    throw deny(`${url.origin} is not listed in OPEN_DESIGN_ALLOWED_BASE_URLS`);
  }

  return normalizeBase(url);
}
