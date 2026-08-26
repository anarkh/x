# 系统架构

## 技术形态

项目是原生微信小程序：

- 页面：`.js`、`.json`、`.wxml`、`.wxss`。
- 模块：JavaScript ES Modules。
- 本地状态：`wx.getStorageSync` / `wx.setStorageSync`。
- 地图定位：微信 `map` 与 `wx.getLocation`，坐标系 `gcj02`。
- 共享数据：CloudBase 云函数、数据库和云存储。
- 构建：无前端框架、无页面 bundler、无小程序 npm 组件依赖。

## 分层

```text
页面与组件
  pages/*  custom-tab-bar/*
        │
        ▼
共享业务模块
  utils/store.js  utils/auth.js  utils/privacy.js
  utils/avatar-storage.js  utils/entry-context.js
  utils/feedback.js  utils/viral-attribution.js
  utils/geo.js  utils/format.js  utils/post-presenter.js
        │
        ├──────────────┐
        ▼              ▼
本地开发模式         CloudBase 共享模式
wx storage            postsV2 / getMyRoleV2 / dataRetentionV2
显式 mock             10 个集合 / Storage / OpenAPI
```

页面层不应复制持久化、云端回退、权限或数据清洗逻辑。`utils/store.js` 是任务、评论、
信任动作和图片上传的主要页面侧边界。

## 页面职责

| 路径 | 职责 |
| --- | --- |
| `pages/map/*` | 地图、marker、分类筛选、列表抽屉、定位和随机发现 |
| `pages/publish/*` | 发布表单、位置、有效期、图片选择与上传 |
| `pages/detail/*` | 详情、评论、信任动作、关闭、分享和接收者转化 |
| `pages/admin/*` | 管理员任务与评论审核、反馈查看 |
| `pages/me/*` | 登录、资料、统计、下一步建议、管理和隐私入口 |
| `pages/my-posts/*` | 当前用户发布记录 |
| `pages/activities/*` | 当前用户信任动作记录 |
| `pages/feedback/*` | 普通反馈与个人信息权利申请 |
| `pages/agreement/*` | 用户协议工程草案 |
| `pages/privacy/*` | 隐私政策、同意与撤回入口 |

## 共享模块

| 模块 | 稳定职责 |
| --- | --- |
| `utils/config.js` | 应用身份、默认中心、分类、有效期、CloudBase 配置 |
| `utils/store.js` | 任务、评论、反应、处置和图片上传 API |
| `utils/auth.js` | 本地用户、资料、管理员角色刷新和权限 |
| `utils/privacy.js` | 版本化法律同意、位置单独同意和撤回 |
| `utils/avatar-storage.js` | 头像压缩、服务端上传和资料更新 |
| `utils/entry-context.js` | 好友分享、朋友圈单页和公开读取选择 |
| `utils/feedback.js` | 反馈创建、列表和权利申请送达 |
| `utils/viral-attribution.js` | 分享链路参数、风险判断和最小事件 |
| `utils/geo.js` | 距离计算、格式化和 marker 映射 |
| `utils/format.js` | 分类、状态、时间、有效期和信任摘要文案 |
| `utils/post-presenter.js` | “我的发布”和“动态”的展示模型 |
| `utils/diagnostics.js` | 地图启动诊断，不承载业务状态 |

## 云端边界

`cloudfunctions/postsV2/index.js` 统一处理：

- `list`、`get`、`create`。
- `react`、`resolve`、`hide`。
- `listComments`、`createComment`、`reportComment`、`hideComment`、
  `listReportedComments`。
- `createFeedback`、`listFeedback`。
- `recordViralAttribution`。
- `recordConsent`、`withdrawConsent`、`updateProfile`。
- `prepareUpload`、`uploadPreparedFile`。

`cloudfunctions/getMyRoleV2/index.js` 单独处理管理员角色查询；
`cloudfunctions/dataRetentionV2/index.js` 只由每日定时器执行级联归档和物理清理。
客户端不应直接获得 raw OpenID，也不应绕过云函数直接读写业务集合或云存储。

## 本地与云端模式

- CloudBase 未启用且显式打开开发开关时，本地 mock 与 `wx` storage 支撑开发；生产配置不
  自动播种 mock，也不在云端失败时回退成本机成功。
- CloudBase 已配置且用户已完成法律同意时，跨用户数据走云函数。
- 发布、评论、评论举报/处置和个人信息权利申请属于共享事实；云端不可用时必须显式失败，
  不能只在本机显示成功。
- 分享归因属于 best-effort 指标：先写本地最小事件，云端上报失败不得阻塞详情、评论、
  确认或分享主路径。
- 普通读取可使用受控缓存；公开分享必须绕过缓存并由服务端重新判断可见性。读取失败必须
  与空数据分开显示。

实体与字段见 [[data-model|数据模型与状态规则]]，部署资源见
[[deployment-operations|部署与运行]]。
