# WhatsApp reminder pilot

In NexCal 2.9.0, an owner can offer appointment reminders under **Pengaturan → WhatsApp (MultiWA)**. Enter the practice's gateway URL, API key and session ID, then enable **Pengingat WhatsApp 24 jam sebelum janji**. The setting is off by default. Turning it off cancels outstanding reminders.

Patients can opt in when booking an eligible time or withdraw through their private booking link. Staff can open the patient name under **Reservasi** to see the appointment time, balance and reminder status. **Terkirim** records the gateway's acknowledgement.

## Weekly visits

In **Jadwalkan kunjungan berulang**, review the selected dates, fees and the last four digits of the patient's number. Ask separately whether the patient wants WhatsApp reminders 24 hours before those visits. Leave the optional box unchecked unless the patient agrees. Consent for an earlier booking never carries over. Changing the selected dates or checking the schedule again clears both checkboxes.

Only newly selected, available visits at least 24 hours away qualify. A visit closer than that can still be saved. The dialog lists dates excluded by the deadline. If the clinic turns off reminders or the deadline passes before saving, review the dates again before confirming. Each reminder follows its own visit when rescheduled. Cancellation or withdrawal via that visit's private link stops its pending reminder without changing other visits.

The optional checkbox controls only the 24-hour reminder. The clinic's usual confirmation and schedule-change notifications keep their existing settings.

## Meninjau notifikasi WhatsApp

Pemilik dan resepsionis dapat membuka **Notifikasi → Perlu ditinjau**. Pilih **Reservasi** untuk pesan konfirmasi, perubahan, dan pembatalan, atau **Pengingat** untuk pengingat kunjungan. Satu janji bisa memiliki dua masalah terpisah. Daftar ini mencakup kasus yang memerlukan keputusan petugas. Pesan sukses biasa tetap dapat dilihat pada detail reservasi.

1. Cocokkan nama pasien, praktisi, dan jam kunjungan dengan reservasi. Untuk pesan yang ditahan setelah [pemulihan](backup-and-restore.md#restore-into-a-fresh-volume), periksa perubahan sesudah waktu pencadangan, termasuk pencabutan persetujuan.
2. Pilih **Saya tangani** dan tunggu sampai nama penanggung jawab berubah menjadi **Ditangani Anda**. Baru kemudian pilih **Tinjau**. Jika status pengiriman belum pasti, periksa riwayat MultiWA terlebih dahulu. Biarkan kasus terbuka jika bukti belum cukup.
3. Pilih **Sudah diterima MultiWA** bila ada bukti penerimaan oleh penyedia, **Ditangani di luar NexCal** bila petugas sudah menanganinya, atau **Tidak perlu dikirim** bila pesan tidak lagi sesuai. Penerimaan oleh penyedia tidak memastikan pasien sudah membaca pesan.
4. **Simpan hasil** mencatat keputusan, petugas, waktu pemeriksaan, dan jadwal saat ditinjau. Tindakan ini tidak mengirim WhatsApp, mengaktifkan kembali persetujuan, atau mengubah catatan teknis pengiriman. Periksa **Riwayat** saat pergantian petugas.

### Nomor tidak valid

Gunakan nomor seluler Indonesia berawalan 08, 628, atau +628. Untuk nomor internasional, sertakan + dan kode negara, misalnya +81 90-1234-5678. Spasi dan tanda hubung boleh dipakai. Format yang valid tidak membuktikan kepemilikan nomor.

Jika nomor diawali 8 tanpa 0 atau tanda +, formulir reservasi menampilkan dua pilihan. Cocokkan nomor lengkapnya dengan pasien. Memilih nomor memperbarui isian dan menghapus pilihan pengingat sebelumnya. Periksa kembali sebelum mengonfirmasi reservasi. Untuk daftar tunggu, masukkan nomor lengkap sejak awal.

Entri daftar tunggu versi lama bisa sudah tersimpan sebagai +628 meskipun awalan aslinya tidak jelas. NexCal tidak bisa membedakannya dari nomor Indonesia yang sah. Bila ragu, pastikan nomor melalui saluran yang disepakati sebelum menghubungi pasien atau membuat reservasi.

Jika pesan reservasi lama atau pengingat muncul dengan alasan **Nomor tidak valid**, NexCal menahannya tanpa menghubungi MultiWA. Pilih **Saya tangani** dan **Tinjau**. Konfirmasikan nomor melalui saluran yang sudah disepakati dengan pasien. Hindari meneruskan tautan pribadi ke nomor yang belum dikonfirmasi.

Jika kasus bertanda **Ditahan setelah pemulihan**, periksa juga riwayat pengiriman dan persetujuan terbaru. Untuk nomor ambigu, pilihan **Sudah diterima MultiWA** tetap tidak tersedia. Perubahan jadwal berikutnya juga menjalani pemeriksaan nomor.

Pilih **Ditangani di luar NexCal** setelah menindaklanjuti atau **Tidak perlu dikirim** jika pesannya sudah tidak relevan. Menutup kasus tidak mengubah nomor, memicu pengiriman, atau menandai pesan sebagai diterima MultiWA.

### Pergantian petugas

Setiap notifikasi dapat ditangani satu petugas selama 10 menit. Saat halaman terlihat, antrean diperbarui setiap 20 detik dan ketika tab kembali aktif. Jika dua petugas memilih kasus yang sama, hanya satu yang mendapat giliran. Periksa **Riwayat penanganan** dan konfirmasikan dengan rekan sebelum menghubungi pasien di luar NexCal.

- Saat berganti sif, pilih **Tinjau → Serahkan ke antrean**. Petugas berikutnya dapat memilih **Saya tangani**. Penyerahan tidak menutup kasus atau mengirim pesan.
- Jika waktunya habis atau akun petugas dinonaktifkan, pilih **Ambil alih**. Periksa kembali bukti pengiriman dan persetujuan pasien sebelum melanjutkan.
- Saat koneksi terputus, tunggu sampai antrean tersambung kembali. Jika penyimpanan belum pasti, lihat **Riwayat** sebelum mengulangi tindakan. Jika jadwal atau penanggung jawab berubah, buka ulang kasus terbaru.

Kegagalan pengiriman baru muncul sebagai kasus terpisah. Jika percobaan ulang atau perubahan jadwal menggantikan kasus yang belum ditutup, buka **Reservasi → Detail reservasi → Penanganan WhatsApp sebelumnya** untuk melihat aktivitas terdahulu. Saat memulihkan arsip lama, riwayat hanya mencakup keputusan yang sudah ada sebelum cadangan dibuat.

## Check delivery

At the start of a shift, open **Reservasi**, choose **Hari ini dan besok**, select **Pengingat perlu diperiksa**, and press **Filter**. The list shows failed reminders for visits on those two dates in the clinic's time zone. Each result shows the reason and the next step. When it says **Pengiriman belum terverifikasi**, check the gateway's history before contacting the patient. Opening the list or a booking only reads the reminder status.

The browser pilot creates one synthetic practice in a disposable PostgreSQL database. Its MultiWA endpoint listens on the loopback interface and acknowledges test requests locally. The test opens NexCal on an ephemeral port, books appointments as a patient and signs in as the practice owner. The phone numbers, payments and recipients are fixtures.

## Run the pilot

Install the project dependencies and generate the Prisma client. Set `NEXCAL_TEST_DATABASE_URL` to a disposable PostgreSQL database with the project migrations applied. Run the following with Google Chrome installed, or set `NEXCAL_BROWSER_EXECUTABLE` to a local Chromium executable.

```sh
node --import tsx --test tests/booking-reminder-browser.test.ts
node --import tsx --test tests/booking-series.integration.test.ts
node --import tsx --test tests/booking-series.browser.test.ts
node --import tsx --test tests/notification-center.integration.test.ts
node --import tsx --test tests/notification-center.browser.test.ts
```

Use `NEXCAL_BROWSER_SCREENSHOT_DIR` to save the reservation detail at 390 × 844 and 1440 × 960. The test starts its own Next.js development server. Run it separately from other browser tests that use the same checkout.

## What is checked

With Docker Compose, PostgreSQL 16 and a POSIX shell, run `node --import tsx --test tests/whatsapp-recovery.integration.test.ts` to simulate a delivery and a withdrawal after a backup. The test restores the snapshot, starts two workers, checks decisions made before the backup and processes a fresh reminder against a simulated gateway.

- The series tests cover a separate unchecked reminder choice, deadline changes during review, clinic and phone eligibility, scope changes and delivery at most once through a simulated gateway.
- Patients see the reminder choice only after the owner has enabled it in WhatsApp settings. At booking, the reminder starts unchecked. A confirmed booking with consent schedules one reminder 24 hours before the visit. A patient who leaves the box unchecked has no reminder.
- Rescheduling in the patient portal moves the reminder to the new time. Cancelling the booking or withdrawing consent cancels its pending reminder.
- The test advances the synthetic reminder deadline, runs the dispatcher twice and checks that the local gateway received one request with the updated visit time.
- In the staff detail, the new visit time appears next to the reminder status and the balance. A Rp350,000 visit with a synthetic Rp175,000 receipt has Rp175,000 outstanding. The sent status reflects the local gateway's acknowledgement.

This pilot measures application behavior. Measuring changes in manual follow-ups, attendance or WhatsApp delivery to an actual handset would require a separate field pilot.

For a future clinic trial, record the weekly count of manual reminder messages and confirmed appointments eligible for a 24-hour reminder. Compare manual reminders per 100 eligible appointments before and after opt-in becomes available, alongside the number of patients who opt in and the number of uncertain deliveries. Aggregate counts suffice.
