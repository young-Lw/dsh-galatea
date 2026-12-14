let continuityData=null,continuityRequest=null,continuityLast=0,continuityShowDetails=false;
const memoryDialog=$('#memory-source');
let memoryPreview;
function filterMemory(){
 const kind=$('#memory-kind').value,query=$('#memory-query').value.trim().normalize('NFKC').toLowerCase();
 let count=0;
 for(const row of document.querySelectorAll?.('#continuity-detail [data-memory-kind]')??[]){
  const label=row.querySelector('p').textContent.normalize('NFKC').toLowerCase();
  row.hidden=(kind!=='all'&&kind!==row.dataset.memoryKind)||!label.includes(query);
  if(!row.hidden)count++;
 }
 for(const section of document.querySelectorAll?.('#continuity-detail [data-memory-section]')??[]){
  section.hidden=(kind!=='all'&&kind!==section.dataset.memorySection)||!section.querySelector('[data-memory-kind]:not([hidden])');
 }
 const filtered=kind!=='all'||!!query;
 $('#memory-count').textContent=count?count+' 条记忆':filtered?'没有符合筛选的记忆':'暂无话题或共同经历';
 $('#memory-reset').hidden=!filtered;
}
function clearMemoryFilters(){
 $('#memory-query').value='';
 $('#memory-kind').value='all';
}
$('#memory-reset').addEventListener('click',()=>{
 clearMemoryFilters();filterMemory();$('#memory-query').focus({preventScroll:true});
});
$('#memory-kind').addEventListener('change',filterMemory);
$('#memory-query').addEventListener('input',filterMemory);
$('#memory-return').addEventListener('click',()=>memoryDialog.close());
memoryDialog.addEventListener('close',()=>{
 const prior=memoryPreview;memoryPreview=null;
 $('#memory-source-content').replaceChildren();
 prior?.controller.abort();
 if(!prior||location.hash!=='#continuity')return;
 (prior.button.isConnected?prior.button:$('#memory-query')).focus({preventScroll:true});
 window.scrollTo({top:prior.scroll,behavior:'instant'});
});
$('#continuity-detail').addEventListener('click',async event=>{
 const button=event.target.closest('[data-memory-source]');
 if(!button||memoryDialog.open)return;
 const {selected:scope,person}=continuityData??{};
 if(!scope||scope!==$('#continuity-scope').value)return;
 const request={button,scroll:window.scrollY,controller:new AbortController()};
 memoryPreview=request;
 const content=$('#memory-source-content');
 content.textContent='正在核对来源…';
 memoryDialog.showModal();memoryDialog.scrollTop=0;
 try{
  const {title,excerpts}=await json('continuity/source',
   {scope,id:button.dataset.memorySource,kind:button.dataset.kind,...(person&&$('#continuity-qq').value.trim()?{qq:person}:{})},request.controller.signal);
  if(memoryPreview!==request||!memoryDialog.open)return;
  content.innerHTML='<h3>'+esc(title)+'</h3><p class="continuity-muted">'+esc($('#continuity-scope').selectedOptions[0].textContent)+' · 消息节选</p>'+excerpts.map(row=>
   '<article class="memory-quote"><p>'+esc(row.direction==='out'?'角色':'QQ '+row.qq)+' · '+
   esc(new Date(row.at).toLocaleString('zh-CN'))+'</p><blockquote>'+esc(row.text)+(row.truncated?'…':'')+'</blockquote></article>').join('');
 }catch(error){
  if(memoryPreview===request&&memoryDialog.open)content.textContent=error.message;
 }
});
const continuityGroups = [
  {owner: 'continuity', title: '话题、记忆与更正', items: [
    ['topicMemoryEnabled', '记住正在聊什么', '保留少量相关前因，方便接着聊'],
    ['topicEvolutionEnabled', '跟上话题进展，记住是否已解决', '同一件事继续聊，结束后不反复当成待办'],
    ['topicSourceRecallEnabled', '找回已保存的旧话前因', '消息刷远后，找回已经记下位置的少量原话'],
    ['followupEnabled', '记住待跟进的小事', '已解决、不想聊或到期时结束'],
    ['memoryCorrectionEnabled', '接受本人的记忆更正', '本人有据更正同步到画像、摘要与回忆']
  ], fields: [
    ['topicRetentionDays', '话题前因保留天数', 1, 14, 1],
    ['contextFocusLimit', '每次最多带回几条原话', 0, 4, 1],
    ['followupMaxDays', '事项最长保留天数', 1, 14, 1],
    ['followupCooldownHours', '主动关心间隔（小时）', 1, 72, 1]
  ]},
  {owner: 'relationships', title: '相处习惯与偏好', items: [
    ['habitLearningEnabled', '学习本人相处偏好', '本人明确要求优先，临时偏好会到期。相处印象留在来源会话'],
    ['observedHabitsEnabled', '从多日相处慢慢了解偏好', '相处习惯与印象都需多次本人依据，沉默不算']
  ], fields: [
    ['habitDefaultDays', '未说明期限的偏好默认保留几天', 1, 30, 1]
  ]},
  {owner: 'expansion', title: '心情与感受', items: [
    ['emotionSettlementEnabled', '按交流内容更新心情', '同次模型理解，回复确认发送后再结算一次'],
    ['feelingMemoryEnabled', '保留带原因的感受', '影响表达，和原心情数值并存']
  ], fields: [
    ['feelingHalfLifeHours', '感受减弱一半需要几小时', 0.5, 12, 0.5]
  ]},
  {owner: 'expansion', title: '生活项目的延续', items: [
    ['lifeProjectContinuityEnabled', '让日常接着上次的小事继续', '保存上次结果和下次目标，也保留新尝试'],
    ['lifeProjectLifecycleEnabled', '让小项目能歇一歇，也能收尾', '日常与自主视频都要有本次依据；恢复须明确安排，收尾不等于看完作品'],
    ['lifeExperienceEnabled', '保留生活小感受与后续想法', '复用已有生活摘要，不编实际观看经历']
  ], fields: [
    ['lifeContinuationRatio', '续接旧项目的倾向', 0, 0.75, 0.05]
  ]},
  {owner: 'interests', title: '兴趣学习', items: [
    ['interestOpinionsEnabled', '积累具体看法与好奇问题', '复用对话或实际视频理解，在下方兴趣区查看进展']
  ], fields: []},
  {owner: 'identity', title: '说话节奏', items: [
    ['styleContinuityEnabled', '参考近期说话节奏', '结合相处习惯，减少固定开头和追问']
  ], fields: [
    ['styleWindowHours', '参考近多少小时的说话节奏', 1, 72, 1]
  ]},
  {owner: 'personality', title: '主动分享的来由', items: [
    ['eventProactiveEnabled', '让新进展成为开口理由', '有真实来由才分享，继续共用原有主动机会'],
    ['eventLifeEnabled', '分享已完成日常的小进展', '虚构日常要已完成，计划与离线不算'],
    ['eventVideoEnabled', '分享自主看视频的新发现', '只用实际读过的内容，用户点播仍走原回复'],
    ['eventConcernEnabled', '接住朋友小事的新结果', '只在来源群或私聊内接续，不搬运私聊']
  ], fields: [
    ['eventMaxAgeHours', '新进展最多保留几小时', 1, 24, 1]
  ]},
  {owner: 'personality', title: '主动开口的时机', items: [
    ['emotionProactiveEnabled', '想安静时少主动一些', '只减少已有机会，不增加次数，也不扣好感'],
    ['proactiveRecheckEnabled', '忙群最多再看一次新消息', '可能多一次主模型生成，仍受原上限控制'],
    ['feedbackAdaptiveEnabled', '少人接话时暂时少说一些', '收到明确回应恢复，不改好感']
  ], fields: [
    ['emotionOpportunityFloor', '低意愿时至少保留多少比例的机会', 0.3, 1, 0.1],
    ['feedbackWindowMinutes', '接话观察时间（分钟）', 5, 120, 1],
    ['feedbackSilenceThreshold', '至少连续几次无人回应才调整', 2, 6, 1],
    ['feedbackReduction', '降频后保留多少比例的机会', 0.1, 1, 0.1]
  ]},
  {owner: 'voice', title: '按语境说话', items: [
    ['voiceEmotionEnabled', '按对话选择语气档', '选择「跟随所选语气」参考音时，按对话使用已登记的语气档。'],
    ['voiceProsodyEnabled', '按对话微调语速与停顿', '在聊天语速上小幅调整，并微调句间停顿。']
  ], fields: []},
  {owner: 'memes', title: '表情回应', items: [
    ['memeOnlyEnabled', '允许只用一张表情回应', '确认只发图；提交前失败可回文字']
  ], fields: []}
];
function mountContinuity() {
 for (const group of continuityGroups) {
  const target = group.owner === 'continuity' ? '#continuity-settings' : '#continuity-' + group.owner + '-settings';
  const el = $(target);
  if (!el) continue;
  const switches = group.items.map(([key,title,help]) =>
   `<label class="switch-row"><span><strong>${esc(title)}</strong><small>${esc(help)}</small></span><input type="checkbox" data-setting="${key}"><span class="switch"></span></label>`).join('');
  const fields = group.fields.map(([key,title,min,max,step]) =>
   `<label class="field">${esc(title)}<input type="number" min="${min}" max="${max}" step="${step}" data-setting="${key}"></label>`).join('');
  const advanced = fields ? '<details><summary>调整细节</summary><div class="continuity-field-pair">'+fields+'</div></details>' : '';
  el.innerHTML += '<article class="panel"><h2>'+esc(group.title)+'</h2>'+switches+advanced+'</article>';
 }
 renderSettings();
}
function continuityAvailabilityText(d){
 if(d.availability==='offline')return'DSH 未就绪 · 设置已保存，等待运行端确认';
 if(d.availability==='unknown'||!d.availability)return'当前运行状态尚未确认';
 if(d.availability==='awaiting-settings')return'DSH 可连接 · 当前设置等待确认';
 if(d.availability==='qq-offline')return'DSH 已确认设置 · QQ 接口未就绪';
 return d.enabled?'运行增强已开启 · QQ 接口可连接':'增强已暂停，历史保留';
}
function renderContinuity(){const d=continuityData;if(!d)return;renderLearningDiagnostics(d.diagnostics);renderEventMotives(d.eventMotives);$('#continuity-master-state').textContent=continuityAvailabilityText(d);$('#continuity-saved').textContent=(d.applied?'DSH 已确认 '+Object.keys(d.controls).length+' 项设置':'已保存 '+Object.keys(d.controls).length+' 项设置；等待 DSH 在线确认')+' · 上次确认 '+(d.appliedAt?new Date(d.appliedAt).toLocaleString('zh-CN'):'暂无')+' · 记录更新 '+(d.updatedAt?new Date(d.updatedAt).toLocaleString('zh-CN'):'暂无');
 $('#continuity-stats').innerHTML=[['topics','话题记录（含已结束）'],['openConcerns','未关闭事项'],['habits','有相处偏好的QQ'],['experiences','生活细节片段'],['corrections','已保存的记忆更正']].map(([k,l])=>`<div class="continuity-stat"><strong>${d.counts[k]}</strong><small>${l}</small></div>`).join('');
 if(d.corrections?.readable===false)$('#continuity-saved').textContent+=' · 记忆更正记录暂时无法读取，旧背景已暂停使用';else if(d.corrections?.full)$('#continuity-saved').textContent+=' · 更正记录已满，新的更正暂未保存';
 const select=$('#continuity-scope');select.innerHTML=d.scopes.map(s=>`<option value="${esc(s)}">${s.startsWith('group:')?'群聊':'私聊'} ${esc(s.split(':')[1])}</option>`).join('');select.value=d.selected??'';
 $('#continuity-feedback').textContent=`最近可判断 ${d.feedback.judged} 次主动，其中 ${d.feedback.answered} 次被接住；安静时段 ${d.feedback.quiet??0} 次，关联不明确 ${d.feedback.uncertain??0} 次，等待观察 ${d.feedback.pending??0} 次。当前保留 ${Math.round(d.feedback.factor*100)}% 的主动机会（定时分享和插话共用）。安静或不确定不算冷场，也不扣好感。`;
 renderContinuityDetail(d.details);
}
function renderContinuityDetail(details){
 const supplementary=$('#continuity-additional-details');
 if(supplementary){
  supplementary.hidden=!details||!continuityShowDetails;
  if(supplementary.hidden)supplementary.open=false;
 }
 const open=Boolean(details&&continuityShowDetails);
 $('#memory-filters').hidden=!open;
 const focused=document.activeElement;
 const anchor=focused?.dataset?.memorySource;
 const notes=$('#memory-notes')?.open;
 $('#continuity-detail').innerHTML=open?renderContinuityDetails(details):'<p class="continuity-muted">'+
  (continuityShowDetails?'正在读取所选会话…':'展开后可搜索摘要与共同经历。点「查看出处」才读取对应的消息节选。')+'</p>';
 if(open){
  filterMemory();
  if(notes)$('#memory-notes').open=true;
  if(anchor){
   const next=[...document.querySelectorAll('[data-memory-source]')].find(b=>b.dataset.memorySource===anchor&&!b.closest('[hidden]'));
   (next??$('#memory-query')).focus({preventScroll:true});
  }
  if(focused?.id==='memory-notes-toggle')$('#memory-notes-toggle').focus({preventScroll:true});
 }
 $('#continuity-reveal').setAttribute?.('aria-expanded',String(continuityShowDetails));
 $('#continuity-reveal').textContent=continuityShowDetails?'收起会话摘要':'展开所选会话摘要';
 const scope=details&&continuityShowDetails?continuityData?.selected:null;
 if(location.hash==='#interests')syncCuriosityScope(continuityData?.scopes??[]);
 syncGroupCultureScope(scope);
}
function renderLearningDiagnostics(d){
 if(!d)return;const count=k=>d.totals[k]??0,time=v=>v?new Date(v).toLocaleString('zh-CN'):'尚无';
 $('#learning-status').textContent=(d.applied?(d.enabled?'诊断记录已开启':'诊断记录已暂停'):'诊断设置已保存，待运行端确认')+(d.writeOK===false?' · 磁盘写入失败，统计可能不完整':'')+' · 近24小时（按分钟统计） · 最近写入 '+time(d.lastSavedAt)+' · 最近带入 '+time(d.lastContextAt);
 $('#learning-stats').innerHTML=[['进入判定',count('eligible')],['部分更新已保存',count('partial_saved')],['成功写入字段',count('saved')],['带入上下文字段',count('context_attached')]].map(([name,n])=>'<div class="continuity-stat"><strong>'+n+'</strong><small>'+name+'</small></div>').join('');
 $('#learning-meaning').textContent=d.meaning+(d.available?'':' 目前还没有新诊断记录。')+' 等待发送或保存确认 '+d.pending+' 项；字段数不等于聊天次数。';
 const rows=Object.entries(d.byField).filter(([field])=>field!=='all');
 $('#learning-fields').innerHTML='<table class="continuity-table"><thead><tr><th>状态类型</th><th>提出 / 保存</th><th>未建议 / 待确认</th><th>带入 / 未选入 / 预算舍弃</th><th>未保存或拦截</th></tr></thead><tbody>'+rows.map(([field,c])=>'<tr><td>'+esc(d.fields[field])+'</td><td>'+(c.proposed??0)+' / '+(c.saved??0)+'</td><td>'+(c.no_proposal??0)+' / '+(d.pendingByField?.[field]??0)+'</td><td>'+(c.context_attached??0)+' / '+(d.labels.context_not_selected?(c.context_not_selected??0):'?')+' / '+(c.context_trimmed??0)+'</td><td>'+['ignored_disabled','rejected_format','rejected_source','rejected_privacy','unchanged','not_saved','save_failed','request_failed','rejected_stale','rejected_limit','derived_failed','staged_saved','normalized_alias','partial_saved','interrupted'].filter(k=>c[k]).map(k=>esc(d.labels[k])+' '+c[k]).join('；')+'</td></tr>').join('')+'</tbody></table>';
 $('#learning-recent').innerHTML='<h3>最近的诊断记录</h3>'+(d.recent.length?d.recent.map(e=>'<div class="continuity-row">'+esc(time(e.at))+' · '+esc({chat:'聊天',lurking:'潜水',life:'生活',context:'上下文',extraction:'后台整理',video:'视频'}[e.origin])+' · '+esc(e.fieldLabel)+' · '+esc(e.label)+(e.reasonLabel?' · '+esc(e.reasonLabel):'')+'</div>').join(''):'<p class="continuity-muted">暂无新记录，不会补录旧聊天。</p>');
}
function habitDetailLines(v,names){
 const field={humor:'玩笑分寸',response:'交流方式',boundary:'相处边界'},basis={explicit:'本人明确表达',observed:'多日相处观察',legacy:'早期记录，未补造来源'};
 const details=(v.habitDetails??[]).map(h=>field[h.field]+'：'+(names[h.value]??'已取消')+' · '+(basis[h.basis]??'未确认')+' · '+(h.status==='cleared'?'本人已取消':h.status==='expired'?'已到期，不再沿用':h.status==='paused'?'观察功能已暂停':h.expires?'有效至 '+new Date(h.expires).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'长期偏好'));
 const pending=(v.habitCandidates??[]).map(h=>'还在了解：'+(names[h.value]??h.value)+' · 已有 '+h.days+' 个不同日的线索，暂不当成固定习惯');
 const r=v.rhythm;return[...details,...pending,...(r?.samples?[('当前会话近窗有 '+r.samples+' 次已发短回复；其中对这位朋友 '+r.personalSamples+' 次。连续尾问 '+r.questionStreak+' 次，相近开头 '+r.repeatedOpeningCount+' 次。只是表达参考，不评价朋友或扣好感。')]:[])];
}
function learningResultLines(r){if(!r)return['暂无可核对的近期回执；旧的成功次数不能证明这次已保存。'];const labels=continuityData?.diagnostics?.labels??{},fields=continuityData?.diagnostics?.fields??{};return['整理时间 '+new Date(r.at).toLocaleString('zh-CN')+(r.sourceAt?' · 资料截至 '+new Date(r.sourceAt).toLocaleString('zh-CN'):'')+' · '+(r.partial?'部分内容已保存，逐项看下面结果':'仅确认下列字段，不代表其他更新已完成'),...Object.entries(r.fields).map(([field,counts])=>(fields[field]??field)+'：'+Object.entries(counts).map(([stage,n])=>(labels[stage]??stage)+' '+n+' 项').join('；'))];}
function lifeLearningResultLines(r){return[...learningResultLines(r),'摘要与项目选择分别确认：摘要保存不代表项目状态已改变，请结合“生活项目选择”回执和项目卡查看。'];}
function sharedExperienceDetailLines(rows) {
 const lines = [];
 for (const row of rows) {
  if (row?.status === 'unavailable') {
   lines.push('来源暂不可用，经历已暂停引用。');
   continue;
  }
  if (row?.status !== 'active' || typeof row.title !== 'string' || !row.title.trim() || !Number.isSafeInteger(row.sourceCount) || row.sourceCount < 1) continue;
  const details = [row.title, `可核对来源 ${row.sourceCount} 条`];
  const at = new Date(Number.isFinite(row.at) ? row.at : NaN);
  if (Number.isFinite(at.getTime())) details.push(at.toLocaleString('zh-CN'));
  if (typeof row.result === 'string' && row.result.trim()) details.push('结果：' + row.result);
  if (typeof row.question === 'string' && row.question.trim()) details.push('未解决：' + row.question);
  lines.push(details.join(' · '));
 }
 return lines;
}
function memorySection(title, kind, records) {
 const rows=records.map(({label,id,heading,state,meta})=>`<div class="continuity-row memory-card" data-memory-kind="${kind}">
  <p>${heading?`<strong>${esc(heading)}</strong><span>${esc(state)}</span><br>`:''}${esc(label)}${meta?'<small>'+esc(meta)+'</small>':''}</p>${id?`<button type="button" class="button ghost small" aria-haspopup="dialog"
   data-kind="${kind}" data-memory-source="${esc(id)}">查看出处</button>`:''}
 </div>`).join('');
 return `<div data-memory-section="${kind}"><h3>${title}</h3>${rows||'<p>暂无记录。</p>'}</div>`;
}
function renderContinuityDetails(v){
 const section=(title,rows)=>`<div><h3>${esc(title)}</h3>${rows.length?rows.map(x=>`<div class="continuity-row">${esc(x)}</div>`).join(''):'<p>暂无记录，或此项已关闭。</p>'}</div>`;
 const names={quiet:'少调侃',light:'偶尔玩笑',playful:'熟人玩笑',direct:'偏好直答',company:'偏好陪聊',normal:'普通边界',no_followup:'不主动追问',no_teasing:'不拿本人开玩笑'};
 const topics=(v.topicThreads??v.topics??[]).map(x=>({
  heading:x.topic,state:({active:'继续聊',resolved:'已解决',dropped:'已结束'}[x.status??'active'])??'话题',
  label:[
   x.question&&'没聊完：'+x.question,x.result&&'结果：'+x.result].filter(Boolean).join(' · '),
  meta:[
   x.participants?.length&&'参与QQ '+x.participants.join('、'),
   x.sourceCount!==undefined&&'可核对 '+x.sourceCount+'/'+x.anchorCount+' 条原消息'].filter(Boolean).join(' · '),
  id:x.sourceCount>0&&/^[a-f0-9]{24}$/.test(x.id)?x.id:null
 }));
 const episodes=v.sharedExperiences?.flatMap(row=>sharedExperienceDetailLines([row]).map(label=>({
  label,id:row?.status==='active'&&/^e[a-f0-9]{24}$/.test(row.id)?row.id:null
 })));
 return '<div class="memory-results">'+memorySection('话题与未完问题','topic',topics)+
  (episodes?memorySection('共同经历','experience',episodes):'')+'</div><details id="memory-notes"><summary id="memory-notes-toggle">会话补充与整理记录<span class="curiosity-disclosure-label" aria-hidden="true"></span></summary><div class="continuity-state-grid">'
  +section('讨论中的观点',discussionDetailLines(v.topicThreads??v.topics??[]))+section('待跟进事项',concernDetailLines(v.storedConcerns??[]))+section('感受余韵',(v.feelings??[]).map(x=>x.state+' · '+x.reason+' · 当前强度 '+x.strength))+section('所查QQ的相处偏好',habitDetailLines(v,names))+section('已更正的记忆',(v.corrections??[]).map(r=>'QQ '+r.qq+' · '+(r.withdrawn?'旧说法已撤回，新内容不在本会话共享':'当前以「'+r.current+'」为准')))+section('最近实际用过的表达',v.deliverySummary?.turns?[('近窗 '+v.deliverySummary.turns+' 个已确认回合：文字 '+v.deliverySummary.text+'、语音 '+v.deliverySummary.voice+'、表情 '+v.deliverySummary.meme+'；部分送达 '+v.deliverySummary.partial+' 个。同一回合可能有多种渠道，未确认的不计。')]:[])+section('本会话最近一次整理结果',learningResultLines(v.learningResults))+section('自己的生活整理结果',lifeLearningResultLines(v.lifeLearningResults))+section('近期生活细节',(v.experiences??[]).map(x=>x.activity+' · '+x.detail+(x.next?' · '+x.next:'')))+section('具体兴趣看法',(v.opinions??[]).map(x=>x.topic+' · '+x.view))+'</div></details>';}
async function loadContinuity({replace=false}={}) {
 if (memoryDialog.open || continuityRequest && !replace) return;
 const request = {};
 continuityRequest = request;
 try {
  const params = new URLSearchParams();
  const memoryPage=location.hash==='#continuity';
  const scope = memoryPage ? $('#continuity-scope').value : '';
  const qq = memoryPage ? $('#continuity-qq').value.trim() : '';
  if (scope) params.set('scope',scope);
  if (qq) {
   if (!/^[1-9]\d{4,14}$/.test(qq)) throw Error('请输入完整QQ号');
   params.set('qq',qq);
  }
  if (memoryPage && continuityShowDetails) params.set('details','1');
  const data = await json('continuity?'+params);
  if (continuityRequest !== request || memoryDialog.open) return;
  continuityData = data;
  continuityLast = Date.now();
  renderContinuity();
 } catch (e) {
  if (continuityRequest !== request) return;
  $('#continuity-master-state').textContent = '刷新未完成 · 以下保留上次读取结果';
  toast(e.message);
 } finally {
  if (continuityRequest === request) continuityRequest = null;
 }
}
mountContinuity();
$('#refresh-continuity').addEventListener('click',loadContinuity);
$('#continuity-scope').addEventListener('change',()=>{
 clearMemoryFilters();
 $('#continuity-qq').value='';
 continuityShowDetails = false;
 if(continuityData)continuityData.details=undefined;
 renderContinuityDetail();
 loadContinuity({replace:true});
});
$('#continuity-lookup').addEventListener('click',loadContinuity);
$('#continuity-reveal').addEventListener('click',()=>{
 continuityShowDetails = !continuityShowDetails;
 if(!continuityShowDetails&&continuityData)continuityData.details=undefined;
 renderContinuityDetail();
 loadContinuity({replace:true});
});
document.addEventListener('click',e=>{
 const panel=$('#curiosity-panel');
 if(e.target.closest('[data-curiosity-link]')&&panel){
  const preview=$('#self-curiosity-preview');
  if(preview?.open){preview.open=false;clearCuriosityPreview();}
  if(!panel.open){panel.open=true;void loadCuriosity();}
  panel.scrollIntoView({block:'start'});
  $('#curiosity-scope').focus({preventScroll:true});
 }
 const action=e.target.closest('[data-curiosity-pause]');
 if(action)void pauseCuriosity(action);
});
const continuityPages=['continuity','interests','personality','services'];
document.addEventListener('social-view-changed',({detail:view})=>{
 if(view!=='continuity'){
  if(memoryDialog.open)memoryDialog.close();
  clearMemoryFilters();
  continuityRequest=null;
  continuityShowDetails=false;
  continuityData=null;
  renderContinuityDetail();
  $('#learning-recent').textContent='';
  $('#event-motive-list').textContent='';
  $('#continuity-qq').value='';
  const collection=$('#my-collections');
  if(collection?.open){collection.open=false;clearCollectionView();}
 }
 const panel=$('#curiosity-panel'),preview=$('#self-curiosity-preview');
 if(view==='interests'&&panel){panel.open=true;void loadCuriosity();}
 else if(panel){panel.open=false;clearCuriosity();}
 if(view!=='video'&&preview?.open){preview.open=false;clearCuriosityPreview();}
 if(continuityPages.includes(view))void loadContinuity({replace:true});
});
setInterval(()=>{if(continuityPages.includes(location.hash.slice(1))&&Date.now()-continuityLast>9000)void loadContinuity();},3000);

function renderEventMotives(v){if(!v)return;const names={life:'日常活动',video:'自主视频',concern:'朋友小事'},states={pending:'等合适机会',considering:'正在考虑',spoken:'已主动分享',discussed:'已经聊过',unused:'这次选择了其他话题',cancelled:'已放下',expired:'已过时',interrupted:'重启中断，不补发'};$('#event-motive-status').textContent=v.damaged?'事件记录暂时不可读，已保留原文件；不会据此发送。':v.writerWriteOK===false?'事件写入未获确认，这层事件已暂停使用；普通聊天继续。':v.available?'有新进展时才积累；不补造过去的事件，也不增加发言额度。':'还没有新的进展记录。正常使用时会向前积累。';$('#event-motive-counts').innerHTML=[['pending','等合适机会'],['spoken','已主动分享'],['discussed','已经聊过'],['expired','已经过时']].map(([k,label])=>'<div class="continuity-stat"><strong>'+(v.counts[k]??0)+'</strong><small>'+label+'</small></div>').join('');$('#event-motive-list').innerHTML=v.details?.length?v.details.map(e=>'<div class="continuity-row"><strong>'+esc(names[e.kind])+' · '+esc(e.ordinaryOutcome||states[e.status])+'</strong><br>'+esc(e.summary)+'</div>').join(''):'<p class="continuity-muted">默认隐藏内容。展开所选会话摘要后，只显示自己的公开日常和这个会话的进展。</p>';}

function discussionDetailLines(topics){const basis={view:'本人观点',reported:'转述资料，未核实',hypothesis:'角色推测'},rel={parallel:'并列补充',support:'支持',contrast:'不同看法',limits:'限定前述观点'};return topics.flatMap(t=>(t.discussion??[]).map(p=>t.topic+' · '+(p.by==='self'?'角色':'QQ '+p.by)+' · '+(basis[p.basis]??'未核实')+'：'+p.s+(p.d?' · 维度：'+p.d:'')+(p.rel?' · '+(rel[p.rel]??'关联'):'')+(p.status==='retracted'?' · 已撤回：'+p.withdrawal:'')+(p.priorUnavailable?' · 关联前文当前未带入':'')));}

function concernDetailLines(rows){
 const kinds={wish:'角色单方提议',stated:'对方明确安排',mutual:'双方已确认'};
 const statuses={open:'未关闭',resolved:'已解决',dropped:'不再提及',expired:'已到期',paused:'暂不追问'};
 return rows.map(row=>{
  const state=row.status==='open'&&row.expires<=Date.now()?'expired':row.status;
  const kind=Object.hasOwn(kinds,row.agreementKind)?kinds[row.agreementKind]:'';
  return ['QQ '+row.qq,row.text,kind,statuses[state]??state].filter(Boolean).join(' · ');
 });
}

let groupCultureScope=null,groupCultureData=null,groupCultureRequest=null,groupCultureAction=null;
const groupCultureStatuses={tentative:'暂定',confirmed:'已确认用法',understanding:'仅供理解',stopped:'已停用',expired:'已到期',unavailable:'来源待核对'};
const groupCultureKinds={nickname:'称呼',joke:'群内梗',phrase:'常用说法'};
const editableGroupCulture=row=>['tentative','confirmed','understanding'].includes(row.status);
const stoppableGroupCulture=row=>editableGroupCulture(row)||['expired','unavailable'].includes(row.status);
const cultureStances={use:'实际使用',quote:'引用',explain:'解释',deny:'否定'};
const cultureTones={literal:'字面用法',playful:'带调侃',hostile:'有攻击性',unclear:'语气未明'};
const cultureAudiences={self:'说自己',peer:'对另一位群友',group:'面向群内',unspecified:'对象未明'};
const cultureEvidence={observed:'已有佐证',tentative:'待更多依据',disputed:'解释有分歧',denied:'该释义被否定'};
const cultureLabel=(labels,key)=>Object.hasOwn(labels,key)?labels[key]:'';

function cultureReadingsMarkup(readings){
 if(!Array.isArray(readings)||!readings.length)return '';
 const items=readings.map(r=>{
  const date=Number.isFinite(r.lastAt)?new Date(r.lastAt).toLocaleDateString('zh-CN'):'';
  const evidence=[cultureLabel(cultureStances,r.stance),cultureLabel(cultureEvidence,r.status),cultureLabel(cultureAudiences,r.audience),cultureLabel(cultureTones,r.tone),date].filter(Boolean);
  return `<li><strong>${esc(r.meaning)}</strong>${r.scene?`<span> · ${esc(r.scene)}</span>`:''}<p class="continuity-muted">${esc(evidence.join(' · '))}</p></li>`;
 }).join('');
 return `<p>本群语境中的释义</p><ul>${items}</ul>`;
}

function groupCultureMarkup(rows){
 return rows.map(row=>{
  const state=Object.hasOwn(groupCultureStatuses,row.status)?groupCultureStatuses[row.status]:'状态待核对';
  const kind=Object.hasOwn(groupCultureKinds,row.kind)?groupCultureKinds[row.kind]:'群内用法';
  const edit=editableGroupCulture(row)?`<details><summary>修正释义</summary>
   <form data-group-culture-correct="${esc(row.id)}"><label class="field">释义<input name="meaning" required minlength="2" maxlength="100" value="${esc(row.meaning)}"></label>
   <label class="field">使用场景（可留空）<input name="scene" maxlength="45" value="${esc(row.scene)}"></label>
   <button type="submit" class="button secondary small">保存释义</button></form></details>`:'';
  const stop=stoppableGroupCulture(row)?`<button type="button" class="button ghost small" data-group-culture-stop="${esc(row.id)}">停用这条说法</button>`:'';
  const examples=row.examples?.length?`<p>本群用例</p><ul>${row.examples.map(({quote})=>`<li>${esc(quote)}</li>`).join('')}</ul>`:'';
  const expiry=editableGroupCulture(row)&&Number.isFinite(row.expires)?`<p class="continuity-muted">有效至 ${esc(new Date(row.expires).toLocaleDateString('zh-CN'))}</p>`:'';
  return `<div class="continuity-row group-culture-row"><div class="panel-title"><h3>${esc(row.term)}</h3>
   <span class="continuity-badge">${kind} · ${state}${row.edited?' · 本机已修正':''}</span></div>
   ${row.meaning?`<p>${row.edited?'管理员释义 · ':''}${esc(row.meaning)}</p>`:''}${row.scene?`<p>使用场景 · ${esc(row.scene)}</p>`:''}
   ${cultureReadingsMarkup(row.readings)}${expiry}${examples}${edit}${stop}</div>`;
 }).join('');
}

function clearGroupCulture(){
 groupCultureData=null;groupCultureRequest=null;groupCultureAction=null;
 const list=$('#group-culture-rows'),status=$('#group-culture-status');
 if(list)list.textContent='';
 if(status)status.textContent='';
}

function syncGroupCultureScope(scope){
 const panel=$('#group-culture-panel');
 if(!panel)return;
 const next=typeof scope==='string'&&/^group:[1-9]\d{4,14}$/.test(scope)?scope:null;
 if(groupCultureScope===next)return;
 groupCultureScope=next;
 panel.open=false;
 panel.hidden=!next;
 clearGroupCulture();
}

async function loadGroupCulture(){
 const scope=groupCultureScope,panel=$('#group-culture-panel');
 if(!scope||!panel?.open||groupCultureRequest||groupCultureAction)return;
 const request={};
 groupCultureRequest=request;
 const list=$('#group-culture-rows'),status=$('#group-culture-status');
 status.textContent='正在核对本群用法…';
 try {
  const data=await json('group-culture?scope='+encodeURIComponent(scope));
  if(groupCultureRequest!==request)return;
  if(data.scope!==scope)throw Error('群聊选择已变化，请刷新。');
  groupCultureData=data.available?data:null;
  list.innerHTML=data.available?groupCultureMarkup(data.rows):'';
  status.textContent=!data.available?'本群用法暂时无法读取。':!data.rows.length?'还没有可核对的本群用法。':data.enabled?'已读取本群用法。':'目前已暂停在对话中采用群内用法，仍可查看和管理记录。';
 } catch(error) {
  if(groupCultureRequest!==request)return;
  groupCultureData=null;
  list.textContent='';
  status.textContent=error.message;
 } finally {
  if(groupCultureRequest===request)groupCultureRequest=null;
 }
}

async function setGroupCulture(id,action,fields,button){
 const data=groupCultureData;
 if(!data||data.scope!==groupCultureScope||groupCultureAction||groupCultureRequest||!$('#group-culture-panel')?.open)return;
 const row=data.rows.find(row=>row.id===id);
 if(!row||(action==='correct'?!editableGroupCulture(row):!stoppableGroupCulture(row)))return;
 const pending={};
 groupCultureAction=pending;
 if(button)button.disabled=true;
 try {
  const response=await json('group-culture',{scope:data.scope,id:row.id,revision:row.revision,action,...fields});
  if(groupCultureAction!==pending)return;
  toast(response.status==='unchanged'?'这条用法没有变化。':action==='stop'?'已停用这条说法。':'本群释义已保存。');
  groupCultureAction=null;
  await loadGroupCulture();
 } catch(error) {
  if(groupCultureAction===pending)toast(error.message);
 } finally {
  if(groupCultureAction===pending)groupCultureAction=null;
  if(button)button.disabled=false;
 }
}

$('#group-culture-panel')?.addEventListener('toggle',()=>{
 if($('#group-culture-panel').open)void loadGroupCulture();
 else clearGroupCulture();
});
$('#group-culture-panel')?.addEventListener('click',event=>{
 const button=event.target.closest('[data-group-culture-stop]');
 if(button)void setGroupCulture(button.dataset.groupCultureStop,'stop',{},button);
});
$('#group-culture-panel')?.addEventListener('submit',event=>{
 const form=event.target;
 if(!form.matches('form[data-group-culture-correct]'))return;
 event.preventDefault();
 void setGroupCulture(form.dataset.groupCultureCorrect,'correct',{
  meaning:form.elements.meaning.value.trim(),scene:form.elements.scene.value.trim(),
 },event.submitter);
});
$('#refresh-group-culture')?.addEventListener('click',loadGroupCulture);

let curiosityData=null,curiosityRequest=null,curiosityAction=null,curiosityReturn=null;
const curiosityDialog=$('#curiosity-detail');
const curiosityStates={open:'等线索',material:'已有线索',answered:'已有答案',paused:'已暂停',shelved:'暂时搁置'};
const curiosityScopeLabel=scope=>scope==='self'?'自主兴趣':(scope.startsWith('group:')?'群聊 ':'私聊 ')+scope.split(':')[1];
const curiosityState=row=>row.forumState==='source-changed'?'依据失效':
 Object.hasOwn(curiosityStates,row.status)?curiosityStates[row.status]:'状态未确认';
const curiosityCanPause=row=>['open','material','paused','shelved'].includes(row.status);

function curiositySummary(row) {
 if(row.forumState==='source-changed')return '先前依据已无法核对，目前还不知道。';
 if(row.answer)return row.answer;
 if(row.forumState==='lead')return '还没有答案，值得继续查：'+row.remaining?.join('、');
 if(row.forumState==='no-new-material')return '目前只有读过的材料，先放一放。';
 if(row.status==='material')return '已有部分材料，问题仍待核对。';
 return '目前还没有答案。';
}

function curiosityProof(row) {
 return row.forumState==='source-changed'?null:row.forumSource??row.evidence;
}

function curiosityNext(row){
 if(row.status==='paused')return '已手动暂停，恢复关注后再看。';
 if(row.forumState==='source-changed')return '原来的段落已无法核对，等新的依据。';
 if(row.status==='answered')return '已经找到答案，先查到这里。';
 if(row.forumState==='no-new-material')return '这次只读到旧材料，先放一放。';
 if(row.status==='shelved')return '暂时搁置，等有新线索再看。';
 if(row.forumState==='lead')return '有了新线索，还可以顺着它往下查。';
 if(row.status==='material'||curiosityProof(row))return '证据还不够，等新线索。';
 return '还缺能核对的材料，等线索。';
}

function curiositySourceMarkup(row,preview=false) {
 const proof=curiosityProof(row);
 if(preview&&!proof?.quote)return '<span>'+esc(curiositySummary(row))+'</span>';
 if(!proof){
  if(row.forumState==='source-changed')return '<p>先前记录的段落已不可核对。</p>';
  if(row.sourceKind==='chat')return '<p>由所选会话里的话题引出，可以回原会话核对。</p>';
  if(row.sourceKind==='public-video')return '<p>由实际观看的片段引出，目前没有可展示的出处节选。</p>';
  return '<p>目前没有可展示的出处节选。</p>';
 }
 const type=row.forumSource?'论坛原文节选':{frame:'画面观察',subtitles:'视频字幕',asr:'本地转写'}[proof.kind]??'视频片段';
 const from=Number.isFinite(proof.from)?Math.round(proof.from):undefined;
 const to=Number.isFinite(proof.to)?Math.round(proof.to):undefined;
 const time=from===undefined?'':to>from?' · '+from+'–'+to+' 秒':' · '+from+' 秒';
 if(preview)return '<small>'+esc(type+time)+'</small><span>'+esc(proof.quote)+'</span>';
 const url=forumSource(proof.url,row.forumSource?'打开原帖':'在 B 站查看');
 return `<p class="curiosity-source-label">${esc(type+time)}</p><blockquote>${esc(proof.quote)}</blockquote>${url}`;
}

function curiosityDetailMarkup(row,editable){
 const question=row.question??row.topic;
 const combined=row.answer&&row.answer===curiosityProof(row)?.quote;
 const relations={supplement:'补充',qualify:'限定',replace:'修正'};
 const relation=relations[row.relation];
 const canResume=['paused','shelved'].includes(row.status);
 return `
  <div class="curiosity-context"><span class="curiosity-state ${row.status==='answered'?'answered':''}">${esc(curiosityState(row))}</span>
    <p class="curiosity-original">${esc(question)}</p>
    ${row.why?'<p class="muted">关注原因 · '+esc(row.why)+'</p>':''}
  </div>
  <section class="curiosity-evidence-section curiosity-answer">
    <h3>${combined?'答案与依据':'她知道什么'}</h3>
    ${combined?curiositySourceMarkup(row):'<p>'+esc(curiositySummary(row))+'</p>'}
    ${row.remaining?.length&&row.forumState!=='lead'?'<p>还有待核对 · '+esc(row.remaining.join('、'))+'</p>':''}
    ${row.view?'<p>当前看法'+(relation?' · '+relation:'')+' · '+esc(row.view)+'</p>':''}
  </section>
  ${combined?'':'<section class="curiosity-evidence-section"><h3>'+(row.status==='answered'?'依据':'线索出处')+'</h3>'+curiositySourceMarkup(row)+'</section>'}
  <p class="study-next">${esc(curiosityNext(row))}</p>
  ${editable&&curiosityCanPause(row)?`<button type="button" class="button ghost curiosity-pause" data-curiosity-pause="${esc(row.id)}">${canResume?'恢复关注':'暂停关注'}</button>`:''}`;
}

function curiosityListMarkup(rows){
 return rows.map(row=>{
  const done=row.status==='answered'&&row.forumState!=='source-changed';
  const icon=done?'M5 3h14v18l-7-5-7 5z M9 9l2 2 4-4':'M3 3h18M3 21h18M6 3v4l6 5-6 5v4M18 3v4l-6 5 6 5v4';
  return `<button type="button" class="curiosity-list-row${done?' resolved':''}" data-curiosity-question="${esc(row.id)}" aria-haspopup="dialog">
   <span class="study-label"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icon}"/></svg>${esc(curiosityState(row))}
    <span>${esc(row.topic)}</span></span>
   <strong>${esc(row.question??row.topic)}</strong>
   <span class="study-excerpt">${curiositySourceMarkup(row,true)}</span>
   <span class="study-foot">${esc(curiosityNext(row))}<span class="curiosity-view-label">查看详情</span></span>
  </button>`;
 }).join('');
}

const curiosityRow=id=>[...$('#curiosity-rows').querySelectorAll('[data-curiosity-question]')].find(node=>node.dataset.curiosityQuestion===id);
function curiosityPosition(row){
 return {id:row.dataset.curiosityQuestion,scope:$('#curiosity-scope').value,
  top:row.getBoundingClientRect().top,scroll:window.scrollY};
}
function restoreCuriosityPosition(position){
 if(!position||location.hash!=='#interests'||!$('#curiosity-panel').open||$('#curiosity-scope').value!==position.scope)return;
 const row=curiosityRow(position.id);
 (row??$('#curiosity-scope')).focus({preventScroll:true});
 const top=row?window.scrollY+row.getBoundingClientRect().top-position.top:position.scroll;
 window.scrollTo({top,behavior:'instant'});
}

function clearCuriosityDetail(){
 curiosityReturn=null;
 if(curiosityDialog.open)curiosityDialog.close();
 $('#curiosity-detail-body').textContent='';
 $('#curiosity-action-status').textContent='';
 $('#curiosity-detail-title').textContent='好奇问题';
}
function clearCuriosity({reset=true}={}){
 curiosityData=null;curiosityRequest=null;
 clearCuriosityDetail();
 const select=$('#curiosity-scope'),list=$('#curiosity-rows');
 if(reset&&select)select.value='self';
 if(list)list.textContent='';
}
function syncCuriosityScope(scope){
 const select=$('#curiosity-scope');
 if(!select)return;
 const prior=select.value,options=['self',...(Array.isArray(scope)?scope:scope?[scope]:[])];
 const next=options.includes(prior)?prior:'self';
 const markup=options.map(key=>`<option value="${esc(key)}">${esc(curiosityScopeLabel(key))}</option>`).join('');
 if(select.innerHTML!==markup){
  select.innerHTML=markup;
  select.value=next;
 }
 if(next!==prior){clearCuriosity({reset:false});void loadCuriosity();}
}
function drawCuriosity(data){
 const list=$('#curiosity-rows');
 const message=data.available===false?'兴趣记录暂时不可读取。':'当前范围还没有可核对的好奇记录。';
 const markup=data.enabled?curiosityListMarkup(data.rows)||'<p class="muted">'+message+'</p>':'<p class="muted">具体兴趣学习目前已关闭。</p>';
 const focused=document.activeElement?.closest('[data-curiosity-question]');
 if(list.innerHTML!==markup){
  const position=focused?curiosityPosition(focused):null;
  list.innerHTML=markup;
  restoreCuriosityPosition(position);
 }
 if(curiosityDialog.open && curiosityReturn?.scope===data.scope){
  const row=data.rows.find(value=>value.id===curiosityReturn.id);
  const body=$('#curiosity-detail-body');
  if(!row){
   body.textContent=data.available?'这条问题当前不可查看。':message;
   return;
  }
  const actionFocused=body.contains(document.activeElement)&&document.activeElement.matches('[data-curiosity-pause]');
  $('#curiosity-detail-title').textContent=row.topic;
  body.innerHTML=curiosityDetailMarkup(row,true);
  if(actionFocused)(body.querySelector('[data-curiosity-pause]')??$('#curiosity-return')).focus({preventScroll:true});
 }
}
async function loadCuriosity({replace=false}={}){
 if(location.hash!=='#interests'||!$('#curiosity-panel')?.open)return;
 const select=$('#curiosity-scope'),list=$('#curiosity-rows'),scope=select.value;
 if(!replace&&curiosityRequest?.scope===scope)return;
 const request={scope};curiosityRequest=request;
 try{
  const data=await json('curiosity?scope='+encodeURIComponent(scope));
  if(curiosityRequest!==request)return;
  if(data.scope!==scope)throw Error('返回的兴趣来源与所选会话不一致。');
  curiosityData=data;
  drawCuriosity(data);
 }catch(error){
  if(curiosityRequest!==request)return;
  curiosityData=null;list.textContent=error.message;
  if(curiosityDialog.open)$('#curiosity-detail-body').textContent='暂时无法核对这条问题的依据。';
 }finally{if(curiosityRequest===request)curiosityRequest=null;}
}
async function pauseCuriosity(button){
 if(curiosityAction||!curiosityDialog.open)return;
 const data=curiosityData,row=data?.rows.find(value=>value.id===button.dataset.curiosityPause);
 if(!row||!curiosityCanPause(row)||curiosityReturn?.scope!==data.scope||curiosityReturn.id!==row.id)return;
 const paused=!['paused','shelved'].includes(row.status);
 const detail=curiosityReturn,feedback=$('#curiosity-action-status');
 curiosityAction=button;button.disabled=true;
 feedback.textContent='正在保存…';
 try{
  await json('curiosity',{scope:data.scope,id:row.id,revision:row.revision,pauseRevision:row.pauseRevision,paused});
  if(curiosityReturn===detail)feedback.textContent=paused?'已暂停，已有资料仍保留。':'已恢复关注。';
 }catch(error){
  if(curiosityReturn===detail)feedback.textContent=error.message;
 }finally{
  curiosityAction=null;button.disabled=false;
  if(curiosityData?.scope===data.scope)await loadCuriosity({replace:true});
 }
}
$('#curiosity-rows')?.addEventListener('click',({target})=>{
 const button=target.closest('[data-curiosity-question]');
 const row=button&&curiosityData?.rows.find(value=>value.id===button.dataset.curiosityQuestion);
 if(!row||curiosityDialog.open||curiosityReturn||curiosityData.scope!==$('#curiosity-scope').value)return;
 curiosityReturn=curiosityPosition(button);
 $('#curiosity-detail-title').textContent=row.topic;
 $('#curiosity-detail-body').textContent='正在核对依据…';
 curiosityDialog.showModal();
 curiosityDialog.scrollTop=0;
 void loadCuriosity({replace:true});
});
$('#curiosity-return')?.addEventListener('click',()=>curiosityDialog.close());
curiosityDialog?.addEventListener('close',()=>{
 if(curiosityDialog.open)return;
 const position=curiosityReturn;
 clearCuriosityDetail();
 restoreCuriosityPosition(position);
});
$('#curiosity-panel')?.addEventListener('toggle',()=>{
 if($('#curiosity-panel').open){if(!curiosityRequest)void loadCuriosity();}
 else clearCuriosity();
});
$('#curiosity-scope')?.addEventListener('change',()=>{clearCuriosity({reset:false});void loadCuriosity();});
$('#refresh-curiosity')?.addEventListener('click',()=>loadCuriosity({replace:true}));

const forumLabels={
 searching:'正在查找',located:'已找到链接',reading:'正在读取正文',read:'已读正文',updated:'正文已修订',unchanged:'正文未变化',
 duplicate:'已经处理过',no_results:'没有搜到帖子',no_body:'未取得可用正文',unavailable:'来源暂时不可读',budget:'本次余额不足',
 stopped:'已停止',interrupted:'读取中断',withdrawn:'正文已撤回或失效',superseded:'先前版本已失效'
};
function forumSource(url,label){
 try{
  const u=new URL(url);
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return '';
  return '<a'+(label?' class="button ghost"':'')+' href="'+esc(u.href)+'" rel="noopener noreferrer" target="_blank">'+esc(label??u.host+u.pathname)+'</a>';
 }catch{return '';}
}
function forumMarkup(data){
 if(data.available===false){
  $('#forum-reading-assignment').textContent='';$('#forum-reading-entries').textContent='阅读记录暂时无法读取。';
  return;
 }
 const assignment=data.assignment;
 const stop=(id,label)=>'<button type="button" class="button ghost small" data-forum-stop="'+esc(id)+'">'+label+'</button>';
 $('#forum-reading-assignment').innerHTML=assignment?
  '<div class="continuity-row"><strong>当前委托 · '+esc(assignment.topic)+'</strong> '+forumSource(assignment.url)+' '+stop(assignment.id,'停止这项委托')+'</div>':'';
 $('#forum-reading-entries').innerHTML=data.entries.map(row=>{
  const readable=['read','updated','unchanged'].includes(row.status);
  const paragraphs=readable?row.paragraphs??[]:[];
  const sources=paragraphs.map(p=>'<div><small>'+esc(p.id)+' '+forumSource(p.url||row.url)+'</small><blockquote>'+esc(p.text)+'</blockquote></div>').join('');
  const localTime=new Date(row.at);
  const time=Number.isNaN(localTime.getTime())?'':localTime.toLocaleString('zh-CN',{hour12:false});
  return '<details class="continuity-row"><summary>'+esc(row.topic)+' · '+esc(forumLabels[row.status]??'状态待核对')+'</summary>'+
   '<p><small>'+esc(time)+'</small> '+forumSource(row.url)+'</p>'+sources+
   (row.followStatus&&readable?'<p class="muted">同站正文线索 · '+esc(forumLabels[row.followStatus]??'未取得可用正文')+'</p>':'')+
   (row.uncertain?'<p class="muted">'+esc(row.uncertain)+'</p>':'')+
   (!['stopped','withdrawn','superseded'].includes(row.status)?stop(row.id,'停止这个阅读主题'):'')+'</details>';
 }).join('')||'<p class="muted">还没有公开论坛阅读记录。</p>';
}
let forumRequest=0,forumEditing=false;
async function forumAction(input){
 const panel=$('#forum-reading-panel');
 if(forumEditing||!panel?.open)return;
 const request=++forumRequest,editing=input.action!=='view';
 if(editing){
  forumEditing=true;
  for(const el of panel.querySelectorAll('button,input'))el.disabled=true;
 }
 try{
  const data=await json('forum-reading',input);
  if(editing&&input.action==='assign')$('#forum-reading-form').reset();
  if(request===forumRequest&&panel.open)forumMarkup(data);
  if(editing)toast(input.action==='assign'?'公开委托已保存。':'这个阅读主题已停止。');
 }catch(error){if(request===forumRequest)toast(error.message);}
 finally{
  if(editing){
   forumEditing=false;
   for(const el of panel.querySelectorAll('button,input'))el.disabled=false;
   if(request!==forumRequest&&panel.open)void forumAction({action:'view'});
  }
 }
}
$('#forum-reading-panel')?.addEventListener('toggle',()=>{
 if($('#forum-reading-panel').open){void forumAction({action:'view'});return;}
 ++forumRequest;$('#forum-reading-assignment').textContent='';$('#forum-reading-entries').textContent='';
});
$('#refresh-forum-reading')?.addEventListener('click',()=>void forumAction({action:'view'}));
$('#forum-reading-form')?.addEventListener('submit',event=>{
 event.preventDefault();
 const topic=$('#forum-reading-topic').value.trim(),url=$('#forum-reading-url').value.trim();
 if(!topic&&!url){toast('请填写公开主题或公开帖子地址。');$('#forum-reading-topic').focus();return;}
 void forumAction({action:'assign',...(topic?{topic}:{}),...(url?{url}:{})});
});
$('#forum-reading-panel')?.addEventListener('click',event=>{
 const button=event.target.closest('[data-forum-stop]');
 if(button)void forumAction({action:'stop',id:button.dataset.forumStop});
});

let collectionReadVersion=0;
function clearCollectionView(){
 collectionReadVersion++;
 $('#collection-rows').textContent='';
 $('#collection-query').value='';
 $('#collection-status').value='all';
}
async function loadMyCollections(){
 const panel=$('#my-collections'), list=$('#collection-rows');
 if(!panel?.open)return;
 const version=++collectionReadVersion;
 list.textContent='正在查找…';
 try{
  const {rows}=await json('my-collections',{query:$('#collection-query').value.trim(),status:$('#collection-status').value});
  if(version!==collectionReadVersion||!panel.open)return;
  list.textContent='';
  for(const item of rows){
   const row=document.createElement('div');
   row.className='continuity-row';
   const title=document.createElement('strong');
   title.textContent=item.title||(item.kind==='image'?'资料图':'收藏的链接');
   row.append(title);
   const detail=document.createElement('p');
   const unavailable={revoked:'来源消息已撤回',corrected:'原资料已有更正，已停止展示'}[item.sourceState];
   detail.textContent=[item.status==='seen'?'已看过':'稍后看',item.note,unavailable].filter(Boolean).join(' · ');
   row.append(detail);
   if(item.kind==='image'){
    const label=document.createElement('small');
    label.textContent=({saved:'已存原图',reference:'仅保留出处',expired:'原图已失效'})[item.imageStatus]||'原图暂不可用';
    row.append(label);
   }else if(item.url&&URL.canParse(item.url)&&new URL(item.url).protocol==='https:'){
    const link=document.createElement('a');
    link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='打开原链接';
    row.append(link);
   }
   list.append(row);
  }
  if(!rows.length)list.textContent=$('#collection-query').value.trim()?'没有找到匹配的收藏。':'这个状态下还没有收藏。';
  else if(rows.length===12)list.append('当前显示前 12 项，可按标题或备注缩小范围。');
 }catch(error){if(version===collectionReadVersion)list.textContent=error.message;}
}
$('#my-collections')?.addEventListener('toggle',()=>{
 if($('#my-collections').open)void loadMyCollections();
 else clearCollectionView();
});
$('#collection-search')?.addEventListener('submit',event=>{event.preventDefault();void loadMyCollections();});
$('#collection-status')?.addEventListener('change',loadMyCollections);

let curiosityPreviewRequest=null;
function clearCuriosityPreview(){
 curiosityPreviewRequest=null;
 $('#self-curiosity-preview-rows').textContent='';
}
$('#self-curiosity-preview')?.addEventListener('toggle',async()=>{
 if(!$('#self-curiosity-preview').open){clearCuriosityPreview();return;}
 const list=$('#self-curiosity-preview-rows'),request={};
 curiosityPreviewRequest=request;
 try{
  const data=await json('curiosity?scope=self');
  if(curiosityPreviewRequest!==request)return;
  if(data.scope!=='self')throw Error('自主兴趣来源不匹配。');
  list.innerHTML=data.rows.map(row=>'<div class="continuity-row curiosity-row"><h3>'+esc(row.topic)+'</h3>'+curiosityDetailMarkup(row,false)+'</div>').join('')||'<p class="muted">'+(data.available===false?'兴趣记录暂时不可读取。':'还没有可核对的自主兴趣记录。')+'</p>';
 }catch(error){if(curiosityPreviewRequest===request)list.textContent=error.message;}
});
