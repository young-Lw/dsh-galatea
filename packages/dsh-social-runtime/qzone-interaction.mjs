import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { atomicJson, safePath } from './store.mjs';
import { readQzonePolicy } from './qzone-policy.mjs';

const DAY = 24 * 60 * 60 * 1000;
const POST_COUNT = 5;
const RETAIN = 7 * DAY;
const validQQ = value => typeof value === 'string' && /^[1-9]\d{4,14}$/.test(value);
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const owned = (item, author) => item && ['uin','owner_uin','target_uin'].every(
  key => !Object.hasOwn(item,key) || String(item[key]) === author);
const boundPost = (item, tid) => !Object.hasOwn(item,'tid') || item.tid === tid;
const recent = (seconds, now) => Number.isSafeInteger(seconds) && seconds > 0 &&
  seconds * 1000 <= now && seconds * 1000 > now - DAY;

function plainComment(value) {
  if (typeof value !== 'string' || value.length > 500) return '';
  const text = value.trim().replace(/\s+/gu, ' ');
  if ([...text].length > 160 || /[\x00-\x1f\x7f]|\[CQ:|@\{|<\/?social_/iu.test(text)) return '';
  return text;
}
function expireMarker(dir,entry,cutoff) {
  if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) return;
  try {
    const file = safePath(dir,entry.name), st = fs.statSync(file);
    if (!st.isFile() || st.mtimeMs >= cutoff || st.size > 512) return;
    const marker = JSON.parse(fs.readFileSync(file,'utf8'));
    if (Number.isSafeInteger(marker?.at) && marker.at > 0 && marker.at < cutoff) fs.unlinkSync(file);
  } catch { /* Keep an unreadable marker and continue with the next entry. */ }
}

// One instance per verified OneBot host. Only the private source handle can be
// used to write. No model-supplied account, post ID or parent ID is accepted.
export class QzoneInteraction {
  constructor({adminRoot, botQQ, conn, readPolicy, now=Date.now}) {
    this.admin = adminRoot;
    this.viewer = String(botQQ);
    this.conn = conn;
    this.readPolicy = readPolicy ?? (() => readQzonePolicy(adminRoot, this.viewer));
    this.now = now;
    this.sources = new WeakMap();
    this.sweepAfter = 0;
    this.sweepDir = null;
  }
  gate(author) {
    if (!validQQ(this.viewer) || !validQQ(author) || author === this.viewer ||
        !this.conn?.connected || this.conn.selfId !== this.viewer ||
        this.conn.snapshot?.().identity !== 'verified') return null;
    const p = this.readPolicy();
    if (p?.viewer !== this.viewer || p.liveEnabled !== true || typeof p.revision !== 'string' || !p.revision ||
        !Number.isFinite(p.replyProbability) || p.replyProbability <= 0 || p.replyProbability > 1 ||
        !Array.isArray(p.allowedFriends) || !p.allowedFriends.includes(author) ||
        !Array.isArray(p.liveAllowedFriends) || !p.liveAllowedFriends.includes(author)) return null;
    return p.revision;
  }
  async isFriend(author) {
    const friends = await this.conn.call('get_friend_list', {}, 10000);
    return Array.isArray(friends) && friends.some(row => String(row?.user_id) === author);
  }
  attemptFile(author, tid) {
    const key = hash(JSON.stringify([this.viewer,author,tid]));
    return safePath(this.admin, 'qzone-comment-attempts', key + '.json');
  }
  claim(file,status) {
    fs.mkdirSync(safePath(this.admin,'qzone-comment-attempts'), {recursive:true});
    fs.writeFileSync(file,JSON.stringify({status,at:this.now()}),{flag:'wx',mode:0o600});
  }
  close() {
    try { this.sweepDir?.closeSync(); } catch { /* An already closed cursor is harmless. */ }
    this.sweepDir = null;
  }
  sweep() {
    const now = this.now();
    if (now < this.sweepAfter) return;
    this.sweepAfter = now + 60000;
    try {
      const dir = safePath(this.admin,'qzone-comment-attempts');
      this.sweepDir ??= fs.opendirSync(dir,{bufferSize:16});
      for (let i=0; i<16; i++) {
        const entry = this.sweepDir.readSync();
        if (!entry) { this.close(); break; }
        expireMarker(dir,entry,now-RETAIN);
      }
    } catch { this.close(); } // Maintenance failure never releases a claim.
  }
  pass(source) {
    const meta = this.sources.get(source);
    if (!meta) return false;
    this.sources.delete(source);
    try {
      if (this.gate(source.author) !== meta.revision || this.conn.socket !== meta.socket ||
          meta.until <= this.now() || !recent(source.time,this.now())) return false;
      this.claim(this.attemptFile(source.author,source.tid),'passed');
      return true;
    } catch { return false; }
  }
  async find(author, {accept=()=>true}={}) {
    try {
      const revision = this.gate(author), socket = this.conn?.socket;
      if (!revision) return null;
      this.sweep();
      if (!(await this.isFriend(author)) || this.gate(author) !== revision || this.conn.socket !== socket) return null;
      const raw = await this.conn.call('get_qzone_msg_list', {target_uin:author,pos:0,num:POST_COUNT}, 10000);
      if (this.gate(author) !== revision || this.conn.socket !== socket || !owned(raw,author) || !Array.isArray(raw.msglist)) return null;
      const counts = new Map();
      for (const row of raw.msglist) if (validId(row?.tid)) counts.set(row.tid,(counts.get(row.tid) ?? 0) + 1);
      for (const row of raw.msglist.slice(0,POST_COUNT)) {
        if (!owned(row,author) || row.is_private !== false || counts.get(row.tid) !== 1 ||
            !recent(row.time,this.now()) || typeof row.content !== 'string' || !row.content.trim() ||
            fs.existsSync(this.attemptFile(author,row.tid))) continue;
        const source = Object.freeze({author,tid:row.tid,time:row.time,text:row.content.trim().slice(0,800)});
        if (accept(source) !== true) continue;
        this.sources.set(source,{revision,socket,bodyHash:hash(row.content),until:this.now()+5*60*1000});
        return source;
      }
    } catch { /* A read failure cannot authorize a public action. */ }
    return null;
  }
  async post(source, value, {canSend=()=>true,beforeSend=()=>true}={}) {
    const meta = this.sources.get(source), content = plainComment(value);
    if (!meta || !content) return {status:'invalid',attempted:false};
    this.sources.delete(source);
    const {author,tid} = source;
    const current = () => this.gate(author) === meta.revision && this.conn.socket === meta.socket &&
      meta.until > this.now() && recent(source.time,this.now());
    let file;
    try {
      if (!current()) return {status:'stale',attempted:false};
      file = this.attemptFile(author,tid);
      if (fs.existsSync(file)) return {status:'duplicate',attempted:false};
      if (!(await this.isFriend(author)) || !current()) return {status:'stale',attempted:false};
      const row = await this.conn.call('get_qzone_msg_detail',{target_uin:author,tid,pos:0,num:1},10000);
      if (!owned(row,author) || row.tid !== tid || (Object.hasOwn(row,'is_private') && row.is_private !== false) ||
          typeof row.content !== 'string' || hash(row.content) !== meta.bodyHash || !current() || canSend() !== true)
        return {status:'stale',attempted:false};
      // A durable exclusive claim survives concurrent processes, crashes, loss of
      // an acknowledgement and partial final-ledger writes. It contains no text.
      this.claim(file,'unknown');
    } catch (err) {
      return {status:err.code === 'EEXIST' ? 'duplicate' : 'unavailable',attempted:false};
    }
    try {
      if (!current() || beforeSend() !== true) {
        atomicJson(file,{status:'withheld',at:this.now()});
        return {status:'stale',attempted:false};
      }
    } catch { return {status:'unavailable',attempted:false}; }
    let status = 'unknown';
    try {
      const receipt = await this.conn.call('comment_qzone',{target_uin:author,tid,content},10000);
      if (owned(receipt,author) && boundPost(receipt,tid) && validId(receipt.comment_id) &&
          !Object.hasOwn(receipt,'parent_comment_id') && !Object.hasOwn(receipt,'parent_comment_uin')) status = 'confirmed';
    } catch (err) {
      if (err.code === 'ONEBOT_ACTION_REJECTED') status = 'rejected';
    }
    try { atomicJson(file,{status,at:this.now()}); } catch { /* The exclusive claim still prevents resending. */ }
    return {status,attempted:true};
  }
}
