import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createDecipheriv} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {VideoAudioWorker} from './video-audio.mjs';

const base='https://novac2c.cdn.weixin.qq.com/c2c/download';
const maxBytes=1024*1024;
const invalid=()=>{throw Error('WEIXIN_AUDIO');};
export function speechText(value){
  if(typeof value!=='string')return '';
  const text=value.replace(/[\u0000-\u001f]/gu,' ').trim();
  return text.length<=1800&&/[\p{L}\p{N}]/u.test(text)?text:'';
}
// Persist only the bounded media reference in the same private queue as the
// reply token. Never forward a CDN reference or an ASR diagnostic to a model.
export function voiceMedia(voice){
  const m=voice?.media;
  const token=m?.encrypt_query_param;
  if(!m||typeof m.aes_key!=='string'||m.aes_key.length>64||
    (voice.playtime!=null&&(!Number.isFinite(voice.playtime)||voice.playtime<0||voice.playtime>90000)))return null;
  const url=typeof m.full_url==='string'&&m.full_url?m.full_url:
    typeof token==='string'&&token&&token.length<=4096?base+'?encrypted_query_param='+encodeURIComponent(token):'';
  if(!url||url.length>8192||!url.startsWith(base+'?'))return null;
  return JSON.stringify({url,key:m.aes_key});
}
async function download({url,key},signal,fetcher){
  const u=new URL(url);
  if(u.origin+u.pathname!==base||u.username||u.password||u.hash||!u.search||url.length>8192)invalid();
  const raw=Buffer.from(key,'base64');
  const aes=raw.length===16?raw:/^[a-f0-9]{32}$/i.test(raw.toString())?Buffer.from(raw.toString(),'hex'):invalid();
  const resp=await fetcher(u,{signal,redirect:'error',credentials:'omit'});
  if(!resp.ok||!resp.body||Number(resp.headers.get('content-length'))>maxBytes){
    await resp.body?.cancel();invalid();
  }
  const chunks=[];let size=0;
  for await(const chunk of resp.body){
    size+=chunk.byteLength;
    if(size>maxBytes)invalid();
    chunks.push(chunk);
  }
  const decipher=createDecipheriv('aes-128-ecb',aes,null);
  const buf=Buffer.concat([decipher.update(Buffer.concat(chunks)),decipher.final()]);
  // Some clients mark SILK with a different encode_type. Validate the actual framing.
  let pos=buf[0]===2?1:0;
  if(buf.toString('latin1',pos,pos+9)!=='#!SILK_V3')invalid();
  pos+=9;
  let frames=0;
  while(pos<buf.length){
    const n=buf.readInt16LE(pos);pos+=2;
    if(n===-1&&pos===buf.length)break;
    if(n<=0||n>1250||pos+n>buf.length||++frames>4500)invalid();
    pos+=n;
  }
  if(!frames)invalid();
  return buf;
}
async function decode(buf,signal){
  signal.throwIfAborted();
  const worker=new Worker(new URL('./weixin-silk.mjs',import.meta.url),{workerData:buf,execArgv:[]});
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10000)]);
  let abort;
  try{
    return await new Promise((resolve,reject)=>{
      abort=()=>reject(Error('WEIXIN_CODEC_TIMEOUT'));
      worker.once('message',pcm=>resolve(Buffer.from(pcm)));
      worker.once('error',reject);
      worker.once('exit',abort);
      deadline.addEventListener('abort',abort,{once:true});
    });
  }finally{
    deadline.removeEventListener('abort',abort);
    await worker.terminate();
  }
}
function wav(pcm){
  if(!pcm.length||pcm.length%2||pcm.length>90*32000)invalid();
  const h=Buffer.alloc(44);
  h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);
  h.writeUInt32LE(16000,24);h.writeUInt32LE(32000,28);h.writeUInt16LE(2,32);
  h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);
  return Buffer.concat([h,pcm]);
}
export function weixinSpeech(config,{fetcher=fetch}={}){
  // One lazy local worker per binding. No QQ calls, video jobs, or shared cancellation.
  const root=fs.realpathSync(os.tmpdir());
  const asr=new VideoAudioWorker(root,config);
  return {
    close:()=>asr.close(),
    async recognize(media,signal){
      if(!config?.asrLanguageModel||![config.python,config.asrLanguageModel,config.asrModelRoot].every(p=>p&&fs.existsSync(p)))invalid();
      const bytes=await download(media,AbortSignal.any([signal,AbortSignal.timeout(15000)]),fetcher);
      const audio=wav(await decode(bytes,signal));
      signal.throwIfAborted();
      const dir=fs.mkdtempSync(path.join(root,'galatea-wx-asr-'));
      const source=path.join(dir,'asr-input.wav'),out=path.join(dir,'asr-result.json');
      try{
        fs.writeFileSync(source,audio,{flag:'wx',mode:0o600});
        const result=await asr.transcribe(source,out,0,signal);
        return speechText(result.segments.map(s=>s.text).join(' '));
      }finally{
        for(const file of [source,out])fs.rmSync(file,{force:true,maxRetries:3});
        fs.rmdirSync(dir);
      }
    }
  };
}
