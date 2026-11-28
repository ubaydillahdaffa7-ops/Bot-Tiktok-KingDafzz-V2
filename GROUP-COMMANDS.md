# DAFZZ Bot — Perintah Grup

WhatsApp dan Telegram masing-masing memiliki **25 perintah grup**. Tambahkan bot ke grup. Pengaturan grup memerlukan admin grup; tindakan moderasi tertentu juga memerlukan bot menjadi admin dengan izin yang sesuai. Buka daftar dari dashboard menggunakan **`.menu 8`**; alias **`.groupmenu`** tetap tersedia.

## Perintah bersama (21)

| Perintah | Fungsi |
|---|---|
| `.menu 8` / `.groupmenu` | Menampilkan daftar perintah grup |
| `.groupinfo` | Informasi grup; data yang tersedia bergantung konektor |
| `.admins` | Daftar admin yang dapat dibaca konektor |
| `.members` | Jumlah anggota yang dapat dibaca konektor |
| `.welcome on/off` | Aktif/nonaktif sambutan anggota baru |
| `.setwelcome teks` | Template sambutan; `{user}` dan `{group}` didukung |
| `.goodbye on/off` | Aktif/nonaktif pesan anggota keluar |
| `.setgoodbye teks` | Template pesan keluar; `{user}` didukung |
| `.antilink on/off` | Aktif/nonaktif deteksi dan penghapusan tautan oleh bot |
| `.antispam on/off` | Aktif/nonaktif pembatasan spam sederhana |
| `.antiflood on/off` | Aktif/nonaktif pembatasan pesan bertubi-tubi |
| `.slowmode detik` | Mengatur jeda pesan per pengirim (0 untuk mematikan) |
| `.setrules teks` | Menyimpan peraturan grup |
| `.rules` | Menampilkan peraturan grup |
| `.linkgroup` | Mengambil tautan undangan bila API mengizinkan |
| `.poll Pertanyaan \| Opsi 1 \| Opsi 2` | Membuat polling |
| `.close` / `.open` | Membatasi/membuka pengiriman pesan grup |
| `.kick` | Mengeluarkan anggota; balas pesan target atau masukkan ID |
| `.promote` / `.demote` | Memberi/mencabut hak admin |

## Khusus WhatsApp (4)

| Perintah | Fungsi |
|---|---|
| `.tagall` | Menandai anggota yang tersedia pada metadata grup |
| `.hidetag teks` | Mengirim pengumuman dengan mention tersembunyi |
| `.settitle teks` | Mengubah nama grup |
| `.setdesc teks` | Mengubah deskripsi grup |

## Khusus Telegram (4)

| Perintah | Fungsi |
|---|---|
| `.mute` | Membatasi izin mengirim anggota (target ID atau reply) |
| `.unmute` | Mengembalikan izin mengirim anggota |
| `.pinmsg` | Mem-pin pesan yang memanggil perintah |
| `.unpin` | Melepas pin pesan grup |

## Batasan dan izin

- Telegram Bot API tidak menyediakan daftar lengkap seluruh anggota grup untuk tag massal. `.tagall` dan `.hidetag` tidak masuk menu Telegram.
- WhatsApp tidak menyediakan pembisuan satu anggota melalui konektor ini. `.mute` dan `.unmute` tidak masuk menu WhatsApp.
- Anti-link, anti-spam, anti-flood, dan slowmode diproses pada pesan teks yang diterima bot. Penghapusan pesan membutuhkan izin bot admin; tanpa izin, bot hanya dapat memberi peringatan.
- `.close`, `.open`, `.kick`, `.promote`, `.demote`, `.mute`, `.unmute`, `.pinmsg`, `.unpin`, `.tagall`, `.hidetag`, `.settitle`, dan `.setdesc` memanggil API platform dan dapat gagal bila izin/parameter tidak mencukupi.
- TikTok Bridge yang digunakan hanya mendukung percakapan satu lawan satu berbasis teks; tidak ada fitur atau handler grup TikTok. `.menu 8` pada TikTok menjelaskan batasan ini.
