import fs from 'node:fs';
import path from 'node:path';
import { safePath } from './store.mjs';

const scopePattern = /^(private|group):([1-9]\d{4,14})$/;
const currentName = 'conversations';
const legacyName = 'napcat';
const mediaPattern = /^(?:napcat|conversations)\/((?:group|private)-[1-9]\d{4,14})\/((?:memes|napcat-inbox\/imgs\/[0-9]{8})\/m[a-f0-9]{20}\.(?:png|jpg|gif|webp))$/;

function existingDirectory(directory) {
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('CONVERSATION_DIRECTORY_INVALID');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function conversationRoot(root) {
  const checkedRoot = safePath(root);
  const current = path.join(checkedRoot, currentName);
  const legacy = path.join(checkedRoot, legacyName);
  const hasCurrent = existingDirectory(current);
  const hasLegacy = existingDirectory(legacy);
  if (hasCurrent && hasLegacy) throw new Error('CONVERSATION_DIRECTORY_CONFLICT');
  return hasLegacy ? legacy : current;
}

export function conversationPath(root, key, ...parts) {
  const scope = scopePattern.exec(key);
  if (!scope) throw new Error('无效会话身份');
  return safePath(conversationRoot(root), `${scope[1]}-${scope[2]}`, ...parts);
}

// Saved image references may use the old directory name. Resolve only within
// the recorded conversation and its image directories on the selected root.
export function conversationMediaPath(root, key, relative) {
  if (typeof relative !== 'string') throw new Error('MEME_SOURCE_PATH');
  const match = mediaPattern.exec(relative.replaceAll('\\', '/'));
  if (!match || match[1] !== key.replace(':', '-')) throw new Error('MEME_SOURCE_PATH');
  return conversationPath(root, key, ...match[2].split('/'));
}
