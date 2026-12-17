(()=>{
  const panel=document.getElementById('wx-panel');
  if(!panel)return;
  const el=id=>document.getElementById('wx-'+id);
  const phases={unbound:'未连接',connecting:'正在连接',online:'已连接',offline:'等待 DSH 启动或更新状态',paused:'已暂停',
    retrying:'网络中断，正在重连',expired:'登录已失效，请暂停后重新扫码',error:'无法读取微信记录，请检查本机权限后重新连接'};
  const results={voice:'等待本机识别',queued:'正在准备回复',sending:'正在发送',modelFailed:'模型没有回复，请检查 DSH 模型和角色卡',
    unknown:'发送结果未知，已停止重发',accepted:'腾讯已受理',rejected:'腾讯拒绝了发送，请重新发一句',cancelled:'已取消'};
  const login={loading:'正在取二维码',waiting:'用来和角色聊天的微信扫码，在手机上确认。',scanned:'已扫码，请在手机上确认。',
    pin:'请输入微信显示的数字',wrong:'数字不匹配，请重新输入',expired:'二维码已过期，请重新扫码',failed:'未能绑定，请检查网络后重新扫码'};
  const time=n=>n?new Date(n).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'暂无';
  let busy=false,loaded=false,dirty=false,scanning=false,polling;
  let revision,last={},warning='';
  function memory(v){
    const role=el('card').value==='role';
    el('sharing').textContent=v.linked?'已关联 QQ '+v.linked+'。'+(v.enabled?'两边共享记忆和好感度，暂停后可解除。':'共享已暂停。恢复连接后继续共享，换卡前请先解除关联。'):
      !role?'公开体验卡只用微信前文。想共用角色和好感度，请先暂停微信并选择当前部署的角色卡。':
      '共用角色的生活、心情和兴趣。'+(!v.bound?'扫码后可关联自己的 QQ。':v.enabled?'暂停微信后可关联自己的 QQ。':'关联后点「恢复连接」生效。');
    el('pairing').hidden=!v.bound||v.enabled||scanning||!!v.linked||!role;
    el('unlink').hidden=!v.linked||v.enabled||scanning;
    el('proof').hidden=!v.challenge;
    el('code').textContent=v.challenge||'';
    el('pair').textContent=v.challenge?'重新生成':'生成配对码';
  }
  function render(v){
    last=v;revision=v.revision;
    scanning=!!v.login;
    el('state').textContent=phases[v.phase]||'待检查';
    el('state').dataset.online=String(v.phase==='online');
    el('received').textContent=time(v.received)+({wechat:' · 微信转写',local:' · 本机识别',pending:' · 语音',unrecognized:' · 未听清'}[v.inputKind]||'');
    el('accepted').textContent=time(v.accepted);
    el('result').textContent=results[v.result]||'等待来信';
    el('model').textContent=v.model||'跟随 DSH 聊天模型';
    if(!dirty||v.enabled)el('card').value=v.card;
    el('card').disabled=v.enabled||scanning||!!v.linked;memory(v);
    const pin=['pin','wrong'].includes(v.login);
    el('verify').hidden=!pin;
    if(v.proofPending)warning='还没有收到匹配的 QQ 私聊，请核对号码和配对码，稍后再次确认。';
    el('notice').textContent=login[v.login]||warning;
    el('scan').hidden=v.enabled||(scanning&&!['expired','failed'].includes(v.login));
    el('scan').textContent=v.bound||scanning?'重新扫码':'扫码连接';
    el('pause').hidden=!v.enabled;
    el('resume').hidden=el('forget').hidden=!v.bound||v.enabled||scanning;
    el('cancel').hidden=!scanning;
    const canvas=el('matrix');
    canvas.hidden=!v.matrix||pin;
    if(v.matrix&&!pin){
      const n=v.matrix.length;
      canvas.width=canvas.height=(n+8)*5;
      const c=canvas.getContext('2d');
      c.fillStyle='white';c.fillRect(0,0,canvas.width,canvas.height);c.fillStyle='black';
      v.matrix.forEach((row,y)=>row.forEach((bit,x)=>{if(bit)c.fillRect((x+4)*5,(y+4)*5,5,5);}));
    }else canvas.width=0;
    loaded=true;
  }
  async function update(action='status'){
    if(busy||!key)return;
    if(action==='status'&&polling)return;
    if(action!=='status'){busy=true;polling?.abort();}
    const controller=new AbortController();
    if(!busy)polling=controller;
    try{
      if(action!=='status'){
        warning='';el('notice').textContent='正在处理…';
        panel.querySelectorAll('button').forEach(b=>b.disabled=true);
      }
      const v=await json('weixin',{action,revision,...(['pair','confirmPair'].includes(action)?{qq:el('peer').value.trim()}:{}),card:el('card').value,...(action==='pin'?{pin:el('pin').value}:{})},controller.signal);
      if(controller.signal.aborted)return;
      if(action==='pin')el('pin').value='';
      if(v.enabled||action==='cancel'||v.linked)dirty=false;
      if(v.linked||!v.bound||action==='cancel')el('peer').value='';
      render(v);
    }catch(e){if(!controller.signal.aborted){warning=['pair','confirmPair'].includes(action)?'请检查 QQ 号，配对码过期可重新生成。':e.message;el('notice').textContent=warning;el('state').textContent='暂时无法确认';}}
    finally{
      if(action==='status')polling=null;else busy=false;
      if(!busy)panel.querySelectorAll('button').forEach(b=>b.disabled=!loaded);
    }
  }
  el('card').onchange=()=>{dirty=true;memory(last);};
  panel.addEventListener('click',e=>{
    const op=e.target.closest('[data-wx]')?.dataset.wx;
    if(!op||op==='forget'&&!confirm('从本机移除微信连接？下次需要重新扫码。聊天历史会保留。'))return;
    if(op==='unlink'&&!confirm('停止在两边读取新片段？已产生的回复、历史和好感度会保留。'))return;
    void update(op);
  });
  el('verify').onsubmit=e=>{e.preventDefault();void update('pin');};
  const refresh=()=>{if(!document.hidden&&panel.closest('.view.active'))void update();};
  document.getElementById('services-refresh').addEventListener('click',refresh);
  new MutationObserver(refresh).observe(panel.closest('.view'),{attributes:true,attributeFilter:['class']});
  setInterval(refresh,2500);
})();
