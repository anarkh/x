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
| `location` | 与经纬度一致的 `Geo.Point`，供 2dsphere/`geoNear` 查询 |
| `imageUrls` | 图片地址；共享图片应为 `cloud://` fileID |
| `status` | `active`、`stale`、`resolved`、`expired`、`hidden` |
| `confirmations` / `lastConfirmedAt` | 确认次数与最近确认时间 |
| `staleCount` / `reportCount` | 过时反馈和任务举报次数 |
| `createdAt` / `expiresAt` | 创建和过期毫秒时间戳 |
| `closedAt` / `statusChangedAt` | 关闭/隐藏起点与最近状态变化时间 |
| `expiryType` | 普通时长、自定义或 `long_term` |
| `publisherId` | 内部发布者标识，不应直接出现在公共 DTO |
| `publisher` / `publisherAvatarUrl` | 公开展示名称与头像 |
| `retired` / `retirementPending` | 保留任务完成状态 / 可重试的级联处理中状态 |
| `requestHash` / `requestIdHash` | 服务端幂等校验，不进入公共 DTO |

`listPosts(center)` 通过 `location` 的 `geoNear` 在配置半径内查询，过滤隐藏/归档/归档中
任务，返回至多 `config.maxVisiblePosts = 100` 条并附距离。详情页使用当前已知中心计算距离。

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
- `user_accounts`：以 OPENID 单向哈希为 `_id` 的同意、账户状态和公开资料；不保存 raw OpenID。
- `rate_limit_buckets`：按身份哈希、动作和时间窗确定的服务端限流桶。
- `upload_sessions`：随机托管路径、所有者哈希、用途、状态、内容哈希和绑定实体。
- `system_counters`：`post_marker_id` 事务计数器。

上传会话状态包括 `prepared`、`uploading`、`uploaded`、`bound`、`superseded`、`deleted`
和 `expired`。头像替换时旧 `bound` 会话进入 `superseded`；只有账户、未归档任务和可见评论
均不再引用旧 fileID 时，保留任务才可删除对象。

任务关闭/隐藏后以 `closedAt` 计算 180 天；其他任务以 `expiresAt` 计算。归档顺序为子评论/
反应、存储对象、上传会话、父任务，任一步失败都保留 `retirementPending` 供下一次重试。
反馈 180 天后归档，分享归因 90 天后归档；过期限流桶和 90 天前终态上传会话元数据物理删除。

归因字段白名单见 [[sharing-attribution|分享与归因]]；公共数据限制见
[[privacy-security|隐私与安全]]。
