import assert from "node:assert/strict";

async function bounded(promise, label, milliseconds = 10_000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out")), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

// Run only inside the release rehearsal, against its single paid, synthetic visit.
export async function prepareStaleReview({ browser, origin, password, practitionerLogin, patient, bookingId, baseline, sql, appNode }) {
  const deskEmail = "first-desk@example.invalid";
  const colleagueEmail = "second-desk@example.invalid";
  appNode(`
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    (async () => {
      const { organizationId, organization, googleCalendarGrantId, hashedPassword } = await db.user.findUniqueOrThrow({
        where: { email: ${JSON.stringify(practitionerLogin)} }, include: { organization: true }
      });
      if (googleCalendarGrantId || organization.multiwaUrl) throw Error("Expected a fixture with no delivery integrations");
      await db.user.createMany({ data: ${JSON.stringify([deskEmail, colleagueEmail])}.map((email, i) => ({
        name: ["Rina Simulasi", "Dita Simulasi"][i], email, role: "RECEPTIONIST", organizationId, hashedPassword
      })) });
      // This fixture has no external delivery accounts and the worker is disabled.
      // Set up an idle desk before the upgrade so its delivery-status polling
      // cannot replace an old form. No queue rows are changed after the upgrade.
      await db.bookingLifecycleJob.updateMany({
        where: { bookingId: ${JSON.stringify(bookingId)}, state: "pending", leaseId: null },
        data: { state: "done" }
      });
    })().finally(() => db.$disconnect());
  `);
  assert.match(bookingId, /^[\w-]+$/);
  const token = sql(`SELECT management_token FROM bookings WHERE id = '${bookingId}'`);
  assert.ok(token.length >= 10);
  const patientUrl = origin + "/booking/manage/" + encodeURIComponent(token);
  const bookings = origin + "/admin/bookings?" + new URLSearchParams({ search: patient });
  const settings = { timezoneId: "Asia/Jakarta", locale: "id-ID", viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" };
  const contexts = await Promise.all(Array.from({ length: 4 }, () => browser.newContext(settings)));
  for (const context of contexts) context.setDefaultTimeout(25_000);
  const [patientContext, staffContext, deskContext, colleagueContext] = contexts;
  const timeRange = hour => hour + ":00 – " + hour + ":30 Asia/Jakarta";

  async function login(context, email, role) {
    const page = await context.newPage();
    await page.goto(origin + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL("**/admin/" + (role === "STAFF" ? "dashboard" : "bookings"));
    const session = await (await page.request.get(origin + "/api/auth/session")).json();
    assert.deepEqual([session.user.email, session.user.role], [email, role]);
    await page.close();
  }
  const row = page => page.getByRole("row").filter({ hasText: patient });
  async function editTime(page, value) {
    await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Detail reservasi" });
    await dialog.getByLabel("Tanggal baru").fill(baseline.booking.date);
    const time = dialog.getByLabel("Jam baru");
    await time.locator(`option[value="${value}"]`).waitFor({ state: "attached" });
    await time.selectOption(value);
    return dialog.getByRole("button", { name: "Simpan jadwal", exact: true });
  }
  async function stage(role, phase) {
    console.log(`Opening ${phase} form for ${role}`);
    const context = { patient: patientContext, practitioner: staffContext, receptionist: deskContext }[role];
    const page = await context.newPage();
    await page.goto(role === "patient" ? patientUrl : bookings);
    // Each form is prepared at the original hour before the app or schedule changes.
    const detail = role === "patient" ? page.getByRole("region", { name: "Detail reservasi" }) : row(page);
    await detail.getByText(timeRange("09"), { exact: true }).waitFor();
    let submit;
    if (role === "patient") {
      await detail.getByRole("button", { name: "Batalkan reservasi", exact: true }).click();
      submit = detail.getByRole("button", { name: "Ya, batalkan reservasi", exact: true });
    } else if (role === "practitioner") {
      await detail.getByRole("button", { name: "Aksi reservasi " + patient, exact: true }).click();
      submit = detail.getByRole("button", { name: "Tidak Hadir", exact: true });
    } else {
      submit = await editTime(page, "13:00");
    }
    await submit.waitFor();
    console.log(`Prepared ${phase} form for ${role}`);
    return { role, page, submit };
  }
  function stageRoles(phase) {
    assert.equal(sql(`SELECT count(*) FROM booking_lifecycle_jobs WHERE booking_id = '${bookingId}' AND state = 'pending'`), "0");
    return Promise.all(["patient", "practitioner", "receptionist"].map(role => stage(role, phase)));
  }
  async function move(page, hour) {
    console.log(`Reception moves the upgraded booking to ${hour}:00`);
    await page.goto(bookings);
    const save = await editTime(page, hour + ":00");
    await save.click();
    await page.getByRole("dialog", { name: "Detail reservasi" }).waitFor({ state: "hidden" });
    await row(page).getByText(timeRange(hour), { exact: true }).waitFor();
  }
  async function tryStale(forms, hour, revision, legacy, checkVisit) {
    const results = {};
    for (const { role, page, submit } of forms) {
      console.log(`Submitting ${legacy ? "previous" : "current"} build form for ${role} at revision ${revision}`);
      let response;
      try {
        [response] = await Promise.all([
          page.waitForResponse(r => r.request().method() === "POST" && r.request().headers()["next-action"]),
          submit.click(),
        ]);
      } catch (error) {
        const hasCurrentHour = await page.getByText(timeRange(hour), { exact: true }).first().isVisible();
        const reviewVisible = await page.getByRole("alert").filter({ hasText: /jadwal.*berubah/i }).first().isVisible();
        throw new Error(`${role} stale submission failed (current hour visible: ${hasCurrentHour}, review visible: ${reviewVisible}). ${error.message}`);
      }
      console.log(`Stale ${role} POST received HTTP ${response.status()}`);
      const removedAction = response.headers()["x-nextjs-action-not-found"] === "1";
      if (legacy && removedAction) {
        assert.equal(response.status(), 409, "the previous deployment's form is no longer accepted");
        results[role] = "previous build action rejected (409)";
      } else {
        assert.equal(response.status(), 200, "the application must handle the stale form");
        if (legacy) {
          // The old client can display the error string without understanding scheduleChanged.
          await page.getByText(/jadwal reservasi (telah |sudah )?berubah/i).first().waitFor();
        } else {
          const notice = page.getByRole("alert").filter({ hasText: /jadwal reservasi (anda )?(sudah )?berubah/i });
          await notice.waitFor();
          const latest = role === "practitioner" ? row(page).getByRole("cell").filter({ hasText: "Tinjau jadwal terbaru" }) : notice;
          await latest.filter({ hasText: new RegExp(hour + ":00 – " + hour + ":30") }).waitFor();
        }
        results[role] = "schedule revision rejected";
      }
      checkVisit(Number(hour), revision);
      console.log("Booking and receipts verified after " + role + " submission");
      // A freshly opened page from the same session must work on the upgraded server.
      const reopened = await page.context().newPage();
      await reopened.goto(role === "patient" ? patientUrl : bookings, { waitUntil: "domcontentloaded" });
      const current = role === "patient" ? reopened.getByRole("region", { name: "Detail reservasi" }) : row(reopened);
      await current.getByText(timeRange(hour), { exact: true }).waitFor();
      console.log(`${role}: ${results[role]}; current appointment reopened`);
      await bounded(Promise.all([reopened.close(), page.close()]), "closing reviewed pages");
    }
    console.log(JSON.stringify({ phase: legacy ? "original-build-stale-tabs" : "upgraded-stale-tabs", hour, revision, results }));
  }
  async function closeContexts() {
    // The parent rehearsal also closes the browser. Preserve the test error if
    // a page or the browser itself has already gone away during failure cleanup.
    await Promise.allSettled(contexts.map(context => bounded(context.close(), "closing review context", 3000)));
  }
  function redacted(error) {
    return new Error(String(error.stack ?? error).replaceAll(token, "[private]"));
  }
  try {
    await Promise.all([login(staffContext, practitionerLogin, "STAFF"), login(deskContext, deskEmail, "RECEPTIONIST"),
      login(colleagueContext, colleagueEmail, "RECEPTIONIST")]);
    const original = await stageRoles("pre-upgrade");
    return async function verifyStaleReview(checkVisit) {
      try {
        checkVisit(9, 0);
        const atEleven = await stageRoles("move to 11:00");
        const backAtNine = await stageRoles("return to 09:00");
        const editor = await colleagueContext.newPage();
        await move(editor, "11");
        checkVisit(11, 1);
        await tryStale(original, "11", 1, true, checkVisit);
        await tryStale(atEleven, "11", 1, false, checkVisit);
        await move(editor, "09");
        checkVisit(9, 2);
        await tryStale(backAtNine, "09", 2, false, checkVisit);
      } catch (error) { throw redacted(error); }
      finally { await closeContexts(); }
    };
  } catch (error) {
    await closeContexts();
    throw redacted(error);
  }
}
