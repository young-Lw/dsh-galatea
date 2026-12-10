import {execFile,spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {readSongWav} from './song-wav.mjs';

const script = fileURLToPath(new URL('./cosy-preview.py', import.meta.url));
const indexScript = fileURLToPath(new URL('./index-tts-preview.py', import.meta.url));
const maxBytes = 44 + 24000 * 2 * 30;
const error = (statusCode, message) => Object.assign(new Error(message), {name:'CosyPreviewError', statusCode});
const localPath = value => typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}|[\u0000-\u001f]/.test(value);
const failures = {
  2: [400, '请填写所选语言的可朗读台词。'],
  3: [503, '语音环境或模型不完整，请检查所选引擎的 Python、权重和运行设备。'],
  4: [422, '参考音须为本机 WAV，时长 1–30 秒，采样率至少 16 kHz。'],
  5: [422, '日语汉字与平假名需要本地 pyopenjtalk 和词典。'],
  6: [422, '试听音频为空或超过 30 秒，请缩短台词再试听。'],
};
const cancelled = () => error(409, '本次语音已取消。');
const memoryPressure = () => Object.assign(error(503, '系统内存或分页文件余量不足，暂时无法加载语音模型。'),{voiceCode:'TTS_MEMORY_PRESSURE'});
const nativeCrash = () => Object.assign(error(502, '本机语音引擎在模型或音频处理中崩溃。'),{voiceCode:'TTS_NATIVE_CRASH'});
const exec = promisify(execFile);
// Headroom for the full-precision CosyVoice 3 model and its first inference.
const cosyFreeMiB = 4608;

async function freeCudaMemory() {
  const visible = process.env.CUDA_VISIBLE_DEVICES?.split(',')[0]?.trim();
  if (visible!==undefined && !/^(?:\d+|GPU-[0-9a-f-]+)$/i.test(visible)) return 0;
  try {
    const {stdout} = await exec('nvidia-smi',[
      '--id='+ (visible??'0'),'--query-gpu=memory.free,utilization.gpu','--format=csv,noheader,nounits'
    ],{windowsHide:true,timeout:2000,maxBuffer:4096});
    const reading = /^(\d+),\s*(\d+)$/.exec(stdout.trim());
    return reading && Number(reading[2])<80 ? Number(reading[1]) : 0;
  } catch { return 0; }
}

function connection(config) {
  if (![config?.python,config?.sourceRoot,config?.modelDir].every(localPath)
      || [config.packageDir,config.cacheDir].some(value => value != null && !localPath(value))
      || !(config.engine==='indextts25'?['cuda']:['cpu','cuda','auto']).includes(config.device ?? 'cpu')) throw error(...failures[3]);
  return {engine:config.engine, python:config.python, sourceRoot:config.sourceRoot, modelDir:config.modelDir, packageDir:config.packageDir,
    cacheDir:config.cacheDir, device:config.device ?? 'cpu'};
}

function validateLine({text, language, referencePath, chat, speed=1, style='reference'}) {
  const limit = chat ? 160 : 120;
  if (typeof text !== 'string' || !text.trim() || text.length > limit || /<\||\|>/.test(text)
      || !['zh','ja','en'].includes(language)) throw error(400, '请填写所选语言的台词，单次最多 '+limit+' 字。');
  if (!localPath(referencePath)) throw error(...failures[4]);
  if (!Number.isFinite(speed) || speed<.8 || speed>1.2 || !['reference','warm','neutral','happy','shy','soft','teasing'].includes(style))
    throw error(400,'请选择可用语气与 0.8–1.2 倍语速。');
}

// One private stdio pipe per runtime. No listener, reference cache or persisted speech.
export class CosyWorker {
  constructor({idleMs = 120000, onState = () => {}, spawnWorker = spawn, freeCuda = freeCudaMemory, now = Date.now} = {}) {
    this.idleMs = idleMs;
    this.onState = onState;
    this.spawnWorker = spawnWorker;
    this.freeCuda=freeCuda;
    this.now=now;
    this.reviewDeviceAt=0;
    this.tail = Promise.resolve();
    this.closed = false;
  }
  open(config, key) {
    const parent = config.cacheDir ?? os.tmpdir();
    fs.mkdirSync(parent,{recursive:true, mode:0o700});
    const scratch = fs.mkdtempSync(path.join(parent,'cosy-preview-'));
    let child;
    try {
      child = this.spawnWorker(config.python,['-B','-X','utf8',config.engine === 'indextts25' ? indexScript : script,'--chat'], {
        cwd:scratch, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe'],
        env:{...process.env, TMPDIR:scratch, TMP:scratch, TEMP:scratch, PYTHONIOENCODING:'utf-8'},
      });
    } catch (cause) {
      fs.rmSync(scratch,{recursive:true,force:true});
      throw cause;
    }
    const worker = {child, key, scratch, ready:false, pending:null, device:config.device, engine:config.engine ?? 'cosyvoice3'};
    // Keep a fixed diagnostic category only. Native logs can contain local filenames.
    let fragment = '';
    child.stderr?.on('data',bytes=>{
      const tail = fragment + bytes.toString();
      const match = tail.match(/(?:COSY|VOICE)_PHASE (imports|model|cuda) (\w{1,60})[\r\n]/);
      if(match)worker.diagnostic=match[1]+'/'+match[2];
      fragment=tail.slice(-100);
    });
    this.worker = worker;
    this.onState('loading',config.device,undefined,worker.engine);
    child.on('error', () => this.retire(worker, error(...failures[3]), 'error'));
    child.stdin.on('error', () => {}); // An early Python exit reports its own code on close.
    worker.done = new Promise(resolve => child.once('close', async code => {
      worker.diagnostic ??= 'exit/'+code;
      const failure=worker.diagnostic.endsWith('/MemoryPressure') ? memoryPressure()
        : Number.isInteger(code) && (code>>>0)===0xc0000005 ? nativeCrash()
        : error(...(failures[code] ?? [502,'语音引擎进程已退出，请检查运行环境和可用显存。']));
      this.retire(worker,failure,'error');
      await fs.promises.rm(scratch,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
      resolve();
    }));
    return worker;
  }
  retire(worker, reason = cancelled(), state = 'idle') {
    if (!worker || worker !== this.worker) return;
    this.worker = null;
    this.retired = worker.done;
    clearTimeout(this.idleTimer);
    worker.pending?.(reason);
    if (worker.child.exitCode === null && !worker.child.killed) worker.child.kill();
    this.onState(state, worker.device, state==='error' ? worker.diagnostic ?? 'worker/'+reason.statusCode : undefined,worker.engine);
  }
  close() {
    this.closed = true;
    this.retire(this.worker);
    return this.retired;
  }
  release() {
    const task = this.tail.then(async () => {
      this.retire(this.worker);
      await this.retired;
    });
    this.tail = task.catch(()=>{});
    return task;
  }
  run(config, options) {
    const task = this.tail.then(() => this.runSelected(connection(config), options));
    this.tail = task.catch(()=>{});
    return task;
  }
  async runSelected(config, options) {
    if(config.device!=='auto')return this.exchange(config,options);
    if (this.closed || options.signal?.aborted) throw cancelled();
    const onDevice=device=>({...config,device});
    const sameCuda=this.worker?.key===JSON.stringify(onDevice('cuda'));
    const now=this.now();
    let cuda=sameCuda;
    if(!sameCuda && now>=this.reviewDeviceAt){
      cuda=await this.freeCuda()>=cosyFreeMiB;
      if(!cuda)this.reviewDeviceAt=now+120000;
    }
    if(!cuda)return this.exchange(onDevice('cpu'),options);
    try {return await this.exchange(onDevice('cuda'),options);}
    catch(error){
      if(options.signal?.aborted||this.closed||error?.name!=='CosyPreviewError'||![502,503,504].includes(error.statusCode))throw error;
      this.reviewDeviceAt=this.now()+120000;
      return this.exchange(onDevice('cpu'),options);
    }
  }
  async exchange(config, {signal, warmup = false, ...line}) {
    if (signal?.aborted || this.closed) throw cancelled();
    if (!warmup) validateLine(line);
    const key = JSON.stringify(config);
    if (this.worker && this.worker.key !== key) this.retire(this.worker);
    if (!this.worker && this.retired) await this.retired;
    if (signal?.aborted || this.closed) throw cancelled();
    const worker = this.worker ?? this.open(config,key);
    clearTimeout(this.idleTimer);
    try {
      if (warmup && worker.ready) return;
      const audio = await new Promise((resolve,reject) => {
        const chunks = [];
        const header = Buffer.alloc(4);
        let size = 0, headerBytes = 0;
        const stop = reason => this.retire(worker,reason,'error');
        const abort = () => this.retire(worker,cancelled());
        const index = config.engine === 'indextts25';
        const timer = setTimeout(() => stop(error(504,index
          ? 'IndexTTS 2.5 等待超时。请检查可用显存，稍后用短句重新试听。'
          : '语音引擎合成超时。')),index ? 420000 : 180000);
        const cleanup = () => {
          clearTimeout(timer);
          worker.pending = null;
          signal?.removeEventListener('abort',abort);
          worker.child.stdout.off('data',read);
        };
        const read = chunk => {
          const n = Math.min(4-headerBytes,chunk.length);
          if (n) { chunk.copy(header,headerBytes,0,n); headerBytes += n; chunk = chunk.subarray(n); }
          if (headerBytes < 4) return;
          const expected = header.readUInt32BE();
          size += chunk.length;
          if (expected > maxBytes || size > expected || (warmup ? expected !== 0 : expected < 44)) {
            stop(error(502,'语音引擎返回的音频长度无效。')); return;
          }
          if (chunk.length) chunks.push(chunk);
          if (size === expected) { cleanup(); resolve(Buffer.concat(chunks,size)); }
        };
        worker.pending = reason => {cleanup();reject(reason);};
        worker.child.stdout.on('data',read);
        signal?.addEventListener('abort',abort,{once:true});
        worker.child.stdin.write(JSON.stringify({...config,cacheDir:config.cacheDir ?? worker.scratch,
          warmup,text:line.text?.trim(),language:line.language,referencePath:line.referencePath,speed:line.speed,style:line.style})+'\n');
      });
      if (!warmup) {
        const wav = readSongWav(audio);
        const rate = config.engine === 'indextts25' ? 22050 : 24000;
        if (wav.rate !== rate || wav.channels !== 1 || wav.seconds > 30) throw error(...failures[6]);
      }
      worker.ready = true;
      this.onState('ready',worker.device,undefined,worker.engine);
      return audio;
    } finally {
      if (worker === this.worker) {
        this.idleTimer = setTimeout(() => this.retire(worker),this.idleMs);
        this.idleTimer.unref();
      }
    }
  }
}

export async function renderCosyPreview(config, options) {
  const worker = new CosyWorker();
  try { return await worker.run(config,options); }
  finally { await worker.close(); }
}
