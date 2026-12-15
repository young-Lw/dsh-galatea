import {createHash} from 'node:crypto';
import {parseWebPage,WEB_RESPONSE_BYTES} from './web-content.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
export function validPageCondition(c) {
  if(!c || typeof c!=='object' || Array.isArray(c))return false;
  if(c.kind==='fact')return Object.keys(c).every(k=>['kind','text','also'].includes(k)) && typeof c.text==='string' && c.text===c.text.trim() && c.text.length>=2 && c.text.length<=160 && !/[<>\p{Cc}\p{Cf}]/u.test(c.text) && (c.also===undefined || typeof c.also==='string'&&c.also.length<=1200);
  if(c.kind==='updates' && c.text===undefined)return Object.keys(c).length===1;
  if(c.kind==='registration')return Object.keys(c).length===1;
  return ['text','updates'].includes(c.kind) && Object.keys(c).length===2 && typeof c.text==='string' &&
    c.text===c.text.trim() && c.text.length>=2 && c.text.length<=80 &&
    !/[<>\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(c.text);
}
export function pageConditionLabel(c){
  if(c?.kind==='fact')return c.text;
  if(c?.kind==='updates')return c.text?'新增含「'+c.text+'」的正文':'网页新增正文';
  return c?.kind==='registration'?'报名开放':c?.kind==='text'?'页面出现「'+c.text+'」':'';
}
const chineseStatus=/^(?:(?:下届|本届|本次|展会|活动|观众|参观|线上|网上|在线|现场|个人|专业|参展|预)\s*)*(?:报名|登记|注册)(?:通道|系统|入口|状态|时间)?\s*[：:]?\s*(.*)$/u;
function registrationState(line){
  const text=line.replace(/[。.!！\s]+$/u,'').trim();
  const value=chineseStatus.exec(text)?.[1];
  if(value!==undefined){
    if(/^(?:尚未|暂未|还未|未|暂不|尚不)(?:开始|开放|开通)|^(?:已)?(?:截止|结束|关闭)|^(?:即将|将于|预计|敬请期待)/u.test(value))return 'waiting';
    if(/^(?:(?:现|现已|已经|已|正式|正在|现正)\s*)*(?:开放|开启|开通|开始|进行中|报名中)(?:啦|了)?(?:$|[，,！!。])/u.test(value) || value==='中')return 'met';
  }
  if(/^(?:现已|现正|正式|已经)(?:开放|开启)(?:观众)?(?:报名|预登记|登记|注册)$/u.test(text))return 'met';
  const english=/^(?:(?:visitor|attendee|online|public)\s+)*(?:pre[- ]?)?registration\s*(?::|is|has)?\s*(.*?)$/iu.exec(text)?.[1];
  if(english && /^(?:not (?:yet )?open|coming soon|opens\b|will (?:open|begin)|(?:now )?closed|ended|not started)/iu.test(english))return 'waiting';
  if(english && /^(?:(?:now|currently|officially) )?(?:open|opened)$/iu.test(english))return 'met';
  return null;
}

// Only the visible status on the specified page is evidence. Page prose never
// supplies a new URL, a tool instruction, or authority to submit a form.
export function observePage(page,condition){
  if(!validPageCondition(condition))fail('invalid_source');
  const status=page?.statusCode;
  if(!Number.isInteger(status)||status<200||status>=300)fail(status>=400&&status<=599?'http_'+status:'http');
  if(page.truncated || Buffer.byteLength(page.body?.content??'')>WEB_RESPONSE_BYTES)fail('too_large');
  if(page.body?.kind!=='html')fail('unreadable');
  const parsed=parseWebPage(page,{watch:true});
  if(parsed.truncated)fail('too_large');
  const blocks=parsed.blocks.filter(b=>['paragraph','heading'].includes(b.kind) && !b.quotedCodeOrLink);
  if(!blocks.length || /(?:access denied|just a moment|verify you are human|安全验证|人机验证|请先登录)/iu.test([parsed.title,...blocks.slice(0,2).map(b=>b.text)].join(' ')))fail('condition_unknown');
  const visible=blocks.filter(b=>b.text.trim());
  const lines=visible.map(b=>b.text.trim());
  if(condition.kind==='fact')return {state:'excerpts',lines,kinds:visible.map(b=>b.kind),title:parsed.title??''};
  if(condition.kind==='updates'){
    const content=[...new Set(lines.filter(line=>line.length>=4 && (!condition.text || line.includes(condition.text))))];
    if(content.length>512)fail('too_large');
    return {state:'reading',evidence:content[0]?.slice(0,180)??'可读正文暂无相符段落',
      entries:content.map(line=>({id:createHash('sha256').update(line).digest('hex'),fingerprint:'seen',title:line.slice(0,300),link:page.url}))};
  }
  if(condition.kind==='text'){
    const match=lines.find(line=>line===condition.text);
    return {state:match?'met':'waiting',evidence:match??'可读正文中尚未见到约定的整行文字'};
  }
  const hits=new Map();
  for(const line of lines.flatMap(text=>text.split(/。|(?<=[！？.!?])\s*/u).map(s=>s.trim()))){
    if(/[?？]$/u.test(line))continue;
    const state=registrationState(line);
    if(state&&!hits.has(state))hits.set(state,line.slice(0,180));
  }
  if(hits.size!==1)fail(hits.size?'condition_conflict':'condition_unknown');
  const [state,evidence]=hits.entries().next().value;
  return {state,evidence};
}

export function watchErrorReason(code){
  const status=/^http_([45]\d\d)$/u.exec(code??'')?.[1];
  if(status)return '来源网页返回 HTTP '+status+({'403':'，网站拒绝了本次读取','404':'，这个页面没有找到','429':'，网站限制了访问频率','503':'，网站服务暂时不可用'}[status]??'，本次没有读到页面')+'。';
  return ({fact_conflict:'现行公告给出了互相矛盾的说法，本次没有确认变更。',fact_model_unavailable:'条件核对模型暂时不可用，本次没有确认变更。',fact_no_evidence:'未取得足以核实这项条件的原文，本次没有确认变更。',network:'连接来源失败或超时。',http:'来源返回了失败状态。',budget:'本时段公开网页读取额度已用完。',
    condition_unknown:'没有读到能确认条件的公开正文，可能需要登录、脚本或更明确的状态文字。',
    condition_conflict:'页面同时出现互相矛盾的状态，暂时无法确认是否开放。',
    unreadable:'来源没有返回预期的可读内容。',too_large:'页面超过单次读取上限。',
    invalid_source:'网址或跳转未通过公开来源校验。',proxy_route:'上次检查被代理路径拦下，未能判断有无更新。',
    permission:'当前无法确认原会话的权限。',platform_restricted:'平台暂未允许读取该来源。'})[code]??(code?'这次检查未完成。':null);
}
