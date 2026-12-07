import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {atomicJson,safePath} from '../packages/dsh-social-runtime/store.mjs';

const buckets={'gemini-5h':'five-hour','gemini-weekly':'weekly'};
export function statusLineQuota(payload,now=Date.now()) {
  const windows=[];
  if (payload?.product!=='antigravity') return {windows};
  for (const [id,window] of Object.entries(buckets)) {
    const entry=payload.quota?.[id],fraction=entry?.remaining_fraction;
    if(!entry || entry.disabled || !Number.isFinite(fraction) || fraction<0 || fraction>1)continue;
    let resetAt=typeof entry.reset_time==='string'?Date.parse(entry.reset_time):NaN;
    if(!Number.isFinite(resetAt) && Number.isFinite(entry.reset_in_seconds) && entry.reset_in_seconds>=0)
      resetAt=now+entry.reset_in_seconds*1000;
    if(Number.isFinite(resetAt)&&resetAt<=now)continue;
    windows.push({kind:'available',authoritative:true,agent:'antigravity',pool:'gemini-shared',window,unit:'percent',
      remaining:fraction*100,observedAt:now,validUntil:Math.min(now+300000,Number.isFinite(resetAt)?resetAt:Infinity),
      ...(Number.isFinite(resetAt)?{resetAt}:{})});
  }
  return {windows};
}
export function usageQuota(payload,now=Date.now()) {
  const groups=payload?.command?.data?.groups;
  if(payload?.status!=='SUCCESS'||payload.command?.name!=='usage'||!Array.isArray(groups))throw Error('官方 CLI 没有返回可读的额度分组。请核对 CLI 版本与登录状态。');
  const quota={};
  for(const group of groups){
    if(!Array.isArray(group?.buckets))continue;
    for(const item of group.buckets){
      if(item && Object.hasOwn(buckets,item.id))quota[item.id]=item;
    }
  }
  return statusLineQuota({product:'antigravity',quota},now);
}
// The console service owns this clock. Opening a second browser tab adds no queries.
export function createQuotaMonitor(admin,query,{now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}) {
  const file=safePath(admin,'agent-quota-monitor.json'),interval=120000;
  let saved={enabled:false,lastAttemptAt:0,lastSuccessAt:0,lastError:'',nextCheckAt:0,failures:0};
  if(fs.existsSync(file)){
    try{
      const previous=JSON.parse(fs.readFileSync(file,'utf8'));
      if(typeof previous.enabled==='boolean')saved={...saved,...previous};
    }catch{/* A damaged opt-in must not start a provider process. */}
  }
  let running=false,timer,inFlight,controller,backgroundOnly=false,generation=0;
  const persist=()=>atomicJson(file,saved);
  const status=()=>({...saved,checking:Boolean(inFlight)});
  function schedule(){
    clearTimer(timer);
    if(!running||!saved.enabled||inFlight)return;
    const delay=Math.min(900000,Math.max(0,saved.nextCheckAt-now()));
    timer=setTimer(()=>{void refresh(true).catch(()=>{});},delay);
    timer.unref?.();
  }
  function refresh(background=false){
    if(inFlight){
      if(!background)backgroundOnly=false;
      return inFlight;
    }
    if(background&&(!running||!saved.enabled))return Promise.resolve();
    clearTimer(timer);
    controller=new AbortController();
    const {signal}=controller;
    const startedGeneration=generation;
    backgroundOnly=background;
    saved.lastAttemptAt=now();
    saved.nextCheckAt=saved.enabled?now()+interval:0;
    persist();
    inFlight=(async()=>{
      try{
        const available=await query(signal);
        if(signal.aborted||startedGeneration!==generation)return;
        if(!available)throw Error('官方 CLI 未提供有效的 Gemini 共享余量。');
        saved.lastSuccessAt=now();saved.failures=0;saved.lastError='';
      }catch(error){
        if(signal.aborted)return;
        if(startedGeneration!==generation)throw error;
        saved.failures=Math.min(8,saved.failures+1);
        saved.lastError='本次未取得新读数。请核对 CLI 登录、连接设置和代理。';
        throw error;
      }finally{
        if(!signal.aborted&&startedGeneration===generation){
          const wait=Math.min(900000,interval*2**saved.failures);
          saved.nextCheckAt=saved.enabled?now()+wait:0;
          persist();
        }
      }
    })().finally(()=>{controller=undefined;inFlight=undefined;schedule();});
    return inFlight;
  }
  return {
    status,refresh,
    connectionChanged(){
      generation++;
      saved.lastAttemptAt=0;saved.lastSuccessAt=0;saved.failures=0;saved.lastError='';
      saved.nextCheckAt=saved.enabled?now():0;
      if(backgroundOnly)controller?.abort();
      if(saved.enabled||fs.existsSync(file))persist();
      schedule();
    },
    configure(enabled){
      if(typeof enabled!=='boolean')throw Error('请选择是否启用后台额度监测');
      if(saved.enabled!==enabled){
        saved.enabled=enabled;saved.nextCheckAt=enabled?now():0;
        if(!enabled&&backgroundOnly)controller?.abort();
        persist();schedule();
      }
      return status();
    },
    start(){running=true;schedule();},
    stop(){running=false;clearTimer(timer);controller?.abort();},
  };
}
export function statusLineCommand(admin) {
  const args=[process.execPath,fileURLToPath(import.meta.url),admin];
  // The official client interprets the configured command in the platform shell.
  if(process.platform!=='win32' || args.some(arg=>/["%!\r\n]/.test(arg)))return '';
  return args.map(arg=>'"'+arg+'"').join(' ');
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const admin=process.argv[2];
  if(!admin || !path.isAbsolute(admin) || !fs.statSync(admin).isDirectory())throw Error('缺少本机控制台管理目录');
  let data='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){data+=chunk;if(data.length>1024*1024)throw Error('状态栏输入过大');}
  const snapshot=statusLineQuota(JSON.parse(data));
  const target=safePath(admin,'agent-quota-antigravity.json'),settings=safePath(admin,'acp-preview.json');
  // An open terminal can have a different login. Prefer a fresh query made by the saved QQ connection.
  const epoch=fs.existsSync(settings)?JSON.parse(fs.readFileSync(settings,'utf8').replace(/^\uFEFF/,''))?.quotaChangedAt?.antigravity||0:0;
  const existing=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8').replace(/^\uFEFF/,''))?.windows:null;
  if(!existing?.some(w=>w?.source==='official-usage'&&w.connectionEpoch===epoch&&w.validUntil>Date.now()))atomicJson(target,snapshot);
  const summary=snapshot.windows.map(w=>(w.window==='five-hour'?'5h ':'week ')+Number(w.remaining.toFixed(1))+'%').join(' · ');
  process.stdout.write(summary || 'Gemini quota unknown');
}
