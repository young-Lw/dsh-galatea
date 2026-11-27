import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {suggestedKinds} from './publication.mjs';
import {DEFAULT_LIFE_PROFILE} from './life-profile.mjs';
const dayOf=now=>new Date(now).toLocaleDateString('sv-SE',{timeZone:'Asia/Hong_Kong'});
export function gtkOf(key){let hash=5381;for(const c of key)hash+=(hash<<5)+c.charCodeAt(0);return hash&0x7fffffff;}
export function qzoneForm(text,uin){return new URLSearchParams({syn_tweet_verson:'1',paramstr:'1',who:'1',con:text,feedversion:'1',ver:'1',ugc_right:'1',to_sign:'0',hostuin:uin,code_version:'1',format:'json',qzreferrer:`https://user.qzone.qq.com/${uin}`});}
export function parseQzoneResponse(text){
  const raw=String(text).trim().replace(/^[a-zA-Z_$][\w.$]*\s*\(/,'').replace(/\)\s*;?$/,'');
  const body=JSON.parse(raw);
  if(body.code!==0||!(body.tid||body.data?.tid))throw new Error('空间未返回已确认的说说ID');
  return{tid:String(body.tid??body.data.tid)};
}
export async function publishQzone(conn,botQQ,text,{fetcher=fetch,signal}={}){
  const result=await conn.call('get_cookies',{domain:'qzone.qq.com'});
  const cookie=result?.cookies;
  if(typeof cookie!=='string')throw new Error('空间登录态不可用');
  const entries=Object.fromEntries(cookie.split(';').map(s=>s.trim().split(/=(.*)/s).slice(0,2)).filter(p=>p.length===2));
  const uin=String(entries.uin??entries.p_uin??'').replace(/^o0*/,''),key=entries.p_skey??entries.skey;
  if(uin!==String(botQQ)||!key)throw new Error('空间登录态与机器人账号不符或已过期');
  const response=await fetcher(`https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6?g_tk=${gtkOf(key)}`,{
    method:'POST',redirect:'error',signal,headers:{'content-type':'application/x-www-form-urlencoded','cookie':cookie,'origin':'https://user.qzone.qq.com','referer':`https://user.qzone.qq.com/${uin}/infocenter`},body:qzoneForm(text,uin)});
  if(!response.ok)throw new Error('空间发布未获成功HTTP响应');
  const body=await response.text();if(body.length>100000)throw new Error('空间响应过长');
  return parseQzoneResponse(body);
}
export class SocialActions{
  constructor({adminRoot,botQQ,ownerQQ='',life,psyche,conn,config={},now=Date.now,qzone=publishQzone,random}){
    Object.assign(this,{adminRoot,botQQ,ownerQQ,life,psyche,conn,config,now,qzone,random});this.file=safePath(adminRoot,'social-action-state.json');
    this.ownerQQ=String(ownerQQ);
    this.state=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,attempts:[]};this.busy=false;
    this.state.suggestions??=[];
  }
  preview(now=this.now()){
    const moment=this.psyche?.publicMoment(this.life,now);if(!moment||now-moment.at>90*60000)return null;
    const positive=moment.effect>0;
    const phrases={看动画:positive?'看完一会儿动画，心里还留着一点轻快。':'刚看完动画，情绪还想慢慢缓一缓。',打游戏:positive?'游戏先放一放，今天这点开心够我惦记一会儿。':'游戏先歇一会儿，缓口气再来。',出门散步:'走了一小段路，心情比出门前松快了一点。',逛街:'逛完回来有点累，不过今天的小心情还不错。'};
    const line=phrases[moment.activity]??`刚${moment.activity}，${moment.feeling}。`;
    const signatures={看动画:'脑袋里还住着刚才那一集',打游戏:'暂时休战，留点开心慢慢用',出门散步:'走走停停，心里亮一点',逛街:'今天的小快乐收好啦'};
    return{moment,signature:positive?(signatures[moment.activity]??'心里有一点小晴天'):'想慢慢缓一缓',
      qzone:`${moment.place==='家'?'':moment.place+'，'}${line}`};
  }
  roll(label){return this.random?this.random(label):crypto.createHmac('sha256',this.life.data.seed).update(label).digest().readUInt32BE()/4294967296;}
  save(){atomicJson(this.file,this.state);}
  ownerPreview(now=this.now()){
    const recent=this.preview(now);if(recent)return recent;
    const life=this.life.snapshot(now),low=(this.psyche?.data?.valence??0)<-.15;
    const {mealLine,signature}=this.life.profile?.publication??DEFAULT_LIFE_PROFILE.publication;
    const mood=low?'今天没什么精神，慢慢来吧。':life.meal?mealLine:/看动画/.test(life.activity)?'看会儿动画，留一点自己的时间。':/打游戏/.test(life.activity)?'今天想留一点时间打游戏。':'今天没什么大事，留点时间发发呆。';
    return{moment:{id:'state:'+dayOf(now)+':'+life.activity,at:now,activity:life.activity,feeling:low?'有点闷':'平和',effect:low?-.1:.05,origin:'own_current_state'},qzone:mood,signature:low?'慢慢来，今天先缓一缓':signature};
  }
  observeSuggestion(scope,event){
    if(event)event={...event,text:event.directText??event.text};
    if(!event||!this.config.qzone&&!this.config.signature)return[];
    if(Number.isFinite(event.at)&&(this.now()-event.at>10*60000||event.at-this.now()>60000))return[];
    const now=this.now(),owner=String(event.qq)===this.ownerQQ,last=this.state.suggestions.findLast(s=>s.qq===String(event.qq)&&s.scope===scope&&now-s.at<600000);
    if(/(?:别|不要|先不|不用).{0,6}(?:发|改|更新)/.test(event.text)){
      const kinds=[...(/说说|空间/.test(event.text)?['qzone']:[]),...(/签名/.test(event.text)?['signature']:[])];if(!kinds.length&&last)kinds.push(last.kind);
      const cancelled=this.state.suggestions.filter(s=>s.qq===String(event.qq)&&kinds.includes(s.kind)&&!s.outcome&&s.expires>now);for(const s of cancelled)s.decision=owner?'decline':'withdrawn';if(cancelled.length)this.save();return cancelled;
    }
    const kinds=suggestedKinds(event.text,{owner,lastKind:last?.kind}),found=[];
    for(const kind of kinds){
      if(!this.config[kind])continue;
      const id=crypto.createHash('sha256').update(scope+':'+event.id+':'+kind).digest('hex').slice(0,24),existing=this.state.suggestions.find(s=>s.id===id);
      if(existing){found.push(existing);continue;}
      if(!owner&&this.state.suggestions.some(s=>!s.owner&&s.qq===String(event.qq)&&s.kind===kind&&dayOf(s.at)===dayOf(now)))continue;
      if(owner)for(const old of this.state.suggestions)if(old.owner&&old.qq===this.ownerQQ&&old.kind===kind&&!old.outcome)old.superseded=true;
      const suggestion={id,kind,qq:String(event.qq),scope,event:event.id,owner,at:now,expires:now+2*3600000,decision:owner?'pending':'nudge'};
      if(owner)suggestion.draft=this.ownerPreview(now);
      this.state.suggestions.push(suggestion);this.state.suggestions=this.state.suggestions.slice(-80);found.push(suggestion);
    }
    if(found.length)this.save();return found;
  }
  influence(kind,now=this.now()){
    const eligible=this.state.suggestions.filter(s=>s.kind===kind&&s.expires>now&&!s.outcome&&!s.superseded);
    return Math.min(.08,new Set(eligible.filter(s=>!s.owner&&s.decision==='nudge').map(s=>s.qq)).size*.025)+(eligible.some(s=>s.owner&&s.decision==='later')?(kind==='signature'?.18:.16):0);
  }
  availability(kind,now=this.now(),owner=false){
    if(!this.config[kind])return'disabled';
    const local=new Date(now).toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit'}),minute=+local.slice(0,2)*60+ +local.slice(3,5);
    if(minute<480||minute>=1350)return'quiet-hours';
    const attempts=this.state.attempts.filter(e=>e.kind===kind);if(attempts.filter(e=>dayOf(e.at)===dayOf(now)).length>=(kind==='signature'?1:3))return'daily-cap';
    const last=attempts.at(-1);if(last&&now-last.at<(kind==='signature'?(owner?12:36):3)*3600000)return'cooldown';return null;
  }
  describe(suggestion){return{kind:suggestion.kind,owner:suggestion.owner,id:suggestion.id,blocked:this.availability(suggestion.kind,this.now(),suggestion.owner),draft:suggestion.owner?suggestion.draft?.[suggestion.kind]:undefined,decision:suggestion.decision};}
  async decide(id,decision){
    const s=this.state.suggestions.find(s=>s.id===id);if(!s?.owner||s.superseded||s.qq!==this.ownerQQ||s.expires<=this.now()||!['accept','later','decline'].includes(decision))return{status:'ignored'};
    if(s.outcome)return{kind:s.kind,status:s.outcome};
    if(s.decision==='decline')return{kind:s.kind,status:'decline'};
    s.decision=decision;this.save();
    if(decision!=='accept')return{kind:s.kind,status:decision};
    const out=await this.tick({onlyKind:s.kind});return out.find(r=>r.suggestion===id)??{kind:s.kind,status:'queued'};
  }
  async publish(kind,draft,id,{suggestion,dryRun=false}={}){
    const previous=this.state.attempts.find(e=>e.id===id);if(previous){const status=previous.status==='pending'?'unconfirmed':previous.status;if(suggestion){suggestion.outcome=status;this.save();}return{kind,status,...(suggestion?{suggestion:suggestion.id}:{})};}
    if(dryRun)return{kind,id,text:draft[kind],dryRun:true};
    const attempt={id,kind,at:this.now(),status:'pending',text:draft[kind],motive:{event:draft.moment.id,feeling:draft.moment.feeling,activity:draft.moment.activity},...(suggestion?{suggestion:suggestion.id}:{})};this.state.attempts.push(attempt);this.state.attempts=this.state.attempts.slice(-100);this.save();
    try{
      if(kind==='signature'){const result=await this.conn.call('set_self_longnick',{longNick:draft.signature});if(result?.result!==undefined&&result.result!==0)throw new Error('签名未获确认');}
      else attempt.tid=(await this.qzone(this.conn,this.botQQ,draft.qzone,{signal:AbortSignal.timeout(15000)})).tid;
      attempt.status='success';
    }catch{attempt.status='unconfirmed';}
    if(suggestion)suggestion.outcome=attempt.status;this.save();return{kind,status:attempt.status,...(suggestion?{suggestion:suggestion.id}:{})};
  }
  async tick({dryRun=false,onlyKind}={}){
    if(this.busy)return[];this.busy=true;
    try{
      const now=this.now(),date=dayOf(now),out=[],draft=this.preview(now);
      for(const kind of onlyKind?[onlyKind]:['signature','qzone']){
        const approved=this.state.suggestions.find(s=>s.kind===kind&&s.owner&&s.qq===this.ownerQQ&&s.decision==='accept'&&!s.outcome&&!s.superseded&&s.expires>now);
        const blocked=this.availability(kind,now,Boolean(approved));if(blocked){if(approved)out.push({kind,status:blocked,suggestion:approved.id});continue;}
        if(approved){out.push(await this.publish(kind,approved.draft,'approved:'+approved.id,{suggestion:approved,dryRun}));continue;}
        if(!draft)continue;
        const id=`${date}:${kind}:${draft.moment.id}`;if(this.state.attempts.some(e=>e.id===id))continue;
        const motivation=Math.abs(draft.moment.effect),chance=Math.min(.65,(kind==='signature'?Math.min(.2,.06+motivation*.3):Math.min(.45,.08+motivation*.8))+this.influence(kind,now));
        if(this.roll(kind==='signature'?date+':signature':id)>=chance)continue;
        out.push(await this.publish(kind,draft,id,{dryRun}));
      }
      return out;
    }finally{this.busy=false;}
  }
  recentStatus(){return this.state.attempts.slice(-3).map(e=>({kind:e.kind,at:e.at,status:e.status==='pending'?'unconfirmed':e.status,...(e.status==='success'&&e.text?{text:e.text}:{})}));}
}
