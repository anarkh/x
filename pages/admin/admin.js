import { getCurrentUser, isAdmin, refreshAdminRole } from '../../utils/auth.js';
import { feedbackTypeLabel, listFeedback } from '../../utils/feedback.js';
import { hideComment, hidePost, listAllPosts, listReportedComments, resolvePost } from '../../utils/store.js';
import { syncTabBar } from '../../utils/tab-bar.js';
import { formatCreatedAt } from '../../utils/format.js';
import { buildAdminReviewState, adminFilterOptions } from './admin-review.js';

const app = getApp();
const COMMENT_REPORT_REASON_LABELS = {
  spam: '垃圾广告',
  inappropriate: '内容不当',
  advertising: '商业推广',
  abuse: '辱骂攻击',
  other: '其他'
};

function decorateFeedback(item) {
  return {
    ...item,
    typeText: feedbackTypeLabel(item.type),
    createdText: formatCreatedAt(item.createdAt),
    contactText: item.contact || '未留联系方式',
    nickname: item.nickname || '匿名用户'
  };
}

function briefPostTitle(post, fallbackId) {
  const title = String(post && post.title ? post.title : fallbackId || '这条任务').trim();
  return title.length > 18 ? `${title.slice(0, 18)}...` : title;
}

function decorateReportedComment(comment) {
  return {
    ...comment,
    authorText: comment.author || '附近用户',
    createdText: formatCreatedAt(comment.createdAt),
    reportTimeText: formatCreatedAt(comment.lastReportedAt),
    bodyText: String(comment.body || '').trim(),
    statusText: comment.status === 'hidden' ? '已隐藏' : '可见',
    reportReasonText: COMMENT_REPORT_REASON_LABELS[comment.lastReportReason] || '未记录',
    canHide: comment.status !== 'hidden'
  };
}

Page({
  data: {
    authorized: false,
    query: '',
    activeFilter: 'needs_review',
    busyPostId: '',
    busyCommentId: '',
    filterOptions: adminFilterOptions.map((item) => ({ ...item, count: 0 })),
    posts: [],
    postsLoading: false,
    postsError: '',
    visiblePosts: [],
    feedbacks: [],
    feedbackError: '',
    reportedComments: [],
    reportedCommentsLoading: false,
    reportedCommentsError: '',
    stats: {
      total: 0,
      needsReview: 0,
      active: 0,
      stale: 0,
      resolved: 0,
      reported: 0,
      hidden: 0
    }
  },

  async onShow() {
    syncTabBar(this, '/pages/admin/admin');
    await refreshAdminRole().catch(() => null);
    const user = getCurrentUser();
    app.globalData.user = user;
    if (!isAdmin(user)) {
      this.setData({ authorized: false });
      wx.showToast({ title: '请先登录管理员', icon: 'none' });
      setTimeout(() => {
        wx.switchTab({ url: '/pages/me/me' });
      }, 600);
      return;
    }
    this.setData({ authorized: true });
    this.refresh();
  },

  async refresh() {
    this.setData({ postsLoading: true, postsError: '' });
    let posts = [];
    let postsError = '';
    try {
      posts = await listAllPosts(app.globalData.center);
    } catch (error) {
      console.error('[admin] post list failed', error);
      postsError = '处置队列读取失败，请检查云函数和网络后重试';
    }
    let feedbacks = [];
    let feedbackError = '';
    try {
      feedbacks = (await listFeedback()).map(decorateFeedback);
    } catch (error) {
      console.error('[admin] feedback list failed', error);
      feedbackError = '反馈通道异常，请检查云函数和 feedback_items 集合';
    }
    const reviewState = buildAdminReviewState(posts, {
      activeFilter: this.data.activeFilter,
      query: this.data.query,
      busyPostId: this.data.busyPostId
    });
    this.setData({
      posts: reviewState.posts,
      visiblePosts: reviewState.visiblePosts,
      feedbacks,
      feedbackError,
      postsLoading: false,
      postsError,
      stats: reviewState.stats,
      filterOptions: reviewState.filterOptions
    });
    this.loadReportedComments();
  },

  async loadReportedComments() {
    this.setData({
      reportedCommentsLoading: true,
      reportedCommentsError: ''
    });
    try {
      const comments = (await listReportedComments()).map(decorateReportedComment);
      this.setData({
        reportedComments: comments,
        reportedCommentsError: ''
      });
    } catch (error) {
      console.error('[admin] reported comments list failed', error);
      this.setData({
        reportedComments: [],
        reportedCommentsError: '评论审核队列读取失败，请检查云函数和 post_comments 集合'
      });
    } finally {
      this.setData({ reportedCommentsLoading: false });
    }
  },

  applyFilters() {
    const reviewState = buildAdminReviewState(this.data.posts, {
      activeFilter: this.data.activeFilter,
      query: this.data.query,
      busyPostId: this.data.busyPostId
    });
    this.setData({
      posts: reviewState.posts,
      visiblePosts: reviewState.visiblePosts,
      filterOptions: reviewState.filterOptions,
      stats: reviewState.stats
    });
  },

  onSearchInput(event) {
    this.setData({
      query: event.detail.value
    }, () => {
      this.applyFilters();
    });
  },

  clearSearch() {
    this.setData({
      query: ''
    }, () => {
      this.applyFilters();
    });
  },

  changeFilter(event) {
    this.setData({
      activeFilter: event.currentTarget.dataset.filter || 'needs_review'
    }, () => {
      this.applyFilters();
    });
  },

  openDetail(event) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${event.currentTarget.dataset.id}` });
  },

  async runPostAction(postId, action, successTitle) {
    if (this.data.busyPostId) {
      return;
    }
    this.setData({ busyPostId: postId }, () => {
      this.applyFilters();
    });
    try {
      await action();
      await this.refresh();
      if (successTitle) {
        wx.showToast({ title: successTitle, icon: 'success' });
      }
    } catch (error) {
      console.error('[admin] post action failed', error);
      wx.showToast({ title: '处理失败，请稍后再试', icon: 'none' });
    } finally {
      this.setData({ busyPostId: '' }, () => {
        this.applyFilters();
      });
    }
  },

  hide(event) {
    const postId = event.currentTarget.dataset.id;
    const post = this.data.posts.find((item) => item.id === postId);
    wx.showModal({
      title: '隐藏任务',
      content: `隐藏「${briefPostTitle(post, postId)}」\nID：${postId}\n普通用户不会再看到这条任务。`,
      confirmText: '隐藏',
      success: async (result) => {
        if (!result.confirm) {
          return;
        }
        await this.runPostAction(postId, () => hidePost(postId), '已隐藏');
      }
    });
  },

  resolve(event) {
    const postId = event.currentTarget.dataset.id;
    const post = this.data.posts.find((item) => item.id === postId);
    wx.showModal({
      title: '关闭任务',
      content: `关闭「${briefPostTitle(post, postId)}」\nID：${postId}\n普通用户仍可看到已解决状态。`,
      confirmText: '关闭',
      success: async (result) => {
        if (!result.confirm) {
          return;
        }
        await this.runPostAction(postId, () => resolvePost(postId), '已关闭');
      }
    });
  },

  async runCommentAction(commentId, action, successTitle) {
    if (this.data.busyCommentId) {
      return;
    }
    this.setData({ busyCommentId: commentId });
    try {
      const updated = await action();
      if (!updated) {
        throw new Error('Comment no longer exists or does not match the selected post');
      }
      await this.loadReportedComments();
      if (successTitle) {
        wx.showToast({ title: successTitle, icon: 'success' });
      }
    } catch (error) {
      console.error('[admin] comment action failed', error);
      wx.showToast({ title: '处理失败，请稍后再试', icon: 'none' });
    } finally {
      this.setData({ busyCommentId: '' });
    }
  },

  hideComment(event) {
    const commentId = event.currentTarget.dataset.id;
    const comment = this.data.reportedComments.find((item) => item.id === commentId);
    const body = comment ? comment.bodyText : '';
    const briefBody = body.length > 20 ? `${body.slice(0, 20)}...` : body;
    wx.showModal({
      title: '隐藏评论',
      content: `隐藏「${briefBody}」\nID：${commentId}\n普通用户不会再看到这条评论。`,
      confirmText: '隐藏',
      success: async (result) => {
        if (!result.confirm) {
          return;
        }
        await this.runCommentAction(
          commentId,
          () => hideComment(comment ? comment.postId : '', commentId),
          '已隐藏'
        );
      }
    });
  }
});
