# 02 · Task Todo、过程性回复、主聊响应与追加指导（主题 4–6）

> 官方基线：`83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端基线：`42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 移动端只做静态源码核对；Flutter/Node 产品运行、真机与真实模型均未验证。

## 4. Task Todo 清单、进度状态与聚合展示

### 4.1 官方公开实现

**工具与状态（进程内 + 事件持久化，无 Todo 主表）**

- `todowrite` 是完整快照式工具：`content`、`status`、`priority`；状态为 `pending/in_progress/completed/cancelled`，优先级 `high/medium/low`；无单独 Todo 表。工具 schema 与说明见 `packages/agent-tools/src/desktop/builtin-defs.ts:80-120`。
- 执行侧 `LocalTodoWriteTool`：
  - 以 `Map<sessionId, TodoItem[]>` 保存当前任务列表，空数组删除；
  - `updateTodoState` 更新提醒状态为 best-effort，失败不阻断工具；
  - 通过 `eventSink.emitTodoUpdated` 发持久事件，投递失败同样不失败工具调用；
  - 返回 details：`todos,total,active,completed,cancelled,event_emitted`。
  - 证据：`packages/agent-tools/src/desktop/local-todowrite.ts:10-78`。
- 事件形式：`msg_id=todo_<timestamp>_<seq>`、`msg_type=SystemEvent`、`msg_content=JSON({eventType:'todo_updated',todos})`；写入失败只告警：`packages/local-runtime/src/turns/todo-event.ts:9-56`。
- 提醒状态机：`summarizeTodoStatuses` 统计 `total/active/completed/cancelled`，无 active 时删除记录；`shouldInjectTodoCompletionReminder` 默认 5 轮：`packages/agent-modules/system-reminder/src/todo-state.ts:15-95`。
- **实际生效的周期提醒**在 harness 版本中：`TODO_REMINDER_INTERVAL=10`、`TODO_REMINDER_STALE_USER_MESSAGES=3`、饱和值 15：`packages/harness/src/compaction/compat.ts:16-29`；触发条件为 `active>0 && userMessagesSinceTodoWrite<3 && iterations>=10 && sinceReminder>=10`，且只有当前工具集含 `todowrite`（含 PTC 子工具）才触发：`packages/harness/src/agent-host/runner/reminder/todo-cadence-reminder.ts:28-85`。
  - 注意：`local-runtime-v2` 下存在同名 `todo-cadence-reminder.ts`，但没有被实际入口引用且依赖缺失文件；研究/复用时应以 harness 版本为准，不要误引。
- 官方 TUI 投影与面板：
  - `TuiTodoProjection` 只接受数组；空数组清空；逐项 trim content、丢弃空 content、未知 status 归 `pending`；相同列表不重复触发；`clearSettled` 仅在所有项 completed/cancelled 时清空；`clearForTurn` 仅在当前 turn 匹配时清空：`packages/tui/src/tui/controller/projection/turn-todo-projection.ts:1-68`。
  - 投影接入 Turn：`packages/tui/src/tui/controller/projection/turn-projection.ts:55-70`、`packages/tui/src/tui/controller/projection/turn-projection.ts:200-215`、`packages/tui/src/tui/controller/projection/turn-projection.ts:325-345`；todo 只进入投影、不拼成文本：`packages/tui/src/tui/controller/projection/turn-history-projection.ts:38-41`。
  - 面板 `TuiTodoPanel`：`COMPACT_TODO_LIMIT=3`；全部 completed 时只显示一行 `✓ Todo list X/X completed`；展开/收起、紧凑选择优先 in_progress/pending/近期 settled；新列表无共享项/空/全完成时自动收起：`packages/tui/src/tui/shell/todo-panel.ts:8-11`、`packages/tui/src/tui/shell/todo-panel.ts:13-97`、`packages/tui/src/tui/shell/todo-panel.ts:130-217`。
  - 任务面板同时汇总 Todo、agents、background：`packages/tui/src/tui/shell/task-panel.ts:16-177`；TUI 任务面板属于公开 UI，Desktop 任务卡内 Todo 呈现闭源（公开仓库无 `packages/ui`：`docs/open-source-status.md:3`）。
- **聚合边界**：官方 Todo 是**按会话**的当前任务计划，不是主聊跨任务聚合表；主聊聚合靠任务快照 delta（见主题 1/9）。

### 4.2 移动端现状（Bunny 工作台链）

**已有：任务计划状态机（bunny-plan-v4）**

- 状态/优先级/约束：`pending|in_progress|completed|cancelled`、`high|medium|low`、最多 32 项、单项 content ≤320、总 content ≤4096、最多 1 个 `in_progress`、严格键集合（content/status/priority）：`dsh-go/tooling/android-node-probe/bunny-plan-v4.mjs:7-15`；工具 schema 同约束：`dsh-go/tooling/android-node-probe/bunny-plan-v4.mjs:17-26`。
- 持久化与恢复：`bunny_plan_v4(session PRIMARY KEY, updated, state)`，TTL 7 天；保存条件必须同 session+turn 的 `bunny_progress_v2` 且 `phase!='closed'`，否则 `stale_task_turn` 拒绝，防止旧 runner 覆盖新 turn 或复活已清除历史；同时保存读工具分页 bookmarks（≤4）：`dsh-go/tooling/android-node-probe/bunny-plan-v4.mjs:38-75`。
- 计划逻辑 `taskPlan`：
  - `write` 校验输入，trim/safeText 后更新并返回 total/active/completed/cancelled；
  - `steer` 标记 corrected、清 reconcile；
  - `reminder` 使用移动端自己的节奏：`iterations++ % 15 === 0 || corrected || reconcile`，仅存在 active 项时返回提醒；
  - `finish` 未触碰或无 active 直接通过；否则首次返回 `verify`（要求下一轮核对），再次返回 `pending` 并弹出“任务清单还有未完成项”的询问；`advance` 清 reconcile。
  - 证据：`dsh-go/tooling/android-node-probe/bunny-plan-v4.mjs:77-108`。
- 接线：仅 task 角色且非 peerOnly、非 recovery 时创建 checklist：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1275-1290`；`todowrite` 工具动作使用该 checklist：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2135-2150`；`todowrite` 不计入安全步骤/步数：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:85-95`。
- 完成前校验与用户回执：finish 返回 verify/pending 时丢弃临时正文/弹卡：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2089-2105`（相邻逻辑）。

**缺失/不一致**

- `/task` 响应没有结构化 `todos` 字段：任务返回只含 task 字段、`harnessUsage`、`review`、`widgetDraft`、`liveThinking` 等：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2090-2103`。
- 任务事件类型没有 `todo_updated`；计划只存在 `bunny_plan_v4` 表，任务时间线/事件流无 Todo 变更记录，重启恢复只能读最新快照（无历史审计）。
- Flutter Bunny 模型/页面无 Todo 字段、无 Todo 面板：`dsh-go/app/lib/bunny/bunny_tasks.dart:153-277`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:930-1110`；旧 DSH 的 `dsh-go/app/lib/ui/chat/dock/todo_bar.dart` 只属于旧 `ui/chat` 链，不应误算成 Bunny 已有能力。
- 提醒节奏与官方不一致：移动端 15 轮 + corrected/reconcile，无“用户消息 ≥3 则视为过期列表”抑制；两者都可用，但产品规则要选定一个并写清，避免模型在用户已转移话题后仍被旧清单提醒。
- 主聊无 Todo 聚合；主聊任务状态来自报告卡/侧栏，而非 Todo。

### 4.3 主题 4 建议、成本与风险

- **最小闭环**：`/task` 返回 `plan:{todos,updatedAtMs}`（只读快照）；任务详情头部/侧栏加 Todo 面板：默认紧凑最多 3 行、全部完成只显示单行、展开/收起；状态与颜色沿用现有任务状态色；**只读展示**，编辑仍只通过模型工具。
- **事件化（推荐第二阶段）**：写入 `todo_updated` 任务事件（或复用事件表 + 新类型），保留 latest 快照用于渲染；同时按官方做法把 todo 内容当作模型自述数据，不当作权限/完成证明。若沿用移动端现有严格校验（32/320/4096），在 API 文档注明；官方 schema 没这些上限，统一产品规则时应明确取舍（保留更严格更安全）。
- **提醒节奏统一**：官方 harness 规则（active>0、用户消息<3、10/10 轮）比移动端 15 轮/corrected 更精细；建议移植“用户消息 ≥3 视为离开”的抑制到 `taskPlan`，否则旧清单会越过用户的新指令。
- **成本**：S–M（Host 暴露字段/事件 ~0.5 人日；Flutter Todo 面板与状态 ~0.5–1 人日；测试/迁移 ~0.5 人日）。**风险**：长任务 Todo 过期/覆盖、旧任务无 todos 显示空、任务事件 seq 与面板刷新竞争、把 Todo 当完成证明、诊断/日志泄漏任务描述（Todo content 属用户数据，不应发往外部）。

## 5. 主 Agent 过程性回复的展示与持久化规则

### 5.1 官方公开规则

**显式可见通道与 canonical history 分离**

- 主助手通过 `send_to_user` 投递用户可见文本；参数 `content`、`quote_question`、`end_turn`：`packages/agent-tools/src/desktop/local-assignment-tools.ts:386-462`；执行在 `:739-777`。
- 展示投影 `send-to-user-display-projection.ts`：
  - 只有 `send_to_user` 的投递内容进入 display 行，标注 `msg_content_source='send_to_user'`；
  - 多气泡输出为 companion rows，首条保留 runtime_seq；原始 text/tool 保留在 canonical Pi history；
  - `replyFields` 写 `{origin,parent_msg_id}`：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:121-279`、`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:139-146`；
  - companion 行 quoteQuestion 默认 false：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:171-214`；
  - `BunnyReplyOrigin` 取请求的 `userMessageId`、`genuineUserQueryText`≤240、files≤12、`quoteQuestion`：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:346-392`；
  - reply guard 确保有未回复触发时重试或失败：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:401-520`。
- 任务报告同样双通道：`reportMessage` 有可见 content 与 displayContent，`<task-report>` 提醒块仅在整段匹配时剥离：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:764-940`、`packages/shared/src/bunny-task-report.ts:2-158`。
- 系统归属说明（system 消息不作为用户作者）与 Desktop 默认排队注释：`packages/local-runtime-v2/src/service/turn-system/execution/message-query-authorship.ts:23-100`。

**展示/折叠规则（TUI 公开参考）**

- Transcript cell 显示模式：thinking 有内容为 preview 否则 collapsed；tool pending/running/failed 为 preview，成功且有 structuredPreview 为 collapsed，有 detail 为 preview；普通 user/assistant cell 为 expanded：`packages/tui/src/tui/transcript/model.ts:261-275`。
- 默认 compact，详细模式只展开 thinking/tool/diff（Ctrl+O）：`packages/tui/src/tui/transcript/presentation/state.ts:7-50`、`docs/tui-capabilities.md:368-380`。
- thinking 预览截断 2000 字符且不切断代理对：`packages/tui/src/tui/transcript/view.ts:1690-1705`；tool 预览默认 8 行 failed / 3 行其他，可按工具定义覆盖：`packages/tui/src/tui/transcript/view.ts:1798-1806`、`packages/tui/src/tui/transcript/tool-definitions.ts:26-150`。
- 窗口折叠（只渲染最近窗口、更早步骤折叠）：`packages/tui/src/tui/transcript/projection-window.ts:43-48`、`packages/tui/src/tui/transcript/projection-window.ts:127-223`；压缩事件显示 token 变化：`packages/tui/src/tui/transcript/view.ts:1248-1271`。
- Desktop 的过程气泡视觉、展开动画、复制/引用按钮闭源（无 `packages/ui`：`docs/open-source-status.md:3`）。

### 5.2 移动端现状（Bunny 链）

**主助手显式回复通道（已有，且较完整）**

- 主聊运行默认开启 `replyThroughSend = !autonomous && !cron`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:632`；`send_to_user` 工具只对主助手暴露：spec 见 `dsh-go/tooling/android-node-probe/bunny-chief.mjs:29-31`；通过 `throughSend = run.replyThroughSend && chief && publish` 控制：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1237`。
- 行为：
  - 系统提示要求“所有用户回复只通过 `send_to_user`，简单回答 end_turn=true，多步任务先确认/进度 end_turn=false，不重复已发更新”；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1532-1540`。
  - 守卫：若模型只输出草稿（prose）没有工具调用或 `send_to_user`，则隐藏草稿、要求用 `send_to_user` 重新交付；空回复/漏发会重试或失败；已发内容通过 `sentCalls` / `deliveredParts` 去重；回执断言校验（unsupported dispatch claim）会扣留内容并要求纠正：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1989-2016`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2037-2055`。
  - `send_to_user` 参数校验：必须单独调用、`content` 数组 1–6 个非空字符串、每个 ≤12000 字符、禁止 NUL、`end_turn` 布尔、累计最多 12 段、参数键只能 content/end_turn：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2058-2087`。
  - 进度投递 `publish(fresh)` -> `ctx.publish(parts)`，随后把对应 reply 行 patch `progress:true`（并带 dispatchProject）：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:753-759`。
- 主聊普通 assistant 气泡仍可渲染最终文本：`dsh-go/app/lib/bunny/bunny_home.dart:2512-2680`；主聊等待中禁止输入、只显示停止键：`dsh-go/app/lib/bunny/bunny_home.dart:1483-1674`、`dsh-go/app/lib/bunny/bunny_home.dart:3197-3203`。

**任务过程事件与任务时间线**

- 任务执行器把每步流式文本写为任务事件 `message.assistant`（messageId=`ctx.replyId(index)`）：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1238-1298`（回调 `onStepText` 约 `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1241-1250`）；thinking/tool/artifact/request/round 同样记录；`onUserMessage` 记录用户/追加/steer：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1263-1270`；`onReply` 记录最终 assistant 消息并更新 links/noteReply：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1275-1290`。
- 事件限额/脱敏：默认 50 条、最多 100、任务上限 200、message 16000、thinking 4000、payload 60k、数组 50、键 64、深度 6、去重 128；敏感键剔除；文本脱敏私钥/Bearer/sk-/token=/URL creds/file:///Windows/Unix 路径：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:39-148`；写入接口 `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:206-425`；记录器 `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:426-599`。
- Flutter 任务详情按 seq 合并时间线：`dsh-go/app/lib/bunny/bunny_tasks.dart:967-1252`；`thinking/tool` 不单独逐条铺开，而是按连续区间折叠成活动摘要（thoughts/tools/失败数、点击弹层看详情），消息/文件/请求/回合边界不折叠：`dsh-go/app/lib/bunny/bunny_task_activity.dart:1-18`、`dsh-go/app/lib/bunny/bunny_task_activity.dart:58-125`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:930-1110`；恢复/终止阶段展示：`dsh-go/app/lib/bunny/bunny_task_detail.dart:1360-1500`。

**主聊里的任务呈现**

- 任务报告写主聊 assistant 行并标 `meta.taskReport`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1579-1624`；Flutter 只渲染报告卡，不把报告正文当普通气泡重复展示：`dsh-go/app/lib/bunny/bunny_home.dart:2514-2545`；报告内容由 `buildBunnyTaskReport` 生成（任务报告标题、状态、查看任务详情链接、空间、交付物≤10、最终回复≤4000）：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:133-200`；报告投递 direct 与 wake/去重逻辑：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:254-506`、`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:511-569`。

### 5.3 差距与规则建议

- **已有显式通道，但与官方模型不完全等价**：
  1. 移动端 `send_to_user` 没有 `quote_question` / `origin` / `parent_msg_id`，进度气泡靠 `meta.progress`；无法表达“回复引用了哪条用户消息”。
  2. 移动端没有单独的“display 行 / canonical history”表级区分；主聊 message 行同时承担展示与上下文（progress 行带标记），任务 step 文本独立存在任务事件中。规则上需明确：**任务过程文本只进任务时间线，不进主聊；主聊只显示 `send_to_user` 产出与任务报告卡**。当前 `onStepText` 只写 task events，主聊不显示，符合此规则，应在代码注释/测试中固化，避免未来误把任务 step 推主聊。
  3. 回执校验已有（dispatch claim / task link）；但展示投影的“未回复触发必须重试/失败”边界需与所有自主/定时路径（autonomous/cron 关闭 `replyThroughSend`）对齐，避免自主任务没有 `send_to_user` 时误用普通文本路径。
- **过程回复持久化**：主聊 progress/final 气泡写入 `preview_messages.meta`，历史读取时保留 `progress` 标记；任务事件保留 step 文本（受限 60k/16000/thinking 4000），超出会截断并标 `truncated`；任务报告最终回复截断 ≤4000。建议在 UI 上区分“进度气泡/最终气泡/任务报告卡”，避免重复；导出/复制时剥离隐藏系统字段。
- **安全**：`send_to_user` 输出保护已有回执断言；仍需防止模型把系统提示、reviewChecks（模型专用）、隐藏推理放进用户可见回复；提示词已要求不输出工具参数/隐藏推理（`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1532-1540`），但展示侧应做二次过滤/截断。
- **成本**：若只补 `origin.replyToMessageId`/引用展示，M；若完全对齐 display/canonical 双表与 companion rows，L。**风险**：进度/最终重复、旧消息 meta 缺 progress、报告卡与最终回复重复、长文本/敏感信息外泄、自主任务无用户可见出口时静默失败。

## 6. 任务执行期间主聊继续响应、追加指导

### 6.1 官方公开机制

- 转向服务与队列工作流：`packages/local-runtime-v2/src/service/turn-system/execution/steering/steer-session.service.ts:76-525`、`packages/local-runtime-v2/src/application/conversation/queue-steer-workflow.ts:46-240`；steer 时序指标：`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:20-36`、`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:63-70`、`packages/local-runtime-v2/src/application/session/bunny-steer-timing.ts:95-164`。
- 抢占边界：只有用户 steering 可抢占模型生成，不打断已运行工具：`packages/harness/src/agent-host/execution/user-steering-preemption.ts:50-170`。
- 队列暂停原因：只有 `user_stop` / `session_leave` 触发暂停，其他中止原因继续派发：`packages/local-runtime-v2/src/service/turn-system/execution/queue-pause-on-abort.ts:15-37`。
- 排队消息来源/包装器（引用、本地命令、排队提示）与主聊归属：`packages/shared/src/queued-message-source.ts:51-83`、`packages/shared/src/queued-message-wrapper.ts:27-110`；系统作者隔离：`packages/local-runtime-v2/src/service/turn-system/execution/message-query-authorship.ts:23-100`。
- TUI 公开能力：运行中发送排队、暂停/停止/级联、队列暂停语义：`docs/tui-capabilities.md:157-182`；Desktop 主聊输入框/排队气泡交互闭源。
- 官方任务调度另有用户级 20 槽与 FIFO `pendingStart`：`EXECUTING_ASSIGNMENT_STATES = {queued, running}` 占槽，`WAITING_ASSIGNMENT_STATES = {waiting_approval, waiting_answer}` 不占槽；`occupied()` 跳过 `completion` 或 `pendingStart` 的任务，对其余任务，`holdsSlot` 对已 `admitted` 的任务按“状态不属于等待态”计槽（turn 已提交但状态尚未反映时仍占槽），未 `admitted` 的按 `{queued, running}` 计槽；等待用户、失败/停止及评审中的完成轮均不占槽。移动端以内存 `rounds.size` 计槽，`startNextTaskLocked` 跳过等待态任务，`finishRound` 在进入等待/结束/失败时先 `releaseSlot` 再 `pumpLocked`：**等待态不占槽与官方一致**，但 `queued` 口径不同——官方非 `pendingStart` 的 `queued` 属执行态占槽，移动端尚未建立 round 的 `queued` 任务不占槽，只在启动流程建立 round 后计入（见主题 9）：`packages/local-runtime-v2/src/service/assignment/contracts.ts:40-64`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:122-148`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1152-1162`。

### 6.2 移动端现状（Bunny 链）

**任务内追加/steer/停止（已有，机制完整）**

- HTTP 路由：
  - `/task/append` 白名单 `sessionId,text,requestId,quote,file,interruptVersion`，quote 走 `quoteOf`，服务端生成/校验 requestId：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2106-2145`；
  - `/task/stop`：带 `op` 转 changeQueue（move/cancel/edit），带 `{sessionId,version,advance,index}` 转 interrupt，仅 `{sessionId}` 转 cancelTask：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2147-2160`。
- 调度器：
  - 状态/输入种类/请求状态/限额：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:39-82`；
  - steering 表 `bunny_task_steering(input_id UNIQUE, turn_id)`：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:444-452`；`canSteer` 仅在活跃 turn 无 permission、无 extras、未取消/未中止/未结束、非 resume-read/peer-wake：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:466-470`；`takeSteering` 仅在模型/工具边界消费并写 `message.user kind:'steering'`：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:471-492`；动作循环在每步前后取 steer 注入：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1878-1891`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1972`；
  - `append`：requestId 幂等（同内容/extras 重放返回 reused，不同内容报错）；cancelled 拒绝；pending+held ≥32 报 busy；`immediate` 仅在传 interruptVersion、任务 running 且版本匹配当前控制快照时成立；`soft` 需 preferSteering、expectedVersion 且 running；canSteer 且无 extras 才标记 steer，否则不打断；若 immediate 且无 permission 则走 `interrupt(advance:true,index)`，先入队后锁外中断，失败返回 `advanced:false`：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1439-1532`；
  - `controlSnapshot` 的 interruptVersion 由状态/turn/request/pendingStart/输入状态哈希派生；queuedMessages 截断 240 字符；queuedHeld/queuedFiles：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1259-1300`；changeQueue 仅允许 move/cancel/edit，held 不可 move，cancel/edit 生成伪输入：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1276-1300`；
  - `interrupt` 版本不匹配 version_conflict；advance 可恢复 held；运行中有可 steer 目标则标记 steer 不打断，否则 abort(`user_stop`)，非 advance 时 holdAppends + cancelPendingInputs/request → stopped 并等待 settled：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1303-1377`。
- Flutter 任务队列 UI：
  - `_TaskQueue` 展示排队消息/held/文件；可拖动 reorder、取消、编辑、恢复（stopped/failed/completed 可 resume）、steer（仅 running 且无 pendingRequest）；立即发送开关：`dsh-go/app/lib/bunny/bunny_queue.dart:1-206`；
  - 任务详情 `_sendAppend`：16000 上限、相同 payload 复用 requestId、文件先 reserveTask、立即发送带 interceptVersion 调 `/task/append`，处理 `advanced==false`：`dsh-go/app/lib/bunny/bunny_task_detail.dart:381-439`。
- 主助手对任务的工具级指导：chief tools 含 `assignment_send`（申请批准后在下一个安全边界 steer，`next_turn=true` 仅在本轮结束后等待，文件总是排队）、`assignment_stop`、`assignment_cancel`：`dsh-go/tooling/android-node-probe/bunny-chief.mjs:15-60`；说明这是**助手（主 Agent）**在自身回合内调用，不是用户在输入框排队。
- 主聊等待/输入门禁：Flutter 主聊 `_sendComposer`/`_sendPayload` 运行中（waiting/sending）禁用发送，仅显示停止键：`dsh-go/app/lib/bunny/bunny_home.dart:1483-1674`、`dsh-go/app/lib/bunny/bunny_home.dart:3197-3203`；主聊没有 queue/steer 模式，停止走主运行停止接口（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2184-2258` 附近的主会话 stop/send 路由）。

### 6.3 差距与建议

- **已有优势**：任务追加/steer/取消/恢复的幂等与版本边界实现得较细（而且原型测试验证了关键不变量）；Flutter 任务队列比主聊输入框更成熟。
- **主聊体验缺口**：主聊等待时用户不能排队/追加指导，只能停止后再发；而官方/公开 TUI 明确支持运行中排队与 steering，移动端主助手也只能通过工具 `assignment_send`（还要审批）去指导任务。建议两步：
  1. **P2 入口**：主聊任务报告卡/任务进行中卡片加“追加指导”按钮，跳到任务队列输入并带上主聊当前消息引用（复用 `/task/append` 幂等 requestId 与 interruptVersion）；不改变主聊运行中发送门禁。
  2. **P2+ 主聊排队**：若产品要在主聊等待时继续输入：发送按钮变“排队发送”，消息写本地/主聊队列并通过 `/task/append` 或主会话 queue 接口送达；明确读取的语义（是 steer 还是下一轮排队）与配额（32 上限、16000 字符）；UI 显示 queued/held 状态与取消/编辑。对齐官方的队列暂停原因与“仅用户 steer 可预占模型、不打断工具”。
- **不要做**：不要在主聊把任务 step 文本流式混入（会与任务时间线重复、泄漏系统提示）；不要让带 quote/file 的追加走 steer（移动端已禁止 `extras` steer，需保持）；不要在工具执行中消费 steering。
- **成本**：任务内改进 S；主聊“追加指导”入口 M；主聊完整 queue/steer L（涉及主运行模型、HTTP 路由、Flutter 状态、恢复与测试）。**风险**：重复/乱序追加、版本冲突导致丢用户输入、在权限等待期间错误打断、主聊与任务两侧消息归属混淆、恢复后重放旧请求。

## 6.4 原型验证映射

- Todo 投影/面板/移动端校验/提醒节奏/事件 best-effort：`dsh-go/tooling/bunny-reliability/v12-workbench/tests/todos.test.mjs`。
- 追加幂等、32 上限、steer 仅步边界且工具中不消费、extras/permission 不 steer、stale interruptVersion 只排队不 steer、immediate 带 quote 打断并推进、interrupt 版本/hold/advance、cancel 幂等：`dsh-go/tooling/bunny-reliability/v12-workbench/tests/queue.test.mjs`。
- 仅证明模型契约，不证明产品端已实现上述建议。
