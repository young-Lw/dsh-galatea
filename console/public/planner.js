import {reminderOccurrence,reminderWeek} from '/reminder-schedule.mjs';

const DAY=86_400_000, HOUR=3_600_000, OFFSET=8*HOUR, ZONE='Asia/Hong_Kong';
const weekdays=['一','二','三','四','五','六','日'];
const eventKinds={reminder:'到点提醒',check:'来源核查',digest:'变化汇总'};
const $id=id=>document.getElementById('planner-'+id);
const localDate=ms=>new Date(ms+OFFSET).toISOString().split('T')[0];
const clock=ms=>new Date(ms+OFFSET).toISOString().slice(11,16);
const midnight=date=>Date.parse(date+'T00:00:00+08:00');
const weekday=date=>new Date(date+'T00:00:00Z').getUTCDay()||7;
const weekOf=ms=>midnight(localDate(ms))-(weekday(localDate(ms))-1)*DAY;
const rowKey=(day,hour)=>hour*7+day;
const dayNumber=ms=>new Date(ms+OFFSET).getUTCDate();
const monthStart=(year,month)=>Date.UTC(year,month,1)-OFFSET;
const firstDay=monthStart(1970,0),lastDay=monthStart(10000,0)-DAY;

const colorKey='planner.taskColors.v1';
function readTaskSlots(){
  try{
    const pairs=JSON.parse(window.localStorage.getItem(colorKey)??'[]');
    return new Map(pairs.filter(p=>Array.isArray(p) && typeof p[0]==='string' && Number.isSafeInteger(p[1]) && p[1]>=0));
  }catch{return new Map();}
}
let taskSlots=readTaskSlots();
// Keep existing assignments. Give a new task the widest available hue gap
// within the next palette tier; its ID breaks a tie between equally good gaps.
function taskHues(records) {
  const hues=new Map(),slots=new Map(),occupied=new Set(),nextTier=Array(12).fill(0);
  const tasks=[...records.tasks,...records.watches].sort((a,b)=>
    (a.createdAt??0)-(b.createdAt??0) || a.id.localeCompare(b.id));
  for(const task of tasks){
    const slot=taskSlots.get(task.id);
    if(slot!==undefined && !occupied.has(slot)){slots.set(task.id,slot);occupied.add(slot);}
  }
  for(const task of tasks){
    if(slots.has(task.id))continue;
    for(let family=0;family<12;family++){
      while(occupied.has(nextTier[family]*12+family))nextTier[family]++;
    }
    let hash=0;
    for(const letter of task.id)hash=(Math.imul(hash,31)+letter.charCodeAt(0))>>>0;
    const tier=Math.min(...nextTier);
    let family=hash%12,bestGap=-1;
    for(let i=0;i<12;i++){
      const candidate=(hash+i)%12;
      if(nextTier[candidate]!==tier)continue;
      let gap=12;
      for(let other=0;other<12;other++){
        if(!occupied.has(tier*12+other))continue;
        const apart=Math.abs(other-candidate);
        gap=Math.min(gap,apart,12-apart);
      }
      if(gap>bestGap){bestGap=gap;family=candidate;}
    }
    const slot=tier*12+family;
    occupied.add(slot);slots.set(task.id,slot);
  }
  for(const [id,slot] of slots)
    hues.set(id,((slot%12)*30+((Math.floor(slot/12)*0.61803398875)%1)*30).toFixed(4));
  if(taskSlots.size!==slots.size || [...slots].some(([id,value])=>taskSlots.get(id)!==value)){
    try{window.localStorage.setItem(colorKey,JSON.stringify([...slots]));}catch{/* Keep colors in memory. */}
  }
  taskSlots=slots;
  return hues;
}

// Use the runtime's recurrence calculator for QQ tasks in any IANA time zone.
// The next stored instant is authoritative (including backoff); later entries
// are scheduled slots, not attempts or delivery confirmations.
function weekEvents(records,monday,now) {
  const end=monday+7*DAY, cells=new Map();
  function sequence(task,kind,first,schedule) {
    if(!Number.isFinite(first))return;
    const lower=Math.max(now,monday), upper=Math.min(end,task.endAt??end);
    let at=first;
    if(at<lower)at=schedule ? reminderOccurrence(schedule,lower-1) : null;
    while(Number.isFinite(at) && at>=lower && at<upper) {
      const hour=Math.floor((at-monday)/HOUR), cell=rowKey(Math.floor(hour/24),hour%24);
      const items=cells.get(cell)??[];
      items.push({at,kind,task});cells.set(cell,items);
      at=schedule ? reminderOccurrence(schedule,at) : null;
    }
  }
  for(const task of [...records.tasks,...records.watches]){
    if(task.kind!=='watch'){
      for(const item of reminderWeek(task,monday,end,now)){
        const hour=Math.floor((item.at-monday)/HOUR), key=rowKey(Math.floor(hour/24),hour%24);
        const entries=cells.get(key)??[];
        entries.push({...item,kind:'reminder',task});cells.set(key,entries);
      }
    }else if(task.status==='active'){
      sequence(task,'check',task.nextCheckAt,task.checkSchedule);
      if(task.mode==='digest')sequence(task,'digest',task.nextDigestAt,task.schedule);
    }
  }
  for(const items of cells.values())items.sort((a,b)=>a.at-b.at);
  return cells;
}
function dom(tag,text,cls) {
  const el=document.createElement(tag);
  if(text!==undefined)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
function eventSubject(item) {
  if(item.kind==='reminder')return item.task.text;
  const url=new URL(item.task.url);
  return item.task.sourceKind==='bili_uploads'?'B 站 UP '+url.pathname.split('/')[1]:url.hostname;
}
function eventText(item) {
  const prefix={check:'核查 ',digest:'汇总 '};
  return (prefix[item.kind]??'')+eventSubject(item);
}

let selectedDay=midnight(localDate(Date.now())), monday=weekOf(selectedDay);
let records={tasks:[],watches:[],destinations:[],enabled:false},hues=new Map();
let cells=new Map(), focusKey=rowKey(weekday(localDate(selectedDay))-1,0), ready=false, submitting=false, attempt=null;
let loadFailed=false;
const grid=$id('grid'), form=$id('form'), dialog=$id('dialog');
const agenda=$id('agenda'), agendaScope=$id('agenda-scope'), agendaType=$id('agenda-type');
function showView(name){
  const isAgenda=name==='agenda';
  agenda.hidden=!isAgenda;
  $id('calendar-view').hidden=isAgenda;
  $id('show-agenda').setAttribute('aria-pressed',String(isAgenda));
  $id('show-calendar').setAttribute('aria-pressed',String(!isAgenda));
  render();
}
for(const name of ['agenda','calendar'])$id('show-'+name).addEventListener('click',()=>showView(name));
for(const filter of [agendaScope,agendaType])filter.addEventListener('change',render);
const tracking=$id('tracking'), trackingScope=$id('tracking-scope');
let trackingOrigin;
$id('show-tracking').addEventListener('click',event=>{
  trackingOrigin=window.scrollY;
  tracking.showModal();
  event.currentTarget?.setAttribute('aria-expanded','true');
});
$id('tracking-close').addEventListener('click',()=>tracking.close());
tracking.addEventListener('close',()=>{
  $id('show-tracking').setAttribute('aria-expanded','false');
  $id('show-tracking').focus({preventScroll:true});
  if(Number.isFinite(trackingOrigin))window.scrollTo({top:trackingOrigin,behavior:'instant'});
});
trackingScope.addEventListener('change',renderTracking);

function agendaNames(tasks){
  const names=new Map(records.destinations.map(({scope,label})=>[scope,label]));
  const used=new Map();
  for(const {scope} of tasks){
    if(used.has(scope))continue;
    used.set(scope,names.get(scope)??(scope.startsWith('group:')?'QQ群 '+scope.slice(6):'我的 QQ 私聊'));
  }
  return used;
}
function scopeOptions(select,names){
  const key=JSON.stringify([...names]);
  if(select.dataset.options===key)return;
  const old=select.value,options=[dom('option','全部会话')];
  options[0].value='';
  for(const [value,label] of names){
    const option=dom('option',label);
    option.value=value;options.push(option);
  }
  select.replaceChildren(...options);
  select.value=names.has(old)?old:'';
  select.dataset.options=key;
}
function renderTracking(){
  scopeOptions(trackingScope,agendaNames(records.destinations.concat(records.watches)));
  let visible=0;
  for(const task of records.watches){
    const match=!trackingScope.value || task.scope===trackingScope.value;
    const row=document.getElementById('planner-task-'+task.id);
    if(row && tracking.contains(row))row.hidden=!match;
    if(match)visible++;
  }
  $id('new-watch').disabled=!canCreate();
  $id('tracking-count').textContent=!ready?(loadFailed?'暂时读不到关注，请刷新手账。':'正在读取关注…'):
    visible?visible+' 项关注':trackingScope.value?'这个会话还没有关注。':'还没有关注。可以在 QQ 说想盯的名称和变化，或点「新建关注」填网址。';
}
function agendaRow(item,names){
  const {at,kind,task}=item;
  const row=dom('li'), button=dom('button',undefined,'planner-agenda-row');
  button.type='button';
  button.style.setProperty('--task-hue',hues.get(task.id)??'214');
  const time=dom('time',clock(at),'planner-agenda-time');
  time.dateTime=new Date(at).toISOString();
  const info=dom('span',undefined,'planner-agenda-info');
  const badge=dom('span',kind==='reminder'?({required:'一定提醒',casual:'偶尔聊起',silent:'只记在手账'}[task.deliveryMode]??eventKinds[kind]):eventKinds[kind],'planner-agenda-kind '+kind);
  badge.dataset.delivery=task.deliveryMode??'';
  button.dataset.plannerEntry=[task.id,kind,item.originalAt??at].join(':');
  button.setAttribute('aria-haspopup','dialog');
  const details=[names.get(task.scope)];
  if(item.originalAt!=null && item.originalAt!==at)details.push('由 '+localDate(item.originalAt).slice(5)+' '+clock(item.originalAt)+' 移来');
  if(item.done)details.push('已办完');
  info.append(dom('strong',eventSubject(item)),dom('small',details.join(' · ')));
  button.append(time,info,badge);
  button.addEventListener('click',()=>window.myReminderPanel.show(task.id,item,button,'返回周议程'));
  row.append(button);
  return row;
}
function renderAgenda(today){
  const status=$id('agenda-count'), days=$id('agenda-days');
  agenda.setAttribute('aria-busy',String(!ready&&!loadFailed));
  if(!ready){
    status.textContent=loadFailed?'暂时读不到安排，请刷新手账。':'正在读取安排…';
    $id('jump').replaceChildren();
    days.replaceChildren();
    return;
  }
  const type=agendaType.value||'reminder';
  const names=agendaNames([...records.destinations,...records.tasks,...records.watches]);
  scopeOptions(agendaScope,names);
  const activeScope=agendaScope.value;
  const items=[...cells.values()].flat().filter(({kind,task})=>
    (!activeScope||activeScope===task.scope)&&(!type||type===kind)).sort((a,b)=>a.at-b.at);
  const grouped=new Map();
  for(const item of items){
    const date=localDate(item.at);
    if(!grouped.has(date))grouped.set(date,[]);
    grouped.get(date).push(item);
  }
  status.textContent=items.length+' 项安排'+(records.enabled?'':' · 手账已暂停');
  const fragment=document.createDocumentFragment(), jumps=document.createDocumentFragment();
  for(const [day,name] of weekdays.entries()){
    const date=localDate(monday+day*DAY);
    const dayItems=grouped.get(date)??[];
    const section=dom('section',undefined,'planner-agenda-day');
    const heading=dom('h3','周'+name);
    heading.tabIndex=-1;
    heading.id='planner-heading-'+day;
    const jump=dom('button',date===today?'今天':'周'+name);
    jump.type='button';
    jump.setAttribute('aria-controls',heading.id);
    jump.setAttribute('aria-label',date+' 周'+name+'，'+dayItems.length+' 项安排，跳到这一天');
    if(date===today)jump.setAttribute('aria-current','date');
    jump.append(dom('strong',date.slice(-2)),dom('small',dayItems.length?dayItems.length+' 项':'—'));
    jump.addEventListener('click',()=>{
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:'start'});
    });
    jumps.append(jump);
    const dateLabel=dom('time',date.slice(-5).replace('-','/'));
    dateLabel.dateTime=date;
    heading.append(dateLabel);
    if(date===today){
      heading.setAttribute('aria-current','date');
      heading.append(dom('span','今天','planner-agenda-today'));
    }
    section.append(heading);
    if(dayItems.length){
      const list=dom('ul',undefined,'planner-agenda-items');
      list.append(...dayItems.map(item=>agendaRow(item,names)));
      section.append(list);
    }else{
      const label=date<today?'已过去':(activeScope||type!=='reminder'?'没有符合筛选的安排':'暂无安排');
      section.append(dom('p',label,'planner-agenda-empty'));
    }
    fragment.append(section);
  }
  $id('jump').replaceChildren(jumps);
  days.replaceChildren(fragment);
}
const tabTarget=()=>grid.querySelector('button[data-slot="'+focusKey+'"]');
const dayButtons=weekdays.map((name,day)=>{
  const button=dom('button','周'+name), date=dom('small');
  button.type='button';button.dataset.plannerDay=String(day);
  button.addEventListener('click',()=>selectDay(monday+day*DAY));
  button.append(date);$id('weekdays').append(button);
  return {button,date};
});
function updateWeekdays(){
  for(const [day,{button,date}] of dayButtons.entries()){
    const at=monday+day*DAY;
    date.textContent=String(dayNumber(at));
    button.setAttribute('aria-label',localDate(at)+' 周'+weekdays[day]);
    button.setAttribute('aria-pressed',String(at===selectedDay));
  }
}
function render() {
  const now=Date.now(),today=localDate(now);
  const restoreGridFocus=document.activeElement?.dataset.slot!==undefined && grid.contains(document.activeElement);
  const selected=weekday(localDate(selectedDay))-1;
  const start=localDate(monday),end=localDate(monday+6*DAY);
  $id('week').textContent=start.replaceAll('-','.')+' — '+(start.slice(0,-6)===end.slice(0,-6)?end.slice(-5):end).replaceAll('-','.');
  $id('prev').disabled=monday<=firstDay;
  $id('next').disabled=monday+7*DAY>lastDay;
  const showChecks=!agenda.hidden && ['check','digest'].includes(agendaType.value);
  cells=weekEvents(showChecks?{tasks:[],watches:records.watches}:{tasks:records.tasks,watches:[]},monday,now);
  renderTracking();
  $id('new').disabled=!canCreate();
  if(!agenda.hidden)renderAgenda(today);
  if($id('calendar-view').hidden)return;
  const head=dom('tr');head.append(dom('th','时段'));
  for(let day=0;day<7;day++){
    const date=localDate(monday+day*DAY);
    const cell=dom('th','周'+weekdays[day]);cell.scope='col';cell.append(dom('small',date.slice(-5)));
    if(date===today)cell.setAttribute('aria-current','date');
    cell.dataset.day=String(day);
    if(day===selected)cell.dataset.selected='true';
    head.append(cell);
  }
  grid.tHead.replaceChildren(head);
  const fragment=document.createDocumentFragment();
  for(let hour=0;hour<24;hour++){
    const tr=dom('tr'), hourLabel=String(hour).padStart(2,'0')+':00';
    const time=dom('th',hourLabel);time.scope='row';tr.append(time);
    for(let day=0;day<7;day++){
      const cell=dom('td'),button=dom('button'),key=rowKey(day,hour),items=cells.get(key)??[];
      cell.dataset.day=String(day);
      if(day===selected)cell.dataset.selected='true';
      button.type='button';button.dataset.slot=String(key);button.tabIndex=key===focusKey?0:-1;
      const date=localDate(monday+day*DAY);
      button.setAttribute('aria-label',date+' 周'+weekdays[day]+' '+hourLabel+'，'+(items.length?items.length+' 项安排':'新建安排'));
      for(const item of items.slice(0,2)){
        const label=clock(item.at)+' '+eventText(item),chip=dom('span',label,'planner-event '+item.kind);
        chip.style.setProperty('--task-hue',hues.get(item.task.id));
        chip.title=label;
        button.append(chip);
      }
      if(items.length)button.setAttribute('aria-label',date+' '+hourLabel+'，'+items.map(item=>clock(item.at)+' '+eventText(item)).join('，'));
      if(items.length>2)button.append(dom('span','另 '+(items.length-2)+' 项','planner-event-more'));
      cell.append(button);tr.append(cell);
    }
    fragment.append(tr);
  }
  grid.tBodies[0].replaceChildren(fragment);
  updateWeekdays();
  if(restoreGridFocus)tabTarget()?.focus({preventScroll:true});
}
function canCreate(){return ready && records.enabled && !!records.destinations.length;}
function setFocus(key){
  const old=tabTarget();if(old)old.tabIndex=-1;
  const day=key%7,at=monday+day*DAY;
  if(at!==selectedDay){
    selectedDay=at;
    for(const cell of grid.querySelectorAll('[data-selected]'))delete cell.dataset.selected;
    for(const cell of grid.querySelectorAll('[data-day="'+day+'"]'))cell.dataset.selected='true';
    updateWeekdays();
  }
  focusKey=key;const next=tabTarget();
  if(next){next.tabIndex=0;next.focus();}
}
grid.addEventListener('keydown',event=>{
  const btn=event.target.closest('[data-slot]');if(!btn)return;
  const k=Number(btn.dataset.slot),day=k%7,hour=Math.floor(k/7);
  const targets={ArrowRight:rowKey(Math.min(6,day+1),hour),ArrowLeft:rowKey(Math.max(0,day-1),hour),
    ArrowUp:rowKey(day,Math.max(0,hour-1)),ArrowDown:rowKey(day,Math.min(23,hour+1)),
    Home:event.ctrlKey?rowKey(day,0):rowKey(0,hour),End:event.ctrlKey?rowKey(day,23):rowKey(6,hour)};
  if(Object.hasOwn(targets,event.key)){event.preventDefault();setFocus(targets[event.key]);}
});
grid.addEventListener('click',event=>{
  const btn=event.target.closest('[data-slot]');if(!btn)return;
  const k=Number(btn.dataset.slot);setFocus(k);
  open(monday+(k%7)*DAY+Math.floor(k/7)*HOUR,cells.get(k)??[],'reminder',btn);
});
function selectDay(at){
  selectedDay=Math.max(firstDay,Math.min(lastDay,at));
  monday=weekOf(selectedDay);
  focusKey=rowKey(weekday(localDate(selectedDay))-1,Math.floor(focusKey/7));
  render();
}
for(const [id,delta] of [['prev',-1],['next',1]]){
  $id(id).addEventListener('click',()=>selectDay(selectedDay+delta*7*DAY));
}

const picker=$id('month-dialog'), days=$id('days');
let pickerDay=selectedDay;
for(let month=0;month<12;month++){
  const option=dom('option',(month+1)+' 月');
  option.value=String(month);$id('month').append(option);
}
function showMonth(at,focus=false){
  pickerDay=Math.max(firstDay,Math.min(lastDay,at));
  const local=new Date(pickerDay+OFFSET), year=local.getUTCFullYear(), month=local.getUTCMonth();
  $id('year').value=String(year);$id('month').value=String(month);
  $id('month-prev').disabled=year===1970 && month===0;
  $id('month-next').disabled=year===9999 && month===11;
  const first=monthStart(year,month),start=weekOf(first),end=monthStart(year,month+1),gridEnd=weekOf(end-DAY)+7*DAY;
  const today=localDate(Date.now()),fragment=document.createDocumentFragment();
  let focusButton;
  for(let day=start;day<gridEnd;day+=DAY){
    const date=localDate(day),button=dom('button',String(dayNumber(day)));
    button.type='button';button.dataset.date=date;button.tabIndex=day===pickerDay?0:-1;
    button.disabled=day<firstDay || day>lastDay;
    button.setAttribute('aria-label',date+' 周'+weekdays[(day-start)/DAY%7]);
    if(day<first || day>=end)button.dataset.outside='true';
    if(day>=monday && day<monday+7*DAY)button.dataset.week='true';
    button.setAttribute('aria-pressed',String(day===selectedDay));
    if(date===today)button.setAttribute('aria-current','date');
    if(day===pickerDay)focusButton=button;
    fragment.append(button);
  }
  days.replaceChildren(fragment);
  if(focus)focusButton?.focus();
}
function changeMonth(year,month,focus=false){
  const first=monthStart(year,month),last=monthStart(year,month+1)-DAY;
  showMonth(Math.min(last,first+(dayNumber(pickerDay)-1)*DAY),focus);
}
function moveMonth(delta,focus=false){
  const local=new Date(pickerDay+OFFSET);
  changeMonth(local.getUTCFullYear(),local.getUTCMonth()+delta,focus);
}
$id('pick').addEventListener('click',()=>{picker.showModal();showMonth(selectedDay,true);});
$id('month-close').addEventListener('click',()=>picker.close());
$id('month-prev').addEventListener('click',()=>moveMonth(-1));
$id('month-next').addEventListener('click',()=>moveMonth(1));
$id('month').addEventListener('change',()=>changeMonth(Number($id('year').value),Number($id('month').value)));
$id('year').addEventListener('input',()=>{
  const year=Number($id('year').value);
  if(Number.isInteger(year) && year>=1970 && year<=9999)changeMonth(year,Number($id('month').value));
});
$id('year').addEventListener('blur',()=>{$id('year').value=String(new Date(pickerDay+OFFSET).getUTCFullYear());});
days.addEventListener('click',event=>{
  const date=event.target.closest('button[data-date]')?.dataset.date;
  if(date){selectDay(midnight(date));picker.close();}
});
days.addEventListener('keydown',event=>{
  const date=event.target.closest('button[data-date]')?.dataset.date;
  if(!date)return;
  const day=weekday(date),deltas={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:1-day,End:7-day};
  if(Object.hasOwn(deltas,event.key)){event.preventDefault();showMonth(midnight(date)+deltas[event.key]*DAY,true);}
  if(event.key==='PageUp' || event.key==='PageDown'){event.preventDefault();moveMonth(event.key==='PageUp'?-1:1,true);}
});
$id('today').addEventListener('click',()=>{selectDay(midnight(localDate(Date.now())));picker.close();});
function newEntry(kind){
  const now=Date.now(),nextHour=(Math.floor(now/HOUR)+1)*HOUR;
  const at=selectedDay>midnight(localDate(now))?selectedDay+9*HOUR:nextHour;
  open(at,[],kind);
}
$id('new').addEventListener('click',()=>newEntry('reminder'));
$id('new-watch').addEventListener('click',()=>newEntry('watch'));
function showField(id,visible) {
  const field=$id(id);field.hidden=!visible;
  if(field.tagName==='FIELDSET')field.disabled=!visible;
  else for(const child of field.querySelectorAll('input,select'))child.disabled=!visible;
}
function configure() {
  const watch=$id('kind').value==='watch', interval=$id('check').value==='interval';
  const digest=watch && $id('mode').value==='digest';
  showField('delivery-field',!watch);showField('text-field',!watch);showField('watch-fields',watch);
  showField('condition-text-field',watch && ['text','updates','fact'].includes($id('condition').value));
  $id('condition-text').required=watch && ['text','fact'].includes($id('condition').value);
  $id('condition-text').maxLength=$id('condition').value==='fact'?160:80;
  showField('contains-field',watch && !$id('condition').value);
  showField('interval-field',watch && interval);
  showField('times',!watch || !interval);showField('digest-fields',digest);
  showField('wording-field',watch?$id('mode').value!=='query':$id('delivery').value==='required');
  $id('time-legend').textContent=watch?'定时核查':'日程时间';
  $id('date-label').textContent=$id('repeat').value==='once'?'日期':'起始日期';
  for(const [rule,date] of [['repeat','date'],['digest-repeat','digest-date']]){
    const choice=$id(rule).querySelector('[value="weekly"]'),day=weekdays[weekday($id(date).value)-1];
    choice.textContent=day?'每周'+day:'每周';
  }
}
function unavailable() {
  if(!ready)return '正在核对可用会话，请刷新手账后重试。';
  return records.enabled?'当前没有允许接收通知的会话。':'委托功能已关闭，可在手账底部打开并保存。';
}
function open(at,items,kind='reminder',source){
  form.reset();attempt=null;
  $id('kind').value=kind;
  const options=records.destinations.map(d=>{const opt=dom('option',d.label);opt.value=d.scope;return opt;});
  const choose=dom('option','选择接收会话');choose.value='';choose.disabled=true;
  $id('scope').replaceChildren(choose,...options);
  $id('scope').value=records.destinations.find(d=>d.scope.startsWith('private:'))?.scope??'';
  if(kind==='watch' && trackingScope.value && records.destinations.some(d=>d.scope===trackingScope.value))$id('scope').value=trackingScope.value;
  $id('date').value=$id('digest-date').value=localDate(at);
  $id('time').value=$id('digest-time').value=clock(at);
  $id('slot-label').textContent=localDate(at)+'　周'+weekdays[weekday(localDate(at))-1]+'　'+clock(at)+'（UTC+8）';
  $id('slot-items').replaceChildren(...items.map(item=>{
    const b=dom('button',clock(item.at)+'　'+eventText(item)+'　查看委托','button ghost small');
    b.type='button';b.addEventListener('click',()=>{dialog.close();window.myReminderPanel.show(item.task.id,item,source,'返回周历');});return b;
  }));
  configure();$id('fields').disabled=!canCreate();$id('submit').disabled=!canCreate();
  $id('note').textContent=canCreate()?'':unavailable();dialog.showModal();
  if(canCreate())$id(kind==='watch'?'source':'text').focus();
}
for(const id of ['kind','check','mode','condition','delivery','repeat','digest-repeat','date','digest-date'])$id(id).addEventListener('change',configure);
for(const id of ['close','dismiss'])$id(id).addEventListener('click',()=>{if(!submitting)dialog.close();});
dialog.addEventListener('cancel',event=>{if(submitting)event.preventDefault();});
function schedule(prefix='') {
  const day=$id(prefix+'date').value,kind=$id(prefix+'repeat').value,time=$id(prefix+'time').value;
  if(!day||!time)throw Error('请填写完整的日期和时间。');
  return {kind,time,timeZone:ZONE,...(kind==='once'?{date:day}:{startDate:day}),...(kind==='weekly'?{weekday:weekday(day)}:{})};
}
function payload() {
  const kind=$id('kind').value,scope=$id('scope').value;
  if(!canCreate()||!records.destinations.some(d=>d.scope===scope))throw Error('请重新核对接收会话。');
  const data={action:'create',kind,scope};
  const wording=$id('wording').value.trim();
  if(wording && !$id('wording').disabled)data.wording=wording;
  if(kind==='reminder')return {...data,deliveryMode:$id('delivery').value||'casual',text:$id('text').value.trim(),schedule:schedule()};
  const source=$id('source').value.trim();
  const uid=source.match(/^(?:UID\s*[:：]?\s*)?([1-9]\d{0,18})$/iu);
  data.url=uid?'https://space.bilibili.com/'+uid[1]:source;
  data.mode=$id('mode').value;
  const condition=$id('condition').value;
  if(condition){
    data.condition={kind:condition};
    const text=$id('condition-text').value.trim();
    if(condition==='fact'||condition==='text'||condition==='updates'&&text)data.condition.text=text;
  }
  if(!condition && $id('contains').value.trim())data.titleContains=$id('contains').value.trim();
  if($id('check').value==='calendar')data.checkSchedule=schedule();else data.intervalMinutes=Number($id('interval').value);
  if(data.mode==='digest')data.schedule=schedule('digest-');
  return data;
}
form.addEventListener('submit',async event=>{
  event.preventDefault();if(submitting)return;
  try{
    const data=payload(), signature=JSON.stringify(data);
    if(attempt?.signature!==signature)attempt={signature,id:crypto.randomUUID()};
    submitting=true;$id('fields').disabled=true;$id('submit').disabled=true;$id('note').textContent='正在保存…';
    const res=await json('my-reminders',{...data,requestId:attempt.id});
    window.myReminderPanel.upsert(res.task);
    dialog.close();toast(res.status==='existing'?'这项安排已在手账中。':'安排已保存。');
  }catch(error){$id('note').textContent=error.message;}
  finally{submitting=false;$id('fields').disabled=!canCreate();$id('submit').disabled=!canCreate();}
});
window.plannerHandbook={
  activate(){render();return window.myReminderPanel.activate();},
  restoreTrackingFilter:renderTracking,
  sync(data){records=data;hues=taskHues(data);ready=true;loadFailed=false;render();},
  failed(){ready=false;loadFailed=true;records={tasks:[],watches:[],destinations:[],enabled:false};render();},
  update(task){
    const list=task.kind==='watch'?records.watches:records.tasks;
    const i=list.findIndex(row=>row.id===task.id);
    if(i<0)list.unshift(task);else list[i]=task;
    hues=taskHues(records);
    render();
  }
};
if(document.getElementById('view-planner').classList.contains('active'))window.plannerHandbook.activate();
