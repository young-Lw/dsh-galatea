const DAY = 86_400_000;
const formatters = new Map();

function formatter(zone) {
  if (typeof zone !== 'string' || zone.length > 80 || !/^[a-zA-Z][\w+./-]*$/.test(zone)) throw Error('invalid_schedule');
  if (!formatters.has(zone)) {
    const fmt = new Intl.DateTimeFormat('en-GB', {timeZone:zone, calendar:'gregory', numberingSystem:'latn',
      year:'numeric', month:'2-digit', day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    if (formatters.size >= 128) formatters.delete(formatters.keys().next().value);
    formatters.set(zone,fmt);
  }
  return formatters.get(zone);
}

function civil(instant, zone) {
  const fields = {};
  for (const part of formatter(zone).formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value);
  }
  return Date.UTC(fields.year,fields.month-1,fields.day,fields.hour,fields.minute);
}

// A civil clock can show the same minute twice or never show it at all.
// Obtain offsets on either side of the local date, then verify each candidate
// against the actual clock (also handles half-hour DST and date-line changes).
function asInstant(naive, zone) {
  const offsets = new Set();
  for (const delta of [-2*DAY,0,2*DAY]) {
    const probe = naive + delta;
    offsets.add(civil(probe,zone)-probe);
  }
  const candidates = [...offsets].map(offset=>naive-offset).filter(epoch=>civil(epoch,zone)===naive);
  return candidates.length ? Math.min(...candidates) : null;
}

export function normalizeReminderSchedule(raw) {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return null;
  const {kind,time,timeZone,date,weekday}=raw;
  if (!['once','daily','weekdays','weekly'].includes(kind) || typeof time!=='string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  try { formatter(timeZone); } catch { return null; }
  const keys = ['kind','time','timeZone'];
  const schedule = {kind,time,timeZone};
  if (kind!=='once' && raw.startDate!==undefined) {
    if (typeof raw.startDate!=='string' || !/^(?:19[7-9]\d|[2-9]\d{3})-\d{2}-\d{2}$/.test(raw.startDate)) return null;
    const day=Date.parse(raw.startDate+'T00:00:00Z');
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10)!==raw.startDate) return null;
    keys.push('startDate'); schedule.startDate=raw.startDate;
  }
  if (kind === 'once') {
    if (typeof date !== 'string' || !/^(?:19[7-9]\d|[2-9]\d{3})-\d{2}-\d{2}$/.test(date)) return null;
    const instant = Date.parse(date+'T'+time+':00Z');
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0,10)!==date || asInstant(instant,timeZone)===null) return null;
    keys.push('date'); schedule.date=date;
  }
  if (kind === 'weekly') {
    if (!Number.isInteger(weekday) || weekday<1 || weekday>7) return null;
    keys.push('weekday'); schedule.weekday=weekday;
  }
  return Object.keys(raw).every(k=>keys.includes(k)) ? schedule : null;
}

// Strictly after the reference for scheduling; at or before it when coalescing
// missed occurrences. Both searches start on the destination zone's local date.
export function reminderOccurrence(schedule, reference, direction=1, edits=[]) {
  const moved=edits.filter(e=>!e.archived && e.at!==e.originalAt);
  let regular=ruleOccurrence(schedule,reference,direction);
  if(!moved.length)return regular;
  const replaced=new Set(moved.map(e=>e.originalAt));
  while(regular!==null && replaced.has(regular)){
    regular=ruleOccurrence(schedule,direction===1?regular:regular-1,direction);
  }
  for(const {at} of moved){
    if(direction===1 && at>reference && (regular===null || at<regular))regular=at;
    if(direction===-1 && at<=reference && (regular===null || at>regular))regular=at;
  }
  return regular;
}

function ruleOccurrence(schedule, reference, direction) {
  if (schedule.kind==='once') {
    const epoch=asInstant(Date.parse(schedule.date+'T'+schedule.time+':00Z'),schedule.timeZone);
    return epoch!==null && (direction===1 ? epoch>reference : epoch<=reference) ? epoch : null;
  }
  const referenceDay=Math.floor(civil(reference,schedule.timeZone)/DAY)*DAY;
  const firstDay=schedule.startDate?Date.parse(schedule.startDate+'T00:00:00Z'):-Infinity;
  const midnight=direction===1?Math.max(referenceDay,firstDay):referenceDay;
  const [h,m]=schedule.time.split(':').map(Number);
  for (let i=0;i<=15;i++){
    const day=midnight+i*direction*DAY;
    if(day<firstDay)return null;
    const weekday=new Date(day).getUTCDay() || 7;
    if (schedule.kind==='weekdays' && weekday>5 || schedule.kind==='weekly' && weekday!==schedule.weekday) continue;
    const instant=asInstant(day+(60*h+m)*60_000,schedule.timeZone);
    if (instant!==null && (direction===1 ? instant>reference : instant<=reference)) return instant;
  }
  return null;
}

export function formatReminderTime(epoch,zone) {
  if (!Number.isSafeInteger(epoch)) return '';
  return new Date(civil(epoch,zone)).toISOString().slice(0,16).replace('T',' ')+'（'+zone+'）';
}

// The persisted recurrence identity is the original local slot, even after a move.
export function reminderWeek(task,start,end,now) {
  const edits=task.edits??[], seen=new Map();
  function add(at,originalAt){
    if(at<start || at>=end)return;
    const edit=edits.find(e=>e.originalAt===originalAt && e.at===at);
    seen.set(originalAt,{at,originalAt,done:edit?.done===true});
  }
  if(task.status==='active' && Number.isFinite(task.nextAt)){
    const lower=Math.max(start,task.nextAt);
    let at=lower===task.nextAt?task.nextAt:task.schedule?reminderOccurrence(task.schedule,lower-1,1,edits):null;
    while(at!==null && at<end){
      add(at,edits.find(e=>!e.archived && e.at===at)?.originalAt??at);
      at=task.schedule?reminderOccurrence(task.schedule,at,1,edits):null;
    }
  }
  for(const r of task.recent??[]){
    if(r.dueAt<=now)add(r.dueAt,edits.find(e=>e.at===r.dueAt)?.originalAt??r.dueAt);
  }
  for(const e of edits)if(e.at<=now && (e.done || !e.archived && e.at!==e.originalAt))add(e.at,e.originalAt);
  return [...seen.values()].sort((a,b)=>a.at-b.at);
}
