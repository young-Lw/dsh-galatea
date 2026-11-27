import fs from 'node:fs';
import { createHash } from 'node:crypto';
import{discussionFingerprint}from'./discussion-threads.mjs';
import{atomicJson,safePath}from'./store.mjs';
import{isForwarded}from'./inbound-content.mjs';
import{applyGroupCulture,applyCultureReading}from'./group-culture.mjs';
import {cultureExpressionMode} from './controls.mjs';
import{continuityOn}from'./continuity-controls.mjs';
import{parseJSON,readJSON,clean,digest,HOUR}from'./expansion-common.mjs';
import { lurkingPageFingerprint } from './lurking-guard.mjs';
const PRIVATE=/疾病|病史|诊断|性取向|政治|宗教|收入|密码|住址|身份证|学校地址|公司地址|密钥|令牌/;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function sourceError(code, expected, counts = {}) {
 return Object.assign(Error('INVALID_LURKING_EVIDENCE'), {
  lurkingRejection: 'source', sourceDetail: { code, expected, ...counts }
 });
}

function checkEvidence(evidence, ids) {
 if (!Array.isArray(evidence)) throw sourceError('missing-evidence', ids.length, { omitted: ids.length });
 const allowed = new Set(ids), submitted = new Set(evidence);
 const omitted = ids.filter(id => !submitted.has(id)).length;
 const unknown = evidence.filter(id => !allowed.has(id)).length;
 const duplicate = evidence.length - submitted.size;
 if (omitted || unknown || duplicate) throw sourceError('invalid-evidence', ids.length, { omitted, unknown, duplicate });
}

function journalMatches(store, key, record) {
 const ref = record.journalRef;
 // Oversized historical lines have no reusable receipt. For those, use the
 // trusted journalPage snapshot protected by the per-request page digest.
 if (!ref) return true;
 if (ref.scope !== key || !/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(ref.file) ||
     !Number.isSafeInteger(ref.offset) || ref.offset < 0 || !Number.isSafeInteger(ref.bytes) ||
     ref.bytes < 1 || ref.bytes > 256 * 1024 || !/^[a-f0-9]{64}$/.test(ref.sha256)) return false;
 let file;
 try {
  file = fs.openSync(store.file(key, 'history', ref.file), 'r');
  const bytes = Buffer.alloc(ref.bytes);
  return fs.readSync(file, bytes, 0, bytes.length, ref.offset) === bytes.length &&
   createHash('sha256').update(bytes).digest('hex') === ref.sha256;
 } catch { return false; }
 finally { if (file !== undefined) fs.closeSync(file); }
}

function checkBatch(v, p, ids) {
 const { batch, page, key, payload } = p;
 if (!batch) {
  // Older in-memory callers must still supply a complete evidence array.
  if (payload?.batchReceipt !== undefined) throw sourceError('batch-mismatch', ids.length);
  checkEvidence(v.evidence, ids);
  return;
 }
 if (typeof v.batchReceipt !== 'string' || !v.batchReceipt) throw sourceError('missing-receipt', ids.length);
 if (v.batchReceipt !== batch.receipt) throw sourceError('wrong-receipt', ids.length);
 if (payload?.batchReceipt !== batch.receipt || payload.scope !== key || !Array.isArray(payload.messages) ||
     ids.length < 1 || ids.length > 32 ||
     new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !id) ||
     !same(ids, payload.messages.map(row => row?.id)) || digest(page) !== batch.pageDigest ||
     lurkingPageFingerprint(key, page, batch.after) !== batch.fingerprint) throw sourceError('batch-mismatch', ids.length);
 if (Object.hasOwn(v, 'evidence')) checkEvidence(v.evidence, ids);
}
function interestProblem(row,map,qq){
 if(!row||!clean(row.topic,36)||!Number.isFinite(row.confidence)||row.confidence<.7||row.confidence>1||qq&&!['self_report','observed'].includes(row.kind))return'rejected_format';
 if(PRIVATE.test(row.topic))return'rejected_privacy';
 if(!Array.isArray(row.evidence)||!row.evidence.length||!row.evidence.every(id=>map.has(id)&&(!qq||map.get(id).qq===qq&&!isForwarded(map.get(id)))))return'rejected_source';
 return null;
}
export function applyLurkingResult(l,result,p,minutes){
 const rt=l.rt,store=rt.store;store.results.diagnostics??=rt.learning??store.learning;const records=p.page.records,ids=records.map(e=>e.id),op=store.results.begin(p.key,{origin:'lurking',through:p.page.through,sourceAt:Math.max(0,...records.map(e=>e.receivedAt??e.at??0))}),summary=op.row('lurking_summary');
 const g=p.g,w=structuredClone(g),pending=[],localPending=[];let windowSaved=false;
 try{
  let v;try{v=parseJSON(result);}catch(error){summary.end('rejected_format');throw error;}
  try{checkBatch(v,p,ids);}catch(error){summary.end('rejected_source');throw error;}
  if(!clean(v.summary,1000)){summary.end(v.summary==null?'no_proposal':'rejected_format');throw Error('INVALID_LURKING_EVIDENCE');}
  const topics=op.list('group_interest',v.topics,5),members=op.list('member_interest',v.interests,12);
  const culture=p.culture||v.groupCulture!==undefined?op.list('group_culture',v.groupCulture,2):[];
  if(g.through>=p.page.through){summary.end('unchanged');for(const {result}of [...topics,...members,...culture])result.end('unchanged');return{duplicate:true};}
  if(p.batch&&(l.data.groups[p.key]!==g||g.through!==p.batch.after||g.end!==p.batch.end||!same(g.cursor,p.batch.cursor))){summary.end('rejected_stale');for(const {result}of [...topics,...members,...culture])result.end('rejected_stale');return{stale:true};}
  if(p.batch){const omitted=records.filter(record=>!journalMatches(store,p.key,record)).length;if(omitted){summary.end('rejected_source');throw sourceError('journal-mismatch',ids.length,{omitted});}}
  if(p.correctionSnapshot!==undefined&&p.correctionSnapshot!==store.corrections.revision(p.key,Object.keys(store.ensure(p.key).data.people))){summary.end('rejected_stale');for(const {result}of [...topics,...members,...culture])result.end('rejected_stale');return{stale:true};}
  if(p.discussionSnapshot!==undefined&&p.discussionSnapshot!==discussionFingerprint(rt.continuity,p.key)){summary.end('rejected_stale');for(const {result}of [...topics,...members,...culture])result.end('rejected_stale');return{stale:true};}
  const map=new Map(records.map(e=>[e.id,e])),id=digest(p.key+ids.join(','));
  if(!w.batches.includes(id)){
   const current=store.ensure(p.key).data,{batchReceipt:_,...delta}={...v,evidence:ids},diagnostic={operation:op,origin:'lurking',contextGeneration:p.contextGeneration};
   if(current!==p.before){diagnostic.staleSummary=['summary','state'].filter(k=>Object.hasOwn(delta,k));delete delta.summary;delete delta.state;for(const row of [...(Array.isArray(delta.facts)?delta.facts:[]),...(Array.isArray(delta.people)?delta.people:[])])if(row&&typeof row==='object')delete row.replaces;}
   store.applyDelta(p.key,delta,new Set(ids),ids,records,p.correctionSnapshot,diagnostic);
   if(!Array.isArray(v.continuity)||!v.continuity.length){rt.learning?.record('eligible',{id,origin:'lurking'});rt.learning?.record('no_proposal',{id,origin:'lurking'});}
   for(const row of(Array.isArray(v.continuity)?v.continuity:[]).slice(0,2)){
    const sources=records.filter(e=>e.direction==='in'&&e.qq===row?.qq&&!isForwarded(e)&&Array.isArray(row.evidence)&&row.evidence.includes(e.id)),source=sources.at(-1);
    if(!source){rt.learning?.record('rejected_source',{id:id+':continuity',origin:'lurking'});continue;}
    const boundary=store.contextBoundary?.(p.key);
    const currentContext=p.contextGeneration===(boundary?.generation);
    const fields=['focus','concern','feedback','habit',...(currentContext?['relationship']:[])];
    if(!currentContext&&'relationship'in row)rt.learning?.record('rejected_stale',{id:id+':'+row.qq,field:'relationship',origin:'lurking'});
    const visibleImpressions=(p.payload.existing.relationshipImpressions??[]).filter(r=>r.qq===row.qq);
    const visibleConcerns=currentContext?(p.payload.existing.agreements??[]).filter(r=>r.qq===row.qq):[];
    const proposal=rt.continuity?.propose(Object.fromEntries(fields.filter(k=>k in row).map(k=>[k,row[k]])),{key:p.key,source,sources,visible:records,sourceRecords:records,visibleTopics:p.payload.existing.continuity?.topics??[],visibleFeedback:p.payload.existing.continuity?.feedbackPosts??[],visibleImpressions,visibleConcerns,boundary,origin:'lurking',diagnosticId:id+':'+row.qq,learningOperation:op});
    rt.continuity?.commit(proposal);
   }
   const subjects=Object.keys(store.ensure(p.key).data.people),reviewed=store.corrections.reviewed(p.key,subjects,v.correctionsReviewed??[]),correctionIds=store.corrections.ids(p.key,subjects);
   const merge=(list,row)=>{let old=list.find(t=>t.topic===row.topic);if(!old){old={topic:clean(row.topic,36),weight:0,evidence:[]};list.push(old);}old.weight=row.stance==='negative'?0:Math.min(20,old.weight*Math.pow(.5,(l.now()-(old.at??l.now()))/(14*24*HOUR))+1);Object.assign(old,{stance:row.stance==='negative'?'negative':'positive',at:l.now(),correctionIds,confidence:row.confidence,kind:row.kind??'group-observed',evidence:[...new Set([...old.evidence,...row.evidence])].slice(-12)});list.sort((a,b)=>b.weight-a.weight);list.splice(12);};
   const local=structuredClone(store.ensure(p.key).data),oldLocal=store.ensure(p.key).data;
   for(const {value:row,result:r}of topics){
    const problem=interestProblem(row,map)||(!reviewed?'rejected_stale':null);if(problem){r.end(problem);continue;}
    merge(w.topics,row);if(!w.topics.some(x=>x.topic===row.topic)){r.end('rejected_limit');continue;}r.wait();pending.push(r);
    const projection=op.row('local_group_interest');if(!w.topics.slice(0,5).some(x=>x.topic===row.topic))projection.end('rejected_limit');else localPending.push(projection.wait());
   }
   local.groupInterests=w.topics.slice(0,5).map(r=>({...r,scope:p.key}));
   for(const {value:row,result:r}of members){
    const qq=String(row?.qq??'');if(!/^[1-9]\d{4,14}$/.test(qq)){r.end('rejected_format');continue;}
    const problem=interestProblem(row,map,qq)||(!reviewed||store.corrections.applicable(p.key,[qq]).some(c=>row.evidence.some(id=>(map.get(id)?.receivedAt??map.get(id)?.at??0)<=c.at))?'rejected_stale':null);if(problem){r.end(problem);continue;}
    w.people[qq]??=[];merge(w.people[qq],row);if(!w.people[qq].some(x=>x.topic===row.topic)){r.end('rejected_limit');continue;}r.wait();pending.push(r);
    const projection=op.row('local_member_interest');if(!local.people[qq]){projection.end('rejected_source');continue;}
    local.people[qq].interests=w.people[qq].map(r=>({...r,scope:p.key}));localPending.push(projection.wait());
   }
   const changed=!same(oldLocal.groupInterests,local.groupInterests)||Object.keys(local.people).some(qq=>!same(oldLocal.people[qq]?.interests,local.people[qq].interests));
   if(changed){try{atomicJson(store.file(p.key,'memory.json'),local);store.ensure(p.key).data=local;for(const row of localPending)row.end('saved');}catch(error){for(const row of localPending)row.end('save_failed');throw error;}try{store.render(p.key);}catch{for(const row of localPending)row.derived();}}
   else for(const row of localPending)row.end('unchanged');
   w.batches=[...w.batches,id].slice(-500);
   const indexResult=op.row('group_index'),indexFile=safePath(rt.cfg.root,'global','group-events.json');
   try{const index=readJSON(indexFile,{version:1,events:[]});if(index.events.some(e=>e.id===id))indexResult.end('unchanged');else{indexResult.wait();index.events.push({id,scope:p.key,at:l.now(),audience:'source-group-members',summary:reviewed&&!store.corrections.blocked(p.key,v.summary,subjects)?clean(v.summary,700):'',topics:w.topics.slice(0,5).map(t=>t.topic),evidence:ids});index.events=index.events.slice(-400);atomicJson(indexFile,index);indexResult.end('saved');}}catch(error){indexResult.end('save_failed');throw error;}
  }else for(const {result}of [...topics,...members])result.end('unchanged');
  const subjects=Object.keys(store.ensure(p.key).data.people),reviewed=store.corrections.reviewed(p.key,subjects,v.correctionsReviewed??[]),accepted=reviewed&&!store.corrections.blocked(p.key,v.summary,subjects);
  const boundary=store.contextBoundary?.(p.key);
  w.summaryGeneration=boundary&&boundary.generation===p.contextGeneration&&records.every(e=>e.seq>boundary.seq)?boundary.generation:undefined;
  w.summary=accepted?clean(v.summary,1000):'';w.summaryCorrectionIds=reviewed?store.corrections.ids(p.key,subjects):[];w.rows=(w.rows??0)+records.length;w.through=p.page.through;w.cursor=p.page.cursor;
  if(!p.page.more)l.finishWindow(w,minutes);delete w.retryAt;if(accepted)summary.wait();else summary.end('rejected_stale');
  l.data.groups[p.key]=w;try{l.save();windowSaved=true;}catch(error){l.data.groups[p.key]=g;summary.end('save_failed');throw error;}
  for(const row of pending)row.end('saved');if(accepted)summary.end('saved');
  const botTexts=culture.length?store.recent(p.key,100).filter(e=>e.direction==='out').slice(-20).map(e=>e.text):[];
  for(const {value,result:r}of culture){
   if(!p.culture||rt.cfg.controls?.lurkingEnabled===false||!continuityOn(rt.cfg.controls,'topicMemoryEnabled')){r.end('ignored_disabled');continue;}
   if(!reviewed||p.contextGeneration!==boundary?.generation){r.end('rejected_stale');continue;}
   try{
    const options={records,boundary,cutoff:p.page.through,corrections:store.corrections,botQQ:store.botQQ,botTexts,now:l.now(),previousRows:p.payload.existing.groupCulture??[]};
    if(value?.reading!==undefined){
      r.end(!p.understanding||cultureExpressionMode(rt.cfg.controls)==='off'?'ignored_disabled':
        Object.keys(value).length!==1?'rejected_format':applyCultureReading(rt.cfg.root,p.key,value.reading,options));
    }else if(p.understanding&&value?.action!=='stop')r.end('rejected_format');
    else r.end(applyGroupCulture(rt.cfg.root,p.key,value,{...options,understanding:p.understanding}));
   }catch{r.end('save_failed');}
  }
  for(const key of Object.keys(g))delete g[key];Object.assign(g,w);l.data.groups[p.key]=g;return{saved:true};
 }catch(error){if(!windowSaved){l.data.groups[p.key]=g;for(const row of pending)row.end('save_failed');if(!summary.state)summary.end('save_failed');}throw error;}
 finally{op.finish();}
}
