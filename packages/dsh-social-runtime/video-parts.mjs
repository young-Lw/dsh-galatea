// A page relation is a bounded projection of an actual public view response.
// Page order proves only adjacent entries under one BV, never story/episode order.
import{digest}from'./expansion-common.mjs';

const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>plain(v)&&Object.keys(v).length===keys.length&&Object.keys(v).every(k=>keys.includes(k));
const bv=v=>typeof v==='string'&&/^BV[A-Za-z0-9]{10}$/.test(v);
const time=v=>Number.isSafeInteger(v)&&v>=0;
const page=v=>exact(v,['cid','part','duration'])&&Number.isSafeInteger(v.cid)&&v.cid>0&&Number.isSafeInteger(v.part)&&v.part>0&&v.part<=999&&Number.isFinite(v.duration)&&v.duration>0;
const equal=(a,b)=>!!a&&!!b&&a.cid===b.cid&&a.part===b.part&&a.duration===b.duration;
const identity=v=>plain(v)&&bv(v.bvid)&&page({cid:v.cid,part:v.part,duration:v.duration});

export function createPageRelation(data,refBvid,part,now){
 try{
  if(!plain(data)||!bv(refBvid)||data.bvid!==refBvid||!time(now)||!Number.isSafeInteger(part)||part<1||!Array.isArray(data.pages)||!data.pages.length||data.pages.length>999||part>data.pages.length)return null;
  const rows=[];
  for(let i=0;i<data.pages.length;i++){
   const p=data.pages[i],row={cid:p?.cid,part:p?.page,duration:p?.duration};
   if(!plain(p)||row.part!==i+1||!page(row))return null;
   rows.push(row);
  }
  if(new Set(rows.map(p=>p.cid)).size!==rows.length)return null;
  return{version:1,bvid:refBvid,at:now,total:rows.length,listingHash:digest([refBvid,rows]),current:{...rows[part-1]},previous:part>1?{...rows[part-2]}:null,next:part<rows.length?{...rows[part]}:null};
 }catch{return null;}
}

export function validPageRelation(value,expected,now){
 try{
  if(!exact(value,['version','bvid','at','total','listingHash','current','previous','next'])||value.version!==1||!bv(value.bvid)||!time(now)||!time(value.at)||value.at>now||!Number.isSafeInteger(value.total)||value.total<1||value.total>999||typeof value.listingHash!=='string'||! /^[a-f0-9]{24}$/.test(value.listingHash)||!identity(expected)||value.bvid!==expected.bvid||!page(value.current)||!equal(value.current,expected)||value.current.part>value.total)return false;
  const n=value.current.part;
  if(n===1?value.previous!==null:!page(value.previous)||value.previous.part!==n-1)return false;
  if(n===value.total?value.next!==null:!page(value.next)||value.next.part!==n+1)return false;
  const cids=[value.previous,value.current,value.next].filter(Boolean).map(p=>p.cid);
  return new Set(cids).size===cids.length;
 }catch{return false;}
}

// This pure comparison has no wall clock. Callers also validate each relation
// against their current now before authorizing a job or keeping a source record.
export function matchesPageTransition(sourceRelation,targetRelation){
 try{
  const now=Math.max(sourceRelation?.at,targetRelation?.at);
  if(!validPageRelation(sourceRelation,{bvid:sourceRelation?.bvid,...sourceRelation?.current},now)||!validPageRelation(targetRelation,{bvid:targetRelation?.bvid,...targetRelation?.current},now)||targetRelation.at<sourceRelation.at)return false;
  return sourceRelation.bvid===targetRelation.bvid&&sourceRelation.total===targetRelation.total&&sourceRelation.listingHash===targetRelation.listingHash&&equal(sourceRelation.next,targetRelation.current)&&equal(targetRelation.previous,sourceRelation.current);
 }catch{return false;}
}
