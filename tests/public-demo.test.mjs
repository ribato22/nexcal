import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const mime = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".woff2": "font/woff2", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png",
  ".svg": "image/svg+xml", ".ico": "image/x-icon",
};
const prefix = "/nexcal/";

async function serveProjectPage(t) {
  const output = await mkdtemp(join(tmpdir(), "nexcal-public-demo-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const builder = fileURLToPath(new URL("../scripts/build-public-demo.mjs", import.meta.url));
  execFileSync(process.execPath, [builder, output]);
  const files = new Map();
  for (const file of await readdir(output, { recursive: true })) {
    if (extname(file)) files.set(prefix + file.split(sep).join("/"), join(output, file));
  }
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    const file = files.get(path === prefix ? prefix + "index.html" : path);
    if (request.method !== "GET" || !file) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(await readFile(file));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

async function tabTo(page, control) {
  await control.waitFor();
  for (let i = 0; i < 25; i++) {
    if (await control.evaluate(el => document.activeElement === el)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail("Control is unreachable by keyboard: " + await control.textContent());
}

async function assertFits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    "The page must fit the viewport without horizontal scrolling");
}

async function capture(page, name) {
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  await page.screenshot({ path: join(directory, name + ".png"), animations: "disabled", fullPage: true });
}

async function assertLedger(page) {
  const table = page.getByRole("table", { name: /Penerimaan reservasi BJ-001/i });
  await table.waitFor();
  const rows = await table.locator("tbody tr").allTextContents();
  assert.equal(rows.length, 2);
  for (const source of ["Midtrans", "Kasir"]) {
    const matching = rows.filter(row => row.includes(source));
    assert.equal(matching.length, 1, "Expected exactly one " + source + " receipt");
    assert.match(matching[0].replace(/\s/g, ""), /Rp175\.000/);
  }
  assert.match((await table.locator("tfoot").innerText()).replace(/\s/g, ""), /Rp350\.000/);
}

async function assertBalance(page, received, remaining) {
  const summary = page.getByRole("complementary", { name: "Ringkasan reservasi" });
  const amounts = await summary.getByRole("definition").allTextContents();
  assert.deepEqual(amounts.map(value => value.replace(/\s/g, "")), ["Rp350.000", received, remaining]);
}

test("public demo shows one booking and two receipts under the GitHub project path", async t => {
  const installHeading = "Coba dengan data contoh";
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.split(/\r?\n/).includes("### " + installHeading), "The demo installation guide should exist");
  const installUrl = "https://github.com/ribato22/nexcal/blob/main/README.md#" + installHeading.toLowerCase().replaceAll(" ", "-");
  const origin = await serveProjectPage(t);
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  for (const mobile of [false, true]) {
    const device = mobile ? "phone" : "desktop";
    await t.test(device, async () => {
      const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
      const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile,
        reducedMotion: "reduce", serviceWorkers: "block" });
      try {
        const unexpected = [];
        await context.route("**/*", route => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin === origin && url.pathname.startsWith(prefix) && request.method() === "GET") return route.continue();
          unexpected.push(request.method() + " " + url.href);
          return route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        page.on("pageerror", error => unexpected.push(error.message));
        page.on("response", r => { if (r.status() >= 400) unexpected.push(r.status() + " " + r.url()); });
        await page.goto(origin + prefix, { waitUntil: "networkidle" });
        const button = name => page.getByRole("button", { name, exact: true });
        const pay = button("Simulasikan DP Rp175.000");
        const settle = button("Catat pelunasan Rp175.000");
        const firstSlot = page.getByRole("radio", { name: "09.00", exact: true });
        assert.ok(await pay.isDisabled());
        await assertBalance(page, "Rp0", "Rp350.000");
        await assertFits(page);
        await capture(page, "public-demo-" + device + "-patient");
        if (mobile) {
          await page.getByRole("group", { name: "Pilih jam kunjungan" }).getByText("10.30", { exact: true }).tap();
          assert.ok(await page.getByRole("radio", { name: "10.30", exact: true }).isChecked());
          await pay.dblclick();
        } else {
          await tabTo(page, firstSlot);
          await page.keyboard.press("Space");
          await page.keyboard.press("ArrowRight");
          assert.ok(await page.getByRole("radio", { name: "10.30", exact: true }).isChecked());
          await tabTo(page, pay);
          await page.keyboard.press("Enter");
        }
        await page.reload();
        if (await button("Lanjut ke kasir").isVisible()) {
          await button("Lanjut ke kasir").click();
          assert.equal(await page.evaluate(() => document.activeElement.tagName), "H2");
        }
        await assertBalance(page, "Rp175.000", "Rp175.000");
        await assertFits(page);
        await capture(page, "public-demo-" + device + "-cashier");
        if (mobile) await settle.dblclick();
        else await settle.click();
        if (await button("Buka laporan").isVisible()) await button("Buka laporan").click();
        assert.equal(await page.evaluate(() => document.activeElement.tagName), "H2");
        await assertBalance(page, "Rp350.000", "Rp0");
        await assertLedger(page);
        await page.reload();
        await assertLedger(page);
        const install = page.getByRole("link", { name: "Coba di komputer sendiri", exact: true });
        assert.equal(await install.count(), 1, "The report should offer a direct path to local installation");
        assert.equal(await install.getAttribute("href"), installUrl);
        assert.ok(await install.isVisible());
        if (!mobile) await tabTo(page, install);
        await assertFits(page);
        await capture(page, "public-demo-" + device + "-report");
        await button("Pasien").click();
        await button("Laporan").click();
        await assertLedger(page);
        await button("Mulai ulang").click();
        await firstSlot.waitFor();
        assert.ok(await pay.isDisabled());
        await assertBalance(page, "Rp0", "Rp350.000");
        assert.ok(await button("Laporan").isDisabled());
        await page.reload();
        assert.ok(await pay.isDisabled());
        assert.deepEqual(unexpected, []);
      } finally { await context.close(); }
    });
  }
});
