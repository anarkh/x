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
// policy (pages/privacy/privacy.wxml): the policy only promises that expired
// data stops being shown because this scheduled function actually archives it.
const CONTENT_RETENTION_MS = 180 * DAY_MS; // tasks, comments, reactions, feedback
const LOG_RETENTION_MS = 90 * DAY_MS; // share-attribution / operational logs

// IMPORTANT (project rule): user data is NEVER physically or proactively
// deleted. This sweep only sets a `retired` marker and stops the data from
// being shown / returned by business queries; the records remain in the
// database. Do NOT introduce any physical-delete call on a user collection.

// Bound a single run so a runaway query can never loop forever. 200 pages of
// 100 posts = 20k posts per day; the next daily sweep archives any remainder.
const MAX_POST_PAGES = 200;
const POST_PAGE_SIZE = 100;

// Archive every not-yet-retired record matching a condition by setting the
// marker via a server-side batch update (not capped at 20 like the client
// SDK). Returns the number archived; never throws so one collection cannot
// abort the whole sweep.
async function retireWhere(collectionName, condition, now) {
  try {
    const result = await db.collection(collectionName)
      .where(_.and([condition, { retired: _.neq(true) }]))
      .update({ data: { retired: true, retiredAt: now } });
    return (result && result.stats && result.stats.updated) || 0;
  } catch (error) {
    // A missing collection or transient error must not stop the other sweeps.
    console.error(`[retention] retireWhere failed for ${collectionName}:`, error && error.errMsg);
    return 0;
  }
}

// Archive expired/closed posts and cascade the marker to their comments and
// reactions, so a task's child records are hidden exactly when the task is
// (never shown after the task is archived, never orphaned, and never touched
// while the parent task is still active). Nothing is deleted.
async function sweepPostsAndChildren(now) {
  const cutoff = now - CONTENT_RETENTION_MS;
  // Expired for the full retention window, OR closed (hidden/resolved) and older
  // than the window. Active, unexpired tasks are always retained and shown.
  const postWhere = _.and([
    { retired: _.neq(true) },
    _.or([
      _.and([{ expiresAt: _.gt(0) }, { expiresAt: _.lt(cutoff) }]),
      _.and([{ status: _.in(CLOSED_STATUSES) }, { createdAt: _.lt(cutoff) }])
    ])
  ]);

  let retiredPosts = 0;
  let retiredComments = 0;
  let retiredReactions = 0;

  for (let page = 0; page < MAX_POST_PAGES; page += 1) {
    // Each pass re-queries not-yet-retired matches; marking advances the window,
    // so no skip/offset is needed.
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
      if (doc.id) {
        retiredComments += await retireWhere(COMMENTS_COLLECTION, { postId: doc.id }, now);
        retiredReactions += await retireWhere(REACTIONS_COLLECTION, { postId: doc.id }, now);
      }
      try {
        await db.collection(POSTS_COLLECTION)
          .doc(doc._id)
          .update({ data: { retired: true, retiredAt: now } });
        retiredPosts += 1;
      } catch (error) {
        console.error('[retention] failed to retire post:', error && error.errMsg);
      }
    }
    if (docs.length < POST_PAGE_SIZE) {
      break;
    }
  }

  return { retiredPosts, retiredComments, retiredReactions };
}

exports.main = async () => {
  const now = Date.now();
  const contentCutoff = now - CONTENT_RETENTION_MS;
  const logCutoff = now - LOG_RETENTION_MS;

  const posts = await sweepPostsAndChildren(now);
  // Feedback and rights requests carry user-supplied contact info, so they get a
  // bounded visible lifetime independent of any task (archived, not deleted).
  const retiredFeedback = await retireWhere(FEEDBACK_COLLECTION, { createdAt: _.lt(contentCutoff) }, now);
  // Share-attribution events are operational logs on the shorter window.
  const retiredViral = await retireWhere(
    VIRAL_ATTRIBUTION_COLLECTION,
    { recorded_at_ms: _.lt(logCutoff) },
    now
  );

  // Summary counts only — never log record contents, openid, or contact info.
  const summary = {
    ranAt: now,
    contentRetentionDays: CONTENT_RETENTION_MS / DAY_MS,
    logRetentionDays: LOG_RETENTION_MS / DAY_MS,
    retiredPosts: posts.retiredPosts,
    retiredComments: posts.retiredComments,
    retiredReactions: posts.retiredReactions,
    retiredFeedback,
    retiredViral
  };
  console.log('[retention] archive sweep complete', JSON.stringify(summary));
  return summary;
};
