let personSearchTimer,peoplePageSession=null,peopleListVersion=0,loadedPeopleQuery,personPreview;
const personDialog=$('#person-detail'),personBody=$('#person-detail-body');
const dateLabel=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无记录';
function cultureReceiptLabel(row){
 if(!row)return '暂无有材料且确认送达的回复。';
 const source={local:'原会话用例',forum:'公开论坛正文',both:'原会话用例和公开论坛正文'};
 const limit={understand:'只理解',respond:'可应和',initiate:'可偶尔先用'};
 const result=row.used?(row.level==='initiate'?'已记录先用':'已记录应和'):'未记录应和或先用';
 return '依据来自'+source[row.basis]+'，当时允许「'+limit[row.level]+'」。'+result+'。';
}
// Use the same role-local snapshot for the sky and the next planned slot.
function lifePeriod(time){
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return '';
 const hour=Number(time.slice(0,2));
 return hour<5||hour>=20?'night':hour<12?'morning':hour<17?'noon':'evening';
}
function lifeActivityLabel(activity){
 return String(activity??'').replace(/^吃饭 · (早餐|午饭|晚饭)$/,'$1');
}
function renderLifeGlance(life){
 const period=lifePeriod(life?.localTime);
 const names={morning:'上午',noon:'午后',evening:'傍晚',night:'夜间'};
 const sky=$('#life-sky');
 if(sky?.dataset)sky.dataset.period=period;
 $('#life-clock').textContent=period?names[period]+'　'+life.localTime:'海边日常';
 const upcoming=(life?.schedule??[]).filter(item=>item.state==='upcoming'&&Number.isFinite(item.start))
  .sort((a,b)=>a.start-b.start)[0];
 $('#life-next').textContent=lifeActivityLabel(upcoming?.activity)||(life?'今天暂无后续安排':'等待生活日程');
 $('#life-next-time').textContent=upcoming?new Date(upcoming.start).toLocaleTimeString('zh-CN',{timeZone:life.zone,hour:'2-digit',minute:'2-digit'})+' 开始'+(upcoming.detail?' · '+upcoming.detail:''):'';
}
function renderSocialState(r){
 renderLifeGlance(r.life);
 $('#culture-expression-receipt').textContent=cultureReceiptLabel(r.lastCultureExpression);
 const life=r.life,mood=r.emotion??{};const own=r.selfExpression??{};$('#self-style').textContent=own.style??'';$('#self-style-source').textContent=own.styleChanges?'已记住 '+own.styleChanges+' 次主人表达习惯提醒':'默认风格；主人在QQ直接提醒后可慢慢调整';$('#self-interest-short').textContent=own.short??'';$('#self-interest-long').textContent=own.long??'';
 $('#social-activity').textContent=life?.meal?.food==='饭'?'正在吃'+life.meal.name:life?.meal?.food?'正在吃'+life.meal.food+' · '+life.meal.name:life?.detail??life?.activity??'生活状态尚未载入';
 $('#social-place').textContent=life?`${life.place} · 当地 ${life.localTime}${life.until?' · 预计到 '+life.until:''}`:'启动聊天后延续原生活时序';
 $('#social-feeling').textContent=mood.feeling??'尚无心情记录';
 const levels=mood.enabled&&mood.levels;
 $('#social-valence').textContent=levels?[mood.feeling?.includes(levels.energy)?'':'精力 · '+levels.energy,levels.social].filter(Boolean).join('　/　'):'心情会随生活与交流慢慢变化';
 const reasons=Array.isArray(mood.reasons)?mood.reasons.filter(reason=>typeof reason==='string'&&reason.trim()).slice(0,2):[];
 $('#social-reasons').textContent=reasons.join(' · ')||'暂时没有记录到具体原因。';
 $('#social-interests').textContent=(mood.interests??[]).map(i=>i.name).join(' · ')||'兴趣仍在慢慢发展';
 $('#mood-reason').textContent=reasons[0]??'情绪随经历变化，也会慢慢平复';
 $('#schedule').innerHTML=(life?.schedule??[]).map(e=>`<div class="schedule-item ${esc(e.state==='active'&&life.activity==='睡觉'?'paused':e.state)}"><time>${esc(new Date(e.start).toLocaleTimeString('zh-CN',{timeZone:life.zone,hour:'2-digit',minute:'2-digit'}))}</time><i></i><span>${esc(lifeActivityLabel(e.activity))}${e.detail?'<small class="schedule-detail">'+esc(e.detail)+'</small>':''}</span><small>${e.state==='active'?(life.activity==='睡觉'?'原计划':'正在进行'):e.state==='done'?'已完成':e.state==='missed'?'未完成 / 中断':'稍后'}</small></div>`).join('')||'<p class="muted">本地时序尚未载入。</p>';
}
function familiarityMarkup(rows=[]){
 const items=rows.map(r=>`<li><b>${esc(r.scope.startsWith('group:')?'群 '+r.scope.slice(6):'私聊')} · ${esc(r.stage)}</b>
 <p>${r.days?'往来跨度 '+r.span+' 天 · 互动 '+r.days+' 天 · 近 28 天 '+r.recent+' 天'+(r.away>=28?' · 已有 '+r.away+' 天没聊':'')+(r.episodes?' · 可核对的共同结果 '+r.episodes+' 件':''):'见过发言，还没有可确认的直接往来。'}</p></li>`).join('');
 return `<section class="relationship-impressions"><h3>熟悉程度</h3><p class="muted">按实际往来判断，和好感分开。已配对私聊同日只算一天，各群独立。</p>${items?'<ul>'+items+'</ul>':'<p>暂无可核对的往来记录。</p>'}</section>`;
}
function relationshipMarkup(relationship){
 if(!relationship)return '';
 const sections=(relationship.scopes??[]).map(({scope,impressions,experiences})=>{
  const label=scope.startsWith('private:')?'仅此私聊':'仅群聊 '+scope.slice(6);
  const items=impressions.map(row=>{
   const basis=row.basis==='explicit'?'本人明确说明':row.basis==='observed'?'多次观察':'未确认';
   const scene=row.scene?'场景 '+row.scene:'会话内通用';
   const expiry=row.expires>0?'有效至 '+dateLabel(row.expires):'持续有效，直到本人更正';
   const link=row.experience?`<small>相关经历 ${esc(row.experience.title)}</small>`:'';
   return `<li><span>${esc(row.text)}</span><small>${esc([basis,scene,expiry,'来源 '+row.sourceCount+' 条'].join(' · '))}</small>${link}</li>`;
  }).join('');
  const keyExperiences=experiences.length?`<div class="relationship-experiences"><strong>关键经历</strong><ul>${experiences.map(row=>`<li>${esc(row.title)} <small>${dateLabel(row.at)}</small></li>`).join('')}</ul></div>`:'';
  return `<div class="relationship-scope"><h4>${esc(label)}</h4>${items?`<ul>${items}</ul>`:''}${keyExperiences}</div>`;
 }).join('');
 const message=relationship.available===false?'相处记录暂不可读取。':'当前没有可核对的相处印象或关键经历。';
 const paused=relationship.enabled?'':'<p class="muted">相处习惯学习已关闭。</p>';
 return `<section class="relationship-impressions"><h3>相处印象</h3><p class="muted">相处印象只用于来源会话，和好感分开记录。</p>${paused}${sections||`<p class="muted">${message}</p>`}</section>`;
}
function detailMarkup(p){
 return `${relationshipMarkup(p.relationship)}
 <details class="bond-record"><summary>好感记录与计分<span class="curiosity-disclosure-label" aria-hidden="true"></span></summary><div class="relation-diagnostics"><div><strong>最近一次判断</strong><p>${esc(p.lastDecision?.reason??(p.legacySeen?'旧版已有判断记录，未触发分数变化；新版明细从现在开始记录。':'还没有直接交流的计分记录。'))}</p><small>${dateLabel(p.lastDecision?.at)}${p.lastDecision?' · 当时心情 '+Number(p.lastDecision.mood??0).toFixed(2):''}</small></div><div><strong>交流判断累计</strong><p>已判断 ${p.stats?.evaluated??0} 次 · 正向 ${p.stats?.positive??0} 次 · 负向 ${p.stats?.negative??0} 次</p><small>由同次回复按语义建议；正向至少间隔30分钟，每日最多3点。查询不加分。</small></div></div><p class="muted">当前小数积累：${Number(p.carry??0).toFixed(1)} 点，累计满1点后计入经验。新规则不追溯改写旧分数。</p><div class="relation-changes">${p.changes.length?p.changes.map(e=>`<div><time>${dateLabel(e.at)}</time><b>${e.to-e.from>0?'+':''}${e.to-e.from}</b><span>${esc(e.reason)}</span><small>${e.from} → ${e.to}</small></div>`).join(''):'<p class="muted">暂时没有分数变更记录。不会为了显示进度补造历史分数。</p>'}</div></details>`;
}
function personName(person){return person.nickname || 'QQ '+person.qq;}
// Local decorations only. Identity and lookup always use the complete QQ number.
function coastMark(qq){
 const icons=[
  'M5 21h22l-5 5H10z M15 5 6 18h9z M19 8v10h7z',
  'M16 4l3.8 8 8.7 1.2-6.3 6.2 1.5 8.5L16 24l-7.7 3.9 1.5-8.5-6.3-6.2 8.7-1.2z',
  'M16 26C5 23 3 17 5 13q1-3 4-3 1-4 5-3 2-4 6 0 5-1 6 4 6 9-10 15z M16 26l-6-13m6 13V10m0 16 6-14',
  'M4 17q6-11 12 0 6-11 12 0M9 12q4-5 7 0 3-5 7 0M6 23q4-2 10 0 6 2 10 0'
 ];
 const i=Number(qq.slice(-2))%icons.length;
 return `<span class="coast-mark mark-${i}" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="${icons[i]}"/></svg></span>`;
}
function renderPeople(rows){
 const counts=new Map(),ends=new Map();
 const key=p=>p.nickname?.normalize('NFKC').toLowerCase();
 for(const person of rows){
  if(!person.nickname)continue;
  const name=key(person),end=person.qq.slice(-4);
  counts.set(name,(counts.get(name)??0)+1);
  ends.set(end,(ends.get(end)??0)+1);
 }
 const duplicate=person=>counts.get(key(person))>1;
 $('#people-count').textContent=rows.length+' 位联系人'+(rows.some(duplicate)?'　·　有同名朋友，请核对 QQ 号':'');
 const list=$('#people-list');
 const markup=rows.map(person=>{
  const qq=person.qq;
  const number=duplicate(person)&&ends.get(qq.slice(-4))===1?
   esc(qq.slice(0,-4))+'<b>'+esc(qq.slice(-4))+'</b>':duplicate(person)?'<b>'+esc(qq)+'</b>':esc(qq);
  return `<button type="button" class="person-entry" data-person="${esc(qq)}" aria-haspopup="dialog">
   ${coastMark(qq)}
   <span class="person-identity"><strong>${esc(personName(person))}</strong>
    <span class="person-qq">${person.nickname?'QQ '+number:'未记录昵称'}${person.owner?' <em>主人</em>':''}</span>
    ${person.matchedAlias?`<small>曾用昵称 ${esc(person.matchedAlias)}</small>`:''}
   </span>
   <span class="person-level">好感 LV${esc(person.level)} · ${esc(person.stage)}</span>
   <span class="person-open">查看画像</span>
  </button>`;
 }).join('')||'<p class="muted">没有匹配的昵称或 QQ 号。</p>';
 if(list.innerHTML!==markup)list.innerHTML=markup;
}
async function loadPeople(){
 const session=peoplePageSession;
 if(!session||personDialog.open)return;
 const version=++peopleListVersion,query=$('#people-search').value.trim();
 const current=()=>session===peoplePageSession&&version===peopleListVersion&&!personDialog.open;
 try{
  const result=await json('people?query='+encodeURIComponent(query),undefined,session.signal);
  if(current()){loadedPeopleQuery=query;renderPeople(result.people);}
 }catch(e){
  if(current()){
   $('#people-count').textContent='查找未完成，请刷新联系人。';
   if(loadedPeopleQuery!==query)$('#people-list').replaceChildren();
   toast(e.message);
  }
 }
}
function profileMarkup(person){
 const claims=person.claims??[];
 return `<section class="person-profile"><h3>已保存的画像</h3>${claims.length?
  '<ul>'+claims.map(claim=>'<li>'+esc(claim)+'</li>').join('')+'</ul>':'<p class="muted">暂无可共享的画像记录。</p>'}</section>`;
}
$('#people-list').addEventListener('click',async event=>{
 const button=event.target.closest('button[data-person]');
 if(!peoplePageSession||!button||personDialog.open||personPreview||loadedPeopleQuery!==$('#people-search').value.trim())return;
 const qq=button.dataset.person;
 const request={button,scroll:window.scrollY,controller:new AbortController()};
 personPreview=request;
 $('#person-detail-title').textContent=button.querySelector('strong').textContent;
 $('#person-detail-qq').textContent='QQ '+qq;
 personBody.textContent='正在读取画像…';
 personDialog.showModal();personDialog.scrollTop=0;
 try{
  const {person}=await json('people/'+encodeURIComponent(qq),undefined,request.controller.signal);
  if(personPreview!==request||!personDialog.open)return;
  if(person?.qq!==qq)throw Error('返回的关系记录不匹配，请刷新。');
  personBody.innerHTML=`<p class="person-detail-stage">${coastMark(qq)}好感 LV${esc(person.level)} · ${esc(person.stage)} · 本级经验 ${esc(person.exp)}/100</p>`+
   familiarityMarkup(person.familiarity)+profileMarkup(person)+detailMarkup(person);
 }catch(error){
  if(personPreview===request&&personDialog.open)personBody.textContent=error.message;
 }
});
$('#person-detail-return').addEventListener('click',()=>personDialog.close());
personDialog.addEventListener('close',()=>{
 const request=personPreview;
 personPreview=null;personBody.textContent='';
 request?.controller.abort();
 if(!request||!peoplePageSession)return;
 const target=request.button.isConnected?request.button:$('#people-search');
 target.focus({preventScroll:true});
 window.scrollTo({top:request.scroll,behavior:'instant'});
});
$('#people-search').addEventListener('input',()=>{
 ++peopleListVersion;loadedPeopleQuery=undefined;
 $('#people-count').textContent='正在查找…';
 clearTimeout(personSearchTimer);personSearchTimer=setTimeout(loadPeople,220);
});
$('#refresh-people').addEventListener('click',loadPeople);
document.addEventListener('social-view-changed',({detail:view})=>{
 if(view==='relationships'){
  if(!peoplePageSession)peoplePageSession=new AbortController();
  void loadPeople();
 }else if(peoplePageSession){
  peoplePageSession.abort();peoplePageSession=null;
  personPreview?.controller.abort();if(personDialog.open)personDialog.close();
  personBody.textContent='';
  clearTimeout(personSearchTimer);loadedPeopleQuery=undefined;
  $('#people-search').value='';$('#people-count').textContent='';$('#people-list').replaceChildren();
 }
 if(['expansion','interests','identity'].includes(view)&&status)renderSocialState(status.runtime);
});
const aliasArray=value=>value.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
const formAliases=$('#identity-form'),formOwner=$('#owner-account-form');
const aliasFields=()=>({botAliases:aliasArray($('#identity-bot-aliases').value),ownerAliases:aliasArray($('#identity-owner-aliases').value)});
let identityReady=false,identitySaving=false;
function aliasProblem(values){
 if(values.length>12)return '最多填写 12 个称呼。';
 if(values.some(v=>v.length>24))return '单个称呼最多 24 字。';
 return values.some(v=>/[<>\p{Cc}\p{Cf}\[\]{}]/u.test(v))?'请去掉控制符或特殊括号。':'';
}
function identityFeedback(){
 const aliases=aliasFields();
 const changed=['botAliases','ownerAliases'].some(k=>JSON.stringify(aliases[k])!==JSON.stringify(identity[k]));
 const problem=aliasProblem(aliases.botAliases),ownerProblem=aliasProblem(aliases.ownerAliases);
 const error=problem?'角色昵称 · '+problem:ownerProblem?'你的称呼 · '+ownerProblem:'';
 $('#alias-error').textContent=error;
 $('#save-identity').disabled=!identityReady||!changed||identitySaving||!!error;
 $('#reset-aliases').hidden=!identityReady||!changed;
 $('#reset-aliases').disabled=identitySaving;
 $('#alias-mode').textContent=changed?'预览 · 待保存':'称呼预览';
 $('#alias-call').textContent=aliases.botAliases[0]?aliases.botAliases[0]+'，早呀！':'早呀！';
 $('#alias-answer').textContent=aliases.ownerAliases[0]?'早，'+aliases.ownerAliases[0]+'。':'早上好。';
 $('#save-owner-account').disabled=!identityReady||identitySaving||$('#identity-owner-qq').value.trim()===identity.ownerQQ;
 if(identityReady)$('#alias-receipt').textContent='已保存 · 角色「'+(identity.botAliases[0]||'角色')+'」 / 你「'+(identity.ownerAliases[0]||'用户')+'」';
}
function populateIdentity(section='all'){
 const displayName=identity.botAliases[0]||'角色';
 for(const label of $$('[data-role-name]'))label.textContent=displayName;
 $('#identity-bot-qq').value=identity.botQQ??'';
 if(section!=='aliases')$('#identity-owner-qq').value=identity.ownerQQ??'';
 if(section!=='owner'){
  $('#identity-bot-aliases').value=identity.botAliases.join('，');
  $('#identity-owner-aliases').value=identity.ownerAliases.join('，');
 }
 if(!identityReady)for(const input of $$('#identity-form input,#identity-owner-qq'))input.disabled=false;
 identityReady=true;
 clock();identityFeedback();
}
async function saveIdentitySection(event){
 event.preventDefault();
 if(!identityReady||identitySaving)return;
 const form=event.currentTarget,aliases=form===formAliases,section=aliases?'aliases':'owner',oldOwner=identity.ownerQQ;
 if($(aliases?'#save-identity':'#save-owner-account').disabled)return;
 const fields=aliases?aliasFields():{ownerQQ:$('#identity-owner-qq').value.trim()};
 const controls=[...form.querySelectorAll('input:not([readonly])')];
 identitySaving=true;for(const input of controls)input.disabled=true;
 identityFeedback();
 try{
  identity=(await json('identity',{section,...fields})).identity;
  populateIdentity(section);
  if(oldOwner!==identity.ownerQQ)document.dispatchEvent(new Event('guide-owner-changed'));
  if(!aliases)$('#owner-receipt').textContent='主人账号已保存。';
  if(!aliases)toast('主人账号已保存。');
  else if(!form.closest('.view.active'))toast('称呼已保存。');
 }catch(error){toast(error.message);}
 finally{
  identitySaving=false;
  for(const input of controls)input.disabled=false;
  identityFeedback();
  if(aliases&&document.activeElement===document.body&&form.closest('.view.active'))$('#alias-receipt').focus({preventScroll:true});
 }
}
$('#reset-aliases').addEventListener('click',()=>{
 if(!identityReady||identitySaving)return;
 populateIdentity('aliases');
 $('#identity-bot-aliases').focus();
});
for(const form of [formAliases,formOwner]){
 form.addEventListener('input',identityFeedback);
 form.addEventListener('submit',saveIdentitySection);
}
async function initSocial(){try{identity=(await json('identity')).identity;populateIdentity();if(status)renderSocialState(status.runtime);setInterval(()=>{if(peoplePageSession&&!personDialog.open)loadPeople();},12000);}catch(e){toast('身份状态暂未载入，请刷新控制台。');}}
initSocial();
