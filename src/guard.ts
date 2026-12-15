import { isIP } from "node:net";

// A monitor makes the server fetch whatever URL it is given. Left unchecked, that lets
// anyone who can add a monitor reach services that are only visible from the server
// itself (cloud metadata endpoints, admin panels on localhost). This is the guard.

function privateV4(host: string): boolean {
  const [a, b] = host.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function privateV6(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("::ffff:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  );
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) === 4) return privateV4(host);
  if (isIP(host) === 6) return privateV6(host);
  return host === "localhost" || /\.(localhost|local|internal|lan)$/.test(host) || !host.includes(".");
}

// Returns the normalised URL, or throws a RangeError that says what is wrong with it.
export function checkTarget(input: string, allowPrivate = false): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new RangeError("must be a full URL like https://example.com");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new RangeError("must use http or https");
  if (url.username !== "" || url.password !== "") throw new RangeError("must not contain a username or password");
  if (!allowPrivate && isPrivateHost(url.hostname)) throw new RangeError("must not point at a private or local address");
  return url.toString();
}
