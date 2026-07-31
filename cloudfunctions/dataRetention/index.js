const cloud = require('wx-server-sdk');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();
const _ = db.command;

// Collections (names mirror cloudfunctions/posts/index.js).
const POSTS_COLLECTION = 'posts';
const COMMENTS_COLLECTION = 'post_comments';
const REACTIONS_COLLECTION = 'post_reactions';
const FEEDBACK_COLLECTION = 'feedback_items';
const VIRAL_ATTRIBUTION_COLLECTION = 'viral_attribution_events';

const CLOSED_STATUSES = ['hidden', 'resolved'];

const DAY_MS = 24 * 60 * 60 * 1000;
// Retention windows. These MUST match the "存储与期限" section of the privacy
// policy (pages/privacy/privacy.wxml): the policy only promises automatic
// deletion because this scheduled function actually performs it.
const CONTENT_RETENTION_MS = 180 * DAY_MS; // tasks, comments, reactions, feedback
const LOG_RETENTION_MS = 90 * DAY_MS; // share-attribution / operational logs

// Bound a single run so a runaway query can never loop forever. 200 pages of
// 100 posts = 20k posts per day; the next daily sweep clears any remainder.
const MAX_POST_PAGES = 200;
const POST_PAGE_SIZE = 100;

// Delete every record matching a condition using the server-side batch remove,
// which (unlike the client SDK) is not capped at 20 records per call. Returns
// the number removed; never throws so one collection cannot abort the sweep.
async function removeWhere(collectionName, condition) {
  try {
    const result = await db.collection(collectionName).where(condition).remove();
    return (result && result.stats && result.stats.removed) || 0;
  } catch (error) {
    // A missing collection or transient error must not stop the other sweeps.
    console.error(`[retention] removeWhere failed for ${collectionName}:`, error && error.errMsg);
    return 0;
  }
}

// Delete expired/closed posts and cascade to their comments and reactions, so a
// task's child records live exactly as long as the task itself (never longer,
// never orphaned, and never deleted while the parent task is still active).
async function sweepPostsAndChildren(now) {
  const cutoff = now - CONTENT_RETENTION_MS;
  // Expired for the full retention window, OR closed (hidden/resolved) and older
  // than the window. Active, unexpired tasks are always retained.
  const postWhere = _.or([
    _.and([{ expiresAt: _.gt(0) }, { expiresAt: _.lt(cutoff) }]),
    _.and([{ status: _.in(CLOSED_STATUSES) }, { createdAt: _.lt(cutoff) }])
  ]);

  let removedPosts = 0;
  let removedComments = 0;
  let removedReactions = 0;

  for (let page = 0; page < MAX_POST_PAGES; page += 1) {
    const batch = await db.collection(POSTS_COLLECTION)
      .where(postWhere)
      .field({ _id: true, id: true })
      .limit(POST_PAGE_SIZE)
      .get();
    const docs = (batch && batch.data) || [];
    if (!docs.length) {
      break;
    }
    for (const doc of docs) {
      // Cascade first: if post deletion later fails, we would simply retry next
      // run; orphaned children are worse than a briefly childless post.
      if (doc.id) {
        removedComments += await removeWhere(COMMENTS_COLLECTION, { postId: doc.id });
        removedReactions += await removeWhere(REACTIONS_COLLECTION, { postId: doc.id });
      }
      try {
        await db.collection(POSTS_COLLECTION).doc(doc._id).remove();
        removedPosts += 1;
      } catch (error) {
        console.error('[retention] failed to remove post:', error && error.errMsg);
      }
    }
    if (docs.length < POST_PAGE_SIZE) {
      break;
    }
  }

  return { removedPosts, removedComments, removedReactions };
}

exports.main = async () => {
  const now = Date.now();
  const contentCutoff = now - CONTENT_RETENTION_MS;
  const logCutoff = now - LOG_RETENTION_MS;

  const posts = await sweepPostsAndChildren(now);
  // Feedback and rights requests carry user-supplied contact info, so they get a
  // bounded lifetime independent of any task.
  const removedFeedback = await removeWhere(FEEDBACK_COLLECTION, { createdAt: _.lt(contentCutoff) });
  // Share-attribution events are operational logs on the shorter window.
  const removedViral = await removeWhere(VIRAL_ATTRIBUTION_COLLECTION, {
    recorded_at_ms: _.lt(logCutoff)
  });

  // Summary counts only — never log record contents, openid, or contact info.
  const summary = {
    ranAt: now,
    contentRetentionDays: CONTENT_RETENTION_MS / DAY_MS,
    logRetentionDays: LOG_RETENTION_MS / DAY_MS,
    removedPosts: posts.removedPosts,
    removedComments: posts.removedComments,
    removedReactions: posts.removedReactions,
    removedFeedback,
    removedViral
  };
  console.log('[retention] sweep complete', JSON.stringify(summary));
  return summary;
};
