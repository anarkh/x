# 数据模型与状态规则

## 任务 Post

核心字段：

| 字段 | 含义 |
| --- | --- |
| `id` / `markerId` | 任务字符串 ID / 地图数字 marker ID |
| `title` / `body` | 标题和正文 |
| `category` / `intent` | 分类；失物招领可带 `lost` / `found` |
| `placeName` | 公开地点名称 |
| `latitude` / `longitude` | 公开任务坐标 |
| `imageUrls` | 图片地址；共享图片应为 `cloud://` fileID |
| `status` | `active`、`stale`、`resolved`、`expired`、`hidden` |
| `confirmations` / `lastConfirmedAt` | 确认次数与最近确认时间 |
| `staleCount` / `reportCount` | 过时反馈和任务举报次数 |
| `createdAt` / `expiresAt` | 创建和过期毫秒时间戳 |
| `expiryType` | 普通时长、自定义或 `long_term` |
| `publisherId` | 内部发布者标识，不应直接出现在公共 DTO |
| `publisher` / `publisherAvatarUrl` | 公开展示名称与头像 |

`listPosts(center)` 派生距离和过期状态，过滤隐藏任务，按状态及发布时间排序，并受
`config.maxVisiblePosts = 100` 限制。

## 任务状态迁移

```text
active ──3 次 stale──▶ stale
  │                     │
  ├──2 次 report────────┴──▶ hidden
  ├──到期──────────────────▶ expired
  └──发布者/管理员关闭─────▶ resolved
```

- `confirm` 增加 `confirmations` 并更新 `lastConfirmedAt`。
- 同一用户对同一任务的同一动作只能计入一次。
- `stale` 达到 3 次后任务状态变为 `stale`。
- 任务举报达到 2 次后状态变为 `hidden`。
- `hidden` 不出现在普通列表；管理员可在审核面查看。
- `hidden`、`resolved` 不接受新评论或信任动作；过期任务在用户界面只读。
- 只有发布者或管理员可以主动关闭任务。

## 评论 Comment

主要字段：

- `id`、`postId`、`body`。
- `status`：`visible` 或 `hidden`。
- `reportCount`、`lastReportedAt`、`lastReportReason`。
- `authorId`：内部身份；公共 DTO 不返回 raw 标识。
- `author`、`authorAvatarUrl`、`createdAt`。
- `hasReported`：面向当前调用者的派生状态。

每个任务普通列表最多返回 50 条最新评论。举报原因限定为：

`spam`、`inappropriate`、`advertising`、`abuse`、`other`。

同一用户不能重复举报同一评论；举报达到 2 次自动隐藏。管理员举报队列最多聚合 500 条，
按最近举报时间倒序。云端实现必须校验评论确实属于给定任务，并在事务中完成去重、计数和
阈值隐藏。

## 其他实体

- `post_reactions`：按用户、任务和动作去重的信任动作。
- `feedback_items`：建议、问题、内容体验、个人信息权利申请和其他反馈。
- `viral_attribution_events`：分享落地、转化和接力的最小归因事件。
- `admins`：由服务端读取的管理员身份记录。

归因字段白名单见 [[sharing-attribution|分享与归因]]；公共数据限制见
[[privacy-security|隐私与安全]]。
