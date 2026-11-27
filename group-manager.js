import { getDb, persist } from './store.js';

export const GROUP_COMMANDS = [
  ['groupmenu','Daftar perintah grup'],['groupinfo','Info grup'],['admins','Daftar admin'],['members','Jumlah anggota'],
  ['welcome','Aktif/nonaktif pesan anggota masuk'],['setwelcome','Atur pesan sambutan'],['goodbye','Aktif/nonaktif pesan anggota keluar'],['setgoodbye','Atur pesan keluar'],
  ['antilink','Aktif/nonaktif anti-link'],['antispam','Aktif/nonaktif anti-spam'],['antiflood','Aktif/nonaktif anti-flood'],['slowmode','Atur jeda pesan'],
  ['setrules','Atur peraturan grup'],['rules','Lihat peraturan'],['linkgroup','Tautan undangan grup'],['tagall','Tag semua anggota'],
  ['hidetag','Tag anggota tanpa daftar nama'],['poll','Buat polling'],['close','Batasi kirim pesan'],['open','Buka kirim pesan'],
  ['kick','Keluarkan anggota (reply/ID)'],['promote','Jadikan admin (reply/ID)'],['demote','Cabut admin (reply/ID)'],['mute','Bisukan anggota (reply/ID)'],['unmute','Buka bisu anggota (reply/ID)']
].map(([name, description]) => ({ name, command: `.${name}`, description }));

function stateFor(chatId) {
  const db = getDb();
  db.groupSettings ||= {};
  db.groupSettings[chatId] ||= { welcome: false, goodbye: false, antilink: false, antispam: false, antiflood: false, slowmode: 0, welcomeText: 'Selamat datang {user} di {group}!', goodbyeText: 'Sampai jumpa {user}!', rules: '' };
  return db.groupSettings[chatId];
}
const yesNo = value => /^(on|aktif|1|yes|true)$/i.test(value);

export async function handleGroupMessage({ platform, chatId, text, senderId, senderName, isAdmin, isBotAdmin, memberCount, admins = [], inviteLink = '', replyTo = '', send, action }) {
  if (!chatId || !String(chatId).includes('-') && platform === 'whatsapp') return null;
  const raw = String(text || '').trim();
  const match = raw.match(/^\.([a-z0-9-]+)(?:\s+([\s\S]*))?$/i);
  const command = match?.[1]?.toLowerCase();
  const arg = (match?.[2] || '').trim();
  const state = stateFor(String(chatId));
  const reply = async value => { await send(String(chatId), value); return { handled: true, command }; };
  if (command === 'grup') return reply(['DAFZZ GROUP MANAGER', ...GROUP_COMMANDS.filter(x => platform === 'telegram' || !['mute','unmute'].includes(x.name)).filter(x => platform === 'whatsapp' || !['tagall','hidetag'].includes(x.name)).map(x => `${x.command} — ${x.description}`), '', 'Perintah moderasi memerlukan bot menjadi admin.'].join('\n').slice(0,3900));
  if (command === 'groupmenu') return reply(['DAFZZ GROUP MANAGER', ...GROUP_COMMANDS.filter(x => platform === 'telegram' || !['mute','unmute'].includes(x.name)).filter(x => platform === 'whatsapp' || !['tagall','hidetag'].includes(x.name)).map(x => `${x.command} — ${x.description}`), '', 'Perintah moderasi memerlukan bot menjadi admin.'].join('\n').slice(0,3900));
  if (command === 'groupinfo') return reply(`INFO GRUP\nPlatform: ${platform}\nID: ${chatId}\nAnggota: ${memberCount ?? 'tidak tersedia'}\nAdmin: ${admins.length || 'tidak tersedia'}`);
  if (command === 'admins') return reply(admins.length ? `ADMIN GRUP\n${admins.map(x => `• ${x}`).join('\n')}` : 'Daftar admin tidak tersedia dari konektor ini.');
  if (command === 'members') return reply(`Jumlah anggota: ${memberCount ?? 'API tidak menyediakan data ini.'}`);
  if (!GROUP_COMMANDS.some(x => x.name === command)) {
    if (state.antilink && /(https?:\/\/|chat\.whatsapp\.com\/|t\.me\/)/i.test(raw) && !isAdmin) {
      if (!isBotAdmin) return reply('Anti-link aktif, tetapi bot harus menjadi admin untuk menghapus pesan.');
      await action?.('delete', { senderId }); return reply('Tautan terdeteksi. Pesan dihapus sesuai aturan grup.');
    }
    if (state.antiflood || state.antispam) {
      const db = getDb(); db.groupRate ||= {}; const key = `${chatId}:${senderId}`; const now = Date.now();
      const previous = db.groupRate[key] || []; const recent = previous.filter(t => now-t < (state.antiflood ? 5000 : 10000)); recent.push(now); db.groupRate[key] = recent;
      if (recent.length > (state.antiflood ? 5 : 8) && !isAdmin) { if (isBotAdmin) await action?.('delete', { senderId }); return reply('Terlalu banyak pesan. Mohon perlambat.'); }
    }
    return null;
  }
  if (!isAdmin && command !== 'rules' && command !== 'groupmenu') return reply('Perintah ini hanya bisa digunakan admin grup.');
  if (['welcome','goodbye','antilink','antispam','antiflood'].includes(command)) {
    if (arg) state[command] = yesNo(arg); else state[command] = !state[command];
    await persist(); return reply(`${command}: ${state[command] ? 'AKTIF' : 'NONAKTIF'}`);
  }
  if (command === 'setwelcome' || command === 'setgoodbye') { const key = command === 'setwelcome' ? 'welcomeText' : 'goodbyeText'; if (!arg) return reply(`Contoh: .${command} Selamat datang {user} di {group}`); state[key] = arg.slice(0,500); await persist(); return reply('Pesan otomatis berhasil disimpan.'); }
  if (command === 'slowmode') { const n = Math.max(0, Math.min(3600, Number(arg))); if (!Number.isFinite(n)) return reply('Contoh: .slowmode 10 (detik), 0 untuk mati.'); state.slowmode = n; await persist(); return reply(`Slow mode disetel ${n} detik. Catatan: penerapan pembatasan otomatis bergantung dukungan platform.`); }
  if (command === 'setrules') { state.rules = arg.slice(0,1500); await persist(); return reply('Peraturan grup disimpan.'); }
  if (command === 'rules') return reply(state.rules ? `PERATURAN GRUP\n${state.rules}` : 'Peraturan grup belum diatur.');
  if (command === 'linkgroup') return reply(inviteLink || 'Tautan undangan tidak tersedia untuk konektor ini.');
  if (command === 'tagall' || command === 'hidetag') { if (!isBotAdmin && platform === 'whatsapp') return reply('Bot harus menjadi admin untuk mengambil daftar anggota.'); return action ? reply(await action(command, {})) : reply('Fitur tag anggota belum tersedia pada konektor ini.'); }
  if (command === 'poll') { const [question, ...opts] = arg.split('|').map(x=>x.trim()).filter(Boolean); if (!question || opts.length < 2) return reply('Format: .poll Pertanyaan | Opsi 1 | Opsi 2'); return action ? reply(await action('poll', { question, options: opts.slice(0,10) })) : reply('Polling belum didukung konektor ini.'); }
  if (['close','open','kick','promote','demote','mute','unmute'].includes(command)) { if (!isBotAdmin) return reply('Bot harus menjadi admin grup untuk menjalankan aksi ini.'); if (!action) return reply('Aksi ini belum didukung konektor platform.'); return reply(await action(command, { target: arg || replyTo })); }
  return null;
}

export async function groupMemberNotice({ chatId, platform, user, group, joined, send }) {
  const state = getDb().groupSettings?.[String(chatId)];
  if (!state || !(joined ? state.welcome : state.goodbye)) return;
  const template = joined ? state.welcomeText : state.goodbyeText;
  const message = template.replaceAll('{user}', String(user || 'anggota')).replaceAll('{group}', String(group || 'grup'));
  await send(String(chatId), message);
}
