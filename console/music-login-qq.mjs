import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';

const worker=fileURLToPath(new URL('./music-login-qq.py',import.meta.url));
const endpoint='https://u.y.qq.com/cgi-bin/musicu.fcg';
const mid=/^[A-Za-z0-9]{14}$/;
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,allowed)=>plain(v)&&Object.keys(v).every(k=>allowed.includes(k));
const errors={
  MUSIC_LOGIN_UNAVAILABLE:'QQ 音乐连接暂不可用，请稍后在本机重试',
  MUSIC_LOGIN_DEPENDENCY:'QQ 音乐扫码依赖尚未安装，请按安装说明配置本机 Python 环境',
  MUSIC_LOGIN_EXPIRED:'QQ 音乐登录已过期，请在本机重新扫码',
  MUSIC_RATE_LIMITED:'QQ 音乐操作频繁，请稍后再试',
  MUSIC_LOGIN_REQUEST_REJECTED:'QQ 音乐账号请求超出允许范围',
};
const loginStages=new Set(['qr_request','qr_poll','check_sig','oauth_authorize','music_exchange','account_check']);
const diagnosticValues={
  checkpoint:new Set(['request_validated','response_headers','body_checked','callback_checked','code_parsed']),
  failureKind:new Set(['request_guard','network','response_guard','sdk_parse']),
  responseKind:new Set(['empty','html','json','other']),
  callbackState:new Set(['absent','expected','rejected']),
  callbackReason:new Set(['malformed_url','unexpected_route','scheme_mismatch','userinfo_present','invalid_port',
    'port_mismatch','host_mismatch','path_mismatch','fragment_present','length_exceeded']),
  oauthResult:new Set(['single_code','missing_code','duplicate_code','explicit_scope_error','explicit_denial','other_error','unknown']),
};
const qqConnectFailures=new Set(['invalid_request','invalid_redirect','invalid_application','session_invalid',
  'signature_invalid','permission_denied','rate_limited','service_error','app_exchange_forbidden','authorization_code_failed','unknown']);
function diagnosticHostname(value){
  if(typeof value!=='string'||value.length>254||/[^A-Za-z0-9.-]/.test(value))return undefined;
  const host=value.toLowerCase(),name=host.endsWith('.')?host.slice(0,-1):host,labels=name.split('.');
  // A numeric last label (including hexadecimal IP notation) is not a DNS host here.
  if(name.length>253||labels.length<2||/^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels.at(-1))||
    labels.some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return undefined;
  return host;
}
export function sanitizeQQDiagnostic(value){
  if(!plain(value))return undefined;
  const result={};
  for(const [key,allowed]of Object.entries(diagnosticValues))if(Object.hasOwn(value,key)&&allowed.has(value[key]))result[key]=value[key];
  if(result.callbackState==='rejected'){
    const host=Object.hasOwn(value,'callbackHost')?diagnosticHostname(value.callbackHost):undefined;
    if(host)result.callbackHost=host;
    for(const key of ['hasAuthorizationCode','hasOAuthError'])if(Object.hasOwn(value,key)&&typeof value[key]==='boolean')result[key]=value[key];
  }else delete result.callbackReason;
  if(Object.hasOwn(value,'httpStatus')&&Number.isInteger(value.httpStatus)&&value.httpStatus>=100&&value.httpStatus<=599)result.httpStatus=value.httpStatus;
  if(result.callbackState==='rejected'&&result.callbackReason==='host_mismatch'&&result.callbackHost==='graph.qq.com'&&
    result.hasAuthorizationCode===false&&result.hasOAuthError===true&&[301,302,303,307,308].includes(result.httpStatus)&&
    Object.hasOwn(value,'qqConnectFailure')&&qqConnectFailures.has(value.qqConnectFailure))result.qqConnectFailure=value.qqConnectFailure;
  return Object.keys(result).length?result:undefined;
}
const fail=(code='MUSIC_LOGIN_UNAVAILABLE',stage,diagnostic)=>{
  const safeCode=Object.hasOwn(errors,code)?code:'MUSIC_LOGIN_UNAVAILABLE';
  const safeDiagnostic=stage==='oauth_authorize'?sanitizeQQDiagnostic(diagnostic):undefined;
  return Object.assign(Error(errors[safeCode]),{code:safeCode,...(loginStages.has(stage)?{stage}:{}),...(safeDiagnostic?{diagnostic:safeDiagnostic}:{})});
};
const strings=['openid','refresh_token','access_token','musickey','unionid','str_musicid','refresh_key','encrypt_uin'];
const integers=['expired_at','musicid','musickey_create_time','key_expires_in','first_login','bind_account_type','need_refresh_key_in','login_type'];
export function validateQQCredential(value){
  if(!keys(value,[...strings,...integers])||JSON.stringify(value).length>16384)throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  for(const k of strings)if(value[k]!==undefined&&(typeof value[k]!=='string'||value[k].length>4096||/[\x00-\x20\x7f;,"\\]/.test(value[k])))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  for(const k of integers)if(value[k]!==undefined&&(!Number.isSafeInteger(value[k])||value[k]<0))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  if(!value.musickey||!Number.isSafeInteger(value.musicid)||value.musicid<=0||value.login_type!==2||
    !/^[A-Za-z0-9*._~+/=:%!$@?-]{1,4096}$/.test(value.musickey)||
    (value.str_musicid&&!/^\d{1,16}$/.test(value.str_musicid)))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  return structuredClone(value);
}

// Validation happens before creating a worker; the worker validates independently.
export function validateQQMusicRequest(url,options={}){
  if(url!==endpoint||!keys(options,['method','headers','body'])||options.method!=='POST'||typeof options.body!=='string'||Buffer.byteLength(options.body)>16384)throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  const headers=options.headers??{},names=new Set();
  if(!plain(headers))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  for(const [key,value]of Object.entries(headers)){
    const lower=key.toLowerCase();
    if(names.has(lower)||!['referer','content-type'].includes(lower)||value!==(lower==='referer'?'https://y.qq.com/':'application/json'))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
    names.add(lower);
  }
  let body;try{body=JSON.parse(options.body);}catch{throw fail('MUSIC_LOGIN_REQUEST_REJECTED');}
  if(!keys(body,['comm','req_0'])||!keys(body.comm,['ct','cv','format','uin','g_tk','platform'])||!keys(body.req_0,['module','method','param']))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  // Do not accept a caller-supplied identity, token or alternative client profile.
  const expected={ct:24,cv:4747474,format:'json',uin:0,g_tk:5381,platform:'yqq.json'};
  if(JSON.stringify(Object.entries(body.comm).sort())!==JSON.stringify(Object.entries(expected).sort()))throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  const {module,method,param:p}=body.req_0;
  const id=v=>typeof v==='string'&&mid.test(v);
  let allowed=false;
  if(module==='music.trackInfo.UniformRuleCtrl'&&method==='CgiGetTrackInfo')allowed=keys(p,['ctx','client','mids','types','modify_stamp'])&&p.ctx===0&&p.client===1&&Array.isArray(p.mids)&&p.mids.length>=1&&p.mids.length<=5&&p.mids.every(id)&&['types','modify_stamp'].every(k=>Array.isArray(p[k])&&p[k].length===p.mids.length&&p[k].every(v=>v===0));
  if(module==='music.musichallSong.OtherVersionServer'&&method==='GetOtherVersionSongs')allowed=keys(p,['songmid'])&&id(p.songmid);
  if(module==='music.vkey.GetVkey'&&method==='UrlGetVkey')allowed=keys(p,['uin','filename','guid','songmid','songtype','ctx'])&&p.uin==='0'&&p.guid==='9029678333'&&p.ctx===0&&Array.isArray(p.songmid)&&p.songmid.length===1&&id(p.songmid[0])&&Array.isArray(p.songtype)&&p.songtype.length===1&&p.songtype[0]===0&&Array.isArray(p.filename)&&p.filename.length===1&&/^M500[A-Za-z0-9]{14}\.mp3$/.test(p.filename[0]);
  if(!allowed)throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  return structuredClone(body);
}

function validSession(session,now){
  if(!keys(session,['version','qrsig','expiresAt'])||session.version!==1||typeof session.qrsig!=='string'||
    !/^[A-Za-z0-9*._~+/=-]{16,1024}$/.test(session.qrsig)||!Number.isSafeInteger(session.expiresAt)||session.expiresAt>now+181000)throw fail('MUSIC_LOGIN_REQUEST_REJECTED');
  return structuredClone(session);
}

function runWorker(python,payload){
  return new Promise((resolve,reject)=>{
    const child=execFile(python,['-I','-B',worker],{windowsHide:true,shell:false,timeout:50000,maxBuffer:3*1024*1024,encoding:'utf8'},(error,stdout)=>{
      if(error)return reject(fail(error.code==='ENOENT'?'MUSIC_LOGIN_DEPENDENCY':'MUSIC_LOGIN_UNAVAILABLE'));
      let result;try{result=JSON.parse(stdout);}catch{return reject(fail());}
      if(result?.error)return reject(fail(result.error,result.stage,result.diagnostic));
      resolve(result);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(payload));
  });
}

export class QQMusicLogin{
  constructor({admin,python,execute,now=Date.now}={}){
    this.python=python||(admin?path.join(admin,'external-engines','music-accounts',process.platform==='win32'?'Scripts/python.exe':'bin/python'):null);
    this.execute=execute??(payload=>{if(!this.python)throw fail('MUSIC_LOGIN_DEPENDENCY');return runWorker(this.python,payload);});
    this.now=now;
  }
  async call(payload){
    try{const r=await this.execute(payload);if(r?.error)throw fail(r.error,r.stage,r.diagnostic);return r;}
    catch(e){throw fail(e?.code,e?.stage,e?.diagnostic);}// Only fixed diagnostics; never SDK stderr, URLs or credentials.
  }
  async start(){
    const r=await this.call({action:'start'}),session=validSession(r?.session,this.now());
    if(typeof r.qrPng!=='string'||r.qrPng.length>180000||!/^[A-Za-z0-9+/]+={0,2}$/.test(r.qrPng))throw fail('MUSIC_LOGIN_UNAVAILABLE','qr_request');
    const qrPng=Buffer.from(r.qrPng,'base64');
    if(qrPng.length<24||qrPng.length>128*1024||!qrPng.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||session.expiresAt<=this.now())throw fail('MUSIC_LOGIN_UNAVAILABLE','qr_request');
    return {session,qrPng,expiresAt:session.expiresAt};
  }
  async poll(session){
    const safe=validSession(session,this.now());
    if(safe.expiresAt<=this.now())return {state:'expired'};
    const r=await this.call({action:'poll',session:safe});
    if(!['waiting','confirm','expired','authorized'].includes(r?.state))throw fail('MUSIC_LOGIN_UNAVAILABLE','qr_poll');
    if(r.state!=='authorized')return {state:r.state};
    try{return {state:r.state,credential:validateQQCredential(r.credential)};}
    catch(e){throw fail(e?.code,'music_exchange');}
  }
  async check(credential){
    const safe=validateQQCredential(credential),r=await this.call({action:'check',credential:safe});
    if(!['connected','expired'].includes(r?.state))throw fail('MUSIC_LOGIN_UNAVAILABLE','account_check');
    return r.state==='expired'?{state:'expired'}:{state:'connected',accountLabel:'QQ音乐 · **'+String(safe.musicid).slice(-4)};
  }
  async requestJson(url,options,credential){
    const body=validateQQMusicRequest(url,options),safe=validateQQCredential(credential);
    const r=await this.call({action:'request',body,credential:safe});
    if(!plain(r?.data))throw fail();
    return r.data;
  }
}
export const createQQMusicLogin=options=>new QQMusicLogin(options);
