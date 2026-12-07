import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function prepareLocalHttps(directory, host) {
  const key = join(directory, "tls.key");
  const cert = join(directory, "tls.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=" + host, "-addext", "subjectAltName=DNS:" + host, "-keyout", key, "-out", cert], { stdio: "ignore" });
  // Only the checker subprocess resolves this domain on loopback.
  const lookup = join(directory, "fixture-dns.cjs");
  await writeFile(lookup, `require("node:dns").lookup = (name, options, callback) => {
    if (name !== ${JSON.stringify(host)}) throw Error("Unexpected DNS query");
    if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };`);
  return { key, cert, lookup };
}
