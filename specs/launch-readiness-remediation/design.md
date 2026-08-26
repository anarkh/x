# 上线整改设计

## 总体边界

客户端继续以 `utils/store.js` 为业务边界；`postsV2` 事件云函数承担公开读取、身份授权、
内容安全、幂等和跨集合事务；`dataRetentionV2` 只由定时触发器运行。开发 mock 与生产共享
模式由显式配置隔离，不再通过失败回退混用。

```mermaid
flowchart LR
  A["小程序页面"] --> B["store / privacy / profile 边界"]
  B -->|"公开分享限流只读 get / listComments"| C["postsV2 云函数"]
  B -->|"已同意的写操作"| C
  C --> D["业务集合"]
  C --> E["user_accounts + rate limits"]
  C --> F["微信内容安全"]
  G["每日定时触发器"] --> H["dataRetentionV2"]
  H --> D
  H --> I["Cloud Storage"]
```

## 数据模型

### `user_accounts`

- `_id`: 对 OPENID 的单向哈希，不对客户端公开。
- `status`: `active` / `blocked`。
- `agreementVersion` / `privacyVersion` / `consentedAt` / `withdrawnAt`。
- `nickname` / `avatarUrl`: 经服务端审核的公开资料。
- `createdAt` / `updatedAt`。

集合客户端权限为 `read:false/write:false`；文档 ID 由服务端对 OPENID 单向散列后确定。

### `rate_limit_buckets` / `upload_sessions`

- 限流桶按用户散列、动作和时间窗确定文档 ID，在事务中累加。
- 上传会话绑定用户散列、用途、随机对象路径、过期时间和最终实体，客户端不能伪造归属。

### `system_counters`

- `_id: post_marker_id`，`value` 为最近已分配 marker ID。
- 仅云函数在创建任务事务中读写。

### 现有实体扩展

- Post: 新增 `location: Geo.Point(longitude, latitude)`、`closedAt`、`requestIdHash`。
- Comment / Feedback: ID 由 `OPENID + requestId` 的哈希确定，保证重试幂等。
- 关闭、隐藏、举报自动隐藏时写入 `closedAt`；旧关闭记录迁移时以迁移时间作为保守起点。

## API 与授权

- 公开分享允许：仅显式带 `publicShare=true` 的 `get` / `listComments`。它使用平台注入的
  临时 OPENID 单向哈希做限流，但返回公共 DTO，`isMine=false`、`reportedByMe=false`，
  不建立业务账户或写归因记录。
- 普通好友分享在当前同意已同步时走身份化读取；朋友圈单页、未同意或同意同步失败时才走
  公开读取，避免发布者和评论者丢失本人状态。
- 无需已有同意：`recordConsent`、`withdrawConsent`、个人信息权利申请。
- 需要账户状态和当前同意：`list`、`create`、评论、信任动作、资料更新、普通反馈、归因和上传准备。
- 管理动作继续逐请求查询 `admins`，并叠加账户状态校验。
- `updateProfile` 支持昵称或头像局部更新，对实际变更项执行审核；创建任务/评论不信任
  客户端作者字段。

## 内容与文件安全

- 文本场景映射覆盖标题、正文、地点、昵称、评论、反馈正文。
- JPG 使用 SOF marker、PNG 使用签名和 IHDR 解析实际类型与尺寸；后缀只作为提示。
- 客户端 `wx.compressImage` 在基础库 2.26.0+传入 `compressedWidth` / `compressedHeight`，上传后仍由云端复核。
- 头像使用 `uploads/avatars/<随机值>.<ext>`；任务图片使用 `uploads/posts/<随机值>.<ext>`；
  客户端只把 base64 交给云函数，云函数审核后写入只读存储边界。

## 幂等、事务与失败语义

- 页面在一次提交生命周期内保存 request ID；编辑有效载荷后生成新 ID，失败重试沿用原 ID。
- 云端实体 ID 由 request ID 与 OPENID 哈希生成；事务先检查已存在实体，再创建或返回原结果。
- 任务创建事务同时分配 counter 和写任务。
- reaction 事务同时写确定性去重记录并更新计数/状态。
- resolve/hide 在事务中重读状态；hidden 不可被 resolve 覆盖。
- 云端已配置时，共享写操作不允许本地回退；读取失败通过页面错误态呈现。
- 图片提交结果不确定时不主动删除已上传文件，交由保留任务清理孤儿对象。

## 地理查询

- Post 保存 `location` Geo.Point，并在该字段创建 2dsphere/geo 索引。
- 列表请求携带中心和半径，云函数使用 `geoNear` 返回最近任务并限制数量。
- 详情页传入 app 当前中心计算距离。

## 保留与迁移

- `dataRetentionV2` 只有在子评论、反应与任务图片处理全部成功后才归档父任务；错误向上抛出使平台记录失败。
- 关闭任务使用 `closedAt < now-180d`；到期任务使用 `expiresAt < now-180d`。
- 旧图片路径复制到随机对象名、回写数据库后再删除旧对象；每步回读，失败不破坏旧引用。
- 定时器按每天 03:17 执行；函数权限显式拒绝客户端调用。
- 头像替换把旧上传会话标记为 `superseded`。清理前必须确认当前账户、未归档任务和未归档
  评论均不再引用旧 fileID；仍有引用时保留，删除失败记录重试状态。

## 部署与验证

- 使用 CloudBase 当前提供的最高运行时 `Nodejs20.19`；它在 2026-08 已超过 Node.js 上游
  维护期，因此保留平台升级依赖风险，并在平台提供新运行时时优先迁移。
- `wx-server-sdk` 使用当前兼容版本并从公共 registry 生成 lock；运行 `npm audit --omit=dev`。
- 新建集合、索引后部署后端，再部署客户端依赖的行为；所有写操作通过 MCP 执行并回读。
- 自动检查覆盖 mock 隔离、公开限流只读、内容字段、图片签名/尺寸、幂等、事务优先级、保留重试和分享 payload。
- DevTools/真机与外部合规材料是独立门禁。

## 风险与回滚

- 线上写操作前记录资源和权限现状；集合/索引为增量创建。
- 函数代码部署前保留当前 commit 和平台代码哈希；部署失败时不继续权限切换。
- 图片迁移采用复制→回读→数据库更新→删除旧对象顺序。
- 公开分享读取仍要求微信平台注入临时 `OPENID`；`postsV2` 内部仅允许显式的
  分享 `get` / `listComments` 在无业务账户同意状态时执行，并按临时身份限流。
