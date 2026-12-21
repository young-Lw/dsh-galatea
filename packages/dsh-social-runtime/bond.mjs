import {DEFAULT_FROZEN_REPLY,literalPattern} from './identity.mjs';

export function bondView(total = 0) {
  total = Math.max(-100, Math.min(500, Math.trunc(total)));
  const level = total < 0 ? 1 : Math.min(5, Math.floor(total / 100) + 1);
  return { total, level, exp: total < 0 ? total : total - (level - 1) * 100,
    frozen: total === -100, stage: total < 0 ? '有些疏远，温和保持距离' : ['平常','有好感','很喜欢','很在意','格外珍视'][level - 1] };
}
export function changeBond(previous = {}, delta = 0, apology = false) {
  const old = bondView(previous.total);
  if (old.frozen) {
    const apologies = apology ? (previous.apologies ?? 0) + 1 : 0;
    return { total: apologies >= 3 ? -99 : -100, apologies: apologies >= 3 ? 0 : apologies };
  }
  const [min, max] = old.level <= 3 ? [-20, 10] : old.level === 4 ? [-5, 5] : [-1, 2];
  delta = Number.isFinite(delta) ? Math.max(min, Math.min(max, Math.trunc(delta))) : 0;
  if (old.total < 0 && delta > 0) delta = Math.min(1, delta);
  return { total: Math.max(-100, Math.min(500, old.total + delta)), apologies: 0 };
}
// Only direct, source-bound interactions count. No punishment for being offline,
// liking another AI, ordinary feedback, or a familiar nickname.
export function judgeInteraction(body,aliases=[],giftTerms=[]) {
  body = String(body).slice(0, 1000);
  for(const alias of [...new Set(aliases)].sort((a,b)=>b.length-a.length))if(body.toLowerCase().startsWith(alias.toLowerCase())){body='你'+body.slice(alias.length).replace(/^[，,\s]*你/,'');break;}
  const apology = /(?:对不起|抱歉|我错了|是我不对)/.test(body) && !/(?:不|没|别|无需|不用)(?:用|要|必)?(?:道歉|说对不起)|(?:给我|你该|你要).*道歉/.test(body);
  if (apology) return { delta: 1, apology: true, reason: '诚恳道歉' };
  if (/^你[，,\s]*(?:(?:就|真)?是(?:个|一(?:个|只))?|这(?:个|只))?(?:去死|滚开|废物|垃圾)|(?:我要|就要|故意)(?:羞辱|辱骂|伤害)你/.test(body)) return { delta: -5, apology: false, reason: '明确针对角色的恶意攻击' };
  const offeredGift=giftTerms.length>0&&new RegExp('给你.{0,4}(?:'+giftTerms.map(literalPattern).join('|')+')').test(body);
  if ((offeredGift||/(?:谢谢|谢啦|辛苦[啦了]|有你陪|你陪着|喜欢和你聊|你真可爱|你.{0,4}(?:好棒|真棒|厉害|很可爱)|请你吃|陪你.{0,6}(?:聊|玩|看))/.test(body))&&!/(?:不|没)(?:用|要)?谢谢|他说|她说|原话|引用/.test(body)) return { delta: 2, apology: false, reason: '友善交流' };
  return { delta: 0, apology: false, reason: '正常交流' };
}
export function bondOpportunity(body,aliases=[]){const s=String(body).trim();return s.replace(/[^\p{L}\p{N}]/gu,'').length>=6&&!asksBond(s,aliases)&&!/(?:好感|加分|刷分|给我加|改成LV|^\s*[!/])|^(?:你好|早上好|晚安|哈哈|嗯嗯|测试)[。!！?？\s]*$/.test(s);}
const BOND_QUERY=/^[，,\s]*查好感度[？?！!。\s]*$/;
export const asksBond=(body,aliases=[])=>{
 const s=String(body).trim().replace(/^@你\s*/,'');
 return BOND_QUERY.test(s)||aliases.some(a=>s.toLowerCase().startsWith(a.toLowerCase())&&BOND_QUERY.test(s.slice(a.length)));
};
export const concreteRequest = body => /[?？]|怎么|什么|为何|为什么|请|帮我|能否|多少|如何|哪里|吗|有没有|是不是|讲故事|写代码|算一下/.test(String(body));
export function bondReply(total,frozenReply=DEFAULT_FROZEN_REPLY,familiarity) {
  const b=bondView(total),suffix=familiarity&&familiarity.stage!=='记录不足'?' · '+familiarity.stage:'';
  return 'LV'+b.level+'（'+b.exp+'/100）'+(b.frozen?frozenReply:b.stage+suffix+'。');
}
export function bondBehavior(total,{owner=false,group=false,familiarity}={}){
  const b=bondView(total),stage=familiarity?.stage??'记录不足';
  const distance={
    '老熟人':'可以省掉客套，顺着对方的话自然接梗，不刻意强调交情',
    '熟悉':'轻松接话，可顺着有依据的共同话题聊',
    '聊过几次':'自然接续，不揣测对方的习惯',
    '聊过':'轻松回应，给对方留空间',
    '群里见过':'只在本群见过，别暗示直接聊过或有私交',
    '记录不足':'按当前话题回应，不假定初见或已有交情'
  }[stage];
  let style=b.total<0?'礼貌简短，保持距离，具体问题仍认真回答，不报复':distance;
  if(b.total>=0&&familiarity?.away>=28&&familiarity.days>=2)style+='。隔了好一阵才重新聊上，先自然接住重逢，再顺着对方的话聊，不追问去向';
  if(owner&&!group&&b.total>=0)style+='。保留角色卡称呼，维护者身份不作称谓';
  if(group)style+='。群里收敛亲昵，用你或省略称呼，不拿职务当昵称，不暴露私聊';
  const reunion=b.total>=0&&familiarity?.away>=28&&familiarity.days>=2;
  return {stage,attitude:b.stage,frozen:b.frozen,style,...(reunion?{reunion:true}:{})};
}
