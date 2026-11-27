// Fixed NetEase catalogue endpoints, anonymous or through the account manager.
// Credentials stay in its private transport, never in these source rows or downloads.
import {coverFields} from './music-artwork.mjs';
const base='https://music.163.com';
const maxBytes=32*1024*1024;
const idPattern=/^[1-9]\d{0,14}$/;
const headers={'Content-Type':'application/x-www-form-urlencoded','Referer':base+'/'};
const fail=(code,message)=>Object.assign(new Error(message),{code});
const unavailable=message=>fail('MUSIC_UNAVAILABLE',message);
const label=value=>typeof value==='string'?value.normalize('NFC').replace(/[\p{C}]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,140):'';
const page=id=>base+'/#/song?id='+id;
function validId(value){
  return typeof value==='string'&&idPattern.test(value)&&Number.isSafeInteger(Number(value));
}
function duration(value){
  return Number.isFinite(value)&&value>0&&value<=24*3600*1000?value/1000:0;
}
function metadata(song){
  const id=String(song?.id??''),title=label(song?.name);
  const people=song?.ar??song?.artists;
  const artist=Array.isArray(people)?people.slice(0,8).map(p=>label(p?.name)).filter(Boolean).join('、'):'';
  const seconds=duration(song?.dt??song?.duration);
  if(!validId(id)||!title||!artist||!seconds)return null;
  return {provider:'netease',id,title,artist,album:label((song.al??song.album)?.name),duration:seconds,page:page(id)};
}
async function post(route,fields,options){
  if(typeof options?.requestJson!=='function')throw unavailable('网易云请求接口未配置');
  const result=await options.requestJson(base+route,{method:'POST',body:new URLSearchParams(fields).toString(),headers:{...headers}});
  if([301,401].includes(Number(result?.code)))throw fail(options.authenticated?'ACCOUNT_EXPIRED':'MUSIC_LOGIN_REQUIRED',options.authenticated?'网易云登录已失效，请重新扫码':'网易云要求登录后再试');
  if(result?.code!==200)throw unavailable('网易云当前未提供此歌曲数据');
  return result;
}
export async function searchNetEaseSongs(query,options={}){
  if(typeof query!=='string'||!query.trim()||query.length>90||/[\p{C}<>:"/\\]/u.test(query))throw unavailable('请填写歌名或歌手');
  const result=await post('/api/search/get',{s:query.normalize('NFC').trim(),type:'1',limit:'8',offset:'0'},options);
  if(!result.result||typeof result.result!=='object')throw unavailable('网易云搜索响应无效');
  if(result.result.songs!==undefined&&!Array.isArray(result.result.songs))throw unavailable('网易云搜索响应无效');
  const rows=[],seen=new Set();
  for(const song of (result.result.songs??[]).slice(0,30)){
    const row=metadata(song);
    if(!row||seen.has(row.id))continue;
    seen.add(row.id);
    rows.push({...row,...coverFields('netease',(song.al??song.album)?.picUrl),availability:'unknown',note:'点击缓存时核验完整音频；搜索结果不代表可以取得录音'});
    if(rows.length===8)break;
  }
  return rows;
}

// The public search often gives only a picture ID. The workbench can ask for
// the original albums in one batch. No account or media locator is needed.
export async function lookupNetEaseCovers(ids,transport){
  const wanted=[...new Set(ids.filter(validId))].slice(0,8);
  const covers=new Map();
  if(!wanted.length)return covers;
  const detail=await post('/api/v3/song/detail',{c:JSON.stringify(wanted.map(id=>({id:Number(id)})))},transport);
  const seen=new Set();
  for(const song of Array.isArray(detail.songs)?detail.songs:[]){
    const id=String(song?.id);
    if(!wanted.includes(id))continue;
    if(seen.has(id)){covers.delete(id);continue;}
    seen.add(id);
    const {coverUrl}=coverFields('netease',(song?.al??song?.album)?.picUrl);
    if(coverUrl)covers.set(id,coverUrl);
  }
  return covers;
}
export async function resolveNetEaseSong(id,options={}){
  if(!validId(id))throw unavailable('网易云歌曲编号无效');
  const detail=await post('/api/v3/song/detail',{c:JSON.stringify([{id:Number(id)}])},options);
  const song=Array.isArray(detail.songs)?detail.songs.find(s=>String(s?.id)===id):null;
  const row=metadata(song);
  if(!row)throw unavailable('此网易云版本已不可用或身份信息不完整');
  const rights=Array.isArray(detail.privileges)?detail.privileges.find(p=>String(p?.id)===id):null;
  if(!rights||!Number.isFinite(rights.pl)||rights.pl<=0||Number(rights.st)<0)
    throw unavailable('网易云未授予此版本的播放权限，请登录有权限的账号或选择另一版本');
  const result=await post('/api/song/enhance/player/url/v1',{ids:JSON.stringify([Number(id)]),level:'standard',encodeType:'mp3'},options);
  const audio=Array.isArray(result.data)?result.data.find(a=>String(a?.id)===id):null;
  if([301,401].includes(Number(audio?.code)))throw fail(options.authenticated?'ACCOUNT_EXPIRED':'MUSIC_LOGIN_REQUIRED',options.authenticated?'网易云登录已失效，请重新扫码':'网易云要求登录后再取得此录音');
  if(!audio||audio.code!==200||typeof audio.url!=='string'||!audio.url)throw unavailable('网易云没有返回此版本的完整音频，请选择另一版本');
  if(audio.freeTrialInfo!=null||audio.freeTimeTrialPrivilege?.resConsumable===true)
    throw fail('MUSIC_PREVIEW_ONLY','网易云只提供试听片段，不能作为完整录音缓存');
  const seconds=duration(audio.time);
  if(!seconds)throw unavailable('网易云音频缺少可核对的时长');
  if(seconds<row.duration-2)throw fail('MUSIC_PREVIEW_ONLY','网易云返回的音频短于目录时长，不能作为完整录音缓存');
  if(seconds>row.duration+2)throw unavailable('网易云音频时长与所选版本不一致');
  if(String(audio.type).toLowerCase()!=='mp3'||!Number.isSafeInteger(audio.size)||audio.size<44||audio.size>maxBytes)
    throw unavailable('网易云音频格式或大小不适合当前曲库');
  let url;
  try{url=new URL(audio.url);}catch{throw unavailable('网易云音频地址无效');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port||url.hash||
    !/^[a-z0-9-]+\.music\.126\.net$/i.test(url.hostname))throw unavailable('网易云音频来源不在许可范围');
  url.protocol='https:';
  return {url:url.href,ext:'mp3',expectedBytes:audio.size,duration:row.duration,title:row.title,artist:row.artist,page:row.page,sourceId:id};
}
