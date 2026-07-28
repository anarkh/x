// Application-level consent records. WeChat system permissions remain separate:
// withdrawing here stops this app from making the related calls, while users
// can also revoke the operating-system permission in WeChat settings.

export const AGREEMENT_VERSION = '2026-07-28';
export const PRIVACY_POLICY_VERSION = '2026-07-28';
export const LOCATION_PURPOSE_VERSION = '2026-07-28';

const LOCATION_CONSENT_KEY = 'privacy_location_consent';
const USER_AGREEMENT_CONSENT_KEY = 'privacy_user_agreement_consent';
const PRIVACY_POLICY_CONSENT_KEY = 'privacy_policy_consent';
const LEGACY_AGREEMENT_CONSENT_KEY = 'privacy_agreement_consent';

const LOCATION_CONSENT_TEXT = [
  '我们需要获取你的当前位置，用于计算附近任务；发布任务时，地点和精确经纬度会随任务向其他用户公开。',
  '位置信息属于敏感个人信息，本次授权仅用于上述功能。',
  '拒绝后仍可使用默认中心浏览本地示例；发布任务需要当前位置。'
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

export function recordLegalConsents(granted) {
  const agreement = recordUserAgreementConsent(granted);
  const privacy = recordPrivacyPolicyConsent(granted);
  try {
    wx.removeStorageSync(LEGACY_AGREEMENT_CONSENT_KEY);
  } catch (error) {
    console.warn('[privacy] failed to remove legacy consent', error);
  }
  return { agreement, privacy };
}

export function withdrawPrivacyConsents() {
  recordLocationConsent(false);
  recordLegalConsents(false);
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
        cancelText: '使用默认位置',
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
      confirmText: '同意并定位',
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
