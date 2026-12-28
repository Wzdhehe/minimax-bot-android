# Bunny V12 工作台与消息关联机制 · 独立研究

> 研究分支：`qa/v12-workbench-research`（独立 worktree，未修改产品源码、权限策略、构建、CI 或签名）。
> 移动端基线：`Wzdhehe/minimax-bot-android` `fix/v10-combined` @ `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 官方对照：`MiniMax-AI/minimax-code` 公开源码 @ `83d6ef829e74471eef2ab0adfac9fad361c71967`。
> 配套独立原型与测试：`dsh-go/tooling/bunny-reliability/v12-workbench/`（纯 Node 标准库，69 项测试）。

## 先看结论

移动端 Bunny 任务执行内核（调度、追加、steer、取消、报告、恢复、主回复 `send_to_user`）已经相当完整，但**主聊 ↔ 任务的证据链、可观测面与未读模型**仍是主要缺口：

1. **关联缺证**：任务创建记录只有 `mainSessionId` / `assignerSessionId`，没有主聊来源消息 ID 或 turn ID；任务详情无法反向跳到主聊源消息，只能靠报告卡、正文链接或主会话标题。主聊本身已有 `run.source.userMessageId`，扩展成本低（主题 1–2）。
2. **Todo 有数据、无出口**：任务计划以 `bunny_plan_v4` 持久化并有校验，但 `/task` 响应不返回结构化 todos，Flutter Bunny 没有 Todo 组件；旧 DSH 的 TodoBar 不属于当前 Bunny 链（主题 4）。
3. **主回复通道已有但语义未补齐**：移动端主助手已通过 `send_to_user` 发送进度/最终气泡并做回执校验，但缺少官方的 `quoteQuestion` / `origin.messageId` 主动引用能力；任务过程文本保留在任务时间线，未进入主聊（主题 5）。
4. **用量/压缩口径易误读**：移动端 `bunny_usage_v2` 的缓存率是 `cached/input`（Anthropic 的 input 已含 cache），官方 TUI 是 `cacheRead/(fresh+cacheRead+cacheWrite)`，旧 DSH 又是独立投影；同一份原始数据在字段完整时数值可对齐，但 UI 标签与分母语义不统一，且普遍是会话级累计而非 per-turn（主题 7）。
5. **未读只到任务侧栏**：任务侧栏用 `latestSeq > seenSeq` 显示 Badge，任务详情推进本地 SharedPreferences；主聊没有 per-message 未读水位/分割线。官方提供了 `bunnyReadStates` 乐观并发模型，但 UI 闭源（主题 8）。
6. **并发/恢复已落地、边界待补**：移动端 scheduler 有容量、FIFO、steer 边界、interrupt/cancel、重启恢复不重放等规则；官方额外强调全局 20 槽、queue-pause 原因、停止级联与关闭后晚到结果守卫，移动端未验证这些边界（主题 9）。

## 9 主题速览表

| 主题 | 官方公开源码 / TUI | Desktop 闭源边界 | 移动端已有 | 移动端缺失 / 风险 | 建议 |
|---|---|---|---|---|---|
| 1. 事项/任务会话/主聊关联 | 1 task = 1 session（conversation、parent null、purpose `bunny-assignment:<caller>`）；assignment_tasks 表与 requestId 幂等：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:864-1016`、`packages/shared/src/bunny-assignment-purpose.ts:11-32` | Desktop 主聊任务列表/卡片闭源；公开 `snapshot.service.ts` 只给 delta ≤10 | `mainSessionId` / `assignerSessionId`、requestId 幂等、会话 `mvs_`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1735-1780`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs:257-267` | 无 `sourceMessageId` / turnId；`links.trace` 仅 successor/takes_over | P1：显式追加来源消息 ID（可空、不可覆盖） |
| 2. 主聊跳任务 / 任务反向定位 | `#bunny/(task|space|cron)/<id>` 与代码段保护：`packages/shared/src/bunny-links.ts:3-55`；报告文本含任务链接：`packages/local-runtime-v2/src/service/coordinator-text/events.ts:85-120` | 任务卡跳转、反向链接按钮闭源 | 主聊 `taskReport` 卡点击进任务、Markdown `#bunny/task/` 链接：`dsh-go/app/lib/bunny/bunny_home.dart:2514-2545`、`dsh-go/app/lib/bunny/bunny_markdown.dart:116-135` | 任务详情无“查看主聊来源/回报消息”；报告正文与卡片的后端消息 ID 未回传任务侧 | P1：来源 + 回报消息 ID 双向定位 |
| 3. 用户引用 / 助手主动引用 | 用户引用解析 `<session-reference>` 仅取 id；上下文块为不可信材料：`packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/session-reference.ts:1-30`；助手 `send_to_user` 带 `quote_question`：`packages/agent-tools/src/desktop/local-assignment-tools.ts:386-462` | Composer 的 `<user-provided-context>` 生成与引用 UI 闭源；官方只镜像 parser | 主聊用户引用 `{role,text}`、删除清理与任务追加均支持 quote：`dsh-go/app/lib/bunny/bunny_home.dart:2309-2331`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:297-301` | 无 `messageId`；无任务引用 UI；无 `quoteQuestion` / origin；助手气泡不显示 quote | P2：可选 messageId、任务引用 chip、助手引用问题 |
| 4. Task Todo 清单、进度与聚合 | `todowrite` 内存态 + `todo_updated` SystemEvent + 投影 + TUI 面板：`packages/agent-tools/src/desktop/local-todowrite.ts:10-78`、`packages/local-runtime/src/turns/todo-event.ts:9-56`、`packages/tui/src/tui/shell/todo-panel.ts:8-97` | Desktop 任务卡是否展示 Todo 闭源 | 任务计划 `bunny_plan_v4` 校验/持久化/提醒：`dsh-go/tooling/android-node-probe/bunny-plan-v4.mjs:7-108` | `/task` 不返回 todos；Flutter Bunny 无 Todo 组件；无任务事件 `todo_updated`；主聊无聚合 | P1：暴露 todos + 任务详情面板（紧凑 3 条/全完成单行） |
| 5. 主 Agent 过程性回复展示与持久化 | `send_to_user` + display projection 保留 canonical history 伴随行：`packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts:121-279`；`report.service.ts` 双通道 content/displayContent | Desktop 气泡样式/折叠闭源；TUI transcript 展示可参考 | 主助手 `send_to_user`（content 数组 1–6、end_turn、回执校验、progress 气泡标记）：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1989-2016`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:2058-2087`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs:753-759` | 无 `quoteQuestion` / `origin` 字段；无独立 `msg_content_source` 概念；任务过程文本与主聊可见文本靠约定隔离 | P2：补 origin/可见性契约，禁止系统提示/审查细节泄漏到主聊 |
| 6. 任务执行期间主聊响应、追加指导 | 队列/转向服务、用户 steering 可预占模型但不打断工具：`packages/harness/src/agent-host/execution/user-steering-preemption.ts:50-170`；TUI stop/queue：`docs/tui-capabilities.md:157-182` | Desktop 主聊运行中排队/转向交互闭源 | 任务内追加幂等、32 上限、steer 仅在步边界、即时打断：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1439-1532`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:466-492`；主助手 `assignment_send` 可申请 steer；Flutter 任务队列 UI 完整 | 主聊等待时输入框禁用（不能 queue/steer）：`dsh-go/app/lib/bunny/bunny_home.dart:1483-1674`；无主聊“追加指导”入口；停止级联未验证 | P2：主聊队列/追加指导入口，复用任务 append 与版本 |
| 7. 压缩事件、工具统计、Token 用量、缓存命中率 | 压缩三态记录 `compaction_start/compaction/compaction_failed`：`packages/local-runtime-v2/src/service/session-system/agent-projection.ts:950-1016`；过期修复：`packages/local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts:10-35`；用量表/口径：`packages/local-runtime-v2/src/service/session-system/usage/repo/drizzle.ts:106-154`、`packages/tui/src/application/session-cache-metrics.ts:12-27` | Desktop 用量面板/压缩卡片闭源；公开 TUI 有 Usage/Cache/Context 展示 | 上下文存储/摘要/预算/CAS：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:60-95`；用量 `bunny_usage_v2` 与 chief 日计数器：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:15-71`、`dsh-go/tooling/android-node-probe/bunny-chief-policy.mjs:8-88`；诊断白名单：`dsh-go/app/lib/bunny/bunny_diagnostics.dart:525-560` | `/bunny/state`、`/history` 不返回压缩摘要/cutoff/status；无任务时间线压缩 cell；缓存率累计且标签不一致；无 per-turn 口径；工具统计仅活动折叠 | P1：统一 UsageSnapshot（per-turn + session、显式分母）、压缩状态接口与 cell；P2：工具聚合 |
| 8. 插件标签消息、长消息折叠、未读分割线 | 插件 mention 持久链接：`packages/shared/src/plugin-mention.ts:2-39`、`packages/agent-modules/system-reminder/src/plugin-reference.ts:213-242`；TUI 折叠仅 thinking/tool/窗口：`packages/tui/src/tui/transcript/model.ts:261-275`；未读读状态：`packages/local-runtime-v2/src/service/bunny/read-state/read-state.ts:7-108` | Desktop 引用样式、未读分割线 UI、插件标签样式闭源 | 用户气泡 8 行折叠（内存态）：`dsh-go/app/lib/bunny/bunny_home.dart:2688-2726`；任务侧栏未读 Badge：`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:402-428`；任务活动折叠：`dsh-go/app/lib/bunny/bunny_task_activity.dart:58-125` | 无 `plugin://` 解析/渲染；助手长文不折叠；无主聊未读水位/分割线（旧 DSH DrawerSeen 不等于消息级） | P1：主聊未读数据模型+分割线；P2：插件 mention；P2：折叠持久化/助手折叠决策 |
| 9. 多任务并发归属、取消、重启恢复 | 用户级 20 槽、FIFO pendingStart：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:1-190`、`packages/local-runtime-v2/src/service/assignment/contracts.ts:64`；取消/级联：`packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:225-253`、`packages/local-runtime-v2/src/application/session/background-task-user-stop-cascade.ts:20-49`；恢复顺序：`packages/local-runtime-v2/src/services.ts:786-795` | Desktop 多任务工作台 UI/通知闭源 | 槽位 0/2/3 默认 2、容量 0→∞/1..4、FIFO、等待释放槽位、append/steer/interrupt/cancel/recover：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:7-24`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:497-501`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1737-1866` | 无全局 20 槽概念；停止级联/关闭后晚到结果守卫未验证；主聊等待发送禁用；任务归属仍缺主聊来源 ID | P1：保留不重放恢复并补边界测试/级联；P2：主聊入口与多任务聚合 |

> 完整证据、调用链与行号见各主题文档；表中每项均区分“官方公开源码 / 官方 TUI / Desktop 闭源 / 移动端静态核对”。

## 建议实施顺序（估算为 Node + Flutter + 测试，不含真机与发布）

| 顺序 | 工作包 | 成本 | 依赖 | 主要回归风险 |
|---|---|---|---|---|
| 1 | 主聊 ↔ 任务显式关联（`sourceMessageId`/`sourceTurnId`/`reportMessageId` + 反向定位接口 + 详情入口） | M | 无 | 旧任务空值展示、requestId 重放、跨空间主页 |
| 2 | Todo 出口（`/task` 返回 todos、可选 `todo_updated` 事件、Flutter 任务详情面板） | S–M | 任务事件 seq 正常 | 旧任务无 todo、事件顺序、提醒节奏两套口径 |
| 3 | 统一用量/压缩可观测（`UsageSnapshot` per-turn+session、明确缓存分母、压缩状态字段/时间线 cell） | M–L | 事件模型 | 旧 UI 数值变化、缓存率误读、诊断白名单 |
| 4 | 主聊未读水位与分割线（参考 `bunnyReadStates` 乐观并发） | M | 主聊 seq/消息 ID 稳定 | 多端/多账号冲突、轮询跳过、删除消息 |
| 5 | 并发/恢复边界（停止级联、late-result、等待/权限恢复测试、主聊 queue 决策） | M | 无 | 重放副作用、错误覆盖终态、丢失用户输入 |
| 6 | 引用增强与主聊追加指导（messageId quote、`quoteQuestion`、任务引用、主聊 queue/steer 入口） | L | 1、5 | 老消息兼容、prompt 注入、版本冲突 |
| 7 | 插件 mention 与折叠细节（协议、编辑/展示分离、折叠策略与持久化） | M | 无 | 同名/伪造标签、显示文本误选身份 |

## 证据分级与边界

- **官方公开源码**：只读核对 `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`；公开范围以 `docs/open-source-status.md:3` 与 `docs/open-source-status.md:20-21` 为准，不包含生成的 IDL、Desktop HTTP 控制器、云执行器、Electron UI。
- **官方 TUI**：公开包 `packages/tui` 的展示/投影逻辑可作 UX 参考，不等同于 Desktop 图形界面。
- **Desktop 闭源边界**：公开仓库没有 `packages/ui`；会话引用序列化器只在注释中说明镜像闭源实现（`packages/local-runtime-v2/src/service/session-system/messages/reference-consumption/session-reference.ts:1-30`）；未读条（“N unread”）的存储/服务公开（`packages/local-runtime-v2/src/service/bunny/read-state/read-state.ts:38-47`），但渲染 UI 闭源。本报告不编造其界面细节。
- **移动端已有/缺失**：对 V12 worktree 做静态源码核对，未运行 Flutter、Node 产品运行时、Android/adbd、真实模型或私聊数据。移动端 Flutter 有三条链，不能混写：
  - 默认 `BotEntry`：`dsh-go/app/lib/main.dart:36-39` 未开启 `BUNNY_PREVIEW` 时进入，走 `bot/` + `MiniMaxBotApi`，没有 Bunny 工作台/Todo/压缩/引用能力；
  - Bunny 工作台：`BUNNY_PREVIEW=true` 时 `BunnyHome` / 任务详情 / 队列等（本报告“移动端已有”主要指这条链）；
  - 旧 DSH 聊天 `ui/chat`：仅作为可参考的历史实现，不属于当前 Bunny 默认链。
- **基线差异**：移动端发送逻辑注释的官方 pin 为 `dsh-go/tooling/android-node-probe/bunny-preview.mjs:80` 处的较早提交；本报告以 `83d6ef8` 官方源码为对照，因此个别官方新字段（如新协议字段）可能尚未在移动端适配层出现，需按字段逐一核对。
- **验证边界**：`dsh-go/tooling/bunny-reliability/v12-workbench/` 的 69 项测试只验证独立模型（引用解析、Todo 校验/投影、队列/恢复状态机、用量口径、展示规则）；不是产品验证，不替代 Flutter widget、宿主集成或真机验收。详见 [VERIFICATION.md](./VERIFICATION.md)。

## 文档目录

| 文件 | 覆盖主题 |
|---|---|
| [01-associations-and-references.md](./01-associations-and-references.md) | 1–3：关联数据结构、跳转与反向定位、用户/助手引用 |
| [02-todos-process-replies-steer.md](./02-todos-process-replies-steer.md) | 4–6：Todo、过程性回复、主聊响应与追加指导 |
| [03-compaction-usage-stats.md](./03-compaction-usage-stats.md) | 7：压缩事件、工具统计、Token 用量与缓存命中率 |
| [04-plugins-folding-unread.md](./04-plugins-folding-unread.md) | 8：插件标签、长消息折叠、未读分割线 |
| [05-concurrency-cancel-recovery.md](./05-concurrency-cancel-recovery.md) | 9：多任务并发归属、取消、重启恢复 |
| [VERIFICATION.md](./VERIFICATION.md) | 原型测试、引用校验、实际执行命令与未验证项 |

## 不做的事

- 不修改产品源码、权限策略、依赖、CI、上游 pin、签名；不构建/发布 APK。
- 不启动服务、不连接设备、不访问真实凭据、付费模型或私人聊天记录。
- 不把宿主原型测试或官方已有功能描述成移动端已完成或真机已验证。
