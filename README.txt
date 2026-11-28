DAFZZ-TOOLS + BOT MULTI-PLATFORM
================================

Katalog tools.json memiliki 401 entri: 300 tools browser, 50 Bot Commands, 25 AI Tools, 25 Local Tools, dan satu AI unggulan. Karena entri unggulan Chat AI menggunakan handler .ai yang sama dengan Bot Command .ai, terdapat 400 nama perintah katalog yang unik. Menu bot per platform: TikTok 420 perintah/8 kategori, WhatsApp 450/8, Telegram 450/8.

Bot Commands dan Local Tools diproses melalui handler chat. AI Tools dijalankan melalui handler AI dan memerlukan provider aktif. 300 tools browser dijalankan melalui halaman website /run; bot membuat sesi dan mengirim tautan untuk melanjutkan pemrosesan di browser. Hasil dapat kembali ke chat bila URL publik HTTPS dan penyimpanan server telah dikonfigurasi.

MENU
- .menu menampilkan delapan kategori dengan bingkai teks Unicode. WhatsApp/Telegram mengirim og-preview.png di atas caption; TikTok Bridge mengirim teks saja.
- .menu 1 sampai .menu 8 menampilkan semua perintah kategori, deskripsi, dan contoh penggunaan.
- WhatsApp/Telegram: kategori GROUP memuat 25 perintah masing-masing.
- TikTok Bridge hanya mendukung DM teks satu lawan satu. Kategori GROUP tetap tampil sebagai penjelasan batas dukungan; aksi grup TikTok tidak tersedia.

PERINTAH TAMBAHAN
- Semua platform: .ping, .runtime, .id, .calc, .echo, .upper, .lower, .alive, dan .pin.
- WhatsApp/Telegram: .setprofile, .profile, .tts, .afk, .back, dan .report.
- .setprofile menyimpan nama, umur, dan bio yang diisi sendiri. Foto profil akun platform tetap harus diganti manual melalui pengaturan aplikasi.
- .tts mengambil audio dari layanan TTS eksternal lalu mengirim melalui konektor WhatsApp/Telegram. Ketersediaan endpoint dan pengiriman live perlu diuji setelah akun terhubung.
- Aksi moderasi grup membutuhkan izin admin bot sesuai tindakan.

COMMAND TESTER
Tersedia di /bot dengan tampilan percakapan yang seirama dengan Chat AI. Pilih platform dan mode SIMULASI atau LIVE, lalu kirim perintah berawalan titik. Simulasi tidak mengubah akun/grup. Perintah yang memerlukan provider, API eksternal, koneksi, atau URL publik akan ditandai dan harus diuji setelah konfigurasi.

Untuk instalasi, konfigurasi bridge TikTok, panel admin, AI fallback, domain HTTPS, dan halaman download, baca README.md. Jalankan npm test dan npm run check sebelum deploy.
