import{MemoryCorrections}from'./memory-corrections.mjs';
import{eventMotivesView}from'./event-motives.mjs';
// Local administrator read model. Source previews are bounded; no writes or model calls.
import{feedbackSummary}from'./proactive-feedback.mjs';
import{learningDiagnosticsView}from'./learning-diagnostics.mjs';
import{readTopicSource}from'./topic-sources.mjs';
import{episodeSourcePreview}from'./experiences.mjs';
import fs from'node:fs';import path from'node:path';import{Continuity}from'./continuity.mjs';import{continuityConfig}from'./continuity-controls.mjs';import{knownScopes,SCOPE}from'./expansion-settings.mjs';
export const IMPLEMENTATION_STATUS=Object.freeze([
 [1,'跨会话能力说明','已接入','已修正旧能力提示，受控转达/共同群检索继续校验受众。','工具调用经合成连接验证；真实QQ送达未人工测试。','crossChatEnabled'],
 [2,'话题前因','基础实现','少量话题与原消息锚点进入有界窗口。','已有话题可续写、解决、结束或重开；复杂指代仍依赖模型，旧记录不回填。','topicMemoryEnabled'],
 [3,'事件带动主动','基础实现','已完成生活、成功自主视频和来源内朋友新结果可成为开口理由。','有期限/来源/受众/去重；复用已有机会，不保证有事必说。','eventProactiveEnabled'],
 [4,'忙群插话判断','已接入','新消息到来后最多重看一次，模型判断是否继续。','再次更新就取消；重看可能多一次主模型请求。','proactiveRecheckEnabled'],
 [5,'关心后续','基础实现','来源会话内的小事有关闭、到期、冷却和不追问边界。','需模型正确提炼；不会强制每天追问。','followupEnabled'],
 [6,'感受余韵','基础实现','共同快照、发送确认后来源去重结算与原机会意愿筛选已接入。','不是完整情绪模拟；旧兼容模式保留，语义影响依赖同次模型建议。','feelingMemoryEnabled'],
 [7,'相处习惯','已接入','本人明确偏好按字段到期/取消，多日弱观察有来源和明确要求优先。','不是完整信任/亲密模型，弱观察不推断边界，旧记录不补造来源。','habitLearningEnabled'],
 [8,'连续生活细节','基础实现','已有生活摘要可顺带保留小感受、后续想法。','不是完整故事规划或作品进度模拟；依赖有效模型建议。','lifeExperienceEnabled'],
 [9,'兴趣具体看法','基础实现','对话或实际视频证据可保留具体吸引点。','已参考近期/长期及有来源看法，保留探索；不是保证最佳匹配的推荐系统。','interestOpinionsEnabled'],
 [10,'对象与说话节奏','基础实现','已发文字的开头/尾问/两句结构统计与本人有效偏好供模型参考。','不是固定台词替换或长期自然度评分；声音与图片入口一致性仍待后续。','styleContinuityEnabled'],
 [11,'纯表情反应','已接入','可只发合格候选图，失败时回退文字。','原图库范围/审核/冷却仍生效；收藏偏好较简单。','memeOnlyEnabled'],
 [12,'语境语音','已接入','模型建议既有声线及有界语速、停顿。','沿用原参考音频；部分直接工具路径使用基础回退，未新做听感验收。','voiceEmotionEnabled'],
 [13,'画像纠正','基础实现','本人逐字更正可使匹配的旧画像失效并保留来源。','不是任意事实修订系统，不能纠正其他人或无依据推测。','memoryCorrectionEnabled'],
 [14,'主动回应反馈','基础实现','连续无人接话会降低机会，收到明确回应恢复。','定时和插话共用反馈；引用或模型判断绑定具体帖，无人聊天/不确定不计冷场。','feedbackAdaptiveEnabled']
].map(([id,name,stage,behavior,limit,setting])=>({id,name,stage,behavior,limit,setting})));
export function continuityReadView(root,{controls={},runtimeControls,appliedAt,scope,qq,details=false,now=Date.now(),episodeBoundary}={}){
 const saved=continuityConfig(controls),c=continuityConfig(runtimeControls??controls),state=new Continuity(root,{now:()=>now,controls:c}),all=knownScopes(root).filter(k=>SCOPE.test(k)),scopes=[...new Set([...all,...Object.keys(state.data.scopes).filter(k=>SCOPE.test(k))])].sort();
 if(scope&&!SCOPE.test(scope))throw Error('会话格式不正确');if(qq&&!/^[1-9]\d{4,14}$/.test(qq))throw Error('QQ格式不正确');
 const selected=scopes.includes(scope)?scope:scopes[0]??null,s=selected?state.data.scopes[selected]:null,groups=Object.values(state.data.scopes),active=groups.flatMap(s=>s.concerns??[]).filter(x=>x.status==='open'&&x.expires>now);
 const persons=[...new Set([...Object.keys(state.data.habits),...(s?.concerns??[]).map(x=>x.qq)])].filter(x=>/^[1-9]\d{4,14}$/.test(x)).sort();const person=qq??(selected?.startsWith('private:')?selected.slice(8):persons[0]);
 const f=selected?state.data.feedback[selected]:null,feedback=feedbackSummary(f?.posts??[],c,now);if(!c.continuityEnabled||!c.feedbackAdaptiveEnabled)feedback.factor=1;
 const correctionState=new MemoryCorrections(root);const dataFile=path.join(root,'social-continuity.json');const result={available:fs.existsSync(dataFile),updatedAt:fs.existsSync(dataFile)?fs.statSync(dataFile).mtime.toISOString():null,appliedAt,applied:Boolean(runtimeControls)&&JSON.stringify(saved)===JSON.stringify(c),enabled:c.continuityEnabled,controls:c,implementation:IMPLEMENTATION_STATUS.map(r=>({...r,enabled:r.setting in c?c.continuityEnabled&&c[r.setting]!==false:controls[r.setting]!==false})),scopes,selected,persons,person,corrections:correctionState.view(),counts:{corrections:correctionState.data.rows.length,topics:groups.reduce((n,s)=>n+(s.topics??[]).length,0),openConcerns:active.length,habits:Object.keys(state.data.habits).filter(q=>Object.keys(state.habitView(q).values).length).length,feelings:groups.reduce((n,s)=>n+(s.feelings??[]).filter(f=>now-f.at<24*3600000).length,0),experiences:state.data.experiences.length,opinions:groups.reduce((n,s)=>n+(s.opinions??[]).length,0)},feedback,cost:{normalExtraCalls:0,proactiveRechecks:c.continuityEnabled&&c.proactiveRecheckEnabled?1:0,backendShared:true},detailsHidden:!details};
 if(details&&selected){const view=state.view(selected,person),agreementRows=state.agreementOverview(selected,{qq:person,boundary:episodeBoundary?.(selected)}).reverse().map(({id,qq,text,status,expires,agreementKind})=>({id,qq,text,status,expires,agreementKind})),legacyConcerns=(s?.concerns??[]).filter(x=>!x.agreement&&(!person||x.qq===person)).slice(-12).map(({id,qq,text,status,expires,lastAsked})=>({id,qq,text,status,expires,lastAsked}));result.details={...view,corrections:correctionState.view({scope:selected,qq:person,details:true}).items,topicThreads:state.topicSourceView(selected),recentExpression:undefined,storedConcerns:[...legacyConcerns,...agreementRows].slice(-12),storedHabits:person?state.habitView(person).values:null,habitDetails:person?state.habitView(person).status:[],habitCandidates:person?state.habitView(person).pending:[],rhythm:state.rhythmView(selected,person),deliverySummary:state.deliveryView(selected)};}
 result.eventMotives=eventMotivesView(root,{scope:selected,details,controls:c,now});
 if(result.details&&(!scope||selected===scope)){
  const boundary=episodeBoundary?.(selected);
  result.details.sharedExperiences=state.sharedExperienceOverview(selected,{boundary,qq}).map(row=>row.state==='available'
   ? {status:'active',id:row.id,at:row.at,title:row.title,result:row.result,question:row.question,sourceCount:row.sourceCount}
   : {status:'unavailable',id:row.id,at:row.at,sourceCount:row.sourceCount});
 }
 result.diagnostics=learningDiagnosticsView(root,{enabled:controls.learningDiagnosticsEnabled!==false,now});return result;
}

export function continuitySourcePreview(root,{scope,id,kind,qq,controls={},boundary,botQQ,now=Date.now()}){
 if(!SCOPE.test(scope) || !['topic','experience'].includes(kind) ||
    !(kind==='topic'?/^[a-f0-9]{24}$/:/^e[a-f0-9]{24}$/).test(id) ||
    qq!==undefined && !/^[1-9]\d{4,14}$/.test(qq))return null;
 const state=new Continuity(root,{controls,now:()=>now});
 const selected=state.data.scopes[scope];
 if(!selected)return null;
 let title,sources;
 if(kind==='experience'){
  if(!state.episodesEnabled())return null;
  const preview=episodeSourcePreview(selected.sharedExperiences,id,state.episodeOptions(scope,{boundary,qq}));
  if(!preview)return null;
  ({title,sources}=preview);
 }else{
  const topic=selected.topics?.slice(0,9).find(item=>item.id===id);
  if(!topic || state.corrections.unavailable ||
     !state.corrections.rowAllowed(scope,{...topic,text:[topic.topic,topic.question,topic.result].join(' ')},topic.participants))return null;
  title=topic.topic;
  sources=[];
  for(const anchor of topic.anchors.slice(0,4)){
   const receipt=selected.sourceRefs?.[anchor];
   if(receipt?.id!==anchor || boundary && (!Number.isSafeInteger(boundary.seq) || receipt.seq<=boundary.seq))continue;
   const row=readTopicSource(root,scope,receipt,{includeSourceVisibility:true,botQQ});
   if(!row || row.confidential || row.voice || scope.startsWith('group:') && row.private ||
      scope.startsWith('private:') && row.qq!==(row.direction==='out'?botQQ:scope.slice(8)) ||
      state.corrections.history(scope,row))continue;
   sources.push(row);
  }
 }
 const excerpts=sources.map(row=>({at:row.at,qq:row.qq,direction:row.direction,
  text:row.directText??row.text,truncated:row.directTruncated})).filter(row=>row.text.trim());
 return excerpts.length?{scope,title,excerpts}:null;
}
