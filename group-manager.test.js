import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_COMMANDS, handleGroupMessage } from './group-manager.js';
import { getDb, initStore, persist } from './store.js';

await initStore();

test('group command manifest exposes 25 stable group commands for WhatsApp and Telegram', () => {
  assert.equal(GROUP_COMMANDS.length, 25);
  assert.equal(new Set(GROUP_COMMANDS.map(x => x.name)).size, 25);
  assert.ok(GROUP_COMMANDS.some(x => x.command === '.antilink'));
  assert.ok(GROUP_COMMANDS.some(x => x.command === '.setwelcome'));
});

test('group settings can be configured by an admin and rules can be read by members', async () => {
  const chatId = 'qa-group-configuration';
  const sent = [];
  const send = async (_id, text) => sent.push(text);
  try {
    await handleGroupMessage({ platform:'telegram', chatId, text:'.welcome on', isAdmin:true, isBotAdmin:true, send });
    assert.equal(getDb().groupSettings[chatId].welcome, true);
    await handleGroupMessage({ platform:'telegram', chatId, text:'.setrules Saling menghormati', isAdmin:true, isBotAdmin:true, send });
    const result = await handleGroupMessage({ platform:'telegram', chatId, text:'.rules', isAdmin:false, isBotAdmin:true, send });
    assert.equal(result.handled, true);
    assert.match(sent.at(-1), /Saling menghormati/);
  } finally {
    delete getDb().groupSettings?.[chatId];
    await persist();
  }
});

test('moderation actions never infer the sender as a kick target', async () => {
  const chatId = 'qa-group-safety';
  let target = null;
  await handleGroupMessage({ platform:'telegram', chatId, text:'.kick', senderId:'admin-1', isAdmin:true, isBotAdmin:true, send:async()=>{}, action:async(_kind,data)=>{target=data.target; return 'ok';} });
  assert.equal(target, '');
});
