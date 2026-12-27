# 11 · 官方实现深度对照（13 主题）

- 任务：T-MCode-Bunny-Reliability-V6
- 日期：2026-12-27 UTC
- 对照对象与版本：
  - **官方 main**：`MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（本轮下载解包：`packages/agent-tools`、`browser-core`、`harness`、`local-runtime-v2`、`shared`、`code-sdk`、`code-sdk-python`、`local-runtime`，另选择性解包 `agent-modules/cron`、`context-manager`、`background-task`、`permission`、`agent-core` 片段、`config` 片段、`agent-extension` 片段）。
  - **移动端 fork pin**：`mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`（已解包 `agent-tools`、`browser-core`、`local-runtime`、`local-runtime-v2`、`shared`、`webui`、`.agents/skills`）。该快照 `local-runtime-v2/src/service` 下没有 `bunny` 目录（只有 agent/background-bash/browser-use/canvas/channel-system/cron/host-connector-system/llm-context-inspector/mcp/miniapp/model-system/pin/plan/plugin-system/prompt-config/sandbox/session-system/turn-system 等），因此 Bunny 专属（Chief/Memory/Assignment/Bunny 提示词）对照以官方 main 为准；fork 仅作通用模块参照。
  - **产品运行时 pin**：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:80` 指向 `787f87af8420e55fb7f3c51e254db696e6eb3ab2`。该 pin 本轮未单独拉取，其与 main `83d6ef82` 的逐文件差异为 **UNKNOWN**；既有 V5-C 文档（`docs/qa/bunny-v5-model-decisions.md` 的 O1–O10 索引）基于该 pin，可作为交叉参考，但本文的行号只取自本轮实际解包的 `83d6ef82` 与 `97818b2`。
- 证据等级：**官方侧全部为 `STATIC_CONFIRMED`**（沙箱无法构建/运行官方 TypeScript：缺 node_modules 与构建产物，未执行任何官方测试或服务）。**移动端侧**引用 V6 Stage 1/2/4/5 的 `EXECUTED_MOBILE` 动态结果。未产生 `EXECUTED_OFFICIAL` 或 `EXECUTED_BOTH`。
- 分类口径（每主题择一）：`可直接复用` / `需移动端适配` / `不适合 Android` / `移动端已有更好实现`。

## 1. 总览

| # | 主题 | 官方主要位置（83d6ef82） | 移动端对应（冻结基线） | 结论 |
|---:|---|---|---|---|
| 1 | Chief（Bunny 编排、派工复核、轮次预算） | `local-runtime-v2/src/service/bunny/`、`assignment/`、`round-budget.ts`、`first-lookup-dispatch-check.ts` | `bunny-chief*.mjs`、`bunny-wake-runtime.mjs`、`bunny-actions.mjs`、`bunny-task-scheduler.mjs` | 需移动端适配 |
| 2 | Memory（长期记忆） | `bunny/memory/memory.service.ts`、`validation.ts`、`triggers.ts`、`shared/memory-limits.ts`、`memory-context-budget.ts` | `bunny-notes.mjs`、`bunny-maintenance.mjs`、`bunny-preferences.mjs` | 移动端已有更好实现 |
| 3 | Context（上下文预算/压缩/检查点） | `harness/src/agent-host/compaction/`、`agent-modules/context-manager/`、`shared/memory-context-budget.ts` | `bunny-context-budget.mjs`、`bunny-context-store.mjs`、`bunny-context-compaction.mjs`、`bunny-event-digest.mjs` | 需移动端适配 |
| 4 | Scheduler（定时任务） | `agent-modules/cron/src/{executor,registry,busy-queue,active-hours,report-delivery}.ts`、`agent-tools/src/shared/cron-schedule-input.ts` | `bunny-schedules.mjs`、`bunny-task-scheduler.mjs` | 需移动端适配 |
| 5 | Tool Execution（工具权限/目录/输出限制/插话） | `harness/src/agent-host/assembly/local-turn-tool-authority.ts`、`local-turn-tool-catalog.ts`、`execution/user-steering-preemption.ts`、`agent-tools/src/desktop/{output-limit,path-guard}.ts` | `bunny-actions.mjs`、`bunny-stream-v3.mjs`、`bunny-permissions.mjs`、`bunny-preview.mjs` | 需移动端适配 |
| 6 | PTC | `harness/src/agent-host/assembly/local-turn-tool-ptc/`、`agent-tools/src/shared/ptc-child-call.ts`、`agent-tools/src/mcp-disclosure/` | `bunny-ptc.mjs`、`bunny-mcp-catalog.mjs`、`bunny-code-executor.mjs` | 需移动端适配 |
| 7 | Skydive（批处理浏览器/手机步骤） | 官方 83d6ef82 中 `grep -ri skydive` 无命中；相近能力为 `browser-use/program/` | `bunny-actions.mjs:1456,1478-1483`、`bunny-browser.mjs`（及手机步骤模块） | 移动端已有更好实现 |
| 8 | Browser（浏览器控制） | `browser-core/src/`、`browser-use/{policy,browser-use.service,program}.ts`、`agent-tools/src/desktop/{builtin-browser-defs,local-browser}.ts` | `bunny-browser.mjs`、`BunnyBrowser.kt`、`BrowserLease.kt`、`bunny-browser.js` | 需移动端适配 |
| 9 | Worker（后台任务/子 Agent） | `agent-modules/background-task/src/`、`agent-tools/src/desktop/subagent-roles.ts`、`shared/agent-coordination.ts` | `bunny-subagents.mjs`、`bunny-background-turns.mjs`、`bunny-task-scheduler.mjs`、`bunny-child-sessions.mjs` | 移动端已有更好实现 |
| 10 | Cache（结果压缩/记忆预算/用量锚点） | `config/src/tool-result-compaction-config.ts`、`shared/memory-context-budget.ts`、`context-manager/src/replay-token-counting.ts` | `bunny-context-budget.mjs`、`bunny-notes.mjs:162-180`、`bunny-harness-v2.mjs:122` | 可直接复用 |
| 11 | Recovery（崩溃/强杀恢复） | `harness/src/compaction/algorithm/checkpoint-protocol.ts` 等、`stale-compaction-repair.ts`、`bunny-store-restore.ts`、`harness/src/agent-host/accepted-lease.ts` | `bunny-permissions.mjs:190`、`bunny-schedules.mjs:435-478`、`bunny-context-store.mjs:269`、S4 证据 | 移动端已有更好实现 |
| 12 | Diagnostics（诊断/遥测） | `shared/src/local-runtime-diagnostics/`、`bunny/telemetry/{telemetry,task-telemetry,state-trace,trace-store,sanitize}.ts` | `bunny-runtime-diagnostics.mjs`、`DiagnosticsPlugin.kt`、`BunnyStorage.kt`、`bunny_diagnostics.dart` | 需移动端适配 |
| 13 | Plugin Lifecycle | `harness/src/agent-host/assembly/local-turn-plugin-{hooks,capabilities}.ts`、`local-runtime-v2/src/service/plugin-system/` | `bunny-plugin-publication.mjs`、`bunny-plugins/remote.mjs` | 不适合 Android |

分类计数：可直接复用 **1**、需移动端适配 **7**、不适合 Android **1**、移动端已有更好实现 **4**。

## 2. 逐主题对照

### 11-01 Chief / Bunny 编排与派工复核 → 需移动端适配

- 官方事实（STATIC）：
  - `local-runtime-v2/src/service/bunny/orchestration/bunny.service.ts:31` `BunnyService`（`ensure/setModelPreset/permissionMode/taskModel` 等），`:46` `ensure()`；`workline.service.ts:31` `BunnyWorklineService`（`list/get/readContext/writeContext/create/update/linkSession`）。
  - `local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:94` `AssignmentService`，`:171` `summarize`，并在 `service/assignment/{permission,review-checks,state,text-review,verdict}/` 拆分权限判定、复核档位、文本复核与裁决（`review-tier.ts/verdict-gate.ts/verdict-wake.ts` 等）。
  - `local-runtime-v2/src/service/bunny/round-budget.ts:47` `BUNNY_UNCOUNTED_TOOLS`、`:98` `isBunnyRoundCountedCall`、`:225` `createBunnyRoundBudgetExtension`、`:728` `createBunnyRoundBudgetObserver`（每轮工具调用预算与拒绝对统计）；`first-lookup-dispatch-check.ts:62` `classifyBunnyFirstLookup`、`:94` `bunnyFirstLookupRefusal`、`:137` `createBunnyFirstLookupDispatchCheck`（首次查询派工检查）。
- 移动端事实：`bunny-chief.mjs:27` `chiefTools`、`:62` `creationArgs`、`:74` `createChief`；`bunny-chief-policy.mjs:8` `createChiefMeter`（日计数门控 wake/autoReview/rework 与 token 统计）、`:92` `needsReview`、`:104` `reportFiles`；`bunny-chief-evidence.mjs:172` `reviewBridge`、`:230` `observedSources`；`bunny-wake-runtime.mjs:4` `wakeRuntime`；`bunny-dispatch-receipts.mjs:4` `dispatchReceipts`、`:59` `checkedWakeSummary`。动态验证：`tests/s5-v5-regression.test.mjs` S5-10/11/12/13 14/14 通过。
- 差距/可借鉴：官方按轮统计工具预算（`round-budget.ts`）与首次查询派工检查在移动端没有直接同名实现；移动端有回执核验（`dispatchReceipts`）、日计数成本门控与结构化风险复核。**建议**：将 round-budget 的“未计数工具表 + 每轮拒绝原因计数”适配为移动端每任务轮次预算（与 `bunny-task-scheduler.mjs:401` 任务队列/审批联动），并把首次查询派工检查移植到 `bunny-actions.mjs:1144 coordinate` 的工具执行前检查；不要把官方云/Workline 文件布局照搬。

### 11-02 Memory → 移动端已有更好实现

- 官方事实（STATIC）：`bunny/memory/memory.service.ts:49` `BunnyMemoryService`、`:130` `captureAll`、`:140` `captureSession`（批处理+模型改动）；`bunny/memory/validation.ts:130` `validateModelChanges`、`:160` `assertEntriesFit`（超 `MAX_MEMORY_TOKENS` 拒绝，`:168-170` 单条过大报错）；`triggers.ts:11` `bindBunnyMemoryTriggers`；`shared/memory-limits.ts:11` 软限 15KB、`:14` 硬限 20KB、`:20` 清理触发 18KB、`:30` 注入上限 16KB、`:39` 摘要 4KB、`:46` 尾段 10KB、`:58` 日摘要 TTL 60 天；`space-tidy.service.ts`（295 行）独立整理模型。
- 移动端事实：`bunny-notes.mjs:37` `createBunnyNotes`（单行 CAS 文档、12 条/scope 上限）、`:59` `change`（敏感/控制符/长度校验、forgotten 指纹）、`:123` `propose`（来源+版本+字段白名单）、`:148` `commit`（用户批准后提交）、`:168` `context`（5000 token/字节上界、`<` 转义）；`bunny-maintenance.mjs:6` `createMaintenance`（开关门控）、`:44` `capture`、`:75` `review`（只回索引与替换列表）、`:187` `sweep`；`bunny-preferences.mjs:2` `sensitive`、`:4` `memoryStatement`。
- 判断：移动端在隐私与授权上更严格（未开启零采集、模型只能选原话、逐条用户确认、旧同意失效、删除墓碑、无文件路径），并有 S5-06..09 动态覆盖。官方可借鉴之处仅为：记忆字节软/硬限（15KB/20KB）与 24h 清理去重窗口（`CLEANUP_DEDUP_WINDOW_MS`，`memory-limits.ts:64`）可作为移动端未来“存储限额”参考；官方批处理无需逐项确认的方式**不适合**直接移植到 Android。

### 11-03 Context → 需移动端适配

- 官方事实（STATIC）：`agent-modules/context-manager/src/manager.ts:40` `ContextManager`、`:346` `withSessionLock`；`provider-budget.ts`（161 行）、`token-estimator.ts`（523 行）、`context-usage-estimator.ts`、`replay-token-counting.ts`（121 行）、`output-limit.ts`（141 行）；`agent-core/src/pi-turn-runner/tool-context-size.ts:73,80,113` 工具参数/结果/上下文占用度量；`harness/src/agent-host/compaction/`（`context-compaction.ts`、`contracts.ts`、`segment-checkpoint-plan.ts`、`diagnostics/compaction-failure.ts`、`model/compaction-model-plan.ts`）；`config/src/tool-result-compaction-config.ts` 单结果内联上限默认 64KiB、MCP 明细上限 32KiB。
- 移动端事实：`bunny-context-budget.mjs:12-24` 常量（默认窗口 128000、输出 16384、触发 0.75、保留 0.6、wrapper/message 开销）、`:112` `omitOldestLargeToolOutput`、`:158` `resolveWindowTokens`、`:222` `computeContextBudget`、`:254` `resolveRequestOutputLimit`（不足抛 `context_window_too_small`）、`:376` `createUsageAnchorStore`（最多 256 条）、`:460` `trimOldestTurn`；`bunny-context-store.mjs:55` `createContextStore`、`:269` `commitCompaction`；`bunny-context-compaction.mjs:46` `summaryBudgetTokensFor`、`:254` `parseCompactionOutput`、`:398` `planSegmentCompaction`、`:534` `createContextCompactor`、`:663` 提交；S4-18 真实 SIGKILL 压测 12 次、S4-26 模型窗口切换 100 次通过。
- 差距/可借鉴：官方 `tool-result-compaction-config.ts` 的“进入历史前的单结果内联上限（64KiB / MCP 32KiB）”在移动端仅有 token 级的旧结果省略（`omitOldestLargeToolOutput`），没有单结果字节保险丝；`tool-context-size.ts` 的分工具占用直方图适合作为移动端诊断字段来源。**建议**：在 `bunny-actions.mjs` 的工具结果入历史前增加 64KiB 截断+续读游标（与 `bunny-context-budget.mjs:112` 协同），保留现有分段协议与版本化提交。

### 11-04 Scheduler → 需移动端适配

- 官方事实（STATIC）：`agent-modules/cron/src/registry.ts:64` `CronRegistry`、`:102` `start`、`:282` `createTask`、`:336` `deleteTask`、`:549` `executeAndRecordTrigger`、`:585` `completeOnceTask`；`agent-modules/cron/src/executor.ts:60` `CronExecutor`、`:138` `execute`、`:659` `cleanupOrphanCronSessions`；`busy-queue.ts:3` `TTL_MS = 30*60*1000`、`:17-19` 最新优先去重/忙会话排队、`:24` `BusyQueue`；`active-hours.ts:29-30` `isWithinActiveHours`；`report-delivery.ts`（210 行）、`retired-cleanup.ts`（70 行）；`agent-tools/src/shared/cron-schedule-input.ts` 解析时间。
- 移动端事实：`bunny-schedules.mjs:73` `createSchedules`、`:208` `handle`、`:395` `submit`（30s 超时 `:399`）、`:435` `visit`（`uncertain` 分支）、`:479` `tick`、`:581-582` `setInterval(poll, 10000)` 且 `unref`；S4 覆盖 S4-08 排队过期、S4-20 定时执行时进程退出（真实子进程 SIGKILL 8 次）、S4-21 后台恢复重复投递 1000 次；S2 规模测试含 9 条 schedules 删除 32.6–34.2 ms。
- 差距/可借鉴：官方 `active-hours`（静默时段不触发）与 `busy-queue`（忙会话最新优先、TTL 30 分钟）在移动端没有对应；官方清理 cron 会话的逻辑依赖桌面会话文件布局，**不适合** Android。**建议**：将 active-hours 窗口与 busy-queue 的 latest-wins/TTL 语义移植到 `bunny-schedules.mjs`（移动端已有 `online()` 与 unknown 恢复计数，可作为忙状态来源）；保留移动端 `unknown` 不补跑的审计语义。

### 11-05 Tool Execution → 需移动端适配

- 官方事实（STATIC）：`harness/src/agent-host/assembly/local-turn-tool-authority.ts:73` `DELEGATION_TOOL_NAMES`、`:83` `isTrustedCoordinator`、`:92` `isAgentAuthorityToolAllowed`、`:174` `shapeCoordinatorTools`；`local-turn-tool-catalog.ts`（1143 行）；`agent-tools/src/desktop/output-limit.ts:7-13`（grep 16KiB、read 24KiB、bash 24KiB、bash 上限 5GiB、pending 4MiB）、`:31` `PTC_CHILD_FULL_OUTPUT_MAX_BYTES = 8MiB`；`read-guards.ts`（484 行）、`path-guard.ts`（57 行）、`rg-scan-policy.ts`（229 行）；`harness/src/agent-host/execution/user-steering-preemption.ts:51-67`：主聊中用户插话会取消在飞模型请求并携带新消息重发，运行中的工具不打断，机器插话不抢占。
- 移动端事实：`bunny-actions.mjs:215` `toolsForBudget`、`:221` `toolsForRequest`、`:240` `toolCatalog`、`:414` `permissionRequired`、`:591` `payload`、`:734` `planRequest`、`:813` `fitRequest`、`:1144` `coordinate`、`:1376` `streamOnce`、`:1469` `turnState`；`bunny-stream-v3.mjs:46` `streamSafely`（3 次尝试、退避、`retryAfter` >30s 不重试、abort→`broker_cancelled`、idle→`bunny_model_timeout`）；`bunny-permissions.mjs:52` `createPermissionStore`、`:145` `claim`（`status='pending' AND expires_at>?`）、`:177` `finish`、`:184` `markUncertain`、`:190` `recoverInterrupted`；S4-06..10/27/28/30 共 7 个用例（含 1000 次竞争）通过。
- 差距/可借鉴：官方主聊“用户插话取消在飞请求并重发”的抢占语义，移动端采用队列+检查点（V5-C O5 已记录），未实现取消在飞调用；官方的字节级输出限制与 path-guard 规则可移植到移动端工具结果与文件参数校验。**建议**：为 `bunny-actions.mjs:1144` 增加“仅主聊、仅真实用户插话、工具不打断”的可选抢占开关（复用 `streamSafely` 的 abort 分类），并把官方 `output-limit` 的 24KiB/16KiB 预览策略映射到移动端工具结果（列为 dev task）。

### 11-06 PTC → 需移动端适配

- 官方事实（STATIC）：`harness/src/agent-host/assembly/local-turn-tool-ptc/ptc-catalog-rules.ts`（61 行）、`ptc-turn-catalog.ts`（298 行）、`ptc-unavailable-tools.ts:33` 不可用提示、`:39` `ptcMcpInvokeRefusalTool`、`:64` `coordinatorHiddenToolRefusalTools`、`local-turn-tool-ptc-scripts.ts`（129 行）；`agent-tools/src/shared/ptc-child-call.ts` 注释与 `isPtcChildCall`：PTC 子调用跳过桌面输出上限，仅受 PTC 桥 16MiB/结果与 run_code 返回 64KiB 限制；`agent-tools/src/mcp-disclosure/`（`tool-search.ts`、`mcp-disclosure.ts`、`mcp-invoke.ts`、`bounded-tool-search.ts` 等）。
- 移动端事实：`bunny-ptc.mjs:21` `localCatalog`、`:48` `catalog`、`:55` `configurePtc`、`:70` 脚本限制说明（`timeout_ms` 默认 120000、最大 3600000）、`:126` 返回体 `Buffer.byteLength <= 65536`；`bunny-mcp-catalog.mjs:37` 工具定义、`:48` `validate`（深度校验）、`:97` `operation`；`bunny-code-executor.mjs:22` `CODE_EXECUTOR_LIMITS`、`:28` `timeoutMs: 2000`、`:161-189` 限制合并与校验（`maxSteps/maxMemoryBytes/maxOutputBytes/maxOutputFiles/timeoutMs`）。
- 差距/可借鉴：官方“目录外工具显式拒绝工具（ptc-unavailable-tools）”与“子调用免桌面上限”在移动端分别有本地目录白名单与 `output_limit` 返回，但缺少显式拒绝工具对象与 16MiB 桥限制的移动对应；移动端已有更严格的 2s 计算预算、最大 3.6e6ms 总超时与 64KiB 返回限制。**建议**：补一个不可用工具拒绝桩（返回稳定错误码，便于模型纠正）并对 PTC 子调用采用独立的输出预算（参考 8MiB/16MiB，但受 Android 内存约束下调）。

### 11-07 Skydive → 移动端已有更好实现

- 官方事实（STATIC）：在 `official-src`（83d6ef82）全树 `grep -ril skydive` **无命中**；最接近的是 `local-runtime-v2/src/service/browser-use/program/`（`program-executor.ts:28` 来宾堆上限 64MiB、`:29` 控制台 16KiB、`:33` 拒绝操作上限 20、`:177-178` 超时终止、`:207-208` 堆/截止时间），以 JS program 在 Worker 中批量执行。
- 移动端事实：`bunny-actions.mjs:1456` `skydive = (has('browser') || has('phone_flow')) && run.skydiveEnabled?.() ?? run.skydive`；`:1478-1483` 提示词仅引导 2–6 步浏览器读操作、2–8 步手机有序步骤（`phone_flow`，含 `seek/seek_up/wait/expect` 限制），并强调不重放/不绕过审批；单批授权与逐动作拒绝由 `bunny-browser.mjs:29,59,68,124,192,201` 约束；S4-11/12 浏览器关闭/接管取消 100 次通过。
- 判断：移动端方案把批处理限制在“已知兼容步骤+逐动作审批+租约所有权”内，适配 Android 无障碍/WebView 的权限模型；官方 program worker 模型无法直接用于 Android WebView/手机控制（**移动端已有更好实现**）。可借鉴官方 `program-executor` 的硬超时、堆/控制台上限与拒绝计数，作为移动端批次执行的预算参数（列为 dev task）。

### 11-08 Browser → 需移动端适配

- 官方事实（STATIC）：`browser-core/src/operation-timeout.ts:10-16` `BROWSER_TIMEOUTS`（`cdpCommand 30s`、`cdpScan 30s`、`tabOperation 60s`、`longTabOperation 125s`、`ipcHandler 275s`）、`:17-21` 中断码 `ABORTED/BROWSER_OPERATION_TIMEOUT/BROWSER_TRANSPORT_CLOSED`、`:35` `OperationTimeoutError`、`:47` `OperationAbortedError`；`browser-core.ts`（1780 行）、`browser-actions.ts`（2127 行）、`browser-state.ts`（682 行）、`browser-semantic-tree.ts/snapshot.ts`；`local-runtime-v2/src/service/browser-use/policy.ts:7` `isBrowserUseToolingAvailable`、`:49` `createBrowserUseExtension`、`:99` `createBrowserUseTurnToolSafetyGuard`；`agent-tools/src/desktop/builtin-browser-defs.ts:1128` `LOCAL_BROWSER_ACTION_NAMES`、`:1170` 仅声明动作集合、`:1249` `browser` 工具定义、`:1294` `browser_navigate`、`:1305` `browser_click`。
- 移动端事实：`bunny-browser.mjs:29` `browserArgs`、`:59` `browserFailure`、`:68` `browserQuestion`、`:124` `browserResult`（`:126` 关闭/策略禁止→`browser_disabled`）、`:192` `browserOwner`、`:201` `browserPolicy`（锁存后本轮拒绝）；S4-11/12 动态通过；静态：`BunnyBrowser.kt`（页面 attach/新建）、`BrowserLease.kt`（租约 claim）、`bunny-browser.js`（页面侧危险词阻断）。
- 差距/可借鉴：官方超时/中断错误码标准化（超时/用户中止/传输关闭）可移植到移动端浏览器与 Ubuntu 通道（移动端目前有 `browser_unavailable/browser_disabled/invalid_browser_action`，缺稳定超时码）；官方语义树/快照协议绑定桌面 CDP，**不适合** Android WebView。**建议**：在 `bunny-browser.mjs` 引入统一 `BROWSER_OPERATION_TIMEOUT/ABORTED/TRANSPORT_CLOSED` 错误码（不改现有审批）。

### 11-09 Worker → 移动端已有更好实现

- 官方事实（STATIC）：`agent-modules/background-task/src/manager.ts`（212 行）、`in-memory-output-store.ts`（129 行）、`in-memory-store.ts`（172 行）、`local.ts`（286 行，仅官方）、`status.ts`（41 行）；`agent-tools/src/desktop/subagent-roles.ts`；`shared/src/agent-coordination.ts`；`harness/src/agent-host/assembly/local-turn-plugin-hooks.ts` 的后台钩子路径。
- 移动端事实：`bunny-subagents.mjs:8` `createSubagents`、`:24` `stop`、`:112` `forTurn`（预算 = `min(limit,currentLimit()) - queued/running`）、`:116` `delegate`（`prompts.length<=limit` 否则 `invalid_prompts`）、`:135` 返回 `{list,stop,forTurn}`；`bunny-background-turns.mjs:12` `backgroundTurns`、`:26` `launch`、`:61` `accept`、`:94` `output`、`:138` `query`、`:154` `stop`、`:161` `refresh`；`bunny-task-scheduler.mjs:401` `createBunnyTaskScheduler`；S4-21（重复投递 1000 次）、S4-22、S4-23、S4-29（递归截断）、S4-30（多次恢复 1000 次）通过；S2 任务事件 12 万行下最近 50 条分页 P50 18.5 ms。
- 判断：官方 background-task 仍是内存存储（output/store），在 Android 强杀/低内存下不可靠；移动端以 SQLite 任务/事件表持久化，有预算、递归截断、interrupted 恢复与真实 SIGKILL 验证（**移动端已有更好实现**）。可借鉴官方 output-store 的分页读取与状态枚举，映射到移动端事件投影（列为低优先 dev task）。

### 11-10 Cache → 可直接复用

- 官方事实（STATIC）：`config/src/tool-result-compaction-config.ts` 定义 `TOOL_RESULT_COMPACTION_DEFAULTS`（`maxInlineKiB: 64`、`mcpDetailsMaxInlineKiB: 32`）及安全的 KiB 解析；`shared/memory-context-budget.ts:4` `createMemoryContextBudget`（按字符预算共享、头/尾保留、截断提示）；`context-manager/src/replay-token-counting.ts`（121 行）；`context-manager/src/output-limit.ts`（141 行）。
- 移动端事实：`bunny-context-budget.mjs:112` `omitOldestLargeToolOutput`、`:376` `createUsageAnchorStore`（锚点上限 256）、`:158` `resolveWindowTokens`；`bunny-notes.mjs:162-180` `prepareMemory/context`（懒加载 o200k，仅在块 >5000 字节时）；`bunny-harness-v2.mjs:122` `cacheTokens`（读取 usage 中 cached tokens）；S5-08 验证记忆注入预算与转义。
- 判断：官方这些是纯函数/常量、无平台依赖，**可直接复用**：建议把 `TOOL_RESULT_COMPACTION_DEFAULTS`（64KiB/32KiB）与 `createMemoryContextBudget` 的截断提示策略移植到移动端工具结果与记忆注入预算（与 11-03、11-02 的适配项合并实施）。

### 11-11 Recovery → 移动端已有更好实现

- 官方事实（STATIC）：`harness/src/compaction/algorithm/checkpoint-protocol.ts`、`checkpoint-format.ts`、`checkpoint-image-file-writer.ts` 及 `harness/src/agent-host/compaction/{checkpoint-request-shape,segment-checkpoint-plan,compaction-history}.ts`；`local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts:15` `repair`；`infra/db/bunny-store-restore.ts:39` `restoreBunnyStore`；`harness/src/agent-host/accepted-lease.ts`。
- 移动端事实：`bunny-permissions.mjs:190` `recoverInterrupted`（claimed→completed/needs_review，不自动执行）；`bunny-schedules.mjs:435-478`（`dispatching`→`unknown`、`runtime_interrupted`、通知 id 稳定可去重、unknown 禁删）；`bunny-context-store.mjs:269` `commitCompaction`（事务化多版本）；`bunny-dispatch-receipts.mjs`；S4 动态：S4-07 审批允许后退出 100、S4-08 排队过期 100、S4-09 重复提交 1000、S4-18 压缩中 SIGKILL 12（versions `[1,1,1,1,2,2,2,1,1,1,1,2]`）、S4-20 定时执行 SIGKILL 8、S4-21 重复投递 1000、S4-30 多次恢复 1000；S1 资源回收 10/10。
- 判断：移动端对 Android 强杀的恢复语义（不自动执行、`needs_review`、unknown 不补跑、通知去重、事务压缩版本）经真实 SIGKILL 验证，优于官方仅静态可读的检查点路径（**移动端已有更好实现**）。官方 `checkpoint-protocol` 的“摘要格式+检查点协议”可作为未来跨端互读参考（低优先）。

### 11-12 Diagnostics → 需移动端适配

- 官方事实（STATIC）：`shared/src/local-runtime-diagnostics/types.ts:3` `ObservabilityPrivacyClass = 'safe'|'masked'|'sensitive'`、`:5` `ObservabilityUploadDefault = 'include'|'exclude'|'consent-required'`；`redaction.ts:5` `isSensitiveObservabilityKey`、`:27` `sanitizeObservabilityText`（URL 凭据/Bearer/键值密钥掩码）、`:69` 默认脱敏策略；`jsonl-file-sink.ts/event-sink.ts`；`local-runtime-v2/src/service/bunny/telemetry/telemetry.ts:113` `BunnyTelemetry`、`task-telemetry.ts:116` `BunnyTaskTelemetry`、`:137` `createBunnyTaskTelemetry`、`sanitize.ts:13` `failureCode`、`:32` `failureMetricCode`、`:47` `failureDetail`；`state-trace.ts`（486 行）、`trace-store.ts`（288 行）。
- 移动端事实：`bunny-runtime-diagnostics.mjs:4` 允许码集合、`:57` `runtimeDiagnostics`、`:72-74` `events` 96 / `failures` 24 上限、`:131` 快照隔离；`DiagnosticsPlugin.kt:52` `bunnyStorage` 后台导出、`BunnyStorage.kt:72,135` 12000 条/1200ms/24 层上限；`bunny_diagnostics.dart:273` 帧采样、`:489-494` 存储 2s 超时、`:608` 导出说明“无聊天正文、附件或密钥”；S4-25 诊断导出期间任务变化 100 次通过；S5-10 验证 meter 统计字段。
- 差距/可借鉴：官方有显式隐私分级与“上传默认值（include/exclude/consent-required）”以及 URL 凭据掩码策略；移动端仅有白名单故障码与无正文约束，缺少隐私分级字段与统一 URL/文本脱敏函数。**建议**：在移动端诊断事件结构中增加 `privacyClass`（合法值 safe/masked/sensitive，默认 safe）与统一 `sanitizeObservabilityText`（拒绝完整 URL 查询串与凭据），供 Stage 7 的 12 类故障字段使用（详见 `12-DIAGNOSTICS-GAP.md`）。

### 11-13 Plugin Lifecycle → 不适合 Android

- 官方事实（STATIC）：`harness/src/agent-host/assembly/local-turn-plugin-hooks.ts:291` `LocalPluginHooks`、`:328` “Fail-open: config hooks never prevent a turn from running”、`:586-589` 插件钩子指标（handler 次数/耗时/被杀进程计数）；`local-turn-plugin-capabilities.ts`（806 行）；`agent-tools/src/plugin-hooks/index.ts:1-2`（导出 transcript/vendor-tool-response）、`transcript.ts`（625 行）、`vendor-tool-response.ts`（250 行）；`local-runtime-v2/src/service/plugin-system/initialize.ts:29` `initializePluginService`、`:192` `activateMiniApp`（云客户端、OAuth、MCP 配置、局域网/云端插件运行时）。
- 移动端事实：`bunny-plugin-publication.mjs:4` `pluginPublication`、`:9-10` 受保护方法在 `available()===false` 抛 `PLUGIN_BUSY`（仅 `lifecycle('SessionEnd')` 放行）、`:22-23` `publish` 在 active>0 时抛带 `beforePublish:true` 的 `PLUGIN_BUSY` 且不调用同步；S4-27 插件禁用后待执行操作 300 次通过；另有 `bunny-plugins/remote.mjs`（远程插件桥）。
- 判断：官方 plugin-system 以云端/桌面为主（云客户端、OAuth、MCP 配置、云发布、miniapp 激活），依赖桌面宿主与联网插件运行时，**不适合** Android 受限环境直接复用；移动端发布门控（禁用/发布/恢复期间阻止新调用并保留 SessionEnd 清理）已满足生命周期安全。可借鉴点：官方 fail-open 钩子超时/指标计数与“被杀进程计数”思路，可移植为移动端插件调用的超时预算与失败计数（低优先 dev task）。

## 3. 可复用清单（按优先级）

1. **P1**：官方 `output-limit` 单结果 64KiB/MCP 32KiB 内联上限 + `memory-context-budget` 截断提示 → 适配到移动端工具结果入历史与记忆注入（11-03/10/02）。
2. **P1**：官方 `cron/active-hours.ts` 与 `busy-queue.ts`（latest-wins + 30 分钟 TTL）→ 适配到 `bunny-schedules.mjs`（11-04）。
3. **P2**：官方 `round-budget.ts`（每轮工具预算/未计数工具表/拒绝计数）与 `first-lookup-dispatch-check.ts` → 移动端每任务轮次预算（11-01）。
4. **P2**：官方 `browser-core/operation-timeout.ts` 超时/中断错误码 → 移动端浏览器与 Ubuntu 通道统一错误码（11-08）。
5. **P2**：官方诊断隐私分级/脱敏策略 → 移动端诊断导出字段与 URL 清洗（11-12，配合 12-DIAGNOSTICS-GAP）。
6. **P3**：官方 PTC 不可用工具拒绝桩与独立子调用预算（11-06）；program-executor 硬超时/堆上限用于移动端 Skydive 预算（11-07）；插件钩子 fail-open 超时与指标（11-13）。

## 4. 未验证与阻塞

- 官方 TypeScript 未构建/未执行（无 node_modules、无 ts 运行时），所有官方结论为 `STATIC_CONFIRMED`；官方测试数量与通过率 **UNKNOWN**。
- 运行时 pin `787f87af` 与 main `83d6ef82` 的差异未拉取，**UNKNOWN**；V5-C O1–O10 只作既有索引参考。
- Android/Flutter 侧没有执行环境；移动端动态结论来自 V6 Stage 1/2/4/5 的 Node 侧真实模块执行（`EXECUTED_MOBILE`），不覆盖 WebView/Kotlin 真机。
- 官方 fork `97818b2` 中不存在 Bunny 服务目录，Bunny 专属行为无法与 fork 对比（以官方 main 为准）。
