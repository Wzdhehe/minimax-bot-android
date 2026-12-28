# 05 · 多任务并发归属、取消、重启恢复（主题 9）

> 官方基线：`83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端基线：`42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 移动端只做静态源码核对与独立状态机原型验证，未运行产品调度器、SQLite 并发或真机。

## 9.1 多任务并发与消息归属

### 9.1.1 官方公开机制

**任务槽位与状态优先级**

- 用户级任务槽上限 `MAX_ACTIVE_ASSIGNMENTS=20`：`packages/local-runtime-v2/src/service/assignment/contracts.ts:34-64`。
- 队列调度：`AssignmentQueue` 以用户级 20 槽（`MAX_ACTIVE_ASSIGNMENTS`）限制同时执行的任务；`pendingStart` 按 `queuedAt` FIFO 启动，`isFull()` 基于 `occupied()`；`occupied()` 跳过 `completion` 或 `pendingStart` 的任务，`holdsSlot` 对已 `admitted` 的任务按“状态不属于 `WAITING_ASSIGNMENT_STATES`”计槽（turn 已提交但状态尚未反映时仍占槽），其余按 `EXECUTING_ASSIGNMENT_STATES = {queued, running}` 计槽；等待审批/回答、失败/停止及评审中的已完成轮均不占槽；缺附件/启动失败时 `failPending` 记录错误并通知：`packages/local-runtime-v2/src/service/assignment/contracts.ts:40-64`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:40-49`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:102-189`。
- 状态计算优先级（`status.service.ts`）：`stopped > waiting_approval > waiting_answer > running（含 backgroundRunning）> queued > terminal`；summary/facts 汇总与唯一去重：`packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:38-112`、`packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:149-153`、`packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:199-217`、`packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:267-292`。
- 主聊任务列表：基线快照 + 任务 delta，最多 10 行，按 attention/error/ended/running 排序；删除/结束项有稳定指纹避免抖动：`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts:112-265`、`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts:448-526`、`packages/local-runtime-v2/src/service/assignment/state/task-delta.ts:16-152`、`packages/local-runtime-v2/src/service/assignment/state/task-delta.ts:210-260`。
- 归属链：`findOwningTaskSessionId` 沿 parent 链识别任务会话；报告按 `reportTarget` 路由到创建者/根会话：`packages/local-runtime-v2/src/service/assignment/orchestration/session-ancestry.ts:16-29`、`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:764-940`。

**消息归属与并发边界**

- 排队消息有来源/包装协议（用户、本地命令、提醒等），避免系统/用户消息混淆：`packages/shared/src/queued-message-source.ts:51-83`、`packages/shared/src/queued-message-wrapper.ts:27-110`；消息作者/来源查询与 Desktop 默认排队注释：`packages/local-runtime-v2/src/service/turn-system/execution/message-query-authorship.ts:23-100`。
- 后台回复通道只保留给同 IM 会话的 root：`packages/local-runtime-v2/src/application/session/bunny-background-reply-channel.ts:25-138`。
- 转向：`steer-session.service.ts` 覆盖 receipt 幂等、active steer、activate、queued：`packages/local-runtime-v2/src/service/turn-system/execution/steering/steer-session.service.ts:76-525`；队列转向工作流：`packages/local-runtime-v2/src/application/conversation/queue-steer-workflow.ts:46-240`；时序指标与 outcome：`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:20-36`、`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:63-70`、`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:95-164`；仅用户 steering 可抢占模型生成、不打断工具：`packages/harness/src/agent-host/execution/user-steering-preemption.ts:50-170`。

**单会话串行与恢复**

- 队列按 session 串行 claim/lease；仓储的 claim/lease 与恢复逻辑：`packages/local-runtime-v2/src/service/session-system/queue/repo/drizzle.ts:305-327`、`packages/local-runtime-v2/src/service/session-system/queue/repo/drizzle.ts:513-561`。
- 队列 dispatcher 启动/恢复会话时先 `recoverClaims`：`packages/local-runtime-v2/src/service/turn-system/queue.dispatcher.ts:104-147`。
- turn-system 初始化恢复 pending 队列与 claims：`packages/local-runtime-v2/src/service/turn-system/initialize.ts:640-707`。

### 9.1.2 移动端现状

**并发与槽位**

- Workbench 设置：`bunny_workbench` 行默认 `slots=2`，仅允许 `[0,2,3]`；`child_limit` 默认 4 允许 0..8；auto_wake/auto_review/auto_rework/risk_only 开关；list 字段：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:7-24`、`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:26-32`、`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:42`、`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:75-79`。
- 调度器容量：`concurrency()` 值 0 → `Infinity`；1..4 → 自身；否则 1；默认 `concurrency=1`：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:497-501`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:424`；preview 创建调度器传 `concurrency:()=>board.read().slots`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1299-1301`。
- `startNextTaskLocked`：跳过已有 round 或处于等待状态的任务；running 但无内存 round 视为 interrupted failed，**绝不自动重放**；cancelled/taken_over 同步终态；pendingStart 优先于 pending inputs；候选按 `orderMs` FIFO + sessionId；超过容量停止；queueKey 哈希生成幂等键并作为 ingress `clientRequestId`：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:735-1001`（pump 位于 `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:994-1001`）。
- 槽位账本为内存 `rounds` Map：选中的任务先 `rounds.set` 再 `ingress.submit`，`pumpLocked` 以 `rounds.size < capacity()` 为准；`finishRound` 在完成、取消、失败或等待（ask/permission）时都会 `releaseSlot(round)` 并 `pumpLocked()`，等待态任务在 runtime 里转为 `waiting_*` 时已不持有 round，因此等待态不占槽（与官方一致）；但 `queued` 口径不同——移动端尚未建立 round 的 `queued` 任务不占槽，官方对非 `pendingStart` 的 `queued` 任务计槽。另一差异是容量来源：移动端按本地可配容量而非用户级 20 槽：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:502-504`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:916-920`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:994-1001`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1104-1110`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1159-1162`。
- `getTask` 返回 controlSnapshot/state/turnId/requestId/pendingRequest/space/worklineId/model/assignment：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1400-1430`。
- Flutter：任务队列 UI（拖动排序、取消、编辑、恢复、steer 开关、立即发送）：`dsh-go/app/lib/bunny/bunny_queue.dart:1-206`；任务详情追加：`dsh-go/app/lib/bunny/bunny_task_detail.dart:381-439`；任务筛选/分组归档与侧栏：`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:65-74`、`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:402-428`；执行设置页含 slots、childLimit、auto* 与 usage 统计：`dsh-go/app/lib/bunny/bunny_execution.dart:102-235`；任务模型含 children/goal/queued*/completion* 等：`dsh-go/app/lib/bunny/bunny_tasks.dart:153-277`。

**消息归属**

- 任务由独立 `mvs_` 会话承载，任务事件写 `session_id + seq` 与 `taskId/roundId/messageId` 语义，时间线按 seq 聚合：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:194-204`、`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:426-599`、`dsh-go/app/lib/bunny/bunny_tasks.dart:967-1252`。
- 主聊与任务隔离：任务报告写主聊 `meta.taskReport` 卡（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1579-1624`），主聊不展示任务过程事件（见主题 5）。
- **归属缺口**：任务创建未记录主聊来源消息 ID（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1735-1780`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:257-267`）；`links.trace` 只跟 successor/takes_over（`dsh-go/tooling/android-node-probe/bunny-chief-links.mjs:335-346`）。任务从哪条主聊消息派发、哪个主聊助手回合创建，目前只能靠 `mainSessionId` 与会话内标题推断。
- 主聊等待期间输入被禁用（无并行/排队消息）：`dsh-go/app/lib/bunny/bunny_home.dart:1483-1674`、`dsh-go/app/lib/bunny/bunny_home.dart:3197-3203`；主助手可通过 chief 工具 `assignment_create/assignment_send/assignment_stop/assignment_cancel/assignment_summary` 管理任务，其中 send/stop 等需要批准/参数校验：`dsh-go/tooling/android-node-probe/bunny-chief.mjs:15-60`。

### 9.1.3 建议、成本与风险

- **保留移动端现有容量模型**（0/2/3 槽位、0→∞、1..4 有效），不要照搬官方 20 槽：移动端是单机单用户工作台，现有设置与 UI 已匹配；但需在文档/设置说明里明确 `0` 代表不限制、`slots` 与 `child_limit` 关系，以及“运行中的 round 占槽，等待/排队不占槽，`finishRound` 释放槽位后立即 pump”的语义。
- **任务归属**：随主题 1 增加 `sourceMessageId/sourceTurnId`，并让任务列表/详情/事件都可见；重启后仍从 SQLite 读回同一归属。
- **主聊多任务聚合**：如果需要“进行中任务”提示，复用 `taskReport` 与任务状态接口做轻量聚合（≤10 条、按需拉取），不要在 Flutter 侧扫描全部任务/事件。
- **成本**：S（归属字段依赖主题 1；聚合提示 0.5–1 人日）。**风险**：多任务并发事件交错时按 session/seq 隔离、报告归属错投到别的会话、槽位设置为 0 导致资源耗尽、主助手工具与用户 UI 操作同时改任务状态引发版本冲突（版本/interruptVersion 已部分防护，需保留）。

## 9.2 取消与停止

### 9.2.1 官方公开机制

- 任务停止：`assignment.service.ts` 将 completion 置 cancelled → dropQueued → `interruptTurn(user_stop)` → 超时再 dropQueued；**停止不清报告**：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:225-253`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:309-321`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:385-426`。
- 用户停止级联：`beginUserStopCascade` / abort：`packages/local-runtime-v2/src/application/conversation/conversation-application.ts:344-385`。
- 旧 turn 的 stop 保护：`turn-execution.service.ts` 要求 turn 匹配，拒绝用旧 turn 停止新 turn：`packages/local-runtime-v2/src/service/turn-system/execution/turn-execution.service.ts:136-195`。
- 队列暂停原因：仅 `user_stop` / `session_leave` 暂停队列排空；`agent_interrupt` / `thread-goal-paused` 后继续 drain：`packages/local-runtime-v2/src/service/turn-system/execution/queue-pause-on-abort.ts:15-37`。
- 后台任务停止级联：默认开启，覆盖子代理与异步 bash，15 秒预算，仅处理本进程 owned 的资源：`packages/local-runtime-v2/src/application/session/background-task-user-stop-cascade.ts:20-49`、`packages/local-runtime-v2/src/application/session/background-task-user-stop-cascade.ts:223-225`、`packages/local-runtime-v2/src/application/session/background-task-user-stop-cascade.ts:387-431`。
- 关闭任务后的晚到结果：只记录到 history 并 wake 主聊，不重开任务；只有显式 review_passed 才可重开：`packages/local-runtime-v2/src/service/assignment/closed-task-background.service.ts:70-80`、`packages/local-runtime-v2/src/service/assignment/closed-task-background.service.ts:153`、`packages/local-runtime-v2/src/service/assignment/closed-task-background.service.ts:318`、`packages/local-runtime-v2/src/service/assignment/closed-task-background.service.ts:387-438`。
- TUI 能力文档：停止、级联与队列暂停：`docs/tui-capabilities.md:157-182`；Desktop 停止按钮与确认交互闭源。

### 9.2.2 移动端现状

- HTTP 路由：`/task/stop` 支持 `{op}` → changeQueue（move/cancel/edit）、`{sessionId,version,advance,index}` → interrupt、仅 `{sessionId}` → cancelTask：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2147-2160`。
- 调度器 `interrupt`：
  - 控制版本不匹配 → `version_conflict`；非 advance 且任务已 failed/stopped/completed 拒绝；
  - advance 可把 held 输入恢复为 pending 并重新入队；运行中若目标可 steer（无 extras、task-append、canSteer）只标 steer 不打断；否则 `ingress.abort(user_stop)`，非 advance 时 `holdAppends + cancelPendingInputs/cancelSessionRequests` → stopped 并等 settled：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1303-1377`。
- 调度器 `cancelTask`：cancelled 补 close 幂等；completed/failed/stopped 终态幂等（晚到 stop 不得改写终态）；取消 pending inputs/requests → cancelled；abort running 或 cancelQueued；无 round 时 pump；close：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1655-1735`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1868-1888`。
- Flutter：停止按钮仅 active 且 `interruptVersion` 非空时显示：`dsh-go/app/lib/bunny/bunny_task_detail.dart:273-379`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:766`；队列的取消/编辑/恢复/steer：`dsh-go/app/lib/bunny/bunny_queue.dart:1-206`。
- 任务状态与事件：`task.ended`（stopped/failed/completed/cancelled）、`recovered` 标记、request.resolved cancelled 记录在时间线：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:20-35`、`dsh-go/app/lib/bunny/bunny_tasks.dart:1098-1184`。
- 差距/未验证：
  - 未在移动端发现对子任务/后台任务的停止级联实现（任务模型有 `children` 字段但与停止级联的关系未验证）；
  - 未发现“关闭任务后晚到结果不重开任务”的显式守卫（报告唤醒逻辑在 `dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:511-569`，需核对关闭后是否仍会唤醒/重试）；
  - 移动端 interrupt 没有公开的 queue-pause 原因区分；用户 stop 直接 hold/cancel，agent_interrupt 类场景不适用或未建模；
  - 主聊天停止只停主运行，不会自动停止正在执行的任务（符合任务独立设计，但 UI 需说明）。

### 9.2.3 建议、成本与风险

- **保留现有版本/终态防线**（interruptVersion、终态幂等、stale turn 拒绝），这些是防“旧操作打断新回合”的核心。
- **补边界测试/规则**：
  1. 明确子任务/后台任务是否随父任务 stop 级联；若需要，参考官方 15s 预算 + 仅本进程 owned 资源 + 不中断无关会话。
  2. 任务进入终态后，迟到的报告/工具结果/模型回调必须“记录历史 + 必要时通知主聊”，不能把 stopped/cancelled 改回 running；仅显式用户要求重启或 review_passed 才重开。为 `bunny-task-reports.mjs` 关闭后分支加测试。
  3. 区分队列暂停原因（若未来主聊支持 queue）：仅 user_stop/session_leave 暂停，其他中断继续排空。
- **成本**：S–M（规则梳理 + Host 测试 1 人日；若实现级联/关闭后守卫 2–3 人日）。**风险**：误杀其他任务/子任务、超时后泄漏子进程、晚到结果覆盖终态、重复通知主聊、用户 stop 后仍自动继续待发输入。

## 9.3 重启恢复

### 9.3.1 官方公开机制

- 启动顺序：`packages/local-runtime-v2/src/services.ts:786-795` 中 lifecycle ready → bunny.ready → `recovery.startStartupRecovery` → `bunny.recoverAssignments`（含 `sweepAssignmentOrphans`）：`packages/local-runtime-v2/src/services.ts:786-795`、`packages/local-runtime-v2/src/application/session/bunny-composition.ts:586-613`、`packages/local-runtime-v2/src/application/session/bunny-composition.ts:1160-1167`。
- 队列恢复：dispatcher 先 recoverClaims（`packages/local-runtime-v2/src/service/turn-system/queue.dispatcher.ts:104-147`）；`initialize.ts` 恢复 pending 队列与以 processStartedAt 为界的 claims：`packages/local-runtime-v2/src/service/turn-system/initialize.ts:640-707`；queue repo 的 `recoverClaims` 重置过期 lease：`packages/local-runtime-v2/src/service/session-system/queue/repo/drizzle.ts:513-561`。
- 过期 Pi 会话恢复：`packages/local-runtime-v2/src/service/session-system/sessions/recovery/recovery-service.ts:16-30`、`packages/local-runtime-v2/src/service/session-system/sessions/recovery/recovery-service.ts:78-110`。
- 报告回合恢复：`recoverRound` 对重启截断的 turn 标 interrupted，只报告失败、**不重跑**：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:225-273`。
- 过期压缩开始记录修复：`stale-compaction-repair.ts` 以 processStartedAt 判断，见主题 7：`packages/local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts:10-35`。

### 9.3.2 移动端现状（`bunny-task-scheduler.mjs recover()`）

实现位于 `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1737-1866`，要点逐条核对如下：

1. **先恢复派发/重置提交态**：可选的 `recoverDispatch` 后 `resetSubmittingInputs` 把 submitting 输入退回 pending。
2. **运行中孤儿回合**（running runtime 且无内存 round）：
   - 通过 `turnStatus(sessionId, turnId)` 查实际状态；
   - 结算该 turn 的 steer 输入：completed → done，否则 failed；
   - 若输入是 permission 且有 receipt，记录 outcome；
   - 若输入关联 queue item 且实际非 completed，`ingress.cancelQueued`（失败不重试，保证不重放）；
   - 输入状态：completed → done，否则 failed；
   - **严格只读续跑**：仅当 `!steered && actual==='failed' && turnId && !requestId && !pendingStart && !completion && !input.extras && !input.permissionJson && (无输入或 kind=append) && 无 pending 输入 && resumeReadOnly(sessionId, turnId)` 时，以 `resume-read-<session>-<turnId>` 为幂等 queue key 插入一条 `[系统恢复] ... 本条不是用户授权` 的 pending 输入并置 queued；绝不重放原请求/已批准动作。
   - 其余映射：completed → completed；aborted → stopped；其余（含 failed/unknown）→ failed，error=`bunny_task_interrupted`；非 completed 时 `holdAppends` 保留用户待追加消息；清空 runtime requestId/inputId、记录 `task.ended recovered:true`、清理 assignment pendingStart。
3. **等待态任务**（waiting runtime）：
   - 无 request：有 pending 输入 → queued；否则 failed `bunny_task_request_unavailable` 并记录 task.ended；
   - ask/permission 仍 pending：保持 waiting 并计数；
   - ask 已 answered 且有 pending 输入 → queued；
   - permission 已 expired → holdAppends + failed `permission_expired`；
   - 其他 → failed `bunny_task_request_unavailable`；过期请求清理 `expireRequestsLocked`。
4. 最后 `pumpLocked` 按容量/FIFO 启动可运行任务。

补充：

- `close()` 关闭时 abort running、cancel queued、等 settled、清理 grants：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1868-1888`。
- Flutter 对恢复事件只读展示：`dsh-go/app/lib/bunny/bunny_tasks.dart:1169-1184`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:1360-1500`。
- 移动端报告恢复：任务报告有 wake/delivery 去重与幂等 claim：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:235-252`、`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:511-569`；但**未发现**与官方 `recoverRound` 等价、进程重启时把未完成报告 turn 标记 interrupted 并只报失败的独立逻辑——需要产品侧确认现有 task recovery 是否已覆盖报告回合（用于报告生成的 turn 也是任务？若是独立 chief/主会话运行需核对）。

### 9.3.3 建议、成本与风险

- **保留并测试不重放不变量**：模型/工具/权限不自动重放；只读续跑必须同时满足上述严格条件并带幂等 queue key；恢复后的任务保留用户已追加消息（held 可由用户再次主动处理，不自动复活旧 turn）。
- **补充验证矩阵**（原型已覆盖模型层）：running 孤儿 completed/aborted/failed/unknown、有/无 input、有/无 extras、pending 输入、steer 已消费、等待 ask/permission、权限过期、缺 request、取消态保持、容量释放后 pump 下一个任务、报告恢复不重跑、过期压缩 start 修复。
- **报告回合同等处理**：若移动端报告生成有独立运行态，应像官方 `recoverRound` 一样在重启后标 interrupted、不自动重跑，只投递失败/提示；与主题 5/7 联动。
- **UI**：任务详情显示恢复原因（已中断/已停止/失败）、只读恢复提示与“重新执行”按钮由用户显式触发；不要自动插入带副作用的续跑。
- **成本**：S（规则测试/报告恢复核对约 1 人日；若需要报告回合恢复/级联 2–3 人日）。**风险**：把“只读续跑”误用于带权限/工具的回合、恢复时重复投递报告、清理 pendingStart 不彻底、SQLite 异常导致 status 查询失败被当 failed 静默丢任务、重启后无限 pump。

## 9.4 原型验证映射（主题 9）

- `tests/queue.test.mjs`（18 项）验证：
  - 容量 0→∞ / 1..4 / 非法→1；workbench 槽位 0/2/3；状态优先级与官方/移动端占槽状态；
  - 槽位/FIFO 启动、等待时 `finishRound` 释放槽位并 pump 下一任务、应答后重排队、完成后 pump；
  - append 幂等/payload 冲突/32 上限/cancelled 拒绝/completed 重排队；
  - steering 仅步边界且工具中不消费、extras/permission 不 steer、stale interruptVersion 不 steer、immediate 带 quote 打断推进；
  - interrupt 版本冲突/hold/advance、cancel 幂等与取消 pending；
  - 重启恢复 failed/completed/aborted、严格只读 resume-read、等待态各分支、取消态保留、报告恢复不重跑、队列暂停原因、关闭后晚到结果。
- `tests/integration.test.mjs` 验证主聊—任务—steer—报告—未读流程与重启不重放。
- 原型不验证真实 SQLite 事务/并发、进程崩溃点、真实 ingress/abort 竞态、Flutter 交互与设备电源中断。
