import test from 'node:test';
import assert from 'node:assert/strict';
import { createBaileysHandlerBridge } from './baileys-handler-bridge.js';

test('private incoming messages are routed to the existing external-message handler', async () => {
  const seen = [];
  const bridge = createBaileysHandlerBridge({
    sendText: async () => {},
    handleExternalMessageFn: async (message, send) => { seen.push({ message, sendType: typeof send }); },
    handleGroupMessageFn: async () => false,
    groupMemberNoticeFn: async () => {}
  });
  await bridge.onMessages({
    type: 'notify',
    messages: [{
      key: { remoteJid: '628123@s.whatsapp.net', id: 'msg-1' },
      message: { conversation: '.menu' }
    }]
  }, {});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].message.platform, 'whatsapp');
  assert.equal(seen[0].message.text, '.menu');
  assert.equal(seen[0].message.messageId, 'whatsapp:msg-1');
});

test('group messages preserve the existing group command and moderation callbacks', async () => {
  let groupArgs;
  const actions = [];
  const bridge = createBaileysHandlerBridge({
    sendText: async () => {},
    handleExternalMessageFn: async () => {},
    handleGroupMessageFn: async args => { groupArgs = args; return true; },
    groupMemberNoticeFn: async () => {}
  });
  const socket = {
    user: { id: 'bot@s.whatsapp.net' },
    groupMetadata: async () => ({
      subject: 'Grup uji',
      participants: [
        { id: '6281@s.whatsapp.net', admin: 'admin' },
        { id: 'bot@s.whatsapp.net', admin: 'admin' }
      ]
    }),
    groupInviteCode: async () => 'invite-code',
    groupSettingUpdate: async (...args) => actions.push(args)
  };
  await bridge.onMessages({
    type: 'notify',
    messages: [{
      key: { remoteJid: 'group@g.us', participant: '6281@s.whatsapp.net', id: 'group-1' },
      message: { conversation: '.close' }
    }]
  }, socket);
  assert.equal(groupArgs.platform, 'whatsapp');
  assert.equal(groupArgs.isAdmin, true);
  assert.equal(groupArgs.isBotAdmin, true);
  assert.equal(groupArgs.inviteLink, 'https://chat.whatsapp.com/invite-code');
  await groupArgs.action('close');
  assert.deepEqual(actions, [['group@g.us', 'announcement']]);
});

test('group participant joins are forwarded to the existing welcome handler', async () => {
  const notices = [];
  const bridge = createBaileysHandlerBridge({
    sendText: async () => {},
    handleExternalMessageFn: async () => {},
    handleGroupMessageFn: async () => false,
    groupMemberNoticeFn: async args => notices.push(args)
  });
  await bridge.onGroupParticipantsUpdate({
    id: 'group@g.us',
    action: 'add',
    participants: ['628123@s.whatsapp.net']
  }, { groupMetadata: async () => ({ subject: 'Grup DAFZZ' }) });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].joined, true);
  assert.equal(notices[0].platform, 'whatsapp');
});
