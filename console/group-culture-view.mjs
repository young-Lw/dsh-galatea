import {cultureExpressionMode} from '../packages/dsh-social-runtime/controls.mjs';
import {ContextRenewals} from '../packages/dsh-social-runtime/context-renewal.mjs';
import {continuityOn} from '../packages/dsh-social-runtime/continuity-controls.mjs';
import {knownScopes} from '../packages/dsh-social-runtime/expansion-settings.mjs';
import {groupCultureOverview, updateGroupCulture} from '../packages/dsh-social-runtime/group-culture.mjs';
import {MemoryCorrections} from '../packages/dsh-social-runtime/memory-corrections.mjs';

const GROUP = /^group:[1-9]\d{4,14}$/;
const ID = /^g[a-f0-9]{24}$/;
const REVISION = /^[a-f0-9]{24}$/;

export class GroupCultureError extends Error {
 constructor(status,message) {
  super(message);
  this.status=status;
 }
}

function validateScope(root,scope) {
 if(typeof scope!=='string'||!GROUP.test(scope)||!knownScopes(root).includes(scope)) {
  throw new GroupCultureError(400,'请选择已有群聊。');
 }
}

function readOptions(root,admin,{botQQ,now=Date.now()}={}) {
 const renewals=new ContextRenewals(root,admin);
 return {botQQ,now,corrections:new MemoryCorrections(root,{now:()=>now}),renewals};
}

export function groupCultureView(root,admin,{scope,controls,botQQ,now}={}) {
 validateScope(root,scope);
 const view={scope,enabled:continuityOn(controls,'topicMemoryEnabled'),available:true,rows:[]};
 try {
  const {renewals,...options}=readOptions(root,admin,{botQQ,now});
  const understanding=cultureExpressionMode(controls)!=='off';
  const rows=groupCultureOverview(root,scope,{...options,boundary:renewals.boundary(scope),understanding});
  view.rows=rows.map(({id,revision,term,kind,meaning,scene,status,examples,expires,edited,readings})=>({
   id,revision,term,kind,meaning,scene,status,expires,edited:Boolean(edited),
   examples:(examples??[]).map(({quote})=>({quote})),
   ...(understanding&&readings?.length?{readings:readings.map(({meaning,scene,stance,audience,tone,lastAt,status})=>
    ({meaning,scene,stance,audience,tone,lastAt,status}))}:{}),
  }));
 } catch {
  view.available=false;
 }
 return view;
}

export function changeGroupCulture(root,admin,input,{botQQ,now,controls}={}) {
 if(!input||typeof input!=='object'||Array.isArray(input)||
    typeof input.id!=='string'||!ID.test(input.id)||typeof input.revision!=='string'||!REVISION.test(input.revision)||
    !['correct','stop'].includes(input.action)) {
  throw new GroupCultureError(400,'群内用法更新的参数无效。');
 }
 const {scope,...change}=input;
 const correct=change.action==='correct';
 const keys=correct?['id','revision','action','meaning','scene']:['id','revision','action'];
 if(Object.keys(change).some(key=>!keys.includes(key))||
    correct&&(typeof change.meaning!=='string'||change.scene!==undefined&&typeof change.scene!=='string')) {
  throw new GroupCultureError(400,'群内用法更新的参数无效。');
 }
 validateScope(root,scope);
 let result;
 try {
  const {renewals,...options}=readOptions(root,admin,{botQQ,now});
  result=updateGroupCulture(root,scope,change,{...options,boundary:renewals.boundary(scope),understanding:cultureExpressionMode(controls)!=='off'});
 } catch {
  throw new GroupCultureError(503,'群内用法暂时无法更新，请刷新后再试。');
 }
 if(result.status==='saved'||result.status==='unchanged')return {status:result.status};
 if(result.status==='rejected_format')throw new GroupCultureError(400,'请填写简短释义和可选的使用场景。');
 if(result.status==='save_failed')throw new GroupCultureError(503,'群内用法更新未获确认，请刷新核对。');
 throw new GroupCultureError(409,'这条用法或来源已变化，请刷新后再试。');
}
