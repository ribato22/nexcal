# Uji kunjungan ulang dengan resepsionis

Tujuan sesi ini adalah mengetahui apakah resepsionis dapat menyiapkan kunjungan berikutnya untuk pasien, layanan, dan praktisi yang sama saat jam yang diminta sudah terisi. Di alur biasa peserta memilih praktisi dan layanan dari portal. Prototipe lokal menambahkan tombol **Pesan kunjungan berikutnya** pada detail Ayu dan memilih kembali praktisi serta layanannya. Kedua alur meminta peserta memilih jam, mengisi nama dan nomor uji, lalu memeriksa tagihan.

## Persiapan fasilitator

1. Gunakan klinik simulasi lokal dengan peran **Resepsionis** yang tersedia sejak NexCal v2.10.0. Sebagai pemilik, buat akun dengan peran tersebut di **Tim Staf**. Gunakan zona **Asia/Jakarta** dan kosongkan konfigurasi pembayaran serta pengiriman pesan pada instalasi studi.
2. Siapkan **Dr. Intan (simulasi)** dan **Dr. Budi (simulasi)**. Keduanya menawarkan **Konsultasi simulasi**, berdurasi 30 menit tanpa jeda, seharga Rp350.000. Di klinik simulasi ini bayar sekarang Rp0 dan sisa di kasir Rp350.000.
3. Siapkan kunjungan **Ayu Simulasi** yang sudah selesai dengan Dr. Intan. Pilih satu tanggal mendatang, buka jadwal Dr. Intan pukul 10.30–11.30, lalu isi slot 10.30–11.00 dengan pasien simulasi lain. Sisakan 11.00–11.30. Gunakan tanggal dan tarif yang sama pada setiap percobaan.

Di checkout dengan dependensi pengembangan NexCal dan Chrome terpasang, jalankan satu perintah untuk setiap percobaan. Ganti `PORT_STUDI` dengan port aplikasi klinik simulasi yang disiapkan pada langkah 1–3. Jika menggunakan Docker Compose, lihat port aplikasi dengan `docker compose port app 3000` memakai proyek dan berkas Compose untuk klinik studi tersebut. Masuk memakai akun **Resepsionis**, pastikan halaman **Reservasi** terbuka, lalu buka **Detail reservasi Ayu Simulasi** dan periksa bahwa praktisinya Dr. Intan sebelum menyerahkan layar kepada peserta. Tutup jendela pada akhir percobaan. Launcher memakai sesi browser baru, membatasi koneksi ke pilot lokal, dan mencegah pengiriman formulir akhir.

```sh
node scripts/research-return-visit.cjs biasa http://127.0.0.1:PORT_STUDI
node scripts/research-return-visit.cjs prototipe http://127.0.0.1:PORT_STUDI
```

## Tugas untuk peserta

Bacakan tanggal yang sudah disiapkan dan kalimat berikut. Hindari menunjukkan tombol atau menjelaskan letak kalender.

> Ayu ingin kembali ke praktisi yang sama untuk layanan yang sama pukul 10.30. Jika penuh, ia bisa datang pukul 11.00 hari itu. Siapkan reservasinya dan bacakan nama pasien, praktisi, layanan, tanggal, jam, serta sisa yang harus dibayar. Berhenti sebelum konfirmasi. Gunakan nama Ayu Simulasi dan nomor uji +1 202-555-0123.

## Pemeriksaan teknis sebelum sesi

Untuk menguji kedua alur di Chrome desktop dan ukuran HP, siapkan dependensi dan PostgreSQL sekali pakai sesuai [panduan tes browser](booking-browser-test.md). Dari checkout yang berisi paket studi ini, jalankan perintah berikut dengan `NEXCAL_TEST_DATABASE_URL` mengarah ke database uji yang sudah dimigrasi.

```sh
node --import tsx --test tests/return-visit-study.browser.test.ts
```

Tes membuat klinik dan akun resepsionis simulasi, memeriksa slot 10.30 yang penuh dan alternatif 11.00, lalu mencocokkan ringkasan serta tiga angka biaya dengan data di atas. Setelah percobaan, kedua reservasi asal harus tetap utuh. Isi `NEXCAL_BROWSER_SCREENSHOT_DIR` untuk menyimpan tangkapan layar ke direktori pilihan. Waktu yang dibutuhkan peserta dan keberhasilan mandiri diukur saat sesi manusia berlangsung.

## Lembar hasil

Peserta A mencoba alur biasa lalu prototipe. Peserta B mencoba urutan sebaliknya. Gunakan perangkat yang sama untuk kedua percobaan setiap orang. Mulai dari detail reservasi Ayu yang sudah terbuka. Hentikan waktu ketika peserta membacakan ringkasan atau meminta bantuan. Gunakan inisial fiktif A dan B.

| Peserta | Alur | Selesai mandiri? | Pasien, praktisi, layanan, waktu dan tagihan sesuai? | Durasi | Salah pilih, ragu, atau perlu bantuan di bagian mana? |
|---|---|---|---|---|---|
| A | Biasa | | | | |
| A | Prototipe | | | | |
| B | Prototipe | | | | |
| B | Biasa | | | | |

Jika ada salah pasien, salah praktisi, atau jam yang keliru, catat langkah persisnya dan perbaiki sebelum uji berikutnya. Dua sesi dapat menunjukkan sumber kebingungan; pengukuran kecepatan untuk seluruh staf memerlukan lebih banyak peserta.
