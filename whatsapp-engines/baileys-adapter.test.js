import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBaileysAdapter } from './baileys-adapter.js';

const waitFor = async predicate => {
  const until = Date.now() + 1500;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for adapter event');
};

test('QR mode returns a pending state and exposes the QR after library update', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-wa-qr-'));
  let socket;
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({ state: { creds: { registered: false } }, saveCreds: async () => {} }),
      QRCode: { toDataURL: async value => 'data:image/png;base64,' + value },
      makeWASocket: () => (socket = { ev: new EventEmitter(), ws: { readyState: 1 }, end: () => {} })
    })
  });
  try {
    const result = await adapter.start({ tenantId: 'tenant-qr', saveSession: async () => {} });
    assert.equal(result.pending, true);
    assert.equal(result.connected, false);
    socket.ev.emit('connection.update', { qr: 'qr-payload' });
    await waitFor(() => adapter.getStatus().qr.startsWith('data:image/png;base64,'));
    assert.equal(adapter.getStatus().status, 'waiting-for-link');
    await adapter.stop();
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test('text pairing is requested only after the websocket is open', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-wa-code-'));
  let requestedPhone = '';
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({ state: { creds: { registered: false } }, saveCreds: async () => {} }),
      makeWASocket: () => ({
        ev: new EventEmitter(), ws: { readyState: 1 }, end: () => {},
        requestPairingCode: async phone => { requestedPhone = phone; return 'ABCD-1234'; }
      })
    })
  });
  try {
    const result = await adapter.start({
      tenantId: 'tenant-code', phoneNumber: '6281234567890', saveSession: async () => {}
    });
    assert.equal(requestedPhone, '6281234567890');
    assert.equal(result.pairingCode, 'ABCD1234');
    assert.equal(result.pending, true);
    await adapter.stop();
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test('connected and disconnected socket events update state and lifecycle callback', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dafzz-wa-life-'));
  let socket;
  const lifecycle = [];
  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies: async () => ({
      useMultiFileAuthState: async () => ({ state: { creds: {} }, saveCreds: async () => {} }),
      makeWASocket: () => (socket = {
        ev: new EventEmitter(), ws: { readyState: 1 }, end: () => {},
        sendMessage: async (chatId, message) => ({ chatId, message })
      })
    })
  });
  try {
    await adapter.start({ tenantId: 'tenant-life', saveSession: async () => {}, onEngineEvent: event => lifecycle.push(event) });
    await assert.rejects(adapter.sendText('chat', 'test'), /belum terhubung/);
    socket.ev.emit('connection.update', { connection: 'open' });
    await waitFor(() => adapter.getStatus().connected);
    assert.equal((await adapter.sendText('chat', 'test')).message.text, 'test');
    socket.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Error('closed') } });
    await waitFor(() => adapter.getStatus().status === 'disconnected');
    assert.deepEqual(lifecycle.map(x => x.type), ['connected', 'disconnected']);
    await adapter.stop();
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
