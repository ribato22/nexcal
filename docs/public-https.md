# Pasang NexCal pada domain klinik

Contoh ini memakai server Linux dengan Docker Compose dan Caddy sebagai layanan pada host. Ganti `reservasi.example.org` dengan domain klinik. NexCal melayani aplikasi dari akar domain. Gunakan subdomain tersendiri jika situs klinik sudah memakai domain utama.

## Hubungkan domain dan aplikasi

1. Arahkan DNS A ke IPv4 publik server. Jika memakai AAAA, pastikan alamat IPv6 itu juga menjangkau server. Izinkan koneksi masuk ke Caddy pada port TCP 80 dan 443.
2. Dari direktori instalasi NexCal, buka berkas lingkungan yang dipakai Compose. Untuk instalasi baru, ikuti [panduan pemasangan](../README.md#self-hosting-guide) hingga berkas ini tersedia. Atur tiga nilai berikut.

   ```dotenv
   NEXT_PUBLIC_APP_URL=https://reservasi.example.org
   APP_BIND_ADDRESS=127.0.0.1
   APP_PORT=3000
   ```

3. Terapkan konfigurasi pada aplikasi. Untuk instalasi berbasis image, jalankan perintah berikut dari proyek Compose klinik. Jika instalasi memakai nama proyek atau `--env-file` khusus, gunakan opsi yang sama. Untuk build dari source, pakai file Compose produksi dan opsi `--build` seperti saat menginstal.

   ```sh
   docker compose -f docker-compose.prod.yml -f docker-compose.image.yml up -d --wait app
   ```

4. Tambahkan blok berikut ke `/etc/caddy/Caddyfile` pada host. Sesuaikan `127.0.0.1:3000` jika `APP_PORT` berbeda. Caddy mengurus sertifikat publik untuk domain tersebut. [Pemasangan Caddy](https://caddyserver.com/docs/install) · [Reverse proxy dengan HTTPS](https://caddyserver.com/docs/quick-starts/reverse-proxy)

   ```caddyfile
   reservasi.example.org {
       reverse_proxy 127.0.0.1:3000
   }
   ```

   ```sh
   sudo caddy validate --config /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

Jika klinik sudah menjalankan reverse proxy pada host, arahkan domain HTTPS ke upstream yang sama melalui proxy tersebut. Teruskan seluruh path aplikasi serta informasi host dan protokol asal. Biarkan NexCal mengatur login pada halaman admin. Rute readiness, callback Google, dan notifikasi Midtrans harus dapat dijangkau langsung dari luar.

## Periksa pemasangan dan salin alamat integrasi

Untuk menguji akses dari jaringan luar, jalankan image v2.19.1 dari komputer Linux amd64 dengan Docker. Ganti domain dengan alamat klinik. Perintah ini menjalankan pemeriksa HTTPS sebagai proses tunggal.

```sh
docker run --rm --entrypoint node ghcr.io/ribato22/nexcal:2.19.1 \
  scripts/check-public-https.mjs https://reservasi.example.org
```

Jika komputer tersebut sudah memiliki checkout v2.19.1 dan Node.js 22 atau lebih baru, jalankan skrip langsung dari direktori proyek.

```sh
node scripts/check-public-https.mjs https://reservasi.example.org
```

Jika kode keluar `0`, sertifikat TLS diterima, readiness melaporkan basis data siap, callback Google memakai origin yang diharapkan, dan endpoint Midtrans memberikan identitas webhook NexCal. Tiga permintaan menggunakan GET tanpa sesi. Cocokkan kedua alamat yang tercetak dengan pengaturan penyedia.

| Tempat memasukkan alamat | Contoh hasil |
|---|---|
| Google Cloud → OAuth client berjenis Web application → Authorized redirect URIs | `https://reservasi.example.org/api/gcal/callback` |
| Midtrans → Payment Notification URL pada lingkungan Sandbox atau Production yang dipakai klinik | `https://reservasi.example.org/api/payment/callback` |

Google mencocokkan seluruh redirect URI, termasuk skema, host, port dan path. Pada Midtrans, kolom **Payment Notification URL** menerima pemberitahuan server. Kolom **Finish Redirect URL** membawa pasien kembali ke situs. Simpan pengaturan penyedia, lalu gunakan akun simulasi untuk menguji persetujuan Google atau pembayaran Sandbox secara terpisah. [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Notifikasi Midtrans](https://docs.midtrans.com/docs/https-notification-webhooks)

Jika pemeriksaan melaporkan perbedaan origin, jalankan pemeriksa bawaan image dari kontainer aplikasi klinik. Perintah ini juga membandingkan domain dengan `NEXT_PUBLIC_APP_URL` di lingkungan kontainer. Terapkan kembali konfigurasi Compose sesudah memperbaiki nilainya.

```sh
docker compose -f docker-compose.prod.yml -f docker-compose.image.yml exec app \
  node scripts/check-public-https.mjs https://reservasi.example.org
```

HTTP 503 dari readiness berarti aplikasi belum bisa membaca PostgreSQL. HTML atau pengalihan ke halaman login pada rute pemeriksaan biasanya menunjukkan upstream atau aturan akses proxy perlu diperiksa. Jika pemeriksaan hanya gagal dari jaringan luar, tinjau DNS, firewall, dan sertifikat publik.

## Uji reservasi pada image Docker

Sebelum menerbitkan image, CI memasang klinik kosong, menambahkan layanan gratis dan jam praktik, lalu membuat satu reservasi lewat HTTPS. Tes membuka tautan dari halaman konfirmasi di browser tanpa sesi login, memulai ulang aplikasi, lalu membuka lagi tautan yang sama. Layanan, praktisi, tanggal dan jam harus cocok, dan hanya satu reservasi boleh tercatat.

Untuk mengulang uji di komputer dengan Docker Compose, Chrome, OpenSSL dan dependensi proyek (`npm ci --ignore-scripts`), siapkan image NexCal pilihan serta `postgres:16-alpine` di Docker lokal. Jalankan dari checkout yang memuat tes ini.

```sh
NEXCAL_SMOKE_IMAGE=ghcr.io/ribato22/nexcal:2.19.1 node --test tests/https-first-booking.docker.test.mjs
```

Tes memakai domain dan sertifikat sementara pada komputer penguji. Untuk memeriksa DNS dan sertifikat publik milik klinik, jalankan pemeriksa HTTPS dari jaringan luar seperti dijelaskan di atas.
