(()=>{
  const panel=document.getElementById('wx-panel');
  if(!panel)return;
  const el=id=>document.getElementById('wx-'+id);
  const phases={unbound:'未连接',connecting:'正在连接',online:'已连接',offline:'等待 DSH 启动或更新状态',paused:'已暂停',
    retrying:'网络中断，正在重连',expired:'登录已失效，请暂停后重新扫码',error:'无法读取微信记录，请检查本机权限后重新连接'};
  const results={queued:'正在准备回复',sending:'正在发送',modelFailed:'模型没有回复，请检查 DSH 模型和角色卡',
    unknown:'发送结果未知，已停止重发',accepted:'腾讯已受理',rejected:'腾讯拒绝了发送，请重新发一句',cancelled:'已取消'};
  const login={loading:'正在取二维码',waiting:'用来和角色聊天的微信扫码，在手机上确认。',scanned:'已扫码，请在手机上确认。',
    pin:'请输入微信显示的数字',wrong:'数字不匹配，请重新输入',expired:'二维码已过期，请重新扫码',failed:'未能绑定，请检查网络后重新扫码'};
  const time=n=>n?new Date(n).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'暂无';
  let busy=false,loaded=false,dirty=false,scanning=false,polling;
  function render(v){
    scanning=!!v.login;
    el('state').textContent=phases[v.phase]||'待检查';
    el('state').dataset.online=String(v.phase==='online');
    el('received').textContent=time(v.received);
    el('accepted').textContent=time(v.accepted);
    el('result').textContent=results[v.result]||'等待来信';
    el('model').textContent=v.model||'跟随 DSH 聊天模型';
    if(!dirty||v.enabled)el('card').value=v.card;
    el('card').disabled=v.enabled||scanning;
    const pin=['pin','wrong'].includes(v.login);
    el('verify').hidden=!pin;
    el('notice').textContent=login[v.login]||'';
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
        el('notice').textContent='正在处理…';
        panel.querySelectorAll('button').forEach(b=>b.disabled=true);
      }
      const v=await json('weixin',{action,card:el('card').value,...(action==='pin'?{pin:el('pin').value}:{})},controller.signal);
      if(controller.signal.aborted)return;
      if(action==='pin')el('pin').value='';
      if(v.enabled||action==='cancel')dirty=false;
      render(v);
    }catch(e){if(!controller.signal.aborted){el('notice').textContent=e.message;el('state').textContent='暂时无法确认';}}
    finally{
      if(action==='status')polling=null;else busy=false;
      if(!busy)panel.querySelectorAll('button').forEach(b=>b.disabled=!loaded);
    }
  }
  el('card').onchange=()=>{dirty=true;};
  panel.addEventListener('click',e=>{
    const op=e.target.closest('[data-wx]')?.dataset.wx;
    if(!op||op==='forget'&&!confirm('从本机移除微信连接？下次需要重新扫码。聊天历史会保留。'))return;
    void update(op);
  });
  el('verify').onsubmit=e=>{e.preventDefault();void update('pin');};
  const refresh=()=>{if(!document.hidden&&panel.closest('.view.active'))void update();};
  document.getElementById('services-refresh').addEventListener('click',refresh);
  new MutationObserver(refresh).observe(panel.closest('.view'),{attributes:true,attributeFilter:['class']});
  setInterval(refresh,2500);
})();
