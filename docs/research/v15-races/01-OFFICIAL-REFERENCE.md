# 官方只读对照：MiniMax-AI/minimax-code @ 83d6ef82

> 性质：**官方实证（只读）**。本地源码位于 `/workspace/v14/official-src`，只读访问，
> 未修改、未编译、未执行官方测试；官方侧结论均为源码静态实证。官方仓库没有
> Android `BUNNY_PREVIEW=true` 移动宿主与内置 WebView 浏览器入口，不能据此放宽
> Android 浏览器/系统权限。

## 1. 固定 SHA 与校验和

- HEAD：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 只读快照：`/workspace/v14/official-src`
- 文件 SHA-256（本轮本地计算）：

| 参考文件 | 相对路径（默认自 `packages/local-runtime-v2/src/` 起） | 行数（`wc -l`） | SHA-256 |
| --- | --- | ---: | --- |
| approval.service.ts | `service/permission/approval.service.ts` | 452 | `f4a80212d3fa5677e3130c4e7d330507ba23f7900eb1ae7cf3fab3d78336428d` |
| permission-request-helpers.ts | `service/permission/approval/permission-request-helpers.ts` | 82 | `24dfa95f0c089c39340ef36ffed700ebadd600978cea65f4fc97c3e2f086a378` |
| request-contracts.ts | `service/permission/request-contracts.ts` | 182 | `058fcdd8e4e77ac1207c3984966d6ad73fce31f8c15343d0cfed181dc37cf7ab` |
| bunny-permission-ask-origin.ts | `application/session/bunny-permission-ask-origin.ts` | 182 | `5a5cfbd92bffb1f0821fdc388da996358694df9f180412a61db069974872c509` |

运行器 `official` 套件 2 项均 PASS：`official:sha` 校验 HEAD；
`official:approval-semantics` 校验 claim、reply skip、abortSession、指纹去重、无
`expiresAt` 字段、无 `setTimeout` TTL 定时器、无 SQLite。`results.meta.officialFacts`
中行数按 `split('\n')` 统计（含末尾空行，分别为 453/83/183/183）。

## 2. 官方审批语义（逐段实证）

### 2.1 内存 pending 与指纹去重

- `approval.service.ts:53-62`：`pendingPermissionRequests`、`requestStates`、
  `origins`、`askLabels` 均为进程内 `Map`，没有数据库表或持久化写入。
- `approval.service.ts:66-79`：`begin` 先调用
  `findPendingLocalPermissionRequest(...)`；命中已有 pending 请求时只
  `attachWaiter` 并返回同一 `requestId`，日志记为 `deduped`。
- `permission-request-helpers.ts:38-59`：去重指纹按同一 `sessionId`、`requester`、
  `toolName`、`agentName`、`parentToolCallId` 与规则内容指纹匹配。
- `permission-request-helpers.ts:61-69`：规则指纹是 `ruleContent + matcher` 排序后的
  JSON；不包含工具参数、目标版本或过期时间。

### 2.2 一次性 claim 与结算

- `approval.service.ts:343-347`：`claim(record)` 仅当
  `requestStates.get(requestId) === 'pending'` 时改为 `'settling'` 并返回 true；
  重复回复、dismiss 或重复 abort 失败并跳过。
- `approval.service.ts:132-184`：`reply(requestIds, decision)` 逐个 `claim`；
  失败项记 `skipped` 且不 settle；成功项在规则持久化后 `settle`，发布
  `permission.resolved`。异常时降级 `settle(record, 'deny')`。
- `approval.service.ts:218-232`：`dismiss` 同样先 `claim`，成功后 `settle(record, 'deny')`。
- `approval.service.ts:349-365`：`settle` 仅处理 `'settling'` 状态，删除 pending 记录与
  元数据，结算所有 waiter，并发布全局 `permission.resolved` 事件。

### 2.3 会话中止

- `approval.service.ts:234-247`：`abortSession(sessionId)` 遍历本会话 pending 记录，
  对每个可 claim 的记录执行 cleanup 与 `settle(record, 'deny')`；已结算或非 pending
  请求不会被二次改写。它是按 session 粒度、失败关闭的语义，不等同于 Android 的
  任务取消结算（Android 任务取消还需要把权限存储行落到终态并可回执）。

### 2.4 无 TTL / 无 SQLite

- 四份文件均无 `expiresAt` 字段：`request-contracts.ts:8-37` 的
  `LocalPermissionRequest` 只有 `createdAt`，没有过期时间。
- `approval.service.ts` 无 `setTimeout` 或后台定时器；四个参考文件均无
  `sqlite`/`Database` 访问。
- `request-contracts.ts:44-69`：`readPermissionDecision` 把
  `allow/allow-always/allow-for-agent/allowAlways/allowOnce` 归一化为
  `allowOnce/allowAlways`，`deny` 保持 `deny`；`readLocalPermissionMode` 识别
  `default/acceptEdits/bypassPermissions/auto/off`。
- `request-contracts.ts:71-90`：序列化到全局事件的字段包含
  `requestId/sessionId/turnId/agentName/toolName/ruleContents/.../createdAt`，
  不包含 TTL 或移动端回执字段。

### 2.5 官方 ask 路由与任务归属

- `bunny-permission-ask-origin.ts:82-94`：
  `createBunnyPermissionAskOrigin` 若请求来自已分派且未完成的任务，走
  `taskRoute`；否则仅在存在 `turnId` 时走 `mainSessionRoute`。
- `:97-111`：`taskRoute` 通过任务原始通道计算 origin，读取绑定 root 会话作为
  `routeOwnerSessionId`，并带 `taskTitle: session.title || sessionId` 供同一聊天中
  多个任务区分；title 只用于展示，不作为请求身份。
- `:118-127`：读取 root 会话失败时返回 `undefined`，上层保持失败关闭，不猜测归属。
- `:130-145`：`mainSessionRoute` 只在当前会话确实是该 agent 的 root 且回复通道
  完整时返回 origin；`:148-182` 校验 reply address 字段完整性。

## 3. 官方实证 / Android 适配 / 产品要求分层

| 主题 | 官方实证（只读） | Android 适配（V14 实际代码） | 产品要求（不可放宽） |
| --- | --- | --- | --- |
| 待审批记录 | 进程内 Map；无持久化、无 TTL | SQLite `preview_permission_requests`，60s TTL（`bunny-actions.mjs:450`），表无账号列（`bunny-permissions.mjs:53-73`） | 过期、跨来源、跨会话、跨账号卡必须拒绝；不得把内存实现当放宽理由 |
| 去重/同标题 | 指纹去重仅针对同会话同工具/规则；不按标题 | 每个卡 `permissionCard` 生成独立 `perm_` requestId；不同 ID 同 digest 并存 | 一张审批不能影响另一张；同标题/同工具参数不是授权身份 |
| 并发/重复点击 | `claim` 将 pending→settling，重复 reply 跳过 | 主聊 `createApprovalQueue` + 权限存储条件 UPDATE；任务 `resolvePermission` 在控制锁内校验并 claim | 同一 requestId 最多一次 allow、最多一次执行 |
| 取消/中止 | `abortSession` 仅将本会话 pending 置 deny 并删除内存记录 | 主聊 `/stop` 撤销当前 pending 并取消队列；任务 `cancelTask` 只取消任务请求/输入，未结算权限存储（DEF-V15R-01） | 取消后零执行、持久状态与回执终态可核对；不得留下 pending/claimed 僵尸 |
| 过期 | 无 TTL 字段/定时器 | claim 条件 `status='pending' AND expires_at > now`；主聊队列 `expired()`、任务执行前 `checkClaim` 复核 | 到期及之后必须拒绝，已批准排队超 TTL 不得执行 |
| 回执 | 无移动端 `/permission receipt` | `permissionReceipt` 按 owner 校验 requestId/source/askId，投影 pending/claimed/expired/outcome | 回执不得泄露参数/正文/结果，不得跨会话/跨账号串线 |
| 重启恢复 | 无 SQLite，进程重启无恢复语义 | `recoverInterrupted` 把 claimed→completed/needs_review；任务恢复不重放已批准动作 | 断线/重启后旧批准不重放；不确定状态标 `needs_review` 而非成功 |
| 账号 | 官方无移动端账号切换语义 | 权限表无 account/generation 列；来源匹配仅 `kind/sessionId`；真实切号运行时为 NOT_RUN | 切号必须隔离存储/重建宿主或撤销 pending；禁止串号 |
| 浏览器/WebView | 官方无 Android 内置 WebView 入口 | 主机对浏览器问句始终出卡；Flutter 自动路径与 Kotlin 租约另有约束 | 不得以官方名义放宽浏览器权限或绕过人工接管/Android 原生权限 |

## 4. 缺口

- 官方仅提供静态源码实证；沙箱未安装官方 workspace 依赖与构建工具链，未执行官方测试
  （`notrun:official-runtime`）。
- 官方无 Android ARM64 `BUNNY_PREVIEW=true` 宿主、任务调度器、SQLite 权限表、Flutter
  `ApprovalLedger` 与 WebView/Kotlin 租约路径，相关结论以 Android 真实源码和本地
  Node/SQLite 用例为准；真机端到端归入 `blocked:android-arm64-preview`。
- 本次官方对照未发现可借用来放宽 Android 审批、浏览器或系统权限的条款。
