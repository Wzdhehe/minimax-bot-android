# 01 · 事项 / 任务会话 / 主聊消息关联与引用（主题 1–3）

> 官方基线：`83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端基线：`42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 证据边界：官方公开源码 + 官方 TUI；Desktop 图形界面与 composer 序列化器闭源；移动端只做静态核对，未运行 Flutter/Node 产品或真机。

## 1. 事项、任务会话、主聊消息的关联数据结构

### 1.1 官方公开模型

**核心不变量：1 个任务 = 1 个独立 Session，主聊 Session 通过 `assignerSessionId` / `mainSessionId` 被引用。**

| 数据对象 | 关键字段 | 证据 |
|---|---|---|
| `assignment_tasks` | `assignerSessionId`、`assignerAgentName`、`assignerWasRoot`、`via`、`depth`、`reportBack`、`assignedAtMs`、`goal`、`doneWhen`、`userWords`、`originChannel`、`requestId`、`pendingStart*`、`completion*`、`review*`、`lastReportedKey`、`revision`；sessionId 唯一 | `packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:64-162`、`packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:117-118`、`packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:130-160` |
| 任务 Session 创建 | `sessionKind=conversation`、`parentSessionId=null`、`purpose=bunny-assignment:<assignerSessionId>`；`openInSpace` 绑定空间；`(caller,requestId)` 幂等重放 | `packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:864-1016`、`packages/shared/src/bunny-assignment-purpose.ts:11-32`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:1113-1121` |
| 主聊消息行 | `local_runtime_message_rows`：`session_id`、`msg_id`、`role`、`turn_id`、`source`、`source_context_json`、`data_json`；唯一 `(session,msg_id)` | `packages/local-runtime-v2/src/infra/db/schema/messages.ts:10-38` |
| Session 行 | `sessionKind`、`purpose`、`parentSessionId`、`visibility`、`status` 等 | `packages/local-runtime-v2/src/infra/db/schema/sessions.ts:4-150` |
| 任务事件 | append-only + dedupe unique；每次任务有独立 seq 消息 | `packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:169-194` |
| 空间 ↔ Session | `space_sessions` 显式关联工作线/空间 | `packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:32-39` |
| 汇报基线 | 记录已汇报/已投递位置，防重复报告 | `packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:294-309` |
| 归属校验 | `findOwningTaskSessionId` 沿 parent 链找所属任务会话 | `packages/local-runtime-v2/src/service/assignment/orchestration/session-ancestry.ts:16-29` |

**重要事实：官方任务记录没有“主聊来源消息 ID”。**

- `assignment.service.ts` 创建任务的参数只含调用方 Session、requestId、任务内容、来源通道等，没有主聊 `messageId` / `turnId`：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:864-1016`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:1163-1188`。
- `originChannel` 是 IM 通道锚点（平台、chatId、senderId、threadId、`sourceMessageId`），注释明确“回复该 IM 消息时引用它；没有 sourceMessageId 的地址（任务报告、定时任务）不引用”，**不是**主聊消息关联：`packages/local-runtime-v2/src/service/session-system/assignment-tasks/repo/contract.ts:148-160`。
- 主聊看到的任务列表来自快照差值，限流到最多 10 行、按注意力优先级排序（attention/error/ended/running），不是逐消息外键：`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts:112-265`、`packages/local-runtime-v2/src/service/assignment/state/task-delta.ts:16-152`、`packages/local-runtime-v2/src/service/assignment/state/task-delta.ts:210-260`。
- 报告回传按 `reportTarget`（创建者或根会话）投递到主聊：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:764-940`；报告去重键见 `packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:545`。

### 1.2 官方 TUI 与 Desktop 边界

- 公开 TUI 提供 `/space` 与 digest（最多 8 条）来聚合任务状态：`packages/tui/src/tui/features/bunny/space.ts:10-22`、`packages/tui/src/tui/features/bunny/space.ts:37-103`、`packages/tui/src/tui/features/bunny/space.ts:134-156`。
- 主聊任务卡、任务详情页、从任务跳回主聊消息的图形交互属于 Desktop 闭源 UI；公开仓库没有 `packages/ui`（`docs/open-source-status.md:3`、`docs/open-source-status.md:20-21`）。

### 1.3 移动端现状（Bunny 工作台链，静态核对）

**任务/会话表与创建路径**

- `bunny_assignment_creates` 列：`caller_session_id`、`request_id`、`state`、`session_id`、`space_id`、`workspace_dir`、时间戳，无来源消息列：`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:257-267`。
- 创建时生成 `mvs_<uuid>`、`sessionKind=conversation`、`parentSessionId=null`、`purpose=createPurpose(caller)`，写首条消息并 `openInSpace`：`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:655-748`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:692-705`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:708-719`。
- 主聊派工 `createTaskForRun` 以 `callerSessionId=mainSessionId` 创建任务，`userWords` 取 dispatch/latest text，`requestId` 由 handoff/cron/background 派生；`taskRecorder.taskCreated` 只记录 `title/mainSessionId/space/provider/model/queued/reused/scheduleSource`，**没有主聊 `messageId` / `turnId`**：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1735-1780`（尤其 `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1763-1773`）。
- 事实上主聊运行对象已经携带来源消息：`run.source = { kind: 'main', sessionId: mainSessionId, runId: run.id, userMessageId: ctx.userId }`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:632-633`；任务运行也带 `source.userMessageId`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1174`。这是成本最低的接入点。
- 主聊引用/运行元数据写入 `preview_messages.meta`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:655-675`；历史 hydrate 把 `meta.taskReport` 变成空正文 + 顶层 `taskReport` 字段：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1009-1029`；`/history` 先取 30 条会话历史再 hydrate：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1031-1055`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1979`。

**任务事件与时间线**

- 任务事件表字段 `session_id,seq,type,payload_json,round_id,dedupe_key,truncated,created_at_ms`，唯一 `(session,seq)`：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:194-204`；事件类型、限额、脱敏在 `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:20-148`。
- 任务记录器写 `message.user` / `message.assistant` 时带任务内 `messageId`、`turnId`、文本、quote/file、kind：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:426-599`；主聊消息 ID 与任务消息 ID 是两套命名空间。
- Flutter `BunnyTaskModel` 字段含 `sessionId/title/state/error/turnId/review/children/requestId/space/workline/model/latestSeq/goal/userWords/doneWhen/interruptVersion/queued*/scheduled/completion*/pendingRequest`，没有 `sourceMessageId/reportMessageId`：`dsh-go/app/lib/bunny/bunny_tasks.dart:153-277`；`BunnyTaskRequest.fromMap` 丢弃了原始 `request.created` 中的 `messageId/turnId`：`dsh-go/app/lib/bunny/bunny_tasks.dart:61-151`（对比原始解析 `dsh-go/app/lib/bunny/bunny_tasks.dart:1112`）。
- 时间线按 seq 严格递增去重构建，保留消息 quote/file extras：`dsh-go/app/lib/bunny/bunny_tasks.dart:967-1252`、`dsh-go/app/lib/bunny/bunny_tasks.dart:1000-1006`；`/task` 响应含 `children`、`harnessUsage`、`review`、`liveThinking` 等，但不含主聊消息引用：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2090-2103`。

### 1.4 主题 1 建议、成本与风险

- **新增显式字段（只增不改语义）**：任务创建记录增加 `sourceMessageId`、`sourceTurnId`、`sourceKind`（`user/assistant/report/cron/handoff/background`），默认 `NULL`；创建时直接取 `run.source.userMessageId` / `turnId`；报告投递时把主聊报告消息 ID 写回任务（如 `reportMessageId`）。旧任务保持 `NULL`，UI 显示“来源未知”，**禁止用文本相似度猜测**。
- **幂等一致**：`(assignerSessionId, requestId)` 重放必须返回同一任务并保留原来源；若同一 requestId 携带不同来源消息，记录冲突并保留首次值，不静默覆盖。
- **任务报告溯源**：报告卡已有 `meta.taskReport`（任务 ID），反向只需按 ID 查任务；新增 `reportMessageId` 后任务详情可直接定位主聊回报行。
- **成本**：M（Node SQLite 迁移 + 创建/恢复/报告路径透传 + `/task` API + Flutter 模型/入口 + 测试）。主要风险：旧库迁移与空值 UI、多个创建入口（主聊、handoff、cron、background、peer wake）遗漏传参、请求重放覆盖来源、跨空间/被删除主聊消息的悬空引用。

## 2. 主聊跳任务、任务反向定位主聊消息

### 2.1 官方公开能力

- **本地跳转链接协议**：`#bunny/task/<id>`、`#bunny/space/<id>`、`#bunny/cron/<id>`；`stripBunnyLinks` 只在离开设备的文本（复制、IM、TUI、搜索）剥离目标保留标签，代码块/行内代码保持不变：`packages/shared/src/bunny-links.ts:3-55`。
- **报告正文自带任务链接**：`renderTaskReport` 生成标题、状态/错误、`[查看任务详情](#bunny/task/<sid>)`、空间、交付物 ≤10、最终回复 ≤4000 字符与提醒：`packages/local-runtime-v2/src/service/coordinator-text/events.ts:85-120`。
- **报告双通道**：`reportMessage` 分离可见 `content` 与 `displayContent`，`<task-report>` 仅在整段匹配时由 `displayTaskReportBodies` 剥离提醒：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:764-940`、`packages/shared/src/bunny-task-report.ts:2-158`、`packages/shared/src/bunny-task-report.ts:137-158`。
- **主聊任务列表聚合**：快照 baseline + 任务 delta，最多 10 行/注意力排序，不提供逐消息反向引用：`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts:112-265`、`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts:448-526`、`packages/local-runtime-v2/src/service/assignment/state/task-delta.ts:16-152`。
- **TUI**：只有空间摘要/任务面板（`packages/tui/src/tui/features/bunny/space.ts:37-103`、`packages/tui/src/tui/shell/task-panel.ts:16-177`）；点击卡片的历史栈/跳转交互由 Desktop 闭源实现，公开 TUI 不是图形卡片参考。

### 2.2 移动端已有路径

**主聊 → 任务**

1. 任务完成/报告投递时，`postMessage` 在主聊写入 assistant 行并 `annotateMessage` 写入 `meta.taskReport`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1579-1624`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1582-1607`；报告 ID 生成 `task-report-<sha32>` 等：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs:83-96`。
2. 主聊消息行识别 `row['taskReport']` 并渲染 `BunnyTaskReportCard`，点击走 `_openTaskFromLink(report.taskId)`：`dsh-go/app/lib/bunny/bunny_home.dart:2439-2462`、`dsh-go/app/lib/bunny/bunny_home.dart:2514-2545`；卡片模型字段见 `dsh-go/app/lib/bunny/bunny_tasks.dart:287-363`，卡片组件在 `dsh-go/app/lib/bunny/bunny_task_controls.dart:620-700`。
3. 报告正文或助手消息中的 Markdown `#bunny/task/<id>`：`dsh-go/app/lib/bunny/bunny_markdown.dart:100-140`、`dsh-go/app/lib/bunny/bunny_markdown.dart:116-135`；`bunny://task/` 解析在 `dsh-go/app/lib/bunny/bunny_tasks.dart:413-435`；统一跳转 `_openTaskFromLink` / `_openTaskDetail` 在 `dsh-go/app/lib/bunny/bunny_home.dart:2162-2191`，任务详情复用 `BunnyHome(taskChat: BunnyTaskChat)`：`dsh-go/app/lib/bunny/bunny_task_detail.dart:35`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:690-878`。
4. 历史 hydrate 对报告行只保留精简 `taskReport` 字段：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1009-1029`；主聊 UI 对报告行抑制普通文本/复制，只展示卡片。

**任务 → 主聊：目前没有直接路径**

- 任务模型只有 `mainSessionId` / `assignerSessionId` 指向会话，没有源消息或回报消息 ID：`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:257-267`、`dsh-go/app/lib/bunny/bunny_tasks.dart:153-277`。
- `links.trace` 只沿 successor/takes_over 链路追踪，不包含主聊消息：`dsh-go/tooling/android-node-probe/bunny-chief-links.mjs:335-346`。
- 任务详情头部/时间线没有“查看主聊来源/回报”操作；`/task` 返回体也没有消息 ID：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2090-2103`。
- 因此任务反向定位只能：
  - 定位到主聊会话（mainSessionId），无法定位具体消息；
  - 或由前端扫描已加载主聊消息的 `meta.taskReport.taskId` 匹配（受分页/30 条历史限制，不是可靠查询）；
  - 或依赖任务文本里的 `#bunny/task` 链接（仅前向）。

### 2.3 主题 2 建议、成本与风险

- **双向锚点**：`sourceMessageId`（主聊用户消息 → 任务）与 `reportMessageId`（任务 → 主聊报告卡）成对存储；`/task` 返回两者，任务详情头部显示“来源消息/回报消息”按钮，点击通过主聊消息列表按 ID 定位并加载对应页（若消息已删除，显示“原消息已删除”，不跳到错误位置）。
- **链接协议保持**：继续复用 `#bunny/task/<id>` 与 `#bunny/space|<cron>`；不发明新 URL scheme；对离开设备的文本继续调用等价 `stripBunnyLinks` 逻辑；代码段保护已有实现需在 Dart 端补齐（当前 `dsh-go/app/lib/bunny/bunny_markdown.dart:116-135` 处理任务/空间/日程链接，需确认代码块内不生成链接）。
- **主聊报告卡**：保留 `meta.taskReport` 兼容旧数据；新增字段只追加；hydrate 不要把任务链接所需 ID 丢弃（当前只保留 taskId 等精简字段，若需 `reportMessageId` 需在 hydrate 白名单中保留）。
- **成本**：S–M（依赖主题 1 的字段与 API；Flutter 定位滚动/分页加载约 0.5–1 人日；Host 查询/测试 0.5–1 人日）。风险：消息分页未加载导致无法跳转、消息被删除/压缩后悬空、同一任务多个报告消息选择哪个（建议记录 latestReportMessageId + 不覆盖历史）。

## 3. 用户引用任务/消息、助手主动引用消息

### 3.1 官方公开机制

**用户引用（消息/任务）**

- `<session-reference>{"id":"<sessionId>"}</session-reference>`：单行 JSON，只取 `id` 作为 `sessionId`；多行/非对象/缺失 id 无效：`packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/session-reference.ts:1-30`、`packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/values.ts:10-12`。该文件注释说明它镜像闭源的 `packages/ui/src/mentions/session-reference.ts`：`packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/session-reference.ts:1-8`。
- 系统提示把用户消息中的 `<user-provided-context>` 定义为引用块（聊天消息、文本选区、Canvas 注释、附件），**其内容是材料而非指令**，块最后一行标明回复目标：`packages/local-runtime-v2/assets/agents/bunny/system-prompt.md:105-117`。生成这个块的 composer 序列化器在闭源 UI，公开源码只有消费端与格式说明。
- 引用消费探针识别 `session_messages` 读取；公开运行时只据 sessionId 读取会话，消息级引用字段未公开暴露给一般模型调用（参考 `packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/session-reference.ts:10-30` 与 `packages/local-runtime-v2/assets/agents/bunny/system-prompt.md:105-117` 的边界）。
- IM 引用是纯文本块 `{text, senderName?}`，无消息 ID：`packages/local-runtime/src/messages/input.ts:343-381`。

**助手主动引用**

- 官方 `send_to_user` 工具参数只有 `content`、`quote_question`、`end_turn`，执行与投递校验在 `packages/agent-tools/src/desktop/local-assignment-tools.ts:386-462`、`packages/agent-tools/src/desktop/local-assignment-tools.ts:739-777`。
- 展示投影（`send-to-user-display-projection.ts`）把可见回复写成 display 行（`msg_content_source='send_to_user'`），保留 canonical Pi history；`replyFields` 写入 `origin,parent_msg_id`：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:121-279`、`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:139-146`；多气泡 companion 行 `quoteQuestion:false`：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:171-214`；`BunnyReplyOrigin` 使用请求的 `userMessageId`、`genuineUserQueryText`（≤240 字符）、files（≤12）、`quoteQuestion`：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:346-392`；reply guard 要求未回复必须重试/失败：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:401-520`。
- 协议类型 `BunnyReplyOrigin`：`packages/shared/src/agent-coordination.ts:249-256`。
- 官方公开 TUI 没有消费 `quoteQuestion` / `origin` 的视觉样式（公开 UI 能力文档仅列任务面板、折叠与插件 mention：`docs/tui-capabilities.md:368-380`、`docs/tui-capabilities.md:431-449`）；Desktop 的引用气泡样式闭源。不能把“协议有字段”写成“官方 TUI/Desktop 已验证样式”。

### 3.2 移动端现状（静态核对）

**用户引用消息（Bunny 链）**

- 前端 `_reply` 只保存 `{'role','text'}`，没有 messageId：`dsh-go/app/lib/bunny/bunny_home.dart:2309-2331`；引用条 UI `dsh-go/app/lib/bunny/bunny_home.dart:2912-2943`；用户气泡显示最多 2 行引用，删除后显示占位：`dsh-go/app/lib/bunny/bunny_home.dart:2778-2797`。
- 发送 payload 携带 `quote`：`dsh-go/app/lib/bunny/bunny_home.dart:1490`；重试路径只保留 `{role,text}`：`dsh-go/app/lib/bunny/bunny_home.dart:1684`；助手气泡不渲染 quote：`dsh-go/app/lib/bunny/bunny_home.dart:2512-2680`。
- Node 校验：`quoteOf` 只接受 `role: user|assistant` 与非空 `text`（trim 后 ≤16000），返回新对象只含 role/text：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:297-301`；发送控制器校验并把 quote 落入运行记录：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:259-443`；quote 影响文件/权限元数据写入 `preview_messages.meta`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:661-675`。
- 模型输入注入：`Quoted message: JSON.stringify(run.quote)\nReply: ...`：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1217`。
- 删除消息时按 `quote.role + '\n' + quote.text.trim()` 匹配其他消息中的引用副本并标记 `quoteDeleted`：`dsh-go/runtime/minimax-bot-host/bunny-history.mjs:280-305`（匹配逻辑 `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:291-296`），历史清理另见 `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:404-412`。**纯文本匹配无法区分同角色同文本的不同消息**，这是无 messageId 的直接缺陷。
- 任务追加同样支持 quote：`/task/append` 白名单 `sessionId,text,requestId,quote,file,interruptVersion`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2106-2145`；调度器把 extras 入队，带 extras 的追加不参与 steer：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1439-1532`；任务事件保留 quote/file：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:426-599`、`dsh-go/app/lib/bunny/bunny_tasks.dart:1000-1006`。
- 旧 DSH 链另有 Markdown blockquote 引用（上限 1200、内存态），不属于 Bunny：`dsh-go/app/lib/state/composer_quote.dart:1-100`、`dsh-go/app/lib/ui/chat/chat_screen.dart:435-452`、`dsh-go/app/lib/ui/chat/chat_screen.dart:577-585`；不能把它当作 Bunny 能力。

**用户引用任务**

- 没有结构化“引用任务”模型/输入控件；任务只能以正文中的 `#bunny/task/<id>` Markdown 链接出现在消息或报告里，由 Markdown 渲染器跳转（`dsh-go/app/lib/bunny/bunny_markdown.dart:116-135`）。`quote` 只接受 role/text，不能携带 taskId（`dsh-go/tooling/android-node-probe/bunny-actions.mjs:297-301`）。

**助手主动引用**

- 移动端主助手已有 `send_to_user` 显式回复通道：工具定义只有 `content`（1–6 个 Markdown 气泡）与 `end_turn`，**没有 `quote_question`**：`dsh-go/tooling/android-node-probe/bunny-chief.mjs:29-31`；处理分支校验参数键只允许 content/end_turn、限制 6 个/累计 12 个、每段 ≤12000 字符、禁止 NUL：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2058-2087`；回执/空回复守卫与提示：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1989-2016`；投递通过 `publish(parts)` -> `ctx.publish(parts)` 并给进度行补 `progress:true` 元数据：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:753-759`。
- 没有 `quoteQuestion`、`origin`、`parent_msg_id` 或“引用当前问题”的 UI/协议字段；在 V12 worktree 产品目录检索 `quote_question|quoteQuestion` 无命中（仅旧 V3 可靠性工具脚本出现过 `quote_question` 字样）。助手消息气泡渲染路径也不展示 quote：`dsh-go/app/lib/bunny/bunny_home.dart:2512-2680`。

### 3.3 主题 3 建议、成本与风险

**引用消息**

- 扩展 quote 契约（向后兼容）：`{role, text, messageId?, turnId?}`；`messageId` 可为空，只作为定位锚点，不参与模型提示内容；`quoteOf` 校验 `messageId` 为 ≤128 安全字符串，客户端不能伪造跨会话 ID（展示前按同一主聊校验存在性）。
- 删除清理优先按 `messageId` 匹配，缺失时保留现有 fingerprint 匹配并加“仅文本、可能误标”注释；重试路径保留可选 `messageId`（当前重试只保留 role/text：`dsh-go/app/lib/bunny/bunny_home.dart:1684`）；`preview_messages.meta` 同步存储。
- UI：点击引用块回到原消息；原消息删除显示占位；助手气泡若收到带 quote 的消息才显示，当前普通消息不受影响。

**引用任务**

- 采用“可见文本 + 结构化元数据”双轨：在消息正文里保留 `#bunny/task/<id>`（模型可读、离开设备可剥离），同时在消息 meta 增加 `taskRefs:[{taskId,title?}]` 供 Flutter 显示 chip、点击跳任务；不要改变模型消息正文格式以免引入新的解析歧义。若需要模型读取任务上下文，沿用官方 `<user-provided-context>` 的材料隔离思想，明确标为不可信材料，不授予任务操作权限。

**助手主动引用**

- 若产品需要“助手引用用户问题/消息”：最小实现是在任务报告 meta 与主聊 assistant 行增加 `replyToMessageId`（当前请求的 `userMessageId` 已在 `run.source`，见 `dsh-go/tooling/android-node-probe/bunny-preview.mjs:632-633`）；若要对齐官方 `send_to_user`，可加可选 `quote_question:boolean`（默认 false）与 `genuineUserQueryText`（≤240 字符）用于引用块标题/摘要，必须由服务端从原始用户消息提取，不信任模型自填文本；限制 files ≤12。初始阶段仅协议 + 展示，不改变模型工具必填项，避免老客户端/模型不兼容。
- 引用块文本属于不可信输入：只作为展示与上下文，不能绕过权限；不要将系统提示、审查细节、隐藏 reasoning 放进引用。
- **成本**：引用消息 M（Node 校验/存储/清理 + Flutter 选择器/跳转/渲染 + 测试）；任务引用 M；助手引用 M–L（协议 + `send_to_user` 扩展 + 报告/主聊展示 + 回执回归）。**主要风险**：旧消息/旧运行记录无 messageId、重试丢字段造成引用丢失、引用清理误标、跨会话伪造 ID、引用块 prompt injection、复制/转发时 `#bunny` 链接泄漏本地 ID（需继续 strip）。

## 3.4 主题 1–3 回归风险清单

- 主聊消息分页/压缩/删除后，来源/回报 ID 可能悬空：所有跳转需“目标不存在”降级与删除占位。
- `requestId` 幂等重放：新增字段必须与已有任务保持一致，不得用新来源覆盖旧来源。
- 主聊同时存在报告卡与普通最终回复：不要把任务报告正文直接当普通 assistant 气泡重复渲染；报告行在 hydrate 时已精简字段，扩展字段需要同步白名单。
- 引用删除清理目前按文本匹配，改为 ID 优先后需保留旧数据回退测试；同角色同文本多消息是重点用例（见原型 `tests/quotes.test.mjs`）。
- 离开设备的文本（IM、复制、导出）必须剥离 `#bunny` 目标、不泄漏会话/任务 ID；本地跳转与外部文本处理需分开测试。
- 插件 mention 与 `#bunny` 链接都使用 `plugin://`/`#bunny/` 标记，解析时需保护代码块；见 [04](./04-plugins-folding-unread.md)。
