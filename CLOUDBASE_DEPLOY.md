# CloudBase 生产部署状态

本文记录 2026-08-04 的初始部署，以及 2026-08-07 对真实环境的增量部署与回读结果。它是运行事实，不代替微信 DevTools、
真机、公众平台隐私指引或微信小程序备案验收。

## 环境

| 项目 | 当前值 |
| --- | --- |
| 环境 | `cloud1-d4ga42hl16934fbdf` |
| 地域 / 状态 | `ap-shanghai` / `NORMAL` |
| 套餐到期 | 2026-09-29 |
| 自动续费 | 未开启 |
| CLS 日志服务 | 未开通，仍是上线运维阻塞 |

真实 AppID 只存在于被忽略的 `project.private.config.json`；公共
`project.config.json` 必须继续使用 `touristappid`。

## 已部署资源

### 数据库

已创建并回读 10 个集合：

- `posts`
- `post_reactions`
- `post_comments`
- `feedback_items`
- `viral_attribution_events`
- `admins`
- `user_accounts`
- `rate_limit_buckets`
- `upload_sessions`
- `system_counters`

十个集合均为 `CUSTOM`，规则统一为：

```json
{"read":false,"create":false,"update":false,"delete":false}
```

客户端不能直连业务数据；所有访问必须经过云函数。

### V2 索引

已创建并回读以下新增索引：

- `posts`: `idx_posts_id_unique`、`idx_posts_marker_unique`、
  `idx_posts_location_geo`、`idx_posts_v2_retention_expiry`、
  `idx_posts_v2_retention_closed`、`idx_posts_v2_avatar_reference`
- `admins`: `idx_admins_role_lookup`
- `post_comments`: `idx_comments_v2_list`、`idx_comments_v2_reported`、
  `idx_comments_v2_avatar_reference`
- `post_reactions`: `idx_reactions_v2_retention`
- `feedback_items`: `idx_feedback_v2_list_retention`
- `viral_attribution_events`: `idx_viral_v2_retention`
- `upload_sessions`: `idx_uploads_v2_expiry`、`idx_uploads_v2_terminal_cleanup`、
  `idx_uploads_v2_bound_avatar`
- `rate_limit_buckets`: `idx_rate_limits_v2_expiry`
- `user_accounts`: `idx_accounts_v2_avatar_reference`

`posts.location` 为 `2dsphere` 索引；生产附近列表由 `geoNear` 限制半径，不再返回全局
最新 100 条。

### 云函数

| 函数 | 运行时 | 超时 | 客户端权限 |
| --- | --- | --- | --- |
| `postsV2` | `Nodejs20.19` | 60 秒 | 非匿名微信会话可调用，函数内继续做账户授权 |
| `getMyRoleV2` | `Nodejs20.19` | 5 秒 | 非匿名微信会话可调用 |
| `dataRetentionV2` | `Nodejs20.19` | 120 秒 | 禁止客户端调用 |

`dataRetentionV2` 已绑定 `dailyRetentionSweepV2`，cron 为
`0 17 3 * * * *`，每天北京时间 03:17 执行。
该任务自动归档达到 180/90 天期限的业务数据，并物理清理任务图片、无引用旧头像、孤儿上传、
过期限流桶和达到期限的终态上传会话元数据；失败会保留重试状态并使本轮执行失败。

旧 `posts`、`getMyRole`、`dataRetention` 暂保留用于回滚取证，但函数级安全规则明确将三者
设为 `invoke:false`；`dataRetentionV2` 同样为 `invoke:false`。环境通配规则仅允许
`auth.loginType != 'ANONYMOUS' && auth != null` 的客户端会话。

CloudBase 当前提供的最高 Node 运行时为 `Nodejs20.19`。它在 2026-08 已超过 Node.js
上游维护期，所以这里是“平台仍支持”，不是“上游仍受支持”；平台开放更高运行时后需迁移。

2026-08-07 已重新部署 `postsV2` 与 `dataRetentionV2`。两者兼容 CloudBase 当前
`document with _id ... does not exist` 的缺失文档错误文案，同时保持缺失集合失败显式；
`postsV2` 的隐私政策版本同步升级为 2026-08-07。两函数回读为 Active / Nodejs20.19，
`dataRetentionV2` 的每日触发器仍启用且 cron 未变化。

### 云存储

存储权限已回读为 `READONLY`。客户端不能直接上传或删除；`postsV2` 接收受限 base64，
校验真实 JPG/PNG 签名、尺寸、大小并调用内容安全服务后，以服务端权限写入随机路径：

- `uploads/posts/<随机文件名>`
- `uploads/avatars/<随机文件名>`

数据库只保存 `cloud://` fileID。现有 3 个稳定嵌套路径对象已按“复制、校验哈希、回写、
回读、删除旧对象”的顺序迁移；原内容保留在随机路径，本地 `/tmp` 仍有当次迁移备份。

## 数据迁移结果

- 10 条任务均补齐 `location`、`retired`、`retirementPending`、`closedAt`、
  `statusChangedAt` 和迁移版本。
- `system_counters/post_marker_id` 初始化为当前最大 marker ID，后续在创建事务中递增。
- 8 条 active 任务使用 `closedAt=0`；2 条 hidden 任务以迁移时间作为保守关闭起点。
- 10 条历史本地临时头像路径已清空；公共 DTO 还会防御性过滤非 `cloud://` 媒体地址。

## 已有线上冒烟证据

- 三个 V2 函数均回读为 `Active` / `Available`。
- 管理端无微信身份调用 `postsV2 list` 返回 `UNAUTHENTICATED`。
- 部署公共读取限流前，管理端已验证目标分享任务和公开评论 DTO 可读；当前版本增加
  临时微信身份限流后，必须在真实小程序场景再次验证。
- `getMyRoleV2` 无可信身份时安全返回普通用户/身份校验失败，不授予管理员。
- 最终版 `dataRetentionV2` 已手动执行：任务、上传、头像、反馈、归因、限流桶和终态会话
  全部返回 0 个待处理项，函数成功结束，现有数据未被误删。
- 2026-08-07 真实 DevTools 朋友圈 scene 1154 公共读取成功；首次公共限流桶不存在时不再
  抛错。详情只读动作守卫、好友/朋友圈分享 payload 和公开评论读取无控制台错误或异常。

## 仍阻塞正式上线

- 用户亲自确认 2026-08-07 新版政策后，在 DevTools 验证同意同步、身份化 feed/好友分享、
  `msgSecCheck`、`imgSecCheck`、地理查询和头像替换清理。
- iOS、Android、双账号、并发举报、弱网/断网和真实分享验收。
- 在公众平台完成并核验隐私保护指引、类目、权限声明和微信小程序备案。
- 配置可查询的函数错误日志、告警和每日保留任务失败告警；当前 CLS 未开通。
- 2026-09-29 前由负责人决定续费；本次整改没有购买套餐或开启自动续费。

操作与验证命令见 `CLOUDFUNCTION_DEPLOY.md`，总门槛见 `LAUNCH_TODO.md`。
