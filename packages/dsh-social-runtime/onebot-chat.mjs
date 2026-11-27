// Stable legacy QQ identities. Do not reinterpret official Bot OpenIDs as QQ.
const QQ = /^[1-9]\d{4,14}$/;
export function validChatRef(ref) {
  return Boolean(ref && ['private', 'group'].includes(ref.kind) && QQ.test(String(ref.id)) && ref.key === ref.kind + ':' + ref.id);
}
export function chatRefOf(event) {
  const kind = event?.message_type;
  if (!['private', 'group'].includes(kind) || !QQ.test(String(event.user_id ?? ''))) return;
  const id = String(kind === 'private' ? event.user_id : event.group_id ?? '');
  if (!QQ.test(id)) return;
  return { kind, id, key: kind + ':' + id };
}
export function allowAccess(config, ref, userId) {
  if (!validChatRef(ref) || !QQ.test(userId)) return false;
  if (ref.kind === 'private') {
    if (ref.id !== userId || config.dmPolicy === 'disabled') return false;
    if (config.dmPolicy === 'admin') return config.adminUsers.includes(userId);
    return config.dmPolicy === 'open' && (!config.allowFrom.length || config.allowFrom.includes(userId));
  }
  if (config.groupPolicy === 'allowlist') return config.groupAllowFrom.includes(ref.id);
  return config.groupPolicy === 'open';
}
export function sessionIdForChat(key) {
  if (!/^(?:private|group):[1-9]\d{4,14}$/.test(key)) throw new Error('ONEBOT_CHAT_INVALID');
  return 'napcat-' + key.replace(':', '-');
}
