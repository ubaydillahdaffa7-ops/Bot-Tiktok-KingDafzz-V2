import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDb, logActivity, persist, randomToken, pruneExpired } from './store.js';
import { askFreeAI, isFallbackAIResponse } from './ai.js';
import { handleBotCommand, BOT_COMMANDS, AI_TOOL_COMMANDS, LOCAL_AI_TOOL_COMMANDS } from './bot-commands.js';
import { EXTRA_COMMANDS, getExtraCommand, handleExtraCommand } from './extra-commands.js';
import { getGroupCommands, handleGroupMessage } from './group-manager.js';

const tools = JSON.parse(await fs.readFile(path.resolve('tools.json'), 'utf8'));
const CATEGORIES = [
  ['ai-bot', 'AI & Bot Commands'],
  ['foto', 'Foto & Desain'],
  ['teks', 'Teks & Data'],
  ['file', 'Dokumen & File'],
  ['konverter', 'Konverter & Kalkulator'],
  ['keamanan', 'Keamanan & Privasi'],
  ['web', 'Web & Developer']
];
const CORE_COMMANDS = [
  { name: 'menu', command: '.menu', description: 'Tampilkan menu utama' },
  { name: 'help', command: '.help', description: 'Panduan penggunaan bot' },
  { name: 'info', command: '.info', description: 'Informasi bot' },
  { name: 'cancel', command: '.cancel', description: 'Batalkan sesi tool' }
];
const PLATFORM_CATEGORY_COMMANDS = {
  tiktok: [...CATEGORIES.map(([slug]) => `.${slug}`), '.chat-tools'],
  whatsapp: CATEGORIES.map(([slug]) => `.${slug}`),
  telegram: CATEGORIES.map(([slug]) => `.${slug}`)
};

function totalCommands(platform) {
  const extraCount = EXTRA_COMMANDS[platform]?.length || 0;
  const groupCount = platform === 'whatsapp' || platform === 'telegram' ? getGroupCommands(platform).length : 0;
  return tools.length + CORE_COMMANDS.length + PLATFORM_CATEGORY_COMMANDS[platform].length + extraCount + groupCount;
}

function menuText(platform = 'tiktok') {
  const tiktok = platform === 'tiktok';
  const extraCount = EXTRA_COMMANDS[platform]?.length || 0;
  const aiCount = 101 + 1 + CORE_COMMANDS.length + (tiktok ? 0 : extraCount);
  const rows = [
    [`AI & Bot Commands`, aiCount, '.ai-bot'],
    ...CATEGORIES.slice(1).map(([slug, name]) => [name, tools.filter(tool => tool.category === slug).length + 1, `.${slug}`]),
    tiktok ? ['Perintah Chat', extraCount + 1, '.chat-tools'] : ['Grup', getGroupCommands(platform).length, '.groupmenu']
  ];
  return [
    '╔════════════════════════════════════╗',
    `║       D A F Z Z   B O T  /  ${platform.toUpperCase()}       ║`,
    '╚════════════════════════════════════╝',
    `TOTAL PERINTAH AKTIF: ${totalCommands(platform)}`,
    `KATEGORI MENU: 8`,
    '────────────────────────────────────',
    ...rows.map((row, index) => `${String(index + 1).padStart(2, '0')}. ${row[0]}  [${row[1]}]
    Buka: ${row[2]}`),
    '────────────────────────────────────',
    'Perintah dasar: .menu | .help | .info | .cancel',
    'Semua perintah memakai awalan titik (.)',
    tiktok ? 'Perintah media langsung dan Grup tidak didukung oleh TikTok Bridge.' : 'Foto menu dikirim di atas. Fitur grup tersedia melalui .groupmenu.',
    '╔════════════════════════════════════╗',
    '║             DAFZZ TOOLS            ║',
    '╚════════════════════════════════════╝'
  ].join('\n');
}

function categoryEntries(categorySlug, platform) {
  const platformExtras = EXTRA_COMMANDS[platform] || [];
  if (categorySlug === 'ai-bot') {
    return [
      ...tools.filter(tool => tool.category === 'ai-bot').map(tool => ({ command: tool.command || `.${tool.slug}`, name: tool.name, description: tool.description })),
      ...CORE_COMMANDS,
      { command: '.ai-bot', name: 'Buka kategori AI & Bot Commands', description: 'Navigasi kategori' },
      ...(platform === 'tiktok' ? [] : platformExtras)
    ];
  }
  if (categorySlug === 'chat-tools') {
    return [
      { command: '.chat-tools', name: 'Buka kategori Perintah Chat', description: 'Navigasi kategori' },
      ...platformExtras
    ];
  }
  if (categorySlug === 'group') return getGroupCommands(platform);
  return [
    ...tools.filter(tool => tool.category === categorySlug && tool.group !== 'bot-command' && tool.group !== 'featured')
      .map(tool => ({ command: `.${tool.slug}`, name: tool.name, description: tool.description })),
    { command: `.${categorySlug}`, name: 'Buka kategori', description: 'Navigasi kategori' }
  ];
}

function categoryText(categorySlug, platform = 'tiktok', page = 1) {
  const entries = categoryEntries(categorySlug, platform);
  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const currentPage = Math.max(1, Math.min(totalPages, Number(page) || 1));
  const pageItems = entries.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const name = categorySlug === 'chat-tools' ? 'PERINTAH CHAT' : categorySlug === 'group'
    ? 'PENGELOLAAN GRUP' : CATEGORIES.find(([slug]) => slug === categorySlug)?.[1] || categorySlug;
  const lines = pageItems.map(item => `${item.command}  |  ${String(item.name || '').replace(/\s+/g, ' ').slice(0, 110)}`);
  return [
    `╔════ ${name.toUpperCase()} ════╗`,
    `JUMLAH PERINTAH: ${entries.length}  |  HALAMAN ${currentPage}/${totalPages}`,
    '────────────────────────────────────',
    ...lines,
    '────────────────────────────────────',
    totalPages > 1 ? `Halaman berikutnya: .${categorySlug} ${Math.min(totalPages, currentPage + 1)} | Sebelumnya: .${categorySlug} ${Math.max(1, currentPage - 1)}` : 'Semua perintah pada kategori ini ditampilkan.',
    '╚══════════════════════════════════╝'
  ].join('\n').slice(0, 3900);
}

function publicBase() {
  const configured = getDb().settings.publicBaseUrl || process.env.APP_PUBLIC_URL;
  return String(configured || '').replace(/\/$/, '');
}

export function makePublicBase() { return publicBase(); }

let outgoingQueue = Promise.resolve();
let lastOutgoingAt = 0;

export function sendTikTokText(conversationId, text, idempotencyKey) {
  const operation = outgoingQueue.then(async () => {
    const wait = Math.max(0, 3100 - (Date.now() - lastOutgoingAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const settings = getDb().settings;
    if (!settings.bridgeBaseUrl || !settings.bridgeApiToken) throw new Error('Bridge TikTok belum dikonfigurasi di halaman Admin.');
    const base = settings.bridgeBaseUrl.replace(/\/$/, '');
    const response = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.bridgeApiToken}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey || crypto.randomUUID()
      },
      body: JSON.stringify({ conversation_id: conversationId, text: String(text).slice(0, 3900) }),
      signal: AbortSignal.timeout(12_000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Bridge TikTok menolak pesan (${response.status}): ${payload.detail || payload.message || 'permintaan gagal'}`);
    lastOutgoingAt = Date.now();
    return payload;
  });
  outgoingQueue = operation.catch(() => {});
  return operation;
}

function findTool(message) {
  const command = String(message).trim().toLowerCase().split(/\s+/)[0];
  if (!command.startsWith('.')) return null;
  const slug = command.slice(1);
  return tools.find(tool => tool.slug === slug && !['bot-command', 'featured', 'ai-local'].includes(tool.group)) || null;
}

function normalizedMessage(event) {
  const data = event?.data && typeof event.data === 'object' ? event.data : (event?.payload || {});
  const message = data?.message && typeof data.message === 'object'
    ? data.message
    : (event?.message && typeof event.message === 'object' ? event.message : data);
  const conversation = data?.conversation || message?.conversation || {};
  const sender = data?.sender || message?.sender || {};
  const content = message?.content;
  const textValue = message?.text
    ?? message?.body
    ?? (typeof content === 'string' ? content : content?.text ?? content?.body)
    ?? data?.text
    ?? event?.text
    ?? '';
  const conversationId = message?.conversation_id
    ?? message?.conversationId
    ?? message?.conv_id
    ?? data?.conversation_id
    ?? data?.conversationId
    ?? conversation?.id
    ?? '';
  const senderId = message?.sender_id
    ?? message?.senderId
    ?? message?.from_user_id
    ?? data?.sender_id
    ?? data?.senderId
    ?? sender?.id
    ?? '';
  const messageType = message?.message_type
    ?? message?.content_type
    ?? content?.type
    ?? data?.message_type
    ?? '';
  return {
    text: typeof textValue === 'string' ? textValue : '',
    conversationId: String(conversationId),
    senderId: String(senderId),
    messageType: String(messageType),
    eventName: String(event?.type || event?.event || event?.event_type || event?.name || event?.kind || ''),
    eventId: String(event?.id || '')
  };
}

function createRunUrl(token, slug) {
  const base = publicBase();
  if (!base) return '';
  return `${base}/run/${token}?tool=${encodeURIComponent(slug)}`;
}

async function startToolSession(message, tool, eventId, sendText) {
  const db = getDb();
  const token = randomToken(24);
  const runUrl = createRunUrl(token, tool.slug);
  if (!runUrl) {
    await sendText(message.conversationId,
      `Tool ${tool.name} siap digunakan, tetapi alamat website belum diatur. Buka Konfigurasi Bot lalu isi URL publik HTTPS terlebih dahulu.`,
      `${eventId}:missing-url`);
    return;
  }
  db.sessions[token] = {
    token,
    platform: message.platform || 'tiktok',
    senderId: message.senderId,
    conversationId: message.conversationId,
    toolSlug: tool.slug,
    createdAt: Date.now(),
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    state: 'waiting-for-browser-result'
  };
  db.stats.toolLinks += 1;
  await persist();
  const reply = [
    `DAFZZ - ${tool.name.toUpperCase()}`,
    tool.description,
    '',
    'Buka halaman tool berikut. Kamu bisa memilih file atau memasukkan teks di halaman tersebut.',
    runUrl,
    '',
    'Setelah proses selesai, hasil akan dikirim kembali ke chat ini.',
    'Tautan sesi berlaku 24 jam.'
  ].join('\n');
  await sendText(message.conversationId, reply, `${eventId}:tool-link`);
}

async function processIncomingMessage(message, sendText) {
  const platform = message.platform || 'tiktok';
  const db = getDb();
  const enabled = platform === 'tiktok'
    ? db.settings.botEnabled !== false
    : db.settings.platforms?.[platform]?.enabled === true;
  if (!enabled) return { ignored: 'bot_disabled' };

  const rawText = String(message.text || '').trim();
  const id = String(message.messageId || crypto.createHash('sha256')
    .update(`${platform}:${message.conversationId}:${message.senderId}:${rawText}:${Date.now()}`)
    .digest('hex'));
  if (!message.conversationId) return { ignored: 'conversation_id_missing' };

  db.stats.received += 1;
  db.stats.byPlatform ||= { tiktok: 0, whatsapp: 0, telegram: 0 };
  db.stats.byPlatform[platform] = (db.stats.byPlatform[platform] || 0) + 1;
  logActivity('message_received', `Pesan masuk melalui ${platform}`);

  if (!rawText) {
    if (message.messageType === '8' || String(message.messageType || '').toLowerCase().includes('media')) {
      await sendText(message.conversationId,
        'Lampiran belum diproses langsung dari chat ini. Pilih perintah tool terlebih dahulu, lalu unggah file melalui halaman DAFZZ yang dikirim bot.',
        `${id}:media-notice`);
      db.stats.replied += 1;
      logActivity('bot_reply', `Pemberitahuan lampiran dikirim melalui ${platform}`);
    }
    await persist();
    return { ignored: 'empty_or_media' };
  }

  let command = rawText.toLowerCase();
  const categoryAliases = { '.media': '.foto', '.internet': '.web' };
  command = categoryAliases[command] || command;
  if (command === '.menu' || command === '.start') {
    const caption = menuText(platform);
    try {
      if ((platform === 'whatsapp' || platform === 'telegram') && typeof sendText.sendMenu === 'function') {
        await sendText.sendMenu(message.conversationId, caption, `${id}:menu`);
      } else {
        await sendText(message.conversationId, caption, `${id}:menu`);
      }
    } catch (error) {
      await sendText(message.conversationId, `${caption}\n\nBanner gagal dikirim: ${error.message}`, `${id}:menu-fallback`);
    }
    db.stats.replied += 1;
    logActivity('bot_reply', `Menu utama dikirim melalui ${platform}`);
    await persist();
    return { replied: true, type: 'menu', commandCount: totalCommands(platform) };
  }
  if (command === '.help') {
    const text = [
      '╔════ PANDUAN DAFZZ BOT ════╗',
      `.menu - menu utama (${totalCommands(platform)} perintah / 8 kategori)`,
      '.ai - bertanya langsung kepada AI',
      '.ai-bot - daftar perintah AI dan bot',
      '.commands - daftar 50 perintah utama tambahan',
      '.foto / .teks / .file / .konverter / .keamanan / .web - daftar tools',
      platform === 'tiktok' ? '.chat-tools - perintah chat yang tersedia di TikTok' : '.groupmenu - daftar 25 perintah pengelolaan grup',
      '.cancel - batalkan sesi tool sebelumnya',
      '.info - informasi dan jumlah perintah bot',
      '╚════════════════════════════╝',
      'Contoh penggunaan: .word-to-pdf'
    ].join('\n');
    await sendText(message.conversationId, text, `${id}:help`);
    db.stats.replied += 1;
    logActivity('bot_reply', `Panduan bot dikirim melalui ${platform}`);
    await persist();
    return { replied: true, type: 'help' };
  }
  if (command === '.cancel') {
    for (const [token, session] of Object.entries(db.sessions)) {
      if (session.platform === platform && session.senderId === message.senderId && session.conversationId === message.conversationId) delete db.sessions[token];
    }
    await sendText(message.conversationId, 'Sesi tool sebelumnya dibatalkan. Ketik .menu untuk mulai kembali.', `${id}:cancel`);
    db.stats.replied += 1;
    logActivity('bot_reply', `Sesi tool dibatalkan melalui ${platform}`);
    await persist();
    return { replied: true, type: 'cancel' };
  }
  if (command === '.info') {
    await sendText(message.conversationId, `╔════ INFO DAFZZ BOT ════╗\nPlatform: ${platform.toUpperCase()}\nTotal perintah: ${totalCommands(platform)}\nJumlah menu: 8\nTools utama: 401\nPerintah tambahan: ${CORE_COMMANDS.length + (EXTRA_COMMANDS[platform]?.length || 0)}\nPerintah grup: ${platform === 'tiktok' ? 0 : getGroupCommands(platform).length}\nKetik .menu untuk melihat daftar lengkap.\n╚════════════════════════╝`, `${id}:info`);
    db.stats.replied += 1;
    logActivity('bot_reply', `Informasi bot dikirim melalui ${platform}`);
    await persist();
    return { replied: true, type: 'info' };
  }

  const extraCommand = await handleExtraCommand(rawText, {
    platform, senderId: message.senderId, conversationId: message.conversationId
  });
  if (extraCommand) {
    if (extraCommand.type === 'audio') {
      if (typeof sendText.sendAudio !== 'function') {
        await sendText(message.conversationId, 'Perintah TTS tersedia pada WhatsApp dan Telegram yang sudah mendukung pengiriman audio.', `${id}:tts-unavailable`);
      } else {
        await sendText.sendAudio(message.conversationId, extraCommand.audio, extraCommand.caption, extraCommand.fileName);
      }
    } else {
      await sendText(message.conversationId, extraCommand.reply, `${id}:extra:${extraCommand.command}`);
    }
    db.stats.replied += 1;
    logActivity('bot_reply', `Perintah ${extraCommand.command} diproses melalui ${platform}`);
    await persist();
    return { replied: true, type: extraCommand.type, command: extraCommand.command };
  }

  const customCommand = await handleBotCommand(rawText);
  if (customCommand) {
    await sendText(message.conversationId, customCommand.reply, `${id}:custom:${customCommand.command}`);
    db.stats.replied += 1;
    if (customCommand.type === 'ai' && !isFallbackAIResponse(customCommand.reply)) db.stats.aiReplies = (db.stats.aiReplies || 0) + 1;
    logActivity(customCommand.type === 'ai' ? (isFallbackAIResponse(customCommand.reply) ? 'ai_error' : 'ai_reply') : 'bot_reply', `Perintah ${customCommand.command} diproses melalui ${platform}`);
    await persist();
    return { replied: true, type: 'bot-command', command: customCommand.command };
  }

  if (command === '.groupmenu' && (platform === 'whatsapp' || platform === 'telegram')) {
    await sendText(message.conversationId, categoryText('group', platform, 1), `${id}:category:group`);
    db.stats.replied += 1;
    logActivity('bot_reply', `Daftar kategori grup dikirim melalui ${platform}`);
    await persist();
    return { replied: true, type: 'category', category: 'group' };
  }

  const categoryMatch = rawText.match(/^\.([a-z0-9-]+)(?:\s+(\d+))?$/i);
  const categorySlug = categoryMatch?.[1]?.toLowerCase();
  const category = CATEGORIES.find(([slug]) => categorySlug === slug);
  const isChatTools = platform === 'tiktok' && categorySlug === 'chat-tools';
  const isGroupMenu = (platform === 'whatsapp' || platform === 'telegram') && categorySlug === 'group';
  if (category || isChatTools || isGroupMenu) {
    const slug = isGroupMenu ? 'group' : isChatTools ? 'chat-tools' : category[0];
    await sendText(message.conversationId, categoryText(slug, platform, categoryMatch?.[2] || 1), `${id}:category:${slug}`);
    db.stats.replied += 1;
    logActivity('bot_reply', `Daftar kategori ${slug} dikirim melalui ${platform}`);
    await persist();
    return { replied: true, type: 'category', category: slug };
  }

  const tool = findTool(rawText);
  if (tool) {
    await startToolSession({ ...message, platform }, tool, id, sendText);
    db.stats.replied += 1;
    logActivity('tool_link', `Tautan sesi tool ${tool.slug} dibuat melalui ${platform}`);
    await persist();
    return { replied: true, type: 'tool', slug: tool.slug };
  }

  const answer = await askFreeAI(rawText, { requesterIp: platform });
  await sendText(message.conversationId, answer, `${id}:ai-fallback`);
  db.stats.replied += 1;
  if (isFallbackAIResponse(answer)) {
    logActivity('ai_error', `Pesan fallback dikirim karena AI tidak tersedia melalui ${platform}`);
  } else {
    db.stats.aiReplies = (db.stats.aiReplies || 0) + 1;
    logActivity('ai_reply', `AI fallback memberikan balasan melalui ${platform}`);
  }
  await persist();
  return { replied: true, type: 'ai-fallback' };
}

export async function handleExternalMessage(message, sendText) {
  if (!message || typeof sendText !== 'function') throw new TypeError('Pesan dan fungsi pengiriman wajib tersedia.');
  const normalized = {
    platform: message.platform,
    conversationId: String(message.conversationId || ''),
    senderId: String(message.senderId || ''),
    messageId: String(message.messageId || ''),
    messageType: String(message.messageType || ''),
    text: String(message.text || '')
  };
  const db = getDb();
  const messageId = normalized.messageId;
  if (messageId && db.processedEvents[messageId]?.status === 'done') return { ignored: 'duplicate_message' };
  try {
    const result = await processIncomingMessage(normalized, sendText);
    if (messageId) {
      db.processedEvents[messageId] = { status: 'done', createdAt: Date.now(), platform: normalized.platform };
      const entries = Object.entries(db.processedEvents);
      if (entries.length > 4000) {
        entries.sort((a, b) => (a[1]?.createdAt || 0) - (b[1]?.createdAt || 0));
        for (const [key] of entries.slice(0, entries.length - 3500)) delete db.processedEvents[key];
      }
      await persist();
    }
    return result;
  } catch (error) {
    if (messageId) delete db.processedEvents[messageId];
    throw error;
  }
}

export async function handleTikTokEvent(event, requestOrigin = '') {
  const msg = normalizedMessage(event);
  if (!msg.conversationId) return { ignored: 'conversation_id_missing' };
  if (msg.eventName && !msg.eventName.includes('message.received')) return { ignored: 'not_incoming_message' };
  const id = msg.eventId || crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
  const result = await processIncomingMessage({
    platform: 'tiktok',
    conversationId: msg.conversationId,
    senderId: msg.senderId,
    messageId: id,
    messageType: msg.messageType,
    text: msg.text
  }, sendTikTokText);
  return result;
}

export function getCatalogStats() {
  return { total: tools.length, categories: CATEGORIES.map(([slug, name]) => ({ slug, name, count: tools.filter(tool => tool.category === slug).length })) };
}

export function getCommandStats(platform = 'tiktok') {
  return {
    platform,
    total: totalCommands(platform),
    catalogTools: tools.length,
    coreCommands: CORE_COMMANDS.length,
    categoryCommands: PLATFORM_CATEGORY_COMMANDS[platform]?.length || 0,
    extraCommands: EXTRA_COMMANDS[platform]?.length || 0,
    groupCommands: platform === 'whatsapp' || platform === 'telegram' ? getGroupCommands(platform).length : 0,
    menuCategories: 8
  };
}

export function getPlatformMenu(platform = 'tiktok') { return menuText(platform); }

export function findCatalogTool(slug) { return tools.find(tool => tool.slug === slug) || null; }

export async function testBotCommand(platform, rawText) {
  const name = String(rawText || '').trim().match(/^\.([a-z0-9-]+)/i)?.[1]?.toLowerCase();
  if (!name) return { ok: false, mode: 'invalid', output: 'Masukkan perintah dengan awalan titik.' };
  if (!['tiktok','whatsapp','telegram'].includes(platform)) return { ok: false, mode: 'invalid', output: 'Platform tidak dikenal.' };
  if (['menu','help','info','cancel'].includes(name)) return { ok: true, mode: 'handler', output: `Handler .${name} terdaftar untuk ${platform}.` };
  if (['ai-bot','foto','teks','file','konverter','keamanan','web'].includes(name)) return { ok: true, mode: 'handler', output: categoryText(name, platform, 1) };
  if (name === 'chat-tools' && platform === 'tiktok') return { ok: true, mode: 'handler', output: categoryText(name, platform, 1) };
  if (name === 'groupmenu' && platform !== 'tiktok') return { ok: true, mode: 'group-simulation', output: categoryText('group', platform, 1) };
  if (name === 'groupmenu' && platform === 'tiktok') return { ok: false, mode: 'unsupported', output: 'TikTok Bridge tidak memiliki fitur grup pada konektor ini.' };
  if (platform !== 'tiktok' && getGroupCommands(platform).some(item => item.name === name)) {
    const output = [];
    const targetChat = platform === 'whatsapp' ? 'tester@g.us' : 'tester-group';
    const handled = await handleGroupMessage({
      platform, chatId: targetChat, text: rawText, senderId: 'tester-admin', senderName: 'Command Tester',
      isAdmin: true, isBotAdmin: true, memberCount: 5, admins: ['tester-admin'], inviteLink: 'https://example.test/invite',
      replyTo: '123456789', dryRun: true, send: async (_chat, text) => output.push(String(text)),
      action: async (kind, data = {}) => `SIMULASI AKSI ${kind.toUpperCase()} BERHASIL${data.target ? ` UNTUK ${data.target}` : ''}.`
    });
    return { ok: Boolean(handled), mode: 'group-simulation', output: output.join('\n') || 'Handler grup dipanggil tanpa mengirim aksi ke grup asli.' };
  }
  if (AI_TOOL_COMMANDS.includes(name)) return { ok: true, mode: 'integration-required', output: `Handler AI .${name} tersedia. Pengujian jawaban memerlukan layanan AI aktif.` };
  if (LOCAL_AI_TOOL_COMMANDS.includes(name)) {
    const result = await handleBotCommand(rawText);
    return { ok: Boolean(result), mode: 'handler', output: result?.reply || `Handler lokal .${name} terdaftar.` };
  }
  const extraDefinition = getExtraCommand(name);
  if (extraDefinition) {
    if (!extraDefinition.platforms.includes(platform)) return { ok: false, mode: 'unsupported', output: `.${name} tidak didukung pada ${platform}.` };
    const result = await handleExtraCommand(rawText, { platform, senderId: 'command-tester', conversationId: 'command-tester', dryRun: true });
    if (name === 'tts') return { ok: true, mode: 'integration-required', output: result?.reply || 'Handler TTS tersedia. Pengiriman audio nyata membutuhkan koneksi akun platform dan layanan TTS.' };
    return { ok: true, mode: 'handler', output: result?.reply || `Handler .${name} terdaftar.` };
  }
  const tool = findTool(rawText);
  if (tool) return { ok: true, mode: 'website-session', output: `.${tool.slug} terdaftar. Handler membuat sesi website /run untuk menjalankan tool ${tool.name}. Pengolahan file/hasil harus diuji melalui halaman tool.` };
  if (BOT_COMMANDS.some(item => item.name === name)) {
    if (['ai','shortlink','anime','manga','randomanime','randommanga','topanime','character','pokemon','randompokemon','pokemonmove','github','repo','npm','book','author','country','university','weather','earthquake','iss','wiki','joke','dadjoke','fact','trivia','dog','cat','define'].includes(name)) {
      return { ok: true, mode: 'live-api-required', output: `Handler .${name} terdaftar. Pengujian hasilnya memerlukan akses layanan API eksternal.` };
    }
    const safeResult = await handleBotCommand(rawText);
    return { ok: Boolean(safeResult), mode: 'handler', output: safeResult?.reply || `Handler .${name} tidak memberi hasil.` };
  }
  return { ok: false, mode: 'missing', output: `Perintah .${name} tidak ditemukan pada handler ${platform}.` };
}
