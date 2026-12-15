(() => {
  const panel = document.querySelector('#reminder-panel');
  const list = document.querySelector('#reminder-list');
  const watchesList = document.querySelector('#planner-watch-list');
  const watchNotice = document.querySelector('#planner-tracking-notice');
  const notice = document.querySelector('#reminder-notice');
  const refresh = document.querySelector('#reminder-refresh');
  const tracking = document.querySelector('#planner-tracking');
  const detail = document.querySelector('#planner-detail');
  const detailBody = document.querySelector('#planner-detail-body');
  const detailNotice = document.querySelector('#planner-detail-notice');
  const detailReturn = document.querySelector('#planner-detail-return');
  const kinds = {once:'单次', daily:'每日', weekdays:'工作日（周一至周五）', weekly:'每周'};
  const states = {active:'进行中', paused:'已暂停', cancelled:'已取消', completed:'已结束'};
  const outcomes = {
    claimed:'本次已到期，正在准备', sending:'正在发送，等待回执', confirmed:'平台已确认发送',
    offered:'已交给主动聊天，可自然跳过', unknown:'送达未知，本次不会再发', failed:'发送失败', skipped:'本次已跳过',
  };
  const reasons = {
    mention_skipped:'本次没有抽中聊天机会，或主动聊天已关闭', no_opportunity:'当前没有合适的主动聊天机会', record_only:'只记在手账', quiet:'静默时段或会话禁言', permission:'未能确认原会话的发送权限', disabled:'提醒已关闭',
    rate_limited:'已达频率限制', offline:'当时离线', expired:'已过补发时间', edited:'安排已修改',
    no_receipt:'未收到平台回执', coalesced:'多个时点已错过，只处理最近一次',
  };
  const days = ['','周一','周二','周三','周四','周五','周六','周日'];
  let busy = false;
  let loaded = false;
  let entry;

  function hasDraft(){
    return [list,watchesList].some(container=>[...container.querySelectorAll('form')].some(form=>
      !Object.hasOwn(form.dataset,'originalAt') || Object.hasOwn(form.dataset,'dirty')));
  }
  function setNotice(text){
    notice.textContent=text;
    watchNotice.textContent=text;
    if(detail?.open)detailNotice.textContent=text;
  }

  detailReturn?.addEventListener('click',()=>detail.close());
  detail?.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  detail?.addEventListener('close',()=>{
    if(!entry)return;
    const {placeholder,source,scroll,entryKey,slot,inTracking}=entry;
    entry=null;
    placeholder.replaceWith(detailBody.firstElementChild);
    window.plannerHandbook.restoreTrackingFilter();
    const fallback=document.querySelector(inTracking?'#planner-tracking-scope':slot!==undefined?'#planner-show-calendar':'#planner-agenda-scope');
    const target=source?.isConnected?source:entryKey
      ? document.querySelector('[data-planner-entry="'+CSS.escape(entryKey)+'"]')
      : slot!==undefined?document.querySelector('[data-slot="'+slot+'"]'):null;
    (target??fallback)?.focus({preventScroll:true});
    if(inTracking)tracking.scrollTop=scroll;
    else window.scrollTo({top:scroll,behavior:'instant'});
  });

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function button(label, task, callback) {
    const el = node('button', label, 'button ghost small');
    el.type = 'button';
    el.setAttribute('aria-label', label + ' · ' + (task.text ?? task.url));
    el.addEventListener('click', callback);
    return el;
  }
  function moment(ms, zone) {
    if (!Number.isFinite(ms)) return '—';
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
    }).format(ms);
  }
  function scheduleText(s) {
    const day = s.kind === 'weekly' ? days[s.weekday] : s.kind === 'once' ? s.date : '';
    return [kinds[s.kind], day, s.time, s.startDate?'从 '+s.startDate+' 起':''].filter(Boolean).join(' ');
  }
  function choice(select, value, label) {
    const option = node('option', label);
    option.value = value;
    select.append(option);
  }
  function input(type, value) {
    const el = document.createElement('input');
    el.type = type;
    el.value = value;
    return el;
  }
  function field(label, control) {
    const el = node('label', label, 'field');
    el.append(control);
    return el;
  }

  function editForm(row, task, actions) {
    actions.hidden = true;
    const s = task.schedule;
    const form = node('form', undefined, 'reminder-edit');
    const fields = node('fieldset');
    fields.append(node('legend','修改提醒安排'));
    const kind = node('select');
    for (const [value,label] of Object.entries(kinds)) choice(kind,value,label);
    kind.value = s.kind;
    const time = input('time',s.time), date = input('date',s.date ?? ''), weekday = node('select');
    time.required = true;
    days.slice(1).forEach((day,i) => choice(weekday,String(i+1),day));
    weekday.value = String(s.weekday ?? 1);
    const zone = input('text',s.timeZone);
    zone.required = true;
    zone.maxLength = 100;
    zone.placeholder = '例如 Asia/Shanghai';
    const grace = input('number',String(task.catchUpMinutes));
    grace.min = '0'; grace.max = '1440'; grace.step = '1'; grace.required = true;
    const dateLabel = field('日期',date), weekdayLabel = field('星期',weekday);
    const startDate = input('date',s.startDate??''), startLabel=field('起始日期（可选）',startDate);
    fields.append(field('重复方式',kind), dateLabel, weekdayLabel, field('提醒时间',time),
      startLabel,field('时区',zone), field('错过后可补发的分钟数',grace));
    fields.append(node('p','填 0 表示错过即跳过。最多 1440 分钟，只补最近一次。','muted'));
    function showFields() {
      dateLabel.hidden = kind.value !== 'once';
      date.disabled = dateLabel.hidden;
      date.required = !dateLabel.hidden;
      weekdayLabel.hidden = kind.value !== 'weekly';
      weekday.disabled = weekdayLabel.hidden;
      startLabel.hidden=kind.value==='once';startDate.disabled=startLabel.hidden;
    }
    kind.addEventListener('change',showFields);
    showFields();
    const buttons = node('div',undefined,'button-row');
    const save = node('button','保存新安排','button primary small'); save.type = 'submit';
    const discard = button('放弃改期',task,() => {
      form.remove(); actions.hidden = false; actions.firstElementChild.focus();
    });
    buttons.append(save,discard);
    fields.append(buttons);
    form.append(fields);
    form.addEventListener('submit',event => {
      event.preventDefault();
      const schedule = {kind:kind.value,time:time.value,timeZone:zone.value.trim()};
      if (schedule.kind === 'once') schedule.date = date.value;
      if (schedule.kind !== 'once' && startDate.value) schedule.startDate=startDate.value;
      if (schedule.kind === 'weekly') schedule.weekday = Number(weekday.value);
      void change(row,task,'reschedule',{schedule,catchUpMinutes:Number(grace.value)});
    });
    row.append(form);
    kind.focus();
  }

  const modes={changes:'有变化再通知',digest:'定时汇总',query:'仅供查询'};
  const checked={pending:'等待首次核查',baseline:'已建立基线',unchanged:'已查无变化',added:'发现新增',
    revised:'发现条目修订',mixed:'发现新增和修订',failed:'检查失败',review:'旧版本重新出现，待核对'};
  const checkReasons={
    budget:'本时段公开网页读取额度已用完。', network:'连接订阅源失败或超时。', http:'订阅源返回了失败状态。',
    proxy_route:'上次检查被代理路径拦下。B 站公开投稿可按 UID 重新核对，普通来源需可核验的直连路径。',
    invalid_source:'网址或跳转目标未通过公开来源校验。', permission:'未能确认原会话的访问权限。',
    access_revoked:'本次授权已失效，已停止读取。', unreadable:'来源未返回可核对的条目清单。',
    platform_restricted:'B 站暂未允许读取公开投稿列表。可以打开 UP 主空间查看；本次未能判断有无更新。',
    invalid_feed:'条目不完整，无法可靠判断变化。', too_large:'来源内容超过单次核查容量。',
    source_conflict:'同一条目在这次读取中出现了相互矛盾的版本。', stale_cache:'现有缓存早于这次委托，需要重新核查。',
    history_limit:'本任务的版本记录已达到容量上限，无法再可靠记录新变化。',
    unavailable:'读取服务暂时不可用。', check_failed:'本次核查未完成，具体原因尚未确定。'
  };
  function select(options,value) {
    const el=node('select');
    for(const [key,label] of Object.entries(options)) choice(el,key,label);
    el.value=value;
    return el;
  }
  function watchForm(row,t,actions) {
    actions.hidden=true;
    const form=node('form',undefined,'reminder-edit'), fields=node('fieldset');
    fields.append(node('legend','修改持续关注'));
    const mode=select(modes,t.mode), freq=input('number',t.intervalMinutes);
    freq.min='15';freq.max='10080';freq.required=true;
    const uploads=t.sourceKind==='bili_uploads';
    const filter=select(uploads?{all:'公开视频投稿'}:{all:'全部条目',stable:'来源标注的正式版'},uploads?'all':t.filter);
    const contains=input('text',t.titleContains??'');contains.maxLength=80;
    fields.append(field('核查间隔（分钟）',freq));
    if(!uploads && !t.condition)fields.append(field('筛选条目',filter));
    if(!t.condition)fields.append(field('标题须包含（可留空）',contains));
    fields.append(field('通知方式',mode));
    const calendar=node('div'), rule=select({daily:'每天',weekdays:'工作日',weekly:'每周'},t.schedule?.kind??'weekly');
    const day=select(Object.fromEntries(days.slice(1).map((s,i)=>[i+1,s])),String(t.schedule?.weekday??5));
    const clock=input('time',t.schedule?.time??'18:00'),zone=input('text',t.schedule?.timeZone??'Asia/Hong_Kong');
    const dayField=field('星期',day),digestStart=input('date',t.schedule?.startDate??'');
    calendar.append(field('汇总周期',rule),dayField,field('发送时间',clock),field('汇总时区',zone),field('汇总起始日期（可选）',digestStart));
    function showCalendar(){
      calendar.hidden=mode.value!=='digest';dayField.hidden=rule.value!=='weekly';
      clock.required=zone.required=!calendar.hidden;
    }
    mode.addEventListener('change',showCalendar);rule.addEventListener('change',showCalendar);showCalendar();
    const check=t.checkSchedule;
    const checkKind=select({interval:'按间隔',...kinds},check?.kind??'interval');
    const checkCalendar=node('div'),checkTime=input('time',check?.time??'09:00');
    const checkZone=input('text',check?.timeZone??'Asia/Hong_Kong');
    const checkDay=select(Object.fromEntries(days.slice(1).map((s,i)=>[i+1,s])),String(check?.weekday??1));
    const startCheck=input('date',check?.date??check?.startDate??''),checkDayLabel=field('核查星期',checkDay);
    checkCalendar.append(field('核查时间',checkTime),field('核查时区',checkZone),checkDayLabel,field('核查日期或起始日期',startCheck));
    function showCheck(){
      const timed=checkKind.value!=='interval';
      checkCalendar.hidden=!timed;freq.disabled=timed;checkTime.required=checkZone.required=timed;
      startCheck.required=checkKind.value==='once';checkDayLabel.hidden=checkKind.value!=='weekly';
    }
    checkKind.addEventListener('change',showCheck);showCheck();
    const save=node('button','保存关注设置','button primary small');save.type='submit';
    fields.append(field('检查方式',checkKind),checkCalendar,calendar,save,button('放弃修改',t,()=>{form.remove();actions.hidden=false;actions.firstElementChild.focus();}));
    form.append(fields);
    form.addEventListener('submit',e=>{
      e.preventDefault();
      const patch={mode:mode.value,filter:filter.value,titleContains:contains.value.trim(),intervalMinutes:Number(freq.value)};
      if (checkKind.value!=='interval')patch.checkSchedule={kind:checkKind.value,time:checkTime.value,timeZone:checkZone.value.trim(),
        ...(checkKind.value==='weekly'?{weekday:Number(checkDay.value)}:{}),
        ...(checkKind.value==='once'?{date:startCheck.value}:startCheck.value?{startDate:startCheck.value}:{})};
      else if(check)patch.checkSchedule=null;
      if (mode.value==='digest')patch.schedule={kind:rule.value,time:clock.value,timeZone:zone.value.trim(),
        ...(rule.value==='weekly'?{weekday:Number(day.value)}:{}),...(digestStart.value?{startDate:digestStart.value}:{})};
      void change(row,t,'reschedule',{patch});
    });
    row.append(form);freq.focus();
  }
  function watchRow(t) {
    const row=node('article',undefined,'reminder-row'),header=node('header');
    row.id='planner-task-'+t.id;row.dataset.scope=t.scope;
    const zone=t.schedule?.timeZone??'Asia/Hong_Kong', dest=t.scope.split(':');
    const uploads=t.sourceKind==='bili_uploads';
    const goal=t.condition?.kind==='fact'?t.condition.text:t.condition?.kind==='updates'?(t.condition.text?'新增含「'+t.condition.text+'」的正文':'网页新增正文'):t.condition?.kind==='registration'?'等报名开放':t.condition?'等网页出现「'+t.condition.text+'」':'';
    const title=t.sourceTitle || goal || (uploads?'B 站 UP 主 · UID '+new URL(t.url).pathname.split('/')[1]:t.url);
    const status=states[t.status]??'已结束';
    const summary=node('button',undefined,'planner-watch-summary');
    summary.type='button';summary.setAttribute('aria-haspopup','dialog');
    summary.dataset.plannerEntry='watch:'+t.id;
    const info=node('span');
    info.append(node('strong',title),node('small',t.nextCheckAt?'下次核查 '+moment(t.nextCheckAt,zone):'当前没有下次核查'));
    summary.append(info,node('span',status,'mini-tag'));
    summary.addEventListener('click',()=>window.myReminderPanel.show(t.id,null,summary,'返回追踪列表'));
    header.append(node('strong',title),node('small',status,'mini-tag'));
    row.append(summary);
    row.append(header,node('p',[dest[0]==='private'?'私聊 '+dest[1]:'群聊 '+dest[1],
      t.checkSchedule?'核查 '+scheduleText(t.checkSchedule)+'（'+t.checkSchedule.timeZone+'）':'每 '+t.intervalMinutes+' 分钟核查',modes[t.mode],goal?'':(uploads?'只报新投稿':t.filter==='stable'?'只看正式版':'全部条目'),
      t.titleContains?'标题含「'+t.titleContains+'」':''].filter(Boolean).join(' · '),'muted'));
    if(t.sourceTitle && goal)row.append(node('p',goal));
    if(t.condition){
      const link=node('a',t.url);
      link.href=t.url;link.target='_blank';link.rel='noopener noreferrer';row.append(link);
    }
    if (uploads) {
      const url=new URL(t.url);
      const source=node('a','查看 UP 主空间（'+url.pathname.split('/')[1]+'）');
      source.href=t.url;source.target='_blank';source.rel='noopener noreferrer';row.append(source);
    }
    if (t.nextDigestAt)row.append(node('p','下次汇总　'+moment(t.nextDigestAt,zone)+'（'+zone+'）'));
    if (t.endAt)row.append(node('p','关注截止　'+moment(t.endAt,zone)+'（'+zone+'）'));
    row.append(node('p','上次结果　'+(t.condition&&t.lastResult==='failed'?'未能确认当前状态':checked[t.lastResult]??'等待核对')));
    if(t.lastResult==='failed')row.append(node('p',(t.condition?t.failureReason:null)??checkReasons[t.lastError]??t.failureReason??checkReasons.check_failed,t.condition?'planner-watch-latest':'muted'));
    function quote(parent,label,claim){
      const line=node('p',label+'「'+claim.quote+'」 ');
      const link=node('a','查看公告');link.href=claim.url;link.target='_blank';link.rel='noopener noreferrer';
      line.append(link);parent.append(line);
    }
    for(const claim of t.factConflict??[])quote(row,'待核对　',claim);
    if(t.condition&&t.pageEvidence)row.append(node('p','上次成功看到　'+t.pageEvidence));
    const latest=t.changes?.find(c=>c.decision==='match');
    if(latest&&(!t.condition||t.condition.kind==='updates'))row.append(node('p',(latest.kind==='added'?'最近新增　':'最近修订　')+latest.title,'planner-watch-latest'));
    if(t.nextCheckAt)row.append(node('p','下次核查　'+moment(t.nextCheckAt,zone)+'（'+zone+'）','muted'));
    const history=node('details',undefined,'reminder-receipt');history.append(node('summary','核查记录与条目'));
    if (uploads)history.append(node('p','每次查看最近 20 条公开视频。改名会记入核查记录；离线较久时可能漏过已移出清单的投稿。','muted'));
    if (t.lastCheckAt)history.append(node('p','最近尝试　'+moment(t.lastCheckAt,zone)+'（'+zone+'）'));
    history.append(node('p',t.lastSuccessAt?'上次成功　'+moment(t.lastSuccessAt,zone)+'（'+zone+'）':'尚未成功读取这个来源。'));
    if (t.lastDelivery)history.append(node('p','最近通知　'+(outcomes[t.lastDelivery.outcome]??'等待回执')));
    if (t.pendingReviewCount)history.append(node('p','有 '+t.pendingReviewCount+' 项旧版本回现待核对。'+(t.reviewTitles??[]).join('、')));
    for(const c of t.changes??[]) {
      const verdict={match:'符合条件',pending:'条件证据不足',excluded:'不符合条件'}[c.decision]??'待核对';
      const item=node('p',(c.kind==='added'?'新增':'修订')+' · '+c.title+' · '+verdict+' ');
      if (typeof c.link==='string' && /^https:\/\//iu.test(c.link) && c.link.split('#')[0]!==t.url) {
        const link=node('a','查看原条目');
        link.href=c.link;link.target='_blank';link.rel='noopener noreferrer';
        item.append(link);
      }
      history.append(item);
      if(c.proof){quote(history,'之前　',c.proof.before);quote(history,'现在　',c.proof.after);}
    }
    row.append(history);
    if(['active','paused'].includes(t.status)){
      const actions=node('div',undefined,'reminder-actions'), op=t.status==='active'?'pause':'resume';
      actions.append(button('修改关注',t,()=>watchForm(row,t,actions)),button(op==='pause'?'暂停':'恢复',t,()=>change(row,t,op)),
        button('取消关注',t,()=>{if(window.confirm('停止关注 '+t.url+'？'))void change(row,t,'cancel');}));
      row.append(actions);
    }
    return row;
  }
  function occurrenceForm(row,task,item,focus=true){
    row.querySelector('.reminder-occurrence')?.remove();
    const box=node('form',undefined,'reminder-edit reminder-occurrence'), fields=node('fieldset');
    box.dataset.originalAt=String(item.originalAt);
    box.addEventListener('input',()=>{box.dataset.dirty='true';});
    const zone=task.schedule.timeZone,slot={originalAt:item.originalAt,expectedAt:item.at};
    fields.append(node('legend',moment(item.at,zone)+' · 这一次'));
    if(item.at!==item.originalAt)fields.append(node('p','原定 '+moment(item.originalAt,zone),'muted'));
    const done=button(item.done?'撤销办完':'勾选办完',task,()=>change(row,task,'set_done',{...slot,done:!item.done},item.originalAt));
    fields.append(done);
    if(task.status==='active' && task.schedule.kind!=='once' && item.at>Date.now()){
      const stamp=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(item.at);
      const when=input('datetime-local',stamp.replace(' ','T'));when.required=true;
      const save=node('button','只改这一次','button primary small');save.type='submit';
      fields.append(field('移到（'+zone+'）',when),save);
      box.addEventListener('submit',event=>{
        event.preventDefault();
        const [date,time]=when.value.split('T');
        void change(row,task,'move_once',{...slot,when:{kind:'once',date,time,timeZone:zone}},item.originalAt);
      });
    }else box.addEventListener('submit',event=>event.preventDefault());
    box.append(fields);row.append(box);if(focus)done.focus();
  }
  function slotAt(task,at){
    const edit=task.edits?.find(e=>e.at===at);
    return {at,originalAt:edit?.originalAt??at,done:edit?.done??false};
  }
  function taskRow(task) {
    if (task.kind==='watch')return watchRow(task);
    const row = node('article',undefined,'reminder-row');
    row.id='planner-task-'+task.id;
    const header = node('header');
    header.append(node('strong',task.text),node('small',states[task.status] ?? '等待核对','mini-tag'));
    const [kind,id] = task.scope.split(':');
    const place = kind === 'group' ? '群聊 ' + id : '私聊 ' + id;
    const s = task.schedule;
    const modes={required:'一定提醒',casual:'偶尔聊起',silent:'只记在手账'};
    row.append(header,node('p',[modes[task.deliveryMode??'required'],place,scheduleText(s),s.timeZone].join(' · '),'muted'));
    row.append(node('p',task.nextAt ? '下次安排　' + moment(task.nextAt,s.timeZone) : '当前没有下次提醒'));
    if (task.quietAtNext) {
      row.append(node('p','该时刻在当前全局静默时段内（UTC+8），当次会跳过。','muted'));
    }
    if(task.status!=='cancelled'){
      const slots=node('div',undefined,'reminder-actions');
      if(task.nextAt)slots.append(button('管理下次安排',task,()=>occurrenceForm(row,task,slotAt(task,task.nextAt))));
      if(task.recent?.length)slots.append(button('管理上次安排',task,()=>occurrenceForm(row,task,slotAt(task,task.recent[0].dueAt))));
      row.append(slots);
    }
    const last = task.last;
    if (last) {
      const details = node('details',undefined,'reminder-receipt');
      details.append(node('summary','最近一次 · ' + (outcomes[last.outcome] ?? '等待核对')));
      const times = ['预定 ' + moment(last.dueAt,s.timeZone)];
      if (last.attemptAt) times.push('尝试发送 ' + moment(last.attemptAt,s.timeZone));
      if (last.settledAt) times.push('记录结果 ' + moment(last.settledAt,s.timeZone));
      if (reasons[last.reason]) times.push(reasons[last.reason]);
      details.append(node('p',times.join(' · '),'muted'));
      row.append(details);
    }
    if (['active','paused'].includes(task.status)) {
      const actions = node('div',undefined,'reminder-actions');
      const toggle = task.status === 'paused' ? 'resume' : 'pause';
      const modeSelect=node('select');modeSelect.setAttribute('aria-label','到时候怎么做 · '+task.text);
      for(const [value,label] of Object.entries(modes))choice(modeSelect,value,label);
      modeSelect.value=task.deliveryMode??'required';
      actions.append(modeSelect,button('保存提醒方式',task,()=>change(row,task,'set_mode',{deliveryMode:modeSelect.value})),button('改期',task,() => editForm(row,task,actions)),
        button(toggle === 'resume' ? '恢复' : '暂停',task,() => change(row,task,toggle)),
        button('取消提醒',task,() => {
          if (window.confirm('取消「' + task.text + '」的后续提醒？')) void change(row,task,'cancel');
        }));
      row.append(actions);
    }
    return row;
  }
  async function change(row, task, action, patch = {}, originalAt) {
    if (busy) return;
    busy = true; refresh.disabled = true;
    if(detail?.open)detailReturn.disabled=true;
    const controls = [...row.querySelectorAll('button,fieldset')];
    controls.forEach(el => {el.disabled = true;});
    try {
      const result = await json('my-reminders',{...(task.kind==='watch'?{kind:'watch'}:{}),id:task.id,revision:task.revision,action,...patch});
      const updated=taskRow(result.task);
      row.replaceWith(updated);
      if(originalAt!==undefined){
        const edit=result.task.edits.find(e=>e.originalAt===originalAt);
        occurrenceForm(updated,result.task,edit??{originalAt,at:originalAt,done:false});
      }
      window.plannerHandbook?.update(result.task);
      setNotice('已保存这项委托的修改。');
    } catch (e) { setNotice(e.message); }
    finally {
      controls.forEach(el => {el.disabled = false;});
      if(detail?.open)detailReturn.disabled=false;
      busy = false; refresh.disabled = false;
    }
  }
  async function load() {
    if (busy || detail?.open) return;
    if (hasDraft() && !window.confirm('重新读取将放弃尚未保存的修改，继续吗？')) return;
    busy = true; refresh.disabled = true;
    setNotice('正在读取委托…');
    try {
      const {tasks,watches=[],destinations=[],enabled=false} = await json('my-reminders',{action:'list'});
      loaded=true;
      list.replaceChildren(...(tasks.length?tasks.map(taskRow):[node('p','还没有日程委托。','muted')]));
      watchesList.replaceChildren(...watches.map(watchRow));
      window.plannerHandbook?.sync({tasks,watches,destinations,enabled});
      setNotice(!enabled?'手账已暂停，可在手账底部恢复。':!destinations.length?'当前没有获准接收手账通知的会话。':'');
    } catch (e) { loaded=false;list.replaceChildren();watchesList.replaceChildren();window.plannerHandbook?.failed();setNotice(e.message); }
    finally { busy = false; refresh.disabled = false; }
  }
  panel.addEventListener('toggle',() => {if (panel.open && !loaded && !list.querySelector('form')) void load();});
  refresh.addEventListener('click',load);
  window.myReminderPanel={
    activate(){if(!hasDraft())return load();},
    upsert(task){
      const existing=document.getElementById('planner-task-'+task.id);
      if(existing)existing.replaceWith(taskRow(task));else {
        const target=task.kind==='watch'?watchesList:list;
        if(target===list && !list.querySelector('article'))list.replaceChildren();
        target.prepend(taskRow(task));
      }
      window.plannerHandbook.update(task);setNotice('已保存，可在手账中管理。');
    },
    show(id,item,source,returnLabel){
      const row=document.getElementById('planner-task-'+id);
      if(!row || detail.open || busy)return;
      const inTracking=tracking.open;
      const placeholder=node('div');
      placeholder.style.height=row.getBoundingClientRect().height+'px';
      placeholder.hidden=row.hidden;
      placeholder.setAttribute('aria-hidden','true');
      entry={placeholder,source,inTracking,scroll:inTracking?tracking.scrollTop:window.scrollY,
        entryKey:source?.dataset.plannerEntry,slot:source?.dataset.slot};
      row.replaceWith(placeholder);
      row.hidden=false;detailBody.replaceChildren(row);
      if(item?.kind==='reminder' && item.originalAt!=null && item.task.status!=='cancelled'
          && row.querySelector('.reminder-occurrence')?.dataset.originalAt!==String(item.originalAt)){
        occurrenceForm(row,item.task,item,false);
      }
      detailNotice.textContent='';detailReturn.textContent=returnLabel;
      detail.showModal();detail.scrollTop=0;
    }
  };
})();
