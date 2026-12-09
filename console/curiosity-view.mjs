import fs from 'node:fs';
import {ContextRenewals} from '../packages/dsh-social-runtime/context-renewal.mjs';
import {continuityOn} from '../packages/dsh-social-runtime/continuity-controls.mjs';
import {knownScopes, SCOPE} from '../packages/dsh-social-runtime/expansion-settings.mjs';
import {curiosityProjection, setCuriosityPaused} from '../packages/dsh-social-runtime/interest-curiosity.mjs';
import {MemoryCorrections} from '../packages/dsh-social-runtime/memory-corrections.mjs';
import {safePath} from '../packages/dsh-social-runtime/store.mjs';

export class CuriosityError extends Error{
 constructor(status,message){super(message);this.status=status;}
}

function readState(root,name,empty){
 try{return JSON.parse(fs.readFileSync(safePath(root,name),'utf8').replace(/^\uFEFF/,''));}
 catch(error){if(error.code==='ENOENT')return empty;throw error;}
}

function validateScope(root,scope){
 if(scope!=='self'&&(typeof scope!=='string'||!SCOPE.test(scope)||!knownScopes(root).includes(scope))){
  throw new CuriosityError(400,'请选择自主兴趣或已存在的来源会话。');
 }
}

function interestSnapshot(root,admin,{scope='self',controls,now=Date.now()}={}){
 validateScope(root,scope);
 const enabled=continuityOn(controls,'interestOpinionsEnabled');
 const view={scope,enabled,available:true,rows:[]};
 if(!enabled)return {view,records:[]};
 try{
  const state=readState(root,'self-memory.json',{version:1});
  if(state?.version!==1||Object.hasOwn(state,'curiosity')&&!Array.isArray(state.curiosity))throw Error('invalid state');
  const records=state.curiosity??[];
  const corrections=new MemoryCorrections(root,{now:()=>now});
  const renewals=new ContextRenewals(root,admin);
  let videoState;
  try{videoState=readState(root,'video-state.json',undefined);}catch{}
  const projected=curiosityProjection(records,{root,scope,corrections,boundaryFor:key=>renewals.boundary(key),videoState,includeEvidence:true,now});
  view.rows=projected.map(({id,revision,pauseRevision,topic,why,question,status,sourceKind,view:opinion,relation,answer,remaining,forumState,forumSource,evidence})=>({
   id,revision,pauseRevision,topic,why,question,status,
   sourceKind:['public-video','chat'].includes(sourceKind)?sourceKind:undefined,
   view:typeof opinion==='string'?opinion:undefined,
   relation:['supplement','qualify','replace'].includes(relation)?relation:undefined,
   answer:typeof answer==='string'?answer:undefined,
   forumState,forumSource,evidence,
   remaining:Array.isArray(remaining)?remaining.filter(value=>typeof value==='string').slice(0,2):undefined,
  }));
  return {view,records};
 }catch{
  return {view:{...view,available:false},records:[]};
 }
}

export function curiosityView(root,admin,options){
 return interestSnapshot(root,admin,options).view;
}

export function changeCuriosityPause(root,admin,input,{controls,now=Date.now()}={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).length!==5||Object.keys(input).some(k=>!['scope','id','revision','pauseRevision','paused'].includes(k))||
    typeof input.id!=='string'||!/^u[a-f0-9]{24}$/.test(input.id)||
    !Number.isSafeInteger(input.revision)||input.revision<1||
    !Number.isSafeInteger(input.pauseRevision)||input.pauseRevision<0||typeof input.paused!=='boolean'){
  throw new CuriosityError(400,'兴趣暂停请求格式不正确。');
 }
 const {scope,id,revision,pauseRevision,paused}=input;
 const {view,records}=interestSnapshot(root,admin,{scope,controls,now});
 const current=view.rows.find(row=>row.id===id);
 if(!view.available||!view.enabled||!current||current.revision!==revision||current.pauseRevision!==pauseRevision||
    !['open','material','paused','shelved'].includes(current.status)){
  throw new CuriosityError(409,'兴趣记录或设置已变化，请刷新后再试。');
 }
 const result=setCuriosityPaused(root,records,{id,revision,pauseRevision,paused},{now});
 if(result.status==='saved'||result.status==='unchanged')return {status:result.status};
 if(result.status==='save_failed')throw new CuriosityError(503,'暂停状态未保存，请刷新后再试。');
 if(result.status==='rejected_format')throw new CuriosityError(400,'兴趣暂停请求格式不正确。');
 throw new CuriosityError(409,'兴趣记录已变化，请刷新后再试。');
}
