export const LONG_TERM_EXPIRY_HOURS = 24 * 365 * 10;

const config = {
  defaultCenter: {
    latitude: 39.96685,
    longitude: 116.34329,
    name: 'fallback'
  },
  appInfo: {
    name: '街区任务',
    shortName: '附近',
    description: '确认、更新、关闭身边短时信息',
    shareTitle: '附近任务'
  },
  admin: {
    displayName: '管理员'
  },
  cloud: {
    enabled: true,
    envId: 'cloud1-d4ga42hl16934fbdf',
    functions: {
      posts: 'postsV2',
      roles: 'getMyRoleV2',
      retention: 'dataRetentionV2'
    },
    collections: {
      posts: 'posts',
      admins: 'admins',
      feedback: 'feedback_items'
    }
  },
  development: {
    // Local storage remains available when CloudBase is deliberately disabled,
    // but realistic mock UGC must be opted into for development and is never a
    // production/network fallback.
    useMockData: false
  },
  nearbyRadiusMeters: 5000,
  maxVisiblePosts: 100,
  categories: [
    { value: 'check_in', label: '打卡' },
    { value: 'lost_found', label: '失物招领' },
    { value: 'street_update', label: '地点动态' },
    { value: 'help_needed', label: '求助问答' }
  ],
  lostFoundIntents: [
    { value: 'lost', label: '我丢了' },
    { value: 'found', label: '我捡到' }
  ],
  feedbackTypes: [
    { value: 'suggestion', label: '功能建议' },
    { value: 'bug', label: '问题反馈' },
    { value: 'content', label: '内容体验' },
    { value: 'privacy', label: '个人信息权利申请' },
    { value: 'other', label: '其他' }
  ],
  publishGuides: {
    lost_found: {
      titlePlaceholder: '例如：蓝色门禁卡',
      bodyPlaceholder: '补充可识别特征，不要公开完整手机号、证件号等隐私',
      placePlaceholder: '例如：地铁站 A 口外侧'
    },
    street_update: {
      titlePlaceholder: '例如：小区门口施工占道',
      bodyPlaceholder: '说明影响范围、方向、是否需要绕行',
      placePlaceholder: '例如：商场南侧人行道'
    },
    help_needed: {
      titlePlaceholder: '例如：有人看到黑色电脑包吗',
      bodyPlaceholder: '说清你需要附近人确认或帮忙的具体信息',
      placePlaceholder: '例如：社区广场到公交站之间'
    },
    check_in: {
      titlePlaceholder: '例如：社区花园今天很适合拍照',
      bodyPlaceholder: '补充时间、角度、人流或其他附近状态',
      placePlaceholder: '例如：社区广场东侧'
    }
  },
  longTermExpiryHours: LONG_TERM_EXPIRY_HOURS,
  expiryOptions: [
    { value: 168, label: '1周' },
    { value: 720, label: '1月' },
    { value: LONG_TERM_EXPIRY_HOURS, label: '长期', type: 'long_term' },
    { value: 'custom', label: '自定义' }
  ]
};

export default config;
