import { allowedScope } from './expansion-settings.mjs';
import { directText, hasDirectWords, isForwarded } from './inbound-content.mjs';
import { collectionCandidates, materializeCollectionSource } from './collection-sources.mjs';
import { UserCollections } from './user-collections.mjs';

const actions = ['save', 'search', 'seen', 'delete', 'image'];
const shortString = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const displayTitle = row => row.title || row.note || row.url || '收藏图片';
const fields = {
  save: ['source', 'material', 'note'], search: ['query', 'status'],
  seen: ['id', 'query'], delete: ['id', 'query'], image: ['id', 'query'],
};
export const collectionSchema = {
  type: 'object', additionalProperties: false, required: ['action', 'evidence'],
  description: '本人的稍后看清单。受理本人明确的收藏/找回/已看/移除/取回原图委托；收藏或查到不构成任何人的观看经历。',
  properties: {
    action: { type: 'string', enum: actions },
    evidence: { type: 'string', maxLength: 40, description: '本批中本人提出当前委托的消息 id' },
    source: { type: 'string', maxLength: 40, description: 'save 时，若材料在本批另一条本人消息中，填该消息 id。默认采用委托消息里的 QQ 引用或附件。' },
    material: { type: 'integer', minimum: 1, maximum: 16, description: '同消息有多个材料时，本人选的序号，从 1 开始' },
    note: { type: 'string', maxLength: 160, description: '本人要求保存的备注，摘自本批本人原话' },
    query: { type: 'string', maxLength: 100, description: '从本人提问摘取的有辨识力的片段，省略时 search 列清单' },
    status: { type: 'string', enum: ['all', 'unread', 'seen'] },
    id: { type: 'string', maxLength: 64, description: '本人选定的收藏编号。唯一的上一条已展示结果可省略。多项不清楚请先展示并让本人选。' },
  },
};

function requestValid(args) {
  if (!args || !actions.includes(args.action) || !shortString(args.evidence, 40)) return false;
  if (Object.keys(args).some(key => !['action', 'evidence', ...fields[args.action]].includes(key))) return false;
  return (args.query === undefined || shortString(args.query, 100)) &&
    (args.id === undefined || /^uc_[a-f0-9]{20}$/.test(args.id)) && !(args.id && args.query) &&
    (args.note === undefined || shortString(args.note, 160)) &&
    (args.source === undefined || shortString(args.source, 40)) &&
    (args.material === undefined || Number.isInteger(args.material) && args.material >= 1 && args.material <= 16) &&
    (args.status === undefined || ['all', 'unread', 'seen'].includes(args.status));
}

function ordinal(text) {
  const match = /第\s*(1[0-6]|[1-9]|十[一二三四五六]?|[一二两三四五六七八九])\s*(?:个|条|张|份|项|段|首|部|个链接|个视频)?/.exec(text);
  if (!match) return 0;
  const value = match[1].replace('两', '二');
  if (/^\d+$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  return value.startsWith('十') ? 10 + (digits.indexOf(value.slice(1)) || 0) : digits.indexOf(value);
}

export class CollectionTool {
  constructor(rt) { this.rt = rt; this.displayed = new Map(); }
  get store() { return this.collectionStore ??= new UserCollections(this.rt.store.root); }
  actor(key, pending) {
    const rt = this.rt, account = rt.bridge.opts.conn?.selfId, config = rt.bridge.opts.config;
    const owner = pending?.source?.qq;
    if (!owner || !account || account !== rt.store.botQQ || rt.closed || rt.bridge.stopped ||
        !config?.enabled || config.dryRun || !allowedScope(config, key) || rt.active.get(key) !== pending ||
        pending.proactive || pending.internalVideo || pending.browserShare || pending.controller?.signal.aborted ||
        key.startsWith('private:') && key !== 'private:' + owner) return null;
    return { account, owner, scope: key };
  }
  beginTurn(key, pending) {
    const old = this.displayed.get(key);
    this.displayed.delete(key);
    const actor = this.actor(key, pending);
    if (!actor || !old || old.owner !== actor.owner || old.account !== actor.account || old.at <= Date.now() - 600000) return;
    const batch = pending.sources ?? [pending.source];
    if (batch.length !== 1 || batch[0]?.qq !== actor.owner) return;
    const request = batch[0];
    if (request.media?.images || request.richContent || /https?:\/\//i.test(directText(request)) ||
        request.replyToMessageId && !old.messages.includes(request.replyToMessageId)) return;
    const tail = this.rt.store.recent(key, 12);
    const sent = tail.findLastIndex(row => row.direction === 'out' && old.messages.includes(row.messageId));
    if (sent < 0 || !tail.slice(sent + 1).every(row => row.direction === 'in' && row.id === request.id)) return;
    pending.previousCollectionIds = old.ids;
  }
  confirmed(key, pending, text, messageId) {
    const actor = this.actor(key, pending), rows = pending?.collectionRows;
    if (!actor || !rows?.length || !text || !messageId) return;
    const offers = pending.collectionOffers ?? [];
    const offered = offers.filter(offer => text.includes(offer.line)).map(offer => offer.id);
    if (!offered.length) return;
    const ids = rows.map(row => offered.includes(row.id) || pending.confirmedCollectionIds?.includes(row.id) ? row.id : null);
    pending.confirmedCollectionIds = ids;
    pending.collectionDeliveryIds = [...new Set([...(pending.collectionDeliveryIds ?? []), messageId])].slice(-8);
    this.displayed.delete(key);
    this.displayed.set(key, { account:actor.account, owner:actor.owner, at:Date.now(), ids, messages:pending.collectionDeliveryIds });
    if (this.displayed.size > 128) this.displayed.delete(this.displayed.keys().next().value);
  }
  async operate(key, args, signal) {
    if (!requestValid(args)) return { status: 'invalid_collection_request' };
    const rt = this.rt, pending = rt.active.get(key), actor = this.actor(key, pending);
    if (!actor || pending.activity || signal?.aborted) return { status: 'unavailable_for_turn' };
    const current = () => this.actor(key, pending)?.account === actor.account && !signal?.aborted;
    const sources = (pending.sources ?? [pending.source]).filter(row =>
      row?.qq === actor.owner && row.direction === 'in' && !isForwarded(row));
    const request = sources.find(row => row.id === args.evidence);
    if (!request || !hasDirectWords(request)) return { status: 'request_source_missing' };
    if (args.note && !sources.some(row => directText(row).includes(args.note)) ||
        args.query && !directText(request).includes(args.query)) return { status: 'request_words_missing' };
    if (pending.collectionBusy) return { status: 'collection_operation_in_progress' };
    pending.collectionUsed = true;
    const priorRows = pending.collectionRows;
    pending.collectionRows = [];
    pending.collectionImage = null;
    pending.collectionOffers = [];
    pending.collectionBusy = true;
    try {
      if (args.action === 'save') {
        const event = args.source ? sources.find(row => row.id === args.source) : request;
        if (!event) return { status: 'source_unavailable' };
        const candidates = await collectionCandidates(rt.bridge, actor, event);
        if (!current() || !candidates.length) return { status: 'source_unavailable', note: '请引用要收藏的原消息或直接发材料。' };
        const order = ordinal(directText(request));
        const named = candidates.filter(row => [row.title, row.url].some(word => word && directText(request).includes(word)));
        const picked = candidates.length === 1 && (!args.material || args.material === 1) ? candidates[0] :
          order && (!args.material || args.material === order) ? candidates[order - 1] :
          named.length === 1 && (!args.material || candidates[args.material - 1] === named[0]) ? named[0] : null;
        if (!picked) return { status: 'choose_material', note:'请再次引用这条含多份材料的原消息，并指明第几个，或直接重发选中的材料。',
          candidates: candidates.map((v, i) => ({ ordinal:i + 1, kind:v.kind, origin:v.origin })) };
        const corrections = rt.store.corrections;
        if (corrections.history(key, {qq:picked.sourceQQ, direction:'in', receivedAt:picked.receivedAt,
          text:[picked.title, picked.description].join(' ')})) return { status: 'source_changed' };
        const correctionRevision = corrections.revision(key, [picked.sourceQQ]);
        const source = await materializeCollectionSource(rt.bridge, actor, picked);
        if (!source || !current()) return { status: 'source_unavailable' };
        const result = await this.store.save(actor, { ...source, correctionRevision }, { note: args.note ?? '' });
        if (result.item) pending.collectionRows = [result.item];
        if (result.item) pending.collectionChanged = true;
        return result;
      }
      if (args.action === 'search') {
        const rows = await this.store.search(actor, { query: args.query ?? '', status: args.status ?? 'all', limit: 6 });
        if (!current()) return { status: 'unavailable_for_turn' };
        pending.collectionRows = rows;
        return { status: rows.length ? 'found' : 'empty', items: rows };
      }
      let id = args.id;
      if (args.query) {
        const rows = await this.store.search(actor, { query: args.query, limit: 6 });
        if (!current()) return { status: 'unavailable_for_turn' };
        const exact = rows.length === 1 && [rows[0].title, rows[0].description, rows[0].note, rows[0].url].some(value =>
          value?.normalize('NFKC').toLowerCase().includes(args.query.normalize('NFKC').toLowerCase()));
        if (rows.length !== 1 || args.action !== 'image' && !exact) {
          pending.collectionRows = rows;
          return { status: rows.length ? 'choose_item' : 'empty', items: rows };
        }
        id = rows[0].id;
      } else {
        const selected = priorRows === undefined ? pending.previousCollectionIds ?? [] :
          args.action === 'image' ? priorRows.map(row => row.id) : [];
        const index = ordinal(directText(request));
        const choice = index ? selected[index - 1] : selected.length === 1 ? selected[0] : null;
        id ??= choice;
        if (!id || !(directText(request).includes(id) || choice === id)) {
          return { status: 'choose_item', note: '请用本人原话中能独立找回的描述，或让本人选一个收藏编号。' };
        }
      }
      if (!current()) return { status: 'unavailable_for_turn' };
      if (args.action === 'image') {
        const row = await this.store.get(actor, id);
        if (!current() || row?.kind !== 'image') return { status: 'image_unavailable' };
        pending.collectionImage = id;
        pending.collectionRows = [row];
        return { status: 'image_selected', note: '回复时将复核原图并随文字一起发到当前会话。' };
      }
      const result = args.action === 'seen' ? await this.store.markSeen(actor, id) : await this.store.remove(actor, id);
      pending.collectionRows = args.action === 'seen' && result.item ? [result.item] : [];
      pending.collectionChanged ||= ['seen', 'deleted'].includes(result.status);
      if (args.action === 'delete') pending.collectionImage = null;
      return result;
    } catch {
      return { status: 'collection_operation_failed', note: '本次未取得成功回执，不能声称已经办好。' };
    } finally { pending.collectionBusy = false; }
  }

  async rowsCurrent(key, pending) {
    const actor = this.actor(key, pending);
    if (!actor) return false;
    const rows = pending.collectionRows;
    if (!rows?.length) return true;
    try {
      const latest = await Promise.all(rows.map(row => this.store.get(actor, row.id)));
      return Boolean(this.actor(key, pending)) && latest.every((row, i) => row && JSON.stringify(row) === JSON.stringify(rows[i]));
    } catch { return false; }
  }
  async prepareReply(key, pending, clean) {
    const rows = pending?.collectionRows;
    if (!rows?.length) return clean;
    if (!await this.rowsCurrent(key, pending)) {
      pending.collectionRows = []; pending.collectionImage = null;
      return '这轮里收藏的内容已经变了，可以再查一次。';
    }
    if (rows.length === 1) {
      const row = rows[0], extra = row.url && !clean.includes(row.url) ? row.url : '';
      const text = extra ? [clean, extra].join('\n') : clean;
      pending.collectionOffers = [{ id:row.id, line:extra || text.trim().split('\n').at(-1) }];
      return text;
    }
    // The transport can split an answer. Only the numbered lines that actually
    // reached QQ become selectable, and they keep their original numbers.
    pending.collectionOffers = rows.map((row, i) => ({
      id:row.id, line:[(i + 1) + '. ' + displayTitle(row), row.url && displayTitle(row) !== row.url ? row.url : ''].filter(Boolean).join(' · '),
    }));
    return [clean, ...pending.collectionOffers.map(offer => offer.line)].join('\n');
  }
  async deliverImage(chat, pending, text) {
    const key = chat.ref.key, actor = this.actor(key, pending);
    if (!actor || pending.collectionImageAttempted) return 'cancelled';
    pending.collectionImageAttempted = true;
    let image;
    try { image = await this.store.readImage(actor, pending.collectionImage); }
    catch { return 'unavailable'; }
    if (!image) return 'unavailable';
    if (this.actor(key, pending)?.account !== actor.account || this.rt.bridge.opts.config.dryRun) return 'cancelled';
    const segments = [{ type: 'text', data: { text } }, { type: 'image', data: { file: 'base64://' + image.bytes.toString('base64') } }];
    if (this.rt.bridge.opts.config.replyAsQuote) segments.unshift({ type: 'reply', data: { id: pending.source.messageId } });
    pending.collectionWire = segments;
    try { return await this.rt.bridge.sendSegments(chat, segments) ? 'sent' : 'unconfirmed'; }
    finally { delete pending.collectionWire; }
  }
}
