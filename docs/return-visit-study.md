# Uji kunjungan ulang dengan resepsionis

Tujuan sesi ini adalah mengetahui apakah staf dapat menjadwalkan pasien untuk layanan dan praktisi yang sama saat jam yang diminta sudah terisi. Prototipe memilih kembali layanan dari detail reservasi. Resepsionis tetap memilih waktu, mengisi identitas simulasi, dan memeriksa ringkasan.

## Persiapan fasilitator

Gunakan pilot lokal dengan tampilan **Detail reservasi** dari NexCal 2.9.0, satu praktisi bernama **Dr. Intan (simulasi)**, dan satu layanan **Konsultasi simulasi**. Siapkan reservasi awal untuk **Ayu Simulasi**. Pada hari mendatang setelah kunjungan tersebut, isi slot 10.30–11.00 dengan reservasi simulasi lain dan sisakan slot 11.00–11.30. Pastikan tarif dan praktisinya sama pada kedua percobaan.

Di checkout dengan dependensi pengembangan NexCal dan Chrome terpasang, jalankan satu perintah untuk setiap sesi. Jika port pilot berbeda, ganti alamat loopback. Masuk memakai akun staf simulasi dan buka detail Ayu sebelum menyerahkan layar kepada peserta. Tutup jendela setelah setiap percobaan. Launcher memakai sesi browser baru, membatasi koneksi ke pilot lokal, dan mencegah pengiriman formulir akhir.

```sh
node scripts/research-return-visit.cjs biasa http://localhost:34723
node scripts/research-return-visit.cjs prototipe http://localhost:34723
```

## Tugas untuk peserta

Bacakan tanggal yang sudah disiapkan dan kalimat berikut. Hindari menunjukkan tombol atau menjelaskan letak kalender.

> Ayu ingin kembali ke praktisi yang sama untuk layanan yang sama pukul 10.30. Jika penuh, ia bisa datang pukul 11.00 hari itu. Siapkan reservasinya dan bacakan nama pasien, praktisi, layanan, tanggal, jam, serta sisa yang harus dibayar. Berhenti sebelum konfirmasi. Gunakan nama Ayu Simulasi dan nomor uji +1 202-555-0123.

## Lembar hasil

Peserta A mencoba alur biasa lalu prototipe. Peserta B mencoba urutan sebaliknya. Gunakan perangkat yang sama untuk kedua percobaan setiap orang. Mulai dari detail reservasi Ayu yang sudah terbuka. Hentikan waktu ketika peserta membacakan ringkasan atau meminta bantuan. Gunakan inisial fiktif A dan B.

| Peserta | Alur | Selesai mandiri? | Pasien, praktisi, layanan, waktu dan tagihan sesuai? | Durasi | Salah pilih, ragu, atau perlu bantuan di bagian mana? |
|---|---|---|---|---|---|
| A | Biasa | | | | |
| A | Prototipe | | | | |
| B | Prototipe | | | | |
| B | Biasa | | | | |

Jika ada salah pasien, salah praktisi, atau jam yang keliru, catat langkah persisnya dan perbaiki sebelum uji berikutnya. Dua sesi dapat menunjukkan sumber kebingungan; pengukuran kecepatan untuk seluruh staf memerlukan lebih banyak peserta.
