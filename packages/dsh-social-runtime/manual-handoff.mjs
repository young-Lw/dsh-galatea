import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {acpConnection} from './acp-session.mjs';
import {directText} from './inbound-content.mjs';
import {agentRouting,nextBoundAgent,quotaDecision} from './agent-routing.mjs';
import {sharedPlannerContext,commitSharedReply,deliverSharedReply,recoverSharedReply} from './shared-planner.mjs';

const read=(file,fallback)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
const digest=s=>createHash('sha256').update(s).digest('hex');
const qq=/^[1-9]\d{4,14}$/;
const messageId=/^-?\d{1,24}$/;
const modes=['dsh','antigravity'];
const configFile=admin=>safePath(admin,'qq-manual-agent.json');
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
    if(!model||row?.model!==model||row.agent!==id||row.kind!=='available'||row.authoritative!==true)return false;
    if(id==='antigravity'&&epoch)return row.source==='official-usage'&&row.connectionEpoch===epoch&&row.observedAt>=Math.max(epoch,after);
    return row.observedAt>Math.max(epoch,after);
  });
}
function boundSelection(rt,cfg,dir,rejected){
  if(!cfg.routing)return {active:cfg.agent,paused:false};
  const admin=rt.cfg.adminRoot,settings=read(safePath(admin,'acp-preview.json'),{});
  const file=safePath(dir,'routing-state.json'),prior=read(file,null);
  const current=prior?.revision===cfg.routing.revision?prior:{active:cfg.agent,stopped:{}};
  const policy={...cfg.routing,reserves:settings.policy?.reserves??{}};
  const readings={},pools={};
  for(const id of [policy.primary,...policy.fallbacks]){
    const choice=settings.choices?.[id]||{},epoch=settings.quotaChangedAt?.[id]||0;
    const route=id==='dsh'?rt.chatModel?.()??read(safePath(admin,'runtime-status.json'),{})?.chatRoute:null;
    const model=id==='antigravity'?(choice.model||'gemini-4-hydrogen'):route?.model;
    const key=digest(JSON.stringify([model,route?.provider,choice.executable,choice.proxy,epoch]));
    const old=current.pools?.[id];
    const changed=old&&old.key!==key;
    pools[id]={key,after:changed?(id==='antigravity'&&epoch?epoch:Date.now()):old?.after??0};
    readings[id]=poolReadings(admin,id,model,epoch,pools[id].after);
  }
  const next=nextBoundAgent(policy,current,readings,{rejected});
  atomicJson(file,{revision:cfg.routing.revision,...next,pools});
  return next;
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
  if(model!=='gemini-4-hydrogen')throw Error('hydrogen-model-required');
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
  return cfg;
}

function sharedRecord(dir,payload,status,receipt){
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
  const {chat,sources}=job, key=chat.ref.key, admin=rt.cfg.adminRoot;
  const dir=safePath(admin,'qq-agent-receipts',cfg.scope,cfg.run);
  const ctl=new AbortController(),pending={source:job.source,sources,controller:ctl,manualHandoff:true,urgent:true};
  rt.active.set(key,pending);
  const ids=sources.map(s=>s.messageId);
  let historyRows=[],entry,claimed=false;
  const latest=()=>{atomicJson(safePath(dir,'latest.json'),entry);};
  const current=()=>!ctl.signal.aborted&&!rt.closed&&!rt.bridge.stopped&&rt.active.get(key)===pending&&
    handoffView(admin,rt.identity).run===cfg.run&&![...sources,...historyRows].some(s=>rt.isWithdrawnQQSource(key,s.messageId,s));
  try{
    if(!ids.length||ids.some(id=>!messageId.test(id)))return;
    fs.mkdirSync(dir,{recursive:true});
    for(const id of new Set(ids)){
      try{fs.writeFileSync(safePath(dir,'in-'+id+'.claim'),'',{flag:'wx'});}catch(e){if(e.code==='EEXIST')return;throw e;}
    }
    entry={agent:cfg.agent,inputIds:ids,status:'generating',at:Date.now()};claimed=true;latest();
    const historyFile=safePath(dir,'confirmed.json');
    const history=read(historyFile,[]);
    const recent=new Map(rt.store.recent(key,200).map(s=>[s.direction+':'+s.messageId,s]));
    const lines=[];
    for(const turn of history){
      const batch=turn.inputIds.map(id=>recent.get('in:'+id));
      const reply=recent.get('out:'+turn.receipt);
      if(!reply || batch.some(s=>!s) || [...batch,reply].some(s=>rt.isWithdrawnQQSource(key,s.messageId,s)))continue;
      historyRows.push(...batch,reply);
      lines.push({from:'对方',text:batch.map(directText).join('\n')},{from:'你',text:reply.text});
    }
    const literal=sources.map(s=>recent.get('in:'+s.messageId));
    if(literal.some(row=>!row)||sources.some(row=>row.plainQQText!==true)){
      entry.status='text-only';return;
    }
    if(!current()){entry.status='cancelled';return;}
    const note='你在同一个 QQ 私聊里接话。用中文回应这一条，直接说你会发出去的话。';
    const letters=literal.map(directText);
    const context=cfg.taskId?sharedPlannerContext(rt,cfg,letters.join('\n')):null;
    const prompt=note+'\n'+JSON.stringify({...context?.material,最近已送达:lines,本次来信:letters});
    let route=boundSelection(rt,cfg,dir);
    entry.agent=route.active;
    if(route.paused){entry.status='quota-reserve';return;}
    const generate=()=>entry.agent==='dsh'?dsh(prompt,ctl.signal):hydrogen(admin,cfg.scope,prompt,ctl.signal);
    let result;
    for(let attempt=0;attempt<2;attempt++){
      latest();
      try{result=await generate();break;}
      catch(error){
        const kind=error.kind??error.code??error.message;
        if(!cfg.routing||!['quota','quota-reserve','insufficient_quota','insufficient_balance'].includes(kind))throw error;
        if(!current()||handoffView(admin,rt.identity).routing?.revision!==cfg.routing.revision){entry.status='cancelled';return;}
        route=boundSelection(rt,cfg,dir,entry.agent);
        if(route.paused||route.active===entry.agent||attempt===1){entry.status='quota-reserve';return;}
        entry.agent=route.active;
      }
    }
    entry.model=result.model;
    if(!current()){entry.status='cancelled';return;}
    if(typeof result.answer!=='string'||!result.answer.trim()||result.answer.length>4000)throw Error('invalid-answer');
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
