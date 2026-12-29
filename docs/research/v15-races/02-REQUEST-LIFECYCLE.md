# Android ARM64 BUNNY_PREVIEW=true 实际审批调用路径与请求生命周期

本文件记录 V14 固定基线中与多会话审批竞态相关的真实调用路径、持久状态机、
归属校验与 UI 回执。被测入口为 Android ARM64 `BUNNY_PREVIEW=true` 使用的
`dsh-go/tooling/android-node-probe/bunny-preview.mjs` 宿主路径，任务调度来自
`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`，Flutter 端为
`dsh-go/app/lib/bunny/`。

## 1. 卡片生成与身份字段

- 门控：`bunny-actions.mjs:419-436` `permissionRequired(mode,name,params,context)`
  返回 `null` / `{highRisk:false}` / `{highRisk:true}`。默认模式下敏感动作出卡；
  `auto` 仅高风险出卡；`bypassPermissions` 放行普通门控，但 9 类始终审批集合
  （MCP/Ubuntu/手机/浏览器问句/主控任务动作/notes/MMX/计划等）仍提前返回高风险。
- 签名：`bunny-actions.mjs:439-448` `permissionSignature(name, params)` 对参数键
  排序后拼 JSON；`：450` `PERMISSION_TTL_MS = 60_000`；`:452-454` SHA-256 摘要；
  `:456+` 目标版本 `targetVersion`（交付文件版本/动作参数派生）。
- 卡片：`bunny-actions.mjs:555-587` `permissionCard(...)` 每次生成
  `requestId = 'perm_' + randomUUID()`（:576），并写入
  `schemaVersion/action/params/risk/digest/targetVersion/createdAt/expiresAt/source`。
  **标题 `question` 仅供展示**；同标题或同参数的两次请求仍得到不同 `requestId`。
- 门控执行：`bunny-actions.mjs:2672-2742` 直接工具门控；若需审批则
  `emitToolCall(... status='awaiting_approval')`（:2739），不执行工具。

## 2. 主聊审批路径（createPreviewSendController + FIFO 队列）

1. **创建持久记录**：`bunny-preview.mjs:900-914` 主聊回复后若存在
   `current.ask.permission`，调用 `permissions.create({ messageId: id, permission, nowMs })`，
   `messageId` 为回复消息 id（客户端后续作为 `askId`）。
2. **审批提交**：`bunny-preview.mjs:262-467` `createPreviewSendController`。
   - `:288` 仅允许 `acknowledge/text/askId/permission/timezone/dispatchProject/automaticMode`。
   - `:364-392` 校验 ask 存在、fresh 类型、卡片 `requestId/digest/targetVersion` 未变、
     `source()` 可用、`approvalEpoch()` 未变、`automaticMode` 等于当前
     `permissionMode()` 后，调用 `permissions.claim({ requestId, messageId: askId,
     schemaVersion, decision, digest, targetVersion, source: actorSource, nowMs })`。
   - `:382-391` `claim` 成功后才在内存中形成 `claimed` 授权对象。
3. **持久回执优先**：`:442-461` 当 `claimed && acknowledge===true`，先用
   `permissionReceipt(claimed, { ...claimed.source, askId, requestId }, now())` 生成回执
   （:445），再调用 `scheduleApproval(...)`，立即返回回执；不等待工具/模型 I/O。
   - allow 的排队任务 `expired: () => now() >= claimed.expiresAt`（:448），
     `cancel(reason='queue_cancelled')` 时 `permissions.finish(requestId, reason, null, now())`
     （:449-454）。
4. **FIFO 队列**：`bunny-preview.mjs:246-260` `createApprovalQueue(busy)` 仅在
   `!busy()` 时逐个 `shift`；过期 job 调 `job.cancel('queue_expired')`，否则启动一个。
   宿主接线在 `:1869, 1874-1882, 1879`，`busy = () => Boolean(current || closed)`。
5. **执行前复核**：`bunny-actions.mjs:1356-1364` 对已批准动作先 `checkClaim(grant)`
   （`bunny-preview.mjs:595-601`：行必须 `claimed/allow` 且 digest/action/targetVersion
   一致，返回 `now() < expiresAt`）；失败则 `onPermissionOutcome(requestId,
   'queue_expired', null)`，任务角色抛 `permission_expired`，主聊返回“排队超时未执行”。
6. **完成回执**：执行结束 `bunny-actions.mjs:1471-1473` 调
   `onPermissionOutcome(requestId, outcome, result)`；主聊宿主在
   `bunny-preview.mjs:876-879` 调 `permissions.finish(...)`，只有仍为
   `status='claimed' AND decision='allow'` 的行能写入 `executed/failed/
   queue_expired/queue_cancelled`。
7. **停止/撤回**：`bunny-preview.mjs:2320-2336` `/stop`：
   `:2333` `permissions.revoke(turn.ask.permission.requestId, turn.replyId)`，
   `:2334` `approvals.cancel()`（对排队 job 调 `queue_cancelled` finish）。
   非完成结束时 `:1914-1916` 同样 revoke 当前轮 pending 权限行。
8. **回执接口**：`bunny-preview.mjs:2307-2313` `POST /permission {op:'receipt'}`：
   - `body.askId != null` → `{kind:'main', sessionId: mainSessionId, askId}`；
   - 否则 → `{kind:'task', sessionId: body.sessionId}`；
   再调用 `permissionReceipt(permissions.get(requestId), {...owner, requestId}, now())`。

## 3. 任务审批路径（任务调度器）

1. **请求创建**：`bunny-task-scheduler.mjs:1100-1124` `finishRound` 中：
   - 任务请求 `requestId` 在 permission 类型下直接取
     `ask.permission.requestId`（:1103-1104），即**任务 requestId 与权限存储主键相同**；
   - `messageId` 取本轮最后回复 id 或 `task:<turnId>:ask`（:1101-1102）；
   - 同事务调用 `createPermission(...)`（:1112）与 `store.requestInsert(...)`
     （:1115-1120），运行时进入 `waitingApproval`（:1121-1124）。
   - 预览代理接线：`bunny-preview.mjs:1409-1412` `createPermission` / `readPermission`。
2. **审批解析**：`bunny-task-scheduler.mjs:1612-1686` `resolvePermission`：
   - 先 `expireRequestsLocked()`（:1617）；
   - 校验 `sessionId`/`version`（:1620-1621，错配 `bunny_task_request_mismatch`）、
     类型、状态（expired/closed）、`now >= expiresAt`（:1625-1628）；
   - 校验 runtime 为 `waitingApproval` 且 `runtime.requestId === requestId`
     （:1637-1639）；
   - 校验 `automaticMode === currentPermissionMode()`（:1641-1642）；
   - 在 `store.atomic` 内先 `resolvePendingRequest(... answered)`（:1646），
     再 `claimPermission({ request: projection, ask, decision, nowMs })`
     （:1651，预览实现见 `bunny-preview.mjs:1413-1425`），
     构造持久输入 `store.inputInsert({ kind: permission, requestRef, permissionJson,
     queueRequestId }) `（:1668-1673），`requestOutcome(deny ? 'denied' : null)`
     （:1674），runtime 进入 `queued`（:1675-1677）。
3. **排队执行**：`pumpLocked`（:1011-1018）受 `capacity()` 并发限制；任务执行器
   在 `bunny-preview.mjs:1296-1311` 调 `coordinate`，传 `checkClaim` 与
   `onPermissionOutcome`（`:1311` 调 `permissions.finish`）。
4. **过期清理**：`bunny-task-scheduler.mjs:637-686` `expireRequestsLocked`：
   对 permission 类型请求将任务请求置 `expired`，若 runtime 正在等待则该请求则
   置 `failed/permission_expired`；记录 `requestResolved/ended` 事件。
5. **重启恢复**：`bunny-preview.mjs:541-542` 启动时 `recoverInterrupted(now())`
   将全部 `claimed` 权限行置 `completed/needs_review`；任务侧
   `bunny-task-scheduler.mjs:1770-1848` `recover` 结合 `permissionReceipt` 写回
   请求 outcome，清理 queue item，中断轮次不再重放已批准动作。
6. **取消（当前缺陷点）**：`bunny-task-scheduler.mjs:1688-1768` `cancelTask`：
   - `:1714-1715` 收集 `pending/skipped` 的任务请求；
   - `:1716-1725` 仅 `cancelPendingInputs`、`cancelSessionRequests`、保存 runtime
     `cancelled`；
   - `:1729-1733` 记录任务 `requestResolved(cancelled)`；
   - `:1734-1750` 中止/取消当前轮；
   - **没有读取或结算 `preview_permission_requests`**，见 DEF-V15R-01。

## 4. 权限存储状态机（`bunny-permissions.mjs`）

表结构 `:53-73`：`request_id` 主键，`message_id`、`schema_version`、`source_json`、
`action`、`params_json`、`digest`、`target_version`、`risk`、`created_at`、
`expires_at`、`status`、`decision`、`decision_at`、`claimed_at`、`claimed_by_json`、
`outcome`、`result_json`、`completed_at`。**没有 account/owner/ generation 列**。

实际 SQL 约束：

- `claimStmt`（:79-82）：`UPDATE ... WHERE request_id=? AND status='pending' AND
  expires_at > ? AND message_id=? AND schema_version=? AND digest=? AND target_version IS ?`
  → 一次性原子认领；allow 置 `status='claimed'`，deny 置 `status='completed',
  outcome='denied'`（:145-170）。
- `expireStmt`（:83-84）：仅 `WHERE status='pending'` 置 `completed/expired`；
  `revoke`（:172-175）复用该语句且要求 `messageId` 匹配。
- `finishStmt`（:85-86）：仅 `status='claimed' AND decision='allow'` 写
  `completed/outcome/result/completed_at`；`finish`（:177-182）只接受
  `executed/failed/queue_expired/queue_cancelled`。
- `recoverStmt`（:91-92）：`WHERE status='claimed'` 置 `completed/needs_review`。
- `permissionReceipt`（:244-255）：`outcome = record.outcome ?? (record.decision ?
  'claimed' : nowMs >= record.expiresAt ? 'expired' : 'pending')`。因此：
  - pending 未结算行在 TTL 内投影 `pending`，TTL 后投影 `expired`，但**数据库行仍是
    pending**（OBS-V15R-03 / DEF-V15R-01 的一部分）；
  - claimed allow 且 `outcome=null` 的行永远投影 `claimed`，TTL 后也不会投影 expired。

状态迁移期望 vs 当前：

| 起点 | 事件 | 期望终态/结果 | V14 当前实测 |
| --- | --- | --- | --- |
| pending | `claim(allow)` 且未过期 | claimed，等待执行 | PASS |
| pending | `claim(deny)` | completed/denied，零执行 | PASS |
| pending | `claim` 时 `now>=expiresAt` | completed/expired，抛 `permission_expired` | PASS |
| pending | `revoke`（主聊 /stop） | completed/expired，回执 expired | PASS |
| claimed allow | 执行成功/失败 | completed/executed 或 failed | PASS |
| claimed allow | 排队超 TTL | completed/queue_expired，零执行 | PASS（主聊/任务） |
| claimed allow | 进程重启 | completed/needs_review，不重放 | PASS |
| pending（任务等待） | 任务取消 | **应终态（如 completed/expired 或 queue_cancelled）** | **FAIL：仍 pending/decision=null/outcome=null** |
| claimed allow（任务排队） | 任务取消 | **应 completed/queue_cancelled，零执行** | **FAIL：仍 claimed/allow/outcome=null** |

## 5. 归属与隔离校验矩阵

| 层 | 校验字段 | 代码位置 | 错配行为 |
| --- | --- | --- | --- |
| 权限存储 | `requestId/messageId/schemaVersion/digest/targetVersion/source(kind+sessionId)` | `bunny-permissions.mjs:145-170` | 抛 `permission_missing/message_mismatch/schema_mismatch/digest_mismatch/version_mismatch/source_mismatch/closed/expired` |
| 主聊发送 | `askId` 对应 ask、fresh 类型、卡 `requestId/digest/targetVersion`、当前 `source`、`approvalEpoch`、`automaticMode` | `bunny-preview.mjs:364-392` | `ask_not_found/ask_changed/permission_changed/permission_source_unavailable/permission_closed` |
| 任务解析 | `sessionId/version`、类型、状态、`now<expiresAt`、runtime `waitingApproval` + 当前 `requestId`、`automaticMode` | `bunny-task-scheduler.mjs:1612-1643` | `bunny_task_request_mismatch/expired/closed/cancelled` |
| 回执 | `requestId`、`source.kind+sessionId`、主聊 `messageId===askId` | `bunny-permissions.mjs:244-247`；`bunny-preview.mjs:2307-2313` | `permission_missing` |
| 创建去重 | 同 `requestId` 同内容幂等；内容冲突报错；不同 `requestId` 同 digest 并存 | `bunny-permissions.mjs:124-143`（`store:duplicate-create`） | 不串卡 |
| Flutter | `ApprovalLedger` 以 `requestId` 做单飞/关闭台账；主聊 owner `{requestId, askId}`；任务 owner `{sessionId, requestId}` | `bunny_permission_panel.dart:17-80, 420-435`；`bunny_home.dart:2180-2194` | 重复点击本地即拒绝或回执对账 |

## 6. UI 回执与 Flutter 台账

- `bunny_permission_panel.dart:17-80` `ApprovalLedger`：
  - `_inflight`/`_closed`/`_unknown` 只保留 id/owner，不保留参数/正文（注释 :16）。
  - `decide`（:58-66）以 `closed(id) || !_inflight.add(id)` 单飞锁拦截重复点击，
    抛 `permission_closed`。
  - 主聊 `send` 响应必须 `accepted===true && requestId===id`（:67-68）；
    任务 `task/permission` 响应必须 `requestId===id && status==='answered'`（:69-70）。
  - 网络异常/未知响应进入 `_unknown` 并查 `POST permission {op:'receipt', ...owner}`
    （:71-79）；`outcome==='pending'` 保持未决并抛 `approval_pending`；
    `accepted===true` 或 `outcome==='expired'` 才 `_close`（:44-45）。
  - 关闭时记录 `approvalFrame` 帧延迟（:20-27）。
- 主聊 `bunny_home.dart:2180-2194`：`acknowledge:true`，owner
  `{'requestId': permission['requestId'], 'askId': id}`；`outcome==='expired'` 展示
  `permission_expired` 并刷新。
- 任务 `bunny_permission_panel.dart:420-435` `decideTaskPermission`：
  owner `{'sessionId': request.sessionId, 'requestId': request.requestId}`，提交
  `task/permission` 带 `version` 与可选 `automaticMode`。
- 任务详情 `bunny_task_detail.dart:376` 调用 `decideTaskPermission`；`:1091` 在
  pending 卡片上以 `ApprovalLedger.uncertain/busy` 禁用重复操作。
- 倒计时/过期：`bunny_permission_panel.dart:410-418` 取 ask/卡片 `expiresAt` 与
  任务 `permissionExpiresAtMs` 的较小值；历史文案 :445-450 已包含
  `expired/executed/queue_expired/queue_cancelled/failed`。
- 对 DEF-V15R-01 的影响：任务取消后若后端不结算权限行，TTL 内回执始终
  `pending`，Flutter `_unknown` 重试无法确认终态；已 claim 排队取消后回执始终
  `claimed`（accepted=true），卡片/历史可能长期显示错误决定，直到人工刷新/重启。
  这是 DEF-V15R-01 需要同时修复服务端终态结算的原因。
