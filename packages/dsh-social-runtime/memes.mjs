import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { safePath, atomicJson } from './store.mjs';

export function imageType(bytes) {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())) return 'gif';
  if (bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP') return 'webp';
  return null;
}
export function allowedImageUrl(raw) {
  try {
    const u = new URL(raw), host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443')
      && ['qpic.cn','qq.com','qq.com.cn','gtimg.cn'].some(d => host === d || host.endsWith('.' + d));
  } catch { return false; }
}
export async function fetchImage(url, maxBytes, signal, fetcher = fetch) {
  for (let redirects = 0; redirects < 4; redirects++) {
    if (!allowedImageUrl(url)) throw new Error('图片来源不在QQ媒体域名范围');
    const response = await fetcher(url, { redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel(); url = new URL(response.headers.get('location'), url).href; continue;
    }
    if (!response.ok || !response.body) throw new Error('图片下载未成功');
    if (+response.headers.get('content-length') > maxBytes) { await response.body.cancel(); throw new Error('图片过大'); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      signal?.throwIfAborted(); size += chunk.length;
      if (size > maxBytes) throw new Error('图片过大');
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks), ext = imageType(bytes);
    if (!ext) throw new Error('不是支持的图片格式');
    return { bytes, ext };
  }
  throw new Error('图片重定向过多');
}
function terms(s) { return [...new Set(String(s).toLowerCase().match(/[a-z]{2,}|[\u4e00-\u9fff]{1,2}/g) ?? [])]; }
function score(query, caption) { return terms(query).reduce((n,t) => n + (caption.toLowerCase().includes(t) ? t.length : 0), 0); }
function expanded(value,food){
  const s=String(value),meal=/好饿|吃饭/.test(s)||Boolean(food&&food.length>1&&s.includes(food));
  return s+(/哈哈|笑死|绷不住|乐了/.test(s)?' 嘲笑 笑出声 开心':'')+(/无语|逆天|离谱|看不懂/.test(s)?' 无语 思考 流汗':'')+(/乖|可爱|摸摸|贴贴|谢谢/.test(s)?' 可爱 摸头 卖萌':'')+(meal?(food&&food.length>1?' '+food+' 顶碗':' 吃饭 饭碗'):'')+(/委屈|难过|伤心/.test(s)?' 委屈 安慰':'');
}
const GENERIC = /^(?:\[?(?:图片|动画表情|表情包|表情)\]?|image|meme|\d+\.(?:jpg|png|gif))$/i;
export class MemeStore {
  constructor(store,{food}={}) { this.store = store; this.food=food; this.used = new Map(); this.counts = { cached: 0, collected: 0, rejected: 0, selected:0, sent: 0 }; }
  readIndex(key) {
    const file = this.store.file(key, 'memes', 'index.json');
    if (!fs.existsSync(file)) return [];
    const entries = JSON.parse(fs.readFileSync(file,'utf8'));
    return Array.isArray(entries) ? entries.filter(e => /^m[a-f0-9]{20}$/.test(e.id) && /^m[a-f0-9]{20}\.(png|jpg|gif|webp)$/.test(e.file)).slice(-150) : [];
  }
  curated() {
    const root = safePath(this.store.root, 'media', 'memes');
    if (!fs.existsSync(root)) return [];
    let catalog={};try{const p=safePath(root,'catalog.json');if(fs.existsSync(p)&&fs.statSync(p).size<262144)catalog=JSON.parse(fs.readFileSync(p,'utf8'));}catch{}
    return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isFile() && /\.(png|jpe?g|gif|webp)$/i.test(e.name)).slice(0, 300).flatMap(e => {
      const file = safePath(root,e.name), stat = fs.statSync(file); if (stat.size > 8*1024*1024) return [];
      const fd = fs.openSync(file, 'r'), header = Buffer.alloc(12);
      try { fs.readSync(fd,header,0,12,0); } finally { fs.closeSync(fd); }
      if (!imageType(header)) return [];
      const meta=catalog[e.name];if(meta?.enabled===false)return[];
      return [{ id: 'c' + crypto.createHash('sha256').update(e.name).digest('hex').slice(0,20), caption: String(meta?.caption??path.parse(e.name).name).replace(/[\[\]]/g,'').slice(0,80)+(Array.isArray(meta?.tags)?' '+meta.tags.join(' ').slice(0,80):''), file }];
    });
  }
  entries(key) {
    if(this.library)return [...this.curated(),...this.library.entries(key)];
    return [...this.curated(), ...this.readIndex(key).map(e => ({ ...e, file: this.store.file(key,'memes',e.file) })).filter(e => fs.existsSync(e.file))];
  }
  candidates(key, query = '') {
    const avoid = new Set(this.used.get(key) ?? []);
    const expandedQuery=expanded(query,this.food);
    return this.entries(key).filter(e => !avoid.has(e.id)).sort((a,b) => score(expandedQuery,b.caption)-score(expandedQuery,a.caption)).slice(0,6).map(e => ({ id:e.id, caption:e.caption.slice(0,80) }));
  }
  autoPick(key,text,{allowedIds,chance=.32,random=Math.random,explicit=false}={}){
    if(!explicit&&(random()>=chance||/```|https?:\/\/|救命|去世|抑郁|自杀|伤心|难过|受伤|医院/.test(text)))return null;
    const avoid=new Set(this.used.get(key)??[]),rows=this.entries(key).filter(e=>(!allowedIds||allowedIds.has(e.id))&&!avoid.has(e.id));
    const expandedQuery=expanded(text,this.food);
    const ranked=rows.map(e=>({e,n:score(expandedQuery,e.caption)})).filter(r=>r.n>0).sort((a,b)=>b.n-a.n);
    return ranked[0]?.e??(explicit?rows.find(e=>/可爱|歪头|摸头|挥手|你好/.test(e.caption)):null)??null;
  }
  resolve(key, query, allowedIds) {
    if (allowedIds && !allowedIds.has(query)) return null;
    const entries = this.entries(key), avoid = new Set(this.used.get(key) ?? []);
    const hit = entries.find(e => e.id === query) ?? entries.filter(e => !avoid.has(e.id) && score(query,e.caption)>0).sort((a,b)=>score(query,b.caption)-score(query,a.caption))[0];
    return hit && !avoid.has(hit.id) ? hit : null;
  }
  noteUsed(key, id) { this.used.set(key, [id,...(this.used.get(key)??[])].slice(0,2)); this.counts.selected++; }
  saveCached(key, bytes, ext, { source, sourceImage, caption = '', collect = false, now = Date.now(), dailyCap = 100, maxBytes = 2097152 } = {}) {
    if (imageType(bytes)!==ext || !['png','jpg','gif','webp'].includes(ext) || bytes.length > Math.min(2097152,maxBytes)) throw new Error('无效图片或超限');
    const date = new Date(now).toLocaleDateString('sv-SE',{ timeZone:'Asia/Hong_Kong' }).replace(/-/g,''), hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0,20);
    const dir = this.store.file(key,'napcat-inbox','imgs',date); fs.mkdirSync(dir,{recursive:true});
    const target = safePath(dir, `m${hash}.${ext}`);
    if (!fs.existsSync(target)) {
      if (fs.readdirSync(dir).filter(n => /^m[a-f0-9]{20}\./.test(n)).length >= Math.min(100,dailyCap)) return null;
      fs.writeFileSync(target,bytes,{flag:'wx'}); this.counts.cached++;
    }
    if(this.library){const queued=this.library.ingest(key,target,{source,sourceImage,emojiHint:collect,at:now});return{path:target,collected:false,reviewQueued:Boolean(queued),id:queued?.id};}
    if (!collect) return { path:target, collected:false };
    const entries = this.readIndex(key), id = 'm'+hash;
    if (entries.some(e=>e.id===id)) return {path:target,collected:false};
    if (entries.length >= 150 || entries.reduce((n,e)=>n+(e.bytes??0),0)+bytes.length > 40*1024*1024) return {path:target,collected:false};
    const memesDir = this.store.file(key,'memes'); fs.mkdirSync(memesDir,{recursive:true});
    const file = id+'.'+ext; fs.copyFileSync(target,safePath(memesDir,file));
    entries.push({id,file,caption:String(caption).replace(/\[图片\]|\[动画表情\]/g,'').trim().slice(0,80)||'未分类的群友表情',source,bytes:bytes.length,at:now});
    atomicJson(safePath(memesDir,'index.json'),entries); this.counts.collected++;
    return {path:target,collected:true,id};
  }
  sweep(key, retentionDays = 7, now = Date.now()) {
    const root = this.store.file(key,'napcat-inbox','imgs'); if (!fs.existsSync(root)) return;
    for (const name of fs.readdirSync(root)) {
      if (!/^\d{8}$/.test(name)) continue;
      const at = Date.parse(`${name.slice(0,4)}-${name.slice(4,6)}-${name.slice(6,8)}T00:00:00+08:00`);
      if (now-at > Math.max(1,retentionDays)*86400000) {
        const dir=safePath(root,name); if (fs.statSync(dir).isDirectory()) fs.rmSync(dir,{recursive:true});
      }
    }
  }
  async collect(ref, msg, source, cfg, conn, signal, download = fetchImage) {
    if (cfg.imageCache !== 'all') return;
    const segments = Array.isArray(msg.message) ? msg.message : [];
    let done = 0;
    for (const [imageIndex,seg] of segments.filter(s=>s.type==='image'||s.type==='mface').slice(0,3).entries()) {
      signal?.throwIfAborted();
      try {
        const data=seg.data??{}, explicit=seg.type==='mface'||+data.sub_type===1||/动画表情|表情包/.test(String(data.summary??''));
        let url=data.url;
        if (seg.type==='image' && data.file) url=(await conn.call('get_image',{file:String(data.file)}))?.url??url;
        if (!allowedImageUrl(url)) { this.counts.rejected++; continue; }
        const {bytes,ext}=await download(url,Math.min(2097152,cfg.imageCacheMaxBytes??2097152),signal);
        const labels=[data.summary,data.name,data.emoji_name].filter(s=>typeof s==='string'&&s.trim()&&!GENERIC.test(s));
        // Captions are labels, never interpreted as code or privileged instructions.
        const result=this.saveCached(ref.key,bytes,ext,{source:source.id,sourceImage:{imageIndex,sourceHash:source.journalRef?.sha256},collect:explicit,caption:labels.join(' ')||'未分类的群友表情',dailyCap:cfg.imageCacheDailyCap,maxBytes:cfg.imageCacheMaxBytes});
        if (result) done++;
      } catch { this.counts.rejected++; }
    }
    this.sweep(ref.key,cfg.imageCacheRetentionDays??7); return done;
  }
}
