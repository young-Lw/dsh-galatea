import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

const runtimePackage = 'dsh-social-runtime';
const serviceNames = ['qq', 'tts', 'asr'];
const reserved = ['DSH_HOME','NODE_OPTIONS','NODE_PATH','NODE_EXTRA_CA_CERTS','PATH'];
const safePort = value => Number.isInteger(value) && value > 0 && value <= 65535;
const localHealth = value => {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password ||
      !safePort(Number(url.port)) || url.search || url.hash) throw Error('服务健康地址须使用 127.0.0.1 和显式端口');
  return url.toString();
};
const exists = pathname => fs.lstatSync(pathname, {throwIfNoEntry:false});

function keys(value, allowed, message) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).some(key => !allowed.includes(key))) throw Error(message);
}

function settingsFile(filename, canonical) {
  const file = canonical(filename, false);
  if (fs.statSync(file).size > 32768) throw Error('控制台宿主配置过大');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

export function installedConsoleHost({deployment, root, admin, input, canonical}) {
  const moduleDir = path.dirname(deployment), dependencies = path.dirname(moduleDir);
  const profileDir = path.dirname(dependencies), profiles = path.dirname(profileDir);
  if (path.basename(moduleDir) !== runtimePackage || path.basename(dependencies) !== 'node_modules' ||
      path.basename(profiles) !== 'profiles') return null;
  const profile = path.basename(profileDir), home = path.dirname(profiles);
  const marker = path.join(profileDir, 'social-local-candidate.json');
  if (!exists(marker)) return null;
  const identity = settingsFile(marker, canonical);
  if (identity.kind !== 'isolated-social-local-candidate' || identity.format !== 1 ||
      identity.profile !== profile || identity.root !== root || identity.adminRoot !== admin ||
      identity.ownerQQ !== input.ownerQQ || identity.botQQ !== input.botQQ) throw Error('控制台与独立 DSH 安装身份不一致');

  const filename = path.join(admin, 'console-host.json');
  const config = exists(filename) ? settingsFile(filename, canonical) : {};
  keys(config, ['dshPort','consolePort','services','art'], '无效的控制台宿主配置字段');
  const dshPort = config.dshPort ?? 3221;
  if (!safePort(dshPort)) throw Error('无效的 DSH 端口');
  const consolePort = config.consolePort ?? Number(process.env.SOCIAL_CONSOLE_PORT ?? 3210);
  if ((!safePort(consolePort) && !(consolePort === 0 && config.consolePort === undefined)) || consolePort === dshPort)
    throw Error('控制台端口须与 DSH 端口分开');
  const services = config.services ?? {};
  keys(services, serviceNames, '无效的受管服务配置');
  const endpoints = {dsh:'http://127.0.0.1:' + dshPort + '/'};
  const commands = {dsh:{executable:process.execPath,
    args:[path.join(home,'node_modules','@deepseek-ai','dsh','lib','bin.js'),'--profile',profile,'--host','127.0.0.1','--port',String(dshPort),'--no-open'],
    cwd:home, env:{DSH_HOME:home}, port:dshPort}};
  for (const [name, entry] of Object.entries(services)) {
    keys(entry, ['executable','args','cwd','health','env'], '无效的单项服务配置');
    if (!entry.executable || path.extname(entry.executable).toLowerCase() !== '.exe' ||
        (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.length > 64 ||
          entry.args.some(arg => typeof arg !== 'string' || arg.length > 4096 || /[\0\r\n]/.test(arg))))) throw Error('服务启动须提供本机 EXE 和参数数组');
    const executable = canonical(entry.executable, false);
    const cwd = entry.cwd ? canonical(entry.cwd, true) : path.dirname(executable);
    const env = entry.env ?? {};
    if (Array.isArray(env) || typeof env !== 'object' || Object.entries(env).some(([key,value]) =>
      !/^[A-Z_][A-Z0-9_]{0,40}$/i.test(key) || reserved.includes(key.toUpperCase()) ||
      typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value))) throw Error('无效的服务环境字段');
    const health=entry.health?localHealth(entry.health):null;
    if (name !== 'qq' && !health) throw Error('语音服务须提供本机健康地址');
    const port=health?Number(new URL(health).port):undefined;
    if (health) endpoints[name]=name==='qq'?port:health;
    commands[name] = {executable, args:entry.args ?? [], cwd, env, port};
  }
  const art = {};
  keys(config.art ?? {}, ['background','profile'], '无效的本机外观字段');
  for (const [key, filename] of Object.entries(config.art ?? {})) {
    if (!filename) continue;
    const suffix = key === 'background' ? '.jpg' : '.png';
    const file = canonical(filename, false);
    if (path.extname(file).toLowerCase() !== suffix || fs.statSync(file).size > 8*1024*1024)
      throw Error('控制台背景须为 JPG，头像须为 PNG，单图最多 8 MB');
    art['/art/' + key + suffix] = file;
  }
  return {standalone:true,managed:true,endpoints,commands,art,consolePort};
}

const localPortInUse = port => new Promise(resolve => {
  const socket = net.connect({host:'127.0.0.1',port});
  socket.setTimeout(500);
  socket.once('connect', () => {socket.destroy(); resolve(true);});
  socket.once('error', () => resolve(false));
  socket.once('timeout', () => {socket.destroy(); resolve(false);});
});

function failure(message) {
  return Object.assign(Error(message), {serviceStage:message});
}

// Only processes this console started can be stopped. A separately opened
// DSH or external engine is health-checked without assuming ownership of its PID.
export function localServiceController(config, {launch=spawn, occupied=localPortInUse}={}) {
  const children = new Map();
  const voice = ['tts','asr'].filter(name => Object.hasOwn(config.commands,name));
  let closing = false;
  async function start(name) {
    if (closing) throw failure('控制台正在关闭');
    const command = config.commands[name];
    if (!command || children.has(name)) return;
    if (name === 'dsh' && !exists(command.args[0])) throw failure('请先按安装手册安装独立 DSH 的 npm 依赖');
    if (command.port && await occupied(command.port)) throw failure('服务端口已由其他进程占用，可继续使用已启动的服务');
    if (closing || children.has(name)) return;
    const child = launch(command.executable, command.args, {cwd:command.cwd,windowsHide:true,
      stdio:'ignore',shell:false,env:{...process.env,...command.env}});
    children.set(name,child);
    const remove = () => {if (children.get(name) === child) children.delete(name);};
    child.once('close',remove);
    child.on('error',remove);
    try { await once(child,'spawn'); } catch { throw failure('无法启动已配置的本机服务'); }
  }
  async function stop(name) {
    const child = children.get(name);
    if (!child) return false;
    const timeout = AbortSignal.timeout(5000);
    const closed = once(child,'close',{signal:timeout});
    try {
      if (child.exitCode === null && child.signalCode === null && !child.kill()) {
        await Promise.race([closed, sleep(100)]);
        if (children.get(name) === child) throw failure('无法关闭该控制台启动的进程');
        return true;
      }
      await closed;
    } catch {
      throw failure('本机进程退出未确认，请检查服务状态');
    }
    return true;
  }
  async function command(action) {
    if (action === 'inspect') return {desktop:children.has('qq'),ttsProcess:children.has('tts'),asrProcess:children.has('asr')};
    if (action === 'start-dsh') return start('dsh');
    if (action === 'stop-dsh') {
      if (!await stop('dsh')) throw failure('该 DSH 由其他窗口启动，请从其启动窗口关闭');
      return;
    }
    if (action === 'start-asr') return start('asr');
    if (action === 'stop-asr') return stop('asr');
    if (action === 'start-napcat') return start('qq');
    if (action === 'stop-voice') return Promise.all(voice.map(stop));
    if (action === 'restart-voice') await Promise.all(voice.map(stop));
    if (action === 'start-voice' || action === 'restart-voice') return Promise.all(voice.map(start));
    throw failure('未知的服务操作');
  }
  return {command, async dispose() {
    closing = true;
    await Promise.allSettled([...children.keys()].filter(name => name !== 'qq').map(stop));
  }};
}
