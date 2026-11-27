import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';import {safePath} from './store.mjs';
const error=code=>Object.assign(new Error(code),{code});
// One lazy CPU worker per media manager; never connects to QQ ASR or the TTS GPU.
export class VideoAudioWorker{
 constructor(root,config){this.root=root;this.config=config;this.child=null;this.pending=null;this.sequence=0;this.idle=null;}
 start(){
  if(this.child)return;const c=this.config;
  if(!path.isAbsolute(c.python??'')||!fs.existsSync(c.python)||!c.asrModelRoot)throw error('VIDEO_ASR_NOT_CONFIGURED');
  const child=spawn(c.python,[fileURLToPath(new URL('./video-asr-v2.py',import.meta.url)),'--serve',this.root,c.asrModelRoot,c.asrLanguageModel??''],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,CUDA_VISIBLE_DEVICES:'',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',HF_HUB_OFFLINE:'1',MODELSCOPE_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PYTHONDONTWRITEBYTECODE:'1',VIDEO_PARENT_PID:String(process.pid)}});
  this.child=child;let buffer='';
  child.stdout.on('data',chunk=>{buffer+=chunk.toString('utf8');if(buffer.length>16384){this.stop();return;}for(let i;(i=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);try{const r=JSON.parse(line);if(this.pending?.id===r.id)this.pending.finish(r.ok?null:error(/^VIDEO_[A-Z_]+$/.test(r.code??'')?r.code:'VIDEO_ASR_FAILED'));}catch{}}});
  child.stderr.on('data',()=>{});
  const failed=()=>{if(this.child===child){this.child=null;this.pending?.finish(error('VIDEO_ASR_WORKER_EXIT'));}};child.on('error',failed);child.on('exit',failed);child.stdin.on('error',()=>{});
 }
 async transcribe(wav,out,offset,signal){
  signal?.throwIfAborted();if(this.pending)throw error('VIDEO_ASR_BUSY');
  safePath(this.root,path.relative(this.root,wav));safePath(this.root,path.relative(this.root,out));clearTimeout(this.idle);this.start();const id=String(++this.sequence);
  await new Promise((resolve,reject)=>{
   let timer;const abort=()=>this.stop();
   const finish=e=>{if(this.pending?.id!==id)return;this.pending=null;clearTimeout(timer);signal?.removeEventListener('abort',abort);this.idle=setTimeout(()=>this.stop(),120000);this.idle.unref?.();e?reject(e):resolve();};
   this.pending={id,finish};signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>this.stop('VIDEO_ASR_TIMEOUT'),480000);
   this.child.stdin.write(JSON.stringify({id,wav,out,offset})+'\n');
  });return JSON.parse(fs.readFileSync(out,'utf8'));
 }
 stop(code='VIDEO_PROCESS_CANCELLED'){clearTimeout(this.idle);const child=this.child;this.child=null;if(child){child.stdin.destroy();child.kill();}this.pending?.finish(error(code));}
 close(){this.stop();clearTimeout(this.idle);}
}
