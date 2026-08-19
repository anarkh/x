import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import config from '../utils/config.js';
import {
  buildEntryContext,
  canFallbackToPublicShareRead,
  shouldUsePublicShareRead
} from '../utils/entry-context.js';
import { idempotentSubmission } from '../utils/idempotency.js';
import { buildPublishSpreadSharePath } from '../utils/publish-spread.js';
import { buildDetailTimelineShare } from '../utils/timeline-share.js';
import { AGREEMENT_VERSION, PRIVACY_POLICY_VERSION } from '../utils/privacy.js';

const store = readFileSync('utils/store.js', 'utf8');
const privacy = readFileSync('utils/privacy.js', 'utf8');
const publish = readFileSync('pages/publish/publish.js', 'utf8');
const detail = readFileSync('pages/detail/detail.js', 'utf8');
const detailWxml = readFileSync('pages/detail/detail.wxml', 'utf8');
const map = readFileSync('pages/map/map.js', 'utf8');
const mapWxml = readFileSync('pages/map/map.wxml', 'utf8');
const feedbackPage = readFileSync('pages/feedback/feedback.js', 'utf8');
const avatar = readFileSync('utils/avatar-storage.js', 'utf8');
const auth = readFileSync('utils/auth.js', 'utf8');
const me = readFileSync('pages/me/me.js', 'utf8');

assert.equal(config.cloud.functions.posts, 'postsV2');
assert.equal(config.cloud.functions.roles, 'getMyRoleV2');
assert.equal(config.cloud.functions.retention, 'dataRetentionV2');
assert.equal(config.development.useMockData, false, 'production mock data must be opt-in');
assert.equal(AGREEMENT_VERSION, '2026-08-04');
assert.equal(PRIVACY_POLICY_VERSION, '2026-08-07');

assert.match(store, /if \(!localMockEnabled\(\)\) \{\s*return \[\];/s);
assert.match(store, /throw cloudError\('LOCAL_DATA_DISABLED'/);
assert.doesNotMatch(store, /isCloudFallbackError|isCommentFallbackError/);
assert.match(store, /center:[\s\S]*?latitude: Number\(center\.latitude\)[\s\S]*?radiusMeters: config\.nearbyRadiusMeters/);
assert.match(store, /if \(!options\.publicShare\) \{[\s\S]*?const cached = cachedPosts/);
assert.match(
  store,
  /callPostsFunction\('get', \{[\s\S]*?publicShare: Boolean\(options\.publicShare\)/
);
assert.match(
  store,
  /if \(!options\.publicShare\) \{[\s\S]*?const cached = cachedPosts[\s\S]*?\}\s*const data = await callPostsFunction\('get'/,
  'public shares must skip every client cache before the server get'
);
assert.match(store, /requestId,[\s\S]*?imageUploads:/);
assert.match(store, /wx\.getFileSystemManager\(\)/);
assert.match(store, /callPostsFunction\('uploadPreparedFile', \{/);
assert.doesNotMatch(`${store}\n${publish}\n${avatar}`, /wx\.cloud\.(?:uploadFile|deleteFile)/);
assert.doesNotMatch(
  store.match(/callPostsFunction\('create', \{[\s\S]*?\n      \}\);/)?.[0] || '',
  /publisher|publisherAvatarUrl/,
  'cloud post creation must not send client author fields'
);
assert.doesNotMatch(
  store.match(/callPostsFunction\('createComment', \{[\s\S]*?\n    \}\);/)?.[0] || '',
  /author|authorAvatarUrl/,
  'cloud comments must not send client author fields'
);

const first = idempotentSubmission(null, { body: 'same', nested: { b: 2, a: 1 } }, 'comment');
const retry = idempotentSubmission(first, { nested: { a: 1, b: 2 }, body: 'same' }, 'comment');
const edited = idempotentSubmission(first, { body: 'changed', nested: { a: 1, b: 2 } }, 'comment');
assert.equal(retry.requestId, first.requestId, 'unchanged retries must reuse request id');
assert.notEqual(edited.requestId, first.requestId, 'edited payloads must receive a new request id');

globalThis.wx = {
  getEnterOptionsSync: () => ({ scene: 1154 })
};
const singlePage = buildEntryContext({ id: 'post_1', from: 'share' });
assert.equal(singlePage.publicShare, true);
assert.equal(singlePage.readOnly, true);
assert.equal(singlePage.timelineSinglePage, true);
delete globalThis.wx;

globalThis.wx = {
  getEnterOptionsSync: () => ({ scene: 1007 })
};
const friendShare = buildEntryContext({ id: 'post_1', from: 'share' });
assert.equal(shouldUsePublicShareRead(friendShare, true), false);
assert.equal(shouldUsePublicShareRead(friendShare, false), true);
assert.equal(canFallbackToPublicShareRead(friendShare, 'CONSENT_REQUIRED'), true);
assert.equal(canFallbackToPublicShareRead(friendShare, 'CONSENT_SYNC_FAILED'), true);
assert.equal(canFallbackToPublicShareRead(friendShare, 'NETWORK_ERROR'), false);
assert.equal(shouldUsePublicShareRead(singlePage, true), true);
delete globalThis.wx;

const uploadCalls = [];
globalThis.getApp = () => ({ globalData: { cloudReady: true } });
globalThis.wx = {
  getStorageSync: () => null,
  getFileSystemManager: () => ({
    readFile: ({ encoding, success }) => {
      assert.equal(encoding, 'base64');
      success({ data: 'c2FmZS1pbWFnZS1ieXRlcw==' });
    }
  }),
  cloud: {
    callFunction: async (request) => {
      uploadCalls.push(request);
      return {
        result: {
          ok: true,
          data: { fileId: 'cloud://env.random-safe-file.jpg' }
        }
      };
    }
  }
};
const { uploadPreparedLocalFile } = await import('../utils/store.js?frontend-remediation-upload');
assert.equal(
  await uploadPreparedLocalFile('upload_stable', '/tmp/avatar.jpg'),
  'cloud://env.random-safe-file.jpg'
);
assert.deepEqual(uploadCalls[0], {
  name: 'postsV2',
  data: {
    action: 'uploadPreparedFile',
    uploadId: 'upload_stable',
    contentBase64: 'c2FmZS1pbWFnZS1ieXRlcw=='
  }
});
delete globalThis.wx;
delete globalThis.getApp;

assert.equal(
  buildPublishSpreadSharePath('post_1', { from: 'publish' }),
  '/pages/detail/detail?id=post_1&from=share'
);
assert.ok(
  !Object.prototype.hasOwnProperty.call(
    buildDetailTimelineShare({ id: 'post_1', title: '任务', status: 'active', imageUrls: ['cloud://private.jpg'] }),
    'imageUrl'
  ),
  'timeline payloads must omit user images'
);

assert.match(publish, /compressedWidth = MAX_IMAGE_SHORT_EDGE/);
assert.match(publish, /compressedHeight = MAX_IMAGE_LONG_EDGE/);
assert.match(publish, /preparePostImageUpload\(ext, index, requestId\)/);
assert.match(publish, /uploadPreparedLocalFile\(uploadId, path\)/);
assert.match(
  publish,
  /item\.uploadId && item\.uploadRequestId === requestId[\s\S]*?\? \{ uploadId: item\.uploadId \}[\s\S]*?: await preparePostImageUpload/,
  'unknown retries must reuse the prepared upload id for the same request id'
);
assert.match(
  publish,
  /if \(!error \|\| error\.commitStatus !== 'unknown'\) \{[\s\S]*?uploadRequestId: ''/,
  'only definite upload failures may clear the local prepared-session state'
);
assert.match(publish, /imageUploads: imageItems\.map/);
assert.match(publish, /responseUnknown = Boolean\(error && error\.commitStatus === 'unknown'\)/);
assert.match(publish, /!postCreated && !responseUnknown/);

assert.match(privacy, /action: 'recordConsent'/);
assert.match(privacy, /action: 'withdrawConsent'/);
assert.match(privacy, /agreementVersion: AGREEMENT_VERSION/);
assert.match(privacy, /privacyVersion: PRIVACY_POLICY_VERSION/);

assert.match(detail, /buildEntryContext\(entryQuery\)/);
assert.match(detail, /shouldUsePublicShareRead\(entryContext, hasLegalConsents\(\)\)/);
assert.match(detail, /canFallbackToPublicShareRead\(entryContext, error && error\.code\)/);
assert.match(detail, /publicShare: publicShareRead/);
assert.match(detail, /publicShare: true, center/);
assert.match(detail, /publicShare: typeof publicShareOverride === 'boolean'/);
assert.match(detail, /app\.globalData\.locationKnown \? app\.globalData\.center : null/);
assert.match(detail, /distanceText: formatOptionalDistance\(raw\.distance\)/);
assert.match(detail, /!this\.data\.readOnlyMode[\s\S]*?this\.data\.attributionSession[\s\S]*?hasLegalConsents\(\)/);
assert.match(detail, /if \(!this\.canRecordAttribution\(\)\) \{\s*return \{ path, relaySession: null \};/);
assert.match(detailWxml, /朋友圈只读浏览/);
assert.match(detailWxml, /loadOutcome === 'load_failed'/);
assert.match(detailWxml, /commentsError/);

assert.match(map, /feedStatus: consentRequired \? 'consent_required' : 'error'/);
assert.match(map, /listPosts\(center, \{ force: true \}\)/);
assert.doesNotMatch(map, /refreshFromCloud|localOnly: true/);
assert.match(mapWxml, /开发示例 · 非真实附近任务/);
assert.match(mapWxml, /bindtap="retryFeed"/);

assert.match(feedbackPage, /idempotentSubmission\(/);
assert.match(avatar, /prepareAvatarUpload\(ext, requestId\)/);
assert.match(avatar, /uploadPreparedLocalFile\(prepared\.uploadId, filePath\)/);
assert.match(avatar, /avatarUpload:[\s\S]*?fileId,[\s\S]*?uploadId: prepared\.uploadId/);
assert.match(me, /profileRetryAvailable/);
assert.match(me, /retryAvatarUpload\(\) \{\s*this\.saveAvatarSelection\(\);/);
assert.match(auth, /name: config\.cloud\.functions\.roles/);

console.log('Frontend launch-remediation checks passed.');
