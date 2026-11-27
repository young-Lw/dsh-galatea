import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {safePath} from './store.mjs';
import {dateKey} from './expansion-common.mjs';
import {canonicalReadingUrl} from './web.mjs';
import {parseWebPage, accessPrompt} from './web-content.mjs';
import {fetchOfficialFeed} from './feed-reader.mjs';

const SCOPE = 'self:forum-reading', HOUR = 3600000;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(new Error(code), {code}); };
const check = ({signal,isCurrent}) => { if(signal?.aborted || isCurrent && !isCurrent())fail('revoked'); };
const publicHost = /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]+$/i;
const limitedDomain = /\.(?:localhost|local|lan|internal|onion|home|invalid|test|example)$/i;
const numeric = '[1-9]\\d{0,17}';

// Reduce links to the public thread itself. Reply numbers, fragments and page
// selectors are not independent sources; no query value is forwarded to a post.
export function canonicalForumUrl(raw) {
  if(typeof raw!=='string' || raw.length>850 || /[\s\\\x00-\x1f]/u.test(raw) || !canonicalReadingUrl(raw))return null;
  const u=new URL(raw), host=u.hostname;
  if(!publicHost.test(host)||limitedDomain.test(host))return null;
  if([...u.searchParams].some(([k,v])=>!['pn','p','pid','cid','see_lz','page','t','fr'].includes(k)||
     !(k==='fr'?/^[a-z0-9_-]{1,24}$/i:/^\d{1,18}$/).test(v)))return null;
  let path;
  if(host==='tieba.baidu.com')path=u.pathname.match(new RegExp('^(/p/'+numeric+')/?$'))?.[1];
  else if(['v2ex.com','www.v2ex.com'].includes(host))path=u.pathname.match(new RegExp('^(/t/'+numeric+')/?$'))?.[1];
  else if(['bgm.tv','bangumi.tv','chii.in'].includes(host))path=u.pathname.match(new RegExp('^(/(?:group|subject)/topic/'+numeric+')/?$'))?.[1];
  else {
    // Only a Discourse topic route. Replace the arbitrary slug with the
    // standard neutral one, then require any final redirect to identify this ID.
    const m=u.pathname.match(new RegExp('^/t/('+numeric+')(?:/'+numeric+')?/?$')) ??
      u.pathname.match(new RegExp('^/t/(?!\\d+/)[^/]{1,240}/('+numeric+')(?:/'+numeric+')?/?$'));
    if(m)path='/t/topic/'+m[1];
  }
  return path?u.origin+path:null;
}

function publisherBudget(rt,kind,turnId,now) {
  if(typeof turnId!=='string'||!turnId||turnId.length>220)fail('budget');
  const root=safePath(rt.cfg.root,'forum-web-budget');
  fs.mkdirSync(root,{recursive:true});
  const day=dateKey(now), previous=dateKey(now-24*HOUR), task=digest(turnId);
  // Independent runtimes must not each get a fresh allowance. Day ownership
  // and numbered reservations are created exclusively and survive crashes.
  const writeOnce=(name,data)=>{
    const path=safePath(root,name);
    try{fs.writeFileSync(path,JSON.stringify(data),{flag:'wx'});return true;}
    catch(e){if(e.code!=='EEXIST')throw e;return false;}
  };
  const read=name=>{
    const path=safePath(root,name);
    try{if(fs.statSync(path).size>256)fail('budget');return JSON.parse(fs.readFileSync(path,'utf8'));}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
  };
  const {perTurn,perHour}=rt.web.budget(SCOPE,turnId)[kind];
  const slots=kind==='search'?1:2;
  let hour=0,today=0;
  for(const d of [previous,day]){
    for(let i=0;i<slots;i++){
      const used=read(d+'.'+kind+i);if(used===null)continue;
      if(!Number.isSafeInteger(used.at)||used.at<0||used.at>now||dateKey(used.at)!==d)fail('budget');
      if(now-used.at<HOUR)hour++;
      if(d===day)today++;
    }
  }
  if(hour>=perHour||today>=Math.min(slots,perTurn))fail('budget');
  const owner=day+'.activity';
  if(!writeOnce(owner,{task}) && read(owner)?.task!==task)fail('budget');
  // Two callers that read the same occupancy race for the same number. A loser
  // cannot silently proceed with an unchecked next number/hourly allowance.
  if(!writeOnce(day+'.'+kind+today,{at:now}))fail('budget');
  rt.web.take(SCOPE,turnId,kind);
  for(const name of fs.readdirSync(root))if(/^\d{4}-\d{2}-\d{2}\.(?:activity|search0|fetch[01])$/.test(name)&&name.slice(0,10)<previous){
    try{fs.unlinkSync(safePath(root,name));}catch{/* Expired reservations cannot grant extra requests. */}
  }
}

function pageStatus(page,url){
  if(!Number.isInteger(page?.statusCode))fail('network');
  if(!canonicalReadingUrl(page.url)||new URL(page.url).origin!==new URL(url).origin)fail('source_conflict');
  const requested=canonicalForumUrl(url), final=new URL(page.url);
  const login=/\/(?:login|sign[-_]?in|passport|captcha|auth)(?:\/|$)/i.test(final.pathname);
  if(requested&&canonicalForumUrl(page.url)!==requested){
    // Only a reachable same-origin access gateway explains why this request
    // cannot see the thread. A missing gateway or another thread's error does not.
    if(!canonicalForumUrl(page.url)&&login&&[200,401,403].includes(page.statusCode))fail('restricted');
    fail('source_conflict');
  }
  if(page.statusCode===404||page.statusCode===410)fail('not_found');
  if([401,403,451].includes(page.statusCode)||login)fail('restricted');
  if(page.statusCode<200||page.statusCode>=300)fail('network');
  if(page.body?.kind!=='html'||typeof page.body.content!=='string')fail('no_body');
}

function forumBody(page,url){
  if(canonicalForumUrl(page.url)!==url)fail('source_conflict');
  const parsed=parseWebPage(page,{forum:true});
  const paragraphs=[],seen=new Set(),versionParts=[];let quotedCount=0;
  if(isAccessWall(parsed.title)||parsed.blocks.some(b=>!b.forumQuote&&isAccessWall(b.text)))fail('restricted');
  for(const b of parsed.blocks){
    if(b.kind!=='paragraph'||!b.forumPost)continue;
    if(b.forumQuote || /^(?:>|》|引用[：:]|转引[：:]|原帖由.{1,48}发表于)/u.test(b.text)){quotedCount++;continue;}
    if(b.text.length<6||seen.has(b.text))continue;
    seen.add(b.text);versionParts.push(b.text);
    if(paragraphs.length<6)paragraphs.push({id:b.id,text:b.text.slice(0,400)});
  }
  const deleted=s=>/^(?:该帖[子]?已被删除|抱歉，您访问的(?:主题|贴子|帖子)不存在|this topic (?:has been|was) deleted)[。.!！\s]*$/iu.test(s.trim());
  if(!paragraphs.some(b=>!deleted(b.text))&&(deleted(parsed.title)||parsed.blocks.some(b=>!b.forumQuote&&deleted(b.text))))fail('not_found');
  if(!paragraphs.length)fail('no_body');
  const links=[],linked=new Set([url]);
  for(const link of parsed.links){
    if(!link.forumLink||link.kind==='recommendation')continue;
    const to=canonicalForumUrl(link.url);
    if(to&&!linked.has(to)&&new URL(to).origin===new URL(url).origin){
      linked.add(to);links.push({url:to,title:link.title});
      if(links.length>=6)break;
    }
  }
  return {url,threadKey:url,version:digest(JSON.stringify(versionParts)),paragraphs,links,quotedCount};
}
function isAccessWall(text){
  if(/(?:登[录陆]|sign in|log in).{0,24}(?:回复|评论|点赞|reply|join the conversation|leave a comment)/iu.test(text)&&
     !/(?:查看|阅读|浏览|view|read)/iu.test(text))return false;
  return accessPrompt(text)||/^(?:sign in to|log in to|please log in|access denied|this topic is private|该内容仅对|仅(?:好友|会员)可见)/iu.test(text.trim());
}

export function createForumReadingWeb(rt,{fetchPage=fetchOfficialFeed}={}) {
  async function request(kind,url,opts) {
    check(opts);
    try{publisherBudget(rt,kind,opts.turnId,rt.web.now());}catch{fail('budget');}
    const controller=new AbortController();
    rt.web.controllers.add(controller);rt.web.stats[kind+'Requests']++;
    try{
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000),...(opts.signal?[opts.signal]:[])]);
      const page=await fetchPage(url,signal);
      check(opts);if(signal.aborted)fail('network');
      pageStatus(page,url);
      return page;
    }catch(e){
      check(opts);
      if(['restricted','source_conflict','network','no_body','not_found','revoked'].includes(e.code))throw e;
      if(['proxy_route','WEB_TARGET_BLOCKED','WEB_BLOCKED_URL','WEB_INVALID_URL','WEB_REDIRECT_BLOCKED'].includes(e.code))fail('invalid_source');
      fail('network');
    }finally{rt.web.controllers.delete(controller);}
  }
  return {
    async search(query,opts={}){
      if(typeof query!=='string'||query.trim().length<2||query.length>64||
         /[\x00-\x1f\\/@=&#<>]|(?:https?:|\bBearer\b|\bsk-|\d{5,})/iu.test(query))fail('invalid_source');
      const url=new URL('https://tieba.baidu.com/f/search/res');
      url.searchParams.set('ie','utf-8');url.searchParams.set('qw',query.trim());
      try{
        const page=await request('search',url.href,opts), final=new URL(page.url);
        if(final.pathname!==url.pathname||final.searchParams.get('qw')!==query.trim())fail('source_conflict');
        const parsed=parseWebPage(page,{forum:true});
        if(isAccessWall(parsed.title)||parsed.blocks.some(b=>isAccessWall(b.text)))fail('restricted');
        const urls=[...new Set(parsed.links.filter(l=>l.forumSearchResult&&!l.kind).map(l=>canonicalForumUrl(l.url)).filter(Boolean))].slice(0,5);
        if(urls.length)rt.web.stats.searchSuccess++;
        return {urls};
      }catch(e){rt.web.stats.failures++;throw e;}
    },
    async read(raw,opts={}){
      const url=canonicalForumUrl(raw);if(!url)fail('invalid_source');
      try{
        const page=await request('fetch',url,opts),body=forumBody(page,url);
        rt.web.stats.fetchSuccess++;
        return body;
      }catch(e){rt.web.stats.failures++;throw e;}
    },
  };
}
