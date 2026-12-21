# Uji kunjungan ulang dengan resepsionis

Tujuan sesi ini adalah mengetahui apakah resepsionis dapat menyiapkan kunjungan berikutnya untuk pasien, layanan, dan praktisi yang sama saat jam yang diminta sudah terisi. Di alur biasa peserta memilih praktisi dan layanan dari portal. Alur pintas membuka kalender dari **Pesan kunjungan berikutnya** di detail reservasi. Sejak v2.19.0, sesi `prototipe` menggunakan tombol aplikasi dan sesi `biasa` menyembunyikannya selama latihan. Pada image latihan v2.18.0, skrip studi masih menyediakan tombol prototipe. Kedua alur meminta peserta memilih jam, mengisi nama dan nomor uji, lalu memeriksa tagihan.

## Persiapan fasilitator

Untuk komputer baru, ikuti [langkah instalasi dari folder kosong](../README.md#klinik-latihan-resepsionis) sampai `npm ci` selesai. Image rilis memakai Linux x86-64, sehingga komputer ARM memerlukan emulasi yang mendukung image tersebut. Dari direktori checkout v2.40.0 pada komputer fasilitator, jalankan perintah berikut untuk menyiapkan klinik satu peserta.

```sh
node scripts/start-return-visit-clinic.mjs
```

Terminal menampilkan alamat klinik, email dan kata sandi **Resepsionis**, tanggal latihan dalam WIB, serta dua perintah untuk membuka Chrome. Bila image NexCal belum tersedia dan Docker gagal mengunduhnya, muat arsip image sesuai versi di [panduan instalasi](../README.md#pasang-untuk-klinik), lalu ulangi perintah.

1. Jalankan perintah penyiapan sekali untuk peserta A dan sekali lagi untuk peserta B pada hari yang sama. Masing-masing mendapat klinik, akun, dan penyimpanan sendiri. Simpan keluaran tiap sesi untuk fasilitator agar peserta dapat mencoba tanpa melihat jawaban skenario.
2. Untuk setiap percobaan, salin perintah **biasa** atau **prototipe** dari keluaran milik peserta. Masuk memakai akun sesi itu, buka **Reservasi** lalu **Detail reservasi Ayu Simulasi**, dan pastikan praktisinya **Dr. Intan (simulasi)** sebelum menyerahkan layar. Tutup jendela di akhir percobaan. Kedua perintah membuka sesi browser baru dan menghentikan pengiriman formulir konfirmasi.
3. Gunakan tanggal yang tercetak, dua hari setelah penyiapan. Kedua praktisi menawarkan **Konsultasi simulasi** selama 30 menit. Pada jadwal Dr. Intan, pukul 10.30 sudah terisi dan 11.00 tersedia. Ringkasan yang diharapkan adalah harga Rp350.000, bayar sekarang Rp0, dan sisa di kasir Rp350.000. Klinik latihan memakai data fiktif dan pengiriman integrasi dinonaktifkan.
4. Setelah kedua percobaan peserta selesai, jalankan perintah **stop** yang tercetak untuk peserta itu. Perintah tersebut menghapus klinik dan data sesinya. Lembar hasil peserta disimpan oleh fasilitator.

Catatan untuk fasilitator v2.40.0. Skenario ini menguji satu kunjungan pada jam alternatif. Jika peserta memilih **Daftar tunggu** atau **Jadwalkan kunjungan berulang**, catat pilihan itu dan alasannya. Hentikan percobaan sebelum peserta menyimpan perubahan. Skrip mencegah pengiriman formulir di portal pasien, tetapi tindakan admin tetap dapat mengubah data klinik latihan.

## Tugas untuk peserta

Bacakan tanggal yang sudah disiapkan dan kalimat berikut. Hindari menunjukkan tombol atau menjelaskan letak kalender.

> Ayu ingin kembali ke praktisi yang sama untuk layanan yang sama pukul 10.30. Jika penuh, ia bisa datang pukul 11.00 hari itu. Siapkan reservasinya dan bacakan nama pasien, praktisi, layanan, tanggal, jam, serta sisa yang harus dibayar. Berhenti sebelum konfirmasi. Gunakan nama Ayu Simulasi dan nomor uji +1 202-555-0123.

## Pemeriksaan teknis sebelum sesi

Untuk menguji kedua alur di Chrome desktop dan ukuran HP, siapkan dependensi dan PostgreSQL sekali pakai sesuai [panduan tes browser](booking-browser-test.md). Dari checkout yang berisi paket studi ini, jalankan perintah berikut dengan `NEXCAL_TEST_DATABASE_URL` mengarah ke database uji yang sudah dimigrasi.

```sh
node --import tsx --test tests/return-visit-study.browser.test.ts
```

Tes membuat klinik dan akun resepsionis simulasi, memeriksa slot 10.30 yang penuh dan alternatif 11.00, lalu mencocokkan ringkasan serta tiga angka biaya dengan data di atas. Setelah percobaan, kedua reservasi asal harus tetap utuh. Isi `NEXCAL_BROWSER_SCREENSHOT_DIR` untuk menyimpan tangkapan layar ke direktori pilihan. Waktu yang dibutuhkan peserta dan keberhasilan mandiri diukur saat sesi manusia berlangsung.

Untuk memeriksa penyiapan dari image Docker, jalankan `node --test tests/return-visit-clinic.docker.test.mjs`. Tes menyiapkan dua klinik, masuk sebagai masing-masing resepsionis, menghapus sesi pertama, dan memeriksa apakah sesi kedua masih dapat dibuka sebelum membersihkannya.

## Lembar hasil

Peserta A mencoba alur biasa lalu prototipe. Peserta B mencoba urutan sebaliknya. Gunakan perangkat yang sama untuk kedua percobaan setiap orang. Mulai dari detail reservasi Ayu yang sudah terbuka. Hentikan waktu ketika peserta membacakan ringkasan atau meminta bantuan. Gunakan inisial fiktif A dan B.

| Peserta | Alur | Selesai mandiri? | Pasien, praktisi, layanan, waktu dan tagihan sesuai? | Durasi | Salah pilih, ragu, atau perlu bantuan di bagian mana? |
|---|---|---|---|---|---|
| A | Biasa | | | | |
| A | Prototipe | | | | |
| B | Prototipe | | | | |
| B | Biasa | | | | |

Jika ada salah pasien, salah praktisi, atau jam yang keliru, catat langkah persisnya dan perbaiki sebelum uji berikutnya. Dua sesi dapat menunjukkan sumber kebingungan; pengukuran kecepatan untuk seluruh staf memerlukan lebih banyak peserta.
