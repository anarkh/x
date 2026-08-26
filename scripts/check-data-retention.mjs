import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const readProjectFile = (relativePath) => readFileSync(join(rootDir, relativePath), 'utf8');

const retentionSource = readProjectFile('cloudfunctions/dataRetentionV2/index.js');
const retentionConfig = JSON.parse(readProjectFile('cloudfunctions/dataRetentionV2/config.json'));
const retentionPackage = JSON.parse(readProjectFile('cloudfunctions/dataRetentionV2/package.json'));
const privacyWxml = readProjectFile('pages/privacy/privacy.wxml');
const deployManual = readProjectFile('CLOUDBASE_DEPLOY.md');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing function ${name}`);
  const paramsEnd = source.indexOf(')', start);
  const braceStart = source.indexOf('{', paramsEnd + 1);
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`unterminated function ${name}`);
}

// The V2 policy promise only holds if the timer is packaged with the function.
const timer = retentionConfig.triggers.find((trigger) => trigger.type === 'timer');
assert.ok(timer, 'dataRetentionV2 must declare a timer trigger.');
assert.equal(timer.name, 'dailyRetentionSweepV2');
assert.match(timer.config, /^(\S+\s+){6}\S+$/, 'CloudBase timers use a 7-field cron.');
assert.equal(retentionPackage.dependencies['wx-server-sdk'], '4.0.2');

assert.match(retentionSource, /const CONTENT_RETENTION_MS = 180 \* DAY_MS;/);
assert.match(retentionSource, /const LOG_RETENTION_MS = 90 \* DAY_MS;/);
assert.match(retentionSource, /const SUPERSEDED_AVATAR_GRACE_MS = DAY_MS;/);
assert.match(retentionSource, /closedAt: _\.lt\(cutoff\)/);
assert.match(retentionSource, /status: _\.in\(EXPIRABLE_POST_STATUSES\)/);
assert.match(retentionSource, /retired: _\.neq\(true\)/);

// A parent cannot be archived before children and storage are safely handled.
const archive = functionSource(retentionSource, 'archiveOnePost');
const childrenAt = archive.indexOf('archivePostChildren');
const filesAt = archive.indexOf('deleteFilesStrict');
const parentAt = archive.lastIndexOf('retired: true');
assert.ok(childrenAt >= 0 && filesAt > childrenAt && parentAt > filesAt);
assert.match(retentionSource, /retirementPending: true/);
assert.match(retentionSource, /throw codedError\('RETENTION_SWEEP_FAILED'/);

// Physical deletion is intentionally limited to storage objects and bounded
// operational metadata; user-content records are archived with retired:true.
assert.match(functionSource(retentionSource, 'retireWhereStrict'), /retired: true, retiredAt: now/);
const deleteWhere = functionSource(retentionSource, 'deleteWhereStrict');
assert.match(deleteWhere, /\.remove\(\)/);
assert.match(retentionSource, /COLLECTIONS\.rateLimits/);
assert.match(retentionSource, /status: _\.in\(\['deleted', 'expired'\]\)/);
assert.doesNotMatch(
  retentionSource,
  /deleteWhereStrict\(\s*COLLECTIONS\.(posts|comments|reactions|feedback|viral)/,
  'user-content collections must be archived rather than physically removed'
);

// Avatar replacement must preserve every live public reference and retry failures.
const avatarReferences = functionSource(retentionSource, 'findSupersededAvatarReferences');
assert.match(avatarReferences, /COLLECTIONS\.accounts/);
assert.match(avatarReferences, /publisherAvatarUrl: fileId/);
assert.match(avatarReferences, /authorAvatarUrl: fileId/);
const avatarSweep = functionSource(retentionSource, 'sweepSupersededAvatars');
assert.ok(avatarSweep.indexOf('findSupersededAvatarReferences') < avatarSweep.indexOf('deleteFilesStrict'));
assert.match(avatarSweep, /cleanupState: 'reference_retained'/);
assert.match(avatarSweep, /cleanupState: 'retry_required'/);

// Logs must contain only aggregate summaries, never content or raw identity fields.
assert.doesNotMatch(
  retentionSource,
  /console\.log\([^)]*(openid|contact|body|nickname)/i
);

// User-facing policy distinguishes archival from storage/temporary-object deletion.
assert.match(privacyWxml, /归档/);
assert.match(privacyWxml, /180\s*天/);
assert.match(privacyWxml, /90\s*天/);
assert.match(privacyWxml, /任务图片同时从云存储删除/);
assert.match(privacyWxml, /旧头像[\s\S]*?最后一个公开引用解除后[\s\S]*?删除/);

assert.match(deployManual, /dataRetentionV2/);
assert.match(deployManual, /dailyRetentionSweepV2/);
assert.match(deployManual, /03:17/);
assert.match(deployManual, /归档/);
assert.match(deployManual, /终态上传会话/);

console.log('Data retention V2 checks passed.');
