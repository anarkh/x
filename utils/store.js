import mockPosts, { SHARE_DEMO_POST_ID, SHARE_DEMO_TTL_MS } from './mock-posts.js';
import config from './config.js';
import { distanceMeters } from './geo.js';
import { getCurrentUser, isAdmin } from './auth.js';
import { addDiagnostic } from './diagnostics.js';
import { ensureConsentSynced, hasLegalConsents } from './privacy.js';

const STORAGE_KEY = 'posts';
const REACTIONS_STORAGE_KEY = 'post_reactions';
const COMMENTS_STORAGE_KEY = 'post_comments';
const CLOSED_STATUSES = ['hidden', 'resolved'];
const POSTS_CACHE_TTL_MS = 8000;
const MAX_COMMENTS_PER_POST = 50;
const MAX_REPORTED_COMMENTS = 500;
const MAX_COMMENT_LENGTH = 120;
const COMMENT_REPORT_REASONS = ['spam', 'inappropriate', 'advertising', 'abuse', 'other'];
const HOUR_MS = 60 * 60 * 1000;
const CUSTOM_EXPIRY_MIN_OFFSET_MS = 30 * 60 * 1000;
const MAX_PREPARED_UPLOAD_BYTES = 1024 * 1024;
// Defense-in-depth keyword blacklist for the local (dev) fallback path. See the
// mirrored list and rationale in cloudfunctions/posts/index.js: HIGH-PRECISION
// only — contraband / illegal-service terms whose mere presence is almost
// always a real violation. Behaviour words that legitimately appear in
// warnings, help requests, or education (赌博/诈骗/暴力/传销/色情/洗钱 …) are
// intentionally excluded so a naive substring match never blocks core content
// like "遭遇家庭暴力求助" or "防诈骗预警". Keep in sync with the cloud function.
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
const SHARE_DEMO_MIN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SHARE_DEMO_CREATED_OFFSET_MS = 42 * 60 * 1000;
const SHARE_DEMO_CONFIRMED_OFFSET_MS = 18 * 60 * 1000;
let postsLoadPromise = null;
let postsCache = {
  data: null,
  expiresAt: 0,
  includeHidden: false,
  source: ''
};

function postsCacheSource(options = {}, allowExplicitSource = false) {
  if (allowExplicitSource && options.source) {
    return options.source;
  }
  if (options.localOnly) {
    return 'local';
  }
  return shouldUseCloud() ? 'cloud' : 'local';
}

function cachedPosts(options = {}) {
  const needsHidden = Boolean(options.includeHidden);
  const source = postsCacheSource(options);
  if (!postsCache.data || postsCache.expiresAt <= Date.now()) {
    return null;
  }
  if (postsCache.source !== source) {
    return null;
  }
  if (needsHidden && !postsCache.includeHidden) {
    return null;
  }
  return postsCache.data;
}

function rememberPosts(posts, options = {}) {
  postsCache = {
    data: Array.isArray(posts) ? posts : [],
    expiresAt: Date.now() + POSTS_CACHE_TTL_MS,
    includeHidden: Boolean(options.includeHidden),
    source: postsCacheSource(options, true)
  };
  return postsCache.data;
}

function rememberCloudPost(post) {
  if (!post || !postsCache.data || postsCache.source !== 'cloud') {
    return;
  }
  const existingIndex = postsCache.data.findIndex((item) => item.id === post.id);
  const nextData = existingIndex >= 0
    ? postsCache.data.map((item) => (item.id === post.id ? post : item))
    : [post, ...postsCache.data];
  postsCache = {
    ...postsCache,
    data: nextData.slice(0, config.maxVisiblePosts),
    expiresAt: Math.max(postsCache.expiresAt, Date.now() + POSTS_CACHE_TTL_MS)
  };
}

function removeCachedPost(id) {
  if (!postsCache.data || postsCache.source !== 'cloud') {
    return;
  }
  postsCache = {
    ...postsCache,
    data: postsCache.data.filter((post) => post.id !== id),
    expiresAt: Math.max(postsCache.expiresAt, Date.now() + POSTS_CACHE_TTL_MS)
  };
}

function shouldUseCloud() {
  let cloudReady = true;
  try {
    const app = getApp();
    cloudReady = !app || !app.globalData || app.globalData.cloudReady !== false;
  } catch (error) {
    cloudReady = true;
  }
  return Boolean(
    config.cloud
    && config.cloud.enabled
    && config.cloud.envId
    && wx.cloud
    && cloudReady
    && hasLegalConsents()
  );
}

function cloudConfigured() {
  return Boolean(config.cloud && config.cloud.enabled && config.cloud.envId);
}

function cloudAvailable() {
  let cloudReady = true;
  try {
    const app = getApp();
    cloudReady = !app || !app.globalData || app.globalData.cloudReady !== false;
  } catch (error) {
    cloudReady = true;
  }
  return Boolean(cloudConfigured() && wx.cloud && wx.cloud.callFunction && cloudReady);
}

function localMockEnabled() {
  return Boolean(!cloudConfigured() && config.development && config.development.useMockData);
}

export function isLocalMockMode() {
  return localMockEnabled();
}

function cloudError(code, message) {
  const error = new Error(message || 'Cloud post operation failed');
  error.code = code || 'CLOUD_POSTS_FAILED';
  return error;
}

function contentSecurityError(message) {
  const error = new Error(message || '内容包含不当信息，请修改后重试');
  error.code = 'CONTENT_SECURITY';
  return error;
}

function checkLocalTextContent(text, scene) {
  if (!text) {
    return;
  }
  const lower = String(text).toLowerCase();
  for (const keyword of CONTENT_SECURITY_KEYWORDS) {
    if (lower.includes(keyword.toLowerCase())) {
      throw contentSecurityError();
    }
  }
}

const MUTATING_CLOUD_ACTIONS = [
  'create',
  'react',
  'resolve',
  'hide',
  'createComment',
  'reportComment',
  'hideComment',
  'createFeedback',
  'recordViralAttribution',
  'prepareUpload',
  'uploadPreparedFile',
  'updateProfile'
];

function markCommitStatus(error, commitStatus, fallbackMessage = '云端请求失败') {
  const target = error instanceof Error
    ? error
    : cloudError(error && error.code, String(error && (error.errMsg || error.message) || fallbackMessage));
  target.commitStatus = commitStatus;
  return target;
}

async function callPostsFunction(action, data = {}) {
  let result = null;
  try {
    result = await wx.cloud.callFunction({
      name: config.cloud.functions.posts,
      data: {
        action,
        ...data
      }
    });
  } catch (error) {
    if (MUTATING_CLOUD_ACTIONS.indexOf(action) >= 0) {
      throw markCommitStatus(error, 'unknown');
    }
    throw error;
  }
  const payload = result && result.result && typeof result.result === 'object'
    ? result.result
    : {};
  if (payload.ok !== true) {
    const error = cloudError(payload.code, payload.message);
    error.commitStatus = payload.ok === false || MUTATING_CLOUD_ACTIONS.indexOf(action) < 0
      ? 'rejected'
      : 'unknown';
    if (payload.retryAfterMs) {
      error.retryAfterMs = Number(payload.retryAfterMs) || 0;
    }
    throw error;
  }
  return payload.data || {};
}

function shareDemoSeedPost() {
  return mockPosts.find((post) => post.id === SHARE_DEMO_POST_ID) || null;
}

function refreshShareDemoPost(post, seed) {
  const now = Date.now();
  const remainingTtl = Number(post.expiresAt) - now;
  if (post.status === 'active' && remainingTtl >= SHARE_DEMO_MIN_TTL_MS) {
    return post;
  }

  // This fixture powers the manual share route in project.private.config.json.
  // Keep it fresh even when local storage was seeded by an older run.
  return {
    ...post,
    ...seed,
    status: 'active',
    confirmations: Number(post.confirmations) || seed.confirmations,
    staleCount: 0,
    reportCount: 0,
    createdAt: now - SHARE_DEMO_CREATED_OFFSET_MS,
    lastConfirmedAt: now - SHARE_DEMO_CONFIRMED_OFFSET_MS,
    expiresAt: now + SHARE_DEMO_TTL_MS
  };
}

function ensureShareDemoPost(posts) {
  const seed = shareDemoSeedPost();
  if (!seed) {
    return { posts, changed: false };
  }
  const index = posts.findIndex((post) => post && post.id === SHARE_DEMO_POST_ID);
  if (index < 0) {
    return { posts: [refreshShareDemoPost(seed, seed), ...posts], changed: true };
  }
  const nextPost = refreshShareDemoPost(posts[index], seed);
  if (nextPost === posts[index]) {
    return { posts, changed: false };
  }
  const nextPosts = posts.slice();
  nextPosts[index] = nextPost;
  return { posts: nextPosts, changed: true };
}

function seedPosts() {
  const stored = wx.getStorageSync(STORAGE_KEY);
  if (Array.isArray(stored) && stored.length) {
    const ensured = localMockEnabled()
      ? ensureShareDemoPost(stored)
      : { posts: stored, changed: false };
    if (ensured.changed) {
      wx.setStorageSync(STORAGE_KEY, ensured.posts);
    }
    return ensured.posts;
  }
  if (!localMockEnabled()) {
    return [];
  }
  wx.setStorageSync(STORAGE_KEY, mockPosts);
  return mockPosts;
}

function savePosts(posts) {
  wx.setStorageSync(STORAGE_KEY, posts);
  rememberPosts(posts, { includeHidden: true, source: 'local' });
}

function localPostById(id) {
  return seedPosts().find((post) => post.id === id) || null;
}

function updateLocalPost(id, data) {
  const posts = seedPosts().map((post) => (
    post.id === id ? { ...post, ...data } : post
  ));
  savePosts(posts);
}

function normalizePost(post) {
  if (!post) {
    return null;
  }
  const normalized = {
    ...post,
    id: post.id || post._id
  };
  return {
    ...normalized,
    isMine: Boolean(normalized.isMine || normalized.publisherId === currentUserId())
  };
}

function normalizeComment(comment) {
  if (!comment) {
    return null;
  }
  const normalized = {
    ...comment,
    id: comment.id || comment._id,
    body: String(comment.body || '').trim(),
    author: String(comment.author || '附近用户').trim() || '附近用户',
    authorAvatarUrl: comment.authorAvatarUrl || '',
    authorRole: comment.authorRole || 'user',
    createdAt: Number(comment.createdAt) || 0,
    status: comment.status || 'visible',
    reportCount: Number(comment.reportCount) || 0,
    lastReportedAt: Number(comment.lastReportedAt) || 0,
    lastReportReason: COMMENT_REPORT_REASONS.includes(comment.lastReportReason)
      ? comment.lastReportReason
      : ''
  };
  if (!normalized.id || !normalized.postId || !normalized.body) {
    return null;
  }
  return {
    ...normalized,
    isMine: Boolean(normalized.isMine || normalized.authorId === currentUserId()),
    reportedByMe: Boolean(normalized.reportedByMe || hasReportedComment(normalized.id))
  };
}

async function fetchPosts(center, options = {}) {
  if (!cloudConfigured()) {
    return seedPosts();
  }
  if (!cloudAvailable()) {
    throw cloudError('CLOUD_UNAVAILABLE', '附近信息暂时无法连接，请稍后重试');
  }
  if (!hasLegalConsents()) {
    throw cloudError('CONSENT_REQUIRED', '同意当前协议和隐私政策后可查看附近任务');
  }
  await ensureConsentSynced();
  const data = await callPostsFunction('list', {
    center: center && Number.isFinite(Number(center.latitude)) && Number.isFinite(Number(center.longitude))
      ? {
          latitude: Number(center.latitude),
          longitude: Number(center.longitude)
        }
      : null,
    radiusMeters: config.nearbyRadiusMeters,
    includeHidden: Boolean(options.includeHidden),
    limit: config.maxVisiblePosts
  });
  return (data.posts || []).map(normalizePost).filter(Boolean);
}

async function loadPosts(center, options = {}) {
  if (options.localOnly) {
    if (cloudConfigured()) {
      throw cloudError('LOCAL_DATA_DISABLED', '生产环境不允许使用本地示例任务');
    }
    if (!options.force) {
      const cached = cachedPosts(options);
      if (cached) {
        return cached;
      }
    }
    return rememberPosts(seedPosts(), { includeHidden: true, source: 'local' });
  }

  if (!options.force) {
    const cached = cachedPosts(options);
    if (cached) {
      return cached;
    }
    if (postsLoadPromise && !options.includeHidden) {
      return postsLoadPromise;
    }
  }

  const source = postsCacheSource(options);
  postsLoadPromise = fetchPosts(center, options)
    .then((posts) => {
      postsLoadPromise = null;
      return rememberPosts(posts, {
        includeHidden: Boolean(options.includeHidden),
        source
      });
    })
    .catch((error) => {
      postsLoadPromise = null;
      addDiagnostic('store.loadPosts', error);
      throw error;
    });
  return postsLoadPromise;
}

async function findPost(id, options = {}) {
  const postId = String(id || '').trim();
  if (!postId) {
    return null;
  }
  if (!cloudConfigured()) {
    return localPostById(postId);
  }
  if (!cloudAvailable()) {
    throw cloudError('CLOUD_UNAVAILABLE', '任务暂时无法加载，请稍后重试');
  }
  if (!options.publicShare) {
    if (!hasLegalConsents()) {
      throw cloudError('CONSENT_REQUIRED', '同意当前协议和隐私政策后可查看任务');
    }
    await ensureConsentSynced();
  }
  // A public share must always be re-authorized by the V2 backend. Reusing an
  // admin/includeHidden cache here could expose content that is no longer
  // public after moderation or retention.
  if (!options.publicShare) {
    const cached = cachedPosts({ includeHidden: true }) || cachedPosts();
    const cachedPost = cached ? cached.find((post) => post.id === postId) : null;
    if (cachedPost) {
      return cachedPost;
    }
  }
  const data = await callPostsFunction('get', {
    id: postId,
    publicShare: Boolean(options.publicShare)
  });
  return normalizePost(data.post);
}

function loadReactionMap() {
  const stored = wx.getStorageSync(REACTIONS_STORAGE_KEY);
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

function saveReactionMap(reactions) {
  wx.setStorageSync(REACTIONS_STORAGE_KEY, reactions);
}

function currentUserId() {
  return getCurrentUser().id;
}

function reactionKey(id, action) {
  return `${currentUserId()}:${id}:${action}`;
}

function rememberReaction(id, action, now) {
  const reactions = loadReactionMap();
  reactions[reactionKey(id, action)] = now;
  saveReactionMap(reactions);
}

function authRequiredError() {
  const error = new Error('Login is required.');
  error.code = 'AUTH_REQUIRED';
  return error;
}

function validationError(message) {
  const error = new Error(message);
  error.code = 'VALIDATION_FAILED';
  return error;
}

function requireRequestId(request) {
  const requestId = String(request && request.requestId || '').trim();
  if (!requestId) {
    throw validationError('请求标识缺失，请重新提交');
  }
  return requestId;
}

function resolveExpiresAt(input, now) {
  const expiresAt = Number(input.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0) {
    if (expiresAt < now + CUSTOM_EXPIRY_MIN_OFFSET_MS) {
      throw validationError('自定义有效期需至少晚于当前30分钟');
    }
    return Math.floor(expiresAt);
  }

  const expiryHours = Number(input.expiryHours);
  const allowedHours = config.expiryOptions
    .map((option) => Number(option.value))
    .filter(Number.isFinite);
  if (allowedHours.indexOf(expiryHours) < 0) {
    throw validationError('请选择有效期');
  }
  return now + expiryHours * HOUR_MS;
}

function resolveExpiryType(input) {
  const expiresAt = Number(input.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0) {
    return '';
  }
  return Number(input.expiryHours) === config.longTermExpiryHours ? 'long_term' : '';
}

function postClosedError() {
  const error = new Error('当前任务已关闭，暂不能评论');
  error.code = 'POST_CLOSED';
  return error;
}

function forbiddenError(message) {
  const error = new Error(message || '没有权限执行此操作');
  error.code = 'FORBIDDEN';
  return error;
}

function canResolveLocalPost(post, user) {
  return Boolean(post && user && (isAdmin(user) || post.publisherId === user.id));
}

function cleanCommentBody(body) {
  const text = String(body || '').trim();
  if (!text) {
    throw validationError('评论不能为空');
  }
  if (text.length > MAX_COMMENT_LENGTH) {
    throw validationError(`评论不能超过${MAX_COMMENT_LENGTH}字`);
  }
  return text;
}

function derivePost(post, now, center) {
  const isExpired = post.expiresAt <= now;
  const status = isExpired && CLOSED_STATUSES.indexOf(post.status) < 0 ? 'expired' : post.status;
  return {
    ...post,
    status,
    distance: center ? distanceMeters(center, post) : null
  };
}

function canTrustReact(post, now) {
  return CLOSED_STATUSES.indexOf(post.status) < 0 && post.expiresAt > now;
}

function canCommentOnPost(post, now) {
  return post && CLOSED_STATUSES.indexOf(post.status) < 0 && post.expiresAt > now;
}

function statusRank(status) {
  const ranks = {
    active: 0,
    stale: 0,
    resolved: 1,
    expired: 2
  };
  return ranks[status] === undefined ? 3 : ranks[status];
}

function viewablePost(post, center = config.defaultCenter) {
  if (!post) {
    return null;
  }
  const derived = derivePost(post, Date.now(), center);
  return isAdmin(getCurrentUser()) || derived.status !== 'hidden' ? derived : null;
}

async function sortedDerivedPosts(center, options = {}) {
  const now = Date.now();
  const posts = await loadPosts(center, options);
  const sourcePosts = options.includeHidden
    ? posts
    : posts.filter((post) => post.status !== 'hidden');
  return sourcePosts
    .map((post) => derivePost(post, now, center))
    .sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.createdAt - a.createdAt);
}

export async function listAllPosts(center = config.defaultCenter) {
  const posts = await sortedDerivedPosts(center, { includeHidden: true });
  return posts.slice(0, config.maxVisiblePosts);
}

export async function listPosts(center = config.defaultCenter, options = {}) {
  // Hidden posts are an admin-only surface; callers cannot opt normal lists into them.
  const posts = await sortedDerivedPosts(center, { ...options, includeHidden: false });
  return posts.slice(0, config.maxVisiblePosts);
}

export async function getPost(id, options = {}) {
  const post = await findPost(id, options);
  const hasCenter = options.center
    && Number.isFinite(Number(options.center.latitude))
    && Number.isFinite(Number(options.center.longitude));
  return viewablePost(post, hasCenter ? options.center : null);
}

export async function createPost(input, request) {
  const user = getCurrentUser();
  if (user.isGuest) {
    throw authRequiredError();
  }

  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
    }
    await ensureConsentSynced();
    const requestId = requireRequestId(request);
    try {
      const data = await callPostsFunction('create', {
        requestId,
        input: {
          title: input.title,
          body: input.body,
          category: input.category,
          intent: input.intent,
          placeName: input.placeName,
          latitude: input.latitude,
          longitude: input.longitude,
          expiryHours: input.expiryHours,
          expiresAt: input.expiresAt,
          expiryType: input.expiryType,
          imageUploads: Array.isArray(input.imageUploads) ? input.imageUploads : []
        }
      });
      const post = normalizePost(data.post);
      if (!post) {
        throw markCommitStatus(
          cloudError('CLOUD_REQUIRED', '任务提交结果无法确认，请使用原内容重试'),
          'unknown'
        );
      }
      rememberCloudPost(post);
      return post;
    } catch (error) {
      throw error;
    }
  }

  const posts = await loadPosts(config.defaultCenter);
  const markerId = posts.reduce((max, post) => Math.max(max, Number(post.markerId) || 0), 0) + 1;
  const now = Date.now();
  checkLocalTextContent(input.title, 'post title');
  checkLocalTextContent(input.body, 'post body');
  const post = {
    id: `post_${now}`,
    markerId,
    title: input.title.trim(),
    body: input.body.trim(),
    imageUrls: Array.isArray(input.imageUrls) ? input.imageUrls.filter(Boolean) : [],
    category: input.category,
    intent: input.category === 'lost_found' ? input.intent : '',
    placeName: (input.placeName || '').trim() || '当前位置',
    latitude: Number(input.latitude),
    longitude: Number(input.longitude),
    status: 'active',
    confirmations: 0,
    lastConfirmedAt: 0,
    staleCount: 0,
    reportCount: 0,
    createdAt: now,
    expiresAt: resolveExpiresAt(input, now),
    expiryType: resolveExpiryType(input),
    publisherId: user.id,
    publisher: String(input.publisher || user.nickname || '匿名用户').trim(),
    publisherAvatarUrl: user.avatarUrl || '',
    publisherRole: user.role || 'user',
    isMine: true
  };
  savePosts([post, ...posts]);
  return post;
}

export function listMyReactions() {
  const reactions = loadReactionMap();
  const prefix = `${currentUserId()}:`;
  return Object.keys(reactions)
    .filter((key) => key.startsWith(prefix))
    .map((key) => {
      const value = key.slice(prefix.length);
      const segments = value.split(':');
      const action = segments.pop();
      return {
        id: segments.join(':'),
        action,
        reactedAt: reactions[key]
      };
    })
    .filter((item) => item.id && item.action)
    .sort((a, b) => b.reactedAt - a.reactedAt);
}

export function hasReactedToPost(id, action) {
  const reactions = loadReactionMap();
  return Boolean(reactions[reactionKey(id, action)]);
}

function loadLocalComments() {
  const stored = wx.getStorageSync(COMMENTS_STORAGE_KEY);
  return Array.isArray(stored) ? stored : [];
}

function saveLocalComments(comments) {
  wx.setStorageSync(COMMENTS_STORAGE_KEY, comments);
}

export async function listPostComments(id, options = {}) {
  const postId = String(id || '').trim();
  if (!postId) {
    return [];
  }

  if (cloudConfigured()) {
    if (!cloudAvailable()) {
      throw cloudError('CLOUD_UNAVAILABLE', '评论暂时无法加载，请稍后重试');
    }
    if (!options.publicShare) {
      if (!hasLegalConsents()) {
        throw cloudError('CONSENT_REQUIRED', '同意当前协议和隐私政策后可查看评论');
      }
      await ensureConsentSynced();
    }
    const data = await callPostsFunction('listComments', {
      id: postId,
      publicShare: Boolean(options.publicShare)
    });
    return (data.comments || [])
      .map(normalizeComment)
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_COMMENTS_PER_POST);
  }

  return loadLocalComments()
    .filter((comment) => comment.postId === postId && comment.status !== 'hidden')
    .map(normalizeComment)
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_COMMENTS_PER_POST);
}

export async function createPostComment(id, body, request) {
  const user = getCurrentUser();
  if (user.isGuest) {
    throw authRequiredError();
  }
  const postId = String(id || '').trim();
  const text = cleanCommentBody(body);

  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('createComment', {
      id: postId,
      body: text,
      requestId: requireRequestId(request)
    });
    const comment = normalizeComment(data.comment);
    if (comment) {
      return comment;
    }
    throw markCommitStatus(
      cloudError('CLOUD_REQUIRED', '评论提交结果无法确认，请使用原内容重试'),
      'unknown'
    );
  }

  const now = Date.now();
  const post = await findPost(postId);
  if (!canCommentOnPost(post, now)) {
    throw postClosedError();
  }
  checkLocalTextContent(text, 'comment');
  const comment = {
    id: `comment_${now}`,
    postId,
    body: text,
    status: 'visible',
    reportCount: 0,
    lastReportedAt: 0,
    lastReportReason: '',
    authorId: user.id,
    author: user.nickname || '附近用户',
    authorAvatarUrl: user.avatarUrl || '',
    authorRole: user.role || 'user',
    createdAt: now
  };
  saveLocalComments([comment, ...loadLocalComments()]);
  return normalizeComment(comment);
}

export async function reactToPost(id, action) {
  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('react', {
      id,
      reaction: action
    });
    const post = normalizePost(data.post);
    if (data.reactedAt || data.duplicate) {
      rememberReaction(id, action, data.reactedAt || Date.now());
    }
    if (post) {
      rememberCloudPost(post);
    } else {
      removeCachedPost(id);
    }
    return post ? viewablePost(post) : null;
  }

  const now = Date.now();
  if (hasReactedToPost(id, action)) {
    return getPost(id);
  }
  const post = await findPost(id);
  if (hasReactedToPost(id, action)) {
    return viewablePost(post);
  }
  if (!post || !canTrustReact(post, now)) {
    return viewablePost(post);
  }
  let patch = {};
  if (action === 'confirm') {
    patch = { confirmations: post.confirmations + 1, lastConfirmedAt: now };
  } else if (action === 'stale') {
    const staleCount = post.staleCount + 1;
    patch = { staleCount, status: staleCount >= 3 ? 'stale' : post.status };
  } else if (action === 'report') {
    const reportCount = post.reportCount + 1;
    patch = { reportCount, status: reportCount >= 2 ? 'hidden' : post.status };
  } else {
    return getPost(id);
  }
  updateLocalPost(id, patch);
  rememberReaction(id, action, now);
  return viewablePost({ ...post, ...patch });
}

export async function resolvePost(id) {
  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('resolve', { id });
    const post = normalizePost(data.post);
    if (post) {
      rememberCloudPost(post);
    }
    return post ? viewablePost(post) : null;
  }

  const now = Date.now();
  const post = await findPost(id);
  const user = getCurrentUser();
  if (post && !canResolveLocalPost(post, user)) {
    throw forbiddenError('只有发布者或管理员可关闭');
  }
  let patch = null;
  if (post && canTrustReact(post, now)) {
    patch = { status: 'resolved' };
    updateLocalPost(id, patch);
  }
  return viewablePost(patch ? { ...post, ...patch } : post);
}

export async function hidePost(id) {
  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('hide', { id });
    const post = normalizePost(data.post);
    if (post) {
      rememberCloudPost(post);
    } else {
      removeCachedPost(id);
    }
    return;
  }
  updateLocalPost(id, { status: 'hidden' });
}

function updateLocalComment(commentId, data) {
  const comments = loadLocalComments().map((comment) => (
    comment.id === commentId ? { ...comment, ...data } : comment
  ));
  saveLocalComments(comments);
}

function commentReportReactionKey(commentId) {
  return `${currentUserId()}:${commentId}:comment_report`;
}

export function hasReportedComment(commentId) {
  const reactions = loadReactionMap();
  return Boolean(reactions[commentReportReactionKey(commentId)]);
}

function rememberCommentReport(commentId, now) {
  const reactions = loadReactionMap();
  reactions[commentReportReactionKey(commentId)] = now;
  saveReactionMap(reactions);
}

export async function reportComment(postId, commentId, reason) {
  const user = getCurrentUser();
  if (user.isGuest) {
    throw authRequiredError();
  }
  const cleanPostId = String(postId || '').trim();
  const cleanCommentId = String(commentId || '').trim();
  const requestedReason = String(reason || 'other').trim();
  const cleanReason = COMMENT_REPORT_REASONS.includes(requestedReason) ? requestedReason : 'other';

  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CLOUD_REQUIRED', '举报通道暂不可用，请稍后再试');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('reportComment', {
      id: cleanPostId,
      commentId: cleanCommentId,
      reason: cleanReason
    });
    if (data.reportedAt || data.duplicate) {
      rememberCommentReport(cleanCommentId, data.reportedAt || Date.now());
    }
    const comment = normalizeComment(data.comment);
    if (comment) {
      updateLocalComment(cleanCommentId, {
        status: comment.status,
        reportCount: comment.reportCount,
        lastReportedAt: comment.lastReportedAt,
        lastReportReason: comment.lastReportReason
      });
    }
    return comment;
  }

  if (hasReportedComment(cleanCommentId)) {
    return null;
  }
  const comments = loadLocalComments();
  const comment = comments.find((item) => item.id === cleanCommentId);
  if (!comment || comment.postId !== cleanPostId || comment.status === 'hidden') {
    return null;
  }
  const now = Date.now();
  const reportCount = (Number(comment.reportCount) || 0) + 1;
  const status = reportCount >= 2 ? 'hidden' : (comment.status || 'visible');
  updateLocalComment(cleanCommentId, {
    reportCount,
    status,
    lastReportedAt: now,
    lastReportReason: cleanReason
  });
  rememberCommentReport(cleanCommentId, now);
  return normalizeComment({
    ...comment,
    reportCount,
    status,
    lastReportedAt: now,
    lastReportReason: cleanReason
  });
}

export async function hideComment(postId, commentId) {
  const user = getCurrentUser();
  if (user.isGuest) {
    throw authRequiredError();
  }
  const cleanPostId = String(postId || '').trim();
  const cleanCommentId = String(commentId || '').trim();

  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CLOUD_REQUIRED', '评论处置通道暂不可用，请稍后再试');
    }
    await ensureConsentSynced();
    const data = await callPostsFunction('hideComment', {
      id: cleanPostId,
      commentId: cleanCommentId
    });
    const comment = normalizeComment(data.comment);
    if (comment) {
      updateLocalComment(cleanCommentId, { status: comment.status });
    }
    return comment;
  }

  if (!isAdmin(user)) {
    throw forbiddenError('仅管理员可隐藏评论');
  }
  const localComment = loadLocalComments().find((item) => item.id === cleanCommentId);
  if (!localComment || localComment.postId !== cleanPostId) {
    return null;
  }
  updateLocalComment(cleanCommentId, { status: 'hidden' });
  const updated = loadLocalComments().find((item) => item.id === cleanCommentId);
  return normalizeComment(updated);
}

export async function listReportedComments() {
  if (!isAdmin(getCurrentUser())) {
    throw forbiddenError('仅管理员可查看被举报评论');
  }
  if (cloudConfigured()) {
    if (!shouldUseCloud()) {
      throw cloudError('CLOUD_REQUIRED', '评论审核队列暂不可用，请稍后再试');
    }
    await ensureConsentSynced();
    const comments = [];
    let offset = 0;
    while (comments.length < MAX_REPORTED_COMMENTS) {
      const data = await callPostsFunction('listReportedComments', {
        offset,
        limit: MAX_COMMENTS_PER_POST
      });
      const page = (data.comments || [])
        .map(normalizeComment)
        .filter(Boolean);
      comments.push(...page);
      if (!data.hasMore || !page.length) {
        break;
      }
      offset = Number(data.nextOffset) || offset + page.length;
    }
    return comments
      .slice(0, MAX_REPORTED_COMMENTS)
      .sort((a, b) => (b.lastReportedAt || 0) - (a.lastReportedAt || 0));
  }

  return loadLocalComments()
    .filter((comment) => Number(comment.reportCount) > 0)
    .map(normalizeComment)
    .filter(Boolean)
    .sort((a, b) => (b.lastReportedAt || 0) - (a.lastReportedAt || 0));
}

async function prepareImageUpload(purpose, ext, index, requestId) {
  if (!cloudConfigured()) {
    return null;
  }
  if (!shouldUseCloud()) {
    throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
  }
  await ensureConsentSynced();
  const data = await callPostsFunction('prepareUpload', {
    purpose,
    ext,
    index,
    requestId
  });
  if (!data.uploadId || !data.cloudPath) {
    throw markCommitStatus(
      cloudError('UPLOAD_PREPARE_FAILED', '上传准备结果无法确认，请稍后重试'),
      'unknown'
    );
  }
  return {
    uploadId: data.uploadId,
    cloudPath: data.cloudPath
  };
}

export function preparePostImageUpload(ext, index, requestId) {
  return prepareImageUpload('post', ext, index, requestId);
}

export function prepareAvatarUpload(ext, requestId) {
  return prepareImageUpload('avatar', ext, 0, requestId);
}

function readLocalFileBase64(filePath) {
  return new Promise((resolve, reject) => {
    if (!wx.getFileSystemManager) {
      const error = cloudError('FILE_READ_UNAVAILABLE', '当前微信版本无法读取待上传图片');
      error.commitStatus = 'rejected';
      reject(error);
      return;
    }
    const fileSystem = wx.getFileSystemManager();
    if (!fileSystem || typeof fileSystem.readFile !== 'function') {
      const error = cloudError('FILE_READ_UNAVAILABLE', '当前微信版本无法读取待上传图片');
      error.commitStatus = 'rejected';
      reject(error);
      return;
    }
    fileSystem.readFile({
      filePath,
      encoding: 'base64',
      success: (result) => resolve(String(result && result.data || '')),
      fail: (cause) => {
        const error = cloudError('FILE_READ_FAILED', '图片读取失败，请重新选择');
        error.cause = cause;
        error.commitStatus = 'rejected';
        reject(error);
      }
    });
  });
}

function decodedBase64Size(contentBase64) {
  const source = String(contentBase64 || '').replace(/\s/g, '');
  if (!source) {
    return 0;
  }
  const padding = source.endsWith('==') ? 2 : (source.endsWith('=') ? 1 : 0);
  return Math.floor(source.length * 3 / 4) - padding;
}

// Storage remains READONLY for the mini program. The V2 function validates the
// prepared session, file signature, dimensions and content before writing the
// object, then returns the only fileID the client may attach to an entity.
export async function uploadPreparedLocalFile(uploadId, filePath) {
  const cleanUploadId = String(uploadId || '').trim();
  if (!cleanUploadId) {
    throw validationError('上传会话缺失，请重新选择图片');
  }
  const contentBase64 = await readLocalFileBase64(filePath);
  const byteSize = decodedBase64Size(contentBase64);
  if (!byteSize || byteSize > MAX_PREPARED_UPLOAD_BYTES) {
    const error = cloudError('IMAGE_TOO_LARGE', '图片需小于1MB');
    error.commitStatus = 'rejected';
    throw error;
  }
  const data = await callPostsFunction('uploadPreparedFile', {
    uploadId: cleanUploadId,
    contentBase64
  });
  const fileId = String(data.fileId || '').trim();
  if (!fileId || fileId.indexOf('cloud://') !== 0) {
    throw markCommitStatus(
      cloudError('IMAGE_UPLOAD_FAILED', '图片上传结果无法确认，请使用原图片重试'),
      'unknown'
    );
  }
  return fileId;
}

export async function updateCloudProfile(input = {}) {
  if (!cloudConfigured()) {
    return {
      nickname: String(input.nickname || '').trim(),
      avatarUrl: input.avatarUpload && input.avatarUpload.fileId
        ? input.avatarUpload.fileId
        : ''
    };
  }
  if (!shouldUseCloud()) {
    throw cloudError('CONSENT_REQUIRED', '请先同意当前协议和隐私政策');
  }
  await ensureConsentSynced();
  const profilePatch = {};
  if (input.nickname !== undefined) {
    profilePatch.nickname = String(input.nickname || '').trim();
  }
  if (input.avatarUpload) {
    profilePatch.avatarUpload = input.avatarUpload;
  }
  const data = await callPostsFunction('updateProfile', profilePatch);
  if (!data.profile) {
    throw markCommitStatus(
      cloudError('PROFILE_UPDATE_FAILED', '资料保存结果无法确认，请使用原内容重试'),
      'unknown'
    );
  }
  return data.profile;
}
