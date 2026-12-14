import assert from "node:assert/strict";

export const seriesId = "recovery-series";
export const seriesPatient = "Rani Simulasi";
const waiting = ["Zahra Simulasi", "Adi Simulasi"];

function afterDays(date, days) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

async function openPaidSource(page, origin) {
  await page.goto(origin + "/admin/bookings?" + new URLSearchParams({ search: seriesPatient }));
  // The source is the only paid appointment, even once all four visits exist.
  const paid = page.getByRole("row").filter({ hasText: seriesPatient }).filter({ hasText: /Lunas/ });
  await paid.getByRole("button", { name: "Detail reservasi " + seriesPatient, exact: true }).click();
}

async function previewSeries(page) {
  await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
  const dialog = page.getByRole("dialog", { name: "Kunjungan berulang" });
  await dialog.getByLabel("Jumlah minggu").selectOption("3");
  await dialog.getByRole("button", { name: "Periksa jadwal" }).click();
  return dialog;
}

export async function prepareWeeklyVisits(page, origin, { sql }, date) {
  await page.goto(origin + "/admin/bookings?" + new URLSearchParams({ search: seriesPatient }));
  await page.getByRole("button", { name: "Aksi reservasi " + seriesPatient, exact: true }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir\s*Rp\s*175\.000/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Tunai" }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  await page.getByRole("row").filter({ hasText: seriesPatient }).getByText("Lunas", { exact: true }).waitFor();

  await page.goto(origin + "/admin/waitlist");
  for (const [index, name] of waiting.entries()) {
    await page.getByRole("button", { name: "Tambah pasien" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Nama pasien").fill(name);
    await form.getByLabel("Nomor telepon").fill("08120000012" + index);
    await form.getByLabel("Praktisi dan layanan").selectOption({ index: 1 });
    await form.getByLabel("Tanggal").fill(date);
    await form.getByLabel("Jam yang penuh").selectOption("10:00");
    await form.getByRole("button", { name: "Masukkan ke daftar" }).click();
    await page.getByText(name, { exact: true }).waitFor();
  }

  await openPaidSource(page, origin);
  const series = await previewSeries(page);
  await series.getByRole("checkbox", { name: /Pasien menyetujui/ }).check();
  await series.getByRole("button", { name: "Simpan 3 kunjungan" }).click();
  await page.getByText("3 kunjungan baru untuk " + seriesPatient + " tersimpan.", { exact: true }).waitFor();

  // Use the actual patient links so the move and cancellation go through the normal scheduling rules.
  const [first, second] = JSON.parse(sql(`SELECT json_agg(management_token ORDER BY series_scheduled_for)
    FROM bookings WHERE series_source_id = '${seriesId}'`));
  const patient = await page.context().browser().newPage({ timezoneId: "Asia/Jakarta", locale: "id-ID" });
  try {
    const details = patient.getByRole("region", { name: "Detail reservasi" });
    await patient.goto(origin + "/booking/manage/" + encodeURIComponent(first));
    await details.getByRole("button", { name: "Jadwalkan ulang", exact: true }).click();
    await details.getByLabel("Tanggal baru").fill(afterDays(date, 8));
    await details.getByRole("button", { name: "11:00", exact: true }).click();
    await details.getByRole("button", { name: "Simpan jadwal baru", exact: true }).click();
    await patient.getByRole("status").filter({ hasText: "Jadwal berhasil diubah." }).waitFor();
    await patient.goto(origin + "/booking/manage/" + encodeURIComponent(second));
    await details.getByRole("button", { name: "Batalkan reservasi", exact: true }).click();
    await details.getByRole("button", { name: "Ya, batalkan reservasi", exact: true }).click();
    await patient.getByRole("status").filter({ hasText: "Reservasi berhasil dibatalkan." }).waitFor();
  } catch (error) {
    throw Error(String(error.stack ?? error).replaceAll(first, "[private]").replaceAll(second, "[private]"));
  } finally { await patient.close(); }
}

// Keep the persisted identity, timestamps, original dates and actual appointments in the snapshot.
// Validate the source data independently before comparing it to the restored database.
export function weeklyLedger({ sql }) {
  const state = JSON.parse(sql(`WITH source AS (
      SELECT id, user_id, service_type_id, date, start_time, status, payment_status, total_price FROM bookings
      WHERE id = '${seriesId}'
    ) SELECT json_build_object(
      'source', (SELECT row_to_json(s) FROM source s),
      'receipts', (SELECT json_agg(r ORDER BY r.source) FROM payment_receipts r WHERE r.booking_id = '${seriesId}'),
      'queue', (SELECT json_agg(w ORDER BY w.created_at, w.id) FROM waitlist_entries w
        JOIN source s ON s.service_type_id = w.service_type_id AND s.start_time = w.start_time
        JOIN users u ON u.id = s.user_id AND u.organization_id = w.organization_id),
      'visits', (SELECT json_agg(v ORDER BY v.original_day) FROM (
        SELECT b.id, b.series_source_id, b.series_scheduled_for - s.date AS original_day, b.date - s.date AS actual_day,
          b.start_time, b.end_time, b.status, b.payment_status, b.total_price, b.dp_amount, b.desk_agreed_at,
          b.desk_created_by_id, b.reschedule_count,
          (SELECT count(*) FROM payment_receipts r WHERE r.booking_id = b.id) AS receipts
        FROM bookings b JOIN source s ON b.series_source_id = s.id
          AND b.user_id = s.user_id AND b.service_type_id = s.service_type_id
        WHERE b.patient_name = '${seriesPatient}' AND b.patient_phone = '0000000002') v),
      'owner', (SELECT id FROM users WHERE role = 'OWNER'),
      'occupied', (SELECT json_agg(b.id ORDER BY b.start_time) FROM bookings b JOIN source s ON b.user_id = s.user_id
        WHERE b.start_time >= s.start_time AND b.status IN ('PENDING','CONFIRMED')))`));
  const { source, receipts, queue, visits } = state;
  assert.deepEqual([source.status, source.payment_status, source.total_price], ["CONFIRMED", "PAID", 350000]);
  assert.deepEqual(receipts.map(r => [r.source, r.amount, r.cashier_method]),
    [["MANUAL", 175000, "CASH"], ["MIDTRANS", 175000, null]]);
  assert.ok(receipts.every(r => r.received_at));
  assert.deepEqual(queue.map(w => w.patient_name), waiting);
  assert.deepEqual(visits.map(v => [v.original_day, v.actual_day, v.status, v.reschedule_count]),
    [[7, 8, "CONFIRMED", 1], [14, 14, "CANCELLED", 0], [21, 21, "CONFIRMED", 0]]);
  for (const visit of visits) {
    const hour = visit.original_day === 7 ? "11" : "10";
    const day = afterDays(source.date, visit.actual_day);
    const start = Date.parse(day + "T" + hour + ":00:00+07:00");
    assert.equal(Date.parse(visit.start_time + "Z"), start);
    assert.equal(Date.parse(visit.end_time + "Z"), start + 1800000);
    assert.ok(visit.desk_agreed_at);
    assert.equal(visit.desk_created_by_id, state.owner);
    assert.deepEqual([visit.payment_status, visit.total_price, visit.dp_amount, visit.receipts], ["UNPAID", 350000, 0, 0]);
  }
  assert.deepEqual(state.occupied, [seriesId, visits[0].id, visits[2].id]);
  return state;
}

export async function verifyRecoveredDesk(page, origin, date) {
  await page.goto(origin + "/admin/waitlist");
  const queue = page.getByRole("region", { name: "Antrean pasien" }).getByRole("listitem");
  await queue.nth(1).waitFor();
  assert.equal(await queue.count(), 2);
  for (const [i, name] of waiting.entries()) {
    await queue.nth(i).getByText(name, { exact: true }).waitFor();
    await queue.nth(i).getByText("Masih penuh", { exact: true }).waitFor();
  }
  await openPaidSource(page, origin);
  // Inspect the real schedule without saving. The moved and cancelled slots should be free.
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  const times = detail.getByLabel("Jam baru");
  const available = ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"];
  for (const [days, occupied] of [[7, null], [8, "11:00"], [14, null], [21, "10:00"]]) {
    await detail.getByLabel("Tanggal baru").fill(afterDays(date, days));
    await times.locator('option[value="09:00"]').waitFor({ state: "attached" });
    const options = await times.locator("option").evaluateAll(rows => rows.map(row => row.value).filter(Boolean));
    assert.deepEqual(options, available.filter(time => time !== occupied));
  }
  const series = await previewSeries(page);
  await series.getByText(/Dipindah/i).first().waitFor();
  assert.match(await series.innerText(), /11:00/);
  assert.match(await series.innerText(), /Dibatalkan/i);
}
