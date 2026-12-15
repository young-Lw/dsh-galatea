import {createHash} from 'node:crypto';
import {canonicalReadingUrl,officialFetch} from './web.mjs';
import {WEB_RESPONSE_BYTES} from './web-content.mjs';
import {feedXml,elements,nodeText} from './feed-xml.mjs';
import {biliUploadRequest,canonicalBiliSpace,parseBiliUploads} from './bili-upload-reader.mjs';
import {observePage,validPageCondition} from './page-watch.mjs';

const ATOM='http://www.w3.org/2005/Atom';
const CONTENT='http://purl.org/rss/1.0/modules/content/';
const MINUTE=60000;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const hash=value=>createHash('sha256').update(value).digest('hex');
const field=(node,uri,key)=>nodeText(elements(node,uri,key)[0]).trim();
const clean=s=>s.replace(/<[^<>]{1,512}>/gu,' ').replace(/[\s\u200b\u202a-\u202e\u2066-\u2069]+/gu,' ').trim();
const publicHost=/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]+$/iu;

export function canonicalFeedUrl(raw) {
  if(typeof raw!=='string'||raw.length>1200 || /[\s\\\x00-\x1f]/u.test(raw))return null;
  const canonical=canonicalReadingUrl(raw);
  if(!canonical)return null;
  const u=new URL(canonical);
  if(u.hostname==='space.bilibili.com' || u.hostname==='m.bilibili.com'&&u.pathname.startsWith('/space/'))return canonicalBiliSpace(raw);
  if(!publicHost.test(u.hostname)||/\.(?:localhost|local|lan|internal|onion|home|invalid)$/iu.test(u.hostname))return null;
  // Common public feed selectors are supported. Arbitrary query credentials or
  // signed download links must not become a long-lived shared fetch key.
  for(const [key,value] of u.searchParams){
    if(!/^(?:feed(?:type|_type|id|_id)?|rss|atom|format|output|category|cat|category_id|tag|topic|lang|language|locale|hl|channel(?:_id)?|playlist(?:_id)?|series|id|q|s|query|search|page|limit|count|size|sort|order|type|section|author|site|source|board|forum|fid)$/iu.test(key)||
       value.length>150 || /[\x00-\x1f]/u.test(value))return null;
  }
  try{
    if(/(?:^|\/)(?:login|auth|oauth|token|private|session|signed)(?:[./=_-]|$)/iu.test(decodeURIComponent(u.pathname)))return null;
  }catch{return null;}
  return u.href;
}
export function publicFeedEntryLink(value,base) {
  if(typeof value!=='string'||!value.trim()||/[\x00-\x1f\\]/u.test(value))return '';
  try{
    const url=new URL(value,base);
    if(!canonicalReadingUrl(url.href) || url.href.length>1000 || !publicHost.test(url.hostname)||
       /\.(?:localhost|local|lan|internal|onion|home|invalid)$/iu.test(url.hostname)||
       /(?:access_token|session|credential|code)=/iu.test(url.hash)||
       [...url.searchParams.keys()].some(k=>/token|password|signature|(?:^|_)key$|session|credential|auth/iu.test(k)))return '';
    return url.href;
  }catch{return '';}
}
function xmlBase(node,parent) {
  const value=node.attrs.get('xml:base');
  if(!value)return parent;
  try{return new URL(value,parent).href;}catch{return '';}
}
function entryOf(node,atom,base) {
  const uri=atom?ATOM:'',contentUri=atom?ATOM:CONTENT;
  const linkNode=elements(node,uri,'link').find(n=>!atom || !n.attrs.get('rel') || n.attrs.get('rel')==='alternate');
  const link=linkNode?publicFeedEntryLink(atom?linkNode.attrs.get('href'):nodeText(linkNode),xmlBase(linkNode,base)):'';
  const provided=field(node,uri,atom?'id':'guid');
  if(provided.length>2048 || !provided&&!link)fail('unreadable');
  const id=hash(JSON.stringify([provided?'id':'link',provided||link]));
  const summary=clean(field(node,uri,atom?'summary':'description'));
  const content=clean(field(node,contentUri,atom?'content':'encoded'));
  const title=clean(field(node,uri,'title'));
  if(!title && !summary && !content)fail('unreadable');
  const categories=[...new Set(elements(node,uri,'category').map(n=>clean(atom?n.attrs.get('term')??'':nodeText(n))).filter(Boolean))].sort();
  if(categories.length>32 || categories.some(c=>c.length>120))fail('too_large');
  const published=field(node,uri,atom?'published':'pubDate');
  // Volatile feed/build and entry "updated" timestamps alone are not relevant
  // changes. Use the full key fields so even an edit past the UI excerpt counts.
  const fingerprint=hash(JSON.stringify([title,link,summary,content,published,categories]));
  return {id,title:(title||summary||content).slice(0,220),link,summary:(summary||content).slice(0,360),categories,fingerprint};
}

export function parseFeed(page,source) {
  if(!page || !Number.isInteger(page.statusCode) || page.statusCode<200 || page.statusCode>=300)fail('http');
  if(page.truncated)fail('too_large');
  if(!canonicalFeedUrl(page.url) || new URL(page.url).origin!==new URL(source).origin)fail('invalid_source');
  if(page.body?.kind!=='text' || typeof page.body.content!=='string')fail('unreadable');
  if(Buffer.byteLength(page.body.content)>WEB_RESPONSE_BYTES)fail('too_large');
  const root=feedXml(page.body.content),atom=root.uri===ATOM && root.local==='feed';
  const rss=root.uri==='' && root.local==='rss' && /^2\.0(?:\.\d+)?$/u.test(root.attrs.get('version')??'');
  if(!atom && !rss)fail('unreadable');
  const channels=rss?elements(root,'','channel'):[root];
  if(channels.length!==1)fail('unreadable');
  const channel=channels[0],uri=atom?ATOM:'';
  if(!field(channel,uri,'title') || atom && !field(channel,uri,'id'))fail('unreadable');
  const base=xmlBase(root,page.url),parentBase=rss?xmlBase(channel,base):base;
  const entries=new Map();
  const items=elements(channel,uri,atom?'entry':'item');
  if(items.length>256)fail('too_large');
  if(!items.length) {
    const lookalike=channel.children.some(n=>typeof n==='object'&&['item','entry'].includes(n.local));
    if(lookalike || (atom?!field(channel,ATOM,'updated'):!field(channel,'','link')||!elements(channel,'','description').length))fail('unreadable');
  }
  for(const item of items) {
    const entry=entryOf(item,atom,xmlBase(item,parentBase));
    const prior=entries.get(entry.id);
    if(prior && prior.fingerprint!==entry.fingerprint)fail('source_conflict');
    entries.set(entry.id,entry);
  }
  return {sourceUrl:source,format:atom?'atom':'rss',entries:[...entries.values()]};
}

export async function fetchOfficialFeed(url,signal,{proxyRoute,fetchPage=officialFetch,biliSpace}={}) {
  // The SDK delegates DNS to the proxy on proxied routes. Subscriptions need
  // the SDK's validated and pinned direct route, including on same-origin hops.
  const route=proxyRoute??(await import('@deepseek-ai/dsh-http-proxy')).proxyRouteFor;
  // Only this locally generated, immutable HTTPS endpoint can use the host's
  // proxy. Neither a user URL nor a redirect can select a proxy destination.
  if(biliSpace && canonicalBiliSpace(biliSpace)===biliSpace && biliUploadRequest(biliSpace)===url){
    const page=await fetchPage(url,signal,{noRedirects:true});
    if(page?.url!==url)fail('invalid_source');
    return page;
  }
  if(route(new URL(url)).proxied)fail('proxy_route');
  return fetchPage(url,signal);
}
const current=(signal,isCurrent)=>{if(signal?.aborted||!isCurrent())fail('access_revoked');};

export class FeedReader {
  constructor(web,{now=Date.now,fetchPage=fetchOfficialFeed}={}) {
    this.web=web;this.now=now;this.fetchPage=fetchPage;
    this.cache=new Map();this.pending=new Map();
  }
  async read(raw,{scope,turnId,notBefore=0,signal,isCurrent=()=>true,condition=null}={}) {
    current(signal,isCurrent);
    const url=canonicalFeedUrl(raw);
    if(!url || !/^(?:private|group):[1-9]\d{4,14}$/u.test(scope) || !turnId || !Number.isFinite(notBefore))fail('invalid_source');
    if(condition!==null && (!validPageCondition(condition)||canonicalBiliSpace(url)))fail('invalid_source');
    const key=condition?JSON.stringify([url,condition.kind,condition.text??'']):url;
    const now=this.now(),cached=this.cache.get(key);
    if(cached && cached.fetchedAt>=notBefore && now>=cached.fetchedAt && now-cached.fetchedAt<5*MINUTE){
      this.web.stats.cacheHits++;
      return {...structuredClone(cached),cached:true};
    }
    const active=this.pending.get(key);
    if(active && active.at>=notBefore && active.at<=now) {
      const result=await active.promise;
      current(signal,isCurrent);
      this.web.stats.cacheHits++;
      return {...structuredClone(result),cached:true};
    }
    if(now<notBefore)fail('access_revoked');
    // Reserve the ordinary per-conversation web budget before the first byte.
    // Do not seed dialogue URL grants or the dialogue page/expansion cache.
    try{this.web.take(scope,turnId,'fetch');}catch{fail('budget');}
    this.web.stats.fetchRequests++;
    const job={at:now};
    job.promise=this.download(url,now,signal,isCurrent,condition);
    this.pending.set(key,job);
    try{
      const result=await job.promise;
      current(signal,isCurrent);
      if((this.cache.get(key)?.fetchedAt??-Infinity)<=now) {
        this.cache.delete(key);this.cache.set(key,result);
        while(this.cache.size>16)this.cache.delete(this.cache.keys().next().value);
      }
      return {...structuredClone(result),cached:false};
    }finally{if(this.pending.get(key)===job)this.pending.delete(key);}
  }
  async download(url,fetchedAt,signal,isCurrent,condition) {
    const controller=new AbortController();this.web.controllers.add(controller);
    try{
      const bounded=AbortSignal.any([controller.signal,AbortSignal.timeout(15000),...(signal?[signal]:[])]);
      const space=canonicalBiliSpace(url);
      const page=space?await this.fetchPage(biliUploadRequest(space),bounded,{biliSpace:space}):await this.fetchPage(url,bounded);
      current(signal,isCurrent);
      if(condition && (!canonicalFeedUrl(page?.url)||new URL(page.url).origin!==new URL(url).origin))fail('invalid_source');
      const result=condition?{sourceUrl:url,format:'page',condition,observation:observePage(page,condition)}:
        space?parseBiliUploads(page,space):parseFeed(page,url);
      this.web.stats.fetchSuccess++;
      return {...result,fetchedAt};
    }catch(error){
      this.web.stats.failures++;
      if(condition && (/^http_[45]\d\d$/u.test(error?.code)||['condition_unknown','condition_conflict'].includes(error?.code)))fail(error.code);
      if(['http','too_large','unreadable','source_conflict','access_revoked','invalid_source','proxy_route','platform_restricted'].includes(error?.code))fail(error.code);
      if(['WEB_REDIRECT_BLOCKED','WEB_BLOCKED_URL','WEB_TARGET_BLOCKED','WEB_INVALID_URL'].includes(error.code))fail('invalid_source');
      if(error.code==='WEB_FETCH_TOO_LARGE')fail('too_large');
      if(error.code==='WEB_UNSUPPORTED_CONTENT_TYPE')fail('unreadable');
      current(signal,isCurrent);
      fail('network');
    }finally{this.web.controllers.delete(controller);}
  }
}
