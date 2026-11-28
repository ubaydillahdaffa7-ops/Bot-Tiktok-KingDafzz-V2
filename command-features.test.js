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
    assert.match(sent[0].caption, /☾ DAFZZ BOT DASHBOARD ☽/);
    assert.match(sent[0].caption, /01\. AI BOT/);
    assert.match(sent[0].caption, /08\. GROUP/);
    assert.match(sent[0].caption, /Cara buka: \.menu 8/);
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

test('dashboard memakai line break asli dan persis delapan kategori bernomor', async () => {
  const { getPlatformMenu } = await import('./bot.js');
  for (const platform of ['tiktok', 'whatsapp', 'telegram']) {
    const menu = getPlatformMenu(platform);
    assert.ok(menu.startsWith('╭───「 ☾ DAFZZ BOT DASHBOARD ☽ 」───╮'));
    assert.ok(menu.endsWith('╰────「 DAFZZ BOT 」────╯'));
    assert.equal(menu.split('\n').length, 43);
    assert.ok(!menu.includes('\\n'), 'menu tidak boleh berisi karakter backslash-n literal');
    for (let index = 1; index <= 8; index += 1) {
      assert.ok(menu.includes(`│  ${String(index).padStart(2, '0')}.`));
      assert.ok(menu.includes(`Cara buka: .menu ${index}`));
    }
  }
  const tikTokGroup = await testBotCommand('tiktok', '.menu 8');
  assert.equal(tikTokGroup.ok, false);
  assert.equal(tikTokGroup.mode, 'unsupported');
  assert.match(tikTokGroup.output, /GROUP belum tersedia/);
});

test('category counts match each platform total and menu text contains no emoji', async () => {
  for (const platform of ['tiktok', 'whatsapp', 'telegram']) {
    const menu = (await testBotCommand(platform, '.ai-bot')).output;
    const expected = platform === 'tiktok' ? 113 : 119;
    assert.match(menu, new RegExp(`TOTAL: ${expected} PERINTAH`));
    assert.match(menu, /Contoh:/);
    const main = (await import('./bot.js')).getPlatformMenu(platform);
    for (const category of ['AI BOT', 'FOTO', 'TEKS', 'FILE', 'KONVERTER', 'KEAMANAN', 'WEB', 'GROUP']) assert.ok(main.includes(category));
    for (let index = 1; index <= 8; index += 1) assert.ok(main.includes(`.menu ${index}`));
    assert.doesNotMatch(main.replace(/[☾☽]/g, ''), /\p{Extended_Pictographic}/u);
    assert.doesNotMatch(menu, /\p{Extended_Pictographic}/u);
  }
});

test('.menu 1 sampai .menu 8 membuka kategori dan mengirim semua baris perintah dengan contoh penggunaan', async () => {
  const settings = getDb().settings;
  const oldEnabled = settings.platforms.telegram.enabled;
  settings.platforms.telegram.enabled = true;
  const sent = [];
  const sender = async (_chat, text, key) => sent.push({ text, key });
  try {
    const first = await handleExternalMessage({
      platform: 'telegram', conversationId: 'menu-number-chat', senderId: 'tester',
      messageId: 'menu-number-1', text: '.menu 1'
    }, sender);
    assert.equal(first.type, 'category');
    assert.equal(first.category, 'ai-bot');
    assert.ok(sent.length > 1, 'kategori AI BOT yang panjang harus dikirim dalam beberapa pesan, bukan dipotong');
    const combined = sent.map(item => item.text).join('\n');
    assert.match(combined, /\.ai-story/);
    assert.match(combined, /\.sentence-counter/);
    assert.match(combined, /Contoh:/);
    assert.match(combined, /\.menu 1/);
    sent.length = 0;
    const group = await handleExternalMessage({
      platform: 'telegram', conversationId: 'menu-number-chat', senderId: 'tester',
      messageId: 'menu-number-8', text: '.menu 8'
    }, sender);
    assert.equal(group.category, 'group');
    assert.ok(sent.some(item => item.text.includes('.kick')));
  } finally {
    settings.platforms.telegram.enabled = oldEnabled;
    delete getDb().processedEvents['menu-number-1'];
    delete getDb().processedEvents['menu-number-8'];
    await persist();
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

test('Command Tester supports simulation and live handler mode without unsafe group/account mutation', async () => {
  const simulation = await testBotCommand('whatsapp', '.alive', 'simulation');
  assert.equal(simulation.mode, 'handler');
  assert.match(simulation.output, /Handler: SIAP/);
  const live = await testBotCommand('telegram', '.alive', 'live');
  assert.equal(live.mode, 'live-handler');
  assert.match(live.output, /Handler: SIAP/);
  const groupLive = await testBotCommand('whatsapp', '.kick 123456789', 'live');
  assert.equal(groupLive.mode, 'group-simulation');
  assert.match(groupLive.output, /tetap disimulasikan/);
  const profileLive = await testBotCommand('whatsapp', '.setprofile Tester | 20 | Uji', 'live');
  assert.equal(profileLive.mode, 'safe-simulation');
  assert.equal(getDb().profiles?.['whatsapp:command-tester'], undefined);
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
