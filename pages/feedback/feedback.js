import config from '../../utils/config.js';
import { createFeedback } from '../../utils/feedback.js';

Page({
  data: {
    typeOptions: config.feedbackTypes,
    typeIndex: 0,
    isPrivacyRequest: false,
    submitting: false,
    form: {
      type: config.feedbackTypes[0].value,
      body: '',
      contact: ''
    }
  },

  onLoad(options = {}) {
    const requestedType = String(options.type || '');
    const typeIndex = this.data.typeOptions.findIndex((item) => item.value === requestedType);
    if (typeIndex < 0) {
      return;
    }
    this.setData({
      typeIndex,
      isPrivacyRequest: requestedType === 'privacy',
      'form.type': requestedType
    });
  },

  onTypeChange(event) {
    const index = Number(event.detail.value);
    const type = this.data.typeOptions[index].value;
    this.setData({
      typeIndex: index,
      isPrivacyRequest: type === 'privacy',
      'form.type': type
    });
  },

  onInput(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({
      [`form.${field}`]: event.detail.value
    });
  },

  async submitFeedback() {
    const form = this.data.form;
    if (this.data.submitting) {
      return;
    }
    if (!form.body.trim()) {
      wx.showToast({ title: '请先写下反馈内容', icon: 'none' });
      return;
    }
    if (form.type === 'privacy' && !form.contact.trim()) {
      wx.showToast({ title: '请填写可联系你的方式', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    try {
      const feedback = await createFeedback(form);
      const finish = () => {
        const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
        if (pages.length > 1) {
          wx.navigateBack();
          return;
        }
        this.setData({ submitting: false });
        wx.switchTab({ url: '/pages/me/me' });
      };
      if (feedback.delivery === 'cloud') {
        wx.showModal({
          title: form.type === 'privacy' ? '申请已送达' : '反馈已送达',
          content: `回执编号：${feedback.id}`,
          showCancel: false,
          confirmText: '知道了',
          success: finish,
          fail: finish
        });
        return;
      }
      wx.showToast({ title: '仅保存在本机，未发送', icon: 'none' });
      setTimeout(finish, 800);
    } catch (error) {
      console.error('[feedback] submit failed', error);
      this.setData({ submitting: false });
      wx.showToast({ title: '未送达，请稍后重试', icon: 'none' });
    }
  }
});
