# 官方实现差异审计（V2.5，16 项）

> 审计方式：只读源码静态核对。官方快照 `MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2`（v0.8.5，codeload tarball 34,744,918 字节），移动端基线 `Wzdhehe/minimax-bot-android@feat/t-plugins` 基线 `7017a4b6ed7abbd4a568900c9792be33e70b8220`。
> 移动端上游 runtime pin：`mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`（tree `5d79407ffcd54715567b49e0fac46c8ccc6e2ec8`），见 `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35`、`docs/UPSTREAM-RUNTIME.md:25,51`。
> 证据等级：全部为 **STATIC**。官方桌面运行时与 Android 真机均未执行，涉及运行时行为的字段在各项 `UNKNOWN` 标明；机器可读版本见 `official-gap.json`。

## 结论速览

| 编号 | 主题 | 官方位置（文件:行/符号） | 移动端位置（文件:行/符号） | 判定 |
|---|---|---|---|---|
| GAP-01 | 模型流重试、流超时与取消错误边界 | `llm-retry.ts:147-158, 528` DEFAULT_LLM_RETRY_POLICY / withLLMRetry；`llm-stream-timeout.ts:102, 306` withLLMStreamTimeouts / LLMStreamTimeoutError；`llm-call-lifecycle.ts:221` abortLLMCallWithFailure | `bunny-stream-v3.mjs:20-39, 41-99` replayFilter / streamSafely；`bunny-actions.mjs:1451` coordinate 调用 streamSafely | DIFF |
| GAP-02 | 后台任务队列并发、槽位与恢复 | `assignment-queue.ts:24, 41-102` AssignmentQueue；`assignment.service.ts:94` AssignmentService | `bunny-task-scheduler.mjs:389, 718, 1508, 1579, 1661` createBunnyTaskScheduler / startNextTaskLocked / resolvePermission / cancelTask / recover；`v2-02-lifecycle-concurrency.test.mjs:1-60` 并发 1/2/4/8 生命周期矩阵 | PARTIAL |
| GAP-03 | 任务完成报告的幂等、重试与主对话注入 | `report.service.ts:116, 225, 526, 745` AssignmentReportService；`drizzle.ts:268` recordReport | `bunny-task-reports.mjs:83, 254, 413, 464, 511` taskReportKey / createBunnyTaskReports / deliver / markModelDelivered / createReportWake | PARTIAL |
| GAP-04 | 任务事件表、序号与游标分页 | `drizzle.ts:315, 372` appendEvent / listEvents；`bunny-store-migrations.ts:117, 135` local_runtime_assignment_task_events 表与 dedupe_key 唯一索引 | `bunny-task-events.mjs:201, 236, 298, 596` createBunnyTaskEventStore / append / list / createBunnyTaskQuery | PARTIAL |
| GAP-05 | 定时任务配置模型（会话模式、投递、活动时段） | `types.ts:12, 26, 64, 83` ActiveHoursSchema / SessionConfigSchema / DeliveryConfigSchema / CronFrontmatterSchema；`schedule.ts:4` toSchedulerSchedule | `bunny-schedules.mjs:18, 73, 471-497` nextDaily / createSchedules / tick | PARTIAL |
| GAP-06 | 定时任务执行幂等、运行记录与 CAS | `executor.ts:128` CronExecutor；`run.repository.ts:17` SqliteCronRunRepository；`runtime-delivery.ts:26` deliverRuntimeCron | `bunny-schedules.mjs:69, 125, 168, 471` backgroundRequestId / listCronRuns / save / tick | PARTIAL |
| GAP-07 | 上下文窗口预算与输出预留 | `provider-budget.ts:7, 19, 78, 136` resolveDynamicMaxTokens / resolveCompactionTokenBudget / resolveConfiguredCompactionTrigger / resolveSegmentCompactionBudget；`manager.ts:40, 367-420` ContextManager 与工具组切分 | `bunny-context-budget.mjs:107, 183, 217, 371` omitOldestLargeToolOutput / resolveOutputLimit / computeContextBudget / createUsageAnchorStore；`bunny-context-budget.mjs:12-24, 39` 默认窗口/输出/安全比例与四协议输出字段 | PARTIAL |
| GAP-08 | 上下文压缩协议、切点与并发提交 | `segment-compaction.ts:134, 291` buildSegmentControlText / handoffSummarySection；`bunny-compaction-features.ts:61, 182` createBunnyCompactionFeatures / workingStateLedger；`manager.ts:40, 367-420` ContextManager | `bunny-context-compaction.mjs:12, 254, 397, 530, 698` SEGMENT_SUMMARY_HEADINGS / parseCompactionOutput / planSegmentCompaction / createContextCompactor / prepareTurn；`bunny-context-store.mjs:(见 V2-03 引用的版本/CAS 提交)` 摘要版本与 CAS 提交 | PARTIAL |
| GAP-09 | PTC / run_code 工具编排与策略 | `local-mavis-ptc.ts:46, 66` createPtcMavisTools / PTC_MAVIS_RUN_CODE_NOTE；`ptc-script-catalog.ts:41` readPtcScriptCatalog；`local-turn-tool-ptc-policy.ts:118, 237` evaluatePtcChildToolPolicy / splitPtcOnDemandTools | `bunny-ptc.mjs:48, 55, 77` catalog / configurePtc / prepareSources；`bunny-actions.mjs:62-63, 211, 2071, 2402` run_code 工具定义 / PTC 编排 / configurePtc(visible)；`bunny-js-runtime.mjs:12-26` JS_RUNTIME_LIMITS | PARTIAL |
| GAP-10 | 内置浏览器工具面、动作集合与页面隔离 | `builtin-browser-defs.ts:1128, 1249, 1264` LOCAL_BROWSER_ACTION_NAMES / LocalBrowserToolDef / JS 弹窗契约；`local-browser.ts:305` buildLocalBrowserRuntimeTools；`local-browser-input.ts:82` prepareBrowserToolArguments | `bunny-browser.mjs:6, 68, 123` browserTool / browserQuestion / browserResult；`bunny-browser.js:36, 151, 259, 278` 字段保护扫描 / describe / scroll / 可交互元素查询 | PARTIAL |
| GAP-11 | 权限审批卡存储、摘要绑定与一次性消费 | `approval.service.ts:52` LocalPermissionApprovalService；`permissions.ts:231` requestLocalPermissionApproval；`decisions.ts:71` createAssignmentPermissionDecisions | `bunny-permissions.mjs:16, 52, 145` validatePermissionCard / createPermissionStore / claim；`bunny-actions.mjs:408, 438, 440` permissionRequired / PERMISSION_TTL_MS / permissionDigest | DIFF |
| GAP-12 | 长期记忆 remember 工具与存储模型 | `remember.tool.ts:7` createBunnyRememberTool；`memory.service.ts:49` BunnyMemoryService；`format.ts:23, 63, 351` MAX_MEMORY_TOKENS=5000 / fitMemory / memoryInjection | `bunny-notes.mjs:9, 37, 55, 141` noteTools | DIFF |
| GAP-13 | 工作状态账本 working_state 与增量注入 | `working-state.tool.ts:137` createWorkingStateTool；`working-state.service.ts:89, 137, 165, 216, 243` WorkingStateService；`contracts.ts:6, 24, 31` WORKING_STATE_TOOL_NAME / 7 天关闭条目注入 / 2500 token 账本上限 | `bunny-notes.mjs:4, 9, 37, 55` kinds / noteTools；`bunny-actions.mjs:203-204` remember/work_ledger 可见性依赖 notes | DIFF |
| GAP-14 | 会话检索 conversation_search / conversation_read | `conversation-search.service.ts:63, 86` BunnyConversationSearch / search；`tools.ts:51` createConversationSearchTools；`precheck.ts:129` precheckConversation | `bunny-history.mjs:12, 65, 169, 210, 226` historyTools / createBunnyHistory / search / read / invoke；`bunny-actions.mjs:1406` 主对话历史工具提示 | PARTIAL |
| GAP-15 | 事项空间 Space / 工作线 Workline 与目录镜像 | `workline.service.ts:31, 75, 88` BunnyWorklineService；`space-tidy.service.ts:85` BunnySpaceTidyService | `bunny-store-session.mjs:247, 260` createSpace / listSpaces；`bunny-coordinator.mjs:6-39` space_list/get/create/update/context_read/context_write 与 model_list/set；`bunny-workbench.mjs:34` change；`bunny-chief-projects.mjs:3` dispatchProject | PARTIAL |
| GAP-16 | 只读辅助子代理 task 与角色权限 | `builtin-defs.ts:398` LocalTaskToolDef；`agent-profile.ts:171, 183` BUNNY_HELPER_AGENTS；`bunny-prompt.ts:15` renderBunnyHelperAgentSections | `bunny-evidence.mjs:118, 155` helperTool；`bunny-subagents.mjs:8, 29` createSubagents / run；`bunny-actions.mjs:1948, 2395` task/子代理调用与 subagents 工具定义 | PARTIAL |

判定统计：DIFF 4，PARTIAL 12；无 MISSING（移动端均已有某种实现），无 ALIGNED（细节或运行时行为仍有差异，或无法在静态审计中确认完全一致）。

## GAP-01 模型流重试、流超时与取消错误边界

- **官方引用**（787f87af84）：`packages/agent-core/src/pi-turn-runner/llm-retry.ts:147-158, 528` `DEFAULT_LLM_RETRY_POLICY / withLLMRetry`；`packages/agent-core/src/pi-turn-runner/llm-stream-timeout.ts:102, 306` `withLLMStreamTimeouts / LLMStreamTimeoutError`；`packages/agent-core/src/pi-turn-runner/llm-call-lifecycle.ts:221` `abortLLMCallWithFailure`
- **移动端引用**（7017a4b6ed）：`dsh-go/tooling/android-node-probe/bunny-stream-v3.mjs:20-39, 41-99` `replayFilter / streamSafely`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1451` `coordinate 调用 streamSafely`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方有完整重试策略对象、请求前/结算生命周期、流超时与系统恢复停顿守卫、回复循环守卫、网络恢复等待和错误分类；移动端 streamSafely 只在首个事件到达之前对 transients 最多重试 2 次，首个事件之后绝不重放，有 120 秒空闲超时和 sequence_number / event_id 的 sha256 去重，但重试预算、恢复与错误分类都小得多。取消时 onAbort 用 signal.reason 抢跑了 BrokerError('broker_cancelled')，导致外层拿到 DOMException AbortError（DEF-V2-01）。
- **用户影响**：移动端弱网/长思考更容易提前失败，系统休眠恢复后的卡死没有专门处理；取消虽能在约 30ms 返回且不污染下一轮，但调用方按 error.code === 'broker_cancelled' 分类会失效；首事件前断流会多发请求（V1 请求数断言 1→3）。
- **已有测试与 V2 覆盖**：移动端 V2-01 26 项行为断言通过，V1 r1 有 3 项失败（2 项请求数属新重试边界，1 项即 DEF-V2-01）；官方仓存在 packages/agent-core/test/unit/pi-turn-runner/llm-retry.test.ts 与 llm-stream-timeout.test.ts（本次未运行）。 V2：v2/scenarios/v2-01-model-faults.test.mjs；v2/fixtures/def-v2-01-cancel-probe.mjs。
- **判定/证据**：DIFF / STATIC；**UNKNOWN**：官方重试策略在桌面运行时的实际等待/取消时序未执行验证（UNKNOWN）；移动端 WebView/FD 传输下取消错误码未做设备验证（UNKNOWN）

## GAP-02 后台任务队列并发、槽位与恢复

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:24, 41-102` `AssignmentQueue（isFull/position/closed/ended/turnStarted/submit/startPending）`；`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:94` `AssignmentService`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:389, 718, 1508, 1579, 1661` `createBunnyTaskScheduler / startNextTaskLocked / resolvePermission / cancelTask / recover`；`dsh-go/tooling/bunny-reliability/v2/scenarios/v2-02-lifecycle-concurrency.test.mjs:1-60` `并发 1/2/4/8 生命周期矩阵`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：两者都是持久化单槽/排队调度并支持追加、取消、审批与恢复；官方 AssignmentQueue 通过 AssignmentService 读取数据库容量并对外暴露 isFull/position，移动端以 bunny_task_runtime/bunny_task_inputs/bunny_task_requests 三表加内存槽位实现，支持并发 1/2/4/8 与恢复收敛。
- **用户影响**：移动端行为在现有 1000 任务矩阵与 208 次 SIGKILL 注入下一致；官方队列的跨进程协调与完整 Assignment 服务能力未移植，复杂并发/多队列场景存在功能差距。
- **已有测试与 V2 覆盖**：移动端现有 bunny-task-scheduler.test.mjs；V2 新增 1000 任务并发矩阵（结果 0 stuck / 0 丢失报告 / 0 重复）与 208 次崩溃恢复。官方仓静态搜索未见同名报表单测（未运行官方测试）。 V2：v2/scenarios/v2-02-lifecycle-concurrency.test.mjs；v2/scenarios/v2-04-crash-recovery.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 AssignmentQueue 与 AssignmentService 的跨进程运行时行为未执行验证（UNKNOWN）

## GAP-03 任务完成报告的幂等、重试与主对话注入

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:116, 225, 526, 745` `AssignmentReportService（ready/recordRound/recordGate）`；`packages/local-runtime-v2/src/service/session-system/assignment-tasks/repo/drizzle.ts:268` `recordReport`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:83, 254, 413, 464, 511` `taskReportKey / createBunnyTaskReports / deliver / markModelDelivered / createReportWake`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：两者都有确定性 report key、去重、pending 重试与主对话一次性注入；官方还包含独立复核（reviewingTasks/verdictRecorded/verdict 门控）、后台兜底计时、交付物附件收集与恢复重投；移动端有独立的完成唤醒（createReportWake）和已注入标记，复核门控放在 workbench 层，没有官方那套跨重启的完整复核/证据投递状态机。
- **用户影响**：移动端终态任务报告在 1000 任务与 208 次崩溃注入下未丢失/未重复；但失败复核、重投退避、交付物清单与官方语义不完全一致，复杂复核链路的用户体验不同。
- **已有测试与 V2 覆盖**：移动端现有 bunny-task-reports.test.mjs；V2-02/V2-04 覆盖终态报告；官方仓未见同名单测文件（未运行官方测试）。 V2：v2/scenarios/v2-02-lifecycle-concurrency.test.mjs；v2/scenarios/v2-04-crash-recovery.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 report 服务的恢复重投与复核门控运行时行为未执行验证（UNKNOWN）

## GAP-04 任务事件表、序号与游标分页

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/session-system/assignment-tasks/repo/drizzle.ts:315, 372` `appendEvent / listEvents`；`packages/local-runtime-v2/src/infra/db/bunny-store-migrations.ts:117, 135` `local_runtime_assignment_task_events 表与 dedupe_key 唯一索引`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:201, 236, 298, 596` `createBunnyTaskEventStore / append / list / createBunnyTaskQuery`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方在官方双库里用 task_id+seq 索引与 dedupe_key 唯一索引存事件，提供按任务/游标查询及 reviewTurnId 索引；移动端在自己的主库投影表 bunny_task_events 中记录稳定 seq 与去重键，并提供递归脱敏、截断、Ask 安全投影、任务列表/详情与待处理请求查询。
- **用户影响**：移动端任务详情分页、去重与敏感信息过滤已有测试覆盖；官方事件类型/复核索引与跨库迁移路径未完整移植，极端历史与审核事件的字段兼容性需单独核对。
- **已有测试与 V2 覆盖**：移动端现有 bunny-task-events.test.mjs；V2-02/V2-04 使用真实事件存储；官方仓静态搜索未见同名单测（未运行官方测试）。 V2：v2/scenarios/v2-02-lifecycle-concurrency.test.mjs；v2/scenarios/v2-04-crash-recovery.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方事件仓库的跨版本 schema 迁移与真实数据兼容性未执行验证（UNKNOWN）

## GAP-05 定时任务配置模型（会话模式、投递、活动时段）

- **官方引用**（787f87af84）：`packages/agent-modules/cron/src/types.ts:12, 26, 64, 83` `ActiveHoursSchema / SessionConfigSchema / DeliveryConfigSchema / CronFrontmatterSchema`；`packages/local-runtime-v2/src/service/cron/orchestration/schedule.ts:4` `toSchedulerSchedule`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs:18, 73, 471-497` `nextDaily / createSchedules / tick（60s 迟到标 missed）`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方 cron 配置支持 root/sessionId/new（含 keepSessions）、渠道投递、activeHours、提示词与报告回收；移动端仅支持 task/reminder、once/cron（hour/minutes）与时区换日，支持 pause/resume/edit（版本冲突）/delete/runNow、审批与 missed 通知，但没有 activeHours、IM 渠道投递、keepSessions 与官方 cron Markdown 定义存储。
- **用户影响**：移动端可在本机可靠完成每日提醒/任务与离线宽限，但无法按活跃时段跳过、无法投递到外部渠道，也缺少官方脚本/多会话保留语义；迟到 ≥60 秒的任务只记 missed 不补跑。
- **已有测试与 V2 覆盖**：移动端现有 bunny-schedules.test.mjs；V2-06 新增 4 项（单次派发/暂停恢复/离线宽限/时钟跳变与 DST）。官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-06-background-schedule.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 activeHours 与渠道投递的运行时边界条件未执行验证（UNKNOWN）

## GAP-06 定时任务执行幂等、运行记录与 CAS

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/cron/orchestration/executor.ts:128` `CronExecutor（inFlight/pump/CAS）`；`packages/local-runtime-v2/src/service/cron/adapters/run.repository.ts:17` `SqliteCronRunRepository`；`packages/local-runtime-v2/src/service/cron/runtime-delivery.ts:26` `deliverRuntimeCron（idempotencyKey=request.runId）`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs:69, 125, 168, 471` `backgroundRequestId / listCronRuns / save / tick`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方用单执行器队列 + CronRunRepository 的 CAS 将所有终态收敛到唯一事实，steer 以 runId 作幂等键；移动端每次 tick 在 SQLite SAVEPOINT 中比较并写入任务版本，bunny_cron_runs 记录 pending/delivered/failed/missed，稳定 runId 为 backgroundRequestId('scheduled', job.id:slot)。
- **用户影响**：移动端在双 tick 竞态、重复唤醒、离线宽限与 DST 边界下未重复派发；但缺少官方跨进程执行器与 steer 幂等键语义，跨进程/多入口同时触发时只有 SQLite CAS 一层保护。
- **已有测试与 V2 覆盖**：移动端现有 bunny-schedules.test.mjs；V2-06 覆盖并发 tick 与状态记录；官方同名执行器单测未见（未运行官方测试）。 V2：v2/scenarios/v2-06-background-schedule.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 CronExecutor 的跨进程空闲/Cron CAS 失败重试路径未执行验证（UNKNOWN）

## GAP-07 上下文窗口预算与输出预留

- **官方引用**（787f87af84）：`packages/agent-modules/context-manager/src/provider-budget.ts:7, 19, 78, 136` `resolveDynamicMaxTokens / resolveCompactionTokenBudget / resolveConfiguredCompactionTrigger / resolveSegmentCompactionBudget`；`packages/agent-modules/context-manager/src/manager.ts:40, 367-420` `ContextManager 与工具组切分`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:107, 183, 217, 371` `omitOldestLargeToolOutput / resolveOutputLimit / computeContextBudget / createUsageAnchorStore`；`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:12-24, 39` `默认窗口/输出/安全比例与四协议输出字段`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：两者均按模型窗口计算输入预算并给输出/安全余量；官方提供动态最大输出、压实触发点、分段压实预算分享、视觉 token 定价与 replay token 计数；移动端提供四协议输出字段、effort 档位预留、1 MiB UTF-8 请求字节上限（由执行器强制）、usage anchor、可重取大工具输出优先省略和 0.75 触发/0.6 保留比例。
- **用户影响**：移动端预算计算在 V2 探针与新测试中能正确拦截过小窗口并随模型/effort 变化；缺少官方视觉/媒体细粒度定价与分段预算分享，极端多模态请求的估算可能偏离。
- **已有测试与 V2 覆盖**：移动端现有 bunny-context-budget.test.mjs；V2-01 覆盖小窗口拦截与 effort 透传；V2-03 覆盖压缩与窗口缩小。官方仓存在 provider-budget.test.ts（未运行）。 V2：v2/scenarios/v2-01-model-faults.test.mjs；v2/scenarios/v2-03-long-session.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 provider-budget 在真实模型响应下的 token 偏差未验证（UNKNOWN）

## GAP-08 上下文压缩协议、切点与并发提交

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/coordinator-text/segment-compaction.ts:134, 291` `buildSegmentControlText / handoffSummarySection`；`packages/local-runtime-v2/src/application/session/bunny-compaction-features.ts:61, 182` `createBunnyCompactionFeatures / workingStateLedger`；`packages/agent-modules/context-manager/src/manager.ts:40, 367-420` `ContextManager（工具组切点/压实摘要）`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs:12, 254, 397, 530, 698` `SEGMENT_SUMMARY_HEADINGS / parseCompactionOutput / planSegmentCompaction / createContextCompactor / prepareTurn`；`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:(见 V2-03 引用的版本/CAS 提交)` `摘要版本与 CAS 提交`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方在手写分段交接文本、工作状态账本、空间目标、交付角色和 ContextManager 的工具组安全切点上做完整上下文重建；移动端保留原文不改写，仅以五段标题协议生成/校验摘要，按最近完整轮次分段，通过主库版本/CAS 提交摘要作为背景资料注入，取消不提交、硬上限 8 次循环压实。
- **用户影响**：移动端压缩失败/取消/重启下不会留下半个摘要且原文完整；但缺少官方的空间/账本/交付事实映射与 handoff 重建，长会话压缩后的行为连续性弱于官方。
- **已有测试与 V2 覆盖**：移动端现有 bunny-context-compaction.test.mjs 与 bunny-context-concurrency.test.mjs；V2-03 覆盖取消不提交、CAS 冲突与窗口缩小；官方同名压实单测未见（未运行官方测试）。 V2：v2/scenarios/v2-03-long-session.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方分段 handoff 的实际压缩质量/成本未运行对比（UNKNOWN）

## GAP-09 PTC / run_code 工具编排与策略

- **官方引用**（787f87af84）：`packages/agent-tools/src/desktop/local-mavis-ptc.ts:46, 66` `createPtcMavisTools / PTC_MAVIS_RUN_CODE_NOTE`；`packages/agent-tools/src/desktop/ptc-script-catalog.ts:41` `readPtcScriptCatalog`；`packages/harness/src/agent-host/runner/policy/local-turn-tool-ptc-policy.ts:118, 237` `evaluatePtcChildToolPolicy / splitPtcOnDemandTools`
- **移动端引用**（7017a4b6ed）：`dsh-go/tooling/android-node-probe/bunny-ptc.mjs:48, 55, 77` `catalog / configurePtc / prepareSources`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:62-63, 211, 2071, 2402` `run_code 工具定义 / PTC 编排 / configurePtc(visible)`；`dsh-go/runtime/minimax-bot-host/bunny-js-runtime.mjs:12-26` `JS_RUNTIME_LIMITS（步数/时间/内存/输出限制）`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方有独立 PTC 脚本目录、按需工具拆分、直接/子工具策略与 MCP mavis 子工具；移动端把 run_code schema 原地重写为 code，PTC 仅能读取 catalog 白名单内的只读工具，主助手串行 callTool（32 次上限、参数 64KiB 预算、写操作需审批），并使用手写 JS 解析器/解释器（无 eval/Function/require/process/timers/fs/network）执行受限脚本。
- **用户影响**：移动端 PTC 有严格隔离与可解释限制错误，但缺少官方脚本保存/目录与按需工具拆分，工具编排仅串行，复杂 PTC 工作流的性能与能力弱于官方。
- **已有测试与 V2 覆盖**：移动端现有 bunny-ptc/bunny-js-runtime.test.mjs 等；V2-05 覆盖 PTC schema 重写、目录约束、子角色无 skill、开关独立持久。官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-05-permission-tool-consistency.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 PTC 脚本目录在桌面端的权限交互未执行验证（UNKNOWN）

## GAP-10 内置浏览器工具面、动作集合与页面隔离

- **官方引用**（787f87af84）：`packages/agent-tools/src/desktop/builtin-browser-defs.ts:1128, 1249, 1264` `LOCAL_BROWSER_ACTION_NAMES / LocalBrowserToolDef / JS 弹窗契约`；`packages/agent-tools/src/desktop/local-browser.ts:305` `buildLocalBrowserRuntimeTools`；`packages/agent-tools/src/desktop/local-browser-input.ts:82` `prepareBrowserToolArguments`
- **移动端引用**（7017a4b6ed）：`dsh-go/tooling/android-node-probe/bunny-browser.mjs:6, 68, 123` `browserTool / browserQuestion / browserResult`；`dsh-go/app/android/app/src/bunny/assets/bunny-browser.js:36, 151, 259, 278` `字段保护扫描 / describe / scroll / 可交互元素查询`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方桌面浏览器支持标签页、页面脚本 run_script、DOM/控制台/网络查询、JS 弹窗 handle_js_dialog、上传下载等完整 Playwright/CDP 能力；移动端是任务角色的单标签公共 HTTPS 子集（navigate/inspect/scroll/click/fill/wait/back/forward/reload/select/select_option/query/flow/locate），页面脚本被 CSP 禁止，资产不进入 iframe/Shadow DOM、不提供 download 链接、原生 alert 无业务级 dialog 状态机，点击/填表/导航逐次审批。
- **用户影响**：移动端子集在公开静态页面上能完成多步任务且默认拒绝私有/凭据页面；但动态脚本页面、iframe/Shadow DOM 内容、弹窗确认与下载等常见站点交互不可用或直接不可见，不能替代官方桌面浏览器。
- **已有测试与 V2 覆盖**：移动端现有 test-bunny-browser.mjs 与 test-bunny-browser-dom.py；V2-07 在本地 Chromium 对生产资产执行 14 个自建夹具（动态 DOM、异步加载、表单、下拉、iframe、Shadow DOM、无限滚动、跳转、下载、中文输入、弹窗、失效重定位、多步骤、保护页/交还）。Android WebView 真机验收未执行（UNKNOWN/BLOCKED）。 V2：v2/scenarios/v2-07-browser-fixtures.test.mjs；v2/scenarios/browser/v2-browser-fixtures.py。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：Android WebView 真机上的 CSP、弹窗与触摸输入行为未验证（UNKNOWN/BLOCKED，仅宿主 Chromium 证据）

## GAP-11 权限审批卡存储、摘要绑定与一次性消费

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/permission/approval.service.ts:52` `LocalPermissionApprovalService`；`packages/local-runtime-v2/src/service/permission/approval/permissions.ts:231` `requestLocalPermissionApproval`；`packages/local-runtime-v2/src/service/assignment/permission/decisions.ts:71` `createAssignmentPermissionDecisions`
- **移动端引用**（7017a4b6ed）：`dsh-go/tooling/android-node-probe/bunny-permissions.mjs:16, 52, 145` `validatePermissionCard / createPermissionStore / claim`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:408, 438, 440` `permissionRequired / PERMISSION_TTL_MS / permissionDigest`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方以内存 pending 请求映射与决策归因为核心（会话/归属/快速放行规则），配合 Assignment 权限决策；移动端把权限卡持久化进 SQLite，校验 schemaVersion、requestId 格式、action 白名单、params 摘要、文件 targetVersion、来源（messageId/source）、60 秒 TTL，并在 claim 时一次性消费且拒绝重放/过期/拒绝/不确定状态。
- **用户影响**：移动端在取消、崩溃、拒绝、参数篡改与跨任务重放上可 fail-closed 并保留审计记录；但没有官方完整规则引擎/快速放行归因，桌面级的复杂权限规则未移植。
- **已有测试与 V2 覆盖**：移动端现有 bunny-permissions 相关单测；V2-05 覆盖卡片校验、摘要/来源/消息不匹配、重放、过期、拒绝与恢复。官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-05-permission-tool-consistency.test.mjs；v2/scenarios/v2-04-crash-recovery.test.mjs。
- **判定/证据**：DIFF / STATIC；**UNKNOWN**：官方权限规则引擎对复杂工具的快速放行/归因边界未执行对比（UNKNOWN）

## GAP-12 长期记忆 remember 工具与存储模型

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/bunny/memory/remember.tool.ts:7` `createBunnyRememberTool（add/update/forget，entry_id m-N，basis 用户原话/用户确认，quote）`；`packages/local-runtime-v2/src/service/bunny/memory/memory.service.ts:49` `BunnyMemoryService`；`packages/local-runtime-v2/src/service/bunny/memory/format.ts:23, 63, 351` `MAX_MEMORY_TOKENS=5000 / fitMemory / memoryInjection`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs:9, 37, 55, 141` `noteTools（remember/work_ledger）/ createBunnyNotes / change / commit`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方记忆是文件式 memory.md / forgotten.md / daily/YYYY/MM/DD.md，5000 token 上限、按最旧淘汰、后台空闲/每日 lint/捕获触发器，并由主助手按主会话身份调用；移动端把 remember 与 work_ledger 合并为 SQLite 单文档，op 只有 save/delete、key 稳定主题、text≤160 字，一次只允许一个变更且必须走审批卡/版本 CAS，没有文件归档、每日记录、后台捕获与 5000 token 记忆装配。
- **用户影响**：移动端记忆写入更保守、可审计、不会在用户不知情时扩散；但容量、条目结构、忘记归档、后台维护与官方语义差距大，跨会话长期记忆能力明显弱于官方。
- **已有测试与 V2 覆盖**：移动端现有 bunny-notes.test.mjs；V2-05 覆盖 remember/work_ledger 可见性随 notes 开关变化。官方同名 remember.tool 单测未见（未运行官方测试）。 V2：v2/scenarios/v2-05-permission-tool-consistency.test.mjs（工具可见性）。
- **判定/证据**：DIFF / STATIC；**UNKNOWN**：官方记忆后台触发器（空闲 30 分钟/每日 lint）的运行时行为未执行验证（UNKNOWN）

## GAP-13 工作状态账本 working_state 与增量注入

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/working-state/working-state.tool.ts:137` `createWorkingStateTool`；`packages/local-runtime-v2/src/service/working-state/working-state.service.ts:89, 137, 165, 216, 243` `WorkingStateService（add/supersede/close/confirm/expire）`；`packages/local-runtime-v2/src/service/working-state/contracts.ts:6, 24, 31` `WORKING_STATE_TOOL_NAME / 7 天关闭条目注入 / 2500 token 账本上限`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs:4, 9, 37, 55` `kinds / noteTools（work_ledger）/ createBunnyNotes / change`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:203-204` `remember/work_ledger 可见性依赖 notes`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方是独立 working_state 工具与 entries/events 表：类型 correction/constraint/open_question/context_gap，scope global 或 space:_%，操作 add/supersede/close/expire/confirm，带 operationId 去重、来源、author/updatedBy、reviewHiddenAtMs、7 天关闭注入与 2500 token 全量账本预算；移动端是 notes 文档内的 work_ledger 条目（constraint/correction/question），只有 save/delete、稳定 key、160 字上限和版本 CAS，需审批卡，无 scope/operationId/expire/confirm/关闭注入/增量基线。
- **用户影响**：移动端可以把约束与未决问题保留在主对话上下文中并避免乱改，但缺少官方按空间作用域、事件审计、过期确认与差量注入，长任务的状态连续性弱于官方。
- **已有测试与 V2 覆盖**：移动端现有 bunny-notes.test.mjs；V2 未新增专门账本用例，仅 V2-05 覆盖工具可见性；官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-05-permission-tool-consistency.test.mjs（工具可见性）。
- **判定/证据**：DIFF / STATIC；**UNKNOWN**：官方 working_state 的增量基线/关闭条目注入在长线程中的运行时表现未执行验证（UNKNOWN）

## GAP-14 会话检索 conversation_search / conversation_read

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/bunny/conversation-search/conversation-search.service.ts:63, 86` `BunnyConversationSearch / search`；`packages/local-runtime-v2/src/service/bunny/conversation-search/tools.ts:51` `createConversationSearchTools（绑定主会话与 turn）`；`packages/local-runtime-v2/src/service/bunny/conversation-search/precheck.ts:129` `precheckConversation（12 词/3 指针/400 token 预算）`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-history.mjs:12, 65, 169, 210, 226` `historyTools / createBunnyHistory / search / read / invoke`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1406` `主对话历史工具提示`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方限定 Bunny 当前主会话与当前 turn 身份，支持 query/since/until/space/task/role/cursor、空间链接、媒体描述与资产读取，并有 precheck 指针预算；移动端从移动主库可见消息/任务讨论/报告中检索，支持 AND/OR/引号短语、space/task/role/since/until/cursor/file 过滤，conversation_read 返回消息及最多前后 3 条邻接消息并支持 next_offset，另有复制清理与 sweep；没有官方 precheck 指针、媒体描述与 asset-read 映射。
- **用户影响**：移动端在 100k 规模历史下分页/检索/删除可用且不会越权看到隐藏任务；但缺少官方指针预算与媒体/资产能力，超长上下文回答的定位效率与证据完整性弱于官方。
- **已有测试与 V2 覆盖**：移动端现有 bunny-history.test.mjs；V2-03 在 100/1k/10k/50k/100k 规模验证分页/搜索/读取/选择性删除与四层区分。官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-03-long-session.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方检索在真实桌面数据库与媒体描述上的召回质量未运行对比（UNKNOWN）

## GAP-15 事项空间 Space / 工作线 Workline 与目录镜像

- **官方引用**（787f87af84）：`packages/local-runtime-v2/src/service/bunny/orchestration/workline.service.ts:31, 75, 88` `BunnyWorklineService（create/linkSession/context）`；`packages/local-runtime-v2/src/service/bunny/space-tidy.service.ts:85` `BunnySpaceTidyService`
- **移动端引用**（7017a4b6ed）：`dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs:247, 260` `createSpace / listSpaces`；`dsh-go/tooling/android-node-probe/bunny-coordinator.mjs:6-39` `space_list/get/create/update/context_read/context_write 与 model_list/set`；`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:34` `change（空间与开关管理）`；`dsh-go/tooling/android-node-probe/bunny-chief-projects.mjs:3` `dispatchProject`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方 Space 是完整事项工作线：DB 行 + 目录镜像（meta.json/context.md）、goal/summary 锁定章节与 revision、space-tidy 每日归档（每轮最多 3 个、结果必须更短）、library 导入与项目关联；移动端有 space CRUD、context 读/按标题写、revision 校验、内部空间、dispatchProject 路由与 workbench 管理，但无 space-tidy 后台归档、无文件镜像/回收站、无项目/工作树关联，也未在 Flutter 正式路径完成设备验收。
- **用户影响**：移动端可按事项路由任务、读取/更新上下文并保护 revision；但长期空间维护、上下文自动收敛与目录镜像等官方核心体验缺失，空间规模变大后需要手动维护。
- **已有测试与 V2 覆盖**：移动端现有 bunny-workbench.test.mjs、test-bunny-chief-mobile.mjs 等覆盖空间路由/管理；V2 未新增专门空间用例。官方同名单测未见（未运行官方测试）。 V2：（无新增；沿用现有移动端测试）。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：移动端 Flutter 空间界面与真机行为未验收（UNKNOWN）；官方 space-tidy 定时归档的运行时行为未执行验证（UNKNOWN）

## GAP-16 只读辅助子代理 task 与角色权限

- **官方引用**（787f87af84）：`packages/agent-tools/src/desktop/builtin-defs.ts:398` `LocalTaskToolDef（name: 'task'）`；`packages/local-runtime-v2/src/service/agent/application/agent-profile.ts:171, 183` `BUNNY_HELPER_AGENTS（explore/verifier）/ helperAgents 开关`；`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts:15` `renderBunnyHelperAgentSections`
- **移动端引用**（7017a4b6ed）：`dsh-go/tooling/android-node-probe/bunny-evidence.mjs:118, 155` `helperTool（name: 'task'）/ mainHelpers`；`dsh-go/runtime/minimax-bot-host/bunny-subagents.mjs:8, 29` `createSubagents / run`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1948, 2395` `task/子代理调用与 subagents 工具定义`
- **上游 pin**：mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628（dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35；docs/UPSTREAM-RUNTIME.md:25,51）；官方对照快照为 MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2
- **差异**：官方在主对话按 bunny.helperAgents 开关提供只读 explore/verifier 辅助子代理（task 工具），提示词按开关渲染；移动端既有主对话只读 helper（explore/verifier，带 task_query/task_output/task_stop 与后台 helper host），又在任务内提供并行 subagents（worker/explore/verifier，带证据文件授权），并限制子代理不继承父会话历史、文件授权与审批状态。
- **用户影响**：移动端子代理能力比官方主对话 helper 更宽（任务内允许 worker 并行批处理），同时通过授权与隔离限制副作用；但与官方对 helperAgents 的严格只读定位、配置开关与提示词语义并不等价，用户需要在两者间理解行为差异。
- **已有测试与 V2 覆盖**：移动端现有 bunny-subagents/get 相关单测与 bunny-helper-host.test.mjs；V2-05 覆盖 child 无工具、角色目录与 task 不继承 assignment_create。官方同名单测未见（未运行官方测试）。 V2：v2/scenarios/v2-05-permission-tool-consistency.test.mjs。
- **判定/证据**：PARTIAL / STATIC；**UNKNOWN**：官方 helperAgents 与移动端 helper host 在真实模型调用下的成功率和时延未对比（UNKNOWN）

## 审计边界

- 官方公开仓库与移动端 fork 是不同主线：官方对照快照用于语义审计；移动端实际绑定的是 `mcode-webui/minimax-code@97818b2` 宿主运行时，二者版本不同。
- 官方桌面运行时未在本沙箱执行；除本审计引用的源码行外，不对官方行为作运行时背书。
- 移动端证据来自 V2 宿主测试（Node/SQLite/本地 Chromium/Playwright 路由夹具）与既有单测；Android 真机、Flutter UI 与真实模型供应商未验收。
