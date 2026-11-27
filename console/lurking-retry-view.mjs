import {knownScopes} from '../packages/dsh-social-runtime/expansion-settings.mjs';
import {queueLurkingRetry} from '../packages/dsh-social-runtime/lurking-guard.mjs';
export class LurkingRetryError extends Error{constructor(status,message){super(message);this.status=status;}}
export function requestLurkingRetry(root,admin,input,{now=Date.now()}={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['scope','revision'].includes(k))||
   !/^group:[1-9]\d{4,14}$/.test(input.scope??'')||!knownScopes(root).includes(input.scope)||
   typeof input.revision!=='string'||!/^[a-f0-9-]{36}$/.test(input.revision))throw new LurkingRetryError(400,'请选择已有群聊的受阻批次。');
 let result;try{result=queueLurkingRetry(root,admin,input,now);}catch{throw new LurkingRetryError(503,'重试申请未保存，请刷新后核对。');}
 if(result.status==='stale')throw new LurkingRetryError(409,'这批记录的状态已变化，请刷新后再试。');
 return result;
}
