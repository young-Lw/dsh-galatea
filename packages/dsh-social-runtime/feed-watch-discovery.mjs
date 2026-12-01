import {canonicalFeedUrl} from './feed-reader.mjs';
import {canonicalBiliSpace} from './bili-upload-reader.mjs';
import {readDelegationSource} from './reminder-tool.mjs';
import {pageConditionLabel} from './page-watch.mjs';

const display=(value,max)=>String(value??'').replace(/[\p{Cc}\p{Cf}<>\[\]@]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max);
const lookupKey=s=>s.toLocaleLowerCase().replace(/[\s·《》「」]/gu,'');
const cleanTopic=s=>typeof s==='string' && s===s.trim() && s.length>=2 && s.length<=72 &&
  !/[\p{Cc}\p{Cf}<>@:/\\#?=&]|\d{7,}|(?:token|password|密钥|密码|手机号|我的账号)/iu.test(s);
const compactSource=({id,qq,seq,messageId,at,direction,journalRef})=>({id,qq,seq,messageId,at,direction,journalRef});

// Only discovery normalizes search hits. Scheduled reads still use the exact HTTPS page the user selects.
function searchablePages(rows,topic,condition){
  const scored=[],seen=new Set();
  for(const row of rows){
    let address;
    try{address=new URL(row.url);}catch{continue;}
    if(!['http:','https:'].includes(address.protocol)||address.username||address.password||address.port)continue;
    if(/^(?:stage|staging|dev|test|preview)\./iu.test(address.hostname))continue;
    address.protocol='https:';
    for(const key of [...address.searchParams.keys()])if(/^utm_[a-z]+$|^(?:fbclid|gclid)$/iu.test(key))address.searchParams.delete(key);
    const url=canonicalFeedUrl(address.href);
    if(/\.(?:pdf|jpe?g|png|zip|mp4|exe|docx?)$/iu.test(address.pathname))continue;
    const brand=lookupKey(topic).replace(/[^a-z0-9]/gu,'');
    const addressMatches=brand.length>=4 && address.hostname.replace(/[-.]/gu,'').includes(brand);
    if(condition?.kind==='updates' && addressMatches && canonicalFeedUrl(address.origin+'/')){
      scored.push({url:address.origin+'/',title:row.title,snippet:row.snippet,score:3});
    }
    if(!url || address.searchParams.has('s') || address.searchParams.has('search'))continue;
    let score=addressMatches?1:0;
    if(address.pathname==='/')score++;
    if(/\/\d{4}\/\d{1,2}\/|\/newsrelease\/|^stage\./iu.test(address.hostname+address.pathname))score-=2;
    scored.push({...row,url,score});
  }
  return scored.sort((a,b)=>b.score-a.score).filter(r=>!seen.has(r.url)&&seen.add(r.url));
}
function menu(proposal) {
  const lines=proposal.options.map(({title,url,hint},i)=>(i+1)+'．'+(hint?'按「'+hint+'」查到 · ':'')+title+'\n'+url);
  const policy=proposal.policy,mode={query:'只在你问时回答',changes:'有变化就在这里告诉你',digest:'按约定时间在这里汇总'}[policy.mode];
  return {status:'choose_source',options:proposal.options,receipt:'你想关注「'+proposal.topic+'」的哪一页？\n'+lines.join('\n')+
    '\n要看的是'+(pageConditionLabel(proposal.policy.condition)||'订阅里的新条目')+'，'+mode+'。请核对名称、主办方和网址，回复「选 1」这样的编号，也可以说「都不是」。'};
}

export async function discoverWatch(rt,key,authority,topic,policy,exec,isCurrent,locations=[]) {
  const {request,words,actor,pending}=authority, store=rt.feedWatches;
  if(!cleanTopic(topic)||!words.includes(topic)||/https?:\/\//iu.test(words))return {status:'topic_needed'};
  if(!Array.isArray(locations)||locations.length>2||locations.some(s=>!cleanTopic(s)||s.length>24||!words.includes(s)))return {status:'topic_needed'};
  const current=store.sourceChoice(actor);
  if(current?.sourceId===request.messageId && current.selected===null && current.proposal.options.length)return menu(current.proposal);
  const proposal={topic,source:compactSource(request),policy,options:[]};
  if(current?.sourceId!==request.messageId && !store.putSourceChoice(actor,request,proposal))return {status:'choice_expired'};
  if(current?.sourceId===request.messageId && current.selected!=null)return {status:'choice_closed'};
  const opts={turnId:(exec.agent?.session?.id??key)+':'+pending.startedAt,signal:exec.signal,agent:exec.agent,provider:pending.activityProvider,isCurrent,watchPurpose:policy.condition?.kind??'feed',watchCandidates:rows=>searchablePages(rows,topic,policy.condition)};
  const queries=locations.length?[...new Set(locations)].map(city=>topic+' '+city):[topic];
  const suffix=' 官网 official '+(policy.condition?.kind==='registration'?'报名 registration':policy.condition?'':'RSS Atom');
  const results=await Promise.allSettled(queries.map(q=>rt.web.search(key,q+suffix,opts)));
  if(!isCurrent())return {status:'unavailable_for_turn'};
  const lists=results.flatMap((r,i)=>r.status==='fulfilled'?[{hint:locations[i]??'',sources:r.value.sources}]:[]);
  if(!lists.length)return {status:'search_failed'};
  if(!locations.length && policy.condition && new Set(lists[0].sources.map(hit=>new URL(hit.url).hostname)).size<2){
    try{
      const alternative=await rt.web.search(key,topic+' 各地举办城市 主办方 官方网站 regional editions official sites',opts);
      lists.push({hint:'',sources:alternative.sources});
    }catch{/* The first search still has usable results. */}
  }
  // Give each named place a turn before looking at a second result from either query.
  const hits=Array.from({length:5},(_,i)=>lists.flatMap(list=>list.sources[i]?[{...list.sources[i],hint:list.hint}]:[])).flat();
  const urls=new Set(),options=[];
  for(const hit of hits){
    if(!isCurrent())return {status:'unavailable_for_turn'};
    if(locations.length>1 && options.some(o=>o.hint===hit.hint))continue;
    const url=canonicalFeedUrl(hit.url);
    if(!url || canonicalBiliSpace(url)||urls.has(url))continue;
    urls.add(url);
    // A publisher must expose a readable page (or a parseable feed). Search snippets alone never establish a source.
    try{
      if(!policy.condition){
        const feed=await rt.feedWorker.reader.read(url,{scope:key,turnId:opts.turnId,signal:opts.signal,isCurrent});
        if(!['rss','atom'].includes(feed.format))continue;
        options.push({url,hint:hit.hint,title:display(hit.title||new URL(url).hostname,100)});
      }else{
        const page=await rt.web.fetch(key,url,opts);
        const address=canonicalFeedUrl(page.url);
        if(!address || !['content','partial'].includes(page.reading?.status))continue;
        const title=display(page.title||hit.title,100);
        const terms=lookupKey(topic),contents=lookupKey(title+' '+String(page.text??'')+' '+decodeURI(address));
        const parts=topic.split(/\s+/u).filter(s=>s.length>=2);
        if(!title || !contents.includes(terms) && !(parts.length && parts.every(s=>contents.includes(lookupKey(s)))))continue;
        if(!options.some(o=>o.url===address || new URL(o.url).origin===new URL(address).origin && o.title===title))options.push({url:address,title,hint:hit.hint});
      }
    }catch{continue;}
    if(options.length===4)break;
  }
  if(!isCurrent())return {status:'unavailable_for_turn'};
  if(!options.length)return {status:'no_sources'};
  proposal.options=options;
  if(!store.putSourceChoice(actor,request,proposal,true)){
    const existing=store.sourceChoice(actor);
    return existing?.sourceId===request.messageId && existing.selected===null && existing.proposal.options.length?menu(existing.proposal):{status:'choice_expired'};
  }
  return menu(proposal);
}

export function chooseWatch(rt,key,authority,readSource){
  const {actor,request,words,src}=authority,store=rt.feedWatches;
  const row=store.sourceChoice(actor);
  if(!row || row.sourceSeq>=request.seq || row.sourceSeq<=(rt.store.contextBoundary?.(key)?.seq??0))return {status:'choice_expired'};
  if(Array.isArray(src.raw.message)&&src.raw.message.some(s=>['reply','forward','json','xml'].includes(s.type)))return {status:'choice_unclear'};
  const p=row.proposal;
  if(readDelegationSource(rt,key,actor,p.source,readSource).status)return {status:'choice_expired'};
  const response=words.trim().replace(/[。！!]$/u,'');
  if(/^(?:都不是|都不选|先不选|取消选择|算了)$/u.test(response)){
    return {status:store.dismissChoice(actor,row.sourceId)?'choice_dismissed':'choice_closed'};
  }
  const number=/^(?:(?:就?选(?:择)?|确认(?:选)?|要)\s*)?(?:第\s*)?([1-4一二三四两])\s*(?:个|项|号|条)?(?:吧)?$/u.exec(response);
  let index;
  if(number){index=Number(number[1])||({'一':1,'二':2,'两':2,'三':3,'四':4})[number[1]];index--;}
  else{
    const named=/^(?:就?选(?:择)?|确认选|就要)\s*(.{2,100}?)(?:的?那(?:一)?个|那一项)?$/u.exec(response);
    if(named){
      const term=lookupKey(named[1]),matches=p.options.map((o,i)=>lookupKey(o.title+' '+new URL(o.url).hostname+' '+(o.hint??'')).includes(term)?i:-1).filter(i=>i>=0);
      if(matches.length===1)index=matches[0];
    }
  }
  if(index===undefined || !p.options[index])return {status:'choice_unclear',receipt:'还没选定。'+menu(p).receipt};
  return store.create(actor,{...p.policy,url:p.options[index].url},row.sourceId,index);
}
