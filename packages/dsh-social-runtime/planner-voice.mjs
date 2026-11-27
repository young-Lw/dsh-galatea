import { createHash, randomBytes } from 'node:crypto';

export function plannerOpening(rt, purpose, occurrence) {
  const voice=rt.identity?.plannerVoice?.[purpose];
  if(!Array.isArray(voice))return voice??'';
  if(!voice.length)return '';
  const key=JSON.stringify([purpose,occurrence.task.id,occurrence.dueAt]);
  const index=createHash('sha256').update(key).digest().readUInt32BE(0)%voice.length;
  return voice[index];
}

export function savedPlannerReply(rt,pending,facts,{noted=false}={}) {
  const lead=noted?plannerOpening(rt,'noted'):'';
  pending.reminderSaved=true;
  pending.reminderReceipt=[lead,facts].filter(Boolean).join('\n');
  if(pending.activity)return {receipt:pending.reminderReceipt};
  // The model already has a final response in this turn. Let it speak in the
  // role's voice, and insert facts only from the record which actually committed.
  const marker='[手账回执-'+randomBytes(6).toString('hex')+']';
  pending.plannerReply={marker,facts};
  return {receipt:pending.reminderReceipt,marker,note:'可以先用角色口吻说一句简短反应，末尾原样放 marker。安排、处理状态和送达均由程序补上。'};
}

export function plannerReplyText(pending,clean) {
  if(!pending?.reminderReceipt)return clean;
  const slot=pending.plannerReply, body=typeof clean==='string'?clean.trim():'';
  if(!pending.reminderSaved || !slot || !body.endsWith(slot.marker))return pending.reminderReceipt;
  const phrase=body.slice(0,-slot.marker.length).trim();
  const otherArrangement=/(?:[零〇一二两三四五六七八九十百\d]+(?:\s*[:：]\s*\d\d|\s*(?:点|分钟|小时|周后|天后))|明[天早晚]|后天|每天|每周|工作日|私聊|群聊|发给|转发到|(?:已经|刚刚|已|没能|没|不能|不会|取消|暂停|停止|无法).{0,5}(?:设|存|办|发|提醒|送|记上|登记|看完|取消|暂停|停用|删除|恢复)|(?:取消|暂停|停用|删除|送达)(?:[了啦呀。！!?]|$)|看完了|读完了|已送达)/iu;
  if(!phrase || [...phrase].length>56 || /[\p{Cc}\p{Cf}@<>{}\[\]]|https?:/iu.test(phrase) || otherArrangement.test(phrase)){
    return pending.reminderReceipt;
  }
  return phrase+'\n'+slot.facts;
}

export function plannerClarification(rt,text) {
  return [plannerOpening(rt,'clarify'),text].filter(Boolean).join('\n');
}
