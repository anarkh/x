'use strict';

const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const COLLECTIONS = Object.freeze({
  posts: 'posts',
  comments: 'post_comments',
  reactions: 'post_reactions',
  feedback: 'feedback_items',
  viral: 'viral_attribution_events',
  accounts: 'user_accounts',
  uploads: 'upload_sessions',
  rateLimits: 'rate_limit_buckets'
});

const DAY_MS = 24 * 60 * 60 * 1000;
const CONTENT_RETENTION_MS = 180 * DAY_MS;
const LOG_RETENTION_MS = 90 * DAY_MS;
const CLOSED_STATUSES = ['hidden', 'resolved'];
const MAX_POSTS_PER_RUN = 100;
const MAX_UPLOADS_PER_RUN = 100;
const STORAGE_DELETE_BATCH_SIZE = 50;
const STORAGE_FILE_NONEXIST = -503003;
const UPLOAD_RECOVERY_GRACE_MS = 15 * 60 * 1000;
const SUPERSEDED_AVATAR_GRACE_MS = DAY_MS;
const UPLOAD_SESSION_STATUSES = ['prepared', 'rejected', 'uploading', 'uploaded'];
const EXPIRABLE_POST_STATUSES = ['active', 'stale', 'expired'];
const UPLOAD_ID_PATTERN = /^upload_[0-9a-f]{48}$/;
const ACCOUNT_ID_PATTERN = /^account_[0-9a-f]{48}$/;
const OWNER_HASH_PATTERN = /^[0-9a-f]{64}$/;
const REQUEST_HASH_PATTERN = /^[0-9a-f]{64}$/;
const MANAGED_UPLOAD_PATH_PATTERN = /^uploads\/(posts|avatars)\/(\d{13})_([0-3])_([0-9a-f]{36})\.(jpg|jpeg|png)$/;

function codedError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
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

function chunk(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function uniqueCloudFileIds(values) {
  const fileIds = Array.isArray(values) ? values : [];
  const cleaned = fileIds.map((value) => String(value || '').trim()).filter(Boolean);
  if (cleaned.some((value) => !value.startsWith('cloud://'))) {
    throw codedError('RETENTION_IMAGE_REFERENCE_INVALID', 'Post contains a non-cloud image reference');
  }
  return [...new Set(cleaned)];
}

function cloudPathFromFileId(fileId) {
  const value = String(fileId || '').trim();
  const match = value.match(/^cloud:\/\/[^/]+\/(.+)$/);
  if (!match || !match[1]) {
    throw codedError('RETENTION_IMAGE_REFERENCE_INVALID', 'Storage returned an invalid cloud file ID');
  }
  return match[1];
}

function validateExpiredUploadSession(session, now) {
  if (
    !session
    || !UPLOAD_ID_PATTERN.test(String(session._id || ''))
    || !OWNER_HASH_PATTERN.test(String(session.ownerHash || ''))
    || !REQUEST_HASH_PATTERN.test(String(session.requestHash || ''))
    || !UPLOAD_SESSION_STATUSES.includes(session.status)
  ) {
    throw codedError('RETENTION_UPLOAD_SESSION_INVALID', 'Upload session identity is invalid');
  }
  const createdAt = Number(session.createdAt);
  const expiresAt = Number(session.expiresAt);
  if (
    !Number.isSafeInteger(createdAt)
    || !Number.isSafeInteger(expiresAt)
    || createdAt <= 0
    || expiresAt <= createdAt
    || expiresAt > now - UPLOAD_RECOVERY_GRACE_MS
  ) {
    throw codedError('RETENTION_UPLOAD_NOT_EXPIRED', 'Upload session is not safely expired');
  }
  const path = String(session.cloudPath || '');
  const match = path.match(MANAGED_UPLOAD_PATH_PATTERN);
  const expectedDirectory = session.purpose === 'avatar' ? 'avatars' : 'posts';
  const maxIndex = session.purpose === 'avatar' ? 0 : 3;
  if (
    !['avatar', 'post'].includes(session.purpose)
    || !match
    || match[1] !== expectedDirectory
    || Number(match[2]) !== createdAt
    || Number(match[3]) !== Number(session.index)
    || Number(session.index) < 0
    || Number(session.index) > maxIndex
    || match[5] !== session.ext
  ) {
    throw codedError('RETENTION_UPLOAD_PATH_INVALID', 'Upload path is outside the managed random namespace');
  }
  if (session.fileId && cloudPathFromFileId(session.fileId) !== path) {
    throw codedError('RETENTION_UPLOAD_PATH_INVALID', 'Upload file ID does not match its managed path');
  }
  return path;
}

function validateSupersededAvatarSession(session, now) {
  if (
    !session
    || !UPLOAD_ID_PATTERN.test(String(session._id || ''))
    || !UPLOAD_ID_PATTERN.test(String(session.supersededByUploadId || ''))
    || session.supersededByUploadId === session._id
    || !ACCOUNT_ID_PATTERN.test(String(session.boundEntityId || ''))
    || !OWNER_HASH_PATTERN.test(String(session.ownerHash || ''))
    || !REQUEST_HASH_PATTERN.test(String(session.requestHash || ''))
    || session.status !== 'superseded'
    || session.purpose !== 'avatar'
    || session.boundEntityType !== 'account'
  ) {
    throw codedError('RETENTION_AVATAR_SESSION_INVALID', 'Superseded avatar session identity is invalid');
  }
  const createdAt = Number(session.createdAt);
  const boundAt = Number(session.boundAt);
  const supersededAt = Number(session.supersededAt);
  if (
    !Number.isSafeInteger(createdAt)
    || !Number.isSafeInteger(boundAt)
    || !Number.isSafeInteger(supersededAt)
    || createdAt <= 0
    || boundAt < createdAt
    || supersededAt < boundAt
    || Number(session.unboundAt) !== supersededAt
    || supersededAt > now - SUPERSEDED_AVATAR_GRACE_MS
  ) {
    throw codedError('RETENTION_AVATAR_NOT_READY', 'Superseded avatar is not ready for cleanup');
  }
  const path = String(session.cloudPath || '');
  const match = path.match(MANAGED_UPLOAD_PATH_PATTERN);
  if (
    !match
    || match[1] !== 'avatars'
    || Number(match[2]) !== createdAt
    || Number(match[3]) !== 0
    || Number(session.index) !== 0
    || match[5] !== session.ext
  ) {
    throw codedError('RETENTION_AVATAR_PATH_INVALID', 'Avatar path is outside the managed random namespace');
  }
  const fileId = String(session.fileId || '').trim();
  if (!fileId || cloudPathFromFileId(fileId) !== path) {
    throw codedError('RETENTION_AVATAR_PATH_INVALID', 'Avatar file ID does not match its managed path');
  }
  return fileId;
}

async function getUploadSession(sessionId) {
  try {
    const result = await db.collection(COLLECTIONS.uploads).doc(sessionId).get();
    return result && result.data ? result.data : null;
  } catch (error) {
    if (isMissingDocumentError(error)) return null;
    throw error;
  }
}

function deletionSucceeded(item) {
  const status = Number(item && item.status);
  const message = String(item && item.errMsg || '').toLowerCase();
  return status === 0
    || status === STORAGE_FILE_NONEXIST
    || message.includes('file not exists')
    || message.includes('file not exist');
}

async function deleteFilesStrict(fileIds) {
  const uniqueIds = [...new Set(fileIds.filter(Boolean))];
  for (const fileBatch of chunk(uniqueIds, STORAGE_DELETE_BATCH_SIZE)) {
    const result = await cloud.deleteFile({ fileList: fileBatch });
    const results = result && Array.isArray(result.fileList) ? result.fileList : [];
    if (results.length !== fileBatch.length || results.some((item) => !deletionSucceeded(item))) {
      throw codedError('RETENTION_STORAGE_DELETE_FAILED', 'One or more storage files were not deleted');
    }
  }
  return uniqueIds.length;
}

async function recoverUnknownUploadingFile(session, now) {
  const cloudPath = validateExpiredUploadSession(session, now);
  if (session.status !== 'uploading' || session.fileId) {
    throw codedError('RETENTION_UPLOAD_STATE_CHANGED', 'Upload session no longer needs recovery');
  }
  const uploadResult = await cloud.uploadFile({
    cloudPath,
    fileContent: Buffer.from('retention-cleanup-placeholder')
  });
  const fileId = String(uploadResult && uploadResult.fileID || '').trim();
  if (cloudPathFromFileId(fileId) !== cloudPath) {
    throw codedError('RETENTION_UPLOAD_PATH_INVALID', 'Recovery upload returned an unexpected file path');
  }
  await deleteFilesStrict([fileId]);
  return fileId;
}

async function hasDocumentMatching(collectionName, condition) {
  const result = await db.collection(collectionName).where(condition).limit(1).get();
  return Boolean(result && Array.isArray(result.data) && result.data.length > 0);
}

async function findSupersededAvatarReferences(fileId) {
  const [account, post, comment] = await Promise.all([
    hasDocumentMatching(COLLECTIONS.accounts, { avatarUrl: fileId }),
    hasDocumentMatching(COLLECTIONS.posts, {
      publisherAvatarUrl: fileId,
      retired: _.neq(true),
      retirementPending: _.neq(true)
    }),
    hasDocumentMatching(COLLECTIONS.comments, {
      authorAvatarUrl: fileId,
      status: 'visible',
      retired: _.neq(true)
    })
  ]);
  return { account, post, comment, any: account || post || comment };
}

async function retireWhereStrict(collectionName, condition, now) {
  const result = await db.collection(collectionName)
    .where(_.and([condition, { retired: _.neq(true) }]))
    .update({ data: { retired: true, retiredAt: now } });
  const remaining = await db.collection(collectionName)
    .where(_.and([condition, { retired: _.neq(true) }]))
    .count();
  if (Number(remaining && remaining.total) > 0) {
    throw codedError(
      'RETENTION_CHILD_REMAINING',
      `Collection ${collectionName} still has records pending retirement`
    );
  }
  return Number(result && result.stats && result.stats.updated) || 0;
}

async function deleteWhereStrict(collectionName, condition) {
  const result = await db.collection(collectionName).where(condition).remove();
  const remaining = await db.collection(collectionName).where(condition).count();
  if (Number(remaining && remaining.total) > 0) {
    throw codedError(
      'RETENTION_DELETE_REMAINING',
      `Collection ${collectionName} still has records pending deletion`
    );
  }
  return Number(result && result.stats && result.stats.removed) || 0;
}

async function markPostPending(post, now) {
  await db.collection(COLLECTIONS.posts).doc(post._id).update({
    data: {
      retirementPending: true,
      retirementStartedAt: Number(post.retirementStartedAt) || now,
      retirementLastFailedAt: 0,
      retirementLastErrorCode: ''
    }
  });
}

async function archivePostChildren(post, now) {
  if (!post.id) throw codedError('RETENTION_POST_INVALID', 'Post id is missing');
  const retiredComments = await retireWhereStrict(
    COLLECTIONS.comments,
    { postId: post.id },
    now
  );
  const retiredReactions = await retireWhereStrict(
    COLLECTIONS.reactions,
    { postId: post.id },
    now
  );
  return { retiredComments, retiredReactions };
}

async function markUploadSessionsDeleted(post, now) {
  const uploadIds = Array.isArray(post.imageUploadIds)
    ? [...new Set(post.imageUploadIds.map((value) => String(value || '').trim()).filter(Boolean))]
    : [];
  for (const uploadId of uploadIds) {
    try {
      await db.collection(COLLECTIONS.uploads).doc(uploadId).update({
        data: { status: 'deleted', deletedAt: now, updatedAt: now }
      });
    } catch (error) {
      if (isMissingDocumentError(error)) {
        throw codedError('RETENTION_UPLOAD_SESSION_MISSING', 'Bound upload session is missing');
      }
      throw error;
    }
  }
  return uploadIds.length;
}

async function archiveOnePost(post, now) {
  await markPostPending(post, now);
  const children = await archivePostChildren(post, now);
  const fileIds = uniqueCloudFileIds(post.imageUrls);
  const deletedImages = await deleteFilesStrict(fileIds);
  const deletedUploadSessions = await markUploadSessionsDeleted(post, now);
  await db.collection(COLLECTIONS.posts).doc(post._id).update({
    data: {
      retired: true,
      retiredAt: now,
      retirementPending: false,
      retirementCompletedAt: now,
      retirementLastFailedAt: 0,
      retirementLastErrorCode: ''
    }
  });
  return { ...children, deletedImages, deletedUploadSessions };
}

async function recordPostFailure(post, error, now) {
  const code = String(error && (error.code || error.errCode) || 'RETENTION_UNKNOWN').slice(0, 80);
  try {
    await db.collection(COLLECTIONS.posts).doc(post._id).update({
      data: {
        retirementPending: true,
        retirementAttemptCount: _.inc(1),
        retirementLastFailedAt: now,
        retirementLastErrorCode: code
      }
    });
  } catch (recordError) {
    throw codedError('RETENTION_FAILURE_RECORD_FAILED', 'Could not record retention failure');
  }
}

async function sweepPostsAndChildren(now) {
  const cutoff = now - CONTENT_RETENTION_MS;
  const eligible = _.and([
    { retired: _.neq(true) },
    _.or([
      { retirementPending: true },
      _.and([
        { status: _.in(EXPIRABLE_POST_STATUSES) },
        { expiresAt: _.gt(0) },
        { expiresAt: _.lt(cutoff) }
      ]),
      _.and([
        { status: _.in(CLOSED_STATUSES) },
        { closedAt: _.gt(0) },
        { closedAt: _.lt(cutoff) }
      ])
    ])
  ]);
  const result = await db.collection(COLLECTIONS.posts)
    .where(eligible)
    .limit(MAX_POSTS_PER_RUN)
    .get();
  const posts = result.data || [];
  const summary = {
    attemptedPosts: posts.length,
    retiredPosts: 0,
    retiredComments: 0,
    retiredReactions: 0,
    deletedImages: 0,
    deletedUploadSessions: 0,
    failedPosts: 0
  };
  for (const post of posts) {
    try {
      const archived = await archiveOnePost(post, now);
      summary.retiredPosts += 1;
      summary.retiredComments += archived.retiredComments;
      summary.retiredReactions += archived.retiredReactions;
      summary.deletedImages += archived.deletedImages;
      summary.deletedUploadSessions += archived.deletedUploadSessions;
    } catch (error) {
      summary.failedPosts += 1;
      await recordPostFailure(post, error, now);
    }
  }
  return summary;
}

async function sweepExpiredUploadSessions(now) {
  const result = await db.collection(COLLECTIONS.uploads)
    .where({
      status: _.in(UPLOAD_SESSION_STATUSES),
      expiresAt: _.lt(now - UPLOAD_RECOVERY_GRACE_MS)
    })
    .limit(MAX_UPLOADS_PER_RUN)
    .get();
  const sessions = result.data || [];
  let expiredSessions = 0;
  let deletedOrphanImages = 0;
  let failures = 0;
  for (const listedSession of sessions) {
    let session = listedSession;
    try {
      session = await getUploadSession(listedSession._id);
      if (!session || !UPLOAD_SESSION_STATUSES.includes(session.status)) continue;
      validateExpiredUploadSession(session, now);
      let recoveredUnknownUpload = false;
      if (session.status === 'uploading' && !session.fileId) {
        await recoverUnknownUploadingFile(session, now);
        deletedOrphanImages += 1;
        recoveredUnknownUpload = true;
      } else if (session.fileId) {
        deletedOrphanImages += await deleteFilesStrict([String(session.fileId)]);
      }
      await db.collection(COLLECTIONS.uploads).doc(session._id).update({
        data: {
          status: session.fileId || recoveredUnknownUpload ? 'deleted' : 'expired',
          cleanupState: recoveredUnknownUpload
            ? 'unknown_upload_overwritten_and_deleted'
            : session.fileId ? 'deleted' : 'file_id_not_registered',
          recoveredUnknownUpload,
          cleanedAt: now,
          updatedAt: now
        }
      });
      expiredSessions += 1;
    } catch (error) {
      failures += 1;
      try {
        await db.collection(COLLECTIONS.uploads).doc(session._id).update({
          data: {
            cleanupState: 'retry_required',
            cleanupAttemptCount: _.inc(1),
            cleanupLastFailedAt: now,
            cleanupLastErrorCode: String(error && (error.code || error.errCode) || 'unknown').slice(0, 80),
            updatedAt: now
          }
        });
      } catch (recordError) {
        throw codedError('RETENTION_FAILURE_RECORD_FAILED', 'Could not record upload cleanup failure');
      }
    }
  }
  return { expiredSessions, deletedOrphanImages, uploadCleanupFailures: failures };
}

async function sweepSupersededAvatars(now) {
  const result = await db.collection(COLLECTIONS.uploads)
    .where({
      status: 'superseded',
      updatedAt: _.lt(now - SUPERSEDED_AVATAR_GRACE_MS)
    })
    .limit(MAX_UPLOADS_PER_RUN)
    .get();
  const sessions = result.data || [];
  let deletedSupersededAvatars = 0;
  let retainedReferencedAvatars = 0;
  let avatarCleanupFailures = 0;
  for (const listedSession of sessions) {
    let session = listedSession;
    try {
      session = await getUploadSession(listedSession._id);
      if (!session || session.status !== 'superseded') continue;
      const fileId = validateSupersededAvatarSession(session, now);
      const references = await findSupersededAvatarReferences(fileId);
      if (references.any) {
        retainedReferencedAvatars += 1;
        await db.collection(COLLECTIONS.uploads).doc(session._id).update({
          data: {
            cleanupState: 'reference_retained',
            cleanupCheckedAt: now
          }
        });
        continue;
      }
      await deleteFilesStrict([fileId]);
      await db.collection(COLLECTIONS.uploads).doc(session._id).update({
        data: {
          status: 'deleted',
          cleanupState: 'superseded_avatar_deleted',
          cleanedAt: now,
          deletedAt: now,
          updatedAt: now
        }
      });
      deletedSupersededAvatars += 1;
    } catch (error) {
      avatarCleanupFailures += 1;
      try {
        await db.collection(COLLECTIONS.uploads).doc(session._id).update({
          data: {
            cleanupState: 'retry_required',
            cleanupAttemptCount: _.inc(1),
            cleanupLastFailedAt: now,
            cleanupLastErrorCode: String(error && (error.code || error.errCode) || 'unknown').slice(0, 80),
            updatedAt: now
          }
        });
      } catch (recordError) {
        throw codedError('RETENTION_FAILURE_RECORD_FAILED', 'Could not record avatar cleanup failure');
      }
    }
  }
  return {
    supersededAvatarsChecked: sessions.length,
    deletedSupersededAvatars,
    retainedReferencedAvatars,
    avatarCleanupFailures
  };
}

exports.main = async () => {
  const now = Date.now();
  const contentCutoff = now - CONTENT_RETENTION_MS;
  const logCutoff = now - LOG_RETENTION_MS;
  const posts = await sweepPostsAndChildren(now);
  const uploads = await sweepExpiredUploadSessions(now);
  const avatars = await sweepSupersededAvatars(now);
  const retiredFeedback = await retireWhereStrict(
    COLLECTIONS.feedback,
    { createdAt: _.lt(contentCutoff) },
    now
  );
  const retiredViral = await retireWhereStrict(
    COLLECTIONS.viral,
    { recorded_at_ms: _.lt(logCutoff) },
    now
  );
  const deletedRateLimitBuckets = await deleteWhereStrict(
    COLLECTIONS.rateLimits,
    { expiresAt: _.lt(now) }
  );
  const deletedTerminalUploadSessions = await deleteWhereStrict(
    COLLECTIONS.uploads,
    {
      status: _.in(['deleted', 'expired']),
      updatedAt: _.lt(logCutoff)
    }
  );
  const summary = {
    ranAt: now,
    contentRetentionDays: CONTENT_RETENTION_MS / DAY_MS,
    logRetentionDays: LOG_RETENTION_MS / DAY_MS,
    ...posts,
    ...uploads,
    ...avatars,
    retiredFeedback,
    retiredViral,
    deletedRateLimitBuckets,
    deletedTerminalUploadSessions
  };
  console.log('[dataRetentionV2] sweep complete', JSON.stringify(summary));
  if (
    posts.failedPosts > 0
    || uploads.uploadCleanupFailures > 0
    || avatars.avatarCleanupFailures > 0
  ) {
    throw codedError('RETENTION_SWEEP_FAILED', 'One or more retention items require retry');
  }
  return summary;
};
