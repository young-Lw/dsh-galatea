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
    windows.push({kind:'available',authoritative:true,agent:'antigravity',model:'gemini-4-hydrogen',window,unit:'percent',
      remaining:fraction*100,observedAt:now,validUntil:Math.min(now+300000,Number.isFinite(resetAt)?resetAt:Infinity),
      ...(Number.isFinite(resetAt)?{resetAt}:{})});
  }
  return {windows};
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
  atomicJson(safePath(admin,'agent-quota-antigravity.json'),snapshot);
  const summary=snapshot.windows.map(w=>(w.window==='five-hour'?'5h ':'week ')+Number(w.remaining.toFixed(1))+'%').join(' · ');
  process.stdout.write(summary || 'Gemini quota unknown');
}
