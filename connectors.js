import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, getDb, logActivity, persist } from './store.js';
import { handleExternalMessage, sendTikTokText } from './bot.js';
import { handleGroupMessage, groupMemberNotice } from './group-manager.js';

import { getTenantContext, getPlatformSession, savePlatformSession, deletePlatformSession } from './tenant-store.js';

function tenantKey() {
  return String(getTenantContext()?.userId || 'legacy');
}
function tenantProxy(map, create) {
  return new Proxy({}, {
    get(_target, key) {
      if (key === Symbol.toStringTag) return 'TenantState';
      let value = map.get(tenantKey());
      if (!value) { value = create(); map.set(tenantKey(), value); }
      return value[key];
    },
    set(_target, key, value) {
      let state = map.get(tenantKey());
      if (!state) { state = create(); map.set(tenantKey(), state); }
      state[key] = value;
      return true;
    }
  });
}
function tenantCell(map) {
  return {
    get current() { return map.get(tenantKey()) ?? null; },
    set current(value) { if (value === null || value === undefined) map.delete(tenantKey()); else map.set(tenantKey(), value); }
  };
}
const telegramStates = new Map();
const telegramLoops = new Map();
const telegramBotIds = new Map();
const telegramAborts = new Map();
const whatsappStates = new Map();
const whatsappSockets = new Map();
const whatsappReconnectTimers = new Map();
const whatsappStartPromises = new Map();
const whatsappGenerations = new Map();
const telegramState = tenantProxy(telegramStates, () => ({ running: false, connected: false, username: '', displayName: '', lastError: '', lastUpdateAt: null }));
const telegramLoopPromise = tenantCell(telegramLoops);
const telegramBotId = tenantCell(telegramBotIds);
const telegramAbort = tenantCell(telegramAborts);
const whatsappState = tenantProxy(whatsappStates, () => ({ active: false, connected: false, status: 'not-connected', qr: '', pairingCode: '', phoneNumber: '', displayName: '', lastError: '' }));
const whatsappSocket = tenantCell(whatsappSockets);
const whatsappReconnectTimer = tenantCell(whatsappReconnectTimers);
const whatsappStartPromise = tenantCell(whatsappStartPromises);
const whatsappSocketGeneration = {
  get current() { return whatsappGenerations.get(tenantKey()) || 0; },
  set current(value) { whatsappGenerations.set(tenantKey(), value); }
};
function getWhatsAppAuthDir() {
  const safeTenant = tenantKey().replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(DATA_DIR, 'whatsapp-auth', safeTenant);
}

async function restoreWhatsAppAuthSnapshot() {
  const context = getTenantContext();
  if (!context) return;
  const directory = getWhatsAppAuthDir();
  const existing = await fs.readdir(directory).catch(() => []);
  if (existing.length) return;
  const saved = await getPlatformSession(context, 'whatsapp', 'baileys-auth');
  const files = saved?.payload;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return;
  for (const [name, contents] of Object.entries(files)) {
    if (!/^[a-zA-Z0-9._-]+\.json$/.test(name) || typeof contents !== 'string' || contents.length > 500000) continue;
    await fs.writeFile(path.join(directory, name), contents, { mode: 0o600 });
  }
}

async function saveWhatsAppAuthSnapshot() {
  const context = getTenantContext();
  if (!context) return;
  const directory = getWhatsAppAuthDir();
  const names = await fs.readdir(directory).catch(() => []);
  const files = {};
  let total = 0;
  for (const name of names) {
    if (!/^[a-zA-Z0-9._-]+\.json$/.test(name)) continue;
    const contents = await fs.readFile(path.join(directory, name), 'utf8');
    total += Buffer.byteLength(contents, 'utf8');
    if (total > 1500000) throw new Error('Data sesi WhatsApp melebihi batas sinkronisasi.');
    files[name] = contents;
  }
  if (!Object.keys(files).length) return;
  await savePlatformSession(context, 'whatsapp', 'baileys-auth', files, { fileCount: Object.keys(files).length, updatedAt: new Date().toISOString() });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForWhatsAppSocketOpen(socket, timeoutMs = 45000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const readyState = socket?.ws?.readyState;
    if (readyState === 1) return;
    if (readyState === 3) throw new Error('Koneksi WebSocket WhatsApp tertutup sebelum pairing dimulai.');
    await sleep(100);
  }
  throw new Error('Koneksi WhatsApp belum siap setelah 45 detik. Periksa jaringan server lalu coba lagi; sesi QR yang aktif tidak otomatis menghasilkan kode angka.');
}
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

async function processTelegramUpdate(update) {
  const message = update?.message || update?.edited_message;
  if (!message || message.from?.is_bot || !message.chat?.id) return;
  const text = String(textOf(message) || '').trim();
  const chatId = String(message.chat.id);
  const send = (id, reply) => sendTelegramText(id, reply);
  if (message.chat.type !== 'private') {
    for (const joined of message.new_chat_members || []) await groupMemberNotice({ chatId, platform: 'telegram', user: joined.username || joined.first_name || joined.id, group: message.chat.title || 'grup', joined: true, send }).catch(() => {});
    if (message.left_chat_member) await groupMemberNotice({ chatId, platform: 'telegram', user: message.left_chat_member.username || message.left_chat_member.first_name || message.left_chat_member.id, group: message.chat.title || 'grup', joined: false, send }).catch(() => {});
    const member = await telegramRequest('getChatMember', { chat_id: chatId, user_id: message.from.id }).catch(() => null);
    const botMember = await telegramRequest('getChatMember', { chat_id: chatId, user_id: telegramBotId.current }).catch(() => null);
    const admins = await telegramRequest('getChatAdministrators', { chat_id: chatId }).catch(() => []);
    const action = async (kind, data = {}) => {
      const target = String(data.target || message.reply_to_message?.from?.id || '').replace(/^@/, '');
      if (kind === 'delete') { await telegramRequest('deleteMessage', {}, { body: { chat_id: chatId, message_id: message.message_id } }); return 'Pesan dihapus.'; }
      if (kind === 'poll') { await telegramRequest('sendPoll', {}, { body: { chat_id: chatId, question: data.question, options: data.options } }); return 'Polling dibuat.'; }
      if (kind === 'pinmsg') {
        const targetMessageId = message.reply_to_message?.message_id;
        if (!targetMessageId) return 'Balas pesan yang ingin disematkan, lalu ketik .pinmsg.';
        await telegramRequest('pinChatMessage', {}, { body: { chat_id: chatId, message_id: targetMessageId, disable_notification: true } });
        return 'Pesan berhasil disematkan.';
      }
      if (kind === 'unpin') {
        await telegramRequest('unpinChatMessage', {}, { body: { chat_id: chatId } });
        return 'Sematan pesan terbaru dilepas.';
      }
      if (kind === 'close' || kind === 'open') { await telegramRequest('setChatPermissions', {}, { body: { chat_id: chatId, permissions: kind === 'close' ? { can_send_messages: false } : { can_send_messages: true, can_send_other_messages: true, can_add_web_page_previews: true } } }); return kind === 'close' ? 'Grup dibatasi.' : 'Grup dibuka.'; }
      if (!target || !/^\d+$/.test(target)) return 'Balas pesan anggota atau masukkan ID numerik.';
      if (kind === 'kick') { await telegramRequest('banChatMember', {}, { body: { chat_id: chatId, user_id: Number(target) } }); return 'Anggota dikeluarkan.'; }
      if (kind === 'mute') { await telegramRequest('restrictChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), permissions: { can_send_messages: false, can_send_other_messages: false } } }); return 'Anggota dibisukan.'; }
      if (kind === 'unmute') { await telegramRequest('restrictChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), permissions: { can_send_messages: true, can_send_other_messages: true } } }); return 'Batasan anggota dibuka.'; }
      if (kind === 'promote' || kind === 'demote') { await telegramRequest('promoteChatMember', {}, { body: { chat_id: chatId, user_id: Number(target), can_manage_chat: kind === 'promote', can_delete_messages: kind === 'promote', can_invite_users: kind === 'promote' } }); return 'Status admin diperbarui.'; }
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
  if (process.env.TELEGRAM_WORKER_ENABLED === 'true') {
    const tenantId = whatsappWorkerTenantId();
    await whatsappWorkerRequest('/internal/telegram/disconnect', { tenantId });
    telegramState.running = false;
    telegramState.connected = false;
    telegramState.lastError = '';
    return;
  }
  telegramState.running = false;
  telegramState.connected = false;
  telegramAbort.current?.abort();
  telegramAbort.current = null;
  if (telegramLoopPromise.current) await Promise.race([telegramLoopPromise.current.catch(() => {}), sleep(1500)]);
  telegramLoopPromise.current = null;
  telegramState.lastError = '';
}

export async function startTelegramPolling() {
  if (!getDb().settings.telegramBotToken) throw new Error('Simpan token Telegram terlebih dahulu.');
  if (telegramLoopPromise.current) return getTelegramStatus();

  const identity = await testTelegramToken();
  telegramBotId.current = Number(identity.bot.id || 0);
  telegramState.username = identity.bot.username || '';
  telegramState.displayName = [identity.bot.first_name, identity.bot.last_name].filter(Boolean).join(' ');
  if (process.env.TELEGRAM_WORKER_ENABLED === 'true') {
    const tenantId = whatsappWorkerTenantId();
    const payload = await whatsappWorkerRequest('/internal/telegram/connect', { tenantId, token: String(getDb().settings.telegramBotToken || '').trim() });
    telegramState.running = Boolean(payload.running);
    telegramState.connected = Boolean(payload.connected);
    telegramState.lastError = String(payload.lastError || '');
    telegramState.lastUpdateAt = payload.lastUpdateAt || null;
    return getTelegramStatus();
  }
  if (identity.webhook?.url) {
    // Polling and an outgoing webhook cannot be active at the same time.
    await telegramRequest('deleteWebhook', {}, { body: { drop_pending_updates: false } });
  }

  telegramState.lastError = '';
  telegramState.running = true;
  telegramLoopPromise.current = (async () => {
    while (telegramState.running) {
      try {
        telegramAbort.current = new AbortController();
        const offset = Number(getDb().settings.telegramUpdateOffset || 0);
        const result = await telegramRequest('getUpdates', {
          offset: String(offset),
          timeout: '20',
          allowed_updates: JSON.stringify(['message', 'edited_message'])
        }, { signal: telegramAbort.current.signal });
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
        telegramAbort.current = null;
      }
    }
    telegramState.running = false;
    telegramState.connected = false;
  })().finally(() => { telegramLoopPromise.current = null; });

  logActivity('telegram_started', `Bot Telegram ${telegramState.username || ''} mulai polling`);
  await persist();
  return getTelegramStatus();
}

export async function handleTelegramWorkerEvent(event) {
  const updates = Array.isArray(event?.updates) ? event.updates : [];
  for (const update of updates) await processTelegramUpdate(update);
  return { ok: true, processed: updates.length };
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

const whatsappWorkerCache = new Map();
function whatsappWorkerEnabled() {
  return process.env.WHATSAPP_WORKER_ENABLED === 'true';
}
function whatsappWorkerTenantId() {
  const id = String(getTenantContext()?.userId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Akun DAFZZ belum memiliki konteks tenant yang valid.');
  }
  return id;
}
async function whatsappWorkerRequest(route, body, method = 'POST') {
  const rawBase = String(process.env.WHATSAPP_WORKER_URL || '');
  const base = rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase;
  const secret = String(process.env.WHATSAPP_WORKER_SECRET || '');
  if (!base || !secret) throw new Error('Koneksi server WhatsApp belum dikonfigurasi.');
  const response = await fetch(base + route, {
    method,
    headers: { Authorization: 'Bearer ' + secret, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    // Render Free may need extra time to wake the separate worker service.
    // The worker returns HTTP 202 immediately; this timeout is only for its HTTP response.
    signal: AbortSignal.timeout(['/internal/connect', '/internal/telegram/connect'].includes(route) ? 30000 : 12000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true) throw new Error(payload.error || 'Server WhatsApp tidak dapat dihubungi (HTTP ' + response.status + ').');
  return payload;
}
function cacheWorkerStatus(payload) {
  const state = payload?.connection || {};
  const mapped = {
    enabled: true,
    connected: Boolean(state.connected ?? payload.connected),
    status: state.status || payload.status || 'idle',
    qr: state.qr || '',
    pairingCode: state.pairingCode || '',
    phoneNumber: state.phoneNumber || '',
    displayName: state.displayName || '',
    lastError: state.lastError || payload.lastError || payload.job?.error || '',
    job: payload.job || null,
    sessionStored: Boolean(state.connected || state.status === 'waiting-for-link' || payload.activeEngine)
  };
  whatsappWorkerCache.set(whatsappWorkerTenantId(), mapped);
  return mapped;
}
async function startWhatsAppWorker(phoneNumber = '') {
  const tenantId = whatsappWorkerTenantId();
  const payload = await whatsappWorkerRequest('/internal/connect', {
    tenantId, method: phoneNumber ? 'text' : 'qr', ...(phoneNumber ? { phoneNumber } : {})
  });
  return cacheWorkerStatus(payload);
}
async function stopWhatsAppWorker(logout = false) {
  const tenantId = whatsappWorkerTenantId();
  const payload = await whatsappWorkerRequest(logout ? '/internal/logout' : '/internal/disconnect', { tenantId });
  return cacheWorkerStatus(payload);
}
async function sendWhatsAppWorkerText(chatId, message) {
  const tenantId = whatsappWorkerTenantId();
  return whatsappWorkerRequest('/internal/send', { tenantId, chatId, message });
}
export async function handleWhatsAppWorkerEvent(event) {
  const tenantId = whatsappWorkerTenantId();
  const updates = event?.messages || [];
  for (const item of updates) {
    const jid = String(item?.key?.remoteJid || '');
    if (!jid || item.key?.fromMe || jid === 'status@broadcast' || jid.endsWith('@broadcast')) continue;
    const messageText = String(textOf(item.message || {}) || '').trim();
    if (!messageText) continue;
    const messageId = 'whatsapp:' + String(item.key?.id || item.messageTimestamp || Date.now());
    if (jid.endsWith('@g.us')) {
      const group = item.workerGroup;
      if (group && Array.isArray(group.participants)) {
        const participant = String(item.key?.participant || '');
        const sameJid = (a, b) => String(a || '').split(':')[0].split('@')[0] === String(b || '').split(':')[0].split('@')[0];
        const actor = group.participants.find(member => sameJid(member.id, participant));
        const bot = group.participants.find(member => sameJid(member.id, group.botJid));
        const handled = await handleGroupMessage({
          platform: 'whatsapp',
          chatId: jid,
          text: messageText,
          senderId: participant,
          senderName: actor?.name || participant,
          isAdmin: Boolean(actor?.admin),
          isBotAdmin: Boolean(bot?.admin),
          memberCount: group.participants.length,
          admins: group.participants.filter(member => member.admin).map(member => member.id),
          inviteLink: String(group.inviteLink || ''),
          replyTo: item.message?.extendedTextMessage?.contextInfo?.participant || '',
          send: (chatId, reply) => sendWhatsAppWorkerText(chatId, reply),
          action: async (name, data = {}) => {
            try {
              const result = await whatsappWorkerRequest('/internal/group-action', {
                tenantId,
                chatId: jid,
                action: name,
                ...data,
                messageKey: (() => {
                  const quoted = item.message?.extendedTextMessage?.contextInfo;
                  return quoted?.stanzaId
                    ? { remoteJid: jid, id: String(quoted.stanzaId), participant: String(quoted.participant || ''), fromMe: false }
                    : item.key;
                })()
              });
              return result.message || 'Aksi grup selesai.';
            } catch (error) {
              return 'Aksi grup gagal: ' + String(error?.message || 'konektor tidak tersedia').slice(0, 240);
            }
          }
        });
        if (handled) continue;
      }
      if (!messageText.startsWith('.')) continue;
    }
    await handleExternalMessage({
      platform: 'whatsapp',
      conversationId: jid,
      senderId: item.key?.participant || jid,
      messageId,
      text: messageText,
      messageType: item.message?.imageMessage || item.message?.documentMessage || item.message?.videoMessage ? 'media' : 'text'
    }, (chatId, reply) => sendWhatsAppWorkerText(chatId, reply));
  }
  return { ok: true, tenantId, processed: updates.length };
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
  if (whatsappWorkerEnabled()) return startWhatsAppWorker(phoneNumber);
  const normalizedPhone = phoneNumber ? normalizePhoneNumber(phoneNumber) : '';
  if (whatsappStartPromise.current) {
    if (!normalizedPhone) return whatsappStartPromise.current;
    // Wait for an in-flight QR startup, then create a dedicated pairing-code session.
    await whatsappStartPromise.current.catch(() => {});
    if (whatsappState.pairingCode) return getWhatsAppStatus();
  }
  if (whatsappSocket.current && whatsappState.connected) return getWhatsAppStatus();
  if (whatsappSocket.current && !normalizedPhone && (whatsappState.status === 'waiting-for-link' || whatsappState.status === 'connecting')) {
    return getWhatsAppStatus();
  }

  const generation = ++whatsappSocketGeneration.current;
  // Only a new, explicit pairing request replaces an unregistered socket.
  if (whatsappSocket.current && normalizedPhone && !whatsappState.connected) {
    whatsappState.active = false;
    if (whatsappReconnectTimer.current) clearTimeout(whatsappReconnectTimer.current);
    whatsappReconnectTimer.current = null;
    const previousSocket = whatsappSocket.current;
    whatsappSocket.current = null;
    try { previousSocket.end(new Error('Pairing session refreshed')); } catch {}
    whatsappState.status = 'disconnected';
    whatsappState.pairingCode = '';
    whatsappState.qr = '';
  }

  whatsappStartPromise.current = (async () => {
    const deps = await whatsappDependencies();
    if (generation !== whatsappSocketGeneration.current) throw new Error('Permintaan koneksi WhatsApp dibatalkan.');
    const latest = await deps.fetchLatestBaileysVersion?.().catch(() => null);
    if (generation !== whatsappSocketGeneration.current) throw new Error('Permintaan koneksi WhatsApp dibatalkan.');
    await fs.mkdir(getWhatsAppAuthDir(), { recursive: true, mode: 0o700 });
    await restoreWhatsAppAuthSnapshot();
    const { state, saveCreds } = await deps.useMultiFileAuthState(getWhatsAppAuthDir());
    if (generation !== whatsappSocketGeneration.current) throw new Error('Permintaan koneksi WhatsApp dibatalkan.');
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
    whatsappSocket.current = socket;
    socket.ev.on('creds.update', async (...args) => {
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket) return;
      try {
        await saveCreds(...args);
        await saveWhatsAppAuthSnapshot();
      } catch (error) {
        whatsappState.lastError = 'Sinkronisasi sesi WhatsApp ke database gagal.';
        console.warn('[whatsapp-session-save]', error?.message || error);
      }
    });
    socket.ev.on('connection.update', async update => {
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket) return;
      if (update.qr) {
        whatsappState.status = 'waiting-for-link';
        try {
          const qrDataUrl = await deps.QRCode.toDataURL(update.qr, { width: 280, margin: 1, errorCorrectionLevel: 'M' });
          if (generation === whatsappSocketGeneration.current && whatsappSocket.current === socket) whatsappState.qr = qrDataUrl;
        } catch (error) {
          if (generation === whatsappSocketGeneration.current && whatsappSocket.current === socket) whatsappState.lastError = `QR gagal dibuat: ${error.message}`;
        }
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
          if (whatsappReconnectTimer.current) clearTimeout(whatsappReconnectTimer.current);
          whatsappReconnectTimer.current = setTimeout(() => {
            if (generation !== whatsappSocketGeneration.current || !whatsappState.active) return;
            whatsappReconnectTimer.current = null;
            whatsappSocket.current = null;
            startWhatsApp().catch(error => {
              if (generation === whatsappSocketGeneration.current) {
                whatsappState.lastError = error.message;
                whatsappState.status = 'error';
              }
            });
          }, 5000);
        } else {
          whatsappState.status = 'disconnected';
        }
      }
    });
    socket.ev.on('group-participants.update', async update => {
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket) return;
      const metadata = await socket.groupMetadata(update.id).catch(() => null);
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket) return;
      for (const participant of update.participants || []) {
        const joined = update.action === 'add';
        if (!joined && update.action !== 'remove') continue;
        await groupMemberNotice({ chatId: update.id, platform: 'whatsapp', user: participant.split('@')[0], group: metadata?.subject || 'grup', joined, send: (id, text) => sendWhatsAppText(id, text) }).catch(error => console.warn('[whatsapp-group-notice]', error.message));
      }
    });
    socket.ev.on('messages.upsert', async event => {
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket || event.type !== 'notify') return;
      for (const item of event.messages || []) {
        const jid = item.key?.remoteJid || '';
        if (!jid || item.key?.fromMe || jid === 'status@broadcast' || jid.endsWith('@broadcast')) continue;
        const body = item.message || {};
        const messageText = String(textOf(body) || '').trim();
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
              if (kind === 'settitle') {
                const subject = String(data.text || '').trim().slice(0, 100);
                if (!subject) return 'Masukkan nama grup baru.';
                await socket.groupUpdateSubject(jid, subject);
                return 'Nama grup berhasil diperbarui.';
              }
              if (kind === 'setdesc') {
                const description = String(data.text || '').trim().slice(0, 2048);
                if (!description) return 'Masukkan deskripsi grup baru.';
                await socket.groupUpdateDescription(jid, description);
                return 'Deskripsi grup berhasil diperbarui.';
              }
              if (!target || !target.includes('@')) return 'Balas pesan anggota atau gunakan nomor/ID WhatsApp.';
              if (kind === 'kick') await socket.groupParticipantsUpdate(jid, [target], 'remove');
              else if (kind === 'promote') await socket.groupParticipantsUpdate(jid, [target], 'promote');
              else if (kind === 'demote') await socket.groupParticipantsUpdate(jid, [target], 'demote');
              else return 'Aksi tidak didukung konektor ini.';
              return 'Aksi grup berhasil dikirim ke WhatsApp.';
            };
            const handled = await handleGroupMessage({ platform: 'whatsapp', chatId: jid, text: messageText, senderId: participant, senderName: actor?.name || participant, isAdmin: Boolean(actor?.admin || actor?.isAdmin), isBotAdmin: Boolean(botParticipant?.admin || botParticipant?.isAdmin), memberCount: metadata?.participants?.length, admins, inviteLink: await socket.groupInviteCode(jid).then(code => `https://chat.whatsapp.com/${code}`).catch(() => ''), replyTo: item.message?.extendedTextMessage?.contextInfo?.participant || '', send: (id, reply) => sendWhatsAppText(id, reply), action });
            if (handled) continue;
            if (messageText.startsWith('.')) {
              await handleExternalMessage({ platform: 'whatsapp', conversationId: jid, senderId: participant, messageId: `whatsapp:${item.key?.id || `${jid}:${item.messageTimestamp || Date.now()}`}`, text: messageText, messageType: 'text' }, (chatId, reply) => sendWhatsAppText(chatId, reply));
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
          }, (chatId, reply) => sendWhatsAppText(chatId, reply));
        } catch (error) {
          whatsappState.lastError = error?.message || 'Gagal memproses pesan WhatsApp.';
          console.warn('[whatsapp-message]', whatsappState.lastError);
        }
      }
    });

    if (normalizedPhone && !state.creds.registered) {
      // Request a code only for an explicit user action, after the WebSocket is open.
      await waitForWhatsAppSocketOpen(socket, 45000);
      if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket || !whatsappState.active) {
        throw new Error('Sesi pairing WhatsApp berubah sebelum kode dibuat. Minta kode baru.');
      }
      try {
        const code = await socket.requestPairingCode(normalizedPhone);
        if (generation !== whatsappSocketGeneration.current || whatsappSocket.current !== socket) {
          throw new Error('Permintaan kode pairing sudah tidak berlaku.');
        }
        whatsappState.pairingCode = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
        if (!whatsappState.pairingCode) throw new Error('Baileys tidak mengembalikan kode pairing.');
        whatsappState.status = 'waiting-for-link';
        whatsappState.lastError = '';
      } catch (error) {
        whatsappState.pairingCode = '';
        whatsappState.status = 'error';
        whatsappState.lastError = `Gagal membuat kode pairing WhatsApp: ${error?.message || 'kesalahan tidak diketahui'}`;
        throw new Error(whatsappState.lastError);
      }
    }
    return getWhatsAppStatus();
  })().catch(error => {
    if (generation === whatsappSocketGeneration.current) {
      whatsappState.active = false;
      whatsappState.connected = false;
      whatsappState.status = 'error';
      whatsappState.lastError = error?.message || 'Konektor WhatsApp gagal dimulai.';
    }
    throw error;
  }).finally(() => { whatsappStartPromise.current = null; });
  return whatsappStartPromise.current;
}

export async function sendWhatsAppText(chatId, text) {
  if (whatsappWorkerEnabled()) return sendWhatsAppWorkerText(chatId, text);
  if (!whatsappSocket.current || !whatsappState.connected) throw new Error('WhatsApp belum terhubung. Tautkan akun terlebih dahulu.');
  return whatsappSocket.current.sendMessage(String(chatId), { text: String(text || '').slice(0, 3900) });
}

export async function stopWhatsApp({ logout = false } = {}) {
  if (whatsappWorkerEnabled()) return stopWhatsAppWorker(logout);
  ++whatsappSocketGeneration.current;
  whatsappState.active = false;
  if (whatsappReconnectTimer.current) clearTimeout(whatsappReconnectTimer.current);
  whatsappReconnectTimer.current = null;
  const socket = whatsappSocket.current;
  whatsappSocket.current = null;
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
    await fs.rm(getWhatsAppAuthDir(), { recursive: true, force: true });
    const context = getTenantContext();
    if (context) await deletePlatformSession(context, 'whatsapp', 'baileys-auth');
    whatsappState.phoneNumber = '';
    whatsappState.displayName = '';
  }
  return getWhatsAppStatus();
}

export async function refreshWhatsAppStatus() {
  if (whatsappWorkerEnabled()) {
    const tenantId = whatsappWorkerTenantId();
    const payload = await whatsappWorkerRequest('/internal/status?tenantId=' + encodeURIComponent(tenantId), null, 'GET');
    return cacheWorkerStatus(payload);
  }
  return getWhatsAppStatus();
}

export function getWhatsAppStatus() {
  if (whatsappWorkerEnabled()) {
    const tenantId = whatsappWorkerTenantId();
    whatsappWorkerRequest('/internal/status?tenantId=' + encodeURIComponent(tenantId), null, 'GET')
      .then(cacheWorkerStatus)
      .catch(error => {
        const current = whatsappWorkerCache.get(tenantId) || { enabled: true, connected: false, status: 'idle', qr: '', pairingCode: '', phoneNumber: '', displayName: '', sessionStored: false };
        whatsappWorkerCache.set(tenantId, { ...current, lastError: error?.message || 'Status server WhatsApp belum dapat dimuat.' });
      });
    return whatsappWorkerCache.get(tenantId) || { enabled: true, connected: false, status: 'idle', qr: '', pairingCode: '', phoneNumber: '', displayName: '', lastError: '', sessionStored: false };
  }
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

export async function syncTikTokWorkerConfig() {
  const tenantId = whatsappWorkerTenantId();
  const settings = getDb().settings;
  return whatsappWorkerRequest('/internal/tiktok/config', {
    tenantId,
    bridgeBaseUrl: settings.bridgeBaseUrl || '',
    bridgeApiToken: settings.bridgeApiToken || '',
    webhookSecret: settings.webhookSecret || '',
    enabled: settings.botEnabled !== false
  });
}

export async function startConfiguredConnectors() {
  const settings = getDb().settings;
  if (process.env.TIKTOK_WORKER_ENABLED === 'true' && settings.bridgeApiToken && settings.webhookSecret) {
    syncTikTokWorkerConfig().catch(error => console.warn('[tiktok-worker-config]', String(error?.message || error).slice(0, 180)));
  }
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
