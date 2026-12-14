labels.global='全局设置';
let globalSettingsData=null,globalSettingsPending=null;
function browserShareStatus(view){
 const {webShare,availability,controls}=view;
 if(!controls.browserShareEnabled)return '网页选页共享已关闭。';
 if(view.connection?.dshReady&&view.connection.qqReady===false&&['offline','unknown'].includes(webShare?.status))return '先在「服务与诊断」开启 QQ · OneBot，并核对角色账号。';
 if(availability==='offline')return 'DSH 未就绪。';
 if(webShare?.status==='offline')return 'DSH 未就绪。';
 if(availability==='awaiting-settings'||!view.reportedApplied)return '等待 DSH 确认网页选页共享设置。';
 if(webShare?.status==='active'){
  const expires=new Date(webShare.expiresAt);
  const format=date=>date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Hong_Kong'});
  if(expires.getTime()>Date.now()){
   const liveExpires=new Date(webShare.live?.expiresAt??0);
   const live=liveExpires.getTime()>Date.now()?(webShare.live.navigating?' 正在切换陪读页面，旧画面已停止使用。':' 连续陪读已开启，到 '+format(liveExpires)+'。QQ 私聊可直接问这页。'):'';
   return '当前授权 '+webShare.count+' 页，最晚到 '+format(expires)+'。'+live;
  }
  return '等待本人在扩展中选页。';
 }
 return {
  disabled:'等待 DSH 启用网页选页共享。',
  unpaired:'尚未配对本机扩展。请按使用手册注册 Windows 浏览器桥接。',
  ready:'等待本人在扩展中选页。',
  error:'本机网页共享暂不可用。'
 }[webShare?.status]??'等待网页共享状态。';
}
function renderGlobalSettings(){const d=globalSettingsData;if(!d)return;const b=d.budget; const cp=d.compaction;const wr=d.webReading??{};$('#global-reading-note').textContent='本次运行的网页读取：正文 '+(wr.content??0)+' 次、部分内容 '+(wr.partial??0)+' 次、未取得正文 '+((wr.frame??0)+(wr.empty??0))+' 次。按当前问题选读；重启后重新统计，取得正文不代表已理解。';$('#global-compaction-note').textContent=cp?.threshold?'会话压缩：约 '+cp.threshold+' token 时检查，保留约 '+cp.retain+' token 的近期原文；这是上下文整理，与联网次数和共享后台分别计算。':'会话压缩由程序管理，与联网次数和共享后台分别计算。';
 const shareStatus=$('#global-browser-share-status');
 if(shareStatus){
  const receipt=d.webShareReply;
  const result={
   sent:'网页回复已发到 QQ',unavailable:'共享编号已失效或未提交',
   failed:'共享资料读取失败',revoked:'共享已撤销',unconfirmed:'QQ 未确认送达',
   cancelled:'共享回复已取消',busy:'聊天队列已满',
  }[receipt?.status];
  const entry=receipt?.entry==='direct'?'直接问这页 · ':receipt?.entry==='number'?'编号提问 · ':'';
  const age=receipt?.latestImageAgeMs;
  const imageNotice={off:'本次未开启截图',text_only:'本次只分享了文字',pending:'截图尚未同步',stale:'截图已过时，本轮未使用',unavailable:'截图未能载入，本轮按文字回答'}[receipt?.visualStatus];
  const material=receipt?.images>0?'（附 '+receipt.images+' 张截图'+(Number.isFinite(age)?'，送入时距最近一张同步约 '+Math.round(age/1000)+' 秒':'')+'）'
   :receipt?.images===0?'（'+(imageNotice??'未附截图')+'）':'';
  const notice=result&&d.availability!=='offline'
   ? ' 最近一次 '+new Date(receipt.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Hong_Kong'})+' '+entry+result+material+'。'
   : '';
  const companion=d.webShareCompanion;
  const companionResult={sent:'已发出',failed:'未能完成',cancelled:'已取消',revoked:'页面已撤销',unconfirmed:'未确认送达',skipped:'这次没有开口'}[companion?.status];
  const stage={prepare:'准备资料',image:'准备截图',model:'生成回答',reply:'整理回答',delivery:'发送',timeout:'等待超时',cancelled:'已取消'}[companion?.failureStage];
  const companionNotice=companionResult&&d.availability!=='offline'?' 最近一次主动陪读：'+companionResult+(stage?'（'+stage+'）':'')+'。':'';
  shareStatus.textContent=browserShareStatus(d)+notice+companionNotice;
 }
 $('#global-applied').textContent=d.availability==='offline'?'DSH 未就绪 · 显示已保存设置':d.applied?'DSH 已确认 '+d.globalKeys.length+' 项全局设置':'已保存，等待 DSH 确认';
 $('#global-background-usage').innerHTML=[['共享后台 · 最近60分钟',b.hour],['共享后台 · 今日',b.day]].map(([name,v])=>'<div class="usage-line"><span>'+esc(name)+'</span><strong>'+Number(v.used)+' / '+Number(v.limit)+' 次</strong></div>').join('')+'<p class="muted">按已保存配置统计，普通主聊天不占这两个后台额度。共享额度有余量时，各功能的专用额度仍需分别满足。</p>';
 const names={'life-details':'日程细化','life-short':'短期生活摘要','life-long':'长期生活摘要',lurking:'潜水整理',relay:'转达审核',video:'视频理解','video-choice':'自主选片','meme-review':'表情理解'};
 $('#global-background-history').innerHTML=Object.entries(d.usage).map(([kind,u])=>'<div class="usage-line"><span>'+esc(names[kind]??'其他后台整理')+'</span><small>'+u.calls+' 次 · 输入 '+u.inputTokens+' / 输出 '+u.outputTokens+' / 缓存 '+u.cacheReadTokens+'</small></div>').join('')||'<p class="muted">尚无后台调用记录。</p>';
}
function loadGlobalSettings(){if(globalSettingsPending)return globalSettingsPending;globalSettingsPending=(async()=>{try{globalSettingsData=await json('global-settings');renderGlobalSettings();}catch(e){$('#global-applied').textContent='刷新未完成，保留已读取内容';toast(e.message);}finally{globalSettingsPending=null;}})();return globalSettingsPending;}
function focusConsoleControl(input){
 if(input?.id==='global-quiet')input=quietEditorTarget();
 if(!input)return false;
 for(let el=input.parentElement;el;el=el.parentElement){
  if(el.hasAttribute?.("data-social-pane"))showSocialPane(el.id);
  if(el.dataset?.agentPane)window.agentConnections.open(el.dataset.agentPane);
  if(el.tagName==='DETAILS')el.open=true;
 }
 input.scrollIntoView({block:'center',behavior:'instant'});
 if(input.disabled || !input.getClientRects().length)return false;
 input.focus({preventScroll:true});
 return document.activeElement===input;
}
async function openSettingEditor(key){
 if(!globalSettingsData)await loadGlobalSettings();const owner=globalSettingsData?.owners[key];if(!owner){toast('这项设置没有可用入口');return;}
 if(!document.getElementById('view-'+owner)?.classList.contains('active'))go(owner);
 const input=document.querySelector('#view-'+owner+' [data-setting="'+key+'"]');
 if(!focusConsoleControl(input))toast('请在'+labels[owner]+'中查看这项设置');
}
function waitForInitialSettings(signal){
 return new Promise(resolve=>{
  function finish(){
   clearTimeout(timeout);
   document.removeEventListener('social-settings-rendered',finish);
   signal?.removeEventListener('abort',finish);
   resolve();
  }
  const timeout=setTimeout(finish,3000);
  document.addEventListener('social-settings-rendered',finish,{once:true});
  signal?.addEventListener('abort',finish,{once:true});
  if(signal?.aborted)finish();
 });
}
async function openCompanionGuideTarget(id,signal){
 const knowledge=window.CompanionKnowledge;
 const revision=document.getElementById('companion-guide')?.dataset.companionKnowledge;
 if(!knowledge || String(knowledge.revision)!==revision || signal?.aborted || document.querySelector('dialog[open]'))return false;
 const entry=knowledge.get(id);
 if(!entry || !Object.hasOwn(labels,entry.page))return false;
 const page=document.getElementById('view-'+entry.page);
 const key=entry.target.setting;
 if(!page || (key && globalSettingsData && globalSettingsData.owners[key]!==entry.page))return false;
 if(!page.classList.contains('active'))await go(entry.page);
 if(entry.page==='voice' && !key && window.voiceLab?.pending)await window.voiceLab.pending;
 if(entry.page==='agents')await window.agentConnections?.ready();
 // The guide can open after /session while /settings is still in flight.
 // Wait for the existing bootstrap so its first render enables the real control.
 if(key && !Object.hasOwn(saved,key) && page.querySelector('[data-setting="'+CSS.escape(key)+'"]')?.disabled)
  await waitForInitialSettings(signal);
 if(signal?.aborted || !page.classList.contains('active') || document.querySelector('dialog[open]'))return false;
 const input=key ? page.querySelector('[data-setting="'+CSS.escape(key)+'"]') : document.getElementById(entry.target.id);
 if(!input || !page.contains(input))return false;
 return focusConsoleControl(input);
}
document.addEventListener('click',e=>{const link=e.target.closest('[data-setting-link]');if(link){e.preventDefault();void openSettingEditor(link.dataset.settingLink);}});
$('#refresh-global').addEventListener('click',loadGlobalSettings);
setInterval(()=>{if($('#view-global').classList.contains('active'))void loadGlobalSettings();},10000);
document.addEventListener('social-view-changed',({detail:view})=>{if(view==='global')void loadGlobalSettings();});

// Keep one stored value. Time pickers and the bulk editor both edit the same draft.
function quietPreview(raw){
 const rows=raw.split(',').map(x=>x.trim().split('-'));
 const valid=raw.length<=80&&rows.every(pair=>pair.length===2&&pair.every(t=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)));
 if(!valid)return null;
 const minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
 const ranges=[];
 for(const [start,end] of rows){
  const a=minutes(start),b=minutes(end);
  if(a<b)ranges.push([a,b]);
  if(a>b){ranges.push([a,1440]);if(b)ranges.push([0,b]);}
 }
 const merged=[];
 for(const [a,b] of ranges.sort((x,y)=>x[0]-y[0])){
  const last=merged.at(-1);
  if(last&&a<=last[1])last[1]=Math.max(last[1],b);
  else merged.push([a,b]);
 }
 return {rows,merged,total:merged.reduce((n,[a,b])=>n+b-a,0)};
}
function setQuietDraft(value){
 const field=$('#global-quiet');
 field.value=value;
 field.dispatchEvent(new Event('input',{bubbles:true}));
}
function quietEditorTarget(){
 return !$('#quiet-raw').hidden?$('#global-quiet'):$('#quiet-start');
}
function renderQuietEditor(){
 const field=$('#global-quiet'),raw=draft.quietHours;
 if(raw===undefined)return;
 const preview=quietPreview(raw),changed=raw!==saved.quietHours;
 const wrap=$('#quiet-periods'),batch=!$('#quiet-raw').hidden;
 const parts=raw.split(',').map(pair=>pair.trim().split('-'));
 if(!batch&&wrap.childElementCount!==parts.length){
  wrap.replaceChildren(...parts.map((_,i)=>{
   const el=document.createElement('div');
   el.className='quiet-row';
   const suffix=i?'-'+i:'';
   el.innerHTML='<label>开始<input type="time" required id="quiet-start'+suffix+'" aria-label="时段 '+(i+1)+' 开始"></label>'+
    '<label>结束 <small></small><input type="time" required id="quiet-end'+suffix+'" aria-label="时段 '+(i+1)+' 结束"></label>'+
    (parts.length>1?'<button type="button" aria-label="移除时段 '+(i+1)+'">移除</button>':'');
   el.querySelector('button')?.addEventListener('click',()=>{
    setQuietDraft(draft.quietHours.split(',').filter((_,j)=>j!==i).join(','));
    wrap.children[Math.min(i,wrap.childElementCount-1)].querySelector('input').focus();
   });
   return el;
  }));
 }
 if(!batch)parts.forEach(([a,b],i)=>{
  const el=wrap.children[i];
  const [start,end]=el.querySelectorAll('input');
  if(start.value!==a)start.value=a;
  if(end.value!==b)end.value=b;
  el.querySelector('small').textContent=a&&b&&a>b?'次日':'';
 });
 const equal=preview?.rows.some(([a,b])=>a===b);
 $('#quiet-warning').textContent=!preview?(batch?'请按 22:30-07:30 填写，用英文逗号分隔，最多 6 段。':'请补全开始和结束时间。'):
  preview.total===1440?'当前选择覆盖全天，每天都会跳过手账通知。':
  equal?'开始与结束相同的时段不生效。':'';
 $('#quiet-length').textContent=preview?'共 '+Math.floor(preview.total/60)+' 小时'+(preview.total%60?' '+preview.total%60+' 分钟':''):'时间待补全';
 $('#quiet-track').replaceChildren(...(preview?.merged??[]).map(([a,b])=>{
  const band=document.createElement('i');
  band.style.left=a/14.4+'%';band.style.width=(b-a)/14.4+'%';return band;
 }));
 $('#quiet-batch').disabled=!preview;
 $('#quiet-add').disabled=!preview||parts.length>=6;
 $('#undo-quiet').hidden=!changed;
 $('#undo-quiet').disabled=settingsSaving;
 $('#save-quiet').disabled=settingsSaving||!changed||!preview;
 $('#quiet-receipt').dataset.changed=String(changed);
 $('#quiet-receipt').textContent='已保存 · '+saved.quietHours+(changed?'　修改待保存':'');
}
$('#quiet-periods').addEventListener('input',()=>{
 setQuietDraft([...$('#quiet-periods').children].map(el=>[...el.querySelectorAll('input')].map(x=>x.value).join('-')).join(','));
});
$('#quiet-add').addEventListener('click',()=>{
 setQuietDraft(draft.quietHours+',-');
 $('#quiet-periods').lastElementChild.querySelector('input').focus();
});
$('#quiet-batch').addEventListener('click',()=>{
 const batch=$('#quiet-raw').hidden;
 $('#quiet-raw').hidden=!batch;
 $('#quiet-periods').hidden=$('#quiet-add').hidden=batch;
 $('#quiet-batch').setAttribute('aria-expanded',String(batch));
 $('#quiet-batch').textContent=batch?'分段选择':'批量填写';
 renderQuietEditor();quietEditorTarget().focus();
});
$('#undo-quiet').addEventListener('click',()=>{
 setQuietDraft(saved.quietHours);quietEditorTarget().focus();
});
