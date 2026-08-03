import { listPosts, canUseCloudPosts } from '../../utils/store.js';
import { markerFromPost } from '../../utils/geo.js';
import {
  decorateMapPost,
  isOpenPost
} from '../../utils/post-presenter.js';
import config from '../../utils/config.js';
import { syncTabBar } from '../../utils/tab-bar.js';
import {
  addDiagnostic,
  listDiagnostics,
  isDiagnosticsEnabled,
  setDiagnosticsEnabled
} from '../../utils/diagnostics.js';
import { ensureLocationConsent, privacyConsentState } from '../../utils/privacy.js';

const app = getApp();
const categoryOptions = [
  { value: 'all', label: '全部' },
  ...config.categories
];
const DOUBLE_TAP_REFRESH_MS = 320;
const DIAGNOSTIC_HIDE_MS = 700;

function isPostInRegion(post, region) {
  if (!region || !region.southwest || !region.northeast) {
    return true;
  }
  const { southwest, northeast } = region;
  return post.latitude >= southwest.latitude
    && post.latitude <= northeast.latitude
    && post.longitude >= southwest.longitude
    && post.longitude <= northeast.longitude;
}

function safeDecode(value) {
  if (!value) {
    return '';
  }
  try {
    return decodeURIComponent(value);
  } catch (error) {
    return value;
  }
}

function shouldOpenList(value) {
  return value === true || value === '1' || value === 'true';
}

Page({
  data: {
    center: app.globalData.center,
    categoryFilters: categoryOptions.map((item) => ({ ...item, count: 0 })),
    activeCategory: 'all',
    mapRegion: null,
    selectedPost: null,
    visiblePosts: [],
    markers: [],
    showList: false,
    showLocation: false,
    diagnosticVisible: isDiagnosticsEnabled(),
    diagnosticTitle: '地图启动中',
    bootStatus: '正在准备定位和附近信息',
    diagnosticLines: listDiagnostics()
  },

  onLoad(options = {}) {
    addDiagnostic('map.onLoad', 'entered');
    this.mapPageActive = true;
    // Raw posts are controller state; keeping them off Page.data avoids a duplicate setData bridge payload.
    this.posts = [];
    const focusPostId = safeDecode(options.focusPostId || options.postId || options.id);
    this.pendingLaunchFocus = focusPostId
      ? { id: focusPostId, showList: shouldOpenList(options.showList) }
      : null;
    this.initialLocationPending = false;
    this.skipNextOnShowRefresh = true;
    this.setBootStatus('地图页已加载，正在使用默认附近信息');
    if (wx.showShareMenu) {
      wx.showShareMenu({
        withShareTicket: true,
        menus: ['shareAppMessage']
      });
    }
    this.refresh();
  },

  onReady() {
    addDiagnostic('map.onReady', 'map context ready');
    this.mapContext = wx.createMapContext('taskMap', this);
  },

  onShow() {
    this.mapPageActive = true;
    try {
      syncTabBar(this, '/pages/map/map');
    } catch (error) {
      this.showDiagnostics('底部导航同步失败', '自定义 tabBar 初始化异常', error);
    }
    // Resume the locate flow after the user came back from granting consent.
    if (this.pendingLocateAfterConsent) {
      this.pendingLocateAfterConsent = false;
      if (privacyConsentState().legal) {
        // Defer past the navigate-back transition: a wx.showModal fired
        // synchronously in onShow (the location-consent prompt) is silently
        // dropped while the page is still animating back, which would make
        // locate fail without ever prompting. Wait for the transition to settle.
        setTimeout(() => {
          if (this.mapPageActive) {
            this.locateCurrent();
          }
        }, 350);
        return;
      }
    }
    if (this.initialLocationPending) {
      return;
    }
    if (this.skipNextOnShowRefresh) {
      this.skipNextOnShowRefresh = false;
      return;
    }
    this.refresh();
  },

  onHide() {
    this.deactivateMapPage();
  },

  onUnload() {
    this.deactivateMapPage();
  },

  deactivateMapPage() {
    this.mapPageActive = false;
    this.initialLocationPending = false;
    this.postsRequestId = (this.postsRequestId || 0) + 1;
    this.locationRequestId = (this.locationRequestId || 0) + 1;
    this.discoveryRequestId = (this.discoveryRequestId || 0) + 1;
    this.clearDiagnosticHideTimer();
  },

  // The native <map> only recenters when its bound latitude/longitude actually
  // change. Because we never write map pans back into data.center, a fresh
  // location can equal the current data.center (identical after rounding), so
  // setData alone is a no-op. Move the map imperatively so recenter always works.
  moveMapToCenter(center) {
    if (!center || !this.mapContext || typeof this.mapContext.moveToLocation !== 'function') {
      return;
    }
    this.mapContext.moveToLocation({
      latitude: center.latitude,
      longitude: center.longitude
    });
  },

  async locateCurrent() {
    // Fresh clients have no stored legal consent yet. The user agreement and
    // privacy policy must be read and accepted on the dedicated page (a
    // compliance requirement, not something a map toast can grant), so route
    // there and resume locating automatically when the user returns consented.
    if (!privacyConsentState().legal) {
      wx.showModal({
        title: '需要先同意隐私政策',
        content: '“回到当前位置”会使用你的位置信息。请先阅读并同意《用户协议》和《隐私政策》，同意后将自动为你定位。',
        confirmText: '去同意',
        cancelText: '暂不',
        success: (result) => {
          if (result.confirm) {
            this.pendingLocateAfterConsent = true;
            wx.navigateTo({ url: '/pages/privacy/privacy?consent=1' });
            return;
          }
          wx.showToast({ title: '未同意隐私政策，继续使用默认位置', icon: 'none' });
        }
      });
      return;
    }
    this.initialLocationPending = true;
    this.locationRequestId = (this.locationRequestId || 0) + 1;
    const locationRequestId = this.locationRequestId;
    const consented = await ensureLocationConsent();
    if (!this.mapPageActive || locationRequestId !== this.locationRequestId) {
      this.initialLocationPending = false;
      return;
    }
    if (!consented) {
      addDiagnostic('map.getLocation.declined', 'using default center');
      this.initialLocationPending = false;
      wx.showToast({ title: '未授权定位，继续使用默认位置', icon: 'none' });
      this.refresh();
      return;
    }
    wx.showLoading({ title: '正在定位…', mask: true });
    wx.getLocation({
      type: 'gcj02',
      success: (location) => {
        if (!this.mapPageActive || locationRequestId !== this.locationRequestId) {
          this.initialLocationPending = false;
          wx.hideLoading();
          return;
        }
        addDiagnostic('map.getLocation.success', 'location ready');
        const center = {
          latitude: Number(location.latitude.toFixed(6)),
          longitude: Number(location.longitude.toFixed(6)),
          name: 'current'
        };
        app.globalData.center = center;
        this.setData({ center, showLocation: true, mapRegion: null }, () => {
          if (!this.mapPageActive || locationRequestId !== this.locationRequestId) {
            wx.hideLoading();
            return;
          }
          this.moveMapToCenter(center);
          this.initialLocationPending = false;
          wx.hideLoading();
          wx.showToast({ title: '已回到当前位置', icon: 'success' });
          this.refresh();
        });
      },
      fail: (error) => {
        if (!this.mapPageActive || locationRequestId !== this.locationRequestId) {
          this.initialLocationPending = false;
          wx.hideLoading();
          return;
        }
        addDiagnostic('map.getLocation.fail', error || 'using default center');
        this.initialLocationPending = false;
        wx.hideLoading();
        this.handleLocateFailure(error);
      }
    });
  },

  // getLocation fails silently when the WeChat system location permission was
  // previously denied (app-level consent alone does not grant it). Surface the
  // failure and offer a one-tap route into settings so the button is never dead.
  handleLocateFailure(error) {
    const message = (error && error.errMsg) || '';
    const denied = /auth deny|authorize|permission|scope/i.test(message);
    if (denied) {
      wx.showModal({
        title: '需要定位权限',
        content: '“回到当前位置”需要在微信中允许获取你的位置。是否前往设置开启？',
        confirmText: '去设置',
        cancelText: '暂不',
        success: (result) => {
          if (!result.confirm) {
            return;
          }
          wx.openSetting({
            success: (settingResult) => {
              const granted = settingResult
                && settingResult.authSetting
                && settingResult.authSetting['scope.userLocation'];
              if (granted) {
                this.locateCurrent();
              }
            }
          });
        }
      });
      return;
    }
    wx.showToast({ title: '定位暂不可用，继续使用默认位置', icon: 'none' });
    this.refresh();
  },

  async refresh() {
    if (!this.mapPageActive) {
      return;
    }
    const requestId = this.nextPostsRequestId();
    this.setBootStatus('正在加载附近信息');
    try {
      const posts = await this.buildPosts(this.data.center);
      if (requestId !== this.postsRequestId) {
        return;
      }
      const launchFocus = this.consumeLaunchFocus(posts, {
        allowDeferToCloud: canUseCloudPosts()
      });
      if (launchFocus) {
        this.pendingSelectedPost = launchFocus.post;
        const center = {
          latitude: launchFocus.post.latitude,
          longitude: launchFocus.post.longitude,
          name: 'selected'
        };
        app.globalData.center = center;
        this.setData({
          center,
          activeCategory: 'all',
          showList: launchFocus.showList,
          mapRegion: null
        }, () => {
          if (!this.mapPageActive || requestId !== this.postsRequestId) {
            return;
          }
          this.applyPostFilters(posts, 'all', null);
          this.hideDiagnostics();
          this.refreshFromCloud(this.data.center);
        });
        return;
      }
      this.applyPostFilters(posts, this.data.activeCategory, this.data.mapRegion);
      this.hideDiagnosticsSoon();
      this.refreshFromCloud(this.data.center);
    } catch (error) {
      if (requestId === this.postsRequestId) {
        this.showDiagnostics('地图加载失败', '附近信息加载失败，已记录最近错误', error);
      }
    }
  },

  // Local-first, cloud-second: buildPosts paints instantly from the local seed
  // (locked by check-map-feed), then this optional takeover pulls the shared
  // cloud feed so users actually see other people's tasks. It is a no-op unless
  // cloud is configured, ready, and the user has accepted the current legal
  // consents, so the local-only experience is unchanged when cloud is off.
  async refreshFromCloud(center) {
    if (!this.mapPageActive || !canUseCloudPosts()) {
      return;
    }
    // Share the postsRequestId counter with refresh() so the latest load —
    // local or cloud — always wins and a stale cloud result is dropped.
    const requestId = this.nextPostsRequestId();
    try {
      const posts = await listPosts(center);
      if (!this.mapPageActive || requestId !== this.postsRequestId) {
        return;
      }
      // Launch-window density signal: the cloud feed is sliced to
      // config.maxVisiblePosts, so hitting that count means older tasks in this
      // area were dropped and the seed region may exceed the 100-marker cap.
      // Recorded once per session into the (default-off) diagnostics panel so
      // operators can catch overflow without a viewport query / redeploy.
      if (posts.length >= config.maxVisiblePosts && !this.feedSaturatedLogged) {
        this.feedSaturatedLogged = true;
        addDiagnostic('map.feedSaturated', `云端返回达到 ${config.maxVisiblePosts} 上限，种子区域可能超限`);
      }
      // A share deep link may target a cloud-only task the local paint could not
      // see; the cloud feed is the last chance, so report a genuine miss here.
      const launchFocus = this.consumeLaunchFocus(posts, { allowDeferToCloud: false });
      if (launchFocus) {
        this.pendingSelectedPost = launchFocus.post;
        const focusCenter = {
          latitude: launchFocus.post.latitude,
          longitude: launchFocus.post.longitude,
          name: 'selected'
        };
        app.globalData.center = focusCenter;
        this.setData({
          center: focusCenter,
          activeCategory: 'all',
          showList: launchFocus.showList,
          mapRegion: null
        }, () => {
          if (!this.mapPageActive || requestId !== this.postsRequestId) {
            return;
          }
          this.moveMapToCenter(focusCenter);
          this.applyPostFilters(posts, 'all', null);
          this.hideDiagnostics();
        });
        return;
      }
      this.applyPostFilters(this.mergeSelectedLocalPost(posts), this.data.activeCategory, this.data.mapRegion);
    } catch (error) {
      // The local paint already succeeded, so a cloud failure only gets recorded.
      addDiagnostic('map.refreshFromCloud', error);
    }
  },

  // Keep a deep-linked or tapped task that only exists in the local seed (e.g.
  // the manual-share demo fixture) present after the cloud feed takes over, so
  // the takeover never yanks the user's current selection out from under them.
  mergeSelectedLocalPost(cloudPosts) {
    const selectedId = (this.pendingSelectedPost && this.pendingSelectedPost.id)
      || (this.data.selectedPost && this.data.selectedPost.id)
      || '';
    if (!selectedId || cloudPosts.some((post) => post.id === selectedId)) {
      return cloudPosts;
    }
    const localPost = this.posts.find((post) => post.id === selectedId);
    return localPost ? [localPost, ...cloudPosts] : cloudPosts;
  },

  async buildPosts(center) {
    // Keep the map first paint independent from cloud/network startup timing.
    return listPosts(center, { localOnly: true });
  },

  consumeLaunchFocus(posts, options = {}) {
    const focus = this.pendingLaunchFocus;
    if (!focus || !focus.id) {
      return null;
    }
    const post = posts.find((item) => item.id === focus.id);
    if (!post) {
      // The local paint may not contain a cloud-only task yet. Keep the pending
      // focus so the cloud takeover can resolve it, and only report a real miss
      // once no further load can find it.
      if (options.allowDeferToCloud) {
        return null;
      }
      this.pendingLaunchFocus = null;
      wx.showToast({
        title: '未找到这条任务',
        icon: 'none'
      });
      return null;
    }
    this.pendingLaunchFocus = null;
    return {
      post,
      showList: focus.showList
    };
  },

  applyPostFilters(posts, activeCategory, mapRegion, options = {}) {
    if (!this.mapPageActive) {
      return;
    }
    this.posts = posts;
    const viewportPosts = [];
    const categoryCounts = {};
    posts.forEach((post) => {
      if (!isPostInRegion(post, mapRegion)) {
        return;
      }
      viewportPosts.push(post);
      categoryCounts[post.category] = (categoryCounts[post.category] || 0) + 1;
    });
    const baseVisiblePosts = activeCategory === 'all'
      ? viewportPosts
      : viewportPosts.filter((post) => post.category === activeCategory);
    const categoryFilters = categoryOptions.map((item) => ({
      ...item,
      count: item.value === 'all' ? viewportPosts.length : categoryCounts[item.value] || 0
    }));
    const selectedPostCandidate = options.clearSelection
      ? null
      : this.pendingSelectedPost
      ? baseVisiblePosts.find((post) => post.id === this.pendingSelectedPost.id) || this.pendingSelectedPost
      : this.data.selectedPost
      ? baseVisiblePosts.find((post) => post.id === this.data.selectedPost.id) || null
      : null;
    this.pendingSelectedPost = null;
    const selectedPostId = selectedPostCandidate ? selectedPostCandidate.id : '';
    const visiblePosts = baseVisiblePosts.map((post) => decorateMapPost(post, selectedPostId));
    const selectedPost = selectedPostId
      ? visiblePosts.find((post) => post.id === selectedPostId) || decorateMapPost(selectedPostCandidate, selectedPostId)
      : null;
    this.setData({
      visiblePosts,
      categoryFilters,
      activeCategory,
      mapRegion,
      selectedPost,
      markers: visiblePosts.map(markerFromPost)
    });
  },

  changeCategory(event) {
    const category = event.currentTarget.dataset.category || 'all';
    this.applyPostFilters(this.posts, category, this.data.mapRegion);
  },

  setBootStatus(status) {
    if (!this.mapPageActive) {
      return;
    }
    if (!this.data.diagnosticVisible) {
      return;
    }
    this.setData({
      bootStatus: status,
      diagnosticLines: listDiagnostics()
    });
  },

  showDiagnostics(title, status, error) {
    if (error) {
      addDiagnostic('map.runtime', error);
    }
    // The map always has local fallback data, so a runtime error never leaves a
    // blank screen. Keep the raw diagnostic surface hidden from shipped users;
    // it stays recorded and is viewable once diagnostics are enabled.
    if (!isDiagnosticsEnabled()) {
      return;
    }
    this.clearDiagnosticHideTimer();
    this.setData({
      diagnosticVisible: true,
      diagnosticTitle: title || '运行诊断',
      bootStatus: status || '',
      diagnosticLines: listDiagnostics()
    });
  },

  // Hidden debug affordance: long-press the list button to toggle the runtime
  // diagnostics panel. Off by default so shipped users never see it; useful for
  // reading cloud errors directly on a real device during verification.
  toggleDiagnostics() {
    const next = !isDiagnosticsEnabled();
    setDiagnosticsEnabled(next);
    if (next) {
      this.clearDiagnosticHideTimer();
      this.setData({
        diagnosticVisible: true,
        diagnosticTitle: '运行诊断已开启',
        bootStatus: '长按“列表”可再次关闭',
        diagnosticLines: listDiagnostics()
      });
      wx.showToast({ title: '诊断已开启', icon: 'none' });
      return;
    }
    this.clearDiagnosticHideTimer();
    this.setData({ diagnosticVisible: false });
    wx.showToast({ title: '诊断已关闭', icon: 'none' });
  },

  hideDiagnosticsSoon() {
    if (!this.mapPageActive) {
      return;
    }
    this.clearDiagnosticHideTimer();
    this.diagnosticHideTimer = setTimeout(() => {
      if (!this.mapPageActive) {
        this.diagnosticHideTimer = null;
        return;
      }
      this.diagnosticHideTimer = null;
      this.setData({ diagnosticVisible: false });
    }, DIAGNOSTIC_HIDE_MS);
  },

  hideDiagnostics() {
    this.clearDiagnosticHideTimer();
    if (!this.mapPageActive) {
      return;
    }
    this.setData({ diagnosticVisible: false });
  },

  clearDiagnosticHideTimer() {
    if (!this.diagnosticHideTimer) {
      return;
    }
    clearTimeout(this.diagnosticHideTimer);
    this.diagnosticHideTimer = null;
  },

  retryFromDiagnostics() {
    this.setData({
      diagnosticVisible: true,
      diagnosticTitle: '正在重试',
      bootStatus: '重新加载附近信息',
      diagnosticLines: listDiagnostics()
    });
    this.initialLocationPending = false;
    this.refresh();
  },

  nextPostsRequestId() {
    this.postsRequestId = (this.postsRequestId || 0) + 1;
    return this.postsRequestId;
  },

  onRegionChange(event) {
    if (event.type !== 'end') {
      return;
    }
    if (event.detail && event.detail.causedBy === 'update') {
      return;
    }
    // Panning only changes view data when it needs to clear an existing selection.
    if (!this.data.selectedPost && !this.pendingSelectedPost) {
      return;
    }
    this.applyPostFilters(this.posts, this.data.activeCategory, null, {
      clearSelection: true
    });
  },

  onMapTap() {
    const now = Date.now();
    if (this.lastMapTapAt && now - this.lastMapTapAt <= DOUBLE_TAP_REFRESH_MS) {
      this.lastMapTapAt = 0;
      this.refresh();
      return;
    }
    this.lastMapTapAt = now;
  },

  onMarkerTap(event) {
    const marker = this.data.markers.find((item) => item.id === event.detail.markerId);
    if (marker) {
      const selectedPost = this.data.visiblePosts.find((post) => post.id === marker.postId);
      this.pendingSelectedPost = selectedPost || null;
      this.setData({ showList: false }, () => {
        this.applyPostFilters(this.posts, this.data.activeCategory, this.data.mapRegion);
      });
    }
  },

  openDetail(event) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${event.currentTarget.dataset.id}` });
  },

  async discoveryCandidates(activeCategory) {
    const posts = this.posts.length ? this.posts : await this.buildPosts(this.data.center);
    const scopedPosts = activeCategory === 'all'
      ? posts
      : posts.filter((post) => post.category === activeCategory);
    const scopedOpenPosts = scopedPosts.filter(isOpenPost);
    if (scopedOpenPosts.length) {
      return { candidates: scopedOpenPosts, activeCategory };
    }
    if (scopedPosts.length) {
      return { candidates: scopedPosts, activeCategory };
    }
    const openPosts = posts.filter(isOpenPost);
    return {
      candidates: openPosts.length ? openPosts : posts,
      activeCategory: 'all'
    };
  },

  async discoverNearby() {
    this.discoveryRequestId = (this.discoveryRequestId || 0) + 1;
    const discoveryRequestId = this.discoveryRequestId;
    const { candidates, activeCategory } = await this.discoveryCandidates(this.data.activeCategory);
    if (!this.mapPageActive || discoveryRequestId !== this.discoveryRequestId) {
      return;
    }
    if (!candidates.length) {
      wx.showToast({
        title: '附近暂时没有内容',
        icon: 'none'
      });
      return;
    }
    const currentId = this.data.selectedPost ? this.data.selectedPost.id : '';
    const nextCandidates = candidates.length > 1
      ? candidates.filter((post) => post.id !== currentId)
      : candidates;
    const post = nextCandidates[Math.floor(Math.random() * nextCandidates.length)];
    const center = {
      latitude: post.latitude,
      longitude: post.longitude,
      name: 'discovery'
    };
    app.globalData.center = center;
    if (activeCategory !== this.data.activeCategory) {
      wx.showToast({
        title: '先带你看全部内容',
        icon: 'none'
      });
    }
    this.setData({
      center,
      activeCategory,
      showList: false,
      selectedPost: decorateMapPost(post, post.id),
      mapRegion: null
    }, () => {
      this.moveMapToCenter(center);
      this.refresh();
    });
  },

  focusPost(event) {
    const post = this.data.visiblePosts.find((item) => item.id === event.currentTarget.dataset.id);
    if (!post) {
      return;
    }
    const center = {
      latitude: post.latitude,
      longitude: post.longitude,
      name: 'selected'
    };
    this.setData({
      center,
      showList: false,
      selectedPost: post,
      mapRegion: null
    }, () => {
      this.moveMapToCenter(center);
      this.refresh();
    });
  },

  showList() {
    this.setData({ showList: true });
  },

  hideList() {
    this.setData({ showList: false });
  },

  clearSelectedPost() {
    this.setData({ selectedPost: null }, () => {
      this.applyPostFilters(this.posts, this.data.activeCategory, this.data.mapRegion, {
        clearSelection: true
      });
    });
  },

  onShareAppMessage() {
    return {
      title: config.appInfo.shareTitle,
      path: '/pages/map/map'
    };
  }
});
