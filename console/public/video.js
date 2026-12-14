let videoSelectionStatus=null;
function renderVideoSelectionAck(){
 const box=$('#video-selection-ack');if(!box)return;const d=videoSelectionStatus,keys=['videoInterestSelection','videoExploreRatio','videoResumeEnabled','videoCrossPartEnabled'];
 const unsaved=keys.some(k=>Object.hasOwn(saved,k)&&draft[k]!==saved[k]);
 const resume=$('#video-resume-state'),r=d?.resumeTracking;if(resume)resume.textContent=!r?'续看状态尚未确认':r.blocked?'续看记录暂时无法核对，保留原件；新的续看已暂停':(!r.enabled?'续看已暂停，已有证据保留':'可续接的小项目 '+r.candidates+' 个 · 相邻分P候选 '+(Number.isSafeInteger(r.crossPartCandidates)&&r.crossPartCandidates>=0?r.crossPartCandidates:'待确认')+' 个 · 已有同分P证据 '+r.tracks+' 份')+'；候选尚未观看，处理范围不代表看完整部作品';
 const matches=d?.selectionSettings&&d.selectionSettings.enabled===draft.videoInterestSelection&&d.selectionSettings.exploreRatio===draft.videoExploreRatio&&d.selectionSettings.resumeEnabled===draft.videoResumeEnabled&&d.selectionSettings.crossPartEnabled===draft.videoCrossPartEnabled;
 box.textContent=unsaved?'新的选片调整尚未保存':d?.selectionAvailability==='offline'?'聊天服务未运行，启动后会接入选片设置':d?.selectionApplied&&matches?'运行端已确认当前选片设置':'设置已保存后，等待运行端确认';
}
document.addEventListener('input',e=>{if(['videoInterestSelection','videoExploreRatio','videoResumeEnabled','videoCrossPartEnabled'].includes(e.target.dataset.setting))renderVideoSelectionAck();});
document.addEventListener('social-settings-rendered',renderVideoSelectionAck);
labels.video='视频小窗';
const videoStates={queued:'排队中',processing:'处理中',done:'已完成',failed:'处理失败',cancelled:'已取消',interrupted:'已中断'};
const videoDeliveries={
 sent:'已回复原会话','not-sent':'未发送',pending:'等待回信',dispatching:'等待原会话回复',
 stale:'已过时，停止补发',uncertain:'回执不确定，停止重发',none:'仅记入生活',
 'no-retry':'中断后停止补发',cancelled:'已取消发送','scope-disabled':'该会话已停用',
 'source-unavailable':'找不到原消息','stale-reading':'阅读依据已更新',
 'failed-no-retry':'发送未完成，停止重发','superseded-purpose':'由新委托接替',
};
const videoTranscripts={
 'bilibili-subtitles':'站方字幕','local-paraformer-asr':'本地中文转写',
 'local-sensevoice-asr':'本地多语转写',none:'未取得可用文稿',
};
const videoErrors={VIDEO_NEEDS_RANGE:'视频较长，请在QQ里指定起止片段',VIDEO_STREAM_UNAVAILABLE:'没有取得可用播放流',VIDEO_NETWORK_FAILED:'网络暂未连接',VIDEO_MODEL_BUDGET:'每日视频理解调用次数已用完',VIDEO_BACKGROUND_BUDGET:'共享后台调用受到限制；与视频时长无关',BACKGROUND_BUDGET_OR_BACKOFF:'后台预算或退避中',VIDEO_HTTP_412:'站方暂时限流',VIDEO_PROCESS_CANCELLED:'任务超时或已取消',VIDEO_NO_BODY_EVIDENCE:'未取得正文证据',VIDEO_AUTO_LIMIT:'自主观看预算已到上限',VIDEO_EVIDENCE_IDENTITY_CHANGED:'视频身份或处理范围已改变，旧证据保留但不混用',VIDEO_EVIDENCE_STATE_INVALID:'已有证据记录暂时无法核对，已停止追加并保留原件',VIDEO_READING_STALE:'阅读目的或更正依据已变化，旧任务不补发'};
const videoStages={material:'取得字幕与视频', 'audio-download':'取得音轨','audio-decode':'准备音频','vad-asr':'检测人声与转写','scene-selection':'选择代表时刻','overview-frames':'制作九宫格概览','detail-frames':'精读原帧','model-reading':'理解当前证据',finished:'处理结束'};
const audioStates={subtitles:'已有站方字幕',transcribed:'本地转写完成','no-speech':'未检测到足够人声','speech-unrecognized':'检测到人声，未取得可靠文字',failed:'音频处理失败',disabled:'本地转写已关闭','not-configured':'未配置本地转写','audio-download':'正在取得音轨','audio-decode':'正在准备音频','vad-asr':'正在检测与转写'};
const videoLimitNames={backgroundHourlyCalls:'共享后台每小时调用上限',backgroundDailyCalls:'共享后台每日调用上限',videoModelCalls:'每日视频理解调用次数'};
const videoLimitReasons={
 'shared-hourly':'共享后台最近60分钟用量已满',
 'shared-daily':'共享后台今日用量已满',
 'video-daily':'视频理解今日调用次数已满',
 backoff:'上次处理失败，后台正在冷却',
 closed:'后台已停止',
};
function videoQuota(f){
 if(!['VIDEO_BACKGROUND_BUDGET','VIDEO_MODEL_BUDGET'].includes(f?.code))return null;
 const b=f.boundary;
 const key=Object.hasOwn(videoLimitNames,b?.settingKey)?b.settingKey:
   f.code==='VIDEO_MODEL_BUDGET'?'videoModelCalls':null;
 const reason=Object.hasOwn(videoLimitReasons,b?.reason)?videoLimitReasons[b.reason]:null;
 const usage=Number.isFinite(b?.limit)&&Number.isFinite(b.used)?`当时 ${b.used} / ${b.limit} 次`:'';
 return {key,reason,usage};
}
function videoLimitHTML(f){
 const quota=videoQuota(f);
 if(!quota)return '';
 const {key,reason,usage}=quota,b=f.boundary;
 const retry=b?.retryAt?`<p>当时预计 ${esc(videoWhen(b.retryAt))} 后可再检查，仍受其他限制。</p>`:'';
 const info=reason?'':`<p>旧任务未记录具体限制。${esc(usage)}</p>`;
 const link=b?.reason==='backoff'?'<p class="muted">冷却期间提高次数也不会立即放行，不自动重跑。</p>':
   `<button type="button" class="button ghost" data-video-limit="${key??'backgroundHourlyCalls'}">${key?'查看'+esc(videoLimitNames[key]):'查看共享限制'}</button>`;
 const e=f.evidence;
 const progress=e?.sampledFrames?`<p class="muted">已取得 ${Number(e.sampledFrames)} 个采样时刻${['transcribed','subtitles'].includes(e.audio)?'和可用文稿':''}，${e.understood?'已有部分理解结果。':'还没有得到理解结果。'}</p>`:'';
 return info+retry+progress+link;
}
function videoBudgetHTML(d){if(!d.budgets)return'';const b=d.budgets;return '<h3>视频专用用量</h3>'+[['视频理解调用 · 今日',b.videoDaily],['视频任务 · 今日',b.tasksDaily],['视频任务 · 最近60分钟（固定上限）',b.tasksHour]].map(([name,v])=>'<div class="usage-line"><span>'+esc(name)+'</span><small>'+Number(v.used)+' / '+Number(v.limit)+' 次</small></div>').join('')+'<p class="muted">还需满足全局共享后台额度；首次理解和每轮精读各占一次调用。下面是视频累计用量。</p><button type="button" class="button ghost" data-setting-link="backgroundHourlyCalls">查看全局共享额度</button>';}
function videoEvidenceHTML(j){const e=j.evidenceState;if(!e?.available)return'';if(!e.usable)return'<p class="muted">已有证据暂不用于本次回复，原记录仍保留。</p>';return'<p class="muted">保留概览 '+Number(e.overview)+' 轮 · 细看 '+Number(e.details)+' 轮 · 当前要点 '+Number(e.points)+' 项'+(e.revisions?' · 有源修正 '+Number(e.revisions)+' 项':'')+(e.questions?' · 待弄清 '+Number(e.questions)+' 项':'')+(e.unstructured?' · 有 '+Number(e.unstructured)+' 轮报告尚未逐条对齐':'')+'</p>'+(j.status==='failed'?'<p class="muted">这次追加未完成，前面已经保存的证据仍在。</p>':'');}
let videoBusy=false,videoReturn,videoSetting,renderedVideoJobs='';
const videoWhen=t=>t?new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
const videoDetail=$('#video-detail');
const activeVideo=job=>['queued','processing'].includes(job.status);
const videoStatus=job=>Object.hasOwn(videoStates,job.status)?videoStates[job.status]:'状态未知';
function videoReceipt(job){
 if(job.delivery==='none' && job.status!=='done')return '无需回复 QQ';
 return Object.hasOwn(videoDeliveries,job.delivery)?videoDeliveries[job.delivery]:'未留回信状态';
}
const videoLanguageNames={zh:'中文',ja:'日语',en:'英语',ko:'韩语',yue:'粤语'};
function videoLanguage(code){
 return Object.hasOwn(videoLanguageNames,code)?videoLanguageNames[code]:code;
}
const videoTaskSource=job=>job.autonomous?'自主观看':job.scope?.startsWith('group:')?'QQ 群聊':job.scope?.startsWith('private:')?'QQ 私聊':'来源会话未记录';

function videoResult(job) {
 if(job.status==='failed'){
  const quota=videoQuota(job.failure);
  if(quota?.reason)return [quota.reason,quota.usage].filter(Boolean).join(' · ');
  const code=job.failure?.code??job.error;
  return Object.hasOwn(videoErrors,code)?videoErrors[code]:'这次处理没有完成，记录里没有更具体的原因。';
 }
 if(job.status==='cancelled')return '任务已取消。';
 if(job.status==='interrupted')return '任务中断，停止补发旧回复。';
 if(job.status==='queued')return '正在等待开始。';
 if(job.status==='processing')return videoStages[job.stage]??'正在处理视频素材。';
 if(job.status!=='done')return '没有可查看的处理结果。';
 if(job.evidenceState?.available&&!job.evidenceState.usable)return '已有结果的依据暂时无法核对。';
 if(job.summary)return job.summary;
 const coverage=job.coverage;
 if(!coverage)return '这个旧任务只保留了完成状态。';
 if(coverage.adequacy==='partial')return '已取得部分片段证据。';
 return '已取得片段证据。';
}

const videoJobRow=id=>[...$('#video-jobs').querySelectorAll('[data-video-job]')].find(el=>el.dataset.videoJob===id);
const videoListPosition=row=>({id:row.dataset.videoJob,top:row.getBoundingClientRect().top,scroll:window.scrollY});
function restoreVideoRecord(position) {
 if(!position||!$('#view-video').classList.contains('active'))return;
 const row=videoJobRow(position.id);
 (row??$('#video-records-title')).focus({preventScroll:true});
 const top=row ? window.scrollY+row.getBoundingClientRect().top-position.top : position.scroll;
 window.scrollTo({top,behavior:'instant'});
}
function videoResultHTML(job){
 const quota=job.status==='failed' && videoQuota(job.failure);
 if(!quota?.reason||!quota.usage)return esc(videoResult(job));
 return `${esc(quota.reason)} <span class="video-limit-used">${esc(quota.usage)}</span>`;
}
function renderVideoJobs(jobs) {
 const root=$('#video-jobs');
 const markup=jobs.map(job=>{
  const done=job.status==='done',failed=job.status==='failed';
  return `<button class="video-job ${done?'done':failed?'failed':''}" type="button" data-video-job="${esc(job.id)}" aria-haspopup="dialog">
   <span class="video-job-icon" aria-hidden="true">${icons(done?'play':'video')}</span>
   <span class="video-job-copy"><strong>${esc(job.title)}</strong>
    <span class="video-job-meta">${esc(videoTaskSource(job))} · ${videoWhen(job.at)}</span>
   </span>
   <span class="video-job-state">${videoStatus(job)}</span>
   <span class="video-job-preview">${videoResultHTML(job)}</span>
   <span class="video-job-receipt">${esc(videoReceipt(job))}</span>
   <span class="video-open-label">${failed?'查看原因':done?'查看结果':'查看详情'}</span>
  </button>`;
 }).join('')||'<p class="muted">还没有观看记录。可以在 QQ 里推荐一个 B 站链接或 BV 号。</p>';
 $('#video-record-count').textContent=jobs.length ? '最近 '+jobs.length+' 条' : '';
 // Refresh only changes the record list when its displayed content changes.
 if(renderedVideoJobs===markup)return;
 renderedVideoJobs=markup;
 const row=document.activeElement?.closest('[data-video-job]');
 const position=row&&root.contains(row)?videoListPosition(row):null;
 root.innerHTML=markup;
 restoreVideoRecord(position);
}

function renderVideoDetail(job) {
 const status=videoStatus(job),audio=job.audio??job.coverage?.audio;
 const range=job.range??job.coverage?.range;
 const transcript=videoTranscripts[job.coverage?.transcriptSource]??'文稿来源未记录';
 const delivery=videoReceipt(job);
 const source=job.url?`<a class="button ghost video-source-link" href="${esc(job.url)}" target="_blank" rel="noopener noreferrer">在 B 站打开原视频</a><p class="video-source-url">${esc(job.url)}</p>`:'这条记录没有可打开的原视频链接。';
 const transcriptNotice=job.coverage?.transcriptSelection?.truncated?'（仅选读部分）':'';
 const stage=videoStages[job.stage];
 $('#video-detail-title').textContent=job.title;
 $('#video-detail-body').innerHTML=`
  <div class="video-detail-result ${job.status==='failed'?'failed':''}">
   <h3>${job.status==='failed'?'失败原因':job.status==='done'?'观看结果':'处理状态'}</h3>
   <p>${videoResultHTML(job)}</p>
   <span class="video-receipt">${esc(delivery)}</span>
   ${videoLimitHTML(job.failure)}
   ${job.status==='done' && !job.autonomous && job.delivery==='sent' ? '<p>具体答复在原 QQ 会话里查看。</p>' : ''}
  </div>
  <section class="video-detail-section"><h3>视频来源</h3>
   <p>${esc(videoTaskSource(job))} · ${videoWhen(job.at)}</p>${source}
  </section>
  <section class="video-detail-section"><h3>处理记录</h3><dl class="video-detail-facts">
   <dt>状态</dt><dd>${status}${stage && job.stage!=='finished'?' · '+esc(stage):''}</dd>
   <dt>片段</dt><dd>${range ? Math.round(range.start)+'–'+Math.round(range.end)+' 秒' : '未记录处理范围'}</dd>
   <dt>证据</dt><dd>${Number(job.frames??0)} 个采样时刻 · ${transcript}${transcriptNotice}</dd>
   <dt>音频</dt><dd>${esc(audioStates[audio?.state]??'未记录')} ${esc((audio?.languages??[]).map(videoLanguage).join(' / '))}${audio?.subtitleNotice==='SUBTITLES_REQUIRE_LOGIN'?' · 站方字幕需登录':''}</dd>

  </dl>${videoEvidenceHTML(job)}
  ${activeVideo(job)?`<button type="button" class="button ghost" data-cancel-video="${esc(job.id)}">取消这个任务</button><p id="video-command-status" role="status"></p>`:''}
  </section>`;
}

async function loadVideo(){
 if(videoBusy)return;
 videoBusy=true;
 try {
  const d=await json('videos');
  videoSelectionStatus=d;
  renderVideoSelectionAck();
  $('#video-ready').textContent=d.ready?'观看组件已配置':'等待配置素材组件';
  $('#video-usage').innerHTML=videoBudgetHTML(d)+`<strong>${Number(d.usage.calls??0)} 次视频后台理解</strong><p class="muted">累计输入 ${Number(d.usage.inputTokens??0)} · 输出 ${Number(d.usage.outputTokens??0)} · 缓存读取 ${Number(d.usage.cacheReadTokens??0)}</p><p class="muted">关联主对话 ${Number(d.usage.chatCalls??0)} 次 · 输入 ${Number(d.usage.chatInputTokens??0)} / 输出 ${Number(d.usage.chatOutputTokens??0)} / 缓存 ${Number(d.usage.chatCacheReadTokens??0)}；按原主聊天用量统计，不占后台次数。</p>`;
  if(!videoDetail.open)renderVideoJobs(d.jobs);
  $('#video-experiences').innerHTML=d.recent.length?d.recent.map(e=>`<div class="usage-line"><span>${esc(e.title)}</span><small>${videoWhen(e.at)} · ${Math.round(e.range.start)}–${Math.round(e.range.end)} 秒 · ${e.frames} 个采样时刻${e.autonomous?' · 自主选看':''}</small></div>`).join(''):'<p class="muted">实际取得正文证据后，才会留下观看经历。</p>';
 }catch(e){
  if(!videoSelectionStatus)$('#video-jobs').textContent='暂时无法读取记录。请点「刷新记录」重试。';
  toast(e.message);
 }finally{videoBusy=false;}
}
$('#refresh-video').addEventListener('click',loadVideo);
$('#video-jobs').addEventListener('click',({target})=>{
 const row=target.closest('[data-video-job]');
 const job=row&&videoSelectionStatus?.jobs.find(j=>j.id===row.dataset.videoJob);
 if(!job||videoDetail.open||videoReturn)return;
 videoReturn=videoListPosition(row);
 renderVideoDetail(job);
 videoDetail.showModal();
 videoDetail.scrollTop=0;
});
$('#video-detail-return').addEventListener('click',()=>videoDetail.close());
videoDetail.addEventListener('close',()=>{
 const position=videoReturn,setting=videoSetting;
 videoReturn=null;videoSetting=null;
 $('#video-detail-body').replaceChildren();
 $('#video-detail-title').textContent='观看详情';
 if(videoSelectionStatus)renderVideoJobs(videoSelectionStatus.jobs);
 if(setting)void openSettingEditor(setting);
 else restoreVideoRecord(position);
});
videoDetail.addEventListener('click',async({target})=>{
 const limit=target.closest('[data-video-limit]');
 if(limit){videoSetting=limit.dataset.videoLimit;videoDetail.close();return;}
 const cancel=target.closest('[data-cancel-video]');
 if(!cancel)return;
 cancel.disabled=true;
 const feedback=$('#video-command-status');
 feedback.textContent='正在提交取消请求…';
 try {
  await json('video-command',{action:'cancel',job:cancel.dataset.cancelVideo});
  if(videoDetail.open&&videoReturn?.id===cancel.dataset.cancelVideo)videoDetail.close();
  toast('取消请求已保存，几秒内接入。');
  await loadVideo();
 }catch(e){feedback.textContent='未能提交取消请求。'+e.message;}
 finally{cancel.disabled=false;}
});
setInterval(()=>{if($('#view-video').classList.contains('active')&&!videoDetail.open)void loadVideo();},10000);
document.addEventListener('social-view-changed',({detail:view})=>{
 if(view==='video')void loadVideo();
 else if(videoDetail.open)videoDetail.close();
});
