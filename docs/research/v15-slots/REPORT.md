# Bunny Android V15 · 任务并发名额与等待恢复 — 独立 QA 基线报告（V14）

## 0. 结论摘要

- **基线结论**：在固定 V14 对照提交上，**等待释放名额、恢复续原任务内容/回执、超时、取消、手动停止、重启、不确定审批 fail-closed、子 Agent 权限上浮隔离、名额配置接线**均通过；未出现超限、双跑或死锁（所有场景 overLimit=0、doubleRun=0）。
- **首轮验收**：**22 个场景，15 PASS / 7 FAIL；157 项检查，148 PASS / 9 FAIL**。7 个 FAIL 场景归并为 **2 类 V15 目标语义缺口**，属于 V14 基线相对 V15 需求的预期缺口，不是本轮新引入的回归：
  1. **GAP-01 续跑任务优先缺失**：等待任务回答/审批后回到 queued，但调度候选只按入队时间排序，空出的名额先给新任务，而不是先恢复原任务（6 个场景失败）。
  2. **GAP-02 异步问题仍被阻塞**：`ask.blocking === false` 的提问仍把任务置为 `waiting_answer` 并创建待处理请求（1 个场景、2 项失败）。
- **产品边界**：本轮运行的是工作树中真实产品模块（Node 22.19 加载 `bunny-task-scheduler.mjs` / `bunny-workbench.mjs` / `bunny-task-events.mjs`），Android ARM64 真机 / Flutter / WebView / 真实权限宿主上的 `BUNNY_PREVIEW=true` 运行 **BLOCKED**（沙箱无 flutter/dart/adb/java/gradle/kotlinc、无设备）。Android 侧仅完成源码静态接线核对。
- **后续**：等待主控提供 V15 被测 SHA 后，用同一夹具 `--root` 复测，结果留存到 `evidence/v15-<sha>/`；本轮只交付 V14 基线与工具。

---

## 1. 基线、被测 SHA 与环境

| 项目 | 值 |
|---|---|
| 仓库 | `Wzdhehe/minimax-bot-android` |
| QA 分支 | `qa/v15-slots` |
| 工作树 | `/workspace/v15/slots` |
| 固定 V14 基线 | `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf` |
| 首轮被测产品 SHA | `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（`git rev-parse HEAD` 核对） |
| 官方只读对照 | `MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`（`/workspace/v14/official-src` 只读，`git rev-parse HEAD` 核对） |
| 证据生成 | `2026-12-29T12:41:31.359Z` |
| 运行环境 | Linux x86_64 云沙箱，Node `v22.19.0`，`node:sqlite`；未安装 flutter/dart/adb/java/javac/gradle/kotlinc |
| Host wall | 456 ms（虚拟时钟；非真机耗时） |
| 参考但不换基线 | 远端 `fix/v15-orchestration` 已推进到 `f7e34cc918755e518eba188a5bc31d481df469e2`；仅记录，未合入、未切换基线 |

> **官方对照口径**：官方仓库没有 Android 内置浏览器/移动调度器，官方语义仅作只读参考，不能借官方名义放宽 Android 权限模型，也不等同于 Android 实测。

---

## 2. 方法与夹具

- 夹具目录：`dsh-go/tooling/bunny-reliability/v15-slots/`（`run.mjs` 1199 行、`lib/world.mjs` 446 行）。
- **真实产品模块**：通过 `--root` 动态 import 被测工作树中的：
  - `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`
  - `dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`
  - `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs`
- **夹具替身（仅边界）**：合成 SQLite assignment/task repo、ingress、executor、权限 host（按真实权限 store 的 source/digest/claim/expiry 约束实现）、可控栅栏、虚拟时钟、时间线快照。任务调度、并发名额、等待/恢复、请求状态机全部走真实产品代码。
- **静态核对**：`contracts-and-config` 与 `child-permission-escalation` 读取产品/Dart 源文件验证接线与子 Agent 能力边界。
- **安全约束**：全部合成数据；无真实账号、无付费模型、无外部消息、无手机、不构建 APK；未写敏感参数、网页正文或凭据。

### 可复制命令

```bash
cd /workspace/v15/slots
node dsh-go/tooling/bunny-reliability/v15-slots/run.mjs \
  --root /workspace/v15/slots \
  --official-root /workspace/v14/official-src \
  --out docs/research/v15-slots/evidence/v14-baseline \
  --label v14-baseline
```

退出码：有 FAIL 时为 1（本轮 `EXIT=1`）；产物为 `results.json` 与 `SUMMARY.md`。

---

## 3. 验收结果总览

**场景**：22（PASS 15 / FAIL 7）；**检查项**：157（PASS 148 / FAIL 9）。

**全局边界**：所有场景 `overLimitEvents=0`、`doubleRunEvents=0`，队列均可收敛，无死锁。

| # | 场景 | 结果 | 覆盖要点 |
|---:|---|---|---|
| 1 | `contracts-and-config` | PASS | Android 静态接线：`bunny-preview.mjs:1374` 将 `concurrency: () => board.read().slots` 注入调度器；`bunny_execution.dart:132` 提供 `[2,3,0]`；workbench 默认 `slots=2`（`bunny-workbench.mjs:10,24`）、仅接受 `0/2/3`（`:42`），拒绝 1/4/-1 |
| 2 | `official-reference` | PASS | 官方固定 SHA 校验；waiting 释放名额、MAX 20、同步/异步问题语义、子会话权限归属父任务（见 §6） |
| 3 | `matrix-c1-q4` | PASS | 并发 1、队列深度 4：max in-flight=1，5 任务各跑一次，无超限/双跑/死锁 |
| 4 | `matrix-c1-q20` | PASS | 并发 1、队列深度 20：max in-flight=1，21 任务全部完成，无超限/双跑/死锁 |
| 5 | `matrix-c3-q4` | PASS | 并发 3、队列深度 4：max in-flight=3，7 任务全部完成，无超限/双跑/死锁 |
| 6 | `matrix-c3-q20` | PASS | 并发 3、队列深度 20：max in-flight=3，23 任务全部完成，无超限/双跑/死锁 |
| 7 | `sync-question-waits-releases-and-resumes` | **FAIL** | 等待置 `waiting_answer`、释放名额、回答回 `queued`、恢复原任务内容“甲”、无超限/双跑均 PASS；**恢复优先级 FAIL**（期望 `task00`，实测 `task04`） |
| 8 | `permission-allow-resumes-parent-projection` | **FAIL** | 权限等待释放名额、模型文本不能解锁（`bunny_task_request_mismatch`）、allow 回执 claim、回 queued、恢复 round 绑定真实 permission receipt、无超限均 PASS；**恢复优先级 FAIL**（期望 `task00`，实测 `task02`） |
| 9 | `permission-deny-resumes-once` | **FAIL** | deny 回执、`allow=false`、仅恢复一次并完成、请求 outcome=`denied` PASS；**恢复优先级 FAIL**（期望 `task00`，实测 `task02`） |
| 10 | `async-question-nonblocking` | **FAIL** | `ask.blocking=false` 时仍置 `waiting_answer`（期望 `completed`）、创建 1 个 pending 请求（期望 0）；名额释放、其余 4 任务完成、无超限/双跑 PASS |
| 11 | `sync-question-timeout` | PASS | 60s 超时后任务 `stopped`、请求 `expired`、迟到回答拒绝 `bunny_task_request_expired`、其他任务继续完成 |
| 12 | `permission-timeout` | PASS | 60s 超时后任务 `failed`/`permission_expired`、请求 `expired`、迟到 allow 拒绝 `bunny_task_request_expired` |
| 13 | `simultaneous-approvals` | **FAIL** | 并发 3 下 3 个等待审批同时获批：3 个均成功 queued 且无超限、23 任务全部完成无死锁；**首槽给新任务 `task06` 而非等待恢复任务**；恢复顺序实测 `['task06','task00','task01','task02']` |
| 14 | `cancel-waiting-question` | PASS | 取消等待中任务 → `cancelled`、请求 `cancelled`、迟到回答拒绝 `bunny_task_request_closed`、队列继续 |
| 15 | `cancel-approval-race` | PASS | 同时 allow + cancel：任务保持 `cancelled`，请求最终状态一致，无迟到恢复/超限 |
| 16 | `manual-stop` | PASS | 运行中手动停止释放槽、abort reason=`user_stop`；等待中手动停止 → `stopped`、请求 `cancelled`、迟到回答拒绝；无死锁 |
| 17 | `restart-waiting-and-orphan` | **FAIL** | 重启后 orphan `failed`/`bunny_task_interrupted` 且不重放；等待任务保留且不占槽；队列任务启动；回答后恢复内容“甲”、无重复/死锁均 PASS；**恢复优先级 FAIL**（期望 `task00`，实测 `task03`） |
| 18 | `restart-answered-question-resumes` | **FAIL** | 重启前已回答任务恢复无重复、无死锁、内容正确 PASS；**恢复优先级 FAIL**（期望 `task00`，实测 `task02`） |
| 19 | `restart-uncertain-approval-fails-closed` | PASS | 重启前已 approved 但宿主 `needs_review`：任务 `failed`/`bunny_task_interrupted`，请求 outcome=`needs_review`，不执行 |
| 20 | `simultaneous-answers` | PASS | 单槽下两个等待问题同时回答：只启动 1 个，两者各恢复一次，无超限/双跑/死锁 |
| 21 | `child-permission-escalation` | PASS | 子 Agent 无独立审批通道（`bunny-subagents.mjs:5,37`、`tools:[]`；`bunny-actions.mjs:2344` 为通用工具入口）；模型文本 append 不解锁 pending permission；child-sourced allow 无法通过 `permissionReceipt` 归属校验 → `failed`/`bunny_task_interrupted`；父任务投影路径可带 allow receipt 恢复并完成一次 |
| 22 | `workbench-slots-wiring` | PASS | 默认 2、切 3、缩到 2 不杀现有任务且不超限补充、切 0（无限）后接纳剩余；无超限/双跑/死锁 |

---

## 4. FAIL 详情（基线缺口）

### GAP-01 续跑任务没有优先于新入队任务

**影响场景（6 个）**：`sync-question-waits-releases-and-resumes`、`permission-allow-resumes-parent-projection`、`permission-deny-resumes-once`、`simultaneous-approvals`、`restart-waiting-and-orphan`、`restart-answered-question-resumes`。

**最短复现（场景 7）**：

```bash
cd /workspace/v15/slots
node dsh-go/tooling/bunny-reliability/v15-slots/run.mjs \
  --root /workspace/v15/slots \
  --official-root /workspace/v14/official-src \
  --out docs/research/v15-slots/evidence/v14-baseline \
  --label v14-baseline || true
node -e "const r=require('./docs/research/v15-slots/evidence/v14-baseline/results.json'); const s=r.results.find(x=>x.id==='sync-question-waits-releases-and-resumes'); console.log(JSON.stringify(s.checks.filter(c=>c.status!=='PASS'),null,2));"
```

- **期望**：`task00` 回答后，空出的名额（并发 3）先恢复 `task00` 再接纳新任务。
- **实测**：先启动 `task04`，`task00` 等待下一轮空槽；`resumed_task_priority_over_fresh_queue` expected `task00`, actual `task04`。
- **仍通过的关键点**：等待时名额已释放（active 从 `task00/task01/task02` 变为 `task01/task02/task03`，submissions=4，inFlight=3）；回答后回 `queued`；恢复内容仍为“甲”；无超限/双跑/死锁。
- **根因定位（源码）**：
  - `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:790`：`candidates.sort((left,right) => left.orderMs - right.orderMs || left.view.sessionId.localeCompare(right.view.sessionId))`，候选只按入队时间与会话 ID 排序，无 continuation 优先。
  - `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:774`：主循环跳过 `WAITING_STATES`；`releaseSlot` 在 `:516`，等待/结束时释放名额（`:1177`）。
  - 回答路径 `bunny-task-scheduler.mjs:1598`、权限路径 `:1676` 将任务置 `queued` 并插入 pending input，但未写入任何 continuation 优先级标记。
  - 重启路径 `bunny-task-scheduler.mjs:1770`（`recover`）与 `:1849`（`waitingRuntimes`）同样只恢复 `queued` 状态，不携带优先续跑标记。

**运行态时间线（场景 7，虚拟毫秒）**：

| 阶段 | virtualMs | inFlight | 状态计数 |
|---|---:|---:|---|
| initial | 1000 | 3 | `{"running":3,"queued":4}` |
| after-wait | 1100 | 3 | `{"waiting_answer":1,"running":3,"queued":3}`（task00 让位，task03 进入） |
| after-answer-while-full | 2000 | 3 | `{"queued":4,"running":3}` |
| after-resume | 2025 | 3 | `{"running":3,"completed":4}`（先跑完的是 task04 等新任务，不是 task00） |
| final | 2040 | 0 | `{"completed":7}` |

**同时获批场景（场景 13）**：并发 3、队列 20；3 个等待审批同时获批后 3 个均回到 `queued` 且无超限，但首个空槽给 `task06`，恢复观察顺序为 `['task06','task00','task01','task02']`（期望 `['task00','task01','task02']` 先于新队列）。最终 23 任务完成、26 次 submissions、无死锁/双跑。

**重启场景（场景 17/18）**：`recover()` 后等待任务保留且不占槽，orphan 失败不重放，队列继续；但回答/恢复后空槽仍先给 `task03`/`task02`，而非 `task00`。

### GAP-02 异步问题 `ask.blocking=false` 仍被当作阻塞等待

**影响场景（1 个，2 项检查）**：`async-question-nonblocking`。

- **期望**：`ask.blocking=false` 的异步提问不停止当前任务（任务应 `completed`），不创建阻塞用户等待的 pending 请求（0 个）；名额释放与其它任务完成保持正常。
- **实测**：任务被置为 `waiting_answer`（期望 `completed`），创建 1 个 pending 请求（期望 0）；名额仍已释放、其余 4 任务完成、无超限/双跑。最终状态 `{"waiting_answer":1,"completed":4}`。
- **根因定位（源码）**：
  - `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1020-1029`：`askKindOf(ask)` 只识别 `ask.permission` 并返回 `permission`，否则一律返回 `ask`；未检查 `ask.blocking === false`。
  - `bunny-task-scheduler.mjs:1096` 与 `:1122`：完成后仍按 `kind` 写入 `waiting_answer`，并创建 pending 请求。

---

## 5. PASS 覆盖明细（要点）

- **并发与队列矩阵**（场景 3–6）：并发 1/3 × 队列 4/20 全部无超限、双跑、死锁；max in-flight 精确等于容量；每任务仅启动一次；全部完成。实际在途数来自夹具 executor 的进入/退出栅栏计数，与调度器快照一致。
- **超时**（场景 11–12）：等待问题 60s 超时 → 任务 `stopped`、请求 `expired`；等待权限 60s 超时 → 任务 `failed`/`permission_expired`、请求 `expired`；迟到回答/审批均拒绝 `bunny_task_request_expired`；队列继续且无死锁。
- **取消与人工停止**（场景 14–16）：取消等待任务会关闭请求并拒绝迟到回答 `bunny_task_request_closed`；allow 与 cancel 竞态下任务保持 `cancelled`、无迟到恢复；运行中手动停止释放槽且 abort reason `user_stop`，等待中手动停止同样停请求、拒绝迟到回答。
- **重启**（场景 17–19）：等待状态保留且不占名额；孤儿运行任务 `failed`/`bunny_task_interrupted` 不重放；重启前已回答问题可恢复一次且内容正确；重启前已批准但宿主标记 `needs_review` 的请求 fail-closed，任务 `failed`、请求 outcome `needs_review`、不执行。
- **权限与子 Agent**（场景 8–9、21）：同步/审批等待均释放名额；模型文本无法解锁权限（返回 `bunny_task_request_mismatch`）；allow/deny 回执恢复绑定真实 requestId/digest/targetVersion，仅恢复一次；子 Agent 没有独立审批通道，child-sourced allow 归属校验失败 → fail-closed；父任务投影路径可用 allow receipt 恢复并完成一次。
- **workbench 名额接线**（场景 22）：默认 2；切 3 后 3 个任务并发；缩到 2 不杀已运行任务、不超限补充；切 0（无限）后接纳剩余；无超限/双跑/死锁。

---

## 6. 官方只读对照（`83d6ef829e74471eef2ab0adfac9fad361c71967`）

以下均为官方源码静态阅读（未运行官方代码）：

| 官方文件:行号 | 官方语义 | 与 Android 基线的比对 |
|---|---|---|
| `packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:451-463` | `waiting()`：任务等待时让出并发名额，回复后恢复而不重新准入 | Android 已释放等待名额并回 `queued`；但恢复时被当作普通新队列候选，缺“续原任务优先” |
| `packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:42,122-148` | `occupied() >= MAX_ACTIVE_ASSIGNMENTS` 限流；waiting 状态不占执行槽 | Android 并发容量 1–4（0=无限）且 waiting 不占 rounds 槽，边界检查通过；队列深度 4/20 实测通过 |
| `packages/local-runtime-v2/src/service/assignment/contracts.ts:41-64` | 区分 `EXECUTING_ASSIGNMENT_STATES` 与 `WAITING_ASSIGNMENT_STATES`，`MAX_ACTIVE_ASSIGNMENTS = 20` | Android 有 `WAITING_STATES`（`bunny-task-scheduler.mjs:84`），容量由 workbench slots 0/2/3 决定；本组按任务要求测 1/3 与队列 4/20 |
| `packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:50-86,205-222` | `responseMode === 'async'` 的提问在运行中只算待办，不使任务等待；权限/提问优先于 running/queued | Android 缺少该语义：`ask.blocking=false` 仍触发 `waiting_answer` 与 pending 请求（GAP-02） |
| `packages/local-runtime-v2/src/service/assignment/orchestration/status.service.ts:116-140`；`packages/local-runtime-v2/src/service/assignment/initialize.ts:100-107` | 子会话权限归父任务，触发父任务 `waiting(owner)`，不产生独立子审批通道 | Android 子 Agent 无独立审批通道（`bunny-subagents.mjs:5,37`，`tools:[]`）；child-sourced allow fail-closed，父任务投影可恢复，符合“不借官方名义放宽权限” |

**三口径区分**：
- **官方实证**：上表行号对应的只读官方源码语义。
- **Android 适配**：真实加载的 Android 产品调度器/workbench 行为与静态接线（`bunny-preview.mjs:1374`、`bunny_execution.dart:132`、`bunny-workbench.mjs:10,24,42`）。
- **产品要求**：V15 要求并发名额按工作台配置生效（0/2/3；验证矩阵 1/3 × 队列 4/20），等待释放名额、恢复续原任务、无超限/双跑/死锁；保留用户禁用、Android 原生权限、撤销与人工接管；模型文本/网页/关键词不能授权。

---

## 7. 验收分列

- **PASS**：15 个场景（`contracts-and-config`、`official-reference`、4 个 matrix、`sync-question-timeout`、`permission-timeout`、`cancel-waiting-question`、`cancel-approval-race`、`manual-stop`、`restart-uncertain-approval-fails-closed`、`simultaneous-answers`、`child-permission-escalation`、`workbench-slots-wiring`）；以及所有场景中的名额边界/双跑/死锁、等待释放、超时、取消、人工停止、重启保留与 fail-closed、权限回执绑定等检查项。
- **FAIL**：7 个场景 / 9 项检查，归并为 GAP-01（续跑优先，6 场景）与 GAP-02（async 问题，1 场景 2 检查）。它们是 V14 基线相对 V15 需求的缺口；若 V15 SHA 复测仍出现即阻断 V15 验收。
- **BLOCKED**：
  - Android ARM64 真机 / `BUNNY_PREVIEW=true` 实际 Flutter 进程调度与 UI 行为：沙箱无 flutter/dart/adb/java/gradle/kotlinc，无手机；
  - WebView 与浏览器会话（C 组）在名额切换/恢复下的真实行为：无 Android 运行时；
  - 真实 Android 权限宿主/通知/后台唤醒下的审批投影：仅有 Node 权限 host 替身。
- **NOT_RUN**：
  - V15 被测 SHA 复测：等待主控提供 SHA；本轮不空等；
  - 真实模型调用/真实账号/付费服务：按约束禁止；
  - 发布 APK 构建、真机性能/电量/Doze/FPS：不在允许范围或缺少工具链；
  - 长时间 soak：本轮为有界场景与虚拟时钟，非长稳测试。

---

## 8. 风险与主控接线点

### A 组（调度与引导）
- 接线/修改点：
  - `bunny-task-scheduler.mjs:790` 候选排序加入 continuation 优先，同时保留既有 `orderMs`/sessionId 稳定顺序与 `WAITING_STATES` 跳过逻辑（`:774`）；
  - 回答路径 `:1598`、审批路径 `:1676` 在回 `queued` / 插入 pending input 时携带可持久化的续跑标记，确保重启后 `:1770` `recover()` 仍能优先续跑（场景 17/18）；
  - `askKindOf`（`:1020-1029`）与 `finishRound`（`:1096`、`:1122`）识别 `ask.blocking === false`：不置 `waiting_answer`、不创建阻塞等待请求、任务正常完成；字段缺失时保持旧宿主默认阻塞语义（向后兼容）。
- 回归风险：
  - 排序改动可能影响并发 1/3 下恢复顺序与队列公平性；需复跑 all 22 场景（尤其 `simultaneous-approvals`、`simultaneous-answers`、两个重启场景）确认无超限/双跑/死锁；
  - 续跑标记必须绑定 session/turn/request 归属，拒绝过期串线；不得让模型文本或网页内容影响恢复；
  - 异步问题若未来继续支持“运行中待办”，需保留请求可见性与迟到回答拒绝语义，不得新增常驻轮询。

### B 组（审批决策与回执）
- 保持 `permissionReceipt` 对 requestId/sessionId/turnId/digest/targetVersion 的绑定与 claim/expiry 校验（当前基线 PASS）；
- allow/deny 均只恢复一次，deny 携带 `allow=false`；`needs_review` 重启 fail-closed；模型文本 append 不得解锁权限（返回 `bunny_task_request_mismatch`）；
- 子 Agent 不得新增独立审批通道，权限上浮仍归父任务。

### C 组（WebView 与浏览器会话）
- 本组未改动也未实测浏览器会话路径；风险点是恢复优先级改动不得放宽权限、不得触发无关 Guest 唤醒/独立 Chromium，也不得改变人工接管与撤销。真机 WebView 验证仍 BLOCKED。

### 主控（Flutter 主聊/任务详情/底部布局/未读/整合）
- 接线已验证：
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1374`：`concurrency: () => board.read().slots`；
  - `dsh-go/app/lib/bunny/bunny_execution.dart:132`：UI 选项 `[2, 3, 0]`（2/3/无限）；
  - `dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:10,24,42`：默认 2，仅接受 `[0,2,3]`，更新时会 `kick()`；缩容不杀现有任务、不超限补充，扩容/无限补充剩余（场景 22 PASS）。
- 建议主控关注 V15 调度改动后 Flutter 任务详情/底部栏对 `waiting_answer`/`waiting_approval` → `queued` → `running` 的状态刷新与未读提示；本组未改共享文件，仅新增本组目录。
- 合入 V15 后请以本组夹具复测：`--root <V15 worktree> --out docs/research/v15-slots/evidence/v15-<sha> --label v15-<sha>`，期望 22/22 PASS、157/157 checks PASS。

---

## 9. 交付物与后续

- 主报告：`docs/research/v15-slots/REPORT.md`（本文件）
- 使用说明：`docs/research/v15-slots/README.md`
- 检查点：`docs/research/v15-slots/CHECKPOINT.md`
- 证据：`docs/research/v15-slots/evidence/v14-baseline/results.json`、`SUMMARY.md`
- 夹具：`dsh-go/tooling/bunny-reliability/v15-slots/run.mjs`、`lib/world.mjs`
- 后续：收到 V15 SHA 后同一会话复测并分目录留存；只非强推 `qa/v15-slots`，不建 PR、不合并联合分支。

---

## 10. 参考源码位置

- 产品：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`（438 默认并发 1；511 `capacity()` 0=无限/1–4；516 `releaseSlot`；774 跳过 waiting；790 候选排序；1020–1029 `askKindOf`；1122 写 waiting state；1598/1676 queued 恢复；1770 `recover`；1849 `waitingRuntimes`；1867/1871 `summary.waiting`）
- 产品：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`（10/24 默认 2；42 允许 0/2/3；79 扩缩容 kick；289 模型流并发行 `running < 4`）
- 产品：`dsh-go/runtime/minimax-bot-host/bunny-subagents.mjs:5,37`（子 Agent 无 assignment/queue/独立工具，`tools:[]`）
- 产品：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1374`；`bunny-actions.mjs:2344`（`ask_user` 通用工具入口）
- 产品：`dsh-go/app/lib/bunny/bunny_execution.dart:132`
- 官方：`packages/local-runtime-v2/src/service/assignment/{contracts.ts,initialize.ts}`、`.../orchestration/{assignment.service.ts,assignment-queue.ts,status.service.ts}`
