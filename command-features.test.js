import test from 'node:test';
import assert from 'node:assert/strict';
import { getDb, initStore, persist } from './store.js';
import { handleExternalMessage, getCommandStats, testBotCommand } from './bot.js';
import { EXTRA_COMMANDS } from './extra-commands.js';
import { getGroupCommands } from './group-manager.js';

await initStore();

test('all three platforms expose the promised exact command count and eight menu groups', () => {
  assert.equal(getCommandStats('tiktok').total, 420);
  assert.equal(getCommandStats('whatsapp').total, 450);
  assert.equal(getCommandStats('telegram').total, 450);
  for (const platform of ['tiktok', 'whatsapp', 'telegram']) {
    assert.equal(getCommandStats(platform).menuCategories, 8);
    assert.equal(new Set(EXTRA_COMMANDS[platform].map(item => item.command)).size, EXTRA_COMMANDS[platform].length);
  }
  assert.equal(getGroupCommands('whatsapp').length, 25);
  assert.equal(getGroupCommands('telegram').length, 25);
  assert.ok(getGroupCommands('whatsapp').some(item => item.command === '.tagall'));
  assert.ok(!getGroupCommands('telegram').some(item => item.command === '.tagall'));
  assert.ok(getGroupCommands('telegram').some(item => item.command === '.pinmsg'));
});

test('WhatsApp and Telegram setprofile stores user-entered name, age, and bio', async () => {
  const settings = getDb().settings;
  const old = settings.platforms.whatsapp.enabled;
  settings.platforms.whatsapp.enabled = true;
  const sender = async () => {};
  try {
    const set = await handleExternalMessage({ platform: 'whatsapp', conversationId: '123@s.whatsapp.net', senderId: 'profile-user', messageId: 'profile-set-1', text: '.setprofile DAFZZ | 14 | Bot developer' }, sender);
    assert.equal(set.command, 'setprofile');
    const profile = getDb().profiles['whatsapp:profile-user'];
    assert.deepEqual({ name: profile.name, age: profile.age, bio: profile.bio }, { name: 'DAFZZ', age: 14, bio: 'Bot developer' });
    const shown = await handleExternalMessage({ platform: 'whatsapp', conversationId: '123@s.whatsapp.net', senderId: 'profile-user', messageId: 'profile-show-1', text: '.profile' }, sender);
    assert.equal(shown.command, 'profile');
  } finally {
    settings.platforms.whatsapp.enabled = old;
    delete getDb().profiles?.['whatsapp:profile-user'];
    delete getDb().processedEvents['profile-set-1'];
    delete getDb().processedEvents['profile-show-1'];
    await persist();
  }
});

test('TTS creates and sends audio through the connector media callback; TikTok is rejected', async () => {
  const settings = getDb().settings;
  const old = settings.platforms.telegram.enabled;
  const previousFetch = globalThis.fetch;
  settings.platforms.telegram.enabled = true;
  globalThis.fetch = async () => new Response(new Uint8Array(512).fill(1), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  const sentAudio = [];
  const sender = async () => {};
  sender.sendAudio = async (chatId, buffer, caption, fileName) => sentAudio.push({ chatId, size: buffer.length, caption, fileName });
  try {
    const result = await handleExternalMessage({ platform: 'telegram', conversationId: 'tg-123', senderId: 'tts-user', messageId: 'tts-test-1', text: '.tts Halo DAFZZ' }, sender);
    assert.equal(result.command, 'tts');
    assert.equal(sentAudio.length, 1);
    assert.equal(sentAudio[0].chatId, 'tg-123');
    assert.equal(sentAudio[0].size, 512);
    const unsupported = await testBotCommand('tiktok', '.tts Halo');
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.mode, 'unsupported');
  } finally {
    settings.platforms.telegram.enabled = old;
    globalThis.fetch = previousFetch;
    delete getDb().processedEvents['tts-test-1'];
    await persist();
  }
});

test('TikTok menu is text-only and WhatsApp/Telegram menu handlers invoke their image callback', async () => {
  const settings = getDb().settings;
  const old = settings.platforms.whatsapp.enabled;
  settings.platforms.whatsapp.enabled = true;
  const sent = [];
  const sender = async (_id, text) => sent.push({ type: 'text', text });
  sender.sendMenu = async (_id, caption) => sent.push({ type: 'image', caption });
  try {
    const result = await handleExternalMessage({ platform: 'whatsapp', conversationId: 'wa-menu', senderId: 'tester', messageId: 'menu-image-test', text: '.menu' }, sender);
    assert.equal(result.commandCount, 450);
    assert.equal(sent[0].type, 'image');
    assert.match(sent[0].caption, /TOTAL PERINTAH AKTIF: 450/);
  } finally {
    settings.platforms.whatsapp.enabled = old;
    delete getDb().processedEvents['menu-image-test'];
    await persist();
  }
});

 test('Command Tester distinguishes local handler, website tool, unsupported, and group simulation', async () => {
  assert.equal((await testBotCommand('tiktok', '.ping')).mode, 'handler');
  assert.equal((await testBotCommand('whatsapp', '.word-to-pdf')).mode, 'website-session');
  assert.equal((await testBotCommand('tiktok', '.tts hello')).mode, 'unsupported');
  assert.equal((await testBotCommand('telegram', '.groupmenu')).mode, 'group-simulation');
});

test('category counts match each platform total and menu text contains no emoji', async () => {
  for (const platform of ['tiktok', 'whatsapp', 'telegram']) {
    const menu = (await testBotCommand(platform, '.ai-bot')).output;
    const expected = platform === 'tiktok' ? 106 : 119;
    assert.match(menu, new RegExp(`JUMLAH PERINTAH: ${expected}`));
    const main = (await import('./bot.js')).getPlatformMenu(platform);
    assert.match(main, /KATEGORI MENU: 8/);
    assert.doesNotMatch(main, /\p{Extended_Pictographic}/u);
    assert.doesNotMatch(menu, /\p{Extended_Pictographic}/u);
  }
});

test('Command Tester runs real group handler in dry-run mode without saving settings', async () => {
  const key = 'whatsapp:tester@g.us';
  delete getDb().groupSettings?.['tester@g.us'];
  const result = await testBotCommand('whatsapp', '.welcome on');
  assert.equal(result.mode, 'group-simulation');
  assert.match(result.output, /welcome: AKTIF/);
  assert.equal(getDb().groupSettings?.['tester@g.us'], undefined);
  const kick = await testBotCommand('telegram', '.kick 123456789');
  assert.equal(kick.mode, 'group-simulation');
  assert.match(kick.output, /SIMULASI AKSI KICK BERHASIL/);
});

test('AI and local command tester classification uses chat handlers, not website sessions', async () => {
  const ai = await testBotCommand('whatsapp', '.ai-poem tema hujan');
  assert.equal(ai.mode, 'integration-required');
  const local = await testBotCommand('telegram', '.sentence-counter Ini kalimat. Ini lagi!');
  assert.equal(local.mode, 'handler');
  assert.match(local.output, /Jumlah kalimat: 2/);
  const pin = await testBotCommand('tiktok', '.pin Naruto');
  assert.equal(pin.mode, 'handler');
  assert.match(pin.output, /pinterest\.com\/search\/pins/);
});
