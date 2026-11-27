import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {createRequire} from 'node:module';

const here=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const packageName='dsh-social-runtime';
const manifestName='CANDIDATE-MANIFEST.json';
const profileMarker='social-local-candidate.json';
const webBundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'];
const restorePoint='.galatea-restore-point.json';
const runtimePrefix='packages/'+packageName+'/';
const templateName='config/release/deployment.example.json';
const qq=/^[1-9]\d{4,14}$/;
const localProfile=/^[a-z0-9][a-z0-9-]{2,39}$/;
const require=createRequire(import.meta.url);
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const below=(parent,child)=>{
 const rel=path.relative(parent,child);
 return same(parent,child)||Boolean(rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel));
};

function explicitPath(value){
 if(typeof value!=='string'||!path.isAbsolute(value)||/[\r\n\0]/.test(value)||
    (process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(value)))throw Error('ABSOLUTE_DIRECTORY_REQUIRED');
 const absolute=path.resolve(value);
 if(absolute===path.parse(absolute).root)throw Error('DIRECTORY_MUST_NOT_BE_VOLUME_ROOT');
 let existing=absolute;
 while(!fs.existsSync(existing))existing=path.dirname(existing);
 if(!same(fs.realpathSync(existing),existing))throw Error('SYMLINKED_DIRECTORY');
 return absolute;
}

function emptyDirectory(dir){
 if(fs.existsSync(dir)&&(!fs.statSync(dir).isDirectory()||fs.readdirSync(dir).length))throw Error('DIRECTORY_NOT_EMPTY');
}

function checkedCandidateFile(root,row){
 const file=path.join(root,...row.path.split('/'));
 if(!same(fs.realpathSync(file),file)||!fs.statSync(file).isFile())throw Error('CANDIDATE_RUNTIME_LINK');
 const bytes=fs.readFileSync(file);
 if(bytes.length!==row.bytes||hash(bytes)!==row.sha256)throw Error('CANDIDATE_RUNTIME_HASH');
 return bytes;
}

function runtimeCandidate(root){
 const manifestPath=path.join(root,manifestName);
 if(!same(fs.realpathSync(manifestPath),manifestPath))throw Error('CANDIDATE_MANIFEST_LINK');
 const manifest=json(manifestPath);
 if(manifest.format!==1||manifest.kind!=='local-install-candidate'||manifest.private!==true||!Array.isArray(manifest.files))throw Error('INVALID_CANDIDATE_MANIFEST');
 const rows=manifest.files.filter(row=>typeof row?.path==='string'&&row.path.startsWith(runtimePrefix));
 const files=new Map();
 for(const row of rows){
  const name=row.path.slice(runtimePrefix.length);
  if(!/^[a-z][a-z0-9.-]*\.(?:mjs|py|yml|json)$/i.test(name)&&
     !['VIDEO_THIRD_PARTY.md','ONEBOT_THIRD_PARTY.md','locale/en.json'].includes(name))throw Error('UNEXPECTED_RUNTIME_ENTRY');
  if(files.has(name)||name==='deployment.json')throw Error('UNEXPECTED_RUNTIME_ENTRY');
  files.set(name,checkedCandidateFile(root,row));
 }
 const pkg=JSON.parse(files.get('package.json')??'{}');
 if(pkg.private!==true||pkg.name!==packageName||pkg.version!==manifest.packageVersion||
    pkg.main!=='index.mjs'||pkg.dsh?.bundle?.patch!=='./cordis.patch.yml'||!Array.isArray(pkg.files)||
    !files.has(pkg.main)||!files.has('cordis.patch.yml'))throw Error('INVALID_CANDIDATE_PACKAGE');
 if(!files.has('onebot-private.mjs'))throw Error('CANDIDATE_PRIVATE_STORAGE_HELPER_MISSING');
 const declared=pkg.files.map(name=>String(name).replace(/^\//,'')).filter(name=>name!=='package.json');
 if(declared.length!==files.size-1||new Set(declared).size!==declared.length||declared.some(name=>!files.has(name)))throw Error('CANDIDATE_PACKAGE_FILE_MISMATCH');
 const templates=manifest.files.filter(row=>row?.path===templateName);
 if(templates.length!==1)throw Error('CANDIDATE_TEMPLATE_MISSING');
 const template=JSON.parse(checkedCandidateFile(root,templates[0]));
 if(template.expansion?.enabled!==false||template.voice?.enabled!==false||template.asr?.enabled!==false||
    template.socialActions?.signature!==false||template.socialActions?.qzone!==false||Object.hasOwn(template,'video')||
    (template.onebot!==undefined&&(template.onebot.enabled===true||template.onebot.token||template.onebot.accessToken||template.onebot.url||template.onebot.wsUrl)))throw Error('UNSAFE_INITIAL_DEPLOYMENT');
 return {files,version:pkg.version,template};
}

export function initializedLocalProfile(dshHome,profile){
 const home=explicitPath(dshHome);
 if(!localProfile.test(profile??'')||['web','desktop','headless','tui'].includes(profile))throw Error('CUSTOM_PROFILE_NAME_REQUIRED');
 const directory=explicitPath(path.join(home,'profiles',profile));
 const markerFile=path.join(directory,profileMarker);
 if(!same(fs.realpathSync(markerFile),markerFile))throw Error('LOCAL_PROFILE_MARKER_LINK');
 const marker=json(markerFile);
 if(marker.format!==1||marker.kind!=='isolated-social-local-candidate'||marker.profile!==profile)throw Error('NOT_AN_INITIALIZED_LOCAL_PROFILE');
 return {home,directory,marker};
}

function regularFile(file){
 if(!same(fs.realpathSync(file),file)||!fs.statSync(file).isFile())throw Error('PROFILE_FILE_LINK');
 return fs.readFileSync(file);
}

function replaceFile(file,bytes){
 const pending=file+'.'+crypto.randomUUID()+'.tmp';
 const fd=fs.openSync(pending,'wx');
 try{
  try{fs.writeFileSync(fd,bytes);}finally{fs.closeSync(fd);}
  fs.renameSync(pending,file);
 }finally{if(fs.existsSync(pending))fs.unlinkSync(pending);}
}

function missingHostBundles(directory){
 const file=path.join(directory,'package.json'),profile=JSON.parse(regularFile(file));
 const bundles=profile.dsh?.profile?.bundles;
 if(profile.private!==true||!Array.isArray(bundles)||!bundles.includes(packageName))throw Error('UNRECOGNIZED_SOCIAL_PROFILE');
 if(webBundles.every(bundle=>bundles.includes(bundle)))return null;
 // Add the standard Web host before the plugin. Keep custom bundles and
 // other user-managed fields, including npm metadata, in their original order.
 profile.dsh.profile.bundles=[...webBundles,...bundles.filter(bundle=>!webBundles.includes(bundle))];
 return {file,bytes:JSON.stringify(profile,null,2)+'\n'};
}

function rollbackModule(directory,installed,rollback,deployment){
 const receiptFile=path.join(installed,restorePoint);
 if(!fs.existsSync(receiptFile))throw Error('NO_MATCHING_RESTORE_POINT');
 const receipt=JSON.parse(regularFile(receiptFile)),backup=explicitPath(rollback);
 if(!same(path.dirname(backup),directory)||!/^\.social-rollback-[0-9a-f-]{36}$/.test(receipt.directory??'')||
    path.basename(backup)!==receipt.directory)throw Error('NO_MATCHING_RESTORE_POINT');
 const pkg=JSON.parse(regularFile(path.join(backup,'package.json')));
 if(pkg.name!==packageName||pkg.private!==true||pkg.version!==receipt.version)throw Error('ROLLBACK_PACKAGE_MISMATCH');
 regularFile(path.join(backup,'deployment.json'));
 const displaced=path.join(directory,'.social-replaced-'+crypto.randomUUID());
 fs.renameSync(installed,displaced);
 try{fs.renameSync(backup,installed);}catch(error){fs.renameSync(displaced,installed);throw error;}
 try{
  // Configuration may have changed since the upgrade. Only roll back code.
  replaceFile(path.join(installed,'deployment.json'),deployment);
 }catch(error){
  fs.renameSync(installed,backup);
  fs.renameSync(displaced,installed);
  throw error;
 }
 return {version:pkg.version,displaced};
}

export function initializeLocalCandidate({candidateRoot=here,dshHome,profile,dataRoot,adminRoot,ownerQQ,botQQ,upgrade=false,rollback}={}){
 const candidate=explicitPath(candidateRoot),home=explicitPath(dshHome),root=explicitPath(dataRoot),admin=explicitPath(adminRoot);
 if(!localProfile.test(profile??'')||['web','desktop','headless','tui'].includes(profile))throw Error('CUSTOM_PROFILE_NAME_REQUIRED');
 if(!qq.test(ownerQQ??'')||!qq.test(botQQ??'')||ownerQQ===botQQ)throw Error('DISTINCT_EXPLICIT_QQ_IDS_REQUIRED');
 const roots=[candidate,home,root,admin];
 if(roots.some((dir,i)=>roots.some((other,j)=>i!==j&&below(dir,other))))throw Error('INSTALLATION_ROOTS_MUST_BE_SEPARATE');
 if(upgrade&&rollback!==undefined)throw Error('CHOOSE_UPGRADE_OR_ROLLBACK');
 const directory=path.join(home,'profiles',profile);
 const modifying=upgrade||rollback!==undefined;
 let lock;
 if(modifying){
  initializedLocalProfile(home,profile);
  lock=path.join(directory,'.galatea-install.lock');
  try{fs.writeFileSync(lock,JSON.stringify({pid:process.pid,operation:upgrade?'upgrade':'rollback'}),{flag:'wx'});}
  catch(error){if(error.code==='EEXIST')throw Error('PROFILE_INSTALL_LOCKED');throw error;}
 }
 try{
  return applyInstallation({candidate,home,directory,root,admin,profile,ownerQQ,botQQ,upgrade,rollback});
 }finally{if(lock)fs.unlinkSync(lock);}
}

function applyInstallation({candidate,home,directory,root,admin,profile,ownerQQ,botQQ,upgrade,rollback}){
 const installed=path.join(directory,'node_modules',packageName);
 const role=path.join(root,'persona','ROLE_CARD.md');
 const identity={root,adminRoot:admin,ownerQQ,botQQ};
 let deployment,previous,migration,backup=null;
 if(upgrade||rollback!==undefined){
  const {marker}=initializedLocalProfile(home,profile);
  if(Object.entries(identity).some(([key,value])=>marker[key]!==value))throw Error('UPGRADE_IDENTITY_MISMATCH');
  if(!same(fs.realpathSync(installed),installed))throw Error('UPGRADE_MODULE_LINK');
  previous=JSON.parse(regularFile(path.join(installed,'package.json')));
  if(previous.name!==packageName||previous.private!==true)throw Error('UPGRADE_PACKAGE_MISMATCH');
  const deploymentFile=path.join(installed,'deployment.json');
  if(!same(fs.realpathSync(deploymentFile),deploymentFile))throw Error('UPGRADE_DEPLOYMENT_LINK');
  deployment=fs.readFileSync(deploymentFile);
  const existing=JSON.parse(deployment);
  if(Object.entries(identity).some(([key,value])=>existing[key]!==value))throw Error('UPGRADE_DEPLOYMENT_MISMATCH');
  if(rollback!==undefined){
   const result=rollbackModule(directory,installed,rollback,deployment);
   return {...result,profile,installed,deployment:deploymentFile,private:true};
  }
  migration=missingHostBundles(directory);
 }else{
  for(const dir of [home,root,admin])emptyDirectory(dir);
 }
 const {files,version,template}=runtimeCandidate(candidate);
 if(!upgrade)deployment=Buffer.from(JSON.stringify({...template,...identity},null,2)+'\n');
 const createdDirectories=[],createdFiles=[];
 function mkdir(dir){
  if(fs.existsSync(dir))return;
  mkdir(path.dirname(dir));
  fs.mkdirSync(dir);
  createdDirectories.push(dir);
 }
 function write(file,bytes){
  const handle=fs.openSync(file,'wx');
  createdFiles.push(file);
  try{fs.writeFileSync(handle,bytes);}finally{fs.closeSync(handle);}
 }
 const writeJson=(file,value)=>write(file,JSON.stringify(value,null,2)+'\n');
 try{
  const moduleParent=path.dirname(installed);
  mkdir(moduleParent);
  const stage=fs.mkdtempSync(path.join(moduleParent,'.social-stage-'));
  createdDirectories.push(stage);
  const stagedFiles=new Map([...files,['deployment.json',deployment]]);
  for(const [name,bytes]of stagedFiles){
   const destination=path.join(stage,name);
   mkdir(path.dirname(destination));
   write(destination,bytes);
  }
  for(const [name,bytes]of stagedFiles)if(!fs.readFileSync(path.join(stage,name)).equals(bytes))throw Error('INSTALL_STAGE_READBACK');
  if(upgrade){
   backup=path.join(directory,'.social-rollback-'+crypto.randomUUID());
   writeJson(path.join(stage,restorePoint),{directory:path.basename(backup),version:previous.version});
   fs.renameSync(installed,backup);
   try{fs.renameSync(stage,installed);}catch(error){fs.renameSync(backup,installed);throw error;}
   // Last step, committed atomically. On write failure the previous module
   // and the original profile must still be usable.
   if(migration)try{replaceFile(migration.file,migration.bytes);}catch(error){
    fs.renameSync(installed,stage);
    fs.renameSync(backup,installed);
    throw error;
   }
  }else{
   mkdir(path.dirname(role));
   write(role,'# 角色说明\n\n用自己的口吻回答当前对话。语气自然，尊重对方和会话范围。\n');
   mkdir(admin);
   // Only validated candidate code is loaded. Node 22 can synchronously load
   // this ESM helper (no top-level await), preserving the installer's API.
   const privacy=require(path.join(stage,'onebot-private.mjs'));
   const connectionFile=privacy.connectionPath(admin),privateDirectory=path.dirname(connectionFile);
   const existed=fs.existsSync(privateDirectory);
   try{privacy.ensureOneBotPrivateDirectory(admin);}finally{
    if(!existed&&fs.existsSync(privateDirectory))createdDirectories.push(privateDirectory);
   }
   writeJson(connectionFile,{version:1,enabled:false,url:'ws://127.0.0.1:3001',accessToken:'',revision:crypto.randomUUID()});
   writeJson(path.join(admin,'console-settings.json'),{
    proactiveEnabled:false,timedProactiveEnabled:false,signatureEnabled:false,qzoneEnabled:false,
    voiceEnabled:false,asrEnabled:false,collectMemes:false,memeReviewEnabled:false,
    expandedLifeEnabled:false,lurkingEnabled:false,videoEnabled:false,videoAutonomous:false,
    relayEnabled:false,autoRecover:false
   });
   writeJson(path.join(directory,'package.json'),{name:'social-local-profile',private:true,
    dsh:{profile:{bundles:[...webBundles,packageName]}}});
   write(path.join(directory,'cordis.patch.yml'),'[]\n');
   writeJson(path.join(directory,profileMarker),{format:1,kind:'isolated-social-local-candidate',profile,...identity});
   fs.renameSync(stage,installed);
  }
 }catch(error){
  const cleanupErrors=[];
  for(const file of createdFiles.reverse())try{fs.unlinkSync(file);}catch(failure){if(failure.code!=='ENOENT')cleanupErrors.push(failure);}
  for(const dir of createdDirectories.reverse())try{fs.rmdirSync(dir);}catch(failure){if(failure.code!=='ENOENT')cleanupErrors.push(failure);}
  if(cleanupErrors.length)throw new AggregateError([error,...cleanupErrors],'INSTALL_ROLLBACK_INCOMPLETE');
  throw error;
 }
 return {version,profile,installed,deployment:path.join(installed,'deployment.json'),backup,private:true};
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 try{
  const {values}=parseArgs({options:{
   'dsh-home':{type:'string'},profile:{type:'string'},'data-root':{type:'string'},'admin-root':{type:'string'},
   'owner-qq':{type:'string'},'bot-qq':{type:'string'},upgrade:{type:'boolean'},rollback:{type:'string'}
  }});
  const result=initializeLocalCandidate({dshHome:values['dsh-home'],profile:values.profile,dataRoot:values['data-root'],
   adminRoot:values['admin-root'],ownerQQ:values['owner-qq'],botQQ:values['bot-qq'],upgrade:values.upgrade,rollback:values.rollback});
  console.log(JSON.stringify(result));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
