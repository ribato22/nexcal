# Hari ini · Prototipe untuk resepsionis

Buka [prototipe Hari ini](daily-operations-prototype.html) lewat peramban dari salinan lokal repositori. Waktu simulasi tetap pada Selasa, 15 Desember 2026 pukul 08.45 WIB. **Ulangi simulasi** mengembalikan seluruh contoh ke keadaan awal. Menutup halaman atau memuat ulang juga menghapus perubahan.

Semua data rekaan. Prototipe berjalan tanpa server dan tidak menyimpan data, mengirim pesan, memeriksa Midtrans, atau memproses pembayaran. Masing-masing tab memiliki simulasi terpisah. Penandaan untuk pemilik dan daftar serah terima hanya contoh rancangan.

## Awal sif

Pada desktop, baca kunjungan terdekat dan jadwal berikutnya di kiri, lalu tugas yang perlu ditangani di kanan. Pada HP, tiga tugas mengikuti kunjungan terdekat. Jadwal lain bisa dijangkau dari **Reservasi** di menu navigasi. Filter praktisi hanya menyaring jadwal setelah pukul 09.00. Tugas tetap mencakup seluruh klinik.

**Serah terima** merangkum tugas terbuka dan tindakan yang sudah dicatat pada sif ini. Petugas dapat membuka tiap tugas dari ringkasan itu. Bila masih menangani pengingat atau menghubungi pasien, lepaskan penanganannya agar rekan tahu siapa yang perlu menindaklanjuti.

## Latihan

| Tujuan | Coba di prototipe | Hasil yang perlu diperhatikan |
| --- | --- | --- |
| Periksa kunjungan terdekat | Buka detail Ayu pukul 09.00. | DP dan pelunasan masing-masing Rp175.000. Sisa tagihan Rp0. |
| Lanjutkan tugas sif sebelumnya | Pilih **Sif sebelumnya** lalu **Tinjau** dan **Saya tangani**. Coba lepas penanganan. Ambil lagi dan simpan hasil sesuai riwayat simulasi. | Tugas kembali ke antrean setelah dilepas. Sesudah hasil disimpan, filter menjadi kosong dan **Notifikasi** menampilkan hasil. |
| Tindak lanjuti DP yang belum tercatat | Kembali ke **Semua**. Buka pemeriksaan DP Reza dan pilih **Tandai untuk pemilik**. | Tugas berubah menjadi **Menunggu pemilik**. Keterangan pasien belum membuktikan DP diterima. Resepsionis tidak dapat melunasi atau mencatat uang. |
| Tawarkan jam yang baru kosong | Buka pukul 10.00 lalu **Saya hubungi**. Bila pasien menolak, buka **Pilihan lain** dan catat penolakan. Tawarkan jam kepada pasien berikutnya. | Reservasi hanya dapat dibuat setelah pasien menyetujui jadwal dan biaya. Sisa antrean tidak mendapat tagihan. |
| Tanggapi benturan jadwal | Ulangi simulasi dan hubungi pasien pertama untuk pukul 10.00. Centang persetujuan, lalu pilih **Pilihan lain → Simulasikan jam diambil pasien lain**. | Jadwal kini memuat pasien pengganti. Dua orang yang menunggu tetap dalam antrean tanpa tagihan. |

Saat uji dengan dua resepsionis, minta masing-masing menjalankan tugas tanpa bantuan dan bergantian memakai desktop dan HP. Catat apakah mereka dapat menyebutkan siapa yang menangani pengingat, apakah DP Reza sudah terbukti, dan siapa yang memegang slot setelah benturan. Lakukan uji koordinasi antarakun di klinik latihan yang terhubung ke satu basis data.
