<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 移动端 Bunny Preview 对比官方 Bunny 仓库的功能差异

> 后续排期见[移动端开发计划书](../BUNNY-ROADMAP.md)。本文保留调研时的证据，后续权限、删除与图标变化以计划书和交接为准。

调研日期：2026-12-16。只读调研，未修改代码、未运行测试/构建/设备验证。

- 官方基准：`MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2`（v0.8.5，2026-12-12）。证据来自官方公开仓库的 git tree、`gh api` 直读文件与本地缓存的 104 份官方输入（`dsh-go/tooling/android-node-probe/build/bunny-upstream/787f87af8420e55fb7f3c51e254db696e6eb3ab2/`）。
- 移动端基线：`feat/t-plugins` 分支 HEAD `0d52912`（调研期间工作树由并行开发者从 `c0b7f0b` 推进到 `0d52912`，本文按最终工作树内容核对）。
- 证据边界：官方公开仓库**没有桌面 GUI 源码**，本文只对比运行时/工具/TUI/数据结构语义，不对比视觉；移动端侧为静态源码 + `docs/HANDOFF.md` 记录，**未做本轮设备验证**，Host 夹具测试不等于真机通过。
- 外部依赖说明：移动端彻底去掉了官方 `follow` 权限档，只保留 `default/auto/bypassPermissions` 三档；移动端还自加了 ASR 语音输入（见「六、移动端自加项」）。

## 一、一句话结论

移动端 Bunny 目前是**「单会话 + 文本交付物 + 本地附件」的预览版交互**；官方 Bunny 是**「事项空间（Space）+ 独立后台任务会话（Assignments）+ 账本/记忆/检索/压缩/重置备份 + 完整任务模型与提示词体系」的 AI Chief 协调器**。移动端已复用官方存储/队列/回合准入结算/重开恢复内核，外层协调能力大部分未接。

## 二、状态速览

| 域 | 官方 | 移动端 Preview | 判定 |
|---|---|---|---|
| 主对话单会话 / 停止 / 重试 / 引用 / Ask 卡 / 权限三档 | 有（四档含 `follow`） | 有（三档，无 `follow`） | 基本对齐 |
| 双库独立存储（`state.db`+`bunny.db`）、队列、回合准入/结算、重开恢复 | 有 | 有（`bunny-probe-parts.mjs` 复用官方服务） | 已复用 |
| 交付物面板 | `/library`：全量产物 + 分类 + 跳产出会话 | `/bunny/files`：自建 `preview_files` 文本库 | 有壳缩水 |
| Space（事项工作线） | 主提示词/工具/目录镜像/TUI `/space` 全链 | 仅宿主层 `BunnyStoreSession` 夹具；HTTP/UI 无 | 产品缺失 |
| 后台任务（Assignments） | 独立任务会话、后台运行、报告回传、审批/等待、`/tasks` | 官方供应链（33c0e8f）+ A1 创建/幂等恢复（6204d5d）+ A2 独立任务调度/主聊隔离（00180fd，Linux 集成待验）；`background_task` 在 preview 注入 `createTask` 时异步派工（无注入仍同步递归对照），任务单槽串行/等待释放槽/权限 claim/取消/恢复已实现；A3（`779c3ad`）任务事件投影与游标分页查询已实现（`/bunny/tasks`、`/bunny/task`；Linux 集成待验）；U2（`521fc64`）新增 Flutter 任务侧栏/抽屉、资料空间入口与只读任务详情回放，4a8dfd4 补公开思考摘要投影与详情「思考摘要」卡；A4（`4f7a770`）共享审批/Ask 卡片、追加/停止、完成报告回传（幂等/失败重试/主模型一次性注入）与主聊收件箱卡片/报告卡/任务深链已实现（Flutter 测试未运行；Linux 待验）；C2（`1a6e193` + 加固 `5ad9715`）新增独立受限 JavaScript 执行器模块（语言级隔离、只读 inputs、暂存输出、步数/时间/内存/输出限制、扩展 runtime 输出二次校验）；C3（`39fed13`）已接入工作模型/任务循环与主助手工具编排：`run_code` 提供结构化错误反馈、失败修复重跑、成功后 `writeOutput` 暂存输出原子发布（不覆盖）与任务事件 `artifact.delivered`，主助手串行 `callTool` 按白名单/权限校验，失败或取消不发布暂存输出、不向本轮附加子调用新建文件（副作用不回滚）；Flutter 产物可从任务详情/资料页打开并跳回来源任务；Windows 主机 42 项、联合 96 项、14 个探针脚本通过（Flutter 测试未运行，Linux 与设备未验证）；仍缺 N1 后台通知、Android 独立 UID 隔离与设备待验 | 部分对齐，任务交互与报告已接入（待验证） |
| 记忆 / 工作状态账本 / 会话检索 / 分段压缩 / 新建对话 | 全套模块与数据表 | 无 | 完全缺失 |
| 重置备份恢复 / 表情 / 已读同步 / 定时唤醒 / onboarding / 遥测 | 全套 | 无（仅回合级「已读」文案） | 完全缺失 |
| 模型预设（Apollo presets、默认模型） | 有 | 无；只有助手/任务模型手选 | 缺失 |
| 附件 | 每条消息最多 4 个；Main 文件 FD 导入；附件注册/降级 | 单条 1 个；loopback 分块入预览库 | 缩水 |
| 子代理 `task(explore/verifier)`、`skill`、`run_code`(PTC) | 主对话工具面 | 主助手已提供受限 `run_code` 串行工具编排（C3，`39fed13`，每次脚本一个动作、无并行 Promise）与工作模型/任务脚本执行；仍无 `task`/`skill` | 部分缺失 |

## 三、完全缺失的核心能力（官方有、移动端没有）

### 1. 事项空间 Space（多工作线）
- **官方**：表 `local_runtime_task_spaces`（`id/name/color/objective/context_json/projects_json`）与 `local_runtime_task_space_sessions`（`infra/db/schema/bunny-store.ts`）；`BunnyWorklineService`（`service/bunny/orchestration/workline.service.ts`）；目录镜像 `<bunny>/spaces/<slug>-<uuid>`，`meta.json` 只读镜像 DB 行，`context.md` 有 `<goal>`（DB 同步）+`<summary>`（Bunny 维护），摘要硬限 32000/软限 12000、锁定章节、revision=sha256 前 12 位（`service/session-system/files/library/space-{directory,meta,context}.ts`）；`space-tidy.service.ts` 每日至多一次且 ≥20h、每轮至多 3 个超软限空间、结果必须更短且锁定章节逐字不变、归档到 `context-archive.md`；`importFile` 必须带 spaceId、上限 20MiB、按扩展名分类；删除先写 `deleting` 镜像再移入 `.trash/`；启动时对账重建目录/清 staging/清失效 link（`files/library/service.ts`）。
- **官方工具/TUI**：`bunny_task_space_list/get/create/update/context_read/context_write`（`agent-tools/src/desktop/local-bunny-space-tools.ts`）；TUI `/space [query|clear]` 选择空间、每轮后输出最多 8 条未结任务摘要（`tui/features/bunny/space.ts`）；主提示词要求每个 assignment 必须归入某个 Space，并按命名规则创建/改名。
- **移动端**：`dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs` 暴露 `createSpace/updateSpace/listSpaces/enterMain(spaceId)/linkSession`，在 `test-bunny-store.mjs:346-379` 与 `bunny-chat-probe.mjs` 的宿主夹具里验证过；但 `dsh-go/tooling/android-node-probe/bunny-preview.mjs` 只有 `state/progress/send/stop/model/history/skip/test/permission/files/attachment/tasks/task`，`/send` 显式拒绝 `body.spaceId`，Flutter `lib/bunny/bunny_home.dart`/`bunny_files.dart` 无任何 Space 概念。`docs/HANDOFF.md` c511163 节记录「移除手动交办与 Space，统一为全局单 Bunny 会话」。
- **判定**：宿主层有调用面，但无预览 HTTP、无 UI、无设备路径；`context.md` 读写、space-tidy、space 归档/项目关联全缺。

### 2. 后台委派任务 Assignments / 任务会话
- **官方**：表 `local_runtime_assignment_tasks` + `local_runtime_assignment_task_events`（`sessionId/assignerSessionId/assignerAgentName/assignerWasRoot/via/depth/reportBack/goal/doneWhen/userWords/originChannel/pendingStart*/completion*/review*/revision`，`idx_assignment_tasks_session` 唯一）；工具 `assignment_create / send / summary / cancel / stop`、`send_to_user`（`agent-tools/src/desktop/local-assignment-tools.ts`）；`done_when` 支持字符串或机器检查 `file_exists|contains|not_contains|heading`（存储编码 `⟦check:{json}⟧`）；新任务默认继承本轮附件（最多 64 个、总计 256MiB），可带 `computer_use` 授权；`MAX_ACTIVE_ASSIGNMENTS=20`；任务会话 `sessionKind:'conversation'`，`purpose` 前缀 `bunny-assignment:`（`packages/shared/src/bunny-assignment-purpose.ts`）。
- **状态与报告**：状态 queued/running/waiting_approval/waiting_answer/completed/failed/stopped/review_failed（`tui/features/bunny/space.ts` 标签）；`<task-report>` 字段含任务/会话 ID/任务链接/发起/状态/用户原话/任务说明/完成标准/最终回复/交付的文件/交付物/证据/未标角色（`packages/shared/src/bunny-task-report.ts`）；链接格式 `#bunny/(task|space|cron)/<id>`（`packages/shared/src/bunny-links.ts`）；`bunny.verdictGate` 开启时才暴露 `review_of` / `assignment_claim_verdict`；已关闭任务的后台命令/子代理完成后写 `task.background_finished`，以 `background_task` 唤醒 Bunny 主对话而非重开任务会话。
- **移动端**：`bunny-actions.mjs` 有 `background_task` 工具，但 `coordinate()` 的 `work()` 在 `action.name === 'background_task'` 时直接 `await work(run.worker, …)` —— **同一请求/同一回合内同步递归调用工作模型**，结果拼进同一次回复；无队列、无后台运行、无报告回传/审批/等待、无 `/tasks`。2026-12-17：已补齐官方 Assignment 供应链（`33c0e8f`）并新增宿主层 `bunny-assignments.mjs`（`6204d5d`），可按官方仓库创建独立任务会话、内部 Space、assignment 行/事件/首条消息与主库幂等恢复日志，Windows 单测 12/12 通过；尚未接入主聊工具/HTTP/调度/事件分页/审批/UI（A2–A4/U2），Linux FD 真双库集成测试 `test-bunny-assignment.mjs` 已编写但未执行。A2（`00180fd`）：新增 `bunny-task-scheduler.mjs` 与 preview 独立任务 executor/dispatcher（单槽串行、等待释放槽、追加/取消/恢复、终态取消守卫、严格模型解析与执行提醒 system、权限/Ask 请求持久化与原子消费），`background_task` 在 preview 注入 `createTask` 时异步派工创建官方 Assignment 并 kick，任务角色可用 ask_user/交付物/有附件时的附件工具但禁止嵌套派工；Windows 8 个 host 测试文件 96/96、工具测试与预览编译通过，Linux 真双库集成与 30 秒主聊并发验收待验。A3（`779c3ad`）：新增 `bunny-task-events.mjs`（主库 `bunny_task_events` 投影表、稳定 seq/去重游标、递归脱敏与截断、Ask 安全投影、只读任务摘要/详情查询）与事件记录器，scheduler 记录轮次/请求/取消/恢复/终态，executor 上报用户消息与公开回复文本，actions 上报工具 started/finished（同名工具以 `roundId:sequence` 区分），preview 记录派单/工具/产物并提供 `/bunny/tasks`、`/bunny/task`；Windows 9 个 host 测试文件 104/104、工具脚本与预览编译通过，Linux 真双库/真实 HTTP 集成待验。U2（`521fc64`）：Flutter 新增 `bunny_tasks.dart`（模型、分组、时间线合并与严格分页解析）、`bunny_task_sidebar.dart`（窄屏抽屉与 ≥840dp 固定侧栏、搜索筛选、已读未读、空/错/加载态）、`bunny_task_detail.dart`（只读头部、等待请求卡、时间线与工具展开、产物、游标加载更多、活动任务 3 秒轮询）、`bunny_home.dart` 侧栏入口与 409 任务错误映射及 `context_window_too_small` 文案、`bunny_settings.dart` 的 `bunny_task_seen` 单调已读；4a8dfd4 新增 `thinking.summary` 事件、四协议公开思考摘要采集（Anthropic thinking、OpenAI reasoning_content/reasoning、Responses reasoning_summary、Google thought；忽略原始 reasoning_text/签名）、4000 字符截断与脱敏，任务详情可展开预览/截断徽标。A4（`4f7a770`）：新增 `bunny-task-reports.mjs`（主库 `bunny_task_reports` 终态报告、确定性 reportKey、消息/轮次幂等、失败保留 pending 重试、主模型上下文一次性注入与官方 `recordReport` best-effort）、`bunny-task-scheduler.mjs` 终态 `onTaskEnded` 回调、`bunny-task-events.mjs` 待处理收件箱安全投影 `listPendingRequests`、preview 的 GET `/bunny/task/inbox` 与 POST `/task/append`/`/task/stop`/`/task/answer`/`/task/permission`（严格白名单且不受主聊忙碌阻塞）；Flutter 新增共享 `bunny_task_controls.dart`（Ask 选项/自定义多步、权限允许/拒绝、内联错误、报告卡）、详情追加/确认停止与交互式请求、主聊 4 秒收件箱轮询卡片/报告卡/任务深链 `#bunny/task/<id>`；Windows 5 个任务 host 测试文件 53/53 与 preview 编译通过，A4 Flutter 测试已编写但未运行，Android 设备未验。C2（1a6e193 + 加固 5ad9715）：新增 bunny-code-paths.mjs、bunny-js-parser.mjs、bunny-js-runtime.mjs、bunny-code-executor.mjs（手写 tokenizer/递归下降 parser/AST 解释器，无 eval/Function/node:vm；只读 inputs、暂存输出、超时/取消/并发/保留、扩展 runtime 输出二次校验）；加固修复 DAG 展开/数组复制与字符串迭代计费、扩展结果强制净化与原子提交、getter 异常、解析递归与 AST 深度、UTF-8 结果字节预算、可选链计算属性短路、嵌套模板、块级 var/函数作用域、ASI/后缀换行、冻结数组、stdout 行数限制；Windows 主机 40 项 C2 单测与联合 93 项通过；尚未接入工作模型工具循环或 preview，Android 独立 UID 进程隔离与设备未实现。
- **判定**：官方数据层、A1 创建编排、A2 独立调度、A3 任务事件投影/游标分页（含 4a8dfd4 公开思考摘要）、U2 Flutter 侧栏/只读详情与 A4 共享审批/补答、追加/停止、完成报告回传、主聊收件箱卡片/报告卡/任务深链已接入（Flutter 测试未运行）；C2 独立语言级 JavaScript 执行器模块已实现并通过 Windows 主机 40 项单测（加固 5ad9715；尚未接入模型，不是独立 UID 进程隔离）；N1 后台通知、C3 工作模型修复重跑/产物发布仍缺失；Linux、Android 设备与 Flutter 验收待验。

### 3. 长期记忆 Memory
- **官方**：`remember` 工具（action add/update/forget，`type/content/basis/example/quote`，`basis` 只能「用户原话」或「用户确认」，出处 `${sessionId}/${messageId}`，`service/bunny/memory/remember.tool.ts`）；`memory.service.ts`、`disk-layout.ts`（`memory/memory.md`、`forgotten.md`、`daily/YYYY/MM/DD.md`）、`format.ts`（`MAX_MEMORY_TOKENS=5000`、超限按最旧淘汰）、`validation.ts`、`triggers.ts`（空闲 30 分钟 capture、每日 lint，`bunny.memory.idle`）、`workdir-tools.ts`（`list_files/read_file/write_file/edit_file/read_message/conversation_search/conversation_read`）；表 `local_runtime_bunny_memory_cursors`；`bunny.memory.enabled` 显式开启才运行（默认关）；提示词片段 `memory-{capture,format,lint,policy}.md`；组合见 `application/session/bunny-memory-composition.ts`。
- **移动端**：`bunny-preview.mjs`/`bunny-text-executor.mjs`/`bunny-actions.mjs` 均无 memory/remember 接线，无相关表或设置。

### 4. 工作状态账本「近期约定」
- **官方**：`local_runtime_working_state_entries` / `_events`（kind `correction|constraint|open_question|context_gap`；scope `global` 或 `space:_%`；事件 `add/supersede/close/expire/confirm` + `operationId` 去重；来源 session/message；`author/updatedBy`；`reviewHiddenAtMs`）；`local_runtime_bunny_delivery_baseline` 按会话记录差量块已送达条目；主提示词有 `working_state` 控制工具（仅 add/update/close 免轮次预算）。
- **移动端**：无。唯一状态是 `preview_messages.meta`（read/quote/file/ask/turn 等 UI 元数据）。

### 5. 上下文压缩、新建对话与连续工作
- **官方**：`application/session/bunny-compaction-features.ts`（ledger/delta blocks/task snaps/space goal/context/search index/media descriptions/交付角色与事实映射）；`bunny-composition.ts`、`bunny-composition-lifecycle.ts`；`/new-bunny` 走 `requestCompaction(reason='bunny_user_reset')`（`tui/features/bunny/context-reset.ts`）；`bunny-steer-timing.ts`（运行中 steer、求交/接管/放回队首、指标）；`bunny-turn-silence.ts`（系统事件唤起的静默回合）；`bunny-background-reply-channel.ts`；`round-budget.ts`（`BUNNY_ROUND_REMIND_AT=3/REVIEW=4/BLOCK=6`，assignment/send_to_user/remember/space 写/模型设置等免计）；提示词资产 `assets/agents/bunny/system-prompt.md`（631 行）、`PERSONA.md`、`verdict-discipline.md` 等。
- **移动端（D3 55b39e0 更新）**：D3 已补 per-session Promise 队列串行与单飞摘要、主库 immediate 事务校验 version/cutoff/session 存在、摘要超时 120s 可配、`abort(sessionId)` 在停止/关闭时中止进行中摘要流且部分输出不提交、硬上限最多 8 次循环压缩与冲突弃写、关闭等待收敛；真实 SQLite 文件跨进程崩溃/重启恢复（无半个摘要/回合，只复用已提交摘要，不重复摘要请求/原文行不变）已由 `bunny-context-concurrency.test.mjs` 与 `test-bunny-context.mjs` 覆盖（后者为 `node:sqlite` 双文件多进程 `--sqlite-only`，Linux fixture 参数入口明确 BLOCKED，未走 Linux FD 绑定/官方仓库）；请求超预算时先省略可重取大工具输出引用占位，再依赖上下文压缩，仍不足返回 `context_window_too_small`/`request_too_large`，不再静默丢最旧回合。仍未做 `/new-bunny` 重置、对话检索、Flutter 可操作错误码文案映射（U2）与 Linux `.so` 真双库验收。D1 已新增 `bunny-context-budget.mjs` 并按模型窗口/思考档位/工具/附件/输出预留计算 token 预算，4 协议输出上限（`max_tokens`/`max_completion_tokens`/`max_output_tokens`/`generationConfig.maxOutputTokens`）随请求下发，独立强制 1 MiB UTF-8 字节预算，支持供应商 usage 锚点与模型切换失效；`bunny-text-executor.mjs` 已改为分页读取历史（`limit:100,before`），不再固定 40 条。D2 已新增 `bunny-context-store.mjs`（`bunny_context_summaries` 每会话版本/CAS 摘要 + `bunny_context_notes` 账本）与 `bunny-context-compaction.mjs`（官方五段标题协议、严格 parser、保留最近完整回合的后台单飞增量压缩、仅背景资料注入、工具调用/返回整回合不拆、不删原文；摘要失败保留旧摘要与原文），并接入 executor/preview。仍未完成 D3 并发/取消/超时/重启一致性与硬上限循环、可检索大工具输出优先移除、`/new-bunny` 重置与对话检索；System prompt 仍是 `bunny-actions.mjs` 硬编码英文，未使用官方提示词快照（`prompt-snapshots/bunny-main-conversation.md`）；单轮文本上限 262144 字符。

### 6. 会话检索
- **官方**：`conversation_search` / `conversation_read` 工具（仅 Bunny 当前主会话绑定，每 Turn 校验 sessionId+turnId）；支持 `query/since/until/space/task/role(user|assistant|report)/cursor`；服务与 `space-links.ts`、`precheck.ts`（最多 12 词、3 个指针、400 token 预算）、`media-descriptions.ts` 在 `service/bunny/conversation-search/`；`asset-read.ts` 可把当前主会话 `asset_*` ID 映射到存储绝对路径。
- **移动端**：仅 `/bunny/history` 向前分页（每页 30 条，`bunny_home.dart` 的 `_loadOlder`）。

### 7. 重置 / 备份 / 恢复
- **官方**：`contracts.ts` 的 `resetData.{snapshot,history,stopSession,archiveSession,deleteRoutines,backupStore,clear,restore}`；`service/bunny/reset/bunny-backups.ts`（`<dataDir>/bunny-backups/<YYYYMMDD-HHMMSS[-N]>/` 含 `manifest.json/data.json/sessions/<id>.json/bunny-data.sqlite`）、`reset-data.adapter.ts`、`infra/db/bunny-store-restore.ts`（按归属恢复，不覆盖其他 assigner 行）；`files/library/reset.ts` 恢复空间目录/链接/导入。
- **移动端**：无；`bunny-store-session.mjs` 的 `createBunnyRootAccess` 注释也写明 reset/adoption 需另行授权，只有 `hasRoot/getRootSessionByAgent`。

### 8. 消息表情 / 跨窗口已读
- **官方**：表 `local_runtime_bunny_message_reactions`（按 session/message/part 存 emoji，注释注明仅存储与展示、Bunny 暂不读取）与 `local_runtime_bunny_read_states`（按 account+session 主键，`stateJson ≤4MiB`，`revision` CAS，`observedThroughMs`）；服务 `reactions/*`、`read-state/*`。
- **移动端**：HANDOFF 12-15 明示「不加表情」；「已读」只是 `bunny-preview.mjs` 里本轮 `activeRead`/`turn` 状态，无跨会话读态。

### 9. 定时/系统事件唤醒通道
- **官方**：表 `local_runtime_bunny_schedule_origins`（cron/self_reminder 的 IM 来源地址）；主提示词 `wake_routing` 支持 cron、self_reminder、background_task、peer（`#bunny/cron/<id>` 链接）；TUI `/tasks` 查看后台任务、`/btw`（alias `side`）侧会话为独立命令。
- **移动端**：无 cron / self_reminder / 跨会话 peer；无对应数据表。

### 10. 项目与工作树
- **官方**：`project_list` 返回 `workspace_dir`，`assignment_create` 可带 `project`、`worktree`，任务在用户注册项目/工作树执行；`space.projects` 与 `artifact_library.workspace_dir` 关联；主提示词红线：主对话不读应用源码/数据库，需调查则派任务。
- **移动端**：无项目、无工作树；隔离 guest 虚拟 FS，主对话与工作模型无 shell/宿主文件系统（HANDOFF 明示边界）。

### 11. 模型预设 / 远程默认模型
- **官方**：`packages/config/src/bunny-config.ts` 的 Apollo `model_presets`（coordinator/task 组合 + 多语言 label）、`default_model_preset_id`、`default_model`、`default_task_model`；`application/session/bunny-model-defaults.ts`（主对话默认最低 effort、任务默认最高 effort，无档位不注入）、`bunny-model-plans.ts`（`activeTask/changeTask/view/apply`）；`bunny-task-model-check.ts`（`MODEL_LOGIN_REQUIRED`）、`bunny-task-model-selection.ts`（已保存/清空优先，retired model 用 provider replacement）、`bunny-task-model-tools.ts`。
- **移动端**：`bunny-preview.mjs` 的 `available` 仅来自 descriptor 投影的模型目录；`/bunny/model` 只接受手动 `role+providerId+modelId+effort+contextWindow`（UI 只读 contextWindow，见第四节）；无预设、无远程默认值、无任务模型校验。
- 已对齐：模型默认窗口/输出（512000/128000，M4 400000/128000）；effort 槽位排序（`sortEfforts` ↔ 官方 `sortThinkingEffortOptions`）。

### 12. 只读辅助子代理与主对话工具面
- **官方**：主对话可用 `task(explore/verifier)`（`bunny.helperAgents` 默认开）、`skill`、`run_code`（PTC）、`send_to_user`（数组分段/end_turn）、`working_state`、`ask_user`、`session_list/get/messages`（只读查看用户自建会话，不能发消息/停止/归档）、`project_list` 及 `run_code` 调普通工具。
- **移动端**：无 `task`/`skill`/`send_to_user`/`working_state`/`session_*`；`run_code` 已实现受限 JS 执行与主助手串行 `callTool` 工具编排（C3，`39fed13`，无并行 Promise 编排）；工具按角色与请求条件提供，候选包括 `ask_user`、`background_task`、`run_code`、`deliver_file/list_deliverables/search_files/read_deliverable/edit_deliverable/rename_deliverable/move_deliverable/rename_folder/move_folder/delete_deliverable/delete_folder`，有附件时加 `list_attachments/read_attachment`；无 deliverables vs evidence 角色划分。

### 13. 引导、首次使用、遥测、反馈
- **官方**：`orchestration/onboarding.ts`（sections `first_message/first_dispatch/first_item/first_report/card_*/closing_offer`，首次使用记 `bunny.introduced`）；`onboarding.md`、`first-use.ts`、`first-lookup-dispatch-check.ts`、`greeting-origin.ts`（`bunny-bootstrap:<session>:<attempt>`）、`feedback-report.ts`（`kind:'bunny-feedback'`，主对话最近回复前 7 天、采集预算 110s）、`telemetry/*`（`bunny_task_created_total` 等指标、`local_runtime_bunny_task_telemetry` 表）、`space-tidy.service.ts`。
- **移动端**：均无对应模块；空态只有静态插画与「今天想做什么？」。

## 四、有实现但明显缩水 / 语义不同

1. **交付物库**：官方 `/library` 是全量产物索引（`ArtifactLibraryService` + `local_runtime_artifact_library` 导入产物 `imported` 标签、分类 `Doc/Web/Image/Sheet/Link/File`、单页 200 条、行内 `sessionId` 可按 `o` 跳回产出会话、`/library [space name|id]`，`tui/features/bunny/library.ts`）。移动端是自建 `bunny-files.mjs` 的 `preview_folders/preview_files`（主库），只存 agent 文本（≤262144 字节/文件、目录 8 层），有搜索/类型筛选/排序/文件夹增删改移/本地镜像导出/地址复制；C3（`39fed13`）起查看器按 `task:<id>` 来源显示「来自任务」并在资料页/主聊可跳转任务（无回调时仅展示），但仍**没有**完整任务会话索引导航、没有分类语义、没有导入资产库，且 `ArtifactLibraryService` 虽在 `bunny-preview.mjs` 实例化，未接入 `deliver_file`/`/bunny/files`；后续已有文件与文件夹删除操作，审批缺口见[审计](bunny-roadmap-audit.md)；图片/视频/音频/PDF 明确不支持应用内预览（`bunny_files.dart:229-234,745-751`）。
2. **附件**：官方每条消息最多 4 个、Main 文件 FD 导入、附件注册与多模态预算；移动端单条消息仅 1 个附件（`bunny_home.dart` 单个 `attachment` 槽），本地文件走鉴权 loopback 分块上传（384KiB/块）进 guest 预览 SQLite（`bunny-attachments.mjs`，单文件上限 128MiB；zip 200 条目/8MiB 条目/32MiB 总量仅声明未执行），发送只带 `attachmentId`；对模型降级成 `<attachment ... reason="unsupported_mime">` 文本并暴露 `list_attachments/read_attachment`（文本 ≤32000 字符，二进制仅元数据）。图片 JPG/PNG/GIF/WEBP ≤10MB、视频 MP4/MOV/AVI/MKV ≤512MB（原生 `minimax/bunny-files uploadVideo` 换 `mm_file://`，失败仅 ≤512KB 回退 inline）。无真实 provider 对本地附件引用的端到端验证。
3. **权限**：官方四档 `follow/default/auto/bypassPermissions`（`contracts.ts`）；移动端三档（`bunny-preview.mjs` 的 `PERMISSIONS`）。权限询问路由（主对话持久化 Turn source/continuedFromTurnId，任务询问回 `originChannel`，地址不完整留桌面不自动批准）移动端无。
4. **模型上下文窗口**：`/bunny/model` 后端接受 `contextWindow` 覆盖（`bunny-preview.mjs:227-239`），但 UI `bunny_model_sheet.dart:164-172` 的 `_confirm()` 不发送该字段，只展示当前值。
5. **引用格式**：官方 `<user-provided-context>` 引用块；移动端 `bunny-actions.mjs` 直接拼 `'Quoted message: ' + JSON.stringify(run.quote) + '\nReply: ' + …`。
6. **输出结构**：官方 `send_to_user` 支持数组多条气泡、`end_turn`、任务链接；移动端只按 `MAX_SEGMENT_TEXT` 把可见文本块存成多条 assistant 消息，无任务链接、无 end_turn。
7. **回复形态**：移动端等待期只显示「正在思考」气泡，结束再拉最终正文（HANDOFF 12-15）；`delta()` 只被非 coordinate 路径/测试使用。
8. **流式附件/工具**：移动端工具按注册表共 16 个（含 `run_code` 与 `search_files/read_deliverable/edit_deliverable` 等），无官方的主对话协调工具与完整通用工具集；无 shell；代码执行已由 C3（`39fed13`）接入工作模型/任务循环（受限 JS `script_execution`，失败反馈、修复重跑、成功发布暂存输出）与主助手串行 `callTool` 工具编排（`tool_orchestration`，需审批返回 `approval_required`，最多 32 次，参数 64 KiB 预算）；无网页/图像等能力。

## 五、只在宿主/夹具层验证、不在产品路径

- Space CRUD/`enterMain(spaceId)`/`linkSession`：`test-bunny-store.mjs:346-379`、`bunny-chat-probe.mjs`。
- 官方队列/派发/重开恢复/abort：`bunny-dispatch-fixture.mjs`、`bunny-chat-probe.mjs`（Node 宿主夹具；`run-bunny-device.py` 为设备脚本）。
- 门控：`bunny-preview.mjs` 用 `createProviderBroker` + `resolveBunnyModel(descriptor)`；`bunny-chat-probe.mjs` 的 `createBunnyPolicyGate` 用**模拟 snapshot**（`{userId:'probe', generation:1, explicit:true, remote:{force_disabled:false}}`），正式账号/Apollo 策略来源未接（HANDOFF 亦记录）。
- 正式入口：`dsh-go/app/lib/main.dart:38` 由 `--dart-define=BUNNY_PREVIEW=true` 切到 `BunnyHome`，正式 `BotEntry` 未切；正式主库未迁移；preview 包名 `...bunny.preview`、label `Bunny Preview`、产物目录 `build/bunny-preview`（`dsh-go/app/android/app/build.gradle.kts`）。
- 最近设备验证只到「APK 构建、安装、`bot_ready`、界面启动」（HANDOFF 12-15/12-16）；用户明确人工测试，未做设备 UI 自动化或实际回合/附件/设置点验；ARM64 真机未验证；`test-bunny-preview.py` 在 Windows 只做过语法检查（依赖 Linux `.so`），`test-bunny-store.mjs`/`bunny-dispatch-fixture.mjs` 为宿主夹具。

## 六、移动端已对齐与自加项（不是缺口）

- **复用官方内核**：官方双库租赁（8 FD）、`openBunnyStoreLazily`、`BunnyWorklineService`、`ArtifactLibraryService`、`initializeBunny`、官方 Queue/CommittedQueueService/Turn ingress/Completion/Settlement、`probeSchema` 与 `probeRoot`（`bunny-preview.mjs`、`bunny-probe-parts.mjs`、`bunny-access.mjs`、`bunny-store-session.mjs`、`bunny-text-executor.mjs`）。
- **UI 已做**：主题三态、BunnyMarkdown（LaTeX/表格/代码横向滚动）、思考强度滑块（官方 rank 排序、吸附/动画、`default` 不算滑档）、模型编辑页（512000/128000/400000、可增删排序 effort chip）、供应商与 Key 修订（共享 provider 页，`readProviderKey` 眼睛按钮）、权限三档、Ask 卡（60s 倒计时/跳过/重开/相对时间）、消息已读/失败/中止与重试、引用回复、历史向前分页、交付物页/查看器/镜像、ASR 设置页、毛玻璃顶栏/输入框/弹层（2026-12-16 提交）。
- **移动端自加**：
  - ASR 语音输入（`bunny_settings.dart`）：独立 Key（`SecretStore` 的 `bunny_asr`）+ `SharedPreferences` `bunny_asr_mic` 开关；录音复用 `dsh/voice` 16k WAV（≤120s）；停止后一次性 `POST https://api.minimax.cn/v1/speech_to_text`（`multipart/form-data`，`model=asr-1.0`、`file=speech.wav`），解析完整 JSON 文本（`_extract` 查 `text/result/data/audio/transcription`），整段插入草稿；发送超时 90s、读体超时 20s；不走 `/bunny/*` 后端。**备注**：官方接口支持 `stream=true` 返回 SSE 增量（`data: {index, delta, finish, duration}`），但移动端当前未传该参数且用 `bytesToString()+jsonDecode` 读整包，属未启用的能力（`bunny_settings.dart:93-120`、`bunny_home.dart:879-932`）。
  - 本地附件 SQLite 持久化与 zip 中央目录解析；交付物镜像到 `Android/data/<pkg>/files/BunnyDeliverables`；四协议 BYOK 供应商测试（`/bunny/test` → `createProviderBroker.testProvider`）。
- **原生入口**：`dsh-go/app/android/app/build.gradle.kts:20-23,48-49` 由 `BUNNY_PREVIEW` dart-define 决定 preview 包；`IsolatedBotService.kt:54-60` 按包名识别 preview 并固定 pin/abi；`launch_overlay.dart` 无 Bunny 分支（通用启动层）。

## 七、官方门控与配置（供后续对齐参考）

- 本地 `config.yaml`：`bunny.enabled`、`bunny.memory.enabled`（默认关）、`bunny.helperAgents`（默认开）、`bunny.verdictGate`（默认关）、`bunny.reviewChecks`（`packages/config/src/bunny-local-config.ts`）。
- 远程 Apollo 优先级：`force_disabled`（`force_disabled_exempt_user_ids` 除外）> `disabledUserIds` > 本地显式 `bunny.enabled` > rollout（`userIds`/豁免/分桶）> release build 默认（internal on / inside off / public prod off）> Apollo `defaultEnabled` > build env 默认；prod/inside 包在 Apollo 返回前 fail-closed（`packages/config/src/bunny-config.ts`）；rollout 分桶 = DJB2 hash % 10（`packages/shared/src/rollout-bucket.ts`）。
- `--bunny` CLI 仅内部构建注册；`MCODE_TUI_DEFAULT_AGENT=bunny`。
- Bunyin 模板版本 `v0.0.12`；`bunny` 独立库懒建（首次访问才建 `<dataDir>/bunny/data/bunny.sqlite`；损坏/不符 schema 时改名隔离 `*.corrupt-<ms>` 再建空库，`bunny-store-open.ts`）；迁移独立表 `bunny_schema_migrations` 至 v20。

## 八、可选补齐顺序（建议，未立项）

1. 后台任务会话（Assignments：独立 Session + assignment 表 + 状态/报告回传/审批/等待 + `/tasks`）
2. Space 接入预览 HTTP 与 Flutter UI（复用现有 `BunnyStoreSession`/`BunnyWorklineService` + `bunny_task_space_*` 语义）
3. 官方主提示词替换硬编码 system prompt + 上下文预算/压缩 + `/new-bunny`
4. 记忆（`remember`/memory 文件/触发器）与工作状态账本
5. 交付物库并入官方 `ArtifactLibraryService`（分类/导入/任务跳转）
6. 多附件（每条最多 4 个）与 Main 文件 FD 导入
7. 模型预设/远程默认模型/任务模型校验 + 真实门控来源（替换模拟 snapshot）
8. 重置备份恢复 / 会话检索 / 已读同步与表情 / onboarding / 遥测 / 定时唤醒

## 九、参考与证据清单

- 官方：`packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts`、`infra/db/bunny-store*.ts`、`service/bunny/**`、`application/session/bunny-*.ts`、`service/session-system/files/library/**`、`agent-tools/src/desktop/{local-bunny-space-tools,local-assignment-tools,local-mavis-bunny}.ts`、`tui/src/tui/features/bunny/{space,library,context-reset}.ts`、`shared/src/{rollout-bucket,bunny-links,bunny-task-report,bunny-assignment-purpose}.ts`、`config/src/{bunny-config,bunny-local-config}.ts`、`prompt-snapshots/bunny-main-conversation.md`、`assets/agents/bunny/*.md`、`assets/skills/bunny-task/SKILL.md`、`README_ZH.md`（均位于 commit `787f87a`）。
- 移动端：`dsh-go/app/lib/{main.dart,app.dart}`、`dsh-go/app/lib/bunny/*.dart`、`dsh-go/tooling/android-node-probe/{bunny-preview,bunny-actions,bunny-files,bunny-attachments,bunny-chat-probe,bunny-dispatch-fixture,bunny-probe-parts}.mjs` 及 `test-bunny-preview.py`/`test-bunny-store.mjs`/`run-bunny-device.py`、`dsh-go/runtime/minimax-bot-host/bunny-{store-session,text-executor,access}.mjs`、`docs/HANDOFF.md`。
- 未读取/仅部分读取（官方侧）：桌面端 library UI 源码不在公开仓；`bunny-shadow`、`memory/session-source.ts`、`assets/agents/bunny/memory-format.md`、`telemetry/state-trace.ts`、`telemetry/trace-store.ts` 未读；`system-prompt.md`（631 行）、`bunny-composition.ts`、`bunny-memory-composition.ts`、`round-budget.ts`、`feedback-report.ts`、`space-context.ts`、`artifact-catalog.ts` 等只读了相关片段。
