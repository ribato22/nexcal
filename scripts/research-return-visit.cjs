// Facilitated usability study on an isolated clinic with synthetic appointments.
// Run with Node from the checkout that contains the Playwright dev dependency.
function studySession({ prototype }) {
  const selectionKey = "nexcal-study-repeat-service";
  const studyProvider = "Dr. Intan (simulasi)";
  document.addEventListener("submit", event => {
    if (location.pathname !== "/" || !event.target.querySelector('button[type="submit"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  const observe = callback => {
    const observer = new MutationObserver(callback);
    observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "aria-pressed"] });
    callback();
  };
  observe(() => {
    if (location.pathname !== "/admin/bookings") return;
    const detail = document.querySelector('dialog[open][aria-label="Detail reservasi"] .ops-visit');
    if (!detail) return;
    const shortcut = detail.querySelector("[data-return-visit-link]");
    if (shortcut) {
      if (!prototype) shortcut.style.display = "none";
      return;
    }
    // Older study images use the local prototype for this comparison.
    if (!prototype || detail.querySelector("[data-study-action]")) return;
    const [service, provider] = (detail.querySelector("header p")?.textContent || "").split(" · ");
    if (!service || provider !== studyProvider || detail.querySelector("h2")?.textContent !== "Ayu Simulasi") return;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.studyAction = "return";
    button.className = "ops-primary";
    button.textContent = "Pesan kunjungan berikutnya";
    button.onclick = () => {
      sessionStorage.setItem(selectionKey, service);
      location.assign("/");
    };
    const footer = document.createElement("footer");
    footer.append(button);
    detail.append(footer);
  });
  if (prototype && location.pathname === "/") {
    const service = sessionStorage.getItem(selectionKey);
    if (!service) return;
    sessionStorage.removeItem(selectionKey);
    let advanced = false;
    observe(() => {
      if (advanced) return;
      const providers = [...document.querySelectorAll("button.pt-provider")];
      if (providers.length) {
        const matching = providers.filter(button => button.querySelector("strong")?.textContent.trim() === studyProvider);
        if (matching.length !== 1) return;
        if (matching[0].getAttribute("aria-pressed") !== "true") {
          matching[0].click();
          return;
        }
      }
      const selected = [...document.querySelectorAll(".pt-summary dt")].find(term => term.textContent === "Praktisi");
      if (selected?.nextElementSibling?.textContent !== studyProvider) return;
      const matches = [...document.querySelectorAll("button.pt-service")].filter(
        button => button.querySelector("strong")?.textContent.trim() === service);
      if (matches.length !== 1) return;
      if (matches[0].getAttribute("aria-pressed") !== "true") {
        matches[0].click();
        return;
      }
      const next = [...document.querySelectorAll("button.pt-primary")].find(
        button => button.textContent.trim() === "Pilih jadwal" && !button.disabled);
      if (next) { advanced = true; next.click(); }
    });
  }
}

async function launch() {
  const [variant, address] = process.argv.slice(2);
  const url = address && URL.canParse(address) ? new URL(address) : null;
  if (!["biasa", "prototipe"].includes(variant) || !url || url.protocol !== "http:" ||
      !["localhost", "127.0.0.1"].includes(url.hostname) || url.username || url.password) {
    throw Error("Masukkan alamat klinik simulasi yang sudah disiapkan. Gunakan: node scripts/research-return-visit.cjs biasa|prototipe http://127.0.0.1:PORT_STUDI");
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: false, ...(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" }) });
  try {
    const context = await browser.newContext({ locale: "id-ID", timezoneId: "Asia/Jakarta", serviceWorkers: "block" });
    await context.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    await context.addInitScript(studySession, { prototype: variant === "prototipe" });
    const page = await context.newPage();
    await page.goto(url.origin + "/admin/bookings");
    console.log("Masuk sebagai Resepsionis simulasi dan buka detail Ayu Simulasi. Tutup jendela untuk mengakhiri sesi.");
    await page.waitForEvent("close", { timeout: 0 });
  } finally { await browser.close(); }
}

module.exports = studySession;
if (require.main === module) launch().catch(error => { console.error(error.message); process.exitCode = 1; });
