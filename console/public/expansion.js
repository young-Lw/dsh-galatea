let expansionData=null,expansionBusy=false;
const targetDrafts=new Map();
let targetSaving=false;
function showSocialPane(id){
 for(const tab of document.querySelectorAll('.sea-nav button')){
  const pane=document.getElementById(tab.getAttribute('aria-controls'));
  pane.hidden=pane.id!==id;
  tab.setAttribute('aria-pressed',String(!pane.hidden));
 }
 dirty();
}
for(const tab of document.querySelectorAll?.('.sea-nav button')??[]){
 tab.addEventListener('click',()=>showSocialPane(tab.getAttribute('aria-controls')));
}
function targetName(scope){return (scope.startsWith('group:')?'群聊 ':'私聊 ')+scope.split(':')[1];}
function targetRate(p){
 return p.proactive?(p.unit==='week'?'每周':'每天')+'平均 '+p.mean+' 次机会':'已关闭主动开口';
}
function readTargetForm(){
 return {proactive:$('#target-proactive').checked,mean:$('#target-mean').value,unit:$('#target-unit input:checked').value,
  aliases:$('#target-aliases').value,lurkingMinutes:$('#target-lurking').value};
}
function previewTargetRate(){
 const p=readTargetForm();
 $('#sea-preview').textContent=$('#target-mean').validity.valid?targetRate(p)+(p.proactive?'，不保证每次都发言。':'。'):'请填写 0 到 6 之间的数，最多一位小数。';
}

const expansionDate=t=>t?new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'尚无记录';
const expansionStatus={
 'practice-rest':'这次先不聊练习','practice-shared':'已经分享过这次练习',
 'voice-no-progress':'语音还没有新进展，先不催','voice-feedback-asked':'已经问过听感，等你回应',
 'voice-heard':'你已经听过了，不再追问','topic-closed':'你说过这件事先翻篇','voice-already-delivered':'语音已经发出，不再重复承诺',
 pending:'等待合适时机',considering:'正在考虑',success:'确认发出',skipped:'未发出','model-skip':'她选择安静',
 'offline-expired':'离线或已过时点','interrupted-no-retry':'中断，不补发','opportunity-expired':'本次机会已过时',offline:'已离线',
 'unknown-delivery':'送达未确认，不重发','disabled-or-offline':'主动交流已关闭或离线','timed-disabled':'定时分享已关闭','target-disabled':'此会话的主动交流已关闭',
 'feedback-rest':'最近少人接话，先歇一歇','social-rest':'这会儿想安静','busy-life':'正在忙生活','quiet-or-muted':'静默时段','quiet-hours':'静默时段',
 'conversation-busy':'正在聊天','just-interacted':'刚互动过','conversation-moved':'对话已有新变化','focus-changed':'原话题已不适合继续','focus-already-used':'这条消息已经考虑过','focus-unbound-reply':'没能核对当前话题的原话',
 'global-cooldown':'主动冷却','hourly-cap':'小时上限','daily-cap':'今日上限','model-budget':'调用上限','opportunity-in-progress':'已有一次机会在处理',
 'schedule-unavailable':'记录暂不可用','opportunity-closed':'本次机会已关闭','no-grounded-opening':'没有合适起因',
 'event-no-longer-valid':'新进展已不适合分享','event-target-disabled':'此会话已停止接收新进展','event-just-interacted':'新进展已错过合适的开口时机','event-stale':'新进展已过时',
 'not-friend':'好友身份未核实','dispatch-failed':'未开始生成','reply-failed':'本次回复未完成','model-failed':'本次生成未完成','chat-recovered':'会话恢复，取消本次发言',
 'stale-draft':'草稿已过时','already-shared':'相关内容已经聊过','unbound-reply':'没能核对所接的消息','event-unbound-reply':'没能核对新进展的原话',
 'unknown-evidence':'依据已无法核对','basis-without-evidence':'没有核对到开口依据','event-basis-mismatch':'新进展与本次起因不符',
 'missing-or-invalid-intent':'这轮未形成可发送决定','invalid-intent-json':'这轮未形成可发送决定','invalid-intent-schema':'这轮未形成可发送决定',
 'greeting-not-due':'这会儿不适合主动问候','proactive-too-long':'这轮回复超出主动发言长度',
};
const proactiveOrigins={scheduled:'定时分享',event:'新进展',chatter:'群内接话'};
const focusLabels={topic:'接续中的话题',relationship:'当前场景的相处线索',curiosity:'相关的兴趣疑问',event:'有依据的新进展'};
const statusLabel=status=>Object.hasOwn(expansionStatus,status)?expansionStatus[status]:'本次结果未记明';
function showProactiveTarget(t){
 const p=t.policy,v=t.proactive,period=p.unit==='week'?'每周':'每天',n=value=>Number.isSafeInteger(value)&&value>=0?value:0;
 const expected=`设置为${period}平均 ${p.mean} 次机会${p.proactive?'':'（此会话已关闭）'}。`;
 let today='等待运行端记录今日机会（UTC+8）。';
 if(v?.measured){
  today=`今日（UTC+8）抽中 ${n(v.sampled)} 次 · 候选评估 ${n(v.candidates)} 次 · 认领 ${n(v.attempted)} 次。生成请求 ${n(v.modelRequests)} 次 · 模型选择开口 ${n(v.selected)} 次 · 确认发出 ${n(v.confirmed)} 次 · 送达未确认 ${n(v.unknown)} 次。`;
  if(v.partial)today+=' 今日含旧记录，评估、认领、请求和选择只统计接入后记录。';
 }else if(v?.sampled)today=`今日（UTC+8）旧定时记录有 ${n(v.sampled)} 次机会，确认发出 ${n(v.confirmed)} 次。尚无本版评估与生成记录。`;
 const stats=$('#sea-today');
 if(stats)stats.innerHTML=v?.measured?['抽中机会','决定开口','确认发出'].map((label,i)=>'<span>'+label+'<b>'+[n(v.sampled),n(v.selected),n(v.confirmed)][i]+'</b></span>').join(''):'';
 $('#target-statistics').textContent=expected+today+' 合适时才开口，跳过的机会不补发。';
 const focus=(v?.focus?.categories??[]).filter(key=>Object.hasOwn(focusLabels,key)).map(key=>focusLabels[key]);
 $('#target-focus').textContent=focus.length?'当前关注 · '+focus.join('、'):'暂无可接续的当前关注。';
 const slots=v?.slots??[];
 const checked=slots.filter(s=>s.status!=='pending').sort((a,b)=>(b.checkedAt??b.at)-(a.checkedAt??a.at)).slice(0,8);
 const waiting=slots.filter(s=>s.status==='pending').slice(0,4);
 const lines=[...checked,...waiting];
 $('#proactive-slots').innerHTML=lines.map(s=>{
  const origin=Object.hasOwn(proactiveOrigins,s.origin)?proactiveOrigins[s.origin]:s.checkedAt?'机会检查':'抽中时点';
  const detail=s.status==='pending'&&s.description?' · '+s.description:'';
  return `<div class="usage-line"><span>${expansionDate(s.checkedAt??s.at)} · ${esc(origin+detail)}</span><small>${esc(statusLabel(s.status))}</small></div>`;
 }).join('')||'<p class="muted">今天暂无可展示的机会记录。</p>';
}
function renderLifeProject(p){
 const phase=p.phase??'active',active=phase==='active',stopped=['paused','ended'].includes(phase),v=p.videoProgress,s=p.videoSourceState,isVideo=p.lastResult?.kind==='video-evidence'||!!v;
 const reasons={take_a_break:'想歇一歇',change_focus:'想换个方向',enough_for_now:'这一阶段先到这里',renewed_interest:'又想接着做了'},sources={'life-recap':'本次生活整理','life-details':'新日程明确安排','video-recap':'本次自主视频整理','video-details':'新日程明确续看'};
 const unavailable={'source-missing':'来源记录缺失','source-invalid':'来源记录暂时无法核对','source-retired':'旧来源已停止使用','source-revoked':'来源已撤回','source-stale':'来源依据已有变化','track-unavailable':'续看范围记录暂时无法核对'},known=s?.current===true&&['live','retained','unavailable'].includes(s.status),available=known&&['live','retained'].includes(s.status),canContinue=available&&s.canContinue===true&&!Object.hasOwn(unavailable,s.reason??'');
 const sourceText=!known?'来源状态待核实，暂不确认自动续接':Object.hasOwn(unavailable,s.reason??'')?unavailable[s.reason]+'；当前不自动续接':!available?'来源暂不可用；当前不自动续接':s.status==='retained'?'来源已保留，原任务缓存清理后仍可核对':'来源可核对，来自近期视频任务';
 const cp=s?.crossPart,crossKnown=available&&!Object.hasOwn(unavailable,s.reason??'')&&Number.isSafeInteger(cp?.part)&&cp.part>=2&&cp.part<=999&&Number.isSafeInteger(cp.cid)&&cp.cid>0&&v?.rangeCovered===true&&!v.next,canConsider=crossKnown&&active&&cp.canConsider===true&&cp.requiresResume!==true,canReconsider=crossKnown&&stopped&&cp.canConsider===false&&cp.requiresResume===true;
 let video='';
 if(v){
  const range=v.next?v.next.start+'–'+v.next.end+'秒内的未处理部分':'',next=v.next?(!active&&!stopped?'已保留 '+range+'；项目状态待确认，暂不安排':!known?'历史范围已保留；来源状态待核实，暂不确认续接':!canContinue?'历史范围已保留；当前不自动续接':active?'同分P仍可续看；下次可接 '+range:'如以后恢复，可从 '+range+'继续；当前暂不安排'):canConsider?'有第'+cp.part+'分P候选，未观看；是否选看由后续日程决定，不自动连播':canReconsider?'可重新考虑第'+cp.part+'分P，尚未恢复、尚未观看；须她明确想继续并安排新日程，不会自动复活':v.rangeCovered===true?'处理范围已覆盖本分P；不自动跳到下一分P，当前没有可安排的相邻分P候选，不推定作品已看完':'暂时没有可自动续接的范围；不推定作品已看完';
  video='<p>第 '+esc(v.identity?.part??'?')+' 分P · 历史已处理范围：'+esc((Array.isArray(v.ranges)?v.ranges:[]).map(r=>r.start+'–'+r.end+'秒').join('、'))+'</p><small>采样理解，不是逐秒观看或作品完成</small><p>'+esc(next)+'</p>';
 }
 if(isVideo)video+='<p class="muted">'+esc(sourceText)+'</p>';
 const goalLabel=active?(isVideo&&!canContinue?'保留的想法（暂不确认安排）':'下次想'):'保留的想法（暂不安排）',evidenceLabel=available?'实际视频片段证据（历史记录）':'历史视频片段记录（当前来源不可用或待核实）';
 return`<article class="continuity-row"><strong>${esc(p.title)}</strong><span class="badge">${esc({active:'仍想继续',paused:'暂时搁置',ended:'本阶段收尾'}[phase]??'状态待确认')}</span>${phase==='ended'?'<p class="muted">只表示这一阶段先到这里，不代表已看完或完成作品。</p>':''}${p.lifecycle?'<p>'+esc(reasons[p.lifecycle.reason]??'保留当前选择')+' · '+esc(expansionDate(p.lifecycle.at))+'</p><small>依据：'+esc(sources[p.lifecycle.source?.kind]??'已有记录，来源待确认')+'；项目选择不代表作品完成</small>':''}${video}<p>上回：${esc(p.lastResult?.text||'尚无本阶段确认的结果')}</p><p>${goalLabel}：${esc(p.nextGoal||'还没有小目标')}</p><small>${esc(p.lastResult?.kind==='video-evidence'?evidenceLabel+(p.lastResult.range?' · '+p.lastResult.range.start+'–'+p.lastResult.range.end+'秒':''):'虚构日常')} · ${esc(p.progress||'尚无确认进展')} · ${expansionDate(p.lastResult?.at)}</small></article>`;
}
function renderLifeRecaps(life) {
 const shortInfo = [];
 if (life.activeDays > 0) shortInfo.push(`近 ${life.activeDays} 个启动日`);
 if (life.shortCovered > 0) shortInfo.push(`覆盖 ${life.shortCovered} 条生活事件`);
 if (life.shortPending > 0) shortInfo.push(`正在整理 ${life.shortPending} 条`);
 if (life.shortUpdatedAt) shortInfo.push(expansionDate(life.shortUpdatedAt) + ' 更新');
 $('#life-recap-short-meta').textContent = shortInfo.join(' · ') || (life.short ? '已整理' : '暂无摘要');
 $('#life-recap-short').textContent = life.short || '尚无短期生活摘要。';

 $('#life-recap-long-meta').textContent = life.longUpdatedAt
  ? expansionDate(life.longUpdatedAt) + ' 更新'
  : life.long ? '已整理' : '暂无摘要';
 $('#life-recap-long').textContent = life.long || '确认发生的重要经历会逐步积累在这里。';

 $('#life-recap-projects-meta').textContent = life.projects.length ? `${life.projects.length} 个项目` : '暂无项目';
 $('#life-recap-projects').innerHTML = life.projects.map(renderLifeProject).join('')
  || '<p class="muted">日程积累后会逐渐形成小项目。</p>';
}
function detailStatusText(life){
 const d=life.detail;
 if(!d)return life.day?.detailStatus==='complete'?'今日细节已补全':life.day?'细节待补全，基础日程可用':'下次就绪生成日程';
 const after=d.retryAt?new Date(d.retryAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'';
 const text={complete:'今日细节已补全',missing:'下次就绪生成日程',disabled:'补全已关闭，保留原有记录',ended:'今天没有待补全的后续活动',
  running:'正在补全生活细节',offline:'等待 QQ 或使用当前角色的微信上线后检查',budget:'后台额度已达上限，最早 '+after+' 再检查',
  cooldown:'最早 '+after+' 重试',exhausted:'今日重试已用完，明天重新安排',pending:'等待聊天空闲后补全'};
 if(['complete','disabled','missing'].includes(d.state))return text[d.state];
 return [d.reason&&('上次未完成 · '+d.reason),text[d.state],d.attempts&&('今日已尝试 '+d.attempts+'/'+d.limit+' 次'),'保留基础日程'].filter(Boolean).join('。');
}
function renderExpansion(){
 const d=expansionData;if(!d)return;
 const routine=d.life.routine;
 $('#life-routine-summary').textContent=routine?'生活时区 '+routine.timeZone+' · 通常起床 '+routine.wake+' · 通常休息 '+routine.bed:'当前作息暂不可读取。';
 $('#life-routine-meals').innerHTML=(routine?.meals??[]).map(meal=>`<div class="usage-line"><span>${esc(meal.name)}${routine.food?' · '+esc(routine.food):''}</span><small>${esc(meal.time)} 前后 · 约 ${esc(meal.duration)} 分钟</small></div>`).join('');
 $('#expansion-ready').textContent=d.ready?'小世界在线':'等待社交通道就绪';
 $('#life-detail-status').textContent=detailStatusText(d.life);
 const warning=$('#life-recap-warning');
 if(warning)warning.textContent=(d.life.recap??[]).map(e=>(e.kind==='life-short'?'短期':'长期')+'摘要上次未完成 · '+e.reason).join('。');
 renderLifeRecaps(d.life);
 const current=$('#target-select').value;$('#target-select').innerHTML=d.targets.map(t=>`<option value="${esc(t.scope)}">${t.scope.startsWith('group:')?'群聊':'私聊'} ${esc(t.scope.split(':')[1])}${t.owner?' · 主人':''}</option>`).join('');if(d.targets.some(t=>t.scope===current))$('#target-select').value=current;
 showExpansionTarget();
 $('#relay-status').innerHTML=d.relays.length?d.relays.map(r=>`<div class="usage-line"><span>${esc(r.from)} → ${esc(r.target)}</span><small>${expansionDate(r.at)} · ${esc({success:'已确认送达',uncertain:'结果不确定，不重发',declined:'未代传',cancelled:'已取消','review-failed':'审核未完成',interrupted:'中断，需新委托',validating:'正在判断',sending:'发送中'}[r.status]??r.status)}</small></div>`).join(''):'<p class="muted">还没有转达委托。这里只显示路由与回执，不展示私聊原文。</p>';
}
function renderLurkingRetry(r){
 if(!r||r.status==='resolved')return'';
 if(r.status==='unavailable')return'<p class="muted">潜水整理的重试状态暂时无法读取，已暂停自动处理；原聊天记录仍保留。</p>';
 if(r.status!=='paused')return'<p class="muted">这批摘要的来源未核对完整，暂未保存；连续两次未通过会暂停，避免重复消耗后台额度。</p>';
 return`<p class="muted">这批摘要的来源连续两次未核对完整，已暂停自动整理。原聊天记录和已有记忆都保留，尚未跳过这批。</p><button type="button" data-lurking-retry ${r.retryPending?'disabled':''}>${r.retryPending?'已申请一次重试':'重试这批一次'}</button><small>只在下一个符合原预算和空闲条件的周期尝试一次；不会立即调用模型，失败不会自动续试。</small>`;
}
function showExpansionTarget(){
 const t=expansionData?.targets.find(t=>t.scope===$('#target-select').value);
 $('#target-save').disabled=targetSaving||!t;
 $('#sea-observe').hidden=!t?.scope.startsWith('group:');
 if(!t){
  $('#sea-today').innerHTML='';
  $('#target-statistics').textContent='有会话后即可查看交流记录。';
  $('#target-focus').textContent='';$('#proactive-slots').innerHTML='';
  $('#target-save-feedback').textContent='先在 QQ 里聊几句，再刷新这里。';
  return;
 }
 const draft=targetDrafts.get(t.scope),p=draft??t.policy;
 const group=t.scope.startsWith('group:');
 $('#sea-kind').textContent=group?'只改这个群':'只改这个私聊';
 $('#target-proactive').checked=p.proactive;
 $('#target-mean').value=p.mean;
 $('#target-unit input[value="'+(p.unit==='week'?'week':'day')+'"]').checked=true;
 $('#target-aliases').value=draft?p.aliases:p.aliases.join('，');
 $('#target-lurking').value=p.lurkingMinutes??'';
 $('#target-group-options').hidden=!group;
 $('#target-private-options').hidden=group;
 $('#target-aliases').disabled=group;
 $('#target-lurking').disabled=!group;
 previewTargetRate();
 showProactiveTarget(t);
 const g=t.lurking;$('#lurking-status').innerHTML=g?`<p>上次窗口 ${expansionDate(g.lastAt)} · ${g.lastRows} 条 · 下次 ${expansionDate(g.nextAt)}</p><small>日志覆盖至 #${g.coveredThrough} · ${esc(g.status==='processing'?'当前窗口尚未整理完':g.status==='waiting'?'等待下一窗口':g.status)}</small><p>${esc(g.lastSummary||'最近窗口尚无摘要。')}</p><div class="interest-cloud">${esc((g.topics??[]).map(i=>i.topic).join(' · '))}</div><details><summary>群内个人兴趣观察</summary>${Object.entries(g.people??{}).slice(0,100).map(([qq,topics])=>`<p><b>${esc(qq)}</b> · ${esc(topics.map(i=>i.topic+(i.stance==='negative'?'（已否定）':i.kind==='observed'?'（观察）':'（自述）')).join(' / '))}</p>`).join('')||'<p>还没有足够依据。</p>'}</details>`:'<p class="muted">群聊潜水按配置周期整理；私聊沿用原有受控记忆。</p>';
 if(g?.retry)$('#lurking-status').innerHTML+=renderLurkingRetry(g.retry);
}
$('#lurking-status').addEventListener('click',async e=>{const button=e.target.closest('[data-lurking-retry]');if(!button)return;const t=expansionData?.targets.find(row=>row.scope===$('#target-select').value);if(!t?.lurking?.retry||button.disabled)return;button.disabled=true;try{await json('lurking-retry',{scope:t.scope,revision:t.lurking.retry.revision});await loadExpansion();toast('已申请在原预算内重试这批一次。');}catch(error){toast(error.message);button.disabled=false;}});
async function loadExpansion(){if(expansionBusy)return;expansionBusy=true;try{expansionData=await json('expansion');renderExpansion();}catch(e){toast(e.message);}finally{expansionBusy=false;}}
$('#target-select').addEventListener('change',()=>{
 $('#target-save-feedback').textContent=targetDrafts.has($('#target-select').value)?'尚未保存':'';
 showExpansionTarget();
});
$('#target-form').addEventListener('input',e=>{
 const scope=$('#target-select').value;
 if(e.target.id==='target-select'||!scope)return;
 targetDrafts.set(scope,readTargetForm());
 previewTargetRate();
 $('#target-save-feedback').textContent='尚未保存';
});
$('#target-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const button=$('#target-save'),feedback=$('#target-save-feedback'),scope=$('#target-select').value;
 if(button.disabled||!scope)return;
 const draft=targetDrafts.get(scope),p=readTargetForm();
 const unchanged=()=>$('#target-select').value===scope&&targetDrafts.get(scope)===draft;
 targetSaving=button.disabled=true;
 feedback.textContent='正在保存…';
 try{
  const {target}=await json('social-targets',{scope,proactive:p.proactive,mean:Number(p.mean),unit:p.unit,
   aliases:scope.startsWith('private:')?aliasArray(p.aliases):[],
   ...(scope.startsWith('group:')&&p.lurkingMinutes?{lurkingMinutes:Number(p.lurkingMinutes)}:{})});
  if(target.scope!==scope)throw Error('会话未匹配，请刷新核对。');
  const row=expansionData.targets.find(t=>t.scope===scope);
  if(row)row.policy=target;
  if(unchanged())feedback.textContent=targetName(scope)+' 已保存 · '+targetRate(target).replace('每天平均 ','日均 ').replace('每周平均 ','周均 ');
  if(targetDrafts.get(scope)===draft)targetDrafts.delete(scope);
  await loadExpansion();
 }catch(e){if(unchanged())feedback.textContent='未保存。'+e.message;}
 finally{targetSaving=false;button.disabled=!$('#target-select').value;}
});
$('#refresh-expansion').addEventListener('click',async e=>{
 const button=e.currentTarget;
 button.disabled=true;
 try{await Promise.all([poll(),loadExpansion()]);}finally{button.disabled=false;}
});
$('#refresh-participation').addEventListener('click',loadExpansion);
document.addEventListener('social-view-changed',({detail:view})=>{if(view==='expansion'||view==='personality')loadExpansion();});
setInterval(()=>{if(($('#view-expansion').classList.contains('active')||$('#view-personality').classList.contains('active'))&&!$('#target-form').contains(document.activeElement))loadExpansion();},15000);
