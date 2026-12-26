# 13 — 可执行行为验证（T01–T18）

- 任务：T-MCode-Bunny-Deep-Audit-V3，Stage 4
- 审计日期：2026-12-27
- 移动端基线：`Wzdhehe/minimax-bot-android` 分支 `feat/t-plugins`，commit `bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（2026-12-26T08:13:51Z）
- 官方对照基线：`MiniMax-AI/minimax-code` main `83d6ef829e74471eef2ab0adfac9fad361c71967`（2026-12-18T09:00:05Z）；release v0.8.5 commit UNKNOWN；移动端 fork pin `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`；Preview pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`
- 测试目录：`dsh-go/tooling/bunny-reliability/v3/tests/`
- 运行环境：Node v22.19.0（`node:sqlite` 为内置的实验能力，运行时打印 `ExperimentalWarning: SQLite is an experimental feature`，不影响结果）
- 总结果：**18 个测试文件、33 个测试用例全部通过（33 pass / 0 fail）**，串行执行，总耗时约 2.4 s（T15 含真实子进程 SIGKILL，约 633 ms；其余每个文件 70–130 ms）

## 1. 证据等级与官方侧 BLOCKED 原因

Stage 4 全部测试的证据等级为 **EXECUTED_MOBILE**：执行的是移动端真实产品模块（`dsh-go/runtime/minimax-bot-host/bunny-*.mjs` 与 `dsh-go/tooling/android-node-probe/bunny-*.mjs`），依赖为本地替身（`node:sqlite` 内存或临时文件库、本地模拟模型函数、合成数据）。

官方 `MiniMax-AI/minimax-code@83d6ef82…` 侧**没有**任何 EXECUTED 证据，全部记为 **STATIC**，原因如下（BLOCKED）：

1. 官方仓库是 TypeScript workspace monorepo（`packages/local-runtime-v2`、`packages/harness`、`packages/agent-tools` 等），运行时需要 `pnpm` workspace 依赖安装与 TS 构建产物；本审计的快照只有源码，沙箱内没有安装其 `node_modules`，也没有可用的构建产物（本任务禁止安装 Android SDK/Flutter，且按资源约束不执行全量依赖安装）。
2. 官方模块之间存在 workspace 包名导入（`@minimax/...`），不是可直接 `import` 的单文件 ESM，无法在不构建的情况下加载。
3. 按任务硬约束：**禁止自己重新实现官方算法并把它当作官方测试证据**。因此所有“官方侧预期行为”只引用 Stage 1–3 文档中带路径行号的官方源码静态证据；测试只验证移动端模块的真实行为与差异报告中的描述是否一致，不宣称官方运行时结果。
4. 移动端 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 缺少 `re2js`，`android-node-probe` 下 `bunny-actions.mjs`、`bunny-preview.mjs`、`bunny-file-tools.mjs`、`bunny-permissions.mjs` 无法直接导入（测试已避开，相关结论保持 STATIC / UNKNOWN）。

## 2. 方法约定

- 每个测试文件头部注释（第 1–10 行左右）都写明：执行官方还是移动端模块、哪些是替身、用了哪些真实产品函数、预期依据、证据等级、能证明什么、不能证明什么。
- 所有被测函数均来自移动端产品源码；测试没有复制或改写产品逻辑，只调用真实导出函数与真实 SQLite 表。
- 测试用模型窗口（1M/512K/128K/32K）、模型名（`synthetic*`）、上下文预算（`availableInputTokens: 20000` 等）均为**合成参数**，不代表任何真实在售模型或真实计费。
- 串行执行（`--test-concurrency=1`），不访问网络、不调用真实模型、不读取真实用户数据；全部数据为合成。
- 测试替身仅有两类：
  - `_scheduler-world.mjs`：从既有测试 `bunny-task-scheduler.test.mjs` 第 1–269 行提取的本地 fake world（fake repo / ingress / executor / permission ports），仅作为**测试夹具**，不代表官方运行时。文件头已注明。
  - 测试内联的 `requestSummary` / `summarize` / `ask` / `execute` / `assess` 回调：本地模拟模型，用于驱动真实产品状态机。

## 3. 运行方式

```bash
cd /workspace/v3-work

# 单个文件
node --test --test-concurrency=1 \
  dsh-go/tooling/bunny-reliability/v3/tests/t01-task-completion-report.mjs

# 全部 T 文件串行
for f in dsh-go/tooling/bunny-reliability/v3/tests/t*.mjs; do
  node --test --test-concurrency=1 "$f" || echo "FAIL $f"
done
```

测试只依赖 Node 22 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:fs`、`node:os`、`node:path`、`node:crypto`）和仓库内真实产品模块，无需 `npm install`，无需任何凭据。

## 4. 结果总表

| 测试 | 主题 | 用例数 | 结果 | 关联差异 |
|---|---|---|---|---|
| T01 | 主助手任务完成后主动汇报 | 2 | pass | C-G08、C-G12 |
| T02 | 两个任务同时完成后的汇总 | 2 | pass | C-G08、C-G11 |
| T03 | 自动复核与返工 | 3 | pass | C-G13 |
| T04 | 任务追加与继续 | 2 | pass | C-G16 |
| T05 | 任务失败后恢复 | 2 | pass | C-G17 |
| T06 | 用户偏好更新和冲突 | 2 | pass | M-G01、M-G03、M-G08 |
| T07 | 删除历史后的记忆一致性 | 2 | pass | M-G08、X-G11 |
| T08 | 工作账本增量更新 | 1 | pass | M-G03、M-G04、X-G07 |
| T09 | 多次压缩后的事实保留 | 1 | pass | X-G01、X-G02、X-G05 |
| T10 | 大上下文模型切换到小上下文模型 | 2 | pass | X-G13、X-G14、X-G16 |
| T11 | 思考强度切换 | 2 | pass | X-G16 |
| T12 | 上下文预算不足 | 2 | pass | X-G03、X-G09 |
| T13 | 工具调用与结果跨压缩边界 | 2 | pass | X-G17 |
| T14 | 压缩期间取消 | 1 | pass | X-G11 |
| T15 | 压缩期间进程终止 | 1 | pass | X-G11 |
| T16 | 工具目录变化后的预算重算 | 2 | pass | X-G03、X-G17 |
| T17 | 大型工具结果卸载 | 2 | pass | X-G17 |
| T18 | 子任务与主聊天上下文隔离 | 2 | pass | C-G07、M-G10 |

## 5. 逐项记录

### T01 主助手任务完成后主动汇报

- **测试文件**：`t01-task-completion-report.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`postMessage` / `readTask` 记录器；`summarize` 作为本地模拟模型。
- **真实产品函数**：`createBunnyTaskReports`、`buildBunnyTaskReport`、`createReportWake`（`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs`）。
- **预期依据**：官方 report/wake 路径为 STATIC（`01-CHIEF-ARCHITECTURE.md`、`03-ASSIGNMENT-LIFECYCLE.md`，官方 `packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts`、`reportGate`/`schedule`/`flush`/`deliver` 静态）；移动端链路为 task 终态 → 报告消息写入主聊天 → `createReportWake` 领取报告并生成主助手口头摘要 → 保存回复。
- **实际结果**：
  - 用例 1（`T01 task completion writes a main-chat report and wakes the assistant exactly once`）通过：终态任务生成含交付物/助手末条消息的报告，写入主聊天；`onDelivered` 入队后只触发一次唤醒，生成并持久化一条口头汇报；重复事件不重复汇报。
  - 用例 2（`T01 report wake keeps a truthful fallback when the summary model fails or is busy`）通过：汇总模型失败或主助手忙碌时，保留降级通知内容，不编造模型结论。
- **能证明**：移动端终态报告会写入主聊天；唤醒处理器生成并持久化一条口头汇报；重复事件只汇报一次；模型失败有兜底。
- **不能证明**：官方 TypeScript 报告/唤醒实现的运行时行为；真实设备通知与前端展示；官方同场景结果；真实模型输出质量。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T02 两个任务同时完成后的汇总

- **测试文件**：`t02-two-reports-summary.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`postMessage` 写入 `preview_messages`；`assess` 为本地模拟模型；手工建 `preview_messages(id, meta)` 与 `bunny_workbench(singleton, auto_wake)` 表。
- **真实产品函数**：`createBunnyTaskReports`、`selectReportContext`（`bunny-task-reports.mjs`）、`createChiefWake`（`dsh-go/tooling/android-node-probe/bunny-chief-wake.mjs`）。
- **预期依据**：官方 report 汇总路径为 STATIC（01/03）；移动端 `createChiefWake` 将同组同时到达的多份报告合并为一批交给主助手 `assess` 一次，合并结论保存在该批最后一个 `reportKey` 下，两份报告都标记为已投递模型。
- **实际结果**：
  - 用例 1（`T02 two simultaneous task reports are combined into one assistant synthesis`）通过：同组两份完成报告进入同一批、`assess` 只调用一次、合并结论持久化到最后一个 `reportKey`、两份报告均标记 `model_delivered`。
  - 用例 2（`T02 two reports stay separately deliverable when the model is unavailable`）通过：模型不可用时不吞报告，两份报告仍可分别投递；无 `group` 时 `selectReportContext` 能把未投递报告组合为有界背景块。
- **能证明**：同组两份完成报告合并为一次汇总调用并持久化；两份报告都标记已投递；模型不可用时的降级路径保留可投递性。
- **不能证明**：官方 TypeScript 汇总实现；跨进程请求唤醒投递；真实模型汇总质量。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：合并结论文本只保存在该批**最后一个** `reportKey` 对应的行上；测试按现行为断言，并在差异报告 C-G08 中描述。

### T03 自动复核与返工

- **测试文件**：`t03-auto-review-rework.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`ask` 为本地模拟复核模型；`events.getTask`/`files` 为合成任务投影；`rework` 记录器。
- **真实产品函数**：`createIndependentReview`（`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`）、`followupLedger`（`dsh-go/tooling/android-node-probe/bunny-chief-evidence.mjs`）。
- **预期依据**：官方复核/返工路径为 STATIC（03/04：独立无工具复核、verdict、自动返工与次数/证据约束）；移动端 `createIndependentReview` 在 `automatic + allowRework` 下仅在 `revise` 且证据完整时调用一次 `rework`。
- **实际结果**：
  - 用例 1（`T03 automatic review triggers one rework on revise and preserves the verdict receipt`）通过：`revise` 结论被持久化并触发一次带证据哈希的返工，verdict 回执保留。
  - 用例 2（`T03 pass and incomplete evidence do not create rework`）通过：`pass` 及证据不完整时不返工；`claim` 只表示已读、不改变结论。
  - 用例 3（`T03 followupLedger blocks the same issue and repeated evidence, and charges only accepted rework`）通过：同一问题、同一证据的重复返工被 `followupLedger` 拒绝（`rework_already_requested` / `rework_no_progress`），只有被接受的返工才计入次数。
- **能证明**：移动端自动复核的 verdict 持久化、单次自动返工、证据哈希约束与去重计数。
- **不能证明**：官方 TypeScript 复核实现；真实模型判定质量；真实任务执行器对返工的完整排队（T04 另测）。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：`rework` 是 `createIndependentReview` 的**构造期依赖**，不是回调返回值；测试按该签名注入记录器。与官方默认 `verdictGate` 关闭的差异见 C-G13。

### T04 任务追加与继续

- **测试文件**：`t04-task-append-continue.mjs`
- **执行对象**：移动端模块。
- **替身**：`_scheduler-world.mjs`（本地 fake assignment 仓库、ingress、executor、权限端口）；`node:sqlite` 内存库由夹具建立。
- **真实产品函数**：`createBunnyTaskScheduler` 的 `append` / `getTask` / `kick` / `noteRun` / `noteReply`（`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`，经由夹具实例化）。
- **预期依据**：官方 `assignment_send` 追加语义为 STATIC（03/04）；移动端 `append` 的幂等、原子排队、活动轮后继续、已完成任务重新打开由真实 scheduler 与 SQLite 状态机执行。
- **实际结果**：
  - 用例 1（`T04 append is idempotent, queues behind the active round and then continues`）通过：同一 `requestId` 重复追加返回 `{reused: true}` 且只登记一次 `onUserAppend`；活动轮运行中追加不会与当前轮并行，当前轮结束后才继续；新内容在下一轮提交。
  - 用例 2（`T04 appending to a completed assignment reopens it and continues with the new instruction`）通过：已完成任务被追加后重新打开，新指令成为下一轮输入；过期版本写入被拒绝。
- **能证明**：追加幂等、排队顺序、重新打开已完成任务、版本冲突拒绝。
- **不能证明**：官方 TypeScript Assignment 仓库与真实 Android ingress 行为；真实模型对追加指令的语义理解。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：追加在“活动轮之后”排队而非并发注入；`onUserAppend` 只登记一次。

### T05 任务失败后恢复

- **测试文件**：`t05-task-failure-recovery.mjs`
- **执行对象**：移动端模块。
- **替身**：`_scheduler-world.mjs`；`node:sqlite` 内存库；`autonomy` 的模型/任务查询/事件为本地合成替身。
- **真实产品函数**：`createBunnyTaskScheduler` 的 `recover` / `append`、`failureKind`、`autonomy`（`fault` / `prepare`）（`bunny-task-scheduler.mjs`、`bunny-chief-autonomy.mjs`）。
- **预期依据**：官方失败分类与恢复路径为 STATIC（03/04）；移动端遵循“不重放结果不确定的旧轮次、未尝试任务继续启动、瞬时故障可经审批在原任务继续”的约束。
- **实际结果**：
  - 用例 1（`T05 interrupted round is not replayed and a fresh instruction resumes the failed task`）通过：进程中断后的运行中任务被标记 `bunny_task_interrupted`，旧轮不重放（`recoverDispatch` 未被调用），排队任务仍启动；用新的指令 `append` 后任务继续。
  - 用例 2（`T05 transient provider failure offers one approved in-place resume while permission failures stay manual`）通过：瞬时故障被 `failureKind` 分类并生成 `assignment_send` 恢复动作，执行一次后持久化去重；权限类故障不生成自动恢复。
- **能证明**：中断不重放、排队任务继续、瞬时故障的原地恢复动作只生成一次并被去重、权限故障保持人工处理。
- **不能证明**：官方 TypeScript 调度/恢复实现；真实 provider 错误码分布；跨设备重启行为。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：`failureKind` 仅将 `transient` / `context` 明确分类；`retryAfterMs > 0` 时返回 `undefined`（不自动恢复）。

### T06 用户偏好更新和冲突

- **测试文件**：`t06-preference-update-conflict.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；合成的 `local_runtime_message_rows` + `preview_messages` 用户消息行；空 `briefs` 桩。
- **真实产品函数**：`preference` / `meaning` / `topic` / `matches`（`bunny-preferences.mjs`）、`createBunnyNotes` 的 `handle` / `wasForgotten` / `context`、`createMaintenance` 的 `sweep` / `handle`（`bunny-notes.mjs`、`bunny-maintenance.mjs`）。
- **预期依据**：官方记忆更新/冲突由提取与整理流程处理（`05-MEMORY-ARCHITECTURE.md` §M03 为 STATIC）；移动端候选生成按话题匹配旧条目，审批后替换为新文本，并把旧文本指纹写入 forgotten 抑制列表。
- **实际结果**：
  - 用例 1（`T06 explicit preference classification stays narrow and topic matching finds the conflicting memory`）通过：明确偏好语句被识别；任务限定语句不入长期记忆；话题匹配能找到冲突的旧条目。
  - 用例 2（`T06 conflicting preference is proposed as replacement, approved, and the old text stays suppressed`）通过：冲突候选预览指出替换目标；审批后新偏好替换旧条目并保留来源；被替换的旧文本指纹进入 `forgotten`，后续扫描不会重新提取；关闭/重新打开 notes 后数据仍一致。
- **能证明**：明确偏好的窄分类、冲突候选的替换预览、审批后替换与指纹抑制、重新打开后的持久一致性。
- **不能证明**：官方 A/B 记忆系统的模型语义更新；自然语言改写（非同一文本）的再提取；真实 UI 审批交互。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：抑制以“旧文本指纹”为键，因此仅对**同一文本**有效，近义改写不在此测试的抑制范围内。

### T07 删除历史后的记忆一致性

- **测试文件**：`t07-delete-history-consistency.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；合成的用户消息行与派生回调。
- **真实产品函数**：`createContextStore` 的 `commitCompaction` / `invalidateHistory` / `getSummary` / `listNotes`、`createChildSessions`、`createBunnyNotes.handle`、`createMaintenance.sweep` / `handle`。
- **预期依据**：官方删除/遗忘治理为 STATIC（`05-MEMORY-ARCHITECTURE.md` §M08：Memory V2 `forgetSession`/`resetScope`、Bunny `forgotten.md` 墓碑）；移动端以 `invalidateHistory` 作为派生上下文的删除钩子：generation 递增、清派生 summary/notes/checkpoint 与 child 表，但保留用户独立维护的 `bunny_mobile_notes`；延迟到达的旧压缩不得回魂。
- **实际结果**：
  - 用例 1（`T07 history deletion clears derived context and child rows but preserves curated notes`）通过：删除历史后派生摘要、上下文笔记、子任务上下文与 checkpoint 被清除；旧 generation 的延迟提交返回 `conflict`；独立 curated notes 未被误删；`getSummary` 返回空。
  - 用例 2（`T07 candidate derived from a deleted message disappears instead of being adopted`）通过：来源消息被删除后，未采纳的候选不再出现，不能被采纳。
- **能证明**：`invalidateHistory` 的清理范围、generation 冲突拒绝延迟提交、curated notes 保留、删除来源消息后候选消失。
- **不能证明**：移动端所有历史删除入口是否都调用了 `invalidateHistory`（需逐路径审计）；官方 Memory V2 运行时；用户手写“忘掉 X”的按文本遗忘（移动端无此 API，见 M-G08）。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T08 工作账本增量更新

- **测试文件**：`t08-work-ledger-incremental.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`requestSummary` 为本地模拟模型，按轮次返回协议输出；`estimateBudget` 返回合成预算（`availableInputTokens: 20000, triggerTokens: 4500, retainedTargetTokens: 3500`）。
- **真实产品函数**：`createContextCompactor.prepareTurn`（内部 `parseCompactionOutput`）、`createContextStore.listNotes` / `getSummary` / `commitCompaction`、`buildContextBlock`（`bunny-context-compaction.mjs`、`bunny-context-store.mjs`）。
- **预期依据**：官方 `ledger_delta` 增量协议为 STATIC（`06-WORK-LEDGER.md`、`10-COMPACTION-ALGORITHM.md`：add/update/close、source 引用、跨压缩保持条目）；移动端压缩器把五段摘要与 `ledger_delta` 一起严格解析后原子提交到 `bunny_context_notes`。
- **实际结果**：用例（`T08 ledger_delta adds entries, then updates and closes them incrementally across compactions`）通过：首次压缩新增 5 类账本条目并记录来源消息 id；第二次压缩能 `update` / `close` 既有条目并新增条目；关闭条目退出 active 列表但保留历史；更新合并来源；`buildContextBlock` 能注入摘要与 active 账本；原始 turns 未被改写。
- **能证明**：`ledger_delta` 的 add/update/close 语义、来源合并、关闭条目保留、active 账本注入、原始历史只读。
- **不能证明**：官方 TypeScript segment 事务实现；真实模型能否稳定遵守 `ledger_delta` 协议；跨重启恢复（T15 另测）。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T09 多次压缩后的事实保留

- **测试文件**：`t09-repeated-compaction-facts.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；本地模拟模型按调用次数返回累积事实摘要；`estimateBudget` 返回合成预算。
- **真实产品函数**：`createContextCompactor.prepareTurn`、`createContextStore.getSummary` / `listNotes`、`splitTurnsBySummary`、`buildContextBlock`。
- **预期依据**：官方多次压缩合并旧摘要/旧账本为 STATIC（`10-COMPACTION-ALGORITHM.md`：协议要求旧交接说明仍有效内容合并进新说明）；移动端每次压缩把旧 summary 与 active notes 放入控制消息，并 CAS 推进 cutoff 与 version。
- **实际结果**：用例（`T09 three successive compactions keep earlier facts, notes and only the raw suffix`）通过：连续三轮压缩中旧事实通过旧摘要进入控制消息并保留在最终摘要；模型未重发账本时旧账本条目仍保留；最终历史只保留 cutoff 之后的原始轮次，被覆盖的旧轮不再注入；三轮 version/cutoff 依次推进。
- **能证明**：三轮压缩的累积保留、旧摘要与账本进入控制消息、最终历史只含 raw suffix、CAS 推进。
- **不能证明**：官方 TypeScript segment 协议运行时；真实模型对事实的忠实度；计费成本。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T10 大上下文模型切换到小上下文模型

- **测试文件**：`t10-model-window-switch.mjs`
- **执行对象**：移动端模块。
- **替身**：无外部依赖；合成模型窗口（1M/512K/128K/32K）与合成模型 `synthetic-model`（`maxTokens: 16384`），不代表真实在售模型。
- **真实产品函数**：`computeContextBudget` / `resolveRequestOutputLimit` / `resolveWindowTokens` / `createUsageAnchorStore` / `projectAnchorInputTokens` / `estimateMessageTokens` / `estimateTokens` / `hashMessages` / `trimOldestTurn`（`bunny-context-budget.mjs`）。
- **预期依据**：官方跨模型裁剪与动态输出为 STATIC（`11-MODEL-SWITCH.md` §X05，含合成参数推演）；移动端在每次请求前用新窗口重算预算，usage anchor 以 `(session, model, apiFormat, effort, window, maxTokens, system, tools)` 为键，模型/窗口变化后旧锚点不可复用；输出上限随剩余空间动态收缩。
- **实际结果**：
  - 用例 1（`T10 shrinking synthetic windows recompute input, trigger and dynamic output limits`）通过：窗口缩小时 `availableInputTokens`、`triggerTokens`、`retainedTargetTokens` 严格单调下降；同一历史在 32K 窗口需要裁剪；请求输出上限随剩余空间收缩。
  - 用例 2（`T10 usage anchors and window overrides do not leak across models`）通过：切换模型/窗口后旧 usage anchor 不命中；`trimOldestTurn` 可整轮删除旧历史且保留最新用户轮；窗口未知时 `resolveWindowTokens` 返回 `windowKnown: false, windowSource: 'fallback'`。
- **能证明**：预算随窗口单调收缩、输出上限动态限制、锚点不跨模型/窗口复用、整轮裁剪保留最新用户轮。
- **不能证明**：官方 TypeScript `cross-model-request-trim` 的真实行为；真实模型最大输出与窗口配置；真实计费。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC；官方跨模型请求裁剪未打包，属 X-G14 差异）。

### T11 思考强度切换

- **测试文件**：`t11-thinking-effort-switch.mjs`
- **执行对象**：移动端模块。
- **替身**：无外部依赖；合成模型（`contextWindow: 128000, maxTokens: 1024, apiFormat: 'anthropic-messages'`）。
- **真实产品函数**：`normalizeEffort` / `thinkingReserveForRank` / `computeContextBudget` / `resolveOutputLimit` / `createUsageAnchorStore` / `hashMessages`。
- **预期依据**：官方 thinking-effort 排位与 `adjustMaxTokensForThinking` 为 STATIC（`11-MODEL-SWITCH.md`）；移动端按排位预留 thinking reserve，强度越高 planning 可用输入越少；usage anchor 键包含 effort，切换强度后旧锚点不命中。
- **实际结果**：
  - 用例 1（`T11 effort ranks map to reserves and change the planning budget`）通过：`normalizeEffort` 映射 `off/none/minimal/low/medium/high/xhigh/max` 为 rank 1/1/3/4/5/6/7/8 与 reserve 0/0/1024/2048/8192/16384/16384/16384；未知值退回 rank 5 / 8192；`thinkingReserveForRank` 封顶 16384；预算 `availableInput`/`trigger` 随思考预留下降；`resolveOutputLimit` 反映当前 effort。
  - 用例 2（`T11 switching effort does not reuse the previous usage anchor`）通过：切换 effort 后旧锚点不命中。
- **能证明**：effort 排位与保留映射、预算随保留变化、输出上限反映 effort、锚点包含 effort。
- **不能证明**：官方 TypeScript 动态 `max_tokens` 调整与真实 provider 对 effort 的处理；真实模型输出质量。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：未知 effort 字符串按 rank 5 / reserve 8192 处理（不是报错）。

### T12 上下文预算不足

- **测试文件**：`t12-context-budget-insufficient.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`estimateBudget` 返回合成极小预算；无模型调用（`requestSummary` 不应被触发）。
- **真实产品函数**：`computeContextBudget` / `resolveRequestOutputLimit` / `resolveOutputLimit` / `planSegmentCompaction` / `summaryBudgetTokensFor` / `createContextCompactor.prepareTurn`。
- **预期依据**：官方预算不足与硬上限处理为 STATIC（10/11）；移动端在只能容纳固定提示词之外没有空间时抛 `context_window_too_small`，压缩输入本身超限时返回 `not_feasible / summary_input_too_large` 并回退原始历史。
- **实际结果**：
  - 用例 1（`T12 fixed costs and latest user input beyond the window fail with context_window_too_small`）通过：`system` 过长、最新用户消息过长、窗口极小均抛 `context_window_too_small`；`resolveRequestOutputLimit` 剩余不足时抛 `context_window_too_small`；不支持的 `apiFormat` 抛 `bunny_format_unsupported`。
  - 用例 2（`T12 oversized compaction input is not feasible and never calls the summary model`）通过：多轮历史的压缩输入超限时 `planSegmentCompaction` 返回不可行/`summary_input_too_large`，`prepareTurn` 返回 `not_feasible`、保留原始 turns、`requestSummary` 调用次数为 0；单个巨型轮返回 `needed: false, reason: 'nothing_to_compact'`。
- **能证明**：固定成本/用户输入超窗时的明确错误码、不支持协议的明确错误码、压缩输入不可行时不调用摘要模型且不丢原始历史。
- **不能证明**：官方 TypeScript 同场景错误码与 UI 提示；真实 executor 把错误转成用户消息的端到端渲染。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：单个巨型轮的 `plan` 为 `needed: false`（仅 `currentTokens > triggerTokens` 成立），不是“把单轮切碎摘要”。

### T13 工具调用与结果跨压缩边界

- **测试文件**：`t13-tool-boundary-compaction.mjs`
- **执行对象**：移动端模块。
- **替身**：合成 turns（含工具轮；共 100+ 轮推进触发阈值）；`estimateBudget` 返回合成预算。
- **真实产品函数**：`planSegmentCompaction` / `normalizeTurnMessages` / `parseCompactionOutput` / `splitTurnsBySummary`（`bunny-context-compaction.mjs`）。
- **预期依据**：官方协议要求压缩不切断工具调用/结果配对（`10-COMPACTION-ALGORITHM.md` §X04）；移动端 `planSegmentCompaction` 在 `assistant.toolCall` 与紧随其后的 `tool.toolCallId` 不匹配或缺失时停止推进 cutoff。
- **实际结果**：
  - 用例 1（`T13 incomplete tool interaction stops the cutoff and remains in the raw suffix`）通过：完整工具配对可作为整轮被摘要覆盖并保留字段；缺少 tool result 的 assistant toolCall 阻止 cutoff 继续推进，该轮及之后内容留在 raw suffix。
  - 用例 2（`T13 mismatched tool result also blocks coverage, and summaries reject tool markers`）通过：`toolCallId` 错配同样阻止覆盖；提交后 `splitTurnsBySummary` 不会把工具调用与结果拆到摘要两侧；摘要正文拒绝工具标记。
- **能证明**：不完整/错配工具轮阻止 cutoff；拆分不会把配对拆开；摘要拒绝工具标记。
- **不能证明**：官方 TypeScript segment-rebuild 的真实行为；真实模型对工具结果摘要的忠实度。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T14 压缩期间取消

- **测试文件**：`t14-compaction-cancel.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`requestSummary` 为可控挂起模型（abort 后故意返回“部分输出”）；`estimateBudget` 返回合成预算；`deferred` 控制时序。
- **真实产品函数**：`createContextCompactor.prepareTurn` / `abort` / `hasInflight`、`createContextStore.getSummary` / `listNotes`。
- **预期依据**：官方取消/中止压缩为 STATIC（`10-COMPACTION-ALGORITHM.md` §X03：取消请求不得提交部分摘要）；移动端后台压缩监听 abort signal，取消后丢弃迟到输出、保留旧摘要与账本，且不自动重试。
- **实际结果**：用例（`T14 abort during background compaction discards late output and preserves prior state`）通过：压缩在飞时 `abort` 会中止 `requestSummary` 的 signal；迟到输出被丢弃、不提交；旧摘要/账本保持不变；`hasInflight` 归零；不自动重试；已预先取消的 turn signal 直接拒绝 `bunny_turn_closed` 且不发起摘要请求；取消后的下一次正常请求可以重新压缩。
- **能证明**：取消语义、旧状态保留、不自动重试、预取消直接拒绝、取消后可重新压缩。
- **不能证明**：官方 TypeScript segment coordinator 的取消语义；真实模型/网络层取消细节。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T15 压缩期间进程终止

- **测试文件**：`t15-compaction-process-kill.mjs`
- **执行对象**：移动端模块（真实产品函数 + 真实 SQLite 文件 + 真实子进程）。
- **替身**：`requestSummary` 为本地模拟模型；`estimateBudget` 返回合成预算；临时目录 SQLite 文件。
- **真实产品函数**：`createContextStore.commitCompaction` / `getSummary` / `recover` / `listNotes`、`createContextCompactor.prepareTurn`（在子进程中导入真实模块）。
- **预期依据**：官方 SQLite checkpoint 与进程崩溃恢复为 STATIC（`10-COMPACTION-ALGORITHM.md` §X06）；移动端压缩提交使用单事务 CAS + checkpoint 冗余副本：在飞崩溃不留下部分摘要，提交后立即退出可重启复用，派生投影损坏时从 checkpoint 修复。
- **实际结果**：用例（`T15 process kill during compaction leaves no partial state; restart reuses committed checkpoint`）通过：
  1. 子进程在摘要请求在飞时被 `SIGKILL`，数据库 `PRAGMA integrity_check` 为 `ok`，无部分摘要/笔记，原始行哈希不变；
  2. 重启进程可正常提交一次；
  3. 提交后进程立即退出，重启直接复用已提交摘要与账本、不重复调用模型（`calls=0`）；
  4. 篡改派生摘要行后 `getSummary` 从 checkpoint 修复摘要与账本且没有额外模型调用。
- **能证明**：真实子进程被 SIGKILL 后的数据库完整性、无部分提交、已提交状态重启复用、投影损坏自愈、原始行不被改写。
- **不能证明**：官方 TypeScript checkpoint 协议/恢复实现；真实 Android 进程被系统杀死的全部路径；磁盘损坏。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T16 工具目录变化后的预算重算

- **测试文件**：`t16-tool-catalog-budget.mjs`
- **执行对象**：移动端模块。
- **替身**：无外部依赖；合成工具 schema（A 小目录 1 个工具 / B 大目录 25 个工具）与合成模型（128K 窗口）。
- **真实产品函数**：`computeContextBudget` / `createUsageAnchorStore` / `projectAnchorInputTokens` / `estimateTokens` / `estimateMessageTokens` / `hashMessages`。
- **预期依据**：官方工具 schema 计入上下文预算并在请求时重算为 STATIC（`09-CONTEXT-ASSEMBLY.md` §X01/X02）；移动端每次 `computeContextBudget` 重新估算 tools JSON token，usage anchor 键包含 tools hash。
- **实际结果**：
  - 用例 1（`T16 adding or removing tool schemas recomputes the exact input budget`）通过：工具目录增大使 `toolTokens` 增大、`availableInput` / `trigger` 等额下降；移除工具后恢复原预算；`fixedTokens` 投影一致。
  - 用例 2（`T16 tool catalog or system change invalidates the old usage anchor and fixed delta is projected`）通过：工具或 system 变化后旧 usage anchor 不命中；固定成本增量进入锚点投影。
- **能证明**：工具目录增减的精确预算重算、工具/system 变化使锚点失效、固定成本投影。
- **不能证明**：官方 TypeScript 对 provider 特有 tool token 计费方式；真实模型对工具目录的缓存计费；真实工具目录在压缩期间的动态注入顺序（01/02 文档静态描述）。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T17 大型工具结果卸载

- **测试文件**：`t17-large-tool-result-offload.mjs`
- **执行对象**：移动端模块。
- **替身**：合成消息数组；无外部依赖。
- **真实产品函数**：`omitOldestLargeToolOutput` / `estimateMessageTokens` / `estimateTokens` / `TOOL_OUTPUT_OMIT_MIN_TOKENS`（`bunny-context-budget.mjs`）、`compactSteps`（`dsh-go/tooling/android-node-probe/bunny-harness.mjs`）。
- **预期依据**：官方长工具结果卸载/成对压缩为 STATIC（`10-COMPACTION-ALGORITHM.md` §X04）；移动端只把最旧、可重取、超过阈值的只读工具结果替换为带 `tool_call_id` 的占位符；side-effect 工具结果与持久化原文不改；harness 成对压缩只删除最新用户输入之后的完整 assistant/tool 配对。
- **实际结果**：
  - 用例 1（`T17 omitOldestLargeToolOutput offloads only large refetchable results, oldest first`）通过：按从旧到新顺序卸载；只处理可重取工具（`read`/`grep` 等），`write_file` 结果与短结果不处理；占位符保留原 `toolCallId`、字符数与说明；已有 `omitted` 标记不重复改写；内存视图 token 显著下降、持久化副本（原数组元素内容）不变。
  - 用例 2（`T17 compactSteps removes complete old tool pairs after the newest user input and preserves recent evidence`）通过：保留最新用户输入与最近 4 对；累加删除计数并只对明确失败的 JSON 结果记失败标记（`Total removed: 6, failed: 1.`）；不拆散配对。
- **能证明**：卸载顺序与白名单、占位符信息、幂等、持久化副本不变、成对压缩边界与计数。
- **不能证明**：官方 TypeScript 长工具结果卸载实现；真实工具重取的成功率；Android 端持久化存储实现。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。

### T18 子任务与主聊天上下文隔离

- **测试文件**：`t18-child-context-isolation.mjs`
- **执行对象**：移动端模块。
- **替身**：`node:sqlite` 内存库；`execute` 为本地模拟子模型；`generation` 回调模拟历史删除后的 epoch。
- **真实产品函数**：`createChildSessions`（`record` / `output` / `append` / `query` / `fork` / `journal`）、`createSubagents`（`forTurn` / `delegate` / `run` / `list`）。
- **预期依据**：官方子任务上下文隔离为 STATIC（01/03/05）；移动端子上下文以 `(owner, project, epoch)` 作用域存于 `bunny_child_context`，只保留自身对话对；子助手只拿到自身 `prompt`/`grant`，不继承父会话历史或文件授权。
- **实际结果**：
  - 用例 1（`T18 child context is scoped by owner/project/epoch and never reads main chat history`）通过：子上下文只能被同一 owner/project/epoch 读取；不同项目/会话/删除历史后（epoch 变化）读取返回 `child_unavailable`；子任务续写传入模型的历史只包含子任务自己的问答对（`history` 不含父会话，测试中断言了传入的 history）；子任务输出不写入主聊天消息表；epoch 变化后 `record` 不再写入（返回 `{}`）。
  - 用例 2（`T18 subagent delegation passes only its own prompt/grant, enforces limits and marks interrupted rounds lost`）通过：`delegate` 只把自身 `prompt` 与 `grant` 交给子模型（`history === undefined`，`role === 'explore'`）；传入 child-session scope 时结果带 `task_id`，且 `scope.output({ task_id })` 返回 `ok:true, untrusted:true` 并含子任务结果；超出并发槽位返回 `{ ok: false, error: 'child_limit', remaining: 1 }`；模拟重启后未完成的子任务行被标为 `interrupted`，重启后仍可继续新委托；子任务轮次日志中运行中的 round 在重启后标为 `lost` 而不重放。
- **能证明**：子上下文按 owner/project/epoch 隔离、无主聊天历史注入、续写只带自身 pairs、epoch 变化即 `child_unavailable`、子任务数量上限、未完成子轮次重启标记 `lost` 不重放。
- **不能证明**：官方 TypeScript 子 Agent 运行时；真实 Android 上模型调用是否物理隔离；真实文件权限边界。
- **证据等级**：EXECUTED_MOBILE（官方 STATIC）。
- **如实记录的观察**：`createSubagents` 的 `execute` 结果行只有在 `forTurn` 传入 child-session scope 时才带 `task_id`；不传 scope 时返回行形状为 `{ id, status, result, truncated, error }`。`child_limit` 的剩余量由当前会话的**排队/运行中**子任务行数计算（已完成行不占槽），而 `prompts.length > limit` 先于剩余量检查并返回 `invalid_prompts`。测试按这些真实行为断言。

## 6. 实测中记录的产品行为（不是官方实测）

以下行为来自移动端真实模块执行结果，已按现行为写入断言；它们说明“移动端实际怎么做”，**不等同于**“官方也这样做”：

1. 报告批汇总的文本保存在该批最后一个 `reportKey` 行上（T02）。
2. 复核的 `rework` 是构造期依赖；`claim` 不改变 verdict（T03）。
3. 追加在活动轮之后排队且 `onUserAppend` 只登记一次；已完成任务可被追加重新打开（T04）。
4. `failureKind` 的 `transient`/`context` 分类与 `retryAfterMs > 0` 返回 `undefined` 的规则（T05）。
5. 偏好冲突抑制按旧文本指纹生效（T06）。
6. `invalidateHistory` 清派生 summary/notes/checkpoint 与 child 表但保留 `bunny_mobile_notes`；旧 generation 延迟提交返回 `conflict`（T07）。
7. `planSegmentCompaction` 对单个巨型轮返回 `needed: false, reason: 'nothing_to_compact'`（T12）。
8. `createContextCompactor` 在 `availableInputTokens` 20 000 的合成预算下调度后台压缩；预算窄时走同步硬上限路径返回 `committed`（T08/T09/T14）。
9. 未知 effort 字符串规范化到 rank 5 / reserve 8192；reserve 在 16384 封顶（T11）。
10. `resolveWindowTokens` 在未配 `contextWindow` 时返回 `{ windowKnown: false, windowSource: 'fallback' }`（T10）。
11. `compactSteps` 只对 `JSON ok === false` 的结果记 `(failed)`；`ok` 缺省不记（T17）。
12. 子任务行只有在传入 child-session scope 时才带 `task_id`（T18）。

## 7. 覆盖矩阵与未覆盖项

- **已覆盖（EXECUTED_MOBILE）**：报告与唤醒（T01/T02）、自动复核与返工（T03）、追加/接手（T04）、失败恢复（T05）、偏好冲突（T06）、删除一致性（T07）、工作账本（T08）、多次压缩（T09）、窗口切换（T10）、思考强度（T11）、预算不足（T12）、工具边界（T13）、取消（T14）、进程终止（T15）、工具目录预算（T16）、大工具结果卸载（T17）、子任务隔离（T18）。
- **官方侧全部为 STATIC/BLOCKED**（原因见 §1）：官方 `report.service.ts`、`local-turn-tool-catalog.ts`、`segment-coordinator`、`segment-context-budget.ts`、`provider-budget.ts`、`cross-model-request-trim` 等只有静态源码对照。
- **未覆盖（保持 UNKNOWN 或依赖静态审计）**：
  - 官方 `compact-context.ts` 内部分支、`conversation-search/precheck.ts`、计费归集与 UI 压缩提示（`12-CONTEXT-GAP.md` 附表 B）。
  - 移动端全部历史删除入口是否都调用 `invalidateHistory`（T07 只验证了该函数本身）。
  - 真实 Android 端设备通知、前台 UI 展示、文件权限边界、真实模型输出质量与真实计费。
  - `bunny-actions.mjs` / `bunny-preview.mjs` / `bunny-file-tools.mjs` / `bunny-permissions.mjs` 因缺 `re2js` 无法导入，相关结论保持 STATIC/UNKNOWN。
  - 真实付费模型的压缩摘要忠实度、跨供应商协议差异的端到端请求。

## 8. 复跑记录（2026-12-27，Node v22.19.0，串行）

```
t01-task-completion-report.mjs pass=2 fail=0 ms=84.7
t02-two-reports-summary.mjs pass=2 fail=0 ms=112.4
t03-auto-review-rework.mjs pass=3 fail=0 ms=82.8
t04-task-append-continue.mjs pass=2 fail=0 ms=102.5
t05-task-failure-recovery.mjs pass=2 fail=0 ms=112.4
t06-preference-update-conflict.mjs pass=2 fail=0 ms=97.5
t07-delete-history-consistency.mjs pass=2 fail=0 ms=115.1
t08-work-ledger-incremental.mjs pass=1 fail=0 ms=124.9
t09-repeated-compaction-facts.mjs pass=1 fail=0 ms=129.2
t10-model-window-switch.mjs pass=2 fail=0 ms=87.2
t11-thinking-effort-switch.mjs pass=2 fail=0 ms=69.6
t12-context-budget-insufficient.mjs pass=2 fail=0 ms=94.9
t13-tool-boundary-compaction.mjs pass=2 fail=0 ms=86.5
t14-compaction-cancel.mjs pass=1 fail=0 ms=113.8
t15-compaction-process-kill.mjs pass=1 fail=0 ms=633.2
t16-tool-catalog-budget.mjs pass=2 fail=0 ms=79.6
t17-large-tool-result-offload.mjs pass=2 fail=0 ms=77.4
t18-child-context-isolation.mjs pass=2 fail=0 ms=94.1
TOTAL pass=33 fail=0
```

复跑说明：`node:sqlite` 可用性依赖 Node 22 的内置 SQLite；若在低版本或无 SQLite 的 Node 上运行会直接导入失败（不是测试失败）。测试不使用网络与任何外部服务。
