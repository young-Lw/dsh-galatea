import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {atomicJson} from '../packages/dsh-social-runtime/store.mjs';
import {connectionPath,ensureOneBotPrivateDirectory} from '../packages/dsh-social-runtime/onebot-private.mjs';

const STATUS='onebot-status.json';
const codes=new Set(['CONNECT_FAILED','AUTH_FAILED','IDENTITY_MISMATCH','IDENTITY_UNAVAILABLE','CONNECTION_CLOSED','REQUEST_TIMEOUT','CONFIG_INVALID','SEND_UNKNOWN','SEND_REJECTED']);
export class OneBotConfigError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const read=(file,limit=65536)=>{
 try {const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>limit)return null;return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{return null;}
};
const iso=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT/.test(value)&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const ACCESS_DEFAULTS=Object.freeze({dmPolicy:'admin',allowFrom:Object.freeze([]),groupPolicy:'allowlist',groupAllowFrom:Object.freeze([])});
function accessPolicies(raw={}){
 const result={};
 for(const [key,allowed]of [['dmPolicy',['admin','open','disabled']],['groupPolicy',['allowlist','open','disabled']]]){
  const value=raw[key]===undefined?ACCESS_DEFAULTS[key]:raw[key];
  if(!allowed.includes(value))throw new OneBotConfigError('QQ 私聊或群聊范围设置不正确');
  result[key]=value;
 }
 for(const key of ['allowFrom','groupAllowFrom']){
  const values=raw[key]===undefined?[]:raw[key];
  if(!Array.isArray(values)||values.length>1000||values.some(v=>!['string','number'].includes(typeof v)||! /^[1-9]\d{4,14}$/.test(String(v))))
   throw new OneBotConfigError('QQ 号与群号只接受 5 至 15 位数字，每组最多 1000 个');
  result[key]=[...new Set(values.map(String))];
 }
 return result;
}
function safeUrl(value){
 if(typeof value!=='string'||value.length>2048||/[\u0000-\u0020\u007f]/.test(value))throw new OneBotConfigError('OneBot 地址格式不正确');
 let u;try{u=new URL(value);}catch{throw new OneBotConfigError('请填写完整的 ws:// 或 wss:// 地址');}
 if(!['ws:','wss:'].includes(u.protocol)||!u.hostname||u.username||u.password||u.hash||u.search)
  throw new OneBotConfigError('OneBot 地址只能使用 ws/wss；令牌请填写在独立输入框，不放入地址');
 return u.href;
}
function config(admin){
 const raw=read(connectionPath(admin));
 if(!raw)return {exists:fs.existsSync(connectionPath(admin)),valid:false,enabled:false,url:'',hasToken:false,revision:'',...ACCESS_DEFAULTS};
 try {
  const url=safeUrl(raw.url);
  if(raw.version!==1||typeof raw.enabled!=='boolean'||typeof raw.accessToken!=='string'||raw.accessToken.length>4096||/[\r\n\u0000]/.test(raw.accessToken)||typeof raw.revision!=='string'||!/^[a-f0-9-]{36}$/.test(raw.revision))throw Error();
  return {exists:true,valid:true,enabled:raw.enabled,url,hasToken:!!raw.accessToken,revision:raw.revision,...accessPolicies(raw)};
 }catch{return {exists:true,valid:false,enabled:false,url:'',hasToken:false,revision:'',...ACCESS_DEFAULTS};}
}

export function oneBotView(admin,{now=Date.now()}={}){
 const c=config(admin),raw=read(path.join(admin,STATUS))??{},updatedAt=iso(raw.updatedAt),fresh=!!updatedAt&&now-Date.parse(updatedAt)>=-5000&&now-Date.parse(updatedAt)<=30000;
 const applied=c.valid&&raw.configRevision===c.revision;
 const transport=['connected','connecting','disconnected','disabled'].includes(raw.transport)?raw.transport:'unknown';
 const stoppedAt=iso(raw.stoppedAt),selfId=/^[1-9]\d{4,14}$/.test(String(raw.selfId??''))?String(raw.selfId):null;
 const identityVerified=raw.identityVerified===true&&selfId!==null;
 return {configuration:c,connection:{fresh,applied,ready:c.enabled&&fresh&&applied&&!stoppedAt&&transport==='connected'&&identityVerified,
  transport:fresh&&!stoppedAt?transport:'unknown',identityVerified:c.enabled&&applied&&fresh&&!stoppedAt&&identityVerified,selfId,
  updatedAt,startedAt:iso(raw.startedAt),stoppedAt,lastEventAt:iso(raw.lastEventAt),lastSendConfirmedAt:iso(raw.lastSendConfirmedAt),
  errorCode:codes.has(raw.errorCode)?raw.errorCode:null}};
}

export function saveOneBot(admin,input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['enabled','url','accessToken','clearToken','revision','dmPolicy','allowFrom','groupPolicy','groupAllowFrom'].includes(k)))throw new OneBotConfigError('OneBot 设置包含不支持的字段');
 const prior=config(admin);
 if(prior.exists&&!prior.valid)throw new OneBotConfigError('OneBot 配置文件不可读，请先检查本机配置，未覆盖原文件',409);
 if(input.revision!==prior.revision)throw new OneBotConfigError('OneBot 设置已经改变，请重新读取后再保存',409);
 if(typeof input.enabled!=='boolean'||typeof input.clearToken!=='boolean'||typeof input.accessToken!=='string'||input.accessToken.length>4096||/[\r\n\u0000]/.test(input.accessToken))throw new OneBotConfigError('OneBot 开关或令牌格式不正确');
 if(input.clearToken&&input.accessToken)throw new OneBotConfigError('清除令牌与填写新令牌不能同时使用');
 const url=safeUrl(input.url),previous=prior.valid?read(connectionPath(admin)):null;
 if(prior.valid&&previous?.revision!==prior.revision)throw new OneBotConfigError('OneBot 设置已经改变，请重新读取后再保存',409);
 // Read the private value only on the server; it never appears in GET or save receipts.
 const access=accessPolicies({...prior,...input});
 const next={version:1,enabled:input.enabled,url,accessToken:input.clearToken?'':input.accessToken||previous?.accessToken||'',revision:crypto.randomUUID(),...access};
 ensureOneBotPrivateDirectory(admin);
 atomicJson(connectionPath(admin),next);
 return oneBotView(admin);
}
