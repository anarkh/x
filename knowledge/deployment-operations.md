# 部署与运行

## 当前云环境

2026-07-31 使用 CloudBase CLI 只读核验：

| 项目 | 核验结果 |
| --- | --- |
| 环境 ID | `cloud1-d4ga42hl16934fbdf` |
| 状态 | `NORMAL` |
| 地域 | `ap-shanghai`（中国大陆上海） |
| 数据库 | `RUNNING`，`ap-shanghai` |
| 云存储 | `NORMAL`，`ap-shanghai` |
| 云函数命名空间 | `ap-shanghai` |
| 静态存储 | `online`，`ap-shanghai` |

地域是平台实时元数据，不从环境 ID 推断。切换环境或迁移资源后必须重新执行详情核验。

## CloudBase 资源

正式共享模式需要：

| 资源 | 用途 |
| --- | --- |
| `posts` | 任务 |
| `post_reactions` | 用户信任动作与去重 |
| `post_comments` | 评论、举报和隐藏状态 |
| `feedback_items` | 反馈与个人信息权利申请 |
| `viral_attribution_events` | 最小分享归因事件 |
| `admins` | 管理员身份 |
| Cloud Storage | 任务图片 |

客户端不应直接读写这些业务集合，生产安全规则应只允许云函数访问。

## 必要索引

- `post_comments(postId, status, createdAt desc)`：普通评论列表。
- `post_comments(reportCount, lastReportedAt desc)`：管理员举报队列。

实际索引字段顺序必须以部署后的查询计划验证；缺失索引是部署阻塞，不应被解释为空数据。

## 云函数

部署：

- `cloudfunctions/posts`
- `cloudfunctions/getMyRole`
- `cloudfunctions/dataRetention`

`posts/config.json` 必须声明：

- `security.msgSecCheck`
- `security.imgSecCheck`

部署后权限可能存在缓存延迟。必须分别验证正常文本、`review/risky`、错误码 `87014`、
权限缺失和图片超限/异常，而不是只验证一次成功请求。

`dataRetention` 每日 03:17 运行归档任务：任务及其评论/信任动作、反馈在到期 180 天后
标记为 `retired`，分享归因日志在 90 天后标记为 `retired`。归档数据停止进入业务查询，
但不会被主动物理删除；部署后必须确认 `dailyRetentionSweep` 定时触发器存在。

## 云存储

- 上传路径在 `posts/` 下随机化，不包含稳定用户标识。
- 保存到任务中的值只使用 `cloud://` fileID。
- 上传后由云函数下载并执行图片安全检查。
- 配置容量上限、访问规则和过期任务图片清理策略。

## 运行模式

| 条件 | 行为 |
| --- | --- |
| CloudBase 未启用 | 使用本地 mock / storage，适合开发 |
| CloudBase 已启用且法律同意有效 | 使用共享云端路径 |
| 法律同意缺失或已撤回 | 停止新的云端业务读取和归因 |
| 内容安全不可用 | 发布/评论明确失败 |
| 管理通道不可用 | 举报/隐藏/审核明确失败 |
| 归因上报失败 | 不阻塞主业务，保留最小本地事件 |

## DevTools 服务端口

仓库保留只读检查和显式恢复工具用于诊断 WeChat DevTools 服务端口。端口不可达只说明当前
环境无法执行自动 smoke；它不能证明 UI 失败或通过。任何退出/重开 DevTools 的动作都应
显式选择，默认诊断不得产生副作用。

## 上线后监控

至少监控：

- 云函数调用量、错误率、延迟和冷启动。
- 数据库读写量与索引错误。
- 存储用量、上传失败和清理任务。
- 内容安全不可用/风险拦截比例。
- 用户举报、评论审核积压和反馈。
- 分享落地、转化和二跳事件的聚合趋势，不采集额外个人信息。

完整发布门槛见 [[release-readiness|上线状态与路线图]]。
