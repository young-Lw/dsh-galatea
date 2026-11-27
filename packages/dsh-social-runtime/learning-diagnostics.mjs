// Local operational counters only. Never accepts or stores free-form model/chat text.
import fs from'node:fs';import crypto from'node:crypto';
import{safePath,atomicJson}from'./store.mjs';
const MINUTE=60000,WINDOW=1440;
export const LEARNING_STAGES=Object.freeze({eligible:'进入学习判定',no_proposal:'没有提交更新建议',invalid_effect:'外层维护块未通过',proposed:'提出更新建议',ignored_disabled:'被开关暂停',ignored_uncertain:'推测，仅限当轮',rejected_format:'字段格式或范围不符',rejected_source:'缺少可验证来源',rejected_privacy:'隐私限制',awaiting_send:'通过校验，等待发送确认',saved:'状态已写入',unchanged:'重复或未改变记录',not_saved:'没有获得保存确认',context_attached:'已带入模型上下文',context_trimmed:'因上下文预算舍弃',context_not_selected:'有资料未入本轮选取范围',topic_source_recovered:'旧话原文已定点恢复',topic_source_missing:'旧话原文缺失或未索引',interrupted:'等待确认时进程中断',awaiting_save:'等待本地保存确认',save_failed:'权威记录保存失败',request_failed:'原有整理请求未完成',rejected_stale:'版本变化或更正尚未复核',rejected_limit:'冷却或学习数量限制',derived_failed:'可读副本或日志未写好',normalized_alias:'兼容格式后继续校验',partial_saved:'部分内容已保存',staged_saved:'整理中间进度已保存'});
export const LEARNING_FIELDS=Object.freeze({all:'整轮',focus:'话题前因',discussion:'讨论论点',discussion_parts:'论点来源片段',concern:'后续事项',habit:'相处习惯',feeling:'感受余韵',opinion:'具体看法',correction:'本人画像纠正',feedback:'主动接话判断',delivery:'表达建议',experience:'生活小感受',episode:'共同经历',relationship:'相处印象',patterns:'近期表达',summary:'会话摘要',summary_state:'摘要中的当前状态',lurking_summary:'潜水窗口摘要',style:'自身表达习惯',interest:'自身兴趣',interest_opinion:'视频具体看法',curiosity:'好奇问题',profile:'会话人物画像',shared_profile:'共享常用画像',fact:'会话长期事实',group_interest:'潜水中的群兴趣',member_interest:'潜水中的成员兴趣',local_group_interest:'会话中的群兴趣',local_member_interest:'会话中的成员兴趣',life_short:'生活短期摘要',life_long:'生活长期摘要',updates:'整批更新',life_progress:'生活整理进度',life_project:'生活项目选择',group_culture:'群内用法',life_assessment:'活动结果与感受',group_index:'共同群回忆索引'});
const ORIGINS=new Set(['chat','lurking','life','context','extraction','video']);
const NO_PROPOSAL_REASONS={omitted:'未填写建议',explicit_empty:'明确提交空建议'};
const LIFE_SOURCE_REASONS={missing_evidence:'未关联来源日志',outside_window:'引用未命中本次日志范围',not_completed:'关联日志未记录完成',video_source:'视频应由专用证据入口处理'};
function reasonLabel(stage,field,origin,reason){
 if(typeof reason!=='string')return;
 const lifeInterest=field==='interest'&&origin==='life';
 if(stage==='no_proposal'&&(origin==='chat'||lifeInterest)&&Object.hasOwn(NO_PROPOSAL_REASONS,reason))return NO_PROPOSAL_REASONS[reason];
 if(stage==='rejected_source'&&lifeInterest&&Object.hasOwn(LIFE_SOURCE_REASONS,reason))return LIFE_SOURCE_REASONS[reason];
}
const schema=v=>v?.version===1&&typeof v.salt==='string'&&Array.isArray(v.buckets)&&Array.isArray(v.recent)&&Array.isArray(v.seen)&&Array.isArray(v.pending);
function read(file){try{const v=JSON.parse(fs.readFileSync(file,'utf8'));return schema(v)?v:null;}catch{return null;}}
export class LearningDiagnostics{
 constructor(root,{now=Date.now,enabled=()=>true}={}){
  this.now=now;this.enabled=enabled;this.file=safePath(root,'learning-diagnostics.json');this.dirty=false;this.timer=null;
  const prior=read(this.file);this.blocked=fs.existsSync(this.file)&&!prior;if(this.blocked)this.lastWriteOK=false;this.data=prior??{version:1,startedAt:now(),salt:crypto.randomBytes(16).toString('hex'),buckets:[],recent:[],seen:[],pending:[]};
  this.recoveryPending=[...(prior?.pending??[])];this.recover();
 }
 recover(){if(!this.enabled()||!this.recoveryPending.length)return;const pending=this.recoveryPending;this.recoveryPending=[];this.data.pending=[];for(const p of pending)this.record('interrupted',{id:p.id,field:p.field,origin:p.origin,hashed:true});this.dirty=true;this.schedule();}
 hash(value){return crypto.createHmac('sha256',this.data.salt).update(String(value??'')).digest('hex').slice(0,24);}
 record(stage,{id,field='all',origin='chat',hashed=false,reason}={}){
  if(this.blocked||!this.enabled()||!Object.hasOwn(LEARNING_STAGES,stage)||!Object.hasOwn(LEARNING_FIELDS,field)||!ORIGINS.has(origin)||!id)return false;
  this.recover();
  try{const now=this.now(),ref=hashed?id:this.hash(id),dedupe=this.hash([ref,stage,field,origin].join(':'));
   if(this.data.seen.includes(dedupe))return false;
   const minute=Math.floor(now/MINUTE);this.data.buckets=this.data.buckets.filter(b=>b.minute>=minute-WINDOW);
   let b=this.data.buckets.find(b=>b.minute===minute);if(!b){b={minute,counts:{}};this.data.buckets.push(b);}const key=[stage,field,origin].join(':');b.counts[key]=(b.counts[key]??0)+1;
   this.data.recent.push({at:now,stage,field,origin,...(reasonLabel(stage,field,origin,reason)?{reason}:{})});this.data.recent=this.data.recent.slice(-80);
   this.data.seen=[...this.data.seen,dedupe].slice(-1024);
   if(['awaiting_send','awaiting_save'].includes(stage)){this.data.pending=this.data.pending.filter(p=>p.id!==ref||p.field!==field);this.data.pending.push({id:ref,field,origin});this.data.pending=this.data.pending.slice(-128);}
   if(['saved','staged_saved','unchanged','not_saved','ignored_disabled','save_failed','rejected_stale','rejected_source','rejected_format','rejected_privacy','rejected_limit'].includes(stage))this.data.pending=this.data.pending.filter(p=>p.id!==ref||p.field!==field);
   this.data.updatedAt=now;if(stage==='saved')this.data.lastSavedAt=now;if(stage==='context_attached')this.data.lastContextAt=now;this.dirty=true;this.schedule();return true;
  }catch{return false;}
 }
 schedule(){if(this.timer)return;this.timer=setTimeout(()=>{this.timer=null;this.flush();},250);this.timer.unref?.();}
 flush(){if(this.timer){clearTimeout(this.timer);this.timer=null;}if(this.blocked)return false;if(!this.dirty)return this.lastWriteOK!==false;try{atomicJson(this.file,this.data);this.dirty=false;this.lastWriteOK=true;return true;}catch{this.lastWriteOK=false;return false;}}
 close(){return this.flush();}
}
export function learningDiagnosticsView(root,{enabled=true,now=Date.now()}={}){
 const file=safePath(root,'learning-diagnostics.json'),d=read(file),totals={},byField={};
 for(const b of d?.buckets??[])if(b.minute>=Math.floor(now/MINUTE)-WINDOW&&b.minute<=Math.floor(now/MINUTE))for(const[key,count]of Object.entries(b.counts)){
  const[stage,field,origin]=key.split(':');if(!Object.hasOwn(LEARNING_STAGES,stage)||!Object.hasOwn(LEARNING_FIELDS,field)||!ORIGINS.has(origin)||!Number.isSafeInteger(count)||count<0)continue;
  totals[stage]=(totals[stage]??0)+count;byField[field]??={};byField[field][stage]=(byField[field][stage]??0)+count;
 }
 const recent=(d?.recent??[]).filter(e=>e.at>=now-24*3600000&&e.at<=now&&Object.hasOwn(LEARNING_STAGES,e.stage)&&Object.hasOwn(LEARNING_FIELDS,e.field)&&ORIGINS.has(e.origin)).slice(-20).reverse().map(({at,stage,field,origin,reason})=>{
  const label=reasonLabel(stage,field,origin,reason);
  return {at,stage,field,origin,label:LEARNING_STAGES[stage],fieldLabel:LEARNING_FIELDS[field],...(label?{reason,reasonLabel:label}:{})};
 });
 return{enabled,available:Boolean(d),startedAt:d?.startedAt??null,updatedAt:d?.updatedAt??null,lastSavedAt:d?.lastSavedAt??null,lastContextAt:d?.lastContextAt??null,windowFrom:Math.max(d?.startedAt??now,(Math.floor(now/MINUTE)-WINDOW)*MINUTE),minuteResolution:true,totals,byField,recent,pending:d?.pending.length??0,pendingByField:Object.fromEntries(Object.keys(LEARNING_FIELDS).map(f=>[f,(d?.pending??[]).filter(p=>p.field===f).length])),labels:LEARNING_STAGES,fields:LEARNING_FIELDS,meaning:'带入上下文仅表示资料已装入会话请求，不能证明模型在回答中采用。统计覆盖连贯相处、会话摘要、画像、群与成员兴趣、生活摘要以及自身表达习惯和兴趣；从启用诊断起累计，不回填旧聊天。保存成功只确认对应权威文件，不保证模型以后一定采用；可读副本或日志失败单独列出。'};
}
