import fs from 'node:fs';
import path from 'node:path';
import {SongError} from './song-preview.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const identifier=id=>typeof id==='string'&&/^[a-z0-9_-]{1,128}$/i.test(id);
const remoteIds={qq:/^[A-Za-z0-9]{14}$/,netease:/^[1-9]\d{0,14}$/,bilibili:/^BV[A-Za-z0-9]{10}:[1-9]\d{0,2}$/};
const sourceNames={qq:'QQ音乐',netease:'网易云',bilibili:'B站'};
const remoteId=(provider,id)=>Object.hasOwn(remoteIds,provider)&&typeof id==='string'&&remoteIds[provider].test(id);
const title=value=>typeof value==='string'&&!!value.trim()&&value.length<=100&&!/[\p{C}<>:"/\\]|\.\./u.test(value);
function fields(input,allowed){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))
    throw new SongError(400,'点歌请求字段无效');
}
function track(item){
  if(!identifier(item?.id)||!title(item.title))return null;
  const row={id:item.id,title:item.title};
  if(title(item.artist))row.artist=item.artist;
  if(title(item.source))row.source=item.source;
  if(title(item.license))row.license=item.license;
  return row;
}
function recording(item){
  if(!remoteId(item?.provider,item?.id)||!title(item.title)||!title(item.artist)||
    !Number.isFinite(item.duration)||item.duration<1||item.duration>3600||
    !['unknown','available','login_required','preview','unavailable'].includes(item.availability))return null;
  return {id:item.id,provider:item.provider,title:item.title,artist:item.artist,source:sourceNames[item.provider],
    duration:item.duration,availability:item.availability};
}
function remoteChoices(result,artist){
  // Give each provider a bounded place in the candidates, instead of hiding
  // every other source behind the first provider's twelve versions.
  const rows=(result.recordings??[]).map(recording).filter(Boolean);
  const groups=Object.keys(sourceNames).map(provider=>rows.filter(r=>r.provider===provider));
  groups.push((result.tracks??[]).map(track).filter(Boolean));
  const mixed=[];
  for(let i=0;i<12&&mixed.length<12;i++)for(const group of groups)if(group[i]&&mixed.length<12)mixed.push(group[i]);
  if(artist)mixed.sort((a,b)=>Number(b.artist===artist)-Number(a.artist===artist));
  return mixed;
}
function publicJob(job){
  if(!uuid.test(job?.id)||!['rendering','mixing','done','failed','queued','separating'].includes(job.status))
    throw new SongError(503,'歌声任务状态暂不可读');
  return {id:job.id,status:job.status,
    ...(job.status==='failed'&&job.errorCode==='SONG_FULL_TOO_LONG'?{errorCode:job.errorCode}:{})};
}

// Invoked after the console's origin + nonce check (including GET). A QQ job
// cannot reach the preview endpoints or supply local paths, URLs or a recipient.
export async function qqSongApi({route,method,input,jukebox,json,res}){
  jukebox.requireQQ();
  if(method==='POST'&&route==='/api/qq-song/search'){
    fields(input,['title','artist','online']);
    if(!title(input.title)||(input.artist!==undefined&&!title(input.artist))||
       (input.online!==undefined&&typeof input.online!=='boolean'))throw new SongError(400,'请提供歌名和可选歌手');
    if(input.online===true){
      const result=await jukebox.searchQQSources(input.title,input.artist);
      jukebox.requireQQ();
      const tracks=remoteChoices(result,input.artist);
      const providers=Object.fromEntries(Object.entries(result.sourceStatus??{}).filter(([key])=>Object.hasOwn(sourceNames,key))
        .map(([key,value])=>[key,['ok','unavailable','limited','timeout'].includes(value?.status)?value.status:'unavailable']));
      return json(200,{tracks,providers});
    }
    const result=await jukebox.search(input.title,false,input.artist);
    return json(200,{tracks:result.tracks.map(track).filter(Boolean).slice(0,12)});
  }
  if(method==='POST'&&route==='/api/qq-song/import'){
    fields(input,['id','provider']);
    const platform=input.provider!==undefined;
    if(platform?!remoteId(input.provider,input.id):!identifier(input.id))throw new SongError(400,'音源编号无效');
    let result;
    try{result=platform?await jukebox.importSource({provider:input.provider,id:input.id},'qq'):await jukebox.import(input.id,'qq');}
    catch(error){
      jukebox.requireQQ();
      const status={MUSIC_LOGIN_REQUIRED:'login_required',MUSIC_PREVIEW_ONLY:'preview_only',MUSIC_UNAVAILABLE:'unavailable'}[error.code];
      if(status)return json(200,{status});
      throw error;
    }
    jukebox.requireQQ();
    const imported=track(result.track);
    if(!imported)throw new SongError(503,'音源导入未确认');
    return json(200,{track:imported});
  }
  if(method==='POST'&&route==='/api/qq-song/submit'){
    fields(input,['id','trackId','mode','seconds','start','performance']);
    if(typeof input.id!=='string'||!uuid.test(input.id)||!identifier(input.trackId))throw new SongError(400,'点歌编号无效');
    const {mode,seconds,start,performance}=input;
    if(performance==='play')throw new SongError(403,'原录音请在声音实验室播放。QQ 点唱可以请角色翻唱。');
    if(performance!==undefined&&performance!=='sing')throw new SongError(400,'点唱方式无效');
    if(mode!==undefined&&!['clip','segment','full'].includes(mode)||
       seconds!==undefined&&(mode!=='segment'||!Number.isInteger(seconds)||seconds<3||seconds>90)||
       start!==undefined&&(mode!=='segment'||!Number.isInteger(start)||start<0||start>86400))throw new SongError(400,'点歌时段无效');
    const {job}=await jukebox.submit({id:input.trackId,requestId:input.id,origin:'qq',...(mode?{mode}:{}),
      ...(seconds!==undefined?{seconds}:{}),...(start!==undefined?{start}:{})});
    return json(202,{job:publicJob(job)});
  }
  const m=/^\/api\/qq-song\/(status|audio)\/([a-f0-9-]{36})$/.exec(route);
  if(method==='GET'&&m&&uuid.test(m[2])){
    if(m[1]==='status'){
      const {job}=await jukebox.qqStatus(m[2]);
      return json(200,{job:publicJob(job)});
    }
    const file=await jukebox.qqAudio(m[2]);
    if(!file)throw new SongError(404,'点歌音频尚未就绪');
    const bytes=fs.statSync(file).size;
    if(bytes<44||bytes>6_400_000)throw new SongError(422,'歌声大小超出范围');
    const audio=fs.readFileSync(file);
    const type=path.extname(file)==='.mp3'?'audio/mpeg':'audio/wav';
    res.writeHead(200,{'content-type':type,'content-length':audio.length});res.end(audio);return;
  }
  throw new SongError(404,'没有该点歌操作');
}
