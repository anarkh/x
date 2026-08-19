import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const readProjectFile = (relativePath) => readFileSync(join(rootDir, relativePath), 'utf8');
const require = createRequire(import.meta.url);
const backendLib = require(join(rootDir, 'cloudfunctions/postsV2/lib.js'));

const postsSource = readProjectFile('cloudfunctions/postsV2/index.js');
const retentionSource = readProjectFile('cloudfunctions/dataRetentionV2/index.js');
const retentionConfig = JSON.parse(readProjectFile('cloudfunctions/dataRetentionV2/config.json'));
const functionDirectories = ['postsV2', 'getMyRoleV2', 'dataRetentionV2'];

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

function thrownCode(run) {
  try {
    run();
    return '';
  } catch (error) {
    return error && error.code;
  }
}

// CloudBase Nodejs20 currently reports a missing transaction document as
// "document with _id ... does not exist" instead of using the historical
// -502004 code. Both event functions must treat that exact document-get shape
// as an absent document without swallowing missing-collection failures.
for (const source of [postsSource, retentionSource]) {
  const isMissingDocumentError = Function(
    `return (${functionSource(source, 'isMissingDocumentError')});`
  )();
  assert.equal(
    isMissingDocumentError({
      errMsg: 'document.get:fail document with _id rate_example does not exist'
    }),
    true
  );
  assert.equal(
    isMissingDocumentError({ errMsg: 'collection rate_limit_buckets does not exist' }),
    false
  );
  assert.equal(
    isMissingDocumentError({ errMsg: 'collection rate_limit_buckets not found' }),
    false
  );
  assert.equal(
    isMissingDocumentError({ errMsg: 'document rate_example not found' }),
    true
  );
}

// Pure validation: canonical request hashes and request IDs.
assert.equal(
  backendLib.payloadHash({ b: 2, a: { d: 4, c: 3 } }),
  backendLib.payloadHash({ a: { c: 3, d: 4 }, b: 2 })
);
assert.equal(thrownCode(() => backendLib.cleanRequestId('short')), 'VALIDATION_FAILED');
assert.match(backendLib.cleanRequestId('post_12345678'), /^post_/);

// Profile updates are partial and require at least one actual field.
assert.deepEqual(
  backendLib.normalizeProfilePatch({ nickname: '街坊' }),
  { hasNickname: true, nickname: '街坊', avatarUpload: null }
);
const avatarOnly = { fileId: 'cloud://env.bucket/avatars/a.png', uploadId: 'upload_12345678' };
assert.deepEqual(
  backendLib.normalizeProfilePatch({ avatarUpload: avatarOnly }),
  { hasNickname: false, nickname: '', avatarUpload: avatarOnly }
);
assert.deepEqual(
  backendLib.normalizeProfilePatch({ nickname: undefined, avatarUpload: avatarOnly }),
  { hasNickname: false, nickname: '', avatarUpload: avatarOnly }
);
assert.equal(thrownCode(() => backendLib.normalizeProfilePatch({})), 'VALIDATION_FAILED');

// Real file signatures and dimensions are authoritative, not extensions.
const png = Buffer.alloc(24);
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
png.writeUInt32BE(13, 8);
png.write('IHDR', 12, 'ascii');
png.writeUInt32BE(750, 16);
png.writeUInt32BE(1334, 20);
const pngMetadata = backendLib.parseImageMetadata(png);
assert.deepEqual(pngMetadata, {
  type: 'png', contentType: 'image/png', width: 750, height: 1334
});
backendLib.assertImageExtension(pngMetadata, 'png');
assert.equal(
  thrownCode(() => backendLib.assertImageExtension(pngMetadata, 'jpg')),
  'IMAGE_TYPE_UNSUPPORTED'
);

const jpeg = Buffer.from([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x11, 0x08,
  0x02, 0xee, 0x05, 0x36,
  0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  0xff, 0xd9
]);
assert.deepEqual(backendLib.parseImageMetadata(jpeg), {
  type: 'jpg', contentType: 'image/jpeg', width: 1334, height: 750
});
assert.equal(
  thrownCode(() => backendLib.parseImageMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))),
  'IMAGE_INVALID'
);
const oversizedPng = Buffer.from(png);
oversizedPng.writeUInt32BE(751, 16);
assert.equal(thrownCode(() => backendLib.parseImageMetadata(oversizedPng)), 'IMAGE_DIMENSIONS_EXCEEDED');
assert.equal(
  thrownCode(() => backendLib.parseImageMetadata(Buffer.from('not an image'))),
  'IMAGE_TYPE_UNSUPPORTED'
);
assert.deepEqual(backendLib.decodeBase64Image(png.toString('base64')), png);
assert.equal(thrownCode(() => backendLib.decodeBase64Image('not base64!')), 'IMAGE_INVALID');

assert.equal(
  backendLib.cloudPathFromFileId('cloud://env.bucket/posts/random.png'),
  'posts/random.png'
);
assert.equal(
  thrownCode(() => backendLib.cloudPathFromFileId('https://example.com/image.png')),
  'VALIDATION_FAILED'
);
assert.equal(
  backendLib.publicCloudFileId('cloud://env.bucket/uploads/avatars/a.png'),
  'cloud://env.bucket/uploads/avatars/a.png'
);
for (const unsafeMediaUrl of [
  'wxfile://tmp/avatar.jpg',
  'http://example.com/avatar.jpg',
  'https://example.com/avatar.jpg',
  'cloud://missing-path'
]) {
  assert.equal(backendLib.publicCloudFileId(unsafeMediaUrl), '');
}

// Server contract and access boundary.
assert.match(postsSource, /const AGREEMENT_VERSION = '2026-08-04';/);
assert.match(postsSource, /const PRIVACY_VERSION = '2026-08-07';/);
assert.match(
  functionSource(postsSource, 'isPublicShareRead'),
  /event\.publicShare === true && \['get', 'listComments'\]\.includes\(event\.action\)/
);
const mainSource = postsSource.slice(postsSource.indexOf('exports.main = async'));
assert.match(mainSource, /if \(!OPENID\) throw codedError\('UNAUTHENTICATED'/);
assert.match(mainSource, /action === 'get' \? 'publicGet' : 'publicListComments'/);
assert.ok(
  mainSource.indexOf("action === 'get' ? 'publicGet' : 'publicListComments'")
    < mainSource.indexOf("if (action === 'get') return getPost(event, '', false)"),
  'public reads must be rate-limited before returning the public DTO'
);
assert.match(functionSource(postsSource, 'findPostById'), /retired: _\.neq\(true\)/);
assert.match(functionSource(postsSource, 'findPostById'), /retirementPending: _\.neq\(true\)/);
assert.match(functionSource(postsSource, 'getPost'), /isViewable\(post, isAdmin\)/);
assert.match(functionSource(postsSource, 'listComments'), /isViewable\(post, isAdmin\)/);
assert.match(postsSource, /CONSENT_REQUIRED/);
assert.match(postsSource, /ACCOUNT_BLOCKED/);
assert.match(postsSource, /RATE_LIMITED/);
assert.match(postsSource, /IDEMPOTENCY_CONFLICT/);
assert.match(postsSource, /user_accounts/);
assert.match(postsSource, /rate_limit_buckets/);
assert.match(postsSource, /upload_sessions/);
assert.match(postsSource, /system_counters/);

// Account documents are addressable by a one-way hash and never persist raw openid.
for (const name of ['recordConsent', 'withdrawConsent', 'updateProfile']) {
  assert.doesNotMatch(
    functionSource(postsSource, name),
    /^\s+openid,\s*$/m,
    `${name} must not persist raw openid in user_accounts`
  );
}
assert.doesNotMatch(functionSource(postsSource, 'decorateForUser'), /publisherId:/);
assert.doesNotMatch(functionSource(postsSource, 'decorateCommentForUser'), /authorId:/);
assert.match(functionSource(postsSource, 'decorateForUser'), /map\(publicCloudFileId\)\.filter\(Boolean\)/);
assert.match(functionSource(postsSource, 'decorateForUser'), /publisherAvatarUrl: publicCloudFileId/);
assert.match(functionSource(postsSource, 'decorateCommentForUser'), /authorAvatarUrl: publicCloudFileId/);

// Upload ownership, multi-image request identity, and actual image checks.
assert.match(
  functionSource(postsSource, 'prepareUpload'),
  /deterministicId\('upload', \[openid, purpose, String\(index\), requestId\]\)/
);
assert.match(
  functionSource(postsSource, 'prepareUpload'),
  /purpose === 'avatar' \? 'uploads\/avatars' : 'uploads\/posts'/
);
assert.match(
  functionSource(postsSource, 'validateUploadSessionIdentity'),
  /session\.ownerHash !== expectedOwnerHash/
);
assert.match(
  functionSource(postsSource, 'validateUploadSessionIdentity'),
  /session\.purpose !== purpose/
);
assert.match(functionSource(postsSource, 'checkImageBufferSecurity'), /parseImageMetadata\(buffer\)/);
assert.match(
  functionSource(postsSource, 'checkImageBufferSecurity'),
  /assertImageExtension\(metadata, expectedExtension\)/
);
const serverUploadSource = functionSource(postsSource, 'uploadPreparedFile');
assert.match(serverUploadSource, /decodeBase64Image\(event\.contentBase64\)/);
assert.match(serverUploadSource, /consumeRateLimit\(openid, 'uploadPreparedFile'\)/);
assert.ok(
  serverUploadSource.indexOf("consumeRateLimit(openid, 'uploadPreparedFile')")
    < serverUploadSource.indexOf('decodeBase64Image(event.contentBase64)'),
  'rate limiting must run before base64 decode and image review'
);
assert.match(serverUploadSource, /cloud\.uploadFile\(\{[\s\S]*?cloudPath: initial\.cloudPath,[\s\S]*?fileContent: buffer/);
assert.match(serverUploadSource, /status: 'uploading'/);
assert.match(serverUploadSource, /status: 'uploaded'/);
assert.match(serverUploadSource, /contentHash/);
assert.match(postsSource, /if \(action === 'uploadPreparedFile'\) return uploadPreparedFile\(event, OPENID\);/);
assert.match(functionSource(postsSource, 'inspectUploadedSession'), /validateUploadedSession/);

const fourUploadIds = [0, 1, 2, 3].map((index) => backendLib.deterministicId(
  'upload',
  ['openid', 'post', String(index), 'publish_12345678']
));
assert.equal(new Set(fourUploadIds).size, 4, 'four images must receive independent upload IDs');
assert.equal(
  fourUploadIds[2],
  backendLib.deterministicId('upload', ['openid', 'post', '2', 'publish_12345678']),
  'same index retry must reuse the same upload ID'
);

// Every user-controlled display text is reviewed and authors come from the account profile.
const createPostSource = functionSource(postsSource, 'createPost');
assert.doesNotMatch(createPostSource, /checkImageBufferSecurity|checkImageSecurity/);
for (const field of ['post title', 'post body', 'post place']) {
  assert.match(createPostSource, new RegExp(`checkTextContent\\([^;]+ '${field}', openid\\)`));
}
assert.match(functionSource(postsSource, 'createComment'), /checkTextContent\(body, 'comment', openid\)/);
assert.match(functionSource(postsSource, 'createFeedback'), /checkTextContent\(input\.body, 'feedback body', openid\)/);
assert.match(functionSource(postsSource, 'updateProfile'), /checkTextContent\(requestedNickname, 'nickname', openid\)/);
assert.doesNotMatch(createPostSource, /input\.publisher|input\.publisherAvatarUrl/);
assert.doesNotMatch(functionSource(postsSource, 'createComment'), /event\.author|event\.authorAvatarUrl/);

// Avatar replacement is transactional, preserves identical file IDs, and supersedes the old managed session.
const updateProfileSource = functionSource(postsSource, 'updateProfile');
assert.match(postsSource, /const MANAGED_AVATAR_PATH_PATTERN = \/\^uploads\\\/avatars/);
assert.match(functionSource(postsSource, 'isBoundManagedAvatarSession'), /session\.cloudPath\.match\(MANAGED_AVATAR_PATH_PATTERN\)/);
assert.match(functionSource(postsSource, 'isBoundManagedAvatarSession'), /session\.ownerHash !== expectedOwnerHash/);
const currentAvatarSessionSource = functionSource(postsSource, 'findCurrentBoundAvatarSession');
assert.match(currentAvatarSessionSource, /avatarUploadId/);
assert.match(currentAvatarSessionSource, /getOptionalDocument\(source, COLLECTIONS\.uploads, recordedUploadId\)/);
assert.doesNotMatch(currentAvatarSessionSource, /\.where\(/);
assert.match(currentAvatarSessionSource, /UPLOAD_STATE_INVALID/);
assert.match(updateProfileSource, /db\.runTransaction/);
assert.match(updateProfileSource, /avatarUrl !== inspected\.upload\.fileId/);
assert.match(updateProfileSource, /findCurrentBoundAvatarSession\(transaction, current, accountId, subjectHash\)/);
assert.match(updateProfileSource, /previousSession\._id !== inspected\.upload\.uploadId/);
assert.match(updateProfileSource, /supersedeAvatarUploadPatch\(inspected\.upload\.uploadId, now\)/);
assert.match(updateProfileSource, /avatarUploadId = inspected\.upload\.uploadId/);
const supersedePatchSource = functionSource(postsSource, 'supersedeAvatarUploadPatch');
assert.match(supersedePatchSource, /status: 'superseded'/);
assert.match(supersedePatchSource, /supersededAt: now/);
assert.match(supersedePatchSource, /unboundAt: now/);

// Deterministic entities and the consistency-critical writes share transactions.
for (const name of ['createPost', 'reactToPost', 'resolvePost', 'hidePost', 'createComment', 'reportComment', 'hideComment']) {
  assert.match(functionSource(postsSource, name), /db\.runTransaction/);
}
assert.match(createPostSource, /MARKER_COUNTER_ID/);
assert.match(createPostSource, /location: db\.Geo\.Point\(input\.longitude, input\.latitude\)/);
assert.match(functionSource(postsSource, 'listPosts'), /\.geoNear\(/);
assert.match(functionSource(postsSource, 'resolvePost'), /current\.status === 'hidden'/);
assert.match(functionSource(postsSource, 'hidePost'), /status: 'hidden', closedAt: now/);
assert.match(functionSource(postsSource, 'reactToPost'), /patch\.status = 'hidden';[\s\S]*?patch\.closedAt = now/);
assert.match(functionSource(postsSource, 'hideComment'), /currentPost\.retirementPending === true/);

// Attribution facts are derived from the post and rate-limited.
const attributionSource = functionSource(postsSource, 'recordViralAttribution');
assert.match(attributionSource, /consumeRateLimit\(openid, 'recordViralAttribution'\)/);
assert.match(attributionSource, /post_category: post \? post\.category : ''/);
assert.match(attributionSource, /post_status: post \? post\.status : ''/);
assert.match(attributionSource, /is_publisher: Boolean\(post && post\.publisherId === openid\)/);
assert.match(attributionSource, /deterministicId\('viral', \[openid, payloadHash\(input\)\]\)/);
assert.doesNotMatch(attributionSource, /payloadHash\(attribution\)/);

// Ordinary feedback retries still require a currently authorized account;
// privacy-right requests remain available without consent or while blocked.
const feedbackSource = functionSource(postsSource, 'createFeedback');
assert.ok(
  feedbackSource.indexOf('authorizeAccount(openid')
    < feedbackSource.indexOf('getOptionalDocument(db, COLLECTIONS.feedback, feedbackId)'),
  'feedback authorization must happen before returning an idempotent record'
);

// Retention uses closedAt, fails explicitly, and never retires the parent before children/files.
assert.match(retentionSource, /const CONTENT_RETENTION_MS = 180 \* DAY_MS;/);
assert.match(retentionSource, /closedAt: _\.lt\(cutoff\)/);
assert.doesNotMatch(retentionSource, /createdAt: _\.lt\(cutoff\)[\s\S]*?CLOSED_STATUSES/);
assert.match(retentionSource, /status: _\.in\(EXPIRABLE_POST_STATUSES\)/);
const archiveSource = functionSource(retentionSource, 'archiveOnePost');
const childPosition = archiveSource.indexOf('archivePostChildren');
const filePosition = archiveSource.indexOf('deleteFilesStrict');
const parentPosition = archiveSource.lastIndexOf('retired: true');
assert.ok(childPosition >= 0 && filePosition > childPosition && parentPosition > filePosition);
assert.match(retentionSource, /throw codedError\('RETENTION_SWEEP_FAILED'/);
const expiredUploadSweepSource = functionSource(retentionSource, 'sweepExpiredUploadSessions');
const unknownUploadRecoverySource = functionSource(retentionSource, 'recoverUnknownUploadingFile');
const expiredUploadValidationSource = functionSource(retentionSource, 'validateExpiredUploadSession');
assert.match(retentionSource, /const UPLOAD_RECOVERY_GRACE_MS = 15 \* 60 \* 1000;/);
assert.match(retentionSource, /const MANAGED_UPLOAD_PATH_PATTERN = \/\^uploads/);
assert.match(expiredUploadSweepSource, /getUploadSession\(listedSession\._id\)/);
assert.match(expiredUploadSweepSource, /validateExpiredUploadSession\(session, now\)/);
assert.match(
  expiredUploadSweepSource,
  /session\.status === 'uploading' && !session\.fileId[\s\S]*?recoverUnknownUploadingFile\(session, now\)/
);
assert.match(expiredUploadSweepSource, /cleanupState: 'retry_required'/);
assert.match(expiredUploadValidationSource, /OWNER_HASH_PATTERN\.test/);
assert.match(expiredUploadValidationSource, /expiresAt > now - UPLOAD_RECOVERY_GRACE_MS/);
assert.match(expiredUploadValidationSource, /MANAGED_UPLOAD_PATH_PATTERN/);
assert.match(unknownUploadRecoverySource, /fileContent: Buffer\.from\('retention-cleanup-placeholder'\)/);
assert.match(unknownUploadRecoverySource, /cloudPathFromFileId\(fileId\) !== cloudPath/);
assert.ok(
  unknownUploadRecoverySource.indexOf('cloud.uploadFile')
    < unknownUploadRecoverySource.indexOf('deleteFilesStrict'),
  'unknown upload recovery must overwrite the managed path before deleting it'
);
assert.match(
  expiredUploadSweepSource,
  /if \(session\.fileId\) \{[\s\S]*?deleteFilesStrict/
);
assert.doesNotMatch(functionSource(retentionSource, 'retireWhereStrict'), /catch/);
assert.match(functionSource(retentionSource, 'retireWhereStrict'), /\.count\(\)/);
assert.match(functionSource(retentionSource, 'retireWhereStrict'), /RETENTION_CHILD_REMAINING/);
assert.match(functionSource(retentionSource, 'deleteWhereStrict'), /\.remove\(\)/);
assert.match(functionSource(retentionSource, 'deleteWhereStrict'), /\.count\(\)/);
assert.match(retentionSource, /deletedRateLimitBuckets/);
assert.match(retentionSource, /deletedTerminalUploadSessions/);
assert.match(retentionSource, /const SUPERSEDED_AVATAR_GRACE_MS = DAY_MS;/);
const supersededAvatarValidationSource = functionSource(retentionSource, 'validateSupersededAvatarSession');
assert.match(supersededAvatarValidationSource, /session\.status !== 'superseded'/);
assert.match(supersededAvatarValidationSource, /session\.purpose !== 'avatar'/);
assert.match(supersededAvatarValidationSource, /session\.boundEntityType !== 'account'/);
assert.match(supersededAvatarValidationSource, /MANAGED_UPLOAD_PATH_PATTERN/);
assert.match(supersededAvatarValidationSource, /match\[1\] !== 'avatars'/);
assert.match(supersededAvatarValidationSource, /cloudPathFromFileId\(fileId\) !== path/);
const avatarReferenceSource = functionSource(retentionSource, 'findSupersededAvatarReferences');
assert.match(avatarReferenceSource, /COLLECTIONS\.accounts, \{ avatarUrl: fileId \}/);
assert.match(avatarReferenceSource, /publisherAvatarUrl: fileId/);
assert.match(avatarReferenceSource, /retirementPending: _\.neq\(true\)/);
assert.match(avatarReferenceSource, /authorAvatarUrl: fileId/);
assert.match(avatarReferenceSource, /status: 'visible'/);
const supersededAvatarSweepSource = functionSource(retentionSource, 'sweepSupersededAvatars');
assert.match(supersededAvatarSweepSource, /updatedAt: _\.lt\(now - SUPERSEDED_AVATAR_GRACE_MS\)/);
assert.ok(
  supersededAvatarSweepSource.indexOf('validateSupersededAvatarSession')
    < supersededAvatarSweepSource.indexOf('findSupersededAvatarReferences'),
  'superseded avatar path validation must precede reference checks'
);
assert.ok(
  supersededAvatarSweepSource.indexOf('findSupersededAvatarReferences')
    < supersededAvatarSweepSource.indexOf('deleteFilesStrict'),
  'avatar references must be checked before storage deletion'
);
assert.match(supersededAvatarSweepSource, /if \(references\.any\)[\s\S]*?cleanupState: 'reference_retained'[\s\S]*?continue;/);
assert.match(supersededAvatarSweepSource, /status: 'deleted'/);
assert.match(supersededAvatarSweepSource, /cleanupState: 'superseded_avatar_deleted'/);
assert.match(supersededAvatarSweepSource, /cleanupState: 'retry_required'/);
assert.match(retentionSource, /avatars\.avatarCleanupFailures > 0/);
assert.equal(retentionConfig.triggers[0].config, '0 17 3 * * * *');

// All V2 locks are public-registry reproducible and use the audited compatibility overrides.
for (const directory of functionDirectories) {
  const packageJson = JSON.parse(readProjectFile(`cloudfunctions/${directory}/package.json`));
  const packageLock = readProjectFile(`cloudfunctions/${directory}/package-lock.json`);
  assert.equal(packageJson.dependencies['wx-server-sdk'], '4.0.2');
  assert.equal(packageJson.dependencies['lodash.set'], 'file:vendor/lodash.set');
  assert.equal(packageJson.dependencies['lodash.unset'], 'file:vendor/lodash.unset');
  assert.equal(packageJson.engines.node, '>=18');
  assert.equal(packageJson.overrides['@cloudbase/node-sdk'].axios, '1.19.0');
  assert.equal(packageJson.overrides['@cloudbase/database']['lodash.set'], '$lodash.set');
  assert.equal(packageJson.overrides['@cloudbase/database']['lodash.unset'], '$lodash.unset');
  assert.doesNotMatch(packageLock, /bnpm|byted\.org|registry\.npmmirror\.com/);
  assert.match(packageLock, /https:\/\/registry\.npmjs\.org\//);
}

const safeSet = require(join(rootDir, 'cloudfunctions/postsV2/vendor/lodash.set/index.js'));
const safeUnset = require(join(rootDir, 'cloudfunctions/postsV2/vendor/lodash.unset/index.js'));
const nested = {};
safeSet(nested, 'a.b[0].c', 7);
assert.equal(nested.a.b[0].c, 7);
assert.equal(safeUnset(nested, 'a.b[0].c'), true);
safeSet({}, '__proto__.polluted', true);
assert.equal({}.polluted, undefined);

console.log('Backend V2 remediation checks passed.');
