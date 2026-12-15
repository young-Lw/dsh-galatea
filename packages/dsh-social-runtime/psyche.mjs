import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {judgeInteraction} from './bond.mjs';
import {emotionalCue} from './reply-timing.mjs';
import {DEFAULT_LIFE_PROFILE,validateLifeProfile} from './life-profile.mjs';
import {legacyLifeAffectId} from './life-affect.mjs';
const HOUR=3600000,DAY=24*HOUR;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const roll=(seed,key)=>crypto.createHmac('sha256',seed).update(key).digest().readUInt32BE()/4294967296;
export function bindLifeAffect(diary,psyche){
  if(typeof psyche?.data?.seed!=='string')return;
  psyche.activityDiary=diary;
  diary.lifeAffectFallback=event=>{
    const id=legacyLifeAffectId(event);
    return {effect:legacyLifeAffect(event,psyche.data.seed,id),legacySeen:(psyche.data.seenLife??[]).includes(id)};
  };
}
export function legacyLifeAffect(event,seed,id=legacyLifeAffectId(event)){
 const varied=['出门散步','逛街','看动画','打游戏'].includes(event.activity);
 const strength=varied ? .14+roll(seed,id)*.2 : ['早餐','午饭','晚饭'].includes(event.activity) ? .1 : .035;
 return ['看动画','打游戏'].includes(event.activity)&&roll(seed,id+'mood')<.2?-strength:strength;
}
function feeling(v){return v>.2?'有点雀跃':v<-.15?'有点闷，想缓一缓':'平和放松';}
export function moodSnapshot(data,life,now=Date.now(),profile=DEFAULT_LIFE_PROFILE){
 const base=(Number(data.valence)||0)*Math.pow(.5,Math.max(0,now-(data.at??now))/(3*HOUR));
 const meal=life?.meal,active=meal?.food===profile.food&&meal.start<=now&&now<meal.end;
 const {boost,variance}=profile.mealMood;
 const mealBoost=active?boost+(variance?roll(data.seed??'life',String(meal.start)+':meal')*variance:0):0;
 const valence=clamp(base+mealBoost,-.7,.7),reasons=[];
 const mealFeeling=mealBoost?`吃${profile.food}很满足`:'',mealReason=mealBoost?`正在吃${profile.food}，心情轻快一些`:'';
 if(mealReason)reasons.push(mealReason);
 const moment=[...(data.moments??[])].reverse().find(e=>now-e.at>=0&&now-e.at<3*HOUR);if(moment)reasons.push('最近的'+moment.activity+(moment.effect>0?'带来一点好心情':'有些不顺心'));
 if(data.lastSocial&&now-data.lastSocial.at<3*HOUR)reasons.push(data.lastSocial.reason);
 return{valence,base,mealBoost,mealFeeling,mealReason,feeling:feeling(valence),reasons:reasons.slice(0,3),interests:Object.entries(data.interests??{}).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,weight])=>({name,weight}))};
}
export class Psyche{
  constructor(root,{now=Date.now,onlineSince=now(),seedInterests=[],lifeProfile}={}){
    this.root=root;this.now=now;this.onlineSince=onlineSince;this.file=safePath(root,'psyche-state.json');
    this.lifeProfile=validateLifeProfile(lifeProfile);
    this.interestBaseline=Object.fromEntries(seedInterests.map(({topic,weight})=>[topic,weight]));
    this.topicAliases=new Map(seedInterests.map(({topic,aliases=[]})=>[topic,aliases]));
    this.data=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,seed:crypto.randomBytes(16).toString('hex'),at:now(),valence:0,interests:{...this.interestBaseline},topicAt:{},seenLife:[],seenChat:[],moments:[]};
    if(this.data.version!==1)throw new Error('情绪状态版本无效');
    this.data.reactions??={};
    this.syncedAt=0;if(!fs.existsSync(this.file))this.save();
  }
  save(){atomicJson(this.file,this.data);}
  decay(now){const elapsed=Math.max(0,now-this.data.at);this.data.valence*=Math.pow(.5,elapsed/(3*HOUR));
    for(const [topic,baseline] of Object.entries(this.interestBaseline))if(Number.isFinite(this.data.interests[topic]))this.data.interests[topic]=baseline+(this.data.interests[topic]-baseline)*Math.pow(.5,elapsed/(14*DAY));
    this.data.at=now;}
  observe(event,{direct=false}={}){
    event={...event,text:event?.directText??event?.text??''};
    if(this.data.seenChat.includes(event.id+(direct?':direct':':observe')))return;
    const now=this.now();this.decay(now);
    if(direct){const judged=judgeInteraction(event.text,this.aliases??[],this.bondGiftTerms??[]);this.data.valence=clamp(this.data.valence+(judged.delta>0?.035:judged.delta<0?-.08:0),-.7,.7);
      if(judged.delta)this.data.lastSocial={at:now,reason:judged.delta>0?'最近有友善的交流':'最近受到直接冒犯'};
      const cue=emotionalCue(event.text);if(cue&&event.qq)this.data.reactions[event.qq]={cue,until:now+5*60000};
      for(const qq of Object.keys(this.data.reactions))if(this.data.reactions[qq].until<=now)delete this.data.reactions[qq];}
    else if(!this.selfMemory)for(const topic of this.topicAliases.keys())if(this.matchesInterest(topic,event.text)&&now-(this.data.topicAt[topic]??0)>15*60000){this.data.interests[topic]=clamp((this.data.interests[topic]??.2)+.015,.1,1);this.data.topicAt[topic]=now;}
    this.data.seenChat.push(event.id+(direct?':direct':':observe'));this.data.seenChat=this.data.seenChat.slice(-240);this.save();
  }
  sync(life,now=this.now()){
    if(now-this.syncedAt<10000)return;this.syncedAt=now;this.decay(now);
    const current=life.snapshot(now),today=new Date(now).toLocaleDateString('sv-SE',{timeZone:current.zone});
    const events=life.routine(today,current.zone).filter(e=>e.end<=now&&e.end>=this.onlineSince&&now-e.end<DAY&&(!life.diary||e.status==='completed'));
    const affectRows=this.activityDiary?.data?.lifeAffect?.rows;
    const managed=new Set(Array.isArray(affectRows)?affectRows.map(r=>r?.legacyId):[]);
    for(const e of events){
      const id=legacyLifeAffectId(e);
      if(e.affectSource||e.affectInterrupted||managed.has(id)||this.data.seenLife.includes(id))continue;
      this.data.seenLife.push(id);this.data.seenLife=this.data.seenLife.slice(-80);
      const effect=legacyLifeAffect(e,this.data.seed,id);
      this.data.valence=clamp(this.data.valence+effect,-.7,.7);
      const moment={id,at:e.end,activity:e.activity,place:life.snapshot(e.end).place,effect,feeling:feeling(effect),origin:'own_life'};
      this.data.moments.push(moment);this.data.moments=this.data.moments.slice(-12);
      const interest=e.activity==='看动画'?'动画':e.activity==='打游戏'?'游戏':null;
      if(interest&&!this.selfMemory)this.data.interests[interest]=clamp((this.data.interests[interest]??.2)+.025,.1,1);
    }
    this.save();
  }
  interests(){if(this.selfMemory)return this.selfMemory.rank().slice(0,2).map(v=>v.topic);return Object.entries(this.data.interests).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([topic])=>topic);}
  applyModelEffect(receipt){
    if(!receipt?.applied||!Number.isFinite(receipt.mood)||Math.abs(receipt.mood)>.08)return false;
    this.data.seenEffects??=[];if(this.data.seenEffects.includes(receipt.id))return false;
    const now=this.now(),hour=Math.floor(now/HOUR);this.data.effectMoodAt??={};let amount=receipt.mood;
    const budget=this.data.effectMoodBudget?.hour===hour?{...this.data.effectMoodBudget}:{hour,used:0};
    if(now-(this.data.effectMoodAt[receipt.qq]??0)<3*60000)amount=0;
    amount=Math.sign(amount)*Math.min(Math.abs(amount),Math.max(0,.24-budget.used));this.decay(now);this.data.valence=clamp(this.data.valence+amount,-.7,.7);
    this.data.seenEffects.push(receipt.id);this.data.seenEffects=this.data.seenEffects.slice(-256);budget.used+=Math.abs(amount);this.data.effectMoodBudget=budget;
    if(amount){this.data.effectMoodAt[receipt.qq]=now;this.data.lastSocial={at:now,reason:amount>0?'最近的交流让心情轻快一些':'最近的交流让心情有些波动'};}
    this.data.effectMoodAt=Object.fromEntries(Object.entries(this.data.effectMoodAt).filter(([,at])=>now-at<HOUR).slice(-100));this.save();return amount!==0;
  }
  cueFor(qq){const r=this.data.reactions[qq];return r?.until>this.now()?r.cue:'';}
  snapshot(life,now=this.now()){return{...moodSnapshot(this.data,life.snapshot(now),now,this.lifeProfile),...(this.selfMemory?{interests:this.selfMemory.rank().slice(0,3).map(v=>({name:v.topic,weight:v.weight}))}:{})};}
  compact(life,{force=false,now=this.now(),includeInterests=true}={}){
    this.sync(life,now);const mood=this.snapshot(life,now);if(!force&&Math.abs(mood.valence)<.15)return '';
    const interests=includeInterests?this.interests():[];
    return`心情${mood.feeling}${mood.mealFeeling?'，正在'+mood.mealFeeling:''}，会自然消退${interests.length?'；最近更有兴趣：'+interests.join('、'):''}。不必向别人播报这些规则。`;
  }
  publicMoment(life,now=this.now()){
    this.sync(life,now);
    return [...this.data.moments].reverse().find(e=>e.origin==='own_life'&&e.at>=this.onlineSince&&now-e.at<90*60000&&Math.abs(e.effect)>=.08)??null;
  }
  matchesInterest(topic,text){const body=String(text??'').toLowerCase();return [topic,...(this.topicAliases.get(topic)??[])].some(term=>body.includes(term.toLowerCase()));}
  interested(text){return this.interests().some(topic=>this.matchesInterest(topic,text));}
}
