import config from './config.js';
import { getCurrentUser } from './auth.js';
import { hasLegalConsents } from './privacy.js';

const FEEDBACK_STORAGE_KEY = 'feedback_items';
const FEEDBACK_FUNCTION_NAME = 'posts';

function cloudConfigured() {
  return Boolean(config.cloud && config.cloud.enabled && config.cloud.envId);
}

function shouldUseCloud(allowPrivacyRequest = false) {
  let cloudReady = true;
  try {
    const app = getApp();
    cloudReady = !app || !app.globalData || app.globalData.cloudReady !== false;
  } catch (error) {
    cloudReady = true;
  }
  return Boolean(
    cloudConfigured()
    && wx.cloud
    && cloudReady
    && (allowPrivacyRequest || hasLegalConsents())
  );
}

function cloudError(code, message) {
  const error = new Error(message || 'Feedback cloud operation failed');
  error.code = code || 'CLOUD_FEEDBACK_FAILED';
  return error;
}

async function callFeedbackFunction(action, data = {}) {
  const result = await wx.cloud.callFunction({
    name: FEEDBACK_FUNCTION_NAME,
    data: {
      action,
      ...data
    }
  });
  const payload = result.result || {};
  if (!payload.ok) {
    throw cloudError(payload.code, payload.message);
  }
  return payload.data || {};
}

function loadFeedback() {
  const stored = wx.getStorageSync(FEEDBACK_STORAGE_KEY);
  return Array.isArray(stored) ? stored : [];
}

function saveFeedback(items) {
  wx.setStorageSync(FEEDBACK_STORAGE_KEY, items);
}

export function feedbackTypeLabel(value) {
  const item = config.feedbackTypes.find((type) => type.value === value);
  return item ? item.label : '反馈';
}

function normalizeFeedback(item) {
  if (!item) {
    return null;
  }
  return {
    ...item,
    id: item.id || item._id,
    type: item.type || config.feedbackTypes[0].value,
    body: String(item.body || '').trim(),
    contact: String(item.contact || '').trim(),
    nickname: item.nickname || '街区用户',
    role: item.role || 'user',
    createdAt: Number(item.createdAt) || 0
  };
}

function buildLocalFeedback(input) {
  const user = getCurrentUser();
  const now = Date.now();
  return {
    id: `feedback_${now}`,
    type: input.type || config.feedbackTypes[0].value,
    body: String(input.body || '').trim(),
    contact: String(input.contact || '').trim(),
    userId: user.id,
    nickname: user.nickname || '街区用户',
    role: user.role || 'user',
    createdAt: now
  };
}

export async function createFeedback(input) {
  const item = buildLocalFeedback(input);
  const isPrivacyRequest = item.type === 'privacy';
  if (cloudConfigured()) {
    if (!shouldUseCloud(isPrivacyRequest)) {
      throw cloudError('CLOUD_FEEDBACK_FAILED', '反馈通道暂不可用，请稍后再试');
    }
    const data = await callFeedbackFunction('createFeedback', {
      input: {
        type: item.type,
        body: item.body,
        contact: item.contact,
        nickname: item.nickname
      }
    });
    const feedback = normalizeFeedback(data.feedback);
    if (!feedback) {
      throw cloudError('CLOUD_FEEDBACK_FAILED', '反馈未送达，请稍后再试');
    }
    return { ...feedback, delivery: 'cloud' };
  }
  if (isPrivacyRequest) {
    throw cloudError('CLOUD_FEEDBACK_FAILED', '个人信息权利申请必须通过线上通道提交');
  }
  if (!cloudConfigured()) {
    saveFeedback([item, ...loadFeedback()]);
    return { ...item, delivery: 'local' };
  }
  throw cloudError('CLOUD_FEEDBACK_FAILED', '反馈未送达，请稍后再试');
}

export async function listFeedback() {
  if (!cloudConfigured()) {
    return loadFeedback()
      .map(normalizeFeedback)
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  if (!shouldUseCloud()) {
    throw cloudError('CLOUD_FEEDBACK_FAILED', '反馈通道暂不可用，请稍后再试');
  }
  const data = await callFeedbackFunction('listFeedback');
  return (data.feedbacks || [])
    .map(normalizeFeedback)
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}
