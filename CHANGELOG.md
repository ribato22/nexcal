# NexCal changelog

## 2.43.1

- Praktisi dan pemilik baru bisa memilih **Tandai Selesai** atau **Tidak Hadir** setelah waktu mulai kunjungan tiba. Server memeriksa jadwal terbaru, termasuk saat petugas memakai tab lama.
- Jika janji pukul 09.00 dipindah ke 11.00, kedua tindakan ditolak pada 09.05. Slot 11.00 tetap terisi dan kedua kuitansi tetap utuh. Pembatalan tetap tersedia.
- [Panduan upgrade dari v2.43.0](https://github.com/ribato22/nexcal/blob/v2.43.1/docs/upgrades.md#upgrade-from-2430-to-2431).

## 2.43.0

- Jika DP atau pembayaran penuh Midtrans masuk setelah reservasi kedaluwarsa, pemilik otomatis melihat satu tugas di **Hari ini**, termasuk untuk tanggal lain. Penandaan resepsionis tidak diperlukan dan tidak menggandakan tugas.
- Tugas menampilkan sisa pengembalian hingga pemilik menutup peninjauan pada saldo Rp0. Pasien pengganti tetap memegang jadwalnya. Webhook ulang untuk pembayaran yang sama tidak membuka kasus lagi.
- [Panduan upgrade dari v2.42.0](https://github.com/ribato22/nexcal/blob/v2.43.0/docs/upgrades.md#upgrade-from-2420-to-2430).

## 2.42.0

- Paket bawaan memperbarui dependensi `mysql2` dan `semver`. Versi Prisma tetap 7.10.1.
- Jika pasien sudah membayar penuh di kasir dan Midtrans, pembatalan menghasilkan satu tugas pemilik di **Hari ini**. Dua kuitansi Rp350.000 tetap terpisah. Pemilik bisa menutup tugas setelah Rp700.000 dikembalikan dan saldo setiap kuitansi Rp0.
- Pembayaran Midtrans yang baru masuk setelah pengembalian kasir tetap ditinjau. Catatan pemilik sebelumnya tetap tersimpan. Pengiriman ulang notifikasi yang sama tidak membuka kembali kasus.
- Migrasi memperbarui pembatalan lama dengan bukti lengkap. Perbarui juga skrip pemulihan di server cadangan. [Panduan upgrade dari v2.41.0](https://github.com/ribato22/nexcal/blob/v2.42.0/docs/upgrades.md#upgrade-from-2410-to-2420).

## 2.41.0

- Pemilik melihat satu tugas ketika reservasi yang sudah dibayar penuh di kasir dibatalkan dan DP Midtrans masuk sebelum atau sesudah pembatalan. Tugas menunjukkan saldo yang perlu dikembalikan pada setiap kuitansi.
- Riwayat pengembalian terdahulu tetap tersimpan. DP yang baru masuk setelah pengembalian kasir memerlukan pemeriksaan lanjutan. Pengiriman ulang notifikasi untuk DP yang sama tidak membuka kasus lagi.
- NexCal menolak penutupan dari tab yang masih menampilkan nominal lama. Jika DP belum ditemukan setelah gangguan server, pemilik bisa mencatat hasil pemeriksaan DP secara terpisah dari pengembalian kasir.
- Migrasi memasukkan pembatalan lama dengan bukti yang lengkap ke antrean pemilik. Perbarui juga skrip pemulihan di server cadangan. [Panduan upgrade dari v2.40.0](https://github.com/ribato22/nexcal/blob/v2.41.0/docs/upgrades.md#upgrade-from-2400-to-2410).

## 2.40.0

- Jika pasien, praktisi, atau pemilik membatalkan reservasi yang dibayar penuh di kasir secara tunai atau transfer, pemilik mendapat satu tugas pengembalian di **Hari ini**.
- Tugas menampilkan metode pembayaran dan sisa yang perlu dikembalikan. Pemilik bisa menutupnya dengan catatan setelah seluruh pengembalian dicatat pada kuitansi asal. NexCal tidak memindahkan dana.
- Migrasi menandai pembatalan lama dengan bukti yang lengkap. Perbarui juga skrip pemulihan agar riwayat penutupan kasus kasir ikut diperiksa. [Panduan upgrade dari v2.39.0](https://github.com/ribato22/nexcal/blob/v2.40.0/docs/upgrades.md#upgrade-from-2390-to-2400).

## 2.39.0

- Pembatalan reservasi dengan DP Midtrans dan pelunasan kasir menghasilkan satu tugas pemilik di **Hari ini**. Jika pembatalan tercatat lebih dulu, kasir tidak bisa menagih sisa pembayaran.
- Pemilik bisa melihat sisa pengembalian tiap kuitansi. Catat uang yang sudah dikembalikan di luar NexCal pada kuitansi asal. Kasus baru bisa ditutup saat keduanya bersaldo Rp0. Webhook pembayaran yang sama tidak membuka kasus lagi.
- Satu migrasi memasukkan pembatalan lama yang memenuhi syarat ke antrean pemilik tanpa mengubah kuitansi. Perbarui juga skrip uji pemulihan. [Panduan upgrade dari v2.38.2](https://github.com/ribato22/nexcal/blob/v2.39.0/docs/upgrades.md#upgrade-from-2382-to-2390).

## 2.38.2

- NexCal meminta pasien memilih kode negara saat nomor WhatsApp diawali 8 tanpa 0 atau tanda +. Pilihan hanya memperbaiki nomor di formulir. Pasien tetap perlu mengonfirmasi reservasi.
- Pesan dan pengingat untuk nomor lama yang ambigu masuk pemeriksaan. Setelah pemulihan, petugas tetap melihat alasan pemulihan dan tidak dapat menandai tujuan ambigu sebagai diterima MultiWA. Daftar tunggu juga menolak nomor tanpa awalan yang jelas.
- Tidak ada migrasi baru. [Panduan upgrade dari v2.38.1](https://github.com/ribato22/nexcal/blob/v2.38.2/docs/upgrades.md#upgrade-from-2381-to-2382).

## 2.38.1

- NexCal meminta pasien memperbaiki nomor WhatsApp yang ambigu sebelum membuat reservasi, termasuk saat pengingat 24 jam tidak dipilih. Gunakan awalan + dan kode negara untuk nomor internasional.
- Pesan reservasi lama dengan nomor ambigu ditahan sebelum NexCal membuat tautan pribadi untuk pesan atau menghubungi MultiWA. Pemilik dan resepsionis dapat meninjau **Nomor tidak valid** di **Notifikasi** tanpa mengirim ulang.
- Tidak ada migrasi baru. [Panduan upgrade dari v2.38.0](https://github.com/ribato22/nexcal/blob/v2.38.1/docs/upgrades.md#upgrade-from-2380-to-2381).

## 2.38.0

- Jika praktisi atau pemilik membatalkan reservasi, satu tugas di **Hari ini** mengingatkan pemilik untuk meninjau DP Midtrans. Tugas tetap satu meskipun DP baru masuk setelah pembatalan atau resepsionis sudah menandainya.
- Pemilik dapat melihat siapa yang membatalkan dan kapan. Setelah klinik mengembalikan uang, catat pengembalian pada kuitansi asal. Peninjauan bisa ditutup dengan catatan saat neto Rp0. Webhook pembayaran yang sama tidak membuka kasus lagi.
- Pasien tetap melihat konfirmasi pengembalian meskipun alasan pembatalan kosong. Slot yang sudah dipesan pasien lain tetap aman.
- Satu migrasi menyimpan identitas pembatal untuk pembatalan baru tanpa mengubah klasifikasi data lama. [Perbarui skrip uji pemulihan dan aplikasi](https://github.com/ribato22/nexcal/blob/v2.38.0/docs/upgrades.md#upgrade-from-2370-to-2380).

## 2.37.0

- Saat pasien membatalkan lewat tautan pribadi, pemilik mendapat satu tugas untuk meninjau pembayaran Midtrans, baik dana masuk sebelum maupun sesudah pembatalan. Jadwal pasien pengganti tetap aman.
- Setelah dana dikembalikan, catat pengembalian pada kuitansi asal. Pemilik dapat menutup peninjauan dengan catatan ketika saldo sudah Rp0. Notifikasi pembayaran yang sama tidak menambah kuitansi atau membuka lagi kasus.
- Satu migrasi menandai pembatalan baru dari portal tanpa mengubah reservasi lama. [Perbarui skrip uji pemulihan](https://github.com/ribato22/nexcal/blob/v2.37.0/docs/upgrades.md#upgrade-from-2361-to-2370) agar pemeriksaan membedakan pembatalan pasien dari kedaluwarsa.

## 2.36.1

- Saat pemilik menutup permintaan cek DP dari resepsionis, NexCal memeriksa ulang pesanan Midtrans yang sudah dibuat. Jika DP sudah masuk, satu kuitansi tercatat dan kasus tetap terbuka untuk peninjauan.
- Dua tab pemilik hanya bisa menyimpan satu keputusan untuk tenggat yang sama. Pemeriksaan otomatis ketiga yang tidak menemukan transaksi tetap masuk riwayat tanpa memunculkan tugas yang sudah ditutup.
- Tanpa migrasi database. Jika tugas lama telanjur muncul lagi di v2.36.0, gunakan [Cek status Midtrans](https://github.com/ribato22/nexcal/blob/v2.36.1/docs/upgrades.md#upgrade-from-2360-to-2361) pada pesanan asal.

## 2.36.0

- Pemilik kini bisa memilih **Tutup tanpa penerimaan** untuk DP kedaluwarsa yang tidak ditemukan setelah pemeriksaan otomatis, meski resepsionis tidak membuat permintaan. Periksa transaksi dan mutasi terlebih dahulu. NexCal mewajibkan catatan dan mengecek ulang pesanan sebelum menyimpan keputusan.
- Dua tab hanya bisa mencatat satu keputusan. Jika DP terverifikasi kemudian, tinjauan penerimaan muncul kembali tanpa menghapus keputusan awal atau mengambil slot pasien lain.
- Satu migrasi menambahkan riwayat keputusan pada pemeriksaan terakhir. [Perbarui pemeriksa cadangan dan aplikasi](https://github.com/ribato22/nexcal/blob/v2.36.0/docs/upgrades.md#upgrade-from-2351-to-2360) agar uji pemulihan juga memeriksa catatan pemilik.

## 2.35.1

- Uji pemulihan mingguan kini membandingkan riwayat pemeriksaan Midtrans dan jadwal percobaan berikutnya dengan cadangan asal. Perubahan hasil, waktu atau tanda perlu ditinjau membuat uji gagal meskipun jumlah catatan tetap sama.
- **Kesehatan sistem** menampilkan **Riwayat belum terverifikasi** jika laporan lama belum memuat bukti pemeriksaan Midtrans. Arsip lama tetap bisa dipulihkan.
- Tanpa migrasi database. [Perbarui penerima laporan dan skrip pemulihan](https://github.com/ribato22/nexcal/blob/v2.35.1/docs/upgrades.md#upgrade-from-2350-to-2351) sebelum mengaktifkan cadangan baru.

## 2.35.0

- Setelah server aktif kembali, NexCal memeriksa pesanan Midtrans yang jadwal pemeriksaannya terlewat, sekalipun batas 24 jam sudah berlalu. DP terverifikasi masuk sekali. Reservasi kedaluwarsa tetap dibatalkan dan jadwal pasien pengganti tetap aman.
- Jika hasilnya belum jelas, NexCal mencoba lagi setelah 5 menit dan 15 menit berikutnya. Pemilik dapat membuka **Dashboard → Tinjau pembayaran** dan melihat **Riwayat pemeriksaan otomatis** pada detail reservasi.
- Migrasi menambahkan riwayat pemeriksaan. Jika versi lama sudah menghapus jadwal pemeriksaan, gunakan **Cek status Midtrans** untuk pesanan tersebut. [Panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.35.0/docs/upgrades.md#upgrade-from-2340-to-2350).

## 2.34.0

- Pemilik dapat memeriksa **Cadangan lokal**, **Salinan di server pemulihan** dan **Uji pemulihan mingguan** secara terpisah di **Kesehatan sistem**. Uji yang lulus hari ini bisa memakai salinan yang sudah lama.
- NexCal memperingatkan pemilik jika salinan atau laporan server pemulihan berusia lebih dari 26 jam, uji pulih gagal atau uji terakhir sudah lewat delapan hari. Hasil uji membedakan riwayat DP dan WhatsApp yang terverifikasi dari arsip lama tanpa pembanding.
- Pemantauan ini opsional. Tanpa laporan, statusnya **Belum dipantau**. Tidak ada migrasi database. [Panduan pemantauan](https://github.com/ribato22/nexcal/blob/v2.34.0/docs/backup-and-restore.md#pantau-server-pemulihan-dari-nexcal) dan [panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.34.0/docs/upgrades.md#upgrade-from-2330-to-2340).

## 2.33.0

- **Hari ini → Serah terima** menampilkan kasus WhatsApp yang masih terbuka untuk kunjungan sebelumnya, hari ini dan mendatang. Petugas dapat melihat tanggal kunjungan, siapa yang menangani kasus dan sisa waktu penanganan.
- Pilih **Tinjau** untuk membuka kasus yang dimaksud meskipun urutan antrean sudah berubah. Pergantian tanggal tidak melepaskan tugas atau mengirim ulang pesan.
- Tidak ada migrasi database. [Panduan pergantian sif](https://github.com/ribato22/nexcal/blob/v2.33.0/docs/daily-operations-design.md#saat-berganti-sif) dan [panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.33.0/docs/upgrades.md#upgrade-from-2321-to-2330).

## 2.32.1

- Uji pulih mingguan kini mendeteksi permintaan cek DP, keputusan pemilik dan riwayat serah terima WhatsApp yang hilang atau berubah, termasuk saat jumlah catatan tetap sama. Status kembali sehat setelah cadangan valid lulus uji pulih.
- Perbarui skrip di server pemulihan lebih dahulu, lalu di server klinik. Setelah cadangan baru memuat `operations-history.v1`, gunakan `--require-operations-history` agar uji juga menolak cadangan tanpa berkas pembanding.
- Klinik yang memakai v2.32.0 bisa memasang pembaruan skrip tanpa migrasi database atau penggantian image aplikasi. [Panduan cadangan](https://github.com/ribato22/nexcal/blob/v2.32.1/docs/backup-and-restore.md#back-up-the-running-clinic) dan [panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.32.1/docs/upgrades.md#upgrade-from-2320-to-2321).

## 2.32.0

- Permintaan cek DP yang ditandai resepsionis tetap terlihat di **Hari ini** dan **Serah terima** setelah reservasi kedaluwarsa. Statusnya **Perlu pemeriksaan pemilik**. Tugas ini tidak menahan slot atau mengubah jadwal pasien pengganti.
- Jika pembayaran tidak ditemukan, pemilik dapat menutup permintaan dengan catatan. Jika DP kemudian masuk, pemilik tetap perlu memeriksa pembayaran, mencatat pengembalian penuh dan menutup kasusnya. Webhook pembayaran yang sama tidak membuka kembali kasus yang sudah selesai.
- Satu migrasi PostgreSQL menyimpan keputusan pemilik saat pembayaran tidak ditemukan. [Panduan pemeriksaan DP](https://github.com/ribato22/nexcal/blob/v2.32.0/docs/daily-operations-design.md#menindaklanjuti-dp) dan [panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.32.0/docs/upgrades.md#upgrade-from-2310-to-2320).

## 2.31.0

- Resepsionis dapat memilih **Tandai untuk pemilik** saat DP Midtrans belum tercatat. Dua petugas yang menandai reservasi yang sama menghasilkan satu permintaan di **Hari ini** dan **Serah terima**.
- Tugas selesai otomatis ketika pembayaran tercatat. Nama petugas pertama dan waktu permintaan tetap tersedia di detail reservasi.
- Satu migrasi PostgreSQL menambahkan riwayat permintaan. [Panduan pemeriksaan DP](docs/daily-operations-design.md#menindaklanjuti-dp) dan [panduan upgrade](docs/upgrades.md#upgrade-from-2300-to-2310).

## 2.30.0

- **Hari ini** merangkum kunjungan, notifikasi WhatsApp, DP yang belum tercatat, dan jam kosong dengan pasien yang menunggu. Pemilik dan resepsionis dapat membuka detail reservasi langsung dari agenda.
- **Serah terima** menampilkan tugas terbuka dan siapa yang menangani notifikasi. Filter praktisi hanya mengubah jadwal. Hak akses kasir dan pengaturan klinik tetap sama.
- Upgrade dari v2.29.0 tidak memerlukan migrasi basis data. [Panduan Hari ini](https://github.com/ribato22/nexcal/blob/v2.30.0/docs/daily-operations-design.md) [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.30.0/docs/upgrades.md#upgrade-from-2290-to-2300)

## 2.29.0

- Di **Notifikasi**, pilih **Saya tangani** untuk menangani satu kasus WhatsApp selama 10 menit. Gunakan **Serahkan ke antrean** saat berganti sif. Setelah batas waktu, rekan dapat mengambil alih.
- Tab aktif memperbarui antrean setiap 20 detik. Riwayat menyimpan nama petugas, waktu, dan tindakannya. Mengambil atau menyerahkan kasus tidak mengirim pesan.
- Upgrade dari v2.28.1 menambah satu migrasi PostgreSQL. [Panduan pergantian petugas](https://github.com/ribato22/nexcal/blob/v2.29.0/docs/reminder-pilot.md#pergantian-petugas) [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.29.0/docs/upgrades.md#upgrade-from-2281-to-2290)

## 2.28.1

- Docker Compose memberi PostgreSQL waktu hingga 90 detik untuk berhenti dan masa awal 90 detik saat dinyalakan. Aplikasi tetap menunggu koneksi basis data siap.
- Jalankan `sh scripts/check-startup.sh -f docker-compose.prod.yml -f docker-compose.image.yml` untuk memeriksa status layanan dari folder instalasi.
- Upgrade dari v2.28.0 tidak memerlukan migrasi basis data. Perbarui juga berkas Compose agar pengaturan baru berlaku. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.28.1/docs/upgrades.md#upgrade-from-2280-to-2281)

## 2.28.0

- Pemilik dan resepsionis dapat meninjau pesan reservasi dan pengingat WhatsApp lewat **Notifikasi**. Pilih **Riwayat** untuk melihat keputusan, nama petugas, waktu pemeriksaan, dan jadwal yang ditinjau.
- Menyimpan hasil tidak mengirim pesan. Tab lama tidak dapat menimpa keputusan atau mencoba ulang kegagalan baru. **Kesehatan sistem** menghitung kasus yang masih terbuka.
- Upgrade dari v2.27.1 menambah satu migrasi PostgreSQL untuk menyimpan hasil tinjauan dan menampilkan masalah yang sudah ada. [Panduan petugas](https://github.com/ribato22/nexcal/blob/v2.28.0/docs/reminder-pilot.md#meninjau-notifikasi-whatsapp) [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.28.0/docs/upgrades.md#upgrade-from-2271-to-2280)

## 2.27.1

- Setelah pemulihan, NexCal menahan pesan WhatsApp yang belum terverifikasi dan menonaktifkan persetujuan pengingat lama pada reservasi aktif. Periksa riwayat MultiWA dan persetujuan pasien sebelum menghubungi mereka.
- Perbarui juga `scripts/backup.sh` pada host pembuat cadangan. Untuk arsip lama atau salinan manual, ikuti [langkah khusus sebelum menyalakan aplikasi hasil pemulihan](https://github.com/ribato22/nexcal/blob/v2.27.1/docs/backup-and-restore.md#restore-into-a-fresh-volume).
- Waktu pengingat tetap konsisten ketika PostgreSQL memakai zona waktu lokal. Tampilan jam klinik tetap mengikuti `NEXCAL_TIMEZONE`.
- Upgrade dari v2.27.0 menambah satu migrasi PostgreSQL dan mempertahankan antrean aktif. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.27.1/docs/upgrades.md#upgrade-from-2270-to-2271)

## 2.27.0

- Pemilik dan resepsionis dapat meninjau jadwal seri, mencetaknya, menyalin teks, atau membagikannya melalui perangkat. Ringkasan tidak menyertakan kontak pasien, tautan pribadi, atau catatan internal.
- NexCal memeriksa ulang jadwal sebelum dicetak, disalin, atau dibagikan. Jika jadwal berubah, periksa versi terbaru sebelum melanjutkan.
- Pratinjau menutupi daftar reservasi lain dan membatasi cetakan ke jadwal pasien yang dipilih, termasuk pada browser tanpa dukungan CSS `:has()`.
- Upgrade dari v2.26.0 tidak memerlukan migrasi basis data. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.27.0/docs/upgrades.md#upgrade-from-2260-to-2270)

## 2.26.0

- Saat membuat kunjungan mingguan, petugas dapat mencatat persetujuan pengingat WhatsApp secara terpisah. Pilihan ini awalnya kosong. Hanya kunjungan terpilih yang memenuhi batas waktu pengingat yang disertakan.
- Setelah tanggal diperiksa ulang, konfirmasikan kembali pilihan pengingat. Persetujuan kunjungan tidak otomatis mengaktifkan WhatsApp.
- Upgrade dari v2.25.1 tidak memerlukan migrasi basis data. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.26.0/docs/upgrades.md#upgrade-from-2251-to-2260)

## 2.25.1

- Cadangan baru menyertakan jumlah dan sidik jari SHA-256 riwayat perubahan seri dari snapshot PostgreSQL yang sama dengan data klinik. Uji pulih memeriksa keduanya untuk mendeteksi riwayat yang hilang atau berubah.
- Perbarui skrip di server pemulihan terlebih dahulu, lalu di klinik. Sertakan `series-history.sql` di kedua tempat. Arsip lama tetap dapat diuji. Aktifkan `--require-series-history` setelah cadangan baru berhasil dipulihkan.
- Upgrade dari v2.25.0 tidak memerlukan migrasi basis data. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.25.1/docs/upgrades.md#upgrade-from-2250-to-2251)

## 2.25.0

- Pemilik dan resepsionis dapat membuka **Kelola seri** dari detail kunjungan lanjutan. Pilih satu kunjungan, ubah jadwal mulai tanggal pilihan, atau batalkan sisa kunjungan dengan alasan dan persetujuan pasien. [Panduan pengelolaan seri](https://github.com/ribato22/nexcal/blob/v2.25.0/docs/series-management-design.md)
- Bila jam penuh, pertahankan jadwal lama atau pilih jam lain. Jika jadwal atau pembayaran berubah saat ditinjau, periksa ulang seluruh pilihan. Janji berbayar dan yang perlu ditinjau tetap ditangani satu per satu.
- **Riwayat perubahan seri** mencatat petugas, waktu persetujuan, jadwal asal dan jadwal pengganti atau alasan pembatalan. Harga, tautan pasien, jatah jadwal ulang, dan kuitansi tetap melekat pada reservasi masing-masing.
- Upgrade dari v2.24.0 menambah satu tabel PostgreSQL untuk riwayat baru. Uji rilis memeriksa riwayat serta dua kuitansi pada reservasi awal setelah pemulihan dan pengulangan notifikasi pembayaran. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.25.0/docs/upgrades.md#upgrade-from-2240-to-2250)

## 2.24.0

- **Daftar tunggu** memeriksa jadwal mendatang dan petugas yang menangani pasien setiap 20 detik selama tab terlihat. Saat tab kembali aktif atau koneksi pulih, daftar diperiksa lagi. Tidak ada panggilan otomatis atau penahanan slot.
- Isian **Tambah pasien** tetap tersimpan di formulir saat daftar diperbarui. Jika jadwal atau penanganan berubah saat konfirmasi, centang persetujuan dibatalkan. Periksa kembali pilihan pasien sebelum membuat reservasi.
- Upgrade dari v2.23.1 tidak memerlukan migrasi baru. [Panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.24.0/docs/upgrades.md#upgrade-from-2231-to-2240)

## 2.23.1

- Uji pemulihan mingguan memeriksa riwayat penanganan daftar tunggu, petugas dan tenggat 15 menit. Tautan ke aktivitas terakhir yang hilang atau tertukar membuat uji gagal meski jumlah pasien masih sama. Tenggat yang sudah lewat tetap sah.
- Pengelola dapat memperbarui `restore-drill.sh` di server pemulihan saja. Opsi `--waitlist-events` membandingkan jumlah aktivitas pada cadangan yang sudah diketahui isinya. Upgrade dari v2.23.0 tidak memerlukan migrasi baru. [Panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.23.1/docs/upgrades.md#upgrade-from-2230-to-2231)

## 2.23.0

- Di **Daftar tunggu**, pilih **Saya hubungi** untuk menangani pasien pertama saat jamnya tersedia. Petugas lain melihat siapa yang menangani dan kapan waktunya habis. Slot tetap terbuka untuk pasien umum.
- **Menunggu jawaban** memberi waktu 15 menit lagi sejak status dipilih, sekali per penanganan. Petugas dapat melepas penanganan tanpa mengubah urutan. Setelah batas waktu, petugas lain dapat mengambil alih.
- Nomor disamarkan. **Telepon pasien** memeriksa ulang petugas dan ketersediaan jam sebelum membuka aplikasi telepon. Riwayat terbaru mencatat petugas, layanan, waktu dan hasil tanpa menyalin nama atau nomor pasien.
- Satu migrasi menambahkan riwayat tanpa mengubah urutan pasien lama. [Panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.23.0/docs/upgrades.md#upgrade-from-222x-to-2230)

## 2.22.1

- Pratinjau kunjungan berulang menampilkan jadwal terbaru, pembatalan dan status pembayaran setiap kunjungan. Buka detail untuk memastikan waktu yang benar sebelum menghubungi pasien. Tanggal asal tetap mencegah pembuatan kunjungan ganda.
- Uji pemulihan Docker memeriksa urutan pasien dalam daftar tunggu, persetujuan kunjungan berulang, perubahan jam, pembatalan dan kuitansi setelah pemulihan ke volume kosong. Uji mingguan juga memeriksa konsistensi data antrean dan kunjungan berulang.
- Upgrade dari v2.22.0 tidak memerlukan migrasi baru. [Panduan upgrade](https://github.com/ribato22/nexcal/blob/v2.22.1/docs/upgrades.md#upgrade-from-2220-to-2221)

## 2.22.0

- Pasien dapat memilih **Masuk daftar tunggu** saat jam tatap muka yang diinginkan penuh. Pemilik atau resepsionis menghubungi pasien sesuai urutan antrean untuk layanan dan jam tersebut. Pendaftaran tidak menahan slot. NexCal memeriksa ulang ketersediaan saat petugas menyimpan reservasi.
- Dari detail kunjungan tatap muka yang sudah dikonfirmasi atau selesai, pilih **Jadwalkan kunjungan berulang**. Tinjau jadwal mingguan selama 2–12 minggu dan pilih tanggal yang disetujui pasien. Jika satu tanggal pilihan sudah terisi, periksa ulang seluruh pilihan sebelum menyimpan.
- Reservasi dari daftar tunggu dan kunjungan berulang memakai tarif layanan saat dikonfirmasi. Pasien membayar di kasir per kunjungan. DP dan kuitansi reservasi sebelumnya tetap pada reservasi asal.
- Pemilik dapat membuka **Kesehatan sistem** untuk melihat akses basis data, pembayaran Midtrans yang perlu ditinjau dan kendala integrasi. Aktifkan [laporan cadangan lokal](https://github.com/ribato22/nexcal/blob/v2.22.0/docs/backup-and-restore.md#tampilkan-status-cadangan-kepada-pemilik) untuk melihat hasil pemeriksaan arsip dan peringatan jika usianya melewati 26 jam.
- Upgrade dari v2.21.0 menambahkan dua migrasi PostgreSQL. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.22.0/docs/upgrades.md#upgrade-from-2210-to-2220)

## 2.21.0

- Jika notifikasi Midtrans belum masuk, NexCal memeriksa pesanan Snap secara berkala hingga 24 jam setelah batas pembayaran. Pembayaran terverifikasi dicatat sekali. Untuk DANA, pemilik tetap dapat memasukkan ID transaksi melalui **Cek status Midtrans**.
- Pemilik dapat menutup peninjauan DP atau pembayaran penuh yang masuk setelah reservasi kedaluwarsa. Kembalikan uang terlebih dahulu dan catat seluruh pengembalian pada kuitansi asal. Portal pasien menampilkan penerimaan bersih Rp0. Slot pasien pengganti tetap aman.
- Jika kasir dan Midtrans sama-sama menerima pembayaran penuh Rp350.000, pemilik dapat menutup kasus setelah mengembalikan kelebihan Rp350.000. Kedua kuitansi tetap tersimpan dan penerimaan bersih Rp350.000.
- Uji pemulihan mingguan memeriksa riwayat penutupan per reservasi, termasuk pengembalian bertahap. Uji Docker memeriksa ulang login, tautan pasien, dan webhook setelah klinik dipulihkan ke volume baru.
- Upgrade dari v2.20.1 menambahkan dua migrasi PostgreSQL. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.21.0/docs/upgrades.md#upgrade-from-2201-to-2210)

## 2.20.1

- Saat dua petugas mencatat pengembalian dari saldo reservasi yang sama, NexCal menyimpan satu catatan. Petugas kedua dapat memilih **Lihat saldo terbaru** dan mencocokkan bukti pengembalian sebelum mencatat transaksi lain.
- Jika koneksi terputus, pengiriman ulang dengan kode pencatatan yang sama tetap aman. Untuk layanan Rp350.000 dengan DP susulan Rp175.000, satu pengembalian Rp175.000 menyisakan penerimaan bersih Rp350.000 dan sisa kelebihan Rp0.
- Upgrade dari v2.20.0 memakai skema PostgreSQL yang sama. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.20.1/docs/upgrades.md#upgrade-from-2200-to-2201)

## 2.20.0

- Jika DP Midtrans masuk setelah pasien melunasi layanan di kasir, pemilik klinik dapat menutup peninjauan setelah seluruh kelebihan dikembalikan dan dicatat. Untuk kasus dari versi sebelumnya, pilih **Cek status Midtrans** di detail reservasi untuk memverifikasi DP.
- Portal pasien menampilkan penerimaan bruto, pengembalian dana, penerimaan bersih, dan sisa kelebihan. Untuk layanan Rp350.000 dengan DP susulan Rp175.000, pengembalian Rp175.000 menyisakan penerimaan bersih Rp350.000 dan sisa kelebihan Rp0.
- Pemilik mengisi **Catatan peninjauan** lalu memilih **Tutup peninjauan**. Status pembayaran menjadi **Lunas**. Nama pemilik, waktu, dan catatan tersimpan di detail reservasi. Notifikasi Midtrans berulang untuk penerimaan DP yang sama tidak membuka kembali peninjauan. Sengketa baru tetap perlu diperiksa.
- Upgrade dari v2.19.1 menambahkan kolom alasan peninjauan dan tabel riwayat pada volume PostgreSQL yang sama. Kuitansi dan pengembalian yang sudah tercatat tetap tersimpan. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.20.0/docs/upgrades.md#upgrade-from-2191-to-2200)

## 2.19.1

- Jika klinik memindahkan janji saat portal pasien terbuka, pasien melihat jadwal terbaru sebelum memilih ulang tindakan batal atau ubah jadwal. Perpindahan oleh klinik tetap menyisakan jatah perubahan pasien.
- Pemilik dan praktisi perlu meninjau jadwal terbaru sebelum mengubah status dari menu lama. Jika dua resepsionis membuka kunjungan yang sama, pilihan jam dari formulir lama ditolak, termasuk ketika rekan mereka mengembalikan janji ke jam semula.
- Pengelola server pemulihan dapat memasang peringatan ruang disk untuk penyimpanan salinan SSH dan volume latihan pemulihan. [Panduan peringatan ruang disk](https://github.com/ribato22/nexcal/blob/v2.19.1/docs/backup-and-restore.md#pantau-ruang-disk-server-pemulihan)
- Rilis Docker menguji reservasi dari instalasi baru lewat HTTPS dan membuka kembali tautan pribadi pasien setelah aplikasi dimulai ulang. Upgrade dari v2.19.0 memakai volume dan skema PostgreSQL yang sama. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.19.1/docs/upgrades.md#upgrade-from-2190-to-2191)

## 2.19.0

- Resepsionis dapat memilih **Pesan kunjungan berikutnya** dari detail reservasi lama. Kalender membuka praktisi dan layanan yang sama dengan jadwal dan tarif terkini. Jam yang sudah terisi ditandai **Tidak tersedia**. Resepsionis mengisi kembali identitas pasien saat menyiapkan reservasi baru.
- Server pemulihan dapat mengambil cadangan lewat SSH sesuai jadwal. Jika transfer terputus, salinan lengkap sebelumnya tetap tersedia. Percobaan ulang memeriksa checksum sebelum menerbitkan salinan baru. [Panduan penyalinan SSH](https://github.com/ribato22/nexcal/blob/v2.19.0/docs/backup-and-restore.md#ambil-cadangan-otomatis-lewat-ssh)
- Pengelola dapat memasang peringatan untuk salinan yang rusak atau berusia lebih dari 26 jam, serta menjadwalkan uji pulih mingguan ke PostgreSQL sementara. Monit dapat mengirim email saat uji gagal, terlewat, lalu kembali berhasil. [Panduan uji pulih mingguan](https://github.com/ribato22/nexcal/blob/v2.19.0/docs/backup-and-restore.md#jadwalkan-uji-pulih-mingguan)
- v2.19.0 memakai skema basis data v2.18.0. Klinik dapat memakai volume PostgreSQL yang sama dan memeriksa kembali booking beserta kuitansinya setelah upgrade. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.19.0/docs/upgrades.md)

## 2.18.0

- Fasilitator dapat menyiapkan klinik latihan dengan `node scripts/start-return-visit-clinic.mjs` dari checkout rilis. Setiap resepsionis mendapat akun, jadwal dan basis data sendiri untuk mencoba kunjungan ulang Ayu dengan Dr. Intan. [Panduan latihan](https://github.com/ribato22/nexcal/blob/v2.18.0/docs/return-visit-study.md)
- Saat menguji cadangan, pengelola dapat mencocokkan jumlah reservasi lunas, kuitansi dan pengembalian, nominal pengembalian, serta riwayat tutup kas. Jumlah kuitansi diperiksa terpisah dari penerimaan bruto. [Panduan pemulihan](https://github.com/ribato22/nexcal/blob/v2.18.0/docs/backup-and-restore.md)
- Kedua perintah dijalankan dari komputer pengelola menggunakan skrip di tag rilis. Versi ini memakai skema basis data v2.17.0. [Panduan upgrade dan rollback](https://github.com/ribato22/nexcal/blob/v2.18.0/docs/upgrades.md)

## 2.17.0

- **Riwayat tutup kas** brings dates marked **Perlu diperiksa** to the top of the monthly report. Open a date to see the receipts and refunds added since closing or since its last review, with each transaction's effect on the drawer.
- An owner can record a note with **Tandai sudah diperiksa**. The history keeps the reviewer's name, time and note. A later transaction flags the date again and preserves the original count and variance.
- For a closing saved in v2.16.0, the first review compares cash totals. Check the original daily records to identify the cause. After that review, NexCal can identify individual additions. [Upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.17.0/docs/upgrades.md)

## 2.16.0

- Clinic owners can save one daily cash closing with the opening balance, expected cash, physical count, difference and an optional handover note. The report also records who closed the drawer and when.
- Open **Riwayat tutup kas** in the monthly report to revisit a day's original count. If a receipt or refund for that date arrives later, the daily report shows **Perlu diperiksa** alongside the saved figures.
- Upgrading from v2.15.0 adds storage for daily closings and preserves existing receipts and refunds. [Upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.16.0/docs/upgrades.md)

## 2.15.0

- When recording money returned to a patient, staff choose **Tunai**, **Transfer bank** or **Penyedia pembayaran**. The daily report and its refund CSV show how the clinic paid the refund. Earlier refunds keep their original amounts, dates and receipt links and appear as **Metode belum tercatat**.
- In the daily clinic report, owners can use **Cocokkan kas fisik** to compare the opening balance and the day's cash movements with the money counted in the drawer. The cash summary CSV lists cash received, cash paid out and amounts whose method is unknown. The physical count is an on-screen comparison.
- The upgrade from v2.14.0 adds a nullable payout method. See the [upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.15.0/docs/upgrades.md).

## 2.14.0

- The owner dashboard shows **Tautan pembayaran belum tersedia** when an upcoming reservation is missing its Midtrans checkout link. Select the count to open the filtered reservation list, or use the same filter under **Reservasi**.
- Choose **Buat ulang tautan pembayaran** in the reservation details. Once the link is ready, the booking leaves the list and the details stay open so the owner can copy the link. For an expired hold, NexCal checks whether the original slot is still available before creating checkout.
- v2.14.0 uses the v2.13.2 database schema. Clinics can upgrade with their existing bookings, payment links and receipts. [Upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.14.0/docs/upgrades.md)

## 2.13.2

- Clinic owners can choose **Buat ulang tautan pembayaran** in reservation details when v2.13.0 saved a booking without a Midtrans checkout link. NexCal checks the original order and quoted deposit before issuing a link. Reopening the details lets the owner retrieve that link again.
- If a payment hold expired, NexCal checks that the original appointment is still available before reopening it. Existing receipts and the booking ID stay with the reservation. This release keeps the v2.13.1 database schema. [Upgrade guide](https://github.com/ribato22/nexcal/blob/v2.13.2/docs/upgrades.md)

## 2.13.1

- Fix Midtrans Snap checkout in the Docker build. In v2.13.0 the patient form could save a paid service reservation and fail before creating its payment link. New reservations now receive their checkout link.
- A clinic upgrading from v2.13.0 can keep its existing database and receipts. The release rehearsal checks the two receipts on a paid booking and opens checkout from a new patient reservation. [Upgrade guide](https://github.com/ribato22/nexcal/blob/v2.13.1/docs/upgrades.md)

## 2.13.0

- Clinic owners can use **Cek status Midtrans** in a reservation's payment details when a patient has paid and the receipt is missing. NexCal checks the order and amount with the clinic's merchant account. DANA payments can be checked with the Transaction ID from Midtrans. A verified payment on a cancelled booking goes to review and preserves the replacement patient's appointment. [Payment guide](https://github.com/ribato22/nexcal/blob/v2.13.0/README.md#check-a-midtrans-payment)
- In a Midtrans Sandbox check, the owner recovered a Rp175,000 bank-transfer deposit before any callback reached NexCal. The callback test replayed Midtrans's original signed Get Status response locally three times. With a Rp175,000 cashier settlement, the booking showed Rp350,000 paid, Rp0 due and the two original receipts.
- Under **Reservasi**, staff can select **Pengingat perlu diperiksa** and **Hari ini dan besok** to find failed WhatsApp reminders across the two clinic dates. The list shows the next step for each reminder. If delivery is uncertain, check the MultiWA history before contacting the patient. [Reminder guide](https://github.com/ribato22/nexcal/blob/v2.13.0/docs/reminder-pilot.md)
- v2.13.0 uses the same PostgreSQL schema as v2.12.0. The upgrade guide includes a rehearsal that checks receipt IDs, amounts and dates, and a rollback that retains bookings and payments accepted after the upgrade. [Upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.13.0/docs/upgrades.md)

## 2.12.0

- Owners can reschedule a visit with an active practitioner from **Reservasi**. The patient's link, deposit and remaining rescheduling allowance stay with the booking.
- The Linux amd64 image includes `scripts/check-public-https.mjs`. Operators can use it from outside the clinic network to check public HTTPS, database readiness, and the Google Calendar and Midtrans callback URLs. [Public HTTPS guide](https://github.com/ribato22/nexcal/blob/v2.12.0/docs/public-https.md)
- An operator with terminal access to the application host can run `node prisma/recover-owner.mjs` in the app container to recover an active owner's password. Recovery ends that owner's earlier sessions and retains the clinic's bookings and receipts. [Owner recovery guide](https://github.com/ribato22/nexcal/blob/v2.12.0/docs/owner-recovery.md)
- Upgrading from v2.11.0 adds a session version to each account. The upgrade rehearsal checks that a paid Rp350,000 booking keeps its two original Rp175,000 receipts through migration, repeated payment callbacks and an application restart. [Upgrade and rollback guide](https://github.com/ribato22/nexcal/blob/v2.12.0/docs/upgrades.md)

## 2.11.0

- Owners can deactivate a practitioner or receptionist in **Tim Staf**. Former staff lose account access. Owners and receptionists can find upcoming visits with a deactivated practitioner, and the clinic keeps appointment history, balances and receipts. Existing accounts stay active when the database migration runs.
- After a patient agrees, an owner or receptionist can use **Alihkan kunjungan** to move an upcoming visit to an available practitioner offering a matching service. The booking link, deposit and outstanding balance follow the visit. A slot conflict leaves the original appointment in place. The clinic can see who recorded the transfer.
- Receipt reports preserve the practitioner and service assigned when each payment was collected. Upgrading from v2.10.0 assigns existing receipts to the practitioner and service on their booking and preserves both payment IDs and the cashier method. [Upgrade and rollback guide](docs/upgrades.md)
- Operators can run `sh scripts/check-backup.sh BACKUP_DIRECTORY` on a recovery host to verify the latest completed backup's age and checksums. The default maximum age is 26 hours.
- The return-visit study now runs with a receptionist account. Its Chrome rehearsal checks both booking flows at desktop and phone widths when the requested appointment time is already taken.

## 2.10.0

- An owner can create a receptionist account in **Tim Staf**. A receptionist can find and reschedule appointments across the clinic's practitioners. Desk changes preserve the patient's own rescheduling allowance.
- **Reservasi** offers **Hari ini** and **Besok** in the clinic's time zone. Search and status filters apply across all matching appointments, with up to 25 per page.
- Cashiers choose cash or bank transfer when collecting a balance. Receipt reports distinguish money received in cash from transfers and online deposits. Older cashier receipts with no recorded method remain identifiable.
- New source builds check the application's connection to PostgreSQL at `/api/health/ready`. The endpoint returns HTTP 503 during a database outage and HTTP 200 when the connection recovers.
- The public [clinic demo](https://ribato22.github.io/nexcal/) follows a simulated booking from deposit to cashier settlement and links to the sample installation. Self-hosted operators can create a database backup with `sh scripts/backup.sh "$HOME/nexcal-backups"`. [Backup and restore guide](docs/backup-and-restore.md)
- Upgrading from v2.9.0 preserves the original receipt IDs, sources, amounts and dates. Historical cashier receipts retain an unknown payment method. [Upgrade and rollback guide](docs/upgrades.md)

## 2.9.0

- Owners of new clinics can follow **Siap menerima reservasi** to publish a service, set practitioner hours and try an available slot as a patient. The guide closes after the first booking.
- Owners can enable 24-hour WhatsApp reminders through MultiWA. Each patient opts in when booking and can withdraw through the private appointment link. Staff can check reminder status in the reservation detail.
- Cashiers can record a full or partial refund against its original receipt after returning funds. Daily reports show gross receipts, refunds by the date the clinic returned the money, and the amount retained before fees. A refund keeps the original receipt and the cashier’s name.
- A self-hosting operator can verify and restore a backup in a temporary PostgreSQL container with one command, then compare the booking count and dated gross receipts. [Recovery drill](docs/backup-and-restore.md)
- Upgrading from 2.8.0 applies migrations for booking reminders and refunds. Existing bookings keep their receipt records. Back up the database before upgrading and verify the booking and receipt IDs after startup. [Upgrade and rollback guide](docs/upgrades.md)

## 2.8.0

- The booking flow keeps the progress indicator anchored and supports keyboard date selection and reduced motion. The staff workspace includes a mobile navigation drawer and a breakdown of Midtrans and cashier receipts.
- Staff can preview the online charge and the remaining cashier balance while editing a service. The preview follows the clinic payment configuration and the same whole-rupiah calculation as patient booking.
- In the daily receipt report, staff can download a CSV across all pages with one row per receipt, a timestamp with its UTC offset and a numeric gross amount in IDR. Each download checks the current staff role and clinic membership.
- The Linux amd64 image uses the existing 2.7.0 database schema. See the [upgrade guide](docs/upgrades.md) to switch versions and verify the receipt totals.

## 2.7.0

- Patients can choose from the three nearest available slots. Before confirmation, the patient sees the amount due now and the remaining cashier balance. If the clinic changes the quoted price, the patient can review the new amount before booking.

- The Buku Janji interface brings the public booking page, patient portal, cashier, dashboard and receipt report into one workflow. A booking keeps individual Midtrans and cashier receipts with their amounts and payment times. Owners can review older payments before collecting a balance.
- Midtrans settings validate the selected environment. NexCal verifies signed notifications with Midtrans and records a verified payment once, including deposits followed by cashier settlement.
- New pending Midtrans checkouts release an unpaid appointment slot when the payment hold expires. Late verified receipts remain visible for staff review.
- A self-hosted clinic can create its first owner on an empty installation, configure its scheduling time zone and rehearse a PostgreSQL restore. CI builds and exercises the versioned Linux amd64 container before publishing it to GHCR.
- Practitioners can share a private availability feed. Patients can download a confirmed booking to their calendar, and clinic owners can send signed booking webhooks. New managed Google appointments follow reschedules and cancellations. Their event titles omit patient and service details. Older Google events without a stored event ID require manual changes.

For the image, database migration and historical receipt review, see the [upgrade and rollback guide](docs/upgrades.md).

## 2.6.0

Practitioners can import busy periods from an external Outlook or ICS calendar. The booking flow checks these periods when offering and reserving time slots. [v2.6.0 release](https://github.com/ribato22/nexcal/releases/tag/v2.6.0)

## 2.5.0

Virtual services can use Google Meet. The patient portal supports appointment management, and clinic owners can configure integrations from the admin area. [v2.5.0 release](https://github.com/ribato22/nexcal/releases/tag/v2.5.0)
