DAFZZ-TOOLS + BOT MULTI-PLATFORM
================================

Katalog website memiliki 401 entri: 300 tools browser, 50 Bot Commands, 25 AI Tools, 25 Local Tools, dan satu AI unggulan. Menu bot per platform telah disesuaikan: TikTok 420 perintah/8 kategori, WhatsApp 450/8, dan Telegram 450/8. Rincian komposisi dan batasan tersedia di README.md dan QA-REPORT.txt.

Bot Commands dan Local Tools diproses melalui handler chat. AI Tools memerlukan provider AI aktif. 300 tools browser dijalankan melalui halaman website /run dan hasilnya dapat dikirim kembali ke chat asal melalui URL sesi/unduhan.

PERINTAH TAMBAHAN
- WhatsApp/Telegram: .setprofile, .profile, .tts, .pin, .afk, .back, .report, dan perintah chat lain sesuai menu.
- TikTok: hanya perintah tambahan yang cocok dengan Bridge teks. .pin menampilkan tautan pencarian Pinterest.
- WhatsApp/Telegram masing-masing memiliki 25 perintah grup. Perintahnya berbeda sesuai dukungan API tiap platform.
- Menu .menu memakai hiasan teks tanpa emoji. WhatsApp/Telegram mengirim gambar og-preview.png di atas caption; TikTok mengirim teks saja.

TikTok Bridge pihak ketiga hanya mendukung DM teks satu lawan satu pada percakapan yang telah ada. Bridge tidak mendukung grup atau kirim/terima lampiran media. Karena itu perintah media dan grup tidak ditampilkan pada menu TikTok.

.setprofile menyimpan nama, umur, dan bio yang diisi sendiri. Foto profil akun WhatsApp/Telegram tetap harus diganti manual melalui pengaturan aplikasi. .tts membutuhkan layanan TTS eksternal serta koneksi platform. Aksi moderasi grup membutuhkan izin admin.

Command Tester tersedia di /bot. Tes grup berjalan dry-run dan tidak mengubah grup asli. Pengujian langsung tetap harus dilakukan sesudah akun dan token platform dikonfigurasi.

Untuk instalasi, bridge TikTok, panel admin, AI fallback, domain HTTPS, dan halaman download, baca README.md.
