import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {coverFields} from './music-artwork.mjs';

const run=promisify(execFile), transport=fileURLToPath(new URL('./song-source-fetch.py',import.meta.url));
const maxBytes=32*1024*1024, hour=3600000;
const mimeTypes={mp3:['audio/mpeg','audio/mp3'],ogg:['audio/ogg','application/ogg'],oga:['audio/ogg','application/ogg'],
  wav:['audio/wav','audio/x-wav','audio/vnd.wave'],flac:['audio/flac','audio/x-flac']};
const idPattern=/^[1-9]\d{0,12}$/;
const safeTitle=s=>s.normalize('NFC').replace(/[<>:"/\\|?*\p{C}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,92).replace(/[ .]+$/,'');
function license(meta){
  const val=k=>String(meta[k]?.value??'').trim();
  if(val('Restrictions')||val('AttributionRequired').toLowerCase()==='true')return null;
  const url=val('LicenseUrl').replace(/^http:/,'https:').replace(/\/deed\.[a-z_-]+\/?$/i,'').replace(/\/$/,'');
  if(/^CC0(?: 1\.0)?$/i.test(val('LicenseShortName'))&&(!url||url==='https://creativecommons.org/publicdomain/zero/1.0'))return 'CC0';
  if(/^Public domain$/i.test(val('LicenseShortName'))&&val('Copyrighted').toLowerCase()==='false'&&
    (!url||url==='https://creativecommons.org/publicdomain/mark/1.0'))return 'Public domain';
  return null;
}
export function commonsRecording(page){
  const info=page?.imageinfo?.[0];
  if(!info||info.mediatype!=='AUDIO'||!page.title?.startsWith('File:')||!idPattern.test(String(page.pageid)))return null;
  const title=page.title.slice(5), ext=path.extname(title).slice(1).toLowerCase();
  if(!mimeTypes[ext]?.includes(info.mime)||!Number.isSafeInteger(info.size)||info.size<44||info.size>maxBytes)return null;
  const permitted=license(info.extmetadata??{});
  let media;
  try{ media=new URL(info.url); }catch{return null;}
  if([...media.searchParams.keys()].some(key=>!['utm_source','utm_campaign','utm_content'].includes(key))||media.hash)return null;
  media.search='';
  if(!permitted||!/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/[a-f\d]\/[a-f\d]{2}\/[^/?#]+$/.test(media.href)||
    !/^[a-z\d]{1,40}$/i.test(info.sha1??''))return null;
  return {id:String(page.pageid),title:safeTitle(title.slice(0,-ext.length-1)),source:'Wikimedia Commons',license:permitted,
    url:media.href,size:info.size,sha1:info.sha1.toLowerCase(),ext:ext==='oga'?'ogg':ext};
}
async function fetchBytes(url,kind,{admin}){
  let python=process.platform==='win32'?'python.exe':'python3';
  if(admin){
    const config=path.join(admin,'voice','engine.json');
    if(fs.existsSync(config)){
      const local=JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,'')).python;
      if(typeof local==='string'&&path.isAbsolute(local)&&fs.existsSync(local)&&fs.statSync(local).isFile())python=local;
    }
  }
  try{
    const {stdout}=await run(python,[transport,kind,url],{encoding:'buffer',timeout:kind==='audio'?50000:12000,
      windowsHide:true,shell:false,maxBuffer:kind==='audio'?maxBytes:2*1024*1024});
    return stdout;
  }catch(error){
    const code=error.code===75?'limited':(error.code===74||error.killed?'timeout':'unavailable');
    throw Object.assign(Error('音乐来源暂时无法访问'),{code});
  }
}
async function pages(params,options){
  const q=new URLSearchParams({action:'query',format:'json',formatversion:'2',prop:'imageinfo',
    iiprop:'url|size|mime|mediatype|sha1|extmetadata',
    iiextmetadatafilter:'LicenseShortName|LicenseUrl|Restrictions|AttributionRequired|Copyrighted',...params});
  const body=await (options.fetchBytes??fetchBytes)('https://commons.wikimedia.org/w/api.php?'+q,'api',options);
  const json=JSON.parse(body.toString('utf8'));
  if(json.error)throw Object.assign(Error('开放音源检索失败'),{code:json.error.code==='ratelimited'?'limited':'unavailable'});
  if(!Array.isArray(json.query?.pages)){
    if(json.batchcomplete===true&&!json.query)return [];
    throw Error('开放音源响应无效');
  }
  return json.query.pages.map(commonsRecording).filter(Boolean);
}
function cachedSearch(fetchRows){
  const searches=new Map(),recentSearches=[];
  return async (title,options={})=>{
    if(typeof title!=='string'||!title.trim()||title.length>90||/[\p{C}<>:"/\\]/u.test(title))throw Error('只接受歌名和歌手');
    const key=title.normalize('NFC').trim(),now=Date.now();
    const cached=searches.get(key);
    if(cached?.until>now)return cached.rows.map(row=>({...row}));
    while(recentSearches.length&&recentSearches[0]<=now-hour)recentSearches.shift();
    if(recentSearches.length>=24)throw Object.assign(Error('本小时曲目搜索次数已满'),{code:'limited'});
    recentSearches.push(now);
    const rows=await fetchRows(key,options);
    if(searches.size>=64)searches.delete(searches.keys().next().value);
    searches.set(key,{rows,until:now+5*60000});
    return rows.map(row=>({...row}));
  };
}
export const searchOpenSongs=cachedSearch(async(key,options)=>{
  const list=await pages({generator:'search',gsrnamespace:'6',gsrlimit:'20',gsrsearch:'filetype:audio "'+key+'"'},options);
  return list.slice(0,5).map(({id,title,source,license})=>({id,title,source,license}));
});
// Store metadata and cover art identify a release but grant no audio import ID.
export const searchCatalogueSongs=cachedSearch(async(key,options)=>{
  const params=new URLSearchParams({term:key,country:'HK',media:'music',entity:'song',limit:'18'});
  const bytes=await (options.fetchBytes??fetchBytes)('https://itunes.apple.com/search?'+params,'catalogue',options);
  const json=JSON.parse(bytes.toString('utf8'));
  if(!Array.isArray(json.results))throw Error('音乐目录响应无效');
  const rows=[],seen=new Set();
  for(const track of json.results){
    if(track?.kind!=='song'||!Number.isSafeInteger(track.trackId)||track.trackId<=0||seen.has(track.trackId)||
      typeof track.trackName!=='string'||!track.trackName.trim()||typeof track.artistName!=='string'||!track.artistName.trim())continue;
    let link;
    try{link=new URL(track.trackViewUrl);}catch{continue;}
    if(link.origin!=='https://music.apple.com'||link.username||link.password||
      !/^\/hk\/(song|album)\//.test(link.pathname))continue;
    if(link.pathname.startsWith('/hk/album/')&&link.searchParams.get('i')!==String(track.trackId))continue;
    if(link.pathname.startsWith('/hk/song/')&&link.pathname.split('/').at(-1)!==String(track.trackId))continue;
    link.search=link.pathname.startsWith('/hk/album/')?'?i='+track.trackId:'';
    link.hash='';
    seen.add(track.trackId);
    rows.push({title:track.trackName.slice(0,120),artist:track.artistName.slice(0,100),
      album:typeof track.collectionName==='string'?track.collectionName.slice(0,120):'',page:link.href,
      ...(Number.isSafeInteger(track.trackTimeMillis)&&track.trackTimeMillis>0&&track.trackTimeMillis<=86400000?{duration:track.trackTimeMillis/1000}:{}),
      ...coverFields('apple',track.artworkUrl100)});
    if(rows.length>=8)break;
  }
  return rows;
});
function fileSignature(b,ext){
  if(ext==='mp3')return b.toString('ascii',0,3)==='ID3'||(b[0]===255&&(b[1]&224)===224);
  if(ext==='wav')return b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE';
  return b.toString('ascii',0,4)===(ext==='ogg'?'OggS':'fLaC');
}
const pending=new Set();
export async function importOpenSong(id,options){
  const {directory,checkDirectory}=options;
  if(typeof id!=='string'||!idPattern.test(id)||typeof directory!=='string'||!path.isAbsolute(directory)||typeof checkDirectory!=='function')throw Error('开放音源选择无效');
  const assertDestination=async()=>{
    if((await checkDirectory(directory))===false||path.relative(directory,fs.realpathSync.native(directory))!=='')throw Error('曲库路径已变更');
  };
  await assertDestination();
  if(pending.has(directory))throw Error('曲库正在缓存一首歌，请稍后');
  pending.add(directory);
  let temp;
  try{
    const [row]=await pages({pageids:id},options);
    if(row?.id!==id||!row.title)throw Error('此来源没有可缓存的开放录音');
    await assertDestination();
    const managed=fs.readdirSync(directory,{withFileTypes:true}).filter(d=>d.isFile()&&/ \[(?:wm-\d+|net-(?:qq|netease|bilibili)-[a-f0-9]{16})\]\.(mp3|ogg|wav|flac)$/.test(d.name));
    const existing=managed.find(d=>d.name.endsWith(' [wm-'+id+'].'+row.ext));
    const filename=existing?.name??row.title+' [wm-'+id+'].'+row.ext, dest=path.join(directory,filename), side=dest+'.source.json';
    if(fs.existsSync(dest)){
      const stat=fs.lstatSync(dest),meta=fs.lstatSync(side);
      if(!stat.isFile()||!meta.isFile()||stat.size!==row.size)throw Error('已有文件与来源不一致');
      const saved=JSON.parse(fs.readFileSync(side,'utf8'));
      if(saved.pageId!==id||saved.sourceSha1!==row.sha1||crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex')!==saved.sha256)
        throw Error('已有录音校验失败');
      return {filename,title:row.title};
    }
    if(managed.length>=16||managed.reduce((n,d)=>n+fs.lstatSync(path.join(directory,d.name)).size,0)+row.size>256*1024*1024)
      throw Error('开放录音缓存已到上限');
    const bytes=await (options.fetchBytes??fetchBytes)(row.url,'audio',options);
    const sha1=crypto.createHash('sha1').update(bytes).digest('hex');
    if(bytes.length!==row.size||!fileSignature(bytes,row.ext)||(sha1!==row.sha1&&BigInt('0x'+sha1).toString(36)!==row.sha1))
      throw Error('开放录音内容与来源不一致');
    await assertDestination();
    temp=path.join(directory,'.wm-'+crypto.randomUUID()+'.part');
    fs.writeFileSync(temp,bytes,{flag:'wx'});
    const source={pageId:id,title:row.title,page:'https://commons.wikimedia.org/?curid='+id,
      license:row.license,sourceSha1:row.sha1,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
    const metadata=JSON.stringify(source,null,2)+'\n';
    // The provenance must exist before discovery can see a playable file.
    try{fs.writeFileSync(side,metadata,{flag:'wx'});}
    catch(e){if(e.code!=='EEXIST'||!fs.lstatSync(side).isFile()||fs.readFileSync(side,'utf8')!==metadata)throw e;}
    try{fs.linkSync(temp,dest);}
    catch(e){
      if(!['ENOTSUP','EOPNOTSUPP','EPERM'].includes(e.code))throw e;
      // Removable disks may not have hardlinks. Exclusive copy still refuses
      // to replace a pre-existing recording.
      fs.copyFileSync(temp,dest,fs.constants.COPYFILE_EXCL);
    }
    return {filename,title:row.title};
  }finally{if(temp&&fs.existsSync(temp))fs.unlinkSync(temp);pending.delete(directory);}
}
