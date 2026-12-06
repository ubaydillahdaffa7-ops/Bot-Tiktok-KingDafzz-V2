import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBaileysAdapter } from './whatsapp-engines/baileys-adapter.js';

test('Baileys adapter restores and saves only its own tenant session', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-baileys-adapter-'));
  const saved = [];
  const events = [];
  let createdSocket;
  const adapter = createBaileysAdapter({
    dataDir,
    openTimeoutMs: 1000,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({
        state: { creds: { registered: true } },
        saveCreds: async () => {}
      }),
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
      makeWASocket: options => {
        assert.equal(options.auth.creds.registered, true);
        const ev = new EventEmitter();
        createdSocket = {
          ev,
          end: () => events.push('socket:stop'),
          sendMessage: async (chatId, message) => ({ chatId, message })
        };
        setTimeout(() => ev.emit('connection.update', { connection: 'open' }), 5);
        return createdSocket;
      }
    })
  });

  try {
    const result = await adapter.start({
      tenantId: 'tenant-a',
      session: { 'creds.json': JSON.stringify({ registered: true }) },
      saveSession: async snapshot => saved.push(snapshot)
    });
    assert.equal(result.connected, true);
    assert.equal(adapter.getStatus().connected, true);
    const sent = await adapter.sendText('12345@s.whatsapp.net', 'uji');
    assert.equal(sent.message.text, 'uji');
    await adapter.stop();
    assert.equal(adapter.getStatus().connected, false);
    assert.deepEqual(events, ['socket:stop']);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Baileys adapter rejects when the connection never opens', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-baileys-timeout-'));
  const adapter = createBaileysAdapter({
    dataDir,
    openTimeoutMs: 15,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({ state: {}, saveCreds: async () => {} }),
      makeWASocket: () => ({ ev: new EventEmitter(), end: () => {} })
    })
  });
  try {
    await assert.rejects(
      adapter.start({ tenantId: 'tenant-b', saveSession: async () => {} }),
      /tidak berhasil tersambung/
    );
    assert.equal(adapter.getStatus().connected, false);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
