import{execFile}from'node:child_process';import{promisify}from'node:util';import net from'node:net';import crypto from'node:crypto';
import{paths}from'./paths.mjs';import{loadControls}from'../packages/dsh-social-runtime/controls.mjs';
import {SeedReadiness} from './seed-readiness.mjs';
import {oneBotView} from './onebot-view.mjs';
import {localServiceController} from './managed-local.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {atomicJson} from '../packages/dsh-social-runtime/store.mjs';
const exec=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const SERVICE_ACTIONS=Object.freeze(['inspect-services','start-all','start-dsh','stop-dsh','restart-dsh','start-napcat','start-voice','restart-voice','stop-voice']);
export function localWakePlan(host=paths, cosy=false){
 if(!host.managed)return {actions:[],voice:[]};
 if(cosy){
  const asr=!host.standalone||Boolean(host.commands.asr);
  const qq=!host.standalone||Boolean(host.commands.qq);
  return {actions:['start-dsh',...(qq?['start-napcat']:[]),'start-voice'],voice:['tts',...(asr?['asr']:[])],cosy:true,
   engine:cosy==='indextts25'?cosy:'cosyvoice3',
   engineLabel:cosy==='indextts25'?'IndexTTS 2.5':'CosyVoice 3'};
 }
 if(!host.standalone)return {actions:['start-napcat','start-voice','start-dsh'],voice:['tts','asr']};
 const voice=['tts','asr'].filter(id=>host.commands[id]);
 return {actions:['start-dsh',...(host.commands.qq?['start-napcat']:[]),...(voice.length?['start-voice']:[])],voice};
}
export async function ps(action){
 if(!paths.managed)throw Error('未配置受管本机服务');
 const{stdout}=await exec('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',paths.serviceScript,'-Action',action],{windowsHide:true,timeout:25000,maxBuffer:262144});
 return JSON.parse(stdout.trim()||'{}');
}
export const unmanagedStatus=()=>Object.fromEntries(['dsh','napcat','tts','asr'].map(name=>[name,{ready:false,managed:false}]));
async function probe(url,auth=false){if(!url)return false;try{const r=await fetch(url,{signal:AbortSignal.timeout(2500),redirect:'error'});await r.body?.cancel();return r.ok||(auth&&r.status===401);}catch{return false;}}
const listening=port=>new Promise(resolve=>{const s=net.connect({port,host:'127.0.0.1'});s.setTimeout(1500);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',()=>resolve(false));s.once('timeout',()=>{s.destroy();resolve(false);});});
export class Services{
 constructor({usesCosy=()=>false,seedReadiness=new SeedReadiness(),command,now=Date.now,delay=sleep,probeHttp=probe,probeTcp=listening,connection=()=>oneBotView(paths.admin).connection,
  runtime=()=>{try{return JSON.parse(fs.readFileSync(path.join(paths.admin,'runtime-status.json'),'utf8'));}catch{return {};}},
  requestVoice=request=>atomicJson(path.join(paths.admin,'local-voice-request.json'),request)}={}){
  this.local=paths.standalone&&!command?localServiceController(paths):null;
  this.usesCosy=usesCosy;
  this.runtime=runtime;this.requestVoice=requestVoice;
  this.seedReadiness=seedReadiness;this.command=command??this.local?.command??ps;this.now=now;this.delay=delay;this.probeHttp=probeHttp;this.probeTcp=probeTcp;this.connection=connection;this.job=null;this.history=[];this.cache=null;this.pending=null;this.nativeCache=null;this.nativePending=null;this.seedPending=null;this.managed=false;this.voiceDesired=true;this.fails=0;this.recoveries=[];
 }
 get wakePlan(){return localWakePlan(paths,this.usesCosy());}
 get voiceServices(){return this.wakePlan.voice;}
 dispose(){return this.local?.dispose();}
 // This cache is display/readiness advice only. All start/stop commands still
 // perform their original live process-identity checks inside services.ps1.
 async inspectNative(){
  if(this.nativeCache&&this.now()-this.nativeCache.at<(this.nativeCache.value.inspectionFailed?4000:15000))return this.nativeCache.value;
  if(this.nativePending)return this.nativePending;
  this.nativePending=Promise.resolve().then(()=>this.command('inspect')).catch(()=>({inspectionFailed:true})).then(value=>{this.nativeCache={at:this.now(),value};return value;}).finally(()=>{this.nativePending=null;});
  return this.nativePending;
 }
 async status(force=false){
  if(!paths.managed)return unmanagedStatus();
  if(!force&&this.cache&&this.now()-this.cache.at<4000)return this.cache.value;if(this.pending)return this.pending;
  this.pending=(async()=>{const endpoints=paths.endpoints,plan=this.wakePlan,[dsh,qq,tts,asr]=await Promise.all([this.probeHttp(endpoints.dsh,true),endpoints.qq?this.probeTcp(endpoints.qq):false,!plan.cosy&&this.probeHttp(endpoints.tts),this.probeHttp(endpoints.asr)]);
   const connection=this.connection(),native=this.local?await this.local.command('inspect'):
    (this.nativeCache&&this.now()-this.nativeCache.at<30000?this.nativeCache.value:{});
   const runtime=dsh&&plan.cosy?this.runtime():null,worker=runtime?.localVoiceWorker;
   let state=worker&&worker.engine===plan.engine&&!runtime.stoppedAt?worker.state:'idle';
   const request=runtime?.localVoiceRequest;
   if(request&&request.engine===plan.engine&&request.action!=='stop'){
    if(request.state==='running'&&state==='ready')state='testing';
    if(request.state==='error'&&(!worker||Date.parse(request.at)>=Date.parse(worker.at)))state='error';
   }
   const device=worker?.engine===plan.engine&&['cpu','cuda'].includes(worker?.device)?worker.device:null;
   const synthesis=plan.cosy?{ready:dsh&&state==='ready',process:['loading','testing'].includes(state),engineLabel:plan.engineLabel,device,localState:dsh?state:'host-offline'}:{ready:tts,process:native.ttsProcess===true};
   const value={dsh:{ready:dsh},napcat:{ready:dsh&&connection.ready,portOpen:qq,desktop:native.desktop===true},tts:synthesis,asr:{ready:asr,process:native.asrProcess===true}};this.cache={at:this.now(),value};return value;})();try{return await this.pending;}finally{this.pending=null;}
 }
 event(message,kind='info'){this.history.unshift({at:new Date().toISOString(),message,kind});this.history=this.history.slice(0,25);}
 begin(action){if(!paths.managed||!SERVICE_ACTIONS.includes(action))throw new Error('不支持的服务操作');if(this.job?.state==='running')throw new Error('上一个操作还在进行中');
  const job=this.job={id:crypto.randomUUID(),action,state:'running',stage:'准备中',at:new Date().toISOString()};this.event('服务操作：'+action);this.run(action,job).then(()=>{job.state='done';job.stage=job.completionMessage??(action==='stop-dsh'?'聊天进程已关闭':'操作完成');this.event(job.stage,job.completionWarning?'warning':'success');}).catch(error=>{job.state='error';job.stage=error.serviceStage??'操作未完成，请检查服务状态和 OneBot 登录';this.event(job.stage,'error');});return job;
 }
 async wait(names,job){const until=this.now()+180000;let missing=names;const labels={dsh:'聊天',tts:'语音合成',asr:'语音识别'};while(this.now()<until){const s=await this.status(true);missing=names.filter(k=>!s[k]?.ready);if(!missing.length)return;const ready=names.filter(k=>s[k]?.ready);job.stage=(ready.length?ready.map(k=>labels[k]).join('、')+'已就绪；':'')+'正在等待'+missing.map(k=>labels[k]).join('、');await this.delay(1800);}throw Object.assign(new Error('Service readiness timeout'),{serviceStage:'等待'+missing.map(k=>labels[k]).join('、')+'超时；已就绪的服务仍可使用。'});}
 prepareSinging(){
  if(this.seedPending)return this.seedPending;
  const pending=Promise.resolve().then(()=>this.seedReadiness.prepare()).catch(()=>null).then(seed=>{
   if(seed?.state!=='ready'||!seed.reference||!seed.separator)this.event('歌声预检发现待配置项目，详见声音实验室。','warning');
  }).finally(()=>{if(this.seedPending===pending)this.seedPending=null;});
  this.seedPending=pending;return pending;
 }
 async localVoice(plan,action,job){
  const failure=message=>Object.assign(Error('Local voice service action failed'),{serviceStage:message});
  if(!(await this.status(true)).dsh.ready) {
   if(action==='stop')return;
   throw failure('请先启动 DSH，'+plan.engineLabel+' 由聊天宿主管理。');
  }
  const id=crypto.randomUUID(),at=this.now();
  this.requestVoice({id,at,engine:plan.engine,action});
  // Host prewarm and the smoke test are serial. In Auto mode each can
  // switch from a failed GPU contract to a CPU worker before finishing.
  const deadline=at+(plan.engine==='indextts25'?860000:740000);
  while(this.now()<deadline){
   const ack=this.runtime().localVoiceRequest;
   if(ack?.id===id){
    if(ack.state==='done'){this.cache=null;return;}
    if(ack.state==='error'){
     const diagnosis={
      'configuration':'请检查保存的引擎和参考音。',
      'timeout':'等待本机合成超时。',
      'memory':'系统内存或分页文件余量不足，可在内存释放后重试。',
      'crash':'本机语音引擎进程崩溃，可点恢复语音服务重试。',
      'worker':'请检查本机模型、Python 环境和可用显存。'
     };
     throw failure(plan.engineLabel+' 未能合成测试短句。'+(diagnosis[ack.reason]??'请检查声音实验室的引擎和参考音。'));
    }
   }else if(this.now()-at>15000)throw failure('聊天宿主未响应语音启动请求，请确认已更新并重启 DSH。');
   job.stage='正在'+(action==='stop'?'释放':'准备')+plan.engineLabel+'；'+(action==='stop'?'等待当前语音合成结束。':'会用当前参考音在本机合成一句。');
   await this.delay(900);
  }
  throw failure(plan.engineLabel+' 本次操作超时，请检查服务状态。');
 }
 async runLocalVoice(plan,action,job){
  const asr=plan.voice.includes('asr');
  const results=await Promise.allSettled([this.localVoice(plan,action,job),
    asr ? Promise.resolve().then(()=>this.command(action==='stop'?'stop-asr':'start-asr')).then(()=>action==='stop'?undefined:this.wait(['asr'],{})) : undefined]);
  if(results[0].status==='rejected')throw results[0].reason;
  if(results[1].status==='rejected')throw Object.assign(Error('ASR action failed'),{serviceStage:'语音识别未完成，请查看识别服务状态。'});
 }
 async run(action,job){
  if(!paths.managed)throw Error('未配置受管本机服务');
  if(action==='inspect-services'){
   const result=await this.inspectNative();this.cache=null;
   job.completionWarning=Boolean(result.inspectionFailed);
   job.completionMessage=result.inspectionFailed?'未能读取本机进程，仍可查看服务连接状态。':'已检查本机进程和服务连接。';
   return;
  }
  if(paths.standalone&&(action==='start-napcat'&&!paths.commands.qq || ['start-voice','restart-voice','stop-voice'].includes(action)&&!this.voiceServices.length))
   throw Object.assign(Error('Service launch not configured'),{serviceStage:'请先在本机控制台宿主配置中填写服务的启动程序，或自行启动该服务。'});
  if(['start-all','start-voice','restart-voice'].includes(action)){
   void this.prepareSinging();
  }
  if(action==='start-all'){
   this.managed=true;this.voiceDesired=true;job.stage='正在唤醒已配置的本机服务';
   const plan=this.wakePlan,{voice}=plan;
   const actions=plan.cosy?plan.actions.filter(action=>action!=='start-voice'):plan.actions;
   const extra = Promise.resolve().then(()=>this.wakeExternalAgent?.()).catch(()=> '外部 Agent 启动器未能启动，请检查「Agent 与额度」中的路径。');
   const [results,external] = await Promise.all([Promise.allSettled(actions.map(action=>Promise.resolve().then(()=>this.command(action)))),extra]);
   if(external)this.event(external,external.includes('未能')?'warning':'info');
   this.cache=null;this.nativeCache=null;
   const failures=results.map((result,i)=>result.status==='rejected'?actions[i]:null).filter(Boolean);
   const names=[...(failures.includes('start-dsh')?[]:['dsh']),...(plan.cosy||failures.includes('start-voice')?[]:voice)];
   if(names.length)await this.wait(names,job);
   if(plan.cosy&&!failures.includes('start-dsh'))await this.runLocalVoice(plan,'start',job);
   if(failures.length){const labels={'start-napcat':'QQ 客户端','start-voice':'语音','start-asr':'语音识别','start-dsh':'聊天'};throw Object.assign(new Error('Service start failed'),{serviceStage:failures.map(action=>labels[action]).join('、')+'启动未完成；其他已就绪服务仍可使用。'});}
   const qqReady=(await this.status(true)).napcat.ready;
   const readyLabel=voice.length?'聊天和已配置的语音服务已就绪':'DSH 已就绪';
   job.completionMessage=qqReady?readyLabel:readyLabel+'。使用 QQ 时，请启动协议端并确认 OneBot 连接。';job.completionWarning=!qqReady;
   if(external){job.completionMessage+=' '+external;job.completionWarning ||= external.includes('未能');}
   if(this.seedPending)this.event('歌声准备检查仍在进行。');return;
  }
  if(action==='restart-dsh'){await this.command('stop-dsh');action='start-dsh';}
  if(action==='start-voice'||action==='restart-voice'){
   this.voiceDesired=true;this.managed=true;job.stage='等待语音模型就绪';
   const plan=this.wakePlan;
   if(plan.cosy){
    await this.runLocalVoice(plan,action==='restart-voice'?'restart':'start',job);
    job.completionMessage=plan.engineLabel+' 已合成测试短句，语音就绪';
   }else{await this.command(action);await this.wait(plan.voice,job);}
   return;
  }
  if(action==='stop-voice'){this.voiceDesired=false;}
  if(action==='stop-voice'&&this.wakePlan.cosy){
   await this.runLocalVoice(this.wakePlan,'stop',job);
   job.completionMessage='本机语音已释放，下次聊天语音按需启动';
   return;
  }
  await this.command(action);if(action==='start-dsh')await this.wait(['dsh'],job);
 }
 async supervise(){if(!paths.managed||!this.managed||!this.voiceDesired||!this.voiceServices.length||this.job?.state==='running')return;const settings=loadControls(paths.admin);if(settings?.autoRecover===false||settings?.voiceEnabled===false)return;
  const s=await this.status(true);
  const supervised=this.voiceServices.filter(name=>!this.wakePlan.cosy||name!=='tts');
  if(supervised.every(name=>s[name].ready)){this.fails=0;return;}this.fails++;
  this.recoveries=this.recoveries.filter(t=>Date.now()-t<30*60000);
  if(this.fails>=5&&this.recoveries.length<2){this.recoveries.push(Date.now());this.fails=0;this.event('语音服务持续无响应，尝试恢复受管服务','warning');if(this.wakePlan.cosy){await this.command('start-asr').catch(()=>{});return;}const existing=await this.inspectNative();if(!this.voiceDesired||this.job?.state==='running')return;this.begin(existing.ttsProcess?'restart-voice':'start-voice');}
 }
}
