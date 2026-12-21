import fs from'node:fs';import{safePath}from'../packages/dsh-social-runtime/store.mjs';import{bondView}from'../packages/dsh-social-runtime/bond.mjs';import{MODEL_BOND_POLICY,visibleProfileClaims}from'../packages/dsh-social-runtime/global-memory.mjs';
import{Continuity}from'../packages/dsh-social-runtime/continuity.mjs';
import{continuityOn}from'../packages/dsh-social-runtime/continuity-controls.mjs';
import{MemoryCorrections}from'../packages/dsh-social-runtime/memory-corrections.mjs';
import {relationshipHistory} from '../packages/dsh-social-runtime/familiarity.mjs';
import {conversationRoot} from '../packages/dsh-social-runtime/conversation-paths.mjs';
function familiarityRows(root,identity,qq,{controls,boundary,adminRoot}){
 try{
  const continuity=new Continuity(root,{controls});
  const dir=conversationRoot(root);
  const groups=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^group-[1-9]\d{4,14}$/.test(f)&&fs.existsSync(safePath(dir,f,'members',qq))).map(f=>f.replace('-',':')):[];
  return ['private:'+qq,...groups].map(key=>({
    scope:key,...relationshipHistory({...identity,root,adminRoot,continuity,boundary:boundary?.(key)},key,qq)
  })).filter(row=>row.stage!=='记录不足');
 }catch{return [];}
}
const MAX_RELATIONSHIP_SCOPES=6;
const cleanName=value=>value.replace(/[\p{Cc}\p{Bidi_Control}]/gu,'').trim().slice(0,60);
const searchable=value=>value.normalize('NFKC').toLowerCase();
function personAliases(profile){
 return (Array.isArray(profile.aliases)?profile.aliases:[]).slice(0,6)
  .filter(value=>typeof value==='string').map(cleanName).filter(Boolean);
}
export function people(root,identity,query=''){
 if(typeof query!=='string'||query.length>60)throw new Error('请输入 60 字以内的昵称或 QQ 号');
 const needle=searchable(cleanName(query)),dir=safePath(root,'global','people'),rows=[];
 if(fs.existsSync(dir))for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(!e.isDirectory()||!/^\d{5,15}$/.test(e.name)||e.name===identity.botQQ)continue;const file=safePath(dir,e.name,'profile.json');try{const p=JSON.parse(fs.readFileSync(file,'utf8'));if(p.qq!==e.name)continue;const aliases=personAliases(p),matchedAlias=aliases.find(name=>searchable(name).includes(needle));
 if(needle&&!e.name.includes(needle)&&!matchedAlias)continue;
 const r=p.relationship??{},decision=r.lastDecision;rows.push({qq:e.name,nickname:aliases[0]??'',matchedAlias:matchedAlias!==aliases[0]?matchedAlias:undefined,owner:e.name===identity.ownerQQ,...bondView(r.total),updatedAt:r.updatedAt??0,lastChangedAt:r.lastChangedAt??0,lastPositiveAt:r.lastPositiveAt??0,stats:r.stats?{evaluated:r.stats.evaluated,positive:r.stats.positive,negative:r.stats.negative,unchanged:r.stats.unchanged}:null,legacySeen:!r.stats&&Object.keys(r.cursors??{}).length>0,lastDecision:decision?{at:decision.at,delta:decision.delta,reason:String(decision.reason).slice(0,120),mood:decision.mood}:null});}catch{}}
 if(/^[1-9]\d{4,14}$/.test(identity.ownerQQ??'')&&identity.ownerQQ.includes(needle)&&!rows.some(r=>r.qq===identity.ownerQQ))rows.push({qq:identity.ownerQQ,owner:true,...bondView(0),updatedAt:0,lastChangedAt:0,stats:null,lastDecision:null});
 return rows.sort((a,b)=>Number(b.owner)-Number(a.owner)||Number(a.qq)-Number(b.qq));
}
function relationshipDetail(root,qq,{controls,boundary}){
 const enabled=continuityOn(controls,'habitLearningEnabled');
 try{
  const state=new Continuity(root,{controls});
  const candidates=Object.entries(state.data.scopes).flatMap(([scope,stored])=>{
   const mine=scope===`private:${qq}`;
   if(!mine&&!/^group:[1-9]\d{4,14}$/.test(scope))return[];
   const impressions=enabled&&Array.isArray(stored?.relationshipImpressions)
    ?stored.relationshipImpressions.slice(0,24).filter(row=>row?.qq===qq):[];
   const experiences=state.episodesEnabled()&&Array.isArray(stored?.sharedExperiences)
    ?stored.sharedExperiences.slice(0,8).filter(row=>Array.isArray(row?.sources)&&row.sources.slice(0,6).some(source=>source?.qq===qq)):[];
   const relevant=[...impressions,...experiences];
   return relevant.length?[{scope,mine,at:Math.max(...relevant.map(row=>Number.isFinite(row.at)?row.at:0))}]:[];
  }).sort((a,b)=>Number(b.mine)-Number(a.mine)||b.at-a.at||a.scope.localeCompare(b.scope)).slice(0,MAX_RELATIONSHIP_SCOPES);
  const scopes=candidates.flatMap(({scope})=>{
   const options={qq,boundary:boundary?.(scope)};
   const projectExperience=({title,at})=>({title,at});
   const rows=enabled?state.relationshipOverview(scope,options).filter(row=>row.status==='active'):[];
   const linked=new Set(rows.map(row=>row.experience?.id));
   const impressions=rows.map(({basis,text,scene,at,expires,sourceCount,experience})=>({
    basis,text,scene,at,expires,sourceCount,...(experience?{experience:projectExperience(experience)}:{})
   }));
   const experiences=state.sharedExperienceOverview(scope,options).filter(row=>row.state==='available'&&!linked.has(row.id))
    .sort((a,b)=>b.at-a.at).slice(0,2).map(projectExperience);
   return impressions.length||experiences.length?[{scope,impressions,experiences}]:[];
  });
  return{enabled,available:true,scopes};
 }catch{return{enabled,available:false,scopes:[]};}
}
export function personDetail(root,identity,qq,options={}){
 if(!/^[1-9]\d{4,14}$/.test(qq))throw new Error('QQ号无效');const row=people(root,identity,qq).find(r=>r.qq===qq);if(!row)throw new Error('没有这个QQ的关系记录');
 const file=safePath(root,'global','relationship-revisions.jsonl');let changes=[];
 if(fs.existsSync(file)){const stat=fs.statSync(file),size=Math.min(stat.size,262144),buffer=Buffer.alloc(size),fd=fs.openSync(file,'r');try{fs.readSync(fd,buffer,0,size,stat.size-size);}finally{fs.closeSync(fd);}changes=buffer.toString('utf8').split('\n').flatMap(line=>{try{const r=JSON.parse(line);return r.qq===qq?[{at:r.at,from:r.from,to:r.to,reason:String(r.reason).slice(0,120)}]:[];}catch{return[];}}).slice(-8).reverse();}
 const fileProfile=safePath(root,'global','people',qq,'profile.json');
 let carry=0,claims=[];
 try{
  const profile=JSON.parse(fs.readFileSync(fileProfile,'utf8'));
  if(profile.qq===qq){
   carry=profile.relationship?.modelCarry??0;
   if(Array.isArray(profile.claims))claims=visibleProfileClaims(profile,'@shared','',new MemoryCorrections(root));
  }
 }catch{}
 return{...row,changes,carry,claims,familiarity:familiarityRows(root,identity,qq,options),policy:{mode:'model',...MODEL_BOND_POLICY},relationship:relationshipDetail(root,qq,options)};
}
