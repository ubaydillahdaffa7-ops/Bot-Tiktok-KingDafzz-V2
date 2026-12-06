import { handleExternalMessage } from '../bot.js';
import { handleGroupMessage, groupMemberNotice } from '../group-manager.js';

const textOf = message => message?.conversation
  || message?.extendedTextMessage?.text
  || message?.imageMessage?.caption
  || message?.videoMessage?.caption
  || message?.documentMessage?.caption
  || '';

export function createBaileysHandlerBridge({
  sendText, onError = () => {},
  handleExternalMessageFn = handleExternalMessage,
  handleGroupMessageFn = handleGroupMessage,
  groupMemberNoticeFn = groupMemberNotice
} = {}) {
  if (typeof sendText !== 'function') throw new Error('sendText wajib disediakan untuk bridge WhatsApp.');

  async function onGroupParticipantsUpdate(update, socket) {
    const metadata = await socket.groupMetadata(update.id).catch(() => null);
    for (const participant of update.participants || []) {
      const joined = update.action === 'add';
      if (!joined && update.action !== 'remove') continue;
      await groupMemberNoticeFn({
        chatId: update.id,
        platform: 'whatsapp',
        user: String(participant).split('@')[0],
        group: metadata?.subject || 'grup',
        joined,
        send: sendText
      }).catch(error => onError(error, 'group-notice'));
    }
  }

  async function onMessages(event, socket) {
    if (event?.type !== 'notify') return;
    for (const item of event.messages || []) {
      const jid = item.key?.remoteJid || '';
      if (!jid || item.key?.fromMe || jid === 'status@broadcast' || jid.endsWith('@broadcast')) continue;
      const body = item.message || {};
      const messageText = String(textOf(body) || '').trim();
      try {
        if (jid.endsWith('@g.us')) {
          const metadata = await socket.groupMetadata(jid).catch(() => null);
          const participant = item.key?.participant || '';
          const actor = metadata?.participants?.find(x => x.id === participant || x.id?.split(':')[0] === participant.split(':')[0]);
          const botId = socket.user?.id || '';
          const botParticipant = metadata?.participants?.find(x => x.id === botId || x.id?.split(':')[0] === botId.split(':')[0] || x.id?.split('@')[0] === botId.split('@')[0]);
          const admins = (metadata?.participants || []).filter(x => x.admin || x.isAdmin).map(x => x.id);

          const action = async (kind, data = {}) => {
            const targetRaw = String(data.target || '').trim();
            const target = targetRaw.includes('@') ? targetRaw : (/^\\d{8,15}$/.test(targetRaw) ? `${targetRaw}@s.whatsapp.net` : '');
            if (kind === 'delete') { await socket.sendMessage(jid, { delete: item.key }); return 'Pesan dihapus.'; }
            if (kind === 'poll') { await socket.sendMessage(jid, { poll: { name: data.question, values: data.options, selectableCount: 1 } }); return 'Polling dibuat.'; }
            if (kind === 'tagall' || kind === 'hidetag') {
              const ids = (metadata?.participants || []).map(x => x.id);
              await socket.sendMessage(jid, {
                text: kind === 'tagall' ? ids.map(x => `@${x.split('@')[0]}`).join(' ') : 'Pengumuman grup',
                mentions: ids
              });
              return 'Anggota ditandai.';
            }
            if (kind === 'close' || kind === 'open') {
              await socket.groupSettingUpdate(jid, kind === 'close' ? 'announcement' : 'not_announcement');
              return kind === 'close' ? 'Grup hanya admin yang dapat mengirim pesan.' : 'Semua anggota dapat mengirim pesan.';
            }
            if (kind === 'settitle') {
              const subject = String(data.text || '').trim().slice(0, 100);
              if (!subject) return 'Masukkan nama grup baru.';
              await socket.groupUpdateSubject(jid, subject);
              return 'Nama grup berhasil diperbarui.';
            }
            if (kind === 'setdesc') {
              const description = String(data.text || '').trim().slice(0, 2048);
              if (!description) return 'Masukkan deskripsi grup baru.';
              await socket.groupUpdateDescription(jid, description);
              return 'Deskripsi grup berhasil diperbarui.';
            }
            if (!target || !target.includes('@')) return 'Balas pesan anggota atau gunakan nomor/ID WhatsApp.';
            if (kind === 'kick') await socket.groupParticipantsUpdate(jid, [target], 'remove');
            else if (kind === 'promote') await socket.groupParticipantsUpdate(jid, [target], 'promote');
            else if (kind === 'demote') await socket.groupParticipantsUpdate(jid, [target], 'demote');
            else return 'Aksi tidak didukung konektor ini.';
            return 'Aksi grup berhasil dikirim ke WhatsApp.';
          };

          const handled = await handleGroupMessageFn({
            platform: 'whatsapp', chatId: jid, text: messageText,
            senderId: participant, senderName: actor?.name || participant,
            isAdmin: Boolean(actor?.admin || actor?.isAdmin),
            isBotAdmin: Boolean(botParticipant?.admin || botParticipant?.isAdmin),
            memberCount: metadata?.participants?.length,
            admins,
            inviteLink: await socket.groupInviteCode(jid).then(code => `https://chat.whatsapp.com/${code}`).catch(() => ''),
            replyTo: item.message?.extendedTextMessage?.contextInfo?.participant || '',
            send: sendText, action
          });
          if (handled) continue;
          if (messageText.startsWith('.')) {
            await handleExternalMessageFn({
              platform: 'whatsapp', conversationId: jid, senderId: participant,
              messageId: `whatsapp:${item.key?.id || `${jid}:${item.messageTimestamp || Date.now()}`}`,
              text: messageText, messageType: 'text'
            }, sendText);
          }
          continue;
        }

        if (!messageText) continue;
        await handleExternalMessageFn({
          platform: 'whatsapp',
          conversationId: jid,
          senderId: item.key?.participant || jid,
          messageId: `whatsapp:${item.key?.id || `${jid}:${item.messageTimestamp || Date.now()}`}`,
          text: messageText,
          messageType: body.imageMessage || body.documentMessage || body.videoMessage ? 'media' : 'text'
        }, sendText);
      } catch (error) {
        onError(error, 'message');
      }
    }
  }

  return { onMessages, onGroupParticipantsUpdate };
}
