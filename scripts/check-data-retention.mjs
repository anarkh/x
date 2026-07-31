import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.on('warning', (warning) => {
  if (warning.code !== 'MODULE_TYPELESS_PACKAGE_JSON') {
    console.warn(warning.stack || warning.message);
  }
});

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const readProjectFile = (relativePath) => readFileSync(join(rootDir, relativePath), 'utf8');

const retentionSource = readProjectFile('cloudfunctions/dataRetention/index.js');
const retentionConfig = JSON.parse(readProjectFile('cloudfunctions/dataRetention/config.json'));
const retentionPackage = JSON.parse(readProjectFile('cloudfunctions/dataRetention/package.json'));
const privacyWxml = readProjectFile('pages/privacy/privacy.wxml');
const deployManual = readProjectFile('CLOUDBASE_DEPLOY.md');

// ============================================================
// Timer trigger: the policy promise only holds if this runs on a schedule.
// ============================================================
assert.ok(
  Array.isArray(retentionConfig.triggers) && retentionConfig.triggers.length >= 1,
  'dataRetention must declare at least one trigger.'
);
const timer = retentionConfig.triggers.find((trigger) => trigger.type === 'timer');
assert.ok(timer, 'dataRetention must declare a timer trigger so deletion runs automatically.');
assert.match(
  timer.config,
  /^(\S+\s+){6}\S+$/,
  'CloudBase timer triggers use the 7-field (with seconds) cron format.'
);

assert.equal(
  retentionPackage.dependencies['wx-server-sdk'],
  '3.0.4',
  'dataRetention should pin the same wx-server-sdk version as the other cloud functions.'
);

// ============================================================
// Retention windows must be explicit constants, not magic numbers, and the
// content window must match the number the privacy policy commits to.
// ============================================================
assert.match(
  retentionSource,
  /const CONTENT_RETENTION_MS = 180 \* DAY_MS;/,
  'dataRetention should retain content (tasks/comments/reactions/feedback) for 180 days.'
);
assert.match(
  retentionSource,
  /const LOG_RETENTION_MS = 90 \* DAY_MS;/,
  'dataRetention should retain operational/share-attribution logs for 90 days.'
);

// ============================================================
// Correctness: active unexpired tasks are retained; child records cascade with
// their parent post rather than being deleted by their own age.
// ============================================================
assert.match(
  retentionSource,
  /expiresAt: _\.lt\(cutoff\)/,
  'Posts should be swept by their expiry time, so active unexpired tasks are kept.'
);
assert.match(
  retentionSource,
  /status: _\.in\(CLOSED_STATUSES\)/,
  'Closed (hidden/resolved) posts should also be eligible for deletion after the window.'
);
assert.match(
  retentionSource,
  /removeWhere\(COMMENTS_COLLECTION, \{ postId: doc\.id \}\)[\s\S]*?removeWhere\(REACTIONS_COLLECTION, \{ postId: doc\.id \}\)/,
  'Comments and reactions should cascade-delete with their parent post, not by their own age.'
);
assert.match(
  retentionSource,
  /removeWhere\(FEEDBACK_COLLECTION, \{ createdAt: _\.lt\(contentCutoff\) \}\)/,
  'Feedback and rights requests (which hold contact info) must have a bounded lifetime.'
);
assert.match(
  retentionSource,
  /removeWhere\(VIRAL_ATTRIBUTION_COLLECTION, \{[\s\S]*?recorded_at_ms: _\.lt\(logCutoff\)[\s\S]*?\}\)/,
  'Share-attribution logs should be swept on the shorter log window.'
);

// A runaway query must be bounded.
assert.match(
  retentionSource,
  /const MAX_POST_PAGES = \d+;/,
  'The post sweep should be bounded so a single run cannot loop forever.'
);

// Privacy hygiene: the sweep must not log record contents / identifiers.
assert.doesNotMatch(
  retentionSource,
  /console\.log\([^)]*(openid|contact|body|nickname)/i,
  'The retention sweep must not log record contents, openid, or contact info.'
);

// ============================================================
// The privacy policy must actually commit to automatic deletion (not the old
// "does not auto-delete" placeholder), and name the windows the code enforces.
// ============================================================
assert.doesNotMatch(
  privacyWxml,
  /当前代码不会在任务关闭或过期时自动删除记录/,
  'The privacy policy should no longer say records are never auto-deleted.'
);
assert.match(
  privacyWxml,
  /180\s*天/,
  'The privacy policy should state the 180-day content retention window enforced by dataRetention.'
);
assert.match(
  privacyWxml,
  /90\s*天/,
  'The privacy policy should state the 90-day log retention window enforced by dataRetention.'
);

// ============================================================
// The deploy manual must tell the operator to deploy this function AND create
// its timer trigger, or the promise silently never runs.
// ============================================================
assert.match(
  deployManual,
  /dataRetention/,
  'CLOUDBASE_DEPLOY.md should document deploying the dataRetention function.'
);

console.log('Data retention checks passed.');
