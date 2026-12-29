# 缺陷、观察、风险与主控接线点

## 1. 结论分级

- **P0/P1：无**。未发现可越权、未审批即执行、重复执行或跨会话串线成功路径。
- **P2：1 项缺陷 `DEF-V15R-01`**（任务取消未结算权限存储；2 个 FAIL 红测）。
- **P3：2 项观察 `OBS-V15R-03`、`OBS-V15R-02`**。
- **风险（未测）**：`RISK-V15R-01` 真实账号切换运行时未测；`blocked:android-arm64-preview`、
  `blocked:flutter-widget-ledger` 缺工具链/设备。

| ID | 级别 | 类型 | 结论 | 证据/用例 | 建议 |
| --- | --- | --- | --- | --- | --- |
| DEF-V15R-01 | P2 | 缺陷 | 任务取消未结算权限存储：等待中取消后行永久 pending、TTL 内回执 pending；已 claim allow 排队取消后行永久 claimed、回执 claimed | `task:cancel-while-waiting`、`task:cancel-after-allow-queued`；`bunny-task-scheduler.mjs:1688-1768`；`static:task-cancel-window` | 在 `cancelTask` 结算权限行（pending revoke/expire；claimed allow 排队 finish `queue_cancelled`），通过可选回调接入并保留旧宿主回退 |
| OBS-V15R-03 | P3 | 观察 | 主聊过期后行保持 pending，仅 `permissionReceipt` 投影/再次 claim 呈现 expired | `main:late-after-expiry`；`bunny-permissions.mjs:83-84, 159-162, 244-255` | 可在 `claim` 过期分支或惰性清理时落库；当前拒绝与零执行正确 |
| OBS-V15R-02 | P3 | 观察 | 任务到期边界后旧版本请求返回 `bunny_task_request_mismatch` 而非 `bunny_task_request_expired` | `task:expiry-exact-after`；`bunny-task-scheduler.mjs:1620-1627` | 如需更精确错误码，可先校验状态/过期再校验版本；当前仍拒绝且零执行 |
| RISK-V15R-01 | P2（风险） | 未测风险 | 真实切号时旧卡/旧任务/旧 SQLite 串线未验证；权限表无 account/generation 列，来源仅 `kind/sessionId` | `notrun:account-switch-runtime`、`static:permission-no-account-column`、`store:source-and-receipt-isolation` | V15 复测前提供切号夹具；切号重建 dataDir/宿主或撤销 pending；同库复用需在 claim/source 增加账号绑定 |

## 2. DEF-V15R-01 详细

### 2.1 最短复现

无需真机/Flutter，直接使用本组运行器的真实产品模块夹具：

```bash
cd /workspace/v15/races
NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v15-races/run.mjs \
  --root /workspace/v15/races \
  --out /workspace/v15/races/docs/research/v15-races/evidence/results.json
jq '.cases[] | select(.id=="task:cancel-while-waiting" or .id=="task:cancel-after-allow-queued")' \
  docs/research/v15-races/evidence/results.json
```

手动复现步骤（合成数据、可控时钟）：

**A. 任务等待审批时取消（`task:cancel-while-waiting`）**
1. 建立真实 `createPermissionStore` + `bunny-files` 交付存储 + 真实任务调度器；
   任务 B 请求 `move_deliverable` 到「归档B」，生成 `cardB.requestId` 并进入
   `waiting_approval`（权限行 `pending`，任务请求 `pending`）。
2. 调用 `await sch.cancelTask('task-b')`。
3. 读取结果：
   - 任务状态 `cancelled`，任务请求 `cancelled`，实际执行次数 `0`；
   - `preview_permission_requests` 行仍为
     `{status:'pending', decision:null, outcome:null}`；
   - `permissionReceipt(row, {kind:'task', sessionId:'task-b', requestId})` 返回
     `{accepted:false, decision:null, outcome:'pending'}`；
   - 取消后旧版本批准返回 `bunny_task_request_mismatch`，新版本/当前请求返回
     `bunny_task_request_closed`，零执行。
4. `clock.advance(TTL+1)` 后再读：DB 行仍为
   `{status:'pending', decision:null, outcome:null}`；回执投影才变为
   `{accepted:false, outcome:'expired'}`（不是持久终态）。

**B. 任务已批准 allow 排队时取消（`task:cancel-after-allow-queued`）**
1. 设置任务并发容量 1；任务 A 正在运行占满槽；任务 B 处于 `waiting_approval`。
2. `resolvePermission({requestId:B, decision:'allow', sessionId:'task-b', version})`
   成功，权限行变为 `status:'claimed', decision:'allow'`，任务 B 进入 `queued`（未执行）。
3. 调用 `await sch.cancelTask('task-b')`，随后让任务 A 完成并 `flush` 多轮。
4. 实测：任务 B `cancelled`、零执行；权限行仍
   `{status:'claimed', decision:'allow', outcome:null}`；`permissionReceipt` 返回
   `{accepted:true, decision:'allow', outcome:'claimed'}`。TTL 后也不会改变
   （`permissionReceipt` 对 `decision` 非空的行优先返回 `claimed`）。

### 2.2 期望 vs 实测

| 场景 | 期望 | 实测（V14 f411d72） |
| --- | --- | --- |
| 等待审批时取消 | 任务为零执行且 `cancelled`；权限行终态（例如 `completed/expired` 或取消语义），回执不再 `pending` | 任务 `cancelled`、零执行；权限行 `pending/decision=null/outcome=null` 永久残留；TTL 内回执 `pending`，TTL 后仅投影 `expired` |
| 已 claim allow 排队时取消 | 任务 `cancelled`、零执行；权限行 `completed/queue_cancelled`；回执 `outcome=queue_cancelled` | 任务 `cancelled`、零执行；权限行永久 `claimed/allow/outcome=null`；回执 `accepted=true, outcome=claimed` |

### 2.3 事件时间线

**A：等待审批时取消**

| 顺序 | 事件 | 任务/请求状态 | 权限存储行 | 回执/执行 |
| --- | --- | --- | --- | --- |
| 1 | B 卡创建并等待 | runtime `waiting_approval`；任务请求 `pending` | `pending/decision=null/outcome=null` | 回执 pending；执行 0 |
| 2 | 用户取消 `cancelTask('task-b')` | 请求 `cancelled`；runtime `cancelled` | 未触碰，仍 `pending` | 零执行 |
| 3 | 取消后旧版本批准 | 请求仍 `cancelled` | 仍 `pending` | `bunny_task_request_mismatch`；零执行 |
| 4 | 取消后当前版本批准 | 请求仍 `cancelled` | 仍 `pending` | `bunny_task_request_closed`；零执行 |
| 5 | `now >= expiresAt + 1` | 任务仍 `cancelled` | 仍 `pending`（DB 行未落终态） | `permissionReceipt` 按时间投影 `expired` |

**B：已批准 allow 排队时取消**

| 顺序 | 事件 | 任务/请求状态 | 权限存储行 | 回执/执行 |
| --- | --- | --- | --- | --- |
| 1 | A 占用唯一并发槽，B 等待审批 | B `waiting_approval` | `pending` | 执行 0 |
| 2 | 批准 B allow | 任务请求 `answered/decision=allow`；B `queued` | `claimed/decision=allow/outcome=null` | 回执 accepted=true/claimed；尚未执行 |
| 3 | 取消 B | runtime/请求 `cancelled`；待发审批输入被取消 | 未触碰，仍 `claimed/allow/outcome=null` | 执行 0 |
| 4 | A 完成、队列清空、TTL 过去 | B `cancelled` | 仍 `claimed/allow/outcome=null` | `permissionReceipt` 仍 `accepted=true, outcome=claimed` |

### 2.4 根因

1. `cancelTask` 只调用 `store.cancelPendingInputs(sessionId, timestamp)`
   （`bunny-task-scheduler.mjs:1717`）与 `store.cancelSessionRequests(sessionId,
   timestamp)`（:1718），并保存 runtime `cancelled`（:1722-1724）；整个函数窗口
   （实测 1688-1768）没有 `permissions.revoke/finish` 或等价结算调用
   （`static:task-cancel-window` PASS）。
2. 任务权限请求的 `requestId` 与权限存储主键相同（`finishRound` :1103-1104 取
   `ask.permission.requestId`），但取消路径没有用该 id 去查/改
   `preview_permission_requests`。
3. 等待中的 pending 行只有 `claim`（到期时 `expireStmt`）或主聊 `/stop` 的
   `revoke` 会落终态；任务取消不触发任一操作。
4. 已 claim allow 排队时，`cancelPendingInputs` 移除了待发输入，执行器永远不会进入
   `bunny-actions.mjs:1356-1364` 的 `checkClaim`/后续 `onPermissionOutcome`，因此
   没有 `finish(...,'queue_cancelled')`。主聊队列在 `bunny-preview.mjs:449-454`
   有等价的 cancel→finish，任务取消路径缺失。
5. `permissionReceipt` 的投影规则（`bunny-permissions.mjs:252`）让 pending 行在 TTL
   后“看起来”expired，但 DB 行未改写；claimed allow 行因 `record.decision` 非空永远
   投影 `claimed`，所以只有 backend 结算才能修正持久状态与回执。

### 2.5 影响与建议修复

影响：零执行结论成立，无越权执行；但任务取消后权限审计行与 UI 回执错误（pending 僵尸
或 claimed 僵尸），Flutter `ApprovalLedger` 依赖回执确认终态，可能在 TTL 内持续重试/
不关闭卡片，或在排队取消后长期显示已批准 `claimed`。属于 P2 数据/回执一致性缺陷。

建议修复（独立模块 + 可选接线，保留旧宿主回退）：

- 在任务调度器依赖中新增**可选**权限结算回调（示例名，实际由主控/A/B 组定稿）：
  `revokePermission(requestId, messageId, nowMs)` 与
  `finishPermission(requestId, outcome, result, nowMs)`，由
  `bunny-preview.mjs:1409-1425` 从真实 `permissions` 注入；旧宿主未提供回调时保持
  现有行为（不破坏兼容）。
- `cancelTask` 在收集 `requestsToCancel` 与取消待发输入时：
  1. 对 permission 类型且权限行仍 `pending` 的任务请求：调用
     `revokePermission(request.requestId, request.messageId, timestamp)`（或明确新增
     取消语义；复用现有 `revoke` 可落到 `completed/expired`，且天然只影响 pending）。
  2. 在取消待发输入前扫描仍为 `pending` 且 `kind=permission`、`permissionJson` 中的
     allow 输入：若权限行仍 `claimed/decision=allow`，调用
     `finishPermission(requestRef, 'queue_cancelled', null, timestamp)`；若已是
     denied/executed/needs_review 则不覆盖（`finish` SQL 本身限定 claimed allow）。
  3. 与 `store.atomic` 同步或紧随其后幂等执行；失败不阻塞任务取消，但记录诊断
     并保持重试能力（不要静默吞掉结算失败）。
- 不得新增必须字段或改变现有协议语义；优先复用既有 `queue_cancelled`/`expired`
  终态。若新增取值，必须可选、旧宿主可回退、UI 有降级文案。
- 回归断言：两个红测转 PASS；取消后迟到批准仍零执行；重复取消幂等；已 deny/已执行
  行不被覆盖；仅取消 B 不影响等待中的 C；取消后重启仍不重放。

## 3. 观察详细

### OBS-V15R-03（P3）主聊过期行保持 pending

- 复现：`main:late-after-expiry`；卡创建后 `advance(TTL)`，再提交 allow。
- 实测：批准被拒 `permission_expired`、执行 0、回执 `{accepted:false, outcome:'expired'}`；
  DB 行 `{status:'pending', decision:null, outcome:null}`（`claim` 校验
  `now>=expiresAt` 时执行了 `expireStmt`，但此前 source/ask/fresh 校验可能先失败；
  本用例中行未落库）。
- 影响：回执与执行结论正确；仅持久行非终态，可能影响后续巡检/统计。
- 建议：在拒绝过期分支统一执行 `expireStmt` 或幂等惰性清理；不得改变拒绝语义。

### OBS-V15R-02（P3）任务过期后旧版本错误码

- 复现：`task:expiry-exact-after`；TTL 到期后提交旧 `version` 的 allow。
- 实测：返回 `bunny_task_request_mismatch`（`resolvePermission` 在 :1620-1621 先校验
  session/version，再在 :1623-1628 判 expired）；任务请求已 `expired`、任务
  `failed/permission_expired`、执行 0。
- 影响：安全结论正确；错误码对 UI 不够精确，可能展示为版本冲突而非过期。
- 建议：可调整校验顺序为先状态/过期再版本，或保持现状并在 UI 映射；必须保持拒绝与零执行。

## 4. 已确认的设计边界（修复时不得放宽）

1. 模型文本、用户自由文本“允许”、网页正文、关键词不是授权；只有结构化权限卡
   （requestId/schemaVersion/digest/targetVersion/source）可 allow/deny。
2. 一张审批只影响其 requestId；同标题/同工具参数/同 digest 不合并身份。
3. 到期及之后、跨来源/跨会话/错 askId/错版本、自动模式变化后的旧批准全部失败关闭。
4. 已 claim allow 排队超 TTL 必须执行前复核并 `queue_expired`，不得执行。
5. 重启/断线后旧批准不重放；claimed 不确定状态记 `needs_review`。
6. 取消/停止后零执行；主聊 /stop 与任务取消都需结算相应 pending/claimed 行。
7. 保留用户明确禁用、Android 原生权限、敏感信息保护、撤销与人工接管；不新增常驻
   轮询、独立 Chromium、无关 Guest 唤醒；不改上游 pin、签名、构建配置、生产 CI、锁文件。

## 5. 主控接线点与依赖清单

> 本组首轮只新增 `docs/research/v15-races/` 与
> `dsh-go/tooling/bunny-reliability/v15-races/`，未修改共享产品文件。以下为后续
> 修复/接线所需符号与依赖，供 A/B/C 组与主控按“独立模块 + 单独接线提交”执行。

### 5.1 A 组：调度与引导

| 符号/位置 | 作用 | 依赖 |
| --- | --- | --- |
| `bunny-task-scheduler.mjs:1688-1768` `cancelTask` | 取消任务、取消请求/输入、中止轮次；**需补权限行结算** | `store.sessionRequests/cancelPendingInputs`、`readPermission`、新增可选 `revokePermission/finishPermission` |
| `bunny-task-scheduler.mjs:1612-1686` `resolvePermission` | 校验 session/version/状态/TTL/runtime/`automaticMode`，claim 并写持久输入 | 权限存储、任务请求表、`currentPermissionMode()` |
| `bunny-task-scheduler.mjs:637-686` `expireRequestsLocked` | 到期将任务请求置 expired，等待中的任务置 `failed/permission_expired` | 任务请求表、runtime、事件记录 |
| `bunny-task-scheduler.mjs:1770-1848` `recover` | 重启恢复：结合权限回执写 outcome，清理 queue，不重放 | `readPermission`、`permissionReceipt`、ingress |
| `bunny-task-scheduler.mjs:1100-1124` `finishRound` | 创建权限行 + 任务请求（requestId=permission.requestId）、进入 waitingApproval | `createPermission`、任务请求表 |
| `bunny-task-scheduler.mjs:1011-1018` `pumpLocked` | 并发容量与队列推进 | `capacity()`、`startNextTaskLocked` |

接线注意：任务取消与到期都必须结算/保留正确终态；取消仅影响目标任务，不得取消 B 的
同时误结 C；任何新增回调在旧宿主缺失时须回退，不改变现有请求字段。

### 5.2 B 组：审批决策与回执

| 符号/位置 | 作用 | 依赖 |
| --- | --- | --- |
| `bunny-permissions.mjs:52-194` `createPermissionStore` | 表结构、create/get/claim/revoke/finish/markUncertain/recoverInterrupted | SQLite、`now` |
| `bunny-permissions.mjs:145-170` `claim` | 条件 UPDATE 一次性认领、TTL、deny 结算 | 权限表、来源匹配 |
| `bunny-permissions.mjs:172-193` `revoke/finish/markUncertain/recoverInterrupted` | pending 撤销、claimed allow 终态、needs_review 恢复 | 权限表 |
| `bunny-permissions.mjs:244-255` `permissionReceipt` | owner 校验与 pending/claimed/expired 投影 | 权限记录、owner |
| `bunny-preview.mjs:262-467` `createPreviewSendController` | 主聊/ acknowledge 审批、claim、排队、回执 | 权限存储、ask 元数据、队列 |
| `bunny-preview.mjs:246-260` `createApprovalQueue` | 主聊审批 FIFO，过期 `queue_expired`、取消 `queue_cancelled` | busy 回调、job |
| `bunny-preview.mjs:2307-2313` `/permission receipt` | 按 askId/sessionId 分主聊/任务回执 | `permissionReceipt`、`diagnostics.ticket` |
| `bunny-preview.mjs:2320-2336` `/stop` | 撤销当前轮 pending 权限并取消队列 | 权限存储、`approvals.cancel` |
| `bunny-preview.mjs:876-879, 1309-1311` `onPermissionOutcome` | 执行结束写终态 | `permissions.finish` |

接线注意：主控/Flutter 只发送结构化 permission 决策；不得从文本推导 allow；回执只返回
必要字段；任务取消修复应优先通过预览已持有的 `permissions` 注入回调。

### 5.3 C 组：WebView 与浏览器会话

- 本组未修改 `bunny-browser.mjs`、`bunny-web-tools.mjs`、`bunny-browser.dart`、
  `BrowserLease.kt`、`BunnyBrowser.kt` 或 WebView 宿主。
- 浏览器问句仍由 `bunny-actions.mjs:422`（`permissionRequired` 对 `browser` 的
  `browserQuestion(params)===''` 特判）与 `permissionCard`（:555-587）走同一权限卡、
  同一 `createPreviewSendController`/任务调度与权限存储；任何浏览器批准都须保持
  owner/source/epoch/模式一致与一次性 claim。
- C 组接线须保留：人工接管（manual/handoff）回退手动卡片、WebView/租约 owner 归属、
  前台/非 manual 自动条件；不得以官方名义或审批竞态优化为由绕过人工接管、Android
  原生权限或新增独立 Chromium/常驻轮询。
- WebView/Kotlin 租约与真机锁屏/断线端到端未在本轮动态执行，归入
  `blocked:android-arm64-preview`；不要将本组 Node 权限测试当作 WebView 真机通过。

### 5.4 主控（Flutter 主聊、任务详情、底部布局、未读、跨组整合）

| 位置 | 作用 / 接线注意 |
| --- | --- |
| `dsh-go/app/lib/bunny/bunny_permission_panel.dart:17-80` | `ApprovalLedger` 单飞锁、`_closed/_unknown`、`/permission receipt` 对账；依赖服务端回执终态；DEF-V15R-01 修复后取消卡应能正常关闭 |
| `bunny_permission_panel.dart:410-435` | 主聊/任务 deadline 与 `decideTaskPermission` owner `{sessionId, requestId}`、`version/automaticMode` |
| `bunny_permission_panel.dart:445-450` | 历史文案已覆盖 `expired/executed/queue_expired/queue_cancelled/failed`；无需新增强制字段 |
| `bunny_home.dart:2180-2194` | 主聊 `acknowledge:true`、owner `{requestId, askId}`；`outcome=expired` 展示错误并刷新 |
| `bunny_task_detail.dart:376,1091` | 任务审批调用 `decideTaskPermission`，pending 时按 `uncertain/busy` 禁用重复点击 |
| 底部布局/未读/跨组整合 | 审批卡与未读/摘要共享事件时，必须保留 `requestId/askId/sessionId/version` 归属；新增字段可选、旧宿主可回退；任务取消后不残留 pending 未读或 claimed 状态 |

跨组接口建议：沿用现有请求/回执字段（`requestId`、`askId`、`sessionId`、`version`、
`decision`、`outcome`、`automaticMode`、`targetVersion`），不改变上游 pin、签名、
构建配置、生产 CI 或锁文件；A/B/C 的修复各自独立提交并列出符号与依赖。

## 6. V15 修复验收建议

1. `DEF-V15R-01` 两个 FAIL 必须转 PASS（不能通过放宽断言/删除用例实现）。
2. 既有 57 项 PASS 全部保持；特别是 `task:claimed-queued-expired`、
   `task:restart-claimed-queued`、`task:restart-running-claimed`、
   `main:stop-cancels-queued`、`main:revoke-pending`、`store:revoke-only-pending`。
3. 新增取消后立即重启、取消与 TTL 同时发生、重复取消、仅取消 B 保留 C 的回归。
4. Flutter/Android 工具链可用后补 `blocked:*` 与 `notrun:account-switch-runtime`；
   真机结果不得用本机 Node 结果冒充。
