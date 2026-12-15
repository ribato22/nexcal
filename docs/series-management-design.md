# Mengelola kunjungan berulang

**Panduan pemilik dan resepsionis.** Buka **Reservasi**, pilih nama pasien pada kunjungan lanjutan yang belum dimulai dan sudah dikonfirmasi, lalu pilih **Kelola seri**. Semua nama dan angka dalam contoh ini adalah simulasi.

[Buka prototipe interaktif](series-management-prototype.html) dengan mengunduh berkas HTML dan membukanya di browser. Pilih **Ulangi** untuk memulai tugas baru. Prototipe berjalan luring dan tidak menyimpan data. Jam alternatif yang tersedia sudah ditentukan untuk latihan.

**Jadwalkan kunjungan berulang** membuat kunjungan mingguan dari reservasi awal. Untuk mengubah janji yang sudah dibuat, gunakan **Kelola seri**. Hanya pemilik atau resepsionis aktif di klinik yang sama yang dapat mengelola seri. Bacakan tanggal, jam, dan biaya kepada pasien sebelum menyimpan.

## Tiga pilihan

| Pilihan | Dampak yang harus terlihat sebelum menyimpan |
| --- | --- |
| **Hanya kunjungan ini** (pilihan awal) | Buka alur satu reservasi. Kunjungan lain tetap. |
| **Kunjungan ini dan berikutnya** | Tampilkan janji terjadwal yang belum dimulai dari waktu aktual kunjungan terpilih, dengan sumber seri yang sama. Pilih hari dan jam baru. Tampilkan tanggal aktual dan usulan untuk setiap baris. |
| **Batalkan sisa kunjungan** | Tampilkan tanggal mulai dan seluruh janji mendatang yang akan dibatalkan sejak tanggal itu. Sediakan alasan pembatalan. Minta konfirmasi terpisah dengan jumlah janji. |

Urutan mengikuti jadwal **terkini** dalam zona waktu klinik. Tanggal asal tetap terlihat bila hari kunjungan berubah. Reservasi awal, seri lain, janji sebelumnya, kunjungan yang sudah dimulai, selesai, tidak hadir atau dibatalkan tetap utuh. Minggu yang dilewati tetap kosong.

Untuk mengganti hari, geser tanggal pertama hingga enam hari ke depan atau ke belakang. NexCal menggeser setiap tanggal yang dipilih dengan selisih hari yang sama. Jika petugas lain mengubah jadwal atau pembayaran, pilih **Periksa lagi**, bacakan ulang perubahan, dan minta persetujuan baru. Setelah menyimpan, buka **Buka detail → Riwayat perubahan seri** untuk melihat waktu sebelumnya, perubahan, petugas, dan alasan pembatalan.

## Contoh pratinjau

Ayu Simulasi meminta jadwal Senin mulai 11 Januari 2027 dipindah dari 09.00 ke 11.00 WIB. Dr. Intan menangani konsultasi 30 menit. Reservasi awal 4 Januari sudah lunas dengan DP Midtrans Rp175.000 dan pelunasan kasir Rp175.000.

| Kunjungan | Sekarang | Usulan | Biaya per kunjungan | Keputusan |
| --- | --- | --- | ---: | --- |
| 11 Jan | 09.00 | 11.00 | Rp350.000 | Tersedia |
| 18 Jan | 09.00 | 11.00 | Rp350.000 | Penuh · Pilih jam lain atau Pertahankan 09.00 |
| 25 Jan | 09.00 | 11.00 | Rp350.000 | Tersedia |

Jika Ayu memilih tetap pukul 09.00 pada 18 Januari, bacakan **“11 dan 25 Januari pindah ke 11.00. Tanggal 18 tetap 09.00. Biaya tiap kunjungan Rp350.000.”** Baru setelah pasien setuju, centang persetujuan dan pilih **Simpan 2 perubahan**. Tidak ada tagihan gabungan atau kuitansi baru.

## Alur layar Buku Janji

| Langkah | Desktop | HP |
| --- | --- | --- |
| 1 · Pilih cakupan | Di detail kunjungan, buka **Kelola seri**. Tampilkan nama, praktisi, layanan dan pilihan dengan jumlah kunjungan. | Satu lembar penuh. Pertahankan tanggal mulai dan jumlah di bagian atas. |
| 2 · Periksa jadwal | Letakkan pilihan hari dan jam di atas tabel contoh. **Periksa jadwal** menampilkan hasil per tanggal. Untuk pembatalan langsung tinjau daftar tanggal. | Susun tiap tanggal vertikal dengan label **Sekarang**, **Usulan**, **Biaya** dan tindakan di bawah konflik. Tanpa gulir horizontal. |
| 3 · Tinjau bersama pasien | Pisahkan **Berubah**, **Tetap** dan **Perlu ditinjau**. Tampilkan persetujuan yang awalnya kosong dan tombol **Simpan 2 perubahan** atau **Batalkan 3 kunjungan** sesuai jumlah aktual. | Tampilkan ringkasan jumlah dan tombol di bagian bawah tanpa menutupi isian. **Kembali** mempertahankan pilihan. |
| 4 · Periksa hasil | Tampilkan daftar waktu akhir, siapa yang mengubah dan kapan. Sediakan **Buka detail** per kunjungan. | Bacakan ringkasan hasil melalui pembaca layar. Tampilkan jadwal akhir per tanggal dan tautan kembali ke reservasi. |

Gunakan lembar warna kertas, garis tipis, angka sejajar dan tombol utama hijau pinus. Bedakan tindakan pembatalan dengan teks eksplisit. Pindahkan fokus ke judul langkah atau konflik pertama. Seluruh kontrol harus bisa digunakan dengan papan ketik dan tanpa animasi.

## Saat ada perubahan lain

- Pratinjau tidak menahan slot. Periksa jam praktik, jeda layanan, kalender eksternal dan benturan antarusulan. Bila jadwal tidak dapat diverifikasi, tampilkan **Periksa lagi**. Jangan melepas jam lama.
- Pertahankan harga yang tercatat per kunjungan. Pisahkan janji yang sudah dibayar sebagian atau penuh, sedang ditinjau, atau berganti praktisi atau layanan untuk diperiksa satu per satu. Tampilkan jumlah dan alasan pengecualian. Jangan mengembalikan uang otomatis.
- Saat menyimpan, periksa ulang hak akses, anggota seri, revisi jadwal, status, harga, pembayaran dan ketersediaan. Jika salah satu berubah, termasuk perpindahan 09.00 → 11.00 → 09.00, batalkan seluruh penyimpanan. Tampilkan **“Jadwal berubah. Belum ada perubahan tersimpan.”** Sorot perbedaannya, pertahankan pilihan yang masih sesuai dan minta persetujuan ulang.
- Simpan perubahan terpilih sekaligus. Pertahankan identitas janji, tautan pasien, kuitansi, riwayat pengembalian dan jatah jadwal ulang pasien. Catat jadwal lama dan baru, petugas, waktu, alasan pembatalan serta persetujuan baru tanpa menimpa persetujuan awal. Perbarui kalender dan pengingat hanya untuk janji yang berubah.

## Berikan ringkasan kepada pasien

Di **Reservasi → Detail reservasi**, pemilik atau resepsionis dapat membuka **Ringkasan seri** dari reservasi awal atau kunjungan terkait, termasuk yang sudah dibatalkan. Jika kunjungan juga menjadi awal seri baru, pilih **Ringkasan seri asal** atau **Ringkasan seri lanjutan**.

Periksa nama pasien dan waktu klinik. Kunjungan awal muncul di atas, disusul tanggal lain menurut jadwal aktual. Setiap baris menunjukkan praktisi, layanan, status kunjungan dan status pembayaran. Kunjungan yang dipindahkan dapat menampilkan jam sebelumnya. Setiap kuitansi tetap berada pada reservasinya.

- **Cetak jadwal** membuka dialog cetak. Pilih simpan sebagai PDF untuk membuat salinan digital.
- **Salin ringkasan** menyalin teks yang sudah ditinjau. Jika perangkat menolak akses papan klip, pilih teks dan salin secara manual.
- **Bagikan** tersedia jika perangkat mendukung menu berbagi. Pastikan penerima benar sebelum mengirim.

Ketiga tombol memeriksa ulang data sebelum melanjutkan. Bila jadwal atau pembayaran berubah, baca ringkasan terbaru lalu ulangi tindakan. Salinan yang sudah dicetak atau dikirim tidak diperbarui otomatis. Nomor kontak, tautan pribadi, catatan internal dan alasan pembatalan tidak disertakan.

## Latihan dengan dua resepsionis

Berikan contoh Ayu kepada masing-masing peserta secara terpisah. Peserta A mulai dari pemindahan, peserta B dari pembatalan dua kunjungan terakhir. Tukar tugas. Sebelum menunjukkan hasil, minta peserta menyebutkan jam akhir tiap kunjungan, tanggal yang tetap dan dampaknya pada pembayaran. Simulasikan satu perubahan dari tab lain. Catat kesalahan cakupan, bagian yang membutuhkan bantuan dan alasan peserta memilih tindakan.

1. Jika kunjungan 11 Januari pernah dipindah ke 20 Januari, apakah **berikutnya** lebih mudah dipahami berdasarkan urutan saat ini atau urutan semula?
2. Bila satu jam penuh, apakah petugas lebih sering mempertahankan jam lama, mencari alternatif, atau menunda seluruh perubahan?
3. Informasi apa yang dibutuhkan sebelum membatalkan sisa seri bila salah satu kunjungan sudah menerima DP?

Patokan keberhasilan untuk tugas pembatalan adalah kedua peserta memilih 18 dan 25 Januari, mempertahankan 11 Januari dan mengenali bahwa dua kuitansi 4 Januari tetap utuh tanpa bantuan. Bila jawaban berbeda, gunakan catatannya untuk memperjelas pratinjau.

Dasar rancangan mengikuti [Buku Janji](../DESIGN.md), [pembuatan seri](../src/actions/booking-series.ts), [jatah jadwal ulang pasien](../src/actions/booking-manage.ts) dan [identitas kunjungan](../prisma/schema.prisma).
