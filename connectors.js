import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, getDb, logActivity, persist } from './store.js';
import { handleExternalMessage, sendTikTokText } from './bot.js';
import { handleGroupMessage, groupMemberNotice } from './group-manager.js';

const telegramState = {
  running: false,
  connected: false,
  username: '',
  displayName: '',
  lastError: '',
  lastUpdateAt: null
};
let telegramLoopPromise = null;
let telegramBotId = 0;
let telegramAbort = null;

const whatsappState = {
  active: false,
  connected: false,
  status: 'not-connected',
  qr: '',
  pairingCode: '',
  phoneNumber: '',
  displayName: '',
  lastError: ''
};
let whatsappSocket = null;
let whatsappReconnectTimer = null;
let whatsappStartPromise = null;
let whatsappAuthDir = path.join(DATA_DIR, 'whatsapp-auth');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const textOf = message => message?.conversation
  || message?.extendedTextMessage?.text
  || message?.imageMessage?.caption
  || message?.videoMessage?.caption
  || message?.documentMessage?.caption
  || '';

async function telegramRequest(method, params = {}, options = {}) {
  const token = getDb().settings.telegramBotToken;
  if (!token) throw new Error('Token Bot Telegram belum disimpan.');
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const hasBody = options.body !== undefined;
  const response = await fetch(hasBody ? url : `${url}?${new URLSearchParams(params)}`, {
    method: hasBody ? 'POST' : 'GET',
    headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    body: hasBody ? JSON.stringify(options.body) : undefined,
    signal: options.signal || AbortSignal.timeout(30_000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true) {
    const message = payload.description || `Telegram API HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload.result;
}

export async function testTelegramToken(tokenOverride = '') {
  const token = String(tokenOverride || getDb().settings.telegramBotToken || '').trim();
  if (!token) throw new Error('Masukkan token Telegram terlebih dahulu.');
  const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
    signal: AbortSignal.timeout(10_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) throw new Error(data.description || `Token ditolak (HTTP ${response.status}).`);
  const webhookResponse = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, {
    signal: AbortSignal.timeout(10_000)
  });
  const webhookData = await webhookResponse.json().catch(() => ({}));
  return { bot: data.result, webhook: webhookData.ok ? webhookData.result : null };
}

export async function sendTelegramText(chatId, text) {
  const value = String(text || '').slice(0, 3900);
  return telegramRequest('sendMessage', {}, { body: { chat_id: String(chatId), text: value, disable_web_page_preview: false } });
}

async function telegramUpload(method, chatId, fileField, buffer, fileName, mimeType, caption = '') {
  const token = getDb().settings.telegramBotToken;
  if (!token) throw new Error('Token Bot Telegram belum disimpan.');
  const form = new FormData();
  form.set('chat_id', String(chatId));
  if (caption) form.set('caption', String(caption).slice(0, 1024));
  form.set(fileField, new Blob([buffer], { type: mimeType }), fileName);
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', body: form, signal: AbortSignal.timeout(30_000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true) throw new Error(payload.description || `Telegram ${method} gagal (HTTP ${response.status}).`);
  return payload.result;
}

export async function sendTelegramMenu(chatId, caption) {
  const image = await fs.readFile(new URL('./og-preview.png', import.meta.url));
  return telegramUpload('sendPhoto', chatId, 'photo', image, 'dafzz-menu.png', 'image/png', caption);
}
export async function sendTelegramAudio(chatId, buffer, caption = '') {
  return telegramUpload('sendAudio', chatId, 'audio', Buffer.from(buffer), 'dafzz-tts.mp3', 'audio/mpeg', caption);
}

function makeTelegramSender() {
  const send = (chatId, text) => sendTelegramText(chatId, text);
  send.sendMenu = (chatId, caption) => sendTelegramMenu(chatId, caption);
  send.sendAudio = (chatId, buffer, caption) => sendTelegramAudio(chatId, buffer, caption);
  return send;
}

async function sendWhatsAppMenu(chatId, caption) {
  if (!whatsappSocket || !whatsappState.connected) throw new Error('WhatsApp belum terhubung.');
  const image = await fs.readFile(new URL('./og-preview.png', import.meta.url));
  return whatsappSocket.sendMessage(String(chatId), { image, caption: String(caption || '').slice(0, 1024) });
}
async function sendWhatsAppAudio(chatId, buffer, caption = '') {
  if (!whatsappSocket || !whatsappState.connected) throw new Error('WhatsApp belum terhubung.');
  const result = await whatsappSocket.sendMessage(String(chatId), { audio: Buffer.from(buffer), mimetype: 'audio/mpeg', ptt: true });
  if (caption) await sendWhatsAppText(chatId, String(caption).slice(0, 300));
  return result;
}
function makeWhatsAppSender() {
  const send = (chatId, text) => sendWhatsAppText(chatId, text);
  send.sendMenu = (chatId, caption) => sendWhatsAppMenu(chatId, caption);
  send.sendAudio = (chatId, buffer, caption) => sendWhatsAppAudio(chatId, buffer, caption);
  return send;
}

async function processTelegramUpdate(update) {
  const message = update?.message || update?.edited_message;
  if (!message || message.from?.is_bot || !message.chat?.id) return;
  const text = String(textOf(message) || '').trim();
  const chatId = String(message.chat.id);
  const send = makeTelegramSender();
  if (message.chat.type !== 'private') {
    for (const joined of message.new_chat_members || []) await groupMemberNotice({ chatId, platform: 'telegram', user: joined.username || joined.first_name || joined.id, group: message.chat.title || 'grup', joined: true, send }).catch(() => {});
    if (message.left_chat_member) await groupMemberNotice({ chatId, platform: 'telegram', user: message.left_chat_member.username || message.left_chat_member.first_name || message.left_chat_member.id, group: message.chat.title || 'grup', joined: false, send }).catch(() => {});
    const member = await telegramRequest('getChatMember', { chat_id: chatId, user_id: message.from.id }).catch(() => null);
    const botMember = await telegramRequest('getChatMember', { chat_id: chatId, user_id: telegramBotId }).catch(() => null);
    const admins = await telegramRequest('getChatAdministrators', { chat_id: chatId }).catch(() => []);
    const action = async (kind, data = {}) => {
      const target = String(data.target || message.reply_to_message?.from?.id || '').replace(/^@/, '');
      if (kind === 'delete') { await telegramRequest('deleteMessage', {}, { body: { chat_id: chatId, message_id: message.message_id } }); return 'Pesan dihapus.'; }
      if (kind === 'poll') { await telegramRequest('sendPoll', {}, { body: { chat_id: chatId, question: data.question, options: data.options } }); return 'Polling dibuat.'; }
      if (kind === 'pinmsg') { await telegramRequest('pinChatMessage', {}, { body: { chat_id: chatId, message_id: message.message_id, disable_notification: true } }); return 'Pesan berhasil dipin.'; }
      if (kind === 'unpin') { await telegramRequest('unpinChatMessage', { chat_id: chatId }); return 'Pin pesan dilepas.'; }
      if (kind === 'settitle') { await telegramRequest('setChatTitle', {}, { body: { chat_id: chatId, title: data.text.slice(0, 128) } }); return 'Nama grup diperbarui.'; }
      if (kind === 'setdesc') { await telegramRequest('setChatDescription', {}, { body: { chat_id: chatId, description: data.text.slice(0, 255) } }); return 'Deskripsi grup diperbarui.'; }
      if (kind === 'close' || kind === 'open') { await telegramRequest('setChatPermissions', {}, { body: { chat_id: chatId, permissions: kind === 'close' ? { can_send_messages: false } : { can_send_messages: true, can_send_other_messages: true, can_add_web_page_previews: true } } }); return kind === 'close' ? 'Grup dibatasi.' : 'Grup dibuka.'; }
      if (!target || !/^\d+$/.test(target)) return 'Balas pesan anggota atau masukkan ID numerik.';
      if (kind === 'kick') {
        await telegramRequest('banChatMember', {}, { body: { chat_id: chatId, user_id: Number(target) } });
        await telegramRequest('unbanChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), only_if_banned: true } });
        return 'Anggota dikeluarkan dari grup.';
      }
      if (kind === 'mute') { await telegramRequest('restrictChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), permissions: { can_send_messages: false, can_send_other_messages: false } } }); return 'Anggota dibisukan.'; }
      if (kind === 'unmute') {
        const permissions = { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true };
        await telegramRequest('restrictChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), permissions } });
        return 'Batasan anggota dibuka.';
      }
      if (kind === 'promote' || kind === 'demote') {
        const keys = ['can_manage_chat','can_change_info','can_post_messages','can_edit_messages','can_delete_messages','can_invite_users','can_restrict_members','can_pin_messages','can_promote_members','can_manage_video_chats'];
        const permissions = Object.fromEntries(keys.map(key => [key, kind === 'promote' && ['can_manage_chat','can_delete_messages','can_invite_users'].includes(key)]));
        await telegramRequest('promoteChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), ...permissions } });
        return kind === 'promote' ? 'Anggota dipromosikan dengan izin admin terbatas.' : 'Hak admin anggota dicabut.';
      }
      if (kind === 'tagall' || kind === 'hidetag') return 'Telegram Bot API tidak menyediakan daftar seluruh anggota grup untuk tag massal.';
      return 'Aksi tidak didukung.';
    };
    const handled = await handleGroupMessage({ platform: 'telegram', chatId, text, senderId: String(message.from.id), senderName: message.from.username || message.from.first_name, isAdmin: ['administrator','creator'].includes(member?.status), isBotAdmin: ['administrator','creator'].includes(botMember?.status), memberCount: await telegramRequest('getChatMemberCount', { chat_id: chatId }).catch(() => null), admins: admins.map(x => x.user?.username || x.user?.first_name || String(x.user?.id)), inviteLink: (await telegramRequest('exportChatInviteLink', { chat_id: chatId }).catch(() => '')), replyTo: message.reply_to_message?.from?.id || '', send, action });
    if (handled) return;
    if (text.startsWith('.')) return handleExternalMessage({ platform: 'telegram', conversationId: chatId, senderId: String(message.from?.id || chatId), messageId: `telegram:${update.update_id}`, text, messageType: message.photo || message.document ? 'media' : 'text' }, send);
    return;
  }
  if (!text) return;
  await handleExternalMessage({ platform: 'telegram', conversationId: chatId, senderId: String(message.from?.id || chatId), messageId: `telegram:${update.update_id}`, text, messageType: message.photo || message.document ? 'media' : 'text' }, send);
}

export async function stopTelegramPolling() {
  telegramState.running = false;
  telegramState.connected = false;
  telegramAbort?.abort();
  telegramAbort = null;
  if (telegramLoopPromise) await Promise.race([telegramLoopPromise.catch(() => {}), sleep(1500)]);
  telegramLoopPromise = null;
  telegramState.lastError = '';
}

export async function startTelegramPolling() {
  if (!getDb().settings.telegramBotToken) throw new Error('Simpan token Telegram terlebih dahulu.');
  if (telegramLoopPromise) return getTelegramStatus();

  const identity = await testTelegramToken();
  if (identity.webhook?.url) {
    // Polling and an outgoing webhook cannot be active at the same time.
    await telegramRequest('deleteWebhook', {}, { body: { drop_pending_updates: false } });
  }

  telegramBotId = Number(identity.bot.id || 0);
  telegramState.username = identity.bot.username || '';
  telegramState.displayName = [identity.bot.first_name, identity.bot.last_name].filter(Boolean).join(' ');
  telegramState.lastError = '';
  telegramState.running = true;
  telegramLoopPromise = (async () => {
    while (telegramState.running) {
      try {
        telegramAbort = new AbortController();
        const offset = Number(getDb().settings.telegramUpdateOffset || 0);
        const result = await telegramRequest('getUpdates', {
          offset: String(offset),
          timeout: '20',
          allowed_updates: JSON.stringify(['message', 'edited_message'])
        }, { signal: telegramAbort.signal });
        telegramState.connected = true;
        telegramState.lastError = '';
        let retryUpdate = false;
        for (const update of Array.isArray(result) ? result : []) {
          try { await processTelegramUpdate(update); }
          catch (error) {
            telegramState.lastError = error?.message || 'Gagal memproses pesan Telegram.';
            console.warn('[telegram-message]', telegramState.lastError);
            retryUpdate = true;
            break;
          }
          getDb().settings.telegramUpdateOffset = Number(update.update_id) + 1;
          telegramState.lastUpdateAt = new Date().toISOString();
          await persist();
        }
        if (retryUpdate) await sleep(3000);
      } catch (error) {
        if (!telegramState.running && error?.name === 'AbortError') break;
        telegramState.connected = false;
        telegramState.lastError = error?.message || 'Koneksi Telegram terputus.';
        console.warn('[telegram-poll]', telegramState.lastError);
        await sleep(4000);
      } finally {
        telegramAbort = null;
      }
    }
    telegramState.running = false;
    telegramState.connected = false;
  })().finally(() => { telegramLoopPromise = null; });

  logActivity('telegram_started', `Bot Telegram ${telegramState.username || ''} mulai polling`);
  await persist();
  return getTelegramStatus();
}

export function getTelegramStatus() {
  const settings = getDb().settings;
  return {
    enabled: settings.platforms?.telegram?.enabled === true,
    tokenSet: Boolean(settings.telegramBotToken),
    running: telegramState.running,
    connected: telegramState.connected,
    username: telegramState.username,
    displayName: telegramState.displayName,
    lastError: telegramState.lastError,
    lastUpdateAt: telegramState.lastUpdateAt
  };
}

async function whatsappDependencies() {
  const baileys = await import('@whiskeysockets/baileys');
  const qrcode = await import('qrcode');
  return {
    makeWASocket: baileys.default,
    useMultiFileAuthState: baileys.useMultiFileAuthState,
    DisconnectReason: baileys.DisconnectReason,
    Browsers: baileys.Browsers,
    fetchLatestBaileysVersion: baileys.fetchLatestBaileysVersion,
    QRCode: qrcode.default || qrcode
  };
}

function normalizePhoneNumber(value) {
  const number = String(value || '').replace(/\D/g, '');
  if (number.length < 8 || number.length > 15) throw new Error('Nomor harus memakai kode negara, 8–15 digit. Contoh Indonesia: 6281234567890.');
  return number;
}

export async function startWhatsApp(phoneNumber = '') {
  if (whatsappStartPromise) return whatsappStartPromise;
  if (whatsappSocket && (whatsappState.connected || whatsappState.status === 'waiting-for-link' || whatsappState.status === 'connecting')) return getWhatsAppStatus();
  whatsappStartPromise = (async () => {
    const normalizedPhone = phoneNumber ? normalizePhoneNumber(phoneNumber) : '';
    const deps = await whatsappDependencies();
    const latest = await deps.fetchLatestBaileysVersion?.().catch(() => null);
    await fs.mkdir(whatsappAuthDir, { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await deps.useMultiFileAuthState(whatsappAuthDir);
    whatsappState.active = true;
    whatsappState.status = 'connecting';
    whatsappState.lastError = '';
    whatsappState.qr = '';
    whatsappState.pairingCode = '';
    if (normalizedPhone) whatsappState.phoneNumber = normalizedPhone;

    const socket = deps.makeWASocket({
      auth: state,
      ...(latest?.version ? { version: latest.version } : {}),
      printQRInTerminal: false,
      browser: deps.Browsers?.ubuntu ? deps.Browsers.ubuntu('DAFZZ Bot') : undefined,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false
    });
    whatsappSocket = socket;
    socket.ev.on('creds.update', saveCreds);
    socket.ev.on('connection.update', async update => {
      if (update.qr) {
        whatsappState.status = 'waiting-for-link';
        try { whatsappState.qr = await deps.QRCode.toDataURL(update.qr, { width: 280, margin: 1, errorCorrectionLevel: 'M' }); }
        catch (error) { whatsappState.lastError = `QR gagal dibuat: ${error.message}`; }
      }
      if (update.connection === 'open') {
        whatsappState.connected = true;
        whatsappState.status = 'connected';
        whatsappState.qr = '';
        whatsappState.pairingCode = '';
        whatsappState.displayName = socket.user?.name || socket.user?.verifiedName || '';
        whatsappState.lastError = '';
        logActivity('whatsapp_connected', 'Koneksi WhatsApp berhasil ditautkan');
        await persist();
      }
      if (update.connection === 'close') {
        whatsappState.connected = false;
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        if (statusCode === deps.DisconnectReason?.loggedOut) {
          whatsappState.active = false;
          whatsappState.status = 'logged-out';
          whatsappState.lastError = 'Sesi WhatsApp sudah keluar. Hapus sesi lalu tautkan ulang.';
        } else if (whatsappState.active) {
          whatsappState.status = 'reconnecting';
          whatsappState.lastError = 'Koneksi terputus. Mencoba menyambung kembali.';
          if (whatsappReconnectTimer) clearTimeout(whatsappReconnectTimer);
          whatsappReconnectTimer = setTimeout(() => {
            whatsappReconnectTimer = null;
            whatsappSocket = null;
            startWhatsApp().catch(error => { whatsappState.lastError = error.message; whatsappState.status = 'error'; });
          }, 5000);
        } else {
          whatsappState.status = 'disconnected';
        }
      }
    });
    socket.ev.on('group-participants.update', async update => {
      const metadata = await socket.groupMetadata(update.id).catch(() => null);
      for (const participant of update.participants || []) {
        const joined = update.action === 'add';
        if (!joined && update.action !== 'remove') continue;
        await groupMemberNotice({ chatId: update.id, platform: 'whatsapp', user: participant.split('@')[0], group: metadata?.subject || 'grup', joined, send: (id, text) => sendWhatsAppText(id, text) }).catch(error => console.warn('[whatsapp-group-notice]', error.message));
      }
    });
    socket.ev.on('messages.upsert', async event => {
      if (event.type !== 'notify') return;
      const send = makeWhatsAppSender();
      for (const item of event.messages || []) {
        const jid = item.key?.remoteJid || '';
        if (!jid || jid === 'status@broadcast' || jid.endsWith('@broadcast')) continue;
        const body = item.message || {};
        const messageText = String(textOf(body) || '').trim();
        // Allow the linked account owner to issue dot-commands from their own
        // WhatsApp account (including the self-chat and groups). Ignore all
        // other fromMe echoes so normal bot replies cannot trigger a loop.
        if (item.key?.fromMe && !messageText.startsWith('.')) continue;
        try {
          if (jid.endsWith('@g.us')) {
            const metadata = await socket.groupMetadata(jid).catch(() => null);
            const participant = item.key?.participant || '';
            const actor = metadata?.participants?.find(x => x.id === participant || x.id?.split(':')[0] === participant.split(':')[0]);
            const botId = socket.user?.id || '';
            const botParticipant = metadata?.participants?.find(x => x.id === botId || x.id?.split(':')[0] === botId.split(':')[0] || x.id?.split('@')[0] === botId.split('@')[0]);
            const admins = (metadata?.participants || []).filter(x => x.admin || x.isAdmin).map(x => x.id);
            const action = async (kind, data = {}) => {
              const targetRaw = String(data.target || '').trim();
              const target = targetRaw.includes('@') ? targetRaw : (/^\d{8,15}$/.test(targetRaw) ? `${targetRaw}@s.whatsapp.net` : '');
              if (kind === 'delete') { await socket.sendMessage(jid, { delete: item.key }); return 'Pesan dihapus.'; }
              if (kind === 'poll') { await socket.sendMessage(jid, { poll: { name: data.question, values: data.options, selectableCount: 1 } }); return 'Polling dibuat.'; }
              if (kind === 'tagall' || kind === 'hidetag') { const ids = (metadata?.participants || []).map(x => x.id); await socket.sendMessage(jid, { text: kind === 'tagall' ? ids.map(x => `@${x.split('@')[0]}`).join(' ') : 'Pengumuman grup', mentions: ids }); return 'Anggota ditandai.'; }
              if (kind === 'close' || kind === 'open') { await socket.groupSettingUpdate(jid, kind === 'close' ? 'announcement' : 'not_announcement'); return kind === 'close' ? 'Grup hanya admin yang dapat mengirim pesan.' : 'Semua anggota dapat mengirim pesan.'; }
              if (kind === 'settitle') { await socket.groupUpdateSubject(jid, String(data.text || '').slice(0, 100)); return 'Nama grup diperbarui.'; }
              if (kind === 'setdesc') { await socket.groupUpdateDescription(jid, String(data.text || '').slice(0, 512)); return 'Deskripsi grup diperbarui.'; }
              if (!target || !target.includes('@')) return 'Balas pesan anggota atau gunakan nomor/ID WhatsApp.';
              if (kind === 'kick') await socket.groupParticipantsUpdate(jid, [target], 'remove');
              else if (kind === 'promote') await socket.groupParticipantsUpdate(jid, [target], 'promote');
              else if (kind === 'demote') await socket.groupParticipantsUpdate(jid, [target], 'demote');
              else return 'Aksi tidak didukung konektor ini.';
              return 'Aksi grup berhasil dikirim ke WhatsApp.';
            };
            const handled = await handleGroupMessage({ platform: 'whatsapp', chatId: jid, text: messageText, senderId: participant, senderName: actor?.name || participant, isAdmin: Boolean(actor?.admin || actor?.isAdmin), isBotAdmin: Boolean(botParticipant?.admin || botParticipant?.isAdmin), memberCount: metadata?.participants?.length, admins, inviteLink: await socket.groupInviteCode(jid).then(code => `https://chat.whatsapp.com/${code}`).catch(() => ''), replyTo: item.message?.extendedTextMessage?.contextInfo?.participant || '', send, action });
            if (handled) continue;
            if (messageText.startsWith('.')) {
              await handleExternalMessage({ platform: 'whatsapp', conversationId: jid, senderId: participant, messageId: `whatsapp:${item.key?.id || `${jid}:${item.messageTimestamp || Date.now()}`}`, text: messageText, messageType: 'text' }, send);
            }
            continue;
          }
          if (!messageText) continue;
          await handleExternalMessage({
            platform: 'whatsapp',
            conversationId: jid,
            senderId: item.key?.participant || jid,
            messageId: `whatsapp:${item.key?.id || `${jid}:${item.messageTimestamp || Date.now()}`}`,
            text: messageText,
            messageType: body.imageMessage || body.documentMessage || body.videoMessage ? 'media' : 'text'
          }, send);
        } catch (error) {
          whatsappState.lastError = error?.message || 'Gagal memproses pesan WhatsApp.';
          console.warn('[whatsapp-message]', whatsappState.lastError);
        }
      }
    });

    if (whatsappState.phoneNumber && !state.creds.registered) {
      whatsappState.pairingCode = await socket.requestPairingCode(whatsappState.phoneNumber);
      whatsappState.status = 'waiting-for-link';
    }
    return getWhatsAppStatus();
  })().catch(error => {
    whatsappState.active = false;
    whatsappState.connected = false;
    whatsappState.status = 'error';
    whatsappState.lastError = error?.message || 'Konektor WhatsApp gagal dimulai.';
    throw error;
  }).finally(() => { whatsappStartPromise = null; });
  return whatsappStartPromise;
}

export async function sendWhatsAppText(chatId, text) {
  if (!whatsappSocket || !whatsappState.connected) throw new Error('WhatsApp belum terhubung. Tautkan akun terlebih dahulu.');
  return whatsappSocket.sendMessage(String(chatId), { text: String(text || '').slice(0, 3900) });
}

export async function stopWhatsApp({ logout = false } = {}) {
  whatsappState.active = false;
  if (whatsappReconnectTimer) clearTimeout(whatsappReconnectTimer);
  whatsappReconnectTimer = null;
  const socket = whatsappSocket;
  whatsappSocket = null;
  if (socket) {
    try {
      if (logout) await socket.logout();
      else socket.end(undefined);
    } catch { /* close is best-effort */ }
  }
  whatsappState.connected = false;
  whatsappState.qr = '';
  whatsappState.pairingCode = '';
  whatsappState.status = logout ? 'logged-out' : 'disconnected';
  if (logout) {
    await fs.rm(whatsappAuthDir, { recursive: true, force: true });
    whatsappState.phoneNumber = '';
    whatsappState.displayName = '';
  }
  return getWhatsAppStatus();
}

export function getWhatsAppStatus() {
  return {
    enabled: getDb().settings.platforms?.whatsapp?.enabled === true,
    connected: whatsappState.connected,
    status: whatsappState.status,
    qr: whatsappState.qr,
    pairingCode: whatsappState.pairingCode,
    phoneNumber: whatsappState.phoneNumber,
    displayName: whatsappState.displayName,
    lastError: whatsappState.lastError,
    sessionStored: Boolean(whatsappState.connected || whatsappState.active)
  };
}

export async function sendPlatformText(platform, chatId, text, idempotencyKey = '') {
  if (platform === 'tiktok') return sendTikTokText(chatId, text, idempotencyKey);
  if (platform === 'telegram') return sendTelegramText(chatId, text);
  if (platform === 'whatsapp') return sendWhatsAppText(chatId, text);
  throw new Error(`Platform tidak didukung: ${platform}`);
}

export async function startConfiguredConnectors() {
  const settings = getDb().settings;
  if (settings.platforms?.telegram?.enabled && settings.telegramBotToken) {
    startTelegramPolling().catch(error => {
      telegramState.lastError = error?.message || 'Bot Telegram gagal dimulai.';
      console.warn('[telegram-start]', telegramState.lastError);
    });
  }
  if (settings.platforms?.whatsapp?.enabled) {
    startWhatsApp().catch(error => console.warn('[whatsapp-start]', error?.message || error));
  }
}
