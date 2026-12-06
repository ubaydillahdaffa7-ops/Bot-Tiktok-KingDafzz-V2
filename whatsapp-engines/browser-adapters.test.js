import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWhatsAppWebJsAdapter } from './whatsapp-webjs-adapter.js';
import { createWppConnectAdapter } from './wppconnect-adapter.js';
import { createOpenWaAdapter } from './open-wa-adapter.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const qrEncoder = { toDataURL: async value => 'data:image/png;base64,' + value };

test('whatsapp-web.js adapter reports QR as pending and cancels cleanly', async () => {
  let instance;
  class FakeRemoteAuth { constructor(options) { Object.assign(this, options); } }
  class FakeClient extends EventEmitter {
    constructor(options) { super(); this.options = options; instance = this; }
    initialize() { setImmediate(() => this.emit('qr', 'webjs-qr')); return Promise.resolve(); }
    async destroy() { this.destroyed = true; }
    async sendMessage(chatId, body) { return { chatId, body }; }
  }
  let persisted;
  const adapter = createWhatsAppWebJsAdapter({
    dataDir: '/tmp/dafzz-webjs-test',
    loadDependencies: async () => ({ Client: FakeClient, RemoteAuth: FakeRemoteAuth, QRCode: qrEncoder })
  });
  const savedArchive = Buffer.from('previous-remote-auth-archive').toString('base64');
  const result = await adapter.start({ tenantId: 'webjs-test', session: { zipBase64: savedArchive }, saveSession: async value => { persisted = value; } });
  assert.equal(result.pending, true);
  assert.match(result.qr, /^data:image\/png;base64,/);
  const remote = instance.options.authStrategy;
  assert.equal(await remote.store.sessionExists({ session: 'RemoteAuth-' + remote.clientId }), true);
  const restorePath = path.join(remote.dataPath, 'restore.zip');
  await remote.store.extract({ session: 'RemoteAuth-' + remote.clientId, path: restorePath });
  assert.equal((await fs.readFile(restorePath)).toString(), 'previous-remote-auth-archive');
  const archivePath = path.join(remote.dataPath, 'RemoteAuth-' + remote.clientId + '.zip');
  await fs.writeFile(archivePath, Buffer.from('mock-remote-auth-archive'));
  await remote.store.save({ session: 'RemoteAuth-' + remote.clientId });
  assert.match(persisted.zipBase64, /^[A-Za-z0-9+/]+=*$/);
  await adapter.clearSession();
  assert.equal(instance.destroyed, true);
  assert.equal(persisted, null);
  assert.equal(adapter.getStatus().status, 'logged-out');
});

test('WPPConnect adapter returns QR while client.start is pending and never reports connected early', async () => {
  let createOptions;
  let finishStart;
  let startCalled = false;
  const fakeClient = {
    start: () => {
      startCalled = true;
      setImmediate(() => createOptions.catchQR('data:image/png;base64,dummy'));
      return new Promise(resolve => { finishStart = () => resolve(fakeClient); });
    },
    close: async () => {},
    onMessage: () => {},
    sendText: async () => ({ ok: true })
  };
  const adapter = createWppConnectAdapter({
    dataDir: '/tmp/dafzz-wpp-test',
    loadDependencies: async () => ({
      create: options => { createOptions = options; return Promise.resolve(fakeClient); }
    })
  });
  let persisted = null;
  const starting = adapter.start({
    tenantId: 'wpp-test',
    session: { WABrowserId: 'restored-token' },
    saveSession: async value => { persisted = value; }
  });
  const result = await starting;
  assert.equal(startCalled, true);
  assert.equal(result.pending, true);
  assert.match(result.qr, /^data:image\\/png;base64,/);
  assert.equal(adapter.getStatus().connected, false);
  const tokenName = (await createOptions.tokenStore.listTokens())[0];
  assert.equal((await createOptions.tokenStore.getToken(tokenName)).WABrowserId, 'restored-token');
  assert.equal(await createOptions.tokenStore.setToken(tokenName, { WABrowserId: 'fresh-token' }), true);
  assert.equal(persisted.WABrowserId, 'fresh-token');
  finishStart();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(adapter.getStatus().connected, true);
  assert.equal(typeof createOptions.statusFind, 'function');
  await adapter.stop();
});

test('WPPConnect adapter refuses readiness when client.start is missing', async () => {
  const adapter = createWppConnectAdapter({
    dataDir: '/tmp/dafzz-wpp-no-start',
    loadDependencies: async () => ({ create: async () => ({ sendText: async () => {} }) })
  });
  await assert.rejects(() => adapter.start({ tenantId: 'wpp-no-start' }), /tanpa start/);
  assert.equal(adapter.getStatus().connected, false);
});

test('open-wa adapter captures QR and removes its event listener on stop', async () => {
  const ev = new EventEmitter();
  const adapter = createOpenWaAdapter({
    dataDir: '/tmp/dafzz-openwa-test',
    loadDependencies: async () => ({
      ev,
      QRCode: qrEncoder,
      create: () => {
        setImmediate(() => ev.emit('launch.auth.qr.generated', { details: { qr: 'openwa-qr' } }));
        return new Promise(() => {});
      }
    })
  });
  const starting = adapter.start({ tenantId: 'openwa-test', saveSession: async () => {} });
  const result = await starting;
  assert.equal(result.pending, true);
  assert.match(result.qr, /^data:image\/png;base64,/);
  await adapter.stop();
  assert.equal(ev.listenerCount('launch.auth.qr.generated'), 0);
});
