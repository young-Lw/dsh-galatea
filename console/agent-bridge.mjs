import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {acpConnection, acpModelCatalog, antigravityQuotaPool, quotaMatchesModel, AcpError} from '../packages/dsh-social-runtime/acp-session.mjs';
import {agentRouting,quotaDecision,recoveryDecision} from '../packages/dsh-social-runtime/agent-routing.mjs';
import {statusLineCommand,usageQuota,createQuotaMonitor} from './antigravity-quota.mjs';
import {handoffView,selectHandoff,configureHandoffRouting,globalRoutingView,configureGlobalRouting} from '../packages/dsh-social-runtime/manual-handoff.mjs';
import {dshModelCatalogSnapshot,requestDshModelCatalog} from '../packages/dsh-social-runtime/model-route.mjs';
import {ReminderStore} from '../packages/dsh-social-runtime/reminder-store.mjs';
import {atomicJson, safePath} from '../packages/dsh-social-runtime/store.mjs';

const sample = '朋友问你：“决赛海报用的什么字体？”你手上没有那张图。用一句日常中文回应，不用工具。';
const ident = /^[a-z][a-z0-9-]{0,47}$/;
const safeModel = /^[\p{L}\p{N}._:@/() +\-]{0,150}$/u;
const notices = {
  missing:'未找到 Agent 程序。请先安装对应的 ACP 客户端。',
  auth:'协议已连接。请先在该 Agent 的官方客户端登录，然后再试。',
  quota:'Agent 报告本次请求的额度已用尽。',
  'model-unavailable':'当前会话未提供所选模型，请核对官方客户端中的模型名称或 ID。',
  protocol:'程序的回复与 ACP v1 协议不匹配。', timeout:'等待 Agent 超时。',
  closed:'Agent 已提前退出。', start:'程序启动失败。', incomplete:'Agent 没有完成这次试答。',
  'agent-error':'Agent 拒绝了本次请求，请在它自己的客户端核对状态。',
};
const pickDefault = id => id === 'antigravity' ? 'gemini-4-hydrogen' : '';
const blank = id => ({agent:id,model:pickDefault(id),launcher:'',executable:'',proxy:'',wake:false});
const exec = promisify(execFile);
function localFile(value, kinds) {
  if (value === '') return '';
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) ||
      /[\u0000-\u001f"<>|]/.test(value) || value.length > 1024 ||
      process.platform === 'win32' && (!/^[A-Z]:[\\/][^:]*$/i.test(value) || !kinds.includes(path.extname(value).toLowerCase())) ||
      !fs.statSync(value,{throwIfNoEntry:false})?.isFile()) throw Error('请填写已存在的本机程序或启动器的绝对路径');
  return path.normalize(value);
}
function loopbackProxy(value) {
  if (value === '') return '';
  let url;
  try { url = new URL(value); } catch { throw Error('代理设置须为本机 HTTP 或 HTTPS 地址及端口'); }
  if (!['http:','https:'].includes(url.protocol) || !['127.0.0.1','localhost','[::1]'].includes(url.hostname) ||
      !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('代理设置须为本机 HTTP 或 HTTPS 地址及端口');
  return url.origin;
}
function clientEnv(proxy) {
  const keys = /^(?:PATH|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|TMP|TEMP|TMPDIR|WINDIR|SYSTEMROOT|COMSPEC|LOCALAPPDATA|APPDATA|LANG|LC_ALL|SYSTEMDRIVE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROCESSOR_ARCHITECTURE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|XDG_(?:CONFIG|CACHE|DATA)_HOME)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => keys.test(key)));
  if (proxy) {
    for (const key of Object.keys(env)) if (/^(?:https?|all)_proxy$/i.test(key)) delete env[key];
    Object.assign(env,{HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy});
  }
  return env;
}
async function startLauncher(file) {
  if (process.platform !== 'win32') throw Error('自定义桌面唤醒目前支持 Windows');
  const powershell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  // ShellExecute preserves the shortcut's own target, arguments and working directory.
  // The path is passed as data. It is never interpolated into PowerShell source.
  const script = "$ErrorActionPreference='Stop'; $f=$env:GALATEA_WAKE_FILE; if ([IO.Path]::GetExtension($f) -ieq '.lnk') { Start-Process -FilePath $f -WindowStyle Hidden } else { Start-Process -FilePath $f -WorkingDirectory ([IO.Path]::GetDirectoryName($f)) -WindowStyle Hidden }";
  await exec(powershell,['-NoProfile','-NonInteractive','-Command',script],{env:{...clientEnv(),GALATEA_WAKE_FILE:file},windowsHide:true,timeout:12000});
}
function loadJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  if (fs.statSync(file).size > 65536) throw Error('外部 Agent 设置文件过大');
  return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}
function builtin() {
  const windows = process.platform === 'win32';
  const executable = windows ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(),'AppData','Local'),'agy','bin','agy.exe') : path.join(os.homedir(),'.local','bin','agy');
  return {id:'antigravity',label:'Antigravity',executable,args:['acp']};
}
function profiles(admin) {
  const rows = loadJson(safePath(admin,'acp-agents.json'),[]);
  if (!Array.isArray(rows) || rows.length > 24) throw Error('外部 Agent 登记格式有误');
  const result = new Map([['antigravity',builtin()],['custom',{id:'custom',label:'其他 ACP Agent',executable:'',args:[]}]]);
  for (const row of rows) {
    if (!row || typeof row.id!=='string' || !ident.test(row.id) || Object.hasOwn(Object.prototype,row.id) || ['dsh','prototype'].includes(row.id) || result.has(row.id) || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 80 ||
        typeof row.executable !== 'string' || !path.isAbsolute(row.executable) || /^[\\/]{2}/.test(row.executable) || /[\u0000-\u001f]/.test(row.executable) ||
        !Array.isArray(row.args) || row.args.length > 24 || row.args.some(a => typeof a !== 'string' || a.length > 1024 || a.includes('\0')))
      throw Error('外部 Agent 登记格式有误');
    result.set(row.id,row);
  }
  return result;
}
function quotaRows(admin,agent,model,epoch=0) {
  const raw=loadJson(safePath(admin,'agent-quota-'+agent+'.json'),null);
  const input=Array.isArray(raw?.windows)?raw.windows:[raw];
  return input.filter(r=>r && r.agent===agent && (!epoch || (r.source==='official-usage'?r.connectionEpoch===epoch:r.observedAt>epoch)) && quotaMatchesModel(r,agent,model) &&
    r.kind==='available' && r.authoritative===true && ['percent','tokens'].includes(r.unit) && Number.isFinite(r.remaining) && r.remaining>=0 &&
    (r.unit==='percent'?r.remaining<=100:Number.isSafeInteger(r.remaining)) && Number.isFinite(r.observedAt) && Number.isFinite(r.validUntil)).slice(0,16)
    .map(r=>({kind:'available',authoritative:true,agent,window:['five-hour','weekly'].includes(r.window)?r.window:'account',unit:r.unit,
      remaining:r.remaining,observedAt:r.observedAt,validUntil:r.validUntil,...(r.pool?{pool:r.pool}:{}),...(Number.isFinite(r.resetAt)?{resetAt:r.resetAt}:{})}));
}
async function queryUsage(executable,proxy,signal) {
  let stdout;
  try{
    ({stdout}=await exec(executable,['usage','--json'],{cwd:os.tmpdir(),env:clientEnv(proxy),signal,windowsHide:true,timeout:30000,maxBuffer:1024*1024}));
  }catch(error){
    if(error.code==='ENOENT')throw Error('找不到 agy。请在连接设置里选好官方 CLI 并确认。');
    if(error.killed)throw Error('等待官方 CLI 查询超时。请检查连接设置中保存的代理。');
    throw Error('官方 CLI 查询失败。请核对它是否已登录、支持 usage --json，以及代理能否连接。');
  }
  try{return JSON.parse(stdout);}catch{throw Error('官方 CLI 返回的数据格式无法识别。');}
}
export function createAgentBridge(admin, {connect = acpConnection, launch = startLauncher,readUsage=queryUsage,identity=()=>({}),plannerRoot,monitorClock} = {}) {
  const prefs = () => safePath(admin,'acp-preview.json');
  let busy = false, waking, dshCatalogRequest;
  const catalogs = new Map();
  const lastWake=new Map();
  const defaultPolicy = {primary:'dsh',autoSwitch:false,fallbacks:[],warnLow:false};
  const read = () => loadJson(prefs(),{selected:'antigravity',choices:{}});
  const monitor=createQuotaMonitor(admin,async signal=>{
    const config=read(),choice=config.choices.antigravity||{},epoch=config.quotaChangedAt?.antigravity||0;
    if(!connected(config).includes('antigravity'))throw Error('尚未接入这个 Agent');
    const executable=choice.executable||builtin().executable;
    const started=Date.now(),proxy=loopbackProxy(choice.proxy||'');
    const snapshot=usageQuota(await readUsage(executable,proxy,signal));
    if(signal.aborted)return false;
    const currentConfig=read(),current=currentConfig.choices.antigravity||{};
    if(!connected(currentConfig).includes('antigravity')||(currentConfig.quotaChangedAt?.antigravity||0)!==epoch||(current.executable||builtin().executable)!==executable || (current.proxy||'')!==(choice.proxy||''))throw Error('连接设置已更改。请用新设置再刷新一次。');
    for(const row of snapshot.windows){row.source='official-usage';row.connectionEpoch=epoch;}
    const destination=safePath(admin,'agent-quota-antigravity.json');
    const previous=loadJson(destination,null)?.windows;
    if(!Array.isArray(previous)||!previous.some(w=>w?.source==='official-usage'&&w.connectionEpoch===epoch&&w.observedAt>started))atomicJson(destination,snapshot);
    return snapshot.windows.length>0;
  },monitorClock);
  const wakeIds=s=>s.wakeAgents??(s.choices[s.selected]?.wake?[s.selected]:[]);
  function routedAgents(){
    const who=identity(),global=globalRoutingView(admin,who),privateView=handoffView(admin,who);
    return [global.enabled&&global.primary,...(global.autoSwitch?global.fallbacks||[]:[]),privateView.agent,
      ...(privateView.routing?.autoSwitch?privateView.routing.fallbacks||[]:[])];
  }
  function connected(settings){
    if(Array.isArray(settings.connectedAgents))return settings.connectedAgents;
    // Legacy profiles were also written for unconfirmed trials. Preserve live uses and the saved editor values separately.
    const selected=settings.choices[settings.selected];
    const ids=[...wakeIds(settings),...routedAgents(),settings.quotaPreferences?.primary??settings.policy?.primary,
      monitor.status().enabled&&'antigravity',selected?.executable&&settings.selected];
    const all=profiles(admin);
    return [...new Set(ids.filter(id=>all.has(id)))];
  }
  const selectedLaunchers=(settings,all)=>wakeIds(settings).filter(id=>all.has(id)&&connected(settings).includes(id));
  function requireConnected(...ids){
    const active=connected(read());
    if(ids.some(id=>id&&id!=='off'&&id!=='dsh'&&!active.includes(id)))throw Error('请先在「外部连接与唤醒」接入这个 Agent 并确认。');
  }
  function overview(){
    const who=identity(),globalRoute=globalRoutingView(admin,who),handoff=handoffView(admin,who),selected=handoff.agent!=='off';
    const owner=selected&&handoff.peerQQ===who.ownerQQ,latest=handoff.latest;
    const reply=globalRoute.enabled?{agent:globalRoute.activeAgent||globalRoute.primary,primary:globalRoute.primary,paused:globalRoute.routePaused,scope:'global',autoSwitch:globalRoute.autoSwitch,suspendedPrivate:selected,lastDelivered:null}:
      {agent:handoff.activeAgent??handoff.agent,...(handoff.routing?{primary:handoff.agent,paused:handoff.routePaused}:{}),scope:selected?(owner?'owner':'selected'):'all',peerTail:selected&&!owner?handoff.peerQQ.slice(-4):'',
      lastDelivered:latest?.status==='delivered'&&latest.receipt?latest.agent:null};
    const settings=read(),all=profiles(admin);
    const dshRoute=loadJson(safePath(admin,'runtime-status.json'),null)?.chatRoute;
    const antigravity=settings.choices.antigravity||blank('antigravity');
    const dshCatalog=dshModelCatalogSnapshot(admin)?.choices;
    const externalModel=antigravity.model||pickDefault('antigravity');
    if(reply.agent==='antigravity'){
      reply.model=externalModel;
      reply.modelLabel=antigravity.modelLabel||(externalModel==='gemini-4-hydrogen'?'Gemini 4 Hydrogen':externalModel);
    }else if(dshRoute?.model){
      reply.model=dshRoute.model;
      reply.modelLabel=dshCatalog?.find(r=>r.id===dshRoute.provider+'/'+dshRoute.model)?.label||dshRoute.model;
    }
    if(reply.lastDelivered)reply.deliveredModel=latest?.model;

    const launchers=selectedLaunchers(settings,all).map(id=>{
      const value=settings.choices[id]?.launcher||'';
      let available=false;
      try{available=Boolean(localFile(value,['.lnk','.exe','.cmd','.bat']));}catch{}
      return {id,label:all.get(id).label,file:path.basename(value),available};
    });
    return {reply,launchers};
  }
  function view() {
    const all = profiles(admin);
    const settings=read(),{selected,choices}=settings,policy=settings.policy??defaultPolicy,wake=wakeIds(settings);
    const preferences={primary:settings.quotaPreferences?.primary??policy.primary,
      warnLow:settings.quotaPreferences?.warnLow??policy.warnLow,reserves:policy.reserves??{}};
    const active=connected(settings).filter(id=>all.has(id));
    const summaries=Object.fromEntries(active.map(id=>[id,quotaRows(admin,id,choices[id]?.model||pickDefault(id),settings.quotaChangedAt?.[id])]));
    const dshModel=loadJson(safePath(admin,'runtime-status.json'),null)?.chatRoute?.model;
    summaries.dsh=dshModel?quotaRows(admin,'dsh',dshModel):[];
    return {agents:[...all.values()].map(p => ({id:p.id,label:p.label,connected:active.includes(p.id),canPollQuota:p.id==='antigravity'&&Boolean(antigravityQuotaPool(choices[p.id]?.model||pickDefault(p.id)))})),selected:active.includes(selected)?selected:active[0]||'',
      choices:Object.fromEntries([...all.keys()].map(id => [id,{...blank(id),...choices[id],wake:wake.includes(id)}])),policy,preferences,sample,
      quota:summaries,monitor:monitor.status(),statusLineCommand:statusLineCommand(admin),handoff:handoffView(admin,identity()),globalRouting:globalRoutingView(admin,identity())};
  }
  async function wakeSelected() {
    if (waking) return waking;
    const settings=read(),all=profiles(admin),ids=selectedLaunchers(settings,all);
    if(!ids.length)return null;
    waking=(async()=>{
      const notices=[];
      for(const id of ids){
        const name=all.get(id).label;
        try{
          const file=localFile(settings.choices[id]?.launcher,['.lnk','.exe','.cmd','.bat']);
          if(!file)throw Error('missing');
          const key=process.platform==='win32'?file.toLowerCase():file;
          if(Date.now()-(lastWake.get(key)||0)<45000){notices.push(name+' 刚刚已唤醒');continue;}
          await launch(file);lastWake.set(key,Date.now());notices.push('已调用 '+name+' 的启动器');
        }catch{notices.push(name+' 未能启动，请在「Agent 与额度」检查路径');}
      }
      return notices.join('。')+'。';
    })().finally(()=>{waking=undefined;});
    return waking;
  }
  async function command(input) {
    if(input?.action==='dsh-models'){
      if(Object.keys(input).length!==1)throw Error('模型目录请求格式有误');
      if(!dshCatalogRequest)dshCatalogRequest=requestDshModelCatalog(admin).finally(()=>{dshCatalogRequest=undefined;});
      return dshCatalogRequest;
    }
    if(['refresh-quota','refresh-antigravity-quota','quota-monitor'].includes(input?.action)){
      const id=input.agent??(input.action==='refresh-quota'?'':'antigravity');
      const setting=input.action==='quota-monitor';
      if(Object.keys(input).some(k=>!['agent','action',...(setting?['enabled']:[])].includes(k)))throw Error('额度查询只使用已保存的连接。');
      requireConnected(id);
      if(id!=='antigravity'||!antigravityQuotaPool(read().choices[id]?.model||pickDefault(id)))throw Error('这个连接没有可查询的额度来源。');
      if(setting)monitor.configure(input.enabled);else await monitor.refresh();
      return view();
    }
    if(input?.action==='disconnect'){
      const id=input.agent,state=read();
      if(Object.keys(input).length!==2||!profiles(admin).has(id))throw Error('请选择一个外部连接');
      if(routedAgents().includes(id))throw Error('这个连接仍是 QQ 的回复者或备用。请先在「QQ 文字回复」更改并确认。');
      state.connectedAgents=connected(state).filter(agent=>agent!==id);
      state.wakeAgents=wakeIds(state).filter(agent=>agent!==id);
      state.quotaChangedAt??={};state.quotaChangedAt[id]=Math.max(Date.now(),(state.quotaChangedAt[id]||0)+1);
      if(state.selected===id)state.selected=state.connectedAgents[0]||'';
      if((state.quotaPreferences?.primary??state.policy?.primary)===id)state.quotaPreferences={warnLow:state.quotaPreferences?.warnLow??state.policy?.warnLow??false,primary:'dsh'};
      atomicJson(prefs(),state);
      if(id==='antigravity'){monitor.configure(false);monitor.connectionChanged();}
      return view();
    }
    if(input?.action==='live-routing'){
      if(Object.keys(input).some(k=>!['routing','action'].includes(k)))throw Error('私聊额度策略设置格式有误');
      if(globalRoutingView(admin,identity()).enabled)throw Error('请先将 QQ 全局回复设置恢复为沿用原有聊天方式。');
      requireConnected(input.routing?.primary,...(Array.isArray(input.routing?.fallbacks)?input.routing.fallbacks:[]));
      return configureHandoffRouting(admin,identity(),input.routing);
    }
    if(input?.action==='global-routing'){
      const {routing,expectedRevision}=input;
      if(!routing||typeof routing.enabled!=='boolean'||Object.keys(input).some(k=>!['routing','action','expectedRevision'].includes(k))||
          Object.keys(routing).some(k=>!['enabled','primary','autoSwitch','fallbacks','returnWhenReady'].includes(k)))throw Error('全局回复设置格式有误');
      const who=identity(),current=globalRoutingView(admin,who);
      if(expectedRevision!==undefined&&expectedRevision!==(current.revision??null))throw Error('全局回复设置已在另一个窗口修改。请刷新并重新确认。');
      if(routing.enabled)requireConnected(routing.primary,...(Array.isArray(routing.fallbacks)?routing.fallbacks:[]));
      return configureGlobalRouting(admin,who,routing);
    }
    if(['manual','planner-items'].includes(input?.action) && Object.keys(input).every(key=>['action','agent','peerQQ','taskId'].includes(key))){
      const who=identity(),peer=input.peerQQ||who.ownerQQ;
      if(globalRoutingView(admin,who).enabled)throw Error('请先将 QQ 全局回复设置恢复为沿用原有聊天方式。');
      const items=()=>plannerRoot?new ReminderStore(plannerRoot).list({account:who.botQQ,owner:peer,scope:'private:'+peer})
        .filter(r=>r.status==='active'&&r.schedule.kind==='once').map(r=>({id:r.id,label:r.text+' · '+r.schedule.date+' '+r.schedule.time})):[];
      if(input.action==='planner-items')return {items:items()};
      if(input.taskId && input.agent!=='off' && !items().some(r=>r.id===input.taskId))throw Error('请重新选择这个私聊的手账事项');
      requireConnected(input.agent);
      return selectHandoff(admin,who,input.agent,input.peerQQ,input.agent==='off'?'':input.taskId);
    }
    if(input?.action==='preferences'){
      const p=input.preferences;
      if(!p || Object.keys(input).some(k=>!['action','preferences'].includes(k)) ||
        Object.keys(p).some(k=>!['primary','warnLow','reserves'].includes(k)))throw Error('额度设置格式有误');
      const {primary,warnLow,reserves}=agentRouting({...p,autoSwitch:false,fallbacks:[]},['dsh',...profiles(admin).keys()]);
      const saved=read();
      requireConnected(primary);
      saved.quotaPreferences={primary,warnLow};
      // Keep the QQ worker's existing reserve location and legacy preview choices.
      saved.policy={...(saved.policy??defaultPolicy),reserves};
      atomicJson(prefs(),saved);
      return view();
    }
    if (input?.action === 'policy' || input?.action === 'rehearse') {
      if (Object.keys(input).some(k => !['action','policy'].includes(k))) throw Error('接班设置格式有误');
      const ids=['dsh',...profiles(admin).keys()];
      const policy=agentRouting(input.policy,ids);
      if(input.action==='policy'){
        const state=read();state.policy=policy;atomicJson(prefs(),state);return view();
      }
      const exhausted=quotaDecision(policy,policy.primary,{kind:'exhausted'},[policy.primary]);
      const at=Date.now(),report={kind:'available',agent:policy.primary,authoritative:true,observedAt:at,validUntil:at+60000,unit:'percent',remaining:5};
      const reserve=policy.reserves[policy.primary];
      const previousBlocks=[{window:'five-hour',resetAt:at},{window:'weekly',resetAt:at+172800000}];
      const recovering={primary:policy.primary,active:policy.fallbacks[0],previousBlocks,now:at};
      const refill={...report,remaining:100,window:'five-hour'};
      const week={...report,unit:'percent',remaining:0,window:'weekly',resetAt:at+172800000};
      return {exhausted,low:quotaDecision(policy,policy.primary,report),
        shortRecovered:recoveryDecision(policy,{...recovering,readings:[refill,week]}),
        bothRecovered:recoveryDecision(policy,{...recovering,readings:[refill,{...week,remaining:100}]}),
        reserve:reserve?quotaDecision(policy,policy.primary,{...report,unit:reserve.unit,remaining:reserve.value}):null,
        unknown:quotaDecision(policy,policy.primary,{kind:'unknown'})};
    }
    if (!input || !['save','check','sample','models'].includes(input.action) ||
        Object.keys(input).some(k => !['action','agent','model','executable','launcher','proxy','wake'].includes(k)) || typeof input.agent !== 'string' ||
        typeof input.model !== 'string' || !safeModel.test(input.model) || typeof input.wake !== 'boolean') throw Error('外部 Agent 设置格式有误');
    const registered = profiles(admin).get(input.agent);
    if (!registered) throw Error('外部 Agent 设置没有这个登记项');
    const executable = localFile(input.executable,['.exe']);
    const launcher = localFile(input.launcher,['.lnk','.exe','.cmd','.bat']);
    const proxy = loopbackProxy(input.proxy);
    if (input.wake && !launcher) throw Error('请先设置外部 Agent 启动器');
    const profile = {...registered,executable:executable || registered.executable};
    const model = input.model.trim() || pickDefault(profile.id);
    const connectionKey = JSON.stringify([profile.executable,profile.args,proxy]);
    if (input.action === 'save') {
      const state = read();
      if(!profile.executable)throw Error('请先填写 ACP 程序路径。');
      state.connectedAgents=[...new Set([...connected(state),profile.id])];
      const prior=state.choices[profile.id]||blank(profile.id);
      const connectionChanged=(prior.executable||registered.executable)!==profile.executable||(prior.proxy||'')!==proxy;
      const changed=connectionChanged||(prior.model||pickDefault(profile.id))!==model;
      const samePool=profile.id==='antigravity'&&antigravityQuotaPool(model)&&antigravityQuotaPool(model)===antigravityQuotaPool(prior.model||pickDefault(profile.id));
      const quotaChanged=changed&&(connectionChanged||!samePool);
      if(quotaChanged){
        state.quotaChangedAt??={};
        state.quotaChangedAt[profile.id]=Math.max(Date.now(),(state.quotaChangedAt[profile.id]||0)+1);
      }
      state.wakeAgents=wakeIds(state).filter(id=>id!==profile.id);
      if(input.wake)state.wakeAgents.push(profile.id);
      state.selected = profile.id;
      const found=catalogs.get(profile.id);
      const modelLabel=(found?.key===connectionKey?found.choices.find(row=>row.id===model)?.label:null)||
        (model===prior.model&&(prior.executable||registered.executable)===profile.executable&&(prior.proxy||'')===proxy?prior.modelLabel:null);
      state.choices[profile.id] = {agent:profile.id,model,...(modelLabel?{modelLabel}:{}),executable,launcher,proxy,wake:input.wake};
      atomicJson(prefs(),state);
      if(quotaChanged&&profile.id==='antigravity'){
        if(!antigravityQuotaPool(model))monitor.configure(false);
        monitor.connectionChanged();
      }
      return view();
    }
    if (busy) throw Error('外部 Agent 检查正在进行');
    if (input.action==='sample') {
      const state=read(),policy=state.policy??defaultPolicy;
      const readings=quotaRows(admin,profile.id,model,state.quotaChangedAt?.[profile.id]);
      if (readings.some(r=>['pause','switch'].includes(quotaDecision(policy,profile.id,r).action)))
        return {status:'reserve',message:'本机额度来源报告已用完或已到保留线，本次试答已暂停。'};
    }
    if (!fs.existsSync(profile.executable)) return {status:'missing',message:notices.missing};
    busy = true;
    let client, cwd, hello;
    try {
      cwd = fs.mkdtempSync(path.join(os.tmpdir(),'galatea-acp-'));
      client = connect(profile,cwd,{env:clientEnv(proxy)});
      hello = await client.initialize();
      if (input.action === 'check') return {status:'connected',agent:hello.name,protocol:hello.protocol,message:'ACP v1 已连接。试答会核对登录和模型。'};
      const session = await client.newSession();
      if (input.action === 'models') {
        const {choices,current}=acpModelCatalog(session);
        catalogs.set(profile.id,{key:connectionKey,choices});
        return {status:'models',choices,current,message:choices.length?'已读取连接提供的模型。':'此连接没有公开模型列表。'};
      }
      const selected = await client.selectModel(session,model);
      const answer = await client.prompt(sample);
      return {status:'answered',agent:hello.name,model:selected,answer};
    } catch (err) {
      const status = err instanceof AcpError && Object.hasOwn(notices,err.kind) ? err.kind : 'start';
      return {status,protocol:hello?.protocol,message:notices[status]};
    } finally {
      client?.close();
      // The only directory created here was empty. Never recursively remove agent-created files.
      try { if (cwd) fs.rmdirSync(cwd); } catch {}
      busy = false;
    }
  }
  function startMonitor(){
    const settings=read();
    if(monitor.status().enabled&&(!connected(settings).includes('antigravity')||!antigravityQuotaPool(settings.choices.antigravity?.model||pickDefault('antigravity'))))monitor.configure(false);
    monitor.start();
  }
  return {view,command,wakeSelected,overview,startMonitor,stopMonitor:monitor.stop};
}
