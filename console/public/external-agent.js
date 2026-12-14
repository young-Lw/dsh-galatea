(() => {
  const panel=document.getElementById('external-agent-panel');
  if(!panel)return;
  const find=selector=>panel.querySelector(selector);
  function openSection(key){
    for(const pane of panel.querySelectorAll('[data-agent-pane]'))pane.hidden=pane.dataset.agentPane!==key;
    for(const button of panel.querySelectorAll('.agent-sections [data-agent-open]'))button.setAttribute('aria-pressed',String(button.dataset.agentOpen===key));
    dirty();
  }
  panel.addEventListener('click',event=>{
    const button=event.target.closest('[data-agent-open]');
    if(button){
      openSection(button.dataset.agentOpen);
      if(button.hasAttribute('data-quota-glance')&&state){
        field('quotaAgent').value=button.dataset.quotaGlance;
        say(quotaStatus,'');
        showQuota();
        field('quotaAgent').focus({preventScroll:true});
        find('#external-agent-quota-panel').scrollIntoView({block:'start'});
      }
    }
  });
  const field=name=>find('[name="'+name+'"]');
  const api=body=>json('external-agent',body);
  const options=(select,rows)=>select.replaceChildren(...rows.map(r=>new Option(r.label,r.id)));
  const say=(node,message)=>{if(node.textContent!==message)node.textContent=message;};
  let state,loading=false,refreshId=0,readingOfficialQuota=false;
  const available=()=>[{id:'dsh',label:'DSH'},...state.agents.filter(a=>a.connected)];
  const canPoll=id=>available().some(a=>a.id===id&&a.canPollQuota);
  const agentName=id=>available().find(a=>a.id===id)?.label||id;
  const windowName=id=>({'five-hour':'五小时','weekly':'本周','account':'账户'}[id]||'账户');
  const isFresh=(r,now)=>r.observedAt<=now&&now-r.observedAt<=300000&&r.validUntil>now;
  // Read only confirmed policy here. The two editors below can both contain unsaved drafts.
  function describeRoute(reply,global,handoff,reserves,hasBackup,quota,now){
    const scoped=reply.scope==='owner'||reply.scope==='selected';
    const policy=reply.scope==='global'&&global?.enabled?global:scoped?handoff?.routing:null;
    if(!policy)return ['不自动切换',scoped?'只有选定的私聊使用单独设置，其他会话沿用 DSH。':
      hasBackup?'已连接外部 Agent。选好 QQ 首选回复者并确认后生效。':'QQ 由 DSH 回复，未设置备用回复者。',''];
    const primary=policy.primary,backup=policy.fallbacks?.[0],rule=reserves?.[primary];
    const name=qqAgentName(primary),target=qqAgentName(backup);
    const dual=primary==='antigravity',unit=dual?'percent':rule?.unit||'tokens';
    const limit=rule?.unit===unit?rule.value:0;
    const boundary=limit+(unit==='percent'?'%':' token');
    const stop=(dual?'五小时或本周额度任一':'账户余量')+(limit?'降至 '+boundary+' 或以下':'用尽');
    const restore=dual?'两项新读数都高于 '+boundary:'账户新读数高于 '+boundary;
    const prefix=scoped?'该私聊 · ':'';
    if(!policy.autoSwitch||!backup)return [prefix+(reply.paused?'额度不足，已暂停':'到限暂停'),name+' 的'+stop+' 时暂停回复。','余量未知时，以服务方明确报告用尽为准。'];
    const onBackup=reply.agent!==primary;
    const title=reply.paused?'已暂停 · 等待可用额度':onBackup?'已切到 '+target:'首选 '+name+' · 备用 '+target;
    const blocked=(quota[primary]||[]).filter(r=>isFresh(r,now)&&r.unit===unit&&r.remaining<=limit);
    const reason=blocked.map(r=>windowName(r.window)+'剩余 '+Number(r.remaining.toFixed(2))+(unit==='percent'?'%':' token')).join('，');
    if(reply.paused)return [prefix+title,'有可用额度后，再处理新来信。',''];
    const detail=reason?reason+'，已到 '+boundary+' 保留线。':stop+'，下条普通文字改用 '+target+'。';
    const resume=policy.returnWhenReady?restore+' 后，下次来信切回 '+name+'。':'恢复后不自动切回。';
    return [prefix+title,detail+(reason&&!onBackup?'下条普通文字改用 '+target+'。':''),resume];
  }
  function quotaLines(rows,dual,now){
    return (dual?['five-hour','weekly']:['account']).map(key=>{
      const current=rows.filter(r=>r.window===key).sort((a,b)=>b.observedAt-a.observedAt)[0];
      if(!current||!isFresh(current,now))return {label:dual?windowName(key):'',value:current?'已过期':'未上报'};
      const percent=current.unit==='percent';
      return {label:dual?windowName(key):'',value:percent?Number(current.remaining.toFixed(2))+'%':current.remaining.toLocaleString('zh-CN')+' token',percent:percent?current.remaining:null};
    });
  }
  let lastSummary='';
  function updateGlance(reply){
    if(!state)return;
    const active=available(),multi=active.length>1;
    const glance=find('.agent-glance');
    glance.dataset.multi=String(multi);
    say(find('[data-agent-connected]'),multi?'已接入 '+active.map(a=>a.label).join(' · '):'仅接入 DSH');
    const ready=status?.qqConnection?.connection?.ready??status?.services?.napcat?.ready;
    const waiting=ready===false||status?.managedServices&&status.services?.dsh?.ready===false;
    say(find('[data-effective-label]'),reply?.paused?'QQ 文字回复已暂停':waiting?'QQ 待连接 · 已选回复者':'当前 QQ 文字回复');
    const description=reply?describeRoute(reply,state.globalRouting,state.handoff,state.preferences.reserves,active.some(a=>a.id==='antigravity'),state.quota,Date.now()):['正在读取回复设置','',''];
    for(const [i,part] of ['title','body','return'].entries())say(find('[data-rule-'+part+']'),description[i]);
    const now=Date.now(),list=find('[data-quota-list]');
    const summaries=active.map(a=>({...a,lines:quotaLines(state.quota?.[a.id]||[],!!a.canPollQuota,now),reserve:state.preferences.reserves?.[a.id]}));
    const fingerprint=JSON.stringify(summaries);
    if(lastSummary===fingerprint)return;
    lastSummary=fingerprint;
    const focused=document.activeElement?.dataset?.quotaGlance;
    list.replaceChildren();
    for(const agent of summaries){
      const button=document.createElement('button');
      button.type='button';button.dataset.agentOpen='quota';button.dataset.quotaGlance=agent.id;
      const label=document.createElement('b');
      label.textContent=agent.label;
      button.append(label);
      for(const reading of agent.lines){
        const cell=document.createElement('span');
        cell.textContent=(reading.label?reading.label+' ':'')+reading.value;
        if(reading.percent!=null){
          const meter=document.createElement('meter');
          meter.min=0;meter.max=100;meter.value=reading.percent;
          meter.setAttribute('aria-hidden','true');
          const limit=agent.reserve?.unit==='percent'?agent.reserve.value:0;
          cell.dataset.low=String(reading.percent<=limit);
          cell.append(meter);
        }
        button.append(cell);
      }
      const arrow=document.createElement('i');
      arrow.setAttribute('aria-hidden','true');button.append(arrow);
      list.append(button);
      if(agent.id===focused)button.focus({preventScroll:true});
    }
  }
  const minute=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const quotaStatus=find('[data-quota-status]'),warning=find('[data-low-quota]');
  const monitorBox=find('#external-monitor-enabled'),monitorFields=find('[data-monitor-fields]');
  let monitorEdited=false,monitorSaving=false,monitorPoll;
  function showMonitor(){
    const m=state.monitor;
    clearTimeout(monitorPoll);
    monitorFields.hidden=!canPoll(field('quotaAgent').value);
    if(monitorFields.hidden){monitorEdited=false;monitorFields.disabled=true;say(find('[data-monitor-feedback]'),'');return;}
    if(!m)return;
    if(!monitorEdited)monitorBox.checked=m.enabled;
    monitorFields.disabled=monitorSaving;
    const details=[m.enabled?'Antigravity 后台监测已开启。':'Antigravity 后台监测已关闭。'];
    if(m.lastSuccessAt)details.push('上次取得余量 '+minute(m.lastSuccessAt)+'。');
    if(m.lastError)details.push(m.lastError);
    if(m.checking)details.push('正在查询。');
    else if(m.enabled&&m.nextCheckAt)details.push('下次检查 '+minute(m.nextCheckAt)+'。');
    say(find('[data-monitor-status]'),details.join(''));
    clearTimeout(monitorPoll);
    if(m.enabled&&(m.checking||(!m.lastSuccessAt&&!m.failures))&&!document.hidden&&document.getElementById('view-agents').classList.contains('active')){
      monitorPoll=setTimeout(()=>{if(!document.hidden&&document.getElementById('view-agents').classList.contains('active'))void refreshQuota();},2500);
    }
  }
  monitorBox.addEventListener('change',()=>{
    monitorEdited=monitorBox.checked!==state.monitor.enabled;
    say(find('[data-monitor-feedback]'),monitorEdited?'监测设置有修改，等待确认。':'');
  });
  find('#external-monitor-save').addEventListener('click',async()=>{
    const feedback=find('[data-monitor-feedback]'),enabled=monitorBox.checked;
    monitorSaving=true;monitorFields.disabled=true;
    try{
      const next=await api({action:'quota-monitor',agent:field('quotaAgent').value,enabled});
      state.monitor=next.monitor;state.quota=next.quota;monitorEdited=false;
      say(feedback,enabled?'已开启，控制台服务会自动查询。':'已关闭后台查询。');
    }catch(error){say(feedback,'未保存。'+error.message);}
    finally{monitorSaving=false;showQuota();}
  });

  function showQuota(){
    const id=field('quotaAgent').value,now=Date.now(),rows=state.quota?.[id]||[];
    const readings=[],meters=find('[data-quota-meters]');
    meters.replaceChildren();
    for(const row of rows){
      const name=windowName(row.window),fresh=isFresh(row,now);
      const value=Number(row.remaining.toFixed(2))+(row.unit==='percent'?'%':' token');
      readings.push(name+'剩余'+(fresh?' '+value:'未知（上次读数已过期）')+'，'+minute(row.observedAt)+' 更新'+(row.resetAt?'，'+minute(row.resetAt)+' 重置':''));
      if(fresh&&row.unit==='percent'){
        const label=document.createElement('label'),meter=document.createElement('meter');
        meter.min=0;meter.max=100;meter.value=row.remaining;label.append(name+' ',meter,' '+value);meters.append(label);
      }
    }
    if(canPoll(id)){
      for(const w of ['five-hour','weekly'])if(!rows.some(r=>r.window===w))readings.push(windowName(w)+'余量未知');
    }
    const selected=state.choices?.[id];
    const quotaPool=rows.some(r=>r.pool==='gemini-shared')?'Gemini 共享额度 · ':'';
    const quotaModel=id==='antigravity'&&selected?(selected.modelLabel||selected.model)+'。':'';
    say(find('[data-agent-quota]'),quotaModel+quotaPool+(readings.join('。')||(id==='dsh'?'提供商尚未上报剩余 token。':'这个模型暂无可查询的余量，收到提供商读数后会显示在这里。')));
    updateGlance(status?.home?.reply);
    find('[data-quota-help]').hidden=!canPoll(id);
    field('statusline').value=state.statusLineCommand?'/statusline '+state.statusLineCommand:'';

    const p=state.preferences,low=(state.quota?.[p.primary]||[]).filter(r=>isFresh(r,now)&&r.unit==='percent'&&r.remaining<=10);
    const message=p.warnLow&&low.length?
      agentName(p.primary)+' 额度偏低。'+low.map(r=>windowName(r.window)+'还剩 '+Number(r.remaining.toFixed(2))+'%').join('，')+'。':'';
    warning.hidden=!message;say(warning,message);
    showMonitor();
  }
  async function refreshQuota(requestOfficial=false){
    if(readingOfficialQuota)return;
    const id=++refreshId;
    const button=find('#external-agent-quota');
    if(requestOfficial){
      readingOfficialQuota=true;button.disabled=true;
      say(quotaStatus,'正在向 Antigravity CLI 查询额度…');
    }
    try{
      const next=await api(requestOfficial?{action:'refresh-quota',agent:field('quotaAgent').value}:undefined);
      if(id!==refreshId)return;
      if(!state){initialize(next);return;}
      if(JSON.stringify(next.agents)!==JSON.stringify(state.agents)){
        state.agents=next.agents;state.choices=next.choices;state.preferences=next.preferences;
        syncConnections(next.selected);showChoice();
      }
      state.preferences=next.preferences;
      state.quota=next.quota;state.handoff=next.handoff;state.monitor=next.monitor;state.globalRouting=next.globalRouting;
      showQuota();showGlobal();showManual(next.handoff);
      say(quotaStatus,requestOfficial&&canPoll(field('quotaAgent').value)?'已完成本次官方额度查询。':'');
    }catch(error){
      if(id!==refreshId)return;
      if(state)showQuota();
      say(quotaStatus,'额度读取失败。'+error.message);
    }finally{if(requestOfficial){readingOfficialQuota=false;button.disabled=false;}}
  }
  find('#external-agent-quota').addEventListener('click',()=>refreshQuota(canPoll(field('quotaAgent').value)));
  field('quotaAgent').addEventListener('change',()=>{say(quotaStatus,'');showQuota();});
  find('#external-agent-copy-quota').addEventListener('click',async()=>{
    const command=field('statusline').value;
    if(!command)return;
    try{await navigator.clipboard.writeText(command);say(quotaStatus,'已复制整行，粘贴到 agy 终端后按回车。');}
    catch{field('statusline').select();say(quotaStatus,'已选中命令，按 Ctrl+C 复制。');}
  });
  setInterval(()=>{if(state&&document.getElementById('view-agents').classList.contains('active')&&!document.hidden)void refreshQuota();},30000);

  const globalFields=find('[data-global-fields]'),globalPrimary=find('#external-global-primary'),globalMode=find('#external-global-mode');
  const globalReturn=find('#external-global-return'),globalFeedback=find('[data-global-feedback]');
  const qqAgentName=id=>id==='antigravity'?'Antigravity':'DSH';
  let globalDraft=false,globalSaving=false,globalRevision=null;
  function showGlobal(){
    const current=state.globalRouting||{enabled:false},legacy=state.handoff?.agent&&state.handoff.agent!=='off';
    if(!globalDraft&&!globalSaving){
      globalRevision=current.revision??null;
      globalPrimary.value=current.enabled?current.primary:'off';
      globalMode.value=current.autoSwitch?'switch':'pause';
      globalReturn.checked=current.enabled&&current.autoSwitch?current.returnWhenReady:true;
    }
    const chosen=globalPrimary.value,on=chosen!=='off',switching=on&&globalMode.value==='switch';
    const active=current.activeAgent||current.primary;
    const brief=current.enabled?'全局首选 '+qqAgentName(current.primary)+'。'+(current.routePaused?'当前记录为额度暂停。':'当前选择 '+qqAgentName(active)+'。')+'来信时按最新额度决定。':
      '正在沿用原有聊天方式。'+(legacy?'已有单个私聊选择，其他会话由 DSH 回复。':'日常 QQ 由 DSH 回复。');
    say(find('[data-global-current]'),brief);
    globalFields.disabled=globalSaving;
    find('[data-global-routing-fields]').hidden=!on;
    find('[data-global-return-row]').hidden=!switching;
    const backup=find('[data-global-backup]');
    backup.hidden=!switching;say(backup,switching?(chosen==='antigravity'?'备用 DSH 会使用其已配置模型的额度。':'备用 Antigravity 会使用 Antigravity 已登录账号的额度。'):'');
    const scope=on?'适用于获准的普通私聊文字，以及达到原有接话条件的群聊文字。'+(legacy?'现有的单个私聊设置将暂存。':''):
      (legacy?'沿用已保存的单个私聊设置，其他会话由 DSH 回复。':'日常私聊、群聊沿用 DSH。');
    say(find('[data-global-scope]'),scope);
    const permission=find('[data-global-authorization]'),external=on&&(chosen==='antigravity'||switching);
    permission.hidden=!external;
    find('[data-global-connection]').hidden=!external;
    say(permission,external?'确认后，当 Antigravity 接话时，当前文字和本会话中近期已送达的对话会交给 Antigravity。私人角色卡、其他会话和附件不随全局设置发送。':'');
  }
  for(const control of [globalPrimary,globalMode,globalReturn])control.addEventListener('change',()=>{
    globalDraft=true;showGlobal();say(globalFeedback,'尚未确认，QQ 继续使用已保存的回复设置。');
  });
  find('#external-global-save').addEventListener('click',async()=>{
    const primary=globalPrimary.value,enabled=primary!=='off',autoSwitch=globalMode.value==='switch';
    const routing=enabled?{enabled,primary,autoSwitch,fallbacks:autoSwitch?[primary==='dsh'?'antigravity':'dsh']:[],returnWhenReady:autoSwitch&&globalReturn.checked}:{enabled:false};
    globalSaving=true;globalFields.disabled=true;
    try{
      state.globalRouting=await api({action:'global-routing',routing,expectedRevision:globalRevision});
      refreshId++;
      globalDraft=false;say(globalFeedback,enabled?'已保存。下一条符合条件的 QQ 文字会使用这套设置。':'已恢复原有聊天方式。');
      if(!enabled&&state.handoff?.taskId)void loadItems(state.handoff.taskId).catch(e=>say(manualFeedback,e.message));
      void poll();
    }catch(error){say(globalFeedback,'未保存。'+error.message);}
    finally{globalSaving=false;showGlobal();showManual(state.handoff);}
  });

  const manualFields=find('[data-manual-fields]'),manual=find('#external-manual-agent'),apply=find('#external-manual-save');
  const peer=find('#external-manual-peer'),item=find('#external-planner-item'),manualFeedback=find('[data-manual-feedback]');
  const liveMode=find('#external-live-mode'),liveRecover=find('#external-live-recover'),liveFields=find('[data-live-fields]'),liveFeedback=find('[data-live-status]');
  let liveRun,liveRevision,liveSaving=false;
  function liveHint(){
    const h=state.handoff,active=Boolean(h?.run),switching=liveMode.value==='switch';
    const first=h?.agent==='antigravity'?'Antigravity':'DSH',backup=h?.agent==='antigravity'?'DSH':'Antigravity';
    find('[data-live-recover-row]').hidden=!switching;
    say(find('[data-live-scope]'),active?'这个私聊的首选是'+first+'。'+(switching?'达到额度限制后改由'+backup+'回复。':'达到额度限制后暂停。'):'先选择 DSH 或 Antigravity并确认私聊回复者。');
    if(active&&switching)say(find('[data-live-scope]'),'本私聊的首选是'+first+'。达到限制后，'+backup+'会接到当前来信、最近八轮已送达文字，以及你已为此私聊选中的手账和对应公开卡。');
    liveFields.disabled=!active||liveSaving||state.globalRouting?.enabled===true;
  }
  function showLive(h){
    if(liveRun!==h?.run||liveRevision!==h?.routing?.revision){
      liveRun=h?.run;liveRevision=h?.routing?.revision;
      liveMode.value=h?.routing?.autoSwitch?'switch':'pause';liveRecover.checked=h?.routing?.returnWhenReady??true;
      say(liveFeedback,h?.routing?'该私聊已有额度策略。':'');
    }
    liveHint();
  }
  for(const control of [liveMode,liveRecover])control.addEventListener('change',()=>{
    liveHint();say(liveFeedback,'私聊额度策略有修改，等待确认。');
  });
  find('#external-live-save').addEventListener('click',async()=>{
    const primary=state.handoff.agent,autoSwitch=liveMode.value==='switch';
    const routing={expectedRun:liveRun,primary,autoSwitch,fallbacks:autoSwitch?[primary==='dsh'?'antigravity':'dsh']:[],returnWhenReady:autoSwitch&&liveRecover.checked};
    liveSaving=true;liveFields.disabled=true;
    try{
      state.handoff=await api({action:'live-routing',routing});
      showManual(state.handoff);say(liveFeedback,'已应用到这个 QQ 私聊，从下一轮开始。');
    }catch(error){say(liveFeedback,'未应用。'+error.message);}
    finally{liveSaving=false;liveHint();}
  });
  const clearItems=()=>item.replaceChildren(new Option('只共享文字',''));
  let itemRequest=0,manualSaving=false;
  function showManual(h){
    const names={off:'日常聊天',dsh:'DSH',antigravity:'Antigravity'},last=h?.latest;
    const status={ready:'已保存手账，等候送达',generating:'正在写回复',sending:'正在发送',delivered:'已送达',unconfirmed:'送达待核',cancelled:'已取消',failed:'本轮失败','text-only':'仅支持文字',auth:'需要登录',quota:'额度已用完',timeout:'已超时','model-unavailable':'模型不可用','quota-reserve':'已到额度保留线'};
    const global=state.globalRouting?.enabled===true;
    manualFields.disabled=global||manualSaving;
    const saved=global?'全局设置正在生效。选「沿用原有聊天方式」并确认后，可使用这里的设置。':h?.routePaused?'此私聊已因额度暂停。':'当前使用'+names[h?.activeAgent||h?.agent||'off']+'。';
    say(find('[data-manual-status]'),saved+(last?'上次由'+names[last.agent]+'回复，'+(status[last.status]||'待核')+(last.receipt?'，QQ 消息号 '+last.receipt:'')+'。':''));
    showLive(h);
  }
  const manualEdited=()=>say(manualFeedback,'尚未应用到 QQ 私聊。');
  manual.addEventListener('change',manualEdited);item.addEventListener('change',manualEdited);
  peer.addEventListener('input',()=>{itemRequest++;clearItems();manualEdited();});
  async function loadItems(selected){
    const peerQQ=peer.value.trim(),request=++itemRequest;
    const {items}=await api({action:'planner-items',peerQQ});
    if(request!==itemRequest||peerQQ!==peer.value.trim())return;
    clearItems();item.append(...items.map(r=>new Option(r.label,r.id)));
    item.value=items.some(r=>r.id===selected)?selected:'';
    if(!items.length)say(manualFeedback,'这个私聊没有可选的单次安排。');
  }
  find('#external-planner-load').addEventListener('click',()=>loadItems(item.value).catch(e=>say(manualFeedback,e.message)));
  apply.addEventListener('click',async()=>{
    manualSaving=true;manualFields.disabled=true;
    try{
      state.handoff=await api({action:'manual',agent:manual.value,peerQQ:peer.value.trim(),taskId:item.value});
      showManual(state.handoff);say(manualFeedback,'已应用，从下一条文字私聊开始。');
    }catch(error){say(manualFeedback,'未能应用。'+error.message);}
    finally{manualSaving=false;manualFields.disabled=state.globalRouting?.enabled===true;}
  });

  const routing=find('[data-routing]'),policyStatus=find('[data-routing-result]'),preview=find('[data-preview-result]');
  let draftRules={},savedForm='';
  function readRule(){
    const id=field('primary').value,unit=field('reserveUnit').value;
    if(unit)draftRules[id]={unit,value:field('reserveValue').value};else delete draftRules[id];
  }
  function showRule(){
    const rule=draftRules[field('primary').value];
    field('reserveUnit').value=rule?.unit||'';
    field('reserveValue').value=rule?.value??'';
    showUnit();
  }
  function showUnit(){
    const unit=field('reserveUnit').value;
    find('[data-reserve-input]').hidden=!unit;
    field('reserveValue').disabled=!unit;
    if(unit==='percent')field('reserveValue').max=100;else field('reserveValue').removeAttribute('max');
    say(find('[data-reserve-hint]'),unit==='percent'?'输入 0–100 的整数。':'使用提供商上报的剩余 token 数。');
  }
  function syncPolicyFields(){
    const id=field('primary').value;
    const scope=id==='antigravity'?'达到所选 Antigravity 模型的保留量后，QQ 按已确认的切换规则处理，示例试答暂停。':
      id==='dsh'?'DSH 有可信的余量读数或提供商明确报告用尽时，已确认的 QQ 切换规则会生效。':'达到保留量后，暂停这个 Agent 的示例试答。';
    say(find('[data-policy-scope]'),scope+'低额度提醒只看这里默认查看的 Agent，不会改变 QQ 首选回复者。');
  }
  function readPreferences(validate=false){
    const primary=field('primary').value,reserves={};
    for(const id of Object.keys(draftRules).sort()){
      const {unit,value}=draftRules[id],n=Number(value);
      if(validate&&(String(value).trim()===''||!Number.isSafeInteger(n)||n<0||(unit==='percent'&&n>100))){
        throw Error('请为 '+agentName(id)+' 填写'+(unit==='percent'?' 0–100 的整数百分比。':'非负整数的剩余 token 数。'));
      }
      reserves[id]={unit,value:validate?n:String(value)};
    }
    return {primary,warnLow:field('warnLow').checked,reserves};
  }
  function policyEdited(){
    say(policyStatus,JSON.stringify(readPreferences())===savedForm?'':'额度设置有修改，等待确认。');
    say(preview,'');
  }
  function loadPolicy(){
    const p=state.preferences;
    options(field('primary'),available());
    field('primary').value=available().some(a=>a.id===p.primary)?p.primary:'dsh';
    field('warnLow').checked=p.warnLow;
    draftRules=structuredClone(p.reserves||{});
    showRule();syncPolicyFields();
    savedForm=JSON.stringify(readPreferences());routing.disabled=false;
  }
  field('primary').addEventListener('change',()=>{showRule();syncPolicyFields();policyEdited();});
  field('reserveUnit').addEventListener('change',()=>{showUnit();readRule();policyEdited();});
  field('reserveValue').addEventListener('input',()=>{readRule();policyEdited();});
  field('warnLow').addEventListener('change',policyEdited);
  find('#external-agent-policy').addEventListener('click',async()=>{
    try{
      const preferences=readPreferences(true);
      routing.disabled=true;say(policyStatus,'正在保存…');
      const r=await api({action:'preferences',preferences});
      refreshId++;state.preferences=r.preferences;savedForm=JSON.stringify(readPreferences());
      field('quotaAgent').value=r.preferences.primary;showQuota();say(preview,'');
      say(policyStatus,'已保存。默认查看 '+agentName(r.preferences.primary)+' 的额度，低额度提醒已'+(r.preferences.warnLow?'开启。':'关闭。'));
    }catch(error){say(policyStatus,'未保存。'+error.message);}
    finally{routing.disabled=false;}
  });
  const previewButton=find('#external-agent-rehearse');
  let previewVersion=0;
  function clearPreview(){previewVersion++;say(preview,'');}
  for(const control of [globalPrimary,globalMode,globalReturn])control.addEventListener('change',clearPreview);
  previewButton.addEventListener('click',async()=>{
    const primary=globalPrimary.value;
    if(primary==='off')return;
    const version=++previewVersion,autoSwitch=globalMode.value==='switch';
    const policy={...state.preferences,primary,autoSwitch,fallbacks:autoSwitch?[primary==='dsh'?'antigravity':'dsh']:[],returnWhenReady:autoSwitch&&globalReturn.checked};
    previewButton.disabled=true;
    try{
      const r=await api({action:'rehearse',policy});
      if(version!==previewVersion)return;
      const exhausted=r.exhausted.action==='switch'?'改用 '+agentName(r.exhausted.agent):'暂停回复';
      const recovery=autoSwitch?'；余量恢复后'+(r.bothRecovered.action==='switch'?'切回首选':'继续用备用'):'';
      say(preview,'按当前选择试算：额度耗尽时'+exhausted+recovery+'。');
    }catch(error){if(version===previewVersion)say(preview,'无法预览。'+error.message);}
    finally{previewButton.disabled=false;}
  });

  const connection=find('[data-connection-fields]'),connectionStatus=find('[data-connection-status]');
  const choiceKeys=['model','launcher','executable','proxy'];
  const drafts=new Map(), modelLists=new Map();
  const modelPicker=find('[data-agent-model-picker]'), modelSelect=find('#external-agent-model-choice');
  const labeledOptions=rows=>rows.map(r=>({...r,label:rows.filter(other=>other.label===r.label).length>1?r.label+' ('+r.id+')':r.label}));
  function showModelList(){
    const registered=modelLists.get(field('agent').value);
    const rows=registered?.executable===field('executable').value&&registered?.proxy===field('proxy').value?registered.choices:[];
    modelPicker.hidden=!rows.length;
    options(modelSelect,[{id:'',label:'选择一个模型'},...labeledOptions(rows)]);
    modelSelect.value=rows.some(r=>r.id===field('model').value)?field('model').value:'';
  }
  modelSelect.addEventListener('change',()=>{
    if(!modelSelect.value)return;
    field('model').value=modelSelect.value;
    rememberChoice();
  });

  function readChoice(){
    return {...Object.fromEntries(choiceKeys.map(k=>[k,field(k).value])),wake:field('wake').checked};
  }
  function rememberChoice(){
    const id=field('agent').value,choice=readChoice(),saved=state.choices[id];
    if([...choiceKeys,'wake'].some(k=>choice[k]!==saved[k]))drafts.set(id,choice);else drafts.delete(id);
    say(connectionStatus,drafts.has(id)?'连接设置有修改，等待确认。':'');
  }
  function showChoice(){
    const id=field('agent').value,choice=drafts.get(id)||state.choices[id];
    find('[data-connection-editor]').hidden=!id;
    say(connectionStatus,'');
    if(!id)return;
    find('#external-disconnect').hidden=!state.agents.some(a=>a.id===id&&a.connected);
    say(find('[data-connection-use]'),id==='antigravity'?'确认连接后，可在「QQ 文字回复」选择由它回复，或只使用额度监测。':'此 ACP 连接可读取模型、试答和随控制台唤醒。');
    for(const key of choiceKeys)field(key).value=choice[key]||'';
    field('wake').checked=choice.wake;
    showModelList();
    const launchers=state.agents.filter(a=>state.choices[a.id].wake).map(a=>a.label);
    say(find('[data-wake-list]'),launchers.length?'已选启动器：'+launchers.join('、'):'一键唤醒将启动已配置的本机服务。');
    field('executable').placeholder=id==='antigravity'?'留空使用官方安装位置':'本机 ACP 程序的完整路径';
    say(connectionStatus,drafts.has(id)?'连接设置有修改，等待确认。':'');
  }
  for(const key of choiceKeys)field(key).addEventListener('input',()=>{rememberChoice();showModelList();});
  field('wake').addEventListener('change',rememberChoice);
  field('agent').addEventListener('change',showChoice);
  for(const button of panel.querySelectorAll('[data-agent-action]'))button.addEventListener('click',async()=>{
    const agent=field('agent').value,action=button.dataset.agentAction;
    connection.disabled=true;
    say(connectionStatus,{sample:'正在等示例回复…',models:'正在读取模型列表…',check:'正在检查连接…',save:'正在保存…'}[action]);
    try{
      const choice=readChoice();
      for(const k of choiceKeys)choice[k]=choice[k].trim();
      const reply=await api({...choice,agent,action});
      if(action==='save'){
        refreshId++;state=reply;drafts.delete(agent);syncConnections(agent);showChoice();showQuota();showGlobal();say(connectionStatus,choice.wake?'已保存 '+agentName(agent)+' 的连接，启动器文件已找到。':'已保存 '+agentName(agent)+' 的连接与模型。');void poll();
      }else if(action==='models'&&reply.status==='models'){
        modelLists.set(agent,{executable:field('executable').value,proxy:field('proxy').value,choices:reply.choices});
        showModelList();say(connectionStatus,reply.message);
      }else say(connectionStatus,(drafts.has(agent)?'连接设置尚未保存。':'')+
        (reply.status==='answered'?(modelLists.get(agent)?.choices.find(r=>r.id===reply.model)?.label||reply.model||'当前模型')+' · '+reply.answer:reply.message));
    }catch(error){say(connectionStatus,(action==='save'?'未保存。':'')+error.message);}
    finally{connection.disabled=false;}
  });
  find('#external-disconnect').addEventListener('click',async()=>{
    const agent=field('agent').value;connection.disabled=true;
    try{
      const next=await api({action:'disconnect',agent});refreshId++;state=next;drafts.delete(agent);
      syncConnections(next.selected);showChoice();showQuota();showGlobal();
      say(connectionStatus,'已停用。重新接入时可以沿用已填的路径和模型。');void poll();
    }catch(error){say(connectionStatus,error.message);}finally{connection.disabled=false;}
  });
  const dshRead=document.getElementById('dsh-models'), dshPicker=document.getElementById('dsh-model-picker');
  const dshOptions=document.getElementById('dsh-model-options'), dshStatus=document.getElementById('dsh-model-status');
  dshRead.addEventListener('click',async()=>{
    dshRead.disabled=true;say(dshStatus,'正在读取 DSH 已连接提供商的模型…');
    try{
      const result=await api({action:'dsh-models'});
      if(result.choices.length){options(dshOptions,labeledOptions(result.choices));dshPicker.hidden=false;say(dshStatus,'已读取 '+result.choices.length+' 个模型。'+(result.unavailable.length?'有提供商未返回列表。':''));}
      else{dshPicker.hidden=true;say(dshStatus,result.status==='offline'?'DSH 暂未返回列表。请启动宿主后重试。':'已连接的提供商暂时没有可选模型。可在下方填写已知的模型 ID。');}
    }catch(error){say(dshStatus,error.message);}
    finally{dshRead.disabled=false;}
  });
  for(const [button,target] of [['dsh-use-chat','chatModelRoute'],['dsh-use-background','backgroundModelRoute']]){
    document.getElementById(button).addEventListener('click',()=>{
      if(!dshOptions.value)return;
      const input=document.querySelector('[data-setting="'+target+'"]');
      input.value=dshOptions.value;input.dispatchEvent(new Event('input',{bubbles:true}));
      say(dshStatus,'已填入所选模型，点页面底部的「保存设置」确认。');
    });
  }
  function syncConnections(selected){
    const active=state.agents.filter(a=>a.connected);
    say(find('[data-connections-summary]'),active.length?'已接入 '+active.map(a=>a.label).join('、')+'。':'仅使用 DSH。想试其他 Agent 时，可以在下方添加。');
    options(field('agent'),[{id:'',label:active.length?'选择要管理或添加的连接':'不接入外部 Agent（仅用 DSH）'},...state.agents.map(a=>({...a,label:(a.connected?'已接入 · ':'添加 · ')+a.label}))]);field('agent').value=selected||'';
    for(const select of [field('primary'),field('quotaAgent')]){
      const previous=select.value||state.preferences.primary;
      options(select,available());select.value=available().some(a=>a.id===previous)?previous:'dsh';
    }
    const hasExternal=active.some(a=>a.id==='antigravity');
    for(const [select,value] of [[globalPrimary,'antigravity'],[manual,'antigravity'],[globalMode,'switch'],[liveMode,'switch']]){
      const option=select.querySelector('option[value="'+value+'"]');option.disabled=option.hidden=!hasExternal;
      if(!hasExternal&&select.value===value)select.selectedIndex=0;
    }
  }
  function initialize(next){
    state=next;syncConnections(state.selected);
    field('quotaAgent').disabled=false;showQuota();showChoice();loadPolicy();showGlobal();
    manual.value=state.handoff?.agent||'off';peer.value=state.handoff?.peerQQ||'';
    showManual(state.handoff);if(!state.globalRouting?.enabled&&state.handoff?.taskId)void loadItems(state.handoff.taskId).catch(e=>say(manualFeedback,e.message));
    say(find('[data-agent-question]'),state.sample);
    connection.disabled=false;apply.disabled=false;
  }
  function load(){
    if(!state&&!loading)loading=api().then(initialize).catch(error=>{say(find('[data-rule-title]'),'设置读取失败，请重新进入本页');say(find('[data-quota-list]'),'额度未知');say(find('[data-agent-connected]'),'连接状态未知');say(quotaStatus,'设置读取失败。'+error.message);}).finally(()=>{loading=false;});
    return loading;
  }
  window.agentConnections={ready:load,open:openSection,updateGlance};
  document.addEventListener('click',async event=>{
    const link=event.target.closest('[data-home-agent-target]');
    if(!link)return;
    go('agents');
    await load();
    if(!state||!document.getElementById('view-agents').classList.contains('active'))return;
    if(link.dataset.connectionAgent){field('agent').value=link.dataset.connectionAgent;showChoice();}
    focusConsoleControl(document.getElementById(link.dataset.homeAgentTarget));
  });
  document.addEventListener('social-view-changed',({detail})=>{if(detail==='agents')void load();});
  if(document.getElementById('view-agents')?.classList.contains('active'))void load();
})();
