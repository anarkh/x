import {
  categoryLabel,
  formatConfirmationText,
  formatCreatedAt,
  formatTimeLeft,
  intentLabel,
  statusLabel
} from './format.js';
import { formatDistance } from './geo.js';

export const actionMeta = {
  confirm: {
    label: '确认有效',
    tone: 'done'
  },
  stale: {
    label: '标记过时',
    tone: 'warn'
  },
  report: {
    label: '举报',
    tone: 'danger'
  }
};

export function isOpenPost(post) {
  return post.status === 'active' || post.status === 'stale';
}

function safeDistance(value) {
  const distance = Number(value);
  return Number.isFinite(distance) ? distance : Number.POSITIVE_INFINITY;
}

export function decoratePost(post) {
  const imageUrls = Array.isArray(post.imageUrls) ? post.imageUrls : [];
  return {
    ...post,
    imageUrls,
    coverImage: imageUrls[0] || '',
    imageCount: imageUrls.length,
    categoryText: categoryLabel(post.category),
    intentText: intentLabel(post.intent),
    statusText: statusLabel(post.status),
    confirmationText: formatConfirmationText(post.confirmations, post.lastConfirmedAt),
    createdText: formatCreatedAt(post.createdAt),
    expiryText: post.status === 'resolved' ? '已关闭' : formatTimeLeft(post.expiresAt, post.expiryType)
  };
}

export function decorateMapPost(post, selectedPostId = '') {
  const distance = safeDistance(post.distance);
  return {
    ...decoratePost(post),
    distanceText: Number.isFinite(distance) ? formatDistance(distance) : '距离未知',
    isSelected: Boolean(selectedPostId && post.id === selectedPostId)
  };
}

export function buildActivities(posts, reactions) {
  const postById = {};
  posts.forEach((post) => {
    postById[post.id] = post;
  });
  return reactions
    .map((item) => {
      const post = postById[item.id];
      const meta = actionMeta[item.action] || { label: '参与', tone: 'neutral' };
      return post
        ? {
          ...item,
          ...meta,
          activityKey: `${item.id}:${item.action}`,
          reactedText: formatCreatedAt(item.reactedAt),
          post
        }
        : null;
    })
    .filter(Boolean);
}
