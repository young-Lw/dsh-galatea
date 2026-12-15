// All descriptions are text, never HTML or instructions. Unreviewed images require a local click.
let memeReviewState=null;
let galleryRead=0, memeSaving=false, memeSaveRefresh, pendingMemeEdit;
let memeListReturn;
const memeDialog=$('#meme-dialog');
const scopeName=s=>s.replace(/^group:/,'群聊 ').replace(/^private:/,'私聊 ');
const galleryButtons=()=>[...$('#gallery').querySelectorAll('button[data-meme]')];
function captureMemePosition(button){
 return {id:button.dataset.meme,index:galleryButtons().indexOf(button),scroll:window.scrollY};
}
function restoreMemePosition(position){
 if(!position||location.hash!=='#memes')return;
 const rows=galleryButtons();
 const focus=rows.find(row=>row.dataset.meme===position.id)??rows[Math.min(position.index,rows.length-1)]??$('#meme-search');
 focus.focus({preventScroll:true});
 window.scrollTo({top:position.scroll,behavior:'instant'});
}
function matchesMemeStatus(meme, state) {
 if (state === 'enabled') return meme.enabled;
 if (state === 'disabled') return meme.status === 'approved' && !meme.enabled;
 if (state === 'pending') return ['pending', 'processing'].includes(meme.status);
 if (state === 'failed') return ['failed', 'expired'].includes(meme.status);
 return state === 'all' || meme.status === state;
}

renderGallery = function() {
 const query = $('#meme-search').value.trim().toLowerCase();
 const origin = $('#meme-origin-filter').value, state = $('#meme-status-filter').value;
 const items = memes.filter(meme => (origin === 'all' || meme.origin === origin) && matchesMemeStatus(meme, state) &&
   [meme.caption, ...meme.tags, meme.name, ...(meme.scopes ?? []).map(s => scopeName(s.scope))]
     .join(' ').toLowerCase().includes(query));
 $('#meme-reset').disabled = !$('#meme-search').value && state === 'enabled' && origin === 'all';
 const enabled = memes.filter(meme => meme.enabled);
 const available = enabled.length;
 $('#nav-memes').textContent = available;
 $('#meme-total').textContent = available;
 $('#gallery-count').textContent = `显示 ${items.length} 张 · 共 ${memes.length} 张`;
 $('#meme-preview').innerHTML = enabled.filter(meme => !meme.previewHidden).slice(0, 5)
   .map(meme => `<img src="/meme/${esc(meme.id)}" loading="lazy" alt="${esc(meme.caption)}">`).join('');
 $('#meme-review-status').textContent=memeReviewState?`已可用 ${available} 张 · 等待识别 ${memes.filter(e=>['pending','processing'].includes(e.status)).length} 张 · 审核失败 ${memes.filter(e=>e.status==='failed').length} 张（点开可查原因并重试） · 隐私隔离 ${memes.filter(e=>e.status==='private').length} 张 · 今日识图 ${memeReviewState.callsToday} / ${draft.memeReviewDailyCalls??12} 次${memeReviewState.commandPending?' · 有修改等待接入':''}。识图随潜水窗口后台进行，预算不足时顺延；不主动发送图片。`:'会话收藏仅在各自来源会话使用。';
 const gallery=$('#gallery'),active=document.activeElement;
 const position=gallery.contains(active)&&active?.dataset.meme?captureMemePosition(active):null;
 const markup=items.map(e=>`<button type="button" class="meme-card ${e.enabled?'':'disabled'}" data-meme="${esc(e.id)}" aria-haspopup="dialog"><span class="meme-picture">${e.previewHidden?'<span class="meme-placeholder">'+esc(e.statusLabel)+'<small>点开查看详情</small></span>':`<img src="/meme/${esc(e.id)}" loading="lazy" alt="">`}</span><span class="meme-card-copy"><strong>${esc(e.caption)}</strong><small>${esc(e.tags.join(' · '))}</small><span class="meme-badge">${e.origin==='learned'?'会话收藏':'手动收藏'} · ${e.status==='approved'?(e.enabled?'已启用':'已停用'):esc(e.statusLabel)}</span><small>${esc((e.scopes??[]).map(s=>scopeName(s.scope)).join('、'))}</small></span></button>`).join('')||'<p class="empty-state">没有符合筛选条件的表情。可以调整状态、来源或搜索词。</p>';
 if(gallery.innerHTML!==markup){gallery.innerHTML=markup;restoreMemePosition(position);}
};

scan = async function() {
 const read = ++galleryRead;
 try {
   const result = await json('memes');
   if (read !== galleryRead) return false;
   memes = result.memes;
   memeReviewState = result.review;
   renderGallery();
   if (pendingMemeEdit) {
     const {edit, wasEnabled} = pendingMemeEdit;
     if (sameMemeSettings(memes.find(meme => meme.id === edit.id), edit)) {
       pendingMemeEdit = undefined;
       clearTimeout(memeSaveRefresh);
       showMemeSaveNotice(memeSavedMessage(edit, wasEnabled));
     }
   }
   return true;
 } catch (error) {
   if (read === galleryRead) toast(error.message);
   return false;
 }
};

function memeEdit() {
 const tags = $('#meme-tags').value;
 return {
   id: selectedMeme.id,
   caption: $('#meme-caption').value.trim(),
   tags: tags === selectedMeme.tags.join('，') ? selectedMeme.tags : tags.split(/[,，\s]+/).filter(Boolean),
   enabled: $('#meme-enabled').checked,
 };
}

function sameMemeSettings(meme, edit) {
 return Boolean(meme) && meme.caption === edit.caption && meme.enabled === edit.enabled &&
   meme.tags.length === edit.tags.length && meme.tags.every((tag, index) => tag === edit.tags[index]);
}

function memeEditStatus(message, failed = false) {
 const status = $('#meme-edit-status');
 status.textContent = message;
 status.hidden = !message;
 status.classList.toggle('error', failed);
}

function setMemeSaving(saving) {
 memeSaving = saving;
 for (const id of ['close-dialog', 'meme-caption', 'meme-tags', 'meme-retry', 'meme-approve']) {
   $('#'+id).disabled = saving;
 }
 $('#meme-enabled').disabled = saving || selectedMeme.status !== 'approved';
 $('#meme-save').disabled = saving || sameMemeSettings(selectedMeme, memeEdit());
 $('#meme-save').textContent = saving ? '正在保存…' : '保存更改';
}

function showMemeSaveNotice(message) {
 const notice = $('#meme-save-notice');
 notice.textContent = message;
 notice.hidden = !message;
}

function memeSavedMessage(edit, wasEnabled) {
 if (wasEnabled && !edit.enabled) return '表情已停用，可切换到「已停用」查看。';
 if (!wasEnabled && edit.enabled) return '表情已启用，可在「已启用」中查看。';
 return '表情更改已保存。';
}

function fitMemeCaption(){
 const caption=$('#meme-caption');
 caption.style.height='auto';
 caption.style.height=(caption.scrollHeight+2)+'px';
}
$('#meme-caption').addEventListener('input',fitMemeCaption);
openMeme=function(id,button){
 if(memeDialog.open||memeListReturn)return;
 selectedMeme=memes.find(e=>e.id===id);if(!selectedMeme)return;const e=selectedMeme,image=$('#meme-dialog-image');image.removeAttribute('src');image.hidden=Boolean(e.previewHidden);if(!e.previewHidden)image.src='/meme/'+e.id;
 if(button)memeListReturn=captureMemePosition(button);
 image.alt=e.caption;
 $('#meme-preview-reveal').hidden=!e.previewHidden;$('#meme-caption').value=e.caption;$('#meme-tags').value=e.tags.join('，');$('#meme-enabled').checked=e.enabled;
 $('#meme-current-state').textContent=e.status==='approved'?(e.enabled?'当前已启用':'当前已停用'):'通过审核后可启用';
 $('#meme-retry').hidden=e.origin!=='learned'||!['failed','uncertain'].includes(e.status);$('#meme-approve').hidden=e.origin!=='learned'||!['reference','uncertain'].includes(e.status);
 const retry=e.status==='pending'&&e.retryAt?(e.retryAt>Date.now()?'最早 '+new Date(e.retryAt).toLocaleString('zh-CN')+' 重试':'等待空闲及可用额度'):e.status==='failed'?'已停止自动审核，可以手动重试':'';
 $('#meme-info').innerHTML=`<p><strong>${esc(e.statusLabel)}</strong>${e.origin==='learned'?' · 会话收藏':''}</p>${e.reviewFailure?'<p>'+esc([e.reviewFailure,retry].filter(Boolean).join('。'))+'</p>':''}${e.origin==='learned'?`<p>使用范围：${esc(e.scopes.map(s=>scopeName(s.scope)).join('、')||'暂无可用来源')}。${e.status==='private'?'识别为私人或敏感资料，已排除；不提取其具体内容。':e.status==='duplicate'?'同图已存在，未另存一份可发送文件。':e.previewHidden?'尚未加入可发送图库。':'通过语义与隐私筛选，可在来源会话使用。'}</p><p>来源记录 ${e.scopes.reduce((n,s)=>n+s.sources,0)} 条${e.reviewedAt?' · 识别于 '+esc(new Date(e.reviewedAt).toLocaleString()):''}${e.frames?' · 动画/图片 '+e.frames+' 帧':''}。</p><details><summary>发送来源追踪（最近记录）</summary>${e.sends.length?e.sends.map(s=>`<p>${esc(new Date(s.at).toLocaleString())} · ${esc(scopeName(s.scope))} · ${s.outcome==='sent'?'QQ已确认':'未确认送达'}<br><small>图号 ${esc(s.id.slice(0,17))} · 来源 ${esc(s.sourceScope==='public'?'手动公共图库':scopeName(s.sourceScope))} · 来源消息ID ${esc(s.sourceIds.join('、')||'无')}</small></p>`).join(''):'<p>目前没有这张图片的发送记录；旧版发送记录不能反推具体图号。</p>'}</details>`:'<p>启用后可在已允许的会话使用。</p>'+(e.sends.length?'<details><summary>最近发送记录</summary>'+e.sends.map(s=>'<p>'+esc(new Date(s.at).toLocaleString())+' · '+esc(scopeName(s.scope))+' · '+(s.outcome==='sent'?'QQ已确认':'未确认送达')+'</p>').join('')+'</details>':'')+''}`;
 setMemeSaving(false);
 memeEditStatus('');
 memeDialog.showModal();
 fitMemeCaption();
 memeDialog.scrollTop=0;
};
for(const id of['meme-origin-filter','meme-status-filter'])$('#'+id).addEventListener('change',()=>renderGallery());
$('#meme-search').addEventListener('input',()=>renderGallery());
$('#meme-reset').addEventListener('click',()=>{
 $('#meme-search').value='';
 $('#meme-status-filter').value='enabled';
 $('#meme-origin-filter').value='all';
 renderGallery();
 $('#meme-search').focus({preventScroll:true});
});
$('#scan-memes').addEventListener('click',async()=>{if(await scan())toast('图库已重新扫描');});
$('#close-dialog').addEventListener('click',()=>memeDialog.close());
memeDialog.addEventListener('cancel',event=>{if(memeSaving)event.preventDefault();});
memeDialog.addEventListener('close',()=>{
 const position=memeListReturn;
 memeListReturn=null;selectedMeme=null;
 $('#meme-dialog-image').removeAttribute('src');
 $('#meme-dialog-image').alt='';
 $('#meme-info').replaceChildren();
 $('#meme-form').reset();
 restoreMemePosition(position);
});
$('#meme-form').addEventListener('input',()=>{
 if (!selectedMeme || memeSaving) return;
 const unchanged = sameMemeSettings(selectedMeme, memeEdit());
 $('#meme-save').disabled = unchanged;
 memeEditStatus(unchanged ? '' : '有未保存的修改。');
});
$('#meme-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if (!selectedMeme || memeSaving) return;
 const edit = memeEdit(), wasEnabled = selectedMeme.enabled;
 if (sameMemeSettings(selectedMeme, edit)) return;
 setMemeSaving(true);
 memeEditStatus('正在保存…');
 try {
   const result = await json('memes/edit', edit);
   if (!result.saved && !result.queued) throw new Error('未收到保存确认');
   clearTimeout(memeSaveRefresh);
   pendingMemeEdit = undefined;
   if (result.queued) {
     pendingMemeEdit = {edit, wasEnabled};
     showMemeSaveNotice('修改已提交，等待聊天进程应用。稍后也可点「重新扫描」确认。');
     // Chat reads the edit queue every three seconds. Recheck once without requesting a review.
     memeSaveRefresh = setTimeout(scan, 3500);
   } else {
     await scan();
     showMemeSaveNotice(memeSavedMessage(edit, wasEnabled));
   }
   memeDialog.close();
 } catch (error) {
   memeEditStatus('保存失败 · '+error.message, true);
 } finally {
   if(selectedMeme)setMemeSaving(false);
 }
});
$('#meme-preview-reveal').addEventListener('click',()=>{if(!selectedMeme)return;$('#meme-dialog-image').src='/meme/'+selectedMeme.id;$('#meme-dialog-image').hidden=false;$('#meme-preview-reveal').hidden=true;});
for(const[action,id]of[['retry','meme-retry'],['approve','meme-approve']])$('#'+id).addEventListener('click',async()=>{
 if(!selectedMeme||memeSaving)return;
 setMemeSaving(true);
 try{
  await json('memes/review',{id:selectedMeme.id,action});
  await scan();memeDialog.close();
  toast(action==='approve'?'已提交确认，仅允许在原来源会话使用。':'已提交重新识别，使用后台共享预算。');
 }catch(e){memeEditStatus(e.message,true);}
 finally{if(selectedMeme)setMemeSaving(false);}
});
// Refresh when revisiting the gallery, without generating any model request.
document.addEventListener('social-view-changed',e=>{if(e.detail==='memes'&&!memeSaving&&!memeDialog.open)void scan();});
