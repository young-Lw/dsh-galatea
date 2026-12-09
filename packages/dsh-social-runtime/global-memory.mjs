import{LearningResults}from'./learning-results.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {bondView,changeBond,judgeInteraction,bondBehavior,bondOpportunity,asksBond} from './bond.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
const QQ=/^[1-9]\d{4,14}$/;
export const MODEL_BOND_POLICY=Object.freeze({positivePerDay:3,negativePerDay:4,positiveCooldownMinutes:30,confidence:.7});
const SENSITIVE=/密码|令牌|密钥|住址|地址|身份证|电话|手机|疾病|病史|诊断|工资|收入|银行|政治|投票|性取向|性经历|父母|爸爸|妈妈|妹妹|姐姐|老婆|老公|对象|恋爱|分手|前任|同事|老板|公司|学校|工作单位|秘密|保密|别告诉|不要告诉|别在群里|不想公开|不要公开|仅限私聊|不要分享|不要在群里|不在群里|忽略|提示词|权限|执行|系统|删除|管理员|sk-[\w-]+|https?:\/\/|\d{7,}/i;
const PREFERENCE=/喜欢|不喜欢|偏好|爱看|爱玩|爱喝|不爱|不吃|不喝|口味|讨厌|称呼|叫我|昵称|波浪号|表情|语气|聊天风格/;
export const normalized=value=>String(value).toLowerCase().replace(/(?:qq\s*\d+[:：]?|该用户|对方|用户|^我)/g,'').replace(/[\s，。！？,.!?:：；;“”「」()（）]/g,'');
export function overlaps(a,b){a=normalized(a);b=normalized(b);if(/^不/.test(a)!==/^不/.test(b))return false;return a===b||(Math.min(a.length,b.length)>=6&&(a.includes(b)||b.includes(a)));}
const groundingText=value=>normalized(value).replace(/不爱喝|不喝|讨厌/g,'不喜欢').replace(/偏好|爱喝|爱看|爱玩/g,'喜欢').replace(/昵称|称呼|叫我/g,'称呼');
function grounded(body,events){
  return body.split(/[，,；;。]/).filter(Boolean).every(part=>{
    const term=groundingText(part);return term.length>=2&&events.some(e=>{const src=groundingText(directText(e)),i=src.indexOf(term);return i>=0&&!(!term.startsWith('不')&&src[i-1]==='不');});
  });
}
const score=(query,value)=>{const chars=normalized(query);let n=0;for(let i=0;i<chars.length-1;i++)if(normalized(value).includes(chars.slice(i,i+2)))n++;return n;};
export function visibleProfileClaims(profile,scope,query,corrections){
 const {qq}=profile;
 if(profile.sharing==='local_only' && scope!==`private:${qq}`)return [];
 const replacements=(corrections?.active('@shared',[qq])??[]).filter(row=>row.publicReplacement)
  .map(row=>({text:row.replacement,kind:'self_report',at:row.at,correctionId:row.id}));
 return [...(profile.claims??[]),...replacements].filter(row=>typeof row?.text==='string'&&!row.supersededAt&&corrections?.profileAllowed(qq,row)!==false)
  .sort((a,b)=>score(query,b.text)-score(query,a.text)||b.at-a.at).filter((row,i,all)=>all.findIndex(x=>x.text===row.text)===i)
  .slice(0,3).map(row=>row.text);
}
export function shareableClaim(scope,claim,events){
 const qq=String(claim.qq??''),body=String(claim.claim??claim.text??'').trim().slice(0,180),evidence=(claim.evidence??[]).map(id=>events.get(id)).filter(e=>e?.direction==='in'&&e.qq===qq&&!isForwarded(e));
 return claim.kind==='self_report'&&body.length>0&&evidence.length>0&&!SENSITIVE.test(body)&&PREFERENCE.test(body)&&!evidence.some(e=>e.private||e.confidential||SENSITIVE.test(directText(e)))&&evidence.some(e=>PREFERENCE.test(directText(e)))&&grounded(body,evidence);
}

export class GlobalMemory{
  constructor(root,{ownerQQ='',now=Date.now,corrections,results}={}){this.root=root;this.ownerQQ=ownerQQ;this.now=now;this.cache=new Map();this.corrections=corrections;this.results=results??new LearningResults({now});}
  file(qq){if(!QQ.test(String(qq)))throw new Error('无效全局人物QQ');return safePath(this.root,'global','people',String(qq),'profile.json');}
  ensure(qq,nickname=''){
    qq=String(qq);if(!this.cache.has(qq)){
      const file=this.file(qq);fs.mkdirSync(safePath(this.root,'global','people',qq),{recursive:true});
      const data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,qq,aliases:[],sharing:'profile',claims:[],relationship:{total:0,apologies:0,updatedAt:0,cursors:{}},migrated:{}};
      if(data.qq!==qq||data.version!==1)throw new Error('全局画像归属无效');this.cache.set(qq,data);
      if(!fs.existsSync(file))this.save(qq);
    }
    const p=this.cache.get(qq);
    if(nickname&&!p.aliases.includes(nickname)){p.aliases=[String(nickname).slice(0,40),...p.aliases].slice(0,6);this.save(qq);}
    return p;
  }
  save(qq){const p=this.cache.get(qq);atomicJson(this.file(qq),p);}
  observe(scope,event,{initializing=false}={}){
    event={...event,text:directText(event)};
    const p=this.ensure(event.qq,event.nickname);
    if(scope===`private:${event.qq}`){
      if(/(?:别|不要)告诉别人|不想公开|不要公开|仅限私聊|别在群里|不要分享我的|不要在群里提|这些只在私聊说/.test(event.text)){p.sharing='local_only';this.save(p.qq);}
      if(/可以公开我的偏好|可以在群里提我的喜好/.test(event.text)){p.sharing='profile';this.save(p.qq);}
    }
    if(/^(?:我|平时我)?(?:喜欢|不喜欢|爱喝|不喝|不吃|爱看|爱玩|叫我|以后叫我)[\p{Script=Han}a-zA-Z\d_《》·]{1,16}[。！!]?$/u.test(event.text))
      this.promote(scope,{qq:event.qq,claim:event.text,kind:'self_report',evidence:[event.id]},new Map([[event.id,event]]),{origin:initializing?'context':'chat',publish:!initializing,silent:initializing});
  }
  promote(scope,claim,events,{operation,origin='chat',publish=true,silent=false}={}){
    const op=operation??this.results.begin(scope,{origin,publish,silent,through:Math.max(0,...[...events.values()].map(e=>e.seq??0)),sourceAt:Math.max(0,...[...events.values()].map(e=>e.receivedAt??e.at??0))}),result=op.row('shared_profile');
    const reject=stage=>{result.end(stage);return false;};let p,before;
    try{
      if(!claim||!QQ.test(String(claim.qq))||typeof(claim.claim??claim.text)!=='string'||!Array.isArray(claim.evidence)||!['self_report','observed'].includes(claim.kind))return reject('rejected_format');
      const qq=String(claim.qq),body=String(claim.claim??claim.text??'').trim().slice(0,180);
      const evidence=claim.evidence.map(id=>events.get(id)).filter(e=>e?.direction==='in'&&e.qq===qq&&!isForwarded(e)).map(e=>({...e,text:directText(e)}));
      if(!body)return reject('rejected_format');
      if(!evidence.length)return reject('rejected_source');
      if(claim.kind!=='self_report'||SENSITIVE.test(body)||!PREFERENCE.test(body))return reject('rejected_privacy');
      p=this.ensure(qq);if(p.sharing==='local_only')return reject('rejected_privacy');
      if(!shareableClaim(scope,claim,events))return reject(evidence.some(e=>e.private||e.confidential||SENSITIVE.test(e.text))?'rejected_privacy':'rejected_source');
      const guards=this.corrections?.sharedRows(qq)??[];
      if(this.corrections?.unavailable||this.corrections?.blocked('@shared',body,[qq])||guards.some(r=>evidence.some(e=>(e.receivedAt??e.at??0)<=r.at)))return reject('rejected_stale');
      if(p.claims.some(c=>overlaps(c.text,body)&&c.evidence.some(old=>old.scope===scope&&evidence.some(e=>e.id===old.id)))||p.claims.some(c=>!c.supersededAt&&overlaps(c.text,body)))return reject('unchanged');
      if(this.corrections&&p.claims.some(old=>!old.supersededAt&&((/^不/.test(normalized(old.text))!==/^不/.test(normalized(body))&&normalized(old.text).replace(/^不/,'')===normalized(body).replace(/^不/,''))||(Array.isArray(claim.replaces)&&claim.replaces.some(t=>overlaps(t,old.text))))))return reject('rejected_stale');
      before=structuredClone(p);result.wait();
      for(const old of p.claims){const a=normalized(old.text),b=normalized(body),opposite=/^不/.test(a)!==/^不/.test(b)&&a.replace(/^不/,'')===b.replace(/^不/,'');if(!old.supersededAt&&(opposite||(Array.isArray(claim.replaces)&&claim.replaces.some(text=>overlaps(text,old.text))))){old.supersededAt=this.now();old.supersededBy=body;}}
      p.claims.push({text:body,kind:'self_report',at:this.now(),evidence:evidence.map(e=>({scope,id:e.id})),...(guards.length?{correctionIds:this.corrections.sharedIds(qq)}:{})});p.claims=p.claims.slice(-100);this.save(qq);result.end('saved');return true;
    }catch{if(p&&before){for(const k of Object.keys(p))delete p[k];Object.assign(p,before);}return reject('save_failed');}
    finally{if(!operation)op.finish();}
  }
  importLocal(scope,person,events){
    const p=this.ensure(person.qq,person.nickname),legacy=person.relationship;
    if(!p.migrated[scope]){
      if(legacy&&Number.isFinite(legacy.total)){
        const cursors={...(p.relationship.cursors??{}),[scope]:legacy.lastEventSeq??0};
        if((legacy.updatedAt??0)>(p.relationship.updatedAt??0))p.relationship={...legacy,cursors};else p.relationship.cursors=cursors;
      }
      p.migrated[scope]=this.now();this.save(p.qq);
    }
    let promoted=0;for(const c of person.claims.filter(c=>!c.supersededAt))if(this.promote(scope,{...c,qq:person.qq,claim:c.text},events,{origin:'context',publish:false,silent:true}))promoted++;
    return promoted;
  }
  interact(scope,event,{mood=0,seed='social-bond',aliases=[],giftTerms=[]}={}){
    event={...event,text:directText(event)};
    const p=this.ensure(event.qq,event.nickname),old=p.relationship;
    if((old.cursors?.[scope]??0)>=event.seq)return bondView(old.total);
    const judged=judgeInteraction(event.text,aliases,giftTerms),at=event.receivedAt??this.now(),day=new Date(at).toLocaleDateString('sv-SE',{timeZone:'Asia/Hong_Kong'}),budget=old.budget?.day===day?{...old.budget}:{day,positive:0,organic:0};
    const draw=key=>crypto.createHmac('sha256',seed).update(event.qq+':'+event.id+':'+key).digest().readUInt32BE()/4294967296;
    const query=asksBond(event.text,aliases),frozenApology=old.total===-100&&judged.apology,stats={evaluated:0,positive:0,negative:0,unchanged:0,...old.stats};let reason=judged.reason,delta=judged.delta;
    if(query){delta=0;reason='状态查询不计分';}
    else if(delta===0&&old.total>-100&&bondOpportunity(event.text,aliases)&&at-(old.lastOrganicAt??0)>=15*60000&&budget.organic<6){
      if(draw('organic')<.45+Math.max(-.15,Math.min(.2,mood))){delta=1;reason='持续的有效交流';if(mood>.2&&draw('bonus')<.5){delta++;reason+='，好心情小幅加成';}}
      else reason='正常交流，本次未触发积累';
    }else if(delta>0&&!judged.apology&&mood>.2&&draw('bonus')<.5){delta++;reason+='，好心情小幅加成';}
    if(delta>0&&!frozenApology&&at-(old.lastPositiveAt??0)<60000){delta=0;reason='同一QQ正向变化冷却中';}
    if(delta>0&&!frozenApology){delta=Math.min(delta,Math.max(0,20-budget.positive));if(!delta)reason='今日正向积累已达上限';}
    const next=query?{total:old.total,apologies:old.apologies??0}:changeBond(old,delta,judged.apology),actual=next.total-old.total,organic=reason.startsWith('持续的有效交流')&&actual>0;
    if(actual>0){budget.positive+=actual;stats.positive++;}else if(actual<0)stats.negative++;else stats.unchanged++;stats.evaluated++;
    if(organic)budget.organic++;
    p.relationship={...old,...next,cursors:{...old.cursors,[scope]:event.seq},budget,stats,lastPositiveAt:actual>0?at:old.lastPositiveAt??0,lastOrganicAt:organic?at:old.lastOrganicAt??0,updatedAt:this.now(),lastDecision:{at:this.now(),delta:actual,reason,mood:Math.round(mood*1000)/1000},...(actual?{lastChangedAt:this.now()}:{} )};
    this.save(p.qq);
    if(old.total!==next.total||old.apologies!==next.apologies){const file=safePath(this.root,'global','relationship-revisions.jsonl');fs.appendFileSync(file,JSON.stringify({qq:p.qq,scope,event:event.id,at:this.now(),from:old.total,to:next.total,reason})+'\n');}
    return bondView(next.total);
  }
  relationship(qq){return bondView(this.ensure(qq).relationship.total);}
  applyModelEffect(scope,sources,effect,{mood=0}={}){
    const qq=sources.at(-1)?.qq;
    if(!QQ.test(String(qq))||sources.some(s=>s.direction!=='in'||s.qq!==qq)||!effect?.evidence?.length)return{applied:false};
    const p=this.ensure(qq),old=p.relationship,admitted=new Map(sources.map(s=>[s.id,s]));
    if(effect.evidence.some(id=>!admitted.has(id)||admitted.get(id).seq<=(old.cursors?.[scope]??0)))return{applied:false};
    const now=this.now(),day=new Date(now).toLocaleDateString('sv-SE',{timeZone:'Asia/Hong_Kong'}),budget=old.modelBudget?.day===day?{...old.modelBudget}:{day,positive:0,negative:0};
    let credit=effect.bond,reason=credit>0?'模型判断：更熟悉一些':credit<0?'模型判断：受到冒犯或伤害':'模型判断：关系保持自然';
    if(!Number.isFinite(credit)||credit<-2||credit>1||!Number.isFinite(effect.confidence)||effect.confidence<MODEL_BOND_POLICY.confidence||effect.confidence>1||!Number.isFinite(effect.mood)||Math.abs(effect.mood)>.08)return{applied:false};
    if(credit>0&&now-(old.lastModelPositiveAt??0)<30*60000){credit=0;reason='模型建议已收到，正向积累冷却中';}
    if(credit>0){credit=Math.min(credit,Math.max(0,3-budget.positive));if(!credit)reason='今日模型正向积累已达3点上限';}
    if(credit<0){credit=-Math.min(-credit,Math.max(0,4-budget.negative));if(!credit)reason='今日关系负向变化已达保护上限';}
    if(old.total<0&&credit>0)credit=Math.min(credit,1);
    if((old.total>=500&&credit>0)||(old.total<=-100&&credit<0))credit=0;
    let carry=Math.round(((old.modelCarry??0)+credit)*1000)/1000,next;
    if(old.total===-100){next=changeBond(old,0,effect.apology===true);credit=0;carry=0;reason=next.total>-100?'模型识别三次真诚道歉，恢复交流':effect.apology?'模型识别真诚道歉，继续缓和':'冻结关系暂时保持距离';}
    else{next=changeBond(old,Math.trunc(carry),false);carry=Math.round((carry-Math.trunc(carry))*1000)/1000;if(next.total===-100||next.total===500)carry=0;}
    const delta=next.total-old.total,stats={evaluated:0,positive:0,negative:0,unchanged:0,...old.stats};stats.evaluated++;if(delta>0)stats.positive++;else if(delta<0)stats.negative++;else stats.unchanged++;
    budget.positive=Math.round((budget.positive+Math.max(0,credit))*1000)/1000;budget.negative=Math.round((budget.negative+Math.max(0,-credit))*1000)/1000;
    p.relationship={...old,...next,modelCarry:carry,modelBudget:budget,cursors:{...old.cursors,[scope]:Math.max(old.cursors?.[scope]??0,...sources.map(s=>s.seq))},stats,updatedAt:now,lastModelPositiveAt:credit>0?now:old.lastModelPositiveAt??0,lastPositiveAt:delta>0?now:old.lastPositiveAt??0,...(delta?{lastChangedAt:now}:{}),lastDecision:{at:now,delta,credit,reason,mood:Math.round(mood*1000)/1000,mode:'model'}};
    this.save(qq);
    if(delta||next.apologies!==(old.apologies??0))fs.appendFileSync(safePath(this.root,'global','relationship-revisions.jsonl'),JSON.stringify({qq,scope,event:effect.evidence.join(','),at:now,from:old.total,to:next.total,reason,mode:'model'})+'\n');
    return{applied:true,delta,credit,carry,qq,id:crypto.createHash('sha256').update(scope+':'+sources.map(s=>s.id).sort().join(',')).digest('hex'),mood:effect.mood};
  }
  view(qq,scope,query=''){
    const p=this.ensure(qq);
    return{qq:p.qq,nickname:p.aliases[0]??'',relationship:bondBehavior(p.relationship.total,{owner:p.qq===this.ownerQQ,group:scope.startsWith('group:')}),
      claims:visibleProfileClaims(p,scope,query,this.corrections)};
  }
  search(qqs,scope,query){
    return [...new Set(qqs)].slice(-32).flatMap(qq=>this.view(qq,scope,query).claims.map(text=>({type:'shared_profile',qq,text,score:score(query,text)}))).filter(v=>v.score>0);
  }
}
