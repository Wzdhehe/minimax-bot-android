# 03 · 压缩事件、工具统计、Token 用量与缓存命中率（主题 7）

> 官方基线：`83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端基线：`42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 本主题的数字口径已用独立原型用例复算（`dsh-go/tooling/bunny-reliability/v12-workbench/tests/usage.test.mjs`）；原型不是产品验证。

## 7.1 上下文压缩事件

### 7.1.1 官方公开实现

| 能力 | 实现 | 证据 |
|---|---|---|
| 压缩展示事实 | `SessionCompactionFact` 三态 started/failed/completed，带 `tokensBefore/tokensAfter/contextUsage/tokenUsage/display:false` 等 | `packages/local-runtime-v2/src/service/session-system/agent-projection.ts:364-395` |
| 压缩消息写入 | `writeCompactionFact`：`msg_id=compaction-<attemptId>`、`role=assistant`、`kind=compaction_start|compaction|compaction_failed`；带 metadata/error/`compaction_failure`/operationId/committedRevision；完成态附 `context_usage`；upsert 后发 `message-committed` | `packages/local-runtime-v2/src/service/session-system/agent-projection.ts:950-1016` |
| 上下文用量组成 | 6 组件 `LOCAL_ESTIMATE` 估计 | `packages/local-runtime-v2/src/service/session-system/messages/compaction-context-usage.ts:8-67` |
| 协议结构 | `ContextUsageSnapshot` 组件 kinds：SYSTEM_PROMPT/MEMORY/TOOLS/SKILLS/MESSAGES/OTHER | `packages/agent-core/src/protocol/context-usage.ts:1-28` |
| 中断修复 | `StaleCompactionMessageRepair`：`compaction_start` 早于 processStartedAt 或不是最后一条消息 → 改为 `compaction_failed` 并重写 | `packages/local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts:10-35` |
| TUI 呈现 | status running/failed/succeeded 与标题；仅成功且有 tokensBefore/After 时显示 token 变化 | `packages/tui/src/tui/transcript/view.ts:1248-1271` |
| 自动触发 | probe/compactBeforeLlm 控制自动压缩 | `packages/harness/src/compaction/automatic-context-compactor.ts:82-106` |
| TUI 能力说明 | 自动压缩触发与 `/compact` | `docs/tui-capabilities.md:113-136` |

**Desktop 边界**：压缩卡片在 Desktop 图形界面的最终样式闭源；公开 TUI 的 compaction cell 是当前唯一可参考的官方渲染逻辑。压缩摘要正文属于内部上下文，不应进入诊断日志或外部导出（公开诊断样例没有正文，见 7.3）。

### 7.1.2 移动端现状

**已有上下文存储与压缩事务（Node runtime）**

- 四表：`bunny_context_summaries` / `bunny_context_notes` / `bunny_context_generations` / `bunny_context_checkpoints`：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:60-95`。
- `invalidateHistory`：增 generation、删 backup、可选清 summary/notes：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:108-127`；`getSummary` 恢复带校验：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:240-248`；`commitCompaction` 以 CAS 校验 version/cutoff/generation：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs:269-370`。
- 预算与阈值：`DEFAULT_CONTEXT_WINDOW=128000`、`MAX_OUTPUT=16384`、`TRIGGER_RATIO=0.75`、`RETAINED_TARGET_RATIO=0.6`、`USAGE_ANCHOR_MAX_ENTRIES=256`：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:12-24`；内存 LRU usage anchor：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:376-456`。
- 摘要预算：占可用输入 12%，clamp 512–8192，最大 share 0.25；最多 50 ops / 400 消息 / 硬上限 8 轮：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs:26-37`；`prepareTurn`：≤trigger 不压缩，>trigger 且≤可用输入异步启动压缩，>硬上限同步最多 8 轮：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs:720-834`。
- 接线：`bunny-preview.mjs` 创建 compactor：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:579-599`；任务上下文：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1047-1052`；空间移动/重建时 invalidate：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1910-1922`。

**暴露缺口（产品可观测性）**

- `/bunny/state` 返回 `contextMetrics`、`history(messages/cursor)`、active/terminal、models/tools 等，但**不返回压缩摘要、cutoff、压缩状态或 generation**：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1836-1847`。
- `/history` 仍先取 session.history 30 条再 hydrate：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1031-1055`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1979`；UI 看不到“上下文已被压缩”的边界或 token 变化。
- 仅有的侧面暴露：
  - `/spaces` 返回 `usage:meter.stats()`（含 compaction 计数）和任务 `links.trace`：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1883-1892`；
  - Flutter 执行设置页展示今日调用、token 分类与压缩 `transcript → summary` 统计：`dsh-go/app/lib/bunny/bunny_execution.dart:102-235`（相关行 `dsh-go/app/lib/bunny/bunny_execution.dart:107-109`、`dsh-go/app/lib/bunny/bunny_execution.dart:207-232`）；
  - 诊断只上报 `contextMetrics` 数字白名单样本：`dsh-go/app/lib/bunny/bunny_diagnostics.dart:405-425`、`dsh-go/app/lib/bunny/bunny_diagnostics.dart:525-560`；Node 侧内存最近 16 样本：`dsh-go/tooling/android-node-probe/bunny-context-metrics.mjs:19-77`。
- 任务时间线/message 行没有 compaction 事件类型；移动端任务事件类型列表中也没有 `compaction`。没有桌面端 TUI `compaction` cell 等价物。

### 7.1.3 建议、成本与风险

- **只读状态投影**：在 `/bunny/state`（可选按任务 `/task`）追加 `compaction:{status:'idle'|'running'|'succeeded'|'failed', generation, cutoffSeq?, tokensBefore?, tokensAfter?, updatedAtMs}`。从现有四表读取，不新增主表；摘要正文不返回给列表/诊断。
- **事件化（推荐）**：若希望主聊/任务时间线显示压缩记录，新增任务事件类型 `compaction`（started/succeeded/failed + token 变化），或复用 system 事件表；**必须沿用官方 stale-start 修复**：进程重启后旧 `started` 不能永久悬挂，早于本进程启动或非最后一条则改 `failed`。现有移动端没有 compaction start 事件，若采用三态事件需同步移植该修复。
- **UI**：参考公开 TUI 行 `· tokensBefore → tokensAfter tokens`；失败显示原因摘要（不显示模型原始错误全文/敏感信息）；`/history` 在压缩边界前插入可折叠提示，不把摘要当普通消息展示。
- **成本**：S–M（只读状态 0.5 人日；三态事件 + 修复 + UI 1–2 人日）。**风险**：压缩事务与 state 读取并发（CAS 已有，读取可能短暂不一致）、generation 变化导致缓存失效、重启悬挂 started、把摘要文本写进日志/诊断造成泄漏、token 估计值被误当成真实计费。

## 7.2 工具统计

### 7.2.1 官方公开现状

- 公开 schema 中本次检索**没有独立工具汇总表**；`runtime_token_usage` 只覆盖 token：`packages/local-runtime-v2/src/infra/db/schema/usage.ts:4-37`。
- TUI 对工具调用只做逐 cell 展示/折叠（running/failed preview 行数、structured preview、耗时/结果在 cell detail）：`packages/tui/src/tui/transcript/view.ts:1798-1806`、`packages/tui/src/tui/transcript/tool-definitions.ts:26-150`、`packages/tui/src/tui/transcript/projection-window.ts:127-223`；没有全局工具仪表盘。
- 任务轮次预算/超时守卫属于执行控制，不形成统计表；Desktop 的工具统计面板若有则闭源。

### 7.2.2 移动端现状

- 任务事件 `tool.started` / `tool.finished` 按 `toolCallId` 合并，保留 round、args/result（脱敏后）、duration 与错误：`dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:426-599`；Flutter 时间线合并逻辑：`dsh-go/app/lib/bunny/bunny_tasks.dart:1027-1070`。
- 活动折叠统计连续 thinking/tool 的 thoughts/tools/failed 数，点击弹层看详情：`dsh-go/app/lib/bunny/bunny_task_activity.dart:58-125`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:930-1110`。
- `/task` 返回 `harnessUsage=progress.totals(sessionId)`（token/步数/覆盖），不含工具维度的聚合：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2090-2103`、`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:50-71`；`todowrite` 不增加 steps：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:85-95`。
- Flutter 执行页只展示当日调用/token/压缩计数：`dsh-go/app/lib/bunny/bunny_execution.dart:207-232`。

### 7.2.3 建议、成本与风险

- **任务级只读工具汇总**（不改事件格式）：从已有事件派生 `tools:{calls, failed, totalDurationMs, byName:[{name,calls,failed,durationMs}]}` 随 `/task` 返回；legacy 任务无 duration 时显示空而不补 0；不把 args/result 放进汇总，避免体积与泄漏。
- **可选持久 rollup**：若列表页需要展示失败率/耗时趋势，再在任务结束/事件追加时增量更新小表；先做派生聚合验证需求，避免提前建表（遵循“按瓶颈测优化”）。
- **成本**：S（Node 聚合 + Flutter 任务详情展示/测试）。**风险**：历史事件被截断（payload 60k/事件 200 上限）导致不全；重复 toolCallId/丢 finished 导致计数偏差；汇总口径需说明是“已记录事件”而非绝对真实调用。

## 7.3 Token 用量与缓存命中率

### 7.3.1 官方公开口径

| 维度 | 官方实现 | 证据 |
|---|---|---|
| 持久化单位 | 每个已提交的带 usage 的 assistant 消息追加一行（不严格等于每个 HTTP 请求；streaming/重试可能无独立行） | `packages/local-runtime-v2/src/service/session-system/usage/pi-usage.ts:39-62` |
| 字段归一化 | input/output/reasoning/cacheRead/cacheWrite + costUsd/raw；input/output 为 0 时回退 total_tokens | `packages/local-runtime-v2/src/service/session-system/usage/pi-usage.ts:133-196` |
| 仓库聚合 | 按 agent/session/model/day 分组；`turns=count(*)`（usage 行数，不是 distinct turn）；`totalTokens=input+output+reasoning`（不含 cache） | `packages/local-runtime-v2/src/service/session-system/usage/repo/drizzle.ts:106-154` |
| 表结构 | `runtime_token_usage`：input/output/reasoning/cacheRead/cacheWrite/costUsd/timestamp 等 | `packages/local-runtime-v2/src/infra/db/schema/usage.ts:4-37` |
| TUI 缓存率 | Session-wide：`prompt=freshInput+cacheRead+cacheWrite`；`cacheReadRatio=cacheRead/prompt`；无 prompt 则 undefined | `packages/tui/src/application/session-cache-metrics.ts:12-27` |
| 每响应用量 | 对每次响应汇总 input/output/cache/context | `packages/tui/src/application/response-usage.ts:24-100` |
| TUI 展示 | Usage 头 / This session 的 Input/Output/Total；Cache 的 Read/Fresh/Write 与百分比；Context 进度条 | `packages/tui/src/tui/transcript/usage-visualization.ts:24-121`、`packages/tui/src/tui/transcript/usage-visualization.ts:193-198` |

### 7.3.2 移动端现有口径（三处，容易混淆）

**A. Node `bunny_usage_v2` / `bunny_progress_v2` / `bunny_context_cost_v3`（Bunny 任务与主聊统计）**

- 表与 totals SQL：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:15-29`、`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:50-71`：
  - `cacheHitRatio = 1.0*cached/input`（input>0）；
  - `usageCoverage = reported/calls`；
  - `estimatedFixedShare = fixed/planned`（planned>0）；
  - `estimatedMessageTokens = planned - fixed`。
- 写入逻辑：每次 step 调 `record` 累加 calls+1；仅 `inputTokens>0` 时 `reported+1`；input/output 累加；`cached=min(cached,input)`；retries 累加：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:97-111`。
- 流式提取：`extractUsage` 对 Anthropic 将 `input_tokens + cache_creation_input_tokens + cache_read_input_tokens` 作为 input（已含缓存）；OpenAI completions 用 `prompt_tokens/completion_tokens`；Responses 仅 `response.completed`；Google 用 `promptTokenCount/candidatesTokenCount`：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:299-333`；`mergeUsage` 取字段最大值，`cacheTokens` 依次提取 `cache_read_input_tokens / prompt_tokens_details.cached_tokens / input_tokens_details.cached_tokens / usageMetadata.cachedContentTokenCount`：`dsh-go/tooling/android-node-probe/bunny-harness-v2.mjs:122-129`。
- 流式累加/上报：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1647-1694`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1787-1805`。
- 日级计数（chief meter）：`bunny_chief_usage(day,kind,n)`、`bunny_helper_usage`、`bunny_phase_tokens`、`bunny_compaction_counts`；`observe` 按每个被接纳的模型请求计数，`cached=min(input,cached)`；`stats` 汇总 total（不含 rework 重复计）/main/task/wake/review/autoReview/compact/rework/helpers/tokens/compaction：`dsh-go/tooling/android-node-probe/bunny-chief-policy.mjs:8-88`。
- UI：Flutter 执行页展示今日统计与压缩计数：`dsh-go/app/lib/bunny/bunny_execution.dart:102-235`；诊断仅上报 contextMetrics 数值样本：`dsh-go/app/lib/bunny/bunny_diagnostics.dart:416-425`、`dsh-go/app/lib/bunny/bunny_diagnostics.dart:525-560`。

**B. 旧 DSH Flutter 投影（非 Bunny 默认链，但同 App 内存在）**

- `SessionUsage` 字段 `uncachedInput/output/cacheRead/cacheWrite`；`input = uncachedInput + cacheRead + cacheWrite`（billed input）；`cacheHitRate = input==0 ? null : cacheRead/input`；`contextFraction=pressureTokens/contextWindow`：`dsh-go/app/lib/state/usage_state.dart:28-95`。

**C. 模型上下文预算（决定何时压缩）**

- 128k 窗口、输出预留 16384、trigger 0.75、retain 0.6：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:12-24`；usage anchor LRU 256：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:376-456`。这部分用于压缩决策，不是计费展示。

### 7.3.3 口径对照表

| 指标 | 官方 TUI / repo | 移动端 Node（bunny_usage_v2 / chief） | 旧 DSH Flutter（usage_state） |
|---|---|---|---|
| 原始记录粒度 | 每个有 usage 的已提交 assistant 消息一行 | `bunny_usage_v2` 每 step 调用累计；chief `phase_tokens` 每被接纳请求一行（日级） | 会话投影汇总 |
| `turns` 语义 | `count(*)` usage 行数，不是 distinct turn（`packages/local-runtime-v2/src/service/session-system/usage/repo/drizzle.ts:106-154`） | 无 turns 概念，用 `calls`（step 调用数） | `turns` 来自 sessionStats（非用量行数） |
| 输入定义 | fresh input；cacheRead/cacheWrite 独立列 | Anthropic input 已含 cache read + cache write；OpenAI prompt 已含 cached 子集 | billed input = uncached + cacheRead + cacheWrite |
| 缓存率公式 | `cacheRead / (fresh + cacheRead + cacheWrite)`，Session-wide | `cached / input`（含缓存输入） | `cacheRead / (uncached + cacheRead + cacheWrite)` |
| 总量语义 | `totalTokens = input + output + reasoning`，**不含 cache** | 无单一 total 字段；展示若直接 `input+output` 会包含 cache | input 已含 cache；输出另计 |
| 覆盖/估算 | 无 coverage 字段；按 committed 行统计 | `usageCoverage = reported/calls`；`estimatedFixedShare=fixed/planned`；`estimatedMessageTokens=planned-fixed` | 仅投影值，无 coverage |
| 时间维度 | 可按 agent/session/model/day 查询；TUI 展示会话/账户 | `bunny_usage_v2` 按 session+model 累计；chief 按 UTC 日（`toISOString().slice(0,10)`） | 会话累计 |

**关键结论（原型已复算）**：对同一份 Anthropic 原始用量（fresh=10、cacheRead=90、cacheWrite=5、output=20）：

- 移动端 input=105、cached=90 → 缓存率 `90/105 ≈ 85.7%`；
- 官方 TUI `90/(10+90+5) ≈ 85.7%`；
- 旧 DSH `90/(10+90+5) ≈ 85.7%`。

**三者数值在字段完整时可以一致，但前提是输入分母都包含缓存。** 一旦 UI 错误地把 `cached=90` 与“fresh-only input=10”相除会得到 900%，或把移动端含缓存的 input 与官方不含缓存的总量相加比较，就会误导用户。当前四处问题：

1. **标签不统一**：官方 TUI 明确分 Input（fresh）/Cache Read/Fresh/Write/Total；移动端 totals 只有一个 `input/cached/cacheHitRatio`，没有区分 fresh/cacheWrite，展示层容易把 `input` 当“未命中”。
2. **总量口径不一致**：官方 `totalTokens` 不含 cache；旧 DSH 的 input 含 cache；移动端无 total，前端自算风险高。
3. **聚合粒度不一致**：官方 repo `turns` 是 usage 行数非 distinct turn；移动端 `calls` 是 step 调用数（重试/部分流会不同）；chief day 只覆盖当日。
4. **per-turn 缺口**：官方 TUI 的 Cache 指标是 Session-wide 聚合；移动端 `bunny_usage_v2` 是 session+model 累计、chief 是日级；两者都没有直接返回“本轮”缓存率的接口（只有内存最近 16 条 contextMetrics 样本，不持久化）。若产品要展示单轮命中率，必须新增按 turn 的差分/采样，而不能从累计值直接猜。

### 7.3.4 建议、成本与风险

- **统一契约（先定口径再改 UI）**：定义 `UsageSnapshot`（Node 与 Flutter 共读）：
  - 计数：`freshInputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`outputTokens`、`reasoningTokens`（全部非负、缺失按 0 并带 `reported` 标记）；
  - 派生：`billedInputTokens = fresh + cacheRead + cacheWrite`；`totalTokens = fresh + output + reasoning`（明确不含 cache）或额外给 `totalBilledTokens`，字段名不能只叫 `total`；
  - 比率：`cacheReadRatio = cacheRead / billedInputTokens`（分母 0 时为 `null`，UI 显示“—”）；`cacheWriteShare`、`usageCoverage`、`retries`；
  - 粒度：`granularity: 'turn'|'session'|'day'`、`turnId?/sessionId?/day?`、`updatedAtMs`；`estimated` 块与 provider-reported 明确分开。
- **采集**：在每次模型请求完成时（流式 max 合并）记录 `{turnId, requestIndex, usage, cached, retries}`，turn 结束时汇总 `turn` 快照，session 总和由 turn 累加（保留现有 `bunny_usage_v2` 为兼容或迁移视图）。UI 文案改为“缓存读取占比（缓存读 / 总输入含缓存写）”，同时列出 Fresh/Read/Write/Output，避免把 `input` 当未命中。
- **压缩状态**：按 7.1 的只读投影/事件方案补齐 `/bunny/state`、`/history` 边界与任务时间线。
- **工具统计**：按 7.2 从现有事件派生。
- **成本**：M–L（Node 采集/归一化/接口 + Flutter 展示与文案 + 旧数据兼容 + 测试 3–5 人日；若迁移历史 `bunny_usage_v2` 行需再加）。**风险**：旧 UI 数值变化引起误解、估算与真实计费混淆、Anthropic/OpenAI/Google 字段差异、流式缺失 usage 时 coverage<100%、把用户文本或原始 provider 错误写入统计；诊断必须继续只走数值白名单。

## 7.4 原型验证映射

- `tests/usage.test.mjs` 验证：四类 provider 抽取、流式 max 合并、Anthropic 三种口径一致性与 naive 误用 >1、官方 turns=行数/total 不含 cache、移动端累计与 ceiling/cached cap、coverage/估算字段、pi usage 回退 total_tokens、stale compaction start 修复、压缩三态 cell。
- `tests/queue.test.mjs` 与 `tests/integration.test.mjs` 验证：恢复不重放、报告恢复不重跑；压缩事件仅做展示模型验证，**未**验证移动端真实 CAS 事务并发。
