import{lifeSummaryView}from'./life-summary-state.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {literalPattern} from './identity.mjs';
import {dateKey,DAY,instant,TZ} from './expansion-common.mjs';
import {isMealActivity,validateLifeProfile} from './life-profile.mjs';
const MIN=60000;
const LIFE_ACTIVITY='.{0,10}(?:在哪|哪里|干嘛|干什么|在做|忙什么|吃饭|吃了|洗澡|睡|去哪|旅行|旅游|逛街)';
const LIFE_QUESTION=/(?:吃饭了[吗没]|吃了[吗没]|在哪[里呢啊呀]?[？?]?$|在干嘛|在做什么|回来了吗)/i;
export const asksLife=(text,aliases=[],destinations=[])=>{
 const body=String(text),name=['你',...aliases].map(literalPattern).join('|');
 return LIFE_QUESTION.test(body)||new RegExp('(?:'+name+')'+LIFE_ACTIVITY,'i').test(body)||destinations.some(({name})=>body.includes('还在'+name));
};
function random(seed,key){return crypto.createHmac('sha256',seed).update(key).digest().readUInt32BE()/4294967296;}
function choose(seed,key,choices){let v=random(seed,key)*choices.reduce((s,c)=>s+c[1],0);for(const [value,w]of choices){v-=w;if(v<0)return value;}return choices.at(-1)[0];}
const civilDate=(date,offset=0)=>new Date(Date.parse(date+'T00:00:00Z')+offset*DAY);
const hhmm=(time,zone)=>new Date(time).toLocaleTimeString('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit'});

export class LifeState {
  constructor(root,{now=Date.now,profile,readOnly=false}={}){
    this.now=now;this.file=safePath(root,'life-state.json');
    this.profile=validateLifeProfile(profile);this.readOnly=readOnly;
    const exists=fs.existsSync(this.file);
    this.data=exists?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,seed:crypto.randomBytes(24).toString('hex'),epoch:now(),plans:[]};
    if(this.data.version!==1||typeof this.data.seed!=='string'||!Array.isArray(this.data.plans))throw new Error('生活状态版本无效');
    if(!exists&&!readOnly)atomicJson(this.file,this.data);
  }
  routine(date,zone=this.profile.timeZone,now=this.now()){
    const custom=this.diary?.schedule(date,zone,now);if(custom)return custom;
    const seed=this.data.seed;
    const events=this.profile.meals.map(({name:activity,minute,duration})=>{
      const broad=random(seed,date+activity+'broad')<.18;
      const jitter=Math.round((random(seed,date+activity+'time')*2-1)*(broad?55:15));
      const start=instant(date,Math.max(0,Math.min(1440-duration,minute+jitter)),zone);
      return{activity,start,end:start+duration*MIN};
    });
    const weekend=[0,6].includes(civilDate(date).getUTCDay());
    for(const block of [10,15,20]){
      const key=date+':'+block;
      const activity=choose(seed,key,[['看动画',22],['打游戏',22],['发呆休息',22],['看书',12],['整理房间',8],['出门散步',weekend?12:8],['逛街',weekend?9:4]]);
      const start=instant(date,block*60+Math.floor(random(seed,key+'offset')*35),zone);
      events.push({activity,start,end:start+(45+Math.floor(random(seed,key+'length')*65))*MIN});
    }
    if(random(seed,date+':bath-skip')<.94){const start=instant(date,22*60+5+Math.round((random(seed,date+':bath-time')*2-1)*15),zone);events.push({activity:'洗澡',start,end:start+(15+Math.floor(random(seed,date+':bath-length')*15))*MIN});}
    return events.sort((a,b)=>a.start-b.start);
  }
  autoTrips(now){
    const {timeZone,destinations}=this.profile;
    const choices=destinations.filter(row=>row.weight).map(row=>[row,row.weight]);
    if(!choices.length)return [];
    const date=dateKey(now,timeZone),weekday=(civilDate(date).getUTCDay()+6)%7;
    const plans=[];
    for(const shift of [-weekday-7,-weekday]){
      const k='trip:'+civilDate(date,shift).toISOString().slice(0,10);
      if(random(this.data.seed,k)>=.12)continue;
      const destination=choose(this.data.seed,k+'city',choices);
      const start=instant(civilDate(date,shift+5).toISOString().slice(0,10),9*60,timeZone),end=start+destination.days*DAY;
      if(start>=this.data.epoch&&start<=now&&now<end)plans.push({place:destination.name,timeZone:destination.timeZone??timeZone,start,end,kind:'旅行',origin:'seeded'});
    }
    return plans;
  }
  activePlan(now=this.now()){
    return this.data.plans.find(p=>p.start<=now&&now<p.end)??this.autoTrips(now)[0]??null;
  }
  plan({place,days,start=this.now(),origin='role'}){
    if(this.readOnly)throw new Error('生活状态只读');
    const destination=this.profile.destinations.find(row=>row.name===place);
    if(!destination||!Number.isInteger(days)||days<1||days>30||!Number.isFinite(start))throw new Error('行程仅支持已配置的公开城市、1–30天');
    const now=this.now();if(start<now-60000||start>now+30*DAY)throw new Error('行程起点超出允许范围');
    const end=start+days*DAY;
    const existing=this.data.plans.find(p=>p.start<end&&p.end>start)??(start<=now?this.autoTrips(now)[0]:null);
    if(existing){if(existing.place===place&&existing.start<=start&&existing.end>=end-60000)return existing;throw new Error(`已有到${dateKey(existing.end,this.profile.timeZone)}为止的${existing.place}行程，不能改口覆盖`);}
    const row={place,start,end,timeZone:destination.timeZone??this.profile.timeZone,kind:'旅行',origin};
    const next={...this.data,plans:[...this.data.plans,row].slice(-50)};atomicJson(this.file,next);this.data=next;return row;
  }
  snapshot(now=this.now()){
    const trip=this.activePlan(now),saved=this.diary?.currentDay?.(now),savedHome=saved?.homeZone??TZ;
    const retainedZone=saved?.zone===savedHome&&savedHome!==this.profile.timeZone&&saved.date===dateKey(now,savedHome)?savedHome:null;
    const zone=trip?.timeZone??this.profile.destinations.find(row=>row.name===trip?.place)?.timeZone??retainedZone??this.profile.timeZone;
    const date=dateKey(now,zone),clock=hhmm(now,zone),minute=+clock.slice(0,2)*60+ +clock.slice(3,5),events=this.routine(date,zone,now);
    const meal=events.find(e=>isMealActivity(e.activity)&&e.start<=now&&now<e.end);
    const slot=events.find(e=>e.start<=now&&now<e.end&&!isMealActivity(e.activity));
    const {wake,bed}=this.profile.sleep,scheduledSleep=wake<bed?minute<wake||minute>=bed:minute>=bed&&minute<wake;
    const sleeping=this.diary?!this.diary.data.online||now-this.diary.data.online.at>120000:scheduledSleep;
    const activity=sleeping?'睡觉':meal?'吃'+meal.activity:slot?.activity??(this.diary?.data.online?.via==='weixin'?'在休息':'在休息，顺便看群聊');
    const lastMeal=events.filter(e=>isMealActivity(e.activity)&&e.end<=now&&(!this.diary||e.status==='completed')).at(-1);
    const end=meal?.end??slot?.end;
    return{fictional:true,place:trip?.place??'家',localTime:clock,zone,activity,meal:meal&&!sleeping?{name:meal.activity,food:this.profile.food,start:meal.start,end:meal.end}:null,until:!sleeping&&end?hhmm(end,zone):null,untilAt:!sleeping?end??null:null,
      lastMeal:lastMeal?`${lastMeal.activity}已吃（${hhmm(lastMeal.end,zone)}）`:'今天尚无确认吃过的饭',
      trip:trip?{place:trip.place,start:dateKey(trip.start,zone),end:dateKey(trip.end,zone),endAt:trip.end}:null};
  }
  compact(now=this.now()){
    const s=this.snapshot(now);
    const activity=s.meal?`${s.activity}（${s.meal.food}）`:this.diary?.compact(s)??s.activity;
    return`角色生活设定：${s.place}当地${s.localTime}，${activity}${s.until?'至'+s.until:''}；${s.lastMeal}${s.trip?'；'+s.trip.place+'行程持续至'+s.trip.end:''}。按此延续，不代表现实身体经历。`+(this.diary?'\n近期生活摘要：'+lifeSummaryView(this.diary,this.diary.data.short,650)+'\n长期生活历史体验（当前安排以上表为准）：'+this.diary.data.long.text.slice(0,400):'');
  }
  acceptReply(text){
    // A conservative fallback for concrete first-person commitments, not quotes,
    // hypotheticals, suggestions, questions, or a friend's travel plans.
    const sentence=String(text).split(/[。！!\n]/).find(s=>/^(?:我(?:准备|打算|要)?[，,]?\s*)?(?:接下来|未来)[一二三四五六七八九十\d]{1,2}天/.test(s.trim()));
    if(!sentence||/[?？]|如果|假如|比如|例如|你说|他说|她说|[“「]/.test(sentence))return null;
    const places=this.profile.destinations.map(row=>literalPattern(row.name)).join('|');if(!places)return null;
    const match=new RegExp('(?:接下来|未来)([一二三四五六七八九十\\d]{1,2})天(?:我)?(?:都|会|将)?(?:待|呆|留)?在?('+places+')(?:旅游|旅行|度假|玩)').exec(sentence);
    if(!match)return null;
    const nums={一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
    const raw=match[1],days=/^\d+$/.test(raw)?+raw:nums[raw];if(!days)return null;
    return this.plan({place:match[2],days,origin:'assistant-commitment'});
  }
}
