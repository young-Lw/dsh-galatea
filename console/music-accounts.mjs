import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {sanitizeQQDiagnostic} from './music-login-qq.mjs';
import {createNetEaseLoginBackend} from './music-login-netease.mjs';

const names={qq:'QQ 音乐',netease:'网易云音乐'},minute=60000;
const png=Buffer.from('89504e470d0a1a0a','hex');
const helper=fileURLToPath(new URL('./music-credential-vault.ps1',import.meta.url));
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const expired=e=>['ACCOUNT_EXPIRED','MUSIC_LOGIN_EXPIRED'].includes(e?.code);
const notices={unavailable:'平台暂时无法连接，请稍后再试；本地曲库仍可使用。',
  paused:'该音乐平台的账号连接已暂停。可以使用公开音源或本地曲库。',
  dependency:'扫码组件未安装完整，请查看本机账号接入说明。',
  storage:'本机账号保存失败，请重新连接；没有把登录结果记为成功。',
  expired:'登录已过期，请重新扫码。',cancelled:'本次连接已取消。',changed:'账号状态已变化，请重新选择版本。'};
const qqStages=Object.freeze({qr_request:'获取二维码',qr_poll:'确认扫码状态',check_sig:'交换 QQ 授权',oauth_authorize:'取得音乐授权',music_exchange:'建立音乐登录',account_check:'核验音乐账号'});
const callbackNotices=Object.freeze({
  malformed_url:'音乐授权回调地址格式无法解析',
  unexpected_route:'音乐授权响应来自未配置的回调阶段',
  scheme_mismatch:'音乐授权回调未使用 HTTPS',
  userinfo_present:'音乐授权回调包含不允许的用户信息',
  invalid_port:'音乐授权回调的端口格式无效',
  port_mismatch:'音乐授权回调使用了不允许的端口',
  host_mismatch:'音乐授权回调的主机与允许的主机不一致',
  path_mismatch:'音乐授权回调的路径与允许的路径不一致',
  fragment_present:'音乐授权回调包含不允许的地址片段',
  length_exceeded:'音乐授权回调地址超过允许的长度',
});
const qqConnectFailureLabels=Object.freeze({
  invalid_request:'授权请求参数有误',
  invalid_redirect:'腾讯判定回调地址无效',
  invalid_application:'应用标识无效或应用不可用',
  session_invalid:'登录态无效或已失效',
  signature_invalid:'登录签名或校验值不符',
  permission_denied:'授权权限不足或被拒绝',
  rate_limited:'请求受到频率限制',
  service_error:'授权服务异常',
  app_exchange_forbidden:'应用无权用当前登录态换取授权码或令牌',
  authorization_code_failed:'授权服务未能生成或取得授权码',
  unknown:'未知',
});
function failureDiagnostic(provider,error){
  return provider==='qq'&&error?.stage==='oauth_authorize'?sanitizeQQDiagnostic(error.diagnostic):undefined;
}
function callbackDetails(diagnostic){
  const {callbackHost,hasAuthorizationCode,hasOAuthError,qqConnectFailure}=diagnostic;
  if(!callbackHost&&hasAuthorizationCode===undefined&&hasOAuthError===undefined)return '';
  const presence=value=>value===undefined?'未核实':value?'存在':'未见';
  const host=callbackHost?'回跳主机 '+callbackHost:'回跳主机未识别';
  const category=qqConnectFailure?' · 腾讯授权错误类别为'+qqConnectFailureLabels[qqConnectFailure]:'';
  return '（'+host+' · 授权码字段'+presence(hasAuthorizationCode)+' · OAuth 错误字段'+presence(hasOAuthError)+category+'）';
}
function failureNotice(provider,error,kind){
  if(kind!=='unavailable'||provider!=='qq'||typeof error?.stage!=='string'||!Object.hasOwn(qqStages,error.stage))return notices[kind];
  const d=failureDiagnostic(provider,error);
  if(d){
    let reason;
    if(d.oauthResult==='explicit_scope_error')reason='平台拒绝了当前授权范围，程序没有扩大权限';
    else if(d.oauthResult==='explicit_denial')reason='平台没有批准本次授权';
    else if(d.failureKind==='request_guard')reason='授权请求未通过本机接口校验';
    else if(d.failureKind==='network')reason='未能连接音乐授权服务';
    else if(d.callbackState==='rejected')reason=callbackNotices[d.callbackReason]??'平台回调与允许的音乐登录地址不一致';
    else if(d.httpStatus&&![200,302].includes(d.httpStatus))reason='授权服务返回异常状态（HTTP '+d.httpStatus+'）';
    else if(d.failureKind==='sdk_parse')reason=d.callbackState==='expected'?'已收到音乐授权回调，但未能解析完成':'平台已响应，但未取得可用的授权回调';
    else if(d.failureKind==='response_guard')reason='授权服务的返回未通过格式核验';
    if(reason)return 'QQ 音乐：'+reason+callbackDetails(d)+'；尚未完成绑定，本地曲库仍可使用。';
  }
  return 'QQ 音乐连接停在“'+qqStages[error.stage]+'”这一步，尚未完成绑定；本地曲库仍可使用。';
}
export class MusicAccountError extends Error{
  constructor(kind='unavailable',status=503){super(notices[kind]??notices.unavailable);this.status=status;this.code='MUSIC_ACCOUNT_'+kind.toUpperCase();}
}
function providerKey(provider){if(!Object.hasOwn(names,provider))throw new MusicAccountError('unavailable',400);return provider;}
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function bounded(value){const str=JSON.stringify(value);if(!plain(value)||Buffer.byteLength(str)>24000)throw new MusicAccountError('storage');return str;}
function ensurePrivateDirectory(directory){
  const absolute=path.resolve(directory);let cursor=path.parse(absolute).root;
  for(const component of absolute.slice(cursor.length).split(path.sep)){
    cursor=path.join(cursor,component);
    if(fs.existsSync(cursor)){const s=fs.lstatSync(cursor);if(!s.isDirectory()||s.isSymbolicLink())throw new MusicAccountError('storage');}
    else fs.mkdirSync(cursor,{mode:0o700});
  }
  if(fs.realpathSync.native(absolute)!==absolute)throw new MusicAccountError('storage');
}
export function createWindowsMusicVault({execute=execFile}={}){
  const call=(action,provider,bytes)=>new Promise((resolve,reject)=>{
    if(process.platform!=='win32')return reject(new MusicAccountError('storage'));
    let child;
    try{
      child=execute('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper],
        {windowsHide:true,shell:false,encoding:'utf8',timeout:15000,maxBuffer:128*1024},(error,stdout)=>{
          if(error||!/^[A-Za-z0-9+/]+={0,2}$/.test(stdout??''))return reject(new MusicAccountError('storage'));
          resolve(Buffer.from(stdout,'base64'));
        });
      child.stdin.on('error',()=>{});
      child.stdin.end(JSON.stringify({action,provider:providerKey(provider),data:bytes.toString('base64')}));
    }catch{child?.kill();reject(new MusicAccountError('storage'));}
  });
  return {seal:(provider,bytes)=>call('protect',provider,bytes),open:(provider,bytes)=>call('unprotect',provider,bytes)};
}

// This manager belongs to the maintenance console. Neither its methods nor its
// credential directory are registered as model tools or memory sources.
export class MusicAccounts{
  constructor({admin,backends={netease:createNetEaseLoginBackend({admin})},vault=createWindowsMusicVault(),now=Date.now}={}){
    this.directory=path.resolve(admin,'private','music-accounts');this.backends=backends;this.vault=vault;this.now=now;
    this.providers=Object.keys(names).filter(provider=>Object.hasOwn(backends,provider));
    this.records=new Map();this.sessions=new Map();this.epochs=new Map();this.loads=new Map();this.checks=new Map();this.lastStart=new Map();this.closed=false;
  }
  requireProvider(provider){
    providerKey(provider);
    if(!this.providers.includes(provider))throw new MusicAccountError('paused',409);
  }
  epoch(provider){return this.epochs.get(provider)??0;}
  advance(provider){const n=this.epoch(provider)+1;this.epochs.set(provider,n);return n;}
  file(provider){return path.join(this.directory,providerKey(provider)+'.dpapi');}
  assertEpoch(provider,epoch){if(this.closed||this.epoch(provider)!==epoch)throw new MusicAccountError('changed',409);}
  clearSession(provider){const old=this.sessions.get(provider);if(old?.qrPng)old.qrPng.fill(0);this.sessions.delete(provider);}
  async load(provider){
    this.requireProvider(provider);
    if(this.records.has(provider))return this.records.get(provider);
    if(this.loads.has(provider))return this.loads.get(provider);
    const epoch=this.epoch(provider);
    const work=(async()=>{
      let record={state:'disconnected'};
      try{
        const file=this.file(provider);
        if(fs.existsSync(file+'.pending'))throw Error();
        if(fs.existsSync(file)){
          ensurePrivateDirectory(this.directory);const stat=fs.lstatSync(file);
          if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)throw Error();
          const decrypted=await this.vault.open(provider,fs.readFileSync(file));
          try{record=JSON.parse(decrypted.toString('utf8'));}finally{decrypted.fill(0);}
          if(record.version!==1||record.provider!==provider||record.state!=='connected'||!plain(record.credential)||
             typeof record.accountLabel!=='string'||record.accountLabel.length>80||!Number.isFinite(record.verifiedAt))throw Error();
          bounded(record);
          // A previous process's successful check is not a current auth lease.
          record={...record,checkedInProcess:false};
        }
      }catch{record={state:'error',notice:notices.storage};}
      this.assertEpoch(provider,epoch);this.records.set(provider,record);return record;
    })();
    this.loads.set(provider,work);
    try{return await work;}finally{if(this.loads.get(provider)===work)this.loads.delete(provider);}
  }
  public(provider){
    const record=this.records.get(provider)??{state:'disconnected'},session=this.sessions.get(provider);
    if(session&&session.expiresAt<=this.now()){this.advance(provider);this.clearSession(provider);this.records.set(provider,{state:'expired',notice:'二维码已过期，请重新生成。'});return this.public(provider);}
    const row={provider,name:names[provider],state:session?.state??record.state};
    if(record.accountLabel)row.accountLabel=record.accountLabel;
    if(record.verifiedAt)row.verifiedAt=record.verifiedAt;
    if(record.notice)row.notice=record.notice;
    if(provider==='qq'&&record.state==='error'){
      const diagnostic=sanitizeQQDiagnostic(record.diagnostic);if(diagnostic)row.diagnostic=diagnostic;
    }
    if(session)Object.assign(row,{sessionId:session.id,expiresAt:session.expiresAt});
    return row;
  }
  async status(){for(const p of this.providers)await this.load(p);return {accounts:this.providers.map(p=>this.public(p))};}
  async start(provider){
    await this.load(provider);
    if(this.records.get(provider)?.state==='connected')throw new MusicAccountError('changed',409);
    if(this.records.get(provider)?.state==='error')this.disconnect(provider);
    if(this.now()-(this.lastStart.get(provider)??-Infinity)<5000)throw new MusicAccountError('unavailable',429);
    this.lastStart.set(provider,this.now());const epoch=this.advance(provider);this.clearSession(provider);
    try{
      const result=await this.backends[provider].start();this.assertEpoch(provider,epoch);
      if(!plain(result.session)||!Buffer.isBuffer(result.qrPng)||result.qrPng.length<24||result.qrPng.length>128*1024||
         !result.qrPng.subarray(0,8).equals(png)||!Number.isFinite(result.expiresAt)||result.expiresAt<=this.now()||result.expiresAt>this.now()+10*minute)throw Error();
      bounded(result.session);
      this.records.set(provider,{state:'disconnected'});
      this.sessions.set(provider,{id:crypto.randomUUID(),private:result.session,qrPng:result.qrPng,expiresAt:result.expiresAt,state:'waiting',epoch,nextPoll:0,busy:false});
      return this.public(provider);
    }catch(error){
      if(this.epoch(provider)!==epoch)throw new MusicAccountError('changed',409);
      const kind=/DEPENDENCY|SETUP_REQUIRED/.test(error?.code??'')?'dependency':'unavailable';
      const notice=failureNotice(provider,error,kind),diagnostic=failureDiagnostic(provider,error);this.records.set(provider,{state:'error',notice,...(diagnostic?{diagnostic}:{})});const safeError=new MusicAccountError(kind);safeError.message=notice;throw safeError;
    }
  }
  session(provider,id){this.requireProvider(provider);this.public(provider);const s=this.sessions.get(provider);if(!s||s.id!==id)throw new MusicAccountError('expired',410);return s;}
  assertSession(provider,session){this.public(provider);this.assertEpoch(provider,session.epoch);if(this.sessions.get(provider)!==session)throw new MusicAccountError('expired',410);}
  qr(provider,id){return Buffer.from(this.session(provider,id).qrPng);}
  async poll(provider,id){
    const session=this.session(provider,id);
    if(session.busy||this.now()<session.nextPoll)return this.public(provider);
    session.busy=true;session.nextPoll=this.now()+3000;
    try{
      const result=await this.backends[provider].poll(session.private);this.assertSession(provider,session);
      if(session.expiresAt<=this.now()){this.clearSession(provider);this.records.set(provider,{state:'expired',notice:notices.expired});return this.public(provider);}
      if(result?.state==='expired'){this.clearSession(provider);this.records.set(provider,{state:'expired',notice:'二维码已失效，请重新扫码。'});}
      else if(['waiting','confirm'].includes(result?.state))session.state=result.state;
      else if(result?.state==='authorized'){
        bounded(result.credential);
        const checked=await this.backends[provider].check(result.credential);this.assertSession(provider,session);
        if(checked?.state!=='connected'){this.clearSession(provider);this.records.set(provider,{state:'expired',notice:notices.expired});return this.public(provider);}
        const label=typeof checked.accountLabel==='string'?checked.accountLabel.slice(0,80):names[provider]+' 已连接';
        const record={version:1,provider,state:'connected',credential:result.credential,accountLabel:label,verifiedAt:this.now()};
        const bytes=Buffer.from(bounded(record));let encrypted;
        try{encrypted=await this.vault.seal(provider,bytes);}catch{throw new MusicAccountError('storage');}finally{bytes.fill(0);}
        this.assertSession(provider,session);
        ensurePrivateDirectory(this.directory);const file=this.file(provider),tmp=file+'.'+crypto.randomUUID()+'.tmp',pending=file+'.pending';
        let published=false,owned;
        try{
          if(fs.existsSync(file)){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error();}
          // A pending marker makes an interrupted/failed save unusable after restart.
          // It contains no account data and is removed only after verified publication.
          if(fs.existsSync(pending))throw Error();
          fs.writeFileSync(pending,'pending',{flag:'wx',mode:0o600});
          fs.writeFileSync(tmp,encrypted,{flag:'wx',mode:0o600});owned=fs.lstatSync(tmp);fs.renameSync(tmp,file);published=true;
          if(digest(fs.readFileSync(file))!==digest(encrypted))throw Error();
          fs.unlinkSync(pending);
        }catch{
          if(published){try{const current=fs.lstatSync(file);if(current.dev===owned.dev&&current.ino===owned.ino&&!current.isSymbolicLink())fs.unlinkSync(file);}catch{}}
          throw new MusicAccountError('storage');
        }
        finally{try{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}catch{throw new MusicAccountError('storage');}}
        this.records.set(provider,{...record,checkedInProcess:true});this.clearSession(provider);
      }else throw Error();
      return this.public(provider);
    }catch(error){
      if(this.epoch(provider)!==session.epoch)throw new MusicAccountError('changed',409);
      const kind=error?.code==='MUSIC_ACCOUNT_STORAGE'?'storage':'unavailable';
      const notice=failureNotice(provider,error,kind),diagnostic=failureDiagnostic(provider,error);this.clearSession(provider);this.records.set(provider,{state:'error',notice,...(diagnostic?{diagnostic}:{})});const safeError=new MusicAccountError(kind);safeError.message=notice;throw safeError;
    }finally{session.busy=false;}
  }
  cancel(provider,id){this.session(provider,id);this.advance(provider);this.clearSession(provider);this.records.set(provider,{state:'disconnected',notice:notices.cancelled});return this.public(provider);}
  disconnect(provider){
    this.requireProvider(provider);this.advance(provider);this.clearSession(provider);
    this.records.set(provider,{state:'disconnected'});
    try{const file=this.file(provider);for(const entry of [file,file+'.pending'])if(fs.existsSync(entry)){ensurePrivateDirectory(this.directory);const s=fs.lstatSync(entry);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error();fs.unlinkSync(entry);}}
    catch{this.records.set(provider,{state:'error',notice:'本机账号文件未能清除，请重试断开；本次已停止使用账号。'});throw new MusicAccountError('storage');}
    return this.public(provider);
  }
  expire(provider,epoch){this.assertEpoch(provider,epoch);this.disconnect(provider);this.records.set(provider,{state:'expired',notice:notices.expired});}
  async check(provider){
    const record=await this.load(provider);
    if(record.state!=='connected')return this.public(provider);
    if(this.checks.has(provider))return this.checks.get(provider);
    const epoch=this.epoch(provider);
    const work=(async()=>{
      try{
        const checked=await this.backends[provider].check(record.credential);this.assertEpoch(provider,epoch);
        if(checked?.state==='expired'){this.expire(provider,epoch);return this.public(provider);}
        if(checked?.state!=='connected')throw Error();
        this.records.set(provider,{...record,verifiedAt:this.now(),checkedInProcess:true,notice:undefined});return this.public(provider);
      }catch(error){
        this.assertEpoch(provider,epoch);
        if(expired(error)){this.expire(provider,epoch);return this.public(provider);}
        this.records.set(provider,{...record,checkedInProcess:false,notice:'暂时无法核对登录状态，请稍后重试。'});throw new MusicAccountError();
      }
    })();
    this.checks.set(provider,work);try{return await work;}finally{if(this.checks.get(provider)===work)this.checks.delete(provider);}
  }
  async transportFor(provider,anonymous){
    if(!this.providers.includes(provider))return anonymous;
    let record=await this.load(provider);
    if(record.state!=='connected')return anonymous;
    if(!record.checkedInProcess||this.now()-record.verifiedAt>5*minute){await this.check(provider);record=this.records.get(provider);}
    if(record.state!=='connected')throw Object.assign(Error(notices.expired),{code:'MUSIC_LOGIN_REQUIRED'});
    const epoch=this.epoch(provider),credential=record.credential,assertCurrent=()=>this.assertEpoch(provider,epoch);
    return {...anonymous,authenticated:true,assertCurrent,
      requestJson:async(url,options)=>{
        assertCurrent();
        if(provider==='qq'&&url.startsWith('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?')){
          const value=await anonymous.requestJson(url,options);assertCurrent();return value;
        }
        try{const value=await this.backends[provider].requestJson(url,options,credential);assertCurrent();return value;}
        catch(error){assertCurrent();if(expired(error)){this.expire(provider,epoch);throw Object.assign(Error(notices.expired),{code:'MUSIC_LOGIN_REQUIRED'});}throw error;}
      },
      fetchAudio:async(url,options)=>{assertCurrent();const bytes=await anonymous.fetchAudio(url,options);assertCurrent();return bytes;}
    };
  }
  revision(){return this.providers.map(p=>p+':'+this.epoch(p)+':'+(this.records.get(p)?.state??'unloaded')).join('|');}
  dispose(){this.closed=true;for(const p of Object.keys(names)){this.advance(p);this.clearSession(p);}this.records.clear();}
}

export async function musicAccountApi({manager,route,input,json,res}){
  if(!plain(input))throw new MusicAccountError('unavailable',400);
  const action=route.split('/').at(-1);
  if(action==='status'){if(Object.keys(input).length)throw new MusicAccountError('unavailable',400);return json(200,await manager.status());}
  if(!['start','poll','qr','cancel','check','disconnect'].includes(action)||Object.keys(input).some(k=>!['provider','sessionId'].includes(k)))throw new MusicAccountError('unavailable',400);
  const provider=providerKey(input.provider),needsSession=['poll','qr','cancel'].includes(action);
  if(needsSession?!/^[a-f0-9-]{36}$/.test(input.sessionId??''):input.sessionId!==undefined)throw new MusicAccountError('unavailable',400);
  if(action==='qr'){const bytes=manager.qr(provider,input.sessionId);res.writeHead(200,{'content-type':'image/png','content-length':bytes.length});return res.end(bytes);}
  return json(200,{account:await manager[action](provider,input.sessionId)});
}
