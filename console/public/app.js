const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const icons=(name,cls='')=>`<svg class="${cls}" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let key='',saved={},draft={},status=null,memes=[],selectedMeme=null,toastTimer,loading=false;
let identity={botAliases:[],ownerAliases:[]},requestedJob='';
const labels=Object.fromEntries($$('nav [data-view]').map(button=>[button.dataset.view,button.title]));
const serviceMeta={dsh:{name:'DSH 聊天',icon:'persona',tone:''},napcat:{name:'QQ · OneBot',icon:'spark',tone:'lilac'},tts:{name:'语音合成',icon:'mic',tone:'mint'},asr:{name:'语音识别',icon:'pulse',tone:'peach'}};
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').classList.remove('hidden');toastTimer=setTimeout(()=>$('#toast').classList.add('hidden'),4500);}
async function api(route,body,signal){const response=await fetch('/api/'+route,body===undefined?{signal}:{method:'POST',headers:{'content-type':'application/json','x-console-key':key},body:JSON.stringify(body),signal});if(!response.ok){let m;try{m=(await response.json()).error;}catch{}throw new Error(m||'连接未完成，请重试');}return response;}
async function json(route,body,signal){return(await api(route,body,signal)).json();}
// Keep only navigation positions in this tab. Never put form values in history.
const returnPoints=new Map();
let activeEntry, lastPageControl;
history.scrollRestoration='manual';
document.addEventListener('focusin',e=>{
 if(e.target.closest('.view.active'))lastPageControl=e.target;
});
function go(view,{traversing=false}={}) {
 if (!Object.hasOwn(labels,view)) return;
 const from=$('.view.active'), changed=from?.id!=='view-'+view;
 if(changed){
  $('#toast').classList.add('hidden');
  if(from&&activeEntry){
   const current=document.activeElement;
   const target=from.contains(current)?current:lastPageControl;
   returnPoints.set(activeEntry,{top:window.scrollY,focus:target?new WeakRef(target):null});
   if(returnPoints.size>64)returnPoints.delete(returnPoints.keys().next().value);
  }
  lastPageControl=null;
 }
 if(!activeEntry||traversing||location.hash!=='#'+view){
  const push=!traversing&&location.hash&&location.hash!=='#'+view;
  activeEntry=(!push&&history.state?.consoleEntry)||crypto.randomUUID();
  history[push?'pushState':'replaceState']({consoleEntry:activeEntry},'','#'+view);
 }
 $$('.view').forEach(e=>e.classList.toggle('active',e.id==='view-'+view));
 $$('nav [data-view]').forEach(button=>{
  const active=button.dataset.view===view;
  button.classList.toggle('active',active);
  if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
 });
 $('#page-name').textContent=labels[view];
 closeNavigation();
 dirty();
 const point=traversing&&returnPoints.get(activeEntry);
 document.dispatchEvent(new CustomEvent('social-view-changed',{detail:view}));
 window.scrollTo({top:point?.top??0,behavior:'instant'});
 if(changed&&from){
  const page=$('#view-'+view),control=point?.focus?.deref();
  if(control&&page.contains(control)&&control.getClientRects().length&&!control.disabled){
   control.focus({preventScroll:true});
   const rect=control.getBoundingClientRect();
   if(rect.bottom<0||rect.top>innerHeight)control.scrollIntoView({block:'center',behavior:'instant'});
  }else if(traversing&&view==='home'){
   $('nav [data-view=home]').focus({preventScroll:true});
  }else{
   const heading=page.querySelector('h1,h2')||page;
   heading.tabIndex=-1;
   heading.focus({preventScroll:true});
  }
 }
 if(view==='planner')return window.plannerHandbook?.activate();
 if(view==='voice')return window.voiceLab?.activate();
}
window.addEventListener('hashchange',()=>go(location.hash.slice(1)||'home',{traversing:true}));
const navToggle=$('#nav-toggle'),sidebar=$('#console-sidebar');
function closeNavigation(){
 sidebar.classList.remove('with-labels');
 navToggle.setAttribute('aria-expanded','false');
 navToggle.textContent='菜单';
}
navToggle.addEventListener('click',()=>{
 const open=sidebar.classList.toggle('with-labels');
 navToggle.setAttribute('aria-expanded',String(open));
 navToggle.textContent=open?'收起菜单':'菜单';
});
document.addEventListener('pointerdown',e=>{if(!sidebar.contains(e.target))closeNavigation();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&sidebar.classList.contains('with-labels')){closeNavigation();navToggle.focus();}});
matchMedia('(max-width:850px)').addEventListener('change',closeNavigation);
document.addEventListener('social-view-changed',({detail})=>{if(detail==='home'&&status)void poll();});
function formatTime(s){return s?new Date(s).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';}
function clock(){const avatar=$('.owner-avatar');if(avatar)avatar.textContent=(identity.ownerAliases[0]||'用户').slice(0,2);const now=new Date(),h=+now.toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit'});$('#clock').textContent=now.toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',month:'long',day:'numeric',weekday:'long',hour:'2-digit',minute:'2-digit'});$('#greeting').innerHTML=(h<11?'早上好':h<14?'中午好':h<18?'下午好':'晚上好')+'，'+esc(identity.ownerAliases[0]||'用户')+' <span>'+(h<18?'☀':'☾')+'</span>';}
function updateOutputs(){$$('[data-output]').forEach(e=>{const n=e.dataset.output;e.textContent=(n==='ttsSpeed'||n.endsWith('SpeechSpeed'))?Number(draft[n]).toFixed(2)+'×':(Number(draft[n])*100).toFixed(n==='voiceChance'?1:0)+'%';});}
function renderSettings(){for(const e of $$('[data-setting]')){const v=draft[e.dataset.setting];if(e.type==='checkbox')e.checked=Boolean(v);else e.value=v??'';e.disabled=false;}updateOutputs();dirty();document.dispatchEvent(new Event('social-settings-rendered'));}
function pageChanges(){
 const changes={};
 for(const input of $$('.view.active [data-setting]')){
  if(input.id==='global-quiet'||input.closest('[data-agent-pane][hidden]')||input.closest('[data-social-pane][hidden]'))continue;
  const k=input.dataset.setting;
  if(draft[k]!==saved[k])changes[k]=draft[k];
 }
 return changes;
}
let settingsSaving=false;
const lastEditedSetting=new WeakMap();
function settingToResume(changes){
 const page=$('.view.active');
 const recent=lastEditedSetting.get(page);
 if(recent&&Object.hasOwn(changes,recent.dataset.setting))return recent;
 return [...page.querySelectorAll('[data-setting]')].find(input=>Object.hasOwn(changes,input.dataset.setting));
}
function resumeSetting(field,button){
 if(!field?.closest('.view.active')||![document.body,button].includes(document.activeElement))return;
 // A folded section may contain the last edit. Keep its disclosure accessible too.
 let target=field.id==='global-quiet'?quietEditorTarget():field;
 for(let el=field.parentElement;el;el=el.parentElement){
  if(el.tagName==='DETAILS'&&!el.open)target=el.querySelector(':scope > summary');
 }
 if(target?.getClientRects().length)target.focus();
}
function dirty(){
 const count=Object.keys(pageChanges()).length;
 $('#savebar').classList.toggle('hidden',!count);
 $('#draft-scope').textContent=$('#page-name').textContent+' · '+count+' 项待保存';
 renderQuietEditor();
}
async function save(changes,submitter){
 const pageName=$('#page-name').textContent;
 if(settingsSaving||!Object.keys(changes).length)return;
 const field=settingToResume(changes);
 let completed=false;
 settingsSaving=true;dirty();
 const button=$('#save-settings');button.disabled=true;
 try{
  const result=await json('settings',changes);
  for(const [k,v] of Object.entries(result.settings)){
   if(Object.hasOwn(changes,k)?draft[k]===changes[k]:draft[k]===saved[k])draft[k]=v;
  }
  saved=result.settings;renderSettings();
  if(location.hash==='#global')void loadGlobalSettings();
  completed=true;
  if(location.hash==='#planner')window.plannerHandbook?.activate();
  if(!Object.hasOwn(changes,'quietHours')||location.hash!=='#global')toast(pageName+'的设置已保存。');
 }catch(e){toast(e.message);}finally{
  settingsSaving=false;button.disabled=false;dirty();
  if(completed)resumeSetting(field,submitter);
  else if(document.activeElement===document.body&&field?.closest('.view.active')&&submitter.getClientRects().length)submitter.focus();
 }
}
function serviceState(id,s){if(id==='napcat'&&s.onebotConfigured){if(s.ready)return['ready','QQ 身份已确认'];return['loading','QQ 连接待就绪'];}if(s.managed===false)return['','未接入控制台'];if(s.ready)return['ready','已就绪'+(id==='tts'&&s.device?' · '+s.device.toUpperCase():'')];if(id==='tts'&&s.engineLabel){if(s.localState==='host-offline')return['','等待 DSH 启动'];if(s.localState==='testing')return['loading','正在合成测试短句'];if(s.localState==='loading')return['loading','正在加载 '+s.engineLabel];if(s.localState==='error')return['','合成失败 · 可查看服务记录'];return['','空闲 · 随聊天唤醒'];}if(id==='napcat'&&s.portOpen)return['loading','端口可连 · 账号待确认'];if(id==='napcat'&&s.desktop)return['loading','Desktop 已开 · QQ 未连'];if(s.process)return['loading','加载中 / 未响应'];return['','未就绪'];}
function serviceIssues(data,services){
 const managed=data.managedServices!==false;
 const voice=data.home?.wake?.voice||[];
 const host=managed&&!services.dsh.ready;
 const localQQ=managed&&data.home?.wake?.actions?.includes('start-napcat');
 const qq=data.qqConnection,code=qq?.connection?.errorCode;
 const configure=qq?.configuration?.enabled===false||qq?.configuration?.valid===false;
 const stale=managed&&!host&&!configure&&!services.napcat.ready&&qq?.configuration?.enabled===true&&qq.connection?.fresh===false;
 const startQQ=localQQ&&!stale&&!configure&&!services.napcat.portOpen&&!services.napcat.desktop&&
   !['AUTH_FAILED','IDENTITY_MISMATCH','IDENTITY_UNAVAILABLE'].includes(code);
 const tts=services.tts;
 const idle=!!tts.engineLabel&&!tts.ready&&!tts.process&&!['error','host-offline'].includes(tts.localState);
 const missing=managed?voice.filter(k=>!services[k]?.ready&&(
    k==='tts'?data.home.voiceEnabled&&!idle&&tts.localState!=='host-offline':data.home.asrEnabled===true)):[];
 return {managed,host,stale,startQQ,localQQ,configure,code,idle,missing,voice};
}
function renderRepairs(data,services){
 const rows=[];
 const {host:hostDown,stale,startQQ,missing}=serviceIssues(data,services);
 if(hostDown||!services.napcat.ready){
  rows.push(stale?{title:'QQ 插件状态未更新',label:'检查 DSH 聊天宿主',target:'service-host-title'}:{title:hostDown?'QQ 宿主未就绪':'QQ 未连接',label:hostDown?'查看聊天宿主':'处理 QQ 连接',target:hostDown?'service-host-title':startQQ?'service-napcat-title':'onebot-url'});
 }
 if(missing.length&&!hostDown){
  const pending=missing.some(k=>services[k].process);
  const title=missing.length===2?'语音服务':missing[0]==='tts'?'语音合成':'语音识别';
  rows.push({title:title+(pending?'加载中':services.tts.localState==='error'?'未就绪':'未启动'),label:'查看语音服务',target:'service-voice-title'});
 }
 for(const item of data.home?.wake?.launchers||[]){
  if(!item.available)rows.push({title:item.label+(item.file?' 找不到 '+item.file:' 尚未选择启动器'),label:'修复启动器',agent:item.id});
 }
 const box=$('#home-repairs'),signature=JSON.stringify(rows);
 if(box.dataset.rows===signature)return;
 box.dataset.rows=signature;box.hidden=!rows.length;
 box.replaceChildren(...rows.map(row=>{
  const button=document.createElement('button'),title=document.createElement('strong'),label=document.createElement('span');
  button.type='button';title.textContent=row.title;label.textContent=row.label;button.append(title,label);
  if(row.agent){button.dataset.homeAgentTarget='external-agent-launcher';button.dataset.connectionAgent=row.agent;}
  else button.dataset.serviceTarget=row.target;
  return button;
 }));
}
function renderHome(data,services){
 renderRepairs(data,services);
 const reply=data.home?.reply,wake=data.home?.wake,managed=data.managedServices;
 const names={off:'DSH',dsh:'DSH',antigravity:'Antigravity'};
 const hostPending=managed&&!services.dsh.ready;
 const connected=Boolean(services.napcat.ready&&!hostPending);
 const agentName=names[reply?.agent]||'暂时读不到';
 $('#home-reply-title').textContent=reply?.paused?'QQ 文字回复已暂停':!connected?'QQ 文字回复者 · 待连接':'QQ 文字回复者';
 $('#home-reply-name').textContent=agentName;
 const model=reply?.modelLabel||reply?.model||(['off','dsh'].includes(reply?.agent)&&data.runtime?.model?.model);
 let scope='请刷新或检查 Agent 设置。';
 if(reply?.scope==='all')scope='日常私聊和群聊';
 if(reply?.scope==='global')scope='全局私聊和群聊'+(reply.autoSwitch?' · 按额度切换':'')+(reply.suspendedPrivate?' · 单个私聊设置已暂存':'');
 if(reply?.scope==='owner')scope='你的下一条文字私聊。其他会话沿用 DSH。';
 if(reply?.scope==='selected')scope='尾号 '+reply.peerTail+' 的下一条文字私聊。其他会话沿用 DSH。';
 if(reply?.paused)scope=names[reply.agent]+' 已到额度限制。'+scope;
 else if(reply?.primary&&reply.primary!==reply.agent)scope='首选 '+names[reply.primary]+'，已用备用接续。'+scope;
 const modelTag=$('#home-model');
 modelTag.hidden=!model;
 modelTag.textContent=model||'';
 $('#home-reply-scope').textContent=scope;
 $('#agent-effective').textContent=(reply?.paused?'已暂停 · ':'')+agentName+(model?' · '+model:'');
 $('#agent-effective-scope').textContent=scope;
 window.agentConnections?.updateGlance(reply);
 const delivered=names[reply?.lastDelivered],receipt=$('#home-last-reply');
 receipt.hidden=!delivered;
 receipt.textContent=delivered?'最近确认送达的回复由 '+delivered+(reply.deliveredModel?' · '+(reply.deliveredModel===reply.model&&reply.modelLabel||reply.deliveredModel):'')+' 生成':'';
 const qq=$('#home-qq-status');
 qq.dataset.ready=String(connected);
 qq.textContent=hostPending?'等待 DSH 宿主':connected?'QQ 已连接':'暂时无法回复';
 const voice=$('#home-voice-status');
 const prefix=reply?.scope==='all'?'语音回复':'日常语音';
 const enabled=data.home?.voiceEnabled;
 const localVoice=wake?.engineLabel || (wake?.engine==='indextts25'?'IndexTTS 2.5':'CosyVoice 3');
 voice.textContent=typeof enabled!=='boolean'?'语音设置待读取':prefix+(enabled?'已开启':'已关闭');
 const parts=[];
 if(managed&&wake){
  if(wake.actions.includes('start-dsh'))parts.push('DSH（QQ 宿主）');
  if(wake.actions.includes('start-napcat'))parts.push('本机 QQ 客户端');
  if(wake.cosy&&wake.voice.includes('tts'))parts.push(localVoice+'（本机合成）');
  for(const id of wake.voice)if(id!=='tts'||!wake.cosy)parts.push(id==='tts'?'语音合成':'语音识别');
  for(const launcher of wake.launchers||[]){
   parts.push(launcher.label+' · '+(launcher.file||'未选启动器')+(launcher.available?'':'（检查路径）'));
  }
 }
 const list=$('#home-wake-list'),labels=parts.length?parts:[managed?'等待启动配置':'服务由外部宿主管理'];
 // Polling should leave focused controls and unchanged screen-reader text in place.
 if(list.textContent!==labels.join(''))list.replaceChildren(...labels.map(label=>{const li=document.createElement('li');li.textContent=label;return li;}));
 const note=$('#home-wake-note');
 let help='';
 if(!managed)help='请在管理它们的程序中启动。';
 else if(!wake||!wake.launchers)help='额外启动器设置暂时无法读取。';
 else if(!wake.actions.includes('start-napcat'))help='QQ 客户端由你单独启动。';
 else if(!connected)help='唤醒不会代你登录 QQ。';
 note.hidden=!help;note.textContent=help;
}
function renderStation(data,s){
 const {managed,host,stale,startQQ,localQQ,configure,code,idle,missing,voice}=serviceIssues(data,s);
 const qq=s.napcat.ready&&!host,voiceMissing=missing.length>0;
 const busy=data.job?.state==='running';
 const message=(selector,value)=>{const el=$(selector);if(el.textContent!==value)el.textContent=value;};
 const hint=stale?'请先确认 DSH 中的插件已启动，保留当前 QQ 登录和连接设置。':host?'先启动 DSH，再确认 QQ 连接。':
   qq?'已核对登录账号，可以收发 QQ 消息。':
   configure?'请检查是否已启用 QQ 连接并填写协议端地址。':
   code==='AUTH_FAILED'?'访问令牌未通过，请核对两端令牌。':
   code==='IDENTITY_MISMATCH'?'登录账号不符，请在协议端切换到配置的 QQ。':
   startQQ?'启动客户端并登录，等这里显示「QQ 身份已确认」。':
   '确认 QQ 已登录，再核对 OneBot 地址和访问令牌。';
 const voiceHint=!managed?'请在运行语音服务的程序中管理。':
   !voice.length?'请先在声音实验室接入语音引擎。':
   s.tts.localState==='host-offline'?'本机合成需要先启动 DSH。':
   missing.some(k=>s[k].process)?'正在等待服务响应。若持续未就绪，可尝试恢复语音。':
   s.tts.localState==='error'?'合成测试失败，请检查记录后再恢复语音。':
   voiceMissing?'点「启动语音」，等待所需服务就绪。':
   idle?'本机引擎会在需要说话时自动唤醒。':
   !data.home?.voiceEnabled?'语音回复已关闭，可在声音实验室开启。':'';
 message('#station-qq-note',hint);
 message('#station-voice-note',voiceHint);
 message('#station-host-note',!managed?'由外部程序管理。':stale?'DSH 已启动，尚未收到插件状态。刚启动请稍等，持续无更新时检查是否重复启动了同一部署，再关闭并重新启动 DSH。':host?'请先启动聊天宿主，再检查 QQ 和语音。':'负责聊天、记忆和 QQ 消息收发。');
 message('#service-state-napcat',host?'等待宿主':qq?'QQ 身份已确认':data.qqConnection?.configuration?.enabled===false?'已停用':'未连接');
 for(const key of ['tts','asr']){
  if(managed&&!voice.includes(key))message('#service-state-'+key,'未配置');
  else if(missing.includes(key)&&!s[key].process&&!s[key].engineLabel)message('#service-state-'+key,'未启动');
 }
 const checking=busy&&data.job.stage;
 const attention=host||!qq||voiceMissing;
 const lead=stale?'QQ 插件状态未更新':host?'DSH 未就绪':!qq?'QQ 未连接':voiceMissing?missing.length===2?'语音服务未就绪':missing[0]==='tts'?'语音合成未就绪':'语音识别未就绪':'QQ 已就绪';
 message('#station-lead',lead);
 message('#station-tip',checking||(!qq?(host?'先恢复聊天宿主，再核对 QQ 和语音。':'当前无法在 QQ 收发消息。'+(voiceMissing?'语音也需要检查。':'')):voiceMissing?'QQ 文字仍可正常收发，语音请看下方状态。':
   !managed?'本机服务由外部程序管理。':idle?'语音合成按需唤醒。':
   voice.length&&voice.every(k=>s[k].ready)?'QQ 身份已确认，已配置的语音服务均就绪。':'QQ 身份已确认。'));
 $('#station').dataset.state=checking?'busy':attention?'attention':'ready';
 for(const [name,needsHelp] of Object.entries({host:host||stale,qq:!qq&&!host&&!stale,voice:voiceMissing})){
  $('#station-'+name).dataset.attention=String(needsHelp);
 }
 $('#station-start-qq').hidden=!startQQ||host;
 $('#station-start-voice').hidden=!voice.length||voice.every(k=>s[k].ready);
 $('#station-voice-lab').hidden=managed&&voice.length>0&&data.home?.voiceEnabled;
}
function renderStatus(data){status=data;const r=data.runtime,s={...data.services},managed=data.managedServices!==false;if(data.qqConnection){const q=data.qqConnection;s.napcat={...s.napcat,ready:q.connection.ready,onebotConfigured:q.configuration.valid};document.dispatchEvent(new CustomEvent('social-onebot-status',{detail:q}));}if(typeof renderSocialState==='function')renderSocialState(r);
 if(data.home)data.home.asrEnabled=saved.asrEnabled;
 renderHome(data,s);
 const modelStatus=$('#global-model-status');
 if(modelStatus){const label=route=>route?.provider&&route.model?route.provider+'/'+route.model:'待选择';modelStatus.textContent=s.dsh.ready?'当前聊天：'+label(r.model)+'　后台：'+label(r.backgroundModel):'DSH 就绪后会显示当前模型';}
 const online=s.dsh.ready&&s.napcat.ready;
 $('#connection').dataset.state=managed?(online?'ready':'waiting'):'external';
 $('#connection').innerHTML='<i></i> '+(managed?(online?'QQ 已连接':s.dsh.ready?'QQ 未连接':'宿主未就绪'):'本机工作区 · 服务独立管理');$('#version').textContent=r.version==='—'?'—':'v'+r.version;
 const cards=$('#service-cards');
 cards.innerHTML=Object.entries(serviceMeta).map(([id,m])=>{
  const [c,t]=id==='napcat'&&managed&&!s.dsh.ready?['loading','等待宿主']:
   id==='napcat'&&s[id].onebotConfigured&&!s[id].ready?['loading','未连接']:
   serviceState(id,s[id]);
  return `<div class="service-card"><div class="service-icon ${m.tone}">${icons(m.icon)}</div><div class="service-copy"><h3>${id==='dsh'?'DSH · QQ 宿主':id==='tts'&&s.tts.engineLabel?esc(s.tts.engineLabel):m.name}</h3><span class="state ${c}"><i></i>${t}</span></div></div>`;}).join('');
 for(const id of Object.keys(serviceMeta)){
  const [tone,label]=serviceState(id,s[id]),state=$('#service-state-'+id);
  state.className='state '+tone;state.textContent=label;
 }
 renderStation(data,s);
 $('#voice-pill').textContent=!managed?'QQ 语音服务由本机管理':s.tts.engineLabel?serviceState('tts',s.tts)[1]:s.tts.ready?'QQ 语音服务已就绪':s.tts.process?'QQ 语音服务加载中':'QQ 语音服务未启动';
 document.dispatchEvent(new CustomEvent('companion-meal',{detail:online ? r.mealMotionUntil : 0}));
 $('#life-activity').textContent=r.life?.detail??r.life?.activity??'生活状态暂未载入';$('#life-detail').textContent=r.life?`${r.life.place} · 当地 ${r.life.localTime}${r.life.until?' · 持续至 '+r.life.until:''}`:'启动聊天后，这里会显示角色的日常。';
 $('#role-status').textContent=r.roleCard==='provided'?'已就位':'待载入';$('#turns').textContent=r.turns+' 回';$('#cache-ratio').textContent=Number.isFinite(r.usage.cacheHitRatio)?Math.round(r.usage.cacheHitRatio*100)+'%':'—';
 $('#mood-label').textContent=r.emotion?.feeling??(r.mood>.2?'有点雀跃':r.mood<-.15?'想缓一缓':'平和放松');$('#mood-fill').style.width=Math.round(50+(r.mood??0)*45)+'%';
 const failure=r.voiceFailure,map={TTS_MEMORY_PRESSURE:'当时系统内存或分页文件余量不足。',TTS_NATIVE_CRASH:'当时本机语音引擎进程崩溃。',TTS_UNAVAILABLE:'当时语音服务未启动，或尚未就绪。',TTS_TIMEOUT:'当时本机合成等待超时。',QQ_SEND_REJECTED:'当时QQ没有确认语音送达。',QQ_SEND_ERROR:'当时QQ发送接口异常。',TTS_NOT_READY:'语音参考或引擎配置尚未完成。'};
 $('#voice-error').innerHTML=failure?`<code>${esc(failure.code)}</code><p>${esc(map[failure.code]??'当时的语音请求未完成。')}</p><small>发生于 ${esc(new Date(failure.at).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong'}))} · 当前服务状态请看上方</small>`:'这一轮进程暂未记录语音回退。';
 $('#events').innerHTML=data.events.length?data.events.map(e=>`<div class="event ${esc(e.kind)}"><time>${formatTime(e.at)}</time><span>${esc(e.message)}</span></div>`).join(''):'控制台已连接。服务操作会显示在这里。';
 const job=data.job,banner=$('#job-banner');banner.classList.toggle('hidden',!job||(job.state==='done'&&(job.id!==requestedJob||location.hash==='#services')));banner.classList.toggle('error',job?.state==='error');if(job){$('#job-title').textContent=job.state==='running'?'服务操作进行中':job.state==='done'?'服务操作结束':'操作未完成';$('#job-stage').textContent=job.stage;}
 $$('[data-action]').forEach(e=>e.disabled=!managed||job?.state==='running'||(e.dataset.action==='start-napcat'&&!data.home?.wake?.actions?.includes('start-napcat'))||(['start-voice','restart-voice','stop-voice'].includes(e.dataset.action)&&data.home?.wake?.voice?.length===0));
}
async function poll(){
 if(loading)return;
 loading=true;
 try{renderStatus(await json('status'));return true;}
 catch{
  document.dispatchEvent(new CustomEvent('companion-meal',{detail:0}));
  $('#connection').dataset.state='waiting';
  $('#connection').textContent='控制台连接中断';
  $('#station').dataset.state='attention';
  $('#station-lead').textContent='控制台连接中断';
  $('#station-tip').textContent='暂时无法确认各服务状态，请刷新重试。';
  for(const el of $$('#service-details .state')){el.textContent='状态未知';el.className='state';}
  for(const el of $$('#service-details [data-action]'))el.disabled=true;
  for(const el of $$('#service-details [id$="-note"]'))el.textContent='';
  $('#home-qq-status').dataset.ready='false';
  $('#home-qq-status').textContent='状态更新中断';
  $('#home-reply-title').textContent='QQ 文字回复者 · 上次读取';
  $('#home-voice-status').textContent='语音状态未知';
  $('#service-cards').textContent='无法读取服务状态，请检查控制台连接。';
  $('#home-wake-note').hidden=false;
  $('#home-wake-note').textContent='连接恢复后将更新启动清单。';
  $('#home-wake').disabled=true;
  return false;
 }finally{loading=false;}
}
async function action(name){try{const result=await json('action',{action:name});requestedJob=result.job?.id;toast(name==='stop-dsh'?'正在关闭社交聊天进程…':'操作已开始，可在服务页查看进度。');await poll();}catch(e){toast(e.message);}}
function renderGallery(){const query=$('#meme-search').value.trim().toLowerCase(),items=memes.filter(e=>(e.caption+' '+e.tags.join(' ')+' '+e.name).toLowerCase().includes(query));$('#nav-memes').textContent=memes.filter(e=>e.enabled).length;$('#meme-total').textContent=memes.filter(e=>e.enabled).length;$('#gallery-count').textContent=items.length+' / '+memes.length+' 张';
 $('#gallery').innerHTML=items.length?items.map(e=>`<button class="meme-card ${e.enabled?'':'disabled'}" data-meme="${e.id}" title="${esc(e.caption)}"><img src="/meme/${e.id}" loading="lazy" alt="${esc(e.caption)}"><div class="meme-info"><strong>${esc(e.caption)}</strong><small>${e.enabled?'已启用':'已停用'} · ${esc(e.tags.slice(0,2).join(' / ')||e.type.toUpperCase())}</small></div></button>`).join(''):'<p class="muted">暂时没有匹配的表情，试试其他关键词或添加图片。</p>';
 $('#meme-preview').innerHTML=memes.filter(e=>e.enabled).slice(0,5).map(e=>`<img src="/meme/${e.id}" alt="${esc(e.caption)}" loading="lazy">`).join('');
}
async function scan(){try{memes=(await json('memes')).memes;renderGallery();}catch(e){toast(e.message);}}
function openMeme(id){selectedMeme=memes.find(e=>e.id===id);if(!selectedMeme)return;$('#meme-dialog-image').src='/meme/'+id;$('#meme-caption').value=selectedMeme.caption;$('#meme-tags').value=selectedMeme.tags.join('，');$('#meme-enabled').checked=selectedMeme.enabled;$('#meme-dialog').showModal();}
document.addEventListener('click',e=>{const view=e.target.closest('[data-view],[data-go]');if(view){e.preventDefault();go(view.dataset.view??view.dataset.go);
 if(view.dataset.go==='personality')showSocialPane(view.dataset.socialJump||'sea-targets');}const a=e.target.closest('[data-action]');if(a)action(a.dataset.action);const m=e.target.closest('[data-meme]');if(m)openMeme(m.dataset.meme,m);});
document.addEventListener('input',({target:input})=>{
 const name=input.dataset.setting;
 if(!name)return;
 const page=input.closest('.view');
 if(page)lastEditedSetting.set(page,input);
 draft[name]=input.type==='checkbox'?input.checked:input.type==='range'||input.type==='number'||name==='proactiveMax'?Number(input.value):input.value;
 for(const other of $$('[data-setting]')){
  if(other!==input&&other.dataset.setting===name){
   if(other.type==='checkbox')other.checked=draft[name];else other.value=draft[name];
  }
 }
 updateOutputs();dirty();
});
$('#save-settings').addEventListener('click',e=>save(pageChanges(),e.currentTarget));
$('#save-quiet').addEventListener('click',e=>save({quietHours:draft.quietHours},e.currentTarget));
$('#discard').addEventListener('click',e=>{
 const changes=pageChanges(),field=settingToResume(changes);
 for(const k of Object.keys(changes))draft[k]=saved[k];
 renderSettings();
 resumeSetting(field,e.currentTarget);
});
$('#refresh').addEventListener('click',async()=>{if(await poll())toast('状态已刷新');});
$('#services-refresh').addEventListener('click',async()=>{if(status?.managedServices)await action('inspect-services');else if(await poll())toast('状态已刷新');});
document.addEventListener('click',e=>{
 const link=e.target.closest('[data-service-target]');
 if(link){
  const target=document.getElementById(link.dataset.serviceTarget);
  const card=target?.closest('#service-details article');
  if(location.hash!=='#services')go('services');
  if(card){
   $('#service-details').prepend(card);
   target.focus({preventScroll:true});
   window.scrollTo({top:0,behavior:'instant'});
  }else focusConsoleControl(target);
 }
});
$('#meme-upload').addEventListener('change',async e=>{try{for(const file of e.target.files){if(file.size>8*1024*1024)throw new Error('每张图片最多8MB');const b64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});await json('memes/upload',{name:file.name,base64:b64});}await scan();toast('表情已加入收藏夹，可点开补充描述。');}catch(e){toast(e.message);}finally{e.target.value='';}});
async function init(){clock();$$('[data-setting]').forEach(e=>e.disabled=true);try{
 const session=await json('session');
 key=session.key;
 document.dispatchEvent(new CustomEvent('companion-presentation',{detail:session.guide}));
 saved=(await json('settings')).settings;draft={...saved};renderSettings();go(location.hash.slice(1)||'home');await Promise.all([poll(),scan()]);setInterval(()=>{if(!document.hidden)void poll();},6000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)void poll();});setInterval(clock,30000);}catch(e){toast('控制台未连接，请用本地启动入口打开。');}}
document.addEventListener('DOMContentLoaded',init,{once:true});
