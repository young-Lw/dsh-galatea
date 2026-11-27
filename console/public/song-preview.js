import {prepareSongClip, readSongDuration} from './song-audio.js';

const byId = id => document.getElementById('song-'+id);
const view = document.getElementById('view-voice');
const tracks = ['guide','reference','backing'];
const labels = {guide:'导唱',reference:'参考人声',backing:'伴奏'};
const states = {};
let job = null, available = false, submitting = false, polling = false, revision = 0;
let engine = null, checking = false;

function running() { return ['rendering','mixing'].includes(job?.status); }
function currentPhase(){ return job?.status==='rendering'&&job.stage==='separating'?'separating':job?.status; }
function renderEngine() {
  const button=byId('check-engine');
  button.disabled=checking||engine?.state==='checking';
  let message;
  if(button.disabled) message='正在检查歌唱 Python、模型缓存和整曲分离组件…';
  else if(engine?.state==='ready') message='歌声转换预检通过。';
  else if(engine?.state==='unavailable') message=(engine.issues||[]).join('。')+'。';
  else message='尚未预检，可点右侧按钮检查。';
  if(engine?.checkedAt&&!button.disabled){
    if(!engine.reference)message+=' 缺默认参考音，可在试听时自选；曲库点歌需配置默认参考。';
    if(!engine.separator)message+=' 整曲分离组件未齐，请检查 UVR5 权重和 FFmpeg；已有干声可单独试听。';
    message+=' 上次检查 '+new Date(engine.checkedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+'。';
  }
  if(running() && job.performance!=='play')message+=({separating:' 当前任务正在分离人声。',rendering:' 当前任务正在转换歌声。',mixing:' 当前任务正在混合伴奏。'})[currentPhase()];
  byId('engine-state').textContent=message;
}
byId('check-engine').addEventListener('click',async()=>{
  if(checking)return;
  checking=true;revision++;renderEngine();
  try{engine=(await window.json('song-preview/prepare',{})).engine;}
  catch{engine={state:'unavailable',issues:['预检请求失败，请确认控制台在线后重试']};}
  finally{checking=false;revision++;renderEngine();}
});
function showError(text='') {
  byId('form-error').hidden = !text;
  byId('form-error').textContent = text;
}
function controls() {
  const locked = submitting || running();
  byId('inputs').disabled = locked;
  byId('reference-start').disabled = byId('reference-length').disabled = !states.reference;
  byId('backing-start').disabled = !states.backing;
  byId('submit').disabled = !available || locked || !states.guide?.duration ||
    Object.values(states).some(track => !track.duration);
}
function player(name,url) {
  const container=byId(name+'-player'), audio=byId(name);
  container.hidden=!url;
  if (!url && audio.hasAttribute('src')) { audio.removeAttribute('src'); audio.load(); }
  if (url && audio.getAttribute('src')!==url) audio.src=url;
}
function render() {
  const status=byId('status');
  const original=job?.performance==='play';
  if(submitting) status.textContent='正在截取并提交本地片段…';
  else if(original) status.textContent=running()?'音乐工作台正在准备原录音，完成后即可合成翻唱。':'选择导唱后即可生成小样。';
  else if(job?.status==='done') status.textContent='歌声已生成。';
  else if(job?.status==='failed') status.textContent='上次生成失败：'+(job.error||'请检查音频和歌声引擎。');
  else if(running()){
    const elapsed=Math.max(0,Math.floor((Date.now()-job.startedAt)/1000));
    status.textContent=({mixing:'正在合入伴奏',separating:'正在分离人声',rendering:'正在转换歌声'})[currentPhase()]+
      ' · 已等待 '+Math.floor(elapsed/60)+' 分 '+(elapsed%60)+' 秒';
  } else status.textContent='选择导唱后即可生成小样。';
  if(!available && !submitting) status.textContent+=' 本机歌声引擎尚未就绪，请检查私有引擎配置。';
  player('vocal',original?null:job?.vocalUrl);
  player('mix',original?null:job?.mixUrl);
  renderEngine();
  controls();
}

async function refresh() {
  if(submitting || polling || !view.classList.contains('active') || document.hidden) return;
  const seen=revision;
  polling=true;
  try {
    const result=await window.json('song-preview');
    if(seen===revision){
      available=result.available===true;
      job=result.job;
      if(!checking)engine=result.engine;
      render();
    }
  } catch {
    if(seen===revision) {
      available=false;controls();
      byId('status').textContent='暂时无法读取歌声服务状态，稍后会自动重连。';
    }
  } finally { polling=false; }
}

for(const name of tracks) {
  const input=byId(name);
  const hint=document.createElement('small');
  input.closest('label').append(hint);
  input.addEventListener('change',async()=>{
    const file=input.files[0];
    delete states[name];
    hint.textContent='';
    showError();
    if(!file) { controls();return; }
    const state={file,duration:0};
    states[name]=state;
    controls();
    try {
      const duration=await readSongDuration(file);
      if(states[name]!==state)return;
      state.duration=duration;
      hint.textContent='文件时长 '+duration.toFixed(1)+' 秒';
    } catch(error) {
      if(states[name]===state)hint.textContent=labels[name]+'：'+error.message;
    } finally { controls(); }
  });
}

byId('form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(!available||submitting||running()||byId('submit').disabled) return;
  showError();
  submitting=true;revision++;render();
  try {
    const start=Number(byId('guide-start').value), seconds=Number(byId('length').value);
    const clip=await prepareSongClip(states.guide.file,start,seconds);
    const request={guide:clip.audio};
    if(states.reference) {
      request.reference=(await prepareSongClip(states.reference.file,Number(byId('reference-start').value),
        Number(byId('reference-length').value))).audio;
    }
    if(states.backing) {
      const backingStart=byId('backing-start').value===''?start:Number(byId('backing-start').value);
      const backing=await prepareSongClip(states.backing.file,backingStart,clip.seconds,true);
      if(clip.seconds-backing.seconds>0.15)throw Error('从伴奏起点到结尾长度不足，请调整伴奏起点或缩短小样。');
      request.backing=backing.audio;
    }
    const response=await window.json('song-preview',request);
    job=response.job;
  } catch(error){showError(error.message||'小样未能提交。');}
  finally {submitting=false;render();void refresh();}
});

new MutationObserver(()=>void refresh()).observe(view,{attributeFilter:['class']});
document.addEventListener('visibilitychange',()=>void refresh());
setInterval(()=>void refresh(),4000);
void refresh();
