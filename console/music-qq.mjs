// Fixed QQ Music request shapes. Authentication, when verified by the account
// manager, is injected by its transport; this adapter never handles credentials.
import {coverFields} from './music-artwork.mjs';
const api='https://u.y.qq.com/cgi-bin/musicu.fcg';
const quick='https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg';
const midPattern=/^[A-Za-z0-9]{14}$/;
const limit=32*1024*1024;
const text=(v,n=120)=>typeof v==='string'?v.replace(/[\p{C}]/gu,'').trim().slice(0,n):'';
const fail=(message,code='MUSIC_UNAVAILABLE')=>Object.assign(Error(message),{code});
const page=mid=>'https://y.qq.com/n/ryqq/songDetail/'+mid;
const comm={ct:24,cv:4747474,format:'json',uin:0,g_tk:5381,platform:'yqq.json'};

function checkedMid(id){
  if(typeof id!=='string'||!midPattern.test(id))throw fail('QQ 音乐版本编号无效');
  return id;
}
async function cgi(module,method,param,{requestJson}){
  if(typeof requestJson!=='function')throw fail('QQ 音源传输尚未配置');
  const reply=await requestJson(api,{method:'POST',body:JSON.stringify({comm,req_0:{module,method,param}}),
    headers:{Referer:'https://y.qq.com/','Content-Type':'application/json'}});
  if(reply?.code!==0||reply.req_0?.code!==0||!reply.req_0.data||typeof reply.req_0.data!=='object')
    throw fail('QQ 音乐暂未返回可用结果');
  return reply.req_0.data;
}
function availability(track,{authenticated=false}={}){
  const pay=track?.pay;
  if(!pay||![pay.pay_play,pay.pay_down].every(v=>v===0||v===1))return 'unknown';
  if(authenticated!==true&&(pay.pay_play===1||pay.pay_down===1))return 'login_required';
  const size=track?.file?.size_128mp3;
  if(!Number.isSafeInteger(size)||size<44||size>limit)return 'unavailable';
  return 'unknown';
}
function recording(track,options){
  if(!midPattern.test(track?.mid??'')||!text(track.title)||!Array.isArray(track.singer)||
    !Number.isFinite(track.interval)||track.interval<=0||track.interval>3600)return null;
  const artist=track.singer.map(s=>text(s?.name,70)).filter(Boolean).join(' / ').slice(0,150);
  if(!artist)return null;
  const status=availability(track,options);
  return {id:track.mid,provider:'qq',source:'QQ 音乐',title:text(track.title),artist,
    album:text(track.album?.title??track.album?.name),duration:track.interval,
    page:page(track.mid),availability:status,
    note:status==='login_required'?'当前点歌渠道暂无此版本的下载权限':status==='unavailable'?'暂无可缓存的普通录音':options?.authenticated===true?'已连接账号；导入时仍需核验音频与下载权限':'导入时核验音频与下载权限'};
}
async function tracks(mids,options){
  const data=await cgi('music.trackInfo.UniformRuleCtrl','CgiGetTrackInfo',{
    ctx:0,client:1,mids,types:mids.map(()=>0),modify_stamp:mids.map(()=>0)},options);
  if(!Array.isArray(data.tracks))throw fail('QQ 曲目资料无效');
  return data.tracks.filter(t=>mids.includes(t?.mid));
}

export async function searchQQSongs(query,options={}){
  if(typeof query!=='string'||!query.trim()||query.length>90||/[\p{C}<>:"/\\]/u.test(query))
    throw fail('请输入歌名或歌手');
  if(typeof options.requestJson!=='function')throw fail('QQ 音源传输尚未配置');
  const reply=await options.requestJson(quick+'?'+new URLSearchParams({key:query.trim(),format:'json',inCharset:'utf-8',outCharset:'utf-8'}),
    {method:'GET',headers:{Referer:'https://y.qq.com/'}});
  if(reply?.code!==0||!Array.isArray(reply.data?.song?.itemlist))throw fail('QQ 音乐搜索暂不可用');
  const mids=[...new Set(reply.data.song.itemlist.map(t=>t?.mid).filter(mid=>midPattern.test(mid??'')))].slice(0,5);
  if(!mids.length)return [];
  const originals=await tracks(mids,options);
  // Other versions are source-linked by QQ Music, rather than inferred from a
  // matching title. A failure here does not discard successful direct matches.
  let versions=[];
  try{
    const data=await cgi('music.musichallSong.OtherVersionServer','GetOtherVersionSongs',{songmid:mids[0]},options);
    versions=Array.isArray(data.versionList)?data.versionList.slice(0,12):[];
  }catch{}
  const seen=new Set(),rows=[];
  for(const track of [...originals,...versions]){
    const row=recording(track,options);
    if(!row||seen.has(row.id))continue;
    seen.add(row.id);rows.push({...row,...coverFields('qq',track.album?.mid)});
    if(rows.length>=12)break;
  }
  return rows;
}

export async function resolveQQSong(id,options={}){
  const mid=checkedMid(id),[track]=await tracks([mid],options),row=recording(track,options);
  if(!row)throw fail('QQ 曲目已失效或资料不完整');
  if(row.availability==='login_required')throw fail('此 QQ 音乐版本需要登录及相应下载权限','MUSIC_LOGIN_REQUIRED');
  // A verified account may ask the platform for its authorized download. Login
  // alone does not grant it: unknown flags and every URL/size check still fail closed.
  if(row.availability==='unavailable'||![track.pay?.pay_play,track.pay?.pay_down].every(v=>v===0||v===1))
    throw fail('此 QQ 音乐版本暂无可缓存的普通录音');
  const media=track.file.media_mid;
  if(!midPattern.test(media??''))throw fail('QQ 音频身份无效');
  const filename='M500'+media+'.mp3';
  const data=await cgi('music.vkey.GetVkey','UrlGetVkey',{
    uin:'0',filename:[filename],guid:'9029678333',songmid:[mid],songtype:[0],ctx:0},options);
  const entry=Array.isArray(data.midurlinfo)?data.midurlinfo.find(v=>v?.songmid===mid&&v.filename===filename):null;
  if(!entry)throw fail('QQ 音乐未提供这一版本的音频');
  if(entry.result===104003||entry.result===104013)throw fail('QQ 音乐要求登录或更高账号权限','MUSIC_LOGIN_REQUIRED');
  if(entry.result!==0||typeof entry.purl!=='string'||!entry.purl.startsWith(filename+'?')||entry.purl.length>4096||
    /[\p{C}\\#]/u.test(entry.purl)||entry.purl.slice(filename.length).includes('://'))
    throw fail('QQ 音乐未返回有效的普通音频地址');
  const url=new URL(entry.purl,'https://isure.stream.qqmusic.qq.com/');
  if(url.pathname!=='/'+filename||!url.searchParams.get('vkey'))throw fail('QQ 音频地址校验失败');
  // The caller must keep this short-lived signed URL on the server, verify
  // decoded duration/size, and persist provenance without query parameters.
  return {...row,sourceId:mid,url:url.href,ext:'mp3',expectedBytes:track.file.size_128mp3};
}
