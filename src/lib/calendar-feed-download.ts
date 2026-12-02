import { get } from "node:https";
import { publicHttpsUrl, publicLookup } from "./public-https";
export { isPublicAddress as isPublicCalendarAddress } from "./public-https";

const MAX_BYTES = 1024 * 1024;

export function calendarFeedUrl(value: string): URL {
  return publicHttpsUrl(value.trim().replace(/^webcal:\/\//i, "https://"));
}

export async function downloadCalendarFeed(value: string): Promise<string> {
  const signal = AbortSignal.timeout(5000);
  let url = calendarFeedUrl(value);

  for (let redirects = 0; redirects <= 2; redirects++) {
    const result = await new Promise<{ body: string } | { redirect: string }>((resolve, reject) => {
      get(url, { lookup: publicLookup, signal, agent: false }, async (response) => {
        try {
          if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
            response.destroy();
            resolve({ redirect: response.headers.location });
            return;
          }
          if (response.statusCode !== 200 || Number(response.headers["content-length"]) > MAX_BYTES) {
            throw new Error("Calendar feed unavailable");
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > MAX_BYTES) throw new Error("Calendar feed too large");
            chunks.push(chunk);
          }
          resolve({ body: Buffer.concat(chunks).toString("utf8") });
        } catch (error) {
          response.destroy();
          reject(error);
        }
      }).on("error", reject);
    });

    if ("body" in result) return result.body;
    url = calendarFeedUrl(new URL(result.redirect, url).href);
  }
  throw new Error("Too many calendar feed redirects");
}
