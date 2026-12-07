(() => {
  const panel = document.getElementById('external-agent-panel');
  if (!panel) return;
  const field = name => panel.querySelector('[name="'+name+'"]');
  const result = panel.querySelector('[role="status"]');
  const buttons = [...panel.querySelectorAll('[data-agent-action]')];
  let state, running = false;
  const routing=panel.querySelector('[data-routing]');
  const routingResult=panel.querySelector('[data-routing-result]');
  const available = () => [{id:'dsh',label:'DSH'},...state.agents];
  const manual=panel.querySelector('#external-manual-agent'),apply=panel.querySelector('#external-manual-save');
  const peer=panel.querySelector('#external-manual-peer'),item=panel.querySelector('#external-planner-item');
  const clearItems=()=>item.replaceChildren(new Option('只交接文字',''));
  peer.addEventListener('input',clearItems);
  async function loadItems(selected){
    const requested=peer.value.trim(),r=await json('external-agent',{action:'planner-items',peerQQ:requested});
    if(peer.value.trim()!==requested)return;
    clearItems();item.append(...r.items.map(t=>new Option(t.label,t.id)));
    item.value=selected||'';
  }
  panel.querySelector('#external-planner-load').addEventListener('click',()=>loadItems(item.value).catch(e=>{result.textContent=e.message;}));
  function showManual(h){
    const labels={off:'日常聊天',dsh:'DSH',antigravity:'氢'};
    const last=h?.latest;
    const progress={generating:'生成中',sending:'正在发送',delivered:'已送达',unconfirmed:'送达待核，已停止重发',cancelled:'已取消',failed:'本轮失败','text-only':'接班只支持纯文字',auth:'需要登录',quota:'额度已用完',timeout:'已超时','model-unavailable':'模型不可用','quota-reserve':'已到额度保留线'};
    panel.querySelector('[data-manual-status]').textContent='下轮使用'+labels[h?.agent||'off']+'。'+(last?'最近一轮由'+labels[last.agent]+'处理，'+(progress[last.status]||'待核')+(last.receipt?'，QQ 消息号 '+last.receipt:'')+'。':'');
  }
  apply.addEventListener('click',async()=>{
    apply.disabled=true;
    try{state.handoff=await json('external-agent',{action:'manual',agent:manual.value,peerQQ:peer.value.trim(),taskId:item.value});showManual(state.handoff);}
    catch(e){panel.querySelector('[data-manual-status]').textContent=e.message;}finally{apply.disabled=false;}
  });
  function showQuota() {
    const id=field('quotaAgent').value,now=Date.now(),rows=state.quota?.[id]??[];
    const names={'five-hour':'五小时','weekly':'本周','account':'账户'};
    const time=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const describe=r=>{
      const fresh=r.observedAt<=now && now-r.observedAt<=300000 && r.validUntil>now;
      return (names[r.window]||'账户')+'：'+(fresh?Number(r.remaining.toFixed(2))+(r.unit==='percent'?'%':' token'):'未知（读数已过期）')+
        '，'+time(r.observedAt)+' 上报'+(r.resetAt?'，'+time(r.resetAt)+' 重置':'');
    };
    const text=rows.map(describe);
    const meters=panel.querySelector('[data-quota-meters]');meters.replaceChildren();
    for(const r of rows.filter(r=>r.unit==='percent' && r.observedAt<=now && now-r.observedAt<=300000 && r.validUntil>now)){
      const label=document.createElement('label'),meter=document.createElement('meter');
      meter.min=0;meter.max=100;meter.value=r.remaining;
      label.append((names[r.window]||'账户')+'剩余 ',meter,' '+r.remaining+'%');meters.append(label);
    }
    if(id==='antigravity')for(const w of ['five-hour','weekly'])if(!rows.some(r=>r.window===w))text.push(names[w]+'：未知');
    panel.querySelector('[data-agent-quota]').textContent=text.join('。')||(id==='dsh'?'暂无提供商上报的剩余 token。':'账户余量未知。');
    panel.querySelector('[data-quota-help]').hidden=id!=='antigravity';
    field('statusline').value=state.statusLineCommand||'请见使用手册';
  }
  async function updateQuota(){
    try{const next=await json('external-agent');state.quota=next.quota;showQuota();showManual(next.handoff);}catch(e){result.textContent=e.message;}
  }
  document.getElementById('external-agent-quota').addEventListener('click',updateQuota);
  document.getElementById('external-agent-copy-quota').addEventListener('click',async()=>{
    if(!state.statusLineCommand)return;
    try{await navigator.clipboard.writeText(state.statusLineCommand);result.textContent='已复制状态栏命令。';}
    catch{field('statusline').select();result.textContent='已选中命令，按 Ctrl+C 复制。';}
  });
  field('quotaAgent').addEventListener('change',showQuota);
  setInterval(()=>{if(state && document.getElementById('view-agents')?.classList.contains('active')&&!document.hidden)void updateQuota();},30000);
  function fallbackChoices(prefer) {
    const others=available().filter(a=>a.id!==field('primary').value);
    field('fallback').replaceChildren(...others.map(a=>new Option(a.label,a.id)));
    if(others.some(a=>a.id===prefer)) field('fallback').value=prefer;
    field('fallback').disabled=!field('autoSwitch').checked;
    field('warnLow').disabled=field('autoSwitch').checked;
    field('returnWhenReady').disabled=!field('autoSwitch').checked;
  }
  function showPolicy() {
    const p=state.policy;
    field('primary').replaceChildren(...available().map(a=>new Option(a.label,a.id)));
    field('primary').value=available().some(a=>a.id===p.primary)?p.primary:'dsh';
    field('autoSwitch').checked=p.autoSwitch;
    field('warnLow').checked=p.warnLow;
    field('returnWhenReady').checked=!p.autoSwitch || p.returnWhenReady!==false;
    fallbackChoices(p.fallbacks[0]);
    showReserve();
    routing.disabled=false;
  }
  function showReserve(){
    const rule=state.policy.reserves?.[field('primary').value];
    field('reserveUnit').value=rule?.unit||'';
    field('reserveValue').value=rule?.value??'';
    field('reserveValue').disabled=!rule;
    if(rule?.unit==='percent')field('reserveValue').max=100;else field('reserveValue').removeAttribute('max');
  }
  field('primary').addEventListener('change',showReserve);
  field('reserveUnit').addEventListener('change',()=>{
    field('reserveValue').disabled=!field('reserveUnit').value;
    if(field('reserveUnit').value==='percent')field('reserveValue').max=100;
    else field('reserveValue').removeAttribute('max');
  });
  for(const name of ['autoSwitch','primary'])field(name).addEventListener('change',()=>fallbackChoices(field('fallback').value));
  for(const [id,action] of [['external-agent-policy','policy'],['external-agent-rehearse','rehearse']]){
    document.getElementById(id).addEventListener('click',async()=>{
      const autoSwitch=field('autoSwitch').checked;
      const policy={primary:field('primary').value,autoSwitch,fallbacks:autoSwitch?[field('fallback').value]:[],warnLow:!autoSwitch&&field('warnLow').checked};
      policy.returnWhenReady=field('returnWhenReady').checked;
      policy.reserves={...state.policy.reserves};
      const unit=field('reserveUnit').value;
      if(unit){
        if(!field('reserveValue').value || !field('reserveValue').checkValidity()){routingResult.textContent='请填写有效的额度保留线。';return;}
        policy.reserves[policy.primary]={unit,value:Number(field('reserveValue').value)};
      }else delete policy.reserves[policy.primary];
      routing.disabled=true;
      try{
        const r=await json('external-agent',{action,policy});
        if(action==='policy'){state.policy=r.policy;routingResult.textContent='接班演练设置已保存。';}
        else {
          const name=available().find(a=>a.id===r.exhausted.agent)?.label;
          const decision=x=>x.action==='switch'?'切到 '+(available().find(a=>a.id===x.agent)?.label||x.agent):({pause:'暂停回复',warn:'提醒',stay:'继续使用'}[x.action]);
          const recovery=autoSwitch?' 五小时恢复、周额度仍为零时，留在备用。两者均恢复时'+(r.bothRecovered.action==='switch'?'在下一轮切回首选。':'继续使用备用。'):'';
          routingResult.textContent='额度耗尽时'+(name?'切到 '+name:'暂停回复')+'。报告剩余 5% 时'+decision(r.low)+'。'+(r.reserve?'正好到保留线时'+decision(r.reserve)+'。':'')+'余量未知时不预警。'+recovery;
        }
      }catch(e){routingResult.textContent=e.message;}finally{routing.disabled=false;}
    });
  }
  function showChoice() {
    const choice = state.choices[field('agent').value];
    for (const key of ['model','launcher','executable','proxy']) field(key).value = choice[key] || '';
    field('wake').checked = choice.wake;
    const launchers=state.agents.filter(a=>state.choices[a.id].wake).map(a=>a.label);
    panel.querySelector('[data-wake-list]').textContent=launchers.length?'一键唤醒还会打开 '+launchers.join('、')+'。':'一键唤醒只启动已配置的本机服务。';
    showQuota();
    field('executable').placeholder = choice.agent === 'antigravity' ? '留空使用官方安装位置的 agy.exe' : '本机 ACP 程序的完整路径';
    result.textContent = '';
  }
  async function load() {
    if (state || running) return;
    running = true;
    try {
      state = await json('external-agent');
      field('agent').replaceChildren(...state.agents.map(agent => new Option(agent.label,agent.id)));
      field('agent').value = state.selected;
      field('quotaAgent').replaceChildren(...available().map(a=>new Option(a.label,a.id)));
      const configured=state.agents.filter(a=>state.choices[a.id]?.wake);
      field('quotaAgent').value=state.handoff?.agent&&state.handoff.agent!=='off'?state.handoff.agent:
        configured.length===1?configured[0].id:state.policy?.primary||'dsh';
      showChoice();
      showPolicy();
      manual.value=state.handoff?.agent||'off';panel.querySelector('#external-manual-peer').value=state.handoff?.peerQQ||'';apply.disabled=false;showManual(state.handoff);
      if(state.handoff?.taskId)await loadItems(state.handoff.taskId);
      panel.querySelector('[data-agent-question]').textContent = state.sample;
      panel.querySelector('fieldset').disabled = false;
    } catch (error) {result.textContent = error.message;} finally {running = false;}
  }
  field('agent').addEventListener('change',showChoice);
  for (const button of buttons) button.addEventListener('click', async () => {
    if (running || !state) return;
    running = true;
    panel.querySelector('fieldset').disabled = true;
    const action = button.dataset.agentAction;
    result.textContent = action === 'sample' ? '正在等 Agent 回复虚构来信…' : action === 'check' ? '正在检查 ACP 连接…' : '正在保存…';
    try {
      const payload = Object.fromEntries(['agent','model','launcher','executable','proxy'].map(key => [key,field(key).value.trim()]));
      const reply = await json('external-agent',{...payload,wake:field('wake').checked,action});
      if (action === 'save') {state=reply;showChoice();result.textContent='已保存外部 Agent 设置。';}
      else result.textContent = reply.status === 'answered' ? (reply.model || 'Agent 默认模型')+'\n'+reply.answer : reply.message;
    } catch (error) {result.textContent = error.message;} finally {running=false;panel.querySelector('fieldset').disabled=false;}
  });
  document.addEventListener('social-view-changed',({detail}) => {if(detail==='agents')void load();});
  if(document.getElementById('view-agents')?.classList.contains('active'))void load();
})();
