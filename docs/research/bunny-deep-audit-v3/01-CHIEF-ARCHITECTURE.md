# 01 · Chief 主助手架构总览

审计日期：2026-12-26（UTC）
任务：T-MCode-Bunny-Deep-Audit-V3
状态：第一阶段（Chief）静态源码调查完成；官方运行时未执行（环境阻塞，见 §7）。

## 1. 固定基线（五个版本来源，严禁混用）

| 角色 | 仓库 / 分支 | 固定 SHA / 版本 | 日期（UTC） | 本地快照 | 说明 |
|---|---|---|---|---|---|
| 官方最新 main（本报告“官方”） | MiniMax-AI/minimax-code / main | `83d6ef829e74471eef2ab0adfac9fad361c71967` | 2026-12-18T09:00:05Z | `/workspace/v3-src/official/minimax-code-83d6ef829e74471eef2ab0adfac9fad361c71967` | 所有“官方实际行为/行号”均指此 SHA |
| 官方最新 release | MiniMax-AI/minimax-code | `v0.8.5`（2026-12-07T17:36:05Z 发布，target_commitish=main） | — | 未单独解压 | tag 对应 commit 因 GitHub API 限流未解析，标 `UNKNOWN`；本报告不引用 release 行号 |
| 移动端产品运行时 fork 钉点 | mcode-webui/minimax-code | `97818b2890b4acae1c6bd1200a226ff506680628`（tree `5d79407f…`） | 2026-10-31T15:27:15Z | `/workspace/v3-src/fork/minimax-code-97818b2…` | 真值源 `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35`；该快照 **没有任何 bunny 文件、没有 assignment_create**（见 §6） |
| 移动端 Bunny Preview 所钉官方版本 | MiniMax-AI/minimax-code | `787f87af8420e55fb7f3c51e254db696e6eb3ab2` | 2026-12-12T12:49:07Z | 未单独解压 | `dsh-go/tooling/mobile-runtime-bundle/prepare-product.py:34` `PREVIEW_PIN`；`bunny-preview.mjs:75` 同值；移动端自研宿主代码注释称对照此版本 |
| 移动端自研宿主 / Preview 代码 | Wzdhehe/minimax-bot-android / feat/t-plugins | `bf0c346062fe278a0be7203ca86ef613ccc5e0c8` | 2026-12-26T08:13:51Z | `/workspace/v3-work` | `dsh-go/tooling/android-node-probe/bunny-*.mjs` 与 `dsh-go/runtime/minimax-bot-host/bunny-*.mjs` |

其他移动端上游：vendored Bot `MiniMax-AI/MiniMax-Code-MiniApps@0f2183f14dd8b8ebffcd08ba42ad719a53a5f5b8`（插件 0.7.18，见 `dsh-go/runtime/vendor/UPSTREAM.md`）；`bunny-plugins` 由官方 `83d6ef82` checkout 构建（`dsh-go/tooling/bunny-plugins/build.mjs:9`）。release `v0.8.5` 的 `target_commitish` 与 tag commit 未验证，不能当作官方 main 的行号依据。

“移动端行为”在本报告里指 **Bunny Preview 所代表的移动端自研实现**（因为产品 fork 钉点 97818b2 根本没有 Bunny 系统）；凡涉及产品路由的差异，会在 `04-CHIEF-GAP.md` 单独标注。

## 2. 组件地图（官方 83d6ef82）

| 层 | 模块 / 文件 | 作用 |
|---|---|---|
| 身份与资产 | `packages/local-runtime-v2/assets/agents/bunny/system-prompt.md`（630 行）、`runtime-facts.md`、`PERSONA.md`、`agent.md` | 静态 Bunny 提示词、条件段、运行纪律；`agent.md` 声明 coordination 配置 |
| 提示词装配 | `packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts`；`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/local-agent-config-builder.ts`；`environment-prompt-facts.ts` | 分层拼装系统提示词；收集环境事实；决定 memory/skills 等层是否注入 |
| 工具目录 | `packages/harness/src/agent-host/assembly/local-turn-tool-catalog.ts:518`；`local-turn-tool-authority.ts`；`packages/local-runtime/src/api/local-native-tools.ts:286`；`packages/agent-tools/src/desktop/local-assignment-tools.ts:506` | 过滤、角色裁剪、助手限制、MCP/PTC/Skill 门控，生成模型可见工具 |
| 任务编排 | `packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts`（1196 行）、`assignment-queue.ts`、`report.service.ts`（1111 行） | 创建/排队/派发/报告/重试/接手/结案 |
| 任务持久化 | `packages/local-runtime-v2/src/service/session-system/assignment-tasks/repo/`（transitions.ts 等） | 任务记录、状态迁移、verdict 字段、review 关联 |
| 协调者文本 | `packages/local-runtime-v2/src/service/coordinator-text/`（state-block.ts、events.ts、task-session.ts、initialize.ts、contracts.ts、segment-compaction.ts、emergency-rebuild.ts） | 生成 `<mcode-state>`、`<task-report>`、`<bunny-memory>`、`<bunny-handoff>`、任务执行提醒；五段式摘要标题 |
| 唤醒与静默 | `packages/harness/src/agent-host/preparation/turn-wake-reasons.ts`；`packages/harness/src/agent-host/execution/turn-state-layer/state-delta-message.ts` | 唤醒原因枚举、`<wake reasons>`、静默轮次判定 |
| 复核门控 | `packages/local-runtime-v2/src/service/assignment/verdict/`（verdict-gate.ts、verdict-wiring.ts、review-give-up.ts、verdict-wake.ts）、`review-checks/` | 独立复核任务、verdict 读取门、重试与放弃、文件级 done-check |
| 子 Agent | `packages/local-runtime-v2/src/service/agent/application/agent-profile.ts`（`BUNNY_HELPER_AGENTS`）；`assets/agents/{explore,worker,verifier}/`；`config/src/subagent-config.ts`；`subagent-concurrency-admission.ts` | helperAgents、角色工具白名单、并发上限 4、父子与禁用工具 |
| 主动工作 | `packages/local-runtime-v2/src/service/bunny/round-budget.ts`；`service/cron/`；`agent-tools/src/cron/`；`service/bunny/memory/` | 回合预算、cron/self_reminder 工具与调度、记忆 |
| 提示词快照 | `packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`（2560 行） | 固定输入下真实拼装产物：系统提示词 + 39 个工具 + 哈希 |

## 3. 从用户消息到最终答复的主链路

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant R as 会话入口 / Turn 执行器
  participant P as 准备层（提示词 + 工具目录）
  participant M as 模型（主对话）
  participant T as assignment 工具 / AssignmentService
  participant Q as 队列与任务会话
  participant W as ReportService
  participant C as 协调者主对话（下一轮）
  U->>R: 发送消息
  R->>P: 计算 wake reasons、装载历史与状态块
  P->>M: system prompt + tools + <mcode-state> + 用户消息
  M->>T: assignment_create（title/content/done_when/user_words/...）
  T->>Q: 校验、分配名额或排队、创建任务会话、投递首条指令
  Q-->>M: 返回 sessionId / 队列位置
  M-->>U: 回复（可调用 send_to_user）
  Q->>Q: 任务轮次执行
  Q->>W: 轮次结束事件（completed/failed/stopped）
  W->>W: 2 秒合批，目标空闲时投递（忙碌则等待）
  W->>C: communication 入站提交 <task-report>（wake reasons=task_report）
  C->>C: 生成完整/增量 <mcode-state>，重新装配上下文
  C->>U: 汇报（普通回复或 send_to_user）
```

### 3.1 入口与唤醒

- 主对话每一轮由事件消息唤醒；唤醒原因固定顺序：`user`、`user_answer`、`task_report`、`cron`、`self_reminder`、`background_task`、`peer`（`turn-wake-reasons.ts:17-25`）。
- 只有 `task_report|cron|self_reminder|background_task|peer` 允许静默；且必须“未消费用户输入、正常完成、无可见文本”（`turn-wake-reasons.ts:27-34`，`isSilentTurn` 约 182-199 行）。
- 任务报告以 `source: 'communication'`、`origin.assignmentReport` 提交，因此被识别为 `task_report` 唤醒（`turn-wake-reasons.ts:230-237`；`report.service.ts:925-941`）。
- 用户消息和事件消息写入规范历史；增量/完整状态块作为隐藏消息写在当轮事件消息之前（`coordinator-text/state-block.ts:1-12` 注释与实现）。

### 3.2 任务派发与执行

- `assignment_create` 由 `buildLocalAssignmentTools` 注册（`local-assignment-tools.ts:506,546`），只允许活跃 Bunny 会话调用（`requireBunny`，约 532-541 行）。
- `AssignmentService.create`（`assignment.service.ts:573`）先做幂等回放（`requestId` + caller 作 key，`create` 内 573-590 行）、写审查、模型校验、附件解析、项目与 worktree 定位，然后 `createSession`（864 行起）：创建任务会话、写入任务记录、必要时把原任务作为被接手关闭、投递首条消息或进入 `pendingStart` 队列。
- 并发上限：`MAX_ACTIVE_ASSIGNMENTS = 20`（`assignment/contracts.ts:64`），按用户（数据目录）跨所有 space 统计；满额后新任务排队，按 `queuedAt` 先进先出（`assignment-queue.ts:30-34,95-115`）。
- 任务首条消息包含 Bunny 的指令、完成标准列表和用户原话（`coordinator-text/task-session.ts:29-48`；若正文已经完整引用用户原话则不重复追加，`alreadyQuotes` 约 52-56 行）。

### 3.3 结果回传与主助手唤醒

- `ReportService` 处理每个 `completed|failed|stopped` 轮次（`report.service.ts:103-108` 常量、`capture` 725 行、`reportGate` 756 行）。
- 合批：每个目标会话一个 Batch；2 秒防抖；60 秒窗口内最多 3 次投递（`schedule` 848-863 行）。
- 目标正在运行一轮（`targetSession.status === 'started'`）时报告不入队、不打断，等待下一终态事件（`flush` 889-906 行；文件注释 3.3）。
- 投递使用 `conversation.ingress.submit({ source: 'communication', allowQueue: false, message })}`（`deliver` 930-946 行）；`compaction-active` 被拒时记为 `compacting` 并稍后重试。
- 后台救援：每 5 分钟扫描（`BACKSTOP_INTERVAL_MS`，`report.service.ts:92`），每份报告最多重试 6 次（`MAX_BACKSTOP_RETRIES`，:93）；启动时 `ready()` 恢复未报告轮次与未领取 verdict（`ready` 225-251 行）。
- 任务报告正文结构：标题/位置/sessionId、链接、发起者、状态、用户原话、完成标准、最终回复（长回复仅开头段，`REPORT_REPLY_TOKENS = 300`；纯文本结果保留到 2000 tokens）、交付物/证据/未标角色文件；末尾附 `<system-reminder>` 提示按 `<task_report>` 汇报（`coordinator-text/events.ts:22-141`）。

### 3.4 模型最终向用户汇报

- 主对话收到的不是“任务卡片 UI 事件”，而是一条真实的 `<task-report>` 入站消息 + `task_report` 唤醒原因；模型按系统提示词 `<replies>` / `<task_report>` 规则生成答复（`assets/agents/bunny/system-prompt.md` 383-528 行）。
- 回合预算：主对话工具回合计数到 3 提醒、4（复核轮）提醒、6 封锁；`assignment_create/send/summary/claim_verdict/send_to_user/remember/cron_*/self_reminder/space 写/task model set` 等不计回合（`bunny/round-budget.ts:47-74`）。
- 静默轮次：系统事件唤醒且没有可见输出时，结束事件带 `silent: true`，客户端不提醒、不标未读（`turn-wake-reasons.ts:176-199`）。

## 4. 关键数字与契约（官方）

| 项 | 值 | 证据 |
|---|---|---|
| 提示词快照工具数 | 39（固定输入：verdictGate 关、memory 关、helperAgents 开、PTC 关） | `prompt-snapshots/bunny-main-conversation.md:678` |
| 主对话系统提示词 SHA-256 | `fc134efd90a0e217f87c16600d08a3528adb6e2317b6c9d76502d1c5b8994227` | 同文件 :27 |
| 工具清单 SHA-256 | `019ebd855770672014740940ea277df7c55ab10088d23ec8095f7bae0639529e` | 同文件 :28 |
| 单用户并发执行任务 | 20 | `assignment/contracts.ts:64` |
| 报告合批延迟 / 频率 | 2 s / 60 s 内最多 3 次 | `report.service.ts:848-856` |
| 报告失败重试 | 5 分钟一次，最多 6 次（每次恢复重新计数） | `report.service.ts:92-93,331-346` |
| 复核轮固定重试上限 | 2（`MAX_REVIEW_RETRIES`） | `verdict/review-give-up.ts:26` |
| 子 Agent 单父会话并发 | 默认 4（可配置） | `config/src/subagent-config.ts:6-8`；`subagent-concurrency-admission.ts:16` |
| 主对话回合封锁 | 6 回合（3 回合提醒，复核轮 4 回合提醒） | `bunny/round-budget.ts:72-74` |
| 主对话 helperAgents 默认 | 开（`bunny.helperAgents !== false`） | `config/src/bunny-config.ts:499-505` |
| verdictGate 默认 | 关（仅显式 true 开启） | `config/src/bunny-config.ts:517-524` |
| Bunny memory 默认 | 关（仅显式 true 开启） | `config/src/bunny-config.ts:482-492` |

## 5. 提示词规则 vs 代码强制执行（摘要）

| 规则 | 提示词 | 代码强制 |
|---|---|---|
| assignment 工具只给 Bunny | 工具描述写 “Bunny only” | `requireBunny` 拒绝非活跃 Bunny 会话（`local-assignment-tools.ts:532-541`）；`COORDINATOR_ONLY_TOOL_NAMES` 在目录层剔除（`local-turn-tool-authority.ts:24-38`） |
| 主对话不直接操作浏览器/手机/Computer Use | `<who_does_it>` 提示 | `blockOperatorTools: true` + `isOperatorTool` 过滤（`bunny/agent.md:14`；`local-turn-tool-authority.ts:190-195,220-230`） |
| 子 Agent 只能用 explore/verifier | `<who_does_it>` 文案 | `restrictTaskToHelperAgents` 重写 `task` 执行器并强制 `run_in_background=false`（`local-turn-tool-authority.ts:236-258`） |
| 任务不能继续派任务或给主对话发消息 | 任务执行提醒说明 | `NESTED_TASK_REFUSAL` / `TASK_TO_COORDINATOR_REFUSAL`（`task-session.ts:146-149`）及会话发送拒绝 |
| 20 个并发上限 | 工具描述告知 | `MAX_ACTIVE_ASSIGNMENTS` + `AssignmentQueue.isFull()` |
| 任务完成需 Bunny 确认 | 提示词要求核对 | verdictGate 开启时 `verdictGateBlock` 拒绝未领取 verdict 的结案（`verdict-gate.ts:57-72`）；即使关闭，`assignment_summary` 也是主对话显式调用 |
| 回合上限 | `<dispatch>` 描述 2 轮 / 3 轮规则 | `round-budget.ts` 6 回合后拒绝工具调用 |
| 授权（外部/不可逆） | `<red_lines>` | 工具权限系统（`service/permission/`）、任务内 protected paths、computer_use grant 校验（`local-assignment-tools.ts:48-100` 等） |
| 助手只在用户明确授权时用 computer_use | 工具描述 | `requireComputerUseGrant` 校验本轮可信授权，计划/报告/后台轮不授予（`local-assignment-tools.ts:524-531,576-580`；`computer-use-grant-policy.ts`） |

## 6. 移动端版本事实（与 Chief 直接相关）

1. **产品运行时 fork 钉点 97818b2（2026-10-31）不含 Bunny**：下载并解压该 commit 的完整 `packages/` 后，`find packages -iname '*bunny*'` 为 0 项，`rg assignment_create` 无命中，`local-runtime-v2/src/service/` 下无 `bunny/`、`coordinator-text/`、`working-state/`、`memory-system/`。这与 HANDOFF 中“同步官方 83d6ef82 的模块”并存，说明移动端通过在仓库内另行镜像/自研来补 Bunny，而不是通过 fork 钉点获得官方 Bunny。
2. **移动端 Bunny 实现位于自研 Preview 栈**：`dsh-go/tooling/android-node-probe/bunny-preview.mjs`（3000+ 行）+ `bunny-actions.mjs` / `bunny-chief*.mjs` / `bunny-coordinator.mjs` / `bunny-evidence.mjs` 等，以及 `dsh-go/runtime/minimax-bot-host/bunny-*.mjs`（任务、报告、上下文、笔记等）。Preview flavor 钉官方 `787f87a`（2026-12-12），与本次官方快照 `83d6ef82`（2026-12-18）相差 6 天/若干提交；不能把 787f87a 的行为当作 83d6ef82。
3. 移动端 Preview 已实现部分 `<mcode-state>` 与 `<bunny-memory>` 标签（`bunny-chief-state.mjs:26-29`；`bunny-notes.mjs:149`），但注入位置与官方不同（状态块被拼到系统提示词，`bunny-actions.mjs:1434`；官方写进规范历史隐藏消息，`state-block.ts:1-12`）。

## 7. 证据等级与限制

- 官方部分：全部为 `STATIC`（逐行读取 83d6ef82 源码与快照）；官方 TypeScript 模块需要 workspace 依赖（`@mavis/*`、zod/typebox/drizzle 等），本快照未安装 `node_modules` 且网络装包受限，未执行官方运行时，未调用真实模型。官方行为证据等级统一记 `STATIC`；未在官方代码中直接看到的结论标 `INFERRED`/未断言。
- 移动端部分：可执行模块测试见 `13-BEHAVIOR-TESTS.md`（Node 22 + `node:sqlite`）；不调用真实模型、不读真实用户数据。
- release `v0.8.5` 的 commit 未解析，本报告不把任何行为归因到 release。
