import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { MemoryCorrections } from './memory-corrections.mjs';
import { imageType } from './memes.mjs';
import { safePath } from './store.mjs';
import { topicTerms } from './topic-sources.mjs';

const require = createRequire(import.meta.url);
const QQ = /^[1-9]\d{4,14}$/;
const MESSAGE = /^-?\d{1,24}$/;
const ID = /^uc_[a-f0-9]{20}$/;
const IMAGE_BYTES = 8 * 1024 * 1024;
const OWNER_BYTES = 64 * 1024 * 1024;
const ACCOUNT_BYTES = 256 * 1024 * 1024;
const MAX_RECEIPTS = 8192;
const digest = value => createHash('sha256').update(value).digest('hex');
const clean = (value, max) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max) : '';

function scopeOf(value) {
  const key = String(value ?? '').replace(/^qq:/, '');
  return /^(private|group):[1-9]\d{4,14}$/.test(key) ? key : '';
}

function checkedActor(actor) {
  const account = String(actor?.account ?? ''), owner = String(actor?.owner ?? ''), scope = scopeOf(actor?.scope);
  if (!QQ.test(account) || !QQ.test(owner) || !scope || (scope.startsWith('private:') && scope !== 'private:' + owner)) return null;
  return { account, owner, scope };
}

// Only canonical public BV links have an owner-private projection outside their origin.
// Ordinary URLs may contain group-only references or private query parameters.
function normalizeLink(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048 || /[\x00-\x20\\]/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
  const match = /^\/video\/(BV[A-Za-z0-9]{10})\/?$/.exec(u.pathname);
  if (!match || !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(u.hostname) || u.port) return { url: u.href, publicBV: '' };
  const page = u.searchParams.getAll('p'), start = u.searchParams.getAll('t');
  if (page.length > 1 || start.length > 1 || (page.length && !/^[1-9]\d{0,4}$/.test(page[0])) ||
      (start.length && !/^\d{1,8}(?:\.\d{1,6})?$/.test(start[0]))) return null;
  const canonical = new URL('https://www.bilibili.com/video/' + match[1]);
  if (+page[0] > 1) canonical.searchParams.set('p', String(+page[0]));
  if (+start[0] > 0) canonical.searchParams.set('t', String(+start[0]));
  return { url: canonical.href, publicBV: match[1] };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS images (
  hash TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, messageId TEXT NOT NULL,
  segment INTEGER NOT NULL, sourceQQ TEXT NOT NULL, revision TEXT NOT NULL, kind TEXT NOT NULL,
  identity TEXT NOT NULL, url TEXT NOT NULL, publicBV TEXT NOT NULL, title TEXT NOT NULL,
  description TEXT NOT NULL, note TEXT NOT NULL, hash TEXT REFERENCES images(hash),
  sourceState TEXT NOT NULL DEFAULT 'available', status TEXT NOT NULL DEFAULT 'unread',
  createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
  UNIQUE(owner, scope, kind, identity)
);
CREATE INDEX IF NOT EXISTS source ON items(scope,messageId);
CREATE TABLE IF NOT EXISTS recalls (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS recalls_age ON recalls(at);
CREATE TABLE IF NOT EXISTS recall_floor (bucket TEXT PRIMARY KEY, at INTEGER NOT NULL);`;

function receiptKey(scope, messageId) { return digest(scope + '/' + messageId); }

export function qqPlatformTime(seconds, now = Date.now()) {
  if (typeof seconds !== 'number' && !(typeof seconds === 'string' && /^\d{1,12}$/.test(seconds))) return undefined;
  const ms=Number(seconds)*1000;
  return Number.isSafeInteger(ms) && ms>0 && ms<=now+60_000 ? ms : undefined;
}

// Retain exact recent recall receipts. When evicting, retain a bounded time fence
// for the hash prefix so an older capability cannot silently become valid again.
function recallLookup(db) {
  const exact = db.prepare('SELECT 1 FROM recalls WHERE key=?');
  const floors = db.prepare('SELECT at FROM recall_floor WHERE bucket=?');
  return (key, sourceAt) => {
    if (exact.get(key)) return true;
    const floor = floors.get(key.slice(0, 3));
    return Boolean(floor && (!Number.isSafeInteger(sourceAt) || sourceAt <= floor.at));
  };
}

// Only a journaled outgoing QQ answer depends on the incoming turn. A user's
// reply segment is a reference, not a reason to hide their own later words.
export function qqReplySources(row) {
  if (row?.direction !== 'out' || row.channel && row.channel !== 'qq') return [];
  return [row.replyToMessageId,...(Array.isArray(row.replySourceIds)?row.replySourceIds:[])]
    .filter(id=>id!=null && MESSAGE.test(id)).map(String);
}

// Resolve a bounded set of platform IDs in one read-only transaction. A ledger
// error withholds its evidence for this read, without modifying original messages.
export function unavailableQQSources(root, account, scope, rows) {
  const unavailable = new Set();
  if (!QQ.test(account) || scopeOf(scope) !== scope) return unavailable;
  const candidates = rows.filter(row => row?.channel !== 'browser' && MESSAGE.test(row?.messageId));
  if (!candidates.length) return unavailable;
  try {
    new UserCollections(root).access(account, false, db => {
      const lookup = recallLookup(db);
      for (const row of candidates) {
        const id = String(row.messageId);
        const at=Object.hasOwn(row,'qqSourceAt') ? row.qqSourceAt : row.at;
        // A reply timestamp is not the input's timestamp. Use the conservative
        // ledger fence when an old source receipt has been compacted.
        if (lookup(receiptKey(scope, id), at) ||
            qqReplySources(row).some(source=>lookup(receiptKey(scope,source),undefined))) unavailable.add(id);
      }
    });
  } catch { for (const row of candidates) unavailable.add(String(row.messageId)); }
  return unavailable;
}

function rememberRecall(db, key, at) {
  db.prepare('INSERT INTO recalls VALUES (?,?) ON CONFLICT(key) DO UPDATE SET at=MAX(at,excluded.at)').run(key, at);
  const excess = db.prepare('SELECT count(*) AS n FROM recalls').get().n - MAX_RECEIPTS;
  const expired = db.prepare('SELECT key,at FROM recalls WHERE at<? ORDER BY at LIMIT 128').all(at - 30 * 86400000);
  const old = excess > 0 ? db.prepare('SELECT key,at FROM recalls ORDER BY at LIMIT ?').all(excess) : [];
  const floor = db.prepare('INSERT INTO recall_floor VALUES(?,?) ON CONFLICT(bucket) DO UPDATE SET at=MAX(at,excluded.at)');
  const drop = db.prepare('DELETE FROM recalls WHERE key=?');
  for (const row of [...expired, ...old]) {
    floor.run(row.key.slice(0, 3), row.at);
    drop.run(row.key);
  }
}

function inspectSource(root, actor, source) {
  const scope = scopeOf(source?.scope), sourceQQ = String(source?.sourceQQ ?? ''), messageId = String(source?.messageId ?? '');
  const kind = source?.kind, segment = source?.segment ?? 0;
  if (scope !== actor.scope || !QQ.test(sourceQQ) || !MESSAGE.test(messageId) || !Number.isSafeInteger(segment) ||
      segment < 0 || segment > 65535 || !['link', 'image'].includes(kind)) return null;
  const link = kind === 'link' ? normalizeLink(source.url) : { url: '', publicBV: '' };
  if (!link) return null;
  const authority = new MemoryCorrections(root);
  const revision = authority.revision(scope, [sourceQQ]);
  const title = clean(source.title, 180), description = clean(source.description, 400);
  const sourceAt = source.sourceAt ?? source.receivedAt;
  const invalid = authority.unavailable || (source.correctionRevision !== undefined && source.correctionRevision !== revision) ||
    authority.blocked(scope, title + ' ' + description, [sourceQQ]) ||
    (Number.isSafeInteger(sourceAt) && authority.applicable(scope, [sourceQQ]).some(r => sourceAt <= r.at));
  return { kind, messageId, scope, segment, sourceQQ, revision, title, description, ...link, invalid, sourceAt,
    key: receiptKey(scope, messageId), identity: digest(kind === 'link' ? link.url : messageId + '/' + segment) };
}

function available(row, authority) {
  if (row.sourceState !== 'available') return row.sourceState;
  if (authority.unavailable || row.revision !== authority.revision(row.scope, [row.sourceQQ])) return 'corrected';
  return 'available';
}

function projection(row, actor, authority) {
  if (!row || row.owner !== actor.owner) return null;
  const same = row.scope === actor.scope, sourceState = available(row, authority);
  if (!same && (actor.scope !== 'private:' + actor.owner || !row.publicBV || sourceState !== 'available')) return null;
  const item = { id: row.id, kind: row.kind, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
    sourceState, title: '', description: '', note: '' };
  if (same) item.note = row.note;
  if (row.kind === 'image') item.imageStatus = sourceState !== 'available' ? 'expired' : row.hash ? 'saved' : 'reference';
  if (sourceState !== 'available') return item;
  if (row.url) item.url = row.url;
  if (same) Object.assign(item, { title: row.title, description: row.description, messageId: row.messageId, segment: row.segment });
  else item.title = '哔哩哔哩视频 ' + row.publicBV;
  return item;
}

function queryScore(query, terms, item) {
  if (!query) return 1;
  const fields = [item.title, item.note, item.description, item.url ?? '', item.id].map(s => s.normalize('NFKC').toLowerCase());
  if (fields.some(s => s.includes(query))) return 1000 + query.length;
  return terms.reduce((sum, term) => sum + (fields.some(s => s.includes(term)) ? term.length : 0), 0);
}

function collectUnusedImages(db) {
  db.exec('DELETE FROM images WHERE NOT EXISTS (SELECT 1 FROM items WHERE items.hash=images.hash)');
}

function addImage(db, owner, existing, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > IMAGE_BYTES) return existing?.hash ?? null;
  const ext = imageType(bytes);
  if (!ext) return existing?.hash ?? null;
  const hash = digest(bytes);
  if (existing?.hash === hash) return hash;
  const ownerHas = db.prepare('SELECT 1 FROM items WHERE owner=? AND hash=?').get(owner, hash);
  if (!ownerHas) {
    const used = db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM images WHERE hash IN (SELECT hash FROM items WHERE owner=?)').get(owner).n;
    if (used + bytes.length > OWNER_BYTES) return existing?.hash ?? null;
  }
  if (!db.prepare('SELECT 1 FROM images WHERE hash=?').get(hash)) {
    const used = db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM images').get().n;
    if (used + bytes.length > ACCOUNT_BYTES) return existing?.hash ?? null;
    db.prepare('INSERT INTO images VALUES(?,?,?,?)').run(hash, ext === 'jpg' ? 'image/jpeg' : 'image/' + ext, bytes.length, bytes);
  }
  return hash;
}

export class UserCollections {
  constructor(root) { this.root = root; }

  // Read the existing recall receipts without creating a collection or a DB.
  sourceRecalled(context, source) {
    const actor = checkedActor(context);
    if (!actor || source?.scope !== actor.scope || !MESSAGE.test(source.messageId)) return true;
    return this.access(actor.account, false, db => recallLookup(db)(receiptKey(actor.scope, source.messageId), source.sourceAt), false);
  }

  // Open on demand for each operation: independent console/runtime processes see the same commit.
  // Loading the optional built-in here also keeps older Node hosts usable for unrelated features.
  access(account, write, run, empty) {
    let db;
    try {
      const dir = safePath(this.root, 'user-collections');
      const dbFile = safePath(dir, account + '.sqlite');
      if (!write && !existsSync(dbFile)) return empty;
      const { DatabaseSync } = require('node:sqlite');
      if (write) mkdirSync(dir, { recursive: true });
      for (const suffix of ['-journal', '-wal', '-shm']) safePath(dir, account + '.sqlite' + suffix);
      db = new DatabaseSync(dbFile, { readOnly: !write });
      db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON;');
      if (write) db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE;');
      else db.exec('BEGIN;');
      if (write) db.exec(SCHEMA);
      const result = run(db);
      db.exec('COMMIT');
      return result;
    } catch {
      if (write) return { status: 'storage_unavailable' };
      throw Error('COLLECTION_STORAGE_UNAVAILABLE');
    } finally { db?.close(); }
  }

  async save(context, source, { note = '' } = {}) {
    const actor = checkedActor(context);
    if (!actor) return { status: 'invalid_actor' };
    return this.access(actor.account, true, db => {
      const s = inspectSource(this.root, actor, source);
      if (!s) return { status: 'invalid_source' };
      if (s.invalid || recallLookup(db)(s.key, s.sourceAt)) return { status: 'source_unavailable' };
      const old = db.prepare('SELECT * FROM items WHERE owner=? AND scope=? AND kind=? AND identity=?')
        .get(actor.owner, actor.scope, s.kind, s.identity);
      if (!old && (db.prepare('SELECT count(*) AS n FROM items WHERE owner=?').get(actor.owner).n >= 256 ||
          db.prepare('SELECT count(*) AS n FROM items').get().n >= 8192)) return { status: 'limit' };
      const hash = s.kind === 'image' ? addImage(db, actor.owner, old, source.bytes) : null;
      const id = old?.id ?? 'uc_' + randomBytes(10).toString('hex');
      const now = Date.now();
      db.prepare(`INSERT INTO items(id,owner,scope,messageId,segment,sourceQQ,revision,kind,identity,url,publicBV,
        title,description,note,hash,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(owner,scope,kind,identity) DO UPDATE SET messageId=excluded.messageId,segment=excluded.segment,
        sourceQQ=excluded.sourceQQ,revision=excluded.revision,url=excluded.url,publicBV=excluded.publicBV,title=excluded.title,
        description=excluded.description,note=excluded.note,hash=excluded.hash,sourceState='available',updatedAt=excluded.updatedAt`)
        .run(id, actor.owner, actor.scope, s.messageId, s.segment, s.sourceQQ, s.revision, s.kind, s.identity, s.url,
          s.publicBV, s.title, s.description, clean(note, 300) || old?.note || '', hash, now, now);
      if (old?.hash && old.hash !== hash) collectUnusedImages(db);
      return { status: old ? 'updated' : 'saved', item: this.item(db, actor, id) };
    });
  }

  item(db, actor, id) {
    return projection(db.prepare('SELECT * FROM items WHERE id=? AND owner=?').get(id, actor.owner), actor, new MemoryCorrections(this.root));
  }

  async get(context, id) {
    const actor = checkedActor(context);
    if (!actor || !ID.test(id)) return null;
    return this.access(actor.account, false, db => this.item(db, actor, id), null);
  }

  async search(context, { query = '', status = 'all', limit = 12 } = {}) {
    const actor = checkedActor(context);
    if (!actor || !['all', 'seen', 'unread'].includes(status)) return [];
    return this.access(actor.account, false, db => {
      const rows = db.prepare('SELECT * FROM items WHERE owner=? ORDER BY updatedAt DESC,id').all(actor.owner);
      const q = clean(query, 200).normalize('NFKC').toLowerCase(), terms = topicTerms(q), authority = new MemoryCorrections(this.root);
      const ranked = rows.map(row => projection(row, actor, authority)).filter(item => item && (status === 'all' || item.status === status))
        .map(item => ({ item, score: queryScore(q, terms, item) })).filter(r => r.score > 0)
        .sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt);
      const candidates = ranked[0]?.score >= 1000 ? ranked.filter(match => match.score >= 1000) : ranked;
      return candidates.slice(0, Number.isSafeInteger(limit) ? Math.max(0, Math.min(limit, 256)) : 12).map(r => r.item);
    }, []);
  }

  async markSeen(context, id) { return this.change(context, id, false); }
  async remove(context, id) { return this.change(context, id, true); }

  change(context, id, remove) {
    const actor = checkedActor(context);
    if (!actor || !ID.test(id)) return { status: 'not_found' };
    return this.access(actor.account, true, db => {
      const item = this.item(db, actor, id);
      if (!item) return { status: 'not_found' };
      if (remove) {
        db.prepare('DELETE FROM items WHERE id=? AND owner=?').run(id, actor.owner);
        collectUnusedImages(db);
        return { status: 'deleted' };
      }
      if (item.sourceState !== 'available') return { status: 'source_unavailable' };
      if (item.status !== 'seen') db.prepare("UPDATE items SET status='seen',updatedAt=? WHERE id=?").run(Date.now(), id);
      return { status: 'seen', item: this.item(db, actor, id) };
    });
  }

  async readImage(context, id) {
    const actor = checkedActor(context);
    if (!actor || !ID.test(id)) return null;
    return this.access(actor.account, false, db => {
      if (this.item(db, actor, id)?.imageStatus !== 'saved') return null;
      const blob = db.prepare('SELECT i.hash,i.mime,i.size,i.bytes FROM images i JOIN items c ON c.hash=i.hash WHERE c.id=? AND c.owner=? AND c.scope=?')
        .get(id, actor.owner, actor.scope);
      if (!blob || blob.size > IMAGE_BYTES || blob.bytes.length !== blob.size) return null;
      const bytes = Buffer.from(blob.bytes);
      if (digest(bytes) !== blob.hash || !imageType(bytes)) return null;
      return { bytes, mediaType: blob.mime };
    }, null);
  }

  async revoke({ account, scope, messageId }) {
    account = String(account ?? ''); scope = scopeOf(scope); messageId = String(messageId ?? '');
    if (!QQ.test(account) || !scope || !MESSAGE.test(messageId)) return { status: 'invalid_source' };
    return this.access(account, true, db => {
      rememberRecall(db, receiptKey(scope, messageId), Date.now());
      const result = db.prepare(`UPDATE items SET title='',description='',url='',publicBV='',hash=NULL,sourceState='revoked'
        WHERE scope=? AND messageId=? AND sourceState='available'`).run(scope, messageId);
      if (result.changes) collectUnusedImages(db);
      return { status: 'revoked', count: result.changes };
    });
  }
}
