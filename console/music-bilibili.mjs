// Standalone public music-audio lookup. It does not create video jobs,
// viewing receipts, life events or platform credentials.
import {coverFields} from './music-artwork.mjs';
const base='https://api.bilibili.com';
const referer='https://www.bilibili.com/';
const headers={Referer:referer};
const bvidPattern=/^BV[0-9A-Za-z]{10}$/;
const fail=(code,message)=>Object.assign(new Error(message),{code});
const unavailable=message=>fail('MUSIC_UNAVAILABLE',message);
function label(value,max=180){return typeof value==='string'?value.replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/[\p{C}]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max):'';}
function seconds(value){
  if(typeof value==='number')return Number.isFinite(value)&&value>0&&value<=86400?value:0;
  if(typeof value!=='string'||!/^\d{1,3}:\d{1,2}(?::\d{1,2})?$/.test(value))return 0;
  const p=value.split(':').map(Number);
  if(p.slice(1).some(n=>n>=60))return 0;
  return seconds(p.reduce((n,x)=>n*60+x,0));
}
function reference(input){
  if(typeof input!=='string')return null;
  const raw=input.trim(),direct=/^(BV[0-9A-Za-z]{10})(?::([1-9]\d{0,2}))?$/.exec(raw);
  if(direct)return {bvid:direct[1],part:Number(direct[2]??1)};
  let u;try{u=new URL(raw);}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.port||!['www.bilibili.com','bilibili.com','m.bilibili.com'].includes(u.hostname))return null;
  const found=/^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(u.pathname),part=u.searchParams.get('p')??'1';
  if(!found||!/^([1-9]\d{0,2})$/.test(part)||u.searchParams.getAll('p').length>1)return null;
  return {bvid:found[1],part:Number(part)};
}
const page=(bvid,part)=>referer+'video/'+bvid+(part>1?'?p='+part:'');
async function api(route,params,options){
  if(typeof options?.requestJson!=='function')throw unavailable('B站请求接口未配置');
  const url=new URL(base+route);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  const result=await options.requestJson(url.href,{method:'GET',headers:{...headers}});
  if(result?.code===-101)throw fail('MUSIC_LOGIN_REQUIRED','B站要求登录后再试');
  if(result?.code!==0)throw unavailable('B站当前未提供此资源，请稍后重试或选择其他版本');
  return result.data;
}
function metadata(data,ref){
  const p=Array.isArray(data?.pages)?data.pages.find(x=>x?.page===ref.part):null;
  if(data?.bvid!==ref.bvid||!p||!Number.isSafeInteger(p.cid)||p.cid<=0||!seconds(p.duration)||!label(data.title)||!label(data.owner?.name))
    throw unavailable('B站视频或分P信息已改变，请重新选择');
  if(data.rights?.pay||data.is_upower_exclusive||data.is_pay_charge||(data.is_season_display&&data.season_type===1))
    throw unavailable('此B站视频受付费或专享限制，不能获取音频');
  if(data.rights?.download===0)throw unavailable('此B站视频未开放下载，请选择其他版本');
  const multi=data.pages.length>1;
  return {provider:'bilibili',id:ref.bvid+':'+ref.part,title:label(data.title)+(multi?' · P'+ref.part+' '+label(p.part,60):''),
    artist:label(data.owner.name,100),album:'B站视频音轨'+(multi?' · P'+ref.part:''),duration:seconds(p.duration),page:page(ref.bvid,ref.part),cid:p.cid};
}
function publicRow(row,picture){const {cid,...visible}=row;return {...visible,...coverFields('bilibili',picture),availability:'unknown',note:'按UP主标注；缓存时核验原始音轨，不是已确认的完整歌曲'};}
export async function searchBilibiliSongs(query,options={}){
  const ref=reference(query);
  if(ref){
    const video=await api('/x/web-interface/view',{bvid:ref.bvid},options);
    return [publicRow(metadata(video,ref),video.pic)];
  }
  if(typeof query!=='string'||!query.trim()||query.length>90||/[\p{C}<>:"/\\]/u.test(query))throw unavailable('请填写歌名、BV号或B站视频链接');
  const data=await api('/x/web-interface/search/type',{search_type:'video',keyword:query.normalize('NFC').trim(),page:1,page_size:8},options);
  if(data?.result!==undefined&&!Array.isArray(data.result))throw unavailable('B站搜索响应无效');
  if(!data||typeof data!=='object')throw unavailable('B站搜索响应无效');
  const rows=[],seen=new Set();
  for(const r of (data.result??[]).slice(0,30)){
    if(!bvidPattern.test(r?.bvid??'')||!label(r.title)||!label(r.author)||!seconds(r.duration)||seen.has(r.bvid))continue;
    seen.add(r.bvid);
    rows.push(publicRow({provider:'bilibili',id:r.bvid+':1',title:label(r.title),artist:label(r.author,100),album:'B站视频音轨',duration:seconds(r.duration),page:page(r.bvid,1)},r.pic));
    if(rows.length===8)break;
  }
  return rows;
}
export async function resolveBilibiliSong(id,options={}){
  const ref=reference(id);
  if(typeof id!=='string'||!/^BV[0-9A-Za-z]{10}:[1-9]\d{0,2}$/.test(id)||!ref)throw unavailable('B站歌曲版本编号无效');
  const meta=metadata(await api('/x/web-interface/view',{bvid:ref.bvid},options),ref);
  const data=await api('/x/player/playurl',{bvid:ref.bvid,cid:meta.cid,qn:16,fnval:16,fourk:0},options);
  if(!data||typeof data!=='object')throw unavailable('B站音频响应无效');
  if(data.is_preview||data.isPreview||data.trial_info!=null)throw fail('MUSIC_PREVIEW_ONLY','B站只提供预览片段，不能作为完整录音缓存');
  const duration=seconds(data.dash?.duration),time=typeof data.timelength==='number'?data.timelength/1000:null;
  if(!duration)throw unavailable('B站没有提供可核对时长的独立音轨');
  if(duration<meta.duration-2||(time!==null&&time<meta.duration-2))throw fail('MUSIC_PREVIEW_ONLY','B站音轨短于所选视频，不能作为完整录音缓存');
  if(duration>meta.duration+2||(time!==null&&time>meta.duration+2))throw unavailable('B站音轨时长与所选视频不一致');
  const audios=Array.isArray(data.dash.audio)?data.dash.audio:[];
  const chosen=audios.filter(a=>a&&(a.mimeType??a.mime_type)==='audio/mp4'&&/^mp4a\.40\.\d+$/.test(a.codecs??'')&&Number.isFinite(a.bandwidth)&&a.bandwidth>0)
    .sort((a,b)=>b.bandwidth-a.bandwidth)[0];
  if(!chosen)throw unavailable('B站未提供可直接读取的AAC音轨');
  let url;try{url=new URL(chosen.baseUrl??chosen.base_url);}catch{throw unavailable('B站音频地址无效');}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port||url.hash||
    !['bilivideo.com','bilivideo.cn'].some(d=>url.hostname===d||url.hostname.endsWith('.'+d)))throw unavailable('B站音频来源不在许可范围');
  url.protocol='https:';
  // DASH does not supply an exact audio file size. The bounded downloader
  // checks Content-Length, actual bytes and decoded duration before caching.
  return {url:url.href,ext:'m4a',expectedBytes:null,duration:meta.duration,title:meta.title,artist:meta.artist,page:meta.page,sourceId:meta.id,
    headers:{...headers}};
}
