import config from './config.js';

// Application-level consent records. WeChat system permissions remain separate:
// withdrawing here stops this app from making the related calls, while users
// can also revoke the operating-system permission in WeChat settings.

export const AGREEMENT_VERSION = '2026-08-04';
export const PRIVACY_POLICY_VERSION = '2026-08-07';
export const LOCATION_PURPOSE_VERSION = '2026-08-07';

const LOCATION_CONSENT_KEY = 'privacy_location_consent';
const USER_AGREEMENT_CONSENT_KEY = 'privacy_user_agreement_consent';
const PRIVACY_POLICY_CONSENT_KEY = 'privacy_policy_consent';
const LEGACY_AGREEMENT_CONSENT_KEY = 'privacy_agreement_consent';
const CONSENT_SYNC_KEY = 'privacy_cloud_consent_sync';
let consentSyncPromise = null;

const LOCATION_CONSENT_TEXT = [
  '我们需要获取你的当前位置，并将其作为查询中心发送给腾讯云开发云函数，用于检索附近任务；返回结果后会在本机计算距离。',
  '浏览查询中心不会作为任务内容向其他用户公开；发布任务时，地点和精确经纬度会随任务向其他用户公开。',
  '位置信息属于敏感个人信息，本次授权仅用于上述功能。',
  '拒绝后仍可使用默认中心浏览真实共享任务；发布任务需要当前位置。'
].join('\n');

function readConsent(key) {
  try {
    const value = wx.getStorageSync(key);
    return value && typeof value === 'object' ? value : null;
  } catch (error) {
    console.warn('[privacy] failed to read consent', key, error);
    return null;
  }
}

function writeConsent(key, granted, version) {
  const record = {
    granted: Boolean(granted),
    version,
    at: Date.now()
  };
  try {
    wx.setStorageSync(key, record);
  } catch (error) {
    console.warn('[privacy] failed to write consent', key, error);
  }
  return record;
}

function hasVersionedConsent(key, version) {
  const record = readConsent(key);
  return Boolean(record && record.granted && record.version === version);
}

export function hasLocationConsent() {
  return hasVersionedConsent(LOCATION_CONSENT_KEY, LOCATION_PURPOSE_VERSION);
}

export function recordLocationConsent(granted) {
  return writeConsent(LOCATION_CONSENT_KEY, granted, LOCATION_PURPOSE_VERSION);
}

export function hasUserAgreementConsent() {
  return hasVersionedConsent(USER_AGREEMENT_CONSENT_KEY, AGREEMENT_VERSION);
}

export function recordUserAgreementConsent(granted) {
  return writeConsent(USER_AGREEMENT_CONSENT_KEY, granted, AGREEMENT_VERSION);
}

export function hasPrivacyPolicyConsent() {
  return hasVersionedConsent(PRIVACY_POLICY_CONSENT_KEY, PRIVACY_POLICY_VERSION);
}

export function recordPrivacyPolicyConsent(granted) {
  return writeConsent(PRIVACY_POLICY_CONSENT_KEY, granted, PRIVACY_POLICY_VERSION);
}

export function hasLegalConsents() {
  return hasUserAgreementConsent() && hasPrivacyPolicyConsent();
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

function writePendingConsentSync(action) {
  const pending = {
    action,
    syncId: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
    agreementVersion: AGREEMENT_VERSION,
    privacyVersion: PRIVACY_POLICY_VERSION,
    updatedAt: Date.now()
  };
  try {
    wx.setStorageSync(CONSENT_SYNC_KEY, pending);
  } catch (error) {
    console.warn('[privacy] failed to persist cloud consent sync state', error);
  }
  return pending;
}

function readPendingConsentSync() {
  try {
    const pending = wx.getStorageSync(CONSENT_SYNC_KEY);
    return pending && typeof pending === 'object' ? pending : null;
  } catch (error) {
    return null;
  }
}

function clearPendingConsentSync() {
  try {
    wx.removeStorageSync(CONSENT_SYNC_KEY);
  } catch (error) {
    console.warn('[privacy] failed to clear cloud consent sync state', error);
  }
}

async function callConsentFunction(pending) {
  const result = await wx.cloud.callFunction({
    name: config.cloud.functions.posts,
    data: pending.action === 'recordConsent'
      ? {
          action: 'recordConsent',
          agreementVersion: pending.agreementVersion,
          privacyVersion: pending.privacyVersion
        }
      : { action: 'withdrawConsent' }
  });
  const payload = result.result || {};
  if (!payload.ok) {
    const error = new Error(payload.message || '协议状态云端同步失败');
    error.code = payload.code || 'CONSENT_SYNC_FAILED';
    throw error;
  }
  return payload.data || {};
}

export async function syncPendingConsentState() {
  if (consentSyncPromise) {
    return consentSyncPromise.then(() => syncPendingConsentState());
  }
  const pending = readPendingConsentSync();
  if (!pending) {
    return { synced: true, pending: false };
  }
  if (!cloudConfigured()) {
    clearPendingConsentSync();
    return { synced: false, pending: false, localOnly: true };
  }
  if (!cloudAvailable()) {
    return { synced: false, pending: true, code: 'CLOUD_UNAVAILABLE' };
  }
  consentSyncPromise = callConsentFunction(pending)
    .then((data) => {
      const latest = readPendingConsentSync();
      if (latest && latest.syncId === pending.syncId) {
        clearPendingConsentSync();
      }
      return { synced: true, pending: false, data };
    })
    .catch((error) => ({
      synced: false,
      pending: true,
      code: error.code || 'CONSENT_SYNC_FAILED',
      error
    }))
    .finally(() => {
      consentSyncPromise = null;
    });
  return consentSyncPromise;
}

export async function ensureConsentSynced() {
  const result = await syncPendingConsentState();
  if (!result.synced && !result.localOnly) {
    const error = result.error || new Error('协议状态尚未同步，请检查网络后重试');
    error.code = result.code || 'CONSENT_SYNC_FAILED';
    throw error;
  }
  return result;
}

export function recordLegalConsents(granted) {
  const agreement = recordUserAgreementConsent(granted);
  const privacy = recordPrivacyPolicyConsent(granted);
  try {
    wx.removeStorageSync(LEGACY_AGREEMENT_CONSENT_KEY);
  } catch (error) {
    console.warn('[privacy] failed to remove legacy consent', error);
  }
  writePendingConsentSync(granted ? 'recordConsent' : 'withdrawConsent');
  return syncPendingConsentState().then((sync) => ({ agreement, privacy, sync }));
}

export function withdrawPrivacyConsents() {
  recordLocationConsent(false);
  return recordLegalConsents(false);
}

export function privacyConsentState() {
  return {
    agreement: hasUserAgreementConsent(),
    privacyPolicy: hasPrivacyPolicyConsent(),
    location: hasLocationConsent(),
    legal: hasLegalConsents()
  };
}

export function ensureLocationConsent() {
  return new Promise((resolve) => {
    if (!hasLegalConsents()) {
      wx.showModal({
        title: '请先阅读隐私政策',
        content: '位置信息属于敏感个人信息。请先阅读处理者、公开范围和权利说明，再单独决定是否同意定位。',
        confirmText: '去阅读',
        cancelText: '暂不',
        success: (result) => {
          if (result.confirm) {
            wx.navigateTo({ url: '/pages/privacy/privacy?consent=1' });
          }
          resolve(false);
        },
        fail: () => resolve(false)
      });
      return;
    }
    if (hasLocationConsent()) {
      resolve(true);
      return;
    }
    wx.showModal({
      title: '单独同意位置信息处理',
      content: LOCATION_CONSENT_TEXT,
      confirmText: '同意定位',
      cancelText: '拒绝',
      success: (result) => {
        const granted = Boolean(result.confirm);
        recordLocationConsent(granted);
        resolve(granted);
      },
      fail: () => resolve(false)
    });
  });
}

// Consent is granted only from the legal page, where both documents are
// reachable and the button explicitly names both of them.
export function ensureAgreementConsent() {
  return new Promise((resolve) => {
    if (hasLegalConsents()) {
      resolve(true);
      return;
    }
    wx.showModal({
      title: '请先阅读协议与政策',
      content: '登录或发布前，请分别阅读《用户协议》和《隐私政策》，并在隐私政策页明确同意。',
      confirmText: '去阅读',
      cancelText: '暂不同意',
      success: (result) => {
        if (result.confirm) {
          wx.navigateTo({ url: '/pages/privacy/privacy?consent=1' });
        }
        resolve(false);
      },
      fail: () => resolve(false)
    });
  });
}
