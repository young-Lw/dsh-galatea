import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {installedConsoleHost} from './managed-local.mjs';

export const base=path.dirname(fileURLToPath(import.meta.url));

function absoluteLocal(value){
 if(typeof value!=='string'||!path.isAbsolute(value)||/^[\\/]{2}|[\u0000-\u001f]/.test(value)||
    process.platform==='win32'&&!/^[a-z]:[\\/][^:]*$/i.test(value))throw Error('请提供本机绝对路径');
 return path.resolve(value);
}

function canonical(value,directory){
 const full=absoluteLocal(value),stat=fs.lstatSync(full);
 const actual=fs.realpathSync.native(full),comparable=value=>process.platform==='win32'?value.toLowerCase():value;
 if(stat.isSymbolicLink()||comparable(actual)!==comparable(full)||!(directory?stat.isDirectory():stat.isFile()))
  throw Error('配置和数据目录须是本机实际路径');
 return actual;
}

export function loadPortableConsolePaths(file){
 const deployment=canonical(file,false);
 if(fs.statSync(deployment).size>256*1024)throw Error('部署文件超出大小限制');
 const input=JSON.parse(fs.readFileSync(deployment,'utf8').replace(/^\uFEFF/,''));
 const root=canonical(input?.root,true),admin=canonical(input?.adminRoot,true);
 const overlap=(a,b)=>{const relative=path.relative(a,b);return !relative||!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
 if(overlap(root,admin)||overlap(admin,root))throw Error('会话数据与管理目录须分开');
 const host=installedConsoleHost({deployment,root,admin,input,canonical});
 return Object.freeze({root,admin,deployment,managed:false,...host});
}

const explicit=process.env.SOCIAL_CONSOLE_DEPLOYMENT;
const privateModule=path.join(base,'private-host.mjs');
export const privateHost=explicit===undefined&&fs.existsSync(privateModule)
 ?await import(pathToFileURL(privateModule).href):null;
export const paths=explicit===undefined?privateHost?.paths??Object.freeze({managed:false}):loadPortableConsolePaths(explicit);
