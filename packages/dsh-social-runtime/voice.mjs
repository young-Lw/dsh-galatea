import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const maxAudioBytes = 6 * 1024 * 1024;
const maxReferenceBytes = 8 * 1024 * 1024;
export function voiceFailureCode(error){
  if(typeof error?.voiceCode==='string')return error.voiceCode;
  if(error?.cause?.code==='ECONNREFUSED')return'TTS_UNAVAILABLE';
  if(error?.name==='TimeoutError'||/TIMEOUT/.test(error?.cause?.code??''))return'TTS_TIMEOUT';
  if(error?.name==='AbortError')return'CANCELLED';
  if(/尚未配置|参考音频/.test(error?.message??''))return'TTS_NOT_READY';
  if(/只接受|仅允许/.test(error?.message??''))return'VOICE_INPUT_REJECTED';
  if(/WAV|超过30秒|文件过大/.test(error?.message??''))return'AUDIO_INVALID';
  return'VOICE_ERROR';
}
const failure=(code,message)=>Object.assign(new Error(message),{voiceCode:code});

// A saved P reply otherwise bypasses the engine entirely, even when a maintainer
// replaces the reference WAV in place. Relative references belong to the engine's cwd.
async function localReferenceDigest(file) {
  if (typeof file!=='string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return null;
  try {
    const stat=await fs.stat(file);
    if (!stat.isFile() || stat.size<=0 || stat.size>maxReferenceBytes) return null;
    const hash=crypto.createHash('sha256');
    let bytes=0;
    // One extra byte detects a growing file while bounding the read.
    for await (const chunk of createReadStream(file,{start:0,end:stat.size})) {
      hash.update(chunk);
      bytes+=chunk.length;
    }
    return bytes===stat.size ? hash.digest('hex') : null;
  } catch {
    return null;
  }
}

function wavInfo(buffer){
  if(buffer.length<44||buffer.toString('ascii',0,4)!=='RIFF'||buffer.toString('ascii',8,12)!=='WAVE')throw new Error('TTS没有返回WAV音频');
  let rate=0,sampleRate=0,channels=0,data=0,offset=0,pcm16=false;
  for(let off=12;off+8<=buffer.length;){const id=buffer.toString('ascii',off,off+4),size=buffer.readUInt32LE(off+4);
    if(id==='fmt '&&size>=16&&off+24<=buffer.length){
      rate=buffer.readUInt32LE(off+16);
      sampleRate=buffer.readUInt32LE(off+12);
      channels=buffer.readUInt16LE(off+10);
      pcm16=buffer.readUInt16LE(off+8)===1&&buffer.readUInt16LE(off+22)===16;
    }
    if(id==='data'){if(off+8+size>buffer.length)throw new Error('WAV音频不完整');data=size;offset=off+8;}
    off+=8+size+(size%2);
  }
  if(!rate||!data)throw new Error('WAV数据无效');return {seconds:data/rate,rate,sampleRate,channels,offset,data,pcm16};
}
export function wavDuration(buffer){return wavInfo(buffer).seconds;}
function usableShortSpeech(text,audio,info){
  const syllables=text.match(/\p{Script=Han}/gu)?.length??0;
  // Apply a generous duration envelope only to short, plain Chinese dialogue.
  if(syllables>0&&syllables<=32&&!/[\p{Script=Latin}\p{N}]/u.test(text)&&info.seconds>Math.max(3,1.75+.43*syllables))return false;
  if(!info.pcm16)return true;
  const frame=Math.max(1,Math.round(info.rate*.02/2));
  let active=0,energy=0,count=0;
  for(let off=info.offset;off+2<=info.offset+info.data;off+=2){
    energy+=audio.readInt16LE(off)**2;
    if(++count!==frame)continue;
    if(energy/frame>65**2&&++active>=6)return true;
    count=0;energy=0;
  }
  return false;
}

function localRubberBand(executable){
  return typeof executable==='string'&&path.isAbsolute(executable)&&
    !/^[\\/]{2}/.test(executable)&&/^rubberband-r3(?:\.exe)?$/i.test(path.basename(executable));
}

function playbackSettings(value){
  if(!value||!localRubberBand(value.rubberBandPath))return null;
  const {rubberBandPath,pitchSemitones,highShelfHz,highShelfDb,highShelfSlope}=value;
  const bounds=[[pitchSemitones,-6,4],[highShelfHz,1200,6000],[highShelfDb,0,8],[highShelfSlope,.5,1]];
  if(bounds.some(([number,minimum,maximum])=>!Number.isFinite(number)||number<minimum||number>maximum))return null;
  return {rubberBandPath,pitchSemitones,highShelfHz,highShelfDb,highShelfSlope};
}

function monoPcm(audio){
  if(audio.length>maxAudioBytes)throw new Error('语音文件过大');
  const info=wavInfo(audio);
  if(!info.pcm16||info.channels!==1||info.sampleRate<16000||info.sampleRate>96000||
    info.rate!==2*info.sampleRate||info.data%2||info.seconds>30)throw new Error('音色处理需要单声道PCM16');
  return info;
}

function pcmRms(audio,info){
  let energy=0;
  for(let offset=info.offset;offset<info.offset+info.data;offset+=2)energy+=audio.readInt16LE(offset)**2;
  return Math.sqrt(energy/(info.data/2));
}

function brightenPcm(audio,info,settings,targetRms){
  // RBJ Audio EQ Cookbook, highShelf. The supported slope is monotone.
  const {highShelfHz,highShelfDb,highShelfSlope}=settings;
  const amplitude=10**(highShelfDb/40),angle=2*Math.PI*highShelfHz/info.sampleRate;
  const cosine=Math.cos(angle),sum=amplitude+1,difference=amplitude-1;
  const edge=Math.sin(angle)*Math.sqrt(amplitude*((amplitude+1/amplitude)*(1/highShelfSlope-1)+2));
  const denominator=sum-difference*cosine+edge;
  const b0=amplitude*(sum+difference*cosine+edge)/denominator;
  const b1=-2*amplitude*(difference+sum*cosine)/denominator;
  const b2=amplitude*(sum+difference*cosine-edge)/denominator;
  const a1=2*(difference-sum*cosine)/denominator;
  const a2=(sum-difference*cosine-edge)/denominator;
  const values=new Float64Array(info.data/2);
  let x1=0,x2=0,y1=0,y2=0,peak=0,energy=0;
  for(let i=0;i<values.length;i++){
    const x=audio.readInt16LE(info.offset+2*i);
    const y=b0*x+b1*x1+b2*x2-a1*y1-a2*y2;
    values[i]=y;peak=Math.max(peak,Math.abs(y));energy+=y*y;
    x2=x1;x1=x;y2=y1;y1=y;
  }
  if(!Number.isFinite(energy)||!energy||!targetRms)throw new Error('音色处理结果无效');
  const level=Math.min(targetRms/Math.sqrt(energy/values.length),.95*32767/peak);
  for(let i=0;i<values.length;i++)audio.writeInt16LE(Math.round(values[i]*level),info.offset+2*i);
  return audio;
}

async function processVoicePlayback(audio,settings,{signal}){
  const original=monoPcm(audio);
  const executable=await fs.realpath(settings.rubberBandPath);
  if(!localRubberBand(executable)||(await fs.stat(executable)).isFile()===false)throw new Error('音色处理器不可用');
  signal.throwIfAborted();
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-voice-'));
  const input=path.join(directory,'input.wav'),output=path.join(directory,'output.wav');
  try{
    await fs.writeFile(input,audio,{flag:'wx',signal});
    await exec(executable,['--fine','--formant','--pitch',String(settings.pitchSemitones),'--time','1','--quiet',input,output],
      {windowsHide:true,timeout:5000,maxBuffer:65536,signal});
    const stat=await fs.lstat(output);
    if(!stat.isFile()||stat.size>maxAudioBytes)throw new Error('音色处理结果无效');
    const shifted=await fs.readFile(output,{signal});
    const info=monoPcm(shifted);
    if(info.sampleRate!==original.sampleRate||info.data!==original.data)throw new Error('音色处理后的时长无效');
    return brightenPcm(shifted,info,settings,pcmRms(audio,original));
  }finally{
    await Promise.allSettled([fs.unlink(input),fs.unlink(output)]);
    await fs.rmdir(directory).catch(()=>{});
  }
}
export class VoiceAdapter{
  constructor(config={}, {fetcher=fetch,now=Date.now,postprocess=processVoicePlayback}={}){this.config=config;this.fetcher=fetcher;this.now=now;this.postprocess=postprocess;this.cache=new Map();this.lastAt=new Map();this.busy=false;this.tail=Promise.resolve();this.queued=0;}
  async synthesize(text,options={}){
    if(this.queued>=3)throw new Error('语音队列繁忙');this.queued++;
    const job=this.tail.then(()=>this.render(text,options));this.tail=job.catch(()=>{});
    try{return await job;}finally{this.queued--;}
  }
  async render(text,{signal,style='warm',speed=1,pause,timing,language='zh',registeredReference,ignoreProfiles=false}={}){
    signal?.throwIfAborted();
    const cfg=this.config;
    if(!cfg.enabled)throw new Error('语音引擎尚未配置，不能宣称已发送语音');
    if(typeof text!=='string'||!text.trim()||text.length>160||/https?:\/\/|\[.*\]|```/.test(text))throw new Error('语音只接受1–160字纯台词');
    const url=new URL(cfg.endpoint??'http://127.0.0.1:9880/tts');
    if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.pathname!=='/tts'||url.username||url.password||url.search)throw new Error('TTS仅允许维护者配置的本机/tts接口');
    const profile=!ignoreProfiles&&['neutral','happy','shy','soft','teasing','warm'].includes(style)?cfg.profiles?.[style]:null;
    if(!['zh','ja','en'].includes(language))throw new Error('语音只接受中文、日语或英语');
    const reference=registeredReference
      ? {referenceAudio:registeredReference.path,referenceText:registeredReference.text}
      : profile??cfg;
    const promptLanguage=registeredReference?.language??'zh';
    const fallback=registeredReference?reference:cfg;
    if(!reference.referenceAudio||!reference.referenceText)throw new Error('请先配置已核对的参考音频及其转写文本');
    // Voice references can carry different pacing without changing every style.
    // Only the allowlisted, bounded synthesis fields below reach the engine.
    const p={...cfg.parameters,...profile?.parameters},params={parallel_infer:false,use_cuda_graph:false,use_flash_attention:false};
    for(const[name,min,max]of [['top_k',1,40],['top_p',.4,1],['temperature',.4,1],['fragment_interval',.1,.4],['repetition_penalty',1.1,1.5]])if(Number.isFinite(p[name]))params[name]=Math.max(min,Math.min(max,p[name]));
    if(['cut0','cut5'].includes(p.text_split_method))params.text_split_method=p.text_split_method;
    if([4,8,16,32].includes(p.sample_steps))params.sample_steps=p.sample_steps;
    if(Number.isFinite(p.cfg_rate))params.cfg_rate=Math.max(0,Math.min(2,p.cfg_rate));
    if(Number.isInteger(p.seed)&&p.seed>=0&&p.seed<=2147483647)params.seed=p.seed;
    // Keep the administrator's global speed control effective with per-voice tuning.
    const configuredSpeed=(Number(cfg.parameters?.speed_factor)||1)*(Number(profile?.parameters?.speed_factor)||1);
    params.speed_factor=(style==='shy'?.97:style==='soft'?.98:style==='happy'?1.03:1)*Math.max(.8,Math.min(1.2,configuredSpeed));
    params.speed_factor*=Number.isFinite(speed)?Math.max(.92,Math.min(1.08,speed)):1;
    if(Number.isFinite(pause))params.fragment_interval=Math.max(.15,Math.min(.35,pause));
    const guard=cfg.shortSpeechGuard===true&&language==='zh';
    const playback=playbackSettings(profile?.playback);
    const pFiles=style==='warm' && cfg.engineModel==='v5turbo'
      ? [...new Set([reference.referenceAudio,guard&&fallback.referenceAudio].filter(Boolean))] : [];
    const fingerprints=()=>Promise.all(pFiles.map(localReferenceDigest));
    const before=pFiles.length ? await fingerprints() : [];
    signal?.throwIfAborted();
    const key=before.includes(null) ? null : crypto.createHash('sha256').update(JSON.stringify([cfg.engineModel,style,reference.referenceAudio,reference.referenceText,text,params,guard,guard&&fallback.referenceAudio,guard&&fallback.referenceText,playback,before,language,promptLanguage])).digest('hex');
    if(key && this.cache.has(key))return this.cache.get(key);
    if(this.busy)throw new Error('正在合成另一条语音，请稍后');
    this.busy=true;
    const synthesisStarted=performance.now();
    const deadline=AbortSignal.timeout(60000);
    try{
      const boundedSignal=AbortSignal.any([deadline,...(signal?[signal]:[])]);
      for(let attempt=0;attempt<(guard?2:1);attempt++){
        boundedSignal.throwIfAborted();
        const ref=attempt&&fallback.referenceAudio&&fallback.referenceText?fallback:reference;
        const request={text,text_lang:language,ref_audio_path:ref.referenceAudio,prompt_text:ref.referenceText,prompt_lang:promptLanguage,media_type:'wav',streaming_mode:false,text_split_method:'cut5',batch_size:1,...params};
        if(attempt)request.seed=((params.seed??816)+1)%2147483648;
        const response=await this.fetcher(url,{method:'POST',redirect:'error',signal:boundedSignal,headers:{'content-type':'application/json'},body:JSON.stringify(request)});
        if(!response.ok){await response.body?.cancel();throw failure('TTS_HTTP_'+response.status,'本地TTS合成失败');}
        const chunks=[];let bytes=0;
        for await(const chunk of response.body){bytes+=chunk.length;if(bytes>maxAudioBytes)throw new Error('语音文件过大');chunks.push(Buffer.from(chunk));}
        const audio=Buffer.concat(chunks),info=wavInfo(audio),seconds=info.seconds;
        if(guard&&(seconds>30||!usableShortSpeech(text,audio,info)))continue;
        if(seconds>30)throw new Error('语音超过30秒上限');
        let result={audio,seconds,style};
        if(!attempt&&playback){
          const playbackStarted=performance.now();
          try{
            const processed=await this.postprocess(audio,playback,{signal:boundedSignal});
            boundedSignal.throwIfAborted();
            const finalInfo=monoPcm(processed);
            if(finalInfo.seconds!==seconds||guard&&!usableShortSpeech(text,processed,finalInfo))throw new Error('音色处理结果无效');
            result={audio:processed,seconds,style,playbackApplied:true};
          }catch{
            boundedSignal.throwIfAborted();
            return {...result,playbackApplied:false};
          }finally{if(timing)timing.postprocessMs=performance.now()-playbackStarted;}
        }
        if(key && (!pFiles.length || (await fingerprints()).every((value,index)=>value===before[index]))){
          this.cache.set(key,result);
          if(this.cache.size>8)this.cache.delete(this.cache.keys().next().value);
        }
        return result;
      }
      throw failure('AUDIO_INVALID','本机合成连续返回异常长音或近乎无声的音频');
    }catch(error){if(deadline.aborted&&!signal?.aborted)throw failure('TTS_TIMEOUT','本地语音合成超时');throw error;}finally{
      if(timing)timing.synthesisMs=performance.now()-synthesisStarted-(timing.postprocessMs??0);
      this.busy=false;
    }
  }
  async say(chat,text,send,{signal,force=false,style='warm',speed=1,pause,timing,language='zh'}={}){
    signal?.throwIfAborted();
    const now=this.now(),key=chat.ref.key;if(this.lastAt.has(key)&&now-this.lastAt.get(key)<(force?0:60000))throw new Error('本会话语音冷却中');
    const{audio,seconds,style:renderedStyle=style}=await this.synthesize(text,{signal,style,speed,pause,timing,language});
    signal?.throwIfAborted();
    chat.socialVoiceText=text;
    let ok;try{ok=await send(chat,[{type:'record',data:{file:'base64://'+audio.toString('base64')}}]);}catch{throw failure('QQ_SEND_ERROR','QQ语音发送失败');}
    if(!ok)throw failure('QQ_SEND_REJECTED','语音尚未确认送达');this.lastAt.set(key,now);return{sent:true,seconds:Math.round(seconds),style:renderedStyle};
  }
}
