"use strict";

const stages = ["patient", "cashier", "report"];
const times = ["09.00", "10.30", "13.00"];
const storageKey = "nexcal.public-demo.v1";
const price = 350000;
const demoReceipts = [
  { source: "Midtrans", detail: "DP 50%", amount: 175000 },
  { source: "Kasir", detail: "Pelunasan", amount: 175000 },
];
const numbers = new Intl.NumberFormat("id-ID");
const dayLabel = new Intl.DateTimeFormat("id-ID", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});
const rupiah = amount => "Rp" + numbers.format(amount);
const byId = id => document.getElementById(id);

function newBooking() {
  const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(nextWeek);
  return { date, slot: null, count: 0, view: "patient" };
}

function readBooking() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (!saved || !/^\d{4}-\d{2}-\d{2}$/.test(saved.date)) return newBooking();
    const date = new Date(saved.date + "T00:00:00Z");
    const stage = stages.indexOf(saved.view);
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== saved.date ||
        ![0, 1, 2].includes(saved.count) || stage < 0 || stage > saved.count ||
        !(times.includes(saved.slot) || (saved.slot === null && saved.count === 0))) return newBooking();
    return { date: saved.date, slot: saved.slot, count: saved.count, view: saved.view };
  } catch {
    return newBooking();
  }
}

let booking = readBooking();

function update(changes, focus = false, announcement = "") {
  Object.assign(booking, changes);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(booking));
  } catch {
    // The in-memory demo also works with browser storage disabled.
  }
  render();
  if (focus) byId(booking.view + "-title").focus();
  byId("announce").textContent = announcement;
}

function openView(view) {
  const stage = stages.indexOf(view);
  if (stage >= 0 && stage <= booking.count) update({ view }, true);
}

function render() {
  // The two receipts belong to this single booking. Advancing a step reveals
  // the next receipt, so repeat clicks and revisiting a panel cannot add one.
  const receipts = demoReceipts.slice(0, booking.count);
  const received = receipts.reduce((sum, row) => sum + row.amount, 0);
  const confirmed = booking.count >= 1;
  const paid = booking.count === 2;
  const day = dayLabel.format(new Date(booking.date + "T00:00:00Z"));
  for (const button of document.querySelectorAll("[data-view]")) {
    const view = button.dataset.view;
    const stage = stages.indexOf(view);
    button.disabled = stage > booking.count;
    if (view === booking.view) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.parentElement.toggleAttribute("data-complete", stage < booking.count);
    byId(view).hidden = view !== booking.view;
  }
  for (const radio of document.querySelectorAll('input[name="slot"]')) radio.checked = radio.value === booking.slot;
  for (const el of document.querySelectorAll("[data-appointment-day]")) el.textContent = day;
  for (const el of document.querySelectorAll("[data-appointment]")) el.textContent = booking.slot ? day + " · " + booking.slot + " WIB" : "";
  for (const el of document.querySelectorAll("[data-balance]")) el.textContent = rupiah(price - received);

  byId("patient-title").textContent = confirmed ? "Reservasi terkonfirmasi" : "Pilih jadwal konsultasi";
  byId("patient-choice").hidden = confirmed;
  byId("patient-booked").hidden = !confirmed;
  byId("deposit").disabled = !booking.slot || confirmed;
  byId("settle").hidden = paid;
  document.querySelector('button[data-go="report"]').hidden = !paid;
  byId("cashier-note").textContent = paid
    ? "Pelunasan Rp175.000 sudah tercatat. Tagihan Ayu lunas."
    : "Ayu menyerahkan sisa pembayaran. Catat penerimaan ini pada reservasi yang sama.";

  byId("summary-received").textContent = rupiah(received);
  const status = byId("summary-status");
  status.dataset.state = paid ? "paid" : confirmed ? "deposit" : booking.slot ? "selected" : "idle";
  status.textContent = paid ? "BJ-001 · Lunas" : confirmed ? "BJ-001 · DP diterima" :
    booking.slot ? "Jadwal pilihan · " + booking.slot + " WIB" : "Jadwal belum dipilih";
  byId("restart").hidden = !booking.slot;

  const rows = receipts.map(receipt => {
    const row = document.createElement("tr");
    const source = document.createElement("th");
    source.scope = "row";
    source.textContent = receipt.source;
    const detail = row.insertCell();
    detail.textContent = receipt.detail;
    row.prepend(source);
    row.insertCell().textContent = rupiah(receipt.amount);
    return row;
  });
  byId("receipt-rows").replaceChildren(...rows);
  byId("receipt-total").textContent = rupiah(received);
  byId("receipt-count").textContent = String(receipts.length);
}

for (const radio of document.querySelectorAll('input[name="slot"]')) {
  radio.addEventListener("change", () => {
    if (booking.count === 0 && radio.checked) update({ slot: radio.value });
  });
}
for (const button of document.querySelectorAll("[data-view], [data-go]")) {
  button.addEventListener("click", () => openView(button.dataset.view || button.dataset.go));
}
byId("deposit").addEventListener("click", () => {
  if (booking.view === "patient" && booking.slot && booking.count === 0) {
    update({ count: 1 }, true, "DP simulasi Rp175.000 tercatat. Reservasi BJ-001 terkonfirmasi.");
  }
});
byId("settle").addEventListener("click", () => {
  if (booking.view === "cashier" && booking.count === 1) {
    update({ count: 2 }, true, "Pelunasan Rp175.000 tercatat. Sisa tagihan Rp0.");
  }
});
byId("restart").addEventListener("click", () => {
  update(newBooking(), true, "Demo dimulai ulang. Pilih jam kunjungan.");
});

render();
