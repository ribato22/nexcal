import { createHash } from "node:crypto";

const filenamePattern = /^([A-Za-z0-9_-]{43})\.ics$/;

export function subscriptionHash(filename: string): string | null {
  const match = filename.match(filenamePattern);
  return match ? createHash("sha256").update(match[1]).digest("hex") : null;
}

export function subscriptionHashFromUrl(url: URL): string | null {
  const match = url.pathname.match(/^\/api\/calendar\/subscriptions\/([^/]+)$/);
  return match ? subscriptionHash(match[1]) : null;
}
