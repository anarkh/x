# 云函数部署与验证手册

> 目标：把 `cloudfunctions/` 下的三个云函数正确部署到 CloudBase 环境
> `cloud1-d4ga42hl16934fbdf`（ap-shanghai / 上海），并完成上线前验证。
> 适用 AppID：`wx288b09ef9e6a3caf`
> 本手册所有操作在**微信开发者工具（DevTools）+ 微信公众平台/云开发控制台**完成；
> 仓库内无法代做的动作（装依赖、设超时、建集合、配安全规则）都在这里列成可勾选步骤。

---

## 0. 事实基线（部署前必读）

以下是从代码里核实出来的权威信息，手册后续步骤都依据它，避免照搬过时清单：

- **云函数共 3 个**（不是旧清单说的 2 个）：
  - `posts` — 帖子/评论/反馈/信任动作/传播归因/图片上传，唯一使用 OpenAPI 内容安全的函数
  - `getMyRole` — 管理员角色查询
  - `dataRetention` — **数据归档定时任务**（隐私政策 180/90 天归档承诺的执行主体，漏部署=归档承诺落空）
- **环境绑定**：三者代码均用 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，自动绑定部署所在环境，**无需硬编码 envId**。
- **依赖**：三者都依赖 `wx-server-sdk@3.0.4`，且当前**都缺 `node_modules`**，部署前必须各自 `npm install`。
- **超时**：微信云函数本地 `config.json` **只支持 `triggers` 和 `permissions` 两类字段，不支持 `timeout`**。
  超时必须在 DevTools 云开发控制台按函数设置（见 §3）。默认超时 3 秒，取值范围 1–300 秒。
- **定时器时区**：微信云开发定时触发器时区为 **UTC+8（北京时间）**。
  `dataRetention/config.json` 现有 `"0 17 3 * * * *"` = **每天北京时间 03:17:00**，已符合预期，**无需修改**。

---

## 1. 安装依赖（三个函数各一次）

在项目根目录执行（或在 DevTools 里对每个函数右键「在终端中打开」后 `npm install`）：

```bash
cd cloudfunctions/posts && npm install && cd -
cd cloudfunctions/getMyRole && npm install && cd -
cd cloudfunctions/dataRetention && npm install && cd -
```

- [ ] `posts/node_modules` 已生成
- [ ] `getMyRole/node_modules` 已生成
- [ ] `dataRetention/node_modules` 已生成

> 也可用 DevTools 右键云函数目录 →「上传并部署：云端安装依赖（不上传 node_modules）」，
> 由云端安装依赖，避免本地 node 版本差异。二选一即可。

---

## 2. 上传部署三个函数

在 DevTools 中确认 `project.config.json` 的 `cloudfunctionRoot` 指向 `cloudfunctions/`，然后：

- [ ] 右键 `posts` →「上传并部署：云端安装依赖」
- [ ] 右键 `getMyRole` →「上传并部署：云端安装依赖」
- [ ] 右键 `dataRetention` →「上传并部署：云端安装依赖」
- [ ] 三个函数都出现在 云开发控制台 → 云函数 列表中，状态正常

> `posts/config.json` 已声明 OpenAPI 权限 `security.msgSecCheck` + `security.imgSecCheck`。
> 首次部署后权限可能有缓存延迟，若内容安全调用报权限错误，等几分钟或重新部署一次。

---

## 3. 设置超时时间（本地文件改不了，必须在控制台设）

路径：DevTools → 云开发控制台 → 云函数 → 选中函数 →「版本与配置 / 配置」→ 修改「超时时间」→ 保存。

| 函数 | 默认 | 建议超时 | 理由 |
|---|---|---|---|
| `posts` | 3s | **20s** | 跑数据库事务 + 文本/图片内容安全 API，3s 极易超时 |
| `dataRetention` | 3s | **60s** | 批量扫描归档（最多 200 页 × 100 条），3s 绝对不够 |
| `getMyRole` | 3s | 保持 3s 即可 | 只查一次 admins 集合，很快 |

- [ ] `posts` 超时已设为 20s
- [ ] `dataRetention` 超时已设为 60s

---

## 4. 创建数据库集合（共 6 个）

云开发控制台 → 数据库 → 新建集合。集合名必须与代码常量完全一致：

- [ ] `posts` — 任务帖子
- [ ] `post_reactions` — 信任动作（确认/过时/举报）
- [ ] `post_comments` — 评论
- [ ] `feedback_items` — 用户反馈及个人信息权利申请
- [ ] `viral_attribution_events` — 传播归因事件
- [ ] `admins` — 管理员列表

> 集合缺失不会导致函数崩溃（`getMyRole`、`dataRetention` 都对缺集合做了容错），
> 但业务读写会失败，所以 6 个都要建。

---

## 5. 配置集合安全规则（最小权限）

代码里所有读写都经 `posts`/`getMyRole` 云函数、以管理员校验的 OPENID 上下文完成，
**客户端不应直连数据库读写**。在 云开发控制台 → 数据库 → 对应集合 →「权限设置」→「自定义安全规则」：

- [ ] `posts`、`post_reactions`、`post_comments`、`feedback_items`、`admins`：
  客户端不可直接读写，全部经云函数。安全规则设为：
  ```json
  {
    "read": false,
    "write": false
  }
  ```
  （云函数以 admin 身份访问，不受此规则限制；前端一律走 `wx.cloud.callFunction`。）
- [ ] `viral_attribution_events`：仅服务端可写，客户端不可读写，同样 `{ "read": false, "write": false }`

> 若你的前端有任何 `db.collection(...)` 直连读取，需要改走云函数后再收紧规则；
> 当前代码是全部走云函数的设计，可直接按上面收紧。

---

## 6. 创建索引

依据代码里实际的查询形态（`cloudfunctions/posts/index.js`），需要的索引如下。
注意：实际查询是**等值过滤 + 单字段排序**，不是旧清单写的三字段组合索引。

云开发控制台 → 数据库 → 对应集合 →「索引管理」→ 新建索引：

- [ ] `post_comments`：字段 `lastReportedAt`（降序），单字段索引
  - 支撑管理员举报队列：`where(reportCount>0, retired!=true).orderBy('lastReportedAt','desc')`
- [ ] `post_comments`：字段 `createdAt`（降序），单字段索引
  - 支撑评论列表：`where(postId, status='visible', retired!=true).orderBy('createdAt','desc')`
  - 可选增强：组合索引 `postId(升序) + createdAt(降序)`，评论量大时更快
- [ ] `posts`：字段 `createdAt`（降序），单字段索引
  - 支撑首页列表：`where(retired!=true).orderBy('createdAt','desc')`
- [ ] `posts`：字段 `markerId`（降序），单字段索引
  - 支撑 `nextMarkerId()` 取最大 markerId

> 索引不是硬阻塞（无索引也能查，只是慢/有条数上限告警），但种子期后数据量上来会明显变慢，
> 上线前建好这几个即可。`_id`/`openid` 等主键微信自动建索引，无需手动。

---

## 7. 云存储

- [ ] 已开通云存储（发布图片依赖 `cloud://` fileID）
- [ ] 上传路径为 `posts/{时间戳}_{序号}_{随机数}.{ext}`（代码 `prepareUpload` 已随机化，公开 fileID 不含稳定用户标识）
- [ ] 存储安全规则：所有用户可读、仅经云函数/已登录用户可写（按控制台模板选「所有用户可读，仅创建者可写」或自定义）
- [ ] 允许的图片类型：jpg/jpeg/png；单张 ≤ 1MB；最大 750×1334（代码 `imgSecCheck` 前会校验，不符拒绝）

---

## 8. 部署后验证（真实 AppID + 真实云环境）

### 8.1 云读写闭环
- [ ] 控制台手动在 `posts` 集合建一条测试记录，确认可读
- [ ] 小程序端 `wx.cloud.callFunction({name:'posts', data:{action:'list'}})` 返回列表
- [ ] `getMyRole` 对非管理员返回 `{role:'user'}`；把自己 openid 加进 `admins`（`role:'admin', enabled:true`）后返回 `{role:'admin'}`
- [ ] 发布带图任务：`prepareUpload` 返回 cloudPath → 上传 → 生成 `cloud://` fileID → 帖子可见

### 8.2 内容安全（posts 函数，需真实 AppID 才生效）
文本走 `msgSecCheck` v2；scene 映射：**post title=3、post body=3、comment=2**；仅 `suggest=pass` 放行。
- [ ] 正常文本：通过
- [ ] 明显违规文本：被拦截（review/risky）
- [ ] 触发 87014（高风险）：被拦截
- [ ] 图片 `imgSecCheck`：正常图通过、违规图拦截
- [ ] 故意制造权限缺失/超限图：**fail closed**（拒绝而非静默放行）

### 8.3 隐私弹窗（对应已配置的《隐私保护指引》）
- [ ] `wx.getPrivacySetting` 返回 `needAuthorization` 与 `privacyContractName`（说明指引已生效）
- [ ] 真机首次 `getLocation` / `chooseMedia` 前弹出官方隐私弹窗
- [ ] 拒绝隐私弹窗或拒绝相册/摄像头：选图不再静默无反应（`handleImagePickFailure` 引导去设置）

### 8.4 定时归档（dataRetention）
- [ ] 控制台 → 云函数 → `dataRetention` → 触发器：确认 `dailyRetentionSweep` 存在、cron=`0 17 3 * * * *`（北京 03:17）
- [ ] 手动「云端测试」执行一次，日志无报错，返回 `{retiredPosts, retiredComments, retiredReactions, ...}`
- [ ] 确认它只给记录打 `retired:true` 标记，**不物理删除**（符合项目铁律）

---

## 9. 常见坑

- 内容安全报权限错误：`posts/config.json` 的 openapi 权限有缓存延迟，重新部署或等几分钟。
- `msgSecCheck` 需要传合法用户 OPENID，游客态不应触发云端内容安全（代码已按 openid 缺失走 unavailable→fail closed）。
- 定时器不要写多个：微信定时触发器数组目前仅支持 1 个。
- 本地 `config.json` 写了 `timeout` 会被忽略（微信不支持），别以为设过了——超时只认控制台。
