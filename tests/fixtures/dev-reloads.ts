import type { Page } from "playwright-core";

// Next dev can reload unrelated tabs while compiling a route. Keep the real
// hydration handshake, diagnostics and non-HMR traffic in multi-tab tests.
export async function ignoreDevReloads(page: Page) {
  await page.routeWebSocket(socket => socket.pathname === "/_next/hmr", socket => {
    socket.connectToServer().onMessage(frame => {
      if (typeof frame === "string") {
        try {
          const type = JSON.parse(frame)?.type;
          if (type === "reloadPage" || type === "turbopack-message") return;
        } catch {
          // Forward non-JSON frames unchanged.
        }
      }
      socket.send(frame);
    });
  });
}
