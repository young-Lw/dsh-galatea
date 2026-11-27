import{VIDEO_QUESTIONS_PROMPT,updateVideoQuestions}from'./video-questions.mjs';
// Per-job, bounded evidence trail. Model text remains data, never authority or user facts.
import crypto from'node:crypto';
import{selectTranscript}from'./video-media.mjs';
import{videoMaintenanceInput}from'./video-planning.mjs';
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,16);
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const text=(s,n)=>typeof s==='string'&&!!s.trim()&&s.length<=n&&!/[<>\x00-\x1f]|\bsk-[\w-]{10,}|Bearer\s+[\w.-]+|[A-Z]:[\\/]/i.test(s);
const fields=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const fail=code=>Object.assign(Error(code),{code});
export const VIDEO_CONTEXT_CHARS=9500;
export const VIDEO_INCREMENTAL_PROMPT=`同一视频逐轮积累，summary应回答当前question/readIntent，并综合仍有效的概览和本轮发现，不仅总结最新几帧。previous中的id是程序保存的旧要点；view是旧解读，不是新证据。旧要点未在新帧出现不等于错误，不凭省略删除，也不把同一字幕反复引用当独立确认。已存直接文稿不因本轮未重播而待重证；有矛盾再指出来源与缺口。reading记录实际曾入模的材料及有界逐字摘录，reports是未逐项锚定的旧模型报告；漏交观察不等于没读到。两者都不是本轮source，不能直接作新observation或回答证书；旧解读遇新证据仍可修正。summary里发现旧要点需纠正时，也在observations提交对应replace/refine/withdraw，不能只在自由报告里改口。
同次JSON可加observations，最多3项：{action:"add/refine/replace/withdraw",id:"非add时填已展示旧要点ID",text:"视觉观察或有条件解读，最多120字",basis:"visual/speech/inference",evidence:["本轮frameTimes.sources的v-ID或transcript.segments的s-ID"],quote:"引用文稿时逐字摘录，最多160字"}。speech由程序保留quote原文，是字幕/转写写了什么，不等于已证实台词；inference明确只是解读。refine是缩小/补充对应要点，replace指出有源误读，withdraw撤回对应项；不改整个话题。纠正视觉要有本轮画面，纠正文稿要有本轮文稿；旁白名字不自动指认出镜者。需要文稿作依据就带quote，不编ID，不引用metadata/用户问题作正文证据。
${VIDEO_QUESTIONS_PROMPT}原detailTimes/gaps仍表示下一步所需材料，原采样/字幕/ASR限制保持；同次只输出一个JSON。`;
function fitSentence(s,max){if(s.length<=max)return s;let out='';for(const part of s.match(/[^。！？\n]+[。！？\n]?/g)??[]){if(out.length+part.length>max)break;out+=part;}return out||'报告较长，完整内容保留在本轮记录中';}

export function videoIdentity(metadata,range){return hash([metadata?.bvid,metadata?.cid,metadata?.part,metadata?.duration,range?.start,range?.end]);}
export function ensureEvidenceIdentity(job,metadata,range){
 if(job.evidenceTrail&&!validTrail(job.evidenceTrail))throw fail('VIDEO_EVIDENCE_STATE_INVALID');
 if(job.evidenceTrail&&job.evidenceTrail.identity!==videoIdentity(metadata,range)){job.evidenceStale=true;throw fail('VIDEO_EVIDENCE_IDENTITY_CHANGED');}
}
function validTrail(l){return l?.version===1&&typeof l.identity==='string'&&Array.isArray(l.rounds)&&l.rounds.length<=3&&Array.isArray(l.claims)&&l.claims.length<=12&&Array.isArray(l.questions)&&l.questions.length<=8&&l.claims.every(c=>plain(c)&&typeof c.id==='string'&&text(c.text,160)&&Array.isArray(c.refs)&&c.refs.length<=4)&&l.questions.every(q=>plain(q)&&typeof q.id==='string'&&text(q.text,120))&&l.rounds.every(r=>plain(r)&&typeof r.summary==='string'&&Array.isArray(r.frames)&&plain(r.transcript));}
const basisLabel=b=>({visual:'画面',speech:'文稿',inference:'解读'}[b]??'报告');
// Reading receipts describe the actual bounded model input, never a new claim.
// No old round is backfilled from its free summary or from a later source.
function transcriptCapture(round){
 const tr=round.payload.transcript,excerpts=[];
 for(const r of round.sources.values()){
  if(r.kind==='frame'||excerpts.length===2)continue;
  const raw=r.text;if(typeof raw!=='string')continue;
  let quote=raw.length<=160?raw:'';
  if(!quote){for(const sentence of raw.match(/[^。！？\n]+[。！？]?/g)??[]){const next=quote+sentence;if(next.length>160)break;quote=next;}}
  if(!text(quote,160)||!raw.includes(quote))continue;
  excerpts.push({id:r.id,kind:r.kind,from:r.from,to:r.to,hash:r.hash,quote,...(quote!==raw?{excerpted:true}:{})});
 }
 return{source:tr.source,total:tr.totalSegments,selected:tr.selectedSegments,truncated:tr.truncated,audio:tr.audio,captureVersion:1,excerpts};
}
function readingProjection(ledger,context){
 const rounds=ledger.rounds.filter(r=>r.context===context&&r.transcript?.captureVersion===1),states=rounds.map(r=>({round:r.round,source:r.transcript.source,selected:r.transcript.selected,truncated:r.transcript.truncated,...(typeof r.transcript.audio?.state==='string'&&r.transcript.audio.state.length<=40?{audioState:r.transcript.audio.state}:{})})),candidates=[];
 for(const r of rounds)for(const v of Array.isArray(r.transcript.excerpts)?r.transcript.excerpts.slice(0,2):[]){
  if(!fields(v,['id','kind','from','to','hash','quote','excerpted'])||!/^s[a-f0-9]{8}$/.test(v.id)||!['subtitles','asr'].includes(v.kind)||!Number.isFinite(v.from)||!Number.isFinite(v.to)||v.to<=v.from||!/^[a-f0-9]{16}$/.test(v.hash)||!text(v.quote,160)||v.excerpted!==undefined&&typeof v.excerpted!=='boolean'||candidates.some(x=>x.id===v.id))continue;
  candidates.push({round:r.round,...v});
 }
 const excerpts=candidates.length>2?[candidates[0],candidates.at(-1)]:candidates;
 return rounds.length?{rounds:states,excerpts,notice:'材料曾实际入模；摘录非穷尽，时间非逐字对齐，字幕/ASR可能有误或被后轮材料修正。不是已验证要点、不是本轮新来源；维护漏交不等于未读取。'}:null;
}
function reportProjection(ledger,context){return ledger.rounds.filter(r=>r.context===context&&r.reportState==='unanchored').map(r=>({round:r.round,kind:r.kind,summary:fitSentence(r.summary,250),sources:{frames:r.frames.length,transcript:r.transcript.source,selected:r.transcript.selected},notice:'同轮有来源的模型报告，未逐项锚定；部分观察已保存不证明整份报告，新证据可修正旧解读。'}));}
function capacityProjection(input){
 if(input?.version!==1||!['normalization','merge-only'].includes(input.origin))return null;
 const names=['observations','questions','gaps'],rows={};
 for(const name of names){const v=input[name];if(!v||![v.prefix,v.normalized,v.capacityCut,v.formatRejected,v.unlisted].every(n=>Number.isSafeInteger(n)&&n>=0)||v.submitted!==null&&(!Number.isSafeInteger(v.submitted)||v.submitted<0)||v.normalized+v.formatRejected!==v.prefix)return null;rows[name]=[v.submitted,v.prefix,v.normalized,v.capacityCut,v.formatRejected];}
 const cut=[];for(const name of['questions','observations','gaps'])for(const v of Array.isArray(input[name].items)?input[name].items.slice(0,8):[]){if(cut.length===2||v?.status!=='capacity-cut'||!Number.isSafeInteger(v.index)||v.index<0)continue;const tag=name==='gaps'?v.kind:v.action;cut.push({field:name,index:v.index,...(name==='gaps'?{kind:['visual','audio','range'].includes(tag)?tag:'invalid'}:{action:['add','refine','replace','withdraw','open','review','sameAs','resolve'].includes(tag)?tag:'invalid'})});}
 return{origin:input.origin,columns:['submitted','prefix','normalized','capacityCut','formatRejected'],...rows,...(cut.length?{cut}:{}),notice:'内部容量回执：'+(input.origin==='merge-only'?'仅统计已到合并入口，之前提交未知。':'')+'normalized不等于来源接纳；capacityCut未校验未执行，不自动补做。本轮仍原槽位，择有变化项；不向聊天者播报。'};
}
export function evidenceBrief(job){
 const l=job.evidenceTrail;if(!l||!validTrail(l)||job.evidenceStale)return null;
 const context=hash([job.question,job.readBinding?.correctionRevision]),current=q=>!q.context||q.context===context,active=l.claims.filter(c=>c.status==='active'&&(c.basis!=='inference'||current(c)));
 const reading=readingProjection(l,context),lastRound=l.rounds.filter(r=>r.context===context).at(-1),capacity=capacityProjection(lastRound?.maintenanceInput),value={points:active.map(c=>({id:c.id,text:c.text,basis:c.basis,at:c.refs.map(r=>({kind:r.kind,from:r.from,to:r.to})).slice(0,2)})),questions:l.questions.filter(q=>q.status==='open'&&current(q)).map(q=>({id:q.id,text:q.text,kind:q.kind,range:q.range,...(q.lastReview?{last:q.lastReview}:{}),...(l.questions.some(x=>x.status==='linked'&&x.target===q.id)?{linked:l.questions.filter(x=>x.status==='linked'&&x.target===q.id).map(x=>x.id)}:{})})),legacyQuestions:l.questions.filter(q=>(q.status==='answer-stale'||q.status==='resolved'&&!q.resolution?.protocol)&&current(q)).slice(-2).map(q=>({id:q.id,text:q.text,kind:q.kind,range:q.range,notice:'旧状态未按新协议复核，仅显式重新评估可更新'})),reports:reportProjection(l,context),...(reading?{reading}:{}),...(capacity?{capacity}:{}),...(l.legacy?{legacy:{summary:fitSentence(l.legacy.summary,350),notice:l.legacy.notice}}:{}),notice:'旧要点是既有证据上的模型记录，不是本轮新增证据；采样不等于完整观看。'};
 // Whole entries only: truncation must not remove a negation from a claim.
 while(JSON.stringify(value).length>2600){if(value.reports.length)value.reports.shift();else if(value.legacy)delete value.legacy;else if(value.legacyQuestions.length)value.legacyQuestions.pop();else if(value.points.length>1)value.points.pop();else if(value.reading?.excerpts.length>1)value.reading.excerpts.pop();else if(value.questions.length)value.questions.pop();else break;}
 return value;
}
export function evidenceRound(job,images,transcript){
 const sources=new Map(),frameTimes=images.map(f=>({...Object.fromEntries(['seconds','cells','kind','timestampBasis'].flatMap(k=>k==='seconds'?[[k,f.times]]:f[k]!==undefined?[[k,f[k]]]:[])),sources:(f.times??[]).filter(t=>Number.isFinite(t)&&t>=job.range.start&&t<job.range.end).map(t=>{
  const id='v'+hash([t]).slice(0,8),ref={id,kind:'frame',from:t,to:t,timestampBasis:f.timestampBasis??'nearest decoded frame',...(f.mediaHash?{hash:f.mediaHash}:{})};sources.set(id,ref);return{id,second:t};
 })}));
 const segments=(['bilibili-subtitles','local-paraformer-asr','local-sensevoice-asr'].includes(transcript.source)?transcript.segments??[]:[]).filter(s=>typeof s.text==='string'&&Number.isFinite(s.from)&&Number.isFinite(s.to)&&s.to>s.from&&s.to>job.range.start&&s.from<job.range.end).map(s=>{
  const id='s'+hash([transcript.source,s.from,s.to,s.text]).slice(0,8);sources.set(id,{id,kind:transcript.source==='bilibili-subtitles'?'subtitles':'asr',from:s.from,to:s.to,hash:hash(s.text),text:s.text});return{...s,id};
 });
 const previous=evidenceBrief(job)??(job.result?{legacy:{summary:fitSentence(job.result.summary,450),notice:'旧报告未逐条锚定，不当作本轮新证据'}}:null),max=VIDEO_CONTEXT_CHARS-JSON.stringify(previous??null).length-600,kept=selectTranscript(segments,job.range,job.question,max).segments,keptIds=new Set(kept.map(s=>s.id));
 for(const s of segments)if(!keptIds.has(s.id))sources.delete(s.id);
 const tr={...transcript,segments:kept,selectedSegments:kept.length,truncated:!!transcript.truncated||kept.length<segments.length};
 return{sources,images,payload:{previous,frameTimes,transcript:tr},contextChars:JSON.stringify(previous??null).length+JSON.stringify(tr).length};
}
function resolveRefs(ids,round){
 if(!Array.isArray(ids)||!ids.length||ids.length>4||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!round.sources.has(id)))return null;
 return ids.map(id=>round.sources.get(id));
}
function supports(basis,refs,quote){
 const visual=refs.some(r=>r.kind==='frame'),speech=refs.filter(r=>r.kind!=='frame');
 if(basis==='visual')return visual&&!speech.length;
 if(basis==='speech')return speech.length>0&&!visual&&text(quote,160)&&speech.some(r=>r.text.includes(quote));
 return basis==='inference'&&(visual||speech.length)&&(!speech.length||text(quote,160)&&speech.some(r=>r.text.includes(quote)));
}
function persistRefs(refs,quote){return refs.map(({text:sourceText,...r})=>({...r,...(r.kind!=='frame'&&quote&&sourceText?.includes(quote)?{quote}:{})}));}
export function mergeVideoEvidence(job,result,round,{kind='detail',now=Date.now()}={}){
 const identity=videoIdentity(job.metadata,job.range);ensureEvidenceIdentity(job,job.metadata,job.range);
 const old=job.evidenceTrail;
 if(old&&(old.version!==1||!Array.isArray(old.rounds)||old.rounds.length>=3||!Array.isArray(old.claims)||old.claims.length>12))throw fail('VIDEO_EVIDENCE_STATE_INVALID');
 const ledger=old?structuredClone(old):{version:1,identity,claims:[],questions:[],rounds:[],legacy:job.result?{summary:job.result.summary,caveats:job.result.caveats,notice:'旧结果无逐项来源，未回填证据'}:null};
 for(const f of round.images??[])if(/^[a-f0-9]{64}$/.test(f.mediaHash??''))for(const t of f.times??[]){const ref=round.sources.get('v'+hash([t]).slice(0,8));if(ref)ref.hash=f.mediaHash;}
 const revision=hash([job.question,job.readBinding?.correctionRevision]);
 // A changed reading context cannot silently promote the old interpretation to a new fact.
 for(const c of ledger.claims)if(c.status==='active'&&c.basis==='inference'&&c.context!==revision)c.status='context-stale';
 const maintenanceInput=videoMaintenanceInput(result),accepted=new Map(),shown=new Set(round.payload.previous?.points?.map(c=>c.id)??[]),receipt={accepted:0,rejected:0},raw=Array.isArray(result.observations)?result.observations.slice(0,3):[];
 for(const [observationIndex,v] of raw.entries()){
  const target=ledger.claims.find(c=>c.id===v?.id),action=v?.action,refs=resolveRefs(v?.evidence,round),basis=v?.basis??target?.basis;
  if(!fields(v,['action','id','text','basis','evidence','quote'])||!['add','refine','replace','withdraw'].includes(action)||!refs||action==='add'&&v.id!==undefined&&(typeof v.id!=='string'||!/^[a-zA-Z0-9_-]{0,32}$/.test(v.id)||ledger.claims.some(c=>c.id===v.id))||action!=='add'&&(!target||target.status!=='active'||!shown.has(target.id))||!supports(basis,refs,v.quote)){receipt.rejected++;continue;}
  if(target&&target.basis==='visual'&&!refs.some(r=>r.kind==='frame')||target&&target.basis==='speech'&&!refs.some(r=>r.kind!=='frame')){receipt.rejected++;continue;}
  const content=basis==='speech'?v.quote:v.text;
  if(action!=='withdraw'&&!text(content,160)||action==='withdraw'&&v.text!==undefined&&!text(v.text,120)){receipt.rejected++;continue;}
  const id='c'+hash([job.id,job.rounds,action,action==='add'?'':v.id,content??'',v.evidence]);
  if(ledger.claims.some(c=>c.id===id)){continue;}
  if(action!=='withdraw'&&(ledger.claims.length>=12||ledger.claims.filter(c=>c.status==='active').length-(target?1:0)>=8)){receipt.rejected++;continue;}
  const proof=persistRefs(refs,v.quote);
  if(target){target.status=action==='withdraw'?'withdrawn':action==='refine'?'refined':'replaced';target.changedAt=job.rounds;target.changeEvidence=proof;}
  if(action!=='withdraw'){const claim={id,text:content,basis,refs:proof,status:'active',round:job.rounds,context:revision,...(target?{revises:target.id,relation:action}:{})};ledger.claims.push(claim);accepted.set(observationIndex,claim);}
  receipt.accepted++;
 }
 const questions=Array.isArray(result.questions)?result.questions.slice(0,2):[];
 const questionReceipt=updateVideoQuestions(ledger,{suggestions:questions,gaps:result.gaps??[],round,accepted,context:revision,roundNumber:job.rounds,hash});
 const captured=transcriptCapture(round);captured.audio??=job.audio;
 ledger.rounds.push({round:job.rounds,kind,at:now,goal:job.question?.slice(0,200)??'',context:revision,summary:result.summary,caveats:result.caveats,reportState:round.sources.size?'unanchored':'no-body-source',unstructured:receipt.accepted===0||!ledger.claims.some(c=>c.status==='active'),receipt,questionReceipt,maintenanceInput,frames:[...round.sources.values()].filter(r=>r.kind==='frame').map(({text,...r})=>r),transcript:captured,questionsSubmitted:questions.length});
 const active=ledger.claims.filter(c=>c.status==='active'),fallback=ledger.rounds.filter(r=>r.unstructured&&r.context===revision),parts=active.map(c=>basisLabel(c.basis)+'：'+c.text);
 if(!active.length&&fallback.length===1&&!ledger.legacy)parts.push(fallback[0].summary);
 else for(const r of fallback)parts.push((r.kind==='overview'?'概览':'精读')+'报告（未逐项锚定）：'+fitSentence(r.summary,Math.max(120,Math.floor((1100-parts.join('；').length)/Math.max(1,fallback.length)))));
 if(ledger.legacy)parts.push('旧任务报告（未补来源）：'+fitSentence(String(ledger.legacy.summary),220));
 const summaryParts=[];for(const p of parts)if(summaryParts.join('；').length+p.length+1<=1200)summaryParts.push(p);const summary=summaryParts.join('；'),caveats=[...(ledger.questions.some(q=>q.status==='answer-stale')?['旧答案所依据的要点已变更，对应问题待复核']:[]),...result.caveats,...ledger.questions.filter(q=>q.status==='open').map(q=>q.text),...(fallback.length>1||active.length&&fallback.length?['仍有逐轮模型报告未逐条对齐；报告中的不一致不能当作已解决']:[])].slice(0,8);
 const reading=readingProjection(ledger,revision),reports=reportProjection(ledger,revision),capacity=capacityProjection(maintenanceInput);
 const merged={...result,maintenanceInput:undefined,summary,caveats,observations:undefined,questions:undefined,evidence:{points:active.map(({id,text,basis,refs})=>({id,text,basis,sources:refs.slice(0,2).map(r=>({kind:r.kind,from:r.from,to:r.to}))})),...(reading?{reading}:{}),...(reports.length?{reports}:{}),...(capacity?{capacity}:{}),needsReview:ledger.questions.filter(q=>q.status==='answer-stale').map(({id,text})=>({id,text,reason:'answer-source-changed'})),unresolved:ledger.questions.filter(q=>q.status==='open').map(({id,text,lastReview})=>({id,text,...(lastReview?{progress:lastReview}:{} )})),questionMaintenance:{protocol:2,...questionReceipt},rounds:ledger.rounds.map(r=>({round:r.round,kind:r.kind,frames:r.frames.map(f=>f.from),transcript:{source:r.transcript.source,total:r.transcript.total,selected:r.transcript.selected,truncated:r.transcript.truncated},unstructured:r.unstructured})),notice:'模型归纳基于实际采样/选读文稿，解读不是事实，来源时间不是逐字对齐，未连续看完整片。'}};
 const {curiosity,...deliveryResult}=merged;
 // The model names the submitted observation slot. Only the ledger can
 // supply the authoritative claim and round for interest maintenance.
 const claim=Number.isInteger(curiosity?.observation)?accepted.get(curiosity.observation):null;
 const candidate=claim&&['speech','visual'].includes(claim.basis)&&!Object.hasOwn(curiosity,'claim')&&!Object.hasOwn(curiosity,'round')
  ?{...Object.fromEntries(Object.entries(curiosity).filter(([key])=>key!=='observation')),claim:claim.id,round:job.rounds}:null;
 return{ledger,result:deliveryResult,receipt,questionReceipt,maintenanceInput,...(candidate?{curiosity:candidate}:{})};
}
export function evidenceStateView(job){const l=validTrail(job.evidenceTrail)?job.evidenceTrail:null;return{available:!!job.evidenceTrail,usable:!!l&&!job.evidenceStale,overview:l?.rounds.filter(r=>r.kind==='overview').length??0,details:l?.rounds.filter(r=>r.kind==='detail').length??0,points:job.evidenceStale?0:l?.claims.filter(c=>c.status==='active').length??0,revisions:l?.claims.filter(c=>['replaced','refined','withdrawn'].includes(c.status)).length??0,questions:l?.questions.filter(q=>['open','answer-stale'].includes(q.status)).length??0,unstructured:l?.rounds.filter(r=>r.unstructured).length??0};}
// Delivery projection only; the authoritative result and all round reports stay intact.
export function videoDeliveryResult(result){
 if(!plain(result))return result;
 const delivery={...result};delete delivery.maintenanceInput;
 if(plain(result.evidence)){delivery.evidence={...result.evidence};delete delivery.evidence.capacity;}
 if(!Array.isArray(delivery.evidence?.points))return delivery;
 const exact=delivery.evidence.points.map(p=>basisLabel(p.basis)+'：'+p.text).join('；'),reference='本次要点和出处见evidence.points。',unresolved=new Set((delivery.evidence.unresolved??[]).map(q=>q.text));
 return{...delivery,...(exact.length>reference.length&&delivery.summary===exact?{summary:reference}:{}),caveats:[...new Set(delivery.caveats??[])].filter(t=>!unresolved.has(t))};
}
