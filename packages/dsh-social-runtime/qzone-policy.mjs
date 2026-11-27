import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {safePath} from './store.mjs';

const qq = value => typeof value === 'string' && /^[1-9]\d{4,14}$/.test(value);
const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
const validIds = values => Array.isArray(values) && values.length <= 100 &&
  values.every(qq) && new Set(values).size === values.length;
export function validQzonePreferences(input) {
  return !!input && validIds(input.allowedFriends) && unit(input.replyProbability) &&
    typeof input.liveEnabled === 'boolean' && validIds(input.liveAllowedFriends) &&
    input.liveAllowedFriends.every(author => input.allowedFriends.includes(author));
}
export function readQzonePolicy(admin,viewer) {
  if (!qq(viewer)) throw Error('QZONE_INVALID_VIEWER');
  const file = safePath(admin,'qzone-reader-'+viewer+'.json');
  const defaults = {viewer,file,revision:'initial-'+viewer,allowedFriends:[],replyProbability:0,liveEnabled:false,liveAllowedFriends:[]};
  let source;
  try {
    if (fs.statSync(file).size > 32768) throw Error('QZONE_INVALID_POLICY');
    source = JSON.parse(fs.readFileSync(file,'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return defaults;
    throw Error('QZONE_INVALID_POLICY');
  }
  if (!source || typeof source !== 'object' || typeof source.revision !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(source.revision)) throw Error('QZONE_INVALID_POLICY');
  const policy = {revision:source.revision,allowedFriends:source.allowedFriends,replyProbability:source.replyProbability,
    liveEnabled:Object.hasOwn(source,'liveEnabled')?source.liveEnabled:false,
    liveAllowedFriends:Object.hasOwn(source,'liveAllowedFriends')?source.liveAllowedFriends:[]};
  if (!validQzonePreferences(policy) || policy.allowedFriends.includes(viewer)) throw Error('QZONE_INVALID_POLICY');
  return {viewer,file,...policy};
}

// One fixed uniform draw for this account and post. Refreshing the console,
// reconnecting, or restarting the runtime cannot reroll the same source.
export function qzonePostDraw(viewer,author,tid) {
  return createHash('sha256').update(JSON.stringify(['qzone-post-v1',viewer,author,tid])).digest().readUInt32BE(0) / 0x100000000;
}
export function qzoneOpportunity({replyProbability,interest=0,curiosity=0,draw}) {
  const cap = unit(replyProbability) ? replyProbability : 0;
  const affinity = unit(interest) ? interest : 0;
  const curiosityStrength = unit(curiosity) ? curiosity : 0;
  const probability = cap * (.5 + .35 * affinity + .15 * affinity * curiosityStrength);
  return {probability,selected:unit(draw) && draw < probability};
}
