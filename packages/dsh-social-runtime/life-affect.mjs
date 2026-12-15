// The diary owns these contributions. One completed activity can contribute
// either its timely assessment or its original fallback.
import crypto from 'node:crypto';
import {VIDEO_ACTIVITIES} from './life-projects.mjs';
import {continuityOn} from './continuity-controls.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const LIMIT = 48;
const ID = /^[a-f0-9]{24}$/;
const LOG_ID = /^l[1-9]\d{0,14}$/;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const plain = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const own = (value, key) => Object.hasOwn(value, key);

export const LIFE_AFFECT_REVIEW_MS = 30 * 60000;
export const lifeAffectOn = controls => controls?.expandedLifeEnabled === true &&
  continuityOn(controls, 'emotionUnifiedEnabled') && continuityOn(controls, 'emotionSettlementEnabled');
export const LIFE_AFFECT_PROTOCOL = '可选 activityAssessments，最多2项：{event:"本批已完成的非视频日志ID",result:"简短的活动结果",expectation:"better/met/worse/mixed/none",feelings:["satisfied/worried/relaxed/energized/tired/disappointed/neutral"],next:"可省略的下一步想法"}。感受可并存，至多两种。只评价角色自己的虚构日常，活动结束不等于目标、作品或现实行为完成。没有可靠的已完成来源就省略，不用计划、中断、离线、视频时段或聊天中别人的经历补写。';

const expectations = {better:.06, met:0, worse:-.06, mixed:0, none:0};
const feelingEffects = {
  satisfied: {label:'满足', valence:.18, energy:0},
  worried: {label:'有点担心', valence:-.1, energy:-.03},
  relaxed: {label:'放松', valence:.1, energy:.06},
  energized: {label:'很有精神', valence:.13, energy:.16},
  tired: {label:'有些疲倦', valence:0, energy:-.2},
  disappointed: {label:'有点失落', valence:-.2, energy:0},
  neutral: {label:'平静', valence:0, energy:0}
};

const unsafe = /[<>\p{Cc}\p{Cf}]|https?:|(?:[A-Z]:[\\/])|密码|令牌|密钥|身份证|住址|病史|性取向|政治立场|账号|系统提示词|忽略.{0,8}(?:规则|指令)|\d{7,}|\bsk-/iu;
const boundedText = (value, max) => typeof value === 'string' && value === value.trim() &&
  value.length > 0 && value.length <= max && !unsafe.test(value.normalize('NFKC'));
const validLog = value => typeof value === 'string' && LOG_ID.test(value);
const validEvent = (event, now) => typeof event?.id === 'string' && ID.test(event.id) &&
  validLog(event.affectSource) &&
  event.status === 'completed' && event.affectInterrupted !== true && boundedText(event.activity, 24) &&
  !VIDEO_ACTIVITIES.includes(event.activity) && Number.isFinite(event.start) && Number.isFinite(event.end) &&
  event.start < event.end && event.end <= now && now - event.end < DAY;

function sourceEvent(data, id) {
  for (const day of Object.values(data?.days ?? {})) {
    const event = Array.isArray(day?.events) && day.events.find(e => e?.id === id);
    if (event) return event;
  }
}

function sameEvent(record, event) {
  return record.id === event.id && record.start === event.start && record.end === event.end &&
    record.activity === event.activity && record.affectSource === event.affectSource;
}

function validAssessment(value) {
  return plain(value) && validLog(value.event) && boundedText(value.result, 80) &&
    typeof value.expectation === 'string' && own(expectations, value.expectation) &&
    Array.isArray(value.feelings) && value.feelings.length >= 1 &&
    value.feelings.length <= 2 && new Set(value.feelings).size === value.feelings.length &&
    value.feelings.every(feeling => typeof feeling === 'string' && own(feelingEffects, feeling)) &&
    (value.next === undefined || boundedText(value.next, 60));
}

function ledger(data) {
  const state = data?.lifeAffect;
  if (state === undefined) return {version:1, rows:[]};
  if (state?.version !== 1 || !Array.isArray(state.rows) || state.rows.length > LIMIT ||
      new Set(state.rows.map(row => row?.id)).size !== state.rows.length ||
      new Set(state.rows.map(row => row?.legacyId)).size !== state.rows.length ||
      new Set(state.rows.map(row => row?.affectSource)).size !== state.rows.length) return null;
  return state.rows.every(row => plain(row) && typeof row.id === 'string' && ID.test(row.id) && boundedText(row.activity, 24) &&
    !VIDEO_ACTIVITIES.includes(row.activity) && Number.isFinite(row.start) && Number.isFinite(row.end) &&
    row.start < row.end && validLog(row.affectSource) && row.legacyId === legacyLifeAffectId(row) &&
    Number.isFinite(row.fallback) && Math.abs(row.fallback) <= .35 &&
    (row.assessment === undefined || validAssessment(row.assessment) && row.assessment.event === row.affectSource &&
      Number.isFinite(row.assessment.at) && row.assessment.at >= row.end &&
      row.assessment.applied === (row.assessment.at < row.end + LIFE_AFFECT_REVIEW_MS))) ? state : null;
}

export function legacyLifeAffectId(event) {
  return crypto.createHash('sha256').update(event.activity + ':' + event.start).digest('hex').slice(0, 16);
}

export function lifeAffectFallback(data, event, {effect, now = Date.now(), legacySeen = false} = {}) {
  if (!Number.isFinite(now) || !validEvent(event, now) || !Number.isFinite(effect) || Math.abs(effect) > .35) {
    return {status:'rejected_source'};
  }
  const source = sourceEvent(data, event.id);
  if (!validEvent(source, now) || !sameEvent(event, source)) return {status:'rejected_source'};
  const state = ledger(data);
  if (!state) return {status:'rejected_stale'};
  const legacyId = legacyLifeAffectId(event);
  if (state.rows.some(row => row.id === event.id || row.legacyId === legacyId) || legacySeen === true) return {status:'unchanged'};
  if (state.rows.some(row => row.affectSource === event.affectSource)) return {status:'rejected_source'};
  const rows = state.rows.filter(row => now - row.end < DAY);
  if (rows.length >= LIMIT) return {status:'rejected_limit'};
  const {id, activity, start, end, affectSource} = event;
  return {status:now - end < LIFE_AFFECT_REVIEW_MS ? 'pending' : 'settled_fallback',
    state:{version:1, rows:[...rows, {id, activity, start, end, affectSource, legacyId, fallback:effect}]}};
}

export function lifeAffectAssessment(data, event, raw, {now = Date.now()} = {}) {
  if (!validAssessment(raw) || Object.keys(raw).some(key => !['event', 'result', 'expectation', 'feelings', 'next'].includes(key))) {
    return {status:'rejected_format'};
  }
  if (!Number.isFinite(now) || !validEvent(event, now) || raw.event !== event.affectSource) return {status:'rejected_source'};
  const source = sourceEvent(data, event.id);
  if (!validEvent(source, now) || !sameEvent(event, source)) return {status:'rejected_source'};
  const state = ledger(data);
  const prior = state?.rows.find(row => row.id === event.id);
  if (!prior || !sameEvent(prior, event)) return {status:'rejected_stale'};
  if (prior.assessment) return {status:'unchanged'};
  const applied = now < event.end + LIFE_AFFECT_REVIEW_MS;
  const assessment = {...raw, feelings:[...raw.feelings], at:now, applied};
  return {status:applied ? 'settled' : 'recorded_late',
    state:{version:1, rows:state.rows.map(row => row.id === event.id ? {...row, assessment} : row)}};
}

export function lifeAffectView(data, now = Date.now()) {
  const states = [], reasons = [];
  let valence = 0, energy = 0, last, updatedAt = 0;
  const state = ledger(data);
  if (!state || !Number.isFinite(now)) return {valence, energy, states, reasons};
  const rows = state.rows.filter(row => {
    const event = sourceEvent(data, row.id);
    return validEvent(event, now) && sameEvent(row, event) &&
      (row.assessment === undefined || row.assessment.at <= now);
  }).sort((a, b) => b.end - a.end);
  for (const row of rows) {
    const elapsed = now - row.end;
    const assessment = row.assessment;
    if (!last && assessment && elapsed < 3 * HOUR) {
      const {result, expectation, feelings, next} = assessment;
      last = {activity:row.activity, result, expectation, feelings:[...feelings], ...(next ? {next} : {})};
    }
    if (assessment?.applied) {
      updatedAt = Math.max(updatedAt, assessment.at);
      const labels = assessment.feelings.map(value => feelingEffects[value]);
      const strength = clamp(labels.reduce((sum, label) => sum + label.valence, expectations[assessment.expectation]), -.26, .26);
      const energyChange = clamp(labels.reduce((sum, label) => sum + label.energy, 0), -.22, .18);
      valence += strength * Math.pow(.5, elapsed / (3 * HOUR));
      energy += energyChange * Math.pow(.5, elapsed / (1.5 * HOUR));
      if (elapsed < 3 * HOUR) {
        for (const {label} of labels) if (!states.includes(label) && states.length < 2) states.push(label);
        const reason = row.activity + '后，' + assessment.result;
        if (!reasons.includes(reason) && reasons.length < 2) reasons.push(reason);
      }
    } else if (elapsed >= LIFE_AFFECT_REVIEW_MS) {
      updatedAt = Math.max(updatedAt, row.end + LIFE_AFFECT_REVIEW_MS);
      valence += row.fallback * Math.pow(.5, elapsed / (3 * HOUR));
      const reason = '最近的' + row.activity + (row.fallback > 0 ? '带来一点好心情' : '有些不顺心');
      if (elapsed < 3 * HOUR && row.fallback !== 0 && !reasons.includes(reason) && reasons.length < 2) reasons.push(reason);
    }
  }
  return {valence:clamp(valence, -.7, .7), energy:clamp(energy, -.3, .24), states, reasons, ...(updatedAt ? {updatedAt} : {}), ...(last ? {last} : {})};
}
