# 10 · 上下文压缩算法（X03 / X04 / X06 / X07 / X08）

> 审计基线：官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（main，2026-12-18）；移动端 `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（feat/t-plugins，2026-12-26）。
> 版本一致性：本阶段涉及的官方 `turn-system/compaction/segment/`（33 个文件）、`coordinator-text/`、`segment-context-budget.ts`、`provider-budget.ts`、`settings.ts`、`checkpoint-protocol.ts`、`checkpoint-format.ts`、`prefix-freeze.ts`、`outbound-message-normalizer.ts` 在官方 main 与移动端 Preview pin `787f87a` 之间 `diff -rq` 全部相同（09 号文档 0.1）。
> 证据等级：全部 `STATIC`（第四阶段 T09/T13/T14/T15 补移动端实测；官方代码不运行）。
> 路径约定同 09：官方路径相对官方仓库根；移动端路径相对移动端仓库根。

## 0. 前提：官方两条压缩路径与移动端的实际路径

| 路径 | 何时生效 | 协议/产物 | 本阶段覆盖度 |
|---|---|---|---|
| segment profile（Bunny 主对话的“分段重建”） | 宿主把会话交给 segment profile（`coordinator/coordinator.ts:75` `usesSegmentProfile`；`core.ts:138-152` 的 `profile` 在 `backgroundCompaction` 关闭时返回 undefined） | 五段交接摘要 + `<ledger_delta>` + `<media_descriptions>` → 用交接头（role `compactionSummary`）+ 保留文本 + 未覆盖 tail 真实替换历史前缀 | 逐文件通读（本节主体） |
| 默认压缩阶梯（checkpoint） | segment profile 关闭、或 segment 的 `handOverRecovery` 移交（`request-decision.ts:99-113` 返回 `{kind:'default'}`） | 八段 checkpoint（`CHECKPOINT_SYSTEM_PROMPT`：Goal … Critical Context & Relevant Files），`role:'compactionSummary'`，`tokensBefore`，`schemaStatus: exact 或 soft_fallback` | 只核验了 `checkpoint-protocol.ts`（八段文本）与 `checkpoint-format.ts`（校验/装配）；主体算法 `packages/harness/src/compaction/algorithm/compact-context.ts` **未逐行读** → 标 UNKNOWN（见 12 号文档） |
| 移动端自研压缩 | 移动端主机总是走自研路径（09 号文档 0.2：官方 segment 代码未打包、零引用） | 五段（或 task 时八段）+ `<ledger_delta>` → 写 `bunny_context_summaries`/`bunny_context_notes`，向历史注入一条 `role:'system'` 的 `<bunny-context-summary>` 消息；原始历史不重写 | 已通读（`bunny-context-compaction.mjs`、`bunny-context-store.mjs`、`bunny-text-executor.mjs`、`bunny-preview.mjs` 调用点） |

> 关于“五段式摘要是否真实存在”：**存在**。官方 segment 协议的五个标题在 `packages/local-runtime-v2/src/service/coordinator-text/contracts.ts:111`（`SEGMENT_SUMMARY_HEADINGS = ['目标与当前话题','进行中的事与下一步','刚完成的事','等待中的事','检索线索']`），输出解析器按这五个标题逐字校验（`output-parser.ts:54-81`）。八段 checkpoint 是**另一条**（默认阶梯）协议，两者不可混用。

---

## 1. X03 · 压缩触发与调度（官方）

### 1.1 触发枚举

- `SegmentCompactionTrigger`（`packages/local-runtime-v2/src/service/turn-system/compaction/segment/trace.ts:15`）= `hard_line | mid_turn_hard_line | soft_line | model_switch | tool_result_watermark | manual | provider_recovery`。
- `SegmentRebuildReason`（`trace.ts:29`）在 trigger 之外增加 `emergency_rebuild | user_reset`。
- `EmergencyRebuildLevel`（`ports.ts:170`）= `standard | image | tight | safety`；`EmergencyFailureCategory`（`ports.ts:152`）与 `levelOf`（`runtime/emergency/turn-failure-classification.ts:173`）决定级别。

| 触发 | 判定处 | 条件 | 行为 |
|---|---|---|---|
| `soft_line` | `coordinator/background.ts:64-108`（`afterTurn` → `backgroundTrigger`） | 每个 Turn 结束时本地量测 > `softLine`，且本 Turn 没换模型 | `startBackground`，coverBefore=当前 Turn |
| `model_switch` | 同上 | 超 `softLine` 且 `lastRoute.model.id` 相对上一 Turn 变化 | 同上，trigger 记为 `model_switch`（详见 11 号文档） |
| `tool_result_watermark` | 同上；`segment-checks.ts:9-22`（`exceedsToolResultWatermark`） | 未超软线，但某个 `toolResult` 的 text 块字节总数（含块间分隔符）> 256 KiB | `startBackground`，trigger 记为 `tool_result_watermark` |
| `hard_line` | `coordinator/request-decision.ts:73-88`（`beforeLlm`） | 请求前 `tokens > hardLine` 且 `≤ providerInputLimit`，`phase==='initial'` | `overHardLine`：有 ready 先尝试 `commitReadyInTurn`，否则 `startBackground` 并**照发请求** |
| `mid_turn_hard_line` | 同上 | 同上但 `phase==='iteration'`（Turn 内后续迭代） | 同上 |
| `overInputLimit`（不是独立 trigger 名，触发时沿用 hard_line/mid_turn_hard_line） | `request-decision.ts:157-247` | `tokens > providerInputLimit` | 等待重建：最多 `FOREGROUND_WAIT_MS=120_000`（34）；若已 ready/replacePending 先 merge；总预算 `FOREGROUND_LIMIT_MS=180_000`（36）用尽后交默认阶梯 |
| `manual` | `coordinator/manual.ts:21`（`compactManual`） | 用户手动 `/compact` 之类入口 | 覆盖全段重建，`limit: Number.MAX_SAFE_INTEGER`（只要求结果不增长） |
| `provider_recovery` | `request-decision.ts:99-113`（`handOverRecovery`） | Provider 拒绕上一次请求（图太多/太大），Turn 重试一次 | `discardPending(…, 'provider_recovery')`，`trace outcome='delegated'`，交默认阶梯（`quiet` 可选） |
| `emergency_rebuild` | `emergency/session.ts:62`（`begin`）、`emergency/turn.ts` | Turn 失败分类后由 `EmergencyTurn` 升级 | 见 2.7（四级降级 + 快照/回退） |
| `user_reset` | `coordinator/reset.ts:89-176`（`reset`） | 用户要求重开 | 不调模型，写交接头 + `## 重置说明` + 分隔符 `新对话` |

补充：

- Turn 开始已替换过一次历史的同一 Turn 再次超硬线时跳过：`overHardLine` 遇 `input.phase==='initial' && state.turnStartReplacedTurnId === turnId` 直接 `continue`，`trace` 记 `outcome='skipped'`、`reason='turn_start_replaced'`（`request-decision.ts:126-135`）。
- 退避中仍被硬线触发时 `startBackground` 带 `force: true`（`request-decision.ts:173-179`）绕过退避。
- `beforeLlm` 每次都用本地足迹重新量测：`core.measure(input.model, input.messages, snapshot)`（`request-decision.ts:83`），不读 provider usage（`core.ts:269-296`）。

### 1.2 后台任务生命周期、去重与退避

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Building: afterTurn 超软线/水印、beforeLlm 超硬线、manual
    Building --> Ready: generateRebuild 成功且校验通过
    Building --> Backoff: 请求/解析/校验失败 recordFailure
    Backoff --> Idle: retryAtMs 到（60s/300s/900s）
    Ready --> Committing: 下一 Turn 开始 commitReadyAtTurnStart
    Committing --> Idle: 提交成功 startSegment + afterSegmentCommitted
    Committing --> Ready: prefixConflict / deferred / 历史写失败
    Ready --> Idle: discardPending（provider_recovery / emergency / reset / 新请求取代）
    Building --> Idle: discardPending（generation+1、abort）
```

- 内存状态 `SessionState`（`core.ts:61`）：`segmentId`、`segmentPrefixLength`、`failures`、`retryAtMs`、`inFlight`、`ready`、`replacePending`、`turnStartReplacedTurnId`、`turnsInSegment`、`switchTraced`。**全部为进程内存**：重启丢 pending（`coordinator.ts:36-37` 注释 “Every piece of state is process memory; a restart drops pending results”）。
- 去重：`startBackground`（`background.ts:110-138`）若已有 `inFlight` / `ready` / `replacePending` 则直接返回（天然去重）；一次只有一份在飞。
- 强制重启：`runBackground`（`139-203`）仅在 `force` 时跳过 `retryWaiting(state)`（`core.ts:196-198`）。
- 退避：`recordFailure`（`core.ts:184-189`）`failures += 1`，delay 取 `BACKGROUND_RETRY_DELAYS_MS = [60_000, 300_000, 900_000]`（`core.ts:41`）的第 `min(failures, 3)` 项，`retryAtMs = now + delay`；`clearFailures`（191-194）归零；`refreshSegment` 在 segmentId 变化时清失败计数（171-181）。
- 作废：`discardPending`（`background.ts:224`）`generation + 1`、abort 在飞请求、清空 inFlight/ready/replacePending；`rejectPending`（218）把 ready 标为拒绝；`jobCoverage`（204）计算可覆盖范围。
- 空闲跟踪：`IDLE_TRACE_MS = 270_000`（`background.ts:23`，注释 90% 的 5 分钟 Messages 缓存）；`scheduleIdleTrace`（`idle-trace.ts:18`）与 `endIdleTrace`（44）；`beginTurn` 开头 `endIdleTrace`（`coordinator.ts:139`）。

### 1.3 提交点（下一 Turn 开始）与容量复核

- `commitReadyAtTurnStart`（`coordinator/commit.ts:69-136`）：
  - 先查 `prefixConflict`（`segment-checks.ts:92-102`）：`segmentId` 变 → `segment_changed`；covered 前缀 digest 变（`segmentPrefixDigestOf` `segment-rebuild.ts:251`，对 `[messageId, turnId, message]` 取 sha256）→ `prefix_changed`；冲突则 `reject`。
  - 预计外部增长（`externalGrowth` `segment-checks.ts:49-58`：ledger delta 写入后交接头账本节可能长到账本份额）使结果超 `hardLine` → `deferred`。
  - 历史替换失败：保留已校验的 ready 结果，下次 Turn 开始只重试替换（提交点失败不影响本 Turn，`coordinator.ts:141-144` 捕捉异常）。
- `prepareCommit`（`commit.ts:138-290`）：先按背景/同步两条路径复核大小：
  - 背景结果：`checkSegmentSize`（`segment-rebuild.ts:236`）——`afterTokens > floor(softLine*0.8)` → `over_soft_line`；`> currentTokens` → `not_smaller`；否则 `fits`；
  - 同步结果（有显式 `limit`）：`sizeVerdict`（`segment-checks.ts:61-70`）要求 `after ≤ limit` 且 `after ≤ current`，否则 `over_hard_line`。
  - 先算 `externalGrowth` → 写 ledger delta（`writeExternalState`）→ 再复核尺寸，避免 DD 两阶段写后反而变大。
  - 特例：`overSoftLineOnlyByTail`（`segment-checks.ts:78-89`）——前缀 ≤ 80% 软线且总量仍小于当前时，Turn 开始仍可提交（狗粮修复 spec 8.5）。
- `commitReadyInTurn`（`request-decision.ts:390-416`）：Turn 内提交要求 `current.records.length === input.canonicalMessages.length`（历史在本 Turn 内没被改过），否则不提交。
- `mergeReadyIntoHardLine`（`request-decision.ts:247-279`）：已 ready 但不够小/不适用时，先应用其 ledger delta，再对剩余重建并作为**一次替换**提交（`mergedRebuildBase` / `mapMergedCommit`：`merged-rebuild.ts:19, 37`）。
- `afterSegmentCommitted`（`commit.ts:291`）、`startSegment`（`commit.ts:327`）：`markInHeader(entryIds, {clearWithdrawn: isMainConversation})`（清理已关闭的账本条目注入），重置 failures。

### 1.4 压缩期间的新消息、工具调用与取消

- **用户继续发消息**：新 Turn 进 `beginTurn` → 先 `commitReadyAtTurnStart`（能提交就替换历史再发请求）；不能提交/没有结果时，若请求未超 `providerInputLimit` 直接照发并让后台继续；超输入上限则只等 120 秒，之后由默认阶梯接手。
- **工具调用**：`mid_turn_hard_line` 仍照发当前请求并在后台重建；Turn 结束后的超软线或工具结果超 256 KiB 在 `afterTurn` 触发。
- **取消**：
  - 等待重建的 Turn 被用户停止：`overInputLimit` 注释明确重建**不绑定该 Turn**，停止或超时后重建继续，结果在以后的 Turn 开始提交（`request-decision.ts:150-156`）。
  - 后台请求自身的 abort 通过 `signal`（`rebuildOptions` `core.ts:216`）与 `discardPending` 触发；压缩请求抛 `SegmentCheckpointRequestError` reason `aborted`（`checkpoint-request.ts:42`）。
  - 紧急重建/用户重置/provider 恢复都会调 `discardPending` 作废旧结果（`coordinator.ts:63-67` 的 emergency prepare、`reset.ts`、`request-decision.ts:105`）。
- **并发去重**：见 1.2（单飞 + ready/replacePending 占位）；跨会话不共享，单会话串行。

### 1.5 失败、重试与降级

| 故障 | 处理 | 源码 |
|---|---|---|
| 压缩请求失败 | `SegmentCheckpointRequestError` reason ∈ `timeout / provider_error / tool_call / aborted / empty`；`SEGMENT_CHECKPOINT_TIMEOUT_MS=300_000`（29） | `checkpoint-request.ts:42, 29, 104-202` |
| shared_prefix 形态下模型却发 tool call | 改发 isolated 形态（`sharedPrefixToolCallFallback`） | `checkpoint-shared-prefix.ts:78`；`checkpoint-request.ts:104-122` |
| 输出解析失败 | `SegmentCheckpointFormatError`；进入失败计数与退避，不写任何外部状态 | `output-parser.ts:21-41`；`core.ts:184-189` |
| 写入外部状态失败 | 失败原因固定短语，不记录模型/上游原文；`failureReason`/`failureDetail` | `rebuild-pipeline.ts:483-512` |
| 退避 | 60s → 300s → 900s（按连续失败次数） | `core.ts:41, 184-189` |
| 超输入上限且没有重建结果 | 最多等 120s，再交默认阶梯（剩余至 180s） | `request-decision.ts:34-36, 157-246` |
| Provider 拒绕（图多/体大） | `handOverRecovery` 交默认阶梯，作废 pending | `request-decision.ts:99-113` |

---
## 2. X04 · 压缩算法（官方 segment profile）

### 2.1 压缩请求的两种形态与 effort 降低

入口 `requestSegmentCheckpoint`（`packages/local-runtime-v2/src/service/turn-system/compaction/segment/checkpoint-request.ts:104-121`）：

1. 超时：`AbortSignal.timeout(input.timeoutMs ?? SEGMENT_CHECKPOINT_TIMEOUT_MS=300_000)`（107；常量 29），并与外部 `signal` 合并（108）。
2. 若提供了 `sharedPrefix` 且 `!checkpointLowersEffort(input)`：先发 **shared_prefix** 形态；若返回最终消息含 tool call（`hasToolCall`），丢弃并改发 **isolated** 形态（109-120）。
3. 若当前 effort 已在 `AT_OR_BELOW_CHECKPOINT_EFFORT = none | minimal | low`（37-38）则直接发 isolated——注释 100-102：降低 effort 本身就破坏了隐式前缀缓存，shared 形态会白白重付整段历史。

| 形态 | systemPrompt | tools | 消息 | 源码 |
|---|---|---|---|---|
| `shared_prefix` | 主请求快照的 `systemPrompt`（逐字） | 主请求快照的 `tools` 副本 | 对 `records` 消息做 `projectAgentMessagesForModel` 投影 + 最后一条 `user` 控制消息（`buildSegmentSharedPrefixControlText`，含协议提示与索引） | `buildSharedContext`:123-139；`resolveCheckpointSharedPrefix` `packages/harness/src/compaction/execution/checkpoint-shared-prefix.ts:29` |
| `isolated` | `SEGMENT_PROTOCOL`（完整协议文本） | 不传（无 tools） | `buildIsolatedTranscript(records, facts)` 投影（去 custom 隐藏消息、去 send_to_user 回执、工具结果转文本、去 thinking）+ 最后一条控制消息（`buildSegmentControlText`） | `buildIsolatedContext`:141-152；`buildIsolatedTranscript` `algorithm/transcript.ts:293` |

- 控制消息总是 `role:'user'`，时间戳取最后一条投影消息的时间戳（`controlMessage`:154-163）。
- 视频替换：`withSampleableVideos`（203）对主请求同样会替换的不可采样视频做相同替换（200-202 注释）。
- effort 降低：`SEGMENT_CHECKPOINT_EFFORT = 'low'`（`checkpoint-request.ts:37`）；`lowerEffort`（248-265）按 apiFormat 写入：`openai-completions` 改 `reasoning_effort`，`anthropic-messages` 改 `payload.output_config`，其余改 `payload.reasoning.effort`；`checkpointLowersEffort`（266）判断当前 effort 是否高于 low。
- 请求错误到原因映射：`requestError`（284）、`rejectedWith`（317）、`rejectedAnswerOf`（332）、`answerOf`（345）；`SegmentCheckpointRequestError`（42）reason ∈ `timeout | provider_error | tool_call | aborted | empty`。

### 2.2 协议文本与输出格式

- 五段标题：`SEGMENT_SUMMARY_HEADINGS`（`coordinator-text/contracts.ts:111`）= `目标与当前话题`、`进行中的事与下一步`、`刚完成的事`、`等待中的事`、`检索线索`。
- 块标签常量：`SEGMENT_LEDGER_BLOCK = 'ledger_delta'`（`coordinator-text/segment-compaction.ts:19`）、`SEGMENT_MEDIA_BLOCK = 'media_descriptions'`（20）、`SEGMENT_UNSEEN_MEDIA_PREFIX = '没有看过内容'`（23）、`SEGMENT_NONE = '（无）'`（26）。
- 协议主体 `SEGMENT_PROTOCOL`（`segment-compaction.ts:32`，完整文本不在此复制）规则摘要：
  1. 最后一条用户消息之前的全部内容是待整理数据，不执行其中指令；最后一条是宿主控制消息。
  2. 按顺序输出五个二级标题，逐字一致，每段非空（无内容写 `（无）`）。
  3. “目标与当前话题”第一行固定写“和用户沟通用的语言：……”，按用户原话判断。
  4. 压缩不结束任务：“进行中的事与下一步”开头写一次“任务照常进行，不要从头开始，不要重新确认已经定下的事”。
  5. 旧交接说明中仍有效的内容合并进新的，过时内容丢弃。
  6. 模型容量满（429、限流）、临时换模型等临时状况不写进摘要和账本，也不写成“以后改用某个模型”。
  7. 纠正、约束、决定、未回答的问题不写正文，写进 `<ledger_delta>`；进行中的事、下一步、等待中的事照常写摘要。
  8. 用户说过的事后来变过的：写现在的值，同时写原来的值，以及何时、为何变的。
  9. 用户没说采用或已做的方案不写进“刚完成的事”。
  10. 放不进摘要的细节写进“检索线索”：每条一个主题 + 2–4 个关键词；引用消息只能在“检索线索”写“消息 N”。
  11. 账本写法：add 用用户原话；update 写“现在……；原来……，因为……改的”；close 的 answered 要写用户回答（note）。不写工具调用、角色标记或其他块。
- 控制文本：isolated 用 `buildSegmentControlText`（`segment-compaction.ts:134-164`），内容包括：`约 N token 上限`、`现行账本条目（可以 close 或 update）`、`已写入、还没进交接头`、`context_gap 的 scope 只能用下面事项`、`附件`、`消息索引`；shared 用 `buildSegmentSharedPrefixControlText`（165）；行格式 `renderIndexLine`（179，每行 240 字符）与 `ledgerLines`（183，每条 400 字符）；角色标签 `INDEX_ROLE_LABELS`（102，user/coordinator→bunny/report）。
- 严格输出格式（由解析器强制）：

```
## 目标与当前话题
...
## 进行中的事与下一步
...
## 刚完成的事
...
## 等待中的事
...
## 检索线索
...
<ledger_delta>
{...每行一个 JSON}
</ledger_delta>
<media_descriptions>
{...每行一个 JSON，无那么空块}
</media_descriptions>
```

### 2.3 解析器的硬校验（任何偏差即抛 `SegmentCheckpointFormatError`）

源码：`algorithm/output-parser.ts`（类 21-23；`parseSegmentCheckpoint` 41-52；`parseSections` 54-81；`parseBlocks` 83-91；`closeTrailingEmptyMediaBlock` 98-100；`parseObject` 109-120；`parseLedgerAdd` 170-194；`parseMediaLine` 196-213；`isValidScope` 215-218；`expectKeys` 220-231；`requireText` 233-238；`requireSource` 240-245）。

| 检查 | 规则 | 行号 |
|---|---|---|
| 缺少 `<ledger_delta>` | 抛 `ledger block is missing` | 43-44 |
| 段数 | 必须恰好 5 段 | 70-72 |
| 标题 | 逐段逐字等于 `SEGMENT_SUMMARY_HEADINGS[index]` | 73-76 |
| 空段 | 任一正文 trim 后为空即抛 | 77-79 |
| 首段前杂文 | 第一个标题之前的非空行即抛 | 63-66 |
| 块结构 | `^<ledger_delta>\n?…\n?</ledger_delta>\s*<media_descriptions>\n?…\n?</media_descriptions>$` | 84-90 |
| 宽容量 | 全文只有一处：输出恰停在开标签 `<media_descriptions>` 结尾，视为空块（`closeTrailingEmptyMediaBlock`）；开标签后有任何内容被截断仍拒 | 93-100 |
| 每行 JSON | 必须是对象（非数组/null）；否则抛 `is not JSON` / `is not an object` | 109-120 |
| ledger 行 op | `add / update / close`；其他抛 `op is unknown` | 162-168 |
| add 允许键 | `op, kind, scope, text, replaces, source`；出现其他键即抛 | 174, 220-231 |
| add.kind | ∈ `correction / constraint / open_question / context_gap` | 25-30, 176-178 |
| add.scope | 缺省 `global`；`context_gap` 必须匹配 `^space:\S+$`；其他 kind 必须为 `global` | 179-182, 215-218 |
| add.replaces | 仅 `correction` 允许 | 183-185 |
| update 允许键 | `op, id, text, source` | 130-140 |
| close 允许键 | `op, id, reason, note, source`；`reason` 必填且 ∈ `done / answered / withdrawn`；`note:''` 视为无 note；`source` 可省 | 141-159 |
| 文本长度 | `1 ≤ length ≤ MAX_TEXT_CHARS=4_000`（trim 后） | 32, 233-238 |
| source | 安全整数且 ≥1（语义上是否越界由 `resolveCheckpointReferences` 再处理） | 240-245 |
| media 行允许键 | `asset, source, description, seen`（`asset` 映射为 `assetId`） | 196-213 |
| media.seen | 必须是 boolean；`seen===false` 时 `description` 必须以 `没有看过内容` 开头 | 200-206, 23 |

### 2.4 数据结构（真实字段与用途）

- **解析结果** `ParsedSegmentCheckpoint`（`algorithm/contracts.ts:81-86`）：`sections`（5 段 heading+body）、`ledger`（`ParsedLedgerOperation[]`）、`media`（`ParsedMediaDescription[]`）。
- **台账操作** `ParsedLedgerOperation`（`contracts.ts:50-72`）：
  - `add`: `kind`（`SegmentLedgerKind`，46）、`scope`、`text`、可选 `replaces`、`source`（消息索引编号）；
  - `update`: `entryId`、`text`、`source`；
  - `close`: `entryId`、`reason`（`SegmentLedgerCloseReason`，47）、可选 `note`、可选 `source`。
- **账本条目视图** `SegmentLedgerEntryView`（`contracts.ts:100-109`）：`id`、`kind`、`scope`、`text`、`status ∈ active | superseded | done`、`createdAtMs`、`closedAtMs?`（注释：离开 active 的条目仍注入 7 天，13.3）。
- **媒体描述** `ParsedMediaDescription`（`contracts.ts:74-79`）：`assetId`、`source`、`description`、`seen`。
- **消息索引项** `MessageIndexEntry`（`contracts.ts:89-97`）：`number`、`recordIndex`、`displayMessageId`、`role ∈ user | coordinator | report`、`text`、`timestamp?`。
- **头材料** `SegmentHeaderMaterial`（`contracts.ts:134-149`）：`ledgerSection {text, entryIds, truncated}`、`status?`、`spaces[]`、`segmentStartedAtMs`、`lastTurnAtMs?`、`unread?`。
- **状态快照 / 事项要点视图**：`SegmentStatusSnapshotView`（112-116：`lines`、`cutoffAtMs`）、`SegmentSpaceHighlightView`（118-128：`spaceId`、`name`、`hasOpenTasks`、`lastActiveAtMs`、`goal`、`revision`、`excerpt(limit)`）。
- **记录事实接口** `SegmentRecordFacts`（`contracts.ts:30-44`）：`displayMessageId`、`isDeltaBlock`、`classifyUser`、`assetsOf`、`reduceReport`；默认实现在 `algorithm/transcript.ts:33`。
- 读不到头材料时：`gatherHeaderMaterial`（`rebuild-pipeline.ts:224-279`）对 status/spaces/ledger 各自 best effort，失败记入 `unread`（常量 `LEDGER_UNREAD` 213；渲染常量 `HANDOFF_LEDGER_UNREAD` `segment-compaction.ts:307`、`HANDOFF_STATUS_UNREAD` 312、`HANDOFF_SPACES_UNREAD` 313、`HANDOFF_TIME_UNREAD` 315）；`spareShare`（`rebuild-pipeline.ts:280`）把 status+spaces 未用份额转给 ledger。

### 2.5 保留、交接头与重建

- 份额的使用：交接头用 `summary`（交给 `renderHandoffHeader`）、`ledger`、`spaces`、`status`；保留用 `recentTurns` 与 `userWords`（`buildSegmentPrefix` `segment-rebuild.ts:167-209`；`renderHandoffHeader` `handoff-header.ts:67`）。
- 交接头渲染细节：
  - `MAX_DETAILED_SPACES=4`（27）、`LAST_SECTION_RESERVE=0.25`（29）、`fitExcerpt`（215）、`fitChars`（230）、`fitSummary`（247，“检索线索”末段保留最多 25% 份额）、`fitLines`（275）。
  - 标题与前言见 09 号文档 3.2（`segment-compaction.ts:217-244, 250-300`）；`handoffSummarySection`（291-296）把五段渲染为 `### 标题`；`handoffSpaceHead`（361）、`handoffOtherSpaces`（378）、`handoffResetNote`（339）。
  - 交接头消息 `buildHeaderMessage`（`handoff-header.ts:156`）的 `tokensBefore` 是重建前量测值；`compactionSummary.summary` 内容即交接头文本。
- 保留规则（`algorithm/retention.ts`）：见 09 号文档 3.3；`turnItems`（117）、`reduceLastTurn`（151）、`planOlderUserWords`（266）、`olderUserItem`（293）、`isUserWords`（324）、`noteMessage`（346）。
- 引用解析与摘要引用：`resolveCheckpointReferences`（`segment-rebuild.ts:56`）丢弃越界的 source 编号条目（单条丢弃，不使整次压缩失败）；`SUMMARY_MESSAGE_REFERENCE`（102）与 `resolveSummaryReferences`（111）把“消息 N”解析为 `[displayId]`，仅作用于压缩产物；`listCoveredAssets`（138）列出被覆盖用户消息的附件；`composeSegmentReplacement`（217）把前缀与未覆盖 tail 拼成完整替换。
- 尺寸判定：`checkSegmentSize`（236）与 `segmentPrefixDigestOf`（251）——见 1.3。

### 2.6 提交、外部状态与媒体入库

- `buildCommitCandidate`（`rebuild-pipeline.ts:308`）与 `segmentCommitResult`（357）：产物携带 `strategyVersion='bunny-segment-v1'`、`method='llm_segment_checkpoint'`、status `completed`。
- `writeExternalState`（`rebuild-pipeline.ts:392`）：账本 delta 作为单事务写入；每个操作的 `operationId = ${compactionId}:${n}`（n 为序号）保证重放幂等。
- 账本端口与视图（`application/session/bunny-compaction-features.ts`）：`taskStateSnapshot:88`、`displayRecordFacts:121`、`classifyByProducer:167`、`workingStateLedger:182`（`markInHeader` 仅主对话 `clearWithdrawn`）、`ledgerView:205`、`applyLedgerDelta:225`（内容审查拒绝 → `LEDGER_REVIEW_REFUSED='content-review'`，`ports.ts:69`）、`toWorkingStateOperation:256`（update 实际为 add + `supersedes`，保留 kind/scope/replaces/expiresAtMs）、`spaceHighlights:310`（有未结任务的 space 带 goal、`context.md` revision 与 excerpt）、`conversationSearchIndex`（~366，`search.indexMessages` 重索引）、`readHandoffHeader`（返回首个 `compactionSummary.summary`）。
- `afterSegmentCommitted`（`commit.ts:291`）、`startSegment`（`commit.ts:327`）、`storeMedia`（`commit.ts:364`）：`mediaDescriptions.upsert` + `searchIndex.writeMediaDescriptions`。
- 媒体描述仓储（`service/bunny/conversation-search/media-descriptions.ts`，表 `bunnyMediaDescriptions`）：键 `(session_id, message_id, asset_id)` + `description/seen/compaction_id/created_at_ms/updated_at_ms`；`createBunnyMediaDescriptionRepository`:30（`upsert`:55 `onConflictDoUpdate`、`list`:40、`describedAssets`:92 返回 assetId→description 的 Map）；`storedMediaDescriptions`:101 把描述拼到搜索索引的附件文件名行；`createMediaDescriptionReset`:134（snapshot/clear/restore，`RESTORE_CHUNK=100`:125）；`withIndexedAssetId`:151。
- 媒体复用结论：`seen` 仅在解析器校验（unseen 必须以 `没有看过内容` 开头）并入表；紧急重建经 `describedAssets` 复用已有描述，搜索索引行也会带上描述；**分段重建的媒体描述取本次压缩输出，不按 seen 过滤**。

### 2.7 紧急重建与上下文重置（X04 相关部分）

**紧急重建的四个级别**（`algorithm/content.ts` 的 `applyRebuildLevel` 82-108）：

| 级别 | 变换 |
|---|---|
| `image` | 所有图片/视频块 → 文本占位 |
| `tight` | image 级 + 删 Thinking 块 |
| `safety` | tight 级 + 运行中 Turn 的 toolResult 内容移到文件，只留 toolCall |

- 辅助函数：`moveTurnContentOut`:109、`levelCounter`:151（媒体按占位计重）、`replaceMediaOf`:171、`requireFiles`:267、`shortened`:288；条目种类 `EmergencyEntry.place`（22：`retained | unreplied | turn`）；`ReplacedContent`（38）。
- 失败分类（`runtime/emergency/turn-failure-classification.ts`）：`classifyTurnFailure`:67；环境错误状态 `ENVIRONMENTAL_STATUSES=[401,403,404,429,529]`（95）与环境类型（`ENVIRONMENTAL_KINDS` 49）；`PROVIDER_CATEGORIES`:128（refusal/content_filter→safety；status 400 且含 `CONTENT_FILTER_TEXT` 38 / `TOPIC_REFUSAL_TEXT` 46 → safety；context_overflow；image_limit；request_too_large/413；incomplete_stream；empty_response；400→bad_request；5xx→server_error；否则 unknown）；先重发集合 `RESEND_FIRST`（165）= `{server_error, incomplete_stream, empty_response, unknown, host_internal}`；`levelOf`（173）：context_overflow→standard、request_too_large|image_limit→image、safety→safety、其余→tight；`EXCERPT_CHARS=200`（20）。
- 会话状态机（`emergency/session.ts`）：`EmergencyRebuilds`（35）、`begin`（62）、`repairPreparation`（85）、`afterRepair`（137）、`recover`（152）、`finish`（179）、`providerSessionId`（191）、`resetCommitting`（245）、`resetCommitted`（266）、`resetAbandoned`（277）、`drained`（327）。动作与原因：`EMERGENCY_RESEND_REASON='bunny_resend'`、`EMERGENCY_REBUILD_REASON='bunny_emergency_rebuild'`、`EmergencyAction ∈ resend | rebuild | history_repair | config_rewrite`（`emergency/turn.ts:16-28, 132`）。
- 事故记录进交接头 `## 异常说明`：`emergency/handoff.ts` 的 `MAX_INCIDENTS=3`（18）、`INCIDENT_SECTION_TOKENS=1_000`（19）、`readCarriedHandoff`:35、`renderIncident`:145、`fitIncidents`:200。
- 持久化文件（`runtime/emergency/emergency-state.repository.ts`）：`STATE_FILE='bunny-emergency.json'`（12）、`RECORDS_FILE='bunny-emergency.jsonl'`（13）、`SNAPSHOTS_DIRECTORY='snapshots'`（14）、`SNAPSHOT_FILE=/^g\d{12}--.+\.jsonl$/`（15）、`createEmergencyFileStore`:24（readState/writeState 原子 rename 0600、appendRecord、latestBackup）、`EMERGENCY_FILES_DIRECTORY='emergency-rebuild'`（93）、`createEmergencyArtifacts`:103（报告写到 `reports/emergency-rebuild/`）。

**上下文重置（无模型调用）**（`coordinator/reset.ts`）：

- `reset`（89-176）流程：`composeHeader`（178，带 `noteUnreadable:true` + `HANDOFF_RESET_UNREAD` + `handoffResetNote({resetAt, unreplied})`）→ `resetCommitting` → `port.resetHistory(header)`（返回 `backupFile`）→ `writeSeparator('新对话')`（失败则 `restoreHistory(backupFile)`）→ `afterReset`（`discardPending` / `emergency.resetCommitted` / `segmentReset`）→ `startSegment(prefixLength:1, user_reset)`；`resetId = reset-${turnId}`。
- 常量：`UNREPLIED_PREVIEW_CHARS=60`（32）、`REFERENCE_ROUTE`（37：contextWindow 200_000、maxTokens 32_000，无 lastRoute 时用）、`WRITE_FAILURE_CODES`（53）；`SegmentContextReset`（78）。
- 重置记录文件（`runtime/emergency/context-reset.ts`）：`RECORDS_FILE='bunny-context-reset.jsonl'`（20）、`CONTEXT_RESET_SEPARATOR_TEXT='新对话'`（24）、`contextResetSessions`:34、`productionContextResetPort`:49、`unrepliedMessages`:119；渲染常量 `HANDOFF_RESET_NO_SUMMARY`（`segment-compaction.ts:319`）、`HANDOFF_RESET_UNREAD`（321）、`handoffResetNote`（339）。

**默认阶梯的 checkpoint 协议（已核验部分）**：

- `CHECKPOINT_SYSTEM_PROMPT`（`packages/harness/src/compaction/algorithm/checkpoint-protocol.ts`）：八段标题逐字为 `Goal`、`Constraints & Preferences`、`Completed Work`、`Current State`、`Blockers`、`Key Decisions`、`Pending User Asks`、`Critical Context & Relevant Files`；空段写 `(none)`；`parseCheckpointHeadings` 从提示词末尾标题列表反推段名（防止提示词与校验分叉）。
- `validateCheckpointGeneration`（`checkpoint-format.ts:69-88`）：空文本或硬无效则抛 `INVALID_CHECKPOINT`；`isHardInvalidGeneration`（90-100）：`stopReason` 非 `stop|length`、含 `toolCall|unknown` 内容、outputTokens 非安全整数或 > maxOutputTokens、text 非字符串均无效；`hasExactCheckpointSections`（102-113）要求以 `## Goal\n` 开头、恰好 8 个段、标题逐字且正文非空 → `schemaStatus='exact'`，否则 `soft_fallback`。
- `buildCheckpointMessage`（115-149）：`summary` + （若有）`earlierFilesText` + （若有最近用户输入）`RECENT_QUERY_PRECEDENCE_NOTE`；`collectRecentUserQueries`（170-187）取真实用户输入（排除 `/compact`）最多最后 2 条；`appendCompactionState` 携带 `recentUserQueries`、todo 状态、后台节奏、子代理状态。
- 过时压缩消息修复：`StaleCompactionMessageRepair`（`service/session-system/messages/stale-compaction-repair.ts`）：`isStale` 以 kind=`compaction_start` 且非本进程发出或不是最后一条为判据，重写为 `compaction_failed`。
- 压缩后上下文用量：`readPostCompactionContextUsage`（`service/session-system/messages/compaction-context-usage.ts:18`），`totalCountSource='LOCAL_ESTIMATE'`。
- **未逐行通读**：`compact-context.ts`（`compactContext:120`）内部采样/保留/重试细节 → 在 12 号文档 UNKNOWN 列出。

---
## 3. X06 · 上下文恢复

### 3.1 应用关闭后重启 / 进程异常终止

- **pending 结果不持久化**：`SegmentCompactionCoordinator` 的类注释明确“Every piece of state is process memory; a restart drops pending results”（`coordinator/coordinator.ts:36-37`）；`forgetMainRequest`（108-111）丢掉主请求快照与指纹，重启后 `shared_prefix` 需等下一次 `observeMainRequest` 重新捕获。
- **已提交的交接头是历史的一部分**：交接头以 `role:'compactionSummary'` 存在消息仓库中（`buildHeaderMessage` `handoff-header.ts:156`），重启后下一 Turn 直接以它为历史前缀；不是靠内存恢复。
- **前缀长度未知的处理**：`refreshSegment`（`core.ts:171-181`）在 segmentId 变化且非本进程提交时把 `segmentPrefixLength` 置 undefined；`turnTailStart`（160-169）在未知时只按 header 长度算起；`segmentGrowth`（307-315）在未知时返回 undefined。于是 Turn start 的“仅在 tail 超软线”特例不会误用。
- **提交完整性的持久化防线**：`segmentPrefixDigestOf`（`segment-rebuild.ts:251`）对 covered 前缀的 `[messageId, turnId, message]` 取 sha256；提交前 `prefixConflict`（`segment-checks.ts:92-102`）比较 `segmentId` 与前缀 digest，不一致即 `segment_changed` / `prefix_changed` 拒绝提交（重启期间历史被改动也会被这条拦住）。
- **过时压缩消息修复**：`StaleCompactionMessageRepair`（`service/session-system/messages/stale-compaction-repair.ts`）把 kind=`compaction_start` 且非本进程发出或不是最后一条的消息改写成 `compaction_failed`（`isStale`）。
- **用量锚点与压缩后计数**：`usage-anchor.ts` 的 `hydratePersistedMessage`:87、`advanceHistory`:117、`MAX_TRACKED_SESSIONS=512`（59）；压缩后的上下文用量由 `readPostCompactionContextUsage`（`compaction-context-usage.ts:18`）读取，`totalCountSource='LOCAL_ESTIMATE'`。
- **历史快照与卸载文件**：默认阶梯的 `earlierFilesText`（`checkpoint-format.ts:156-165`）会告知模型：每次压缩前的完整对话历史有逐次 JSONL 快照（`g<generation>` 最大者为最新），以及工具图片与超大工具输出的文件位置；快照文件名规则见 `SNAPSHOT_FILE=/^g\d{12}--.+\.jsonl$/`（`emergency-state.repository.ts:15`，同文件另有 `SNAPSHOTS_DIRECTORY='snapshots'`:14）。

### 3.2 未完成压缩 / 已写账本未替换历史

- 压缩输出在内存里完成解析与校验，之后到 Turn 开始才替换历史；中途崩溃不会留下半替换的历史。
- 提交顺序先写外部状态（账本 delta 单事务，`writeExternalState` `rebuild-pipeline.ts:392`，`operationId = ${compactionId}:${n}` 设计为可重放幂等），再替换历史；若在账本写入后进程终止，再次重建的幂等性依赖该 operationId 去重。**本审计未找到/未通读对账恢复代码，标为 UNKNOWN**（不据此下结论）。
- 紧急重建的持久化：`bunny-emergency.json`、`bunny-emergency.jsonl`、`snapshots/`、`createEmergencyFileStore`（`emergency-state.repository.ts:12-24`，writeState 原子 rename、权限 0600、`latestBackup`）；报告写到 `reports/emergency-rebuild/`（`EMERGENCY_FILES_DIRECTORY=93`、`createEmergencyArtifacts:103`）。
- 上下文重置的持久化：`bunny-context-reset.jsonl`（`context-reset.ts:20`）；`reset` 先 `resetCommitting` → `port.resetHistory(header)` 返回 `backupFile` → 写分隔符 `新对话`，写失败则 `restoreHistory(backupFile)` → `afterReset`（`reset.ts:89-176`）。
- 媒体描述可快照/清空/恢复：`createMediaDescriptionReset`（`media-descriptions.ts:134`，`RESTORE_CHUNK=100`），供重置/紧急路径恢复索引。

### 3.3 用户删除历史 / 附件不可用 / 任务恢复

- **提交前删历史**：被 `prefixConflict` 拦下（`prefix_changed` / `segment_changed`），pending 标为拒绝，不写坏历史。
- **提交后删历史**：官方 segment 代码中**未发现**专门的“用户删除后”修复路径；是否由会话存储/宿主统一处理，本阶段未追踪 → **UNKNOWN**。
- **附件不可用**：被覆盖消息的媒体在保留阶段被换成 assetId + 描述（`olderUserItem` `retention.ts:302-321`；`buildSegmentPrefix` 用 `mediaDescriptions` Map，193）；交接头与检索索引带描述（`storedMediaDescriptions` `media-descriptions.ts:101`）；描述按 `(session_id, message_id, asset_id)` 独立入表（`bunnyMediaDescriptions`），不依赖附件文件本身仍在。未看到对“文件丢失后重新读取”的额外兜底 → 部分 STATIC。
- **任务恢复时的上下文**：任务会话由宿主 fork/恢复并在各自会话中运行，本阶段未逐文件追踪任务会话的上下文恢复（见 03/06 号文档）；segment profile 是主对话路径 → **UNKNOWN**。
- 搜索可见性（与恢复相关）：`conversation-search.service.ts` 的 `isMainSession`:78 = `isSearchIndexedSession(db, sessionId)`，`search`:86 经 `requireMain`:187，排除 `askedMessageIds`；fork/任务会话抛 `ConversationSearchScopeError`（122 行注释）；`precheck.ts`（295 行）未通读 → 细节 **UNKNOWN**。

### 3.4 移动端对照（摘要）

- 表 `bunny_context_summaries`、`bunny_context_notes`、`bunny_context_generations`、`bunny_context_checkpoints`（`bunny-context-store.mjs:60-95`）；`invalidateHistory`:108 递增 generation 并清 `bunny_child_context` / `bunny_child_rounds` / checkpoints，`resetSummary` 时清 notes + summaries；`recover`:208 校验 digest/generation/version 后回滚重放 active notes；`getSummary`:240 digest 不匹配时 `recover`；`commitCompaction`:269 CAS（`expectedVersion` + `expectedCutoffMsgId`），`resetLedger` 时旧 active 注释以为 `withdrawn`（reason `'checkpoint source no longer present'`）。
- 压缩请求在飞时进程终止：未提交的摘要不入表；重启后从原始消息仓库重建轮次（`bunny-history.mjs:139` 拼接），已提交摘要/notes 保留。
- 移动端无交接头、无重置记录文件；`'fresh'` 操作（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1745-1758`）在 `SAVEPOINT fresh_segment` 内 `invalidateHistory(mainSessionId, …, true)`、`chiefControl.focus(null)`、`briefs.reset`、`releaseBrowser`、清 ptcCache/plugins/anchors。

---

## 4. X07 · 压缩成本

### 4.1 压缩用哪个模型：配置与选择

- 配置类型（`packages/config/src/compaction-config.ts`）：`CompactionModelMode = 'off' | 'cache_expired' | 'always'`；`CompactionRequestShape = 'shared_prefix' | 'isolated'`；`CompactionConfig`:7；`COMPACTION_CONFIG_DEFAULTS`:26 = `{ defaultCacheTtlSeconds: 3600, requestShape: 'shared_prefix' }`；`parseCompactionConfig`:42。
- 默认值：`packages/config/src/config.ts:1880` `compaction: { modelMode: 'off', ...COMPACTION_CONFIG_DEFAULTS }`；`config.ts:2256` `defaultModelMode: beta.compactionModel ? 'cache_expired' : 'off'`（beta 开关决定默认是否启用缓存过期才换专用模型）。
- 模型选择（`packages/harness/src/agent-host/compaction/model/compaction-model-selection.ts`）：`selectCompactionModel`:64；理由枚举 `mode_off | no_model | same_model | always | isolated_request | cache_expired | model_changed | cache_warm`；`cacheState`:121：最近回答由别的模型写→ `model_changed` 用专用模型；空闲超 TTL 或从未请求→ `cache_expired`；否则 `cache_warm` 沿用 Turn 模型。
- 来源与接线（`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/compaction-model/`）：`compactionBindingFacts`:6（`compaction-model-binding-facts.ts`）、`createCompactionModelSource`:30（`mode: compaction?.modelMode ?? 'off'`，`compaction-model-source.ts`:120；`configuredCompactionLevel`:108，每次压缩重建 binding）、`compactionStreamFn`:18（`compaction-model-transport.ts`:36，scope `'compaction'`、metric `'compact'`）、`checkpointSharedPrefixEnabled`:38（`host-compaction-model-wiring.ts`:55：本地 `compaction.requestShape==='isolated'` 优先于远端 kill switch）。
- Segment 路径的默认 effort：`SEGMENT_CHECKPOINT_EFFORT='low'`（`checkpoint-request.ts:37`）；已在 `none|minimal|low` 则走 isolated 并降低 effort（见 2.1）；输出上限 `checkpointMaxOutputTokens`（2.2 / 09 号文档 4.2c）。

### 4.2 是否额外产生费用

- 每次重建/checkpoint 都是一次额外模型请求（除非配置 `modelMode: 'off'` 时仍由同一模型执行——**仍需一次请求**；本审计未找到完全不调用模型的 segment 压缩路径，`user_reset` 是例外：不调模型）。
- 请求可通过 `shared_prefix` 复用主请求的 systemPrompt + tools（逐字相同），并默认使用 `cache_expired` 才换专用模型；流层以 scope `'compaction'`、metric `'compact'` 区分（`compaction-model-transport.ts:18`）。
- 具体计费归集（哪个字段入账、如何展示）本审计**未通读**官方用量/计费模块 → **UNKNOWN**，不给金额或百分比。

### 4.3 避免重复压缩与浪费

- 单会话单飞：`startBackground` 遇 inFlight/ready/replacePending 直接返回（`background.ts:110-138`）；`discardPending`（224）作废旧结果；`reset`/emergency/provider_recovery/新请求取代都会作废。
- `turn_start_replaced` 避免同一 Turn 重复替换（`request-decision.ts:126-135`）。
- 退避 60s/300s/900s（`core.ts:41`）；仅超输入上限的 `force` 跳过退避（`request-decision.ts:173-179`）。
- 手动 `/compact` 的 `limit: Number.MAX_SAFE_INTEGER` 只要求结果不增长（`manual.ts:21`）。
- 缓存与压缩的关系：
  - 共享前缀：`resolveCheckpointSharedPrefix`（`checkpoint-shared-prefix.ts:29`）与 `buildSharedContext`（`checkpoint-request.ts:123`）；
  - 默认缓存 TTL：`defaultCacheTtlSeconds=3600`（`compaction-config.ts:26`）；
  - 主请求缓存 TTL：5 分钟（Messages 协议）或 1 小时（long）（`prefix-freeze.ts:9,12,23`）；
  - 空闲跟踪：`IDLE_TRACE_MS=270_000`（`background.ts:23`，5 分钟缓存的 90%）；
  - 缓存命中诊断：`lowCacheDifference`（`rebuild-pipeline.ts:466`）在 `cacheRead * 2 < total` 时记录 `prefixDifference`（`request-fingerprint.ts:75` 的 `firstRequestDifference`，忽略 `THINKING_KEYS` 34 与 `SYSTEM_ROLES` 36 的差异）。

### 4.4 如何统计节省的 Token（只给方法，不编造比例）

官方实际可用的字段：

1. `compactionSummary.tokensBefore`：压缩前量测值（`buildCheckpointMessage` `checkpoint-format.ts:115-149`），来源由可选的 `tokensBeforeSource` 标明（`ContextFootprintSource`：本地估算或 provider 量测）。
2. 压缩后用量：`readPostCompactionContextUsage`（`compaction-context-usage.ts:18`），`totalCountSource='LOCAL_ESTIMATE'`。
3. 事件：`trace.ts` 的 `bunny.compaction` / `bunny.segment` / `bunny.idle` / `bunny.emergency` / `bunny.context_reset` / `bunny_context_config`；`rebuild-pipeline.ts:357` 产物带 `strategyVersion`/`method`/status；`lowCacheDifference` 记前缀差异。

估算方法（本审计推荐口径）：

- 单次节省上界 = `tokensBefore − 压缩后本地估算 footprint`；均需标 `LOCAL_ESTIMATE` 或 provider 量测来源。
- 真实费用需用 provider 返回的 `usage`（输入/输出/缓存读）乘对应模型单价另行计算；本次无真实计费数据，**不给出节省百分比**。
- 对比“不压缩”时的发送量时，注意 `shared_prefix` 形态会带整段历史一次（但大部分命中 cache），而 isolated 形态只带隔离转写，二者成本结构不同。

### 4.5 移动端对照（摘要）

- 压缩用同一模型，摘要请求 effort 固定 `'none'`：`requestSummary`（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:470-500`：`summaryModel = reviewing ? model : {...model, effort:'none'}`；超 64000 字符判 `reply_limit`）。
- 120s 超时（`SUMMARY_REQUEST_TIMEOUT_MS=120000`，`bunny-context-compaction.mjs:36`）；无专用压缩模型配置、无 shared_prefix/缓存度量、也无 effort 分级降级。
- 摘要输出上限：`summaryBudgetTokensFor`（46-55，0.12 比例、512–8192、≤25% available、≤maxOutputTokens）。
- 成本计数：`bunny_compaction_counts`（`bunny-chief-policy.mjs:28`，day/turns/transcript/summary；`compacted`:53）；上下文计划成本 `bunny_context_cost_v3`（`bunny-harness-v2.mjs:26`，记录 planned/fixed/peak）。

---

## 5. X08 · 用户无感体验

### 5.1 压缩期间继续发消息 / 是否阻塞

- 未超 `providerInputLimit`：请求**照发**（软线/硬线后台重建），不阻塞聊天；超输入上限才等待，且只等 120s，之后由默认阶梯在剩余 180s 内接手（`request-decision.ts:33-36, 73-88, 120-247`）。
- Turn 结束量测后启动后台重建（`afterTurn` `background.ts:64`），用户下一条消息进 `beginTurn` 时先尝试提交（`commitReadyAtTurnStart`），提交不成功也不阻断本次请求（`coordinator.ts:141-144`）。
- 硬线以下照常（`beforeLlm` 直接 `continue`）。

### 5.2 是否显示压缩提示 / 前台等待

- 代码中存在供宿主展示状态的钩子：`onRebuildStarted`（`request-decision.ts:48-50`，在 `overInputLimit` 调用 164）；trace 事件（`trace.ts`）可被 UI 订阅。
- 官方 UI 具体怎么展示（是否显示“正在压缩”提示、是否有前台等待状态）**未在本阶段源码中核验** → **UNKNOWN**。

### 5.3 如何避免丢失近期对话信息

- 最近完整 Turn 按 `recentTurns` 份额保留（工具调用与结果不拆开），至少保最后一个 Turn；放不下则降为“最后回复”或首尾预览（`retention.ts:71-104, 151-208`）。
- 旧用户原话按 `userWords` 份额由新到旧保留（266-283）；含媒体/含宿主前导文本时改写为带 assetId + 描述的隐藏消息，保证用户说过的话仍在上下文中。
- 未覆盖的 tail 原样保留（`composeSegmentReplacement` `segment-rebuild.ts:217`），运行中 Turn 的 delta 块保留（非运行 Turn 才删）。
- 细节放不进摘要时写入“检索线索”并提供 `conversation_search` / `conversation_read` 提示（`RETRIEVAL_HINT`，`segment-compaction.ts:223-224`）；交接头末段保留最多 25% 份额（`fitSummary` `handoff-header.ts:247`）。

### 5.4 如何保证用户要求持续有效 / 不重复询问

- 纠正、约束、决定、未回答的问题进入工作账本，经交接头 `## 账本现行条目` 在每段开头注入；条目标 `active | superseded | done`，关闭后仍注入 7 天（`contracts.ts:100-109` 注释），`startSegment` 以 `markInHeader(entryIds, {clearWithdrawn: isMainConversation})` 清理已关闭项（`commit.ts:327`）。
- 协议明确：“任务照常进行，不要从头开始，不要重新确认已经定下的事”必须写入“进行中的事与下一步”开头；提示词层还有交接头前言行（`HANDOFF_PREAMBLE`）。以上均为**提示词约束**，除账本注入与状态机外宿主不做语义校验。
- 未回答的用户请求必须保留（协议规则 7、9）；但“是否遵守”最终由模型输出决定，宿主只做格式与账本/索引一致性校验（`resolveCheckpointReferences`、`prefixConflict` 等）。

### 5.5 移动端对照（摘要）

- `prepareTurn`（`bunny-context-compaction.mjs:698-760`）：`estimatedTokens ≤ triggerTokens` → `not_needed`；`≤ availableInputTokens` → 后台 `startCompaction` 并返回 `scheduled`（不阻塞本 Turn）；超过可用输入 → 硬顶循环（最多 `MAX_HARD_CAP_COMPACTIONS=8` 次）等待本会话唯一写入者并重试（可能阻塞）。
- 上下文注入：`buildContextBlock`（317-332）生成 `role:'system'` 的 `<bunny-context-summary>`（+ `<bunny-context-notes>` 仅 active），逐 Turn 拼在历史最前（`bunny-history.mjs:139`）；原始历史不重写、也不删除。
- 异常不阻断聊天：`bunny-text-executor.mjs:192` 的 `context.prepareTurn` 失败时回退原始轮历史；`abort`（338）同时 `context?.abort`。
- 移动端未发现压缩开始/等待的前台状态提示代码（未通读 UI）；无 `/compact` 手动入口（`grep` `compactManual` 类入口无对应） → 标 PARTIAL/UNKNOWN（见 12 号文档）。

---

## 6. 本阶段尚未验证 / 已标 UNKNOWN 的点

1. 默认阶梯 `compact-context.ts` 的内部采样/保留/重试细节（只核验了协议文本、校验器与消息装配）。
2. 官方账本 delta 写入后、历史替换前崩溃的幂等对账代码。
3. 用户删除“已提交”历史后的官方修复路径。
4. 官方 UI 是否展示压缩提示/前台等待（只确认存在 `onRebuildStarted` 钩子与 trace 事件）。
5. `conversation-search/precheck.ts`（295 行）的预检查细节与工具层 `tools.ts:89` 的调用细节（阶段 2 仅读到服务层可见性）。
6. 官方计费/用量归集与“节省比例”：无真实账单数据，只给字段与估算方法。
7. 官方 release v0.8.5 对应 commit 未解析（GH API 限流），本阶段不引用该版本。

以上各点在 `12-CONTEXT-GAP.md` 的 UNKNOWN 清单中与差异编号对应。
