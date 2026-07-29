import config from '../../utils/config.js';
import {
  PRIVACY_POLICY_VERSION,
  privacyConsentState,
  recordLegalConsents,
  withdrawPrivacyConsents
} from '../../utils/privacy.js';

Page({
  data: {
    appInfo: config.appInfo,
    version: PRIVACY_POLICY_VERSION,
    consentState: {
      agreement: false,
      privacyPolicy: false,
      location: false,
      legal: false
    }
  },

  onShow() {
    this.setData({ consentState: privacyConsentState() });
  },

  goAgreement() {
    wx.navigateTo({ url: '/pages/agreement/agreement' });
  },

  goPrivacyRequest() {
    wx.navigateTo({ url: '/pages/feedback/feedback?type=privacy' });
  },

  openSystemSettings() {
    if (!wx.openSetting) {
      wx.showToast({ title: '请在微信设置中管理权限', icon: 'none' });
      return;
    }
    wx.openSetting();
  },

  agree() {
    wx.showModal({
      title: '确认同意',
      content: '我已阅读并同意当前版本的《用户协议》和《隐私政策》。',
      confirmText: '同意',
      cancelText: '取消',
      success: (result) => {
        if (!result.confirm) {
          return;
        }
        recordLegalConsents(true);
        this.setData({ consentState: privacyConsentState() });
        wx.showToast({ title: '已同意', icon: 'success' });
      }
    });
  },

  withdraw() {
    wx.showModal({
      title: '撤回应用内同意',
      content: '撤回后将停止新的云端读取、发布、评论和归因上报；本机已有数据及已公开内容不会自动删除。你可另行提交删除申请，并在微信设置中关闭系统定位权限。',
      confirmText: '确认撤回',
      confirmColor: '#B44A3C',
      success: (result) => {
        if (!result.confirm) {
          return;
        }
        withdrawPrivacyConsents();
        this.setData({ consentState: privacyConsentState() });
        wx.showToast({ title: '已撤回', icon: 'success' });
      }
    });
  }
});
