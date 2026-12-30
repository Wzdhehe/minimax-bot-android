<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Phase 1 · 唤醒 / 轮询 / 通知调用链与计数

基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，worktree `D:\Bunny-V17\MCode03\src`，分支 `qa/v17-runtime`。
运行环境：Windows 10.0.26300 x64，Node `v24.14.0`，`node:sqlite` SQLite `3.51.2`，seed `20261107`，warmup 1 + 5 次重复，原始计数在 `raw/v17-wake.json`。无 Android 设备/模拟器；未验证真实 Doze、AlarmManager、WorkManager 调度。

## 时间口径

| 口径 | 本阶段用途 |
| --- | --- |
| 虚拟时间 | 所有场景计数均来自 `VirtualClock`（epoch `1_800_000_000_000` ms），确定性可重放；5 次重复完全一致（`deterministic=true`）。 |
| 真实时间 | 只记录宿主机跑完每个虚拟场景的耗时（`hostElapsedMs`，n=5，中位数/范围/分位数），不是真机耗时、帧率或省电比例。 |
| 静态路径 | 源码行号核对（见下）；`bunny-preview.mjs` 未整文件导入（顶层依赖重），用带行号镜像；真实加载 `bunny-schedules.mjs`、`bunny-task-scheduler.mjs`、`bunny-task-events.mjs`、`bunny-task-reports.mjs`、`bunny-permissions.mjs`。 |
| 推断 | Kotlin `BunnyPolling/BunnyWakePlan/BunnyNotifications/BunnyBackground` 用 `lib/runtime-model.mjs` 逐行镜像；本阶段未编译 Kotlin JVM 探针，Android 原生未测。 |

## 带时间戳调用链（虚拟时钟）

```
t=0        BotRuntimeService / BunnyNotifications.start() → BunnyPollLoop.start() 安排首读 +1000ms
t=+1s      tick(id) 读 POST /bunny/notifications {online, wake:false}
           Node bunny-preview.mjs:2234
             a. taskQuery.listPendingRequests()  (真实 bunny-task-events.mjs:714)
             b. mainQuestions: hydrate({id}).meta → 过期写回
             c. body.online 布尔: wakes.checkTime(); restored? / body.wake? wakes.request('clock')
             d. body.online 非布尔: return {events,pending}（无 wake）
             e. 否则 schedules.wakeState()（缓存 timing） + wake.active ||= current/saving/pendingWrites/deferredNotices/tasks.hasWakeWork()
           Kotlin BunnyNotifications.poll: FutureTask 主线程 — ledger.update/persist → BunnyWakePlan.withExpiry → BunnySnapshot
           BunnyBackground.sync: BunnyWakePlan.updated(now, old.at, old.active) → BunnyMirrorChange（local/network/alarm/persist）
           BunnyPollCadence.next: 初次 5s → 10s → 20s → 30s（changed/pending/active/urgent 保持 5s；urgent 2s）
           Flutter bunny_home.dart:1667 独立定时器 GET /task/inbox（4s 起，确认空闲 1/2/5 次后 8/16/30s）
```

## 每分钟计数（代表值，5 次重复完全一致）

| 场景 | 通知 poll/min | inbox poll/min | 通知 handler SQL 读/次 | inbox SQL 读/次 | SQL 读/min | SQL 写/分 | 通知写/min | 镜像 work 入队 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| idle_empty | 2.4 | 2.8 | 3.08 | 7.00 | 27.0 | 0 | 0 | 0 |
| idle_tasks | 2.4 | 2.8 | 4.08 | 7.00 | 29.4 | 0 | 0 | 0 |
| failure_reconnect (HTTP 失败 60–120s) | 4.4 | 2.8 | 3.09 | 7.00 | 26.4 | 0 | 0 | 0 |
| network_restore (online=false 60–120s) | 2.4 | 2.8 | 3.08 | 7.00 | 27.0 | 0 | 0 | 0 |
| schedule_approaching (+90s) | 2.8 | 2.8 | 3.00 | 7.00 | 28.6 | 0.4 | 0.2 | 0.4 |
| schedule_task_due (+60s，kind=task) | 3.0 | 3.33 | 3.00 | 7.00 | 34.0 | 2.0 | 0 | 0.8 |
| active_task (5 分钟) | 12.0 | 15.2 | 4.02 | 7.00 | 154.6 | 0 | 0 | 0.6（3 次/5 分） |
| approval_deadline (60s/120s) | 7.5 | 6.0 | 7.60 | 10.75 | 121.5 | 1.25 | 0.5 | 0.6 |
| deadline_order (60s/180s) | 12.33 | 15.33 | 12.35 | 14.83 | 379.7 | 2.67 | 0.67 | 0.6 |
| process_recovery (文件 DB 重启) | 12.0 | 4.0 | 4.00 | 7.00 | 78.0 | 0 | 1.0 | 0.2 |
| notification_event (+60s) | 3.67 | 3.33 | 3.09 | 7.00 | 34.7 | 0 | 0.33 | 0 |

- 空闲：通知 poll 2.4/min + inbox poll 2.8/min，共 5.2 次/分、27 次 SQL 读/分、0 写、0 通知写。5 分钟共 12 次通知 poll、14 次 inbox poll。
- 每次 inbox poll 固定 7 次读：`flushPending` 查 pending 报告 1、`listPendingRequests` 2、`hasActiveTasks` 1、`stats` 2（total/latest + pending）、`chiefWake.revision` 1。每次通知 poll 空闲 3 次读（`listWaitingTasks`、过期请求清扫、`hasWakeWork` 相关）。
- 实际重复：两个端点每轮都调用 `listPendingRequests()`（口径合计 5.2 次/分空闲；10.4 次/分活动任务），Node 每轮都查 SQLite 而不是复用本轮快照；`stats()` 额外为 `pending` 单跑一次 `COUNT(*)`。
- 各自必须：`hasWakeWork()` 需检查 running/queued/starting/recovering；`flushPending` 需投递未完成报告；Kotlin `BunnyPollLoop` 单线程串行保证不并发；Flutter inbox 独立定时器保证任务/审批卡片到达。
- 活动任务（running）保持 5s 通知轮询 + 4s inbox 轮询（15.2/min），5 分钟 773 次 SQL 读；活动计划每 120s 重新触发一次 local work/alarm（`active` checkpoint），不是每 poll 都滑动。
- 待审批：`snapshot.pending=true` 会让 `BunnyPollCadence` 固定在 5s（`deadline_order` 全程 12.3/min），直到最后一个 pending 过期才回落到 30s。审批 TTL 窗内的 5s 轮询是注意态设计，但长 TTL 时成本线性增加。

## 场景核对结果

全部 11 个虚拟场景 + 9 项签名探针均通过（`raw/v17-wake.json`：`checks` 全为 `true`，`deterministic=true`）。

1. **静置**：5 分钟 `idle_empty` 12 次通知 poll、14 次 inbox poll，SQL 写 0、通知写 0；首次 mirror 仅写 1 次偏好（`mirrorWrites=1`，之后精确度/计划未变不写）。
2. **失败重连**：HTTP 失败 60–120s：11 次读失败，`BunnyPollCadence.next(plan=null)` 始终 5s（`failure-backoff-stays-5s` 全 5000ms），不把失败当空快照退避到 30s；恢复后无需额外 clock 请求（服务端 `networkReady` 从未变 false）。`network_restore` 场景（本地服务可达、`online=false` 请求到服务端）：服务端置 `networkReady=false` 且无 `wake` 字段，Kotlin JSON 解析失败返回 null；恢复 `online=true` 时 `restored=true` → `wakes.request('clock')`、`chiefWake.schedule()`、`notifyIdle()` 各 +1。
3. **定时临近**：+90s reminder 计划在 `plan.at=+90000ms` 被观察到；到点 clock tick 执行 1 次 `schedules.tick()`，保存 `reminded`/禁用一次性并发出 reminder 通知（Kotlin 通知写 1 次、ledger 写 1 次、alarm 设置 1 次、到点后 alarm 取消 1 次）；到点后的 10s 内只有 2 次 poll，无 2s 空转（`post-due-no-spin`）。`schedule_task_due`（kind=task）到点 `dispatch` 恰好 1 次，状态 `submitted`，无通知。
4. **活动任务**：服务端 `wake.active=true`；通知轮询 12/min、inbox 15.2/min；`activeGaps` 全 5000ms；5 分钟仅 3 次 work 入队/3 次 alarm（首次 + 两个 120s checkpoint）。
5. **审批截止**：最近截止优先正确：任务 permission 过期 +60s、主聊天 permission +120s → 计划先取 +60s，过期后再取 +120s；60s 后主聊天 `preview_messages.meta` 过期写回 1 次（`mainQuestionMetaWrites=1`），pending 清空。非 permission 主聊天 ask 使用 `createdAt + ASK_TIMEOUT_MS(60s)`（`preview.mjs askDeadline`）。
6. **截止顺序**：`listPendingRequests` 返回顺序按 createdAt（`req-late` 在前），但 Kotlin 端对所有 pending 的 `expiresAtMs` 取最小值 → 计划 `at=+60s`（`plan-picks-earliest-expiry`）；`BunnyApprovalQueue` 静态核对同样取最小 `expires`（`bunny_permission_panel.dart` schedule()）。
7. **进程恢复**（文件 SQLite 重启）：主聊天 pending ask 由 DB 重新载入 1 条、ready 定时保留 `nextAtMs=t0+300000`；`dispatching` 任务重启后转为 `unknown`、禁用并从下次计划移除（无重复可计费派发），同时发出 `scheduleUnknown` 通知（`unknownNoticeEmitted=true`）；重启后首次通知 poll 仍返回 pending ask。
8. **缓存签名**：`bunny_home.dart:1689` 签名只含 `total:latestAtMs:replies`。逐项探针确认：首答建立基线（首答后 `_confirmedIdle=0`，下一轮空闲才到 8s）；仅 `reports.pending` 变化不重载、不退避重置（`bunnyParseTaskInbox` 只解析 total/replies/latestAtMs，`pending` 不在渲染投影里）；`total`/`latestAtMs`/`replies` 任一变化触发一次 `_load` 并更新基线；新审批请求与 `active` 变化不进签名，但分别由 `_taskRequests` 与 `_workersActive` 每轮直接消费，不构成状态遗漏；owner 变更重置基线。结论：**当前渲染字段未发现签名遗漏**；若未来 UI 要显示 `reports.pending`，需同时改解析与签名。
9. **通知事件重复返回**：服务端 `notices` 保留事件，每次 poll 的 `events` 数组都返回（`schedule_approaching` 到点后 9 次 poll 均回带 1 条 event），Kotlin ledger 去重确保只写 1 次通知/1 次偏好；`notices` 上限 256，长会话下每次 poll 响应体积会随历史事件数上升（本阶段合成样本仅 1 条）。

## 最小建议（不修改产品源码）

- 若 Codex C 要降空闲/审批成本：优先在 `/bunny/notifications` 与 `/task/inbox` 共享同一次 `listPendingRequests()` 结果（同一轮请求/短 TTL 缓存需带 owner 校验），并把 `taskReports.stats()` 的 `pending` 合并进单条 SQL。不要用扩大 5s 轮询间隔换取省电，待审批 5s 是注意态语义。
- 若未来 UI 读取 `reports.pending`：在 `bunny_tasks.dart` 解析并加入签名，否则会出现新的看不见的投影遗漏。

## 未测与边界

- 未在 Android 真机/模拟器验证 Handler/AlarmManager/WorkManager 实际唤醒、Doze、厂商后台限制、通知权限/渠道；全部 Kotlin 行为来自镜像与静态核对。
- 未整文件执行 `bunny-preview.mjs`：`hydrate/meta` 与 `notifications/taskInbox` 是带行号镜像，使用真实 SQLite 表和真实 Node 调度/任务/报告模块；`recall.sweep()` 在 inbox 中按空操作计数（真实实现会做额外工作，本阶段 inbox SQL 读数为下界）。
- 冷启动列为单独字段（每场景预热前首跑，含模块导入后的首轮 DDL/运行）：`coldImportMs≈3.2ms`，各场景冷跑宿主机耗时 3.3–253ms（文件 DB 恢复场景最慢），详见 `raw/v17-wake.json` 的 `coldStart`；不代表真机冷启动。
- 未验证真实 ARM64 构建/Flutter 实跑；本阶段不产生真机帧率或省电比例。
