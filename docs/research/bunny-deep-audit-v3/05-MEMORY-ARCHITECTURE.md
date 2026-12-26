# 05 · Memory 长期记忆架构（阶段二 M01–M04 / M06–M08 / M10）

> 任务：T-MCode-Bunny-Deep-Audit-V3 · 阶段二 Memory
> 审计日期：2026-12-27
> 本文覆盖 M01 记忆类型、M02 记忆提取、M03 写入与更新、M04 记忆检索、M06 Space/Project、M07 媒体记忆、M08 删除与隐私、M10 移动端对照；M05 工作账本见 `06-WORK-LEDGER.md`，M09 数据库结构见 `07-MEMORY-DATABASE.md`，差异报告见 `08-MEMORY-GAP.md`。

## 0. 基线（严禁混用）

| 来源 | 仓库 | SHA / Tag | 说明 |
|---|---|---|---|
| 官方 main | MiniMax-AI/minimax-code | `83d6ef829e74471eef2ab0adfac9fad361c71967`（2026-12-18T09:00:05Z） | 本文所有“官方”结论的来源 |
| 官方最新 release | MiniMax-AI/minimax-code | `v0.8.5`（2026-12-07T17:36:05Z），commit 未解析 = UNKNOWN | 未在本文做任何外推 |
| 移动端 HEAD | Wzdhehe/minimax-bot-android | `bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（分支 feat/t-plugins，2026-12-26T08:13:51Z） | 本文所有“移动端”结论的来源 |
| 移动端产品 fork pin | mcode-webui/minimax-code | `97818b2890b4acae1c6bd1200a226ff506680628`（2026-10-31） | 快照中无任何 bunny 文件、无 memory-system 目录、无 message-search 迁移 |
| 移动端 Preview 所钉官方 | MiniMax-AI/minimax-code | `787f87af8420e55fb7f3c51e254db696e6eb3ab2`（2026-12-12） | 见 `bunny-preview.mjs:75`、`prepare-product.py:34` |
| 移动端自研宿主 | 同移动端 HEAD | — | `dsh-go/runtime/minimax-bot-host/bunny-*.mjs` 与 `dsh-go/tooling/android-node-probe/bunny-*.mjs` |

证据等级：本文官方部分全部为 `STATIC`（官方 TypeScript workspace 不可运行，见 `13-BEHAVIOR-TESTS.md`）；移动端部分未在本阶段执行行为测试，同样标 `STATIC`，可执行测试留到第四阶段 T06/T07/T08。

**移动端封装层（重要，先于一切对照）**：移动端通过原生 bundle 编译了官方 **787f87a（Preview pin）** 的 125 个 `.ts` 文件，清单与逐文件 sha256 在 `dsh-go/tooling/android-node-probe/test-bunny-store.mjs`（inputs 114-156 行区间）。其中与记忆相关的包括 `infra/db/bunny-store-open.ts`、`bunny-store-migrations.ts`、`schema/bunny-store.ts`、`migrate.ts`、`service/bunny/orchestration/workline.service.ts`、`service/bunny/orchestration/bunny.service.ts`、`service/bunny/initialize.ts`、`service/bunny/memory/disk-layout.ts`、`service/session-system/files/library/space-context.ts`、`packages/config/src/bunny-config.ts`。**未打包** `service/working-state/*`、`service/bunny/memory/` 除 `disk-layout.ts` 外的文件、`service/memory-system/*`（对清单 `rg "working-state"` 零命中，`service/bunny/memory/` 仅 `disk-layout.ts` 一条）。
后果：移动端产品运行时会创建官方 Bunny 独立库 `bunny.sqlite` 并跑官方 v1–v20 存储迁移（`bunny/memory` 目录也在打开后存在，见 `test-bunny-store.mjs:377`），所以 `local_runtime_task_spaces`、`local_runtime_working_state_entries/_events`、`local_runtime_bunny_memory_cursors` 等表在移动端**存在**；但**官方的工作账本服务、Bunny 记忆服务、Memory V2 不在移动端运行时里**（全仓非文档代码 `rg "working_state"` 仅命中本次审计脚本；`rg "loadSummaryForNewTurn|initializeMemorySystem|memory_summary.md|local_runtime_v2_memory"` 零命中）。移动端实际起作用的记忆/账本/搜索/简报/上下文存储是自研 `bunny-*.mjs` 层（§7）。因此下文的“移动端”默认指**自研层 + 被 bundle 的官方 store 表结构**，不把“表存在”当作“能力已接线”。

## 1. 总览：官方同时存在三套“记忆”机制

官方代码里“记忆”不是一套系统，而是**四个并行子系统 + 两个附属索引**，各自开关、各自存储、各自注入点：

| 子系统 | 代码目录 | 开关 | 存储 | 注入方式 | 本文 |
|---|---|---|---|---|---|
| A. Bunny 记忆（v1，文件型） | `packages/local-runtime-v2/src/service/bunny/memory/` | `bunny.memory.enabled === true`（`shared/src/bunny-config.ts` 的 `isBunnyMemoryEnabledInConfig`，482-491） | Bunny 独立库游标 + `memory/` 目录文件（`memory/memory.md`、`daily/`、`forgotten.md`、`archived.md`） | `memoryPrompt` 在 Turn 结束时渲染成系统提示记忆块；`remember` 工具 | §2 |
| B. Memory V2（通用记忆 2.0） | `packages/local-runtime-v2/src/service/memory-system/` | `memory.v2.enabled`（默认 false，`memory-config.ts:112-137`）且各能力子开关 | 大库 4 张 `local_runtime_v2_memory_*` 表 + 作用域目录文件（`MEMORY.md`、`memory_summary.md`、`sessions/<id>.md`、`extensions/ad_hoc/notes/`） | `RecallService.loadSummaryForNewTurn` 读 `memory_summary.md`（首行须为 `v2`）供注入 | §3 |
| C. 工作状态账本（近期约定） | `packages/local-runtime-v2/src/service/working-state/` | 无独立开关，随 Bunny 装配 | Bunny 独立库 `local_runtime_working_state_entries` / `_events` | `working_state` 工具 + 每轮增量注入（`renderWorkingStateDelta` / `renderHeader`） | `06-WORK-LEDGER.md` |
| D. 历史聊天检索 | `service/session-system/messages/search-index/` + `service/bunny/conversation-search/` | 随 Bunny 主对话工具目录 | 大库 `local_runtime_message_search_docs` / `_state` / `_fts` | 模型主动调用 `conversation_search` / `conversation_read` | §4.4 |
| 附属 1：媒体描述 | schema `bunny-store.ts:336` `local_runtime_bunny_media_descriptions` + `conversation-search/media-descriptions.ts` | 随分段压缩 | Bunny 独立库 | 先附在搜索索引的附件行；再参与压缩（Stage 3） | §6 |
| 附属 2：空间 context.md | `service/bunny/space-tidy.service.ts`、`local_runtime_task_spaces.context_json`、`local_runtime_artifact_library` | 随空间 | Bunny 独立库 | 空间提示块 | §5 |

```mermaid
flowchart LR
  U[用户消息 Turn] --> P[系统提示装配]
  P --> M1["A: memoryPrompt<br/>memoryPrompt 末尾渲染<br/>isBunnyMemoryEnabledInConfig"]
  P --> M2["B: RecallService.loadSummaryForNewTurn<br/>memory_summary.md 首行 v2"]
  P --> M3["C: working-state 增量<br/>local_runtime_working_state_*"]
  P --> M4["F: 空间 context.md 摘要<br/>任务空间与事项"]
  T[工具层] --> R["remember 工具<br/>仅 A"]
  T --> W["working_state 工具<br/>C"]
  T --> S["conversation_search / read<br/>D: FTS5 + BM25"]
  T --> N["memory-v2 文件工具<br/>仅 B 启用时"]
  T --> L["bunny_task_space_context_read/write<br/>F / C context_gap"]
  BG[后台] --> TR["Bunny 记忆定时器 bunny.memory.idle<br/>30 分钟空闲后 lint()"]
  BG --> RC["Memory V2 Reconciler<br/>capture → consolidate"]
  BG --> MC["Bunny 主对话空闲维护<br/>（移动端自研，官方无对应）"]
  TR --> A1[(bunny 独立库<br/>memory_cursors)]
  TR --> A2[(memory/ 目录)]
  RC --> B1[(local_runtime_v2_memory_*)]
  RC --> B2[(作用域目录文件)]
```

**关键边界（防误读）**：

1. A 与 B 是**并存且独立**的两套：提示词里 A 的块叫“Bunny 记得的事”，B 的摘要是 `memory_summary.md`，两套的开关、表、文件目录、触发条件都不同（`bunny-config.ts:482-491` vs `memory-config.ts:112-137`）。
2. 在官方 main 快照 `83d6ef82` 中，**未发现** `initializeMemorySystem` 或 `loadSummaryForNewTurn` 的调用者（对 `packages/` 全树 `rg -n "loadSummaryForNewTurn|initializeMemorySystem"` 只命中 `memory-system/` 自身与 `contracts.ts` 接口声明）。`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md` 的开关快照为 memory **off**。因此：B 的“存在”有源码与迁移为证，但“在本快照的应用装配中是否被接线”= **未发现调用者**，不是“不存在”，也不是“已生效”。
3. 官方代码里**没有任何 embedding / 向量 / pgvector 依赖或调用**（对 `memory-system`、`bunny/memory`、`working-state` 与相关 schema 全目录 `rg -n -i "embedding|\bvector\b|pgvector"` 零命中）。检索全部是：文件全文读取、SQLite FTS5 + BM25、时间加权、正则/关键词匹配。**禁止**在后续文档中把官方记忆描述为向量检索或 RAG。

## 2. A：官方 Bunny 自有记忆（v1，文件型）

### 2.1 M01 类型与数据结构

`service/bunny/memory/contracts.ts`：

| 符号 | 行 | 结构 |
|---|---|---|
| `MEMORY_TYPES` | 3 | `['画像','倾向','做法','去处']` 四类 |
| `MemoryEntry` | 6-20 | 编号 `m-<n>`（保留前缀 `memory-format.md`）、type、content、example、basis（`用户原话`/`用户确认`/`AI 推断`）、status（`有效`/`待整理`/`待确认`）、sources（`(会话,消息)`）、更新日 |
| `ForgottenMemory` | 21-26 | `{id, content, sources, deletedOn}`，写入 `forgotten.md`，供模型知道“用户删过什么” |
| `RememberInput` | 27-35 | `action: add|update|forget`、`entry_id: ^m-[0-9]+$`、type、content ≤2000、example ≤2000、basis `用户原话\|用户确认`、quote ≤2000 |
| `MemoryMessage` / `CaptureBatch` / `BunnyMemoryModel` / `MemoryConversationSearch` | 37-85 | 提取/检索注入接口 |

格式规范（`assets/agents/bunny/memory-format.md`、`memory-policy.md`、`memory-capture.md`、`memory-lint.md`，共 23+26+27+52 行，是给模型的**提示词约束**，不是宿主强制）：
- `MEMORY.md` 标题固定 `# Bunny 记得的事`；条目编号 `m-01` 起；每次变更必须在 sources 写出处。
- `daily/YYYY-MM-DD.md` 记录每日观察，条目状态只能是 `待观察` / `支持 m-xx` / `反对 m-xx` / `已晋升 m-xx` / `不再成立`。
- `forgotten.md` 标题固定 `# 用户删除的记忆`，是“用户明确删除”的墓碑，不是可读记忆。

磁盘布局（`disk-layout.ts`）：

| 逻辑名 | 磁盘名 | 说明 |
|---|---|---|
| `MEMORY.md` | `memory/memory.md`（`BUNNY_MAIN_MEMORY_PATH`，16/20 行） | 主记忆文件 |
| `daily/YYYY-MM-DD.md` | `daily/YYYY/MM/DD.md`（`memoryDiskName` 26-32） | 按年/月/日分目录，避免单目录过大 |
| `archived.md`（`ARCHIVE_DISK_NAME` 18） | 同名 | 宿主归档；`memoryLogicalName`（34-40）不把它暴露给模型 |
| `forgotten.md` | 同名 | 删除墓碑 |
| 游标 | `local_runtime_bunny_memory_cursors(session_id, through_row_id, updated_at_ms)` | 记录每个会话处理到哪条消息（bunny-store 迁移 v1） |

### 2.2 M02 提取（capture）与整理（lint）

触发（`triggers.ts`）：
- 事件处理器名 `bunny.memory.idle`（6 行），空闲阈值 `IDLE_MS = 30*60_000`（7 行），最小延迟 `MIN_DELAY_MS = 5_000`（9 行）。
- 排程时刻 `Math.max(now + MIN_DELAY_MS, lastUserAt() + IDLE_MS)`（60 行）：**用户 30 分钟不再发言**才跑。
- `session.start` / `session.queue.updated` / `questionnaire.state` 事件重新 arm（113-115 行）。
- 到点执行 `service.lint()`（85 行），之后执行 `afterLint`（90 行，用于空间 tidy 等后续）。
- 另有即时入口 `runNow(kind, sessionId)`（151 行）：`capture` 跑 `service.capture(sessionId)`，`lint` 跑 `service.lint(true)`。

执行（`memory.service.ts`，`BunnyMemoryService` 49 行）：
- `capture(sessionId?)`（73 行）：按游标取未处理 user 消息，交给后台模型。
- `captureAll`（130 行）→ `captureSession`（140 行）：`withLock` 内读取文件与批次；只有**成功发布**才推进游标。
- `lint(force=false)`（82 行）：若 `dateKey(lastLintMs) === dateKey(now)` 或 20 小时内已整理则跳过（89 行附近）；否则 `captureAll` → 模型整理 → `publish` → 记录 `lastLintMs`。
- 模型类型 `BunnyMemoryModel`（contracts.ts:51-67）：单次调用返回要写的文件映射；每次 lint 一个 batch。
- 失败恢复：`backOff`（124 行）指数退避，`BACKOFF_BASE_MS=60_000`、`BACKOFF_MAX_MS=3_600_000`（46-47 行），`2 ** Math.min(failures++, 6)`（127 行）。
- 后台模型调用条件：`application/session/bunny-memory-composition.ts` 的 `initializeRuntimeBunnyMemory` / `initializeBunnyMemory`：剩余额度 <20% 时跳过；`maxTurns: 32`；capture 用 low effort，consolidation 用 medium；默认模型回退 `minimax/MiniMax-M3`。
- 是否每轮提取：**否**。capture/lint 是空闲后台任务；主对话轮次里只有模型主动调用 `remember` 工具才写。
- 用户明确要求记住 vs 自动：`remember` 工具 schema 的 `basis` 只允许 `用户原话` 或 `用户确认`（不含“AI 推断”），即模型主动写必须能指到用户原话/确认；后台 capture 才会产出 `AI 推断`/`待确认` 条目（`memory-capture.md` 规定）。

模型可用文件工具（`workdir-tools.ts` `createBunnyMemoryWorkdirTools` 18 行）：
- `list_files` / `read_file` / `write_file` / `edit_file`；写 daily 文件时由宿主执行 `normalizeDailyBasis`（56 行，import 自 `format.ts`）。
- `read_message`（63 行）；仅 lint 才注入 `conversation_search`（108 行）与 `conversation_read`（137 行）两个检索工具。
- 敏感信息：`memory-system/secret-redactor.ts` 三条 `SECRET_PATTERNS`，替换为 `[REDACTED]`；单文件上限 2 MB（`workdir-tools.ts` 检查）。

### 2.3 M03 写入、更新、合并、冲突、遗忘（A 系统）

- 写入口：`remember` 工具（`remember.tool.ts:7` `createBunnyRememberTool`）。schema `additionalProperties:false`；仅 Bunny 主对话上下文可执行；必须带当前用户消息 id；写入 `(sessionId, messageId)` 出处；失败返回 `failed`。
- 更新：`action: update` 必须带 `entry_id`（`^m-[0-9]+$`）；把新内容写回同一条目并更新 sources/日期。
- 合并/去重：由模型在 lint/整理时按 `memory-lint.md` 规则完成，宿主侧由 `validation.ts`（260 行）`validateModelChanges` 校验——capture 与 lint 各有校验集：编号合法性、sources 必填、类型/状态枚举、daily 的 basis 规范、`forgotten` 不可复活、总数与 token 上限等。
- 时效与截断：`format.ts` 的 `MAX_MEMORY_TOKENS = 5000`（23 行）；`fitMemory`（63 行）超限时按**最旧先淘汰**并把被淘汰条目 `appendArchive`（173 行）到 `archived.md`；`parseMemory`（82 行）、`serializeMemory`（147 行）、`parseForgotten`（236 行）是解析/序列化入口。
- 有效期：A 系统无 TTL 字段；“不再成立”的 daily 观察与 `archived.md` 是唯一衰减机制；`pruneDaily`（`memory.service.ts:336`）在 lint 时删除 >180 天 daily 文件并写一条“整理记录”。
- 删除/遗忘（健康检查 `M08` 交叉）：`remember(action:'forget', entry_id)` 把条目从 `MEMORY.md` 移到 `forgotten.md`（保留 id/content/sources/deletedOn），并在 sources 追加删除出处。被遗忘内容在 prompt 的可见记忆块中被剔除，但 `forgotten.md` 仍保留墓碑本身，用于抑制再次写入、让模型知道用户删过。
- “用户先说喜欢 A、后说不喜欢 A”在 A 系统的路径：模型在下一轮可直接调 `remember(action:'update', entry_id:'m-xx', content:'不喜欢 A', basis:'用户原话', quote:'…') `（无需等后台）；若模型没调，30 分钟空闲后 lint 读到这段对话，在 daily 记 `反对 m-xx` 并在 `MEMORY.md` 把该条改为新倾向/删除。**两条路径都是提示词规则驱动，宿主只做格式与来源校验**，不判断语义冲突。

### 2.4 注入（A 系统）

- `memoryPrompt` 在 Turn 结束时调用 `renderBunnyMemory()`（`memory.service.ts:65`）；`isBunnyMemoryEnabledInConfig` 关闭时返回空串。
- 系统提示词中的位置：`bunny-prompt.ts:28` `renderBunnyMemorySections`，由 `composeSystemPromptSections`（`compose-system-prompt.ts:40`，记忆层 64-68）拼入。
- 注入内容来自 `MEMORY.md` 与 `forgotten.md` 的可读片段，token 上限 5000（与移动端 5000 上限数值同源，但移动端是自研 notes 表，见 §7）。

## 3. B：官方 Memory V2（`service/memory-system/`）

### 3.1 开关、配置与作用域

- 默认值 `MEMORY_V2_DEFAULTS`（`packages/config/src/memory-config.ts:112-137`）：`enabled:false`、`detailedLoggingEnabled:false`、`writeEnabled:false`、`recallEnabled:false`、`eligibleSessionIdleMs:6h`、`maxCaptureInputTokens:64000`、`maxSessionDocBytes:65536`、`maxSelectedSessions:256`、`maxConsolidationInputTokens:256000`、`maxMemoryMarkdownBytes:2MB`、`maxSummaryInjectionTokens:2500`、`maxCaptureSessionsPerWake:6`、`maxCaptureConcurrency:2`、`eligibleSessionMaxAgeDays:30`、`maxCaptureAttemptsPerRevision:3`、`captureFailureBackoffMs:1h`、`publicationCooldownMs:6h`、`consolidationCron:undefined`、`maxConsolidationAgentTurns:128`、`minModelQuotaRemainingPercent:20`、`captureReasoningEffort:'low'`、`consolidationReasoningEffort:'medium'`、`retentionDays:90`。
- 配置入口 `config.ts:1822`（`memory.enabled:false` + `v2: MEMORY_V2_DEFAULTS`）；`resolveMemoryV2Config`（`memory-system/config.ts:7`）、`resolveMemorySystemConfig`（22 行）；`isMemoryV2Enabled`（`shared/src/memory-version.ts`，缺省 false）。
- **作用域是单一全局作用域**：`GLOBAL_SCOPE_KEY='global'`（`contracts.ts:120`），`access-policy.ts` `resolve()` 永远返回 `{status:'resolved', scopeKey:GLOBAL_SCOPE_KEY, annotations:{agentName,projectName,workspaceDir}}`；`MemoryScopeRow` 注释写明“全局单作用域（§2.2），保留行形态为将来再分区留位”（`storage-contracts.ts`）。即 **Memory V2 不按项目隔离**；project/agent/workspace 只作为标注元数据写入镜像 frontmatter。
- 访问判定 `access-policy.ts` `evaluate`：`canGenerate = writeEnabled && eligible`；`canRecall = recallEnabled && eligible`；`canManage = true`；`eligible` 需 `exclusionReason===undefined && rootConversation && sessionCreatedAtMs > resetAtMs`。拒绝原因枚举 `generation-disabled / recall-disabled / external-context-excluded / session-not-root / pre-reset-epoch`。
- 闸门：`rollout.ts` `MemoryRolloutGate`（124 行），`classifyMemoryPlan`（67 行）把订阅等级分 `lowest/other/unknown`，`OUTCOME_BY_TIER`（99 行）对 lowest 默认 disabled；`onboarding.ts` `MemoryOnboardingStore`（33 行）记录 `memoryV2.onboarding`（22 行），支持 legacy 选择 `migrate|abandon|none-detected` 与 backfill 选择 `extract|reset`（`contracts.ts:1097-1101`）。

### 3.2 数据模型（存储契约）

`contracts/storage-contracts.ts` 定义每张表的一行：
- `MemoryScopeRow`：`scopeKey`、`resetEpoch`、`resetAtMs`、`governanceRevision`、`consolidatedGovernanceRevision`、`consolidatedDigest`（undefined 表示无可读记忆，也是 Reset 后的读取门禁）、`lastConsolidatedAtMs`、时间戳。
- `SessionStateRow`：`scopeKey,sessionId,sessionCreatedAtMs,sourceRevision,sourceDigest,captureContractId,outputDigest,content,forgetRules,agentName,projectName,workspaceDir,capturedAtMs,lastUsedAtMs,exclusionReason,createdAtMs,updatedAtMs`。`content` undefined = 合法空结果或已排除，不进选集；`forgetRules` 只由 Reset 或会话删除清除。
- `CaptureAttemptRow`：`attempts`、`lastReason`、`retryAtMs`；同一 `sourceRevision` 累加，revision 变化重置为 1。
- 基线文件 `BaselineFile`：`'MEMORY.md'`、`'memory_summary.md'` 或 `'sessions/<sessionId>.md'`（见 `MEMORY_SUMMARY_FILE='memory_summary.md'` 常量）。
- 选集 `SelectionInput`：`createdAfterMs`（= now - eligibleSessionMaxAgeDays）、`maxSessions`（256）。

### 3.3 M02 提取（V2 capture）

- `MemoryCaptureService`（`capture-service.ts:40`）`inspect(candidate)`（181 行）、`capture(candidate)`（193 行）。
- 候选由 `MemoryReconciler`（`reconciler.ts:83`）在 `inspectCaptures`（447 行）里选：会话空闲 ≥ `eligibleSessionIdleMs`（6h）、创建不超过 30 天、root 会话、未排除、未被 Reset 纪元淘汰；`kick(signal)`（111 行）由 `MemoryWakeSignal` 触发，`scheduleRun`（168 行）串行调度，有 backoff（`isBackedOff` 670 行）。
- 输入裁剪：`adapters/capture-history.ts` `prepareCaptureHistory`（18 行），工具结果只保留头 1200 字符 + 尾 400 字符（182-183 行），`truncateToTokenBudget`（200 行）。
- 模型调用：`MemoryV2ModelGateway`（`adapters/model-gateway.ts:98`），`OUTPUT_SCHEMA_VERSION=3`（94 行）、`CAPTURE_CANONICAL_INPUT_VERSION=6`（540 行）、`CAPTURE_OUTPUT_TOOL`（475 行）；`model-call/tool-loop.ts` `runMemoryToolLoop`（18 行）；`model-call/completion.ts` `createGlobalMemoryModelCompletion`（39 行，锚点 `memory-v2:global-model-anchor`）；`model-call/memory-quota.ts` `MemorySubscriptionQuota`（16 行，低于 `minModelQuotaRemainingPercent` 20% 不调模型）；模型可用 `model-call/model-override.ts`（1 行）解析覆盖模型。
- 产出是一份会话记忆文档（section 见 §3.4），受 `maxSessionDocBytes` 64 KB 限制。
- 失败记账：`maxCaptureAttemptsPerRevision=3`，失败后 `captureFailureBackoffMs=1h`，第 3 次失败后该 revision 不再重试，直到会话有新消息产生新 revision。
- 文件产物：`sessions/<sessionId>.md`（镜像）+ 规则镜像；文档镜像格式见 `orchestration/session-doc.ts`：`SESSION_DOC_SECTIONS = ['## 用户偏好','## 事实与决策','## 做法与避坑']`（10 行），`renderSessionMirror`（58 行）、`renderRulesMirror`（78 行）、`computeOutputDigest`（98 行）。
- 写入校验：`MemoryStateRepositoryImpl`（`adapters/state-repository.ts:38`）条件提交 `commitCapture`（storage-contracts: 若 `expectedResetEpoch` 变 → `stale-input`；`expectedSourceRevision` 不匹配 → `stale-input`）。

### 3.4 M03 写入、合并、治理（V2）

- **会话文档**写入只由 capture 模型 + 仓库条件提交完成；`commitCapture` 文档正文与状态行同一事务。
- **全局整理（consolidation）**：`MemoryConsolidationService`（`consolidation-service.ts:75`）`rebuild`（141 行），`MIN_CONSOLIDATION_CONTEXT_WINDOW = 250_000`（58 行，模型窗口下限），`CONSOLIDATION_RUN_TIMEOUT_MS = 60*60*1000`（71 行），`CONSOLIDATION_PROMPT_BUDGET_RATIO = 0.8`（model-gateway.ts:96）。工作目录由 `consolidation-workdir-tools.ts`（2 MB 单文件写上限，27 行）提供文件工具；草稿/续跑：`consolidation/checkpoint.ts` `CHECKPOINT_VERSION=1`、`MAX_CHECKPOINT_RESUMES=5`、`MAX_CHECKPOINT_AGE_MS=7d`（28-32 行）；发布产物 `consolidation/artifacts.ts`：`MAX_CHANGES_BYTES=256KB`（19 行）、`CONSOLIDATION_INPUT_CONTRACT='file-agent-v1'`（23 行）、`buildConsolidationWorkdirFiles`（327 行）、`buildBaselineFiles`（376 行）、`CONSOLIDATION_BASELINE_CONTRACT='.consolidation-contract'`、`.summary-manual-lines`（人工编辑行保护）。
- **记忆产物**（作用域目录）：`MEMORY.md`（长期条目索引）、`memory_summary.md`（**首行必须为 `v2`**，`recall-service.ts` 读它时校验）、`sessions/<id>.md`、`extensions/ad_hoc/notes/<sessionId>.md`（`memory-files.ts:35`）。
- **冲突与并发**：`MemoryScopeMutationCoordinator`（`policies/scope-mutation.ts:11`）对同一 scope 串行化；`consolidatedDigest` 与选集 `inputDigest` 不一致即视为需要重建（`rebuildPending`）；`governanceRevision` 与 `consolidatedGovernanceRevision` 记录治理写入水位，整理成功时消费。
- **人工摘要编辑**：`MemorySummaryEditorImpl`（`policies/scope-mutation.ts:48`）+`editSummaryAndBaseline`（`memory-files.ts:61`）同步改磁盘与基线行；`requireBoth` 时两侧缺一不动。
- **删除 / 遗忘（治理服务 `MemoryGovernanceService`，58 行）**：
  - `addAdHocNote`（62 行）：把用户“记住这条”写为长期 note（`extensions/ad_hoc/notes/`），仅 Reset 清除；`applyRetention` 明确规定 `note-` 前缀的 sessionId 豁免过期清理。
  - `forgetContent`（335 行）：按 `targetText` 删除。① 若带 `sourceSessionId`，编辑会话文档并追加遗忘规则（同一事务，`forgetInSessionDoc`）；② 直编两份视图（索引+摘要）立即移除逐字目标；③ 返回 `accepted-for-rebuild`，由 Reconciler 触发重建；`requestWakeOnComplete:true`。
  - `forgetSession`（416 行）：清空该会话文档 + 追加 `forgetSessionRule` + 标记 `exclusionReason='user-forgotten'`（`USER_FORGOTTEN_REASON` 39 行）同一事务；无状态行时插入排除桩防后续抽取；直编索引删除该会话来源条目；删镜像/规则文件。
  - `resetScope`（496 行）/`resetScopeByKey`（519 行）：推进 `resetEpoch`、清空状态、删除作用域文件；用户 Reset 同时删旧记忆迁移的用户资料副本（`deleteLegacySnapshot:true`）。
  - `excludeSession`（559 行）：外部上下文会话排除（不抽取）。
  - `onSessionDeleted`（603 行）：会话被删除时由 `adapters/runtime-bridge.ts:117` `createMemorySessionDeletionHook` 触发治理。
  - `applyRetention`（635 行）：按 `retentionDays`（90）清理过期会话记忆与非 note 条目。
- **旧记忆迁移**：`MemoryLegacyMigrationService`（`legacy-migration-service.ts:73`），`PRIMARY_AGENT_NAMES=['mavis','main']`（45 行），`LEGACY_PART_MAX_BYTES=24KB`（51 行），`listPending`（76 行）/`abandon`（102 行）/`migrate`（107 行）；Reconciler `LEGACY_MIGRATION_MAX_ATTEMPTS=5`（reconciler.ts:869）、失败退避基数 `CONSOLIDATION_FAILURE_BASE_BACKOFF_MS=15min`（867 行）。

### 3.5 M04 检索与注入（V2）

- `MemoryRecallService.loadSummaryForNewTurn`（`recall-service.ts:70`）：解析 scope → 若 `recallEnabled` 关返回 `disabled` → 若 `consolidatedDigest` 空返回 `empty` → 读 `memory_summary.md` → 首行 `!== 'v2'` 返回 `empty` → 返回完整 markdown（`ready`）。**读取侧不裁剪长度**（生成阶段负责），注入预算字段为 `maxSummaryInjectionTokens:2500`。
- 读取门禁失败时 **不阻断 Turn**，调用方按“无记忆”继续（`contracts.ts:455-476` 注释明确三种非 ready 都不阻断 Turn）。
- 模型主动检索记忆文件：`search`（153 行）→ `memory-files.ts` `searchFiles`（159 行，纯文本逐行匹配，`MAX_MATCHES=200`）；`read`（171 行）→ `readFileWindow`（130 行，`MAX_READ_LINES=200`）；`MAX_OUTPUT_TOKENS=20_000`（14 行）。路径校验 `isMemoryPath`（26 行）拒绝反斜杠、冒号、控制字符、以点开头的分段。**无 BM25、无 FTS、无向量**。
- 会话记忆列举 `listSessionMemories`（287 行）/`readSessionMemory`（249 行）/`recordUsage`（326 行，更新 `lastUsedAtMs`）/ `getScopeStatus`（94 行，返回 access、rebuildPending、resetEpoch、lastConsolidatedAtMs）。
- `canRecall`（134 行）、`canSubmitNote`（143 行）。

## 4. D：历史聊天搜索（官方，M04 的真实检索技术）

### 4.1 索引结构（迁移 0055）

`local-runtime-v2/src/infra/db/migrations/session/migration-0055-create-message-search-index.ts`：
- `local_runtime_message_search_docs`（12 行）：`id` 自增（= rowid）、`session_id`、`message_id`、`part`（`text` / `task:<id>` / `asset:<id>`）、`message_row_id`、`role`、`created_at_ms`、`task_id`、`space_id`、`asset_id`、`body`、`word_offsets`、`tokenizer_version`、`content_hash`、`indexed_at_ms`；唯一索引 `(session_id,message_id,part)`（29 行）、`(session_id,message_row_id)`（32 行）。
- `local_runtime_message_search_fts`（33 行）`USING fts5(rowid, words, chars)`：`words` 为分词后的词，`chars` 为单 CJK 字符/整块（供单字收窄）。
- `local_runtime_message_search_state`（38 行）：`session_id` 主键、`tokenizer_version`、`backfilled_through_row_id`、`completed_at_ms`。
- 词表/分词器：`service/session-system/messages/search-index/tokenizer.ts`，`docs.ts` 负责写文档、`index-store.ts` 负责状态与回填、`read.ts` 读结果。

### 4.2 查询与排序（`search-index/search.ts`）

- 常量：`SEARCH_PAGE_SIZE=8`、`SNIPPET_CHARS=200`、`OUTPUT_TOKEN_BUDGET=3000`、`HALF_LIFE_MS=30 天`、`MAX_MONTHS=24`（21-155 行区段，逐项在源码核对）。
- 排序分：`rankScore = -bm25(...) * 0.5 ** (ageMs / HALF_LIFE_MS)`（111-113 行）——**BM25 × 时间半衰期**，30 天前的命中权重减半。
- 查询策略：多词 AND 优先 → 无结果放宽为任一（relaxed）→ 仍无则用单字列 `chars` 收窄；可过滤 `since/until/role/taskId/spaceId`；用 `excludeMessageIds` 排除正在回答的这条消息自身。
- 入口工具：`conversation_search`（schema：`query` 1..200、`since`、`until`、`space`、`task`、`role` user|assistant|report、`cursor`；`additionalProperties:false`）；`conversation_read`（`message_id` 必填、`around` 0..3、`offset` ≥0）。工具描述见快照 `bunny-main-conversation.md` 2352-2440 行。

### 4.3 媒体描述并入搜索

`service/bunny/conversation-search/media-descriptions.ts`：`createBunnyMediaDescriptionRepository` 按 `(session, message, asset)` upsert `description`、`seen`、`compaction_id`；搜索索引把描述附加到附件文件名那一行（`part='asset:<id>'` 的 body）。

## 5. M06 · Space 与 Project

### 5.1 官方模型

- **Space（任务空间 / 事项）** 是真实存在的第一等实体（Bunny 独立库 v1）：`local_runtime_task_spaces`：`id TEXT PK, name, color, objective DEFAULT '', context_json DEFAULT '[]', projects_json DEFAULT '[]', created_at_ms, updated_at_ms`；另加 v5 补列 `status TEXT NOT NULL DEFAULT 'active'`（v13 `retireDefaultSpace` 把旧的 `id='default'` 改名为“默认事项”，并把无归属导入资料归入它）。
- **会话归属**：`local_runtime_task_space_sessions(session_id PK, space_id REFERENCES local_runtime_task_spaces(id) ON DELETE CASCADE, created_at_ms)`——一个会话属于且仅属于一个空间；删除空间级联删归属。
- **空间上下文** `context_json` 是空间简报（“事项 context.md”，官方由 `service/bunny/space-tidy.service.ts` 维护；工作账本工具描述里 `context_gap` 需要“用 `bunny_task_space_context_write` 写进事项 context.md 的‘已定事项’”）。空间删除时 `local_runtime_artifact_library.space_id` 被清空（v7 + v13 行为）。
- **Project 与 Space 的关系**：官方代码里 Space 下有 `projects_json` 字段（JSON 数组，schema 见 `schema/bunny-store.ts:18-32`），任务/报告/搜索的归属过滤使用 `space`；在 `conversation_search` 中过滤参数叫 `space`；在 `local_runtime_message_search_docs` 中有 `space_id`。**官方没有独立的 project 表**。因此“Project”在官方 Bunny 的内存/存储层表现为 Space 上的一个 JSON 字段与字符串标签，不是独立隔离边界。
- **跨项目检索**：`conversation_search` 不传 `space` 即跨所有可见会话；传入则限定单个 space id。检索可见性在官方由 `conversation-search` 服务按权限裁剪（`conversation-search.service.ts`）。
- **项目记忆隔离**：无。Memory V2 是全局单作用域（§3.1）；Bunny v1 记忆也是整个 Bunny 目录一份 `MEMORY.md`，不分项目；项目名只作为标注 `project_name` 写在会话文档镜像 frontmatter。
- **主助手访问不同项目的条件**：主助手本身不按项目切分；任务创建参数带 `project`（`assignment_create`），空间归属通过 `space` 决定简报与 context 路由。移动端对此有 `dispatchProject` 校验（见 §5.2）。
- **自动项目整理**：官方对空间 context.md 有 `space-tidy.service.ts`（在 `service/bunny/`）；在 Bunny 记忆触发器 `afterLint` 里被调用（`triggers.ts:27,90` `afterLint?: { run(): Promise<unknown>; stop(): void }`）。触发点是 Bunny 记忆 lint 之后。
- **项目删除与数据保留**：空间删除走 `ON DELETE CASCADE` 删归属；`artifact_library.space_id` 清 `NULL`；会话本身不删（会话在主库）。没有“删除空间即删记忆”的官方代码；`local_runtime_bunny_delivery_baseline` 里以 `entry_key` 记空间状态（spec 9.4，见迁移 v4 注释），空间删除后旧基线键失效。

### 5.2 移动端对照（真实写入/检索/注入链路）

- 空间来源：`session.listSpaces()`（`bunny-workbench.mjs:29` 以 `{id,name,goal}` 映射）；空间简报读写 `bunny-briefs.mjs`：表 `bunny_mobile_briefs(space PK, rev, body, updated)`、`bunny_mobile_segments(session, space, boundary, PK(session,space))`、`bunny_brief_auto(space PK, rev, data)`；固定 7 段标题 `['最新进展','推进建议','约定','已定事项','进展','待定问题','下一步']`（5 行），可编辑集合仅 `已定事项/进展/下一步`（6 行）；单段 ≤4000 字符，总 ≤15000（32/37 行）；`briefExcerpt` 注入预算 3100 字符（58 行）。
- 简报自动生成：`bunny-event-digest.mjs` `digestEvents`（8 行）从 `bunny_task_events`（限 64 条）与 `bunny_task_reports` 抽取式生成候选行；只取 extractive（原句截断 ≤145 字符），不调模型。排序由 `bunny-brief-rank.mjs`（LLM 分类器，可选 `rankBriefs` 开关；表 `bunny_brief_priorities`，仅对 3200 字符以上简报、每 20 小时未更新的最多 32 个空间执行）。
- 空间/项目绑定：`bunny-chief-projects.mjs` `dispatchProject`（4 行）只接受结构化选择：`id` 必须存在于 spaces 且 `name !== '内部空间'`，否则 `bunny_space_invalid`；`bunny-chief-links.mjs:223` 在没有 `args.space_id` 或等于 `project` 时才放行。
- 空间路由到任务：`bunny-task-scheduler.mjs:656` `view.worklineId ?? view.space?.id`；快照里多处以 `worklineId` 触发 `spaceId` 事件字段（697、936、959、1191、1361、1733 行）。
- 空间清理：`bunny-briefs.mjs` `reset(session, space)`（186 行）在 `bunny_mobile_segments` 写边界（该会话当前最大消息 row id）；`window`（193 行）只取边界之后的 ≤10000 条消息；`tidy()`（178 行）删重复独立 bullet。**与官方“空间 context.md 文件 + space-tidy”不同：移动端把空间简报存进 SQLite，并有分段边界与自动摘要投影，没有 context.md 文件。**
- 资料空间（文件库）：移动端 `bunny-files.mjs` 的 `preview_folders`/`preview_files`（89-95 行）、`preview_trash`/`preview_trash_files`/`preview_trash_folders`/`preview_trash_policy`（470-610 行）；附件表 `preview_attachments`（`bunny-attachments.mjs:161`）；与官方 `local_runtime_artifact_library` 无直接对应表。

## 6. M07 · 媒体记忆

### 6.1 官方

- **存储**：Bunny 独立库 v8 表 `local_runtime_bunny_media_descriptions`（`bunny-store-migrations.ts` v8 段；`schema/bunny-store.ts:336`）：
  `session_id, message_id, asset_id, description, seen INTEGER CHECK(0,1), compaction_id, created_at_ms, updated_at_ms`，主键 `(session_id,message_id,asset_id)`。
- **生产端**：由**分段压缩**（compaction）在压缩边界为每个附件生成/提交描述（迁移注释：“分段压缩写下的附件描述（spec 12.6），每个附件一行”）；`conversation-search/media-descriptions.ts` 的 repository 由压缩调用 upsert。生成是否调用模型、用什么模型，在第三阶段 `10-COMPACTION-ALGORITHM.md` 详查（本阶段未逐行读压缩实现，标未确认）。
- **索引**：搜索索引把描述附到 `part='asset:<id>'` 行 body 后（§4.3），使后续会话可按描述文字搜到附件消息。
- **重复提交**：`seen` 标志用于分段压缩判断该附件是否已被模型“看过”；压缩提示词与压缩边界如何读取它将在 Stage 3 核实。目前能确认的是表结构与写入方，**不能**得出“官方保证附件只在首次提交”的结论；本文只写“存在 seen 标记，具体去重逻辑见阶段三”。
- **语音转写 / OCR / 文件内容摘要**：在 `service/bunny` 与 `service/memory-system` 范围内未找到独立 OCR/ASR 实现；官方记忆 V2 的 capture 输入来自会话消息与工具结果（`capture-history.ts` 截断头 1200 + 尾 400 字符），不重新识别媒体字节。会话搜索对附件只有“描述/文件名”行，不含原始字节。
- **原始附件失效后**：`local_runtime_bunny_media_descriptions` 与 `local_runtime_message_search_docs(part='asset:*')` 独立于附件字节；附件被删或不可读时描述仍在库中（静态结构推断；未见清理代码，需在 Stage 3 复核压缩侧）。

### 6.2 移动端对照

- **媒体生成/识别工具**：`bunny-mmx.mjs` `mmxTool`（8 行）：`image generate / video generate / speech synthesize / speech transcribe / vision describe`；`risk:'sensitive'`，走权限审批（`runMmx` 33 行要求 `permission.allow && permission.requestId`）；`vision describe` 默认 prompt “Describe the image.”；`speech transcribe` 固定“选择一段音频并转写”；结果 `{ok:true, command, text}`，`text.slice(0,12000)` 且标 `untrusted:true`；视频异步只返回 `submitted + task_id`；不确定结果返回 `mmx_outcome_unknown` 且不重试。
- **媒体记忆（无 embedding、无单独描述表）**：`bunny-chief-knowledge.mjs` `mediaLookup`（7 行）：只在**当前可见**的会话内、扫描 `preview_permission_requests` 中 `action='mmx' AND decision='allow' AND status='completed' AND outcome='executed'` 的最近 100 条收据；要求 `source.kind==='main' && source.sessionId===main && visible(source.userMessageId, space)`；仅接受 `vision describe`/`speech transcribe` 且 `value.ok && value.untrusted`，文本不含敏感信息；子串匹配（大小写不敏感），返回 ≤5 条、每条 `excerpt = text[at-120 : at+220]`，标 `untrusted:true`；**不发起新识别调用、没有新索引**。
- **附件**：`bunny-attachments.mjs` `preview_attachments`（161 行）保存真实字节与 mime/size；`bunny-files.mjs` 有文件库/回收站；没有“媒体描述表”，也不把描述编入会话搜索（移动端 conversation_search 只搜文本消息与报告/卡片文件名，见 §7.4）。
- **权限收据作为记忆**：移动端的“媒体记忆”依赖权限收据表 `preview_permission_requests`（`bunny-permissions.mjs:53`），用户拒批或收据被清理即不可召回。

## 7. M10 · 移动端逐项追踪（写入 → 检索 → 注入）

> 本节只写**代码里真实跑通的链路**；表格最后一列给出与官方的差异编号（详见 08）。

### 7.1 长期记忆笔记（对应官方 A 系统的近似物，但为自研）

- **开关与存储**：`bunny-notes.mjs` `createBunnyNotes`（37 行）建表 `bunny_mobile_notes(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER, data TEXT)`（38-40 行），默认 `{"enabled":false,"items":[]}`。**默认关闭**；表在主私库（与消息同库），与官方 `memory/memory.md` 文件完全不同。
- **四种条目**：`kinds=['memory','constraint','correction','question']`（4 行），标题 `['长期记忆','工作约束','工作纠正','未决问题']`（5 行）；`scope(kind)`：memory→`memory`，其余→`ledger`（6 行）。每类上限 12 条（`change` 中 `>12` 抛 `notes_full`）；key ≤32 字符、text ≤160 字符（`clean` 校验控制字符 + 敏感词模式）。
- **写入必须用户批准**：工具 `noteTools`（9-23 行）只有 `remember` 与 `work_ledger`，`risk:'sensitive'`，只允许 assistant 角色、且要求 `{assistant:['model','not-greeting']}`；描述写明“One change per turn, always requires user confirmation”。`propose`（116 行）要求 `source.kind==='main' && source.userMessageId`，返回审批问题文本；`commit`（141 行）要求 `allow===true` 且 `targetVersion` 与当前版本字符串一致，然后 `change` 做 CAS（`UPDATE ... WHERE version=?`）。
- **合并与去重**：`propose` 中若新文本与已有 memory 规范化后相同（`normalized(text)`），自动沿用旧 key 并发起 `merge`；`change` 记录 `sourceIds`（≤24 个）。
- **遗忘指纹**：`change` 把被删除/替换的 memory 文本以 `sha256(normalized(text))` 记入 `forgotten` 数组（52 行 `wasForgotten` 读）；后续候选/语义分类若 `wasForgotten` 命中即丢弃（`bunny-maintenance.mjs` `stage` 59 行、`candidates` 128 行）。**指纹只用于抑制重新提取，不展示给模型/设置/审批**（注释明确）。
- **注入**：`context()`（161 行）：`render` 把 memory 条目渲染成 `<bunny-memory>\n[{kind,key,text}…]\n</bunny-memory>`（149 行）；用字节长度与可选 o200k tokenizer（`prepareMemory` 155 行按需 import gpt-tokenizer）限 **5000 token**，超限时从最旧（数组尾部）弹出——**只裁注入不删存储**；非 memory 条目作为 JSON 数组紧接在固定引导语后（`User-approved reference data for main chat only…`）；返回 `{version, enabled, system}`；在 `bunny-preview.mjs` 的 notes context 处注入系统提示词（1582-1585 行）。`memoryOf`（150 行）仅在 `enabled` 时返回 memory 条目——**关闭时 ledger（约束/纠正/问题）仍注入，memory 不注入**。
- **检索**：无检索；全部 memory 条目整块注入（≤5000 token，裁剪最新优先）。`preference()/matches()/topic()`（`bunny-preferences.mjs` 第 22/67/52 行）只用于**后台候选匹配**，不是模型检索。

### 7.2 后台候选提取与语义归类（近似官方 capture 的替代）

- 触发：`bunny-maintenance.mjs` `idle=30*60_000`（4 行），`touch`（173 行）在空闲 30 分钟后跑 `sweep()+review()+prioritize()`；忙时 60 秒后再试；模块加载即 `touch()`（256 行）。
- 扫描：`sweep`（186 行）按 `bunny_upkeep.cursor` 扫 `local_runtime_message_rows` 里的 user 消息（每次 ≤100 条），并对 `bunny_user_followups` 里 done/failed/cancelled 的任务追加输入再扫（`scanTasks` 65 行）。**排除**：`info.quote/taskReport/peer/permission/ask/file/failure/非 completed turn/kind` 以及非 `bunnyTurn` 的消息（`extract` 22 行）；任务指令、定时输入、审批、返工与 peer 消息不入候选（文件头注释）。
- 规则抽取：`preference(text)`（`bunny-preferences.mjs:22` 正则）只匹配明确、长期、无敏感信息的陈述；`stage`（59 行）命中则入 `bunny_candidates(id TEXT PK, digest)`；若开了 `semantic` 开关且非 preference 则进入 `bunny_memory_review(id,digest,version,merge_json)` 等待语义分类。
- 语义分类：`review`（77 行）在 `classify` 回调可用且未忙时批量（≤12 条）调用；**由宿主选原文**，模型只返回 `{index, replace[]}`（不能提供新文本或写库）；按 `index` 升序应用，候选被认领前写库，超时 30 秒、不重试计费不确定的调用；结果写 `merge_json` 后进入候选池。
- 候选展示：`candidates`（128 行）最多保留 12 条（`trim` 124 行），按 `topic`（职业/母语/时区/常用编辑器/常用系统/资料去向/交付方式/回复语言/回复篇幅/输出格式/称呼）去重；仅通过 `handle({op:'adopt'})`（204 行）**用户批准**后才 `notes.commit` 写入。
- 注：`capture(input)`（45 行）是给任务追加输入（append）时的即时捕获入口（要求 notes 已开启、非 extras、无 requestRef 且 `preference` 或 semantic 命中），先写 `bunny_user_followups`，等任务结束后 sweep 扫。

### 7.3 上下文摘要与“工作笔记”（与官方 work ledger 近似，但落库不同）

- 见 `06-WORK-LEDGER.md` §3 与 `07-MEMORY-DATABASE.md`；此处只记记忆视角：`bunny_context_notes` 由压缩写入，`invalidateHistory`（`bunny-context-store.mjs:108`）在历史删除时递增 generation 并清派生表，与 `bunny_mobile_notes` 完全分离（注释：“Removing derived notes never touches independently curated bunny_mobile_notes”）。

### 7.4 历史聊天检索（移动端）

- 工具 `historyTools`（`bunny-history.mjs:12`）：`conversation_search` 与 `conversation_read`，schema 与官方接近但**更小**（`space/since/until/role/task/cursor`；read `message_id/around/offset`）。
- 检索算法：**线性扫描** `local_runtime_message_rows`，每页 `id < cursor ORDER BY id DESC LIMIT 48`，单次调用最多扫 1536 行（`search` 169 行）；对 `normalize(text+'\n'+file)` 做子串包含（`terms` 31 行支持空格 AND、`OR`、引号短语）；无 FTS5、无 BM25、无时间衰减；最多返回 8 条（工具模式）。`dateLimit`（40 行）把 YYYY-MM-DD 按时区换算成 ms 范围。`page`/`neighbors`/`timeline` 等预编译语句见 65 行附近。
- 可见范围：`scope(views)` 只允许主对话 + 当前任务列表中的任务会话；`project()` 拒绝带 `kind`、缺 `bunnyTurn`、非 user/assistant 的消息；任务会话取 `bunny_task_events` 的 `message.user/message.assistant` 载荷；主对话中报告消息只暴露 `title+state`；文件/卡片只列名字；**不得暴露工具参数、思考事件、权限字段、本地路径、附件字节**。
- 引用定位：`reference(row)= row.id + '.' + sha256([session_id,msg_id,data_json,created_at_ms]).slice(0,24)`；`position` 反向解析并校验；`read` 用该 id 取消息，`around` 0..3、工具模式每条截 350 字符、正文窗口 3000 字符并给 `next_offset`。
- 状态标注（UI 侧）：`sources(session, model)`（112 行）用 `contextStore.getSummary` 与 `bunny-context-budget` 估算每条消息是 `summary/raw/outside/unknown`；工具模式不返回这些 UI 标注。

### 7.5 移动端“注入链路”总表

| 数据 | 写入函数/表 | 读取是否真的在跑 | 注入点（真实代码） |
|---|---|---|---|
| 长期记忆 memory（notes） | `notes.propose/commit` → `bunny_mobile_notes` | 是，整块读 | `notes.context()` → `bunny-preview.mjs` 系统提示拼接（1582-1585） |
| 约束/纠正/问题（notes ledger） | 同上 | 是 | 同上（`notes` 数组固定在系统块内） |
| 任务上下文简报 | `briefs.write`/自动 `digestEvents` → `bunny_mobile_briefs` | 是 | 简报 `excerpt` 被 `bunny-preview.mjs` 简报系统段使用（596-638 附近，Stage 3 核对） |
| 压缩摘要 / 结转笔记 | `contextStore.commitCompaction` → `bunny_context_summaries/notes` | 是 | 进入每轮上下文构建（Stage 3 核对精确插入点） |
| 历史搜索 | 无索引，按需扫消息表 | 是（模型调用才跑） | 工具返回，不进系统提示 |
| 媒体回忆 | `preview_permission_requests`（mmx 收据） | 是（模型调用 `bunny-chief` 侧工具时） | 工具返回，不进系统提示 |
| 工作账本视图 | `bunny-chief-state.mjs` 的 `ledgerRevision` 等 | 仅清单，非内容 | 见 `06`（移动端账本本体在 `bunny_context_notes`） |

## 8. M08 · 删除与隐私（汇总）

| 场景 | 官方 A（Bunny v1） | 官方 B（Memory V2） | 移动端 |
|---|---|---|---|
| 用户要求忘记某条 | `remember(action:'forget', entry_id)` 移到 `forgotten.md`（§2.3）；或 lint 整理删除 | `forgetContent`：编辑会话文档 + 追加遗忘规则 + 直编索引/摘要 → 重建（§3.4） | 用户在 notes 里删除/替换 → `forgotten` 指纹；或 `handle({op:'dismiss'})` 丢弃候选；无“按文本删除”工具 |
| 删除整个会话 | 游标表行随会话删除；capture 不再看到该会话 | `onSessionDeleted`（runtime-bridge hook）→ governance；`forgetSession` 清文档+排除桩 | `invalidateHistory(sessionId, generation, resetSummary)` 增 generation、删 `bunny_context_checkpoints`、按需删 summaries/notes 与 child 表；`bunny_history_rules(archive,expiry)` 控制归档/过期天数（可选 0/1/3/7/14/30/60/90，默认 archive 7 expandiry 0） |
| 清空全部记忆 | 无对应整体 API（记忆是文件目录） | `resetScope` 推进 resetEpoch、清状态、删文件、删旧迁移快照 | 未见“清空全部”的 notes API；`bunny_context_generations` 仅会话级；`bunny_mobile_notes` 仅逐条删 |
| 关闭记忆 | `isBunnyMemoryEnabledInConfig=false` → `renderBunnyMemory` 返回 ''；后台 capture 不再跑 | `writeEnabled/recallEnabled=false`；`ConsolidationService.discardCheckpoints()` 删全部草稿（关闭写入后） | `handle({op:'toggle', enabled:false})`：清空 `bunny_memory_review`/`bunny_candidates`、把 `bunny_user_followups.scanned` 置 1、游标推到最新；`next.semantic=next.rankBriefs=false`；注入侧 `memoryOf` 不返回 memory 但 ledger 仍注入 |
| 重新开启 | 再次 true 后用游标继续 | 走 onboarding/backfill 选择 `extract|reset` | 重新 `toggle true`：游标已在最新，**不补处理关闭期间的消息**（这是代码实际行为：toggle 时游标设为当前 max(id)）；可开 `semantic` 后再跑 |
| 已删内容能否被重新提取 | `forgotten.md` 是墓碑，提示词禁止重写；宿主只校验编号/来源 | `forgetRules` 与 `exclusionReason` 在 capture 输入里传给模型，由模型过滤；治理层不恢复被删内容（重建基线不含） | `wasForgotten` 指纹在 `stage/candidates/adopt` 三处拦截；但指纹只在 notes 条目删除时产生，**历史删除或用户手写“忘记 X”不会自动生成指纹** |
| 历史删除后派生记忆 | 无派生 | `onSessionDeleted` + `resetEpoch` 门禁（sessionCreatedAtMs ≤ resetAtMs 不召回） | `invalidateHistory` 是唯一入口（`bunny_preview` 历史删除路径）；若延迟到达的旧压缩提交会因 generation 不匹配返回 `conflict`（`commitCompaction` 269 行） |
| 有效期 | `pruneDaily` 删 >180 天 daily；`archived.md` | `retentionDays=90`（`applyRetention`），`note-` 豁免 | notes 无 TTL；简报无 TTL；历史有 archive/expiry 规则 |

**结论（M08）**：官方 A/B 都做到了“删除动作 → 派生记忆防复活”的闭环（A 用 `forgotten.md`，B 用 `forgetRules + exclusionReason + resetEpoch`; 移动端在 notes 层有指纹抑制，但在“历史删除后压缩摘要/笔记是否残留”上依赖 `invalidateHistory` 调用是否覆盖所有路径（第四阶段 T07 验证）；移动端没有 `resetScope` 等价物。

## 9. 本阶段未确认 / 需在后续阶段复核

1. **Memory V2 是否被官方运行时实际接线**：未发现 `initializeMemorySystem`/`loadSummaryForNewTurn` 调用者；快照开关 memory=off。标 UNKNOWN（勿写成“已启用”）。
2. **压缩如何消费 `local_runtime_bunny_media_descriptions.seen`**：Stage 3 X04/X07 复核。
3. **Bunny v1 `afterLint` 里 space-tidy 的精确调用顺序**：triggers.ts:90 只看到调用点；space-tidy 内部行为在 Stage 3 前补读 `space-tidy.service.ts`。
4. **官方 `conversation_search` 在移动端是否被上游 runtime 提供**：fork pin 97818b2 无 message-search 迁移；移动端搜索结果仅来自自研 `bunny-history.mjs`（证据：`historyTools` 12 行；fork 快照 `rg local_runtime_message_search` 零命中）。
5. **`preview_messages` / `local_runtime_message_rows` 的确切列定义**：在 `07-MEMORY-DATABASE.md` 中按移动端 DDL 与上游 runtime 假定列出一致性说明（若上游未提供列，会标注“继承自上游 runtime，未在移动端仓库定义”）。

## 10. 与后续阶段的衔接

- M05 账本 → `06-WORK-LEDGER.md`；M09 数据库 → `07-MEMORY-DATABASE.md`；差异 → `08-MEMORY-GAP.md`。
- 移动端 `bunny-context-summaries`（compaction）与 `bunny-briefs` 的“摘要注入”部分属于第三阶段 X01/X04；本文只确认其表结构与写入函数存在，**不把“写入存在”当作“注入存在”**。
