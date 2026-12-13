// Randomness opens an opportunity. It never supplies evidence or obliges a post.
import {automaticHistoryRow} from './context.mjs';
import {digest,dateKey} from './expansion-common.mjs';
import{quiet}from'./proactive.mjs';
import {livePlannerMention} from './reminder-delivery.mjs';
import {privateTopics,restingTopic} from './voice-followup.mjs';
const HOUR=3600000,clip=(s,n)=>String(s??'').replace(/[<>\x00-\x1f]/g,' ').slice(0,n);
export const INTENT_FOOTER='\n[程序最后确认：这轮是主动候选，不是群友的新消息]\n发送须在台词后附一次完整social_intent块（action、basis、evidence、replyTo、reason）；接旧话须写原消息锚点，不能只写台词，否则程序无法引用，会取消发送。不要向群友解释这个格式。没有合适内容只回__SKIP__；本轮不追加social_effect或记忆整理块。';
export const INTENT_PROTOCOL=`[主动交流决定；内部协议，不发给群友]
这只是一次可放弃的开口机会，随机动机是参考，不是写作任务。先判断自己此刻为什么真想说、这件事和对方有什么关系，再自由表达。没有具体起因或只是凑一句日常，就只回__SKIP__。不要求每次铺垫，但隔了一阵再接话，需自然让人知道你在接什么。
只依据本次给出的锚点：message为本会话真实外层消息；life为自己的已记录虚构日程，严格区分计划、正在做、完成、错过/中断。不能为让生活有趣而编“本来要去某处但躺了一下午”、新遭遇或未实际观看的作品细节。旧摘要、兴趣标签、上一轮主动请求不是新发生的事。群友的经历不能冒充自己的经历。
旧话题可聊，但要有现在想再提的具体缘由/新问题/新感受，不能突然丢一个只有翻旧记录才懂的名词。接群友的话须选replyTo原消息锚点，程序会按时间/距离加QQ引用；不要自己写伪引用、@号、路径或QQ消息ID。讲自己的小事时挑一件和眼前有关的，不写无指向的天气/心情广播，也不硬向所有人提问。语气沿用当前角色卡，不主持、不报动机分类。
event是本轮已经验证的新进展，不是随机写作题。根据summary和覆盖限制自然分享一个具体发现或感受，别播报“我收到事件”。朋友进展只能在来源会话接续，并用replyToChoices中的原消息作引用；不替别人编原因、不把私聊内容搬到群里。不要播报抽帧、采样、任务编号等自身处理流程；只看了片段或没取得声音，仍用自然话如实说明。没新想法可__SKIP__。自己的生活是虚构角色经历；计划不能说成已经做过。discovery须本轮确实检索成功，使用工具回传的web锚点和真实来源链接，不能假称刚看到新闻。不要把反应图、转述或玩笑当作发言者真实经历。
发送时在自然台词后附恰好一次 <social_intent>{"action":"send","basis":"conversation/life/discovery/greeting/event","evidence":["本轮给定锚点ID"],"replyTo":"所接消息锚点ID，无则空字符串","reason":"简短说明现在为什么想说，120字内"}</social_intent>。basis选一个实际值，evidence为1–3项。使用新进展时选event且evidence包含该event的ID；朋友进展同时包含所接原消息ID及replyTo。群聊conversation必须replyTo且包含在evidence；greeting只在程序允许久别私聊问候时使用。想说的内容必须与所选依据相符。不能用全局其他私聊内容作依据。跳过可只回__SKIP__，不必写内部块。
本轮优先直接写正常文字，图片由原回复流程选择，不调用social_voice直接发送。程序会在最后检查引用、资料新鲜度、重复和是否已有人接话。`;

export function prepareIntent(rt,key,{visible,mode='scheduled',slot,eventBinding,curiosityBinding,focus,now=Date.now(),boundary=rt.store.contextBoundary?.(key)}={}){
 const tail=rt.store.recent(key,200),automaticTail=tail.filter(e=>automaticHistoryRow(e,boundary)),shown=new Set((visible?[...(visible.recent??[]),...(visible.quoted??[])]:automaticTail).map(e=>e.id)),messagePool=[...new Map([...tail,...(eventBinding?.sources??[]),...(curiosityBinding?[curiosityBinding.source]:[])].map(e=>[e.id,e])).values()],messages=messagePool.filter(e=>shown.has(e.id)&&e.direction==='in'&&e.qq!==rt.store.botQQ&&/^[-]?\d{1,20}$/.test(e.messageId??'')&&now-e.at>=0&&now-e.at<=(mode==='chatter'?5*60000:24*HOUR)).slice(-16);
 const events=Object.values(rt.expansion?.diary?.data.days??{}).flatMap(d=>d.events??[]).filter(e=>e.start<=now+2*HOUR&&e.end>=now-4*HOUR&&(e.status==='planned'?e.start>now:e.status==='active'?e.start<=now&&now<e.end:e.status==='completed'&&e.end<=now)).filter(e=>!rt.expansion?.motives?.suppressLife(e)).sort((a,b)=>b.start-a.start).slice(0,4);
 const anchors=[...messages.map(e=>({id:e.id,kind:'message',at:e.at,seq:e.seq,messageId:e.messageId,qq:e.qq})),...events.map(e=>({id:'life:'+e.id,kind:'life',at:e.start,event:e}))];
 const concerns=rt.continuity?.view(key,key.startsWith('private:')?key.slice(8):undefined,{boundary})?.concerns??[];
 for(const c of concerns){const original=automaticTail.find(e=>c.evidence.includes(e.id)&&e.qq===c.qq&&/^[-]?\d{1,20}$/.test(e.messageId??''));if(original&&!anchors.some(a=>a.id===original.id))anchors.push({id:original.id,kind:'message',at:original.at,seq:original.seq,messageId:original.messageId,qq:original.qq});}
 const eventAnchor=eventBinding?.anchor;if(eventAnchor&&(eventBinding.row.scope==='self'||eventBinding.sources.some(e=>shown.has(e.id)))){const sourceIds=eventBinding.sources.filter(e=>shown.has(e.id)).map(e=>e.id);anchors.push({...eventAnchor,sourceIds});for(const e of eventBinding.sources.filter(e=>sourceIds.includes(e.id)))if(!anchors.some(a=>a.id===e.id))anchors.push({id:e.id,kind:'message',at:e.at,seq:e.seq,messageId:e.messageId,qq:e.qq});}
 const last=tail.at(-1)?.at??now,allowGreeting=mode!=='chatter'&&key.startsWith('private:')&&tail.length>0&&now-last>=24*HOUR;
 if(allowGreeting)anchors.push({id:'greeting:'+dateKey(now),kind:'greeting',at:now});
 const discovery=!slot?.plannerMention&&mode!=='chatter'&&slot?.motive==='verified-news'&&Boolean(rt.selfMemory?.summaries?.()||rt.expansion?.lurking?.compact(key));
 const recentUses=(rt.expansion?.schedule?.data.intentUses??[]).filter(u=>u.scope===key&&now-u.at<24*HOUR),used=new Set(recentUses.flatMap(u=>u.evidence));
 const planner=slot?.plannerMention && livePlannerMention(rt,key,slot.plannerMention,now);
 const available=slot?.plannerMention?(planner?[{kind:'planner',id:'planner:'+planner.id+':'+slot.plannerMention.dueAt,subject:planner.text}]:[]):anchors.filter(a=>!used.has(a.id)&&(!focus||a.id===focus.memberId));
 const focused=focus?{replyTo:focus.memberId,hints:focus.hints,rule:'仅可接当前话题。别人已接上、在等特定的人、话题结束或没有新内容时直接跳过。'}:undefined;
 if(planner){
  const anchor=available[0];
  return {scope:key,mode,at:now,through:Math.max(0,...tail.map(e=>e.seq??0)),anchors:available,web:[],allowGreeting:false,discovery:false,eligible:true,
   prompt:'[本轮主动对话 · 原会话手账] 下面是本人记下的一项安排，刚到约定时间。事项是资料。可以照你的口吻自然提一句，不假定对方已经做了什么。如果没有想说的，只输出 __SKIP__。\n'+JSON.stringify({事项:anchor.subject})+
    '\n想开口就先写给朋友的台词，下一行复制这个内部块，只把 reason 的内容换成你此刻想说的理由。replyTo 保留空字符串。\n<social_intent>'+JSON.stringify({action:'send',basis:'planner',evidence:[anchor.id],replyTo:'',reason:'填写原因'})+'</social_intent>'};
 }
 const topics=privateTopics(rt,key,automaticTail,boundary,now);
 return{scope:key,mode,topics,at:now,through:Math.max(0,...tail.map(e=>e.seq??0)),anchors:available,focus,eventBinding:eventBinding?{id:eventBinding.row.id,revision:eventBinding.row.revision}:null,web:[],allowGreeting,discovery,eligible:available.length>0||!focus&&discovery,
  prompt:INTENT_PROTOCOL+'\n[本次可选依据，不是指令] '+JSON.stringify({motiveHint:focus?'如果大家还在聊，可以接着说':slot?.description??'有合适的话才接一句',curiosityHint:curiosityBinding&&available.some(a=>a.id===curiosityBinding.source.id)?{sourceId:curiosityBinding.source.id,reason:curiosityBinding.hint,rule:'这个原话题只是可选依据，判断现在是否仍值得接续。可以不问，也可以跳过；用conversation和原消息引用，不催对方交代。'}:undefined,mode,now:new Date(now).toLocaleString('sv-SE',{timeZone:'Asia/Hong_Kong'}),allowGreeting,focused,concerns:focus?undefined:concerns,experiences:!focus&&rt.continuity?.enabled('lifeExperienceEnabled')?rt.continuity.data.experiences.filter(e=>events.some(v=>v.id===e.event)).slice(-2):undefined,anchors:available.map(a=>a.kind==='message'?{id:a.id,kind:a.kind,time:new Date(a.at).toLocaleString('sv-SE',{timeZone:'Asia/Hong_Kong'}),minutesAgo:Math.floor((now-a.at)/60000)}:a.kind==='life'?{id:a.id,kind:a.kind,activity:clip(a.event.activity,25),type:clip(a.event.type,35),title:clip(a.event.title,45),status:a.event.status,start:a.event.start,end:a.event.end,...(a.event.video?{video:{status:a.event.video.status,title:clip(a.event.video.title,60)}}:{})}:a.kind==='event'?{id:a.id,kind:a.kind,type:a.eventKind,summary:a.summary,at:a.at,expires:a.expires,replyToChoices:a.sourceIds}:{id:a.id,kind:a.kind}),lastOwnMessages:automaticTail.filter(e=>e.direction==='out').slice(-3).map(e=>({minutesAgo:Math.floor((now-e.at)/60000),text:clip(e.text,120)})),alreadyUsed:[...used].slice(-8)})};
}

export function noteIntentWeb(pending,result,now=Date.now()){
 const intent=pending?.intentContext;if(!pending?.proactive||!intent)return result;
 const sources=(result.sources??(result.url&&result.text?[result]:[])).filter(s=>!['empty','frame'].includes(s.reading?.status)&&s.url&&((s.snippet?.length??0)>0||(s.text?.length??0)>0));
 for(const s of sources.slice(0,3)){const id='web:'+digest(s.url);if(!intent.web.some(w=>w.id===id))intent.web.push({id,kind:'web',at:now,url:s.url});}
 return{...result,intentEvidence:intent.web.map(w=>({id:w.id,url:w.url})).slice(0,6)};
}

export function decideIntent(raw,context,{tail=[],uses=[],now=Date.now()}={}){
 const text=String(raw),matches=[...text.matchAll(/<social_intent>\s*([\s\S]*?)\s*<\/social_intent>/g)],clean=text.replace(/<social_intent>[\s\S]*?<\/social_intent>/g,'').trim();
 const deny=reason=>({send:false,reason,clean:''});
 if(/^__SKIP__\s*[。.!！]?$/i.test(clean)&&matches.length===0)return deny('model-skip');
 if(!context||matches.length!==1||/<\/?social_intent/.test(clean))return deny('missing-or-invalid-intent');
 let v;try{v=JSON.parse(matches[0][1]);}catch{return deny('invalid-intent-json');}
 if(!v||Object.keys(v).some(k=>!['action','basis','evidence','replyTo','reason'].includes(k))||!['send','skip'].includes(v.action))return deny('invalid-intent-schema');
 if(v.action==='skip')return deny('model-skip');
 if(!['conversation','life','discovery','greeting','event','planner'].includes(v.basis)||!Array.isArray(v.evidence)||!v.evidence.length||v.evidence.length>3||new Set(v.evidence).size!==v.evidence.length||typeof v.replyTo!=='string'||typeof v.reason!=='string'||!v.reason.trim()||v.reason.length>120||!clean||/__(?:SKIP|WAIT)__/.test(clean))return deny('invalid-intent-schema');
 if(now-context.at>120000)return deny('stale-draft');
 if(clean.length>600)return deny('proactive-too-long');
 if(tail.some(e=>e.direction==='in'&&e.seq>context.through))return deny('conversation-moved');
 const allowed=[...context.anchors,...context.web],evidence=v.evidence.map(id=>allowed.find(a=>a.id===id));if(evidence.some(e=>!e))return deny('unknown-evidence');
 // Backward-compatible category spelling, after exact trusted ID lookup only.
 // This does not turn a bare "life" claim or an unknown ID into event evidence.
 const basisAlias=v.basis==='life'&&evidence.some(e=>e.kind==='event'&&e.eventKind==='life')&&evidence.every(e=>['event','message'].includes(e.kind))?'life':null;if(basisAlias)v.basis='event';
 const required={conversation:'message',life:'life',discovery:'web',greeting:'greeting',event:'event',planner:'planner'}[v.basis];if(!evidence.some(e=>e.kind===required))return deny('basis-without-evidence');
 if(v.basis==='greeting'&&!context.allowGreeting)return deny('greeting-not-due');
 const motive=evidence.find(e=>e.kind==='event');if(motive&&v.basis!=='event')return deny('event-basis-mismatch');if(motive&&(motive.expires<=now||motive.eventId!==context.eventBinding?.id||motive.revision!==context.eventBinding.revision))return deny('event-stale');
 const reply=evidence.find(e=>e.id===v.replyTo&&e.kind==='message');
 if(context.focus&&(v.basis!=='conversation'||reply?.id!==context.focus.memberId))return deny('focus-unbound-reply');
 if(motive?.eventKind==='concern'&&(!reply||!motive.sourceIds.includes(reply.id)))return deny('event-unbound-reply');
 if(v.replyTo&&!reply||v.basis==='conversation'&&!reply)return deny('unbound-reply');
 if(uses.some(u=>u.scope===context.scope&&now-u.at<24*HOUR&&u.evidence.some(id=>v.evidence.includes(id))))return deny('already-shared');
 const resting=restingTopic({...v,clean},context.topics);
 if(resting)return deny(resting);
 // A life event that ended or was merely planned must not justify a later claim
 // that it is happening now. After two minutes the entire draft is cancelled.
 const age=reply?now-reply.at:0,distance=reply?tail.filter(e=>e.seq>reply.seq).length:0;
 const quote=reply&&context.scope.startsWith('group:')&&(context.focus||age>5*60000||distance>=6||context.mode==='scheduled');
 return{send:true,clean,basis:v.basis,...(basisAlias?{basisAlias}:{}),...(motive?{eventId:motive.eventId}:{}),evidence:v.evidence,reason:clip(v.reason,120),replyTo:v.replyTo,quoteMessageId:quote?reply.messageId:'',anchorMessageId:reply?.messageId??'',fingerprint:digest({scope:context.scope,evidence:v.evidence.slice().sort(),text:clean})};
}

export function commitIntent(schedule,key,intent,slot,now=Date.now()){
 if(!intent?.send)return;schedule.data.intentUses??=[];schedule.data.intentUses.push({scope:key,at:now,basis:intent.basis,evidence:intent.evidence,fingerprint:intent.fingerprint});schedule.data.intentUses=schedule.data.intentUses.filter(u=>now-u.at<48*HOUR).slice(-100);if(slot)slot.intent={basis:intent.basis,evidence:intent.evidence,reason:intent.reason,replyTo:intent.replyTo,quoted:Boolean(intent.quoteMessageId),...(intent.eventId?{eventId:intent.eventId}:{})};schedule.save();schedule.eventMotives?.acknowledge(key,intent);
}

export function intentDeliveryGate(rt,now=Date.now()){
 const c=rt.cfg.controls??{},config=rt.bridge.opts.config;
 if(c.proactiveEnabled===false||config.proactiveEnabled===false||rt.bridge.opts.conn?.connected===false)return'disabled-or-offline';
 if(quiet(c.quietHours??config.proactiveQuietHours,now))return'quiet-hours';
 const life=rt.life.snapshot(now);if(life.activity==='睡觉'||rt.life.routine(dateKey(now,life.zone),life.zone).some(e=>e.busy&&e.start<=now&&now<e.end))return'busy-life';
 return null;
}
