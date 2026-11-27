// Only the maintenance page can edit the library. A track selection carries an
// opaque catalogue ID; client text never becomes an engine argument or path.
const field = id => document.getElementById('jukebox-'+id);
const view = document.getElementById('view-voice');
let settings = null, chosen = null, loading = false, writing = false, searching = false, rendering = false;
let dirty = false, searchNumber = 0, settingsRevision = 0, job = null;
let version = null, uploading = false, caching = false;
let performance = 'play', playAfter = null, shownPlayback = '', listeningRevision = 0;
const sourceNames = {qq:'QQ 音乐',netease:'网易云音乐',bilibili:'B 站'};
const busy = () => ['queued','preparing','separating','rendering','mixing'].includes(job?.status);
const active = () => view.classList.contains('active') && !document.hidden;

function setPerformance(next) {
  performance = next;
  cancelAutoplay();
  field('play-mode').setAttribute('aria-pressed',String(next==='play'));
  field('sing-mode').setAttribute('aria-pressed',String(next==='sing'));
  field('render').textContent=next==='play'?'播放所选录音':'生成角色翻唱';
  field('start').placeholder=next==='play'?'从头播放':'自动选段';
  if(next==='sing')field('playback').pause?.();
  const target=chosen?field('render'):settings?.directory?field('query'):field('directory');
  target.scrollIntoView?.({block:'nearest'});
  target.focus?.({preventScroll:true});
}
for (const [id,mode] of [['play-mode','play'],['sing-mode','sing']]) {
  field(id).addEventListener('click',()=>setPerformance(mode));
}
field('speech').addEventListener('click',()=>{
  cancelAutoplay();
  field('playback').pause?.();
  const input=document.getElementById('voice-text');
  input.scrollIntoView({block:'center'});input.focus({preventScroll:true});
});

function cancelAutoplay(){
  playAfter=null;
  listeningRevision++;
}

function controls() {
  field('settings-fields').disabled = !settings || writing;
  field('play-mode').disabled = field('sing-mode').disabled = rendering;
  const searchable = Boolean(settings?.directory) && !dirty && !writing;
  field('search').disabled = !searchable || searching || caching;
  field('online-search').disabled = !searchable || !settings?.onlineEnabled || searching || caching;
  field('render-form').hidden = !chosen;
  field('render').disabled = !chosen || !searchable || busy() || rendering || caching;
  field('upload-fields').disabled = !version || !searchable || uploading;
}
function applySettings(value, force = false) {
  if (!value || typeof value.directory!=='string') throw Error('曲库设置格式无效');
  const first = !settings;
  const catalogueChanged = settings && (settings.directory!==value.directory || settings.onlineEnabled!==value.onlineEnabled);
  settings = value;
  if (force || !dirty) {
    field('directory').value = value.directory;
    field('qq').checked = value.qqEnabled;
    field('online').checked = value.onlineEnabled;
  }
  if (first && !value.directory) {
    field('settings').open = true;
    field('settings-note').textContent = '请先填写存放歌曲的文件夹，再保存。';
  }
  if (catalogueChanged) resetSearch();
  controls();
}
function showJob(next) {
  job = next ?? null;
  if(job?.id!==playAfter)playAfter=null;
  const note = field('task-note');
  const original=job?.performance==='play';
  const url=original && job.origin==='console' && job.status==='done' && /^[\da-f-]{36}$/i.test(job.id)
    && job.playbackUrl==='/api/jukebox-playback/'+job.id+'/original.mp3' ? job.playbackUrl : '';
  const audio=field('playback');
  if (url!==shownPlayback){
    if(url)audio.src=url;
    else {audio.pause?.();audio.removeAttribute('src');audio.load();}
    shownPlayback=url;
  }
  field('playback-player').hidden=!url;
  field('to-player').hidden = original || job?.status!=='done';
  if (original && job.status==='done') {
    note.textContent = url?'原录音已就绪，可以在下面播放。':'请在音乐工作台重新选择录音并播放。';
    if(url && playAfter===job.id && active() && performance==='play')audio.play()?.catch(()=>{});
    playAfter=null;
  } else if (original && busy()) note.textContent = '正在准备所选录音…';
  else if (original && job.status==='failed') note.textContent = job.error || '原录音准备失败。';
  else if (job?.status==='done') note.textContent = '歌声已生成，可以在下方播放器试听。';
  else if (job?.status==='failed') note.textContent = job.error || '生成失败，请检查音频与引擎。';
  else if (busy()) note.textContent = ({separating:'正在从片段分离人声和伴奏。',rendering:'正在转换歌声。',mixing:'正在合入伴奏。'})[job.status] || '正在准备音频片段。';
  else note.textContent = '';
  controls();
}
field('to-player').addEventListener('click',()=>{
  const player=document.getElementById(job?.mixUrl?'song-mix':'song-vocal');
  player.scrollIntoView({block:'center'});
  player.focus({preventScroll:true});
});
async function refresh() {
  if (!active() || loading || writing || rendering) return;
  loading = true;
  const revision = settingsRevision;
  try {
    const result = await window.json('jukebox');
    if (revision!==settingsRevision || writing || rendering) return;
    applySettings(result.settings);
    showJob(result.job);
  } catch(error) {
    if (revision===settingsRevision && !dirty) field('settings-note').textContent = error.message || '曲库暂时无法读取。';
  } finally { loading = false; }
}
function resetSearch() {
  searchNumber++;
  playAfter=null;
  searching = false;
  chosen = null;
  version = null;
  field('version').hidden = true;
  field('audio').value = '';
  field('upload-note').textContent = '';
  field('results').replaceChildren();
  field('source-status').replaceChildren();
  field('search-note').textContent = '';
  controls();
}
field('settings-form').addEventListener('input',()=>{
  dirty = true;
  resetSearch();
  field('settings-note').textContent = '设置有改动，保存后即可查歌。';
});
field('settings-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if (writing || !settings) return;
  writing = true;
  settingsRevision++;
  controls();
  try {
    const result = await window.json('jukebox-settings',{
      directory:field('directory').value.trim(), qqEnabled:field('qq').checked, onlineEnabled:field('online').checked
    });
    dirty = false;
    applySettings(result.settings,true);
    field('settings-note').textContent = '曲库设置已保存。';
    resetSearch();
  } catch(error) { field('settings-note').textContent = error.message || '设置未保存。'; }
  finally { writing=false; controls(); }
});
field('query').addEventListener('input',resetSearch);
const title = track => track.artist ? track.title+' · '+track.artist : track.title;
const artworkHosts = {
  qq: /^y\.gtimg\.cn$/,
  netease: /^p[12]\.music\.126\.net$/,
  bilibili: /^i[012]\.hdslb\.com$/,
  apple: /^is[1-5]-ssl\.mzstatic\.com$/
};
function safeArtwork(provider, raw) {
  if (!artworkHosts[provider] || typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !artworkHosts[provider].test(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}
function textElement(tag, className, value) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = value;
  return element;
}
function durationLabel(value) {
  const seconds = Math.floor(Number(value));
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 86400) return '';
  const minutes = Math.floor(seconds / 60);
  const pad = number => String(number).padStart(2, '0');
  return (minutes >= 60 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(seconds % 60);
}
function mediaCard(track, provider, note = '') {
  const video = provider === 'bilibili';
  const row = document.createElement('li');
  row.className = 'jukebox-card jukebox-card-' + provider;
  const art = document.createElement('span');
  art.className = 'jukebox-art';
  const cover = safeArtwork(provider, track.coverUrl);
  if (cover) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    // The console sends COEP: credentialless. Native image loads also work on
    // official art CDNs which do not grant CORS access to their pixels.
    image.addEventListener('error', () => image.hidden = true);
    image.src = cover;
    art.append(image);
  }
  const info = document.createElement('div');
  info.className = 'jukebox-card-info';
  const name = textElement('strong','jukebox-card-title',track.title);
  name.title = track.title;
  info.append(name);
  if (track.artist) info.append(textElement('span','jukebox-card-credit',(video ? 'UP 主 · ' : '') + track.artist));
  const metadata = [video && track.album === 'B站视频音轨' ? '' : track.album, durationLabel(track.duration), note].filter(Boolean).join(' · ');
  if (metadata) info.append(textElement('small','jukebox-card-meta',metadata));
  row.append(art,info);
  return row;
}
function actionsFor(row) {
  const actions = document.createElement('div');
  actions.className = 'recording-actions';
  row.append(actions);
  return actions;
}
function resultGroup(label, cards) {
  if (!cards.length) return [];
  const section = document.createElement('section');
  section.className = 'jukebox-group';
  const heading = textElement('h3','jukebox-group-title',label);
  heading.append(textElement('span','jukebox-group-count',String(cards.length)));
  const list = document.createElement('ul');
  list.className = 'jukebox-grid';
  list.setAttribute('aria-label',label);
  list.append(...cards);
  section.append(heading,list);
  return [section];
}
function choose(track) {
  playAfter=null;
  chosen = track;
  field('selected').textContent = '已选录音：'+title(track)+(track.source==='user'?'（你添加的录音）':'');
  controls();
  field('render-form').scrollIntoView?.({block:'nearest'});
}
function trackRows(tracks,online,revision) {
  return tracks.map(track=>{
    const row=mediaCard(track,online?'commons':'local',online?track.license:track.source==='user'?'你添加的录音':'');
    const button=document.createElement('button');
    button.type='button';
    button.className='button ghost small';
    button.textContent=online?'存入曲库':'选这首';
    button.addEventListener('click',async()=>{
      if(revision!==searchNumber || dirty) return;
      if(!online){choose(track);return;}
      button.disabled=true;
      field('search-note').textContent='正在保存选中的开放音源…';
      try {
        const result=await window.json('jukebox-import',{id:track.id});
        if(revision!==searchNumber) return;
        resetSearch();
        choose(result.track);
        field('search-note').textContent='已存入曲库，之后可以按歌名点。';
      }catch(error){if(revision===searchNumber)field('search-note').textContent=error.message || '没有取得音频。';}
      finally{button.disabled=false;}
    });
    actionsFor(row).append(button);return row;
  });
}
function sourceLink(track) {
  const link=document.createElement('a');
  const prefixes={qq:/^https:\/\/y\.qq\.com\//,netease:/^https:\/\/music\.163\.com\//,
    bilibili:/^https:\/\/(?:www\.)?bilibili\.com\/video\/BV[0-9A-Za-z]+(?:[/?#]|$)/};
  if(!prefixes[track.provider]?.test(track.page??''))return null;
  link.href=track.page;link.target='_blank';link.rel='noopener noreferrer';
  link.textContent='查看来源 ↗';return link;
}
function recordingRows(tracks,revision) {
  return tracks.map(track=>{
    const row=mediaCard(track,track.provider),actions=actionsFor(row),button=document.createElement('button');
    const available=['unknown','available'].includes(track.availability);
    const qqRestricted=track.provider==='qq'&&track.availability==='login_required';
    button.title=qqRestricted?'当前点歌渠道暂无法取得这版完整音频。官网登录只核对账号状态。':({available:'平台提供音频，保存时再次核验',unknown:'选中后核验完整音频',
      login_required:'平台要求登录并具备这份录音所需权限',
      preview:'平台只提供试听片段',unavailable:'此版本暂时无法取得音频'}[track.availability]??'音频状态未知');
    button.type='button';button.className='button secondary small';
    button.textContent=qqRestricted?'完整音频受限':available?(track.availability==='available'?'缓存并选用':'核验并缓存'):
      ({login_required:'需要登录',preview:'仅有试听',unavailable:'暂不可用'}[track.availability]??'暂不可用');
    button.disabled=!available;
    button.addEventListener('click',async()=>{
      if(!available||caching||revision!==searchNumber||dirty||writing)return;
      caching=true;button.disabled=true;controls();
      field('search-note').textContent='正在核验并缓存 '+sourceNames[track.provider]+' 的这份录音…';
      try{
        const result=await window.json('jukebox-source-import',{provider:track.provider,id:track.id});
        if(revision!==searchNumber)return;
        resetSearch();choose(result.track);
        field('search-note').textContent='已缓存并选用这份录音。现在可以播放或翻唱。';
        field('render-form').scrollIntoView?.({block:'nearest'});
      }catch(error){if(revision===searchNumber)field('search-note').textContent=error.message||'没有取得可用的完整音频，请选择其他版本或本地录音。';}
      finally{caching=false;button.disabled=!available;controls();}
    });
    actions.append(button);
    if(qqRestricted){
      const add=document.createElement('button');
      add.type='button';add.className='button secondary small';add.textContent='添加本地录音';
      add.addEventListener('click',()=>{
        if(revision!==searchNumber||dirty||writing||uploading||caching)return;
        viewVersion(track,[],[],revision);
        field('version-note').textContent='请选择你有权用于转换的本地录音。请核对文件里的实际歌名和歌手，保存后会标记为你添加的录音。';
      });
      actions.append(add);
    }
    const link=sourceLink(track);if(link)actions.append(link);
    return row;
  });
}
function recordingGroups(tracks, revision) {
  return Object.entries(sourceNames).flatMap(([provider,label]) =>
    resultGroup(label,recordingRows(tracks.filter(track => track.provider === provider),revision)));
}
function showSourceStatus(statuses={},tracks=[]) {
  const rows=[];
  for(const [provider,label] of Object.entries(sourceNames)){
    const status=statuses[provider];if(!status)continue;
    const item=document.createElement('li');
    const count=tracks.filter(t=>t.provider===provider).length;
    item.textContent=sourceNote(label,status.status,count)+(status.note?' · '+status.note:'');
    rows.push(item);
  }
  field('source-status').replaceChildren(...rows);
}
const fold=s=>s.normalize('NFKC').trim().toLowerCase();
function sameRelease(candidate,track) {
  return (candidate.artist && fold(candidate.artist)===fold(track.artist) && fold(candidate.title)===fold(track.title))||
    (!candidate.artist && fold(candidate.title)===fold(track.artist+' - '+track.title));
}
function viewVersion(track,local,open,revision,recordings=[]){
  if(revision!==searchNumber||dirty)return;
  playAfter=null;
  version=track;
  chosen=null;
  const localMatches=local.filter(t=>sameRelease(t,track)),openMatches=open.filter(t=>sameRelease(t,track));
  field('version-name').textContent=title(track)+(track.album?' · '+track.album:'');
  const sourceMatches=recordings.filter(t=>sameRelease(t,track));
  field('matches').replaceChildren(...resultGroup('本地曲库',trackRows(localMatches,false,revision)),
    ...resultGroup('开放录音',trackRows(openMatches,true,revision)),...recordingGroups(sourceMatches,revision));
  const found=localMatches.length+openMatches.length+sourceMatches.length;
  field('version-note').textContent=found?'找到同名同歌手的版本，请按来源和音频状态选择。':'没有找到同名同歌手的可用录音。可以在上方另选翻唱版本，或添加你自己的录音。';
  field('upload-title').value=track.title;
  field('upload-artist').value=track.artist;
  field('upload-note').textContent='';
  field('audio').value='';
  field('add').open=!found;
  field('version').hidden=false;
  controls();
  field('version').scrollIntoView?.({block:'nearest'});
}
function catalogueRows(tracks,local,open,revision,recordings=[]) {
  return tracks.map(track=>{
    const row=mediaCard(track,'apple'), name=document.createElement('button'), link=document.createElement('a');
    const hasRecording=[...local,...open,...recordings].some(t=>sameRelease(t,track));
    name.type='button';
    name.className='button secondary small';
    name.textContent=hasRecording?'选择同名录音':'添加本地录音';
    name.addEventListener('click',()=>viewVersion(track,local,open,revision,recordings));
    link.textContent='查看发行页 ↗';
    link.href=track.page;
    link.target='_blank';link.rel='noopener noreferrer';
    const actions=actionsFor(row);
    actions.append(name);
    if(/^https:\/\/music\.apple\.com\//.test(track.page??''))actions.append(link);
    return row;
  });
}
field('upload-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(uploading||!version||dirty||writing||!settings?.directory)return;
  const file=field('audio').files?.[0], artist=field('upload-artist').value.trim(), song=field('upload-title').value.trim();
  const mime=/\.wav$/i.test(file?.name)?'audio/wav':/\.mp3$/i.test(file?.name)?'audio/mpeg':null;
  if(!file||!mime||file.size>32*1024*1024||!song){
    field('upload-note').textContent='请填写歌名并选择不超过 32 MiB 的普通 MP3 或 WAV。';return;
  }
  const revision=searchNumber, current=version;
  uploading=true;controls();field('upload-note').textContent='正在添加你的录音…';
  try{
    const {key}=await window.json('session');
    if(revision!==searchNumber||current!==version)return;
    const response=await fetch('/api/jukebox-upload',{method:'POST',headers:{'content-type':mime,'x-console-key':key,
      'x-song-artist':encodeURIComponent(artist),'x-song-title':encodeURIComponent(song)},body:file});
    const result=await response.json();
    if(revision!==searchNumber||current!==version)return;
    if(!response.ok)throw Error(result.error||'录音未保存。');
    field('audio').value='';
    choose(result.track);
    field('version-note').textContent='已按你填写的歌名与歌手选用本地文件。';
    field('upload-note').textContent='已添加到曲库，可以选择播放原录音或合成角色翻唱。';
    field('render-form').scrollIntoView?.({block:'nearest'});
  }catch(error){if(revision===searchNumber&&current===version)field('upload-note').textContent=error.message||'录音未保存。';}
  finally{uploading=false;controls();}
});
function sourceNote(label,status,count) {
  if(status==='ok')return count?label+' '+count+' 条':label+'无匹配';
  return label+({limited:'达到查询限额',timeout:'查询超时',unavailable:'暂不可用',
    login_required:'需要登录',preview:'仅返回试听',skipped:'本次未查询'}[status]??'暂不可用');
}
async function search(online) {
  if(!settings?.directory || dirty || writing || searching || caching || (online&&!settings.onlineEnabled))return;
  const query=field('query').value.trim();
  resetSearch();
  if(!query){field('search-note').textContent='请先输入歌名或歌手。';return;}
  const revision=searchNumber;
  searching=true;
  controls();
  field('search-note').textContent='正在查找本地歌曲…';
  let localNote='';
  try {
    const isVideo=/^(?:BV[0-9A-Za-z]{10}(?::[1-9]\d{0,2})?$|https:\/\/(?:(?:www\.|m\.)?bilibili\.com\/video\/BV))/i.test(query);
    if(isVideo&&!online){field('search-note').textContent='BV 号或视频链接请使用「联网查歌」。';return;}
    const local=isVideo?{tracks:[]}:await window.json('jukebox-search',{query,online:false});
    if(revision!==searchNumber)return;
    const localRows=trackRows(local.tracks,false,revision);
    const localGroup=resultGroup('本地曲库',localRows);
    field('results').replaceChildren(...localGroup);
    localNote=isVideo?'按指定视频查找。':localRows.length?'本地曲库 '+localRows.length+' 个版本。':'本地曲库无匹配。';
    field('search-note').textContent=localNote;
    if(!online)return;
    field('search-note').textContent=localNote+' 正在查找音乐平台与视频录音…';
    const result=await window.json('jukebox-search',{query,online:true});
    if(revision!==searchNumber)return;
    const open=result.tracks??[],catalogue=result.catalogue??[],recordings=result.recordings??[];
    field('results').replaceChildren(...localGroup,...recordingGroups(recordings,revision),
      ...resultGroup('开放录音',trackRows(open,true,revision)),
      ...resultGroup('Apple Music 发行资料',catalogueRows(catalogue,local.tracks,open,revision,recordings)));
    showSourceStatus(result.sourceStatus,recordings);
    const summary=[];
    if(recordings.length){
      const eligible=recordings.filter(track=>track.availability==='unknown'||track.availability==='available').length;
      summary.push('找到 '+recordings.length+' 个平台版本，'+(eligible?eligible+' 个可尝试缓存':'当前均无法缓存完整录音'));
    }
    if(result.providers?.open)summary.push(sourceNote('可存入曲库的录音',result.providers.open,open.length));
    if(result.providers?.catalogue)summary.push(sourceNote('Apple Music 发行版本',result.providers.catalogue,catalogue.length));
    field('search-note').textContent=localNote+' '+summary.join('；')+(summary.length?'。':'');
  } catch(error){if(revision===searchNumber)field('search-note').textContent=localNote+' '+(error.message || '查找失败。');}
  finally{if(revision===searchNumber){searching=false;controls();}}
}
field('search-form').addEventListener('submit',e=>{e.preventDefault();void search(false);});
field('online-search').addEventListener('click',()=>void search(true));
field('mode').addEventListener('change',()=>{
  const mode=field('mode').value,full=mode==='full';
  field('start').disabled=full;
  field('length').disabled=full;
  field('length').max=mode==='segment'?'90':'30';
  field('length').value=mode==='segment'?'60':'14';
  field('range-note').textContent=full?'从头到尾，支持最长 6 分钟的录音。':
    mode==='segment'?'默认 60 秒，可指定起点，最长 90 秒。':'';
});
field('render-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!chosen || field('render').disabled) return;
  const mode=field('mode').value||'clip',start=field('start').value.trim(),seconds=Number(field('length').value),max=mode==='segment'?90:30;
  if(mode!=='full'&&(!Number.isFinite(seconds)||seconds<3||seconds>max||(start&&(!Number.isFinite(Number(start))||Number(start)<0||Number(start)>86400)))){
    field('task-note').textContent='请输入有效起点和 3–'+max+' 秒的时长。';return;
  }
  const selected=chosen,action=performance,revision=searchNumber,listener=listeningRevision;
  rendering=true;settingsRevision++;
  controls();
  field('task-note').textContent='正在提交本地任务…';
  try{
    const range=mode==='full'?{mode}:{seconds,...(start?{start:Number(start)}:{}),...(mode==='segment'?{mode}:{})};
    const result=await window.json('jukebox-preview',{id:selected.id,...range,...(action==='play'?{performance:'play',mode}:{})});
    if(action==='play' && selected===chosen && listener===listeningRevision && revision===searchNumber && active())playAfter=result.job?.id;
    showJob(result.job);
  }catch(error){field('task-note').textContent=error.message || '没有提交成功。';}
  finally{rendering=false;controls();}
});
function visibilityChanged(){
  if(!active())cancelAutoplay();
  else void refresh();
}
new MutationObserver(visibilityChanged).observe(view,{attributeFilter:['class']});
document.addEventListener('visibilitychange',visibilityChanged);
setInterval(()=>void refresh(),4000);
void refresh();
