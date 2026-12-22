# Back up and restore a NexCal installation

The production Compose stack stores appointments, payment receipts, users and organization settings in PostgreSQL 16. A custom-format PostgreSQL archive captures a consistent snapshot while NexCal is running. Store a copy on a different host. Your backup interval determines how much recent activity you may need to reconcile after a failure.

Jalankan perintah dari direktori instalasi NexCal di Linux, atau di WSL dengan integrasi Docker Desktop. Gunakan akun sistem yang menjalankan Compose untuk klinik tersebut.

## Back up the running clinic

Untuk instalasi standar yang memakai `docker-compose.prod.yml` dan `.env` di direktori saat ini, jalankan satu perintah. Klinik bisa tetap menerima reservasi selama PostgreSQL mengambil snapshot.

```sh
sh scripts/backup.sh "$HOME/nexcal-backups"
```

Jika instalasi masih memakai checkout tag `v2.9.0`, [unduh skrip backup dari tag v2.10.0](https://github.com/ribato22/nexcal/raw/refs/tags/v2.10.0/scripts/backup.sh) dan simpan di luar checkout. Jalankan skrip dari direktori instalasi dengan path lengkap ke salinan tersebut. Skrip dapat dipakai dengan image v2.9.0.

Untuk instalasi dengan nama proyek, file lingkungan, atau file Compose khusus, teruskan opsi yang sama seperti saat menjalankan klinik. Contoh ini mencadangkan proyek demo bernama `nexcal-demo`.

```sh
sh scripts/backup.sh "$HOME/nexcal-backups" -p nexcal-demo --env-file .env -f docker-compose.prod.yml -f docker-compose.image.yml
```

Saat berhasil, skrip mencetak lokasi direktori privat berisi `clinic.dump`, `backup-started-at.utc` dan `SHA256SUMS`. Salin seluruh direktori, termasuk `series-history.v1`, `operations-history.v1` dan `midtrans-history.v1` jika skema mendukungnya. Setiap eksekusi membuat direktori baru. Jika database tidak dapat dibaca atau arsip gagal diperiksa, perintah berakhir dengan kode galat. Gunakan uji pulih untuk memastikan arsip dapat dipakai.

**Urutan pembaruan untuk instalasi lama.** Penarik SSH lama menolak berkas tambahan di manifest. Aplikasi dan penerima laporan lama menolak kolom baru. Klinik v2.35.0 dapat memakai pemeriksaan Midtrans tanpa migrasi database.

1. Jika memakai laporan untuk pemilik, perbarui aplikasi klinik dan `pull-recovery-health.py` sebelum mengirim laporan baru.
2. Di server pemulihan, perbarui `pull-backups.py`, `check-backup.sh`, `weekly-restore.py`, `restore-drill.sh` dan `report-recovery-health.py` jika digunakan. Pasang `series-history.sql`, `operations-history.sql` dan `midtrans-history.sql` di samping `restore-drill.sh`.
3. Di server klinik, perbarui `check-backup.sh` dan `backup.sh`. Letakkan ketiga berkas SQL yang sama di samping `backup.sh`. Perbarui izin baca akun SFTP seperti contoh di bawah.
4. Buat dan salin cadangan baru. Setelah uji pulih menunjukkan **isi terverifikasi** untuk DP, WhatsApp dan Midtrans, aktifkan `--require-operations-history --require-midtrans-history` pada [jadwal mingguan](#jadwalkan-uji-pulih-mingguan).

Untuk menjadwalkan backup harian pukul 02.00 menurut waktu server, sesuaikan path berikut lalu masukkan ke crontab akun operator. Sertakan opsi Compose instalasi Anda bila diperlukan.

```cron
0 2 * * * cd /srv/nexcal && sh scripts/backup.sh /srv/nexcal-backups
```

Keep the archive, UTC timestamp and checksums together in encrypted storage with access restricted to your recovery operators. The archive contains private patient details, management links, password hashes and integration credentials stored in the database. Keep a separate protected copy of the deployment environment file, secret-manager entries and the deployed NexCal revision or image digest. Custom PostgreSQL roles and grants managed outside the stock Compose installation also need their own recovery record.

## Ambil cadangan otomatis lewat SSH

Server klinik membuat cadangan dengan `backup.sh`. Server pemulihan mengambil direktori cadangan yang sudah selesai lewat SFTP dan menyimpannya di penyimpanan milik server pemulihan. Contoh ini menggunakan Linux, Python 3.8 atau lebih baru, klien OpenSSH, dan cron. Siapkan satu direktori tujuan privat per klinik.

**Di server klinik**, sediakan akun SFTP khusus dengan akses baca ke direktori cadangan yang diekspor. `backup.sh` membuat direktori dan berkas privat. Pastikan akun pembaca dapat menelusuri direktori induk serta membaca seluruh berkas setiap cadangan baru. Jika akun pembuat dan pembaca berbeda, berikan izin baca khusus akun pembaca saat menerbitkan setiap cadangan. Contoh berikut memakai ACL Linux, akun pembaca `nexcal-backup-read`, dan direktori induk yang sudah ada. Berikan izin menelusuri direktori leluhur bila diperlukan.

```sh
setfacl -m u:nexcal-backup-read:rx /srv/nexcal-backups
snapshot=$(sh scripts/backup.sh /srv/nexcal-backups) &&
  setfacl -m u:nexcal-backup-read:r-- "$snapshot/clinic.dump" "$snapshot/backup-started-at.utc" "$snapshot/SHA256SUMS" &&
  { [ ! -f "$snapshot/series-history.v1" ] || setfacl -m u:nexcal-backup-read:r-- "$snapshot/series-history.v1"; } &&
  { [ ! -f "$snapshot/operations-history.v1" ] || setfacl -m u:nexcal-backup-read:r-- "$snapshot/operations-history.v1"; } &&
  { [ ! -f "$snapshot/midtrans-history.v1" ] || setfacl -m u:nexcal-backup-read:r-- "$snapshot/midtrans-history.v1"; } &&
  setfacl -m u:nexcal-backup-read:rx "$snapshot"
```

Jalankan bagian pembuatan cadangan dan pemberian izin berkas dalam jadwal pencadangan klinik. Untuk akun yang dikhususkan bagi SFTP, pengelola SSH dapat menggunakan `ForceCommand internal-sftp -R` dan `DisableForwarding yes` di blok `Match User` akun tersebut. Daftarkan kunci publik akun penarik pada server klinik. [Opsi SFTP baca-saja](https://man.openbsd.org/sftp-server.8) · [Konfigurasi akun OpenSSH](https://man.openbsd.org/sshd_config)

**Di server pemulihan**, gunakan akun lokal pengelola cadangan. Contoh memakai akun `nexcal-recovery` yang sudah dibuat. Simpan kunci privat khusus di akun ini dan daftarkan kunci host server klinik di `~/.ssh/known_hosts` setelah mencocokkan sidik jarinya dengan pengelola klinik. Tetapkan alias pada `~/.ssh/config` milik akun yang sama, misalnya:

```sshconfig
Host nexcal-klinik
    HostName klinik.example.org
    User nexcal-backup-read
    IdentityFile ~/.ssh/id_ed25519_nexcal
    IdentitiesOnly yes
```

Dari checkout yang memuat [skrip penarik](../scripts/pull-backups.py), pasang skrip lalu uji satu kali sebagai pengguna yang akan menjalankan cron. Ganti nama akun, alias, dan jalur sesuai instalasi. Jalur sumber adalah jalur yang terlihat dari sesi SFTP.

```sh
sudo install -D -m 0755 scripts/pull-backups.py /usr/local/lib/nexcal/pull-backups.py
sudo install -m 0755 scripts/check-backup.sh /usr/local/lib/nexcal/check-backup.sh
sudo install -d -m 0700 -o nexcal-recovery /srv/cadangan/klinik
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/pull-backups.py nexcal-klinik /srv/nexcal-backups /srv/cadangan/klinik
sudo -Hu nexcal-recovery /bin/sh /usr/local/lib/nexcal/check-backup.sh /srv/cadangan/klinik
```

Pada Debian atau Ubuntu dengan layanan cron aktif, sesuaikan [contoh jadwal penyalinan](../deploy/cron/nexcal-backup-pull), lalu pasang berkas tersebut di server pemulihan:

```sh
sudo install -m 0644 deploy/cron/nexcal-backup-pull /etc/cron.d/nexcal-backup-pull
```

Jadwal contoh berjalan pada menit 17 dan 47 setiap jam. Jika koneksi terputus, salinan lengkap sebelumnya tetap tersedia. Pada percobaan berikutnya, pengunduhan arsip yang terputus dimulai dari awal. Salinan baru mendapat nama akhirnya setelah checksum arsip dan waktu pencadangan cocok. Menjalankan perintah lagi mempertahankan salinan yang sudah terbit. Jika satu cadangan rusak, penarik tetap mencoba cadangan berikutnya dan melaporkan kegagalan dengan kode keluar 1.

Penarik juga mengenali arsip lama dengan manifest yang hanya mencantumkan `clinic.dump`. Arsip tersebut dapat dipulihkan, tetapi pemeriksaan usia memerlukan cadangan dengan `backup-started-at.utc`. Jika pemeriksaan mendeteksi kerusakan pada salinan yang sudah terbit, pindahkan direktori yang rusak ke lokasi karantina, lalu jalankan penarik lagi untuk mengambil salinan dengan nama asli.

Gunakan [peringatan cadangan](#peringatan-email-untuk-pengelola) agar pengelola tahu bila salinan terakhir melewati 26 jam. Saat server klinik mati, gunakan direktori di **server pemulihan** sebagai `archive_dir` pada [prosedur pemulihan ke volume baru](#restore-into-a-fresh-volume).

## Pantau usia salinan di host pemulihan

Jalankan pemeriksaan ini dari Linux atau WSL pada host yang menyimpan salinan cadangan. Berikan direktori induk untuk satu klinik dan pertahankan nama direktori buatan `backup.sh` saat menyalin. Selama transfer, gunakan nama sementara berawalan `.partial-` lalu ganti ke nama asli ketika salinan selesai.

```sh
sh scripts/check-backup.sh /srv/cadangan/klinik
```

Perintah membaca cadangan selesai paling baru, mencocokkan checksum arsip dan waktu UTC, lalu mengembalikan kode `0` jika usianya paling lama 26 jam. Batas ini memberi kelonggaran dua jam untuk jadwal harian. Berikan jumlah jam sebagai argumen kedua untuk jadwal lain. Waktu mulai pencadangan tetap menjadi acuan meski salinan baru tiba hari ini.

### Tampilkan status cadangan kepada pemilik

Mulai v2.22.0, pemilik dapat melihat hasil pemeriksaan cadangan di **Kesehatan sistem**. Fitur ini opsional. Tanpa laporan, statusnya **Belum dipantau**. Status cadangan tidak memengaruhi pemeriksaan kesiapan aplikasi.

Contoh berikut memeriksa **cadangan lokal di server klinik**. Buat direktori kosong khusus untuk status di luar direktori arsip. Hanya akun pemeriksa yang boleh menulis ke sana. Jangan gunakan direktori yang berisi arsip, log, atau `.env`.

```sh
install -d -m 0711 "$HOME/nexcal-health"
sh scripts/report-backup-health.sh /srv/nexcal-backups "$HOME/nexcal-health"
```

Skrip memeriksa cadangan terbaru dengan `check-backup.sh` lalu mengganti `backup.json` secara atomik. Laporan hanya berisi hasil pemeriksaan, waktu pemeriksaan, dan waktu mulai cadangan yang lolos verifikasi. Kode keluar `0` berarti sehat. Jika usia melebihi 26 jam, arsip hilang, checksum salah, atau waktu mulai tidak valid, skrip menulis status bermasalah dan keluar dengan kode `1`. Jalankan `sh scripts/check-backup.sh /srv/nexcal-backups` di server untuk melihat penyebabnya.

Tambahkan `NEXCAL_HEALTH_DIR` ke `.env` dengan **path absolut** direktori status, misalnya `NEXCAL_HEALTH_DIR=/home/operator/nexcal-health`. Gunakan juga berkas Compose tambahan saat memperbarui instalasi. Untuk instalasi dari kode sumber, jalankan perintah berikut.

```sh
docker compose -f docker-compose.prod.yml -f docker-compose.health.yml up -d --build --wait
```

Jika memakai image rilis yang sudah tersedia di komputer klinik, gunakan perintah berikut.

```sh
docker compose -f docker-compose.prod.yml -f docker-compose.image.yml -f docker-compose.health.yml up -d --no-build --pull never --wait
```

Kontainer aplikasi hanya mendapat akses baca ke direktori status. Buka **Kesehatan sistem → Periksa lagi** untuk membaca laporan terbaru tanpa memulai ulang kontainer. Tombol ini tidak menjalankan pencadangan atau memeriksa ulang isi arsip.

Jadwalkan pemeriksaan berkala secara terpisah dari proses pencadangan agar tetap berjalan saat pencadangan gagal. Contoh crontab untuk akun yang sama memeriksa setiap jam.

```cron
15 * * * * cd /srv/nexcal && sh scripts/report-backup-health.sh /srv/nexcal-backups "$HOME/nexcal-health"
```

Aplikasi menghitung kembali usia dari **waktu mulai cadangan** meski jadwal pemeriksaan terhenti. Setelah cadangan baru tersedia, jalankan pemeriksaan lagi untuk memperbarui status. Tetap pantau salinan di server pemulihan dan lakukan uji pemulihan mingguan secara terpisah.

### Pantau server pemulihan dari NexCal

Mulai v2.34.0, **Kesehatan sistem** membedakan cadangan lokal, salinan di server pemulihan, dan hasil uji pemulihan mingguan. Hanya pemilik yang dapat membuka halaman ini. Setiap instalasi membaca satu laporan per server. Gunakan direktori dan akun terpisah untuk setiap instalasi klinik.

**1. Siapkan server pemulihan.** Aktifkan [penyalinan SSH](#ambil-cadangan-otomatis-lewat-ssh) dan [uji mingguan](#jadwalkan-uji-pulih-mingguan) terlebih dahulu. Pasang skrip berikut dari versi yang sama, bersama `restore-drill.sh` dan dua berkas SQL yang dipakai uji mingguan.

```sh
sudo install -d -m 0755 /usr/local/lib/nexcal
sudo install -m 0755 scripts/check-backup.sh scripts/report-backup-health.sh scripts/weekly-restore.py scripts/report-recovery-health.py /usr/local/lib/nexcal/
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/report-recovery-health.py /srv/cadangan/klinik /var/lib/nexcal/weekly-restore
```

Perintah terakhir memeriksa checksum salinan terbaru dan membaca catatan uji mingguan. Keluaran hanya memuat status, waktu UTC, dan penanda verifikasi riwayat DP, WhatsApp serta Midtrans. Laporan yang berhasil dibuat tetap dapat berisi hasil uji **Gagal**. Laporan lama tanpa bukti Midtrans ditandai **Riwayat belum terverifikasi**.

**2. Batasi akses laporan.** Gunakan kunci SSH khusus dari akun operator klinik. Pisahkan dari kunci penarik cadangan yang bekerja ke arah sebaliknya. Pada server pemulihan, daftarkan kunci publik itu sebagai satu baris berikut di `authorized_keys` akun `nexcal-recovery`. Ganti bagian kunci contoh. Pastikan hanya administrator yang dapat mengubah skrip yang dijalankan.

```text
restrict,command="/usr/bin/python3 /usr/local/lib/nexcal/report-recovery-health.py /srv/cadangan/klinik /var/lib/nexcal/weekly-restore" ssh-ed25519 KUNCI_PUBLIK_KHUSUS_LAPORAN
```

Di server klinik, cocokkan sidik jari host dengan pengelola server pemulihan dan daftarkan di `~/.ssh/known_hosts`. Tambahkan alias berikut di `~/.ssh/config` akun operator. Ganti nama host dan lokasi kunci sesuai instalasi.

```sshconfig
Host nexcal-laporan
    HostName pemulihan.example.com
    User nexcal-recovery
    IdentityFile ~/.ssh/id_ed25519_laporan
    IdentitiesOnly yes
    StrictHostKeyChecking yes
```

**3. Ambil ringkasan di server klinik.** Buat direktori khusus yang terpisah dari arsip dan laporan lokal. Contoh untuk pengguna `operator` dengan kode aplikasi di `/srv/nexcal`.

```sh
install -d -m 0711 "$HOME/nexcal-recovery-health"
python3 scripts/pull-recovery-health.py nexcal-laporan "$HOME/nexcal-recovery-health"
```

Jadwalkan perintah ini di crontab pengguna yang sama. Contoh ini memeriksa salinan setiap jam. Sesuaikan waktunya dengan kapasitas disk dan ukuran arsip karena setiap pemeriksaan membaca ulang salinan terbaru.

```cron
35 * * * * /usr/bin/python3 /srv/nexcal/scripts/pull-recovery-health.py nexcal-laporan /home/operator/nexcal-recovery-health
```

Tambahkan `NEXCAL_RECOVERY_HEALTH_DIR=/home/operator/nexcal-recovery-health` ke `.env` dengan jalur absolut yang benar. Sertakan berkas Compose tambahan pada setiap pembaruan. Contoh ini memakai image rilis dan kedua laporan. Hilangkan `-f docker-compose.health.yml` jika laporan lokal belum dikonfigurasi.

```sh
docker compose -f docker-compose.prod.yml -f docker-compose.image.yml -f docker-compose.health.yml -f docker-compose.recovery-health.yml up -d --no-build --pull never --wait
```

Kontainer aplikasi hanya membaca direktori ringkasan. Simpan kunci SSH, arsip, `status.json` asli, dan log di luar direktori ini. **Periksa lagi** membaca laporan di disk tanpa membuka koneksi SSH atau menjalankan pemulihan. Sinkronkan jam kedua server.

| Tampilan pemilik | Yang perlu diperiksa |
| --- | --- |
| Belum dipantau / Belum diuji | Periksa pemasangan direktori dan pengambilan laporan pertama. Jalankan uji mingguan jika belum ada hasil. |
| Lewat 26 jam | Umur salinan dihitung dari awal pencadangan, termasuk bila transfer baru selesai. Periksa jadwal dan transfer. |
| Gagal / Terputus | Periksa hasil percobaan terbaru. Waktu lulus sebelumnya tetap terlihat. Ulangi pemulihan setelah memperbaiki penyebabnya. |
| Lewat 8 hari / Riwayat belum terverifikasi | Jalankan uji mingguan terbaru dengan `--require-operations-history --require-midtrans-history`. |
| Laporan tidak masuk / Laporan terlambat | Jika SSH atau validasi gagal, penarik menulis penanda gangguan dan keluar dengan kode 1. Bila penarik berhenti, kedua pemeriksaan jarak jauh memberi peringatan setelah 26 jam tanpa laporan. Periksa SSH, hak tulis dan cron. |
| Salinan valid / Lulus | Checksum salinan cocok dan uji mingguan berhasil dengan verifikasi riwayat. Kedua hasil dapat berasal dari cadangan berbeda. |

### Peringatan email untuk pengelola

Pasang [aturan Monit untuk cadangan NexCal](../deploy/monit/nexcal-backup) di **host pemulihan** agar yang diperiksa adalah salinan yang benar-benar tiba. Contoh untuk Debian atau Ubuntu berikut memakai layanan Monit dan relay email pilihan pengelola. Dari direktori NexCal yang memuat aturan tersebut, jalankan langkah pemasangan awal ini.

```sh
sudo apt-get install monit
sudo install -D -m 0755 scripts/check-backup.sh /usr/local/lib/nexcal/check-backup.sh
sudo install -m 0600 deploy/monit/nexcal-backup /etc/monit/conf-available/nexcal-backup
sudoedit /etc/monit/conf-available/nexcal-backup
```

Ganti `/srv/cadangan/klinik` dengan direktori induk salinan klinik dan `operator@example.invalid` dengan alamat pengelola. Pastikan proses Monit dapat membaca direktori itu. Di `/etc/monit/monitrc`, gunakan pengaturan `set mailserver` milik host. Jika host sudah mempunyai relay SMTP di port 25 pada loopback, contohnya `set mailserver 127.0.0.1 port 25`. Untuk SMTP dengan autentikasi atau antrean pesan saat relay terputus, ikuti [panduan email Monit](https://mmonit.com/monit/documentation/monit.html#ALERT-MESSAGES).

Aktifkan aturan setelah alamat dan relay terisi. `monit -t` memeriksa konfigurasi sebelum layanan memuatnya.

```sh
sudo ln -s /etc/monit/conf-available/nexcal-backup /etc/monit/conf-enabled/nexcal-backup
sudo monit -t && sudo systemctl enable --now monit && sudo systemctl reload monit
```

Monit menjalankan pemeriksaan setiap lima siklus. Jika `set daemon 120`, pemeriksaan dimulai kira-kira setiap sepuluh menit. Cadangan berusia **lebih dari 26 jam** atau dengan checksum yang gagal memicu email **Status failed**. Setelah salinan valid berikutnya tiba dan lolos pemeriksaan, pengelola menerima email **Status succeeded**. Satu gangguan yang berlanjut tidak mengirim email baru di setiap siklus. Jika antarmuka kontrol Monit sudah aktif, `sudo monit status nexcal-backup` menampilkan `status OK` setelah pulih.

Jika cadangan terlambat, periksa kapan pencadangan dan transfer terakhir selesai. Jika checksum gagal, kirim ulang salinan lengkap dari sumber tepercaya atau buat cadangan baru. Status sehat menunjukkan usia dan checksum salinan sudah sesuai. Gunakan uji pulih di bawah untuk memeriksa apakah PostgreSQL bisa memulihkan isinya.

### Pantau ruang disk server pemulihan

Pasang peringatan ini pada host Linux yang menerima salinan SSH. Gunakan Monit dan relay email yang disiapkan pada [langkah sebelumnya](#peringatan-email-untuk-pengelola). Dari checkout NexCal yang memuat aturan ini, tentukan disk tempat salinan disimpan. Jika host juga menjalankan latihan pemulihan, jalankan perintah Docker dengan akun dan konteks Docker lokal yang dipakai latihan.

```sh
findmnt -n -o MAJ:MIN,TARGET --target /srv/cadangan/klinik
docker_root=$(docker info --format '{{.DockerRootDir}}')
sudo findmnt -n -o MAJ:MIN,TARGET --target "$docker_root/volumes"
```

Lakukan pemeriksaan saat disk tujuan terpasang. Kolom `TARGET` menunjukkan titik kait yang harus ditulis pada `with path`, termasuk jika hasilnya `/`. Bandingkan nomor `MAJ:MIN` pada host yang sama. Jika nomornya sama, aktifkan **satu aturan** untuk disk bersama. Jika berbeda, aktifkan juga aturan kedua untuk disk volume Docker. Jika Docker berjalan di host lain, periksa titik kait dan pasang aturan kedua di host tersebut.

1. Salin [aturan disk cadangan](../deploy/monit/nexcal-backup-disk) dan sesuaikan titik kait, alamat email, serta batas ruang bebas. Contoh memakai **15%**. Pilih batas yang memberi waktu untuk menambah kapasitas sebelum transfer berikutnya. Sisakan juga ruang untuk satu basis data hasil pemulihan jika memakai disk bersama.

   ```sh
   sudo install -m 0600 deploy/monit/nexcal-backup-disk /etc/monit/conf-available/nexcal-backup-disk
   sudoedit /etc/monit/conf-available/nexcal-backup-disk
   sudo ln -s /etc/monit/conf-available/nexcal-backup-disk /etc/monit/conf-enabled/nexcal-backup-disk
   ```

2. Untuk disk pemulihan terpisah, ulangi tiga perintah di atas dengan [`nexcal-restore-disk`](../deploy/monit/nexcal-restore-disk) menggantikan `nexcal-backup-disk`. Gunakan titik kait disk volume Docker dan sesuaikan batasnya dengan ukuran basis data setelah dipulihkan.

3. Periksa konfigurasi, muat aturan, lalu lihat status setelah siklus pemeriksaan. Untuk disk pemulihan terpisah, periksa juga `sudo monit status nexcal-restore-disk`.

   ```sh
   sudo monit -t && sudo systemctl reload monit
   sudo monit status nexcal-backup-disk
   ```

Monit memeriksa ruang bebas setiap lima siklus. Pengelola mendapat satu email saat ruang turun di bawah batas dan satu email pemulihan saat kembali mencapai batas. Jika titik kait yang dipantau hilang, Monit mengirim peringatan tersendiri. Saat ruang menipis, periksa pemakaian disk dan tambah kapasitas atau pindahkan salinan ke media yang sudah diverifikasi. Kedua aturan hanya membaca status disk.

## Uji pulih cadangan dengan satu perintah

Dari checkout NexCal di Linux atau WSL, berikan direktori cadangan klinik kepada skrip berikut. Siapkan Docker dengan ruang kosong untuk arsip dan satu salinan basis data yang dipulihkan.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN"
```

Skrip memeriksa SHA-256 dan memulihkan arsip ke PostgreSQL 16 sementara. Ringkasan mencakup seluruh instalasi dan seluruh tanggal. Jumlah kuitansi meliputi kuitansi bertanggal dan entri historis tanpa tanggal. Bruto hanya menjumlahkan penerimaan bertanggal sebelum biaya dan pengembalian dana. Jumlah pengembalian, nominal pengembalian, tutup kas, serta pemeriksaan transaksi susulan ditampilkan jika tersedia dalam arsip.

Waktu mulai pencadangan diambil dari `backup-started-at.utc`, yang ikut diverifikasi. Untuk arsip lama yang hanya menyertakan `clinic.dump` dan `SHA256SUMS`, skrip menampilkan waktu modifikasi berkas. Waktu itu bisa berubah saat berkas disalin.

Untuk memeriksa hasil terhadap catatan yang sudah diketahui, tambahkan jumlah reservasi dan bruto bertanggal dari seluruh cadangan. Contoh berikut mengharapkan satu reservasi dengan DP Rp175.000 dan pelunasan Rp175.000.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN-SIMULASI" 1 350000
```

Anda juga bisa memilih angka yang ingin diperiksa. Ambil nilai pembanding dari catatan klinik untuk waktu pencadangan yang sama. Contoh simulasi ini berisi satu reservasi lunas, dua kuitansi, satu pengembalian Rp175.000, satu tutup kas dengan kekurangan Rp5.000, dan satu pemeriksaan transaksi susulan.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN-SIMULASI" 1 350000 \
  --paid-bookings 1 --receipts 2 --refunds 1 --refund-total 175000 \
  --closings 1 --closing-variance -5000 --reviews 1
```

Setiap opsi dapat dipakai sendiri. Misalnya, `--receipts 2` memeriksa jumlah kuitansi meski nilai bruto pembanding belum diketahui. `--closing-variance` menjumlahkan **selisih asli saat penutupan** (kas fisik dikurangi kas yang diharapkan) dalam rupiah. Nilai negatif berarti kurang. Kekurangan dan kelebihan dari tanggal berbeda bisa saling mengimbangi. Buka **Riwayat tutup kas** untuk melihat selisih tiap tanggal.

Arsip lama menampilkan **tidak tersedia** untuk data yang belum didukung versinya. Jika Anda meminta pembanding untuk data tersebut, atau jika nilainya berbeda, skrip menyebutkan bagian yang gagal dan keluar dengan kode selain nol. Arsip rusak atau kegagalan pemulihan juga menghasilkan kode galat. Latihan ini memakai kontainer baru tanpa akses jaringan, memakai volume tersendiri, dan menghapus keduanya saat selesai. Untuk menyiapkan basis data pengganti yang akan dipakai klinik, ikuti [panduan pemulihan ke volume baru](#restore-into-a-fresh-volume).

### Periksa riwayat penutupan kelebihan bayar

Untuk cadangan mulai v2.20.0, setiap uji pulih otomatis mencocokkan riwayat penutupan dengan kedua kuitansi bertanggal dan pengembalian pada masing-masing reservasi. Uji gagal jika catatan penutupan hilang dari kasus yang sudah lunas, nominalnya tidak cocok, atau kasus kembali terbuka tanpa sengketa baru atau bukti pembatalan. Ringkasan tidak menampilkan isi catatan pemilik. Pada cadangan sebelum v2.20.0, riwayat penutupan ditandai **tidak tersedia**.

Dalam contoh ini pasien sudah membayar Rp350.000 di kasir saat DP Midtrans Rp175.000 masuk. Kedua kuitansi berjumlah Rp525.000. Setelah satu pengembalian Rp175.000, neto menjadi Rp350.000 dan pemilik menutup kasus.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN-SIMULASI" 1 525000 \
  --paid-bookings 1 --receipts 2 --refunds 1 --refund-total 175000 \
  --net 350000 --overpayment-reviews 1 --closed-overpayments 1
```

- `--overpayment-reviews` menghitung seluruh catatan penutupan kelebihan bayar. Opsi `--reviews` tetap menghitung pemeriksaan transaksi susulan pada tutup kas.
- `--closed-overpayments` menghitung kasus yang tetap berstatus **Lunas**. Jika ada sengketa baru dari Midtrans atau reservasi kemudian dibatalkan, riwayat penutupan tetap ada meski status pembayaran berubah.
- `--net` memeriksa penerimaan neto dalam rupiah. Skrip mengurangi bruto bertanggal dengan seluruh pengembalian dalam cadangan. Pengembalian tambahan yang sah mengurangi neto tanpa mengubah angka saat kasus ditutup. Nilai neto bisa negatif.

### Periksa pembayaran setelah reservasi kedaluwarsa

Mulai v2.21.0, uji pulih memeriksa setiap kasus DP atau pembayaran penuh yang masuk setelah reservasi kedaluwarsa. Setelah pemilik menutup peninjauan, reservasi harus tetap **Dibatalkan** dengan satu kuitansi Midtrans bertanggal. Nilai kuitansi, jumlah pengembalian pada kuitansi itu, dan nominal dalam riwayat penutupan harus sama. Neto setiap kasus harus Rp0, termasuk jika klinik mengembalikan dana melalui beberapa transfer.

Contoh berikut memeriksa cadangan dengan satu reservasi kedaluwarsa dan satu DP Rp175.000 yang sudah dikembalikan seluruhnya.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN-SIMULASI" 1 175000 \
  --paid-bookings 0 --receipts 1 --refunds 1 --refund-total 175000 \
  --net 0 --expired-payment-reviews 1 --closed-expired-payments 1
```

`--expired-payment-reviews` menghitung seluruh riwayat penutupan pembayaran terlambat. `--closed-expired-payments` hanya menghitung kasus yang masih berstatus **Dikembalikan**. Sengketa baru dari Midtrans mempertahankan riwayat dan mengurangi jumlah kasus tertutup. Kedua angka ditandai **tidak tersedia** pada arsip sebelum v2.21.0.

Tanpa pembanding pun, uji gagal jika riwayat penutupan hilang dari pembayaran kedaluwarsa yang sudah berstatus **Dikembalikan**, kasus dibuka kembali tanpa sengketa, atau pengembalian salah kuitansi meski total neto klinik cocok.

### Periksa pengembalian setelah pasien membatalkan reservasi

Mulai v2.37.0, uji pulih mingguan juga memeriksa pembayaran Midtrans yang ditutup setelah pasien membatalkan reservasi lewat portal. Perbarui `restore-drill.sh` di server pemulihan sebelum menguji cadangan versi ini. Jadwal mingguan yang sudah ada tetap berlaku.

Untuk setiap penutupan, uji mencocokkan waktu dan alasan pembatalan dengan catatan pemilik. Jika pasien membayar lewat Midtrans, kuitansi Midtrans bertanggal harus sesuai dengan DP atau harga penuh. Seluruh pengembalian pada kuitansi asal harus berjumlah tepat sebesar penerimaan. Jika bukti hilang atau tidak cocok, uji gagal meskipun neto klinik tetap Rp0.

**Riwayat penutupan pembatalan pasien** menghitung seluruh keputusan pemilik untuk kasus ini. **Kasus pembatalan pasien tetap ditutup** hanya menghitung kasus yang masih berstatus **Dikembalikan**. Jika Midtrans melaporkan sengketa baru, catatan penutupan tetap tersimpan. Kedua angka terpisah dari hitungan reservasi kedaluwarsa dan ditampilkan sebagai **tidak tersedia** pada cadangan sebelum v2.37.0.

### Periksa pengembalian setelah klinik membatalkan reservasi

Mulai v2.38.0, perbarui `restore-drill.sh` di server pemulihan sebelum menguji cadangan baru. Uji mingguan memeriksa waktu pembatalan, ID, nama dan peran praktisi atau pemilik yang membatalkan reservasi. Alasan boleh kosong. Menulis alasan yang sama dengan pesan kedaluwarsa tidak mengubah jenis pembatalan.

Setiap penutupan harus memiliki catatan pemilik. Untuk pembayaran Midtrans, uji memeriksa bahwa seluruh pengembalian pada kuitansi Midtrans bertanggal berjumlah tepat sebesar DP atau pembayaran penuh. Jika bukti tidak lengkap, uji gagal meskipun neto klinik Rp0.

**Riwayat penutupan pembatalan klinik** menghitung seluruh keputusan ini. **Kasus pembatalan klinik tetap ditutup** menghitung yang masih berstatus **Dikembalikan**. Sengketa baru mempertahankan riwayat tetapi mengurangi jumlah kasus tertutup. Pembatalan oleh klinik dihitung terpisah dari pembatalan pasien dan reservasi kedaluwarsa. Kedua angka tampil sebagai **tidak tersedia** pada cadangan sebelum v2.38.0.

### Periksa pembatalan setelah DP Midtrans dan pelunasan di kasir

Mulai v2.39.0, gunakan `restore-drill.sh` versi yang sama atau lebih baru di server pemulihan. Jika pasien atau klinik membatalkan reservasi setelah DP Midtrans dan pelunasan di kasir, uji mingguan memeriksa dua kuitansi bertanggal. Nominal Midtrans harus sesuai dengan DP dan nominal kasir harus tepat sebesar sisa tagihan. Catatan penutupan pemilik harus mencakup harga penuh.

Setiap kuitansi harus dikembalikan seluruhnya, termasuk bila pengembalian dilakukan melalui beberapa transfer. Untuk reservasi Rp350.000 dengan DP Rp175.000, masing-masing kuitansi harus mencatat pengembalian Rp175.000. Uji gagal jika satu kuitansi mencatat Rp250.000 dan yang lain Rp100.000 meski neto Rp0. Reservasi kedaluwarsa tetap hanya boleh memiliki satu kuitansi Midtrans.

### Periksa pembatalan setelah pembayaran penuh di kasir

Mulai v2.40.0, perbarui `restore-drill.sh` di server pemulihan untuk memeriksa kasus yang dibayar penuh di kasir tanpa pembayaran daring. Skrip memeriksa bukti pembatalan oleh pasien atau klinik, catatan penutupan pemilik, dan satu kuitansi bertanggal senilai harga layanan. Metode penerimaan harus tunai atau transfer bank. Reservasi boleh mencantumkan besaran DP, tetapi penyedia pembayaran, referensi transaksi daring, tenggat pembayaran, dan waktu kedaluwarsa harus kosong.

Seluruh pengembalian harus tercatat pada kuitansi asal dan jumlahnya harus sama dengan nominal penutupan serta harga layanan. Jika Rp75.000 dari pengembalian Rp350.000 tercatat pada reservasi lain, uji gagal meski neto klinik Rp0. Hasilnya masuk ke hitungan pembatalan pasien atau klinik sesuai pihak yang membatalkan.

### Periksa DP Midtrans setelah pembayaran penuh di kasir

Mulai v2.41.0, gunakan `restore-drill.sh` versi yang sama atau lebih baru. Untuk reservasi Rp350.000 yang dibatalkan setelah pembayaran penuh di kasir, cocokkan riwayat sesuai urutan transaksi.

- Jika pemilik menutup pengembalian kasir sebelum DP masuk, keputusan Rp350.000 tetap tersimpan di `cashier_cancellation_reviews`. Saat DP Rp175.000 masuk, reservasi kembali perlu diperiksa. Setelah DP dikembalikan, penutupan akhir di `expired_deposit_reviews` mencakup kedua kuitansi senilai Rp525.000. Nominal penutupan awal sudah termasuk di dalamnya.
- Jika pemilik menutup kelebihan bayar Rp175.000 sebelum pembatalan, keputusan itu tetap tersimpan di `overpayment_reviews`. Setelah pembatalan dan seluruh pengembalian, penutupan akhir juga harus mencakup Rp525.000.

Uji menolak dua jenis keputusan awal pada reservasi yang sama. Uji juga menolak pengembalian yang salah kuitansi meski neto Rp0. Satu reservasi tetap dihitung sebagai satu kasus pembatalan. Cadangan sebelum v2.41.0 tetap dapat diperiksa tanpa tabel baru.

### Periksa pembatalan saat kasir dan Midtrans sama-sama menerima pembayaran penuh

Mulai v2.42.0, perbarui `restore-drill.sh` di server pemulihan. Jika kasir dan Midtrans masing-masing menerima Rp350.000, uji memeriksa dua kuitansi terpisah dengan bruto Rp700.000. Setelah kasus ditutup, masing-masing kuitansi harus memiliki pengembalian sebesar Rp350.000 dan penutupan akhir harus mencakup Rp700.000. Uji gagal jika Rp75.000 dari pengembalian kasir tercatat pada kuitansi Midtrans meskipun neto tetap Rp0.

Jika pemilik sudah menutup kelebihan bayar sebelum pembatalan atau menutup pengembalian kasir sebelum pembayaran Midtrans masuk, keputusan awal tetap berlaku untuk bagian yang sudah dikembalikan. Satu reservasi tetap dihitung sebagai satu kasus pembatalan.

### Periksa riwayat Midtrans

Mulai v2.36.0, pemeriksaan juga mencakup keputusan pemilik saat menutup kasus tanpa penerimaan, termasuk batas pembayaran, identitas pemeriksa, waktu dan catatan. Perbarui `midtrans-history.sql` di server pemulihan lalu di server klinik sebelum memakai fitur ini. Bukti v2.35.1 tetap berlaku untuk cadangan lama. Berkas bukti tidak memuat nama atau isi catatan.

Mulai v2.35.1, skrip membuat `midtrans-history.v1` dari snapshot yang sama dengan arsip PostgreSQL pada skema v2.35.0 atau lebih baru. Berkas ini hanya memuat jumlah percobaan dan satu sidik jari SHA-256. Pemeriksaan mencakup waktu, urutan, hasil, penanda tinjauan, rincian tagihan dan kuitansi terkait, serta jadwal pemeriksaan yang masih menunggu, termasuk yang belum pernah dijalankan.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN" --require-midtrans-history
```

Uji memakai PostgreSQL terisolasi dan tidak menghubungi Midtrans. Jika isi berbeda, simpan cadangan terakhir yang lulus, periksa sumber, buat salinan baru lalu jalankan kembali uji mingguan. Setelah salinan valid lolos, periksa laporan baru di **Kesehatan sistem**. Jangan membuat pembanding dari arsip yang gagal. Untuk arsip lama, hilangkan opsi ini saat pemeriksaan manual. Hasil **tanpa pembanding** atau **tidak tersedia** tidak membuktikan riwayat cocok.

### Periksa tugas DP dan serah terima WhatsApp

Sejak skrip v2.32.1, `backup.sh` membaca snapshot PostgreSQL yang sama dengan `pg_dump` pada klinik berskema v2.32.0 atau lebih baru. Berkas `operations-history.v1` memuat dua jumlah dan dua sidik jari SHA-256. Nama, nomor telepon, ID dan isi catatan tetap berada di dalam database dan arsip. Setelah pemulihan, skrip menghitung ulang kedua riwayat dan membandingkannya dengan sumber.

| Hasil uji | Yang dihitung | Isi yang ikut diperiksa |
| --- | --- | --- |
| Permintaan cek DP | Permintaan resepsionis | Klinik, reservasi, nominal, status, tenggat, petugas, keputusan dan catatan pemilik, termasuk penutupan DP terlambat yang terkait |
| Serah terima WhatsApp | Peristiwa ambil, lepas dan alih tugas | Urutan peristiwa, reservasi, petugas, masa penanganan, alasan serta hasil tindak lanjut |

Uji gagal jika isi berubah meskipun jumlahnya sama dan checksum arsip cocok. Keluaran menunjukkan riwayat yang berbeda. Simpan salinan terakhir yang lolos, periksa data sumber, lalu buat dan salin cadangan baru. Jangan membuat pembanding dari hasil pemulihan yang gagal. Pembanding tidak mendeteksi kehilangan sebelum snapshot diambil atau penggantian serentak arsip, pembanding dan manifest.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN" --require-operations-history
```

Jika pembanding atau entri manifestnya ada, skrip selalu memeriksa keduanya. Opsi di atas mewajibkan keduanya sekalipun hilang bersamaan. Untuk memeriksa arsip lama secara manual, hilangkan opsi itu. Hasil **tanpa pembanding** berarti data tersedia tanpa bukti dari sumber. **Tidak tersedia** berarti skema lama belum mendukung pemeriksaan ini. Hanya **isi terverifikasi** yang menunjukkan kecocokan, termasuk saat jumlahnya nol.

### Periksa daftar tunggu dan kunjungan berulang

Sejak v2.25.0, perubahan melalui **Kelola seri** tersimpan di tabel `series_changes`. Setelah memulihkan cadangan, buka **Reservasi → Detail reservasi → Riwayat perubahan seri** pada kunjungan yang diubah. Cocokkan waktu asal, waktu baru atau alasan pembatalan, petugas, dan waktu persetujuan. Pada reservasi awal, bandingkan ID kuitansi, sumber, nominal, dan sisa pembayaran dengan catatan sebelum pemulihan. Cadangan v2.24.0 belum memuat tabel riwayat.

`backup.sh` menghitung jumlah dan sidik jari SHA-256 seluruh perubahan seri dari snapshot PostgreSQL yang juga dibaca oleh `pg_dump`. Berkas `series-history.v1` hanya memuat jumlah dan sidik jari. Uji pulih menghitung ulang keduanya setelah pemulihan. Perubahan nama petugas, alasan pembatalan, persetujuan, identitas atau waktu dapat terdeteksi sekalipun jumlah kunjungan dan checksum arsip cocok. `--series-visits` tetap menghitung kunjungan secara terpisah.

Jika uji gagal, pertahankan cadangan terakhir yang lulus, periksa sumber dan ulangi pencadangan serta penyalinan. Jalankan kembali `run` dan `check` setelah salinan valid berikutnya tiba. Jangan membuat ulang pembanding dari arsip yang gagal. Pemeriksaan membandingkan hasil pemulihan dengan sumber pada waktu pencadangan. Data yang sudah hilang sebelumnya atau perubahan serentak pada arsip, pembanding dan manifest memerlukan bukti lain.

Cadangan sebelum v2.25.0 melaporkan **tidak tersedia**. Arsip dengan tabel riwayat tetapi dibuat oleh skrip lama melaporkan **tanpa pembanding**. Setelah memastikan seluruh cadangan baru memiliki pembanding, tambahkan `--require-series-history` di akhir perintah `restore-drill.sh` atau `weekly-restore.py run` untuk menolak arsip yang kehilangan berkas beserta entri manifestnya. Opsi ini juga menolak arsip lama.

Pada cadangan v2.22.0 atau lebih baru, skrip memeriksa apakah layanan setiap entri daftar tunggu masih terkait dengan klinik yang benar dan data kontak terisi. Untuk reservasi dari daftar tunggu dan kunjungan berulang, skrip juga memeriksa petugas serta waktu persetujuan. Setiap kunjungan dalam seri harus merujuk ke reservasi asal pasien di klinik yang sama dan memiliki tanggal awal. Kunjungan yang belum pernah dipindahkan harus tetap pada tanggal itu. Alih praktisi, perubahan tanggal yang tercatat, dan pembatalan tetap sah.

Untuk cadangan mulai v2.23.0, skrip v2.23.1 mencocokkan riwayat penanganan dengan entri, klinik, jam, petugas, dan peristiwa terakhir. Tenggat harus berjarak 15 menit dari awal penanganan atau dari saat petugas memilih **Menunggu jawaban**. Tenggat yang sudah lewat tetap sah. Pemulihan tidak memperpanjangnya. Riwayat pasien yang sudah keluar dari antrean tetap dihitung.

Salin skrip terbaru ke server pemulihan untuk mengaktifkan pemeriksaan ini. Tidak ada perubahan skema. Pemeriksaan konsistensi berjalan tanpa angka pembanding. Tambahkan `--waitlist-events N` bila jumlah aktivitas saat cadangan dibuat diketahui secara terpisah. Tanpa pembanding, hilangnya seluruh riwayat beserta tautannya bisa terlihat seperti antrean yang belum pernah ditangani. Pada cadangan sebelum v2.23.0, jumlah aktivitas ditandai **tidak tersedia**.

Contoh simulasi ini memiliki dua pasien dalam antrean. Satu reservasi lunas Rp350.000 memiliki tiga kunjungan lanjutan, termasuk satu yang sudah dipindah dan satu yang dibatalkan.

```sh
sh scripts/restore-drill.sh "$HOME/nexcal-backups/NAMA-CADANGAN-SIMULASI" 4 350000 \
  --receipts 2 --net 350000 --waitlist-entries 2 --series-visits 3
```

`--waitlist-entries` menghitung semua entri yang masih tersimpan, termasuk jam yang sudah lewat. `--series-visits` menghitung semua kunjungan lanjutan dalam seri, termasuk yang sudah dibatalkan. Kedua angka ditandai **tidak tersedia** untuk cadangan sebelum v2.22.0. Ringkasan tidak menampilkan identitas pasien.

Tanpa pembanding, uji mingguan memeriksa konsistensi data yang dipulihkan. Untuk mendeteksi entri yang hilang seluruhnya, cocokkan jumlah dengan catatan saat pencadangan. Saat latihan di klinik simulasi, periksa juga urutan pasien dan jam aktual setiap kunjungan.

### Jadwalkan uji pulih mingguan

Di server pemulihan Linux, jadwalkan pemulihan cadangan lengkap terbaru ke PostgreSQL 16 sementara. Pilih waktu setelah penyalinan SSH dan saat ruang disk cukup untuk satu basis data tambahan. Contoh berjalan setiap Minggu pukul 04.15 waktu server. Tetap aktifkan pemeriksaan usia 26 jam agar operator juga mengetahui jika server klinik berhenti mengirim cadangan baru.

Pilih akun lokal yang dapat membaca salinan dan sudah bisa menjalankan Docker untuk latihan. Contoh memakai `nexcal-recovery`. Dari checkout yang memuat fitur ini, pasang skrip dan siapkan lokasi status privat yang berbeda untuk setiap klinik. Untuk Docker rootless, gunakan alamat socket Docker milik akun itu dalam lingkungan cron dan ketika menguji manual.

```sh
sudo install -D -m 0755 scripts/weekly-restore.py /usr/local/lib/nexcal/weekly-restore.py
sudo install -m 0755 scripts/restore-drill.sh /usr/local/lib/nexcal/restore-drill.sh
sudo install -m 0644 scripts/series-history.sql /usr/local/lib/nexcal/series-history.sql
sudo install -m 0644 scripts/operations-history.sql /usr/local/lib/nexcal/operations-history.sql
sudo install -m 0644 scripts/midtrans-history.sql /usr/local/lib/nexcal/midtrans-history.sql
sudo install -d -m 0700 -o nexcal-recovery /var/lib/nexcal/weekly-restore
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/weekly-restore.py run /srv/cadangan/klinik /var/lib/nexcal/weekly-restore
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/weekly-restore.py check /var/lib/nexcal/weekly-restore
```

Jika uji mingguan sudah terpasang, ikuti urutan pembaruan di awal panduan. Perintah `run` meneruskan opsi setelah direktori status ke `restore-drill.sh`. Pasang contoh cron setelah menerima salinan dengan `operations-history.v1` dan `midtrans-history.v1`. Pertahankan `--require-series-history` jika sudah aktif. Hindari angka tetap pada jadwal karena transaksi terus berubah.

Ketika salinan terbaru gagal, `check` melaporkan kegagalan meskipun salinan sebelumnya lolos. Setelah salinan pengganti tiba, ulangi kedua perintah berikut atau tunggu jadwal mingguan. Status kembali sehat setelah salinan terbaru berhasil dipulihkan dan diperiksa.

```sh
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/weekly-restore.py run /srv/cadangan/klinik /var/lib/nexcal/weekly-restore --require-operations-history --require-midtrans-history
sudo -Hu nexcal-recovery /usr/bin/python3 /usr/local/lib/nexcal/weekly-restore.py check /var/lib/nexcal/weekly-restore
```

Periksa hasil percobaan pertama, nama cadangan, waktu UTC dan durasinya. Jika latihan gagal, lihat keluaran perintah `run` untuk pesan dari Docker atau PostgreSQL. Pilih jadwal, akun dan jalur yang sesuai pada [contoh cron](../deploy/cron/nexcal-weekly-restore). Untuk mengaktifkan email, sesuaikan alamat pengelola dan direktori status pada [aturan Monit](../deploy/monit/nexcal-weekly-restore). Gunakan relay SMTP yang sama dengan [peringatan cadangan](#peringatan-email-untuk-pengelola).

```sh
sudo install -m 0644 deploy/cron/nexcal-weekly-restore /etc/cron.d/nexcal-weekly-restore
sudo install -m 0600 deploy/monit/nexcal-weekly-restore /etc/monit/conf-available/nexcal-weekly-restore
sudoedit /etc/monit/conf-available/nexcal-weekly-restore
sudo ln -s /etc/monit/conf-available/nexcal-weekly-restore /etc/monit/conf-enabled/nexcal-weekly-restore
sudo monit -t && sudo systemctl reload monit
```

Monit mengirim peringatan saat latihan gagal atau ketika sudah lebih dari delapan hari sejak keberhasilan terakhir. Jeda satu hari memberi kelonggaran sesudah jadwal mingguan. Jika status kembali sehat setelah latihan berikutnya, pengelola menerima satu email pemulihan. Untuk mengulang setelah memperbaiki penyebabnya, jalankan lagi perintah `run` dan `check` di atas.

## Restore into a fresh volume

**WhatsApp saat pemulihan.** Gunakan aplikasi dengan migrasi `whatsapp_delivery_guard` dan pasang `scripts/backup.sh` dari versi yang sama di komputer pembuat cadangan. Skrip menyimpan struktur tabel penanda tanpa baris aktivasi lokal. Saat aplikasi pertama kali membuka salinan tersebut, NexCal menahan pengingat terjadwal atau yang sedang dikirim serta pesan reservasi WhatsApp yang belum selesai. Persetujuan pengingat pada reservasi aktif dinonaktifkan karena pasien mungkin telah mencabutnya setelah pencadangan. Riwayat pesan terkirim, jadwal, Google Calendar, dan kuitansi tetap tersimpan. Restart biasa tidak menahan pesan yang baru dibuat.

Jika reservasi masih menunggu keputusan pada waktu pencadangan, pesan konfirmasi atau pembatalan pertamanya juga ditahan. Ini termasuk pesan yang dibuat ulang saat masa pembayaran berakhir. Bandingkan jadwal dan persetujuan dengan catatan terbaru serta riwayat MultiWA. Jika ragu, biarkan pesan lama tertahan. Konfirmasi penerima dan minta persetujuan baru sebelum menjadwalkan pengingat baru. Status MultiWA tidak membuktikan pesan sudah dibaca pasien.

Use the same NexCal revision and PostgreSQL major version as the source. Set `archive_dir` to the directory recovered from backup storage. The commands create a new Compose project and start only its database. The source app and its volume continue serving the clinic.

```bash
(
  set -eu
  archive_dir="$HOME/nexcal-backups/REPLACE-WITH-BACKUP-DIRECTORY"
  (cd "$archive_dir" && sha256sum -c SHA256SUMS)
  project="nexcal-recovery-$(openssl rand -hex 12)"
  recovery() { docker compose -p "$project" -f docker-compose.prod.yml "$@"; }
  printf 'Recovery project: %s\n' "$project"
  recovery up -d --wait db
  recovery cp "$archive_dir/clinic.dump" db:/tmp/clinic.dump
  trap 'recovery exec -T db rm -f /tmp/clinic.dump' EXIT
  recovery exec -T db sh -ec '
    pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
      --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" /tmp/clinic.dump
  '
  recovery exec -T db sh -ec '
    psql -X --set=ON_ERROR_STOP=on --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" \
      -c "SELECT count(*) AS bookings FROM bookings" \
      -c "SELECT source, count(*) AS receipts, sum(amount) AS gross_idr FROM payment_receipts GROUP BY source ORDER BY source"
  '
)
```

On a recovery host, provide the protected environment file chosen for that installation to the `recovery` function with `--env-file`. Keep the printed project name to address the recovered volume. The restore applies schema, Prisma migration history and data in one transaction. The target database user becomes the owner of the restored objects.

**Older backups and manual dumps.** A backup made with an older script, a plain `pg_dump`, or a volume copy may contain a live marker or lack the guard table. Before starting the recovered app, use the following commands only on the new, isolated recovery project. Keep the source and all recovered workers stopped at cutover. Use a checkout with the guard migration and build the app or include the matching image override. Set the printed project name and the same environment file as above. If the migration or marker reset fails, leave delivery disabled.

```bash
set -eu
project=REPLACE-WITH-PRINTED-RECOVERY-PROJECT
recovery() { docker compose -p "$project" -f docker-compose.prod.yml "$@"; }
recovery run --rm --no-deps --entrypoint ./node_modules/.bin/prisma app migrate deploy
recovery exec -T db sh -ec 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM public.whatsapp_delivery_guard"'
```

Compare the restored counts and gross receipts with records from the snapshot period. Verify a known booking's payment status, outstanding balance and individual receipts. Before an actual cutover, stop writes to the former deployment and account for any bookings, cashier payments or Midtrans transactions accepted after the snapshot. On the recovery host, start the app using the printed recovery project name so it connects to the restored volume. Use the clinic's public URL and application secrets. Verify owner login, staff visibility and a private booking in the portal before switching traffic. During a rehearsal, keep the recovered data private and payment and messaging integrations disconnected. When the rehearsal is complete, remove its temporary project and volume according to your retention policy.

For a rehearsal, set both `NEXCAL_WEBHOOK_DELIVERY_DISABLED=true` and `NEXCAL_LIFECYCLE_DELIVERY_DISABLED=true` before starting the recovered app. These settings pause outbound webhooks, Google Calendar and WhatsApp delivery, scheduled payment expiry and automatic Midtrans status checks. Opening a patient portal or checking availability still enforces the local payment deadline. At cutover, run only one live installation with delivery enabled. Receivers should remember processed webhook IDs across recovery. Check the messaging provider's history if a restored WhatsApp delivery has an unknown outcome.

## Exercise the procedure with sample data

Run the drill from the repository root with Docker, Node.js and the project dependencies installed.

```sh
npx prisma generate
node --import tsx --test tests/backup-restore.integration.test.ts
```

The test restores a paid booking with one Rp175,000 Midtrans receipt and one Rp175,000 cashier receipt into a separate PostgreSQL 16 database. It checks the original timestamps, Rp350,000 gross, refund, Rp5,000 drawer shortage and recorded review. It also checks receipt constraints, access to the report, and how the command handles older schemas and mismatched counts.

Separate snapshots cover an overpayment and two expired bookings. The drill checks the original review, receipt and refund records after the source database stops. It rejects a misplaced refund even when the clinic still shows Rp0 net across both expired bookings.

The schedule fixture includes a waiting list, a visit booked from the queue, and three weekly visits. The drill accepts an in-clinic transfer and a cancelled visit. It rejects missing consent, an absent source, a changed date without a recorded move, and waiting patients linked to the wrong clinic.

## Rehearse full clinic recovery before a release

The weekly drill restores a clinic backup into isolated PostgreSQL. The release test starts the full application using disposable, simulated data with outbound delivery disabled. It requires no patient data or live payment credentials. CI runs it on pull requests and on `main`, then repeats it on the tagged image before publication. A failure blocks the release.

From the repository root, use Docker Compose, Node.js 22, Chrome, OpenSSL and a POSIX shell. The following commands build a local image for the rehearsal.

```sh
npm ci --ignore-scripts
docker pull postgres:16-alpine
docker build -t nexcal:recovery-test .
NEXCAL_SMOKE_IMAGE=nexcal:recovery-test node --test tests/clinic-recovery.docker.test.mjs
```

The test backs up the simulated clinic, stops the source, and restores the backup into an empty PostgreSQL 16 volume in a second Compose project. It verifies owner and receptionist sign-in and opens the original HTTPS patient link in a fresh browser session without signing in.

The first booking expired and another patient took the slot. The first patient’s late Rp175,000 deposit was fully refunded, leaving one receipt, one refund and Rp0 net. The second patient paid Rp350,000 at the cashier before a late Rp175,000 deposit arrived. Returning that deposit left two receipts, one refund and Rp350,000 net. The test replays two signed notifications per booking against the local Midtrans callback. Both cases must stay closed and the second patient must keep the slot.

A separate appointment has two waiting patients and three weekly follow-ups. The patient moves one visit to another day at 11.00 and cancels the second. After restoration, the test checks queue order, staff consent records, available slots, the preview at the desk, and the unchanged third visit. The original appointment must remain paid with one Rp175,000 Midtrans receipt and one Rp175,000 cashier receipt, even after replaying its notification twice. The three follow-ups have no receipts.

On v2.23.0 the Docker rehearsal also includes a third waiting patient for a separate opening at 11.30. The owner starts a contact and records **Menunggu jawaban**. Restoration must preserve both events, the operator and the original deadline. The second operator cannot call or confirm while that assignment is active. The deadline keeps running during an outage. After a real recovery, refresh the queue and check the latest activity before resuming calls.
