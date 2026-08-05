import config from '../../utils/config.js';
import { createFeedback } from '../../utils/feedback.js';
import { idempotentSubmission } from '../../utils/idempotency.js';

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
      this.feedbackSubmission = idempotentSubmission(
        this.feedbackSubmission,
        {
          type: form.type,
          body: form.body.trim(),
          contact: form.contact.trim()
        },
        'feedback'
      );
      const feedback = await createFeedback(form, this.feedbackSubmission);
      this.feedbackSubmission = null;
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
      if (error && error.code === 'IDEMPOTENCY_CONFLICT') {
        this.feedbackSubmission = null;
      }
      const title = error && error.code === 'RATE_LIMITED'
        ? '提交过于频繁，请稍后重试'
        : (error && error.code === 'IDEMPOTENCY_CONFLICT'
            ? '反馈内容已变化，请重新提交'
            : '未送达，请稍后重试');
      wx.showToast({ title, icon: 'none' });
    }
  }
});
