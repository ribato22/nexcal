# Hari ini · Panduan resepsionis

Di **Ruang kerja → Hari ini**, pemilik dan resepsionis melihat jadwal sesuai waktu klinik. Nama pasien membuka detail reservasi yang dipilih. Filter praktisi menyaring jadwal dan kunjungan terdekat. **Tindak lanjut** tetap mencakup semua praktisi.

## Saat berganti sif

1. Buka **Serah terima** bersama petugas pengganti. Periksa tanggal, jam, nama pasien dan praktisi. Kasus WhatsApp yang belum selesai dikelompokkan berdasarkan tanggal kunjungan di zona waktu klinik, yaitu **Sebelumnya**, **Hari ini** dan **Mendatang**. Periksa juga permintaan cek DP yang masih terbuka untuk tanggal lain.
2. Periksa petugas dan sisa waktu penanganan. Pilih **Tinjau** untuk membuka kasus WhatsApp tersebut di **Notifikasi**. Jika rekan sudah menyelesaikannya, periksa **Riwayat notifikasi** sebelum menghubungi pasien. [Simpan hasil atau lepas penanganan](reminder-pilot.md#pergantian-petugas) sebelum berpindah tugas.
3. Jika pasien mengatakan sudah membayar DP Midtrans tetapi belum ada kuitansi, buka detail reservasi dan pilih **Tandai untuk pemilik**. Jika tertulis **Menunggu pemilik**, permintaan sudah tersimpan.
4. Untuk jam kosong, pilih **Lihat antrean** dan periksa kembali ketersediaan di **Daftar tunggu**. Pilih **Saya hubungi** sebelum menelepon pasien. Pastikan pasien menyetujui jadwal dan biaya sebelum membuat reservasi. Slot masih dapat diambil selama pasien mempertimbangkannya.

Misalnya, petugas pertama mengambil kasus pukul 23.59 untuk kunjungan pada hari yang sama. Pukul 00.01, kasus yang masih terbuka masuk ke **Sebelumnya**. Petugas pertama tetap menangani kasus hingga pukul 00.09 kecuali ia menyelesaikan atau menyerahkannya lebih awal. Bila waktunya habis, petugas pengganti dapat memilih **Ambil alih**. Pergantian tanggal tidak mengirim ulang pesan.

Halaman yang terlihat diperbarui setiap 20 detik, saat tab aktif kembali dan setelah koneksi pulih. Jika ada peringatan koneksi, tekan **Coba lagi** sebelum menindaklanjuti. Jika petugas lain sudah menyelesaikan tugas, periksa kondisi terbaru di halaman tujuan.

## Setelah jadwal berubah

Jika resepsionis memindahkan janji dari pukul 09.00 ke 11.00, praktisi atau pemilik perlu meninjau jam terbaru di **Reservasi**. Pukul 09.05, **Tandai Selesai** dan **Tidak Hadir** belum bisa digunakan, meski tab lama masih menampilkan pukul 09.00. Slot 11.00 dan kuitansi pasien tetap utuh. Jika pasien membatalkan janji, pilih **Batalkan** dan isi alasannya.

## Menindaklanjuti DP

Tombol di bagian **Pembayaran** tersedia untuk resepsionis selama reservasi masih menunggu DP Midtrans. Menandai reservasi hanya membuat tugas internal. Saldo dan batas waktu pembayaran tetap sama. Tidak ada pesan yang dikirim ke pasien.

Pemilik membuka **Hari ini → Tindak lanjut → Permintaan cek DP**. Buka detail untuk melihat petugas pertama dan waktu penandaan. Jika dua petugas menandai reservasi yang sama, pemilik tetap melihat satu tugas. Bila perlu, pilih **Cek status Midtrans** untuk memeriksa transaksi.

Jika DP diterima tepat waktu, tugas hilang otomatis pada pembaruan berikutnya. Untuk layanan Rp350.000 dengan DP Rp175.000, sisa tagihan adalah Rp175.000. Periksa status pembayaran di detail sebelum menagih.

### Jika pasien membatalkan lewat tautan pribadi

Begitu ada pembayaran Midtrans untuk reservasi yang dibatalkan pasien, pemilik melihat satu tugas **Perlu pemeriksaan pemilik** di **Hari ini**. Urutan pembayaran dan pembatalan tidak berpengaruh. Jika resepsionis sudah menandai DP, tugas tetap terlihat dengan nama petugas selama menunggu konfirmasi. Sebelum batas pembayaran lewat, pemilik belum bisa memilih **Tutup tanpa penerimaan**. Jika DP terverifikasi sesudah keputusan tanpa penerimaan, pemilik tetap perlu meninjau kuitansi baru. Jam yang sudah dipilih pasien lain tetap aman.

1. Buka detail reservasi asal. Periksa jumlah pada kuitansi Midtrans dan cocokkan dengan dana yang diterima.
2. Setelah klinik mengembalikan uang, buka **Penerimaan dan pengembalian** dan catat pada kuitansi asal. NexCal hanya mencatat pengembalian. Untuk DP Rp175.000 yang dikembalikan penuh, penerimaan bersih menjadi Rp0.
3. Kembali ke detail reservasi, isi **Catatan peninjauan** dan pilih **Tutup peninjauan**. Pemilik hanya bisa menutup setelah seluruh dana tercatat kembali. Notifikasi pembayaran yang sama tidak membuat tugas baru.

### Jika praktisi atau pemilik membatalkan reservasi

Pilih **Batalkan** pada reservasi asal. Alasan bersifat opsional dan bisa dibaca pasien. Jangan menuliskan catatan internal di sana. Pembatalan melepas slot dan menonaktifkan tautan bayar di NexCal. Pembatalan tidak mengirim uang.

Jika DP Midtrans sudah tercatat atau baru masuk kemudian, pemilik melihat satu tugas **Perlu pemeriksaan pemilik** dengan keterangan **Dibatalkan oleh klinik** di **Hari ini**. Permintaan resepsionis yang sudah ada tetap terhubung ke tugas itu. Buka detail untuk memeriksa nama, peran, dan waktu pembatalan.

1. Cocokkan pembayaran dengan kuitansi Midtrans asal. Pada layanan Rp350.000 dengan satu DP Rp175.000, dana yang diterima sebesar Rp175.000.
2. Setelah dana dikembalikan, catat jumlah yang benar-benar ditransfer melalui **Penerimaan dan pengembalian**. Jika baru sebagian, tugas tetap terbuka.
3. Saat pengembalian mencapai Rp175.000 dan neto Rp0, isi **Catatan peninjauan** dan pilih **Tutup peninjauan**. Hanya pemilik yang dapat menutup kasus. Webhook pembayaran yang sama tidak mengubah keputusan ini. Jika ada sengketa baru, periksa kembali transaksi.

### Jika pasien membayar seluruh biaya di kasir

Jika pasien, praktisi, atau pemilik membatalkan reservasi yang sudah dibayar penuh di kasir tanpa tautan pembayaran, pemilik melihat satu tugas **Perlu pemeriksaan pemilik** di **Hari ini** dan **Serah terima**. Tugas tetap terlihat meski tanggal kunjungan sudah lewat. Resepsionis tidak perlu menandai DP.

1. Buka tugas dan cocokkan **Metode pembayaran** (**Tunai** atau **Transfer bank**) serta **Bruto** dengan kuitansi kasir.
2. Setelah uang dikembalikan kepada pasien, pilih **Penerimaan dan pengembalian** dan catat nominal pada kuitansi asal. NexCal hanya mencatat transaksi. Jika klinik baru mengembalikan Rp100.000 dari pembayaran Rp350.000, **Bruto** tetap Rp350.000 dan **Sisa pengembalian** menjadi Rp250.000.
3. Setelah seluruh pengembalian tercatat dan sisa mencapai Rp0, pemilik mencocokkan bukti, mengisi **Catatan peninjauan**, lalu memilih **Tutup peninjauan**. Tugas hilang, riwayat tetap tersedia di detail reservasi, dan jam pasien pengganti tetap aman.

### Jika pasien sudah membayar penuh di kasir dan DP Midtrans menyusul

Bayaran penuh di kasir dan DP yang menyusul menghasilkan dua kuitansi. Saat pasien, praktisi, atau pemilik membatalkan reservasi, jadwal langsung bebas. Pemilik melihat satu tugas **Perlu pemeriksaan pemilik** di **Hari ini** dan **Serah terima**, termasuk untuk tanggal lain. Jika resepsionis sudah menandai DP, tugas resepsionis hanya menunjukkan status DP.

| Kondisi | Tindakan pemilik |
| --- | --- |
| Baru ada kuitansi kasir Rp350.000 | Cocokkan metode dan bukti kasir. Jika perlu, pilih **Cek status Midtrans**. Catat hanya uang yang benar-benar dikembalikan pada kuitansi asal. |
| DP Rp175.000 menyusul saat tugas masih terbuka | Bruto menjadi Rp525.000. Jika sudah mengembalikan Rp100.000 di kasir, sisa pengembalian Rp425.000 terdiri dari Rp250.000 di kasir dan Rp175.000 di Midtrans. Periksa keduanya di **Detail reservasi**. |
| DP menyusul setelah pengembalian kasir ditutup | Tinjau kuitansi DP yang baru. Saldo kasir tetap Rp0 dan catatan peninjauan pertama tetap terlihat. |
| DP sudah dikembalikan sebagai kelebihan bayar sebelum pembatalan | Baca keputusan sebelumnya. Sisa pengembalian untuk pembatalan hanya Rp350.000 pada kuitansi kasir. |

Setelah saldo setiap kuitansi menjadi Rp0, cocokkan bukti, isi **Catatan peninjauan**, lalu pilih **Tutup peninjauan**. Jika nominal berubah selama detail terbuka, muat ulang dan periksa kedua kuitansi. Keputusan ini tidak mengubah reservasi pasien yang mengambil jam tersebut.

Jika tiga pemeriksaan otomatis setelah gangguan server berakhir tanpa menemukan DP, periksa mutasi dan dasbor Midtrans. Sesudah pengembalian kasir ditutup, pilih **Tutup tanpa penerimaan DP** hanya jika DP memang belum masuk. NexCal mengecek Midtrans sekali lagi. Jika DP ditemukan, cocokkan pembayaran baru itu dengan kuitansi Midtrans. Catatan pengembalian kasir tetap tersimpan.

### Jika kasir dan Midtrans sama-sama menerima pembayaran penuh

Misalnya, tarif layanan Rp350.000 sudah dibayar tunai atau lewat transfer di kasir. Pembayaran penuh Rp350.000 juga masuk lewat Midtrans, sebelum atau sesudah pembatalan. Pemilik melihat satu tugas di **Hari ini**. Jika Midtrans belum tercatat, tugas menunjukkan kuitansi kasir saja.

1. Setelah kedua pembayaran tercatat, buka **Detail reservasi**. Pastikan bruto Rp700.000 dan periksa saldo **Pembayaran Midtrans** serta **Pelunasan kasir**.
2. Setelah dana benar-benar dikembalikan, buka **Penerimaan dan pengembalian**. Pada **Penerimaan asal**, pilih **Midtrans** atau **Kasir** sesuai bukti. Kedua nominal sama, jadi cocokkan sumber pembayaran sebelum menyimpan. Jika pengembalian salah satu kuitansi sudah dicatat, cukup periksa dan kembalikan sisanya.
3. Ketika saldo kedua kuitansi Rp0, cocokkan bukti, isi **Catatan peninjauan**, lalu pilih **Tutup peninjauan**. Penerimaan bersih menjadi Rp0. Webhook ulang untuk pembayaran yang sama tidak membuka kembali kasus atau mengubah jadwal pasien pengganti.

### Jika pasien melunasi sisa di kasir setelah DP Midtrans

Jika pasien, praktisi, atau pemilik membatalkan setelah DP Midtrans Rp175.000 dan pelunasan kasir Rp175.000, pemilik melihat satu tugas di **Hari ini** dan **Serah terima**. Tugas ini tetap sama meskipun resepsionis sudah menandai DP. **Bruto** tetap Rp350.000 selama proses pengembalian.

1. Buka **Detail reservasi** dan periksa **Sisa pengembalian** untuk DP Midtrans dan pelunasan kasir.
2. Setelah mengembalikan uang, buka **Penerimaan dan pengembalian**. Pilih kuitansi asal dan catat nominal serta cara pengembalian yang sebenarnya. Jika baru mengembalikan Rp175.000 untuk DP, saldo DP menjadi Rp0 dan saldo kasir tetap Rp175.000.
3. Setelah saldo masing-masing kuitansi mencapai Rp0, cocokkan kedua bukti pengembalian. Pemilik mengisi **Catatan peninjauan** dan memilih **Tutup peninjauan**. Tugas hilang setelah penutupan. Reservasi tetap dibatalkan dan jadwal pasien pengganti tidak berubah.

### Jika batas pembayaran sudah lewat

Saat reservasi kedaluwarsa, slot kembali tersedia. Jika resepsionis sudah menandai DP, permintaan tetap terlihat sampai pemilik menanganinya.

Jika DP atau pembayaran penuh Midtrans masuk setelah reservasi kedaluwarsa, pemilik otomatis melihat satu tugas di **Hari ini → Tindak lanjut** dan **Serah terima**, termasuk untuk tanggal lain. Resepsionis tidak perlu menandai reservasi. Jika sudah ada permintaan, pemilik tetap melihat satu tugas. Buka detail reservasi asal untuk memeriksa kuitansi. Jadwal pasien pengganti tetap aman.

| Hasil pemeriksaan pemilik | Tindakan |
| --- | --- |
| Dana belum ditemukan | Periksa transaksi Midtrans dan mutasi rekening. Jika masih ragu, biarkan tugas terbuka. Untuk menutupnya, isi **Catatan peninjauan** dan pilih **Tutup tanpa penerimaan**. Hanya pemilik yang bisa melihat catatan keputusan ini. Saldo tidak berubah. |
| DP atau pembayaran penuh masuk terlambat | Cocokkan kuitansi Midtrans dengan mutasi rekening. Kembalikan dana di luar NexCal, lalu catat pada kuitansi asal melalui **Penerimaan dan pengembalian**. |
| Sebagian dana sudah dikembalikan | Periksa **Sisa pengembalian**. Jika klinik sudah mengembalikan Rp100.000, sisanya Rp75.000 untuk DP Rp175.000 atau Rp250.000 untuk pembayaran penuh Rp350.000. |
| Seluruh dana sudah dikembalikan | Tugas tetap terlihat saat sisa Rp0. Cocokkan bukti, isi **Catatan peninjauan** di detail reservasi asal lalu pilih **Tutup peninjauan**. Tugas hilang setelah penutupan dan reservasi tetap dibatalkan. |

Saat pemilik memilih **Tutup tanpa penerimaan**, NexCal mengecek ulang pesanan Midtrans jika tautan sudah diterbitkan. Jika DP terverifikasi, NexCal mencatat satu kuitansi dan menampilkan **Peninjauan DP terlambat**. Pembayaran yang masih diproses, sengketa, pengembalian dari Midtrans, atau kegagalan verifikasi membuat tugas tetap terbuka.

Jika dua tab menutup tugas yang sama, catatan pertama yang tersimpan tetap berlaku. Pemeriksaan otomatis berikutnya tetap terlihat dalam riwayat. Jika ketiga pemeriksaan tidak menemukan transaksi, tugas yang sudah ditutup tetap hilang dari **Hari ini** dan **Tinjau pembayaran**.

Jika DP pertama masuk setelah keputusan **Tutup tanpa penerimaan**, tugas muncul kembali untuk menangani uang yang baru tercatat. Webhook ulang untuk kuitansi yang sudah dikembalikan dan ditutup tidak membuka tugas lagi. Jika pembayaran dibuka kembali untuk reservasi yang sama dengan batas baru, keputusan lama tetap tersimpan dan tidak menutup pemeriksaan baru.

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
