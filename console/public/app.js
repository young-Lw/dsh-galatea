const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const icons=(name,cls='')=>`<svg class="${cls}" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let key='',saved={},draft={},status=null,memes=[],selectedMeme=null,toastTimer,loading=false;
let identity={botAliases:[],ownerAliases:[]};
const labels=Object.fromEntries($$('nav [data-view]').map(button=>[button.dataset.view,button.title]));
const serviceMeta={dsh:{name:'DSH 聊天',icon:'persona',tone:'',detail:'角色的会话宿主',actions:[['start-dsh','启动 DSH'],['stop-dsh','关闭 DSH']]},napcat:{name:'QQ · OneBot',icon:'spark',tone:'lilac',detail:'插件内置连接；Desktop 仅负责本机 QQ 登录',actions:[['start-napcat','启动本机 QQ 客户端']]},tts:{name:'语音合成',icon:'mic',tone:'mint',detail:'文字转语音',actions:[['start-voice','启动语音'],['restart-voice','恢复语音']]},asr:{name:'语音识别',icon:'pulse',tone:'peach',detail:'语音转文字',actions:[['start-voice','启动识别'],['stop-voice','关闭语音服务']]}};
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').classList.remove('hidden');toastTimer=setTimeout(()=>$('#toast').classList.add('hidden'),4500);}
async function api(route,body,signal){const response=await fetch('/api/'+route,body===undefined?{signal}:{method:'POST',headers:{'content-type':'application/json','x-console-key':key},body:JSON.stringify(body),signal});if(!response.ok){let m;try{m=(await response.json()).error;}catch{}throw new Error(m||'连接未完成，请重试');}return response;}
async function json(route,body,signal){return(await api(route,body,signal)).json();}
function go(view) {
 if (!Object.hasOwn(labels,view)) return;
 $$('.view').forEach(e=>e.classList.toggle('active',e.id==='view-'+view));
 $$('nav [data-view]').forEach(button=>{
  const active=button.dataset.view===view;
  button.classList.toggle('active',active);
  if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
 });
 $('#page-name').textContent=labels[view];
 history.replaceState(null,'','#'+view);
 window.scrollTo({top:0,behavior:'instant'});
 document.dispatchEvent(new CustomEvent('social-view-changed',{detail:view}));
 if(view==='planner')return window.plannerHandbook?.activate();
 if(view==='voice')return window.voiceLab?.activate();
}
window.addEventListener('hashchange',()=>go(location.hash.slice(1)||'home'));
function formatTime(s){return s?new Date(s).toLocaleTimeString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';}
function clock(){const avatar=$('.owner-avatar');if(avatar)avatar.textContent=(identity.ownerAliases[0]||'用户').slice(0,2);const now=new Date(),h=+now.toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit'});$('#clock').textContent=now.toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',month:'long',day:'numeric',weekday:'long',hour:'2-digit',minute:'2-digit'});$('#greeting').innerHTML=(h<11?'早上好':h<14?'中午好':h<18?'下午好':'晚上好')+'，'+esc(identity.ownerAliases[0]||'用户')+' <span>'+(h<18?'☀':'☾')+'</span>';}
function updateOutputs(){$$('[data-output]').forEach(e=>{const n=e.dataset.output;e.textContent=n==='ttsSpeed'?Number(draft[n]).toFixed(2)+'×':(Number(draft[n])*100).toFixed(n==='voiceChance'?1:0)+'%';});}
function renderSettings(){for(const e of $$('[data-setting]')){const v=draft[e.dataset.setting];if(e.type==='checkbox')e.checked=Boolean(v);else e.value=v??'';e.disabled=false;}updateOutputs();dirty();document.dispatchEvent(new Event('social-settings-rendered'));}
function dirty(){const yes=JSON.stringify(saved)!==JSON.stringify(draft);$('#savebar').classList.toggle('hidden',!yes);}
async function save(){const button=$('#save-settings');button.disabled=true;try{const result=await json('settings',draft);saved=result.settings;draft={...saved};renderSettings();if(location.hash==='#planner')window.plannerHandbook?.activate();toast(status?.managedServices===false?'设置已保存到本机数据。':'设置已保存，聊天程序约3秒自动接入。');}catch(e){toast(e.message);}finally{button.disabled=false;}}
function serviceState(id,s){if(id==='napcat'&&s.onebotConfigured){if(s.ready)return['ready','QQ 身份已确认'];return['loading','QQ 连接待就绪'];}if(s.managed===false)return['','未接入控制台'];if(s.ready)return['ready','已就绪'];if(id==='napcat'&&s.portOpen)return['loading','端口可连 · 账号待确认'];if(id==='napcat'&&s.desktop)return['loading','Desktop 已开 · QQ 未连'];if(s.process)return['loading','加载中 / 未响应'];return['','未启动'];}
function renderStatus(data){status=data;const r=data.runtime,s={...data.services},managed=data.managedServices!==false;if(data.qqConnection){const q=data.qqConnection;s.napcat={...s.napcat,ready:q.connection.ready,onebotConfigured:q.configuration.valid};document.dispatchEvent(new CustomEvent('social-onebot-status',{detail:q}));}if(typeof renderSocialState==='function')renderSocialState(r);
 const modelStatus=$('#global-model-status');
 if(modelStatus){const label=route=>route?.provider&&route.model?route.provider+'/'+route.model:'待选择';modelStatus.textContent=s.dsh.ready?'当前聊天：'+label(r.model)+'　后台：'+label(r.backgroundModel):'DSH 就绪后会显示当前模型';}
 const online=s.dsh.ready&&s.napcat.ready;$('#connection').innerHTML='<i></i> '+(managed?(online?'小世界在线':'部分服务待就绪'):'本机工作区 · 服务独立管理');$('#version').textContent=r.version==='—'?'—':'v'+r.version;
 $('#service-cards').innerHTML=Object.entries(serviceMeta).map(([id,m])=>{const[c,t]=serviceState(id,s[id]);return `<div class="service-card"><div class="service-icon ${m.tone}">${icons(m.icon)}</div><div class="service-copy"><h3>${m.name}</h3><span class="state ${c}"><i></i>${t}</span></div><span class="service-mini-dot">↗</span></div>`;}).join('');
 $('#service-details').innerHTML=Object.entries(serviceMeta).map(([id,m])=>{const[c,t]=serviceState(id,s[id]);return `<article class="panel"><div class="service-icon ${m.tone}">${icons(m.icon)}</div><h3>${m.name}</h3><p>${m.detail}</p><span class="state ${c}"><i></i>${t}</span>${m.actions.map(([a,l])=>`<button class="button ${a.startsWith('stop')?'ghost':'secondary'} small" data-action="${a}">${l}</button>`).join('')}</article>`;}).join('');
 $('#voice-pill').textContent=!managed?'QQ 语音服务由本机管理':s.tts.ready?'QQ 语音服务已就绪':s.tts.process?'QQ 语音服务加载中':'QQ 语音服务未启动';
 document.dispatchEvent(new CustomEvent('companion-meal',{detail:online ? r.mealMotionUntil : 0}));
 $('#life-activity').textContent=r.life?.detail??r.life?.activity??'生活状态暂未载入';$('#life-detail').textContent=r.life?`${r.life.place} · 当地 ${r.life.localTime}${r.life.until?' · 持续至 '+r.life.until:''}`:'启动聊天后，这里会显示角色的日常。';
 $('#role-status').textContent=r.roleCard==='provided'?'已就位':'待载入';$('#turns').textContent=r.turns+' 回';$('#cache-ratio').textContent=Number.isFinite(r.usage.cacheHitRatio)?Math.round(r.usage.cacheHitRatio*100)+'%':'—';
 $('#mood-label').textContent=r.emotion?.feeling??(r.mood>.2?'有点雀跃':r.mood<-.15?'想缓一缓':'平和放松');$('#mood-fill').style.width=Math.round(50+(r.mood??0)*45)+'%';
 const failure=r.voiceFailure,map={TTS_UNAVAILABLE:'当时语音服务未启动，或尚未就绪。',TTS_TIMEOUT:'当时本机合成等待超时。',QQ_SEND_REJECTED:'当时QQ没有确认语音送达。',QQ_SEND_ERROR:'当时QQ发送接口异常。',TTS_NOT_READY:'语音参考或引擎配置尚未完成。'};
 $('#voice-error').innerHTML=failure?`<code>${esc(failure.code)}</code><p>${esc(map[failure.code]??'当时的语音请求未完成。')}</p><small>发生于 ${esc(new Date(failure.at).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong'}))} · 当前服务状态请看上方</small>`:'这一轮进程暂未记录语音回退。';
 $('#events').innerHTML=data.events.length?data.events.map(e=>`<div class="event ${esc(e.kind)}"><time>${formatTime(e.at)}</time><span>${esc(e.message)}</span></div>`).join(''):'控制台已连接。服务操作会显示在这里。';
 const job=data.job,banner=$('#job-banner');banner.classList.toggle('hidden',!job||job.state==='done');banner.classList.toggle('error',job?.state==='error');if(job){$('#job-title').textContent=job.state==='running'?'给小世界一点准备时间':'操作未完成';$('#job-stage').textContent=job.stage;}
 $$('[data-action]').forEach(e=>e.disabled=!managed||job?.state==='running');
}
async function poll(){if(loading)return;loading=true;try{renderStatus(await json('status'));}catch{document.dispatchEvent(new CustomEvent('companion-meal',{detail:0}));$('#connection').textContent='控制台连接中断';}finally{loading=false;}}
async function action(name){try{const result=await json('action',{action:name});toast(name==='stop-dsh'?'正在关闭社交聊天进程…':'操作已开始，可在服务页查看进度。');await poll();}catch(e){toast(e.message);}}
function renderGallery(){const query=$('#meme-search').value.trim().toLowerCase(),items=memes.filter(e=>(e.caption+' '+e.tags.join(' ')+' '+e.name).toLowerCase().includes(query));$('#nav-memes').textContent=memes.filter(e=>e.enabled).length;$('#meme-total').textContent=memes.filter(e=>e.enabled).length;$('#gallery-count').textContent=items.length+' / '+memes.length+' 张';
 $('#gallery').innerHTML=items.length?items.map(e=>`<button class="meme-card ${e.enabled?'':'disabled'}" data-meme="${e.id}" title="${esc(e.caption)}"><img src="/meme/${e.id}" loading="lazy" alt="${esc(e.caption)}"><div class="meme-info"><strong>${esc(e.caption)}</strong><small>${e.enabled?'已启用':'已停用'} · ${esc(e.tags.slice(0,2).join(' / ')||e.type.toUpperCase())}</small></div></button>`).join(''):'<p class="muted">暂时没有匹配的表情，试试其他关键词或添加图片。</p>';
 $('#meme-preview').innerHTML=memes.filter(e=>e.enabled).slice(0,5).map(e=>`<img src="/meme/${e.id}" alt="${esc(e.caption)}" loading="lazy">`).join('');
}
async function scan(){try{memes=(await json('memes')).memes;renderGallery();}catch(e){toast(e.message);}}
function openMeme(id){selectedMeme=memes.find(e=>e.id===id);if(!selectedMeme)return;$('#meme-dialog-image').src='/meme/'+id;$('#meme-caption').value=selectedMeme.caption;$('#meme-tags').value=selectedMeme.tags.join('，');$('#meme-enabled').checked=selectedMeme.enabled;$('#meme-dialog').showModal();}
document.addEventListener('click',e=>{const view=e.target.closest('[data-view],[data-go]');if(view){e.preventDefault();go(view.dataset.view??view.dataset.go);}const a=e.target.closest('[data-action]');if(a)action(a.dataset.action);const m=e.target.closest('[data-meme]');if(m)openMeme(m.dataset.meme);});
document.addEventListener('input',e=>{if(!e.target.dataset.setting)return;const input=e.target,name=input.dataset.setting;draft[name]=input.type==='checkbox'?input.checked:input.type==='range'||input.type==='number'||name==='proactiveMax'?Number(input.value):input.value;for(const other of $$('[data-setting]'))if(other!==input&&other.dataset.setting===name){if(other.type==='checkbox')other.checked=draft[name];else other.value=draft[name];}updateOutputs();dirty();});
$('#save-settings').addEventListener('click',save);$('#discard').addEventListener('click',()=>{draft={...saved};renderSettings();});$('#refresh').addEventListener('click',async()=>{await poll();toast('状态已刷新');});
$('#meme-upload').addEventListener('change',async e=>{try{for(const file of e.target.files){if(file.size>8*1024*1024)throw new Error('每张图片最多8MB');const b64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});await json('memes/upload',{name:file.name,base64:b64});}await scan();toast('表情已加入收藏夹，可点开补充描述。');}catch(e){toast(e.message);}finally{e.target.value='';}});
async function init(){clock();$$('[data-setting]').forEach(e=>e.disabled=true);try{
 const session=await json('session');
 key=session.key;
 document.dispatchEvent(new CustomEvent('companion-presentation',{detail:session.guide}));
 saved=(await json('settings')).settings;draft={...saved};renderSettings();go(location.hash.slice(1)||'home');await Promise.all([poll(),scan()]);setInterval(poll,6000);setInterval(clock,30000);}catch(e){toast('控制台未连接，请用本地启动入口打开。');}}
document.addEventListener('DOMContentLoaded',init,{once:true});
