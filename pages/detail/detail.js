import config from '../../utils/config.js';
import { getCurrentUser, isAdmin } from '../../utils/auth.js';
import {
  buildPublishSpreadPlan,
  buildPublishSpreadSharePath
} from '../../utils/publish-spread.js';
import { buildActionRelayPrompt } from '../../utils/action-relay.js';
import { buildCommentRelayPrompt } from '../../utils/comment-relay.js';
import { buildReceiverConversionPrompt } from '../../utils/receiver-conversion.js';
import { buildShareReceiverGuide } from '../../utils/share-receiver.js';
import { buildShareReceiverActionStrip } from '../../utils/share-receiver-actions.js';
import {
  createPostComment,
  getPost,
  hasReactedToPost,
  hasReportedComment,
  listPostComments,
  reactToPost,
  reportComment,
  resolvePost
} from '../../utils/store.js';
import { buildDetailShareMessage } from '../../utils/share-message.js';
import {
  buildDetailTimelineShare,
  shouldShowDetailTimelineShare
} from '../../utils/timeline-share.js';
import {
  appendViralRelayQuery,
  appendViralRelayParams,
  createViralRelaySession,
  createViralAttributionSession,
  recordShareConversion,
  recordShareDetailBlocked,
  recordShareDetailLanding,
  recordShareDetailLoaded,
  recordShareRelay
} from '../../utils/viral-attribution.js';
import {
  categoryLabel,
  formatCreatedAt,
  formatTimeLeft,
  formatTrustInsight,
  intentLabel,
  resolveActionLabel,
  statusLabel
} from '../../utils/format.js';
import {
  buildEntryContext,
  canFallbackToPublicShareRead,
  shouldUsePublicShareRead
} from '../../utils/entry-context.js';
import { idempotentSubmission } from '../../utils/idempotency.js';
import { hasLegalConsents } from '../../utils/privacy.js';
import { formatOptionalDistance } from '../../utils/geo.js';

const MAX_COMMENT_LENGTH = 120;
const app = getApp();

const COMMENT_REPORT_REASONS = [
  { value: 'spam', label: '垃圾广告' },
  { value: 'inappropriate', label: '内容不当' },
  { value: 'advertising', label: '商业推广' },
  { value: 'abuse', label: '辱骂攻击' },
  { value: 'other', label: '其他' }
];

function publisherInitial(name) {
  return (String(name || '').trim().slice(0, 1) || '邻').toUpperCase();
}

function decorateDetailPost(raw, options = {}) {
  const user = getCurrentUser();
  const canReact = !options.readOnly && (raw.status === 'active' || raw.status === 'stale');
  const canResolve = canReact && (isAdmin(user) || raw.isMine);
  const canShowResolve = canResolve && raw.category !== 'check_in';
  const publisherName = String(raw.publisher || '附近用户').trim() || '附近用户';
  return {
    ...raw,
    imageUrls: Array.isArray(raw.imageUrls) ? raw.imageUrls : [],
    categoryText: categoryLabel(raw.category),
    intentText: intentLabel(raw.intent),
    statusText: statusLabel(raw.status),
    createdText: formatCreatedAt(raw.createdAt),
    expiryText: raw.status === 'resolved' ? '已关闭' : formatTimeLeft(raw.expiresAt, raw.expiryType),
    distanceText: formatOptionalDistance(raw.distance),
    publisherName,
    publisherAvatarUrl: raw.publisherAvatarUrl || '',
    publisherInitial: publisherInitial(publisherName),
    resolveText: resolveActionLabel(raw.category),
    canReact,
    canComment: canReact,
    canResolve,
    canShowResolve,
    confirmedByMe: hasReactedToPost(raw.id, 'confirm'),
    staledByMe: hasReactedToPost(raw.id, 'stale'),
    reportedByMe: hasReactedToPost(raw.id, 'report')
  };
}

function decorateComment(raw) {
  return {
    ...raw,
    authorText: raw.author || '附近用户',
    createdText: formatCreatedAt(raw.createdAt),
    badgeText: raw.isMine ? '我' : (raw.authorRole === 'admin' ? '管理' : ''),
    reportedByMe: Boolean(raw.reportedByMe || hasReportedComment(raw.id))
  };
}

function receiverConversionAction(prompt) {
  const path = String(prompt && prompt.sharePath || '');
  if (path.indexOf('receiverAction=comment') >= 0) {
    return 'comment';
  }
  if (path.indexOf('receiverAction=confirm') >= 0) {
    return 'confirm';
  }
  return '';
}

Page({
  data: {
    id: '',
    appInfo: config.appInfo,
    post: null,
    loading: true,
    loadOutcome: '',
    loadErrorText: '',
    readOnlyMode: false,
    timelineSinglePage: false,
    showPublishSuccess: false,
    showShareReceiverGuide: false,
    isGuest: true,
    comments: [],
    commentsLoading: false,
    commentsError: '',
    publicShareRead: false,
    trustInsight: null,
    publishSpreadPlan: null,
    shareReceiverGuide: null,
    shareReceiverActionStrip: null,
    receiverConversionPrompt: null,
    entryQuery: {},
    commentDraft: '',
    commentDraftLength: 0,
    commentSubmitting: false,
    showCommentDialog: false,
    showCommentReportDialog: false,
    reportingCommentId: '',
    commentReportReason: '',
    commentReportReasons: COMMENT_REPORT_REASONS,
    commentReporting: false,
    busyAction: '',
    resolving: false,
    maxCommentLength: MAX_COMMENT_LENGTH,
    actionRelayPrompt: null,
    commentRelayPrompt: null,
    shareMessage: null,
    attributionSession: null,
    attributionLoadedRecorded: false,
    attributionBlockedRecorded: false
  },

  onLoad(query = {}) {
    const entryQuery = {
      ...query,
      receiverAction: query.receiverAction || ''
    };
    const entryContext = buildEntryContext(entryQuery);
    const attributionSession = !entryContext.readOnly && hasLegalConsents()
      ? createViralAttributionSession(entryQuery)
      : null;
    this.setData({
      id: entryQuery.id || '',
      entryQuery,
      entryContext,
      readOnlyMode: entryContext.readOnly,
      timelineSinglePage: entryContext.timelineSinglePage,
      showPublishSuccess: entryQuery.from === 'publish',
      showShareReceiverGuide: entryQuery.from === 'share',
      shareReceiverActionStrip: null,
      receiverConversionPrompt: null,
      attributionSession,
      attributionLoadedRecorded: false,
      attributionBlockedRecorded: false
    });
    if (this.canRecordAttribution()) {
      recordShareDetailLanding(attributionSession);
    }
    this.configureShareMenu(null);
  },

  onShow() {
    this.loadPost();
  },

  onUnload() {
    if (this.data.showPublishSuccess) {
      wx.switchTab({ url: '/pages/map/map' });
    }
  },

  async loadPost() {
    this.setData({
      loading: true,
      isGuest: getCurrentUser().isGuest,
      shareReceiverActionStrip: null,
      actionRelayPrompt: null,
      commentRelayPrompt: null,
      receiverConversionPrompt: null,
      loadOutcome: '',
      loadErrorText: ''
    });
    let raw = null;
    let blockedReason = 'not_found';
    const entryContext = this.data.entryContext || {};
    let publicShareRead = shouldUsePublicShareRead(entryContext, hasLegalConsents());
    const center = app.globalData.locationKnown ? app.globalData.center : null;
    try {
      raw = await getPost(this.data.id, {
        publicShare: publicShareRead,
        center
      });
    } catch (error) {
      if (!publicShareRead && canFallbackToPublicShareRead(entryContext, error && error.code)) {
        try {
          publicShareRead = true;
          raw = await getPost(this.data.id, { publicShare: true, center });
        } catch (fallbackError) {
          blockedReason = 'load_failed';
          this.lastLoadError = fallbackError;
          console.warn('[detail] failed to load public share fallback', fallbackError);
        }
      } else {
        blockedReason = 'load_failed';
        this.lastLoadError = error;
        console.warn('[detail] failed to load post', error);
      }
    }
    this.setData({ publicShareRead });
    this.renderPost(raw, blockedReason);
    if (raw) {
      this.loadComments(publicShareRead);
    } else {
      this.setData({
        comments: [],
        commentsLoading: false,
        commentsError: '',
        trustInsight: null,
        publishSpreadPlan: null,
        shareReceiverGuide: null,
        shareReceiverActionStrip: null,
        actionRelayPrompt: null,
        commentRelayPrompt: null,
        receiverConversionPrompt: null,
        shareMessage: null
      });
    }
  },

  renderPost(raw, blockedReason = 'not_found') {
    if (!raw) {
      if (!this.data.attributionBlockedRecorded) {
        if (this.canRecordAttribution()) {
          recordShareDetailBlocked(this.data.attributionSession, blockedReason);
        }
      }
      this.configureShareMenu(null);
      this.setData({
        post: null,
        trustInsight: null,
        shareReceiverGuide: null,
        shareReceiverActionStrip: null,
        actionRelayPrompt: null,
        commentRelayPrompt: null,
        receiverConversionPrompt: null,
        shareMessage: null,
        attributionBlockedRecorded: true,
        loadOutcome: blockedReason,
        loadErrorText: blockedReason === 'load_failed'
          ? '任务暂时加载失败，请检查网络后重试'
          : '',
        loading: false
      });
      return;
    }
    const post = decorateDetailPost(raw, { readOnly: this.data.readOnlyMode });
    if (!this.data.attributionLoadedRecorded) {
      if (this.canRecordAttribution()) {
        recordShareDetailLoaded(this.data.attributionSession, post);
      }
    }
    this.configureShareMenu(post);
    this.setData({
      post,
      trustInsight: formatTrustInsight(post, this.data.comments.length),
      publishSpreadPlan: this.data.showPublishSuccess
        ? buildPublishSpreadPlan(post, this.data.comments.length)
        : null,
      shareReceiverGuide: this.buildShareReceiverGuide(post, this.data.comments.length),
      shareReceiverActionStrip: this.buildShareReceiverActionStrip(post),
      actionRelayPrompt: null,
      receiverConversionPrompt: null,
      shareMessage: this.buildShareMessage(post, this.data.comments.length),
      attributionLoadedRecorded: true,
      loadOutcome: 'loaded',
      loadErrorText: '',
      loading: false
    });
  },

  buildShareMessage(post, commentCount = 0) {
    return buildDetailShareMessage(post, commentCount, {
      surface: this.data.showPublishSuccess ? 'publish' : 'detail'
    });
  },

  configureShareMenu(post) {
    if (!wx.showShareMenu) {
      return;
    }
    const menus = shouldShowDetailTimelineShare(post)
      ? ['shareAppMessage', 'shareTimeline']
      : ['shareAppMessage'];
    try {
      wx.showShareMenu({
        withShareTicket: true,
        menus
      });
    } catch (error) {
      console.warn('[detail] failed to show share menu', error);
    }
  },

  buildShareReceiverGuide(post, commentCount = 0) {
    if (!this.data.showShareReceiverGuide) {
      return null;
    }
    return buildShareReceiverGuide(post, commentCount, {
      entryFrom: this.data.entryQuery.from,
      source: this.data.entryQuery.source,
      receiverAction: this.data.entryQuery.receiverAction
    });
  },

  buildShareReceiverActionStrip(post) {
    if (this.data.readOnlyMode) {
      return null;
    }
    return buildShareReceiverActionStrip(post, {
      entryFrom: this.data.entryQuery.from
    });
  },

  buildAttributedRelayShare(post, path, options = {}) {
    if (!this.canRecordAttribution()) {
      return { path, relaySession: null };
    }
    const relaySession = createViralRelaySession(this.data.attributionSession, post, options);
    return {
      path: appendViralRelayParams(path, relaySession),
      relaySession
    };
  },

  canRecordAttribution() {
    return Boolean(
      !this.data.readOnlyMode
      && this.data.attributionSession
      && hasLegalConsents()
    );
  },

  recordRelay(post, options = {}) {
    if (!this.canRecordAttribution()) {
      return;
    }
    recordShareRelay(this.data.attributionSession, post, options);
  },

  async loadComments(publicShareOverride) {
    if (!this.data.id) {
      return;
    }
    this.setData({ commentsLoading: true, commentsError: '' });
    try {
      const comments = await listPostComments(this.data.id, {
        publicShare: typeof publicShareOverride === 'boolean'
          ? publicShareOverride
          : this.data.publicShareRead
      });
      const nextComments = comments.map(decorateComment);
      this.setData({
        comments: nextComments,
        trustInsight: formatTrustInsight(this.data.post, nextComments.length),
        publishSpreadPlan: this.data.showPublishSuccess && this.data.post
          ? buildPublishSpreadPlan(this.data.post, nextComments.length)
          : null,
        shareReceiverGuide: this.buildShareReceiverGuide(this.data.post, nextComments.length),
        shareReceiverActionStrip: this.buildShareReceiverActionStrip(this.data.post),
        shareMessage: this.buildShareMessage(this.data.post, nextComments.length),
        commentsLoading: false,
        commentsError: ''
      });
    } catch (error) {
      console.warn('[detail] failed to load comments', error);
      this.setData({
        commentsLoading: false,
        commentsError: '评论暂时加载失败，点击重试'
      });
    }
  },

  previewImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    const urls = this.data.post && this.data.post.imageUrls ? this.data.post.imageUrls : [];
    if (!urls.length) {
      return;
    }
    wx.previewImage({
      current: urls[index],
      urls
    });
  },

  onCommentInput(event) {
    const value = event.detail.value || '';
    this.setData({
      commentDraft: value,
      commentDraftLength: value.length
    });
  },

  promptLogin() {
    wx.showModal({
      title: '登录后评论',
      content: '评论会显示你的昵称，方便发布者和附近的人继续补充线索。',
      confirmText: '去登录',
      cancelText: '稍后',
      success: (result) => {
        if (result.confirm) {
          wx.switchTab({ url: '/pages/me/me' });
        }
      }
    });
  },

  openCommentDialog() {
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '请打开完整小程序后互动', icon: 'none' });
      return;
    }
    if (!this.data.post || !this.data.post.canComment) {
      wx.showToast({ title: '当前任务暂不能评论', icon: 'none' });
      return;
    }
    if (getCurrentUser().isGuest) {
      this.setData({ isGuest: true });
      this.promptLogin();
      return;
    }
    this.setData({ showCommentDialog: true });
  },

  closeCommentDialog() {
    if (this.data.commentSubmitting) {
      return;
    }
    this.setData({ showCommentDialog: false });
  },

  stopDialogTap() {},

  async submitComment() {
    if (this.data.commentSubmitting) {
      return;
    }
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '当前为只读模式', icon: 'none' });
      return;
    }
    if (!this.data.post || !this.data.post.canComment) {
      wx.showToast({ title: '当前任务暂不能评论', icon: 'none' });
      return;
    }
    if (getCurrentUser().isGuest) {
      this.setData({ isGuest: true });
      this.promptLogin();
      return;
    }
    const body = this.data.commentDraft.trim();
    if (!body) {
      wx.showToast({ title: '先写一点内容', icon: 'none' });
      return;
    }
    if (body.length > MAX_COMMENT_LENGTH) {
      wx.showToast({ title: `最多${MAX_COMMENT_LENGTH}字`, icon: 'none' });
      return;
    }

    this.setData({ commentSubmitting: true });
    try {
      this.commentSubmission = idempotentSubmission(
        this.commentSubmission,
        { postId: this.data.id, body },
        'comment'
      );
      const comment = await createPostComment(this.data.id, body, this.commentSubmission);
      this.commentSubmission = null;
      const nextComments = [
        decorateComment(comment),
        ...this.data.comments.filter((item) => item.id !== comment.id)
      ];
      const receiverConversionPrompt = buildReceiverConversionPrompt(this.data.post, 'comment', {
        entryFrom: this.data.entryQuery.from
      });
      if (this.canRecordAttribution()) {
        recordShareConversion(this.data.attributionSession, this.data.post, 'comment');
      }
      this.setData({
        comments: nextComments,
        trustInsight: formatTrustInsight(this.data.post, nextComments.length),
        publishSpreadPlan: this.data.showPublishSuccess
          ? buildPublishSpreadPlan(this.data.post, nextComments.length)
          : null,
        shareReceiverGuide: this.buildShareReceiverGuide(this.data.post, nextComments.length),
        shareReceiverActionStrip: this.buildShareReceiverActionStrip(this.data.post),
        shareMessage: this.buildShareMessage(this.data.post, nextComments.length),
        actionRelayPrompt: null,
        commentRelayPrompt: receiverConversionPrompt
          ? null
          : buildCommentRelayPrompt(this.data.post, comment, nextComments.length),
        receiverConversionPrompt,
        commentDraft: '',
        commentDraftLength: 0,
        showCommentDialog: false
      });
      wx.showToast({ title: '已评论', icon: 'success' });
    } catch (error) {
      if (error && error.code === 'AUTH_REQUIRED') {
        this.setData({ isGuest: true });
        this.promptLogin();
        return;
      }
      if (error && error.code === 'CONTENT_SECURITY') {
        wx.showToast({ title: '内容包含不当信息，请修改后重试', icon: 'none' });
        return;
      }
      if (error && error.code === 'CONTENT_SECURITY_UNAVAILABLE') {
        wx.showToast({ title: '内容审核暂不可用，请稍后再试', icon: 'none' });
        return;
      }
      if (error && error.code === 'RATE_LIMITED') {
        wx.showToast({ title: '评论过于频繁，请稍后重试', icon: 'none' });
        return;
      }
      if (error && error.code === 'IDEMPOTENCY_CONFLICT') {
        this.commentSubmission = null;
        wx.showToast({ title: '评论内容已变化，请重新发送', icon: 'none' });
        return;
      }
      console.warn('[detail] failed to submit comment', error);
      wx.showToast({
        title: error && error.code === 'POST_CLOSED' ? '当前任务暂不能评论' : '评论失败，请稍后再试',
        icon: 'none'
      });
    } finally {
      this.setData({ commentSubmitting: false });
    }
  },

  openCommentReportDialog(event) {
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '请打开完整小程序后举报', icon: 'none' });
      return;
    }
    if (getCurrentUser().isGuest) {
      this.setData({ isGuest: true });
      this.promptLogin();
      return;
    }
    const commentId = event.currentTarget.dataset.id;
    if (hasReportedComment(commentId)) {
      wx.showToast({ title: '已举报过这条评论', icon: 'none' });
      return;
    }
    this.setData({
      showCommentReportDialog: true,
      reportingCommentId: commentId,
      commentReportReason: ''
    });
  },

  closeCommentReportDialog() {
    if (this.data.commentReporting) {
      return;
    }
    this.setData({
      showCommentReportDialog: false,
      reportingCommentId: '',
      commentReportReason: ''
    });
  },

  selectCommentReportReason(event) {
    this.setData({
      commentReportReason: event.currentTarget.dataset.value || ''
    });
  },

  async submitCommentReport() {
    if (this.data.commentReporting) {
      return;
    }
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '当前为只读模式', icon: 'none' });
      return;
    }
    if (!this.data.commentReportReason) {
      wx.showToast({ title: '请选择举报原因', icon: 'none' });
      return;
    }
    this.setData({ commentReporting: true });
    try {
      const comment = await reportComment(
        this.data.id,
        this.data.reportingCommentId,
        this.data.commentReportReason
      );
      const reportingCommentId = this.data.reportingCommentId;
      let nextComments = this.data.comments;
      if (comment) {
        nextComments = this.data.comments.map((item) => (
          item.id === comment.id ? { ...item, ...comment, reportedByMe: true } : item
        )).filter((item) => item.status !== 'hidden');
      } else {
        nextComments = this.data.comments.filter((item) => item.id !== reportingCommentId);
      }
      this.setData({
        comments: nextComments,
        trustInsight: formatTrustInsight(this.data.post, nextComments.length),
        showCommentReportDialog: false,
        reportingCommentId: '',
        commentReportReason: ''
      });
      wx.showToast({ title: '已收到举报', icon: 'success' });
    } catch (error) {
      if (error && error.code === 'AUTH_REQUIRED') {
        this.setData({ isGuest: true });
        this.promptLogin();
        return;
      }
      console.warn('[detail] failed to report comment', error);
      wx.showToast({ title: '举报失败，请稍后再试', icon: 'none' });
    } finally {
      this.setData({ commentReporting: false });
    }
  },

  async react(event) {
    const action = event.currentTarget.dataset.action;
    if (this.data.busyAction) {
      return;
    }
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '请打开完整小程序后互动', icon: 'none' });
      return;
    }
    if (hasReactedToPost(this.data.id, action)) {
      wx.showToast({
        title: '这条已记录过',
        icon: 'none'
      });
      return;
    }
    this.setData({ busyAction: action });
    try {
      const post = await reactToPost(this.data.id, action);
      wx.showToast({
        title: action === 'report' ? '已收到举报' : '已记录',
        icon: 'success'
      });
      this.renderPost(post);
      if (!post) {
        return;
      }
      const receiverConversionPrompt = buildReceiverConversionPrompt(post, action, {
        entryFrom: this.data.entryQuery.from
      });
      if (this.canRecordAttribution()) {
        recordShareConversion(this.data.attributionSession, post, action);
      }
      this.setData({
        actionRelayPrompt: receiverConversionPrompt ? null : buildActionRelayPrompt(post, action),
        commentRelayPrompt: null,
        receiverConversionPrompt
      });
    } catch (error) {
      console.warn('[detail] failed to react to post', error);
      wx.showToast({
        title: action === 'report' ? '举报失败，请稍后再试' : '操作失败，请稍后再试',
        icon: 'none'
      });
    } finally {
      this.setData({ busyAction: '' });
    }
  },

  resolve() {
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '当前为只读模式', icon: 'none' });
      return;
    }
    if (!this.data.post || !this.data.post.canResolve) {
      wx.showToast({
        title: '只有发布者或管理员可关闭',
        icon: 'none'
      });
      return;
    }
    if (this.data.resolving) {
      return;
    }
    this.setData({ resolving: true });
    wx.showModal({
      title: this.data.post.resolveText,
      content: '关闭后仍会保留在列表里，方便附近用户知道这件事已经处理完。',
      confirmText: '关闭',
      success: async (result) => {
        if (!result.confirm) {
          this.setData({ resolving: false });
          return;
        }
        try {
          const post = await resolvePost(this.data.id);
          wx.showToast({
            title: '已关闭',
            icon: 'success'
          });
          this.renderPost(post);
        } catch (error) {
          console.warn('[detail] failed to resolve post', error);
          wx.showToast({
            title: error && error.code === 'FORBIDDEN' ? '没有权限关闭' : '关闭失败，请稍后再试',
            icon: 'none'
          });
        } finally {
          this.setData({ resolving: false });
        }
      },
      fail: () => {
        this.setData({ resolving: false });
      }
    });
  },

  onShareAppMessage(event = {}) {
    const post = this.data.post;
    if (!post) {
      return {
        title: config.appInfo.shareTitle,
        path: '/pages/map/map?from=share'
      };
    }
    const shareContext = event.target && event.target.dataset && event.target.dataset.shareContext;
    if (
      shareContext === 'commentRelay' &&
      this.data.commentRelayPrompt &&
      this.data.commentRelayPrompt.shouldEncourageRelay
    ) {
      const relayShare = this.buildAttributedRelayShare(post, this.data.commentRelayPrompt.sharePath, {
        conversionAction: 'comment',
        shareChannel: 'app_message'
      });
      this.recordRelay(post, {
        conversionAction: 'comment',
        shareChannel: 'app_message',
        relaySession: relayShare.relaySession
      });
      return {
        title: this.data.commentRelayPrompt.shareTitle,
        path: relayShare.path
      };
    }
    if (
      shareContext === 'actionRelay' &&
      this.data.actionRelayPrompt &&
      this.data.actionRelayPrompt.shouldEncourageRelay
    ) {
      const relayShare = this.buildAttributedRelayShare(post, this.data.actionRelayPrompt.sharePath, {
        conversionAction: 'confirm',
        shareChannel: 'app_message'
      });
      this.recordRelay(post, {
        conversionAction: 'confirm',
        shareChannel: 'app_message',
        relaySession: relayShare.relaySession
      });
      return {
        title: this.data.actionRelayPrompt.shareTitle,
        path: relayShare.path
      };
    }
    if (
      shareContext === 'receiverConversion' &&
      this.data.receiverConversionPrompt &&
      this.data.receiverConversionPrompt.shouldRelay
    ) {
      const conversionAction = receiverConversionAction(this.data.receiverConversionPrompt);
      const relayShare = this.buildAttributedRelayShare(post, this.data.receiverConversionPrompt.sharePath, {
        conversionAction,
        shareChannel: 'app_message'
      });
      this.recordRelay(post, {
        conversionAction,
        shareChannel: 'app_message',
        relaySession: relayShare.relaySession
      });
      return {
        title: this.data.receiverConversionPrompt.shareTitle,
        path: relayShare.path
      };
    }
    const shareMessage = this.data.shareMessage || this.buildShareMessage(post, this.data.comments.length);
    const ordinarySharePath = this.data.showPublishSuccess
      ? buildPublishSpreadSharePath(post.id, this.data.entryQuery)
      : shareMessage.path;
    const relayShare = this.buildAttributedRelayShare(post, ordinarySharePath, {
      shareChannel: 'app_message'
    });
    this.recordRelay(post, {
      shareChannel: 'app_message',
      relaySession: relayShare.relaySession
    });
    return {
      title: shareMessage.title,
      path: relayShare.path
    };
  },

  onShareTimeline() {
    const post = this.data.post;
    const payload = buildDetailTimelineShare(post);
    if (!this.canRecordAttribution()) {
      return payload;
    }
    const relaySession = createViralRelaySession(this.data.attributionSession, post, {
      shareChannel: 'timeline'
    });
    this.recordRelay(post, {
      shareChannel: 'timeline',
      relaySession
    });
    return {
      ...payload,
      query: appendViralRelayQuery(payload.query, relaySession)
    };
  },

  focusedMapUrl(postId) {
    const id = encodeURIComponent(postId || '');
    return id ? `/pages/map/map?focusPostId=${id}&showList=1` : '/pages/map/map';
  },

  retryLoadPost() {
    this.loadPost();
  },

  retryComments() {
    this.loadComments();
  },

  openFullMiniProgram() {
    const postId = this.data.post && this.data.post.id ? this.data.post.id : this.data.id;
    wx.reLaunch({
      url: postId
        ? `/pages/detail/detail?id=${encodeURIComponent(postId)}&from=share`
        : '/pages/map/map'
    });
  },

  goHomeWithPost() {
    const postId = this.data.post && this.data.post.id ? this.data.post.id : this.data.id;
    wx.reLaunch({
      url: this.focusedMapUrl(postId),
      fail: (error) => {
        console.warn('[detail] failed to open focused map', error);
        wx.switchTab({
          url: '/pages/map/map',
          fail: () => wx.showToast({ title: '回首页失败，请稍后再试', icon: 'none' })
        });
      }
    });
  },

  goHome() {
    wx.switchTab({ url: '/pages/map/map' });
  }
});
