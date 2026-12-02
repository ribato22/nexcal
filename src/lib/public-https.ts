import { lookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

export function publicHttpsUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
    !url.hostname.includes(".") || isIP(url.hostname) ||
    url.hostname.startsWith("[") || url.href.length > 2048
  ) {
    throw new Error("A public HTTPS URL is required");
  }
  return url;
}

export function isPublicAddress(address: string): boolean {
  if (!isIP(address)) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === "unicast" && (
    ip.kind() === "ipv4" || ip.match(ipaddr.IPv6.parse("2000::"), 3)
  );
}

export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, family: options.family }, (error, addresses) => {
    if (error || !addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
      callback(new Error("A public address is required"), "");
      return;
    }
    // The socket uses the validated answers even if DNS changes before it connects.
    const [first] = addresses;
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};
