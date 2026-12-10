import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {acpConnection,antigravityQuotaPool,quotaMatchesModel} from './acp-session.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
import {qqVoiceChoice} from './voice-followup.mjs';
import {chatVoiceEnabled} from './voice-lab.mjs';
import {linkedSpeaker} from './account-links.mjs';
import {asksAcquaintance} from './group-acquaintance.mjs';
import {automaticHistoryRow} from './context.mjs';
import {isPlannerChatRequest} from './reminder-tool.mjs';
import {retainQQInputs} from './qq-recall-actions.mjs';
import {conversationConfig} from './turn-batch.mjs';
import {agentRouting,nextBoundAgent,quotaDecision} from './agent-routing.mjs';
import {sharedPlannerContext,commitSharedReply,deliverSharedReply,recoverSharedReply} from './shared-planner.mjs';

const read=(file,fallback)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
const digest=s=>createHash('sha256').update(s).digest('hex');
const qq=/^[1-9]\d{4,14}$/;
const messageId=/^-?\d{1,24}$/;
const modes=['dsh','antigravity'];
const configFile=admin=>safePath(admin,'qq-manual-agent.json');
const globalFile=admin=>safePath(admin,'global-qq-routing.json');
const accountBinding=who=>qq.test(who?.ownerQQ)&&qq.test(who?.botQQ)?digest(who.botQQ+'|'+who.ownerQQ):null;
const globalStateDir=(admin,id)=>safePath(admin,'global-qq-state',id);
export function globalRoutingView(admin,identity){
  const cfg=read(globalFile(admin),null),id=accountBinding(identity);
  if(!id||!cfg?.enabled||cfg.account!==id)return {enabled:false};
  const state=read(safePath(globalStateDir(admin,id),'routing-state.json'),null),matches=state?.revision===cfg.revision;
  const {account,...publicCfg}=cfg;
  return {...publicCfg,activeAgent:matches?state.active:cfg.primary,routePaused:Boolean(matches&&state.paused)};
}
export function configureGlobalRouting(admin,identity,input){
  const account=accountBinding(identity);
  if(!account||!input||typeof input.enabled!=='boolean')throw Error('请先确认本机 QQ 机器人和本人身份。');
  if(!input.enabled){atomicJson(globalFile(admin),{enabled:false});return {enabled:false};}
  if(!input.autoSwitch&&input.fallbacks?.length)throw Error('暂停时无需备用 Agent。');
  const {primary,autoSwitch,fallbacks,returnWhenReady}=agentRouting({...input,warnLow:false},modes);
  const old=globalRoutingView(admin,identity),policy={enabled:true,primary,autoSwitch,fallbacks,returnWhenReady};
  if(old.enabled&&Object.entries(policy).every(([k,v])=>JSON.stringify(old[k])===JSON.stringify(v)))return old;
  const expanded=old.enabled&&old.primary==='dsh'&&!old.autoSwitch&&(primary==='antigravity'||autoSwitch);
  const resume=old.enabled&&!expanded;
  atomicJson(globalFile(admin),{...policy,account,revision:randomUUID(),run:resume?old.run:randomUUID(),startedAt:resume?old.startedAt:Date.now()});
  return globalRoutingView(admin,identity);
}
const binding=({ownerQQ,botQQ},peer)=>qq.test(ownerQQ)&&qq.test(botQQ)&&qq.test(peer)&&peer!==botQQ?digest(botQQ+'|'+ownerQQ+'|private:'+peer):null;
export function handoffView(admin,identity){
  const cfg=read(configFile(admin),null);
  if(!cfg || !modes.includes(cfg.agent) || !cfg.scope || cfg.scope!==binding(identity,cfg.peerQQ))return {agent:'off'};
  const dir=safePath(admin,'qq-agent-receipts',cfg.scope,cfg.run);
  const latest=read(safePath(dir,'latest.json'),null);
  if(!cfg.routing)return {...cfg,latest};
  const state=read(safePath(dir,'routing-state.json'),null);
  const matching=state?.revision===cfg.routing.revision;
  return {...cfg,latest,activeAgent:matching?state.active:cfg.agent,routePaused:matching&&state.paused};
}

export function configureHandoffRouting(admin,identity,input){
  const cfg=handoffView(admin,identity);
  if(!input||cfg.agent==='off'||cfg.run!==input.expectedRun||cfg.agent!==input.primary)
    throw Error('请重新打开已确认的 QQ 私聊，核对当前回复者再保存。');
  if(typeof input.returnWhenReady!=='boolean'||!Array.isArray(input.fallbacks)||!input.autoSwitch&&input.fallbacks.length)
    throw Error('关闭自动切换时请清空备用回复者。');
  const {primary,autoSwitch,fallbacks,returnWhenReady}=agentRouting({...input,warnLow:false},modes);
  const policy={primary,autoSwitch,fallbacks,returnWhenReady};
  const {revision,...prior}=cfg.routing??{};
  if(revision&&JSON.stringify(prior)===JSON.stringify(policy))return cfg;
  const stored=read(configFile(admin),null);
  atomicJson(configFile(admin),{...stored,routing:{...policy,revision:randomUUID()}});
  return handoffView(admin,identity);
}

function poolReadings(admin,id,model,epoch=0,after=0){
  const snapshot=read(safePath(admin,'agent-quota-'+id+'.json'),null);
  return (snapshot?.windows??[snapshot]).filter(row=>{
    if(!row||!quotaMatchesModel(row,id,model)||row.agent!==id||row.kind!=='available'||row.authoritative!==true)return false;
    if(id==='antigravity'&&epoch)return row.source==='official-usage'&&row.connectionEpoch===epoch&&row.observedAt>=Math.max(epoch,after);
    return row.observedAt>Math.max(epoch,after);
  });
}
function boundSelection(rt,cfg,dir,rejected){
  if(!cfg.routing)return {active:cfg.agent,paused:false};
  const admin=rt.cfg.adminRoot,settings=read(safePath(admin,'acp-preview.json'),{});
  const stateDir=cfg.global?globalStateDir(admin,accountBinding(rt.identity)):dir;
  fs.mkdirSync(stateDir,{recursive:true});
  const file=safePath(stateDir,'routing-state.json'),prior=read(file,null);
  const current=prior?.revision===cfg.routing.revision?prior:
    {active:cfg.agent,stopped:cfg.global?prior?.stopped??{}:{},pools:cfg.global?prior?.pools??{}:{}};
  const policy={...cfg.routing,reserves:settings.policy?.reserves??{}};
  const readings={},pools={};
  for(const id of [policy.primary,...policy.fallbacks]){
    const choice=settings.choices?.[id]||{},epoch=settings.quotaChangedAt?.[id]||0;
    const route=id==='dsh'?rt.chatModel?.()??read(safePath(admin,'runtime-status.json'),{})?.chatRoute:null;
    const model=id==='antigravity'?(choice.model||'gemini-4-hydrogen'):route?.model;
    const key=digest(JSON.stringify([id==='antigravity'?antigravityQuotaPool(model)||model:model,route?.provider,choice.executable,choice.proxy,epoch]));
    const old=current.pools?.[id];
    const changed=old&&old.key!==key;
    pools[id]={key,after:changed?(id==='antigravity'&&epoch?epoch:Date.now()):old?.after??0};
    readings[id]=poolReadings(admin,id,model,epoch,pools[id].after);
  }
  const next=nextBoundAgent(policy,current,readings,{rejected});
  atomicJson(file,{revision:cfg.routing.revision,...next,pools});
  return next;
}

function shareable(rt,key,row){
  return row&&!row.private&&!row.confidential&&!row.hidden&&!row.raw?.private&&!row.raw?.confidential&&!row.raw?.hidden&&
    !isForwarded(row)&&automaticHistoryRow(row,rt.store.contextBoundary?.(key))&&
    !rt.store.corrections?.unavailable&&!rt.store.corrections?.history?.(key,row,[row.qq]);
}
function needsLocalTools(words){
  return isPlannerChatRequest(words)||/(?:帮我|给我|请|想听|来|用).{0,10}(?:唱|点歌|语音|播放|查一下|搜一下|找一下|查查|收藏|转告|转达)|追踪|监测|关注.{0,30}(?:更新|活动|发版)|舔屏收藏|https?:\/\//iu.test(words);
}
function claimInputs(dir,ids){
  fs.mkdirSync(dir,{recursive:true});
  const files=[...new Set(ids)].map(id=>safePath(dir,'in-'+id+'.claim'));
  if(files.some(file=>fs.existsSync(file)))return false;
  for(const file of files){
    try{fs.writeFileSync(file,'',{flag:'wx'});}catch(e){if(e.code==='EEXIST')return false;throw e;}
  }
  return true;
}
function retainUnclaimed(rt,job,dir,continuing=[]){
  const duplicates=new Set(job.sources.map(s=>String(s.messageId)).filter(id=>
    messageId.test(id)&&!continuing.includes(id)&&fs.existsSync(safePath(dir,'in-'+id+'.claim'))));
  // A replay is not a withdrawal. A fresh message may legitimately quote it.
  return !duplicates.size||retainQQInputs(job,duplicates,conversationConfig(rt.cfg.conversation),Date.now(),{preserveQuotes:true});
}
// Called only after the original QQ bridge has admitted the event, addressed the
// group turn, and the chat queue has removed recalled inputs.
export function globalTurnRoute(rt,job){
  const admin=rt.cfg.adminRoot;
  if(!admin)return null;
  const policy=globalRoutingView(admin,rt.identity);
  if(!policy.enabled)return null;
  const key=job.chat.ref.key,match=/^(private|group):([1-9]\d{4,14})$/.exec(key);
  const native={native:true};
  if(!match||!job.sources?.length||job.proactive||job.internalVideo||job.browserShareRequest||job.browserActivity||
    job.sources.some(s=>s.direction!=='in'||s.channel!=='qq'||!messageId.test(s.messageId)||!qq.test(s.qq)||
      (match[1]==='private'&&match[2]!==s.qq)))return native;
  const account=accountBinding(rt.identity),scope=digest(account+'|'+key);
  const cfg={global:true,scope,run:policy.run,agent:policy.primary,routing:policy};
  const preclaimed=job.globalNativeResume||job.resumed||job.revisions?job.globalNativeClaim:null;
  delete job.globalNativeResume;
  if(preclaimed&&preclaimed.revision!==policy.revision)return {skip:true};
  const claims=safePath(admin,'global-qq-claims',scope);
  if(!retainUnclaimed(rt,job,claims,preclaimed?.ids))return {skip:true};
  if(match[1]==='private'){
    const previous=read(configFile(admin),null);
    if(previous?.peerQQ===match[2]&&previous.scope===binding(rt.identity,match[2])&&modes.includes(previous.agent)){
      const earlier=safePath(admin,'qq-agent-receipts',previous.scope,previous.run);
      if(!retainUnclaimed(rt,job,earlier))return {skip:true};
    }
  }
  if(job.hasVoice||job.blocks?.length||job.parts?.length||qqVoiceChoice(rt,job,{enabled:chatVoiceEnabled(rt),chance:0}).forced||job.sources.some(s=>
    s.receivedAt<policy.startedAt||!shareable(rt,key,s)||(!s.plainQQText&&!(match[1]==='group'&&s.taggedQQText))||
    needsLocalTools(directText(s))))return native;
  const ids=job.sources.map(s=>s.messageId);
  if(!claimInputs(claims,ids.filter(id=>!preclaimed?.ids.includes(id))))return {skip:true};
  job.globalNativeClaim={revision:policy.revision,ids};
  const dir=safePath(admin,'qq-agent-receipts',scope,cfg.run);
  fs.mkdirSync(dir,{recursive:true});
  const route=boundSelection(rt,cfg,dir);
  if(route.paused)return {skip:true};
  if(route.active==='dsh'||match[1]==='group'&&job.sources.some(s=>asksAcquaintance(directText(s))))return {...cfg,native:true};
  return cfg;
}
function currentPolicy(rt,cfg){
  if(!cfg.global)return handoffView(rt.cfg.adminRoot,rt.identity);
  return globalRoutingView(rt.cfg.adminRoot,rt.identity);
}
export function recordGlobalNativeReceipt(rt,chat,pending,segments){
  const cfg=pending?.globalSelection;
  if(!cfg||!messageId.test(chat.socialLastSentMessageId)||!segments.some(s=>s.type==='text')||
    !segments.every(s=>['text','reply','at'].includes(s.type)))return;
  const dir=safePath(rt.cfg.adminRoot,'qq-agent-receipts',cfg.scope,cfg.run);
  const payload={inputIds:pending.sources.map(s=>s.messageId),agent:'dsh',model:rt.chatModel()?.model,at:Date.now()};
  sharedRecord(dir,payload,'delivered',String(chat.socialLastSentMessageId));
}
export function recordGlobalNativeQuota(rt,pending,error){
  const cfg=pending?.globalSelection;
  if(!cfg||!quotaError(error)||currentPolicy(rt,cfg).revision!==cfg.routing.revision)return false;
  const dir=safePath(rt.cfg.adminRoot,'qq-agent-receipts',cfg.scope,cfg.run);
  boundSelection(rt,cfg,dir,'dsh');
  return true;
}
function quotaError(error){
  const codes=['quota','quota-reserve','insufficient_quota','insufficient_balance'];
  return [error?.code,error?.kind,error?.message,error?.error?.code,error?.cause?.code].some(code=>codes.includes(code));
}
export function selectHandoff(admin,identity,agent,peerQQ=identity.ownerQQ,taskId=''){
  if(![...modes,'off'].includes(agent))throw Error('未知的私聊回复者');
  peerQQ=peerQQ||identity.ownerQQ;
  const scope=binding(identity,peerQQ);
  if(!scope)throw Error('请核对本人、机器人和测试私聊的 QQ 号');
  const previous=handoffView(admin,identity);
  if(taskId && !/^rm_[a-f0-9]{20}$/.test(taskId))throw Error('请填写单次手账事项的完整编号');
  const same=previous.scope===scope && (previous.taskId||'')===taskId;
  const run=same?previous.run:randomUUID();
  atomicJson(configFile(admin),{scope,run,peerQQ,agent,...(taskId?{taskId}:{}),startedAt:same?previous.startedAt:Date.now()});
  return handoffView(admin,identity);
}
const agentCard='---\nname: galatea-dialogue\ndescription: Galatea text dialogue\nmainAgent: true\nsubagent: false\ntools: []\ncommandExecutionPolicy: off\n---\nAnswer the supplied dialogue in plain text.\n';
export async function hydrogenReply(admin,scope,prompt,signal,{connect=acpConnection}={}){
  const prefs=read(safePath(admin,'acp-preview.json'),{}), choice=prefs.choices?.antigravity??{};
  const executable=choice.executable||path.join(process.env.LOCALAPPDATA??os.homedir(),'agy','bin','agy.exe');
  const model=choice.model||'gemini-4-hydrogen';
  for(const row of poolReadings(admin,'antigravity',model,prefs.quotaChangedAt?.antigravity)){
    if(['switch','pause'].includes(quotaDecision(prefs.policy??{},'antigravity',row).action))throw Error('quota-reserve');
  }
  const base=safePath(os.tmpdir(),'galatea-qq-agents',digest(admin+'|'+scope),'antigravity');
  fs.mkdirSync(base,{recursive:true});
  const cwd=fs.mkdtempSync(path.join(base,'turn-'));
  const cards=safePath(cwd,'.agents','agents');
  const file=safePath(cards,'galatea-dialogue.md');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|home|userprofile|appdata|localappdata|temp|tmp|tmpdir|systemroot|windir|comspec|systemdrive|homedrive|homepath|programdata|programfiles|lang|https?_proxy|all_proxy|no_proxy)$/i.test(k)));
  if(choice.proxy)Object.assign(env,{HTTPS_PROXY:choice.proxy,HTTP_PROXY:choice.proxy,ALL_PROXY:choice.proxy});
  let client;
  const abort=()=>client?.close();
  try{
    fs.mkdirSync(cards,{recursive:true});
    fs.writeFileSync(file,agentCard,{flag:'wx'});
    signal.throwIfAborted();
    client=connect({label:'Antigravity',executable,args:['acp','--sandbox','--agent','galatea-dialogue']},cwd,{env,timeoutMs:65000});
    signal.addEventListener('abort',abort,{once:true});
    await client.initialize();
    const session=await client.newSession();
    const selected=await client.selectModel(session,model);
    signal.throwIfAborted();
    return {model:selected,answer:await client.prompt(prompt)};
  }finally{
    signal.removeEventListener('abort',abort);
    client?.close();
    // Remove only our own known files, never agent-created content.
    try{fs.unlinkSync(safePath(cwd,'.agents','agents','galatea-dialogue.md'));fs.rmdirSync(cards);fs.rmdirSync(path.dirname(cards));fs.rmdirSync(cwd);}catch{}
  }
}

export function manualRoute(rt,job){
  const key=job.chat.ref.key;
  if(!rt.cfg.adminRoot || !key.startsWith('private:') || !rt.identity?.ownerQQ || job.proactive || job.internalVideo || !job.source)return null;
  const cfg=handoffView(rt.cfg.adminRoot,rt.identity);
  if(cfg.agent==='off' || key!=='private:'+cfg.peerQQ || job.sources.some(s=>s.qq!==cfg.peerQQ||s.receivedAt<cfg.startedAt))return null;
  if(qqVoiceChoice(rt,job,{enabled:chatVoiceEnabled(rt),chance:0}).forced)return null;
  return cfg;
}

function sharedRecord(dir,payload,status,receipt){
  fs.mkdirSync(dir,{recursive:true});
  const {inputIds,agent,model,at}=payload;
  const entry={inputIds,agent,model,at,status,...(receipt?{receipt}:{})};
  if(receipt){
    const f=safePath(dir,'confirmed.json'),rows=read(f,[]);
    if(!rows.some(r=>r.receipt===receipt))atomicJson(f,[...rows.slice(-7),{inputIds,receipt}]);
  }
  atomicJson(safePath(dir,'turn-'+inputIds[0]+'.json'),entry);
  atomicJson(safePath(dir,'latest.json'),entry);
  return entry;
}
export async function resumeHandoff(rt){
  if(!rt.cfg.adminRoot || rt.closed)return;
  const cfg=handoffView(rt.cfg.adminRoot,rt.identity);
  if(!cfg.taskId)return;
  const dir=safePath(rt.cfg.adminRoot,'qq-agent-receipts',cfg.scope,cfg.run);
  await recoverSharedReply(rt,cfg,()=>handoffView(rt.cfg.adminRoot,rt.identity).run===cfg.run,
    (...args)=>sharedRecord(dir,...args));
}

// The OneBot host holds the deployment's existing exclusive QQ writer lease.
// Claim each input before generation. An uncertain wire result is never retried.
export async function runManualHandoff(rt,job,cfg,{dsh,hydrogen=hydrogenReply}){
  const {chat}=job, key=chat.ref.key, admin=rt.cfg.adminRoot;
  const dir=safePath(admin,'qq-agent-receipts',cfg.scope,cfg.run);
  if(!cfg.global&&!retainUnclaimed(rt,job,dir)){rt.pump(key);return;}
  const {sources}=job;
  const ctl=new AbortController(),pending={source:job.source,sources,controller:ctl,manualHandoff:true,urgent:true};
  rt.active.set(key,pending);
  const ids=sources.map(s=>s.messageId);
  let historyRows=[],entry,claimed=false;
  const latest=()=>{atomicJson(safePath(dir,'latest.json'),entry);};
  const current=()=>!ctl.signal.aborted&&!rt.closed&&!rt.bridge.stopped&&rt.active.get(key)===pending&&
    currentPolicy(rt,cfg).run===cfg.run&&(!cfg.global||currentPolicy(rt,cfg).revision===cfg.routing.revision)&&
    ![...sources,...historyRows].some(s=>rt.isWithdrawnQQSource(key,s.messageId,s)||cfg.global&&!shareable(rt,key,s));
  try{
    if(!ids.length||ids.some(id=>!messageId.test(id)))return;
    fs.mkdirSync(dir,{recursive:true});
    if(!cfg.global&&!claimInputs(dir,ids))return;
    entry={agent:cfg.agent,inputIds:ids,status:'generating',at:Date.now()};claimed=true;latest();
    const historyFile=safePath(dir,'confirmed.json');
    const history=read(historyFile,[]);
    const recent=new Map(rt.store.recent(key,200).map(s=>[s.direction+':'+s.messageId,s]));
    const lines=[];
    for(const turn of history){
      const batch=turn.inputIds.map(id=>recent.get('in:'+id));
      const reply=recent.get('out:'+turn.receipt);
      if(!reply || batch.some(s=>!s) || [...batch,reply].some(s=>rt.isWithdrawnQQSource(key,s.messageId,s)||cfg.global&&!shareable(rt,key,s)))continue;
      historyRows.push(...batch,reply);
      lines.push({from:'对方',text:batch.map(directText).join('\n')},{from:'你',text:reply.text});
    }
    const literal=sources.map(s=>recent.get('in:'+s.messageId));
    if(literal.some(row=>!row||cfg.global&&!shareable(rt,key,row))||sources.some(row=>!row.plainQQText&&!(cfg.global&&row.taggedQQText))){
      entry.status='text-only';return;
    }
    if(!current()){entry.status='cancelled';return;}
    const note='你在同一个 QQ 私聊里接话。用中文回应这一条，直接说你会发出去的话。';
    const letters=literal.map(directText);
    const context=cfg.taskId?sharedPlannerContext(rt,cfg,letters.join('\n')):null;
    const instructions=cfg.global?(key.startsWith('group:')?'在当前 QQ 群里回复本条消息。未点名的续聊若不需参与只答 __SKIP__。':'在当前 QQ 私聊里回复本条消息。')+
      '仅能用文字聊天。没有任何工具执行结果，不声称已修改日程、发出通知或完成联网操作。直接给出回复正文。':note;
    const prompt=instructions+'\n'+JSON.stringify({...context?.material,linkedAccount:linkedSpeaker(rt,key),最近已送达:lines,本次来信:letters});
    let route=boundSelection(rt,cfg,dir);
    entry.agent=route.active;
    if(route.paused){entry.status='quota-reserve';return;}
    const generate=()=>entry.agent==='dsh'?dsh(prompt,ctl.signal):hydrogen(admin,cfg.scope,prompt,ctl.signal);
    let result;
    for(let attempt=0;attempt<2;attempt++){
      latest();
      if(cfg.global&&entry.agent==='dsh'){
        // No model answer, side effect or wire attempt exists yet. Re-enter the
        // ordinary DSH pipeline with this input's existing deduplication claim.
        job.globalNativeResume=true;
        const queue=rt.jobs.get(key)??[];queue.unshift(job);rt.jobs.set(key,queue);
        entry.status='queued-native';return;
      }
      try{result=await generate();break;}
      catch(error){
        if(!cfg.routing||!quotaError(error))throw error;
        const policy=currentPolicy(rt,cfg);
        if(!current()||(cfg.global?policy.revision:policy.routing?.revision)!==cfg.routing.revision){entry.status='cancelled';return;}
        route=boundSelection(rt,cfg,dir,entry.agent);
        if(route.paused||route.active===entry.agent||attempt===1){entry.status='quota-reserve';return;}
        entry.agent=route.active;
      }
    }
    entry.model=result.model;
    if(!current()){entry.status='cancelled';return;}
    if(typeof result.answer!=='string'||!result.answer.trim()||result.answer.length>4000)throw Error('invalid-answer');
    if(cfg.global&&/^__SKIP__[。.!！]?$/i.test(result.answer.trim())){entry.status='skipped';return;}
    if(context?.edit){
      const payload={agent:entry.agent,model:result.model,answer:result.answer.trim(),inputIds:ids,historyIds:historyRows.map(r=>r.messageId),at:entry.at};
      const saved=commitSharedReply(rt,cfg,context,payload);
      if(saved.status!=='saved'){entry.status=saved.status;return;}
      entry.status='ready';latest();
      await deliverSharedReply(rt,cfg,{input:ids[0],payload,state:'ready'},chat,current,(...args)=>{entry=sharedRecord(dir,...args);});
      return;
    }
    entry.status='sending';latest();
    chat.socialLastSentMessageId='';
    const ok=await rt.bridge.sendSegments(chat,[{type:'text',data:{text:result.answer.trim()}}],current);
    const receipt=String(chat.socialLastSentMessageId||'');
    if(!ok||rt.bridge.opts.config.dryRun||!messageId.test(receipt)){entry.status='unconfirmed';return;}
    entry.status='delivered';entry.receipt=receipt;
    atomicJson(historyFile,[...history.slice(-7),{inputIds:ids,receipt}]);
  }catch(error){
    if(entry)entry.status=entry.status==='sending'?'unconfirmed':ctl.signal.aborted?'cancelled':
      (['auth','quota','model-unavailable','timeout','quota-reserve'].includes(error.kind??error.message)?(error.kind??error.message):'failed');
  }finally{
    try{if(claimed){atomicJson(safePath(dir,'turn-'+ids[0]+'.json'),entry);latest();}}finally{
      if(rt.active.get(key)===pending)rt.active.delete(key);
      rt.pump(key);
    }
  }
}
