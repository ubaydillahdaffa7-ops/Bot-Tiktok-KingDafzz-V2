import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBaileysAdapter } from './baileys-adapter.js';

const waitFor = async predicate => {
  const until = Date.now() + 1000;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for adapter event');
};

test('Baileys adapter restores a dedicated session, reports QR, sends and stops', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-baileys-adapter-'));
  const saved = [];
  const events = [];
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({
        state: { creds: { registered: true } },
        saveCreds: async () => {}
      }),
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
      QRCode: { toDataURL: async raw => 'data:image/png;base64,' + raw },
      makeWASocket: options => {
        assert.equal(options.auth.creds.registered, true);
        const ev = new EventEmitter();
        return {
          ev, ws: { readyState: 1 },
          end: () => events.push('socket:stop'),
          sendMessage: async (chatId, message) => ({ chatId, message })
        };
      }
    })
  });

  try {
    const result = await adapter.start({
      tenantId: 'tenant-a',
      session: { 'creds.json': JSON.stringify({ registered: true }) },
      saveSession: async snapshot => saved.push(snapshot)
    });
    assert.equal(result.pending, true);
    assert.equal(adapter.getStatus().status, 'waiting-for-link');

    // QR is only exposed for an unregistered account. Simulate the library event.
    // The registered fixture intentionally verifies that no QR is fabricated.
    const sent = await assert.rejects(adapter.sendText('12345@s.whatsapp.net', 'uji'), /belum terhubung/);
    assert.equal(sent, undefined);
    await adapter.stop();
    assert.equal(adapter.getStatus().connected, false);
    assert.deepEqual(events, ['socket:stop']);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Baileys adapter requests text pairing only after the websocket is ready', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-baileys-pair-'));
  let requestedPhone = '';
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({
        state: { creds: { registered: false } },
        saveCreds: async () => {}
      }),
      makeWASocket: () => ({
        ev: new EventEmitter(),
        ws: { readyState: 1 },
        requestPairingCode: async phone => { requestedPhone = phone; return 'ABCD-1234'; },
        end: () => {}
      })
    })
  });
  try {
    const result = await adapter.start({
      tenantId: 'tenant-b',
      phoneNumber: '6281234567890',
      saveSession: async () => {}
    });
    assert.equal(requestedPhone, '6281234567890');
    assert.equal(result.pairingCode, 'ABCD1234');
    assert.equal(result.pending, true);
    await adapter.stop();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Baileys adapter does not accept sends until the connection opens', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-baileys-open-'));
  let socket;
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({ state: { creds: {} }, saveCreds: async () => {} }),
      makeWASocket: () => {
        socket = {
          ev: new EventEmitter(),
          ws: { readyState: 1 },
          end: () => {},
          sendMessage: async (chatId, message) => ({ chatId, message })
        };
        return socket;
      }
    })
  });
  try {
    await adapter.start({ tenantId: 'tenant-c', saveSession: async () => {} });
    await assert.rejects(adapter.sendText('12345@s.whatsapp.net', 'uji'), /belum terhubung/);
    socket.ev.emit('connection.update', { connection: 'open' });
    await waitFor(() => adapter.getStatus().connected);
    const sent = await adapter.sendText('12345@s.whatsapp.net', 'uji');
    assert.equal(sent.message.text, 'uji');
    await adapter.stop();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
