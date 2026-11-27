(() => {
  'use strict';
  const view=document.getElementById('view-voice');
  if(!view||!document.getElementById('music-accounts-title'))return;
  const states={disconnected:'未连接',waiting:'等待扫描',confirm:'请在手机确认',connected:'已连接',expired:'已过期',error:'连接未完成'};
  const cards=['netease'].map(provider=>({provider,row:{provider,state:'disconnected'},seq:0,busy:false,polling:false,lastPoll:0,url:null,qrSession:null,qrPending:null,qrFailure:null,suppressed:null,note:''}));
  const field=(card,name)=>document.getElementById('music-account-'+card.provider+'-'+name);
  const waiting=row=>['waiting','confirm'].includes(row?.state)&&typeof row.sessionId==='string'&&row.sessionId.length>0;
  const expiry=row=>{const value=typeof row?.expiresAt==='number'?row.expiresAt:Date.parse(row?.expiresAt);return Number.isFinite(value)?value:Infinity;};
  const active=()=>!document.hidden&&view.classList.contains('active');
  const time=value=>{const date=new Date(value);return value&&Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):'尚未核对';};
  let ready=false,running=false,timer=null,pageEpoch=0,statusBusy=false;
  const webField=name=>document.getElementById('music-web-'+name);
  const webStates={
    idle:['等待打开窗口',''],
    open:['等待核验','若没有看到官网窗口，可从任务栏切到独立浏览器窗口。'],
    unverified:['尚未确认登录','请在窗口内打开你自己的「我的音乐」，等页面加载完成后再检查。'],
    verified:['已确认音乐账号','本次官网登录已验证，仍未接入点歌。'],
    blocked:['当前无法核验','请返回 QQ 音乐官网的「我的音乐」，或结束窗口后重试。'],
    closed:['窗口已结束',''],
    error:['核验未完成','请检查官网登录窗口，或结束后重试。'],
  };
  let webRow={state:'idle',windowOpen:false},webAction='',webReadPending=false,webRevision=0,webError=false;
  function renderWeb(){
    const badge=webField('state');
    if(!badge)return;
    const state=webError?'error':webRow.state;
    const [label,notice]=webStates[state];
    const webNotice=webField('notice');
    if(badge.textContent!==label)badge.textContent=label;
    badge.dataset.state=state;
    webNotice.textContent=webAction?'正在处理…':webError?'暂时无法读取登录窗口状态，请重试。':notice;
    webNotice.hidden=!webNotice.textContent;
    const open=webField('open');
    open.textContent=webRow.windowOpen?'切到官网窗口':'打开官网登录窗口';
    open.disabled=!ready||!!webAction;
    for(const action of ['check','close'])webField(action).disabled=!ready||!!webAction||!webRow.windowOpen;
  }
  function acceptWeb(result){
    if(!result||!Object.hasOwn(webStates,result.state)||typeof result.windowOpen!=='boolean')throw Error('Invalid web login state');
    webRow={state:result.state,windowOpen:result.windowOpen};
    webError=false;
  }
  async function refreshWeb(){
    if(!ready||!active()||!webField('state')||webAction||webReadPending)return;
    const rev=webRevision,epoch=pageEpoch;
    webReadPending=true;
    try{
      const result=await window.json('music-accounts/web-status',{});
      if(rev===webRevision&&epoch===pageEpoch&&active())acceptWeb(result);
    }catch{if(rev===webRevision&&epoch===pageEpoch&&active())webError=true;}
    finally{webReadPending=false;renderWeb();}
  }
  async function performWeb(action){
    if(!ready||!active()||webAction||(action!=='open'&&!webRow.windowOpen))return;
    webRevision++;webAction=action;webError=false;renderWeb();
    try{acceptWeb(await window.json('music-accounts/web-'+action,{}));}
    catch{webError=true;}
    finally{webAction='';renderWeb();}
  }
  function clearQR(card){
    if(card.url)URL.revokeObjectURL(card.url);
    card.url=null;card.qrSession=null;card.qrPending=null;field(card,'image').removeAttribute('src');field(card,'qr').hidden=true;
  }
  function render(card){
    const row=card.row,pending=waiting(row),connected=row.state==='connected',badge=field(card,'state');
    badge.textContent=states[row.state]??states.error;badge.dataset.state=row.state;
    field(card,'label').textContent=typeof row.accountLabel==='string'?row.accountLabel.slice(0,100):'';field(card,'label').hidden=!field(card,'label').textContent;
    field(card,'verified').textContent='上次核对：'+time(row.verifiedAt);
    field(card,'notice').textContent=card.note||(typeof row.notice==='string'?row.notice.slice(0,400):'');
    field(card,'start').hidden=connected||pending;field(card,'start').disabled=!ready||card.busy;
    field(card,'start').textContent=card.busy?'正在准备…':['expired','error'].includes(row.state)?'重新扫码':'扫码连接';
    field(card,'check').hidden=!connected;field(card,'check').disabled=card.busy;
    field(card,'disconnect').hidden=!connected;field(card,'disconnect').disabled=card.busy;
    field(card,'cancel').hidden=!pending;field(card,'cancel').disabled=false;
    field(card,'qr').hidden=!pending||!card.url||!active();
    field(card,'expiry').textContent=Number.isFinite(expiry(row))?'二维码有效至 '+time(row.expiresAt):'请在二维码过期前完成确认';
  }
  function expire(card){
    if(!waiting(card.row)||expiry(card.row)>Date.now())return false;
    card.seq++;card.busy=false;card.polling=false;card.row={...card.row,state:'expired'};card.note='二维码已过期，请重新扫码。';clearQR(card);render(card);return true;
  }
  async function loadQR(card){
    if(!active()||!waiting(card.row)||expire(card)||card.url||card.qrPending||card.qrFailure===card.row.sessionId||card.suppressed===card.row.sessionId)return;
    const sessionId=card.row.sessionId,seq=card.seq,epoch=pageEpoch;card.qrPending=sessionId;
    try{
      const response=await window.api('music-accounts/qr',{provider:card.provider,sessionId}),blob=await response.blob();
      if(seq!==card.seq||epoch!==pageEpoch||!active()||!waiting(card.row)||card.row.sessionId!==sessionId||expire(card))return;
      if(blob.type!=='image/png'||blob.size<=0||blob.size>2*1024*1024)throw Error('二维码图片未能读取，请取消后重新扫码。');
      card.url=URL.createObjectURL(blob);card.qrSession=sessionId;field(card,'image').src=card.url;render(card);
    }catch(error){if(seq===card.seq&&epoch===pageEpoch){card.qrFailure=sessionId;card.note=error.message||'二维码暂时无法读取，请取消后重试。';render(card);}}
    finally{if(seq===card.seq&&card.qrPending===sessionId)card.qrPending=null;}
  }
  function accept(card,row){
    if(!row||row.provider!==card.provider||!Object.hasOwn(states,row.state))throw Error('账号状态暂时无法读取。');
    const changed=card.row.sessionId!==row.sessionId;
    if(changed||!waiting(row)){clearQR(card);card.qrFailure=null;if(changed)card.suppressed=null;}
    card.row={...row};card.note='';
    if(expire(card))return;render(card);void loadQR(card);
  }
  async function refreshLocal(){
    if(!ready||!active()||statusBusy)return;
    statusBusy=true;const epoch=pageEpoch,versions=cards.map(c=>c.seq);
    try{
      const result=await window.json('music-accounts/status',{});
      if(epoch!==pageEpoch||!active())return;
      if(!Array.isArray(result.accounts))throw Error('账号状态暂时无法读取。');
      cards.forEach((card,index)=>{if(card.seq!==versions[index]||card.busy||card.polling)return;const row=result.accounts.find(r=>r.provider===card.provider);if(row)accept(card,row);});
    }catch(error){if(epoch===pageEpoch)cards.forEach((card,index)=>{if(card.seq===versions[index]&&!card.busy){card.note=error.message||'账号状态暂时无法读取。';render(card);}});}
    finally{statusBusy=false;}
  }
  async function pollCard(card){
    if(!ready||!active()||card.busy||card.polling||!waiting(card.row)||expire(card)||Date.now()-card.lastPoll<4000)return;
    const seq=card.seq,sessionId=card.row.sessionId,epoch=pageEpoch;card.lastPoll=Date.now();card.polling=true;
    try{const result=await window.json('music-accounts/poll',{provider:card.provider,sessionId});if(seq===card.seq&&epoch===pageEpoch&&active()&&card.row.sessionId===sessionId){card.polling=false;accept(card,result.account);}}
    catch(error){if(seq===card.seq&&epoch===pageEpoch){card.note=error.message||'扫码状态暂时未更新，稍后会再次查看。';render(card);}}
    finally{if(seq===card.seq)card.polling=false;}
  }
  async function tick(epoch){
    if(!running||epoch!==pageEpoch||!active())return;
    const local=refreshLocal();void refreshWeb();
    await local;if(!running||epoch!==pageEpoch||!active())return;
    await Promise.all(cards.map(pollCard));
    if(running&&epoch===pageEpoch&&active())timer=setTimeout(()=>{timer=null;void tick(epoch);},4000);
  }
  async function perform(card,action){
    if(!ready||!active()||(card.busy&&action!=='cancel'))return;
    if(action==='start'&&(waiting(card.row)||card.row.state==='connected'))return;
    if(['check','disconnect'].includes(action)&&card.row.state!=='connected')return;
    if(action==='cancel'&&!waiting(card.row))return;
    if(action==='disconnect'&&!window.confirm('只断开这台电脑与音乐账号的连接，已经缓存的曲库和音频会保留。确定断开吗？'))return;
    const sessionId=card.row.sessionId,seq=++card.seq,epoch=pageEpoch;card.busy=true;card.note='';
    if(action==='start'||action==='cancel'||action==='disconnect'){clearQR(card);card.qrFailure=null;}
    if(action==='cancel')card.suppressed=sessionId;
    if(action==='start')card.lastPoll=Date.now();render(card);
    try{
      const body={provider:card.provider};if(action==='cancel')body.sessionId=sessionId;
      const result=await window.json('music-accounts/'+action,body);
      if(seq!==card.seq||epoch!==pageEpoch)return;card.busy=false;accept(card,result.account);
    }catch(error){if(seq===card.seq&&epoch===pageEpoch){card.busy=false;card.note=error.message||'操作未完成，请重试。';render(card);}}
    finally{if(seq===card.seq){card.busy=false;render(card);}}
  }
  function updateActivity(){
    if(!ready)return;
    if(!active()){
      running=false;pageEpoch++;if(timer!==null)clearTimeout(timer);timer=null;
      for(const card of cards){card.seq++;card.busy=false;card.polling=false;clearQR(card);}return;
    }
    if(running)return;running=true;const epoch=++pageEpoch;void tick(epoch);
  }
  function initialize(){
    if(ready||typeof window.api!=='function'||typeof window.json!=='function')return;
    ready=true;cards.forEach(render);renderWeb();updateActivity();
  }
  for(const card of cards)for(const action of ['start','check','cancel','disconnect'])field(card,action).addEventListener('click',()=>perform(card,action));
  for(const action of ['open','check','close'])webField(action)?.addEventListener('click',()=>performWeb(action));
  document.addEventListener('social-settings-rendered',initialize);
  document.addEventListener('visibilitychange',updateActivity);
  new MutationObserver(updateActivity).observe(view,{attributes:true,attributeFilter:['class']});
  window.addEventListener('pagehide',()=>{running=false;pageEpoch++;if(timer!==null)clearTimeout(timer);timer=null;cards.forEach(clearQR);});
  // app.js disables settings until its session nonce and settings have loaded.
  const initializedSetting=document.querySelector('[data-setting]');
  if(initializedSetting&&!initializedSetting.disabled)initialize();
})();
