# 分享与归因

## 设计目标

分享帮助短时信息触达可能在现场的人，但不能把社区信号包装成真实性保证，也不能借分享
读取或推断联系人、群聊和社交关系。

## 四种上下文

| 上下文 | 入口 | 主要界面 |
| --- | --- | --- |
| 发布成功 | `from=publish` | 发布者专属扩散提示 |
| 普通详情 | 无特殊来源 | 谨慎的好友分享入口 |
| 分享接收 | `from=share` | 先看状态与评论，再确认或补线索 |
| 接收者二跳 | `source=receiver` | 动作成功后的转述理由、场景建议和接力 |

这些提示互斥展示，避免同屏出现多个竞争性传播 CTA。发布者专属状态不会继续传给接收者。

## 分享渠道

- 好友分享：路径至少包含任务 `id` 和 `from=share`。已完成当前同意的用户走身份化读取，
  保留 `isMine` / `reportedByMe`；未同意或同意同步失败时只回退目标任务公共 DTO。
- 朋友圈：仅低风险 `active` 任务开放，使用 `source=timeline` 和
  `shareChannel=timeline` 区分渠道。
- 风险、关闭、过期、隐藏、未知或加载失败的任务不开放鼓励性朋友圈/二跳入口。

## 朋友圈平台约束

朋友圈分享受微信平台能力限制，属于产品必须遵守的工程边界：

- 朋友圈从基础库 `2.11.3` 起支持；低版本或不支持 `onShareTimeline` 的环境必须退化为
  仅好友分享。
- 详情页必须同时实现 `onShareAppMessage` 和 `onShareTimeline`。`wx.showShareMenu` 的
  `menus` 若展示 `shareTimeline`，就必须同时展示 `shareAppMessage`，禁止只开朋友圈菜单。
- 菜单显隐基于加载后的最新任务状态，而不是只看入口 query；只有确认开放朋友圈才传
  `menus: ['shareAppMessage', 'shareTimeline']`。
- `onShareTimeline` 只能返回 `title`、`query`、`imageUrl`、`promise`，不支持自定义
  `path`。任务 `id`、来源和渠道只能挂在 `query` 上。
- 朋友圈打开是小程序单页模式（scene `1154`）：`tabBar` 不渲染、没有业务账户同意状态、
  本地存储隔离，定位/联系人/媒体等能力受限。CloudBase 仍可能向云函数注入临时微信身份；
  服务端只用其单向哈希做公开读取限流，不建立账户或返回本人状态。详情页必须保持只读可读，
  不得自动触发受限能力或把用户困在多页流程中。
- 朋友圈卡片 `imageUrl` 应使用安全的分类默认图或应用默认分享图；失物照片、个人头像、
  聊天截图、可识别门牌等隐私风险图片不得作为卡片图，没有安全图片时可不返回 `imageUrl`。

## 接收者行动与二跳

低风险分享接收者可直接：

- 确认任务仍有效。
- 补充一条评论线索。

只有动作真正成功后才出现二跳提示。重复动作、失败、被拦截或风险态不能显示“已成功”
语义。二跳路径可携带 `receiverAction=confirm` 或 `receiverAction=comment`，让下一位用户
理解上一跳发生了什么。

场景建议是“可能适合转给现场附近的人”等泛化建议，不是联系人推荐。禁止在路径或事件中
加入 `contactId`、`groupId`、`openId`、好友列表、群名或受众身份。

## 归因链路

客户端使用：

- `share_id`：当前分享节点。
- `parent_share_id`：上一个分享节点。
- `share_depth`：`1`、`2` 或 `2_plus`。
- `attribution_session_id`：本次落地会话。

事件类型：

- `share_detail_landing`
- `share_detail_loaded`
- `share_detail_blocked`
- `share_confirm_success`
- `share_comment_success`
- `share_relay_intent`
- `share_relay_success`

允许的业务字段只包括事件类型/时间、会话和分享 ID、任务 ID/分类/粗粒度状态、来源与渠道、
转化动作、结果、阻塞原因、是否发布者、粗粒度距离桶和应用版本。

可选的 `user_id_hash` 是对现有用户 ID 的不可逆哈希（如 `u_hash_` 前缀），仅用于粗粒度去重，
不得写入 raw OpenID、UnionID 或可反推的原始身份。

严禁记录：

- 评论正文、任务正文或公开联系方式。
- 联系人、群聊、群成员或分享目标。
- raw OpenID、UnionID 或内部用户 ID。
- 精确经纬度；距离只能使用 `0_500m`、`500m_1km`、`1km_3km`、`3km_plus`。

## 失败语义

归因是 best-effort 指标，不得阻塞详情、评论、确认或分享。客户端可先保存最多 100 条本地
最小事件；云端上报失败不能显示为主业务失败，也不能扩大采集字段来“补证据”。

## 人工验收旅程

真实 WeChat 环境至少覆盖：

1. 首跳好友分享与 `from=share` 落地。
2. 接收者确认成功与二跳 `receiverAction=confirm`。
3. 接收者评论成功与二跳 `receiverAction=comment`。
4. 二跳来源、父子 share ID 和深度连续。
5. 普通详情与风险态入口互斥。
6. 朋友圈渠道 payload 和单页落地语境。
7. 风险任务不暴露朋友圈或鼓励性接力。

这些旅程当前属于 [[release-readiness|未验证项]]。
