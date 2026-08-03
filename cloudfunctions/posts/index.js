const crypto = require('crypto');
const cloud = require('wx-server-sdk');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();
const _ = db.command;

const POSTS_COLLECTION = 'posts';
const ADMINS_COLLECTION = 'admins';
const REACTIONS_COLLECTION = 'post_reactions';
const COMMENTS_COLLECTION = 'post_comments';
const FEEDBACK_COLLECTION = 'feedback_items';
const VIRAL_ATTRIBUTION_COLLECTION = 'viral_attribution_events';
const MAX_VISIBLE_POSTS = 100;
const MAX_IMAGE_COUNT = 4;
const MAX_IMAGE_SIZE_BYTES = 1024 * 1024;
const MAX_IMAGE_URL_LENGTH = 500;
const MAX_COMMENTS_PER_POST = 50;
const MAX_REPORTED_COMMENTS = 500;
const MAX_COMMENT_LENGTH = 120;
const COMMENT_REPORT_THRESHOLD = 2;
const COMMENT_REPORT_REASONS = ['spam', 'inappropriate', 'advertising', 'abuse', 'other'];
const MAX_FEEDBACKS = 100;
const MAX_FEEDBACK_BODY_LENGTH = 500;
const MAX_FEEDBACK_CONTACT_LENGTH = 80;
const CLOSED_STATUSES = ['hidden', 'resolved'];
const CATEGORIES = ['check_in', 'lost_found', 'street_update', 'help_needed'];
const CONTENT_SECURITY_ERROR_CODE = 87014;
// Defense-in-depth keyword blacklist mirrored from utils/store.js. WeChat's
// msgSecCheck v2 is a contextual ML classifier and routinely passes isolated
// dictionary words (e.g. a bare "赌博"), so this pre-filter rejects obvious
// banned terms before deferring the nuanced judgment to msgSecCheck.
//
// HIGH-PRECISION policy: this is a naive substring match, so it only lists
// contraband / illegal-service terms whose mere presence is almost always a
// real violation. Behaviour words that legitimately appear in warnings, help
// requests, or education (赌博/诈骗/暴力/传销/色情/洗钱/假币/走私 …) are
// deliberately NOT here — e.g. "遭遇家庭暴力求助", "防诈骗预警", "反洗钱宣传",
// "警惕假币" are core content for a neighborhood app and would be wrongly
// blocked by substring matching. Those are left to msgSecCheck's contextual
// judgment, backed by report-based moderation and admin hide.
// Keep this list in sync with CONTENT_SECURITY_KEYWORDS in utils/store.js.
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
const CONTENT_SECURITY_SCENES = {
  'post title': 3,
  'post body': 3,
  comment: 2
};
const IMAGE_SECURITY_CONTENT_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png'
};
const LOST_FOUND_INTENTS = ['lost', 'found'];
const FEEDBACK_TYPES = ['suggestion', 'bug', 'content', 'privacy', 'other'];
const LONG_TERM_EXPIRY_HOURS = 24 * 365 * 10;
const EXPIRY_HOURS = [168, 720, LONG_TERM_EXPIRY_HOURS];
const HOUR_MS = 60 * 60 * 1000;
const CUSTOM_EXPIRY_MIN_OFFSET_MS = 30 * 60 * 1000;
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png'];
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
  '',
  'not_found',
  'hidden',
  'closed_post',
  'risk_post',
  'load_failed',
  'duplicate_action'
];
const VIRAL_SHARE_DEPTHS = ['1', '2', '2_plus'];

function ok(data = {}) {
  return { ok: true, data };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function isMissingCollectionError(error) {
  return error
    && (error.errCode === -502005 || String(error.errMsg || error.message || '').includes('ResourceNotFound'));
}

function isDuplicateError(error) {
  const message = String(error && (error.errMsg || error.message || ''));
  return message.includes('duplicate') || message.includes('Duplicate') || message.includes('already exists');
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

function cleanString(value, maxLength, fieldName, required = false) {
  const text = String(value || '').trim();
  if (required && !text) {
    const error = new Error(`${fieldName} is required`);
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  if (text.length > maxLength) {
    const error = new Error(`${fieldName} is too long`);
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return text;
}

function cleanCategory(value) {
  if (!CATEGORIES.includes(value)) {
    const error = new Error('Invalid category');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return value;
}

function cleanIntent(category, value) {
  if (category !== 'lost_found') {
    return '';
  }
  if (!LOST_FOUND_INTENTS.includes(value)) {
    const error = new Error('Invalid lost/found intent');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return value;
}

function cleanFeedbackType(value) {
  const type = String(value || FEEDBACK_TYPES[0]).trim();
  if (!FEEDBACK_TYPES.includes(type)) {
    const error = new Error('Invalid feedback type');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return type;
}

function cleanEnum(value, allowed, fieldName, fallback = '') {
  const text = String(value || fallback).trim();
  if (!allowed.includes(text)) {
    const error = new Error(`Invalid ${fieldName}`);
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return text;
}

function cleanExpiryHours(value) {
  const hours = Number(value);
  if (!EXPIRY_HOURS.includes(hours)) {
    const error = new Error('Invalid expiry');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return hours;
}

function cleanExpiresAt(input, now) {
  const expiresAt = Number(input.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0) {
    if (expiresAt < now + CUSTOM_EXPIRY_MIN_OFFSET_MS) {
      const error = new Error('Invalid expiry');
      error.code = 'VALIDATION_FAILED';
      throw error;
    }
    return Math.floor(expiresAt);
  }
  return now + cleanExpiryHours(input.expiryHours) * HOUR_MS;
}

function cleanExpiryType(input) {
  const expiresAt = Number(input.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0) {
    return '';
  }
  return Number(input.expiryHours) === LONG_TERM_EXPIRY_HOURS ? 'long_term' : '';
}

function cleanCoordinate(value, min, max, fieldName) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue < min || numberValue > max) {
    const error = new Error(`Invalid ${fieldName}`);
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return Number(numberValue.toFixed(6));
}

function cleanImageUrls(value) {
  const urls = Array.isArray(value) ? value : [];
  if (urls.length > MAX_IMAGE_COUNT) {
    const error = new Error('Too many images');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return urls
    .map((url) => String(url || '').trim())
    .filter((url) => url.startsWith('cloud://') && url.length <= MAX_IMAGE_URL_LENGTH);
}

function canTrustReact(post, now) {
  return post && !CLOSED_STATUSES.includes(post.status) && post.expiresAt > now;
}

function canComment(post, now) {
  return post && !CLOSED_STATUSES.includes(post.status) && post.expiresAt > now;
}

function isViewable(post, isAdmin) {
  return post && (isAdmin || post.status !== 'hidden');
}

function decorateForUser(post, openid) {
  const normalized = normalizePost(post);
  if (!normalized) {
    return null;
  }
  return {
    id: normalized.id,
    markerId: normalized.markerId,
    title: normalized.title,
    body: normalized.body,
    imageUrls: Array.isArray(normalized.imageUrls) ? normalized.imageUrls : [],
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
    publisher: normalized.publisher || '匿名用户',
    publisherAvatarUrl: normalized.publisherAvatarUrl || '',
    publisherRole: normalized.publisherRole || 'user',
    isMine: normalized.publisherId === openid
  };
}

function decorateCommentForUser(comment, openid, options = {}) {
  const normalized = normalizeComment(comment);
  if (!normalized) {
    return null;
  }
  const decorated = {
    id: normalized.id,
    postId: normalized.postId,
    body: normalized.body,
    status: normalized.status,
    author: normalized.author || '附近用户',
    authorAvatarUrl: normalized.authorAvatarUrl || '',
    authorRole: normalized.authorRole || 'user',
    createdAt: Number(normalized.createdAt) || 0,
    isMine: normalized.authorId === openid,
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
  if (!normalized) {
    return null;
  }
  return {
    id: normalized.id,
    type: normalized.type,
    body: normalized.body,
    contact: normalized.contact || '',
    nickname: normalized.nickname || '匿名用户',
    role: normalized.role || 'user',
    status: normalized.status || 'open',
    createdAt: Number(normalized.createdAt) || 0
  };
}

function hashId(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

function safeDocId(parts) {
  return `reaction_${hashId(parts.join(':'))}`;
}

function cleanUploadExtension(value) {
  const ext = String(value || '').toLowerCase().replace(/^\./, '');
  if (!IMAGE_EXTENSIONS.includes(ext)) {
    const error = new Error('Invalid image extension');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  return ext;
}

function contentSecurityError(scene) {
  const error = new Error(`Content security check failed for ${scene}`);
  error.code = 'CONTENT_SECURITY';
  return error;
}

function contentSecurityUnavailableError(scene) {
  const error = new Error(`Content security check unavailable for ${scene}`);
  error.code = 'CONTENT_SECURITY_UNAVAILABLE';
  return error;
}

function verifyTextSecurityResult(result, scene) {
  const errCode = Number(result && result.errCode);
  if (errCode === CONTENT_SECURITY_ERROR_CODE) {
    throw contentSecurityError(scene);
  }
  if (!result || errCode !== 0) {
    throw contentSecurityUnavailableError(scene);
  }
  const suggestion = result.result && result.result.suggest;
  if (suggestion === 'pass') {
    return;
  }
  if (suggestion === 'review' || suggestion === 'risky') {
    throw contentSecurityError(scene);
  }
  throw contentSecurityUnavailableError(scene);
}

function verifyImageSecurityResult(result) {
  const errCode = Number(result && result.errCode);
  if (errCode === CONTENT_SECURITY_ERROR_CODE) {
    throw contentSecurityError('image');
  }
  if (!result || errCode !== 0) {
    throw contentSecurityUnavailableError('image');
  }
}

async function checkTextContent(text, scene, openid) {
  if (!text) {
    return;
  }
  // Defense-in-depth: reject obvious banned keywords before deferring to the
  // ML classifier, which routinely passes isolated dictionary terms.
  const lower = String(text).toLowerCase();
  for (const keyword of CONTENT_SECURITY_KEYWORDS) {
    if (lower.includes(keyword.toLowerCase())) {
      throw contentSecurityError(scene);
    }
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
    console.warn('[posts] content security check error', {
      scene,
      message: error && (error.message || error.errMsg)
    });
    throw contentSecurityUnavailableError(scene);
  }
}

async function checkImageSecurity(fileId) {
  if (!fileId) {
    return;
  }
  if (!cloud.openapi || !cloud.openapi.security) {
    throw contentSecurityUnavailableError('image');
  }
  try {
    const downloadResult = await cloud.downloadFile({ fileID: fileId });
    const buffer = downloadResult && downloadResult.fileContent;
    if (!buffer || buffer.length === 0) {
      throw contentSecurityUnavailableError('image');
    }
    if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
      const error = new Error('Image exceeds content-security API size limit');
      error.code = 'IMAGE_TOO_LARGE';
      throw error;
    }
    const ext = String(fileId.split('.').pop() || '').toLowerCase();
    const contentType = IMAGE_SECURITY_CONTENT_TYPES[ext];
    if (!contentType) {
      const error = new Error('Unsupported image type');
      error.code = 'IMAGE_TYPE_UNSUPPORTED';
      throw error;
    }
    const result = await cloud.openapi.security.imgSecCheck({
      media: {
        contentType,
        value: buffer
      }
    });
    verifyImageSecurityResult(result);
  } catch (error) {
    if (Number(error && error.errCode) === CONTENT_SECURITY_ERROR_CODE) {
      throw contentSecurityError('image');
    }
    if (
      error
      && [
        'CONTENT_SECURITY',
        'CONTENT_SECURITY_UNAVAILABLE',
        'IMAGE_TOO_LARGE',
        'IMAGE_TYPE_UNSUPPORTED'
      ].includes(error.code)
    ) {
      throw error;
    }
    console.warn('[posts] image security check error', {
      fileId,
      message: error && (error.message || error.errMsg)
    });
    throw contentSecurityUnavailableError('image');
  }
}

async function isAdminOpenid(openid) {
  if (!openid) {
    return false;
  }
  try {
    const result = await db.collection(ADMINS_COLLECTION)
      .where({
        openid,
        role: 'admin',
        enabled: true
      })
      .limit(1)
      .get();
    return Boolean(result.data && result.data[0]);
  } catch (error) {
    if (isMissingCollectionError(error)) {
      return false;
    }
    throw error;
  }
}

async function findPostById(id) {
  const postId = cleanString(id, 80, 'id', true);
  // Archived (retired) records are never returned: reads treat them as missing
  // and every mutation path that resolves a post through here refuses to touch
  // them. _.neq(true) still matches legacy docs that predate the field.
  const result = await db.collection(POSTS_COLLECTION)
    .where({ id: postId, retired: _.neq(true) })
    .limit(1)
    .get();
  return normalizePost(result.data && result.data[0]);
}

async function nextMarkerId() {
  const result = await db.collection(POSTS_COLLECTION)
    .orderBy('markerId', 'desc')
    .limit(1)
    .get();
  const currentMax = result.data && result.data[0] ? Number(result.data[0].markerId) || 0 : 0;
  return currentMax + 1;
}

async function listPosts(event, openid, isAdmin) {
  const limit = Math.min(Math.max(Number(event.limit) || MAX_VISIBLE_POSTS, 1), MAX_VISIBLE_POSTS);
  const includeHidden = Boolean(event.includeHidden && isAdmin);
  const result = await db.collection(POSTS_COLLECTION)
    .where({ retired: _.neq(true) })
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  const posts = (result.data || [])
    .map(normalizePost)
    .filter((post) => includeHidden || post.status !== 'hidden')
    .map((post) => decorateForUser(post, openid));
  return ok({ posts, isAdmin });
}

async function getPost(event, openid, isAdmin) {
  const post = await findPostById(event.id);
  return ok({
    post: isViewable(post, isAdmin) ? decorateForUser(post, openid) : null,
    isAdmin
  });
}

async function createPost(event, openid, isAdmin) {
  const input = event.input || {};
  const now = Date.now();
  const category = cleanCategory(input.category);
  const title = cleanString(input.title, 32, 'title', true);
  const body = cleanString(input.body, 180, 'body', true);
  const imageUrls = cleanImageUrls(input.imageUrls);
  await checkTextContent(title, 'post title', openid);
  await checkTextContent(body, 'post body', openid);
  for (const fileId of imageUrls) {
    await checkImageSecurity(fileId);
  }
  const post = {
    id: `post_${now}_${hashId(`${openid}:${now}:${Math.random()}`).slice(0, 8)}`,
    markerId: await nextMarkerId(),
    title,
    body,
    imageUrls,
    category,
    intent: cleanIntent(category, input.intent),
    placeName: cleanString(input.placeName, 40, 'placeName') || '当前位置',
    latitude: cleanCoordinate(input.latitude, -90, 90, 'latitude'),
    longitude: cleanCoordinate(input.longitude, -180, 180, 'longitude'),
    status: 'active',
    confirmations: 0,
    lastConfirmedAt: 0,
    staleCount: 0,
    reportCount: 0,
    createdAt: now,
    expiresAt: cleanExpiresAt(input, now),
    expiryType: cleanExpiryType(input),
    publisherId: openid,
    publisher: cleanString(input.publisher, 32, 'publisher') || '匿名用户',
    publisherAvatarUrl: cleanString(input.publisherAvatarUrl, 500, 'publisherAvatarUrl'),
    publisherRole: isAdmin ? 'admin' : 'user'
  };
  await db.collection(POSTS_COLLECTION).add({ data: post });
  return ok({ post: decorateForUser(post, openid) });
}

async function rememberReaction(openid, postId, action, now) {
  const reactionId = safeDocId([openid, postId, action]);
  try {
    await db.collection(REACTIONS_COLLECTION).add({
      data: {
        _id: reactionId,
        openid,
        postId,
        action,
        createdAt: now
      }
    });
    return true;
  } catch (error) {
    if (isDuplicateError(error)) {
      return false;
    }
    throw error;
  }
}

async function applyReactionPatch(post, action, now) {
  if (action === 'confirm') {
    await db.collection(POSTS_COLLECTION)
      .where({ id: post.id })
      .update({
        data: {
          confirmations: _.inc(1),
          lastConfirmedAt: now
        }
      });
    return;
  }
  if (action === 'stale') {
    await db.collection(POSTS_COLLECTION)
      .where({ id: post.id })
      .update({ data: { staleCount: _.inc(1) } });
    const updated = await findPostById(post.id);
    if (updated && updated.staleCount >= 3 && !CLOSED_STATUSES.includes(updated.status)) {
      await db.collection(POSTS_COLLECTION)
        .where({ id: post.id })
        .update({ data: { status: 'stale' } });
    }
    return;
  }
  if (action === 'report') {
    await db.collection(POSTS_COLLECTION)
      .where({ id: post.id })
      .update({ data: { reportCount: _.inc(1) } });
    const updated = await findPostById(post.id);
    if (updated && updated.reportCount >= 2 && updated.status !== 'hidden') {
      await db.collection(POSTS_COLLECTION)
        .where({ id: post.id })
        .update({ data: { status: 'hidden' } });
    }
  }
}

async function reactToPost(event, openid, isAdmin) {
  const post = await findPostById(event.id);
  const action = cleanString(event.reaction, 16, 'reaction', true);
  if (!['confirm', 'stale', 'report'].includes(action)) {
    return fail('VALIDATION_FAILED', 'Invalid reaction');
  }
  const now = Date.now();
  if (!canTrustReact(post, now)) {
    return ok({
      post: isViewable(post, isAdmin) ? decorateForUser(post, openid) : null,
      duplicate: false
    });
  }
  const firstReaction = await rememberReaction(openid, post.id, action, now);
  if (firstReaction) {
    await applyReactionPatch(post, action, now);
  }
  const updated = await findPostById(post.id);
  return ok({
    post: isViewable(updated, isAdmin) ? decorateForUser(updated, openid) : null,
    duplicate: !firstReaction,
    reactedAt: firstReaction ? now : 0
  });
}

async function resolvePost(event, openid, isAdmin) {
  const now = Date.now();
  const post = await findPostById(event.id);
  if (!post) {
    return ok({ post: null });
  }
  if (!isAdmin && post.publisherId !== openid) {
    return fail('FORBIDDEN', 'Only the publisher or an admin can close this post');
  }
  if (canTrustReact(post, now)) {
    await db.collection(POSTS_COLLECTION)
      .where({ id: post.id })
      .update({ data: { status: 'resolved' } });
  }
  const updated = await findPostById(post.id);
  return ok({
    post: isViewable(updated, isAdmin) ? decorateForUser(updated, openid) : null
  });
}

async function hidePost(event, openid, isAdmin) {
  if (!isAdmin) {
    return fail('FORBIDDEN', 'Only admins can hide posts');
  }
  const post = await findPostById(event.id);
  if (!post) {
    return ok({ post: null });
  }
  await db.collection(POSTS_COLLECTION)
    .where({ id: post.id })
    .update({ data: { status: 'hidden' } });
  const updated = await findPostById(post.id);
  return ok({ post: decorateForUser(updated, openid) });
}

async function listComments(event, openid, isAdmin) {
  const post = await findPostById(event.id);
  if (!isViewable(post, isAdmin)) {
    return ok({ comments: [], isAdmin });
  }
  const result = await db.collection(COMMENTS_COLLECTION)
    .where({
      postId: post.id,
      status: 'visible',
      retired: _.neq(true)
    })
    .orderBy('createdAt', 'desc')
    .limit(MAX_COMMENTS_PER_POST)
    .get();
  const reporterKey = hashId(`comment-report:${openid}`);
  const comments = (result.data || [])
    .map((comment) => decorateCommentForUser(comment, openid, {
      reportedByMe: Array.isArray(comment.reporterKeys) && comment.reporterKeys.includes(reporterKey)
    }))
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
  return ok({ comments, isAdmin });
}

async function createComment(event, openid, isAdmin) {
  const now = Date.now();
  const post = await findPostById(event.id);
  if (!isViewable(post, isAdmin)) {
    return fail('NOT_FOUND', 'Post not found');
  }
  if (!canComment(post, now)) {
    return fail('POST_CLOSED', 'This post no longer accepts comments');
  }
  const body = cleanString(event.body, MAX_COMMENT_LENGTH, 'body', true);
  await checkTextContent(body, 'comment', openid);
  const comment = {
    id: `comment_${now}_${hashId(`${openid}:${post.id}:${now}:${Math.random()}`).slice(0, 8)}`,
    postId: post.id,
    body,
    status: 'visible',
    reportCount: 0,
    lastReportedAt: 0,
    lastReportReason: '',
    reporterKeys: [],
    authorId: openid,
    author: cleanString(event.author, 32, 'author') || '附近用户',
    authorAvatarUrl: cleanString(event.authorAvatarUrl, 500, 'authorAvatarUrl'),
    authorRole: isAdmin ? 'admin' : 'user',
    createdAt: now
  };
  await db.collection(COMMENTS_COLLECTION).add({ data: comment });
  return ok({ comment: decorateCommentForUser(comment, openid) });
}

async function findCommentById(commentId) {
  const id = cleanString(commentId, 120, 'commentId', true);
  const result = await db.collection(COMMENTS_COLLECTION)
    .where({ id, retired: _.neq(true) })
    .limit(1)
    .get();
  return normalizeComment(result.data && result.data[0]);
}

async function reportComment(event, openid, isAdmin) {
  const now = Date.now();
  const post = await findPostById(event.id);
  if (!isViewable(post, isAdmin)) {
    return fail('NOT_FOUND', 'Post not found');
  }
  const comment = await findCommentById(event.commentId);
  if (!comment || comment.postId !== post.id || comment.status === 'hidden') {
    return ok({ comment: null, duplicate: false });
  }
  const reason = cleanEnum(event.reason, COMMENT_REPORT_REASONS, 'reason', 'other');
  const reporterKey = hashId(`comment-report:${openid}`);
  const reactionId = safeDocId([openid, comment.id, 'comment_report']);
  const transactionResult = await db.runTransaction(async (transaction) => {
    const commentRef = transaction.collection(COMMENTS_COLLECTION).doc(comment._id);
    const snapshot = await commentRef.get();
    const current = normalizeComment(snapshot.data);
    if (!current || current.postId !== post.id || current.status === 'hidden') {
      return { comment: null, firstReport: false };
    }
    const reporterKeys = Array.isArray(current.reporterKeys)
      ? current.reporterKeys.filter((value) => typeof value === 'string')
      : [];
    const firstReport = !reporterKeys.includes(reporterKey);
    if (!firstReport) {
      return { comment: current, firstReport: false };
    }
    const nextReporterKeys = [...reporterKeys, reporterKey];
    const reportCount = Math.max(
      (Number(current.reportCount) || 0) + 1,
      nextReporterKeys.length
    );
    const updated = {
      ...current,
      reporterKeys: nextReporterKeys,
      reportCount,
      lastReportedAt: now,
      lastReportReason: reason,
      status: reportCount >= COMMENT_REPORT_THRESHOLD ? 'hidden' : current.status
    };
    await transaction.collection(REACTIONS_COLLECTION).doc(reactionId).set({
      data: {
        openid,
        postId: post.id,
        commentId: current.id,
        action: 'comment_report',
        reason,
        createdAt: now
      }
    });
    await commentRef.update({
      data: {
        reporterKeys: updated.reporterKeys,
        reportCount: updated.reportCount,
        lastReportedAt: updated.lastReportedAt,
        lastReportReason: updated.lastReportReason,
        status: updated.status
      }
    });
    return { comment: updated, firstReport: true };
  });
  return ok({
    comment: decorateCommentForUser(transactionResult.comment, openid, {
      reportedByMe: true
    }),
    duplicate: !transactionResult.firstReport,
    reportedAt: transactionResult.firstReport ? now : 0
  });
}

async function hideComment(event, openid, isAdmin) {
  if (!isAdmin) {
    return fail('FORBIDDEN', 'Only admins can hide comments');
  }
  const post = await findPostById(event.id);
  const comment = await findCommentById(event.commentId);
  if (!post || !comment || comment.postId !== post.id) {
    return ok({ comment: null });
  }
  await db.collection(COMMENTS_COLLECTION)
    .where({ id: comment.id })
    .update({ data: { status: 'hidden' } });
  const updated = await findCommentById(comment.id);
  return ok({ comment: decorateCommentForUser(updated, openid) });
}

async function listReportedComments(event, openid, isAdmin) {
  if (!isAdmin) {
    return fail('FORBIDDEN', 'Only admins can list reported comments');
  }
  const offset = Math.min(
    Math.floor(Math.max(Number(event.offset) || 0, 0)),
    MAX_REPORTED_COMMENTS - 1
  );
  const requestedLimit = Math.min(
    Math.max(Number(event.limit) || MAX_COMMENTS_PER_POST, 1),
    MAX_COMMENTS_PER_POST
  );
  const limit = Math.min(requestedLimit, MAX_REPORTED_COMMENTS - offset);
  const result = await db.collection(COMMENTS_COLLECTION)
    .where({
      reportCount: _.gt(0),
      retired: _.neq(true)
    })
    .orderBy('lastReportedAt', 'desc')
    .skip(offset)
    .limit(limit)
    .get();
  const comments = (result.data || [])
    .map((comment) => decorateCommentForUser(comment, openid, {
      includeModeration: true
    }))
    .filter(Boolean);
  return ok({
    comments,
    isAdmin,
    hasMore: comments.length === limit && offset + comments.length < MAX_REPORTED_COMMENTS,
    nextOffset: offset + comments.length
  });
}

async function createFeedback(event, openid, isAdmin) {
  const input = event.input || {};
  const now = Date.now();
  const type = cleanFeedbackType(input.type);
  const contact = cleanString(input.contact, MAX_FEEDBACK_CONTACT_LENGTH, 'contact');
  if (type === 'privacy' && !contact) {
    const error = new Error('Privacy request contact is required');
    error.code = 'VALIDATION_FAILED';
    throw error;
  }
  const feedback = {
    id: `feedback_${now}_${hashId(`${openid}:${now}:${Math.random()}`).slice(0, 8)}`,
    type,
    body: cleanString(input.body, MAX_FEEDBACK_BODY_LENGTH, 'body', true),
    contact,
    userId: openid,
    nickname: cleanString(input.nickname, 32, 'nickname') || '街区用户',
    role: isAdmin ? 'admin' : 'user',
    status: 'open',
    createdAt: now
  };
  await db.collection(FEEDBACK_COLLECTION).add({ data: feedback });
  return ok({ feedback: decorateFeedbackForUser(feedback) });
}

async function listFeedback(event, openid, isAdmin) {
  if (!isAdmin) {
    return fail('FORBIDDEN', 'Only admins can list feedback');
  }
  const limit = Math.min(Math.max(Number(event.limit) || MAX_FEEDBACKS, 1), MAX_FEEDBACKS);
  const result = await db.collection(FEEDBACK_COLLECTION)
    .where({ retired: _.neq(true) })
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  const feedbacks = (result.data || [])
    .map(decorateFeedbackForUser)
    .filter(Boolean);
  return ok({ feedbacks, isAdmin });
}

function cleanViralAttributionEvent(input, openid) {
  const eventTime = Number(input.event_time_ms) || Date.now();
  return {
    event_type: cleanEnum(input.event_type, VIRAL_EVENT_TYPES, 'event_type'),
    event_time_ms: eventTime,
    attribution_session_id: cleanString(input.attribution_session_id, 120, 'attribution_session_id', true),
    post_id: cleanString(input.post_id, 80, 'post_id'),
    post_category: cleanString(input.post_category, 32, 'post_category'),
    post_status: cleanString(input.post_status, 24, 'post_status'),
    from: cleanEnum(input.from, ['share'], 'from', 'share'),
    entry_source: cleanEnum(input.entry_source, VIRAL_ENTRY_SOURCES, 'entry_source', 'share'),
    share_channel: cleanEnum(input.share_channel, VIRAL_SHARE_CHANNELS, 'share_channel', 'app_message'),
    share_id: cleanString(input.share_id, 80, 'share_id'),
    parent_share_id: cleanString(input.parent_share_id, 80, 'parent_share_id'),
    share_depth: cleanEnum(input.share_depth, VIRAL_SHARE_DEPTHS, 'share_depth', '1'),
    conversion_action: cleanEnum(input.conversion_action, VIRAL_CONVERSION_ACTIONS, 'conversion_action'),
    action_result: cleanEnum(input.action_result, VIRAL_ACTION_RESULTS, 'action_result', 'success'),
    blocked_reason: cleanEnum(input.blocked_reason, VIRAL_BLOCKED_REASONS, 'blocked_reason'),
    is_publisher: Boolean(input.is_publisher),
    distance_bucket: cleanString(input.distance_bucket, 16, 'distance_bucket'),
    app_version: cleanString(input.app_version, 24, 'app_version'),
    user_id_hash: `u_hash_${hashId(openid).slice(0, 24)}`,
    recorded_at_ms: Date.now()
  };
}

async function recordViralAttribution(event, openid) {
  const input = event.event || {};
  const attributionEvent = cleanViralAttributionEvent(input, openid);
  await db.collection(VIRAL_ATTRIBUTION_COLLECTION).add({ data: attributionEvent });
  return ok({ recorded: true });
}

function prepareUpload(event) {
  const ext = cleanUploadExtension(event.ext);
  const index = Math.max(0, Math.min(Number(event.index) || 0, MAX_IMAGE_COUNT - 1));
  const nonce = crypto.randomBytes(16).toString('hex');
  return ok({
    cloudPath: `posts/${Date.now()}_${index}_${nonce}.${ext}`,
    maxImageCount: MAX_IMAGE_COUNT,
    maxImageSizeBytes: MAX_IMAGE_SIZE_BYTES,
    allowedExtensions: IMAGE_EXTENSIONS
  });
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) {
    return fail('UNAUTHENTICATED', 'Missing user identity');
  }
  try {
    const admin = await isAdminOpenid(OPENID);
    if (event.action === 'list') {
      return listPosts(event, OPENID, admin);
    }
    if (event.action === 'get') {
      return getPost(event, OPENID, admin);
    }
    if (event.action === 'create') {
      return createPost(event, OPENID, admin);
    }
    if (event.action === 'react') {
      return reactToPost(event, OPENID, admin);
    }
    if (event.action === 'resolve') {
      return resolvePost(event, OPENID, admin);
    }
    if (event.action === 'hide') {
      return hidePost(event, OPENID, admin);
    }
    if (event.action === 'listComments') {
      return listComments(event, OPENID, admin);
    }
    if (event.action === 'createComment') {
      return createComment(event, OPENID, admin);
    }
    if (event.action === 'reportComment') {
      return reportComment(event, OPENID, admin);
    }
    if (event.action === 'hideComment') {
      return hideComment(event, OPENID, admin);
    }
    if (event.action === 'listReportedComments') {
      return listReportedComments(event, OPENID, admin);
    }
    if (event.action === 'createFeedback') {
      return createFeedback(event, OPENID, admin);
    }
    if (event.action === 'listFeedback') {
      return listFeedback(event, OPENID, admin);
    }
    if (event.action === 'recordViralAttribution') {
      return recordViralAttribution(event, OPENID);
    }
    if (event.action === 'prepareUpload') {
      return prepareUpload(event);
    }
    return fail('UNKNOWN_ACTION', 'Unknown action');
  } catch (error) {
    if (isMissingCollectionError(error)) {
      return fail('MISSING_COLLECTION', 'Required CloudBase collection is missing');
    }
    if (error && error.code === 'CONTENT_SECURITY') {
      return fail('CONTENT_SECURITY', '内容包含不当信息，请修改后重试');
    }
    if (error && error.code === 'CONTENT_SECURITY_UNAVAILABLE') {
      return fail('CONTENT_SECURITY_UNAVAILABLE', '内容审核暂不可用，请稍后再试');
    }
    if (error && error.code === 'IMAGE_TOO_LARGE') {
      return fail('IMAGE_TOO_LARGE', '图片需小于1MB');
    }
    if (error && error.code === 'IMAGE_TYPE_UNSUPPORTED') {
      return fail('IMAGE_TYPE_UNSUPPORTED', '仅支持 JPG、JPEG 或 PNG 图片');
    }
    if (error && error.code === 'VALIDATION_FAILED') {
      return fail('VALIDATION_FAILED', 'Invalid post data');
    }
    console.error('[posts] failed', {
      action: event.action,
      message: error && (error.message || error.errMsg),
      code: error && error.errCode
    });
    return fail('INTERNAL_ERROR', 'Post operation failed');
  }
};
