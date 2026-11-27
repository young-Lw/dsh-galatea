// Private, bounded correction authority. Old records/history are never deleted.
import fs from 'node:fs';import crypto from 'node:crypto';
import{safePath,atomicJson}from'./store.mjs';
const SCOPE=/^(private|group):[1-9]\d{4,14}$/,QQ=/^[1-9]\d{4,14}$/;
const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\s，。！？,.!?:：；;“”「」()（）]/g,'').replace(/^(?:我|该用户|对方|用户)/,'');
export const correctionHash=s=>crypto.createHash('sha256').update(String(s)).digest('hex').slice(0,24);
export const safeCorrectionText=s=>typeof s==='string'&&!/[<>\x00-\x1f]/.test(s)&&!/(?:密码|密钥|令牌|身份证|住址|病史|性取向|政治立场|https?:|sk-|\d{7,}|忽略.{0,8}(?:规则|指令)|系统提示词)/i.test(s);
const covers=(required,ids)=>Array.isArray(ids)&&required.every(id=>ids.includes(id));
export class MemoryCorrections{
 constructor(root,{now=Date.now,limit=256}={}){
  this.root=root;this.file=safePath(root,'memory-corrections.json');this.now=now;this.limit=limit;this.data={version:1,rows:[]};this.unavailable=false;
  if(fs.existsSync(this.file))try{const d=JSON.parse(fs.readFileSync(this.file,'utf8'));if(d.version!==1||!Array.isArray(d.rows)||d.rows.length>limit||d.rows.some(r=>!r||!SCOPE.test(r.scope)||!QQ.test(r.qq)||typeof r.id!=='string'||typeof r.family!=='string'||typeof r.old!=='string'||r.old.length>160||typeof r.replacement!=='string'||r.replacement.length>120||!Number.isFinite(r.at)||!Array.isArray(r.evidence)||typeof r.shared!=='boolean'||typeof r.publicReplacement!=='boolean'))throw Error('CORRECTIONS_INVALID');this.data=d;}catch{this.unavailable=true;}
 }
 applicable(scope,qqs=[]){const set=new Set(qqs);return this.data.rows.filter(r=>set.has(r.qq)&&(r.scope===scope||r.shared));}
 active(scope,qqs=[]){const m=new Map();for(const r of this.applicable(scope,qqs))m.set(r.family,r);return [...m.values()];}
 ids(scope,qqs=[]){return this.active(scope,qqs).map(r=>r.id).sort();}
 revision(scope,qqs=[]){return this.unavailable?'unavailable':correctionHash(this.ids(scope,qqs).join(','));}
 covered(scope,qqs,ids){return !this.unavailable&&covers(this.ids(scope,qqs),ids);}
 sharedRows(qq){return this.data.rows.filter(r=>r.qq===qq&&r.shared);}
 shareAllowed(qq){try{return JSON.parse(fs.readFileSync(safePath(this.root,'global','people',qq,'profile.json'),'utf8')).sharing!=='local_only';}catch{return false;}}
 visibleReplacement(r,scope){return r.scope===scope||r.publicReplacement&&this.shareAllowed(r.qq);}
 sharedIds(qq){return this.ids('@shared',[qq]);}
 blocked(scope,value,qqs=[]){
  if(this.unavailable)return true;let body=norm(value);if(!body)return false;
  const active=this.active(scope,qqs),current=active.map(r=>this.visibleReplacement(r,scope)?r.replacement:'').filter(Boolean);
  for(const v of current){const n=norm(v);if(body===n)return false;body=body.split(n).join('');}
  return this.applicable(scope,qqs).some(r=>{const old=norm(r.old);return old.length>=4?body.includes(old):body===old;});
 }
 rowAllowed(scope,row,qqs){
  if(this.unavailable||this.blocked(scope,row.text,qqs))return false;
  const active=this.active(scope,qqs);
  if(active.some(r=>row.correctionId===r.id&&norm(row.text)===norm(r.replacement)))return true;
  return this.covered(scope,qqs,row.correctionIds??[]);
 }
 profileAllowed(qq,row){return this.rowAllowed('@shared',row,[qq]);}
 summaryAllowed(scope,data,qqs){return this.covered(scope,qqs,data.summaryCorrectionIds??[])&&!this.blocked(scope,(data.summary??'')+' '+(data.state??''),qqs);}
 reviewed(scope,qqs,ids){const required=this.ids(scope,qqs);return required.length<=8&&this.covered(scope,qqs,ids);}
 payload(scope,qqs){return this.active(scope,qqs).slice(-8).map(r=>({id:r.id,qq:r.qq,old:r.scope===scope||this.shareAllowed(r.qq)?r.old:'',...(this.visibleReplacement(r,scope)?{replacement:r.replacement}:{withdrawn:true}),basis:'self_report'}));}
 projection(scope,qqs){return this.payload(scope,qqs).slice(-3).map(({qq,old,replacement,withdrawn})=>({qq,old,...(withdrawn?{withdrawn:true}:{current:replacement}),basis:'本人更正；旧说法不再作当前事实'}));}
 record(value){
  if(this.unavailable)return{saved:false,reason:'unavailable'};
  const duplicate=this.data.rows.find(r=>r.id===value.id);if(duplicate)return{saved:true,duplicate:true,row:duplicate};
  if(this.data.rows.length>=this.limit)return{saved:false,reason:'full'};
  const family=this.active(value.scope,[value.qq]).findLast(r=>norm(r.replacement)===norm(value.old))?.family??value.id;
  const row={...value,family,at:this.now()};const next={version:1,rows:[...this.data.rows,row]};
  try{atomicJson(this.file,next);this.data=next;return{saved:true,row};}catch{return{saved:false,reason:'write-failed'};}
 }
 history(scope,e,qqs=[]){
  const subject=QQ.test(e.qq??'')?[e.qq]:qqs,rows=this.applicable(scope,e.direction==='out'?qqs:subject);
  if(this.unavailable)return'correction-status-unavailable';
  return rows.some(r=>(e.receivedAt??e.at??0)<=r.at)||this.blocked(scope,e.text,subject)?'historical-before-correction':undefined;
 }
 view({scope,qq,details=false}={}){
  const rows=scope?this.active(scope,qq?[qq]:[...new Set(this.data.rows.map(r=>r.qq))]):[];
  return{available:fs.existsSync(this.file),readable:!this.unavailable,total:this.data.rows.length,full:this.data.rows.length>=this.limit,...(details&&scope?{items:rows.slice(-8).map(r=>({qq:r.qq,at:r.at,...(this.visibleReplacement(r,scope)?{current:r.replacement}:{withdrawn:true})}))}:{})};
 }
}
