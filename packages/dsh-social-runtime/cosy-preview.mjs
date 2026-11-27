import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readSongWav} from './song-wav.mjs';

const script = fileURLToPath(new URL('./cosy-preview.py', import.meta.url));
const languages = ['zh', 'ja', 'en'];
const maxBytes = 44 + 24000 * 2 * 30;
const error = (statusCode, message) => Object.assign(new Error(message), {name: 'CosyPreviewError', statusCode});
const localPath = value => typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}|[\u0000-\u001f]/.test(value);
const failures = {
  2: [400, '请填写所选语言的可朗读台词。'],
  3: [503, 'CosyVoice 3 环境或模型不完整，请检查 Python、权重和运行设备。'],
  4: [422, '参考音须为本机 WAV，时长 1–30 秒，采样率至少 16 kHz。'],
  5: [422, '日语汉字与平假名需要本地 pyopenjtalk 和词典。请配置词典或输入片假名。'],
  6: [422, '试听音频为空或超过 30 秒，请缩短台词再试听。'],
};

function runWorker(python, request, scratch, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-B', '-X', 'utf8', script], {
      cwd: scratch, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      env: {...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, PYTHONIOENCODING: 'utf-8'},
    });
    let failure, size = 0;
    const chunks = [];
    function stop(reason) {
      failure ??= reason;
      child.kill('SIGKILL');
    }
    const cancel = () => stop(error(409, '本次试听已取消。'));
    const timer = setTimeout(() => stop(error(504, 'CosyVoice 3 试听超时，请缩短台词或检查本机负载。')), 180000);
    timer.unref();
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    child.on('error', () => { failure ??= error(503, '无法启动 CosyVoice 3，请核对本机 Python 路径。'); });
    child.stdin.on('error', () => {}); // An early worker exit closes stdin first.
    child.stdout.on('data', bytes => {
      size += bytes.length;
      if (size > maxBytes) stop(error(...failures[6]));
      else chunks.push(bytes);
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (code !== 0) return reject(error(...(failures[code] ?? [502, 'CosyVoice 3 合成失败，请核对本机依赖和可用内存。'])));
      const audio = Buffer.concat(chunks);
      try {
        const wav = readSongWav(audio);
        if (wav.rate !== 24000 || wav.channels !== 1 || wav.seconds > 30) throw Error();
        resolve(audio);
      } catch { reject(error(502, 'CosyVoice 3 返回的试听音频无效。')); }
    });
    child.stdin.end(JSON.stringify(request), 'utf8');
  });
}

export async function renderCosyPreview(config, {text, language, referencePath, signal, chat = false}) {
  const limit = chat ? 160 : 120;
  if (typeof text !== 'string' || !text.trim() || text.length > limit || /<\||\|>/.test(text) || !languages.includes(language))
    throw error(400, `请填写所选语言的台词，单次最多 ${limit} 字。`);
  if (![config?.python,config?.sourceRoot,config?.modelDir].every(localPath)
      || [config.packageDir, config.cacheDir].some(value => value != null && !localPath(value))
      || !['cpu','cuda'].includes(config.device ?? 'cpu')) throw error(...failures[3]);
  if (!localPath(referencePath)) throw error(...failures[4]);
  if (signal?.aborted) throw error(409, '本次试听已取消。');
  const parent = config.cacheDir ?? os.tmpdir();
  await fs.mkdir(parent, {recursive: true, mode: 0o700});
  const scratch = await fs.mkdtemp(path.join(parent, 'cosy-preview-'));
  try {
    const request = {
      sourceRoot: config.sourceRoot, modelDir: config.modelDir, packageDir: config.packageDir,
      cacheDir: config.cacheDir ?? scratch, device: config.device ?? 'cpu',
      text: text.trim(), language, referencePath,
    };
    return await runWorker(config.python, request, scratch, signal);
  } finally {
    await fs.rm(scratch, {recursive: true, force: true, maxRetries: 3});
  }
}
