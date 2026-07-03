import { getCurrentUser } from '../../utils/auth.js';
import { listPosts } from '../../utils/store.js';
import { decoratePost, isOpenPost } from '../../utils/post-presenter.js';

Page({
  data: {
    posts: [],
    stats: [
      { label: '全部', value: 0 },
      { label: '处理中', value: 0 },
      { label: '已关闭', value: 0 }
    ]
  },

  onShow() {
    this.refresh();
  },

  async refresh() {
    const user = getCurrentUser();
    const posts = [];
    let openCount = 0;
    let resolvedCount = 0;
    (await listPosts()).forEach((rawPost) => {
      if (!rawPost.isMine && rawPost.publisherId !== user.id) {
        return;
      }
      const post = decoratePost(rawPost);
      posts.push(post);
      if (isOpenPost(post)) {
        openCount += 1;
      }
      if (post.status === 'resolved') {
        resolvedCount += 1;
      }
    });
    this.setData({
      posts,
      stats: [
        { label: '全部', value: posts.length },
        { label: '处理中', value: openCount },
        { label: '已关闭', value: resolvedCount }
      ]
    });
  },

  openDetail(event) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${event.currentTarget.dataset.id}` });
  },

  goPublish() {
    wx.switchTab({ url: '/pages/publish/publish' });
  }
});
