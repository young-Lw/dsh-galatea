// An offline smoke test for the unpacked preview. All user data in this test is synthetic.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {initializeLocalCandidate} from './init-local-candidate.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const receipt = JSON.parse(fs.readFileSync(path.join(source, 'CANDIDATE-MANIFEST.json'), 'utf8'));
for (const row of receipt.files) {
  const file = path.resolve(source, row.path);
  if (!file.startsWith(source + path.sep) || fs.realpathSync(file) !== file) throw Error('Unexpected file in manifest');
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, row.bytes, row.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256, row.path);
}

const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'galatea-preview-check-'));
try {
  const options = {
    candidateRoot: source, dshHome: path.join(lab, 'host'), dataRoot: path.join(lab, 'data'),
    adminRoot: path.join(lab, 'admin'), profile: 'galatea-check', ownerQQ: '10001', botQQ: '10002',
  };
  const installed = initializeLocalCandidate(options);
  const profile = JSON.parse(fs.readFileSync(path.join(options.dshHome, 'profiles', options.profile, 'package.json')));
  assert.deepEqual(profile.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-social-runtime']);
  const connection = JSON.parse(fs.readFileSync(path.join(options.adminRoot, 'onebot-private', 'onebot-connection.json')));
  assert.equal(connection.enabled, false);
  const role = path.join(options.dataRoot, 'persona', 'ROLE_CARD.md');
  fs.writeFileSync(role, 'A synthetic role before upgrade');
  const upgrade = initializeLocalCandidate({...options, upgrade: true});
  assert.equal(fs.readFileSync(role, 'utf8'), 'A synthetic role before upgrade');
  fs.writeFileSync(role, 'A synthetic change after upgrade');
  const reverted = initializeLocalCandidate({...options, rollback: upgrade.backup});
  assert.equal(reverted.version, installed.version);
  assert.equal(fs.readFileSync(role, 'utf8'), 'A synthetic change after upgrade');
  assert.throws(() => initializeLocalCandidate({...options, rollback: upgrade.backup}), /NO_MATCHING_RESTORE_POINT/);
  console.log(JSON.stringify({version: installed.version, verifiedFiles: receipt.files.length, offlineInstallUpgradeRollback: true}));
} finally {
  fs.rmSync(lab, {recursive:true, force:true});
}
