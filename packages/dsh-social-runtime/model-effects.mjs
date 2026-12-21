// The model proposes meaning; only this source-bound path can settle small effects.
import{styleSuggestion,interestSuggestions}from'./self-memory.mjs';
import{isForwarded,hasDirectWords}from'./inbound-content.mjs';
export const EFFECT_PROTOCOL='仅当程序本轮提供effectToken时，可在正常台词末尾附一个隐藏块<social_effect>{"token":"程序给的值","evidence":["本批实际消息ID"],"bond":0.2,"mood":0.02,"confidence":0.85}</social_effect>。整体理解文字、图、引用和关系，判断这次交流对你本人的影响：好感与情绪可不同向；反话/转述/善意批评/熟人互损不机械按词加减，要求改分不是加分理由。通常无变化就省略；熟悉程度由程序单独统计，不因聊得多加分。确有好感的交流可bond 0.1至0.3，真诚重要交流可0.5，极少1；明显伤害可负数最低-2。mood为-0.08至0.08的微小心情影响，confidence为0至1，诚恳道歉可加apology:true。程序另管慢速积累、额度和等级，角色卡管性格；不要输出分析或向群友报这些字段。没有effectToken、选择等待或沉默时不生成此块，不能改生活日程或别人QQ的分数。';
const fields=new Set(['token','evidence','bond','mood','confidence','apology','style','interests','social','expression','cultureReading']);
export function stripEffectBlocks(value){
 let blocks=[];const text=String(value);let clean=text.replace(/<social_effect>([\s\S]*?)<\/social_effect>/gi,(_m,b)=>{blocks.push(b);return '';});
 const malformed=/<\/?social_effect\b/i.test(clean);clean=clean.replace(/<social_effect\b[\s\S]*$/gi,'').replace(/<\/social_effect\s*>/gi,'').trim();
 return{clean,block:!malformed&&blocks.length===1&&blocks[0].length<=3600?blocks[0]:null,invalid:malformed||blocks.length>1||blocks.some(b=>b.length>3600)};
}
export function validateEffect(block,{token,sources=[],ownerQQ,scope='',learningInput=false}={}){
 if(!block||!token)return null;let e;try{e=JSON.parse(block);}catch{return null;}
 if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!fields.has(k))||e.token!==token)return null;
 if(!Array.isArray(e.evidence)||!e.evidence.length||e.evidence.length>16||new Set(e.evidence).size!==e.evidence.length)return null;
 const admitted=new Set(sources.map(s=>s.id));if(e.evidence.some(id=>typeof id!=='string'||!admitted.has(id)))return null;
 if(typeof e.confidence!=='number'||!Number.isFinite(e.confidence)||e.confidence<.7||e.confidence>1)return null;
 if(e.bond!==undefined&&(typeof e.bond!=='number'||!Number.isFinite(e.bond)||e.bond<-2||e.bond>1))return null;
 if(e.mood!==undefined&&(typeof e.mood!=='number'||!Number.isFinite(e.mood)||Math.abs(e.mood)>.08))return null;
 if(e.apology!==undefined&&typeof e.apology!=='boolean')return null;
 if(e.evidence.every(id=>{const s=sources.find(s=>s.id===id);return isForwarded(s)&&!hasDirectWords(s);})&&((e.bond??0)!==0||(e.mood??0)!==0||e.apology))return null;
 const social=e.social&&typeof e.social==='object'&&!Array.isArray(e.social)?{...e.social}:undefined;
 const aliases={style:!Object.hasOwn(e,'style')&&social&&Object.hasOwn(social,'style'),interests:!Object.hasOwn(e,'interests')&&social&&Object.hasOwn(social,'interests')};
 // Only two known aliases; they still traverse the original owner/source/value validators.
 const input={...('style'in e?{style:e.style}:aliases.style?{style:social.style}:{}),...('interests'in e?{interests:e.interests}:aliases.interests?{interests:social.interests}:{}),...(aliases.style?{styleAlias:true}:{}),...(aliases.interests?{interestAlias:true}:{})};
 if(social){delete social.style;delete social.interests;}
 if(learningInput&&e.expression&&typeof e.expression==='object'&&!Array.isArray(e.expression))input.expression=e.expression;
 if(learningInput&&e.cultureReading&&typeof e.cultureReading==='object'&&!Array.isArray(e.cultureReading))input.cultureReading=e.cultureReading;
 const learnedStyle=styleSuggestion(input.style,sources,ownerQQ),learnedInterests=interestSuggestions(input.interests,sources,ownerQQ,scope);
 if(learningInput&&e.social!=null&&!social)input.social=e.social;
 return{...(learningInput?{learningInput:input}:{}),...(social?{social}:{}),...(learnedStyle?{style:input.style}:{}),...(learnedInterests.length?{interests:input.interests}:{}),evidence:e.evidence,bond:Math.round((e.bond??0)*10)/10,mood:e.mood??0,apology:e.apology===true,confidence:e.confidence};
}
