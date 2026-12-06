import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTenantBaileysEngine } from './baileys-engine.js';

const waitFor = async predicate => {
  const until = Date.now() + 1500;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for tenant engine');
};

test('tenant engine composes manager, Baileys socket, private/group handlers and session slots', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-tenant-engine-'));
  const seenMessages = [];
  const seenNotices = [];
  const sessionKeys = [];
  let socket;
  const engine = createTenantBaileysEngine({
    context: { userId: 'tenant-integration-test' },
    dataDir,
    loadSession: async (_tenant, key) => { sessionKeys.push('load:' + key); return null; },
    saveSession: async (_tenant, key) => { sessionKeys.push('save:' + key); },
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({
        state: { creds: { registered: true } },
        saveCreds: async () => {}
      }),
      makeWASocket: () => (socket = {
        ev: new EventEmitter(),
        ws: { readyState: 1 },
        user: { id: 'bot@s.whatsapp.net' },
        end: () => {},
        sendMessage: async (chatId, message) => ({ chatId, message }),
        groupMetadata: async () => ({ subject: 'Test group', participants: [] }),
        groupInviteCode: async () => 'test-invite'
      })
    }),
    handleExternalMessageFn: async message => { seenMessages.push(message); },
    handleGroupMessageFn: async () => true,
    groupMemberNoticeFn: async notice => { seenNotices.push(notice); }
  });

  try {
    const result = await engine.connect();
    assert.equal(result.pending, true);
    assert.ok(sessionKeys.includes('load:whatsapp:baileys:auth'));

    socket.ev.emit('connection.update', { connection: 'open' });
    await waitFor(() => engine.getStatus().status === 'connected');
    const sent = await engine.sendText('6281@s.whatsapp.net', 'hello');
    assert.equal(sent.message.text, 'hello');

    socket.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { remoteJid: '6281@s.whatsapp.net', id: 'private-1' },
        message: { conversation: '.menu' }
      }]
    });
    await waitFor(() => seenMessages.length === 1);
    assert.equal(seenMessages[0].text, '.menu');

    socket.ev.emit('group-participants.update', {
      id: 'group@g.us', action: 'add', participants: ['6282@s.whatsapp.net']
    });
    await waitFor(() => seenNotices.length === 1);
    assert.equal(seenNotices[0].joined, true);

    await engine.disconnect('integration-test');
    assert.equal(engine.getStatus().status, 'idle');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
