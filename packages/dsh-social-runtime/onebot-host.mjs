import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicJson } from './store.mjs';
import { resolveOneBotConfig } from './onebot-config.mjs';
import {connectionPath} from './onebot-private.mjs';

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const codes = {ONEBOT_CONNECT_FAILED:'CONNECT_FAILED',ONEBOT_AUTH_REJECTED:'AUTH_FAILED',ONEBOT_ACCOUNT_MISMATCH:'IDENTITY_MISMATCH',ONEBOT_IDENTITY_UNVERIFIED:'IDENTITY_UNAVAILABLE',ONEBOT_NOT_CONNECTED:'CONNECTION_CLOSED',ONEBOT_DELIVERY_UNKNOWN:'SEND_UNKNOWN',ONEBOT_ACTION_REJECTED:'SEND_REJECTED'};
export function readConnection(adminRoot) {
  const file = connectionPath(adminRoot);
  if (!fs.existsSync(file)) return {version:1,enabled:false,url:'',accessToken:'',revision:''};
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 65536) throw Error('ONEBOT_CONFIG_INVALID');
  let raw; try { raw = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); } catch { throw Error('ONEBOT_CONFIG_INVALID'); }
  if (!raw || raw.version !== 1 || typeof raw.enabled !== 'boolean' || typeof raw.url !== 'string' || raw.url.length > 2048 || typeof raw.accessToken !== 'string' || !UUID.test(raw.revision)) throw Error('ONEBOT_CONFIG_INVALID');
  const policies=Object.fromEntries(['dmPolicy','allowFrom','groupPolicy','groupAllowFrom'].filter(k=>raw[k]!==undefined).map(k=>[k,raw[k]]));
  const normalized = resolveOneBotConfig({enabled:raw.enabled,url:raw.url,accessToken:raw.accessToken,...policies});
  if (raw.enabled && !normalized.url) throw Error('ONEBOT_CONFIG_INVALID');
  return {version:1,enabled:raw.enabled,url:normalized.url,accessToken:normalized.accessToken,revision:raw.revision,...Object.fromEntries(Object.keys(policies).map(k=>[k,normalized[k]]))};
}

// Refuse a second writer. A stale process lock may be reclaimed; its contents
// contain no connection credentials, account identity, or application data.
export function claimHost(adminRoot) {
  fs.mkdirSync(adminRoot,{recursive:true});
  const file = path.join(adminRoot,'onebot-owner.lock'), nonce=crypto.randomUUID();
  for (let attempt=0;attempt<2;attempt++) {
    try { fs.writeFileSync(file,JSON.stringify({pid:process.pid,nonce}),{flag:'wx',mode:0o600}); break; }
    catch (err) {
      if (err.code!=='EEXIST' || attempt) throw Error('ONEBOT_CORE_ALREADY_OWNED');
      let prior; try { const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>1024)throw Error();prior=JSON.parse(fs.readFileSync(file,'utf8')); } catch { throw Error('ONEBOT_CORE_ALREADY_OWNED'); }
      if(!Number.isInteger(prior.pid)||prior.pid<1)throw Error('ONEBOT_CORE_ALREADY_OWNED');
      try { process.kill(prior.pid,0);throw Error('ONEBOT_CORE_ALREADY_OWNED'); }
      catch(e) { if(e.code!=='ESRCH')throw Error('ONEBOT_CORE_ALREADY_OWNED'); }
      // Compare the exact old owner again before removing its stale lock.
      if(fs.readFileSync(file,'utf8')!==JSON.stringify(prior))throw Error('ONEBOT_CORE_ALREADY_OWNED');
      fs.unlinkSync(file);
    }
  }
  return ()=>{try{const v=JSON.parse(fs.readFileSync(file,'utf8'));if(v.nonce===nonce&&v.pid===process.pid)fs.unlinkSync(file);}catch{}};
}

export class OneBotHost {
  constructor({ctx,cfg,raw={},Bridge,Connection,install,now=()=>new Date().toISOString(),log=()=>{}}) {
    Object.assign(this,{ctx,cfg,raw,Bridge,Connection,install,now,log});
    this.closed=false;this.serial=Promise.resolve();this.applied='';this.startedAt=now();this.lastStatus={};
  }
  status(patch={}) {
    this.lastStatus={...this.lastStatus,...patch};
    const s=this.connection?.snapshot()??{};
    const transport=this.connection?(['connected','connecting'].includes(s.transport)?s.transport:'disconnected'):'disabled';
    const value={version:1,driver:'onebot11',updatedAt:this.now(),startedAt:this.startedAt,stoppedAt:this.closed?this.now():null,
      configRevision:this.applied,transport,identityVerified:s.identity==='verified',selfId:s.selfId??'',
      lastEventAt:s.lastEventAt??null,lastSendConfirmedAt:s.lastConfirmedSendAt??null,
      errorCode:this.lastStatus.errorCode??codes[s.lastError]??(s.lastError?'CONFIG_INVALID':null)};
    try { atomicJson(path.join(this.cfg.adminRoot,'onebot-status.json'),value); } catch { /* Diagnostic writes never interrupt model/transport. */ }
    return value;
  }
  async start() {
    this.release=claimHost(this.cfg.adminRoot);
    await this.reload();
    if(this.closed)return;
    this.timer=setInterval(()=>void this.reload(),2000);this.timer.unref?.();
  }
  reload() {
    this.serial=this.serial.then(async()=>{
      if(this.closed)return;
      let connection;
      try { connection=readConnection(this.cfg.adminRoot); }
      catch { this.fingerprint=null;await this.retire();this.applied='';this.status({errorCode:'CONFIG_INVALID'});return; }
      const fingerprint=JSON.stringify(connection);
      if(this.fingerprint===fingerprint){this.status();return;}
      await this.retire();
      if(this.closed)return;
      this.applied=connection.revision;this.lastStatus={};this.fingerprint=fingerprint;
      if(!connection.enabled||this.raw.enabled===false){this.status();return;}
      const config=resolveOneBotConfig({...this.cfg.onebot,...connection,workspacePath:this.cfg.root,botQQ:this.cfg.botQQ,adminUsers:this.cfg.onebot?.adminUsers??[this.cfg.ownerQQ].filter(Boolean)});
      let bridge;
      const conn=new this.Connection({...config,onEvent:event=>bridge?.handleEvent(event),onStatus:()=>this.status()});
      bridge=new this.Bridge({ctx:this.ctx,config,conn,log:this.log});
      // Resolve SDK before constructing the stateful core or starting timers.
      await bridge.loadSdk();
      if(this.closed){await conn.stop();return;}
      this.connection=conn;this.bridge=bridge;
      this.install(bridge,this.cfg);bridge.start();await conn.start();this.status();
    }).catch(async()=>{await this.retire().catch(()=>{});this.status({errorCode:'CONFIG_INVALID'});});
    return this.serial;
  }
  async retire() {
    const bridge=this.bridge,conn=this.connection;this.retiring=bridge;this.bridge=null;this.connection=null;
    if(bridge){bridge.opts.config.enabled=false;bridge.stopped=true;}
    // Close the wire first. Late receipts cannot become confirmed sends in a
    // newly mounted core; an unknown send is never retried on a new connection.
    try { await conn?.stop(); } finally { try{await bridge?.stop();}finally{this.retiring=null;} }
  }
  async stop() {
    this.closed=true;clearInterval(this.timer);
    try { await this.serial;await this.retire(); }
    finally { this.status();this.release?.();this.release=null; }
  }
}
