import { listMyReactions, listPosts } from '../../utils/store.js';
import { buildActivities, decoratePost } from '../../utils/post-presenter.js';

Page({
  data: {
    activities: [],
    stats: [
      { label: '全部', value: 0 },
      { label: '确认', value: 0 },
      { label: '举报', value: 0 }
    ]
  },

  onShow() {
    this.refresh();
  },

  async refresh() {
    const posts = (await listPosts()).map(decoratePost);
    const reactions = listMyReactions();
    const activities = buildActivities(posts, reactions);
    const counts = activities.reduce((nextCounts, item) => {
      if (item.action === 'confirm') {
        nextCounts.confirm += 1;
      } else if (item.action === 'report') {
        nextCounts.report += 1;
      }
      return nextCounts;
    }, { confirm: 0, report: 0 });
    this.setData({
      activities,
      stats: [
        { label: '全部', value: activities.length },
        { label: '确认', value: counts.confirm },
        { label: '举报', value: counts.report }
      ]
    });
  },

  openDetail(event) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${event.currentTarget.dataset.id}` });
  },

  goHome() {
    wx.switchTab({ url: '/pages/map/map' });
  }
});
