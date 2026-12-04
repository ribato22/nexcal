import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { startStudyClinic, stopStudyClinic } from "../scripts/start-return-visit-clinic.mjs";

const run = promisify(execFile);

async function openAyusAppointment(browser, clinic) {
  assert.equal(new URL(clinic.url).hostname, "127.0.0.1");
  const context = await browser.newContext({ locale: "id-ID", timezoneId: "Asia/Jakarta" });
  try {
    const page = await context.newPage();
    await page.goto(clinic.url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(clinic.email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(clinic.password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(clinic.url + "/admin/bookings");
    await page.getByRole("button", { name: "Detail reservasi Ayu Simulasi", exact: true }).click();
    const detail = page.getByRole("dialog", { name: "Detail reservasi" });
    await detail.getByRole("heading", { name: "Ayu Simulasi" }).waitFor();
    assert.match(await detail.innerText(), /Dr\. Intan \(simulasi\)/);
  } finally { await context.close(); }
}

test("each receptionist gets a fresh study clinic and can finish independently", { timeout: 600_000 }, async t => {
  const sessions = [];
  t.after(async () => {
    const outcomes = await Promise.allSettled(sessions.map(clinic => stopStudyClinic(clinic.project)));
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  });
  for (let participant = 0; participant < 2; participant++) sessions.push(await startStudyClinic());
  const [first, second] = sessions;
  for (const key of ["project", "url", "organizationId", "email", "password"]) {
    assert.ok(first[key] && second[key] && first[key] !== second[key], "Separate " + key);
  }

  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  await openAyusAppointment(browser, first);
  await stopStudyClinic(first.project);
  sessions.shift();
  const resources = ["container", "network", "volume"];
  for (const kind of resources) {
    const { stdout } = await run("docker", [kind, "ls", ...(kind === "container" ? ["--all"] : []),
      "--quiet", "--filter", "label=com.docker.compose.project=" + first.project]);
    assert.equal(stdout.trim(), "", "First study still has a " + kind);
  }
  await openAyusAppointment(browser, second);
});
