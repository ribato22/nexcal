<h1 align="center">🗓️ NexCal</h1>

<p align="center">
  <strong>Reservasi dan pencatatan pembayaran untuk klinik, di server sendiri.</strong><br/>
  Pasien memilih jadwal, kasir mencatat pelunasan, dan pemilik klinik melihat penerimaan dalam rupiah.
</p>

<p align="center">
  <a href="https://ribato22.github.io/nexcal/">Coba demo di browser</a> ·
  <a href="#coba-dengan-data-contoh">Coba dengan data contoh</a> ·
  <a href="#pasang-untuk-klinik">Pasang untuk klinik</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/TypeScript-5-blue?logo=typescript" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma" alt="Prisma 7" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss" alt="Tailwind CSS 4" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker" alt="Docker" />
  <img src="https://img.shields.io/badge/License-MIT-green" alt="MIT License" />
</p>

---

## ✨ What is NexCal?

Run one NexCal installation per practice. Its public booking page brings the practice’s active practitioners together, and patients use a private link to manage their appointments. The interface is in Indonesian. Other service teams with the same workflow can use it too.

Docker Compose runs the application and PostgreSQL on a server you choose. Booking and cashier payments work on their own. Connecting Midtrans, Google Calendar or WhatsApp shares the data needed for that integration with the configured provider.

### Demo reservasi dan pembayaran

Di demo interaktif, pilih jadwal sebagai pasien, catat pelunasan sebagai kasir, lalu cocokkan kedua penerimaan di laporan. Demo berjalan di browser HP atau desktop dengan data fiktif, tanpa akun atau transaksi nyata. [Mulai demo](https://ribato22.github.io/nexcal/) · [Lihat rekaman pemilihan jadwal](docs/screenshots/buku-janji/booking-motion.webm) · [Lihat rincian biaya di HP](docs/screenshots/buku-janji/booking-costs-phone.png)

| Tahap | Yang terlihat di NexCal |
|---|---|
| Pasien memilih jadwal | Halaman reservasi menampilkan harga layanan, DP 50%, dan sisa yang dibayar di klinik. |
| DP melalui Midtrans Sandbox | Setelah Midtrans mengonfirmasi pembayaran, NexCal mencatat Rp175.000. Sisa tagihan Rp175.000. |
| Pelunasan di kasir | Staf membuka reservasi yang sama di **Reservasi** dan memilih **Catat pelunasan kasir**. Sisa tagihan menjadi Rp0. |
| Laporan penerimaan | Filter reservasi menampilkan dua penerimaan masing-masing Rp175.000 dengan total **Rp350.000**. |

![Dashboard dan laporan di HP. Laporan reservasi Sandbox berisi dua penerimaan Rp175.000.](docs/screenshots/buku-janji/mobile.png)

Dashboard contoh menampilkan Rp450.000 untuk seluruh reservasi bulan itu. Di laporan, reservasi yang dipilih menyumbang Rp350.000. [Lihat dashboard dan laporan di desktop](docs/screenshots/buku-janji/desktop.png) · [Unduh contoh CSV penutupan kas dengan dua penerimaan](docs/examples/daily-receipts-synthetic.csv)

---

## 🎯 Killer Features

### 💳 Built-in Payment Gateway (Midtrans)

Patients can pay a deposit or the full service price through Midtrans Snap.

| Feature | Detail |
|---------|--------|
| **Clinic settings** | The owner configures Midtrans keys and environment under **Admin → Settings**. |
| **Gateway** | Midtrans Snap checkout with server-side verification |
| **DP (Down Payment) Support** | Set a deposit percentage per service. A verified deposit confirms the appointment and leaves the balance due. |
| **Cashier** | Record the outstanding balance once, including after the appointment. The portal and admin show how much has been received. |
| **Graceful Degradation** | No payment keys configured = payments disabled, booking works normally |
| **Patient Portal Payment** | "💳 Bayar Sekarang" button in patient self-service portal |

In **Admin → Settings**, select Sandbox or Production. From **Settings → Access Keys** in the same Midtrans environment, copy the **Server Key** and **Signature Secret Key** into their matching fields. The Server Key needs **Snap Checkout** write access to create a checkout and access to read transaction status. The Client Key can be left empty for redirect checkout. Older integrations can leave the signing secret unset if Midtrans still uses their original Server Key to sign notifications. [Midtrans access keys and permissions](https://docs.midtrans.com/docs/access-keys)

The settings page shows whether a Midtrans Server Key or Signature Secret Key, MultiWA API Key, or Google Client Secret has been saved. Leave a secret field blank to keep its current value. Enter a replacement or select the option to remove the saved value. When changing a Google OAuth client or a MultiWA destination, supply the matching secret or explicitly remove the old one. Removing a saved key clears the organization's override. A separately configured set of environment credentials may still apply.

Set the **Payment Notification URL** in Midtrans to `https://YOUR-DOMAIN/api/payment/callback`. NexCal checks the notification signature with the signing secret, then uses the Server Key to confirm the order, IDR amount and payment state with the Get Status API. Replacing the stored signing secret takes effect immediately, so retries signed with the previous key will fail verification. The browser return page directs the patient to their private booking link. [Midtrans access keys](https://docs.midtrans.com/docs/access-keys) · [Midtrans notification setup](https://docs.midtrans.com/docs/https-notification-webhooks) · [Get transaction status](https://docs.midtrans.com/reference/get-transaction-status)

**Recover a missing payment link.** Sign in as the clinic owner if a reservation was saved without a Midtrans link, including bookings affected by the v2.13.0 checkout issue. From the owner dashboard, select **Tautan pembayaran belum tersedia** to find upcoming reservations that need a checkout link. The same filter is available under **Reservasi**. A reservation drops out of this list once its link is ready, even while the deposit is still unpaid. Open the reservation under **Reservasi → Detail reservasi → Pembayaran** and choose **Buat ulang tautan pembayaran**. NexCal checks the original Midtrans order and the amount due. If the payment hold has expired, it can reopen the same reservation only while its appointment is still available. Choose **Salin tautan pembayaran** and send the private link directly to the patient. To retrieve an active link later, reopen the details and choose **Tampilkan tautan pembayaran**.

<a id="check-a-midtrans-payment"></a>

**Automatic payment checks.** Keep the notification URL configured. If a receipt is missing after Snap issues a checkout, NexCal starts checking the order after about two minutes, or sooner if the deadline is near. It tries every two minutes before the deadline, then every ten minutes for one hour and hourly for up to 24 hours after expiry. Each app process checks up to ten orders per pass. A restart preserves the next check. An existing cashier receipt does not hide a late online payment.

**After a long outage.** When the app starts after that 24-hour window, it still checks an issued order if a scheduled check inside the window was missed. An inconclusive result gets two more attempts, after five minutes and then fifteen minutes. If the payment is still unclear, the owner can open **Dashboard → Tinjau pembayaran → Detail reservasi → Riwayat pemeriksaan otomatis**. No amount is added until Midtrans confirms the order, IDR amount and successful status. A late payment cannot reclaim a cancelled slot. Notifications for the same payment keep the original receipt.

**No deposit received.** When there is no receptionist request, the owner can close the review of an expired deposit if the third automatic check could not find the order and the earlier attempts showed no payment activity. Check the Midtrans dashboard and bank statement first. For DANA, check the transaction ID as well. Add a note under **Catatan peninjauan** and choose **Tutup tanpa penerimaan**. NexCal checks the order again and saves the decision only if the order is still missing. The owner’s name, time and note stay in the history. No receipt is created. If a verified deposit arrives later, the payment returns to **Tinjau pembayaran** and the released slot stays free for its new patient.

**Requests from reception.** An owner can close an expired deposit request before the third automatic check. NexCal rechecks an issued order first. A confirmed deposit creates one receipt and stays open for review. A pending payment, a disputed charge or a failed lookup blocks closure. If the owner closes a request with no payment, later inconclusive retries for the same deadline stay in the history without adding another task.

Checks that already ended normally and orders with no remaining schedule stay out of the queue. For those orders or a DANA transaction, use the owner check below. To pause polling, set `NEXCAL_MIDTRANS_RECONCILIATION_DISABLED=true` and recreate the app container. Recovery environments with `NEXCAL_LIFECYCLE_DELIVERY_DISABLED=true` already skip polling.

If a patient has paid and the receipt is missing, the clinic owner can open the patient's booking under **Reservasi** and choose **Cek status Midtrans** in the **Pembayaran** section. For a DANA payment, open **Bayar dengan DANA?**, enter the **Transaction ID** from the Midtrans dashboard, and check the status. NexCal records a verified payment once, even if the notification arrives later. If the payment deadline has passed and the slot has been released, the original booking stays cancelled. Review its receipt under **Pembayaran perlu ditinjau** and contact the patient to agree on the next step.

For a Rp200,000 service with a 50% deposit, a successful checkout records Rp100,000. The cashier can then record the remaining Rp100,000. The dashboard reports gross receipts in the period received, including receipts on subsequently cancelled appointments. A current checkout without a provider timestamp uses the first verified observation. Check refunds, chargebacks, reversals and excess payments against the merchant statement. Fees and refunds are excluded from the gross-receipts calculation.

**Upgrading an existing installation.** Older releases stored a single paid flag without an auditable amount or payment time. During migration, previously paid bookings with a positive price are marked **Perlu rekonsiliasi**. They keep their appointment status and are excluded from collection while under review. For online payments, use **Cek status Midtrans** or resend the notification from the Midtrans dashboard. If the verified payment covers only a deposit, use **Admin → Reservasi → Rekonsiliasi pembayaran lama** to confirm the remaining balance against the cash records. For offline payments, use the same action to confirm the amount supported by records. Historical amounts with unknown receipt dates count towards the booking balance and are excluded from period reports.

Open **Dashboard → Tinjau pembayaran** to find bookings with a payment that needs review, including older or cancelled appointments. Search by patient or filter by appointment status to narrow the list. Staff see their own bookings and organization owners see their team's bookings.

**Front desk.** An owner can open **Tim Staf → Tambah Staf** and choose **Resepsionis**. Under **Reservasi**, the receptionist can choose **Hari ini** or **Besok** in the clinic's time zone and search appointments across practitioners. Results show up to 25 visits per page. Open a visit to save a new date and time. If another receptionist moves that visit first, review the latest appointment and choose a time again, even if the visit is back at its original hour. The patient keeps their own rescheduling allowance. If the patient already has the visit open, the portal shows the updated appointment and asks them to choose again before cancelling or rescheduling. Cash collection, financial reports and integration settings require a separate authorized account.

**Visit status.** Practitioners and owners can choose **Tandai Selesai** or **Tidak Hadir** once the visit's scheduled start time arrives. If a receptionist changes the appointment, review the new time first. The server checks the latest schedule before saving either status.

**Hari ini.** Owners and receptionists can open the [daily agenda](docs/daily-operations-design.md) to see the current or next appointment, outstanding WhatsApp cases, pending deposits and openings with people waiting. The practitioner filter changes the agenda. Follow-ups always cover the clinic. Before changing shifts, open **Serah terima** to check unresolved WhatsApp cases across past, current and future visits. Check who is handling each case and how much time remains. Select **Tinjau** to open that case even if the queue has moved.

For a return visit, the receptionist opens the previous appointment under **Reservasi** and selects **Pesan kunjungan berikutnya**. The calendar opens with the same practitioner and service selected and shows their current availability. Choose an available time, enter the patient's details and check the current price before confirming the new booking. The previous visit keeps its appointment time and payment history.

**Waiting lists and weekly in-person visits**

- Patients can choose **Pilih lewat kalender → Masuk daftar tunggu** to request an in-person slot that is already full. The patient agrees to be contacted and can ask the clinic to remove the request. A receptionist or owner can also add a patient under **Daftar tunggu → Tambah pasien**. The same phone number can appear once per service and time. No slot is held and no payment is taken.
- **Daftar tunggu** checks upcoming openings and assignments every 20 seconds while the tab is visible. It checks again on focus and reconnection. You can also select **Perbarui**. A background update keeps an unfinished **Tambah pasien** form open. If the opening or assignment changes during confirmation, reopen the request and confirm the patient’s agreement again.
- When a slot opens, select **Saya hubungi** on the first request. One operator can handle that opening for 15 minutes, including overlapping services with the same practitioner. **Telepon pasien** checks the current assignment and slot before opening the device’s calling app. A regular booking can still take the slot.
- Use **Menunggu jawaban** once to start a fresh 15-minute window. **Lepaskan** keeps the patient's place. Another operator can use **Ambil alih** after expiry. Check the current time and fee with the patient, then select **Buat reservasi** with their agreement. Use **Pasien menolak** only for an explicit refusal. It promotes the next request. **Aktivitas terbaru** shows the 20 latest actions for the clinic. No messages are sent by claiming an opening.
- To schedule weekly follow-ups from a confirmed or completed visit, open **Jadwalkan kunjungan berulang**. Pick a first date and a window of 2 to 12 weeks at the original hour. Review the available dates, deselect any the patient cannot attend, and confirm their agreement. If a selected date is taken during review, check again. No part of the selection is saved on a conflict.
- Both desk workflows use the current service price and payment at the cashier, even if the public checkout normally requires a deposit. Each visit has its own balance and cancellation. No prior notes, payments or reminder opt-ins are copied. Owners and receptionists must belong to the same clinic as the practitioner. Regular patient checkout is unchanged.
- To change an existing series, open a future follow-up under **Reservasi → Kelola seri**. The default affects one visit. **Kunjungan ini dan berikutnya** shifts the selected dates together. Resolve conflicts by keeping the old time or choosing an alternative. **Batalkan sisa kunjungan** requires a reason. Both series actions require a fresh review with the patient. Paid visits and exceptions stay separate. [Receptionist guide](docs/series-management-design.md)

Owners can also choose **Reservasi → Jadwalkan ulang** for an upcoming visit with an active practitioner. The booking keeps its original deposit and receipts.

Choose **Tim Staf → Nonaktifkan staf** when a team member leaves. This ends account access and removes the practitioner from public booking. Owners and receptionists can open **Reservasi → Kunjungan praktisi nonaktif** to contact patients with upcoming appointments. Once the patient agrees, select **Alihkan kunjungan** and choose an available time with a practitioner who offers the same service, duration, price and visit format.

The patient keeps their booking link, deposit and balance. Reports attribute each receipt to the practitioner assigned when the payment was recorded. The visit history shows who made the transfer and when. For a confirmed video visit, NexCal requests a new meeting from the replacement practitioner's calendar. If the history flags the former practitioner's calendar, check the old event there and remove it if needed.

**Recording refunds.** After the clinic has returned money to a patient, select the booking in **Laporan penerimaan** and choose **Catat pengembalian dana**. Select the original receipt and choose how the clinic actually returned the money under **Cara pengembalian** (cash, bank transfer or payment provider). Enter the amount, the time the money was returned in the clinic’s time zone, and the reason. NexCal records the staff member and keeps the original receipt. A repeated Midtrans notification does not create a refund entry. For daily closing, compare the gross receipts and refund totals for that day. For example, two receipts of Rp175,000 on Monday produce Monday gross receipts of Rp350,000. Returning Rp175,000 on Tuesday appears in Tuesday’s refund column and leaves Rp175,000 across the booking before fees.

If two staff members record the same refund at once, only the first entry is saved. Choose **Lihat saldo terbaru** and compare the recorded refunds with the proof of payment before recording a separate return. If the connection drops during submission, use **Periksa pencatatan** in the same tab to check the original entry.

**Patient cancellations.** If a patient cancels through their private link, a verified Midtrans deposit on that booking creates one owner task in **Hari ini**, even if the payment arrives later. A previous desk request stays on that same task. Return the money outside NexCal, record the refund on the original receipt, then add a note and close the review when the net amount is zero. A duplicate payment notification leaves the case closed and the slot available to its new occupant.

**Clinic cancellations.** When a practitioner or owner cancels a booking with a Midtrans payment, the owner can [review the deposit in Hari ini](docs/daily-operations-design.md#jika-praktisi-atau-pemilik-membatalkan-reservasi). The same task covers payments received after cancellation and any earlier receptionist flag. The owner sees who cancelled and when. Patients can read the optional cancellation reason. After returning the money outside NexCal, record the refund on the original receipt and close the case with a note at zero net receipts.

**When the cashier has collected the balance.** One task covers both receipts. For a Rp350,000 booking with a Rp175,000 Midtrans deposit and a Rp175,000 cashier payment, record each return against its own receipt. The task stays open until both balances are zero and the owner records a decision. If cancellation completes first, NexCal blocks the cashier payment and only the deposit needs to be returned.

**When the full price was paid at the cashier.** For a cancelled visit paid in cash or by bank transfer without online checkout, the owner gets one task in **Hari ini**. Check the original receipt and the amount already returned. Record each refund against that receipt. For example, returning Rp125,000 on a Rp350,000 receipt leaves Rp225,000. Once the remaining amount is zero, enter a note and select **Tutup peninjauan**. NexCal records the refund. The clinic returns the money separately.

**Two full payments on a cancelled visit.** A full payment at the cashier and a second full payment through Midtrans share one owner task in **Hari ini**. The payment can arrive before or after cancellation. For two Rp350,000 receipts, check the source of each refund even when the amounts match. Both receipts must reach zero before the owner closes the task. Repeated notifications leave it closed.

**When a deposit arrives after full cashier payment.** If the visit is cancelled, the owner sees one task in **Hari ini**. A Rp350,000 cashier receipt plus a Rp175,000 Midtrans deposit means Rp525,000 was received. Record each return on its original receipt. If the deposit was already returned as an overpayment, only Rp350,000 remains. If the deposit first arrives after the cashier refund was closed, only Rp175,000 remains. The previous note stays visible. Repeated payment notifications do not create new tasks.

**Payments after the deadline.** When a Midtrans deposit or full payment arrives after a booking expires, the owner automatically sees [one task in Hari ini](docs/daily-operations-design.md#jika-batas-pembayaran-sudah-lewat) across appointment dates, even without a receptionist flag. The replacement patient keeps the slot. For an older booking, use **Cek status Midtrans** if prompted. Return the outstanding amount outside NexCal, then record it on the original receipt under **Penerimaan dan pengembalian**. At zero balance, add a **Catatan peninjauan** and select **Tutup peninjauan**. Repeat notifications for that payment leave the case closed.

For a Rp175,000 deposit on a Rp350,000 service, the patient sees **Dikembalikan** and Rp0 net. The owner’s note stays private. A repeated settlement leaves the case closed and the new patient’s slot intact. A separate chargeback or reversal requires investigation.

**Online payments after full cashier payment.** If the cashier collected the full service price before an online payment arrived, open **Reservasi → Pembayaran perlu ditinjau** and select the patient. Follow **Penerimaan dan pengembalian** to record the money already returned. For a Rp350,000 service and a late Rp175,000 deposit, the two receipts total Rp525,000. If the patient paid the full price twice, the receipts total Rp700,000. Returning the excess in either case leaves Rp350,000 before fees and **Sisa kelebihan** of Rp0 in the patient portal.

For [cases carried over from versions before v2.20.0](docs/upgrades.md#upgrade-from-2191-to-2200), the clinic owner must first use **Cek status Midtrans** to verify the deposit. Once the recorded refunds equal the excess, the owner can enter a **Catatan peninjauan** in the reservation details and select **Tutup peninjauan**. The payment changes to **Lunas**. The owner’s name, time and note stay in the reservation history. A repeated settlement notification keeps the review closed. A separate dispute or reversal from Midtrans requires a fresh investigation.

### 💻 Virtual Consultations (Google Meet)

Turn any service into a virtual consultation with auto-generated Google Meet links.

**Connect a practitioner's calendar.** Enable the Google Calendar API for the clinic’s Google Cloud project and create an OAuth client of type **Web application**. Register the exact redirect URI `https://YOUR-DOMAIN/api/gcal/callback`, using the same public origin as `NEXT_PUBLIC_APP_URL`. The clinic owner saves the client ID and secret under **Pengaturan → Integrasi organisasi**. Each practitioner then signs into their own NexCal account and selects **Hubungkan Google Calendar**. [Google’s web-server OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server)

Complete consent in the browser where you started, within ten minutes. Starting again replaces the previous request. If consent expires or you switched NexCal accounts, return to **Pengaturan** and start again. Existing connected calendars survive the upgrade. Use a test calendar and a synthetic appointment to check your Google Cloud configuration before enabling virtual consultations for patients.

| Feature | Detail |
|---------|--------|
| **Per-Service Toggle** | Mark services as "Konsultasi Online" from the service editor |
| **Auto-Generated Meet Links** | Google Meet link created automatically when admin confirms booking |
| **Confirmation Guard** | A virtual appointment remains pending until its Meet link is ready. A verified deposit is recorded immediately. |
| **Patient Portal** | Meet link displayed in patient's self-service portal after confirmation |
| **Fallback UX** | Before confirmation, patients see "Tautan sedang diproses" placeholder |

### 📊 Business Intelligence Dashboard

Select **Tunai** or **Transfer bank** when recording a cashier settlement. In **Laporan penerimaan**, **Tunai masuk laci** sums dated cash receipts before refunds. Online deposits, transfers and older cashier receipts with an unknown method stay in their own categories. The receipt CSV includes the cashier method. The refund CSV includes the payout method.

On the daily report, **Tunai keluar untuk pengembalian** uses the date when the clinic returned the money. For a Rp175,000 Midtrans deposit and a Rp175,000 cash settlement, returning Rp50,000 from the drawer leaves a cash movement of +Rp125,000. Returning the same amount by bank transfer leaves +Rp175,000 in cash. Gross receipts remain Rp350,000 in both cases.

On the full daily clinic report, the owner can download the cash summary or open **Cocokkan kas fisik**. Enter the opening balance and the cash counted, review the difference, and choose **Simpan tutup kas**. You can add an optional handover note. For example, an opening balance of Rp100,000 and a cash movement of +Rp125,000 give an expected drawer of Rp225,000. Counting Rp220,000 records a shortage of Rp5,000. When historical transactions have an unknown method, the report shows the unclassified amounts and asks the owner to check the cash records.

Open **Riwayat tutup kas** in the monthly report and select a date to see the original count, expected balance, difference, note, owner and closing time. Each clinic can save one closing per day. A receipt or refund subsequently recorded for that date marks the daily closing **Perlu diperiksa** and keeps the original figures available for comparison.

Dates marked **Perlu diperiksa** appear first in the monthly history. Open the date and check **Transaksi susulan** against the clinic’s receipts. A cash refund of Rp10,000 reduces the drawer by Rp10,000. A bank transfer refund affects the amount retained but has zero impact on cash in the drawer. Enter a **Catatan pemeriksaan** and select **Tandai sudah diperiksa**. The daily history records the reviewer, time and note. If another transaction arrives while you are reviewing, refresh the report and check the new entry before saving. A transaction recorded after review flags the day again.

For a closing made in v2.16.0, NexCal can compare the original cash totals with the current totals. That version did not store which receipts and refunds were included when the owner closed the drawer. Use the original records to check historical differences. After the first review, NexCal can identify each subsequent entry.

Your admin dashboard is a **command center**, not just a schedule viewer.

| Component | What It Shows |
|-----------|---------------|
| 💰 **Cash received** | Dated gross receipts in rupiah for this month, with growth versus last month |
| 📈 **30-Day Trend** | Pure CSS bar chart — hover for daily breakdown, zero external libraries |
| 🏆 **Top Services** | Ranked with visual progress bars + revenue per service |
| 👥 **Staff Performance** | Bookings, completions, revenue per practitioner (Owner-only) |
| ⏳ **Operational Metrics** | Pending count, total completed, cancellation rate % |

> All analytics respect **RBAC**: Owner sees org-wide data, Staff sees only their own.

### ⏱️ Smart Scheduling Engine

Dual-layer buffer time system that prevents provider burnout and appointment overlap.

```
Booking A ends 10:30 (30 min service)
├── Buffer: 10 minutes
├── Block zone: 10:00 – 10:40
└── Next available slot: 10:40+
```

- **Per-service buffer times** — Emergency consultation gets 5 min, surgery gets 30 min
- **Real-time past-time filter** — Slots before current time are auto-disabled for today
- **Cancelled slot recycling** — Cancelled bookings release their time slot for re-booking

### 🏢 Multi-Provider & Team Management
- **Organization-first architecture** — All staff belong to a single org, data isolated by default
- **Role-Based Access Control (RBAC):** `OWNER` manages the entire team; `STAFF` manages their own
- **Staff Management Page** — Add new practitioners with one click (OWNER-only)
- **Provider Selection** — Customers choose their practitioner before picking a service
- **Auto-skip logic** — If only 1 provider exists, the step is seamlessly skipped

### 👤 Patient Self-Service Portal

Patients get a unique management link (`/booking/manage/[token]`) to:

- 📋 View booking details, status, and payment info
- 💳 Pay the initial deposit or full online charge and check the balance due at the cashier
- 💻 Access Google Meet link (for virtual services)
- 📅 Reschedule once by choosing an available time for the same practitioner. Both the current appointment and the new time must be at least 24 hours away.
- ❌ Cancel appointments (up to 24 hours before)

### 🏥 Admin Dashboard & Operations
- 📊 **Analytics Dashboard** — Revenue, trends, top services, staff performance
- 📋 **Booking Management** — Filter, search, manage with payment status badges
- **Reminder follow-up** — In **Reservasi**, select **Hari ini dan besok** and **Pengingat perlu diperiksa** to find failed WhatsApp reminders. Check the MultiWA history when delivery is uncertain. [Reminder guide](docs/reminder-pilot.md)
- ✅ **Status Actions** — Confirm (with payment guard), Complete, Cancel, No-Show. If reception moves the visit while the menu is open, the owner or practitioner must review the updated appointment and choose the action again. This also applies if reception moves the visit back to its original time.
- 💰 **Mark as Paid** — Manual payment confirmation for cash/transfer payments
- 🗓️ **Schedule Editor** — Operating hours with multiple sessions per day
- 📅 **Date Overrides** — Block holidays, vacations, special dates
- 🏷️ **Service Management** — Custom prices, durations, colors, buffer times, virtual toggle

### ⚙️ Integration settings

The clinic owner manages integration credentials from the admin interface.

| Integration | Configuration |
|-------------|---------------|
| 💬 **WhatsApp** | MultiWA API URL, API Key, Session ID |
| 📆 **Google Calendar** | OAuth Client ID & Secret |
| 💳 **Midtrans** | Server Key, Signature Secret Key, optional Client Key, Production/Sandbox toggle |
| **Calendar subscriptions** | Each practitioner can publish a private, read-only schedule for Outlook or Apple Calendar |
| **Booking webhooks** | Each organization can configure an HTTPS receiver and signing key for booking events |

### 🔗 Integrations
- **WhatsApp numbers** for Indonesian mobile phones can start with `08`, `628`, or `+628`. For other countries, include `+` and the country code, such as `+81` for Japan. NexCal asks patients to clarify numbers starting with a bare `8` and holds messages to such numbers on existing bookings. Staff can [review the destination](docs/reminder-pilot.md#nomor-tidak-valid) without sending a message.
- **WhatsApp notifications** follow booking creation, confirmation, rescheduling and cancellation. Google and WhatsApp jobs survive restarts. In **Reservasi**, staff can retry a failed job. If WhatsApp may already have accepted a message, check its delivery history before contacting the patient. [MultiWA](https://github.com/ribato22/MultiWA)
- **Google Calendar** moves or removes the same event when a booking changes. New in-person events use **Janji terkonfirmasi** and virtual events use **Janji NexCal** while Meet is prepared. Patient names, contact details, service names and clinical notes stay out of the event. Staff must adjust events created before v2.7 manually because the previous version did not retain their IDs.
- **Online payment deadlines** default to 30 minutes. Owners can change the window for new bookings under **Pengaturan → Midtrans**. The patient portal shows the deadline in the practice time zone. When it passes, the slot becomes available again. A verified payment received after release is recorded once and appears in **Reservasi → Pembayaran perlu ditinjau**. The clinic can contact the patient to arrange another appointment or resolve the payment. Existing bookings retain their previous terms. [Midtrans Snap expiry](https://docs.midtrans.com/reference/expire-a-snap-session)
- 💳 **Midtrans Payment** — Snap API with redirect-based payment flow
- 🔒 **Secure Auth** — Cookie-based authentication with bcrypt hashing

### 🛡️ Anti Double-Booking System

**Zero possibility of double bookings**, guaranteed by two independent safety layers:

| Layer | Mechanism | Where |
|-------|-----------|-------|
| **Layer 1** | Zod schema validation — rejects invalid time ranges | Server Action |
| **Layer 2** | Real-time slot availability re-check with status filter `['PENDING', 'CONFIRMED']` | Server Action |

Cancelled and no-show bookings are automatically excluded, freeing up slots for new patients.

---

## 🖥️ Tech Stack

| Category | Technology |
|----------|------------|
| Framework | Next.js 16 (App Router, React Server Components) |
| Language | TypeScript 5 (Strict mode) |
| Database | PostgreSQL 16 |
| ORM | Prisma 7 (with `@prisma/adapter-pg`) |
| Auth | Auth.js v5 (NextAuth) |
| Styling | Tailwind CSS v4 |
| Payments | Gateway-agnostic factory (Midtrans plugin included) |
| Video | Google Meet (via Calendar API) |
| Charts | Pure CSS (zero chart library dependencies) |
| Notifications | WhatsApp via MultiWA, Google Calendar sync |
| Containerization | Docker (multi-stage Alpine build, standalone output) |

---

## Self-hosting guide

<a id="install-a-new-clinic"></a>

### Pasang untuk klinik

Jika aplikasi belum siap setelah upgrade atau pemulihan, [periksa status PostgreSQL dan NexCal](docs/upgrades.md#database-startup-and-shutdown) sebelum mencoba lagi. Pertahankan volume data klinik.

Siapkan server Linux dengan Git, Docker Compose v2, dan OpenSSL. Di Windows, jalankan perintah di direktori home WSL dengan integrasi Docker Desktop. Langkah berikut memasang rilis stabil, membuat basis data kosong untuk klinik, lalu membuat akun pemilik. Setelah masuk, buka **Layanan** untuk menambah layanan pertama dan **Jadwal** untuk mengatur jam praktik. [Panduan instalasi Docker Compose](https://docs.docker.com/compose/install/)

```bash
git clone --branch v2.43.1 --depth 1 https://github.com/ribato22/nexcal.git
cd nexcal
sh scripts/init-env.sh
```

The setup script creates a private `.env` with a new database password and session secret. For manual setup on another platform, copy `.env.production.example` to a new `.env` and set both required secrets to independently generated values as described in the template. For an existing installation, keep its original `.env`. Keep a protected copy with your recovery records.

Before first startup, edit `NEXCAL_TIMEZONE` to match the practice. New configurations use `Asia/Jakarta` (WIB). Use `Asia/Makassar` for WITA or `Asia/Jayapura` for WIT. For patients accessing the site remotely, set `NEXT_PUBLIC_APP_URL` to the clinic’s public HTTPS address and configure a reverse proxy before sharing the booking page. For a local trial, the supplied URL works as written.

Once the clinic is running, use the HTTPS checker from another network to verify database readiness and see the exact Google Calendar and Midtrans callback URLs. The v2.43.1 Docker image includes the checker. [Set up and verify public HTTPS](docs/public-https.md)

On an x86-64 Linux host with Docker Compose 2.24.4 or later, start the versioned application image with the release override. Keep both Compose files in the same checkout. The override uses the same network, PostgreSQL volume and environment as the source build.

```bash
nexcal() { docker compose -f docker-compose.prod.yml -f docker-compose.image.yml "$@"; }
release=https://github.com/ribato22/nexcal/releases/download/v2.43.1
curl -fLO "$release/nexcal-2.43.1-linux-amd64.tar.gz"
curl -fLO "$release/SHA256SUMS"
sha256sum -c SHA256SUMS && docker load -i nexcal-2.43.1-linux-amd64.tar.gz
docker pull postgres:16-alpine
nexcal up -d --no-build --pull never --wait
nexcal exec app node prisma/first-owner.mjs
```

To build locally, including on ARM64 hosts, run `docker compose -f docker-compose.prod.yml up -d --build --wait` in the tagged checkout. On a new installation, run `docker compose -f docker-compose.prod.yml exec app node prisma/first-owner.mjs` once the application is healthy. [Release notes](CHANGELOG.md) · [Upgrades and rollback](docs/upgrades.md)

Hosts with registry access can use `nexcal pull app` to fetch `ghcr.io/ribato22/nexcal:2.43.1`. The release archive works without a registry account. [Release downloads](https://github.com/ribato22/nexcal/releases/tag/v2.43.1)

The app applies its database migrations on startup. The setup command prompts for the organization name, your name, email and password. Sign in at [localhost:3000/login](http://localhost:3000/login), create your first service under **Layanan** and set your hours under **Jadwal**. The public booking page will then offer your available times.

If an existing owner loses access, the host operator can run `nexcal exec app node prisma/recover-owner.mjs` and follow the prompts. [Recover an owner account](docs/owner-recovery.md)

For a first check, book a free test service from the public page in a private browser window. Open the patient’s management link and compare the appointment time with **Admin → Reservasi**. Before accepting real bookings, practice restoring the database on a separate instance. [Backup and restore guide](docs/backup-and-restore.md)

The v2.43.1 image exposes `GET /api/health/ready`. HTTP 200 means the app can query PostgreSQL using its configured database URL. An unavailable database returns HTTP 503. Docker Compose uses this endpoint for new images and keeps the login check for images through v2.9.0.

The booking migration uses PostgreSQL's `btree_gist` extension. For an existing deployment, ensure the migration role can install it or ask the database administrator to install it first. Resolve overlapping active bookings for the same provider before upgrading.

**Upgrading an existing clinic.** Check the time zone in the running app before upgrading with `docker compose -f docker-compose.prod.yml exec app node -p "Intl.DateTimeFormat().resolvedOptions().timeZone"`. Preserve that zone in the new deployment. The original stock image used UTC, and Compose keeps UTC when `NEXCAL_TIMEZONE` is absent. Changing zones can move the displayed time of an existing appointment or the reporting day of a receipt.

If an older installation still uses the credentials shipped in its example file, rotate them during maintenance. Change the existing PostgreSQL role’s password and the matching value in `.env` together. Changing `AUTH_SECRET` also signs current users out.

> 💡 **After first login**, go to **Admin → Settings** to configure Midtrans, WhatsApp, and Google Calendar — all from the UI!

<a id="optional-multi-provider-demo"></a>

### Coba dengan data contoh

Untuk melatih resepsionis menangani pasien yang ingin kembali saat jam pilihannya sudah penuh, gunakan [klinik latihan resepsionis](#klinik-latihan-resepsionis).

Jalankan NexCal di komputer sendiri untuk melihat jadwal dan reservasi pasien fiktif. Gunakan Bash di Linux x86-64 atau WSL dengan integrasi Docker Desktop. Siapkan Git, OpenSSL, dan Docker Compose 2.24.4 atau lebih baru. Mulai dari direktori baru.

```bash
git clone --branch v2.43.1 --depth 1 https://github.com/ribato22/nexcal.git nexcal-demo &&
cd nexcal-demo &&
sh scripts/init-env.sh
```

Di terminal yang sama, jalankan klinik contoh di `localhost:3010`. Nama proyek `nexcal-demo` memberi klinik ini volume PostgreSQL sendiri. Untuk percobaan terpisah, pilih nama proyek baru dan port yang tersedia.

```bash
demo_project=nexcal-demo
demo_port=3010
demo() {
  APP_PORT="$demo_port" NEXT_PUBLIC_APP_URL="http://localhost:$demo_port" \
    docker compose -p "$demo_project" -f docker-compose.prod.yml -f docker-compose.image.yml "$@"
}
demo up -d --wait
```

Jika registry aplikasi tidak dapat dijangkau, unduh dan muat arsip image rilis dari [panduan instalasi](#pasang-untuk-klinik), lalu ulangi `demo up -d --wait`. Setelah aplikasi siap, muat data contoh sekali pada instalasi demo kosong. Ketik kata sandi pilihanmu saat diminta. Ketikan disembunyikan. Menjalankan seed lagi mengatur ulang jadwal praktisi contoh.

```bash
(
  read -rs -p 'Kata sandi akun demo: ' SEED_PASSWORD </dev/tty
  echo
  export SEED_PASSWORD
  demo exec -T -e SEED_PASSWORD app ./node_modules/.bin/prisma db seed
)
```

1. Buka [halaman masuk staf](http://localhost:3010/login). Masuk sebagai `admin@kliniku.com` dengan kata sandi yang baru kamu tentukan.
2. Buka **Reservasi** dan cari **Ahmad Fauzi**. Pada instalasi baru, pasien contoh ini memiliki janji **Konsultasi Umum** dengan **Dr. Budi Santoso** pukul **09.00 WIB**, sehari setelah data contoh dimuat. [Buka reservasi contoh](http://localhost:3010/admin/bookings?search=Ahmad%20Fauzi)
3. Untuk mencoba dari sisi pasien, pilih praktisi, layanan dan jam di [halaman pasien](http://localhost:3010). Jika kamu mengganti port, gunakan port pilihanmu untuk semua tautan lokal.

Kamu juga bisa masuk sebagai `dr.budi@kliniku.com` atau `bidan.sari@kliniku.com` untuk melihat reservasi satu praktisi dengan kata sandi yang sama. Jalankan `demo stop` di terminal yang sama untuk menghentikan aplikasi dan menyimpan data percobaan.

### Klinik latihan resepsionis

Di komputer fasilitator, siapkan Git, Docker lokal dengan Compose 2.24.4 atau lebih baru, Google Chrome, dan Node.js 22 LTS (minimal 22.12) atau 24 LTS. Image rilis memakai Linux x86-64. Dari folder kosong, ambil tag rilis dan pasang dependensi satu kali.

```sh
git clone --branch v2.43.1 --depth 1 https://github.com/ribato22/nexcal.git nexcal-latihan
cd nexcal-latihan
npm ci
```

Dari folder `nexcal-latihan`, jalankan perintah berikut sekali untuk setiap peserta.

```sh
node scripts/start-return-visit-clinic.mjs
```

Terminal menampilkan alamat lokal, akun resepsionis, tanggal latihan, perintah membuka sesi Chrome, dan perintah menghapus klinik peserta setelah selesai. [Panduan fasilitator dan lembar hasil](docs/return-visit-study.md)

### Local Development

Use Node.js 22 or later.

```bash
# Start PostgreSQL
docker compose up -d

# Install dependencies
npm install

# Apply the project migrations and create the first owner on an empty database
npx prisma migrate deploy
node --env-file=.env prisma/first-owner.mjs

# Start dev server
npm run dev
```

Run `sh tests/docker-smoke.sh` to verify startup, first-owner creation, optional demo seeding, legacy booking migration and slot reuse on an isolated Docker installation.

Run `npm run test:calendar` for calendar and timezone unit tests. To exercise booking creation, rescheduling, and the patient portal data with PostgreSQL, set `NEXCAL_TEST_DATABASE_URL` to a disposable database with the project migrations applied, then run `npm run test:booking-dates`. CI repeats the integration test in UTC, Jakarta, and Los Angeles.

With the same disposable database, run `npm run test:payments` for checkout, webhook retries, deposit and cashier balances, historical reconciliation and dashboard totals. The tests substitute local fixtures for Midtrans and send no real transactions.

Run `npm run test:integrations` against the migrated test database to check private subscriptions, patient calendar downloads and outbound webhook delivery using a simulated receiver.

### External calendar availability (Outlook / ICS)

In Outlook, open **Settings → Calendar → Shared calendars → Publish a calendar**, choose the smallest permission that exposes busy times, and copy the **ICS** link. In NexCal, sign in as the provider and paste it under **Admin → Settings → Kalender Eksternal (ICS)**. Other providers can use their public HTTPS or `webcal://` calendar link. Treat published links as private, since anyone with the link can read the published calendar.

NexCal reads busy times for that provider. Slot browsing may use a feed downloaded in the last minute. Booking and patient rescheduling recheck the feed before saving. If the feed cannot be read, those bookings wait until it is reachable again or the provider disconnects it. Calendar changes must first appear in the feed published by Outlook or the other provider. Timed events use their calendar time zones and all-day events use the NexCal server's calendar day. Feeds using `RDATE`, `RECURRENCE-ID;RANGE=THISANDFUTURE`, or recurrences every second or minute are unsupported. Run `npm run test:calendar` to check ICS handling.

### Subscribe to a practitioner's NexCal schedule

Under **Pengaturan → Kalender pribadi**, activate the subscription and copy the private URL. In Outlook, choose **Add calendar → Subscribe from web**. On a Mac, choose **File → New Calendar Subscription**. Set `NEXT_PUBLIC_APP_URL` to the clinic's HTTPS address so the calendar service can reach it. [Outlook subscriptions](https://support.microsoft.com/en-us/outlook/add-a-calendar-in-outlook-on-the-web) · [Apple Calendar subscriptions](https://support.apple.com/guide/calendar/subscribe-to-calendars-icl1022/mac)

The feed publishes confirmed appointment times with a generic title. Each refresh reflects the practitioner's current schedule, including rescheduled and cancelled bookings. Refresh timing depends on the calendar app. Anyone with the private URL can read it. The practitioner can replace a lost link or revoke access from the same settings card. Revocation prevents future downloads. Previously downloaded entries may remain on the subscriber's device.

### Send booking events to n8n or another webhook receiver

1. Configure a receiver that accepts HTTPS POST requests. For n8n, choose the **Webhook** trigger, enable **Raw Body**, publish the workflow and copy its production URL. [n8n Webhook trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/)
2. As the clinic owner, open **Pengaturan → Integrasi organisasi → Webhook reservasi**. Enter the receiver's public HTTPS URL and a random shared signing key of 32–256 characters. For example, generate one with `openssl rand -hex 32` and store it at both ends.
3. Select **Kirim uji**. Check the incoming `webhook.test` event in the receiver, then select **Perbarui status** in NexCal. A successful receiver returns HTTP 2xx.

Each JSON message has an event `id`, `type`, `occurredAt` and a `booking` object containing only `id`, `status`, `startAt` and `endAt`. The test message sets `booking` to `null`. Automations can filter on `booking.created`, `booking.confirmed`, `booking.rescheduled`, `booking.cancelled`, `booking.completed`, `booking.no_show` or `booking.pending`. Delivery begins when the owner enables the endpoint.

Verify the `X-NexCal-Signature` header against `sha256=` followed by the lowercase hex HMAC-SHA256 of the ASCII value of `X-NexCal-Timestamp`, a period, and the exact raw request body, using the shared key. Compare in constant time, check that the Unix timestamp is recent, and handle each event ID only once.

The self-hosted app retries failed deliveries after 1 minute, 5 minutes, 30 minutes and 2 hours. Each request has a 5-second deadline. Replacing or disabling the endpoint discards its outstanding queue. A request already in flight can still reach the old receiver.

### Save one appointment to a patient's calendar

Patients can download an `.ics` file from their private booking page once the clinic confirms the appointment. Opening it in a calendar app saves a copy of the appointment. After a reschedule, download the updated file. After a cancellation, remove the saved appointment from the calendar.

---

## 📁 Project Structure

```
nexcal/
├── prisma/
│   ├── schema.prisma           # Database models (Organization, ServiceType, Booking)
│   ├── seed.ts                 # Demo data with realistic pricing
│   └── migrations/             # Version-controlled migrations
├── src/
│   ├── app/
│   │   ├── admin/              # Admin dashboard + analytics (RSC)
│   │   ├── booking/manage/     # Patient self-service portal
│   │   └── login/              # Auth page
│   ├── actions/
│   │   ├── analytics.ts        # BI engine (9 parallel RBAC queries)
│   │   ├── booking.ts          # Booking creation + payment flow
│   │   ├── admin-bookings.ts   # CRUD with payment + GCal guards
│   │   └── settings.ts         # Org settings (WhatsApp, GCal, Midtrans)
│   ├── components/
│   │   ├── booking/            # Public booking wizard (multi-step)
│   │   └── admin/              # Dashboard, tables, badges, settings forms
│   └── lib/
│       ├── payment/
│       │   ├── core.ts         # PaymentProvider interface + factory
│       │   └── midtrans.ts     # Midtrans Snap plugin (DB-first config)
│       ├── gcal.ts             # Google Calendar + Meet link generation
│       ├── slots.ts            # Slot engine with buffer time + past-time filter
│       └── rbac.ts             # Role-Based Access Control
├── Dockerfile                  # Multi-stage production build (standalone)
├── docker-compose.yml          # Dev (PostgreSQL only)
├── docker-compose.prod.yml     # Production (app + PostgreSQL)
└── docker-entrypoint.sh        # Apply migrations and start the app
```

---

## 🔧 Environment Variables

Owners configure Midtrans, Google Calendar and WhatsApp for their organization in **Admin → Settings**. If an organization has no Midtrans Server Key, NexCal can use the application process's `MIDTRANS_SERVER_KEY`, `MIDTRANS_SIGNATURE_SECRET_KEY`, `MIDTRANS_CLIENT_KEY` and `MIDTRANS_IS_PRODUCTION` together. The supplied production Compose deployment uses the admin settings for Midtrans.

NexCal checks the Server Key and optional Client Key against the selected environment before contacting Midtrans. If an existing organization has mismatched keys, correct them in **Admin → Settings** to resume online payments. Bookings and cashier payments remain available in the meantime.

### Production Compose settings

| Variable | Required | Description |
|----------|----------|-------------|
| `POSTGRES_PASSWORD` | ✅ | Generated password for the bundled database. Compose builds the app’s connection string from the PostgreSQL settings. |
| `AUTH_SECRET` | ✅ | Generated session secret. Preserve it across upgrades. |
| `NEXCAL_TIMEZONE` | ❌ | Practice’s IANA time zone for scheduling and receipt reporting. |
| `NEXT_PUBLIC_APP_URL` | ✅ | Public URL (e.g., `https://booking.yourdomain.com`) |
| `NEXT_PUBLIC_APP_NAME` | ❌ | Display name (default: "NexCal") |
| `SEED_PASSWORD` | ❌ | Custom password required when running the demo seed |

### Clinic settings under Admin → Settings

| Integration | Fields |
|-------------|--------|
| 💳 Midtrans | Server Key, Signature Secret Key, optional Client Key, Production/Sandbox mode |
| 📆 Google Calendar | OAuth Client ID, Client Secret |
| 💬 WhatsApp | MultiWA URL, API Key, Session ID |

> See [`.env.production.example`](.env.production.example) for the full server template.

---

## Operating a clinic installation

The clinic can run the Docker installation itself or ask an IT partner to operate it. Give each independent clinic its own Compose project, database, domain and integration credentials. The public directory lists the practitioners in that installation.

Agree who maintains HTTPS, installs updates, monitors backups and performs a recovery drill. The clinic owner manages practitioners, schedules and payment review in NexCal. Keep the domain and a recoverable copy of the database accessible to the clinic if its operator changes. [Backup and restore guide](docs/backup-and-restore.md)

Owners can open **Kesehatan sistem** to review backups, database access, Midtrans reviews, calendar links, WhatsApp reminders and outbound webhook failures. **Periksa lagi** reads local state without making a live payment or sending test messages. A Midtrans check more than ten minutes past its scheduled time needs attention.

Set up the optional [local backup report](docs/backup-and-restore.md#tampilkan-status-cadangan-kepada-pemilik) and [recovery host report](docs/backup-and-restore.md#pantau-server-pemulihan-dari-nexcal) to monitor three separate checks. A successful restore today can still use a three-day-old copy. Missing reports show **Belum dipantau**.

| Check | When the owner should follow up |
| --- | --- |
| **Cadangan lokal** | The clinic's backup fails verification or is over 26 hours old. |
| **Salinan di server pemulihan** | The recovery copy fails verification, or the copy or report is over 26 hours old. |
| **Uji pemulihan mingguan** | The latest drill failed, is over eight days old or could not verify deposit reviews, Midtrans checks and WhatsApp handoffs against the source. |

Use the matching `scripts/backup.sh` on the backup host. NexCal holds old WhatsApp deliveries after restoring these backups. For older archives and manual copies, [prepare the recovery database before starting the app](docs/backup-and-restore.md#restore-into-a-fresh-volume).

Owners and receptionists can open **Notifikasi** to review WhatsApp issues. Recording a decision never sends a message. Check **Riwayat** before contacting the patient during a later shift. [Review WhatsApp deliveries](docs/reminder-pilot.md#meninjau-notifikasi-whatsapp)

The recovery host can pull completed backups over SSH on a schedule. Operators can receive an email if its latest backup is over 26 hours old or fails its checksum, and another when a valid copy arrives. [Schedule backup transfers](docs/backup-and-restore.md#ambil-cadangan-otomatis-lewat-ssh) · [Set up backup alerts](docs/backup-and-restore.md#peringatan-email-untuk-pengelola)

The weekly PostgreSQL restore drill checks overpayment closures against receipts and refunds. It compares series changes, deposit review requests and owner decisions, and WhatsApp handoffs with the original backup snapshot. Operators can receive an email when a drill fails or becomes overdue and again when a valid backup passes.

The drill also compares automatic Midtrans checks and outstanding retries. [Update the clinic’s report reader and the recovery host](docs/backup-and-restore.md#back-up-the-running-clinic) before updating the backup writer. Install `series-history.sql`, `operations-history.sql` and `midtrans-history.sql` on both hosts. Once both proofs arrive, use `--require-operations-history --require-midtrans-history` in the [weekly restore command](docs/backup-and-restore.md#jadwalkan-uji-pulih-mingguan). Older copies can still be restored manually without these flags.

The recovery host can email the operator when free space runs low on the backup disk or on a separate disk used for PostgreSQL restore drills. [Set up disk space alerts](docs/backup-and-restore.md#pantau-ruang-disk-server-pemulihan)

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).

---

## 🤝 Contributing

Menemukan masalah? Sertakan versi dan langkah untuk mengulanginya. Untuk ide fitur, ceritakan pekerjaan klinik yang ingin dipermudah, cara staf melakukannya sekarang, dan contoh hasil yang diharapkan. Gunakan data fiktif. [Laporkan masalah](https://github.com/ribato22/nexcal/issues/new?template=laporkan-masalah.yml) · [Usulkan alur klinik](https://github.com/ribato22/nexcal/issues/new?template=usulkan-alur-klinik.yml)

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

## 💡 Roadmap

### Completed through v2.43.1

- [x] Multi-provider support (organizations with OWNER/STAFF roles)
- [x] Staff management UI & provider-aware booking wizard
- [x] WhatsApp booking status notifications via MultiWA
- [x] Google Calendar event creation, rescheduling and cancellation
- [x] ⏱️ Smart buffer time scheduling engine (v2.2)
- [x] 💳 Gateway-agnostic payment system + Midtrans plugin (v2.3)
- [x] 📊 Analytics dashboard with revenue tracking & BI (v2.4)
- [x] 💻 Virtual consultations with auto Google Meet links (v2.5)
- [x] 🏥 Patient self-service portal with reschedule/cancel (v2.5)
- [x] ⚙️ Clinic integration settings for Midtrans, Google Calendar and WhatsApp (v2.5)
- [x] 🛡️ Payment guard, GCal error handling, past-time filter (v2.5)
- [x] External calendar availability through Outlook and other ICS feeds (v2.6)
- [x] Buku Janji interface, per-booking receipt ledger and first-owner setup (v2.7)
- [x] Private calendar exports, signed booking webhooks and versioned Docker images (v2.7)
- [x] Service price previews and daily receipt CSVs (v2.8)
- [x] First-booking guide, opt-in WhatsApp reminders, refund reporting and a one-command restore drill (v2.9)
- [x] Receptionist access, day filters and pagination, cashier payment methods, one-command backup, and database readiness checks (v2.10)
- [x] Staff deactivation, audited visit transfers, and backup freshness checks (v2.11)
- [x] Owner rescheduling, public HTTPS checks, and owner account recovery from the Docker host (v2.12)
- [x] Owner checks for missing Midtrans receipts and a two-day WhatsApp reminder follow-up list (v2.13)
- [x] Owner dashboard and reservation filter for missing Midtrans checkout links (v2.14)
- [x] Refund payout methods, daily cash summary CSV and physical drawer comparison (v2.15)
- [x] Saved daily cash counts, monthly closing history and later-transaction warnings (v2.16)
- [x] Owner review of later receipts and refunds, with cash impact and a dated review note (v2.17)
- [x] Receipt, refund and closing checks during a backup restore, and a separate practice clinic for each receptionist (v2.18)
- [x] Receptionist shortcut for return visits, scheduled SSH backup copies, backup alerts and weekly restore drills (v2.19)
- [x] Review changed appointments in patient, practitioner and receptionist tabs, plus disk-space alerts for recovery hosts (v2.19.1)
- [x] Owner review of refunded late Midtrans deposits and a breakdown of the remaining excess for patients (v2.20.0)
- [x] Check the latest booking balance before recording a refund from an older tab (v2.20.1)
- [x] Recover a verified payment when the Midtrans notification is missing and close fully refunded payments on expired reservations (v2.21.0)
- [x] Check both types of refund review during a weekly restore drill and full Docker recovery (v2.21.0)
- [x] Offer openings to patients on a waiting list and schedule weekly in-person visits with separate cashier payments (v2.22.0)
- [x] Review local backup freshness and integration failures from the owner’s workspace (v2.22.0)
- [x] Inspect each weekly visit after a move or cancellation and check queues and series during recovery (v2.22.1)
- [x] Coordinate waiting list calls across shifts with a timed handover and an activity history (v2.23.0)
- [x] Verify waiting list handovers, deadlines and the last recorded action in weekly restore drills (v2.23.1)
- [x] Refresh upcoming waiting list openings and assignments automatically across reception desks (v2.24.0)
- [x] Move or cancel future weekly visits with patient consent and check their history after restoring a backup (v2.25.0)
- [x] Verify restored series changes against the original database snapshot (v2.25.1)
- [x] Ask separately about WhatsApp reminders when scheduling weekly visits (v2.26.0)
- [x] Preview, print or share the patient’s weekly schedule (v2.27.0)
- [x] Hold unverified WhatsApp messages after recovery and keep reminder times consistent across PostgreSQL time zones (v2.27.1)
- [x] Review WhatsApp delivery issues across shifts and retain the decision, operator and visit time (v2.28.0)
- [x] Allow a slow PostgreSQL shutdown and check database startup from the host (v2.28.1)
- [x] Assign a WhatsApp case to one operator and review handoffs across reception shifts (v2.29.0)
- [x] Open today’s agenda and check outstanding tasks together at shift handoff (v2.30.0)
- [x] [Ask the owner to check a missing Midtrans deposit](docs/daily-operations-design.md#menindaklanjuti-dp) once per booking and clear the task automatically when paid on time (v2.31.0)
- [x] Keep flagged deposits visible after expiry until the owner records a decision or closes the late payment review (v2.32.0)
- [x] Detect missing or changed deposit reviews and WhatsApp handoffs during weekly restore drills (v2.32.1)
- [x] Hand off unresolved WhatsApp cases across appointment dates without losing the current assignment at midnight (v2.33.0)
- [x] Show local backup health, recovery copy freshness and weekly restore results separately for owners (v2.34.0)
- [x] Check missed Midtrans deposits after long outages and keep expired appointments closed when a payment arrives (v2.35.0)
- [x] Verify automatic Midtrans checks and pending retries during weekly restore drills (v2.35.1)

The [roadmap](ROADMAP.md) lists workflows under consideration and the questions clinics can help answer.

---

<p align="center">
  Made with ❤️ in Indonesia<br/>
  <strong>NexCal</strong> — Your schedule, your data, your rules.
</p>
