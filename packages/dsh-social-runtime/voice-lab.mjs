import fs from 'node:fs';
import path from 'node:path';
import {atomicJson, safePath} from './store.mjs';
import {VoiceAdapter, voiceFailureCode, wavDuration} from './voice.mjs';
import {CosyWorker, renderCosyPreview} from './cosy-preview.mjs';
import {resolveVoiceLanguage} from './voice-language.mjs';

const languages = ['zh', 'ja', 'en'];
const styles = ['warm', 'neutral', 'happy', 'shy', 'soft', 'teasing'];
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const gptId = 'gpt-sovits';
const cosyId = 'cosyvoice3';
const indexId = 'indextts25';
const engineIds = [gptId, cosyId, indexId];
const speedFields = {[gptId]:'ttsSpeed',[cosyId]:'cosySpeechSpeed',[indexId]:'indexSpeechSpeed'};
const styleFields = {[cosyId]:'cosySpeechStyle',[indexId]:'indexSpeechStyle'};
const baseSpeed = (settings, engine) => settings[speedFields[engine]] ?? 1;

export class VoiceLabError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

// The runtime owns the queue, cooldown and delivery acknowledgement for either engine.
// Only synthesis is dispatched here; the singing pipeline has its own adapter.
export class ChatVoiceAdapter extends VoiceAdapter {
  constructor(config, {admin, renderCosy, onCosyState, settings, ...adapterOptions} = {}) {
    super(config, adapterOptions);
    this.worker = admin && !renderCosy ? new CosyWorker({onState:onCosyState}) : null;
    this.lab = admin ? new VoiceLab({paths:{admin}, settings, voiceConfig:() => this.config,
      renderCosy:renderCosy ?? ((config, options) => this.worker.run(config,options))}) : null;
  }
  prewarm() {
    if (!this.worker || this.preparing) return;
    const state = this.lab.catalog();
    if (![cosyId, indexId].includes(state.chatEngine)) return;
    this.preparing = this.worker.run(state.localEngines[state.chatEngine],{warmup:true}).catch(()=>{}).finally(()=>{this.preparing=null;});
  }
  async applyServiceRequest({engine, action}) {
    const selected = this.lab.catalog().chatEngine;
    if (action === 'stop') {
      if (this.worker.worker?.engine === engine) await this.worker.release();
      return;
    }
    if (selected !== engine) throw new VoiceLabError(409,'聊天语音引擎或参考音已变更');
    if (action === 'restart') await this.worker.release();
    // Verify the configured reference as well as model loading. Discard the
    // result locally. This request cannot supply a path or send to QQ.
    await this.render('你好。',{language:'zh'});
  }
  async render(text, options = {}) {
    options.signal?.throwIfAborted();
    if (!this.lab) return super.render(text, options);
    const state = this.lab.catalog();
    if (!state.chatEngine) throw new Error('聊天语音尚未配置可用的引擎和参考音频');
    if (state.chatEngine === gptId) {
      const ref = state.gptRefs.get(state.chatReference);
      return super.render(text, {...options, registeredReference:ref.id === 'profile' ? undefined : ref,
        ignoreProfiles:state.gptProfilesEnabled===false});
    }
    if (typeof text !== 'string' || !text.trim() || text.length > 160
        || /https?:\/\/|\[.*\]|```|<\||\|>|[\x00-\x08\x0b-\x1f]/i.test(text)) {
      throw new Error('语音只接受1–160字纯台词');
    }
    const ref = state.cosyRefs.get(state.chatReference);
    const settings = this.lab.settings() ?? {};
    const mode = settings[styleFields[state.chatEngine]] ?? 'reference';
    const style = mode === 'context' ? options.style ?? 'reference' : mode;
    const adjustment = mode === 'context' ? options.speed ?? 1 : 1;
    const speed = Math.max(.8, Math.min(1.2, baseSpeed(settings, state.chatEngine) * adjustment));
    const started = performance.now();
    this.busy = true;
    try {
      const audio = await this.lab.renderCosy(state.localEngines[state.chatEngine], {text, language:options.language ?? resolveVoiceLanguage(text),
        referencePath:ref.path, speed, style, signal:options.signal, chat:true});
      options.signal?.throwIfAborted();
      return {audio, seconds:wavDuration(audio), style};
    } finally {
      this.busy = false;
      if (options.timing) options.timing.synthesisMs = performance.now() - started;
    }
  }
}

export function chatVoiceEnabled(rt, turnAlreadyAllowed = false) {
  if (rt.cfg.controls?.voiceEnabled === false) return false;
  // The existing switch controls permission; synthesis verifies every selected source again.
  if (rt.cfg.voice?.enabled === true || (turnAlreadyAllowed && rt.cfg.voice?.enabled === undefined)) return true;
  try { return Boolean(rt.voice?.lab?.catalog().chatEngine); }
  catch { return false; }
}

export function voiceServicePoller(rt, now = Date.now) {
  const file = safePath(rt.cfg.adminRoot,'local-voice-request.json');
  let lastId, pending = false;
  return () => {
    if (pending || rt.closed) return;
    const request = readConfig(file);
    if (!request || request.id===lastId || !/^[a-f0-9-]{36}$/.test(request.id) ||
        ![cosyId,indexId].includes(request.engine) || !['start','restart','stop'].includes(request.action) ||
        !Number.isFinite(request.at) || now()-request.at>30000 || request.at>now()) return;
    lastId=request.id;
    const status = (state,reason) => rt.status({localVoiceRequest:{
      id:request.id,engine:request.engine,action:request.action,state,reason,at:new Date(now()).toISOString()
    }});
    pending=true;
    status('running');
    Promise.resolve().then(() => rt.voice.applyServiceRequest(request)).then(
      () => status('done'), error => status('error',error instanceof VoiceLabError?'configuration'
        : error?.voiceCode==='TTS_MEMORY_PRESSURE'?'memory'
        : error?.voiceCode==='TTS_NATIVE_CRASH'?'crash'
        : error?.statusCode===504?'timeout':'worker')
    ).finally(() => {pending=false;});
  };
}
function readConfig(file) {
  try {
    if (fs.statSync(file).size <= 256 * 1024) return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {}
  return null;
}
function localPath(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}|[\x00-\x1f]/.test(value)
    && (process.platform !== 'win32' || /^[a-zA-Z]:[\\/][^:]*$/.test(value));
}
function installed(file, directory = false) {
  if (!localPath(file)) return false;
  try {
    const stat = fs.statSync(file);
    return directory ? stat.isDirectory() : stat.isFile() && stat.size > 0;
  } catch { return false; }
}
function gptEndpoint(endpoint = 'http://127.0.0.1:9880/tts') {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
      && url.pathname === '/tts' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
function hasProfile(ref) {
  const file = ref?.referenceAudio;
  if (typeof file !== 'string' || !file.trim() || typeof ref?.referenceText !== 'string' || !ref.referenceText.trim()) return false;
  // Existing GPT installations can name a reference relative to the engine's own working directory.
  return path.isAbsolute(file) ? installed(file) : !/^\w+:|[\x00-\x1f]/.test(file);
}
function references(rows, gpt) {
  const refs = new Map();
  if (!Array.isArray(rows)) return refs;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !idPattern.test(row.id) || refs.has(row.id)
        || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 80
        || !installed(row.path) || path.extname(row.path).toLowerCase() !== '.wav') continue;
    if (gpt && (row.id === 'profile' || !languages.includes(row.language) || typeof row.text !== 'string'
        || !row.text.trim() || row.text.length > 1000)) continue;
    refs.set(row.id, row);
  }
  return refs;
}
const requiredModelFiles = ['cosyvoice3.yaml', 'llm.pt', 'flow.pt', 'hift.pt', 'campplus.onnx',
  'speech_tokenizer_v3.onnx', 'CosyVoice-BlankEN/config.json', 'CosyVoice-BlankEN/model.safetensors'];
function cosySetupIssue(cfg) {
  if (!cfg || cfg.enabled === false) return '请在下方接入 CosyVoice 3 并保存引擎位置。';
  if (!installed(cfg.python)) return '请选择本机 CosyVoice 环境里的 Python 解释器。';
  if (!installed(cfg.sourceRoot,true) || !installed(path.join(cfg.sourceRoot,'cosyvoice/cli/cosyvoice.py')))
    return '源码目录应包含 cosyvoice/cli/cosyvoice.py。';
  if (!installed(path.join(cfg.sourceRoot,'third_party/Matcha-TTS/matcha'),true)) return '源码缺少 Matcha-TTS 子模块。';
  if (!installed(cfg.modelDir,true)) return '请选择含 cosyvoice3.yaml 的本机模型目录。';
  const missing = requiredModelFiles.find(name=>!installed(path.join(cfg.modelDir,name)));
  if (missing) return '模型目录缺少 ' + missing + '。';
  if (cfg.packageDir !== undefined && !installed(cfg.packageDir,true)) return '请检查额外 Python 包目录。';
  if (cfg.cacheDir !== undefined && !localPath(cfg.cacheDir)) return '缓存目录应为本机绝对路径。';
  if (cfg.device !== undefined && !['auto','cpu','cuda'].includes(cfg.device)) return '请选择自动、CPU 或 CUDA。';
  return '';
}
function engineView(id, label, refs, reason) {
  return {id, label, available: !reason, languages: [...languages],
    references: Array.from(refs.values(), ({id, label}) => ({id, label})), ...(reason ? {reason} : {})};
}

export function indexSetupIssue(cfg) {
  if (!cfg || cfg.enabled === false) return '请先接入本机 IndexTTS 2.5。';
  if (!installed(cfg.python)) return '请选择安装了 IndexTTS 2.5 和 CUDA 版 PyTorch 的 Python。';
  if (!installed(cfg.sourceRoot,true) || !installed(path.join(cfg.sourceRoot,'indextts/infer_v2_5.py')))
    return '请选择含 indextts/infer_v2_5.py 的 IndexTTS 2.5 源码目录。';
  if (!installed(cfg.modelDir,true)) return '请选择 IndexTTS 2.5 权重目录。';
  const files = ['config.yaml','gpt.pth','s2mel.pth','codec.pth','feat1.pt','feat2.pt','wav2vec2bert_stats.pt',
    'multilingual_zh_ja_yue_char_del.tiktoken','hf_cache/w2v-bert-2.0/config.json','hf_cache/w2v-bert-2.0/preprocessor_config.json',
    'hf_cache/w2v-bert-2.0/model.safetensors','hf_cache/campplus_cn_common.bin','hf_cache/bigvgan/config.json','hf_cache/bigvgan/bigvgan_generator.pt'];
  const missing = files.find(name => !installed(path.join(cfg.modelDir,name)));
  return missing ? 'IndexTTS 2.5 权重目录缺少 '+missing+'。请按依赖说明补齐。' : '';
}

export class VoiceLab {
  constructor({paths, settings = () => ({}), voiceConfig, fetcher = fetch, renderCosy = renderCosyPreview}) {
    this.paths = paths;
    this.settings = settings;
    this.voiceConfig = voiceConfig ?? (() => readConfig(paths.deployment)?.voice);
    this.fetcher = fetcher;
    this.renderCosy = renderCosy;
    this.busy = false;
  }
  catalog() {
    const dir = safePath(this.paths.admin, 'voice');
    const cfg = readConfig(safePath(dir, 'preview-engines.json')) ?? {};
    const voice = this.voiceConfig();
    const registered = references(cfg.gptReferences, true);
    const gptRefs = new Map();
    const gptProfilesEnabled = cfg.gptProfilesEnabled !== false;
    if (gptProfilesEnabled && (hasProfile(voice) || styles.some(style => hasProfile(voice?.profiles?.[style])))) {
      gptRefs.set('profile', {id:'profile', label:'跟随所选语气'});
    }
    for (const [id, ref] of registered) gptRefs.set(id, ref);
    const cosyRefs = references(cfg.cosyvoice3?.references, false);
    const localEngines = {[cosyId]:cfg.cosyvoice3 && {...cfg.cosyvoice3,engine:cosyId},
      [indexId]:cfg[indexId] && {...cfg[indexId],engine:indexId,device:'cuda'}};
    const engines = [
      engineView(gptId, 'GPT-SoVITS', gptRefs,
        !voice?.enabled || !gptEndpoint(voice.endpoint) ? '请先配置本机 GPT-SoVITS 的 /tts 接口。'
        : !gptRefs.size ? '请配置可用的参考音和逐字转写。' : ''),
      engineView(cosyId, 'CosyVoice 3', cosyRefs,
        cosySetupIssue(cfg.cosyvoice3) || (!cosyRefs.size ? '请在下方添加一段可用的参考录音。' : '')),
    ];
    engines.push(engineView(indexId, 'IndexTTS 2.5', cosyRefs,
      indexSetupIssue(localEngines[indexId]) || (!cosyRefs.size ? '请在下方添加一段参考录音。' : '')));
    const defaultFile = safePath(dir, 'preview-default.json');
    const saved = readConfig(defaultFile);
    // An unreadable preference must not silently select the first installed speaker.
    const invalidDefault = fs.existsSync(defaultFile) && (!saved || !engineIds.includes(saved.engine));
    const sharedDefault = Boolean(invalidDefault || saved && Object.hasOwn(saved, 'reference'));
    const available = engines.filter(e => e.available);
    const preferred = available.find(e => e.id === saved?.engine);
    // An explicit pair belongs to a particular voice. Its loss must never borrow another voice.
    const preview = preferred ?? (sharedDefault ? null : available[0]);
    const defaultEngine = preview?.id ?? null;
    const defaultReference = sharedDefault
      ? preview?.references.find(ref => ref.id === saved?.reference)?.id ?? null
      : preview?.references[0]?.id ?? null;
    // Pre-existing preview-only preferences did not authorize a change to QQ.
    const chat = sharedDefault ? (defaultReference ? preview : null) : available.find(engine => engine.id !== indexId);
    const chatEngine = chat?.id ?? null;
    const chatReference = sharedDefault ? defaultReference : chat?.references[0]?.id ?? null;
    return {engines, defaultEngine, defaultReference, sharedDefault, chatEngine, chatReference, savedEngine:saved?.engine,
      defaultFile, voice, gptProfilesEnabled, cosy: cfg.cosyvoice3, localEngines, gptRefs, cosyRefs};
  }
  snapshot() {
    const {engines, defaultEngine, defaultReference, sharedDefault, chatEngine, chatReference, savedEngine} = this.catalog();
    const settings = this.settings() ?? {};
    const speeds = Object.fromEntries(engineIds.map(id => [id, baseSpeed(settings, id)]));
    return {engines, defaultEngine, defaultReference, sharedDefault, chatEngine, chatReference, speeds, savedEngine:sharedDefault && engineIds.includes(savedEngine)?savedEngine:null};
  }
  saveDefault(engine, reference) {
    if (!engineIds.includes(engine)) throw new VoiceLabError(400, '请选择一个本地试听引擎。');
    const {engines, defaultFile, sharedDefault} = this.catalog();
    const selected = engines.find(row => row.id === engine && row.available);
    if (!selected) throw new VoiceLabError(409, '可用引擎已变化，请刷新后再选择。');
    if (reference === undefined && sharedDefault) throw new VoiceLabError(409, '请刷新控制台并一起选择聊天参考音。');
    if (reference !== undefined && !selected.references.some(ref => ref.id === reference)) {
      throw new VoiceLabError(409, '参考音已变更，请刷新后重新选择。');
    }
    try {
      fs.mkdirSync(path.dirname(defaultFile), {recursive:true});
      atomicJson(defaultFile, {engine, reference});
    } catch { throw new VoiceLabError(500, '无法保存本机试听偏好，请检查管理目录。'); }
    return this.snapshot();
  }
  async preview(input, {signal} = {}) {
    const state = this.catalog();
    if (!state.engines.some(engine => engine.available)) throw new VoiceLabError(503, '还没有配置可用的本机试听引擎。');
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k =>
        !['engine','reference','language','text','style','speed'].includes(k))) throw new VoiceLabError(400, '试听参数无效。');
    const {text, language: choice = 'auto'} = input;
    if (typeof text !== 'string' || !text.trim() || text.length > 120 || /https?:\/\/|\[.*\]|```|<\||\|>|[\x00-\x08\x0b-\x1f]/i.test(text)
        || !(choice === 'auto' || languages.includes(choice))) throw new VoiceLabError(400, '请填写 1–120 字纯台词，并选择支持的语言。');
    const language = choice === 'auto' ? resolveVoiceLanguage(text) : choice;
    const legacy = !['engine','reference','language'].some(k => Object.hasOwn(input, k));
    const id = input.engine === undefined ? (legacy ? gptId : state.defaultEngine) : input.engine;
    const engine = state.engines.find(row => row.id === id);
    if (!engine) throw new VoiceLabError(400, '未知的试听引擎。');
    if (!engine.available) throw new VoiceLabError(503, engine.reason);
    const style = input.style ?? (id === gptId ? 'warm' : 'reference');
    const speed = input.speed ?? (id === gptId ? this.settings()?.ttsSpeed ?? state.voice.parameters?.speed_factor ?? 1
      : baseSpeed(this.settings() ?? {}, id));
    if (!['reference',...styles].includes(style) || !Number.isFinite(speed) || speed < .8 || speed > 1.2)
      throw new VoiceLabError(400, '请选择可用的语气与 0.8–1.2 倍语速。');
    const refs = id === gptId ? state.gptRefs : state.cosyRefs;
    const selectedId = input.reference === undefined
      ? (id === state.defaultEngine && !legacy ? state.defaultReference : refs.keys().next().value) : input.reference;
    const ref = refs.get(selectedId);
    if (!ref) throw new VoiceLabError(400, '参考音已变更，请刷新后重新选择。');
    if (id === gptId && selectedId === 'profile' && !hasProfile(state.voice.profiles?.[style] ?? state.voice)) {
      throw new VoiceLabError(409, '此语气的参考音或转写不可用，请选择其他语气或参考音。');
    }
    if (this.busy) throw new VoiceLabError(409, '上一段语音仍在生成。');
    this.busy = true;
    try {
      signal?.throwIfAborted();
      if (id !== gptId) return await this.renderCosy(state.localEngines[id], {text, language, referencePath:ref.path, style, speed, signal});
      return await this.gptPreview(state.voice, ref, {text, style, language, speed, signal, ignoreProfiles:!state.gptProfilesEnabled});
    } catch (err) {
      if (err instanceof VoiceLabError || Number.isInteger(err?.statusCode) && err?.name === 'CosyPreviewError') throw err;
      if (signal?.aborted) throw new VoiceLabError(409, '本次试听已取消。');
      if (id === gptId) {
        const code = voiceFailureCode(err);
        if (code === 'TTS_UNAVAILABLE') throw new VoiceLabError(503, '无法连接 GPT-SoVITS，请先启动本机服务。');
        if (code === 'TTS_TIMEOUT') throw new VoiceLabError(504, 'GPT-SoVITS 生成超时，请缩短台词后再试。');
      }
      throw new VoiceLabError(502, engine.label + ' 生成试听失败，请检查本机引擎和参考音。');
    } finally { this.busy = false; }
  }
  async gptPreview(voice, ref, {text, style, language, speed, signal, ignoreProfiles}) {
    const config = {...voice, parameters:{...voice.parameters, speed_factor:speed}};
    const {audio} = await new VoiceAdapter(config, {fetcher:this.fetcher}).synthesize(text, {
      style, signal, language, ignoreProfiles, registeredReference:ref.id === 'profile' ? undefined : ref,
    });
    return audio;
  }
}
