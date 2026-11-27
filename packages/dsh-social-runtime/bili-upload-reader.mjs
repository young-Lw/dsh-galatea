import {createHash} from 'node:crypto';
import {WEB_RESPONSE_BYTES} from './web-content.mjs';

const UID=/^[1-9]\d{0,18}$/u;
const BVID=/^BV[1-9A-HJ-NP-Za-km-z]{10}$/u;
const PAGE_SIZE=20;
const fail=code=>{throw Object.assign(new Error(code),{code});};

export function canonicalBiliSpace(raw) {
  if(typeof raw!=='string' || raw.length>1200 || /[\s\\\x00-\x1f]/u.test(raw))return null;
  // Match the original path so URL normalization cannot turn an unrelated
  // resource (including dot segments) into a user's space.
  const match=/^https:\/\/(?:space\.bilibili\.com\/|m\.bilibili\.com\/space\/)([1-9]\d{0,18})(?:\/(?:dynamic|video|upload(?:\/video)?))?\/?(?:\?[^#]*)?(?:#.*)?$/iu.exec(raw);
  if(!match)return null;
  const url=new URL(raw);
  // Discard ordinary share/tracking fields. Never absorb an identity switch,
  // credential or arbitrary nested destination as evidence for an UP.
  for(const key of url.searchParams.keys()) {
    if(!/^(?:spm_id_from|spm_id_from_[a-z\d_]+|from|from_source|from_spmid|share_source|share_medium|share_plat|share_from|share_session_id|share_tag|share_times|timestamp|unique_k|vd_source|utm_(?:source|campaign|medium|term|content)|bbid|is_story_h5|mid_region|broadcast_type|up_id_from)$/iu.test(key))return null;
  }
  if(/(?:access_token|credential|session|password|auth|code)=/iu.test(url.hash))return null;
  return 'https://space.bilibili.com/'+match[1];
}

export function biliUploadRequest(space) {
  const canonical=canonicalBiliSpace(space);
  if(!canonical)fail('invalid_source');
  const uid=new URL(canonical).pathname.slice(1);
  return 'https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id='+uid+
    '&sort_field=1&desc=true&with_current=false&ps='+PAGE_SIZE;
}

function ownerId(value) {
  if(typeof value==='number' && !Number.isSafeInteger(value))return null;
  return (typeof value==='number'||typeof value==='string')&&UID.test(String(value))?String(value):null;
}

const plain=value=>value.replace(/[\s\u200b\u202a-\u202e\u2066-\u2069\x00-\x1f]+/gu,' ').trim();

export function parseBiliUploads(page,space) {
  const canonical=canonicalBiliSpace(space);
  if(!canonical || page?.url!==biliUploadRequest(canonical))fail('invalid_source');
  if([401,403,412,429].includes(page.statusCode))fail('platform_restricted');
  if(page.statusCode!==200)fail('http');
  if(page.truncated)fail('too_large');
  if(page.body?.kind!=='text'||typeof page.body.content!=='string')fail('unreadable');
  if(Buffer.byteLength(page.body.content)>WEB_RESPONSE_BYTES)fail('too_large');
  let payload;
  try{payload=JSON.parse(page.body.content);}catch{fail('unreadable');}
  if([-101,-352,-403,-412,-509].includes(payload?.code))fail('platform_restricted');
  if(payload?.code===-404)fail('invalid_source');
  if(!Number.isInteger(payload?.code))fail('unreadable');
  if(payload.code!==0)fail('http');
  const data=payload.data,rows=data?.media_list,uid=new URL(canonical).pathname.slice(1);
  // Empty public playlists carry no uploader identity. Do not establish a
  // baseline from an error shell or mistake a disappearing list for no change.
  if(!Array.isArray(rows)||!rows.length||rows.length>PAGE_SIZE || !Number.isSafeInteger(data.total_count) ||
     data.total_count<rows.length || typeof data.has_more!=='boolean')fail('unreadable');
  if(rows.length<Math.min(data.total_count,PAGE_SIZE) || data.has_more!==(data.total_count>rows.length))fail('unreadable');

  const entries=new Map();
  for(const row of rows) {
    if(row?.type!==2)fail('unreadable');
    const owner=ownerId(row.upper?.mid);
    if(!owner)fail('unreadable');
    if(owner!==uid)continue;
    if(typeof row.bv_id!=='string' || !BVID.test(row.bv_id) || typeof row.title!=='string' ||
       !plain(row.title) || !Number.isSafeInteger(row.pubtime) || row.pubtime<=0 ||
       !Number.isSafeInteger(row.pubtime*1000) || (row.intro!=null && typeof row.intro!=='string'))fail('unreadable');
    const id=row.bv_id,title=plain(row.title),summary=plain(row.intro??''),publishedAt=row.pubtime*1000;
    const fingerprint=createHash('sha256').update(JSON.stringify([id,title,summary,publishedAt])).digest('hex');
    if(entries.has(id)&&entries.get(id).fingerprint!==fingerprint)fail('source_conflict');
    entries.set(id,{id,title:title.slice(0,220),summary:summary.slice(0,360),categories:[],
      link:'https://www.bilibili.com/video/'+id,publishedAt,fingerprint});
  }
  if(!entries.size)fail('invalid_source');
  return {sourceUrl:canonical,format:'bili_uploads',entries:[...entries.values()]};
}
