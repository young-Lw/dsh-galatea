import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {atomicJson, safePath} from '../packages/dsh-social-runtime/store.mjs';
import {readSongWav} from './song-wav.mjs';
import {indexSetupIssue} from './voice-lab.mjs';

const run = promisify(execFile);
const types = new Set(['.wav', '.mp3', '.flac']);
const fields = ['python', 'sourceRoot', 'modelDir', 'packageDir', 'device'];
const failure = (statusCode, message) => Object.assign(new Error(message), {statusCode});
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readJson(file) {
  try {
    if (fs.statSync(file).size > 256 * 1024) throw Error();
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!object(data)) throw Error();
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw failure(409, '已有语音配置无法读取，请先恢复配置文件。');
  }
}
function local(value) {
  if (typeof value !== 'string' || value.length > 2048 || !path.isAbsolute(value) ||
      /^(?:\\\\|\/\/)|[\x00-\x1f]/.test(value) || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(value)))
    throw failure(400, '请选择这台电脑上的绝对路径。');
  return safePath(path.parse(value).root, path.resolve(value));
}
function entry(value, directory) {
  const file = local(value);
  const stat = fs.statSync(file, {throwIfNoEntry:false});
  if (!(directory ? stat?.isDirectory() : stat?.isFile())) throw failure(422, directory ? '所选目录不存在。' : '所选文件不存在。');
  return file;
}
function audioPath(value) {
  const file = entry(value, false);
  if (!types.has(path.extname(file).toLowerCase())) throw failure(422, '支持 WAV、MP3 或 FLAC 录音。');
  if (fs.statSync(file).size > 24 * 1024 ** 2) throw failure(413, '请先截取 1–30 秒的对白片段。');
  return file;
}
function ensureDuration(wav) {
  if (wav.seconds < 1 || wav.seconds > 30) throw failure(422, '每个参考音须为 1–30 秒，请先剪出一段完整对白。');
}
async function nativePicker(kind) {
  if (process.platform !== 'win32') throw failure(422, '这里可以直接粘贴本机路径。');
  const script = fileURLToPath(new URL('./voice-file-picker.ps1', import.meta.url));
  try {
    const {stdout} = await run('powershell.exe',['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',script,'-Kind',kind],
      {windowsHide:true,encoding:'utf8',timeout:180000,maxBuffer:256*1024});
    return JSON.parse(stdout).paths;
  } catch { throw failure(503, '系统选择窗口未完成，可以直接粘贴路径。'); }
}

export class VoiceLibrary {
  constructor(admin, {picker = nativePicker, ffmpeg} = {}) {
    this.dir = safePath(admin, 'voice');
    this.file = safePath(this.dir, 'preview-engines.json');
    this.picker = picker;
    this.ffmpeg = ffmpeg;
    this.picking = false;
    this.importing = false;
  }
  config() {
    const cfg = readJson(this.file);
    if ((cfg.cosyvoice3 !== undefined && !object(cfg.cosyvoice3)) ||
        (cfg.cosyvoice3?.references !== undefined && !Array.isArray(cfg.cosyvoice3.references)))
      throw failure(409, '已有参考音目录格式有误，请先核对本机配置。');
    return cfg;
  }
  view(cfg = this.config()) {
    const engine = cfg.cosyvoice3 ?? {};
    const index = cfg.indextts25 ?? {};
    return {indextts25:Object.fromEntries(['python','sourceRoot','modelDir'].map(k=>[k,index[k] ?? ''])),
      cosyvoice3:Object.fromEntries(fields.map(k=>[k, engine[k] ?? (k === 'device' ? 'cpu' : '')])),
      references:(engine.references ?? []).map(({id,label,path:wave,sourcePath})=>({id,label,path:sourcePath || wave}))};
  }
  save(cfg) {
    if (Buffer.byteLength(JSON.stringify(cfg,null,2)) + 1 > 256*1024) throw failure(413, '参考音目录已满。');
    fs.mkdirSync(this.dir,{recursive:true});
    atomicJson(this.file,cfg);
    return this.view(cfg);
  }
  engine(input) {
    if (!object(input) || Object.keys(input).some(k=>!fields.includes(k))) throw failure(400, '引擎设置无效。');
    const python = entry(input.python,false), sourceRoot = entry(input.sourceRoot,true), modelDir = entry(input.modelDir,true);
    if (!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(python))) throw failure(422, '请选择安装了 CosyVoice 依赖的 Python 解释器。');
    if (!fs.existsSync(path.join(sourceRoot,'cosyvoice/cli/cosyvoice.py')) ||
        !fs.existsSync(path.join(sourceRoot,'third_party/Matcha-TTS/matcha')))
      throw failure(422, '请选择含 cosyvoice 与 Matcha-TTS 子模块的源码目录。');
    if (!fs.existsSync(path.join(modelDir,'cosyvoice3.yaml'))) throw failure(422, '请选择含 cosyvoice3.yaml 的模型目录。');
    const device = input.device || 'cpu';
    if (!['auto','cpu','cuda'].includes(device)) throw failure(400, '请选择自动、CPU 或 CUDA。');
    const cfg = this.config(), engine = {...cfg.cosyvoice3, python, sourceRoot, modelDir, device, enabled:true};
    if (input.packageDir) engine.packageDir = entry(input.packageDir,true);
    else delete engine.packageDir;
    return this.save({...cfg, cosyvoice3:engine});
  }
  indexEngine(input) {
    const keys = ['python','sourceRoot','modelDir'];
    if (!object(input) || Object.keys(input).some(k=>!keys.includes(k))) throw failure(400,'IndexTTS 设置无效。');
    const engine = Object.fromEntries(keys.map(k=>[k,entry(input[k],k!=='python')]));
    if (!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(engine.python))) throw failure(422,'请选择 IndexTTS 环境中的 Python。');
    const issue = indexSetupIssue(engine);
    if (issue) throw failure(422,issue);
    return this.save({...this.config(),indextts25:engine});
  }
  scan(value) {
    const target = local(value);
    if (!fs.statSync(target,{throwIfNoEntry:false})?.isDirectory()) {
      const file = audioPath(target);
      return {files:[{name:path.basename(file),path:file}],truncated:false};
    }
    const files = [];
    let visited = 0, truncated = false;
    const dir = fs.opendirSync(target);
    try {
      for (let item; (item = dir.readSync());) {
        if (++visited > 4096) { truncated = true; break; }
        if (!item.isFile() || !types.has(path.extname(item.name).toLowerCase())) continue;
        if (files.length === 512) { truncated = true; break; }
        files.push({name:item.name,path:path.join(target,item.name)});
      }
    } finally { dir.closeSync(); }
    return {files:files.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true})),truncated};
  }
  discardUnused(cached, refs) {
    const retained = new Set(refs.map(row=>key(row.path ?? '')));
    const cache = safePath(this.dir,'reference-cache');
    for (const file of cached) {
      if (retained.has(key(file)) || path.dirname(file)!==cache || !/^[a-f0-9]{64}\.wav$/.test(path.basename(file))) continue;
      try { fs.unlinkSync(safePath(cache,path.basename(file))); } catch { /* A running reader can still own the file. */ }
    }
  }
  async prepare(file, created) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.wav') {
      let wav;
      try { wav = readSongWav(fs.readFileSync(file),{generated:true}); } catch {}
      if (wav) { ensureDuration(wav); return file; }
    }
    const engineRoot = readJson(safePath(this.dir,'engine.json')).engineRoot;
    const bundled = engineRoot && path.join(local(engineRoot),'runtime','ffmpeg.exe');
    const binary = this.ffmpeg ?? (bundled && fs.existsSync(bundled) ? bundled : 'ffmpeg');
    const cache = safePath(this.dir,'reference-cache');
    fs.mkdirSync(cache,{recursive:true});
    const temp = safePath(cache,randomUUID()+'.wav');
    try {
      try {
        await run(binary,['-nostdin','-v','error','-protocol_whitelist','file,pipe','-f',ext.slice(1),'-i',file,'-map','0:a:0',
          '-t','30.1','-ac','1','-ar','24000','-c:a','pcm_s16le','-f','wav',temp],{windowsHide:true,timeout:15000,maxBuffer:8192});
      } catch { throw failure(422, '无法解码录音，请配置本机 FFmpeg，或直接选择 16–48 kHz 的 PCM16 WAV。'); }
      const bytes = fs.readFileSync(temp);
      ensureDuration(readSongWav(bytes));
      const dest = safePath(cache,digest(bytes)+'.wav');
      try { fs.copyFileSync(temp,dest,fs.constants.COPYFILE_EXCL); created.push(dest); } catch(e) { if(e.code!=='EEXIST') throw e; }
      return dest;
    } finally { fs.rmSync(temp,{force:true}); }
  }
  async add(files) {
    if (!Array.isArray(files) || !files.length || files.length > 64) throw failure(400, '每次请选择 1–64 个参考文件。');
    if (this.importing) throw failure(409, '正在导入另一批录音，请稍候。');
    this.importing = true;
    const created = [];
    try {
      const chosen = new Map();
      for (const row of files) {
        if (!object(row) || (row.label !== undefined && (typeof row.label !== 'string' || row.label.length > 80 || /[\x00-\x1f]/.test(row.label))))
          throw failure(400, '参考音名称最多 80 字。');
        const file = audioPath(row.path);
        chosen.set(key(file), {file, label:row.label?.trim()});
      }
      const ready = [];
      for (const [origin,{file,label}] of chosen) ready.push({origin,file,label,wave:await this.prepare(file,created)});
      const cfg = this.config(), engine = cfg.cosyvoice3 ?? {}, refs = [...(engine.references ?? [])];
      for (const {origin,file,label,wave} of ready) {
        const index = refs.findIndex(r=>typeof (r.sourcePath ?? r.path)==='string' && key(path.resolve(r.sourcePath ?? r.path)) === origin);
        const prior = refs[index];
        const ref = {id:prior?.id ?? 'ref-'+digest(origin).slice(0,24),
          label:label || prior?.label || path.basename(file,path.extname(file)).slice(0,80),path:wave,...(wave!==file?{sourcePath:file}:{})};
        if (index === -1) refs.push(ref); else refs[index] = ref;
      }
      if (refs.length > 256) throw failure(413,'最多可登记 256 段参考音。');
      const view = this.save({...cfg,cosyvoice3:{...engine,references:refs}});
      this.discardUnused((engine.references ?? []).filter(r=>r.sourcePath).map(r=>r.path),refs);
      return view;
    } catch (error) {
      if (created.length) this.discardUnused(created,this.config().cosyvoice3?.references ?? []);
      throw error;
    } finally { this.importing = false; }
  }
  async handle(input) {
    switch(input?.action) {
      case 'read': return this.view();
      case 'engine': return this.engine(input.cosyvoice3);
      case 'index-engine': return this.indexEngine(input.indextts25);
      case 'scan': return this.scan(input.path);
      case 'add': return this.add(input.files);
      case 'remove': {
        if (this.importing) throw failure(409,'正在导入录音，请等待导入完成后再移除。');
        const cfg = this.config(), engine = cfg.cosyvoice3 ?? {}, refs = engine.references ?? [];
        if (typeof input.id !== 'string' || !refs.some(r=>r.id===input.id)) throw failure(400,'请选择已登记的参考音。');
        const pref = readJson(safePath(this.dir,'preview-default.json'));
        if (['cosyvoice3','indextts25'].includes(pref.engine) && pref.reference===input.id) throw failure(409,'请先为聊天选择其他默认声音，再移除这段参考音。');
        const remaining = refs.filter(r=>r.id!==input.id);
        const view = this.save({...cfg,cosyvoice3:{...engine,references:remaining}});
        this.discardUnused(refs.filter(r=>r.id===input.id && r.sourcePath).map(r=>r.path),remaining);
        return view;
      }
      case 'pick': {
        if (!['files','folder','python'].includes(input.kind)) throw failure(400,'请选择文件或目录。');
        if (this.picking) throw failure(409,'已有文件选择窗口打开。');
        this.picking = true;
        try { return {paths:await this.picker(input.kind)}; } finally { this.picking = false; }
      }
      default: throw failure(400,'未知的语音配置操作。');
    }
  }
}
