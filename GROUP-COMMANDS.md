# DAFZZ Bot — Perintah Grup

Perintah grup tersedia pada WhatsApp dan Telegram. Tambahkan bot ke grup; untuk tindakan moderasi, jadikan bot admin dan berikan izin yang diperlukan.

| Perintah | Fungsi |
|---|---|
| `.groupmenu` | Daftar perintah grup |
| `.groupinfo` | Info grup |
| `.admins` | Daftar admin |
| `.members` | Jumlah anggota |
| `.welcome on/off` | Aktif/nonaktif sambutan anggota baru |
| `.setwelcome teks` | Atur template sambutan; `{user}` dan `{group}` didukung |
| `.goodbye on/off` | Aktif/nonaktif pesan anggota keluar |
| `.setgoodbye teks` | Atur template pesan keluar; `{user}` didukung |
| `.antilink on/off` | Hapus pesan berisi tautan (izin bot admin diperlukan) |
| `.antispam on/off` | Aktif/nonaktif pembatasan spam sederhana |
| `.antiflood on/off` | Aktif/nonaktif pembatasan pesan bertubi-tubi |
| `.slowmode detik` | Simpan konfigurasi slow mode; penerapan otomatis bergantung platform |
| `.setrules teks` | Simpan peraturan grup |
| `.rules` | Tampilkan peraturan grup |
| `.linkgroup` | Ambil tautan undangan bila API mengizinkan |
| `.tagall` | Tag semua anggota (WhatsApp; bergantung metadata grup) |
| `.hidetag` | Kirim pengumuman dengan mention tersembunyi (WhatsApp) |
| `.poll Pertanyaan \| Opsi 1 \| Opsi 2` | Buat polling |
| `.close` / `.open` | Batasi/buka kirim pesan grup |
| `.kick` | Keluarkan anggota; balas pesan target atau sertakan ID |
| `.promote` / `.demote` | Jadikan/cabut admin; balas pesan target atau sertakan ID |
| `.mute` / `.unmute` | Batasi/buka izin kirim anggota (Telegram) |

## Batasan platform

- Telegram Bot API tidak menyediakan daftar lengkap semua anggota grup untuk tag massal. Karena itu `.tagall` dan `.hidetag` tidak dapat bekerja seperti di WhatsApp.
- WhatsApp tidak menyediakan pembatasan pesan individual yang setara dengan Telegram; `.mute` dan `.unmute` belum tersedia di WhatsApp.
- `.slowmode` menyimpan pengaturan, tetapi pembatasan interval otomatis belum diterapkan.
- Moderasi membutuhkan bot admin dan hak API yang sesuai. Bot tidak dapat menghapus atau mengubah pesan jika platform menolak izinnya.
- TikTok tidak memiliki menu grup karena Bridge yang digunakan tidak menyediakan fitur grup.
