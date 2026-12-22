# Upgrade and roll back a clinic

NexCal runs pending PostgreSQL migrations before serving requests. Plan maintenance with the clinic and retain the previous deployment until staff have verified their records.

## Prepare the running installation

1. Record the running release, image ID or digest, Compose project name, environment file and proxy settings. A local source build may have only an image ID. Keep that image on the host and keep a protected copy of its source revision and configuration.
2. Before stopping the app, run `docker compose -f docker-compose.prod.yml exec app node -p "Intl.DateTimeFormat().resolvedOptions().timeZone"`. Preserve this value in `NEXCAL_TIMEZONE` during the upgrade. Existing stock deployments used UTC.
3. Rehearse a database restore into a separate Compose project. A v2.6 archive predates the receipt ledger, so compare booking counts and the amounts in the clinic’s own records. Keep the recovery app isolated from live patients, payment callbacks and outbound integrations. [Backup and restore guide](backup-and-restore.md)
4. Put the public URL into maintenance mode, stop the app using its existing Compose project and leave PostgreSQL running. Take a final database backup, record the time, and validate its checksum. Preserve the original database credentials and `AUTH_SECRET`.

## Upgrade from 2.43.0 to 2.43.1

Back up PostgreSQL and [start the target release](#start-the-target-release) with the existing database. No schema changes are required.

Refresh open **Reservasi** tabs. Practitioners and owners can mark a confirmed visit **Tandai Selesai** or **Tidak Hadir** only once its latest scheduled start time has arrived. For example, if a receptionist moves a visit from 09.00 to 11.00, the visit still holds the 11.00 slot at 09.05. Review the updated time before taking any action. **Batalkan** remains available.

If you roll back to v2.43.0, check the latest start time manually before recording completion or absence.

## Upgrade from 2.42.0 to 2.43.0

Back up PostgreSQL and [start the target release](#start-the-target-release) with the existing database. This update uses existing payment records and requires no schema changes.

As the owner, check **Hari ini → Tindak lanjut** for expired bookings with a verified Midtrans receipt, including other appointment dates. Each open case should appear once, with or without a receptionist request. Check previous refunds before returning any money. The task remains visible at Rp0 until the owner closes the review with a note.

If you roll back to v2.42.0, use **Tinjau pembayaran** to find late payments that may be missing from **Hari ini**.

## Upgrade from 2.41.0 to 2.42.0

Stop the app and workers, back up PostgreSQL, then [start the target release](#start-the-target-release). Update `scripts/restore-drill.sh` on the recovery server. The migration widens the amount stored for a closed refund review to support two full receipts. It also moves documented cancellations with a full cashier receipt and a full Midtrans checkout into the owner's review queue, including older checkouts with a zero stored deposit amount. It preserves existing receipts, refunds, owner decisions and gateway disputes.

Check **Hari ini** before returning money. For a cancelled visit with two Rp350,000 receipts, match each refund to the original cashier or Midtrans receipt. Return only the outstanding amount. If the cashier refund was closed before the online payment arrived, its note stays visible and only the online receipt remains due.

For rollback, restore the pre-upgrade backup before starting v2.41.0. Reconcile any payments or refunds made after that backup.

## Upgrade from 2.40.0 to 2.41.0

Stop the old app and workers before you [start the target release](#start-the-target-release). Back up PostgreSQL, keep the existing volume and replace `scripts/restore-drill.sh` on the recovery host.

The migration creates a separate owner record for a full cashier refund made before the first Midtrans deposit arrives. It also flags documented cancellations that have a full, dated cash or bank transfer receipt and a Midtrans deposit order. The original receipts, refunds and previous owner decisions stay intact. Explicit gateway disputes still require separate investigation.

After upgrade, review **Hari ini** and reconcile existing refunds with the original receipts before returning money. On a cancelled visit with Rp350,000 at the cashier and another Rp175,000 via Midtrans, fully returning both receipts brings the balance to zero. A deposit already returned as excess still counts. A newly received deposit after a cashier-only refund needs its own check. Duplicate notifications for that deposit have no effect.

For rollback, restore the pre-upgrade database with the previous image in isolation and reconcile subsequent payments, refunds and decisions before reopening the clinic.

## Upgrade from 2.39.0 to 2.40.0

Stop the previous app and its workers before you [start the target release](#start-the-target-release). Keep the PostgreSQL volume and replace `scripts/restore-drill.sh` on the recovery server. The new drill checks closed cashier cancellations alongside online payments.

A data migration flags paid cancellations for the owner when NexCal recorded who cancelled, there was no online payment order, and one dated cash or bank transfer receipt covers the full price. A quoted deposit alone does not prevent review. The migration preserves original receipts, recorded refunds and previous decisions. Check the clinic’s records for any money already returned before paying out.

In **Hari ini**, open the cancelled visit and verify the amount still owed. Record each refund against the original receipt. When the balance reaches zero, close the review with a note. For rollback, restore the pre-upgrade database with the previous image in isolation and reconcile subsequent payments and refunds before reopening the clinic.

## Upgrade from 2.38.2 to 2.39.0

Stop the previous app and its workers before you [start the target release](#start-the-target-release). Keep the existing PostgreSQL volume. Install the matching `scripts/restore-drill.sh` on the recovery server before the next weekly drill. Older scripts expect a cancelled reservation to have just one receipt.

One data migration puts previously paid cancellations into the owner's **Hari ini** queue if NexCal recorded who cancelled and the two dated receipts match the Midtrans deposit and the exact cashier balance. The migration leaves existing decisions, disputes, receipts and refunds intact. Check the original receipts and any money already returned before making a payment. No funds move automatically.

After recording each return, verify the remaining amount on each receipt. When both reach zero, the owner can close the case with a note. For a rollback, restore the pre-upgrade database with the previous image in isolation. Reconcile any transactions recorded after that backup before reopening the clinic.

## Upgrade from 2.38.1 to 2.38.2

Stop the previous app and its notification workers before you [start the target release](#start-the-target-release). Keep the existing database and MultiWA settings. This patch requires no migration and preserves stored phone numbers.

For Indonesian mobile numbers, use `08`, `628`, or `+628`. For other countries, include `+` and the country code. NexCal now asks patients to clarify numbers starting with a bare `8`. For example, if the patient confirms a Japanese number, enter `+81 90-1234-5678`. The older entry `81 90-1234-5678` could otherwise be mistaken for an Indonesian number.

Earlier versions stored waiting list contacts in international format. If the original entry was ambiguous, the stored `+628` prefix alone cannot distinguish it from a correct Indonesian number. Verify uncertain contacts with the patient before using them. This update does not rewrite existing contacts.

Check **Notifikasi** for [**Nomor tidak valid**](reminder-pilot.md#nomor-tidak-valid) on existing bookings. NexCal holds the message before contacting MultiWA. Confirm the destination with the patient. Closing a case leaves the stored number unchanged and sends no message. If you roll back to v2.38.1, keep WhatsApp delivery disabled until the destination checks are in place again.

## Upgrade from 2.38.0 to 2.38.1

There is no schema migration. Stop the previous app and its notification workers before you [start the target release](#start-the-target-release). Keep the existing database and MultiWA settings. The upgrade does not rewrite patient numbers or resend old messages.

Check **Notifikasi** for [numbers that need confirmation](reminder-pilot.md#nomor-tidak-valid). New bookings require an Indonesian mobile number or an international number starting with + and the country code. Already queued messages are checked when processed. If you must return to v2.38.0, keep WhatsApp delivery disabled until the destination checks are back in place.

## Upgrade from 2.37.0 to 2.38.0

Verify a backup, update `scripts/restore-drill.sh` on every recovery host and stop all previous app instances before you [start the target release](#start-the-target-release). Keep the database, time zone, Midtrans settings and callback URL. Migration `20261221130000_clinic_cancellation_review` adds a cancellation timestamp, the staff member’s ID, name and role, and the `CLINIC_CANCELLED` review reason. The four new booking columns start empty. Existing notes cannot establish who cancelled an appointment, so review older unresolved cancellations separately.

Check a known paid booking and a prior patient cancellation after the upgrade. In a practice clinic, test **Batalkan** as both practitioner and owner with one Midtrans deposit. Try receiving the payment before and after cancellation. Each booking should have a single owner task, one receipt, and zero net receipts after a full return. [Steps for the owner](daily-operations-design.md#jika-praktisi-atau-pemilik-membatalkan-reservasi)

## Upgrade from 2.36.1 to 2.37.0

Take a verified backup and update `scripts/restore-drill.sh` on every host that runs recovery checks before the first new backup. Stop the older app instances and [start the target release](#start-the-target-release) on the existing database. Migration `20261221090000_patient_cancellation_review` adds the nullable `patient_cancelled_at` marker and the `PATIENT_CANCELLED` review reason. Existing cancellation notes do not prove who cancelled, so older records keep their original classification.

In a practice clinic, try cancelling through the private link both before and after a verified deposit. Confirm that each booking produces one owner task in **Hari ini**. Record the returned amount against the original receipt and close the review with a note. A repeated payment notification should leave the balance at zero and the booking cancelled. [Steps for the owner](daily-operations-design.md#jika-pasien-membatalkan-lewat-tautan-pribadi)

## Upgrade from 2.36.0 to 2.36.1

[Start the target release](#start-the-target-release) with the existing database. This patch requires no migration. It retains existing decisions and scheduled checks.

If **Tinjau pembayaran** still lists a closed receptionist request after a third missed check on the old version, open **Cek status Midtrans** for the original order. Leave the optional DANA ID empty for this check. If the order is still missing and the checks show no payment activity, NexCal clears the duplicate flag and keeps the owner’s note. For a reported DANA payment, verify its transaction ID separately before concluding that funds were never received.

## Upgrade from 2.35.1 to 2.36.0

Keep the PostgreSQL volume and payment settings. If upgrading directly from 2.35.0, follow the [backup tool instructions](#upgrade-from-2350-to-2351) below as well.

1. Update `scripts/midtrans-history.sql` on the recovery host first and the clinic backup host second. The new comparison accepts existing 2.35.1 proofs. An older comparison cannot verify a new owner decision.
2. Stop the old app and [start the target release](#start-the-target-release). Migration `20261220150000_midtrans_no_receipt_decision` adds nullable decision fields to the last automatic check. It preserves existing attempts and leaves unresolved cases open.
3. Check **Dashboard → Tinjau pembayaran** as the owner. A deposit that is still missing needs a manual check of the transaction and bank statement. Only then use **Tutup tanpa penerimaan**. Run a new backup and a restore drill with `--require-midtrans-history`.

## Upgrade from 2.35.0 to 2.35.1

This patch needs no database migration. Keep the existing volume and clinic settings. If you monitor backups, [upgrade the readers before the writers](backup-and-restore.md#back-up-the-running-clinic). Older transfer tools reject unfamiliar manifest entries and older report readers reject new fields.

1. Update the clinic app and `pull-recovery-health.py` if used. An older report may show **Riwayat belum terverifikasi**.
2. Update the recovery host tools and SQL files. Update the backup writer and the copy checks on the clinic host last.
3. Confirm that a new copy includes `midtrans-history.v1` and passes the [Midtrans comparison](backup-and-restore.md#periksa-riwayat-midtrans). Enable `--require-midtrans-history` on the weekly job alongside `--require-operations-history` and check **Kesehatan sistem**.

## Upgrade from 2.34.0 to 2.35.0

Keep the PostgreSQL volume, time zone, Midtrans settings and callback URL. Stop all older app instances before you [start the target release](#start-the-target-release). Migration `20261220130000_midtrans_outage_recovery` adds an empty recovery history table. It leaves existing booking deadlines, receipts, slots and scheduled checks unchanged.

When polling resumes, NexCal checks issued orders that missed a scheduled lookup inside the original 24-hour window. It tries up to three times across restarts. An owner can open **Dashboard → Tinjau pembayaran** to see unresolved checks and payments that arrived after expiry. In the booking details, **Riwayat pemeriksaan otomatis** shows when NexCal checked the order. An inconclusive result never creates a receipt. For a checkout with no remaining schedule, including one cleared by a previous version, use **Cek status Midtrans**.

With both images available locally, run the upgrade rehearsal and the isolated outage test. The latter stops both containers, advances the simulated outage by 30 hours on the test volume and verifies a single receipt before any callback. It then sends two concurrent signed callbacks and another after an app restart. The external Midtrans API is simulated.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.34.0 ghcr.io/ribato22/nexcal:2.35.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.35.0 node --test tests/midtrans-outage.docker.test.mjs
```

## Upgrade from 2.33.0 to 2.34.0

Keep the existing PostgreSQL volume, time zone and environment when you [start the target release](#start-the-target-release). There are no database migrations. A clinic on v2.32.1 can also upgrade directly to v2.34.0.

Open **Kesehatan sistem** as the owner. **Cadangan lokal**, **Salinan di server pemulihan** and **Uji pemulihan mingguan** are independent. Each check without a report shows **Belum dipantau**. Existing local backup reporting continues to work.

To enable [recovery monitoring](backup-and-restore.md#pantau-server-pemulihan-dari-nexcal), add the optional `docker-compose.recovery-health.yml` file to your Compose commands. Use a dedicated read-only directory for the status summary. Keep database archives, raw logs and SSH credentials outside the app. Verify the copy's age, the last restore result and coverage of deposit reviews and WhatsApp handoffs. Keep recovery host alerts enabled so operators can still receive warnings when the clinic app is offline.

Rehearse the upgrade on an isolated host with both images available locally.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.33.0 ghcr.io/ribato22/nexcal:2.34.0
```

## Upgrade from 2.32.1 to 2.33.0

This release has no database migrations. Keep the existing PostgreSQL volume, time zone and environment when you [start the target release](#start-the-target-release).

Reload **Hari ini → Serah terima**. Check an unresolved WhatsApp case for an earlier or future visit. Confirm the visit date and current handler, then use **Tinjau** to open the same case in **Notifikasi**. The original ten-minute assignment continues across midnight. [Shift handoff guide](daily-operations-design.md#saat-berganti-sif)

Rehearse the upgrade on an isolated host with both images available locally. The rehearsal restores a claimed reminder for a future visit and opens it from the handoff to verify its handling history.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.32.1 ghcr.io/ribato22/nexcal:2.33.0
```

## Upgrade from 2.32.0 to 2.32.1

There are no database migrations. Clinics on v2.32.0 can update the backup and recovery scripts while the app keeps running. Changing the app image alone leaves separately installed scripts unchanged.

1. [Update the recovery host](backup-and-restore.md#back-up-the-running-clinic) before the clinic’s backup scripts. Older SSH clients reject the new manifest entry. Install both `operations-history.sql` and `series-history.sql` with the scripts on each host.
2. Back up the clinic, transfer the complete archive and run a [weekly restore drill](backup-and-restore.md#jadwalkan-uji-pulih-mingguan). Verify that the drill compares deposit review requests, owner decisions and WhatsApp handoffs with the original snapshot.
3. Once the latest backup includes `operations-history.v1`, add `--require-operations-history` to the scheduled run. Keep `--require-series-history` if already enabled. Omit the new flag for an older archive that predates the comparison file.

To rehearse the image upgrade and restore on an isolated host, use the v2.32.1 checkout with both images available locally.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.32.0 ghcr.io/ribato22/nexcal:2.32.1
```

## Upgrade from 2.31.0 to 2.32.0

Migration `20261220010000_deposit_request_decisions` records the owner's decision when no payment was found. Existing bookings and receipts stay unchanged. After you [start the target release](#start-the-target-release), reload **Hari ini** and **Serah terima**. Previously flagged deposits can reappear under **Perlu pemeriksaan pemilik** even after the booking expired. The task does not reserve the time again. [Desk instructions](daily-operations-design.md#menindaklanjuti-dp)

Check the original transaction before closing a request. If a payment arrives later, record the full refund and close the late payment review. Verify that another patient's booking in that time slot stays intact. Rehearse the upgrade and restore on an isolated host.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.31.0 ghcr.io/ribato22/nexcal:2.32.0
```

## Upgrade from 2.30.0 to 2.31.0

One migration adds `deposit_review_requests`. Existing bookings and receipts stay unchanged. After you [start the target release](#start-the-target-release), reload reception tabs and check **Hari ini**. The first receptionist to flag a pending deposit creates one owner task. That request stays visible across dates until the receipt is recorded or the booking is no longer awaiting a deposit. [Desk instructions](daily-operations-design.md#menindaklanjuti-dp)

Rehearse the upgrade on an isolated host. Check that the original requester and the single deposit receipt survive a restart, callback replay and restore.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.30.0 ghcr.io/ribato22/nexcal:2.31.0
```

## Upgrade from 2.29.0 to 2.30.0

There are no schema changes. After you [start the target release](#start-the-target-release), sign in as an owner or receptionist and open **Hari ini**. Verify the clinic date, practitioner, a visit detail and the follow-ups under **Serah terima**. The filter only changes the schedule. Open **Notifikasi** for cases on other dates. [Daily desk guide](daily-operations-design.md)

Rehearse with both images and compare the original receipts, series changes and WhatsApp handling history after restore. Check that a reconciled deposit leaves the pending task list.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.29.0 ghcr.io/ribato22/nexcal:2.30.0
```

## Upgrade from 2.28.1 to 2.29.0

One PostgreSQL migration adds `whatsapp_handling_events`. Open cases start without an assigned operator. After you [start the target release](#start-the-target-release), reload all reception tabs. In **Notifikasi**, check the operator and **Riwayat penanganan** before contacting a patient. Use **Serahkan ke antrean** to hand the case back before the ten-minute limit. [Shift handoff guide](reminder-pilot.md#pergantian-petugas)

Rehearse with both images. Verify the original receipts and series history, then check that the WhatsApp assignment and handoff events survive a restore and a repeated payment notification.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.28.1 ghcr.io/ribato22/nexcal:2.29.0
```

## Upgrade from 2.28.0 to 2.28.1

There are no schema changes. After stopping the app and verifying the backup, follow [Database startup and shutdown](#database-startup-and-shutdown) to stop the older database container with a 90-second timeout. Keep the existing volume. [Start the target release](#start-the-target-release) using its updated Compose files. Changing the image alone leaves the old timeouts in place.

Rehearse the upgrade with both images and compare the booking, receipts and series history after recovery.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.28.0 ghcr.io/ribato22/nexcal:2.28.1
```

## Upgrade from 2.27.1 to 2.28.0

One PostgreSQL migration adds the WhatsApp follow-up table and lists existing failed reminders and unresolved reservation messages. Reload reception tabs, open **Notifikasi**, and compare pending issues with the MultiWA log before contacting a patient. [Record the outcome](reminder-pilot.md#meninjau-notifikasi-whatsapp) so the next shift can check **Riwayat**. Saving an outcome does not send a message or grant consent. Keep the updated backup script and [recovery procedure](backup-and-restore.md#restore-into-a-fresh-volume).

Keep the same PostgreSQL volume and environment when you [start the target release](#start-the-target-release). Rehearse with both images, PostgreSQL 16, Docker Compose, Node.js 22, Chrome and a POSIX shell. Verify the migration, both original receipts and three series changes after restart and payment retries.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.27.1 ghcr.io/ribato22/nexcal:2.28.0
```

## Upgrade from 2.27.0 to 2.27.1

One PostgreSQL migration adds a local delivery marker and tracks pending bookings on a recovered database. An in-place upgrade keeps active queues. NexCal uses UTC for its PostgreSQL connections. Preserve the existing clinic time zone for display. If the database used a local time zone, check existing reminder times against appointment times before resuming delivery. This upgrade does not rewrite historical timestamps.

Update `scripts/backup.sh` wherever backups run and keep `series-history.sql` beside it. Take a new backup after the upgrade. For older archives, manual dumps and volume copies, [follow the additional steps on the isolated recovery database](backup-and-restore.md#restore-into-a-fresh-volume) before starting the app. Never clear the marker on the running clinic. After recovery, compare held messages against MultiWA and confirm current patient consent.

Keep the same PostgreSQL volume and environment when you [start the target release](#start-the-target-release). Rehearse with both images, PostgreSQL 16, Docker Compose, Node.js 22, Chrome and a POSIX shell. Verify the migration, both original receipts and three series changes after restart and payment retries.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.27.0 ghcr.io/ribato22/nexcal:2.27.1
```

## Upgrade from 2.26.0 to 2.27.0

Reload reception tabs and open the patient schedule from a weekly series. Check the print preview with simulated data before handing a schedule to a patient. Confirm the recipient in the device share dialog. No database migration is required. Keep the same PostgreSQL volume and environment when you [start the target release](#start-the-target-release).

Rehearse with both release images, PostgreSQL 16, Docker Compose, Node.js 22, Chrome and a POSIX shell. The test checks the two original receipts, three series changes and the restored booking after payment retries.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.26.0 ghcr.io/ribato22/nexcal:2.27.0
```

## Upgrade from 2.25.1 to 2.26.0

Reload reception tabs. When scheduling weekly visits, check the selected dates and the separate reminder option with the patient. Existing visits keep their reminder settings. Leave the option off for patients who only agreed to the schedule. No database migration is required. Keep the same PostgreSQL volume and environment when you [start the target release](#start-the-target-release).

Rehearse with both release images, PostgreSQL 16, Docker Compose, Node.js 22, Chrome and a POSIX shell. The test checks the two original receipts, three series changes and the restored booking after payment retries.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.25.1 ghcr.io/ribato22/nexcal:2.26.0
```

## Upgrade from 2.25.0 to 2.25.1

Update the recovery host first. Deploy `pull-backups.py`, `weekly-restore.py`, `check-backup.sh`, `restore-drill.sh` and `series-history.sql` together. Then update `backup.sh`, `check-backup.sh` and `series-history.sql` on the clinic host. Replacing the app image alone does not update host scripts. Confirm a new backup passes the [recovery drill](backup-and-restore.md) before enabling `--require-series-history`. Older archives have no source digest. No database migration is required. Keep the same PostgreSQL volume and environment when you [start the target release](#start-the-target-release).

Rehearse with both release images, PostgreSQL 16, Docker Compose, Node.js 22, Chrome and a POSIX shell. The test checks the two original receipts, three series changes and the restored booking after payment retries.

```bash
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.25.0 ghcr.io/ribato22/nexcal:2.25.1
```

## Upgrade from 2.24.0 to 2.25.0

Keep the same Compose project, environment file, time zone, `AUTH_SECRET` and PostgreSQL volume when you [start the target release](#start-the-target-release). Migration `20261215090000_series_changes` adds a table for new series changes. Existing visits, patient links, initial consent and receipts keep their identities. The app does not invent a history of actions taken before this upgrade.

In a practice clinic, open a future follow-up under **Reservasi → Kelola seri**. Review which dates will change. Confirm the changes only with the patient's agreement. Check **Riwayat perubahan seri** on each affected visit and compare the original booking's receipt IDs, amounts and payment status. The fee for each visit remains separate. [Receptionist guide](series-management-design.md)

Rehearse with Node.js 22, Chrome, a POSIX shell, Docker Compose and the three local images for NexCal 2.24.0, NexCal 2.25.0 and PostgreSQL 16 Alpine. The tests use temporary clinics and simulated payment callbacks.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.24.0 ghcr.io/ribato22/nexcal:2.25.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.25.0 node --test tests/clinic-recovery.docker.test.mjs
```

The first test creates two visits on 2.24.0, moves both on 2.25.0 and cancels the last one. It checks all three history records after restart, backup, restore into another database and repeat callbacks. The second test restores a separate clinic on a new Docker volume after removing the original. It compares stored changes and checks the history through the receptionist interface. Each test compares the two original receipts for the Rp350.000 booking separately from other simulated payments.

## Upgrade from 2.23.1 to 2.24.0

Keep the same Compose project, environment file, time zone and database volume when you [start the target release](#start-the-target-release). There are no new migrations. Reload the waiting list on each workstation after the upgrade.

In a practice clinic, open **Daftar tunggu** with two receptionist accounts. Free a requested slot and keep both tabs visible. Without pressing **Perbarui**, check that both show the opening. Select **Saya hubungi** on one device. The other should show the handler and deadline on its next check. The page checks every 20 seconds while visible and again on focus or reconnection. Updates do not call patients or hold slots.

Test an unfinished **Tambah pasien** form across an update. The typed details should remain. In a separate test, have a public booking take the opening during confirmation. The old consent must clear and saving must stay blocked even if the opening returns. Review the new details with the patient before confirming again.

Run these rehearsals from the v2.24.0 checkout with Node.js 22, Chrome, Docker Compose, both NexCal images and `postgres:16-alpine` available locally.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.23.1 ghcr.io/ribato22/nexcal:2.24.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.24.0 node --test tests/clinic-recovery.docker.test.mjs
```

## Upgrade from 2.23.0 to 2.23.1

If you already run [weekly restore drills](backup-and-restore.md#jadwalkan-uji-pulih-mingguan), you can update only `scripts/restore-drill.sh` on the recovery host. Install the v2.23.1 script beside `weekly-restore.py`, then run the weekly job and check its status. The clinic can stay online.

For backups from v2.23.0 onward, the drill checks waiting list history, the link to the latest action, the handler and the original 15-minute deadlines. An elapsed deadline remains valid. For a known sample, pass `--waitlist-events N` to compare the total number of actions, including those for patients who left the queue. Omit fixed counts in a routine weekly job. Older backups report this metric as unavailable.

For the app upgrade, keep the existing Compose project, environment, time zone and database volume when you [start the target release](#start-the-target-release). There are no new migrations. To rehearse in a disposable clinic, use the v2.23.1 checkout, Node.js 22, Chrome, Docker Compose and local copies of both NexCal images and `postgres:16-alpine`.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.23.0 ghcr.io/ribato22/nexcal:2.23.1
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.23.1 node --test tests/clinic-recovery.docker.test.mjs
```

After restart and repeated payment notifications, verify that the original Rp350.000 booking is still paid with the same two receipts. Check the waiting list order and the weekly appointments.

## Upgrade from 2.22.x to 2.23.0

Use the existing project, environment file, time zone and database volume when you [start the target release](#start-the-target-release). The migration adds a contact history table and a nullable reference on each waiting list entry. Existing entries keep their original order and begin unassigned. Close older desk tabs and finish any calls already in progress before resuming.

In a practice clinic, open the same available entry as two receptionists. After one selects **Saya hubungi**, refresh the other session. Check the handler and deadline, then release the contact. Neither action should reserve the slot or create a receipt. A patient who has not responded stays first until a staff member records an explicit refusal or removes the request.

Run the following rehearsals against disposable data with the two locally available images, Node.js 22, Docker Compose, PostgreSQL 16 Alpine and Chrome. You can also start from v2.22.0.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.22.1 ghcr.io/ribato22/nexcal:2.23.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.23.0 node --test tests/clinic-recovery.docker.test.mjs
```

## Upgrade from 2.22.0 to 2.22.1

Keep the same Compose project, environment file, PostgreSQL volume and time zone when you [start the target release](#start-the-target-release). There are no new migrations. Refresh open desk tabs. In a weekly series, compare the current time and payment for a moved appointment against its detail view. Cancelled dates remain in the history. The original series dates still prevent a second booking through the same plan.

Install the updated [weekly restore drill](backup-and-restore.md) on the recovery host separately. Rehearse on a disposable clinic with both images, PostgreSQL 16 Alpine, Chrome, Docker Compose and Node.js 22.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.22.0 ghcr.io/ribato22/nexcal:2.22.1
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.22.1 node --test tests/clinic-recovery.docker.test.mjs
```

## Upgrade from 2.21.0 to 2.22.0

After the preparation above, [start the target release](#start-the-target-release) with the same Compose project, volume, environment file and clinic time zone. Two migrations run at startup. `20261214170000_waitlist` creates the waiting list. `20261214173000_booking_series` records the staff member and the time they confirmed patient agreement. Each weekly visit also keeps a reference to the original booking and the date first scheduled for that follow-up. Existing bookings retain their schedule and payment records.

Before reopening the clinic, compare a paid booking and both receipt IDs with the pre-upgrade report. If you have a closed late-payment case, check that the refund, closure note, net amount and holder of the appointment slot are unchanged.

In an isolated practice with simulated patients, verify the new workflows.

1. Join **Daftar tunggu** for a full in-person slot. Release the slot and select **Perbarui** at the desk. Contact the first patient in the queue for that service and time. Check the fee and save only after the patient agrees. Until the booking is saved, another patient can take the slot.
2. Open a confirmed or completed in-person booking and select **Jadwalkan kunjungan berulang**. Review 2–12 weeks at the same hour. Confirm only the dates the patient accepts. Each new visit has its own cashier balance, even if public checkout requires a deposit. Check the original visit and its receipts again.
3. Sign in as the owner and open **Kesehatan sistem**. Without the [optional local backup report](backup-and-restore.md#tampilkan-status-cadangan-kepada-pemilik), **Belum dipantau** is expected. The report checks the age and checksum of the local archive. Continue monitoring the recovery host and rehearsing restores separately.

To rehearse the upgrade and recovery on a disposable clinic, have both NexCal images and `postgres:16-alpine` available locally. Run these commands from the v2.22.0 checkout with Node.js 22, Chrome and Docker Compose.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.21.0 ghcr.io/ribato22/nexcal:2.22.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.22.0 node --test tests/clinic-recovery.docker.test.mjs
```

## Upgrade from 2.20.1 to 2.21.0

After the preparation above, [start the target release](#start-the-target-release) with the same Compose project, PostgreSQL volume, time zone and environment file. Two migrations add the payment expiry marker, owner review history and the next Midtrans lookup time. No historical receipt is rewritten. Recent issued Snap orders without a Midtrans receipt become eligible for automatic checks, including orders settled at the cashier. Keep the payment notification URL configured.

Check a paid booking and the original receipt IDs in **Laporan penerimaan**. Confirm any prior overpayment review still shows the same closure and net balance. For a payment received after automatic expiry, verify the refund on its original receipt and choose **Tutup peninjauan** only after returning the whole amount. For older cases, choose **Cek status Midtrans** when prompted. A closed case should show zero net and the booking should remain cancelled.

Update the recovery server's [weekly drill scripts](backup-and-restore.md) separately. In isolated recovery environments, set `NEXCAL_LIFECYCLE_DELIVERY_DISABLED=true` before starting the app. To pause only automatic payment checks, set `NEXCAL_MIDTRANS_RECONCILIATION_DISABLED=true` and recreate the app.

Rehearse on a temporary clinic with both images and PostgreSQL 16 Alpine available locally. Run from the v2.21.0 checkout with Node.js 22, Chrome and Docker Compose.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.20.1 ghcr.io/ribato22/nexcal:2.21.0
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.21.0 node --test tests/clinic-recovery.docker.test.mjs
```

## Upgrade from 2.20.0 to 2.20.1

Keep the existing Compose project, PostgreSQL volume, environment file and clinic time zone when you [start the target release](#start-the-target-release). This upgrade requires no schema migration. Before switching images, check any pending refund entries against the clinic’s records. Reopen **Laporan penerimaan** after startup and compare receipt IDs and refunds per booking. The upgrade preserves existing entries, including any duplicates recorded before the upgrade.

If another tab has already recorded a refund, select **Lihat saldo terbaru** and check the amount, time and payout method against the proof of payment. Record a new entry only for a separate return.

To rehearse in a temporary clinic with simulated Midtrans responses, use Docker Compose, Node.js 22 and Chrome. Have both NexCal images and `postgres:16-alpine` available locally. Run these commands from the v2.20.1 checkout.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.20.0 ghcr.io/ribato22/nexcal:2.20.1
```

The rehearsal checks two bookings on the same database.

- The booking paid by a Rp175,000 Midtrans deposit and Rp175,000 at the cashier stays **Lunas** with its original two receipts.
- On the second booking, the cashier collected Rp350,000 before a late Rp175,000 deposit arrived. Two browser sessions simultaneously record the same Rp175,000 bank transfer against the cashier receipt. Only one refund should appear. After the owner closes the review, repeated settlement notifications and an app restart should leave the review closed, both receipts intact, net receipts of Rp350,000 before fees and **Sisa kelebihan** of Rp0.

## Upgrade from 2.19.1 to 2.20.0

Before upgrading, save the booking IDs, receipt IDs, sources, amounts and any refunds you plan to compare. Keep the existing Compose project, PostgreSQL volume, environment file and clinic time zone when you [start the target release](#start-the-target-release).

Startup applies `20261214090000_overpayment_reviews`. This migration adds the `MidtransReviewReason` enum, the nullable `bookings.midtrans_review_reason` column and the `overpayment_reviews` table. Existing reviews keep their status and start with an unknown reason. The migration leaves receipts and refunds unchanged.

Compare each booking separately in **Laporan penerimaan**. The upgrade rehearsal uses two Rp350,000 bookings with different payment histories.

| Booking | Recorded on v2.19.1 | Expected on v2.20.0 |
|---|---|---|
| Normal payment | Rp175,000 Midtrans deposit followed by Rp175,000 at the cashier | **Lunas** with the same two receipts, Rp350,000 gross and zero balance. |
| Late deposit | Rp350,000 at the cashier followed by a late Rp175,000 Midtrans deposit. The clinic already returned and recorded Rp175,000 before the upgrade. | **Perlu rekonsiliasi** with the same two receipts and refund. Gross is Rp525,000, net is Rp350,000 before fees and **Sisa kelebihan** is Rp0. |

For the second booking, sign in as the owner and open **Reservasi → Pembayaran perlu ditinjau**.

1. Check the existing refund under **Penerimaan dan pengembalian**. Do not return or record it again.
2. In the reservation details, select **Cek status Midtrans**. A repeated settlement notification alone cannot verify an older review.
3. Once the lookup confirms the deposit and the recorded refunds equal the excess, enter a **Catatan peninjauan** and select **Tutup peninjauan**. Check for **Lunas** and one entry with the owner's name, time and note.

Another notification for the same settlement should leave the review closed and all receipts and refunds intact. Investigate any new dispute or reversal separately.

To rehearse with simulated Midtrans responses, use Docker Compose, Node.js 22 and Chrome. Have both NexCal images and `postgres:16-alpine` available locally. From the v2.20.0 checkout, run the following commands for a temporary clinic.

```sh
npm ci --ignore-scripts
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.19.1 ghcr.io/ribato22/nexcal:2.20.0
```

## Upgrade from 2.19.0 to 2.19.1

Use the v2.19.1 checkout and image together. Both releases use the same PostgreSQL schema. Keep the clinic's existing Compose project, volume, environment file and time zone when you [start the target release](#start-the-target-release).

Before the upgrade, record a paid booking ID and the IDs, sources and amounts of its receipts. After startup, open that booking in **Laporan penerimaan** and check the same records. A booking paid with a Rp175,000 Midtrans deposit and Rp175,000 at the cashier should show **Lunas**, a zero balance and exactly those two receipts.

To rehearse the upgrade on a simulated clinic, use Docker Compose, Node.js 22, Chrome and both images. Install the dependencies with `npm ci` in the v2.19.1 checkout, then run the following command.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.19.0 ghcr.io/ribato22/nexcal:2.19.1
```

An appointment moved while a patient, practitioner or receptionist form is open must be reviewed before the user can submit a fresh action, even if the appointment returns to its original hour. If a browser was already open when you upgraded, reload it to use the new forms.

## Upgrade from 2.18.0 to 2.19.0

Use the v2.19.0 checkout and image together. Both versions use the same database schema. Keep the clinic's existing Compose project, PostgreSQL volume, environment file and time zone when you [start the target release](#start-the-target-release).

In the owner's report, compare a known paid booking against its pre-upgrade receipt IDs, payment sources and amounts. In the receptionist account, open the same appointment under **Reservasi** and select **Pesan kunjungan berikutnya**. Check the practitioner, service and available times before entering the patient details for a new visit. The practice clinic lets operators rehearse this flow with synthetic data. [Receptionist study](return-visit-study.md)

Operators who want scheduled SSH copies, backup alerts or weekly restore drills can install the scripts and schedules from the v2.19.0 checkout on their recovery host. [Backup and restore guide](backup-and-restore.md)

To exercise the upgrade with both images available locally and dependencies installed, run the rehearsal from the v2.19.0 checkout.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.18.0 ghcr.io/ribato22/nexcal:2.19.0
```

## Upgrade from 2.17.0 to 2.18.0

Use the v2.18.0 checkout and image together. The receptionist study and restore drill run on the operator's computer using the scripts in that checkout. The application uses the same database schema as v2.17.0. Keep the clinic's existing Compose project, volume, environment file and time zone.

From the v2.18.0 checkout, rehearse recovery of the pre-upgrade backup with the [restore drill](backup-and-restore.md#uji-pulih-cadangan-dengan-satu-perintah). Use the clinic-wide receipt count and gross total at the time of backup. After starting the upgraded app, open **Laporan penerimaan** for a known paid booking and compare its booking ID, receipt IDs, sources and amounts with the saved records.

To run the simulated upgrade with both images available locally, install the project dependencies and Google Chrome, then run the following command. The example booking has a Rp175,000 Midtrans deposit and a Rp175,000 cashier payment, giving two receipts and a zero balance.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.17.0 ghcr.io/ribato22/nexcal:2.18.0
```

## Upgrade from 2.16.0 to 2.17.0

Keep the existing PostgreSQL volume, clinic time zone, Compose project and environment file. Startup applies `20261204110000_cash_closing_reviews`. The migration adds review history and fields that identify the transactions included at closing. It preserves the original count, expected cash, variance, owner, time and note.

After you [start the target release](#start-the-target-release), open **Riwayat tutup kas** in the owner's monthly report. Select a date marked **Perlu diperiksa**. For closings saved under v2.16.0, NexCal compares totals because the earlier version stored only the aggregate figures. Check the daily receipts and refunds against the clinic's records, enter a **Catatan pemeriksaan**, then select **Tandai sudah diperiksa**. After the first review, new entries for that date appear individually under **Transaksi susulan**. A closing created under v2.17.0 supports this detail from the moment it is saved.

To rehearse this upgrade in a temporary clinic, install the project dependencies and make both images available locally.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.16.0 ghcr.io/ribato22/nexcal:2.17.0
```

## Upgrade from 2.15.0 to 2.16.0

Keep the existing PostgreSQL volume, clinic time zone, Compose project and environment file. Startup adds `20261204100000_daily_cash_closings`. Existing bookings, receipts and refund methods carry over. Previous on-screen comparisons had no stored physical count.

After you [start the target release](#start-the-target-release), open the full daily report as the owner. Under **Cocokkan kas fisik**, enter the opening balance and physical count, then select **Simpan tutup kas**. Reopen the original record from **Riwayat tutup kas** in the monthly report. Later transactions for the same day trigger **Perlu diperiksa** on the daily record.

With the two images available locally and the project dependencies installed, rehearse the upgrade in a temporary clinic.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.15.0 ghcr.io/ribato22/nexcal:2.16.0
```

## Upgrade from 2.14.0 to 2.15.0

Keep the current PostgreSQL volume and clinic time zone. The migration adds a nullable payout method to refunds. Earlier refunds appear under **Metode belum tercatat** with their original identifiers, dates and amounts.

After you [start the target release](#start-the-target-release), compare an existing paid booking and its two receipts with your pre-upgrade records. In the daily report, check the original gross, all refunds and the remaining receipts before fees. For an unfiltered clinic day, owners can download **Unduh CSV kas harian**. If the method of an older receipt or refund is missing, the report lists that amount for review.

With both Docker images available locally, run the rehearsal from the target checkout with Node.js 22, Chrome, Docker Compose and the project dependencies installed.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.14.0 ghcr.io/ribato22/nexcal:2.15.0
```

## Upgrade from 2.13.2 to 2.14.0

Keep the current Compose project, PostgreSQL volume and environment file. The database schema is the same in both versions. After you [start the target release](#start-the-target-release), sign in as the clinic owner. If there are upcoming reservations with missing Midtrans checkout links, the dashboard shows **Tautan pembayaran belum tersedia** and a count. The same filter is available under **Reservasi**.

Open an affected reservation, choose **Buat ulang tautan pembayaran**, then **Salin tautan pembayaran**. The booking leaves the filtered list once its link is ready. Creating the link leaves the receipt total unchanged. If the original hold expired and the slot has since been taken, NexCal keeps the replacement appointment.

To rehearse the upgrade in a temporary clinic with Docker Compose, Node.js 22 and Chrome, install the project dependencies, make both release images available locally and run the following command.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.13.2 ghcr.io/ribato22/nexcal:2.14.0
```

## Upgrade from 2.13.1 to 2.13.2

Keep the current PostgreSQL volume and follow the steps to [start the target release](#start-the-target-release). Versions 2.13.0 through 2.13.2 share a database schema. If a reservation lost its checkout link in v2.13.0, open that reservation as the owner and choose **Buat ulang tautan pembayaran** under **Pembayaran**. Copy the link to the patient. An expired hold can be reopened only if the original appointment is still available.

To rehearse the upgrade with Docker Compose, Node.js 22 and Chrome, install the project dependencies and run the following command.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.13.1 ghcr.io/ribato22/nexcal:2.13.2
```

## Upgrade from 2.13.0 to 2.13.1

Keep the current PostgreSQL volume, Compose project, time zone and environment file. Both versions use the same database schema. Follow the steps below to [start v2.13.1](#start-the-target-release), then compare a paid booking and its receipts with the pre-upgrade records. The checkout fix applies when a patient submits a new reservation. Existing reservations keep their original payment state.

To run the rehearsal against the release images, install the project dependencies and use Docker Compose, Node.js 22 and Chrome.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.13.0 ghcr.io/ribato22/nexcal:2.13.1
```

## Upgrade from 2.12.0 to 2.13.0

v2.13.0 uses the v2.12.0 database schema. Keep the current Compose project, PostgreSQL volume, environment file and clinic time zone. Before stopping the app, choose a paid booking and save its ID, receipt IDs, payment dates and daily receipt CSVs.

After starting the v2.13.0 image, open the same booking in **Laporan penerimaan** and compare its two receipts and remaining balance with the saved records. An owner can now use **Cek status Midtrans** in the reservation details for a missing receipt. At the reception desk, the **Pengingat perlu diperiksa** filter shows failed reminders and flags uncertain deliveries for a check in MultiWA.

To rehearse the upgrade in a temporary clinic, load the verified v2.12.0 and v2.13.0 images and pull `postgres:16-alpine`. In the v2.13.0 checkout, install dependencies with `npm ci` and run the following with Docker Compose, Node.js 22 and Chrome.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.12.0 ghcr.io/ribato22/nexcal:2.13.0
```

The rehearsal uses a simulated Rp175,000 Midtrans deposit and a Rp175,000 cashier bank transfer. After the image change, repeated local callbacks and an app restart, the booking should show **Lunas**, Rp350,000 received and Rp0 due. Both receipt IDs, dates and amounts should match the pre-upgrade records.

## Upgrade from 2.11.0 to 2.12.0

Before the maintenance window, pick a paid booking in v2.11.0. Download its receipt CSV for each date money was received. Keep the booking ID, both receipt IDs, amounts, sources, timestamps and cashier method alongside the verified backup. Retain the existing Compose project, PostgreSQL volume, clinic time zone and `AUTH_SECRET`.

Startup applies `20261203170000_account_session_version`. Each existing account starts at session version zero, so its current login stays valid until its usual expiry. The host's owner recovery command changes the selected owner's password and increments that account's session version when the operator runs it. [Owner recovery guide](owner-recovery.md)

To rehearse on a separate host, load the verified v2.11.0 and v2.12.0 release images and pull `postgres:16-alpine`. From the v2.12.0 checkout, install dependencies with `npm ci`. Run the following with Docker Compose, Node.js 22 and Chrome.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.11.0 ghcr.io/ribato22/nexcal:2.12.0
```

The temporary v2.11.0 clinic records a simulated Rp175,000 Midtrans deposit and a Rp175,000 cashier bank transfer on the same booking. The rehearsal upgrades that database volume. After repeated callbacks and an app restart, the booking should still show **Lunas**, two original receipt IDs with their original dates, Rp350,000 gross and Rp0 due. For a clinic upgrade, compare the saved booking and its daily CSVs before reopening reservations.

## Upgrade from 2.10.0 to 2.11.0

Before the maintenance window, save the daily receipt CSV for a settled booking. Record its booking ID, both receipt IDs, dates, amounts and cashier method.

The upgrade keeps existing staff accounts active. It adds staff deactivation, a transfer history and a record of the practitioner and service on each receipt. The migration assigns earlier receipts to the booking's current practitioner and service. After the upgrade, staff can transfer an upcoming appointment from an inactive practitioner with patient agreement. An earlier payment stays attributed to the practitioner who held the booking at the time it was posted.

To rehearse, load the verified v2.10.0 and v2.11.0 images and pull `postgres:16-alpine`. In the v2.11.0 checkout, install dependencies with `npm ci` and run the following with Docker Compose, Node.js 22 and Chrome.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.10.0 ghcr.io/ribato22/nexcal:2.11.0
```

The rehearsal records a simulated Rp175,000 Midtrans deposit and a Rp175,000 cashier bank transfer. It upgrades the same database volume, deactivates the practitioner and checks both receipts again after a repeated callback and a restart. Compare the IDs, cashier method, dashboard and daily CSV with the records from before the upgrade.

## Upgrade from 2.9.0 to 2.10.0

Before stopping v2.9.0, choose a settled booking and download the daily receipt CSV for each payment date. Save the booking ID, receipt IDs, sources, amounts and timestamps. Also record which practitioners and staff can see that booking.

Startup applies `20261202120100_cashier_method` and `20261203090000_receptionist_role`. Earlier cashier receipts display **Metode belum tercatat**. They still count toward gross receipts and contribute zero to **Tunai masuk laci**. Existing staff keep their roles. The owner can grant **Resepsionis** after the upgrade. Existing appointments start with zero changes by the front desk and keep their patient rescheduling history.

To rehearse with synthetic data, load the verified v2.9.0 and v2.10.0 release images and pull `postgres:16-alpine`. In the v2.10.0 checkout, install dependencies with `npm ci`. Run the following on a machine with Docker Compose, Node.js 22 and Chrome.

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.9.0 ghcr.io/ribato22/nexcal:2.10.0
```

The rehearsal creates a temporary v2.9.0 clinic, records a simulated Rp175,000 Midtrans deposit and Rp175,000 cashier settlement on the same booking, and upgrades that volume to v2.10.0. The two original receipt IDs and dates, the Rp350,000 gross amount, and the historical cashier method are the checks that matter for this upgrade.

## Earlier upgrade from 2.8.0 to 2.9.0

Reuse the existing database volume, Compose project, time zone and environment file. Before taking the final backup, record the ID of a settled booking and download its daily receipt CSV for each payment date. Keep the receipt IDs, amounts, sources and dates for comparison. If `NEXCAL_IMAGE` pins the old image, update that pin to the new tag or digest.

Startup applies `20261202100000_booking_reminders` and `20261202100000_payment_refunds`. Reminders start disabled. Existing patients have no reminder consent from earlier releases. Staff can record refunds against existing receipts once funds have been returned.

To rehearse the release on a separate machine, load the verified 2.8.0 and 2.9.0 images and pull `postgres:16-alpine`. From the 2.9.0 checkout, install the project dependencies with `npm ci`. With Docker Compose, Node 22 and Chrome available, run:

```sh
node tests/release-upgrade.mjs ghcr.io/ribato22/nexcal:2.8.0 ghcr.io/ribato22/nexcal:2.9.0
```

The script creates a temporary clinic on loopback. On 2.8.0 it records an unpaid Rp350,000 booking, processes a simulated Midtrans deposit and settles the balance through the cashier screen. It upgrades the app on the same PostgreSQL volume and compares the booking, both receipt IDs and the exported report before and after callback retries and an app restart. The temporary clinic is removed when the test finishes.

## Database startup and shutdown

Run Compose from the checkout with the new production configuration. Changing only the application image will not update database timings. Before replacing an older database container, allow it to finish its shutdown with `nexcal stop -t 90 db` after stopping the app and verifying the final backup. Keep the same project, credentials and volume.

On slow storage the production file gives PostgreSQL up to 90 seconds to stop and an initial 90 seconds for startup before counting consecutive failed checks. The app still waits for a successful TCP readiness probe. If startup fails, keep the volume and run the read-only check from the project directory with the same Compose options used for startup.

```bash
sh scripts/check-startup.sh -f docker-compose.prod.yml -f docker-compose.image.yml
```

If you use `-p` or `--env-file`, pass those options as well. The check returns zero only when both services report healthy. For a server still starting, wait and check again. If a service remains unhealthy, check free space and inspect `nexcal logs --tail 80 db` or `nexcal logs --tail 80 app` locally. Avoid restarting PostgreSQL during recovery or sharing raw logs. After the database becomes ready, repeat the original startup command and verify the receipts below.

## Start the target release

These Bash commands install v2.43.1 in a clean Git checkout in the existing Compose project directory. Use the target tag for the upgrade you are performing. Preserve any original `-p` and `--env-file` options in the function below. If an older checkout contains a manually downloaded, untracked `scripts/backup.sh`, save it outside the checkout before switching tags. The release image targets Linux amd64 and the override uses Docker Compose 2.24.4 or later. The source build remains available for ARM64 and installations with local changes.

The v2.43.1 checkout defaults to `ghcr.io/ribato22/nexcal:2.43.1`. Before starting the new app, update any existing `NEXCAL_IMAGE` override in your shell or protected environment file. To pin the precise artifact, use `ghcr.io/ribato22/nexcal@sha256:<published-digest>` with the registry digest recorded by the tag CI job.

```bash
git fetch origin tag v2.43.1
git switch --detach v2.43.1
nexcal() { docker compose -f docker-compose.prod.yml -f docker-compose.image.yml "$@"; }
nexcal pull app  # Skip if you already loaded the verified release archive.
nexcal up -d --no-build --pull never --wait
nexcal ps
nexcal logs --tail 50 app
```

For a source installation, use `docker compose -f docker-compose.prod.yml up -d --build --wait` in the tagged checkout. The bundled database runs PostgreSQL 16. The migration role needs the `btree_gist` extension. Review conflicting active appointments if the migration reports an overlap for a practitioner.

Sign in and check the owner’s report, a staff member’s booking visibility, an existing appointment time and the public availability page. Review **Reservasi → Perlu rekonsiliasi** with the cashier. Pre-ledger paid bookings have no reliable payment date, so the migration leaves them for review. Existing connected Google calendars remain linked. Existing Google events created by an earlier release lack a stored event ID and need manual adjustment when their booking moves or is cancelled.

Open the saved booking in **Laporan penerimaan** and repeat the CSV download for the same dates. For a Rp350,000 booking with a Rp175,000 Midtrans deposit and a Rp175,000 cashier payment, the booking should still be paid, with the same booking ID, the same two receipt IDs and dates, and Rp350,000 gross. If the payments fell on different dates, compare each daily total separately and the booking balance across both dates.

After staff verify the records, reopen the proxy and inspect any Midtrans notifications received during maintenance.

## Roll back

For v2.36.0, retain the database, new columns and updated verification scripts if returning to v2.35.1. Check the saved decisions before rolling back. The older application cannot display these notes.

For v2.35.1, keep the newer backup and transfer scripts when returning to the v2.35.0 application. Monitor the recovery host directly while the older dashboard cannot read the new report format. Keep the database and proof files.

For v2.35.0, retain the database and recovery history table. Record open payment reviews and pending recovery checks before starting v2.34.0. That version can discard checks past the 24-hour limit. Use **Cek status Midtrans** for affected orders and compare the receipts against the merchant dashboard.

For v2.34.0, return to the v2.33.0 image with the same database and omit the optional `docker-compose.recovery-health.yml` override. Continue monitoring the latest copy and weekly drill directly on the recovery host.

For v2.33.0, return to the v2.32.1 image with the same database. Open **Notifikasi** to check unresolved cases for other dates because the older handoff shows WhatsApp cases only for today's visits.

For v2.32.1, keep the updated recovery and backup scripts when returning to the v2.32.0 app image. They work with its schema and can verify the newer archives. No migration needs to be reversed.

For v2.32.0, pause writes, take a fresh backup and record outstanding expired deposit checks. Rehearse v2.31.0 on an isolated copy. Keep the new decision table and migration record. The older app hides expired requests, so follow up with the owner separately until the upgrade is restored.

For v2.31.0, pause writes, record pending owner requests and take a fresh backup. Rehearse v2.30.0 with a separate copy before switching back. Keep `deposit_review_requests` and its migration record. The older app cannot display the requests, so coordinate outstanding checks with the owner.

For v2.30.0, stop writes and take a new backup. Test v2.29.0 with the same configuration on an isolated copy before switching. No migration needs to be reversed. Open **Reservasi**, **Notifikasi** and **Daftar tunggu** separately to continue reception work.

For v2.29.0, pause notification reviews, retries and manual patient contact, stop writes and take a new backup. Record active assignments. Keep `whatsapp_handling_events`, its enum and migration history. Test v2.28.1 on an isolated copy before switching. It cannot show or enforce assignments. Coordinate outstanding contacts with the team before resuming.

For v2.28.1, stop writes and back up the database. To return to the v2.28.0 application, keep the longer database timeouts and set `NEXCAL_IMAGE=ghcr.io/ribato22/nexcal:2.28.0` in the deployment configuration. Verify the previous image on an isolated copy first. No migration needs to be reversed.

For v2.28.0, stop writes and take a fresh backup before returning to v2.27.1. Preserve `whatsapp_follow_ups`, its triggers and the migration history. Test the saved image on an isolated copy before switching. The earlier app cannot show decisions and may flag messages already reviewed. Pause manual retries and consult the recorded outcomes before contacting patients.

For v2.27.1, stop writes and take a fresh backup before returning to v2.27.0. Keep both new tables and the migration history. The older app cannot detect a restored copy or hold old messages. Keep outbound delivery paused and test the prior image against an isolated copy before switching back. Reconcile MultiWA history, reminder times and patient consent before resuming.

For v2.27.0, stop writes, take a fresh backup and restart the v2.26.0 image against the same volume. Reload reception tabs. Previously saved or printed schedules remain with their recipients. Verify any subsequent changes from the booking detail.

For v2.26.0, stop writes, take a fresh backup and restart the v2.25.1 image against the same volume. Reload reception tabs. The previous scheduling form cannot collect separate reminder consent for new weekly visits. Check already scheduled reminders before resuming delivery.

For v2.25.1, stop writes, take a fresh backup and restart the v2.25.0 image against the same volume. Keep the updated recovery tools so the host can still read new backups.

For v2.25.0, stop writes and take a fresh backup. Retain `series_changes` and the migration record. Test the saved v2.24.0 image against a restored copy before switching the clinic. The old app shows the resulting appointments but cannot display the new history. Pause edits to those visits until you return to v2.25.0 and verify the dates, receipts and history. Restoring a pre-upgrade database discards later transactions.

For v2.24.0, take a fresh backup during maintenance and restart the saved v2.23.1 image with the same volume. Reload all desk tabs and use **Perbarui** to check other staff members’ changes manually.

For v2.23.1, take a fresh backup during maintenance and restart the saved v2.23.0 image with the same volume. The v2.23.1 restore script can stay on the recovery host and continue checking v2.23.0 backups.

For v2.23.0, stop desk activity and take a fresh backup. If you switch to v2.22.1, preserve the extra table, column and migration history. Pause waiting list calls and changes throughout the rollback. The older image can remove an entry without recording how its contact ended, which causes the v2.23.1 recovery drill to reject the backup. Return to v2.23.0 or later and review the queue and active assignments before resuming.

For v2.22.1, take a fresh backup during maintenance and use the saved v2.22.0 image with the same volume. Verify changed weekly visits in their individual booking details because the older series preview shows only the original dates.

For v2.22.0, put the site into maintenance mode, stop the app, and take a fresh database backup. Rehearse the saved v2.21.0 image against an isolated copy of the current database before switching back. Keep the new table, booking columns and migration history intact. Verify recent bookings, receipt IDs, refunds and review notes. The older app can show the individual appointments but has no waiting list, weekly scheduling or system health page. Plan how staff will handle outstanding requests during the rollback. Restoring a pre-upgrade backup would discard later bookings and payments.

If only the optional local backup status is affected, check the host report and the read-only mount before considering a rollback. To disable the report in the app, omit `-f docker-compose.health.yml` and recreate the app using the same project and image. Keep scheduled backups and recovery checks running.

For v2.21.0, first stop the app in maintenance mode and preserve a fresh backup and the current ledger. If the problem is limited to automatic checks, disable them as described above. Version 2.20.1 cannot read the new `EXPIRED_DEPOSIT` review reason. Check for affected rows with `SELECT count(*) FROM bookings WHERE midtrans_review_reason::text = 'EXPIRED_DEPOSIT';`. If any exist, keep the clinic in maintenance mode and fix forward. Never clear review reasons to force a downgrade.

If no such rows exist, rehearse the saved v2.20.1 image on an isolated copy of the current volume before switching images. Preserve the new tables, columns and migration history. Verify accounts, appointments, both receipts of a paid booking, refunds and reports. Older versions hide the expired payment closure notes and stop automatic checks. Keep the notification URL active and reconcile outstanding orders manually. Restoring a pre-upgrade backup would lose newer transactions.

To roll back from v2.20.1, stop the app and start the saved v2.20.0 image with the same Compose project and PostgreSQL volume. Check receipt IDs, refund entries and review notes. On v2.20.0, have one staff member at a time record refunds for a booking and refresh the report before each entry.

For an application rollback after the v2.20.0 migration has completed, keep the clinic in maintenance mode, stop the app and back up the current database. Start the saved v2.19.1 image with the original Compose project, settings and current PostgreSQL volume. Leave the new enum, column, table and migration history in place. Restoring the pre-upgrade backup would discard later bookings and payments.

Version 2.19.1 cannot display overpayment notes or close overpayment reviews. Before reopening, compare the latest payment statuses, receipt IDs, gross amounts and refunds per booking with the records saved at rollback. Keep track of Midtrans events during the rollback. After redeploying v2.20.0, check the saved notes and use **Cek status Midtrans** for any new unclassified reviews before closing them.

To roll back from v2.19.1, start the v2.19.0 image on the same PostgreSQL volume using the saved Compose project, configuration and time zone. Verify the booking ID, its receipts and the owner report. On v2.19.0, reopen booking details before making changes when another person may have moved the visit.

To roll back from v2.19.0, restart the v2.18.0 app image on the same PostgreSQL volume using the original Compose project and environment. Compare the booking status, receipt IDs and report total with the records from before the rollback. Recovery-host jobs use their separately installed scripts and schedules.

To roll back from v2.18.0, stop the app and start the v2.17.0 image with the original Compose project, configuration and current PostgreSQL volume. Check the paid booking and its receipt IDs and amounts before reopening the clinic.

To roll back from v2.17.0, stop the app and start the v2.16.0 image against the same PostgreSQL volume. Keep the review table and the new columns on the closing table. Version 2.16.0 compares transactions against the original closing and can flag dates already reviewed in v2.17.0. Saved review notes become visible again when you redeploy v2.17.0. Closings created during the rollback support a totals comparison on first review. Verify the original drawer count, receipt IDs and refund totals before reopening.

To roll back from v2.16.0, start the v2.15.0 image on the same volume and leave the closing table in place. The saved counts become visible again when v2.16.0 is redeployed. Verify paid bookings and refunds before reopening the clinic.

To roll back from v2.15.0, switch back to the v2.14.0 image while keeping the same PostgreSQL volume. Leave the new nullable column in place so it retains payout methods entered with v2.15.0. Refunds recorded while v2.14.0 is running have an unknown payout method when viewed after a later upgrade. Verify the latest gross receipts and refund totals before reopening the clinic.

To roll back from v2.14.0 to v2.13.2, switch the application image back while keeping the current PostgreSQL volume. Verify the latest booking and receipt totals before reopening the clinic. In v2.13.2, owners can recover a link from reservation details by locating the patient manually.

To roll back from v2.13.2 to v2.13.1, use the previous app image with the current PostgreSQL volume. Check the receipts and outstanding balance before reopening. Owners need v2.13.2 to recover a missing checkout link.

To roll back from v2.13.1 to v2.13.0, switch the application image back while keeping the current PostgreSQL volume. Verify receipt IDs and balances before reopening the clinic. Rolling back also restores the checkout issue in the v2.13.0 patient form.

For a rollback from v2.13.0 to v2.12.0, keep the clinic in maintenance mode and stop the v2.13.0 app. Start the saved v2.12.0 image with the original Compose project, environment and current PostgreSQL volume. These releases use the same schema, so the earlier app can read receipts posted while v2.13.0 was running. Compare the latest appointments, receipt IDs and balances in v2.12.0 before reopening the clinic.

If the new app has never opened the database, return to the saved configuration, source revision or image and start it against the existing database. When rolling back from 2.8.0 to 2.7.0 on a database already migrated by 2.7.0, both versions use the same schema. Stop the app and restart its previous image on the same database to retain new receipts. For a rollback from 2.12.0 to 2.11.0, 2.11.0 to 2.10.0, 2.10.0 to 2.9.0, or 2.9.0 to 2.8.0 after startup, use the pre-upgrade backup and the restore procedure below. A failed health check can occur after migrations have run.

1. Keep the public URL in maintenance mode and stop the new app. Preserve its database volume and take a snapshot so records accepted since the upgrade can be reconciled.
2. Use the previous revision’s Compose files, original settings and saved image. Restore the final pre-upgrade archive to a **fresh PostgreSQL 16 volume** under a different Compose project name. Applying the older app image alone leaves the migrated schema in place. [Restore procedure](backup-and-restore.md#restore-into-a-fresh-volume)
3. Boot the previous app against the restored database on a private port. Compare booking counts, appointment times and financial records at the snapshot boundary. Reconcile later appointments, Midtrans transactions and cashier receipts before routing patients back. Retain the migrated volume until the clinic signs off.

If an owner password was recovered after the v2.11.0 backup, restoring that backup restores the previous password hash. Before reopening the v2.11.0 installation, verify the owner can sign in with a clinic-controlled password and rotate `AUTH_SECRET` to invalidate earlier cookies across the installation.
