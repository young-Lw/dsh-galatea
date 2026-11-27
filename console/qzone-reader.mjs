import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { atomicJson, safePath } from '../packages/dsh-social-runtime/store.mjs';
import { readQzonePolicy, validQzonePreferences } from '../packages/dsh-social-runtime/qzone-policy.mjs';
import { readConnection } from '../packages/dsh-social-runtime/onebot-host.mjs';
import { OneBotConnection } from '../packages/dsh-social-runtime/onebot-transport.mjs';

const qq = value => /^[1-9]\d{4,14}$/.test(String(value ?? ''));
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(value);
const label = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const mode = 'manual_read';
const postLimit = 10, commentLimit = 20, replyLimit = 20;
const referenceLifetime = 5 * 60 * 1000;
const interactionStates = new Set(['confirmed','unknown','rejected','duplicate','stale','skipped','unavailable','invalid','model-failed']);
const errors = {
  invalid:[400,'请求格式有误，请重新选择好友或动态。'],
  settings:[409,'好友动态设置无法读取，原设置已保留。'],
  stale:[409,'好友范围、账号连接或动态列表已变化，请重新加载。'],
  ref:[410,'这条说说的来源已过期，请重新查看最近说说。'],
  denied:[403,'此人不在允许查看的好友中。'],
  friend:[409,'该账号已不在当前 QQ 好友列表，请刷新好友选择。'],
  account:[503,'QQ 账号尚未连接或身份未确认，请检查服务页的 OneBot 连接。'],
  unavailable:[502,'平台没有返回可核对的动态，可能已删除或变更了可见范围。请重新查看最近说说。'],
  unsupported:[501,'当前 QQ 底座不支持此读取接口。'],
  schema:[502,'当前 QQ 底座返回的资料格式无法核对。'],
  transport:[503,'暂时无法从 QQ 读取，请检查 OneBot 连接后再试。'],
  dependency:[503,'当前 OneBot 安装缺少配套的 WebSocket 依赖，请检查协议端配置。'],
};
export class QzoneReadError extends Error {
  constructor(code) { super(errors[code][1]); this.status = errors[code][0]; this.code = code; }
}
const fail = code => { throw new QzoneReadError(code); };
function fields(input, expected) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== expected.length || expected.some(key => !Object.hasOwn(input, key))) fail('invalid');
}

// IDs are strings on SnowLuma, including "0". A duplicate is ambiguous even
// when only one copy appears inside the local display limit.
function uniqueRows(rows, key, limit) {
  const seen = new Set(), duplicates = new Set();
  for (const row of rows) {
    const value = row?.[key];
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return rows.slice(0,limit).filter(row => id(row?.[key]) && !duplicates.has(row[key]));
}
function currentFriends(raw, viewer) {
  if (!Array.isArray(raw)) fail('schema');
  const friends = new Map();
  for (const row of raw) {
    if (!qq(row?.user_id) || String(row.user_id) === viewer) continue;
    const account = String(row.user_id);
    friends.set(account, {id:account, name:label(row.remark,100) || label(row.nickname,100) || account});
  }
  return friends;
}
function boundAuthor(row, author) {
  // The normal response omits the owner and inherits it from target_uin.
  return ['target_uin','uin','owner_uin'].every(key => !Object.hasOwn(row,key) || String(row[key]) === author);
}
function commentsView(raw) {
  const project = row => ({id:row.comment_id, author:String(row.uin), name:label(row.name,100), text:label(row.content,2400)});
  const floors = uniqueRows(raw,'comment_id',commentLimit).filter(row => qq(row.uin));
  let omitted = raw.length - floors.length;
  const comments = floors.map(floor => {
    const children = Array.isArray(floor.replies) ? floor.replies : [];
    const valid = uniqueRows(children,'comment_id',replyLimit).filter(row => qq(row.uin) &&
      row.parent_comment_id === floor.comment_id && String(row.parent_comment_uin) === String(floor.uin));
    omitted += children.length - valid.length;
    return {...project(floor), replies:valid.map(project)};
  });
  return {comments, omitted};
}

// Creates a short-lived, authenticated connection for this button press. No
// chat handlers or live host lock/status writers are installed on this socket.
export async function withQzoneConnection(connection, operation, {WebSocket} = {}) {
  let finish, timer;
  const ready = new Promise((resolve,reject) => {
    finish = (connected, state) => {
      if (connected && state.identity === 'verified') resolve();
      else if (state.lastError || ['disconnected','error'].includes(state.transport)) reject(new QzoneReadError('account'));
    };
  });
  const client = new OneBotConnection({WebSocket, url:connection.url, accessToken:connection.accessToken,
    botQQ:connection.viewer, mode:'forward', reconnectMaxAttempts:1, onStatus:finish});
  try {
    const deadline = new Promise((_,reject) => { timer = setTimeout(() => reject(new QzoneReadError('transport')),6500); });
    await Promise.all([client.start(), Promise.race([ready,deadline])]);
    const call = async (action, params) => {
      // The caller cannot supply a protocol action over HTTP.
      if (!['get_friend_list','get_qzone_msg_list','get_qzone_msg_detail'].includes(action)) fail('invalid');
      try {
        const value = await client.call(action,params,10000);
        if (client.snapshot().identity !== 'verified' || client.selfId !== connection.viewer) fail('account');
        return value;
      } catch (err) {
        if (err instanceof QzoneReadError) throw err;
        if (err.retcode === 1404) fail('unsupported');
        if (err.code === 'ONEBOT_ACTION_REJECTED') fail(action === 'get_friend_list' ? 'transport' : 'unavailable');
        fail('transport');
      }
    };
    return await operation(call);
  } finally {
    clearTimeout(timer);
    await client.stop();
  }
}

export class QzoneReader {
  constructor({admin,deployment,onebotDependencyBase}, {
    identity = () => String(JSON.parse(fs.readFileSync(deployment,'utf8')).botQQ ?? ''),
    connection = () => readConnection(admin),
    session = (link, op) => {
      let WebSocket;
      try { WebSocket = createRequire(onebotDependencyBase ?? deployment)('ws').WebSocket; }
      catch { fail('dependency'); }
      return withQzoneConnection(link,op,{WebSocket});
    },
    now = Date.now,
  } = {}) {
    Object.assign(this,{admin,identity,connection,session,now});
    this.references = new Map();
    this.listGenerations = new Map();
  }
  policy() {
    let viewer;
    try { viewer = this.identity(); } catch { fail('account'); }
    if (!qq(viewer)) fail('account');
    try { return readQzonePolicy(this.admin,viewer); } catch { fail('settings'); }
  }
  view({revision,allowedFriends,replyProbability,liveEnabled,liveAllowedFriends}) {
    return {revision,allowedFriends,replyProbability,liveEnabled,liveAllowedFriends,mode};
  }
  status(policy) {
    const result = this.view(policy);
    try {
      const file = safePath(this.admin,'runtime-status.json');
      if (fs.statSync(file).size > 256*1024) return result;
      const entry = JSON.parse(fs.readFileSync(file,'utf8')).lastQzoneInteraction;
      if (entry?.viewer === policy.viewer && interactionStates.has(entry.status) &&
          Number.isSafeInteger(entry.at) && entry.at > 0 && entry.at <= this.now()+5000)
        result.lastInteraction = {at:entry.at,status:entry.status};
    } catch { /* Optional status never blocks browsing or changing the allowlist. */ }
    return result;
  }
  link(viewer) {
    let config;
    try { config = this.connection(); } catch { fail('account'); }
    if (!config.enabled || !config.url || !config.revision) fail('account');
    return {...config,viewer};
  }
  current(policy, link) {
    const latest = this.policy();
    if (latest.viewer !== policy.viewer || latest.revision !== policy.revision ||
        this.link(latest.viewer).revision !== link.revision) fail('stale');
  }
  dropAuthor(author) {
    for (const [key,source] of this.references) {
      if (source.author === author || source.until <= this.now()) this.references.delete(key);
    }
  }
  async request(action,input) {
    const policy = this.policy();
    if (action === 'status') { fields(input,[]); return this.status(policy); }
    if (action === 'settings') return this.configure(policy,input);
    if (action === 'friends') {
      fields(input,[]);
      const link = this.link(policy.viewer);
      const raw = await this.session(link,call => call('get_friend_list',{}));
      this.current(policy,link);
      return {friends:[...currentFriends(raw,policy.viewer).values()]};
    }
    if (!['posts','detail'].includes(action)) fail('invalid');
    fields(input,action === 'posts' ? ['author'] : ['author','ref']);
    if (typeof input.author !== 'string' || !qq(input.author)) fail('invalid');
    if (!policy.allowedFriends.includes(input.author)) fail('denied');
    const author = input.author, link = this.link(policy.viewer);
    const generation = action === 'posts' ? randomUUID() : this.listGenerations.get(author);
    if (action === 'posts') {
      this.listGenerations.set(author,generation);
      this.dropAuthor(author);
    }
    const check = () => {
      this.current(policy,link);
      if (this.listGenerations.get(author) !== generation) fail('stale');
    };
    const source = this.references.get(input.ref);
    if (action === 'detail' && (!source || source.author !== author || source.viewer !== policy.viewer ||
        source.policy !== policy.revision || source.connection !== link.revision || source.until <= this.now())) fail('ref');
    try {
      return await this.session(link,async call => {
        if (!currentFriends(await call('get_friend_list',{}),policy.viewer).has(author)) fail('friend');
        check();
        if (action === 'posts') {
          const raw = await call('get_qzone_msg_list',{target_uin:author,pos:0,num:postLimit});
          check();
          if (!Array.isArray(raw?.msglist)) fail('schema');
          if (!boundAuthor(raw,author)) fail('unavailable');
          const valid = uniqueRows(raw.msglist,'tid',postLimit).filter(row => row.is_private === false && boundAuthor(row,author));
          const posts = valid.map(row => {
            const ref = randomUUID(), time = count(row.time);
            this.references.set(ref,{viewer:policy.viewer,policy:policy.revision,connection:link.revision,author,tid:row.tid,time,until:this.now()+referenceLifetime});
            return {ref,tid:row.tid,time,text:label(row.content,3500),commentCount:count(row.comment_num),
              imageCount:Array.isArray(row.images)?row.images.length:0};
          });
          return {author,posts};
        }
        const raw = await call('get_qzone_msg_detail',{target_uin:author,tid:source.tid,pos:0,num:commentLimit});
        check();
        if (this.references.get(input.ref) !== source || source.until <= this.now()) fail('ref');
        if (!raw || raw.tid !== source.tid || !boundAuthor(raw,author) ||
            (Object.hasOwn(raw,'is_private') && raw.is_private !== false)) fail('unavailable');
        if (!Array.isArray(raw.comments) || typeof raw.content !== 'string') fail('schema');
        return {author,tid:source.tid,time:source.time,text:label(raw.content,6000),...commentsView(raw.comments)};
      });
    } catch (err) {
      if (action === 'detail') this.references.delete(input.ref);
      if (err.code === 'friend' && this.listGenerations.get(author) === generation) this.dropAuthor(author);
      throw err;
    }
  }
  async configure(policy,input) {
    fields(input,['revision','allowedFriends','replyProbability','liveEnabled','liveAllowedFriends']);
    if (input.revision !== policy.revision) fail('stale');
    if (!validQzonePreferences(input) || input.allowedFriends.includes(policy.viewer)) fail('invalid');
    const added = [...new Set([...input.allowedFriends.filter(id => !policy.allowedFriends.includes(id)),
      ...input.liveAllowedFriends.filter(id => !policy.liveAllowedFriends.includes(id))])];
    if (added.length) {
      const link = this.link(policy.viewer);
      const raw = await this.session(link,call => call('get_friend_list',{}));
      this.current(policy,link);
      const friends = currentFriends(raw,policy.viewer);
      if (added.some(id => !friends.has(id))) fail('friend');
    }
    const next = {revision:randomUUID(),allowedFriends:input.allowedFriends,replyProbability:input.replyProbability,
      liveEnabled:input.liveEnabled,liveAllowedFriends:input.liveAllowedFriends};
    try { atomicJson(policy.file,next); } catch { fail('settings'); }
    this.references.clear();
    this.listGenerations.clear();
    return this.status({...next,viewer:policy.viewer});
  }
}
