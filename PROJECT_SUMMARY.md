# Street Tasks 项目总结

Street Tasks（街区任务）是地图优先的原生微信小程序，用于发布、浏览和校准附近短时信息。
当前产品包含地图 feed、发布、详情、评论、确认/过时/举报、任务关闭、轻量管理、个人资料、
活动记录、反馈、好友/朋友圈分享和隐私同意。

## 技术形态

- 原生微信小程序：`.js`、`.json`、`.wxml`、`.wxss`，无页面 bundler。
- 位置：微信 `map` / `wx.getLocation`，`gcj02`。
- 页面数据边界：`utils/store.js`；同意：`utils/privacy.js`；身份：`utils/auth.js`。
- 生产后端：CloudBase `postsV2`、`getMyRoleV2`、`dataRetentionV2`。
- 数据：10 个全拒绝客户端直连的集合、Cloud Storage、微信内容安全 OpenAPI。
- 自动检查：`npm run check` 汇总 JSON、知识库和 30 个 readiness 脚本。

## 生产行为

- 生产配置只读取真实共享数据；云端失败不回退 mock 或本机成功。
- mock 只在 CloudBase 未启用且显式开发开关开启时使用，并显示“开发示例”。
- 附近 feed 使用 `Geo.Point`、2dsphere 索引和 `geoNear`，最多 100 条。
- 发布、评论、反馈和上传使用 request ID 幂等；关键状态更新与 marker 分配使用事务。
- 标题、正文、地点、昵称、评论、反馈和图片在服务端内容安全 fail closed。
- 客户端不能直写存储；图片由云函数校验并写入随机 `uploads/posts` / `uploads/avatars` 路径。
- 好友分享中已同意用户保留本人状态；未同意/同步失败与朋友圈 scene 1154 只读目标任务。
- 公共分享读取使用临时微信身份哈希限流，不建立账户或返回 raw 身份。

## 主要页面

| 页面 | 职责 |
| --- | --- |
| `pages/map` | 定位、附近 marker、分类、列表抽屉和随机发现 |
| `pages/publish` | 四类任务、位置、有效期和最多四图发布 |
| `pages/detail` | 详情、评论、信任动作、关闭和分享接收 |
| `pages/admin` | 任务/评论审核、隐藏/关闭和反馈查看 |
| `pages/me` | 资料、头像、统计、管理和隐私入口 |
| `pages/my-posts` / `pages/activities` | 当前用户发布与参与记录 |
| `pages/feedback` | 普通反馈和个人信息权利申请 |

## 状态与保留

- 3 次过时反馈使任务进入 `stale`；2 次举报使任务进入 `hidden`。
- 同一用户的同类信任动作/评论举报去重；评论 2 次举报后隐藏。
- `hidden` 和 `resolved` 是关闭状态，不接受新评论或信任动作。
- 到期/关闭任务 180 天后按子记录、图片、上传会话、父任务顺序归档；失败可重试。
- 反馈 180 天、分享归因 90 天后归档；过期限流桶和 90 天前终态上传会话元数据删除。
- 更换头像后，旧对象仍被账户、未归档任务或可见评论引用时保留；无引用后删除。

## 2026-08-04 部署状态

- 真实环境 `cloud1-d4ga42hl16934fbdf` / `ap-shanghai` 为 NORMAL。
- 三个 V2 函数为 Active，18 个 V2 索引与每日 03:17 retention 触发器已回读。
- 10 个集合全部禁止客户端读写，存储权限为 READONLY。
- 10 条历史任务、3 个稳定图片路径和 10 条临时头像引用完成迁移。
- 三个 V2 函数生产依赖审计为 0 个已知漏洞。

项目仍未达到正式上线条件：微信小程序备案、法律/平台终审、DevTools、iOS/Android、双账号、
弱网、真实分享/内容安全/头像替换和生产日志告警仍未完成。完整门槛见 `LAUNCH_TODO.md`，
长期事实以 `knowledge/` 为准。
