# 风险、观察与主控接线点

## 1. 缺陷分级

- **P0/P1：无**（首轮 284 项中无失败，未发现阻塞发布或可被利用越权的缺陷）。
- P2 风险/观察 3 项，P3 观察 1 项。以下级别为 QA 建议，供主控与各组排序。

| ID | 级别 | 类型 | 结论 | 触发/证据 | 建议 |
| --- | --- | --- | --- | --- | --- |
| RISK-V15M-01 | P2 | 运行时未测风险 | 切号运行时未验证。权限表无账号列，来源只有 `kind/sessionId/runId/userMessageId`；同库切换账号若复用同一 `mainSessionId`，旧待审批卡可能被新账号主聊按来源领取 | `bunny-permissions.mjs:52-73`（表结构）；`bunny-preview.mjs:476-501`（单 `dataDir`、插件 `owner\|generation` 绑定）；`account_pages.dart:153`（`account.select`）；`notrun:account-switch-runtime` | V15 复测前提供切号夹具：验证切号时是否重建 `dataDir`/宿主、是否撤销 pending 卡；若同库复用，需在 claim/source 增加账号或 generation 绑定 |
| OBS-V15M-01 | P2 | 口径差异 | Android `bypassPermissions` 与官方 `ask-gate.ts`「UI 不再出现权限卡」不同：Android 在 bypass 仍保留 9 类始终审批集合（第三方搜索、MCP/Android 远程、Ubuntu、浏览器问句、主控任务卡动作、phone、notes、MMX、计划） | `bunny-actions.mjs:419-423`；`coord:main:web-search:custom:bypass`、`coord:main:notes:work-ledger:bypass-still-asks`、`coord:main:assignment_*:bypass-still-asks`；官方对照 `ask-gate.ts:72-86` | 作为产品不变量记录并测试；禁止后续以“对齐官方”为由删除这些提前返回或任务控制分支 |
| OBS-V15M-02 | P2 | 结构耦合 | `assignment_create` 双语义：`permissionRequired` 矩阵返回高风险，但真实 `coordinate` 普通派发在门控前分支直接 `createTask`（default/bypass 均 0 卡）；`review_of/takes_over` 才走主控卡片分支 | `bunny-actions.mjs:2448-2507`（普通分支） vs `:2253-2280`（主控卡片分支） vs `:2672-2676`（通用 gate）；`coord:main:assignment-create:default/bypassPermissions`、`:review-of` | 重构 `coordinate` 门控顺序时保持这两个分支语义并补回归；新增派工动作必须显式选择走普通分支或确认分支 |
| OBS-V15M-03 | P3 | 覆盖限制 | 任务角色（`role='task'`）完整执行器路径未在沙箱实例化；任务侧由 `registry:toolsForRequest:task`（21 项）、`source.kind='task'` 真实 `coordinate` 调用与 preview 静态行号覆盖 | `run.mjs` coordinate 套件；`bunny-preview.mjs:1246`；`bunny-actions.mjs:2672-2694` | V15 或真机环境补任务执行器端到端；本轮不将静态覆盖算作真机 PASS |

## 2. 已确认的非缺陷设计边界（不得放宽）

1. 模型文本、用户自由文本「允许」、网页正文、截图、关键词均不构成授权；只有结构化权限卡
   （schemaVersion/requestId/digest/targetVersion/source）能 allow/deny。
2. `ask_user` 只向用户提问，不授权任何工具；`APPROVAL_ACTIONS` 不含 `ask_user`。
3. Android 原生系统权限与权限模式相互独立；Manifest 显式移除
   `WRITE_SECURE_SETTINGS`、外部存储、`SYSTEM_ALERT_WINDOW`、`READ_PHONE_STATE` 等。
4. 浏览器 `manual` 人工接管优先于自动路径；`handoff/handback` 期间任务命令被拒。
5. 自动浏览/自动 MMX/Ubuntu 自动授权仅处理结构化、当前、未过期的任务请求，且前台、
   非切模式、lifecycle resumed、模式一致；服务端再次校验 `automaticMode`。
6. 权限卡 TTL 60 秒、一次性领取、过期 fail-closed、取消任务清 pending、跨来源拒绝。
7. 不新增常驻轮询、独立 Chromium、无关 Guest 唤醒；不改上游 pin、签名、构建配置、
   生产 CI 或锁文件。本组首轮未改产品源码。

## 3. 主控接线点与依赖清单

> 本组首轮只新增 `docs/research/v15-modes/` 与
> `dsh-go/tooling/bunny-reliability/v15-modes/`，未改共享产品文件。以下为后续修复/接线
> 所需符号与依赖，供主控与 A/B/C 组按“独立模块 + 单独接线提交”执行。

### 3.1 A 组：调度与引导

| 符号/位置 | 作用 | 依赖 |
| --- | --- | --- |
| `bunny-task-scheduler.mjs:694-699` `currentPermissionMode()` | 读取当前全局模式（仅三档，默认 `default`） | `preview.permission` 设置 |
| `bunny-task-scheduler.mjs:1612-1686` `resolvePermission({requestId,decision,sessionId,version,automaticMode})` | 校验 request/session/version/状态、`automaticMode === currentPermissionMode()`、一次性 claim | 权限表、任务请求记录、全局模式读取器 |
| `bunny-task-scheduler.mjs:1688-1729` `cancelTask` | 取消时清 pending 审批，后续不可批准 | 权限表/任务请求表 |
| `bunny-preview.mjs:1238-1251` | 任务轮次创建，`permissionMode: round.permissionMode`、`currentPermission: permission` | `round.permissionMode` |
| `bunny-preview.mjs:1260-1266` | handoff 轮次强制 `default` | handoff 数据 |
| `bunny-preview.mjs:1283-1293` | peer/refreshPeer 强制 `default` | peer 收件箱、请求 id |
| `bunny-preview.mjs:796-800` | 主聊 helper web 仅双侧 bypass 注入 | 本轮模式、当前全局模式、helper 限额 |

接线注意：全局模式收紧后，已处于 pending 的任务请求在 resolve 时因 `automaticMode` 不匹配被拒
（`scheduler:tighter-mode-mid-wait`）；UI 侧应刷新卡状态或重新签发，避免保留失效卡。

### 3.2 B 组：审批决策与回执

| 符号/位置 | 作用 | 依赖 |
| --- | --- | --- |
| `bunny-actions.mjs:419-436` `permissionRequired(mode,name,params,ctx)` | 纯函数门控：返回 `null`/`{highRisk:false}`/`{highRisk:true}` | `APPROVAL_ACTIONS`、`DESTRUCTIVE_ACTIONS`、`isWeb/isRemote/isUbuntu/isChief/isNote/isSchedule`、`browserQuestion` |
| `bunny-actions.mjs:201-207` `APPROVAL_ACTIONS` | 审批动作白名单（55 项） | `TOOL_REGISTRY`、主控/Ubuntu/远程/系统工具名单 |
| `bunny-actions.mjs:439-455` `permissionSignature/permissionDigest/PERMISSION_TTL_MS` | 签名、摘要、60s TTL | `node:crypto` |
| `bunny-actions.mjs:2672-2742` | 直接工具门控、卡片生成、replay 缓存、awaiting_approval | `permissionRequired`、`permissionCard`、`run.permissionOutcome`、`run.currentPermission` |
| `bunny-actions.mjs:2548-2557` | PTC 嵌套门控：web 双侧 bypass；child 跳过 gate 但无敏感工具 | `run.permissionMode`、`run.currentPermission` |
| `bunny-actions.mjs:2253-2280` | 主控动作卡片（`assignment_create(review_of/takes_over)`、send/stop/cancel 等） | `bunny-chief.mjs`、`APPROVAL_ACTIONS` |
| `bunny-actions.mjs:2300-2343` | notes 与 schedule 始终出卡分支 | `bunny-notes.mjs`、`bunny-cron-tools.mjs`、`permissionCard` |
| `bunny-permissions.mjs:16-40` `validatePermissionCard` | 校验 schema/requestId/action/digest/TTL/risk/source | `APPROVAL_ACTIONS`、`PERMISSION_TTL_MS` |
| `bunny-permissions.mjs:52-196` `createPermissionStore` | 表结构、create/get/claim/revoke/finish/markUncertain/recoverInterrupted | `Database`、权限表 |
| `bunny-permissions.mjs:234-254` `projectPermissionAsk`/`permissionReceipt` | 投影缺失记录为 skipped；回执归属校验 | 权限记录、来源字段 |
| `bunny-preview.mjs:262-466` `createPreviewSendController` | 预览发送/审批控制器：来源复核、automaticMode 校验、领取、提交 | 权限存储、ask 元数据、消息存储 |
| `bunny-preview.mjs:1107-1110, 2315-2319` | 读取/写入 `preview.permission`（三档白名单） | 设置存储 |
| `bunny-preview.mjs:2307-2314` | `/permission op=receipt` 回执接口（主聊/任务归属） | 权限存储、`permissionReceipt` |

接线注意：主控/Flutter 只能发送结构化 permission 决策；不得从文本/关键词推导 allow；
自动审批必须带正确的 `automaticMode` 且与当前模式一致；`source` 必须使用原卡来源。

### 3.3 C 组：WebView 与浏览器会话

| 符号/位置 | 作用 | 依赖 |
| --- | --- | --- |
| `bunny-browser.mjs:69-125` `browserQuestion(params)` | 生成公开浏览器问句；无问句返回 `''`，非法返回 `null` | `webInput`、`sensitiveValue`、`safeAddress` |
| `bunny-browser.mjs:195-200` `browserOwner(run)` | 判断当前轮次是否可操作浏览器 | `run.browser`、owner 标记 |
| `bunny-web-tools.mjs:54-83` `webInput` | 公开 HTTPS/查询过滤、凭据与 token 过滤 | URL 校验、凭据正则 |
| `bunny-browser.dart:517-554` `bunnyBrowserAutomatic` | 结构化请求 + 高风险 + 未过期 + 公开 HTTPS + 敏感词过滤 | `BunnyTaskRequest`、问句格式 |
| `bunny-browser.dart:597-621` `BunnyBrowserDispatch` | 前台/非 manual/模式与设置校验后自动提交 | `BunnyBrowser.approve`、`browserSettings` |
| `bunny-foreground.dart:7-12, 102-160` `_ForegroundApprovals._offer` | 主聊前台自动授权总入口（web/Ubuntu/MMX）；模式一致、epoch、ledger、TTL、manual 校验 | `permission`、`prefs['publicAuto']`、`ApprovalLedger` |
| `bunny_task_controls.dart:364-399` | 任务详情自动派发（Ubuntu `mode != default`、浏览器、MMX）与手动兜底 | 任务请求元数据 |
| `BrowserLease.kt:98-149` | `manual` 租约、任务命令拒绝、`handoff`、`controls` | 任务/会话 owner、lease generation |
| `BunnyBrowser.kt:240-277` | `browserTake`/`browserStop`/`browserHandback`，事件 `user_control`/`browser_stopped` | `BrowserLease`、WebView 宿主 |

接线注意：浏览器卡片在主机始终生成；Flutter 自动路径只能在结构化请求且满足公开 HTTPS/
无敏感词/前台非 manual 时提交 allow；任何人工接管（manual=true）必须立即回退手动卡片或停止。

### 3.4 主控（Flutter 主聊、任务详情、底部布局、未读、跨组整合）

- 模式展示与写入：`bunny_settings.dart:12-39`（三档标签/说明）；`preview.permission` 读写。
- 审批入口：主聊 ask 卡片与任务详情卡必须展示 risk（normal/high）、action、targetVersion 绑定的
  操作摘要；拒绝必须回传 `decision:'deny'` 并等待回执；不得把自由文本当 allow。
- 自动提交：携带 `automaticMode` 时必须等于服务端当前模式；收到 `permission_changed`/
  `permission_source_mismatch`/`permission_expired` 时刷新卡片状态而不是重试。
- `ask_user` 卡片与权限卡分开展示：`ask_user` 不产生 `permission` 字段，不触发权限存储。
- 切号/账号切换：接入前需先解决 RISK-V15M-01（账号隔离或切号清 pending 卡）。
- 跨会话事件归属：继续使用现有 `source`（`kind/sessionId/runId/userMessageId`）、`requestId`、
  `askId`、`automaticMode`、`targetVersion`、`version`；新增字段必须可选且旧宿主可回退。

## 4. 对 V15 修复的验收建议

1. 保留 Android 三档白名单与始终审批集合；若 V15 新增模式或工具，必须同步补
   `permissionRequired` 矩阵与角色工具集断言。
2. 若改 `bunny-actions.mjs` 门控顺序或新增分支，重点回归：
   `coord:main:assignment-create:*`、`:review-of`、`assignment_send/stop/cancel`、
   `live-downgrade/live-upgrade`、`child:no-gate-no-write`。
3. 若改权限存储/控制器/调度器，回归一次性领取、并发 allow exactly-once、TTL 过期、
   取消清 pending、cross-source、automaticMode 不匹配。
4. 若改浏览器/Flutter 自动授权，回归 `bunnyBrowserAutomatic` 敏感词/公开 HTTPS/
   manual/前台条件与 Kotlin handoff。
5. 全部修复后在同一会话用 `--root <V15_WORKTREE> --expect-head <SHA>` 复测，
   基线 `evidence/` 不覆盖，V15 结果放 `v15/`。