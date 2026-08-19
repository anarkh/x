'use strict';

const cloud = require('wx-server-sdk');
const {
  IMAGE_EXTENSIONS,
  MAX_IMAGE_SIZE_BYTES,
  assertImageExtension,
  cleanEnum,
  cleanRequestId,
  cleanString,
  cleanUploadExtension,
  cloudPathFromFileId,
  codedError,
  decodeBase64Image,
  deterministicId,
  normalizeProfilePatch,
  parseImageMetadata,
  payloadHash,
  publicCloudFileId,
  randomToken,
  sha256
} = require('./lib');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const COLLECTIONS = Object.freeze({
  posts: 'posts',
  admins: 'admins',
  reactions: 'post_reactions',
  comments: 'post_comments',
  feedback: 'feedback_items',
  viral: 'viral_attribution_events',
  accounts: 'user_accounts',
  rateLimits: 'rate_limit_buckets',
  uploads: 'upload_sessions',
  counters: 'system_counters'
});

const AGREEMENT_VERSION = '2026-08-04';
const PRIVACY_VERSION = '2026-08-07';
const MARKER_COUNTER_ID = 'post_marker_id';
const MAX_VISIBLE_POSTS = 100;
const MAX_IMAGE_COUNT = 4;
const MAX_COMMENTS_PER_POST = 50;
const MAX_REPORTED_COMMENTS = 500;
const MAX_FEEDBACKS = 100;
const MAX_COMMENT_LENGTH = 120;
const MAX_FEEDBACK_BODY_LENGTH = 500;
const MAX_FEEDBACK_CONTACT_LENGTH = 80;
const MAX_IMAGE_FILE_ID_LENGTH = 600;
const COMMENT_REPORT_THRESHOLD = 2;
const CLOSED_STATUSES = ['hidden', 'resolved'];
const CATEGORIES = ['check_in', 'lost_found', 'street_update', 'help_needed'];
const LOST_FOUND_INTENTS = ['lost', 'found'];
const FEEDBACK_TYPES = ['suggestion', 'bug', 'content', 'privacy', 'other'];
const COMMENT_REPORT_REASONS = ['spam', 'inappropriate', 'advertising', 'abuse', 'other'];
const LONG_TERM_EXPIRY_HOURS = 24 * 365 * 10;
const EXPIRY_HOURS = [168, 720, LONG_TERM_EXPIRY_HOURS];
const HOUR_MS = 60 * 60 * 1000;
const CUSTOM_EXPIRY_MIN_OFFSET_MS = 30 * 60 * 1000;
const UPLOAD_SESSION_TTL_MS = HOUR_MS;
const UPLOADED_SESSION_TTL_MS = 24 * HOUR_MS;
const CONTENT_SECURITY_ERROR_CODE = 87014;
const MANAGED_AVATAR_PATH_PATTERN = /^uploads\/avatars\/(\d{13})_0_([0-9a-f]{36})\.(jpg|jpeg|png)$/;

const CONTENT_SECURITY_KEYWORDS = [
  '枪支',
  '弹药',
  '爆炸物',
  '毒品',
  '代孕',
  '胎儿性别鉴定',
  '儿童色情',
  'human trafficking',
  'child exploitation',
  'malware',
  'phishing',
  'ransomware'
];

const CONTENT_SECURITY_SCENES = Object.freeze({
  'post title': 3,
  'post body': 3,
  'post place': 3,
  comment: 2,
  'feedback body': 2,
  'feedback contact': 2,
  nickname: 1
});

const RATE_LIMITS = Object.freeze({
  recordConsent: { limit: 10, windowMs: HOUR_MS },
  withdrawConsent: { limit: 10, windowMs: HOUR_MS },
  updateProfile: { limit: 10, windowMs: HOUR_MS },
  list: { limit: 120, windowMs: 10 * 60 * 1000 },
  get: { limit: 240, windowMs: 10 * 60 * 1000 },
  publicGet: { limit: 240, windowMs: 10 * 60 * 1000 },
  create: { limit: 6, windowMs: HOUR_MS },
  react: { limit: 60, windowMs: 10 * 60 * 1000 },
  resolve: { limit: 20, windowMs: HOUR_MS },
  hide: { limit: 120, windowMs: HOUR_MS },
  listComments: { limit: 240, windowMs: 10 * 60 * 1000 },
  publicListComments: { limit: 240, windowMs: 10 * 60 * 1000 },
  createComment: { limit: 20, windowMs: 10 * 60 * 1000 },
  reportComment: { limit: 30, windowMs: HOUR_MS },
  hideComment: { limit: 120, windowMs: HOUR_MS },
  listReportedComments: { limit: 120, windowMs: HOUR_MS },
  createFeedback: { limit: 6, windowMs: HOUR_MS },
  listFeedback: { limit: 120, windowMs: HOUR_MS },
  recordViralAttribution: { limit: 60, windowMs: 10 * 60 * 1000 },
  prepareUpload: { limit: 20, windowMs: HOUR_MS },
  uploadPreparedFile: { limit: 20, windowMs: HOUR_MS }
});

const VIRAL_EVENT_TYPES = [
  'share_detail_landing',
  'share_detail_loaded',
  'share_detail_blocked',
  'share_confirm_success',
  'share_comment_success',
  'share_relay_intent',
  'share_relay_success'
];
const VIRAL_ENTRY_SOURCES = ['share', 'timeline', 'receiver', 'comment', 'confirm'];
const VIRAL_SHARE_CHANNELS = ['app_message', 'timeline'];
const VIRAL_CONVERSION_ACTIONS = ['', 'confirm', 'comment'];
const VIRAL_ACTION_RESULTS = ['success', 'blocked', 'failed'];
const VIRAL_BLOCKED_REASONS = [
  '', 'not_found', 'hidden', 'closed_post', 'risk_post', 'load_failed', 'duplicate_action'
];
const VIRAL_SHARE_DEPTHS = ['1', '2', '2_plus'];
const VIRAL_DISTANCE_BUCKETS = ['', '0_500m', '500m_1km', '1km_3km', '3km_plus'];

function ok(data = {}) {
  return { ok: true, data };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function isMissingCollectionError(error) {
  const message = String(error && (error.errMsg || error.message) || error || '');
  return Boolean(error && (error.errCode === -502005 || message.includes('ResourceNotFound')));
}

function isMissingDocumentError(error) {
  const message = String(error && (error.errMsg || error.message) || error || '').toLowerCase();
  return Boolean(
    error
    && (
      error.errCode === -502004
      || message.includes('document not exist')
      || message.includes('document_not_exist')
      || (message.includes('document') && message.includes('not found'))
      || /document with _id\b.*does not exist/.test(message)
    )
  );
}

function stripDocumentId(document) {
  if (!document) return {};
  const { _id, ...data } = document;
  return data;
}

function stripAccountIdentity(account) {
  const { _id, openid, ...data } = account || {};
  return data;
}

async function getOptionalDocument(source, collectionName, documentId) {
  try {
    const result = await source.collection(collectionName).doc(documentId).get();
    return result && result.data ? result.data : null;
  } catch (error) {
    if (isMissingDocumentError(error)) return null;
    throw error;
  }
}

function normalizePost(post) {
  return post ? { ...post, id: post.id || post._id } : null;
}

function normalizeComment(comment) {
  return comment ? { ...comment, id: comment.id || comment._id } : null;
}

function normalizeFeedback(feedback) {
  return feedback ? { ...feedback, id: feedback.id || feedback._id } : null;
}

function ownerHash(openid) {
  return sha256(`street-tasks-owner:${openid}`);
}

function accountDocumentId(openid) {
  return deterministicId('account', [openid]);
}

function isCurrentConsent(account) {
  return Boolean(
    account
    && account.agreementVersion === AGREEMENT_VERSION
    && account.privacyVersion === PRIVACY_VERSION
    && Number(account.consentedAt) > Number(account.withdrawnAt || 0)
  );
}

async function getAccount(openid) {
  return getOptionalDocument(db, COLLECTIONS.accounts, accountDocumentId(openid));
}

async function authorizeAccount(openid, options = {}) {
  const account = await getAccount(openid);
  if (!account) {
    if (options.allowWithoutConsent) return null;
    throw codedError('CONSENT_REQUIRED', 'Current legal consent is required');
  }
  if (account.status === 'blocked' && !options.allowBlocked) {
    throw codedError('ACCOUNT_BLOCKED', 'Account is blocked');
  }
  if (!options.allowWithoutConsent && !isCurrentConsent(account)) {
    throw codedError('CONSENT_REQUIRED', 'Current legal consent is required');
  }
  return account;
}

async function consumeRateLimit(openid, scope) {
  const rule = RATE_LIMITS[scope];
  if (!rule) throw codedError('INTERNAL_ERROR', `Missing rate-limit policy for ${scope}`);
  const now = Date.now();
  const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
  const subjectHash = ownerHash(openid);
  const bucketId = deterministicId('rate', [subjectHash, scope, String(windowStart)]);
  await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.rateLimits, bucketId);
    const count = Number(current && current.count) || 0;
    if (count >= rule.limit) {
      throw codedError('RATE_LIMITED', 'Too many requests');
    }
    await transaction.collection(COLLECTIONS.rateLimits).doc(bucketId).set({
      data: {
        subjectHash,
        scope,
        windowStart,
        windowEndsAt: windowStart + rule.windowMs,
        expiresAt: windowStart + rule.windowMs * 2,
        count: count + 1,
        updatedAt: now
      }
    });
  });
}

function contentSecurityError(scene) {
  return codedError('CONTENT_SECURITY', `Content security rejected ${scene}`);
}

function contentSecurityUnavailableError(scene) {
  return codedError('CONTENT_SECURITY_UNAVAILABLE', `Content security unavailable for ${scene}`);
}

function verifyTextSecurityResult(result, scene) {
  const errCode = Number(result && result.errCode);
  if (errCode === CONTENT_SECURITY_ERROR_CODE) throw contentSecurityError(scene);
  if (!result || errCode !== 0) throw contentSecurityUnavailableError(scene);
  const suggestion = result.result && result.result.suggest;
  if (suggestion === 'pass') return;
  if (suggestion === 'review' || suggestion === 'risky') throw contentSecurityError(scene);
  throw contentSecurityUnavailableError(scene);
}

function verifyImageSecurityResult(result) {
  const errCode = Number(result && result.errCode);
  if (errCode === CONTENT_SECURITY_ERROR_CODE) throw contentSecurityError('image');
  if (!result || errCode !== 0) throw contentSecurityUnavailableError('image');
}

async function checkTextContent(text, scene, openid) {
  if (!text) return;
  const normalized = String(text).toLowerCase();
  for (const keyword of CONTENT_SECURITY_KEYWORDS) {
    if (normalized.includes(keyword.toLowerCase())) throw contentSecurityError(scene);
  }
  if (!openid || !CONTENT_SECURITY_SCENES[scene] || !cloud.openapi || !cloud.openapi.security) {
    throw contentSecurityUnavailableError(scene);
  }
  try {
    const result = await cloud.openapi.security.msgSecCheck({
      content: text,
      version: 2,
      scene: CONTENT_SECURITY_SCENES[scene],
      openid
    });
    verifyTextSecurityResult(result, scene);
  } catch (error) {
    if (Number(error && error.errCode) === CONTENT_SECURITY_ERROR_CODE) {
      throw contentSecurityError(scene);
    }
    if (error && ['CONTENT_SECURITY', 'CONTENT_SECURITY_UNAVAILABLE'].includes(error.code)) {
      throw error;
    }
    console.warn('[postsV2] text content-security unavailable', { scene });
    throw contentSecurityUnavailableError(scene);
  }
}

async function checkImageBufferSecurity(buffer, expectedExtension) {
  if (!cloud.openapi || !cloud.openapi.security) {
    throw contentSecurityUnavailableError('image');
  }
  try {
    const metadata = parseImageMetadata(buffer);
    assertImageExtension(metadata, expectedExtension);
    const result = await cloud.openapi.security.imgSecCheck({
      media: { contentType: metadata.contentType, value: buffer }
    });
    verifyImageSecurityResult(result);
    return metadata;
  } catch (error) {
    if (Number(error && error.errCode) === CONTENT_SECURITY_ERROR_CODE) {
      throw contentSecurityError('image');
    }
    if (
      error
      && [
        'CONTENT_SECURITY',
        'CONTENT_SECURITY_UNAVAILABLE',
        'IMAGE_INVALID',
        'IMAGE_TOO_LARGE',
        'IMAGE_TYPE_UNSUPPORTED',
        'IMAGE_DIMENSIONS_EXCEEDED'
      ].includes(error.code)
    ) {
      throw error;
    }
    console.warn('[postsV2] image content-security unavailable');
    throw contentSecurityUnavailableError('image');
  }
}

async function isAdminOpenid(openid) {
  if (!openid) return false;
  try {
    const result = await db.collection(COLLECTIONS.admins)
      .where({ openid, role: 'admin', enabled: true })
      .limit(1)
      .get();
    return Boolean(result.data && result.data[0]);
  } catch (error) {
    if (isMissingCollectionError(error)) return false;
    throw error;
  }
}

function profileFromAccount(account) {
  return {
    nickname: cleanString(account && account.nickname, 32, 'nickname') || '附近用户',
    avatarUrl: publicCloudFileId(account && account.avatarUrl)
  };
}

function decorateForUser(post, openid) {
  const normalized = normalizePost(post);
  if (!normalized) return null;
  return {
    id: normalized.id,
    markerId: normalized.markerId,
    title: normalized.title,
    body: normalized.body,
    imageUrls: Array.isArray(normalized.imageUrls)
      ? normalized.imageUrls.map(publicCloudFileId).filter(Boolean)
      : [],
    category: normalized.category,
    intent: normalized.intent || '',
    placeName: normalized.placeName,
    latitude: normalized.latitude,
    longitude: normalized.longitude,
    status: normalized.status,
    confirmations: Number(normalized.confirmations) || 0,
    lastConfirmedAt: Number(normalized.lastConfirmedAt) || 0,
    staleCount: Number(normalized.staleCount) || 0,
    reportCount: Number(normalized.reportCount) || 0,
    createdAt: Number(normalized.createdAt) || 0,
    expiresAt: Number(normalized.expiresAt) || 0,
    expiryType: normalized.expiryType || '',
    publisher: normalized.publisher || '附近用户',
    publisherAvatarUrl: publicCloudFileId(normalized.publisherAvatarUrl),
    publisherRole: normalized.publisherRole || 'user',
    isMine: Boolean(openid && normalized.publisherId === openid)
  };
}

function decorateCommentForUser(comment, openid, options = {}) {
  const normalized = normalizeComment(comment);
  if (!normalized) return null;
  const decorated = {
    id: normalized.id,
    postId: normalized.postId,
    body: normalized.body,
    status: normalized.status,
    author: normalized.author || '附近用户',
    authorAvatarUrl: publicCloudFileId(normalized.authorAvatarUrl),
    authorRole: normalized.authorRole || 'user',
    createdAt: Number(normalized.createdAt) || 0,
    isMine: Boolean(openid && normalized.authorId === openid),
    reportedByMe: Boolean(options.reportedByMe)
  };
  if (options.includeModeration) {
    decorated.reportCount = Number(normalized.reportCount) || 0;
    decorated.lastReportedAt = Number(normalized.lastReportedAt) || 0;
    decorated.lastReportReason = COMMENT_REPORT_REASONS.includes(normalized.lastReportReason)
      ? normalized.lastReportReason
      : '';
  }
  return decorated;
}

function decorateFeedbackForUser(feedback) {
  const normalized = normalizeFeedback(feedback);
  if (!normalized) return null;
  return {
    id: normalized.id,
    type: normalized.type,
    body: normalized.body,
    contact: normalized.contact || '',
    nickname: normalized.nickname || '附近用户',
    role: normalized.role || 'user',
    status: normalized.status || 'open',
    createdAt: Number(normalized.createdAt) || 0
  };
}

function isViewable(post, isAdmin) {
  return Boolean(
    post
    && post.retired !== true
    && post.retirementPending !== true
    && (isAdmin || post.status !== 'hidden')
  );
}

function canInteract(post, now) {
  return Boolean(
    post
    && post.retired !== true
    && post.retirementPending !== true
    && !CLOSED_STATUSES.includes(post.status)
    && Number(post.expiresAt) > now
  );
}

function cleanCategory(value) {
  return cleanEnum(value, CATEGORIES, 'category');
}

function cleanIntent(category, value) {
  if (category !== 'lost_found') return '';
  return cleanEnum(value, LOST_FOUND_INTENTS, 'intent');
}

function cleanCoordinate(value, min, max, fieldName) {
  const coordinate = Number(value);
  if (!Number.isFinite(coordinate) || coordinate < min || coordinate > max) {
    throw codedError('VALIDATION_FAILED', `Invalid ${fieldName}`);
  }
  return Number(coordinate.toFixed(6));
}

function cleanExpirySpec(input) {
  const explicit = Number(input.expiresAt);
  if (Number.isFinite(explicit) && explicit > 0) {
    return { expiresAt: Math.floor(explicit), expiryHours: 0, expiryType: '' };
  }
  const expiryHours = Number(input.expiryHours);
  if (!EXPIRY_HOURS.includes(expiryHours)) {
    throw codedError('VALIDATION_FAILED', 'Invalid expiry');
  }
  return {
    expiresAt: 0,
    expiryHours,
    expiryType: expiryHours === LONG_TERM_EXPIRY_HOURS ? 'long_term' : ''
  };
}

function resolveExpiry(expirySpec, now) {
  if (expirySpec.expiresAt) {
    if (expirySpec.expiresAt < now + CUSTOM_EXPIRY_MIN_OFFSET_MS) {
      throw codedError('VALIDATION_FAILED', 'Invalid expiry');
    }
    return expirySpec.expiresAt;
  }
  return now + expirySpec.expiryHours * HOUR_MS;
}

function cleanImageUploads(value) {
  const uploads = Array.isArray(value) ? value : [];
  if (uploads.length > MAX_IMAGE_COUNT) {
    throw codedError('VALIDATION_FAILED', 'Too many images');
  }
  const cleaned = uploads.map((upload) => ({
    fileId: cleanString(upload && upload.fileId, MAX_IMAGE_FILE_ID_LENGTH, 'fileId', true),
    uploadId: cleanString(upload && upload.uploadId, 120, 'uploadId', true)
  }));
  if (
    new Set(cleaned.map((item) => item.fileId)).size !== cleaned.length
    || new Set(cleaned.map((item) => item.uploadId)).size !== cleaned.length
  ) {
    throw codedError('VALIDATION_FAILED', 'Duplicate image upload');
  }
  for (const upload of cleaned) cloudPathFromFileId(upload.fileId);
  return cleaned;
}

function normalizePostInput(input = {}) {
  const category = cleanCategory(input.category);
  return {
    title: cleanString(input.title, 32, 'title', true),
    body: cleanString(input.body, 180, 'body', true),
    category,
    intent: cleanIntent(category, input.intent),
    placeName: cleanString(input.placeName, 40, 'placeName') || '当前位置',
    latitude: cleanCoordinate(input.latitude, -90, 90, 'latitude'),
    longitude: cleanCoordinate(input.longitude, -180, 180, 'longitude'),
    expiry: cleanExpirySpec(input),
    imageUploads: cleanImageUploads(input.imageUploads)
  };
}

async function findPostById(id) {
  const postId = cleanString(id, 80, 'id', true);
  const result = await db.collection(COLLECTIONS.posts)
    .where({
      id: postId,
      retired: _.neq(true),
      retirementPending: _.neq(true)
    })
    .limit(1)
    .get();
  return normalizePost(result.data && result.data[0]);
}

async function findCommentById(commentId) {
  const id = cleanString(commentId, 120, 'commentId', true);
  const result = await db.collection(COLLECTIONS.comments)
    .where({ id, retired: _.neq(true) })
    .limit(1)
    .get();
  return normalizeComment(result.data && result.data[0]);
}

async function recordConsent(event, openid) {
  const agreementVersion = cleanString(event.agreementVersion, 32, 'agreementVersion', true);
  const privacyVersion = cleanString(event.privacyVersion, 32, 'privacyVersion', true);
  if (agreementVersion !== AGREEMENT_VERSION || privacyVersion !== PRIVACY_VERSION) {
    throw codedError('CONSENT_REQUIRED', 'Consent versions are not current');
  }
  await consumeRateLimit(openid, 'recordConsent');
  const now = Date.now();
  const accountId = accountDocumentId(openid);
  const account = await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.accounts, accountId);
    const updated = {
      ...stripAccountIdentity(current),
      status: current && current.status === 'blocked' ? 'blocked' : 'active',
      agreementVersion,
      privacyVersion,
      consentedAt: now,
      withdrawnAt: 0,
      nickname: current && current.nickname ? current.nickname : '附近用户',
      avatarUrl: current && current.avatarUrl ? current.avatarUrl : '',
      profileStatus: current && current.profileStatus ? current.profileStatus : 'default',
      createdAt: Number(current && current.createdAt) || now,
      updatedAt: now
    };
    await transaction.collection(COLLECTIONS.accounts).doc(accountId).set({ data: updated });
    return { _id: accountId, ...updated };
  });
  return ok({
    consent: {
      agreementVersion: account.agreementVersion,
      privacyVersion: account.privacyVersion,
      consentedAt: account.consentedAt
    }
  });
}

async function withdrawConsent(openid) {
  await consumeRateLimit(openid, 'withdrawConsent');
  const now = Date.now();
  const accountId = accountDocumentId(openid);
  await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.accounts, accountId);
    const updated = {
      ...stripAccountIdentity(current),
      status: current && current.status === 'blocked' ? 'blocked' : 'active',
      agreementVersion: '',
      privacyVersion: '',
      consentedAt: Number(current && current.consentedAt) || 0,
      withdrawnAt: now,
      nickname: current && current.nickname ? current.nickname : '附近用户',
      avatarUrl: current && current.avatarUrl ? current.avatarUrl : '',
      profileStatus: current && current.profileStatus ? current.profileStatus : 'default',
      createdAt: Number(current && current.createdAt) || now,
      updatedAt: now
    };
    await transaction.collection(COLLECTIONS.accounts).doc(accountId).set({ data: updated });
  });
  return ok({ withdrawnAt: now });
}

function cleanUploadReference(value) {
  if (!value) return null;
  const upload = {
    fileId: cleanString(value.fileId, MAX_IMAGE_FILE_ID_LENGTH, 'fileId', true),
    uploadId: cleanString(value.uploadId, 120, 'uploadId', true)
  };
  cloudPathFromFileId(upload.fileId);
  return upload;
}

function validateUploadSessionIdentity(session, uploadId, expectedOwnerHash, purpose, now) {
  if (
    !session
    || session.ownerHash !== expectedOwnerHash
    || session.purpose !== purpose
    || Number(session.expiresAt) <= now
  ) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session is invalid or expired');
  }
  if (session._id && session._id !== uploadId) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session identity does not match');
  }
  return session;
}

function validateUploadedSession(session, upload, expectedOwnerHash, purpose, now) {
  validateUploadSessionIdentity(session, upload.uploadId, expectedOwnerHash, purpose, now);
  if (
    session.status !== 'uploaded'
    || session.fileId !== upload.fileId
    || session.cloudPath !== cloudPathFromFileId(upload.fileId)
  ) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload has not been accepted by the server');
  }
  return session;
}

async function inspectUploadedSession(upload, expectedOwnerHash, purpose) {
  const now = Date.now();
  const session = await getOptionalDocument(db, COLLECTIONS.uploads, upload.uploadId);
  validateUploadedSession(session, upload, expectedOwnerHash, purpose, now);
  return { upload, session, metadata: session.metadata || null };
}

function bindUploadPatch(fileId, entityType, entityId, now) {
  return {
    status: 'bound',
    fileId,
    boundEntityType: entityType,
    boundEntityId: entityId,
    boundAt: now,
    updatedAt: now
  };
}

function isBoundManagedAvatarSession(session, accountId, fileId, expectedOwnerHash) {
  if (
    !session
    || session.ownerHash !== expectedOwnerHash
    || session.purpose !== 'avatar'
    || session.status !== 'bound'
    || session.boundEntityType !== 'account'
    || session.boundEntityId !== accountId
    || session.fileId !== fileId
    || session.cloudPath !== cloudPathFromFileId(fileId)
  ) {
    return false;
  }
  const match = session.cloudPath.match(MANAGED_AVATAR_PATH_PATTERN);
  return Boolean(
    match
    && Number(match[1]) === Number(session.createdAt)
    && Number(session.index) === 0
    && match[3] === session.ext
  );
}

async function findCurrentBoundAvatarSession(source, currentAccount, accountId, expectedOwnerHash) {
  const fileId = String(currentAccount && currentAccount.avatarUrl || '').trim();
  if (!fileId) return null;
  const recordedUploadId = String(currentAccount && currentAccount.avatarUploadId || '').trim();
  if (!recordedUploadId) {
    throw codedError('UPLOAD_STATE_INVALID', 'Bound avatar upload ID is missing');
  }
  const recorded = await getOptionalDocument(source, COLLECTIONS.uploads, recordedUploadId);
  if (!isBoundManagedAvatarSession(recorded, accountId, fileId, expectedOwnerHash)) {
    throw codedError('UPLOAD_STATE_INVALID', 'Bound avatar upload metadata is inconsistent');
  }
  return recorded;
}

function supersedeAvatarUploadPatch(replacementUploadId, now) {
  return {
    status: 'superseded',
    supersededByUploadId: replacementUploadId,
    supersededAt: now,
    unboundAt: now,
    cleanupState: 'pending',
    updatedAt: now
  };
}

async function updateProfile(event, openid, account) {
  const profilePatch = normalizeProfilePatch(event);
  const { hasNickname, nickname: requestedNickname } = profilePatch;
  const avatarUpload = cleanUploadReference(profilePatch.avatarUpload);
  await consumeRateLimit(openid, 'updateProfile');
  if (hasNickname) await checkTextContent(requestedNickname, 'nickname', openid);
  const subjectHash = ownerHash(openid);
  const accountId = accountDocumentId(openid);
  let inspected = null;
  if (avatarUpload) {
    const session = await getOptionalDocument(db, COLLECTIONS.uploads, avatarUpload.uploadId);
    const alreadyBoundHere = session
      && session.ownerHash === subjectHash
      && session.purpose === 'avatar'
      && session.status === 'bound'
      && session.boundEntityType === 'account'
      && session.boundEntityId === accountId
      && session.fileId === avatarUpload.fileId;
    if (alreadyBoundHere) {
      inspected = { upload: avatarUpload, session };
    } else {
      inspected = await inspectUploadedSession(avatarUpload, subjectHash, 'avatar');
    }
  }
  const now = Date.now();
  const updated = await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.accounts, accountId);
    if (!current || current.status === 'blocked') {
      throw codedError(current ? 'ACCOUNT_BLOCKED' : 'CONSENT_REQUIRED', 'Account unavailable');
    }
    if (!isCurrentConsent(current)) throw codedError('CONSENT_REQUIRED', 'Current consent required');
    let avatarUrl = current.avatarUrl || '';
    let avatarUploadId = current.avatarUploadId || '';
    if (inspected) {
      const uploadRef = transaction.collection(COLLECTIONS.uploads).doc(inspected.upload.uploadId);
      const session = await getOptionalDocument(transaction, COLLECTIONS.uploads, inspected.upload.uploadId);
      const alreadyBoundHere = session
        && session.ownerHash === subjectHash
        && session.purpose === 'avatar'
        && session.status === 'bound'
        && session.boundEntityType === 'account'
        && session.boundEntityId === accountId
        && session.fileId === inspected.upload.fileId;
      const avatarChanged = Boolean(avatarUrl && avatarUrl !== inspected.upload.fileId);
      const previousSession = avatarChanged
        ? await findCurrentBoundAvatarSession(transaction, current, accountId, subjectHash)
        : null;
      if (!alreadyBoundHere) {
        validateUploadedSession(session, inspected.upload, subjectHash, 'avatar', now);
        await uploadRef.update({
          data: bindUploadPatch(inspected.upload.fileId, 'account', accountId, now)
        });
      }
      if (previousSession && previousSession._id !== inspected.upload.uploadId) {
        await transaction.collection(COLLECTIONS.uploads).doc(previousSession._id).update({
          data: supersedeAvatarUploadPatch(inspected.upload.uploadId, now)
        });
      }
      avatarUrl = inspected.upload.fileId;
      avatarUploadId = inspected.upload.uploadId;
    }
    const data = {
      ...stripAccountIdentity(current),
      nickname: hasNickname ? requestedNickname : current.nickname || '附近用户',
      avatarUrl,
      avatarUploadId,
      profileStatus: 'approved',
      updatedAt: now
    };
    await transaction.collection(COLLECTIONS.accounts).doc(accountId).set({ data });
    return { _id: accountId, ...data };
  });
  return ok({ profile: profileFromAccount(updated) });
}

async function prepareUpload(event, openid) {
  const purpose = cleanEnum(event.purpose, ['post', 'avatar'], 'purpose');
  const ext = cleanUploadExtension(event.ext);
  const requestId = cleanRequestId(event.requestId);
  const maxIndex = purpose === 'post' ? MAX_IMAGE_COUNT - 1 : 0;
  const index = Math.max(0, Math.min(Math.floor(Number(event.index) || 0), maxIndex));
  const subjectHash = ownerHash(openid);
  const uploadId = deterministicId('upload', [openid, purpose, String(index), requestId]);
  const requestHash = payloadHash({ purpose, ext, index });
  const existing = await getOptionalDocument(db, COLLECTIONS.uploads, uploadId);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another upload payload');
    }
    return ok({
      uploadId,
      cloudPath: existing.cloudPath,
      maxImageCount: MAX_IMAGE_COUNT,
      maxImageSizeBytes: MAX_IMAGE_SIZE_BYTES,
      allowedExtensions: IMAGE_EXTENSIONS
    });
  }
  await consumeRateLimit(openid, 'prepareUpload');
  const now = Date.now();
  const directory = purpose === 'avatar' ? 'uploads/avatars' : 'uploads/posts';
  const cloudPath = `${directory}/${now}_${index}_${randomToken()}.${ext}`;
  const session = await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.uploads, uploadId);
    if (current) {
      if (current.requestHash !== requestHash) {
        throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another upload payload');
      }
      return current;
    }
    const data = {
      ownerHash: subjectHash,
      purpose,
      ext,
      index,
      cloudPath,
      requestHash,
      status: 'prepared',
      createdAt: now,
      updatedAt: now,
      expiresAt: now + UPLOAD_SESSION_TTL_MS
    };
    await transaction.collection(COLLECTIONS.uploads).doc(uploadId).set({ data });
    return { _id: uploadId, ...data };
  });
  return ok({
    uploadId,
    cloudPath: session.cloudPath,
    maxImageCount: MAX_IMAGE_COUNT,
    maxImageSizeBytes: MAX_IMAGE_SIZE_BYTES,
    allowedExtensions: IMAGE_EXTENSIONS
  });
}

async function uploadPreparedFile(event, openid) {
  const uploadId = cleanString(event.uploadId, 120, 'uploadId', true);
  const subjectHash = ownerHash(openid);
  const initial = await getOptionalDocument(db, COLLECTIONS.uploads, uploadId);
  if (!initial || initial.ownerHash !== subjectHash) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session is invalid');
  }
  if (['uploaded', 'bound'].includes(initial.status) && initial.fileId) {
    return ok({ uploadId, fileId: initial.fileId, metadata: initial.metadata || null, reused: true });
  }
  if (!['prepared', 'uploading'].includes(initial.status) || Number(initial.expiresAt) <= Date.now()) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session is invalid or expired');
  }

  await consumeRateLimit(openid, 'uploadPreparedFile');
  const buffer = decodeBase64Image(event.contentBase64);
  const metadata = await checkImageBufferSecurity(buffer, initial.ext);
  const contentHash = sha256(buffer);
  const claimTime = Date.now();
  const claim = await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.uploads, uploadId);
    if (!current || current.ownerHash !== subjectHash) {
      throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session is invalid');
    }
    if (['uploaded', 'bound'].includes(current.status) && current.fileId) {
      return { uploaded: true, fileId: current.fileId, metadata: current.metadata || null };
    }
    validateUploadSessionIdentity(
      current,
      uploadId,
      subjectHash,
      current.purpose,
      claimTime
    );
    if (!['prepared', 'uploading'].includes(current.status)) {
      throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session cannot accept file content');
    }
    if (current.status === 'uploading' && current.contentHash !== contentHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'Upload session already claimed by different content');
    }
    await transaction.collection(COLLECTIONS.uploads).doc(uploadId).update({
      data: {
        status: 'uploading',
        contentHash,
        metadata: {
          type: metadata.type,
          width: metadata.width,
          height: metadata.height,
          size: buffer.length
        },
        uploadAttemptedAt: claimTime,
        updatedAt: claimTime
      }
    });
    return { uploaded: false };
  });
  if (claim.uploaded) {
    return ok({ uploadId, fileId: claim.fileId, metadata: claim.metadata, reused: true });
  }

  const uploadResult = await cloud.uploadFile({
    cloudPath: initial.cloudPath,
    fileContent: buffer
  });
  const fileId = cleanString(
    uploadResult && uploadResult.fileID,
    MAX_IMAGE_FILE_ID_LENGTH,
    'fileId',
    true
  );
  if (cloudPathFromFileId(fileId) !== initial.cloudPath) {
    throw codedError('UPLOAD_NOT_AVAILABLE', 'Cloud storage returned an unexpected file path');
  }
  const uploadedAt = Date.now();
  const finalized = await db.runTransaction(async (transaction) => {
    const current = await getOptionalDocument(transaction, COLLECTIONS.uploads, uploadId);
    if (!current || current.ownerHash !== subjectHash) {
      throw codedError('UPLOAD_NOT_AVAILABLE', 'Upload session is invalid');
    }
    if (['uploaded', 'bound'].includes(current.status) && current.fileId) {
      if (current.fileId !== fileId || current.contentHash !== contentHash) {
        throw codedError('IDEMPOTENCY_CONFLICT', 'Upload result conflicts with stored session');
      }
      return current;
    }
    if (current.status !== 'uploading' || current.contentHash !== contentHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'Upload session state changed');
    }
    const patch = {
      status: 'uploaded',
      fileId,
      uploadedAt,
      updatedAt: uploadedAt,
      expiresAt: uploadedAt + UPLOADED_SESSION_TTL_MS
    };
    await transaction.collection(COLLECTIONS.uploads).doc(uploadId).update({ data: patch });
    return { ...current, ...patch };
  });
  return ok({ uploadId, fileId: finalized.fileId, metadata: finalized.metadata, reused: false });
}

async function listPosts(event, openid, isAdmin) {
  const center = event.center || {};
  const latitude = cleanCoordinate(center.latitude, -90, 90, 'center.latitude');
  const longitude = cleanCoordinate(center.longitude, -180, 180, 'center.longitude');
  const radiusMeters = Math.min(Math.max(Number(event.radiusMeters) || 5000, 100), 50000);
  const limit = Math.min(Math.max(Math.floor(Number(event.limit) || MAX_VISIBLE_POSTS), 1), MAX_VISIBLE_POSTS);
  const includeHidden = Boolean(event.includeHidden && isAdmin);
  const query = {
    retired: _.neq(true),
    retirementPending: _.neq(true)
  };
  if (!includeHidden) query.status = _.neq('hidden');
  const result = await db.collection(COLLECTIONS.posts)
    .aggregate()
    .geoNear({
      distanceField: 'distanceMeters',
      spherical: true,
      near: db.Geo.Point(longitude, latitude),
      maxDistance: radiusMeters,
      query
    })
    .limit(limit)
    .end();
  const posts = (result.list || [])
    .map(normalizePost)
    .filter((post) => includeHidden || post.status !== 'hidden')
    .map((post) => decorateForUser(post, openid));
  return ok({ posts, isAdmin, radiusMeters });
}

async function getPost(event, openid, isAdmin) {
  const post = await findPostById(event.id);
  return ok({
    post: isViewable(post, isAdmin) ? decorateForUser(post, openid) : null,
    isAdmin: Boolean(isAdmin)
  });
}

async function markerBaseline() {
  const existingCounter = await getOptionalDocument(db, COLLECTIONS.counters, MARKER_COUNTER_ID);
  const result = await db.collection(COLLECTIONS.posts)
    .orderBy('markerId', 'desc')
    .limit(1)
    .get();
  const latestPostValue = result.data && result.data[0]
    ? Number(result.data[0].markerId) || 0
    : 0;
  return Math.max(Number(existingCounter && existingCounter.value) || 0, latestPostValue);
}

async function createPost(event, openid, isAdmin, account) {
  const requestId = cleanRequestId(event.requestId);
  const input = normalizePostInput(event.input || {});
  const requestHash = payloadHash(input);
  const postId = deterministicId('post', [openid, requestId]);
  const existing = normalizePost(await getOptionalDocument(db, COLLECTIONS.posts, postId));
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another post payload');
    }
    return ok({ post: decorateForUser(existing, openid), reused: true });
  }
  await consumeRateLimit(openid, 'create');
  await checkTextContent(input.title, 'post title', openid);
  await checkTextContent(input.body, 'post body', openid);
  await checkTextContent(input.placeName, 'post place', openid);
  const subjectHash = ownerHash(openid);
  const inspectedUploads = [];
  for (const upload of input.imageUploads) {
    inspectedUploads.push(await inspectUploadedSession(upload, subjectHash, 'post'));
  }
  const now = Date.now();
  const expiresAt = resolveExpiry(input.expiry, now);
  const profile = profileFromAccount(account);
  const baseline = await markerBaseline();
  const transactionResult = await db.runTransaction(async (transaction) => {
    const current = normalizePost(await getOptionalDocument(transaction, COLLECTIONS.posts, postId));
    if (current) {
      if (current.requestHash !== requestHash) {
        throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another post payload');
      }
      return { post: current, reused: true };
    }
    const counter = await getOptionalDocument(transaction, COLLECTIONS.counters, MARKER_COUNTER_ID);
    const nextMarkerId = Math.max(Number(counter && counter.value) || 0, baseline) + 1;
    const post = {
      id: postId,
      markerId: nextMarkerId,
      title: input.title,
      body: input.body,
      imageUrls: inspectedUploads.map((item) => item.upload.fileId),
      imageUploadIds: inspectedUploads.map((item) => item.upload.uploadId),
      category: input.category,
      intent: input.intent,
      placeName: input.placeName,
      latitude: input.latitude,
      longitude: input.longitude,
      location: db.Geo.Point(input.longitude, input.latitude),
      status: 'active',
      confirmations: 0,
      lastConfirmedAt: 0,
      staleCount: 0,
      reportCount: 0,
      createdAt: now,
      expiresAt,
      expiryType: input.expiry.expiryType,
      closedAt: 0,
      statusChangedAt: now,
      publisherId: openid,
      publisher: profile.nickname,
      publisherAvatarUrl: profile.avatarUrl,
      publisherRole: isAdmin ? 'admin' : 'user',
      requestIdHash: sha256(requestId),
      requestHash,
      retired: false,
      retirementPending: false
    };
    for (const inspected of inspectedUploads) {
      const session = await getOptionalDocument(
        transaction,
        COLLECTIONS.uploads,
        inspected.upload.uploadId
      );
      validateUploadedSession(session, inspected.upload, subjectHash, 'post', now);
      await transaction.collection(COLLECTIONS.uploads).doc(inspected.upload.uploadId).update({
        data: bindUploadPatch(inspected.upload.fileId, 'post', postId, now)
      });
    }
    await transaction.collection(COLLECTIONS.counters).doc(MARKER_COUNTER_ID).set({
      data: { value: nextMarkerId, updatedAt: now }
    });
    await transaction.collection(COLLECTIONS.posts).doc(postId).set({ data: post });
    return { post: { _id: postId, ...post }, reused: false };
  });
  return ok({
    post: decorateForUser(transactionResult.post, openid),
    reused: transactionResult.reused
  });
}

async function reactToPost(event, openid, isAdmin) {
  const action = cleanEnum(event.reaction, ['confirm', 'stale', 'report'], 'reaction');
  await consumeRateLimit(openid, 'react');
  const located = await findPostById(event.id);
  if (!located || (!isAdmin && located.status === 'hidden')) {
    return fail('NOT_FOUND', 'Post not found');
  }
  const now = Date.now();
  const reactionId = deterministicId('reaction', [openid, located.id, action]);
  const transactionResult = await db.runTransaction(async (transaction) => {
    const postRef = transaction.collection(COLLECTIONS.posts).doc(located._id);
    const current = normalizePost(await getOptionalDocument(transaction, COLLECTIONS.posts, located._id));
    if (!current || current.retired === true || current.retirementPending === true) {
      throw codedError('NOT_FOUND', 'Post not found');
    }
    if (!isAdmin && current.status === 'hidden') throw codedError('NOT_FOUND', 'Post not found');
    const existingReaction = await getOptionalDocument(
      transaction,
      COLLECTIONS.reactions,
      reactionId
    );
    if (existingReaction) return { post: current, duplicate: true, reactedAt: 0 };
    if (!canInteract(current, now)) throw codedError('POST_CLOSED', 'Post is closed');

    const patch = {};
    if (action === 'confirm') {
      patch.confirmations = (Number(current.confirmations) || 0) + 1;
      patch.lastConfirmedAt = now;
    } else if (action === 'stale') {
      patch.staleCount = (Number(current.staleCount) || 0) + 1;
      if (patch.staleCount >= 3 && current.status !== 'hidden' && current.status !== 'resolved') {
        patch.status = 'stale';
        patch.statusChangedAt = now;
      }
    } else {
      patch.reportCount = (Number(current.reportCount) || 0) + 1;
      if (patch.reportCount >= 2 && current.status !== 'hidden') {
        patch.status = 'hidden';
        patch.closedAt = now;
        patch.statusChangedAt = now;
      }
    }

    await transaction.collection(COLLECTIONS.reactions).doc(reactionId).set({
      data: {
        actorHash: ownerHash(openid),
        postId: current.id,
        action,
        createdAt: now,
        retired: false
      }
    });
    await postRef.update({ data: patch });
    return { post: { ...current, ...patch }, duplicate: false, reactedAt: now };
  });
  return ok({
    post: isViewable(transactionResult.post, isAdmin)
      ? decorateForUser(transactionResult.post, openid)
      : null,
    duplicate: transactionResult.duplicate,
    reactedAt: transactionResult.reactedAt
  });
}

async function resolvePost(event, openid, isAdmin) {
  await consumeRateLimit(openid, 'resolve');
  const located = await findPostById(event.id);
  if (!located) return ok({ post: null });
  const now = Date.now();
  const updated = await db.runTransaction(async (transaction) => {
    const postRef = transaction.collection(COLLECTIONS.posts).doc(located._id);
    const current = normalizePost(await getOptionalDocument(transaction, COLLECTIONS.posts, located._id));
    if (!current || current.retired === true || current.retirementPending === true) return null;
    if (!isAdmin && current.publisherId !== openid) {
      throw codedError('FORBIDDEN', 'Only the publisher or an admin can close this post');
    }
    if (current.status === 'hidden' || current.status === 'resolved') return current;
    const patch = { status: 'resolved', closedAt: now, statusChangedAt: now };
    await postRef.update({ data: patch });
    return { ...current, ...patch };
  });
  return ok({ post: isViewable(updated, isAdmin) ? decorateForUser(updated, openid) : null });
}

async function hidePost(event, openid, isAdmin) {
  if (!isAdmin) throw codedError('FORBIDDEN', 'Only admins can hide posts');
  await consumeRateLimit(openid, 'hide');
  const located = await findPostById(event.id);
  if (!located) return ok({ post: null });
  const now = Date.now();
  const updated = await db.runTransaction(async (transaction) => {
    const postRef = transaction.collection(COLLECTIONS.posts).doc(located._id);
    const current = normalizePost(await getOptionalDocument(transaction, COLLECTIONS.posts, located._id));
    if (!current || current.retired === true || current.retirementPending === true) return null;
    if (current.status === 'hidden') return current;
    const patch = { status: 'hidden', closedAt: now, statusChangedAt: now };
    await postRef.update({ data: patch });
    return { ...current, ...patch };
  });
  return ok({ post: decorateForUser(updated, openid) });
}

async function listComments(event, openid, isAdmin) {
  const post = await findPostById(event.id);
  if (!isViewable(post, isAdmin)) return ok({ comments: [], isAdmin: Boolean(isAdmin) });
  const result = await db.collection(COLLECTIONS.comments)
    .where({ postId: post.id, status: 'visible', retired: _.neq(true) })
    .orderBy('createdAt', 'desc')
    .limit(MAX_COMMENTS_PER_POST)
    .get();
  const reporterKey = openid ? sha256(`comment-report:${openid}`) : '';
  const comments = (result.data || [])
    .map((comment) => decorateCommentForUser(comment, openid, {
      reportedByMe: Boolean(
        reporterKey
        && Array.isArray(comment.reporterKeys)
        && comment.reporterKeys.includes(reporterKey)
      )
    }))
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
  return ok({ comments, isAdmin: Boolean(isAdmin) });
}

async function createComment(event, openid, isAdmin, account) {
  const postId = cleanString(event.id, 80, 'id', true);
  const body = cleanString(event.body, MAX_COMMENT_LENGTH, 'body', true);
  const requestId = cleanRequestId(event.requestId);
  const requestHash = payloadHash({ postId, body });
  const commentId = deterministicId('comment', [openid, postId, requestId]);
  const existing = normalizeComment(await getOptionalDocument(db, COLLECTIONS.comments, commentId));
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another comment payload');
    }
    if (existing.retired === true) throw codedError('POST_CLOSED', 'Comment is retired');
    return ok({ comment: decorateCommentForUser(existing, openid), reused: true });
  }
  await consumeRateLimit(openid, 'createComment');
  const locatedPost = await findPostById(postId);
  if (!isViewable(locatedPost, isAdmin)) throw codedError('NOT_FOUND', 'Post not found');
  await checkTextContent(body, 'comment', openid);
  const profile = profileFromAccount(account);
  const now = Date.now();
  const transactionResult = await db.runTransaction(async (transaction) => {
    const currentComment = normalizeComment(
      await getOptionalDocument(transaction, COLLECTIONS.comments, commentId)
    );
    if (currentComment) {
      if (currentComment.requestHash !== requestHash) {
        throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another comment payload');
      }
      return { comment: currentComment, reused: true };
    }
    const currentPost = normalizePost(
      await getOptionalDocument(transaction, COLLECTIONS.posts, locatedPost._id)
    );
    if (!currentPost || (!isAdmin && currentPost.status === 'hidden')) {
      throw codedError('NOT_FOUND', 'Post not found');
    }
    if (!canInteract(currentPost, now)) throw codedError('POST_CLOSED', 'Post is closed');
    const comment = {
      id: commentId,
      postId: currentPost.id,
      body,
      status: 'visible',
      reportCount: 0,
      lastReportedAt: 0,
      lastReportReason: '',
      reporterKeys: [],
      authorId: openid,
      author: profile.nickname,
      authorAvatarUrl: profile.avatarUrl,
      authorRole: isAdmin ? 'admin' : 'user',
      createdAt: now,
      requestIdHash: sha256(requestId),
      requestHash,
      retired: false
    };
    await transaction.collection(COLLECTIONS.comments).doc(commentId).set({ data: comment });
    return { comment: { _id: commentId, ...comment }, reused: false };
  });
  return ok({
    comment: decorateCommentForUser(transactionResult.comment, openid),
    reused: transactionResult.reused
  });
}

async function reportComment(event, openid, isAdmin) {
  const reason = cleanEnum(event.reason, COMMENT_REPORT_REASONS, 'reason', 'other');
  await consumeRateLimit(openid, 'reportComment');
  const post = await findPostById(event.id);
  const comment = await findCommentById(event.commentId);
  if (!isViewable(post, isAdmin) || !comment || comment.postId !== post.id) {
    return ok({ comment: null, duplicate: false });
  }
  const now = Date.now();
  const reporterKey = sha256(`comment-report:${openid}`);
  const reactionId = deterministicId('reaction', [openid, comment.id, 'comment_report']);
  const transactionResult = await db.runTransaction(async (transaction) => {
    const currentPost = normalizePost(
      await getOptionalDocument(transaction, COLLECTIONS.posts, post._id)
    );
    const current = normalizeComment(
      await getOptionalDocument(transaction, COLLECTIONS.comments, comment._id)
    );
    if (
      !currentPost
      || !current
      || current.postId !== currentPost.id
      || current.retired === true
      || current.status === 'hidden'
    ) {
      return { comment: null, duplicate: false, reportedAt: 0 };
    }
    const existingReaction = await getOptionalDocument(
      transaction,
      COLLECTIONS.reactions,
      reactionId
    );
    if (existingReaction) return { comment: current, duplicate: true, reportedAt: 0 };
    if (!canInteract(currentPost, now)) throw codedError('POST_CLOSED', 'Post is closed');
    const reporterKeys = Array.isArray(current.reporterKeys)
      ? current.reporterKeys.filter((value) => typeof value === 'string')
      : [];
    const nextReporterKeys = reporterKeys.includes(reporterKey)
      ? reporterKeys
      : [...reporterKeys, reporterKey];
    const reportCount = Math.max((Number(current.reportCount) || 0) + 1, nextReporterKeys.length);
    const patch = {
      reporterKeys: nextReporterKeys,
      reportCount,
      lastReportedAt: now,
      lastReportReason: reason,
      status: reportCount >= COMMENT_REPORT_THRESHOLD ? 'hidden' : current.status,
      hiddenAt: reportCount >= COMMENT_REPORT_THRESHOLD ? now : Number(current.hiddenAt) || 0
    };
    await transaction.collection(COLLECTIONS.reactions).doc(reactionId).set({
      data: {
        actorHash: ownerHash(openid),
        postId: currentPost.id,
        commentId: current.id,
        action: 'comment_report',
        reason,
        createdAt: now,
        retired: false
      }
    });
    await transaction.collection(COLLECTIONS.comments).doc(comment._id).update({ data: patch });
    return { comment: { ...current, ...patch }, duplicate: false, reportedAt: now };
  });
  return ok({
    comment: decorateCommentForUser(transactionResult.comment, openid, { reportedByMe: true }),
    duplicate: transactionResult.duplicate,
    reportedAt: transactionResult.reportedAt
  });
}

async function hideComment(event, openid, isAdmin) {
  if (!isAdmin) throw codedError('FORBIDDEN', 'Only admins can hide comments');
  await consumeRateLimit(openid, 'hideComment');
  const post = await findPostById(event.id);
  const comment = await findCommentById(event.commentId);
  if (!post || !comment || comment.postId !== post.id) return ok({ comment: null });
  const now = Date.now();
  const updated = await db.runTransaction(async (transaction) => {
    const currentPost = normalizePost(
      await getOptionalDocument(transaction, COLLECTIONS.posts, post._id)
    );
    const current = normalizeComment(
      await getOptionalDocument(transaction, COLLECTIONS.comments, comment._id)
    );
    if (
      !currentPost
      || currentPost.retired === true
      || currentPost.retirementPending === true
      || !current
      || current.postId !== currentPost.id
      || current.retired === true
    ) {
      return null;
    }
    if (current.status === 'hidden') return current;
    const patch = { status: 'hidden', hiddenAt: now };
    await transaction.collection(COLLECTIONS.comments).doc(comment._id).update({ data: patch });
    return { ...current, ...patch };
  });
  return ok({ comment: decorateCommentForUser(updated, openid) });
}

async function listReportedComments(event, openid, isAdmin) {
  if (!isAdmin) throw codedError('FORBIDDEN', 'Only admins can list reported comments');
  await consumeRateLimit(openid, 'listReportedComments');
  const offset = Math.min(
    Math.floor(Math.max(Number(event.offset) || 0, 0)),
    MAX_REPORTED_COMMENTS - 1
  );
  const requestedLimit = Math.min(
    Math.max(Math.floor(Number(event.limit) || MAX_COMMENTS_PER_POST), 1),
    MAX_COMMENTS_PER_POST
  );
  const limit = Math.min(requestedLimit, MAX_REPORTED_COMMENTS - offset);
  const result = await db.collection(COLLECTIONS.comments)
    .where({ reportCount: _.gt(0), retired: _.neq(true) })
    .orderBy('lastReportedAt', 'desc')
    .skip(offset)
    .limit(limit)
    .get();
  const candidates = result.data || [];
  const parentChecks = await Promise.all(candidates.map((comment) => findPostById(comment.postId)));
  const comments = candidates
    .filter((comment, index) => Boolean(parentChecks[index]))
    .map((comment) => decorateCommentForUser(comment, openid, { includeModeration: true }))
    .filter(Boolean);
  return ok({
    comments,
    isAdmin: true,
    hasMore: candidates.length === limit && offset + candidates.length < MAX_REPORTED_COMMENTS,
    nextOffset: offset + candidates.length
  });
}

function normalizeFeedbackInput(input = {}) {
  const type = cleanEnum(input.type, FEEDBACK_TYPES, 'type', 'suggestion');
  const body = cleanString(input.body, MAX_FEEDBACK_BODY_LENGTH, 'body', true);
  const contact = cleanString(input.contact, MAX_FEEDBACK_CONTACT_LENGTH, 'contact');
  if (type === 'privacy' && !contact) {
    throw codedError('VALIDATION_FAILED', 'Privacy request contact is required');
  }
  return { type, body, contact };
}

async function createFeedback(event, openid, isAdmin) {
  const requestId = cleanRequestId(event.requestId);
  const input = normalizeFeedbackInput(event.input || {});
  const requestHash = payloadHash(input);
  const feedbackId = deterministicId('feedback', [openid, requestId]);
  const privacyRequest = input.type === 'privacy';
  const account = await authorizeAccount(openid, {
    allowWithoutConsent: privacyRequest,
    allowBlocked: privacyRequest
  });
  const existing = normalizeFeedback(
    await getOptionalDocument(db, COLLECTIONS.feedback, feedbackId)
  );
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another feedback payload');
    }
    return ok({ feedback: decorateFeedbackForUser(existing), reused: true });
  }
  await consumeRateLimit(openid, 'createFeedback');
  await checkTextContent(input.body, 'feedback body', openid);
  if (input.contact) await checkTextContent(input.contact, 'feedback contact', openid);
  const now = Date.now();
  const profile = profileFromAccount(account);
  const transactionResult = await db.runTransaction(async (transaction) => {
    const current = normalizeFeedback(
      await getOptionalDocument(transaction, COLLECTIONS.feedback, feedbackId)
    );
    if (current) {
      if (current.requestHash !== requestHash) {
        throw codedError('IDEMPOTENCY_CONFLICT', 'requestId was used with another feedback payload');
      }
      return { feedback: current, reused: true };
    }
    const feedback = {
      id: feedbackId,
      type: input.type,
      body: input.body,
      contact: input.contact,
      userHash: ownerHash(openid),
      nickname: profile.nickname,
      role: isAdmin ? 'admin' : 'user',
      status: 'open',
      privacyRequestStatus: privacyRequest ? 'received' : '',
      receivedAt: privacyRequest ? now : 0,
      createdAt: now,
      requestIdHash: sha256(requestId),
      requestHash,
      retired: false
    };
    await transaction.collection(COLLECTIONS.feedback).doc(feedbackId).set({ data: feedback });
    return { feedback: { _id: feedbackId, ...feedback }, reused: false };
  });
  return ok({
    feedback: decorateFeedbackForUser(transactionResult.feedback),
    reused: transactionResult.reused
  });
}

async function listFeedback(event, openid, isAdmin) {
  if (!isAdmin) throw codedError('FORBIDDEN', 'Only admins can list feedback');
  await consumeRateLimit(openid, 'listFeedback');
  const limit = Math.min(Math.max(Math.floor(Number(event.limit) || MAX_FEEDBACKS), 1), MAX_FEEDBACKS);
  const result = await db.collection(COLLECTIONS.feedback)
    .where({ retired: _.neq(true) })
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return ok({
    feedbacks: (result.data || []).map(decorateFeedbackForUser).filter(Boolean),
    isAdmin: true
  });
}

function cleanOpaqueIdentifier(value, maxLength, fieldName, required = false) {
  const text = cleanString(value, maxLength, fieldName, required);
  if (text && !/^[A-Za-z0-9._:-]+$/.test(text)) {
    throw codedError('VALIDATION_FAILED', `Invalid ${fieldName}`);
  }
  return text;
}

function cleanViralAttributionEvent(input = {}) {
  const now = Date.now();
  const eventTime = Number(input.event_time_ms) || now;
  if (Math.abs(eventTime - now) > 10 * 60 * 1000) {
    throw codedError('VALIDATION_FAILED', 'Invalid event time');
  }
  const appVersion = cleanString(input.app_version, 24, 'app_version');
  if (appVersion && !/^[A-Za-z0-9._+-]+$/.test(appVersion)) {
    throw codedError('VALIDATION_FAILED', 'Invalid app_version');
  }
  return {
    event_type: cleanEnum(input.event_type, VIRAL_EVENT_TYPES, 'event_type'),
    event_time_ms: Math.floor(eventTime),
    attribution_session_id: cleanOpaqueIdentifier(
      input.attribution_session_id,
      120,
      'attribution_session_id',
      true
    ),
    post_id: cleanOpaqueIdentifier(input.post_id, 80, 'post_id'),
    from: cleanEnum(input.from, ['share'], 'from', 'share'),
    entry_source: cleanEnum(input.entry_source, VIRAL_ENTRY_SOURCES, 'entry_source', 'share'),
    share_channel: cleanEnum(
      input.share_channel,
      VIRAL_SHARE_CHANNELS,
      'share_channel',
      'app_message'
    ),
    share_id: cleanOpaqueIdentifier(input.share_id, 80, 'share_id'),
    parent_share_id: cleanOpaqueIdentifier(input.parent_share_id, 80, 'parent_share_id'),
    share_depth: cleanEnum(input.share_depth, VIRAL_SHARE_DEPTHS, 'share_depth', '1'),
    conversion_action: cleanEnum(
      input.conversion_action,
      VIRAL_CONVERSION_ACTIONS,
      'conversion_action'
    ),
    action_result: cleanEnum(input.action_result, VIRAL_ACTION_RESULTS, 'action_result', 'success'),
    blocked_reason: cleanEnum(input.blocked_reason, VIRAL_BLOCKED_REASONS, 'blocked_reason'),
    distance_bucket: cleanEnum(
      input.distance_bucket,
      VIRAL_DISTANCE_BUCKETS,
      'distance_bucket'
    ),
    app_version: appVersion
  };
}

async function recordViralAttribution(event, openid) {
  const input = cleanViralAttributionEvent(event.event || {});
  await consumeRateLimit(openid, 'recordViralAttribution');
  let post = null;
  if (input.post_id) post = await findPostById(input.post_id);
  const isBlockedNotFound = input.event_type === 'share_detail_blocked'
    && input.blocked_reason === 'not_found';
  const requiresPost = [
    'share_detail_loaded',
    'share_confirm_success',
    'share_comment_success',
    'share_relay_intent',
    'share_relay_success'
  ].includes(input.event_type);
  if (requiresPost && (!post || post.status === 'hidden')) {
    throw codedError('VALIDATION_FAILED', 'Attribution post facts are invalid');
  }
  if (input.post_id && !post && !isBlockedNotFound) {
    throw codedError('VALIDATION_FAILED', 'Attribution post facts are invalid');
  }
  const attribution = {
    ...input,
    post_category: post ? post.category : '',
    post_status: post ? post.status : '',
    is_publisher: Boolean(post && post.publisherId === openid),
    user_id_hash: `u_hash_${ownerHash(openid).slice(0, 24)}`,
    recorded_at_ms: Date.now(),
    retired: false
  };
  // recorded_at_ms is server receipt metadata and changes on every retry. Keep
  // it out of the deterministic identity so a lost response cannot create a
  // duplicate attribution event.
  const eventId = deterministicId('viral', [openid, payloadHash(input)]);
  const existing = await getOptionalDocument(db, COLLECTIONS.viral, eventId);
  if (!existing) {
    await db.collection(COLLECTIONS.viral).doc(eventId).set({ data: attribution });
  }
  return ok({ recorded: true, duplicate: Boolean(existing) });
}

const ERROR_MESSAGES = Object.freeze({
  UNAUTHENTICATED: '缺少可信用户身份',
  CONSENT_REQUIRED: '请先同意当前版本的用户协议和隐私政策',
  ACCOUNT_BLOCKED: '当前账户已被限制使用',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  IDEMPOTENCY_CONFLICT: '同一请求编号不能用于不同内容',
  VALIDATION_FAILED: '提交的数据不符合要求',
  CONTENT_SECURITY: '内容包含不当信息，请修改后重试',
  CONTENT_SECURITY_UNAVAILABLE: '内容审核暂不可用，请稍后再试',
  IMAGE_INVALID: '图片文件不完整或已损坏',
  IMAGE_TOO_LARGE: '图片需小于1MB',
  IMAGE_TYPE_UNSUPPORTED: '仅支持真实的 JPG、JPEG 或 PNG 图片',
  IMAGE_DIMENSIONS_EXCEEDED: '图片短边不能超过750像素，长边不能超过1334像素',
  UPLOAD_NOT_AVAILABLE: '图片上传凭证无效、已过期或已使用',
  UPLOAD_STATE_INVALID: '头像资料状态异常，请联系处理',
  NOT_FOUND: '任务不存在',
  POST_CLOSED: '该任务已关闭，不能继续操作',
  FORBIDDEN: '无权执行该操作',
  MISSING_COLLECTION: '云端数据集合尚未配置',
  UNKNOWN_ACTION: '未知操作',
  INTERNAL_ERROR: '云端操作失败'
});

function errorResponse(error) {
  const code = error && error.code && ERROR_MESSAGES[error.code]
    ? error.code
    : 'INTERNAL_ERROR';
  return fail(code, ERROR_MESSAGES[code]);
}

function isPublicShareRead(event) {
  return event.publicShare === true && ['get', 'listComments'].includes(event.action);
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  let action = '';
  try {
    action = cleanString(event.action, 40, 'action');
    if (isPublicShareRead(event)) {
      if (!OPENID) throw codedError('UNAUTHENTICATED', 'Missing trusted user identity');
      await consumeRateLimit(
        OPENID,
        action === 'get' ? 'publicGet' : 'publicListComments'
      );
      if (action === 'get') return getPost(event, '', false);
      return listComments(event, '', false);
    }
    if (!OPENID) throw codedError('UNAUTHENTICATED', 'Missing trusted user identity');
    if (action === 'recordConsent') return recordConsent(event, OPENID);
    if (action === 'withdrawConsent') return withdrawConsent(OPENID);
    if (action === 'createFeedback') {
      return createFeedback(event, OPENID, false);
    }

    const account = await authorizeAccount(OPENID);
    const isAdmin = await isAdminOpenid(OPENID);
    if (action === 'updateProfile') return updateProfile(event, OPENID, account);
    if (action === 'prepareUpload') return prepareUpload(event, OPENID);
    if (action === 'uploadPreparedFile') return uploadPreparedFile(event, OPENID);
    if (action === 'list') {
      await consumeRateLimit(OPENID, 'list');
      return listPosts(event, OPENID, isAdmin);
    }
    if (action === 'get') {
      await consumeRateLimit(OPENID, 'get');
      return getPost(event, OPENID, isAdmin);
    }
    if (action === 'create') return createPost(event, OPENID, isAdmin, account);
    if (action === 'react') return reactToPost(event, OPENID, isAdmin);
    if (action === 'resolve') return resolvePost(event, OPENID, isAdmin);
    if (action === 'hide') return hidePost(event, OPENID, isAdmin);
    if (action === 'listComments') {
      await consumeRateLimit(OPENID, 'listComments');
      return listComments(event, OPENID, isAdmin);
    }
    if (action === 'createComment') return createComment(event, OPENID, isAdmin, account);
    if (action === 'reportComment') return reportComment(event, OPENID, isAdmin);
    if (action === 'hideComment') return hideComment(event, OPENID, isAdmin);
    if (action === 'listReportedComments') {
      return listReportedComments(event, OPENID, isAdmin);
    }
    if (action === 'listFeedback') return listFeedback(event, OPENID, isAdmin);
    if (action === 'recordViralAttribution') {
      return recordViralAttribution(event, OPENID);
    }
    throw codedError('UNKNOWN_ACTION', 'Unknown action');
  } catch (error) {
    if (isMissingCollectionError(error)) {
      return fail('MISSING_COLLECTION', ERROR_MESSAGES.MISSING_COLLECTION);
    }
    const response = errorResponse(error);
    if (response.code === 'INTERNAL_ERROR') {
      console.error('[postsV2] operation failed', {
        action,
        errorCode: error && (error.code || error.errCode || 'unknown')
      });
    }
    return response;
  }
};
