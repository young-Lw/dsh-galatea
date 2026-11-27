import { frameConsentMatches } from './collection-sources.mjs';

// Only a verbatim, delivered offer can grant a one-use confirmation. Each
// service keeps its own short-lived offers, scoped to the account and conversation.
export function mediaLookupOffers(askField, approvalField, sourceAllowed) {
  const delivered = new WeakMap();
  function note(rt,key,pending,text,messageId) {
    const ask = pending?.[askField];
    if (!messageId || !ask || text.trim() !== ask.question || !sourceAllowed(rt,key,pending,ask.source)) return;
    let offers = delivered.get(rt);
    if (!offers) delivered.set(rt, offers = new Map());
    offers.delete(key);
    offers.set(key,{...ask,messageId:String(messageId),at:Date.now()});
    if (offers.size > 128) offers.delete(offers.keys().next().value);
  }
  function begin(rt,key,pending) {
    const offers = delivered.get(rt), offer = offers?.get(key);
    if (!offer) return;
    offers.delete(key);
    const actor = rt.collections.actor(key,pending), source = pending.source;
    if (!actor || pending.activity || (pending.sources ?? [source]).length !== 1 || Date.now() - offer.at >= 120000 ||
        !frameConsentMatches(rt.bridge,actor,source,offer.messageId) || !sourceAllowed(rt,key,pending,offer.source)) return;
    const rows = rt.store.recent(key,12);
    const sent = rows.findLastIndex(row => row.direction === 'out' && row.messageId === offer.messageId);
    if (sent < 0 || !rows.slice(sent + 1).every(row => row.id === source.id && row.direction === 'in')) return;
    pending[approvalField] = offer;
  }
  return { note, begin };
}
