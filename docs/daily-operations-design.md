# Hari ini · Panduan resepsionis

Di **Ruang kerja → Hari ini**, pemilik dan resepsionis melihat jadwal sesuai waktu klinik. Nama pasien membuka detail reservasi yang dipilih. Filter praktisi menyaring jadwal dan kunjungan terdekat. **Tindak lanjut** tetap mencakup semua praktisi.

## Saat berganti sif

1. Buka **Serah terima** bersama petugas pengganti. Periksa jam, nama pasien dan praktisi. Ringkasan ini menampilkan pekerjaan terbuka untuk kunjungan hari ini. Klinik tidak perlu memasukkan jadwal sif.
2. Buka **Tinjau** untuk memeriksa kasus WhatsApp. [Simpan hasil atau lepas penanganan](reminder-pilot.md#pergantian-petugas) sebelum berpindah tugas. Gunakan **Riwayat notifikasi** untuk menelusuri keputusan yang sudah tersimpan. Periksa juga **Notifikasi** untuk tanggal lain.
3. Bila DP belum tercatat, buka detail dan minta pemilik memeriksa pembayaran. Membuka agenda tidak menghubungi Midtrans, mencatat uang atau mengirim permintaan kepada pemilik.
4. Untuk jam kosong, pilih **Lihat antrean** dan periksa kembali ketersediaan di **Daftar tunggu**. Pilih **Saya hubungi** sebelum menelepon pasien. Pastikan pasien menyetujui jadwal dan biaya sebelum membuat reservasi. Slot masih dapat diambil selama pasien mempertimbangkannya.

Halaman yang terlihat diperbarui setiap 20 detik, saat tab aktif kembali dan setelah koneksi pulih. Jika ada peringatan koneksi, tekan **Coba lagi** sebelum menindaklanjuti. Jika petugas lain sudah menyelesaikan tugas, periksa kondisi terbaru di halaman tujuan.

## Prototipe latihan tanpa server

Buka [prototipe Hari ini](daily-operations-prototype.html) lewat peramban dari salinan lokal repositori. Waktu simulasi tetap pada Selasa, 15 Desember 2026 pukul 08.45 WIB. **Ulangi simulasi** mengembalikan seluruh contoh ke keadaan awal. Menutup halaman atau memuat ulang juga menghapus perubahan.

Semua data rekaan. Prototipe berjalan tanpa server dan tidak menyimpan data, mengirim pesan, memeriksa Midtrans, atau memproses pembayaran. Masing-masing tab memiliki simulasi terpisah. Penandaan untuk pemilik dan daftar serah terima hanya contoh rancangan.

### Awal sif dalam simulasi

Pada desktop, baca kunjungan terdekat dan jadwal berikutnya di kiri, lalu tugas yang perlu ditangani di kanan. Pada HP, tiga tugas mengikuti kunjungan terdekat. Jadwal lain bisa dijangkau dari **Reservasi** di menu navigasi. Filter praktisi hanya menyaring jadwal setelah pukul 09.00. Tugas tetap mencakup seluruh klinik.

**Serah terima** merangkum tugas terbuka dan tindakan yang sudah dicatat pada sif ini. Petugas dapat membuka tiap tugas dari ringkasan itu. Bila masih menangani pengingat atau menghubungi pasien, lepaskan penanganannya agar rekan tahu siapa yang perlu menindaklanjuti.

### Latihan di prototipe

| Tujuan | Coba di prototipe | Hasil yang perlu diperhatikan |
| --- | --- | --- |
| Periksa kunjungan terdekat | Buka detail Ayu pukul 09.00. | DP dan pelunasan masing-masing Rp175.000. Sisa tagihan Rp0. |
| Lanjutkan tugas sif sebelumnya | Pilih **Sif sebelumnya** lalu **Tinjau** dan **Saya tangani**. Coba lepas penanganan. Ambil lagi dan simpan hasil sesuai riwayat simulasi. | Tugas kembali ke antrean setelah dilepas. Sesudah hasil disimpan, filter menjadi kosong dan **Notifikasi** menampilkan hasil. |
| Tindak lanjuti DP yang belum tercatat | Kembali ke **Semua**. Buka pemeriksaan DP Reza dan pilih **Tandai untuk pemilik**. | Tugas berubah menjadi **Menunggu pemilik**. Keterangan pasien belum membuktikan DP diterima. Resepsionis tidak dapat melunasi atau mencatat uang. |
| Tawarkan jam yang baru kosong | Buka pukul 10.00 lalu **Saya hubungi**. Bila pasien menolak, buka **Pilihan lain** dan catat penolakan. Tawarkan jam kepada pasien berikutnya. | Reservasi hanya dapat dibuat setelah pasien menyetujui jadwal dan biaya. Sisa antrean tidak mendapat tagihan. |
| Tanggapi benturan jadwal | Ulangi simulasi dan hubungi pasien pertama untuk pukul 10.00. Centang persetujuan, lalu pilih **Pilihan lain → Simulasikan jam diambil pasien lain**. | Jadwal kini memuat pasien pengganti. Dua orang yang menunggu tetap dalam antrean tanpa tagihan. |

Saat uji dengan dua resepsionis, minta masing-masing menjalankan tugas tanpa bantuan dan bergantian memakai desktop dan HP. Catat apakah mereka dapat menyebutkan siapa yang menangani pengingat, apakah DP Reza sudah terbukti, dan siapa yang memegang slot setelah benturan. Lakukan uji koordinasi antarakun di klinik latihan yang terhubung ke satu basis data.
