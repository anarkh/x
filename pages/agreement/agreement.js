import config from '../../utils/config.js';
import {
  AGREEMENT_VERSION,
  hasUserAgreementConsent,
  recordUserAgreementConsent
} from '../../utils/privacy.js';

Page({
  data: {
    appInfo: config.appInfo,
    version: AGREEMENT_VERSION,
    agreed: false
  },

  onShow() {
    this.setData({ agreed: hasUserAgreementConsent() });
  },

  agree() {
    recordUserAgreementConsent(true);
    this.setData({ agreed: true });
    wx.showToast({ title: '已同意用户协议', icon: 'success' });
  },

  goPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  }
});
