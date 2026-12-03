# Memulihkan akses pemilik klinik

Jika pemilik kehilangan kata sandi, operator yang mengelola server dapat menggantinya dari kontainer aplikasi. Mulai v2.12.0, image NexCal menyertakan `prisma/recover-owner.mjs`. Jalankan perintah berikut dari direktori instalasi berbasis image.

```sh
docker compose -f docker-compose.prod.yml -f docker-compose.image.yml exec app node prisma/recover-owner.mjs
```

Gunakan proyek, file Compose, dan opsi lingkungan yang sama dengan aplikasi yang sedang melayani klinik. Masukkan email persis seperti yang terdaftar pada akun pemilik aktif, termasuk huruf besar dan kecil. Ketik kata sandi baru dua kali ketika diminta. Input kata sandi disembunyikan. Gunakan minimal 12 karakter dan maksimal 72 byte UTF-8.

Setelah perintah berhasil, buka halaman masuk klinik dan gunakan kata sandi baru. Sesi NexCal yang sebelumnya terbuka untuk pemilik tersebut akan meminta login pada akses berikutnya. Jika pemilik sedang menyambungkan Google Calendar ketika pemulihan dilakukan, mulai ulang proses penyambungan. Kalender yang sudah terhubung sebelumnya tetap dapat digunakan.

Untuk menjalankan dari pengelola rahasia, alirkan satu objek JSON dengan properti `email` dan `password` melalui stdin ke `docker compose -f docker-compose.prod.yml -f docker-compose.image.yml exec -T app node prisma/recover-owner.mjs --stdin`. Gunakan pipa dari pengelola rahasia agar nilai kata sandi tidak tersimpan di riwayat terminal.
