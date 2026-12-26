# 16 — 架构图（Architecture Diagrams）

- 任务：T-MCode-Bunny-Deep-Audit-V3
- 审计日期：2026-12-27
- 官方快照：`MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（下文路径均以此快照为根）
- 移动端快照：`Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（分支 `feat/t-plugins`）
- 说明：本文件的官方侧结构来自 Stage 1–3 的静态源码对照（`STATIC`）；移动端侧结构来自源码阅读与 Stage 4 的 `EXECUTED_MOBILE` 测试（`13-BEHAVIOR-TESTS.md`）。图用于理解调用链与差异，不替代逐条差异报告中的路径/行号。

## 1. 版本与来源拓扑

```mermaid
flowchart LR
  subgraph Official["官方 MiniMax-AI/minimax-code"]
    Main["官方 main 83d6ef82<br/>2026-12-18<br/>Bunny 完整桌面栈"]
    Rel["官方 release v0.8.5<br/>commit UNKNOWN"]
  end
  subgraph Pins["移动端钉住的上游"]
    Fork["fork mcode-webui/minimax-code<br/>97818b2890<br/>upstream-runtime-pin.mjs<br/>无 Bunny 文件"]
    Preview["Preview 打包官方快照<br/>787f87af8420<br/>9 处上下文核心与官方 main 相同"]
  end
  subgraph Mobile["移动端自研宿主 Wzdhehe/minimax-bot-android@bf0c3460"]
    Host["Node runtime<br/>dsh-go/runtime/minimax-bot-host/bunny-*.mjs"]
    Probe["android-node-probe<br/>bunny-*.mjs"]
    Flutter["Flutter / Kotlin 宿主<br/>Preview、通知、审批卡、本地任务"]
  end
  Main -. "静态对照基线" .-> Audit["审计结论：47 项差异<br/>证据全为 STATIC"]
  Rel -. "版本仅记录 tag" .-> Audit
  Fork --> Host
  Preview -. "Preview 使用自研栈<br/>而非官方 main 栈" .-> Host
  Host --> Flutter
  Probe --> Flutter
  Host --> Audit
```

## 2. 官方 Bunny 三大系统架构（main 83d6ef82，STATIC）

```mermaid
flowchart TB
  User["用户消息 / cron / peer / task report"] --> Turn["Local Runtime V2 Turn System<br/>local-runtime-v2/src/service/turn-system"]

  subgraph Prep["Preparation 层（packages/harness/src/agent-host）"]
    Compose["composeSystemPromptSections<br/>层 1-8：静态提示词 / runtime facts / env facts / state / tools / skills / helper / memory"]
    Env["environmentPromptFacts<br/>environment-prompt-facts.ts:58-78"]
    StateBlock["coordinator-text/state-block.ts<br/>时间、任务行、账本、记忆、简报（隐藏消息 full/delta）"]
    Wake["turn-wake-reasons.ts<br/>7 类 wake reason 写隐藏行"]
    Catalog["local-turn-tool-catalog.ts<br/>buildLocalTurnToolCatalog:518"]
    Auth["local-turn-tool-authority.ts<br/>COORDINATOR_ONLY / DROPPED / HIDDEN / restrictTask"]
    Prefix["prefix-freeze.ts<br/>FrozenTurnPrefixes.apply"]
  end

  User --> Turn --> Compose
  Turn --> Wake
  Turn --> StateBlock
  Compose --> Env
  Compose --> Catalog --> Auth
  Compose --> Prefix

  subgraph Assign["Assignment 服务（local-runtime-v2/src/service/assignment）"]
    Queue["assignment-queue.ts<br/>MAX_ACTIVE_ASSIGNMENTS=20"]
    Report["orchestration/report.service.ts<br/>reportGate / schedule / flush / deliver"]
    Verdict["verdict/verdict-gate.ts<br/>默认关闭；关闭时拒绝 review_of"]
  end

  subgraph Exec["执行（packages/agent-core/src/pi-turn-runner）"]
    Outbound["outbound-message-normalizer.ts<br/>thinking 三档 / 媒体降级 / 孤立 toolResult"]
    Runner["pi turn runner"]
  end

  subgraph Compact["分段压缩（turn-system/compaction/segment）"]
    Coord["coordinator/coordinator.ts<br/>afterTurn / beforeLlm / commitReadyAtTurnStart"]
    Bg["coordinator/background.ts<br/>soft_line / model_switch / tool_result_watermark"]
    Dec["request-decision.ts<br/>hard_line / mid_turn_hard_line / overInputLimit"]
    Parser["algorithm/output-parser.ts<br/>五段标题 + ledger_delta + media_descriptions"]
    Retain["algorithm/retention.ts + handoff-header.ts<br/>交接头 + 保留旧原话/最后回复"]
    Rebuild["algorithm/segment-rebuild.ts<br/>composeSegmentReplacement 真实替换前缀"]
  end

  subgraph Memory["Memory（STATIC）"]
    BunnyMem["service/bunny/memory/*<br/>remember 工具 + 空闲 30 分钟 lint + 每日整理"]
    MemV2["service/memory-system/*<br/>默认关闭；未找到应用层调用者 = UNKNOWN/MISSING 边界"]
    Working["service/working-state/*<br/>账本条目 add/update/close/confirm/expire"]
    Media["conversation-search/media-descriptions.ts<br/>媒体描述（v8 表）"]
    Search["session-system/messages/search-index/*<br/>FTS5 + BM25 + 30 天半衰期"]
  end

  Turn --> Assign
  Report --> Wake
  Assign --> Queue
  Assign --> Verdict
  Compose --> Outbound --> Runner
  Turn --> Compact
  Compact --> Coord
  Coord --> Bg
  Coord --> Dec
  Coord --> Parser --> Retain --> Rebuild
  Turn --> Memory
  Working --> StateBlock
  Memory --> Compose
  Rebuild --> Turn
```

关键源码位置（静态）：`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:92-93,756,848-863,889-897,930`；`packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/{coordinator.ts:134-171,211-248; background.ts:23,64-138; request-decision.ts:33-36,73-247; commit.ts:69-136}`；`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts:34-170`；`packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts:21-55,55-113,166-228,242-290,292-447`；`packages/local-runtime-v2/src/service/coordinator-text/state-block.ts:1-12,225-351`。

## 3. 移动端 Bunny 架构（bf0c3460，含 Stage 4 实测路径）

```mermaid
flowchart TB
  subgraph Android["Android 宿主层（既有产品代码，不在本审计修改范围）"]
    UI["主聊 / 任务列表 / 审批卡 / 本地通知"]
    Flutter["Flutter + Kotlin 桥"]
    Store["runtime-state.sqlite 主库 + 官方 bunny.sqlite"]
  end

  subgraph Probe["dsh-go/tooling/android-node-probe"]
    Preview["bunny-preview.mjs<br/>主流程接线 / chiefWake / fresh 重置"]
    Actions["bunny-actions.mjs<br/>buildSystem / payload / 工具面 / 预算接线"]
    Chief["bunny-chief.mjs<br/>chiefTools:20-42 / invoke:49-160"]
    Harness["bunny-harness.mjs<br/>compactSteps / executionWindow"]
    ProbeMods["bunny-chief-wake / autonomy / evidence / verdict / delivery / coordinator"]
  end

  subgraph Runtime["dsh-go/runtime/minimax-bot-host"]
    Reports["bunny-task-reports.mjs<br/>createBunnyTaskReports / createReportWake / selectReportContext"]
    Sched["bunny-task-scheduler.mjs<br/>append / recover / kick / TASK_STATES"]
    Workbench["bunny-workbench.mjs<br/>createIndependentReview / followupLedger 调用"]
    Context["bunny-context-compaction.mjs<br/>createContextCompactor / planSegmentCompaction / parseCompactionOutput"]
    StoreCtx["bunny-context-store.mjs<br/>commitCompaction CAS + checkpoint"]
    Budget["bunny-context-budget.mjs<br/>computeContextBudget / usage anchor / trimOldestTurn / omitOldestLargeToolOutput"]
    Exec["bunny-text-executor.mjs<br/>delta / payload / extractTurns / run"]
    Notes["bunny-notes / maintenance / preferences"]
    Child["bunny-child-sessions / bunny-subagents"]
    Briefs["bunny-briefs / bunny-brief-rank / bunny-event-digest"]
    History["bunny-history.mjs<br/>线性子串搜索（未接 FTS）"]
    MMX["bunny-mmx.mjs / bunny-attachments.mjs"]
  end

  UI --> Flutter --> Preview
  Preview --> Chief
  Preview --> Actions
  Preview --> ProbeMods
  Preview --> Reports
  Preview --> Sched
  Preview --> Workbench
  Preview --> Context
  Preview --> Notes
  Preview --> Child
  Preview --> Briefs
  Preview --> MMX
  Chief --> Sched
  Chief --> Reports
  Sched --> Store
  Context --> StoreCtx --> Store
  Context --> Budget
  Exec --> Budget
  Actions --> Exec
  Actions --> Budget
  Harness --> Exec
  Reports --> Store
  Notes --> Store
  Child --> Store
  Briefs --> Store
  History --> Store
  ProbeMods --> Chief
  Store --> Flutter
```

移动端关键源码（本审计核验/测试执行）：`bunny-task-reports.mjs:133,207,254,511`；`bunny-workbench.mjs:117,281`；`bunny-context-compaction.mjs:12-37,57-276,317-332,397-510,530-810`；`bunny-context-store.mjs:60-108,208-360`；`bunny-context-budget.mjs:12-24,48-142,183-260,354,371,433,455`；`bunny-notes.mjs:9-23,38-160`；`bunny-maintenance.mjs:4,77`；`bunny-child-sessions.mjs:16-54`；`bunny-subagents.mjs:29-135`；`bunny-harness.mjs:221-309`；`bunny-chief.mjs:20-42,49-160`。

## 4. 时序图：官方任务完成后主助手主动汇报（STATIC）

```mermaid
sequenceDiagram
  autonumber
  participant Sub as 子任务会话
  participant Assign as assignment / report.service.ts
  participant Msg as 消息仓库
  participant Wake as turn-wake-reasons + state-block
  participant Main as 主助手模型
  participant UI as 用户界面

  Sub->>Assign: 任务终态 completed/failed/stopped
  Assign->>Assign: reportGate 生成报告（用户原话/完成标准/交付物/证据）
  Assign->>Msg: 写规范历史报告消息
  Assign->>Wake: 入队/标记待投递（schedule/flush）
  Wake->>Msg: 写隐藏 wake 行（report 类 reason）
  Wake->>Main: 下一次主助手 Turn
  Main->>Msg: send_to_user 口头汇报（可多条，end_turn）
  Main->>Assign: assignment_summary 确认验收（受 verdict gate 约束）
  Msg->>UI: 报告消息 + 主助手口头回复
```

注：官方 report.service.ts 中的 `backstop 92-93`、`reportGate 756`、`schedule 848-863`、`flush 889-897`、`deliver 930` 与 `turn-wake-reasons.ts:16-42,176-182,200-213` 为静态依据；模型调用与 UI 展示未执行。

## 5. 时序图：移动端任务完成后主动汇报（EXECUTED_MOBILE，T01/T02）

```mermaid
sequenceDiagram
  autonumber
  participant Sched as bunny-task-scheduler
  participant Rep as createBunnyTaskReports
  participant MainMsg as 主聊天消息（postMessage）
  participant RW as createReportWake
  participant CW as createChiefWake
  participant Model as 本地模拟模型 summarize/assess
  participant Store as SQLite 内存或临时库

  Sched->>Rep: deliver(task 终态 + events)
  Rep->>Rep: buildBunnyTaskReport 生成报告文本
  Rep->>MainMsg: 写报告消息（返回 messageId）
  Rep->>Store: 写 bunny_task_reports（delivered_at_ms 等）
  Rep->>RW: onDelivered 入队
  RW->>Store: claim bunny_report_replies（INSERT OR IGNORE）
  RW->>Model: summarize（同一主会话；忙/失败走兜底）
  Model-->>RW: 口头汇报文本
  RW->>Store: 保存 reply（UPDATE bunny_report_replies）
  RW->>MainMsg: 投递主助手回复（经调用方 postMessage 端口）
  Note over CW,Store: 同组两份报告同时到达时<br/>createChiefWake 合并为一次 assess，<br/>合并结论存于最后一个 reportKey；<br/>两份报告标记 model_delivered（T02）
```

实测覆盖：T01（2 用例，报告写入/一次唤醒/失败兜底）、T02（2 用例，合并汇总与模型不可用降级）。边界：锁/进程外投递为替身。

## 6. 时序图：官方分段压缩生命周期（STATIC）

```mermaid
sequenceDiagram
  autonumber
  participant Turn as Turn 系统
  participant Bg as segment/coordinator/background.ts
  participant Dec as request-decision.ts
  participant Model as 摘要模型
  participant Parser as algorithm/output-parser.ts
  participant Commit as coordinator/commit.ts
  participant Msg as 消息仓库
  participant Rebuild as segment-rebuild.ts

  Turn->>Bg: afterTurn
  Bg->>Bg: 量测 soft_line / model_switch / tool_result_watermark
  Bg->>Dec: beforeLlm / overHardLine / overInputLimit 决策
  Dec-->>Bg: 允许或拒绝（含 120s/180s 冷却）
  Bg->>Model: 请求 checkpoint（协议文本 + 历史）
  Model-->>Parser: 五段逐字标题 + ledger_delta + media_descriptions
  Parser-->>Commit: 严格解析结果（失败不提交）
  Commit->>Msg: 事务提交交接头 + 媒体描述 + 账本 delta
  Note over Turn,Commit: 下一 Turn 开始：commitReadyAtTurnStart
  Turn->>Commit: beginTurn
  Commit->>Rebuild: composeSegmentReplacement（compactionSummary 交接头 + 保留文本）
  Rebuild->>Msg: 以新前缀替换历史前缀（covered 之后原样）
  Commit-->>Turn: 提交失败保留 pending，下次再试
```

静态依据：`coordinator.ts:134-171,211-248`；`background.ts:23,64-138,218-224`；`request-decision.ts:33-36,73-247`；`commit.ts:69-136`；`segment-rebuild.ts:167-209,217`；`output-parser.ts:21-45,54-120,127-245`。

## 7. 时序图：移动端压缩、取消与进程终止（EXECUTED_MOBILE，T08/T09/T12/T14/T15）

```mermaid
sequenceDiagram
  autonumber
  participant Exec as bunny-text-executor / preview
  participant Comp as createContextCompactor
  participant Store as createContextStore（SQLite）
  participant Sum as requestSummary（本地模拟模型）

  Exec->>Comp: prepareTurn(sessionId, model, turns, latestUser, signal)
  Comp->>Comp: planSegmentCompaction（不切断工具配对）
  alt plan 不可行
    Comp-->>Exec: not_feasible / summary_input_too_large（不调用模型）
  else 可后台压缩（estimated ≤ availableInputTokens）
    Comp->>Sum: requestSummary（带旧摘要 + active notes 控制消息）
    alt 正常返回
      Sum-->>Comp: 五段摘要 + ledger_delta
      Comp->>Store: commitCompaction（CAS：expectedVersion + expectedCutoffMsgId）
      Store->>Store: 单事务写 summaries/notes/generations + checkpoint（digest）
      Store-->>Comp: committed / conflict
      Comp-->>Exec: scheduled / committed（后续 Turn 用新 cutoff）
    else abort / turn closed
      Comp->>Sum: abort signal
      Sum-->>Comp: 迟到输出（被丢弃）
      Comp-->>Exec: 不提交、旧摘要与账本保留、不自动重试
    else 子进程被 SIGKILL
      Note over Store: SQLite 事务未提交则无部分状态<br/>integrity_check=ok（T15）
      Store-->>Store: 重启 getSummary 读已提交 checkpoint
      Store-->>Store: 派生行被篡改时由 checkpoint 修复（calls=0）
    end
  else 超过 availableInputTokens
    Comp->>Comp: 同步硬上限循环（最多 8 次），全部失败则回退原始 turns
  end
```

实测覆盖：T08/T09（增量账本与多次压缩）、T12（预算不足不调用模型）、T14（取消丢弃迟到输出、预取消 `bunny_turn_closed`）、T15（真实子进程 SIGKILL 后重启复用与 checkpoint 自愈）。

## 8. 状态图：官方 Assignment 状态集合（STATIC）

```mermaid
stateDiagram-v2
  [*] --> queued: assignment_create 创建
  queued --> running: 获得并发槽位（官方上限 20）
  running --> waiting_approval: 需要用户审批（不占槽）
  running --> waiting_answer: 需要用户回答（不占槽）
  waiting_approval --> running: 批准
  waiting_answer --> running: 回答
  waiting_approval --> failed: 审批过期/拒绝
  waiting_answer --> stopped: 用户停止
  running --> completed: 轮次完成
  running --> failed: 失败
  running --> stopped: 停止或中断
  completed --> review_failed: Bunny 对完成轮次的复核重试后仍未完成
  stopped --> queued: assignment_send 重新追加
  completed --> queued: 重新打开继续（见 C-G16/C-G05 说明）
  failed --> queued: 审批后的原地恢复（移动端 T05 对照）
  completed --> [*]: assignment_summary 验收结案
  failed --> [*]: 取消
  stopped --> [*]: 取消
```

说明：状态集合来自官方 `packages/local-runtime-v2/src/service/assignment/contracts.ts:33-42`（`AssignmentState = AssignmentReportState | queued | running | review_failed`）与 `packages/shared/src/bunny-task-report.ts:24-27`（`REPORT_STATES = completed, failed, stopped, waiting_approval, waiting_answer`）；`EXECUTING_ASSIGNMENT_STATES = {queued,running}`、`ATTENTION_ASSIGNMENT_STATES = {waiting_approval,waiting_answer,failed,review_failed}`。**转移箭头是 Stage 1 文档归纳的示意，未经官方运行时执行验证**；移动端实际状态见下一节（已由测试部分覆盖）。

## 9. 状态图：移动端 TASK_STATES（源码 + EXECUTED_MOBILE）

```mermaid
stateDiagram-v2
  [*] --> queued: append/创建
  queued --> running: kick 启动轮次
  running --> completed: 轮次完成
  running --> failed: 失败（如 bunny_task_interrupted）
  running --> stopped: 停止当前轮并清排队
  running --> waiting_approval: 请求权限
  running --> waiting_answer: 向用户提问
  waiting_approval --> running: 批准
  waiting_approval --> failed: permission_expired
  waiting_answer --> running: 回答
  waiting_answer --> stopped: 停止
  failed --> queued: 追加新指令
  stopped --> queued: 追加新指令
  completed --> queued: 追加新指令重新打开
  running --> cancelled: 永久取消
  queued --> cancelled: 永久取消
  completed --> [*]: assignment_summary 验收
  cancelled --> [*]
```

说明：状态常量来自 `bunny-task-scheduler.mjs:39-48`（`queued, running, waiting_approval, waiting_answer, completed, failed, stopped, cancelled`）；T04 覆盖 append 幂等/排队/重开已完成任务；T05 覆盖运行中→interrupted（`failed`）与不重放；T07 覆盖删除历史后旧 generation 的写入冲突；T18 覆盖子任务中断标 `interrupted` 与 round `lost`。permission_expired 行为见 `bunny-task-scheduler.mjs:618-619`。

## 10. 状态图：移动端上下文摘要与 checkpoint

```mermaid
stateDiagram-v2
  [*] --> no_summary
  no_summary --> scheduled: prepareTurn 超触发线且 <= availableInput
  no_summary --> committed: 同步硬上限路径成功
  scheduled --> inflight: 后台摘要请求发出
  inflight --> committed: 解析成功 + commitCompaction CAS 通过
  inflight --> idle_keep_old: abort / turn closed（丢弃迟到输出）
  inflight --> failed_no_state: 模型失败/解析失败（旧摘要保留）
  committed --> committed: 下一次压缩 CAS 推进 version/cutoff
  committed --> invalidated: invalidateHistory（generation+1，清派生）
  invalidated --> no_summary: 新 generation 重新开始
  idle_keep_old --> scheduled: 下一次正常请求重新调度
  failed_no_state --> scheduled: 下一次正常请求重试
  committed --> recovered: getSummary 发现 digest 不匹配
  recovered --> committed: 从 bunny_context_checkpoints 修复（不调用模型）
```

说明：对应 `bunny-context-store.mjs:60-108,208-360` 与 `bunny-context-compaction.mjs:530-810`；T07/T08/T09/T12/T14/T15 覆盖。图中 `scheduled/inflight` 为测试与代码语义的描述，不是数据库列值。

## 11. ER 图：官方记忆/账本相关表（STATIC）

```mermaid
erDiagram
  local_runtime_task_spaces {
    TEXT id PK
    TEXT name
    TEXT context_json
  }
  local_runtime_task_space_sessions {
    TEXT session_id PK
    TEXT space_id FK
    INTEGER created_at_ms
  }
  local_runtime_working_state_entries {
    TEXT id PK
    TEXT kind "correction|constraint|open_question|context_gap"
    TEXT scope "global 或 space:id（仅 context_gap）"
    TEXT status "active|superseded|done"
    TEXT text
    INTEGER expires_at_ms
    INTEGER closed_at_ms
    TEXT close_reason
    TEXT source_message_id
  }
  local_runtime_working_state_events {
    INTEGER seq PK
    TEXT entry_id FK
    TEXT action "add|supersede|close|expire|confirm"
    TEXT actor
    TEXT operation_id
    INTEGER created_at_ms
  }
  local_runtime_bunny_memory_cursors {
    TEXT session_id PK
    INTEGER through_row_id
    INTEGER updated_at_ms
  }
  local_runtime_bunny_media_descriptions {
    TEXT session_id PK
    TEXT message_id PK
    TEXT asset_id PK
    TEXT description
    INTEGER seen
    TEXT compaction_id
  }
  local_runtime_bunny_delivery_baseline {
    TEXT session_id PK
    TEXT entry_key PK
    TEXT delivered_state
    INTEGER updated_at_ms
  }
  local_runtime_message_search_docs {
    INTEGER message_row_id PK
    TEXT session_id
    TEXT part
  }
  local_runtime_message_search_fts {
    INTEGER message_row_id
    TEXT content
  }
  local_runtime_artifact_library {
    TEXT id PK
    TEXT space_id FK
  }

  local_runtime_task_spaces ||--o{ local_runtime_task_space_sessions : "space_id CASCADE"
  local_runtime_task_spaces ||--o{ local_runtime_working_state_entries : "scope = space:id"
  local_runtime_task_spaces ||--o{ local_runtime_artifact_library : "space_id"
  local_runtime_working_state_entries ||--o{ local_runtime_working_state_events : "entry_id"
  local_runtime_task_spaces ||--o{ local_runtime_message_search_docs : "space_id logical"
  local_runtime_message_search_docs ||--o{ local_runtime_message_search_fts : "search docs"
```

来源：`packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts`（v1/v3/v6/v8/v20）与 `07-MEMORY-DATABASE.md` §1–§3。字段列表是审计文档归纳的**主要字段**，不是完整 DDL；Memory V2 的独立表（`sessions/<id>.md` 相关）官方默认关闭且未找到应用层调用者，未画入。

## 12. ER 图：移动端主要表（源码 + EXECUTED_MOBILE）

```mermaid
erDiagram
  bunny_context_summaries {
    TEXT session_id PK
    INTEGER version
    TEXT cutoff_msg_id
    TEXT cutoff_turn_id
    TEXT covered_turns_json
    TEXT summary_text
    TEXT source_fingerprint
    TEXT summary_model
    INTEGER summary_budget_tokens
    INTEGER created_at_ms
    INTEGER updated_at_ms
  }
  bunny_context_notes {
    TEXT id PK
    TEXT session_id
    TEXT kind
    TEXT text
    TEXT status
    TEXT source_msg_ids_json
    INTEGER created_at_ms
    INTEGER updated_at_ms
    INTEGER closed_at_ms
    TEXT close_reason
    TEXT close_note
  }
  bunny_context_generations {
    TEXT session_id PK
    INTEGER generation
  }
  bunny_context_checkpoints {
    TEXT session_id PK
    INTEGER generation
    INTEGER version
    TEXT digest
    TEXT payload
  }
  bunny_mobile_notes {
    INTEGER singleton PK
    INTEGER version
    TEXT data
  }
  bunny_task_runtime {
    TEXT session_id PK
    TEXT state
    TEXT error
    TEXT turn_id
    TEXT request_id
    INTEGER input_id
    INTEGER updated_at_ms
  }
  bunny_task_inputs {
    INTEGER input_id PK
    TEXT session_id
    TEXT kind "append|answer|permission"
    TEXT content
    TEXT state
    TEXT queue_request_id
    TEXT turn_id
  }
  bunny_task_requests {
    TEXT request_id PK
    TEXT session_id
    TEXT kind
    TEXT status
    TEXT turn_id
    TEXT message_id
    TEXT payload_json
  }
  bunny_task_reports {
    TEXT report_key PK
    TEXT session_id
    TEXT main_session_id
    TEXT dedupe_key
    TEXT message_id
    TEXT turn_id
    TEXT state
    TEXT title
    TEXT text
    TEXT meta_json
    INTEGER artifact_count
    INTEGER created_at_ms
    INTEGER delivered_at_ms
  }
  bunny_report_replies {
    TEXT main_id PK
    TEXT report_key PK
    TEXT reply
  }
  bunny_child_context {
    TEXT id PK
    TEXT owner
    TEXT project
    INTEGER epoch
    TEXT role
    INTEGER web
    INTEGER revision
    TEXT pairs
    TEXT output
    INTEGER cursor
  }
  bunny_child_rounds {
    TEXT id PK
    TEXT owner
    TEXT project
    INTEGER epoch
    TEXT role
    TEXT lineage
    TEXT status
    INTEGER announced
  }
  bunny_children {
    TEXT id PK
    TEXT session_id
    TEXT turn_id
    TEXT status
    TEXT detail
  }
  bunny_workbench {
    INTEGER singleton PK
    TEXT selected
    INTEGER slots
    INTEGER auto_review
    INTEGER auto_rework
    INTEGER auto_wake
    INTEGER child_limit
    INTEGER revision
  }

  bunny_context_summaries ||--o{ bunny_context_notes : "session_id"
  bunny_context_summaries ||--o{ bunny_context_generations : "session_id"
  bunny_context_summaries ||--o{ bunny_context_checkpoints : "session_id"
  bunny_task_runtime ||--o{ bunny_task_inputs : "session_id"
  bunny_task_runtime ||--o{ bunny_task_requests : "session_id"
  bunny_task_reports ||--o{ bunny_report_replies : "report_key"
  bunny_child_context ||--o{ bunny_child_rounds : "id"
  bunny_child_context ||--o{ bunny_children : "id 对应 task_id 记录"
```

来源：`bunny-context-store.mjs:60-95`、`bunny-notes.mjs:38-40`、`bunny-task-scheduler.mjs:35-37,87-128`、`bunny-task-reports.mjs:19,235-250,512-514`、`bunny-child-sessions.mjs:16-20`、`bunny-child-journal.mjs:5-17`、`bunny-subagents.mjs:9-12`、`bunny-workbench.mjs:7-21`。关系箭头为逻辑关系（非必有物理外键）；删除历史时 `invalidateHistory` 会清 `bunny_context_summaries`/`bunny_context_notes`/`bunny_context_checkpoints` 与 child 表，但保留 `bunny_mobile_notes`（T07 实测）。

## 13. 图例与证据边界

| 项 | 说明 |
|---|---|
| 实线箭头 | 源码中确认的直接调用或数据流（移动端）或静态归纳的调用（官方） |
| 虚线箭头 | 版本归属/对照关系，或未经执行验证的关联 |
| `STATIC` | 官方侧全部图形均为静态源码对照，未执行官方 TypeScript |
| `EXECUTED_MOBILE` | 移动端流程中标注 Txx 的部分由 `13-BEHAVIOR-TESTS.md` 的真实模块测试覆盖 |
| UNKNOWN | 官方 `space-tidy.service.ts` 内部、`compact-context.ts` 内部等未画入或保持未知 |
