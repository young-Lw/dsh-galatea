import fs from'node:fs';import path from'node:path';import{spawn}from'node:child_process';import crypto from'node:crypto';import{safePath,atomicJson,inside}from'./store.mjs';import{BilibiliSource}from'./video-source.mjs';
import{fileURLToPath}from'node:url';
import{VideoAudioWorker}from'./video-audio.mjs';
export const videoError=code=>Object.assign(new Error(code),{code});
export function mediaInput(file){const fd=fs.openSync(file,'r'),head=Buffer.alloc(12);try{fs.readSync(fd,head,0,12,0);}finally{fs.closeSync(fd);}const box=head.subarray(4,8).toString(),flv=head.subarray(0,3).toString()==='FLV';if(!flv&&!['ftyp','styp'].includes(box))throw videoError('VIDEO_CONTAINER_FORBIDDEN');return['-protocol_whitelist','file,pipe','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,flv','-f',flv?'flv':'mov',...(!flv?['-enable_drefs','0','-use_absolute_path','0']:[]),'-i',file];}
export function clipRange(duration,start=0,end=Math.min(duration,1200),max=1200){if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>duration+.1||end-start>max)throw videoError('VIDEO_RANGE_INVALID');return{start,end};}
export function initialTimes(range,n=4){return Array.from({length:n},(_,i)=>Math.round((range.start+(range.end-range.start)*(i+.5)/n)*100)/100);}
export function selectTranscript(segments,range,question='',max=9500){const all=segments.filter(s=>s.to>=range.start&&s.from<=range.end),tokens=[...new Set(String(question).match(/[a-zA-Z]{3,}|[\u4e00-\u9fff]{2}/g)??[])].slice(0,24),selected=new Set();let size=0;const add=i=>{if(i<0||i>=all.length||selected.has(i))return;const n=JSON.stringify(all[i]).length;if(size+n<=max){selected.add(i);size+=n;}};for(const[i,s]of all.entries())if(tokens.some(t=>s.text.includes(t))){add(i-1);add(i);add(i+1);}const mean=all.reduce((n,s)=>n+JSON.stringify(s).length,0)/Math.max(1,all.length),anchors=Math.min(64,all.length,Math.max(2,Math.floor((max-size)/Math.max(80,mean))));add(0);add(all.length-1);for(let i=1;i<anchors-1;i++)add(Math.round(i*(all.length-1)/Math.max(1,anchors-1)));for(let i=0;i<all.length;i++)add(i);return{segments:[...selected].sort((a,b)=>a-b).map(i=>all[i]),totalSegments:all.length,selectedSegments:selected.size,truncated:selected.size<all.length};}
export async function runMedia(binary,args,{signal,timeout=60000,maxOutput=262144}={}){
 if(!path.isAbsolute(binary)||!fs.statSync(binary).isFile())throw videoError('VIDEO_BINARY_MISSING');signal?.throwIfAborted();const combined=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeout)]);
 return new Promise((resolve,reject)=>{const child=spawn(binary,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],signal:combined,env:{...process.env,OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',HF_HUB_OFFLINE:'1',MODELSCOPE_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PYTHONDONTWRITEBYTECODE:'1',VIDEO_PARENT_PID:String(process.pid)}});let out='',err='',failed=false;const fail=code=>{if(failed)return;failed=true;child.kill();reject(videoError(code));};child.stdout.on('data',b=>{out+=b.toString();if(out.length>maxOutput)fail('VIDEO_PROCESS_OUTPUT_LIMIT');});child.stderr.on('data',b=>{err=(err+b.toString()).slice(-maxOutput);});child.on('error',()=>fail(combined.aborted?'VIDEO_PROCESS_CANCELLED':'VIDEO_PROCESS_START_FAILED'));child.on('close',code=>{if(failed)return;if(combined.aborted)return fail('VIDEO_PROCESS_CANCELLED');if(code!==0)return fail('VIDEO_DECODE_FAILED');resolve({stdout:out,stderr:err});});});
}
export class VideoMedia{
 constructor({root,config,source=new BilibiliSource(),now=Date.now}){Object.assign(this,{root,config,source,now});safePath(root);fs.mkdirSync(root,{recursive:true});this.audioWorker=new VideoAudioWorker(root,config);}
 close(){this.audioWorker.close();}
 metadata(reference,signal){return this.source.metadata(reference,signal);}
 async audio(material,{signal,maxMB=200,onStage=()=>{}}={}){
  const {metadata:m,range,dir}=material;
  if(material.transcript.segments.length)return{...material.transcript,audio:material.transcript.audio??{state:'subtitles',subtitleNotice:material.transcript.notice}};
  if(material.transcript.audio?.state==='no-speech')return material.transcript;
  const audio={state:'preparing',subtitleNotice:material.transcript.notice??null};
  const stage=state=>{audio.state=state;onStage({...audio});};
  const wav=safePath(dir,'asr-input.wav'),out=safePath(dir,'asr-result.json');
  try{
   stage('audio-download');const streams=await this.source.streams(m,signal);if(!streams.audio)throw videoError('VIDEO_AUDIO_STREAM_MISSING');
   const file=safePath(dir,'audio.bin');if(!fs.existsSync(file))await this.source.download(streams.audio,dir,'audio.bin',maxMB*1024**2-fs.statSync(material.video).size,signal);
   if(fs.statSync(file).size+fs.statSync(material.video).size>maxMB*1024**2)throw videoError('VIDEO_DOWNLOAD_LIMIT');
   stage('audio-decode');await runMedia(this.config.ffmpeg,['-nostdin','-y','-hide_banner','-loglevel','error','-ss',String(range.start),...mediaInput(file),'-t',String(range.end-range.start),'-vn','-ar','16000','-ac','1','-threads','2','-f','wav',wav],{signal,timeout:90000});
   stage('vad-asr');const r=await this.audioWorker.transcribe(wav,out,range.start,signal);
   const segments=(r.segments??[]).slice(0,5000).filter(s=>Number.isFinite(s.from)&&Number.isFinite(s.to)&&s.from>=range.start&&s.to<=range.end+.1&&s.to>s.from&&typeof s.text==='string').map(s=>({...s,text:s.text.slice(0,3000)}));
   Object.assign(audio,{state:r.status==='no-speech'?'no-speech':segments.length?'transcribed':'speech-unrecognized',speechSeconds:Number(r.speechSeconds)||0,languages:(r.languages??[]).filter(x=>typeof x==='string').slice(0,8),warnings:(r.warnings??[]).slice(0,5),engine:r.engine,timeBasis:r.timeBasis});onStage({...audio});
   const value={version:2,source:segments.length?(r.engine==='sensevoice-small'?'local-sensevoice-asr':'local-paraformer-asr'):'none',from:range.start,to:range.end,segments,audio,notice:segments.length?'ASR_MAY_BE_WRONG_VAD_TIMESTAMPS':audio.state==='no-speech'?'NO_SPEECH_DETECTED':'SPEECH_UNRECOGNIZED'};
   atomicJson(safePath(dir,'transcript.json'),value);return value;
  }catch(e){if(signal?.aborted)throw e;Object.assign(audio,{state:'failed',code:/^VIDEO_[A-Z_]+$/.test(e.code??'')?e.code:'VIDEO_ASR_FAILED'});onStage({...audio});return{...material.transcript,audio};}
  finally{for(const f of[wav,out])if(fs.existsSync(f))fs.unlinkSync(f);}
 }
 async scenes(material,signal){
  try{const r=await runMedia(this.config.ffmpeg,['-nostdin','-hide_banner','-loglevel','info','-ss',String(material.range.start),...mediaInput(material.video),'-t',String(material.range.end-material.range.start),'-vf',"fps=0.5,scale=160:-2,select='gt(scene,0.22)',showinfo",'-an','-threads','2','-f','null','-'],{signal,timeout:25000,maxOutput:1048576});
   return{status:'scanned',times:[...r.stderr.matchAll(/pts_time:([\d.]+)/g)].map(m=>Number(m[1])+material.range.start).filter(t=>t>=material.range.start&&t<material.range.end).slice(0,500)};
  }catch(e){if(signal?.aborted)throw e;return{status:'uniform-fallback',times:[]};}
 }
 async overview(material,frames,signal){
  const cells=frames.flatMap(f=>f.times.map(time=>({time,file:f.file}))).sort((a,b)=>a.time-b.time).slice(0,27),groups=[];
  for(let i=0;i<cells.length;i+=9){const rows=cells.slice(i,i+9),hash=crypto.createHash('sha256').update(JSON.stringify(rows.map(c=>[c.time,c.file,fs.statSync(c.file).mtimeMs]))).digest('hex').slice(0,20);groups.push({file:safePath(material.dir,'sheet-'+hash+'.jpg'),cells:rows});}
  if(!groups.length)return[];const manifest=safePath(material.dir,'sheet-manifest.json');atomicJson(manifest,groups);
  if(groups.some(g=>!fs.existsSync(g.file)))await runMedia(this.config.python,[fileURLToPath(new URL('./video-image.py',import.meta.url)),material.dir,manifest],{signal,timeout:30000});
  return groups.map(g=>{if(fs.statSync(g.file).size>2*1024**2)throw videoError('VIDEO_SHEET_TOO_LARGE');return{file:g.file,time:g.cells[0].time,times:g.cells.map(c=>c.time),kind:'contact-sheet',cells:g.cells.map((c,i)=>({cell:i+1,time:c.time})),timestampBasis:'labelled original sampled frames; nearest decoded frame'};});
 }
 directory(m){const name=m.bvid+'-'+m.cid+'-p'+m.part;if(!/^BV[A-Za-z0-9]{10}-\d+-p\d{1,3}$/.test(name))throw videoError('VIDEO_CACHE_KEY_INVALID');return safePath(this.root,name);}
 async material(reference,rangeOptions,{signal,maxSeconds=1200,maxMB=200,asr=true,validateMetadata}={}){
  const m=await this.source.metadata(reference,signal);if(validateMetadata&&validateMetadata(m)!==true)throw videoError('VIDEO_RESUME_IDENTITY_CHANGED');if(m.duration>maxSeconds&&!Number.isFinite(rangeOptions?.end))throw videoError('VIDEO_NEEDS_RANGE');const range=clipRange(m.duration,rangeOptions?.start??0,rangeOptions?.end??Math.min(m.duration,maxSeconds),maxSeconds),dir=this.directory(m);fs.mkdirSync(dir,{recursive:true});
  atomicJson(safePath(dir,'metadata.json'),m);let bytes=0,streams;const max=maxMB*1024*1024,video=safePath(dir,'video.bin');if(fs.existsSync(video)&&this.now()-fs.statSync(video).mtimeMs>86400000)fs.unlinkSync(video);
  const stream=async()=>streams??=await this.source.streams(m,signal);if(!fs.existsSync(video)){const v=await stream(),d=await this.source.download(v.video,dir,'video.bin',max,signal);bytes+=d.bytes;}if(fs.statSync(video).size>max)throw videoError('VIDEO_DOWNLOAD_LIMIT');
  let transcript;const tfile=safePath(dir,'transcript.json');if(fs.existsSync(tfile)&&this.now()-fs.statSync(tfile).mtimeMs<7*86400000){const value=JSON.parse(fs.readFileSync(tfile,'utf8'));if(value.source==='bilibili-subtitles'||value.from<=range.start&&value.to>=range.end)transcript=value;}
  if(!transcript){transcript=await this.source.subtitles(m,signal);if(transcript.segments.length)atomicJson(tfile,transcript);}
  if(!transcript.segments.length&&asr&&this.config.python&&this.config.asrModelRoot){
   const v=await stream();if(v.audio){const audio=safePath(dir,'audio.bin');if(!fs.existsSync(audio)){const d=await this.source.download(v.audio,dir,'audio.bin',max-fs.statSync(video).size,signal);bytes+=d.bytes;}if(fs.statSync(audio).size+fs.statSync(video).size>max)throw videoError('VIDEO_DOWNLOAD_LIMIT');const wav=safePath(dir,'asr-input.wav'),out=safePath(dir,'asr-result.json');
    try{await runMedia(this.config.ffmpeg,['-nostdin','-y','-hide_banner','-loglevel','error','-ss',String(range.start),...mediaInput(audio),'-t',String(range.end-range.start),'-vn','-ar','16000','-ac','1','-threads','2','-f','wav',wav],{signal,timeout:90000});
     await runMedia(this.config.python,[path.join(path.dirname(fileURLToPath(import.meta.url)),'video-asr.py'),this.config.asrModelRoot,wav,out,String(range.start)],{signal,timeout:360000});const result=JSON.parse(fs.readFileSync(out,'utf8'));if(result.segments?.length){transcript={source:'local-paraformer-asr',language:'Chinese model; language not independently verified',from:range.start,to:range.end,segments:result.segments,notice:'ASR_MAY_BE_WRONG_CHUNK_TIMESTAMPS'};atomicJson(tfile,transcript);}
    }catch(e){if(signal?.aborted)throw e;transcript={...transcript,notice:'LOCAL_ASR_UNAVAILABLE'};}finally{for(const f of[wav,out])if(fs.existsSync(f))fs.unlinkSync(f);}
   }
  }
  return{metadata:m,range,dir,video,transcript,downloadedBytes:bytes};
 }
 async frames(material,times,signal){const result=[],seen=new Map();if(times.length>27)throw videoError('VIDEO_FRAME_LIMIT');for(const time of times){if(!Number.isFinite(time)||time<0||time>=material.metadata.duration)throw videoError('VIDEO_TIME_INVALID');const f=safePath(material.dir,'frame-'+Math.round(time*1000)+'.jpg');if(!fs.existsSync(f))await runMedia(this.config.ffmpeg,['-nostdin','-y','-hide_banner','-loglevel','info','-ss',String(time),...mediaInput(material.video),'-vf','scale=960:-2','-frames:v','1','-threads','2','-q:v','3',f],{signal,timeout:30000});
   if(!fs.existsSync(f)||fs.statSync(f).size>2*1024*1024)continue;const bytes=fs.readFileSync(f);if(bytes[0]!==255||bytes[1]!==216)throw videoError('VIDEO_FRAME_INVALID');const hash=crypto.createHash('sha256').update(bytes).digest('hex');if(seen.has(hash)){seen.get(hash).times.push(time);continue;}const row={time,times:[time],file:f,hash,timestampBasis:'requested seek; nearest decoded frame'};seen.set(hash,row);result.push(row);
  }return result;}
 clean({limitBytes=2*1024**3,ttl=86400000}={}){const folders=fs.readdirSync(this.root,{withFileTypes:true}).filter(e=>e.isDirectory()&&/^BV[A-Za-z0-9]{10}-\d+-p\d+$/.test(e.name)).map(e=>{const dir=safePath(this.root,e.name),files=fs.readdirSync(dir).map(n=>safePath(dir,n)).filter(f=>fs.statSync(f).isFile());return{dir,at:fs.statSync(dir).mtimeMs,bytes:files.reduce((n,f)=>n+fs.statSync(f).size,0)};}).sort((a,b)=>a.at-b.at);let total=folders.reduce((n,d)=>n+d.bytes,0);for(const d of folders)if(total>limitBytes||this.now()-d.at>ttl){if(!inside(fs.realpathSync(this.root),fs.realpathSync(d.dir)))throw videoError('VIDEO_CACHE_ESCAPE');fs.rmSync(d.dir,{recursive:true,force:false});total-=d.bytes;}return total;}
}
