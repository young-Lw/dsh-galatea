import { canonicalBiliSpace } from './bili-upload-reader.mjs';
import { canonicalFeedUrl } from './feed-reader.mjs';
import { explicitReadingUrls } from './read-intent.mjs';
import { readDelegationSource } from './reminder-tool.mjs';

const platform=/b\s*站|哔哩哔哩|bilibili|up\s*主/iu;
const uidPattern=/(?<![A-Za-z0-9_])UID\s*[:：=#]?\s*([1-9]\d{0,18})(?![A-Za-z0-9_])/giu;
const linkPattern=/https?:\/\/(?:(?!https?:\/\/)[^\s<>）)\]])+/giu;
const earlier=/刚才|上面|上一?条|上个|前面|之前|这(?:个|位)|那(?:个|位)|[他她](?=的|更新|发(?:布|新)|投稿)/u;
const bilibiliLink=raw=>{
  try {
    const host=new URL(raw).hostname;
    return host==='b23.tv' || host==='bilibili.com' || host.endsWith('.bilibili.com');
  }catch{return false;}
};

// On QQ a shared URL and Chinese prose can be contiguous. Only apply the
// ASCII split to official Bilibili space URLs; ordinary RSS paths can be Chinese.
function spacePrefix(token) {
  return typeof token==='string' && token.match(/^https:\/\/(?:space|m)\.bilibili\.com\/[^\s\p{Script=Han}，。；、！：？“”]+/iu)?.[0];
}
function spaceUrl(token) {
  const prefix=spacePrefix(token);
  return prefix ? canonicalBiliSpace(prefix.replace(/[.,;!]+$/u,'')) : null;
}
export const outsideWatchUrls=words=>words.replace(linkPattern,token=>spaceUrl(token)?' '+token.slice(spacePrefix(token).length):token.replace(/^https?:\/\/[^\s，。；]+/iu,' '));
function evidence(words,request) {
  const tokens=[...words.matchAll(linkPattern)].map(x=>x[0]);
  const spaces=new Set(tokens.map(spaceUrl).filter(Boolean));
  const outside=outsideWatchUrls(words);
  const uids=[...outside.matchAll(uidPattern)].map(x=>canonicalBiliSpace('https://space.bilibili.com/'+x[1]));
  for(const url of uids) if(url) spaces.add(url);
  return {spaces,uidOnly:!tokens.length && uids.length>0,
    hasOther:tokens.some(token=>!spaceUrl(token)),isBili:tokens.some(bilibiliLink)||platform.test(outside),
    links:explicitReadingUrls({source:{...request,directText:words}}).map(canonicalFeedUrl),
    sourceOnly:/^(?:(?:是|这个|这是|就这个|链接|空间|地址|主页|哔哩哔哩|B站|的|给你|在这|这里|对|就|[：:，,。！!\s])*)$/iu.test(outside.replace(uidPattern,' '))};
}

function otherWatchPurpose(words) {
  const text=outsideWatchUrls(words).replace(/《[^》]*》|“[^”]*”|「[^」]*」|"[^"]*"/gu,' ');
  // Treat these as objects of a requested action; words in a tab label,
  // series name or a recorded stream's video title do not change the scope.
  const objects=/(?:图文(?:动态)?|开播|直播(?:间)?|动态|评论(?:区)?|专栏)(?=$|[\s，。、；？！,;!?]|和|及|也|变化|有?更新|时|就|提醒|通知|告诉)/gu;
  for(const match of text.matchAll(objects)) {
    const before=text.slice(Math.max(0,match.index-28),match.index);
    if (/(?:不用|不要|不必|别|不看|不含|不管|排除|忽略)[^，。；,;]{0,9}$/u.test(before))continue;
    if (/(?:关注|订阅|跟踪|留意|盯|还有|以及|和|我指|我的意思是|每次|每当|一有|有新)[^，。；,;]{0,14}$/u.test(before) ||
        /^(?:有?更新|变化|时|就).{0,5}(?:提醒|通知|告诉)/u.test(text.slice(match.index+match[0].length)))return true;
  }
  return /(?:帮我|替我|顺便|自动|记得).{0,5}(?:投币|点赞|看完)/u.test(text);
}

function previousSource(rt,key,authority,readSource) {
  const current=authority.request;
  const last=rt.store.recent(key,12).filter(r=>r.direction==='in' && r.seq<current.seq).at(-1);
  const gap=(current.receivedAt??current.at)-(last?.receivedAt??last?.at);
  if (!last || last.qq!==authority.actor.owner || last.private || last.confidential || last.voice ||
      !(gap>=0 && gap<=10*60_000) || last.seq<=(rt.store.contextBoundary?.(key)?.seq??0))return null;
  return readDelegationSource(rt,key,authority.actor,last,readSource);
}

// A model chooses the operation. Concrete space/UID and authority always come
// from the speaker's journal. Accept only an adjacent, still valid clarification.
export function watchCreateSource(rt,key,authority,args,readSource,permitsCreate) {
  const supplied=args.url;
  const {words,request}=authority, local=evidence(words,request);
  let chosen=local, instruction=words, at=authority.src.at, authorized=permitsCreate(words);
  const pageReference=/(?:网页|页面|报名|预登记)/u.test(words);
  if (authorized && !local.spaces.size && !local.hasOther && (earlier.test(words)||pageReference||args.condition?.kind==='fact')) {
    const prior=previousSource(rt,key,authority,readSource);
    const old=evidence(prior?.words??'',request);
    if(old.sourceOnly && (old.links.length===1 || args.condition?.kind==='fact' && old.links.length===2) && old.links.every(Boolean)&&!old.spaces.size){
      chosen=old;
    }else if(old.spaces.size && (!old.uidOnly || local.isBili || old.isBili)){
      // An earlier source can identify the author. Do not drop an earlier
      // restriction when the later speaker only changes the time.
      if(/只[看报要收]|仅|截止|截至|为止|等我问/u.test(prior.words))return {status:'selection_needed'};
      chosen=old;
    }
  } else if (!authorized && local.sourceOnly && (local.spaces.size || local.links.length===1)) {
    const prior=previousSource(rt,key,authority,readSource);
    const old=evidence(prior?.words??'',request);
    if (!old.spaces.size && !old.links.length && prior?.words?.length<=3000 && permitsCreate(prior.words) &&
        (local.spaces.size?old.isBili:!old.isBili)) {
      authorized=true;
      instruction=prior.words;
      at=prior.src.at;
    }
  }
  if (!authorized)return {status:'explicit_request_needed'};
  if (chosen.spaces.size) {
    const [url]=chosen.spaces;
    if (chosen.spaces.size!==1 || chosen.hasOther || chosen.uidOnly && !chosen.isBili && !platform.test(instruction+' '+words) ||
        supplied!==undefined && spaceUrl(supplied)!==url) return {status:'bili_source_needed'};
    // A link to the dynamic tab still identifies its author. That URL does not
    // grant capabilities to monitor streams, posts, comments or to watch for the user.
    if (args.biliScope==='other' || otherWatchPurpose(instruction))return {status:'bili_uploads_only'};
    return {url,words:instruction,at};
  }
  if (local.isBili && (local.hasOther && !local.links.every(url=>url && !bilibiliLink(url)) || !local.links.length))
    return {status:'bili_source_needed'};
  const url=supplied===undefined?chosen.links[0]:canonicalFeedUrl(supplied);
  // QQ supplies the authoritative pair. Some models echo both links in the single URL field.
  const echoedPair=typeof supplied==='string' && supplied.trim().split(/\s+/u).length===2 &&
    supplied.trim().split(/\s+/u).every(link=>chosen.links.includes(canonicalFeedUrl(link)));
  if(args.condition?.kind==='fact' && new Set(chosen.links).size===2 && chosen.links.every(Boolean) && (chosen.links.includes(url)||echoedPair) && !/[“「『"][^”」』"]*https?:\/\//iu.test(instruction)){
    const links=[...new Set(chosen.links)];
    return {url:links[0],also:links[1],words:instruction,at};
  }
  if (!url || !chosen.links.includes(url) || new Set(chosen.links).size!==1 || /[“「『"][^”」』"]*https?:\/\//iu.test(instruction))return {status:'invalid_url'};
  return {url,words:instruction,at};
}
