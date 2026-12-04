import { createHash, randomBytes } from 'node:crypto';

export function plannerOpening(rt, purpose, occurrence) {
  const voice=rt.identity?.plannerVoice?.[purpose];
  if(!Array.isArray(voice))return voice??'';
  if(!voice.length)return '';
  const key=JSON.stringify([purpose,occurrence.task.id,occurrence.dueAt]);
  const index=createHash('sha256').update(key).digest().readUInt32BE(0)%voice.length;
  return voice[index];
}

function validOpening(phrase,watch=false) {
  // A watch owns every promise to check or notify, including relative times such as '一出就喊你'.
  const watchPromise=/第一时间|立即|立刻|马上|盯着|(?:去|再|就)(?:查|看一眼)|(?:就|再|会|来)(?:喊|叫你|通知|报[信备]|告诉你)|(?:查|看一眼|通知|喊你|叫你).{0,4}(?:一遍|一次|一声)/u;
  const otherArrangement=/(?:[零〇一二两三四五六七八九十百\d]+(?:\s*[:：]\s*\d\d|\s*(?:点|分钟|小时|周后|天后))|明[天早晚]|后天|每天|每周|工作日|私聊|群聊|发给|转发到|(?:已经|刚刚|已|没能|没|不能|不会|取消|暂停|停止|无法).{0,5}(?:设|存|办|发|提醒|送|记上|登记|看完|取消|暂停|停用|删除|恢复)|(?:取消|暂停|停用|删除|送达)(?:[了啦呀。！!?]|$)|看完了|读完了|已送达)/iu;
  return typeof phrase==='string' && !!phrase && [...phrase].length<=56 &&
    !/[\p{Cc}\p{Cf}@<>{}\[\]]|https?:/iu.test(phrase) && !otherArrangement.test(phrase) && !(watch && watchPromise.test(phrase));
}

export function savedPlannerReply(rt,pending,facts,{noted=false,reaction,watch=false}={}) {
  const phrase=typeof reaction==='string'?reaction.trim():'';
  const lead=!pending.activity && validOpening(phrase,watch)?phrase:(noted?plannerOpening(rt,'noted'):'');
  pending.reminderSaved=true;
  pending.reminderReceipt=[lead,facts].filter(Boolean).join('\n');
  if(pending.activity)return {receipt:pending.reminderReceipt};
  // The model already has a final response in this turn. Let it speak in the
  // role's voice, and insert facts only from the record which actually committed.
  const marker='[手账回执-'+randomBytes(6).toString('hex')+']';
  pending.plannerReply={marker,facts,watch};
  // The save has already committed. Optional tone context must never turn it into a failed save.
  let activity;
  try{activity=rt.life?.snapshot?.()?.activity;}catch{}
  return {receipt:pending.reminderReceipt,marker,
    ...(typeof activity==='string' && activity.length<=60?{currentRoleActivity:activity}:{}),
    note:'像在当前 QQ 对话里答应朋友：按你的人设、熟悉程度接对方一句，再原样放 marker。当前生活可以影响轻重和节奏，只有真贴题才提。别编看过或一起做过的事。程序会附上已经存好的安排，别复述时间、链接、投递结果。也可以只放 marker。'};
}

export function plannerReplyText(pending,clean) {
  if(!pending?.reminderReceipt)return clean;
  const slot=pending.plannerReply, body=typeof clean==='string'?clean.trim():'';
  if(!pending.reminderSaved || !slot)return pending.reminderReceipt;
  // Some hosts echo the supplied receipt verbatim instead of its placeholder.
  // Preserve a preceding conversational line only with an exact, authoritative suffix.
  const suffix=[slot.marker,pending.reminderReceipt].find(value=>body.endsWith(value));
  if(!suffix)return pending.reminderReceipt;
  const phrase=body.slice(0,-suffix.length).trim();
  if(!validOpening(phrase,slot.watch)){
    return pending.reminderReceipt;
  }
  return phrase+'\n'+slot.facts;
}

export function plannerClarification(rt,text) {
  return [plannerOpening(rt,'clarify'),text].filter(Boolean).join('\n');
}
