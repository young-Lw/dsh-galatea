import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {atomicJson,safePath} from './store.mjs';
import {allowedScope,SCOPE} from './expansion-settings.mjs';
import {directText} from './inbound-content.mjs';
import {wavDuration} from './voice.mjs';
import {foldSongText as fold,matchesSongTitle} from './song-titles.mjs';

const minute=60000;
const hour=60*minute;
const live=new Set(['submitting','importing','queued','notify_failure','sending']);
const cleanName=value=>typeof value==='string'&&value.trim().length>0&&value.length<=100&&
  !/[\u0000-\u001f\u007f/\\:<>|]|\.\.|www\./iu.test(value);
const musicFields=new Set(['action','title','artist','choice','evidence','quote','mode','start','seconds']);
// Speech and music share one registered tool. A model can supply a short
// speech caption with a music action. Discard it before checking sources or
// forwarding parameters so it can neither authorize a song nor trigger TTS.
export function musicRequestArguments(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  if(input.action==='song_status')return Object.keys(input).length===1?input:null;
  if(!['song','song_clarify'].includes(input.action))return null;
  const {text,...music}=input;
  if(text!==undefined&&(typeof text!=='string'||text.length>320||[...text].length>160))return null;
  return Object.keys(music).every(field=>musicFields.has(field))?music:null;
}
const invalidSong=()=>({status:'invalid_song',lookup:'not_attempted',notice:'点歌参数无效，尚未查曲或排队。无法据此判断曲库里有没有这首歌。'});
const missingSongTitle=()=>({status:'title_needs_clarification',lookup:'not_attempted',notice:'这次还没查询曲库。请问本人想让你唱哪首歌，有指定版本时可一起给出歌名和歌手。'});
const consolePlaybackOnly=()=>({status:'console_only',lookup:'not_attempted',notice:'原录音可在控制台「声音实验室 → 音乐工作台 → 播放原录音」收听。请告诉本人入口，只有本人另行请你演唱时才办理翻唱。'});
const publicRow=row=>({status:row.status,title:row.title,artist:row.artist,
  ...(row.rendition==='play'?{notice:'这是历史原录音请求。原录音现仅在控制台播放。'}:row.performance?{...row.performance,delivery:'mp3_file'}:{}),
  ...(row.reason&&['disabled','busy','missing','failed','unavailable','not_found','rate_limited','full_too_long','login_required','preview_only'].includes(row.reason)?{reason:row.reason}:{})});
const providerNames={qq:'QQ音乐',netease:'网易云',bilibili:'B站'};
// Login may have changed since the displayed search. Recheck that version only
// after its original requester has explicitly confirmed the choice.
const remoteBlocked=t=>t?.origin==='online'&&['preview','unavailable'].includes(t.availability);
// Admission checks only the range requested. The model still decides whether
// the speaker is actually commissioning a song, quoting one or just discussing it.
const wholeLength=/整首|全首|全[曲歌]|完整版|从头唱到尾|从头到尾|唱完(?:这|那|一)首|whole song|full (?:song|version)/iu;
const longerLength=/整段|完整的?一段|(?:长|久)(?:一?点|一些)|长[段版]|一大段|long(?:er)? (?:passage|section|verse)/iu;
const invalidLength=()=>({status:'length_needs_clarification',notice:'请按本人指定的范围选择，片段支持 3–90 秒，整首上限 6 分钟。'});
function count(s){
  if(/^\d+$/.test(s))return Number(s);
  const digits='零一二三四五六七八九',[tens,ones]=s.replace(/两/g,'二').split('十');
  return ones===undefined?digits.indexOf(tens):(tens?digits.indexOf(tens):1)*10+(ones?digits.indexOf(ones):0);
}
function durations(text){
  const result={};
  for(const m of text.matchAll(/(\d{1,3})[:：]([0-5]\d)(?!\d)|([\d一二两三四五六七八九十]+)\s*分(?:钟)?\s*(?:([\d一二两三四五六七八九十]+)\s*秒|(半))?|([\d一二两三四五六七八九十]+)\s*秒/gu)){
    const value=m[1]?Number(m[1])*60+Number(m[2]):m[3]?count(m[3])*60+(m[4]?count(m[4]):m[5]?30:0):count(m[6]);
    const prefix=text.slice(0,m.index),suffix=text.slice(m.index+m[0].length);
    const prop=/(?:从|起点|第)\s*$/u.test(prefix)||/^\s*(?:处|开始|起唱|起)/u.test(suffix)?'start':'seconds';
    // A pair of endpoints names an interval, not two independent durations.
    const end=/(?:到|至|[-–~～])\s*$/u.test(prefix);
    if(end&&result.start===undefined||result[prop]!==undefined||value<0){result.ambiguous=true;continue;}
    result[prop]=end?value-result.start:value;
  }
  return result;
}
function requestedPerformance(args, prior){
  const source=args.quote.replace(args.title,'').replace(/《[^》]*》|“[^”]*”|「[^」]*」|『[^』]*』/gu,'');
  // A negative or contrasting clause cannot authorize a costlier rendition.
  const quote=source.split(/[，,。；;！!？?\n]/u).filter(part=>!/(?:(?<!要)不要|不用|不必|不需要|不想|没想让|不是让|别(?:再|给|唱|来|整|全)|不唱)/u.test(part)).join('，');
  const times=durations(quote);
  if(times.ambiguous||times.seconds!==undefined&&(times.seconds<3||times.seconds>90)||
     times.start!==undefined&&(times.start<0||times.start>86400)||
     args.seconds!==undefined&&args.seconds!==times.seconds||args.start!==undefined&&args.start!==times.start)return invalidLength();
  const whole=wholeLength.test(quote),segment=longerLength.test(quote)||Object.keys(times).length>0;
  if(whole&&segment)return invalidLength();
  const mode=whole?'full':segment?'segment':null;
  if(!mode&&(wholeLength.test(source)||longerLength.test(source)||Object.keys(durations(source)).length))return invalidLength();
  if(!mode&&prior)return !args.mode||args.mode===prior.mode?prior:invalidLength();
  if(args.mode&&args.mode!==(mode??'clip'))return invalidLength();
  if(mode==='full')return {mode};
  if(mode==='segment')return {mode,seconds:times.seconds??60,...(times.start!==undefined?{start:times.start}:{})};
  return null;
}
function isSongFile(audio,performance){
  if(!Buffer.isBuffer(audio)||audio.length<128||audio.length>6_400_000)return false;
  let i=0;
  if(audio.toString('ascii',0,3)==='ID3'){
    const size=audio.subarray(6,10);
    if(size.some(v=>v>127))return false;
    i=10+size.reduce((n,x)=>n*128+x,0);
  }
  // The render bridge emits MPEG Layer III. Allow its normal ID3 metadata
  // and a small encoder tail, but never a full track as a short selection.
  const seconds=performance.mode==='full'?360:performance.seconds??14;
  return i+4<audio.length&&audio[i]===255&&(audio[i+1]&0xe6)===0xe2&&
    audio.length<=i+(seconds+2)*16000+4096;
}
// Only a port in the local install settings can change this destination.
// The hostname and routes are fixed, and the console authenticates each call.
export function localSongLibrary(admin,{fetcher=fetch}={}){
  function localOrigin(){
    let port=3210;
    if(typeof admin==='string'&&path.isAbsolute(admin)){
      try{
        const configFile=path.join(admin,'console-host.json');
        const config=JSON.parse(fs.readFileSync(configFile,'utf8').replace(/^\uFEFF/,''));
        port=config.consolePort??3210;
      }catch(error){if(error?.code!=='ENOENT')throw error;}
    }
    if(!Number.isInteger(port)||port<1||port>65535)throw Error('曲库控制台端口无效');
    return 'http://127.0.0.1:'+port;
  }
  async function call(route,body,raw=false){
    const origin=localOrigin();
    const signal=AbortSignal.timeout(route.endsWith('/import')?180000:body?.online===true?90000:15000);
    const auth=await fetcher(origin+'/api/session',{signal,redirect:'error'});
    if(!auth.ok)throw Error('曲库控制台尚未就绪');
    const {key}=await auth.json();
    if(typeof key!=='string'||!key)throw Error('曲库控制台尚未就绪');
    const response=await fetcher(origin+route,{method:body===undefined?'GET':'POST',redirect:'error',signal,
      headers:{origin,'x-console-key':key,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.status===409)return {status:'busy'};
    if(response.status===403)return {status:'disabled'};
    if(response.status===429)return {status:'rate_limited'};
    if(response.status===404||response.status===400||raw&&response.status===422)return {status:'missing'};
    if(!response.ok)throw Error('曲库任务暂不可用');
    return raw?response:response.json();
  }
  return {
    async search(title,artist){
      try{
        const v=await call('/api/qq-song/search',{title,...(artist?{artist}:{})});
        if(v.status)return v;
        return {status:'matches',tracks:Array.isArray(v.tracks)?v.tracks:[]};
      }catch{return {status:'unavailable'};}
    },
    async discover(title,artist){
      try{
        const v=await call('/api/qq-song/search',{title,...(artist?{artist}:{}),online:true});
        if(v.status)return v;
        const tracks=(v.tracks??[]).map(t=>({...t,origin:'online'}));
        if(!tracks.length&&Object.values(v.providers??{}).some(status=>status!=='ok'))return {status:'unavailable'};
        return {status:'matches',tracks};
      }catch{return {status:'unavailable'};}
    },
    async import(id,provider){
      const v=await call('/api/qq-song/import',{id,...(provider?{provider}:{})});
      return v.track?{status:'imported',track:v.track}:v;
    },
    async submit(trackId,id,performance,rendition){
      if(rendition==='play'||performance?.performance==='play')return consolePlaybackOnly();
      const {mode,seconds,start}=performance??{};
      const v=await call('/api/qq-song/submit',{id,trackId,mode,seconds,start});
      return v.job?.id?{status:'queued',id:v.job.id}:v;
    },
    async status(jobId){
      const v=await call('/api/qq-song/status/'+encodeURIComponent(jobId));
      return v.job??v;
    },
    async audio(jobId,performance){
      const response=await call('/api/qq-song/audio/'+encodeURIComponent(jobId),undefined,true);
      if(!response.headers?.get('content-type')?.startsWith(performance?'audio/mpeg':'audio/wav'))return null;
      const parts=[];let size=0;
      for await(const part of response.body){size+=part.length;if(size>6_400_000)return null;parts.push(part);}
      return Buffer.concat(parts);
    }
  };
}
function token(...parts) {
  const b=crypto.createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0,16);
  b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const h=b.toString('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
function canUse(rt,scope) {
  const {config,conn}=rt.bridge.opts;
  return !rt.closed&&!rt.bridge.stopped&&config.enabled&&!config.dryRun&&rt.cfg.voice?.enabled===true&&
    allowedScope(config,scope)&&conn?.connected&&String(conn.selfId)===String(rt.cfg.botQQ);
}

export class SongRequests {
  constructor(rt,adapter,{now=Date.now}={}) {
    this.rt=rt;this.backend=adapter;this.now=now;
    this.choices=new Map();this.sending=new Set();this.deliveries=new WeakMap();this.busy=false;this.submissions=new Set();
    this.rows=[];
    try{
      this.file=safePath(rt.cfg.adminRoot,'qq-song-requests.json');
      if(fs.existsSync(this.file)){
        const state=JSON.parse(fs.readFileSync(this.file,'utf8'));
        if(state?.version!==1||!Array.isArray(state.rows)||!state.rows.every(r=>r&&SCOPE.test(r.scope)&&Number.isFinite(r.at)&&typeof r.id==='string'))
          throw Error('Invalid song request history');
        this.rows=state.rows;
      }
      // A persisted send intent can mean the wire already accepted our message.
      // After a restart never send it twice, even if no receipt made it to disk.
      const recovered=this.rows.map(row=>{
        if(row.status==='sending')return {...row,status:'unconfirmed'};
        if(row.rendition==='play'&&live.has(row.status))return {...row,status:'cancelled',reason:'console_only'};
        if(row.status==='importing')return {...row,status:'not_started',reason:'unavailable'};
        return row;
      });
      if(recovered.some((row,i)=>row!==this.rows[i])){
        atomicJson(this.file,{version:1,rows:recovered});
        this.rows=recovered;
      }
    }catch{
      // Do not overwrite an unreadable ledger or disable ordinary chat.
      this.unavailable=true;
    }
  }
  write(rows){
    if(this.rt.closed)return;
    const recent=rows.filter(r=>live.has(r.status)||r.at>this.now()-24*hour);
    const notStarted=new Set(recent.filter(r=>r.status==='not_started').slice(-20));
    const retained=recent.filter(r=>r.status!=='not_started'||notStarted.has(r));
    atomicJson(this.file,{version:1,rows:retained});
    this.rows=retained;
  }
  change(id,patch){
    this.write(this.rows.map(row=>row.id===id?{...row,...patch}:row));
  }
  rememberLookup(key,qq,source,title,artist,tracks,now,p,until=now+10*minute,performance){
    for(const [k,v] of this.choices)if(v.until<=now)this.choices.delete(k);
    if(this.choices.size>=128)this.choices.delete(this.choices.keys().next().value);
    const options=tracks.slice(0,6).map(t=>({...t,shown:false,choice:token(key,qq,source.id,t.origin??'local',t.provider??'',t.id).slice(0,8)}));
    const batch=crypto.randomUUID();
    p.songOptions=batch;
    this.choices.set(key+'|'+qq,{source:source.id,batch,title,artist,performance,presented:false,until,generation:this.rt.contextGeneration(key),tracks:options});
    return options;
  }
  alternatives(key,qq,source,title,artist,tracks,now,p,until,performance){
    const options=this.rememberLookup(key,qq,source,title,artist,tracks,now,p,until,performance);
    const versions=options.map(({choice,title,artist,origin,license,provider,source,duration,availability})=>({choice,title,artist:artist??'',
      ...(origin==='online'?{source:providerNames[provider]??source??'online',...(license?{license}:{}),
        ...(provider?{provider}:{}),...(Number.isFinite(duration)?{duration}:{}),...(availability?{availability}:{})}:{} )}));
    return {status:'clarify',versions,action:'song',notice:'请按实际歌名、歌手、来源与可用性告知翻唱参考版本。等本人选定后再传 choice。'};
  }
  noteOptionsSent(scope,p,text){
    const key=scope+'|'+p?.source?.qq,prior=this.choices.get(key);
    if(!prior||p?.proactive||p?.internalVideo)return;
    if(p.songOptions!==prior.batch){
      if(p.source?.id&&p.source.id!==prior.source)this.choices.delete(key);
      return;
    }
    if(!text)return;
    if(!prior.tracks.length){prior.presented=true;return;}
    prior.display=fold((prior.display??'')+text).slice(-1200);
    for(const option of prior.tracks){
      const artist=option.artist&&fold(option.artist), title=fold(option.title);
      const titleKnown=prior.display.includes(title)||title===fold(prior.title);
      const sameVersion=prior.tracks.filter(t=>fold(t.title)===title&&fold(t.artist??'')===(artist??''));
      const distinctSource=sameVersion.length<=1||option.provider&&prior.display.includes(fold(providerNames[option.provider]??''));
      if(prior.display.includes(option.choice)||distinctSource&&titleKnown&&(artist?prior.display.includes(artist):prior.display.includes(title)))
        option.shown=true;
    }
    prior.presented=prior.tracks.some(t=>t.shown);
  }
  async tool(key,p,args,{signal}={}){
    if(this.unavailable)return {status:'unavailable'};
    if(!p||p.proactive||p.internalVideo||!SCOPE.test(key)||this.rt.active.get(key)!==p||!canUse(this.rt,key))
      return {status:'not_permitted'};
    const qq=p.source?.qq;
    if(!/^[1-9]\d{4,14}$/.test(qq)||key.startsWith('private:')&&key!=='private:'+qq)return {status:'not_permitted'};
    const choiceKey=key+'|'+qq;
    // A stale tool call may still come from conversation history. It must
    // neither start audio nor turn into a cover on a same-turn retry.
    if(args?.action==='play_music'){
      this.choices.delete(choiceKey);
      p.originalPlaybackRequested=true;
      return consolePlaybackOnly();
    }
    if(args?.action==='song_status'){
      if(!musicRequestArguments(args))return {status:'invalid',lookup:'not_attempted',notice:'查询任务状态只需要 action。'};
      const last=this.rows.findLast(r=>r.scope===key&&r.qq===qq);
      return last?publicRow(last):{status:'no_request'};
    }
    args=musicRequestArguments(args);
    if(!args)return invalidSong();
    if(p.originalPlaybackRequested)return consolePlaybackOnly();
    if(args.title===undefined||args.title==='')return missingSongTitle();
    if(!cleanName(args.title)||(args.artist!==undefined&&!cleanName(args.artist))||
      (args.choice!==undefined&&(typeof args.choice!=='string'||!/^[a-f0-9]{8}$/.test(args.choice))))return invalidSong();
    const source=(p.sources??[p.source]).find(s=>s?.id===args.evidence&&s.qq===qq&&s.direction==='in');
    if(!source||!/^[-]?\d{1,20}$/.test(source.messageId)||typeof args.quote!=='string'||
      !args.quote.trim()||args.quote.length>200||!directText(source).includes(args.quote))
      return {status:'no_direct_request',lookup:'not_attempted',notice:'未核对到本人本轮的原话，尚未查曲或排队。'};
    const id=token(key,qq,source.id),existing=this.rows.find(r=>r.id===id||r.id===p.songRequest);
    if(existing)return publicRow(existing);
    const remembered=this.choices.get(choiceKey), now=this.now();
    const prior=remembered?.presented&&remembered.source!==source.id&&remembered.until>now&&
      remembered.generation===this.rt.contextGeneration(key)&&remembered.batch!==p.songOptions?remembered:null;
    const explicit=fold(args.quote).includes(fold(args.title));
    // An artist guessed by the model cannot constrain the search. A retry of
    // a confirmed, source-bound lookup may inherit the user's earlier artist.
    const sameLookup=prior&&fold(prior.title)===fold(args.title);
    if(p.musicIntentQuestion)return {status:'intent_needs_clarification'};
    const inherited=sameLookup&&(!explicit||args.choice||prior.confirmingCover)?prior.performance:null;
    const performance=requestedPerformance(args,inherited);
    if(performance?.status)return performance;
    // Quoting a few words must not strip the speaker's surrounding negation,
    // a question about another recording, or a conflicting requested length.
    const fullText=directText(source);
    if(fullText!==args.quote){
      const complete=requestedPerformance({...args,quote:fullText},inherited);
      if(complete?.status||complete?.mode!==performance?.mode||complete?.seconds!==performance?.seconds||complete?.start!==performance?.start)return invalidLength();
    }
    // An explicitly longer rendition of “刚才那首” may refer to the last
    // delivered song, only with fresh intent from its original requester.
    const previous=this.rows.findLast(r=>r.scope===key&&r.qq===qq);
    const repeat=!explicit&&performance&&previous?.status==='sent'&&previous.rendition!=='play'&&previous.generation===this.rt.contextGeneration(key)&&
      (previous.sentAt??previous.at)>now-10*minute&&matchesSongTitle(args.title,previous)&&/这首|那首|刚才.{0,6}歌/u.test(args.quote)?previous:null;
    const statedArtist=args.artist&&fold(directText(source)).includes(fold(args.artist))?args.artist:undefined;
    const artist=statedArtist??(!explicit&&sameLookup?prior.artist:repeat?.artist||undefined);
    if(args.action==='song_clarify'){
      if((!explicit&&!sameLookup)||args.choice)return missingSongTitle();
      this.rememberLookup(key,qq,source,args.title,artist,[],now,p,undefined,performance);
      this.choices.get(choiceKey).confirmingCover=true;
      p.musicIntentQuestion=true;
      return {status:'intent_needs_clarification',lookup:'not_attempted',notice:'请问对方是否想听你翻唱，等本人明确回答。若想听歌手的录音，可到控制台「声音实验室 → 音乐工作台」播放。'};
    }
    const choiceArtist=args.choice?statedArtist:artist;
    const available=prior?.tracks.filter(t=>t.shown&&(matchesSongTitle(args.title,t)||args.choice&&sameLookup)&&
      (!choiceArtist||fold(t.artist??'')===fold(choiceArtist))&&(args.choice?t.choice===args.choice:t.origin!=='online'))??[];
    const selection=available.length===1&&(args.choice||statedArtist)?available[0]:null;
    if(args.choice&&!selection)return {status:'expired_choice'};
    if(remoteBlocked(selection)){
      p.songOptions=prior.batch;
      return {status:selection.availability==='preview'?'preview_only':'unavailable',
        notice:'这个版本没有可用的完整录音，请另选候选。'};
    }
    if(!explicit&&!selection&&!sameLookup&&!repeat)return missingSongTitle();
    if(!explicit&&!selection&&prior?.tracks.length)
      return this.alternatives(key,qq,source,prior.title,artist,prior.tracks,now,p,prior.until,performance);
    const valid=()=>!signal?.aborted&&this.rt.active.get(key)===p&&canUse(this.rt,key);
    let track=selection;
    if(!track){
      const until=prior&&!explicit?prior.until:now+10*minute;
      const lookupFailure=(status,notice)=>{
        this.rememberLookup(key,qq,source,args.title,artist,[],now,p,until,performance);
        return {status,notice};
      };
      const found=await this.backend.search(args.title);
      if(!valid())return {status:'cancelled'};
      if(found.status!=='matches')return lookupFailure(found.status,'本地曲库查询未成功，尚未排队。');
      let candidates=found.tracks.filter(t=>cleanName(t.title)&&(!t.artist||cleanName(t.artist)));
      if(repeat&&!candidates.some(t=>t.id===repeat.trackId))return lookupFailure('not_found','上次选用的本地录音已变化，请重新确认版本。');
      if(repeat&&!statedArtist)candidates=candidates.filter(t=>t.id===repeat.trackId);
      if(!candidates.length&&this.backend.discover){
        const remote=await this.backend.discover(args.title,artist);
        if(!valid())return {status:'cancelled'};
        if(remote.status==='matches')candidates=remote.tracks.filter(t=>cleanName(t.title)&&(!t.artist||cleanName(t.artist)));
        else if(remote.status!=='disabled')return lookupFailure(remote.status,'本地没有匹配，联网音源查询未成功，尚未排队。');
      }
      if(!candidates.length)return lookupFailure('not_found','没有找到匹配录音，未开始生成。');
      const exact=candidates.filter(t=>t.origin!=='online'&&matchesSongTitle(args.title,t)&&(!artist||fold(t.artist??'')===fold(artist)));
      if(exact.length!==1)return this.alternatives(key,qq,source,args.title,artist,candidates,now,p,until,performance);
      track=exact[0];
    }
    if(this.rows.some(r=>live.has(r.status)))return {status:'busy'};
    if(this.rows.filter(r=>r.at>now-hour&&r.status!=='not_started').length>=6||
      this.rows.filter(r=>r.scope===key&&r.at>now-hour&&r.status!=='not_started').length>=2)return {status:'rate_limited'};
    const row={id,scope:key,qq,botQQ:String(this.rt.cfg.botQQ),messageId:source.messageId,source:source.id,trackId:track.id,title:track.title,artist:track.artist??'',
      generation:this.rt.contextGeneration(key),at:now,status:'submitting',...(performance?{performance}:{}),...(track.origin==='online'?{onlineId:track.id,...(track.provider?{onlineProvider:track.provider}:{})}:{})};
    this.write([...this.rows,row]);
    p.songRequest=id;
    if(p.voice)p.voice={...p.voice,use:false,forced:false};
    this.choices.delete(choiceKey);
    await this.submit(row);
    return publicRow(this.rows.find(r=>r.id===id));
  }
  async submit(row){
    if(row.rendition==='play'||this.submissions.has(row.id))return;
    this.submissions.add(row.id);
    try{
      if(row.onlineId){
        // A network import performs I/O and must not be retried implicitly if
        // its response is lost. The user can ask again or find the cached file.
        this.change(row.id,{status:'importing'});
        let imported;
        try{imported=await this.backend.import(row.onlineId,row.onlineProvider);}
        catch{imported={status:'unavailable'};}
        if(imported.status!=='imported'||!imported.track?.id){
          this.change(row.id,{status:'not_started',reason:imported.status});return;
        }
        if(!canUse(this.rt,row.scope)||this.rt.contextGeneration(row.scope)!==row.generation){
          this.change(row.id,{status:'cancelled'});return;
        }
        this.change(row.id,{status:'submitting',onlineId:null,trackId:imported.track.id});
        row=this.rows.find(r=>r.id===row.id);
      }
      const result=await this.backend.submit(row.trackId,row.id,row.performance);
      if(this.rows.find(r=>r.id===row.id)?.status!=='submitting')return;
      if(result.status==='queued')this.change(row.id,{status:'queued',jobId:result.id});
      else if(result.status!=='unavailable')this.change(row.id,{status:'not_started',reason:result.status});
    }catch{/* A lost acknowledgment can be recovered using the same request id. */}
    finally{this.submissions.delete(row.id);}
  }
  async tick(){
    if(this.unavailable||this.busy||this.rt.closed||this.rt.bridge.stopped)return;
    this.busy=true;
    try{
      for(const row of this.rows.filter(r=>live.has(r.status))){
        if(row.status==='sending'){
          if(!this.sending.has(row.scope))this.change(row.id,{status:'unconfirmed'});
          continue;
        }
        if(row.rendition==='play'){this.change(row.id,{status:'cancelled',reason:'console_only'});continue;}
        if(row.status==='importing'){
          if(!this.submissions.has(row.id))this.change(row.id,{status:'not_started',reason:'unavailable'});
          continue;
        }
        if(this.now()-row.at>(row.performance?12*hour:45*minute)||row.botQQ!==String(this.rt.cfg.botQQ)||this.rt.contextGeneration(row.scope)!==row.generation||
          !allowedScope(this.rt.bridge.opts.config,row.scope)||this.rt.cfg.voice?.enabled!==true){this.change(row.id,{status:'cancelled'});continue;}
        if(!canUse(this.rt,row.scope))continue;
        if(row.status==='submitting'){await this.submit(row);continue;}
        if(row.status==='notify_failure'){await this.deliver(row,null);continue;}
        const state=await this.backend.status(row.jobId);
        if(state.status==='disabled'){this.change(row.id,{status:'cancelled'});continue;}
        if(state.performance==='play'){this.change(row.id,{status:'cancelled',reason:'console_only'});continue;}
        if(state.status==='failed'||state.status==='missing'){
          const reason=state.status==='failed'&&state.errorCode==='SONG_FULL_TOO_LONG'?'full_too_long':state.status;
          this.change(row.id,{status:'notify_failure',reason});continue;
        }
        if(state.status==='done')await this.send(row);
      }
    }finally{this.busy=false;}
  }
  idle(row){
    const rt=this.rt,key=row.scope;
    return row.rendition!=='play'&&canUse(rt,key)&&row.botQQ===String(rt.cfg.botQQ)&&rt.contextGeneration(key)===row.generation&&!rt.active.has(key)&&
      !rt.jobs.get(key)?.length&&![...(rt.pendingInbound?.values()??[])].some(p=>p.key===key)&&!rt.waitingTurns?.has(key)&&
      !rt.replyTimers?.has(key)&&(!rt.voice.lastAt.has(key)||this.now()-rt.voice.lastAt.get(key)>=minute);
  }
  async send(row){
    if(!this.idle(row))return;
    const audio=await this.backend.audio(row.jobId,row.performance);
    if(!this.idle(row))return;
    let valid=false;
    if(row.performance)valid=isSongFile(audio,row.performance);
    else if(audio&&audio.length<=6_400_000){
      try{const seconds=wavDuration(audio);valid=seconds>=1&&seconds<=32;}catch{/* Reject malformed WAV. */}
    }
    if(!valid){this.change(row.id,{status:'notify_failure',reason:'failed'});return;}
    await this.deliver(row,audio);
  }
  async deliver(row,audio){
    if(!this.idle(row))return;
    const [kind,id]=row.scope.split(':'),chat=await this.rt.bridge.ensureChat({kind,id,key:row.scope});
    // ensureChat can take time after a host restart. Recheck the console's
    // authoritative QQ switch and result ownership before committing to send.
    const state=await this.backend.status(row.jobId);
    if(state.status==='disabled'){this.change(row.id,{status:'cancelled'});return;}
    if(state.performance==='play'){this.change(row.id,{status:'cancelled',reason:'console_only'});return;}
    if(audio&&state.status!=='done')return;
    if(!this.idle(row)||this.rt.bridge.chats.get(row.scope)!==chat)return;
    // Only this confirmed send can settle this song. It can never settle a
    // different concurrent chat turn, even if a new message arrives on the wire.
    const delivery=Object.create(chat);
    delivery.socialVoiceText=audio?'点歌《'+row.title+'》':'';
    this.deliveries.set(delivery,row);this.sending.add(row.scope);
    try{
      this.change(row.id,{status:'sending'});
      let confirmed=false;
      try{
        let segments;
        if(audio){
          const file='base64://'+audio.toString('base64');
          // The named OneBot file and record both use the normal send_msg
          // receipt; the model never chooses a file path or destination.
          segments=row.performance?[{type:'file',data:{file,name:'点歌 - '+row.title+'.mp3'}}]:[{type:'record',data:{file}}];
        }else{
          const text=row.reason==='full_too_long'?'《'+row.title+'》这版超过 6 分钟的整首上限了。你想听哪一段？':'《'+row.title+'》这次没能唱出来。';
          segments=[{type:'reply',data:{id:row.messageId}},{type:'text',data:{text}}];
        }
        confirmed=await this.rt.bridge.sendSegments(delivery,segments)===true&&
          Boolean(delivery.socialLastSentMessageId);
      }finally{
        this.change(row.id,{status:confirmed?(audio?'sent':'failed'):'unconfirmed',...(confirmed?{sentId:String(delivery.socialLastSentMessageId),sentAt:this.now()}:{})});
      }
      if(confirmed){
        chat.recentReplyIds=[...new Set([...(chat.recentReplyIds??[]),String(delivery.socialLastSentMessageId)])].slice(-30);
        if(audio){
          this.rt.voice.lastAt.set(row.scope,this.now());
          if(!row.performance)this.rt.continuity?.noteDelivery(row.scope,{id:row.id,qq:row.qq,origin:'reply',channels:['voice']});
        }
      }
    }finally{this.deliveries.delete(delivery);this.sending.delete(row.scope);}
  }
}
