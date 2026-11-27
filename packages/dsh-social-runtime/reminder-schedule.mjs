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
export function reminderOccurrence(schedule, reference, direction=1) {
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
