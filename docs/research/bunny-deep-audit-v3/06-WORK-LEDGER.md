# 06 · 工作账本（Work Ledger）· M05

> 阶段二 Memory 子文档。官方 = `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端 = `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`。
> 官方证据等级 `STATIC`；移动端 `STATIC`（行为测试在第四阶段 T08）。

## 0. 一句话结论

- 官方的工作账本叫 **working state ledger**（`service/working-state/`），是 Bunny 的“近期约定”库：**4 种条目 / 3 种状态 / 4 种关闭原因 / 3 种作者 + system**，每轮以**增量块（delta）**注入（按投递基线去重），关闭的条目再注入 7 天，全局约束另以 ≤500 token 摘要发给派发任务；宿主对每次写入做**写前内容审核**，写入前不落库，压缩器写入的 delta 还支持 `operation_id` 幂等重放。
- 移动端的运行时由两部分组成：**被 bundle 的官方 787f87a Bunny store**（含 v1–v20 迁移，因此 `bunny.sqlite` 里确实有 `local_runtime_working_state_entries/_events` 表，但 `service/working-state/*` 服务未被打包——对 `test-bunny-store.mjs` 输入清单 `rg "working-state"` 零命中，全仓非文档代码也没有任何读写这两张表的代码）＋ **自研 bunny-*.mjs 层**。自研层有两个近似物且互不相通：① `bunny_context_notes`（由压缩写入，5 种 kind：多了 `decision`/`artifact_ref`，少了 `context_gap`；关闭原因 3 种，无 `expired`；无增量投递、无写前审核、无 handoff、无 TTL 清理）；② `bunny_mobile_notes` 中的 `work_ledger` 工具（3 种 kind：`constraint/correction/question`，存进用户批准的 notes 表，需审批，≤12 条、≤160 字符）。两者都不等于官方账本。

## 1. 官方：数据结构与契约

### 1.1 常量与类型（`service/working-state/contracts.ts`）

| 符号 | 行 | 值/语义 |
|---|---|---|
| `WORKING_STATE_TOOL_NAME` | 6 | `'working_state'` |
| `WORKING_STATE_KINDS` | 7-12 | `['correction','constraint','open_question','context_gap']` |
| `WORKING_STATE_STATUSES` | 14 | `['active','superseded','done']` |
| `WORKING_STATE_CLOSE_REASONS` | 16 | `['done','answered','withdrawn','expired']`（非导出常量） |
| `WorkingStateAuthor` | 19 | `'front' | 'compactor' | 'user'` |
| `WorkingStateActor` | 21 | author + `'system'` |
| `CLOSED_ENTRY_INJECTION_MS` | 24 | `7 * 24*60*60*1000`（关闭后仍注入 7 天） |
| `GLOBAL_CONSTRAINT_EXCERPT_TOKENS` | 26 | `500`（派发任务的全局约束摘要预算） |
| `FULL_BLOCK_LEDGER_TOKENS` | 31 | `2500`（全量块/重注入块预算） |
| `WorkingStateEntry` | 40-66 | `id, kind, scope, text, replaces?, expiresAtMs?, supersedes?, status, closeReason?, closeNote?, source?, author, inferred?, updatedBy, handoffAtMs?, createdAtMs, updatedAtMs, closedAtMs?` |
| `WorkingStateAddInput` | 67-76 | `kind, text, scope?, replaces?, expiresAtMs?, source?` |
| `WorkingStateUpdateInput` | 77-85 | `id, text, replaces?, expiresAtMs?, source?` |
| `WorkingStateListFilter` | 86-92 | `kind?, scope?, status?` |
| `WorkingStateDeltaOperation` | 93-113 | 压缩器提交的 op：`add / update / close`（带 `operationId`、`batchId`、`source` 等） |
| `WORKING_STATE_REVIEW_DROP` | 127 | `'content-review'`（审核拒绝的丢弃原因） |
| `WorkingStateDeltaDropReason` | 129-135 | `'invalid' | 'source-out-of-range' | 'duplicate' | 'target-not-active' | 'content-review'` |
| `WorkingStateDeltaResult` | 136-151 | `{written, replayed, dropped, entries?, ...}` |
| `WorkingStateHeaderSection` | 152-159 | `{text, entryIds, truncated, tokens}` |
| `WithdrawnWorkingStateEntry` | 160-165 | 迟到审核拒绝后被隐藏的条目（`review_hidden_at_ms`） |
| `WorkingStateDeltaLines` | 166-172 | `{lines, delivered}` |

### 1.2 存储（Bunny 独立库迁移 v3/v6/v20）

`local_runtime_working_state_entries`（`bunny-store-migrations.ts` v3）：
- 列：`id TEXT PK NOT NULL, kind, scope, text, replaces, expires_at_ms, supersedes, status, close_reason, source_session_id, source_message_id, source_at_ms, author, inferred INTEGER DEFAULT 0, updated_by, handoff_at_ms, created_at_ms, updated_at_ms, closed_at_ms`；v6 加 `close_note TEXT`；v20 加 `review_hidden_at_ms INTEGER`。
- CHECK 约束（数据库层强制，不是提示词）：kind ∈ 4 值；`scope='global' OR (kind='context_gap' AND scope LIKE 'space:_%')`；status ∈ 3 值；close_reason ∈ 4 值或 NULL；author ∈ 3 值；updated_by ∈ 4 值。
- 索引：`(status, updated_at_ms)`；`(source_message_id, kind)`。

`local_runtime_working_state_events`（v3）：
- `seq INTEGER PK AUTOINCREMENT, entry_id, action, actor, operation_id, created_at_ms`；
- CHECK：action ∈ `add|supersede|close|expire|confirm`；actor ∈ 4 值；唯一索引 `operation_id`（部分索引，仅非 NULL）——**幂等重放的数据库级保证**；
- 索引 `(entry_id, seq)`。台账版本号 = 事件最大 `seq`（迁移注释与 `readWorkingStateRevision` entries.ts:169）。

`local_runtime_bunny_delivery_baseline`（v4，`PK(session_id, entry_key)`, `delivered_state`, `updated_at_ms`）：记录“每个主对话已投递到哪一版”，`entry_key='baseline'` 表示已有基线。

校验函数（`entries.ts`）：`MAX_TEXT=4000`（26 行）；`workingStateKind`（42）、`workingStateScope`（48，`space:<id>` 只给 context_gap）、`requireKnownSpace`（61，空间必须存在于 `local_runtime_task_spaces`）、`workingStateText`（72，trim + 非空 + ≤4000）、`workingStateCloseReason`（77）、`closeNoteText`（86，空=无）、`replacesText`（90，**只有 correction 允许 replaces**）、`expiry`（98，必须是未来 Unix ms）；读取 `toWorkingStateEntry`（149，过期未 sweep 的 active 条在读取时按 `done/expired/system` 呈现，`rowClosure` 逻辑）、`readWorkingStateRevision`（169）、`readWorkingStateEntries`（179）、`readWithdrawnWorkingStateEntries`（190）、`readGlobalConstraintExcerpt`（201）、`clearWorkingStateLedger`（220，只在 Bunny 初始化时清）、`exportWorkingStateLedger`（226）、`reportWorkingStateLedger`（238）。

### 1.3 状态迁移图（官方，stateDiagram-v2）

```mermaid
stateDiagram-v2
    [*] --> active : add (actor front/user/compactor)
    active --> active : confirm（清除 inferred；事件 confirm）
    active --> active : 过期 (expires_at_ms 到点；读取即呈现 done/expired，sweep 才写库)
    active --> superseded : update（新条目同 kind/scope，supersedes=旧 id；事件 supersede）
    active --> done : close(done)
    active --> done : close(answered, 必带 note=用户回答)
    active --> done : close(withdrawn, 必带 note=为何不再适用)
    active --> done : sweepExpired() → closeReason=expired, actor=system, closedAtMs=expires_at_ms
    done --> [*] : closedAtMs + 7 天（CLOSED_ENTRY_INJECTION_MS）后不再注入
    superseded --> [*] : 不注入（由替代条目代表）
    note right of active
      写前审核：add/update/close 的 text/replaces/note 先过 reviewBeforeWrite；
      拒绝则抛 WriteReviewBlockedError，库里不落任何字节。
      用户手写（actor=user）不过审核。
    end note
    note right of done
      注入规则 isInjectedWorkingStateEntry(render.ts:43)：
      active 总是；done 仅当 now - closedAtMs < 7 天。
      迟到审核拒绝：review_hidden_at_ms 置位，芯片读取跳过该行。
    end note
```

### 1.4 服务 API（`working-state.service.ts`）

`WorkingStateService`（89 行）：
| 方法 | 行 | 行为 |
|---|---|---|
| `revision()` | 102 | 事件最大 seq |
| `get(id)` | 106 | 读取单条（含过期呈现） |
| `list(filter)` | 114 | 按 kind/scope/status 过滤 |
| `add(input, actor, signal?)` | 137 | 写前审核 → 事务 insert + 事件 add → `armExpiry()` |
| `update(input, actor, signal?)` | 166 | 取现行条目 → 审核 → 插入同 kind/scope 新条（`supersedes=current.id`，保留/继承 source、expiresAtMs 可覆盖）→ 旧条转 `superseded`（事件 supersede）→ `armExpiry()` |
| `close(id, reason, actor, {note, signal})` | 216 | 审核 → 旧条转 `done` 并写 closeReason/closeNote/closedAtMs（事件 close）；用户 actor 的 reason 只允许 `withdrawn|done`（`close` 内 217-220 行） |
| `confirm(id)` | 243 | 用户确认 inferred 条目：清 inferred、事件 confirm；**不改变投递键**（render.ts 注释 97 行） |
| `sweepExpired()` | 263 | 把到期的 active 批量转 done/expired/system；返回条数 |
| `renderHeader(budgetTokens)` | 291 | 先 sweep 再渲染头块（handoff 用） |
| `renderEvidence()` | 300 | 不限预算全文（记忆记录器证据） |
| `renderDelta(delivered?)` | 312 | 先 sweep；按投递基线产出增量行或全量块 |
| `applyCompactorDelta(input)` | 327 | 压缩器 delta：评审（`reviewCompactorDelta` 458）→ 事务内 `applyWorkingStateDelta`；先重放判定（`appliedCompactorOperations`）再写；业务异常不会泄露半条 |
| `pendingHandoffEntries()` | 372 | 尚未被 handoff 头带走的 compactor 条目 |
| `markInHandoff(ids, {clearWithdrawn})` | 396 | 标记 handoffAtMs；按参数清 withdrawn 记录 |
| `start()` / `stop()` | 413/417 | 到期定时器；`MAX_TIMER_MS = 2**31-1`（72 行）分段 |
| `reviewBeforeWrite`（私有） | 429 | 调审核服务；拒绝抛错 |
| `reviewCompactorDelta`（私有） | 458 | 批量评审；超过 `COMPACTOR_REVIEW_DEADLINE_MS = 3_000`（82 行）的结论迟到后走 `checkBeforeDeadline`（505）/`hideCompactorOperation`（538）把已写条目标 `review_hidden_at_ms` |
| 私有 `insert`/`transition`/`event`/`armExpiry` | 613/660/680/693 | 均为事务内写行 + 写事件 |

### 1.5 压缩器 delta（`compactor-delta.ts`，对应 X04 的 ledger_delta）

- `compactorStoredTexts(op)`（100 行）返回一条 op 实际会落库的文本（与写入规范化一致），供写前审核看“真正落库的字节”。
- `appliedCompactorOperations(db, input?)`（137 行）定义“已经写过”的唯一判定：service 跳过其审核、applier 在事务内把它们计为 `replayed`。
- `applyWorkingStateDelta(tx, input)`（284 行）：
  1. 先重放：已写过的 op 计 `replayed += 1`，无论本次审核结论如何都不再写（306-308 行）；
  2. 逐 op 校验：`source-out-of-range`（195，source 引用了输入外的文本段）、`invalid`（71，WorkingStateError）、`duplicate`（247/257，同 text 同 kind 已存在）、`target-not-active`（209，update/close 目标不 active）、`content-review`（审核拒绝的位置，按位置丢弃而不是整批回滚）；
  3. 返回 `{written: entryIds.length, replayed, dropped}`（326-328 行）。
- 不变量：一个 op 要么写出完整的一条+事件，要么不写；部分审核拒绝只丢被拒 op。

### 1.6 注入（render.ts）

- `estimateWorkingStateTokens`（35）用 CJK 感知的字符→token 估算 `estimateCharsToTokensCjkAware`。
- `isInjectedWorkingStateEntry(entry, nowMs)`（43）：active 恒真；`done` 仅当 `nowMs - (closedAtMs ?? updatedAtMs) < 7d`；`superseded` 不注入。
- `truncateByTiers`：按层级**从最旧开始**裁剪直到适配预算；被裁条目计数并在尾行给出 `working_state list` 提示。
- `renderWorkingStateHeader(entries, {nowMs, budgetTokens})`（74）：handoff 头块的账本部分（排序按 createdAt+id）。
- `workingStateDeliveryKey(entry)`（97）：`JSON.stringify([status, closeReason, closeNote, kind, scope, text, replaces, expiresAtMs])`——`confirm` 清 inferred 不改键，所以不重复投递。
- `renderWorkingStateDelta(entries, {nowMs, delivered, fullBudgetTokens, withdrawn})`（123）：
  - 无基线：全量块（`renderFullLedger`，预算 `FULL_BLOCK_LEDGER_TOKENS=2500`），并把所有注入条目写入 `delivered`（被裁的也进基线，之后变化才会被报为“变化”）；
  - 有基线：只列 `workingStateDeliveryKey` 变化的条目；`updatedBy === 'front'` 或（`updatedBy==='compactor' && handoffAtMs !== undefined`）的行**静默**推进基线（因为 Bunny 自己的写入或 handoff 已进历史）；用户改动、到期、未进 handoff 的整理器条目会成行；
  - withdrawn 行：仅在模型可能读过时（`carried` 或基线已有）告知一次。
- `renderGlobalConstraintExcerpt(entries, maxTokens=500)`（195）：只取 `status='active' && scope='global' && kind='constraint'`，**最新在前**，超 500 token 跳过不截断；给派发的任务用（“派发任务遵从的全局约束”）；correction / open_question / space 级条目不外发。

### 1.7 工具（`working-state.tool.ts`）

- `WORKING_STATE_TOOL_DESCRIPTION`（16 行起）——即模型看到的说明（节选要点）：
  - `action: add` 必填 `kind`、`text`；`kind`：`correction`（纠正）/ `constraint`（约束）/ `open_question`（待答问题）/ `context_gap`（已说定、还没写进事项 context.md 的决定）；`scope` 默认 global，只有 `context_gap` 用 `space:<事项 ID>`；`expires_at` 可选 ISO 8601，到期自动关闭；用户纠正时 `text` 写新做法、`replaces` 写被否定做法；`text` 用用户原话的语言写，名字/编号/数字照原文，不要翻译。
  - `update` 必填 `entry_id`、`text`（写完整现行规则，例外也写进去）；旧条变已替代并返回新条。
  - `close` 必填 `entry_id`、`reason`（answered / done / withdrawn）；answered、withdrawn 还必填 `note`（分别写用户回答 / 为何不再适用）；关闭条目连同 note 再列 7 天。
  - `context_gap` 用 `bunny_task_space_context_write` 写进事项 context.md 的“已定事项”后，当轮用 `close(done)` 关闭。
  - `list` 只读，可按 kind、scope、status 过滤，返回条目与账本版本；注入被截断的条目用它读全。
  - 写前审核：命中时这条不写入（不会写入一半），只返回被拒内容的位置和长度，**不回显原文**；换成中性概括说法后重试。
- `createWorkingStateTool(service, source, input)`（137 行）；`initializeWorkingState`（`initialize.ts:9`）只对 `input.agentName === agentName` 的 Bunny 主对话提供该工具（`tools()` 内检查），**不给子任务/子代理**。

### 1.8 创建时机、重启恢复、与压缩的关系（官方）

- 创建：模型在用户给出纠正/约束/未决问题/事项 gap 时调用 `add`；用户在设置页“近期约定”里也可写（actor=user）；压缩器在压缩时通过 ledger delta 写（actor=compactor）。
- 重启：账本在 Bunny 独立库，进程重启数据仍在；`clearWorkingStateLedger`（entries.ts:220）只在 Bunny 初始化时调用（迁移 v3 注释：“条目只在 Bunny 初始化时删除”）。
- 压缩前/后：每轮头块（handoff header）用 `renderHeader`；压缩提交时压缩器输出 ledger delta 经 `applyCompactorDelta` 原子写入；全量块（无基线）发生在压缩后（“A full block follows a compaction, which clears the baseline”）。
- 投递基线：调用方只有在块已进历史后才记录 `delivered`（`renderDelta` 注释：`The caller records delivered only after the block is in history`）。

## 2. 官方与移动端实际着地的对照（摘要）

| 维度 | 官方 working state | 移动端 `bunny_context_notes` | 移动端 notes 的 `work_ledger` 工具 |
|---|---|---|---|
| 表 | `local_runtime_working_state_entries/_events`（独立库） | `bunny_context_notes`（主私库） | `bunny_mobile_notes`（data JSON，与 memory 共用） |
| kind | correction/constraint/open_question/context_gap | constraint/correction/open_question/decision/artifact_ref | constraint/correction/question（要求 kind） |
| status | active/superseded/done | active/closed | 无（靠替换语义） |
| close reason | done/answered/withdrawn/expired | done/answered/withdrawn（默认 done） | 删除即消失 |
| 时间协议 | expires_at_ms 到期自动关闭 + 7 天注入窗 | 无 TTL；close 后仍可 `listNotes(includeClosed:true)`，是否注入由摘要构建决定（Stage 3 核对） | 无 TTL |
| 来源 | source_session_id/message_id/at_ms | source_msg_ids_json（≤50，合并去重） | sourceId = 触发用户消息 id；sourceIds ≤24 |
| 事件/审计 | working_state_events（seq 为版本，operation_id 唯一） | 无事件表；summary.version 兼作版本 | notes.version（整表 CAS） |
| 持久化版本 | 事件 seq | `bunny_context_summaries.version` + generation + checkpoint | version |
| 幂等 | operation_id 唯一索引 + 重放判定 | commitCompaction 以 expectedVersion + expectedCutoffMsgId + generation 做 CAS，冲突返回 `conflict` | compare-and-swap version |
| 写前审核 | 有（reviewBeforeWrite / reviewCompactorDelta，迟到拒绝标 review_hidden_at_ms） | 无 | notes 的 `clean` 过滤控制字符 + 敏感词（不是审核服务） |
| 用户确认 | 仅 inferred 条目需 confirm | 无 inferred | 全部写入都要审批 |
| 注入 | delta 增量（基线去重）+ handoff 头 + 全局约束 500 token 外发 | 摘要块（见 09/10 阶段） | 全部 items 作为 system 文本（无 token 差量） |
| 工具名 | `working_state` | 无（压缩写入） | `work_ledger`（模型只能 propose） |
| 上限 | text ≤4000 字符；头块预算可变；全量块 2500 token；约束摘要 500 token | text ≤4000；summary ≤32768；coveredTurns ≤5000；notes 操作 ≤50/次；close note ≤1000 | key ≤32、text ≤160、每 scope ≤12 条 |

## 3. 移动端细节（真实代码链路）

### 3.1 `bunny_context_notes`（`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs`）

- 常量：`NOTE_KINDS=['constraint','correction','open_question','decision','artifact_ref']`（7 行）；`NOTE_CLOSE_REASONS=['done','answered','withdrawn']`（8 行）；`MAX_TEXT_CHARS=4000`（9）、`MAX_SUMMARY_CHARS=32768`（10）、`MAX_COVERED_TURNS=5000`（11）、`MAX_SOURCE_IDS=50`（12）。
- 表（60-95 行）：`bunny_context_summaries(session_id PK, version, cutoff_msg_id, cutoff_turn_id, covered_turns_json, summary_text, source_fingerprint, summary_model, summary_budget_tokens, created_at_ms, updated_at_ms)`；`bunny_context_notes(id PK, session_id, kind, text, status, source_msg_ids_json, created_at_ms, updated_at_ms, closed_at_ms, close_reason, close_note)` + 索引 `(session_id,status,created_at_ms)`；`bunny_context_generations(session_id PK, generation)`；`bunny_context_checkpoints(session_id PK, generation, version, digest, payload)`。
- 写入唯一入口 `commitCompaction`（269 行）：校验 → 事务（`BEGIN IMMEDIATE`）→ `sessionExists` 查删、generation 比对、version+`cutoffMsgId` CAS → 若 `resetLedger===true` 把该会话所有 active note 置 closed/withdrawn，`close_note='checkpoint source no longer present'` → 应用 notes 操作（add/update/close，≤50 条）→ 写摘要（insert 或 update）→ 写 **单份冗余 checkpoint**（同 generation 的 payload + sha256 digest）→ 返回 `{status:'committed', summary, applied}`，任一步失败/冲突返回 `{status:'conflict'}`。
- 恢复：`getSummary`（240 行）读取摘要行与备份印章（`readSeal`）；若 `digest(snapshot) !== backup.digest` 则 `recover`（208 行）从 checkpoint 恢复摘要与 active notes；`recover` 会校验 generation、version、sessionExists、note 不重复等，任何不合规抛 `context_state_invalid`。
- 历史失效：`invalidateHistory(sessionId, expectedGeneration, resetSummary)`（108 行）：校验 generation 与 session 存在；SAVEPOINT 内 generation+1、删 `bunny_child_context`/`bunny_child_rounds`（该 owner 的）、删 checkpoint；若 `resetSummary` 再删 summaries 与 notes。
- 与 notes/memory 隔离：表注释明确 `invalidateHistory` 从不动 `bunny_mobile_notes`。

### 3.2 `work_ledger` 工具（`bunny-notes.mjs`）

- schema 与限制见 05 §7.1；`kind` enum 只有 `constraint/correction/question`；`scope(kind)==='ledger'` 才允许 `work_ledger`（`propose` 122-126 行校验 `scope(kind) === (name==='remember' ? 'memory':'ledger')`）。
- 注入与 memory 共用 `context()`：ledger 条目**不受 `enabled` 开关控制**（`memoryOf` 只过滤 memory；notes 数组总是注入），即关掉长期记忆后，工作约束/纠正/未决问题仍会注入。
- 审批：所有 `work_ledger` propose 都要 `commit({allow:true, targetVersion})`；未批准不会落库。

### 3.3 移动端状态迁移图

```mermaid
stateDiagram-v2
    [*] --> active : commitCompaction(op:'add')
    active --> active : commitCompaction(op:'update', 合并 source ids)
    active --> closed : commitCompaction(op:'close', reason done/answered/withdrawn)
    active --> closed : commitCompaction(resetLedger=true) → withdrawn / 'checkpoint source no longer present'
    closed --> [*] : invalidateHistory(resetSummary=true) 删除
    state "bunny_context_notes" as S
    note right of active
      无 TTL、无 expires、无 supersede 链（update 原地改）
      无事件表、无写前审核、无推断标记
    end note
    note right of closed
      listNotes(includeClosed:true) 可见；是否注入由摘要构建决定
    end note
```

## 4. 差距清单（详细字段见 `08-MEMORY-GAP.md`）

| 编号 | 差异 | 状态 |
|---|---|---|
| M-G06 | 移动端无官方 `working_state` 等价账本（kind/状态机/事件/幂等/TTL/投递基线/审核全缺） | MISSING（官方能力）＋自研替代 DIFFERENT |
| M-G07 | 移动端 `work_ledger` 与压缩 `bunny_context_notes` 两套并存但互不同步（模型在对话里写的约束不会进压缩账本，压缩写的 decision 也不经用户批准） | DIFFERENT |
| M-G08 | 官方全局约束摘要 500 token 外发给派发任务；移动端派任务时是否注入 `notes` 约束需在 Stage 3 核对（当前 `notes.context()` 只进主聊 system） | PARTIAL / UNKNOWN |
