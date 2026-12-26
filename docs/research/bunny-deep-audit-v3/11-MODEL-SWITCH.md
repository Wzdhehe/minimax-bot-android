# 11 · 模型切换（X05）

> 审计基线：官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（main，2026-12-18）；移动端 `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（feat/t-plugins，2026-12-26）。
> 版本一致性：本阶段涉及的官方上下文文件在官方 main 与移动端 Preview pin `787f87a` 之间逐字节相同（09 号文档 0.1）；移动端实际运行自研宿主（09 号文档 0.2）。
> 证据等级：全部 `STATIC`（官方不可运行；移动端切换行为将在第四阶段 T10/T11 实测）。
> **重要**：第 3 节的 1M/512K/128K/32K 窗口为**合成参数**，数值是按源码常量直接计算的推演，**不是实测，也不代表对应在售模型**。

## 1. X05 逐项回答

| 问题 | 官方（main） | 移动端（自研宿主） |
|---|---|---|
| 切换在哪个时间点生效 | 下一个 Turn 的 Turn state 准备阶段：`prepareTurnStateLayer` 读取 `input.preparation.llm.model`，`modelKey = provider/id`（`turn-state.ts:69-98`）；与冻结前缀对比不同即 `model-changed` 整体刷新（`prefix-freeze.ts:216-235`）。运行中的请求不重选模型 | 每个 Turn 开始前读一次会话选中的模型（`dsh-go/runtime/minimax-bot-host/native-model-runtime.mjs:13-22`）；运行中切换下一 Turn 生效（`runtime-host-session.mjs:137-152` 注释 “a turn already running keeps its model”；`agent-port.mjs:24-28`） |
| 当前流式请求是否受影响 | 不受影响；压缩请求使用调用时捕获的 `route`/`model`（`core.ts:201-219`）；后台任务在独立回调中跑，结果在后续 Turn 开始提交 | 不受影响；在途压缩请求沿用启动时的模型（`bunny-context-concurrency.test.mjs:153`：切换模型复用在途压缩请求且锚点失效） |
| 下一轮是否重新计算上下文 | 是：`beforeLlm` 用新路由构造 `budget`（`request-decision.ts:79-83`），`measure` 用新模型重新本地量测；`resolveCallBudget` 按新窗口/输出上限重算 | 是：每 Turn 的 `resolveOutputLimit`/`computeContextBudget` 从新模型重算；usage anchor 键含 `modelId`/`providerId`/`apiFormat`/`effort`/`window`/`maxTokens`/`systemHash`/`toolsHash`（`bunny-context-budget.mjs:354`），任一变化即不复用 |
| 是否提前压缩 | 不是“选中即压”：只在 **Turn 结束** 的 `afterTurn` 量测时，超 `softLine` 且检测到模型切换 → 触发 `model_switch` 后台重建（`background.ts:64-108`）；下一个 Turn 请求前再按硬线/输入上限判定（`request-decision.ts:73-88`） | 无 `model_switch` 触发、无切换即压；只有下个 Turn 的 `prepareTurn` 估算超 `triggerTokens` 才排后台（`bunny-context-compaction.mjs:741-758`） |
| 如何处理超过新模型上限的历史 | 非 prefix-bound：请求级跨模型裁剪（目标模型 `automaticTriggerAt` 的 65% 高水位 / 50% 目标水位，保护最近 5 轮工具，先抽媒体再裁工具结果体）；仍超硬线 → 照发请求并后台重建；超 `providerInputLimit` → 等重建最多 120s，再用默认阶梯 180s。prefix-bound（含 Claude 正则/id 声明）：**跳过裁剪**，只能靠持久压缩替换 | 无请求级跨模型裁剪；估算超 `availableInputTokens` 时 `prepareTurn` 硬顶循环（最多 8 次）等本会话唯一写入者；`planRequest` 超容量先 `omitOldestLargeToolOutput`，再抛 `context_window_too_small` / `request_too_large`（`bunny-actions.mjs:725`）；失败分支先清 notices/snapshot 重试、再 `compactTurn` 重试 |
| 是否重新构建工具目录 | `model-changed` 触发 system prompt 与工具定义一起刷新（`prefix-freeze.ts:135-158,192-213`）；`freezeTools` 保留旧定义按名匹配，消失的工具丢失、新工具等下次刷新（242-248） | 每步重新拼 system prompt 与工具列表（`bunny-actions.mjs:1394-1432`），无冻结概念；模型切换自然应用新模型的工具裁剪 |
| 缓存是否失效 | 新模型前缀失效（`model-changed`）；若启用专用压缩模型且模式 `cache_expired`：最近回答由别的模型写 → 直接选专用模型（reason `model_changed`，`compaction-model-selection.ts:121-136`）；`shared_prefix` 压缩请求用新主请求快照（`coordinator.ts:117-131`） | 无 prompt 前缀冻结；anchor 键变化即失效；在途压缩请求不迁移 |
| reasoning 内容是否保留 | 同 provider+api+model 原样；同 provider+api 且目标 api ∈ `{anthropic-messages, bedrock-converse-stream}` → 保留原生 thinking 并把外发副本 `model` 标为目标 id；其余 → 转 `<|prior-thinking|>` 文本；BYOK（`minimax_api` 或 `custom_provider:` 前缀，源或目标任一）→ 直接丢；redacted/空 → 丢（`outbound-message-normalizer.ts:181-186,242-290`） | `delta()` 忽略 thought（`bunny-text-executor.mjs:82-95`），不写回历史；无模型感知的 thinking 归一化 |
| 工具调用 ID 如何处理 | 出站投影 `removeOrphanToolResults`（`outbound-message-normalizer.ts:188-206`）只保留此前 assistant toolCall 中出现过的 `toolResult`；toolCall id 不改 | 历史 tool 消息为 `role:'tool'` 简形；投影层无孤立移除；`planSegmentCompaction` 要求候选 Turn 工具调用/结果成对（`bunny-context-compaction.mjs:449-452`） |
| 压缩失败后如何继续 | 硬线以下/超硬线可发 → 请求照发；超输入上限 → 等待用尽后交默认阶梯；后台失败按 60/300/900s 退避（`core.ts:41`）；pending 在切换、恢复、重置、emergency 时作废；提交点失败保留结果下次重试 | 压缩失败返 `invalid_format` 等；`context.prepareTurn` 异常不阻断聊天、回退原始轮历史（`bunny-text-executor.mjs:192`）；无退避；无在途重试 |

---

## 2. 官方机制分解

### 2.1 Turn 级模型键与前缀刷新

- `resolveTurnPrefix`（`packages/harness/src/agent-host/execution/turn-state-layer/turn-state.ts:42-63`）：仅 Bunny 主对话走冻结前缀 + 隐藏 delta 块；其他 Turn 保持 live 前缀且无 delta 块（38-41、60）。
- `prepareTurnStateLayer`（69-130）：
  - `if (!port || !declaresAssignmentSnapshotReminder(input)) return undefined`（83）；
  - `modelKey: ${input.preparation.llm.model.provider}/${input.preparation.llm.model.id}`（93）；
  - `cacheTtlMs = turnPromptCacheTtlMs(...)`（87、132-140），`lastModelRequestAtMs(input.history.messages)`（92）；
  - `port.prefixes.apply(...)`（88-98）返回冻结的 systemPrompt/工具与刷新原因，`prefixApplied` 上报（99-116），并返回 deltaBlock（117-129）。
- `FrozenTurnPrefixes.apply`（`prefix-freeze.ts:135-158`）：
  - `sharedRefreshReason`（216-235）顺序：无先前冻结 → `first-turn`；已重建 → `segment-rebuild`；`previous.modelKey !== input.modelKey` → `model-changed`；`nowMs - lastModelRequestAtMs > cacheTtlMs` → `cache-expired`；否则 undefined。
  - `nextPrompt`（160-181）：有 shared 原因即重取整个 systemPrompt；否则仅在 `memory-edited` / `memory-readable` 时重取（184-190）。
  - `nextTools`（192-213）：有 shared 原因即取当前工具列表；否则仅 `tool-settings-changed`；否则 `freezeTools` 只按名字把冻结定义与本次可执行工具对齐。
- 类的注释（100-107）明确了两个原则：用户在设置里编辑/删除记忆会刷新 system prompt，但 Bunny 在段内自己 `remember` **不会**；工具定义在段重建、缓存过期、模型切换、用户改插件/MCP 时刷新。

### 2.2 切换相关的压缩触发

- `afterTurn`（`.../segment/coordinator/background.ts:64-93`）：每 Turn 结束本地量测；`switched` = 最近路由 `model.id` 相对上次记录发生变化；后续 `backgroundTrigger`（94-108）：超 `softLine` 时 `switched ? 'model_switch' : 'soft_line'`；否则若超 256 KiB 工具结果水印 → `tool_result_watermark`。
- 下个 Turn 的 `beforeLlm`（`request-decision.ts:73-88`）：用新模型/新窗口 `budget` 与本地量测，与 `hardLine`、`providerInputLimit` 比较（阈值见 09 号文档 4.2）。
- **压缩模型选择**（`packages/harness/src/agent-host/compaction/model/compaction-model-selection.ts:64-136`）：
  - `mode='off'` → `use:'turn'`, `reason:'mode_off'`；
  - `mode='always'` → 专用模型（不可用则 `no_model`/`same_model`）；
  - `mode='cache_expired'`：无专用模型或与当前相同 → 同上；`requestShape==='isolated'` → `dedicated`（`isolated_request`）；否则 `cacheState`：最近回答由别的模型写 → `dedicated`（`model_changed`）；未请求或空闲超 TTL → `dedicated`（`cache_expired`）；否则 `turn`（`cache_warm`）。
  - 注：`cache_expired` 的语义是“反正缓存已冷（或请求已隔离）才换便宜/专用模型”；缓存热时沿用 Turn 模型以保住共享前缀命中（注释 59-62）。

### 2.3 跨模型请求裁剪（请求副本，不落库）

源码：`packages/harness/src/compaction/execution/request-projection/cross-model-request-trim.ts`。

- 常量（24-26）：`PRE_SWITCH_HIGH_WATERMARK_PERCENT=65`、`PRE_SWITCH_TARGET_WATERMARK_PERCENT=50`、`PROTECTED_RECENT_TOOL_ROUNDS=5`。
- 入口 `projectCrossModelRequestTrim`（51-102）：
  1. `if (hasThinkingPrefixBinding(model))` 直接原样返回（55-57）——含带签名的 thinking 前缀（包括同族 Messages 模型、C→A→B→A 切换）保持逐字节不变，直到持久压缩替换历史（注释 42-44）。`hasThinkingPrefixBinding`（`thinking-prefix-binding.ts:32`）先看模型声明，否则按 id 正则（`/claude/iu`）判定。
  2. `resolvePreSwitchWindow`（207-224）：`resolveFreshCompactionBoundary`（246-266）取最后一个 `compactionSummary` 之后的“新鲜”起点——有 `keptMessageCount` 时 `firstFreshIndex = index + 1 + keptMessageCount`；否则按 `timestamp` 过滤（早于 equal 的不算新鲜，268-277）。再从边界向后找**最后一个与目标模型不同**的 assistant（`hasModelIdentity` 要求 provider/api/model 均非空，297-306；`matchesTargetModel` 要求三者相等，308-315），`switchIndex = endOfToolRound`（把紧随其后的 toolResult 一起算进去，240-244）。找不到或 `switchIndex ≤ firstFreshIndex` 则不裁。
  3. 阈值：`automaticTriggerAt` 由目标模型自身窗口与 `model.maxTokens` 计算（`resolveCompactionTokenBudget`，61-65）；`high = floor(auto * 65 / 100)`、`target = floor(auto * 50 / 100)`（67-74）。
  4. 计量（76-88）：只量 `measureStart..switchIndex` 的新鲜消息：assistant 若可重放（stopReason 不是 error/aborted，279-287）则投影后按 replay 计价；`toolResult`/`custom` 按视觉计价；`user` 只计图片/视频块（纯文本用户消息不计，注释 48-49）；合计 ≤ high 则不裁。
  5. 裁剪（90-101、112-135）：先裁 `olderIndices`（保护最近 5 个含 toolCall 的 assistant 之前的部分，152-176），若仍 > high 再裁 `recentIndices`；每轮先对所有候选做 `omitMessageMediaForRequest`（抽媒体），仍超目标再 `trimToolResultBodyForRequest`（裁工具结果体）；每步仅当 token 严格下降才替换；降到 ≤ target 即停。
- 投影顺序（`request-projection.ts:41`）：`turnContext` → `session filter` → `projectCrossModelRequestTrim` → `projectRequestMedia`；`projectRequestMedia` 对 prefix-bound 模型同样跳过（`request-media-projection.ts:22`）。

### 2.4 出站消息归一化与 thinking 保留

源码：`packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts`。

- 常量：`PRIOR_THINKING_OPEN/CLOSE = '<|prior-thinking|>'`（21-22）；`SIBLING_NATIVE_THINKING_APIS = {'anthropic-messages','bedrock-converse-stream'}`（24）；`MIN_PROVIDER_IMAGE_EDGE_PX=8`（43）；`MAX_PROVIDER_IMAGE_ASPECT_RATIO=200`（49）。
- `projectAgentMessagesForModel`（55-113）流程：去 host-only 消息（`hostMetadata.providerVisibility==='omit'` 的 custom，166-175）→ `convertToLlm` → `mergeImmediateSendBatches`（116）→ 去 host-only 字段 → `normalizeOutbound`（215-228）→ 视频块转图片（`projectVideoBlocks` 292）→ 非原生文档媒体转占位（`projectNonNativeDocumentMedia` 404，仅 `google-generative-ai` 为原生）→ 不支持的媒体转占位 → 退化图转占位 → 错误 toolResult 的图片转占位（`projectErrorToolResultImages` 430，仅 `anthropic-messages`）→ `limitRequestImages`（prefix-bound 跳过）。
- `normalizeOutboundMessagesForModel`（215-228）：对 assistant 先 `normalizeAssistantMessage`；prefix-bound 直接保留归一化结果；非 prefix-bound 再 `projectAssistantCardMetadata`（230-240，去掉 MiniApp 建议标签；若文本清空导致 content 为空则整条消息丢弃）。
- `normalizeAssistantMessage`（242-276）：
  - `sameProviderAndApi = provider 相同 && api 相同`；`sameModel` 同上且 `model.id` 相同 → 原样返回（246-249）。
  - `canReplayNativeSibling = sameProviderAndApi && SIBLING_NATIVE_THINKING_APIS.has(target.api)`（251-252）。
  - `dropPortableThinking = 源或目标 provider 属于 BYOK`（`minimax_api` 或 `custom_provider:` 前缀，177-186, 253）。
  - 对每个 thinking 块：可原生重放 → 保留；BYOK → 丢弃；否则 `thinkingToPortableText`（279-290：`redacted` 或正文空 → 丢弃，否则包成 `<|prior-thinking|>` 文本）。
  - 可原生重放时把外发副本 `model` 标为目标 id（271-275）——因为 pi-ai 的 `transformMessages` 会把不同 model id 当跨模型并剥掉原生 thinking。
- 孤立工具结果：`removeOrphanToolResults`（188-206）按 Seen toolCallId 过滤 toolResult；`toolCall` 块本身不改 id。
- 语义：所有上述变换只作用于**临时请求副本**；持久化的 Pi 消息保留原始 provider/api/model 元数据（注释 208-214）。

### 2.5 动态输出与 thinking 预算

- `resolveCallBudget`（`packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts:114-140`）：
  - `desired = resolveDynamicMaxTokens({contextWindow, configuredMaxTokens: configured, estimatedContextTokens: estimatePiContextTokens(context, model)})`（122-126）；
  - 若 `desired >= configured` → 直接用 `configured`；否则 `maxTokens = max(MIN_OUTPUT_TOKENS=1024, desired − thinkingBudgetTokens(model, options))`（127-136）；
  - 异常 → `EMERGENCY_OUTPUT_TOKENS=1` 且 `disableReasoning=true`（137-139，调用时置 `reasoning: undefined`，142-148）。
- `thinkingBudgetTokens`（150-157）：仅 `anthropic-messages`；无 `reasoning` → 0；`model.compat.forceAdaptiveThinking === true` → 0；`xhigh`/`max` 归入 `high`；取 `options.thinkingBudgets[level]` 或 `PI_DEFAULT_THINKING_BUDGETS[level]`（minimal 1024 / low 2048 / medium 8192 / high 16384，13-19）。
- `resolveDynamicMaxTokens`（`packages/agent-modules/context-manager/src/provider-budget.ts:7-17`）：`remaining = W − estimated − 2048`，`min(configured, max(min(configured, 16384), remaining))`。
- `withLocalDynamicMaxTokens`（`dynamic-max-tokens.ts:91-112`）：每次调用算预算；重试以 `LLM_RETRY_CALL_IDENTITY` 复用同一预算（100-104）。
- 压缩请求自身的输出上限：`checkpointMaxOutputTokens(16384, modelMax, W)`（09 号文档 4.2c）；effort 降到 `low`（`checkpoint-request.ts:37`），已在 `none|minimal|low` 则只发 isolated。

---
## 3. 七组合成参数推演（**合成参数，非实测**）

统一参数：configured max output = `16_384`；移动端 effort 未设（rank 1，thinkingReserve 0）；移动端固定层取 0 与 20,000 两档；官方无用户 `compactionTriggerAt`。数值来源：09 号文档 4.2/4.6 的公式，此处补齐跨模型裁剪阈值。

| 目标窗口 W | 官方 hardLine（= automaticTriggerAt） | providerInputLimit | 官方 S（软线） | 官方 B | 官方 G | 跨模型裁剪高水位 65% | 裁剪目标 50% | checkpoint 输出上限 | 移动端 trigger（fixed=0 / 20,000） |
|---|---|---|---|---|---|---|---|---|---|
| 1,000,000 | 934,435 | 950,000 | 590,169 | 25,000 | 542,669 | 607,382 | 467,217 | 16,384 | 700,164 / 685,164 |
| 512,000 | 470,835 | 486,400 | 297,369 | 25,000 | 249,869 | 306,042 | 235,417 | 16,384 | 352,464 / 337,464 |
| 128,000 | 106,035 | 109,568 | 66,969 | 13,393 | 31,076 | 68,922 | 53,017 | 16,000 | 78,864 / 63,864 |
| 32,000 | 13,568 | 13,568 | 14,400 | 2,880 | −10,980 | 8,819 | 6,784 | 13,107 | 10,752 / 抛 `context_window_too_small` |

### 3.1 1M → 512K（同供应商、同协议）

- 合成设定：切换前历史约 850,000 token（低于 1M 的 hardLine 934,435，高于 512K 的所有阈值）。
- **官方**：
  - 前缀：`modelKey` 变 → `model-changed`（`prefix-freeze.ts:226`），system prompt 与工具定义一起重渲染，缓存失效。
  - 若旧模型那次 Turn 结束已量到 850,000 > 1M 软线 590,169 → 已启动 `soft_line` 后台重建；若未启动，新 Turn `beforeLlm` 量测：850,000 > `providerInputLimit` 486,400 → `overInputLimit`（等重建最多 120s，再用默认阶梯 180s）。
  - 若此前有 ready 结果：`commitReadyAtTurnStart` 在**新**预算下重新走 `prepareCommit` 的尺寸校验（背景结果需 ≤ `floor(S×0.8)` = 237,895 且小于当前；普通同步有 `limit`），不达标会被判 `over_soft_line` 而不提交（`checkSegmentSize` `segment-rebuild.ts:236`；`sizeVerdict` `segment-checks.ts:61-70`）。
  - 跨模型裁剪（目标非 prefix-bound）：高水位 306,042、目标 235,417；850,000 > 306,042 → 只裁 pre-switch 的媒体与工具结果体，朝 235,417 降（请求副本，不动历史）；prefix-bound（目标 Claude 族或声明绑定）跳过。
  - thinking：源/目标同 provider+api，若目标 api ∈ `{anthropic-messages, bedrock-converse-stream}` → 保留原生 thinking 并把外发副本 model 标为目标 id；若目标 api 为 openai-responses 等 → 转 `<|prior-thinking|>` 或 BYOK 丢弃。
  - 压缩模型：`cache_expired` 且配置专用模型时，上一答由 1M 模型写 → reason `model_changed` 选专用模型；否则 `cache_warm` 沿用当前模型（共享前缀可能命中）。
- **移动端**：下一 Turn 用 512K 重算 `computeContextBudget`：available（fixed=20,000）=449,952，trigger 337,464，retained 269,971；850,000 > available → `prepareTurn` 硬顶循环最多 8 次尝试压缩；预算不足或压缩不可行 → 抛错，`prepareTurn` 异常被回退为原始轮历史（`bunny-text-executor.mjs:192`）；随后 `planRequest` 估算 850,000 仍超容量 → 先 `omitOldestLargeToolOutput`，仍超则抛 `context_window_too_small`；失败分支 `compactTurn` 重试。无跨模型裁剪、无 prefix 冻结；anchor 失效。

### 3.2 512K → 128K

- 合成设定：历史 200,000 token（在 512K 下远低于软线 297,369，故切换前不会有后台压缩）。
- **官方**：200,000 > 128K 的 `providerInputLimit` 109,568 → `overInputLimit`（等最多 120s；后台任务 `force:true` 绕过退避）；目标非 prefix-bound 时裁剪高水位 68,922 / 目标 53,017；新预算 B=13,393，份额：摘要 4,017、近轮 2,946、旧原话 2,678、账本 1,339、事项 1,339、状态 1,071；`checkpointMaxOutputTokens=16,000`。压缩结果在 128K 下要过 `prepareCommit`（同步 limit）才提交。
- **移动端**：128K、16,384 输出、fixed=20,000 → available=85,152，trigger=63,864，retained=51,091；摘要预算 `floor(85,152×0.12)=10,218` → 封顶 8,192；200,000 超 available → 硬顶压缩循环；压缩成功后注入 `<bunny-context-summary>`，原始历史不替换（估算仍按截断后的轮次重算）。

### 3.3 128K → 32K

- **官方**：`hardLine=providerInputLimit=13,568`；系统层估算 20,000 已超过输入上限（`G=−10,980`，`isWeakCoordinatorModel` 为 true）——框架自身已判定该窗口不适合做调度模型；即使历史全部压缩，系统提示+工具仍超限。若历史 50,000：`overInputLimit` 等重建；裁剪高水位 8,819 / 目标 6,784 只处理 pre-switch 媒体与工具体，无法缩系统层；最终可能落到默认阶梯或请求失败（具体失败分支未实测）。
- **移动端**：`outputReserve=min(16,384, 16,000)=16,000`；`maxOutput=16,000`；`safety=1,600`；`capacity=14,400`；fixed=20,000 → `available=0` → `computeContextBudget` 直接抛 `context_window_too_small`；`prepareTurn` 异常回退后，`planRequest` 仍会因容量不足抛错/省略工具输出。fixed=0 时 available=14,336、trigger=10,752；50K 历史仍需硬顶压缩。

### 3.4 32K → 1M

- **官方**：新预算 hardLine=934,435、S=590,169、B=25,000、G=542,669；`modelKey` 变 → 刷新前缀与工具（一次全新缓存）；跨模型裁剪阈值按 1M（高 607,382 / 目标 467,217）——小历史远低于阈值，不裁；thinking 按目标 api 规则；`cache_expired` 模式下若上一答来自 32K 模型 → 选专用压缩模型；否则 `mode off` 不换。
- **移动端**：1M → available（fixed=20,000）=913,552，trigger=685,164，retained=548,131；已有 summary/notes 继续注入；无 `model_switch` 信号、无提前压缩；anchor 因 model/窗口变化失效。

### 3.5 同模型切换思考强度

- **官方**：`modelKey`（provider/id）不变 → `model-changed` 不触发，system prompt/工具不刷新；无 `model_switch`；无跨模型裁剪。
  - `resolveCallBudget`（仅 `anthropic-messages`）：`high` 的 thinkingBudget=16,384 从 desired 中扣除；`xhigh/max` 归入 `high`；`forceAdaptiveThinking=true` 不扣；非 anthropic 不扣。
  - `resolveDynamicMaxTokens` 的 `desired` 与 configured 比较；若剩余空间不足，`maxTokens = max(1024, desired − thinkingBudget)`；极端失败回退到 `EMERGENCY_OUTPUT_TOKENS=1` 并关闭 reasoning。
  - 请求指纹对比时 `THINKING_KEYS`（`thinking/output_config/reasoning/reasoning_effort`）被忽略，不把强度变化记为前缀差异（`request-fingerprint.ts:34`）。
  - 压缩请求：当前 effort 已在 `none|minimal|low` → 直接 isolated；否则在请求里降到 `low`（`checkpoint-request.ts:37-38, 248-266`）。
- **移动端**：`thinkingReserveForRank`：off/none rank1→0；minimal rank3→1024；low rank4→2048；medium rank5→8192；high rank6→16384；xhigh/max→16384（`bunny-context-budget.mjs:165-172`）。`outputReserve = min(max(configured, thinkingReserve), cap)`：若 configured=8,192 且 effort=high（reserve 16,384）→ 128K 窗口下 outputReserve 从 8,192 升到 16,384 → available 减 8,192 → trigger 减 6,144（fixed=0 时为 78,864→72,720，算术推演）。anchor 键含 `effort` 与 `rank` → 锚点失效。

### 3.6 不同供应商之间切换

- **官方**：`modelKey` 变 → 刷新前缀、缓存失效。`normalizeAssistantMessage`：`sameProviderAndApi=false` → 不能原生重放；源或目标为 BYOK（`minimax_api` / `custom_provider:`）→ thinking 丢弃；否则 → `<|prior-thinking|>` 文本（redacted/空丢）；视频块转图片；非原生文档媒体（仅 google-generative-ai 原生）→ 占位；退化图与错误 toolResult 图→占位；`removeOrphanToolResults` 清孤立 toolResult；目标非 prefix-bound 时跨模型裁剪按目标阈值；`cache_expired` 模式下 `model_changed` 选专用压缩模型；`lowerEffort` 按目标 apiFormat。
- **移动端**：下一 Turn 用新模型；历史转写 `delta()` 已忽略 thought，无跨供应商 thinking 处理；无媒体投影；无跨模型裁剪；`resolveOutputLimit` 若目标 `apiFormat` 不在四种协议内 → 抛 `bunny_format_unsupported`（`bunny-actions.mjs` 构造请求时）；anchor 失效；预算按新窗口重算。

### 3.7 不同 API 协议之间切换

- **官方**：thinking 是否原生保留取决于 `sameProviderAndApi && SIBLING_NATIVE_THINKING_APIS.has(target.api)`；跨协议（例如 anthropic-messages → openai-responses、anthropic-messages → openai-completions）不能原生重放 → 便携文本或 BYOK 丢弃；文档媒体仅 `google-generative-ai` 原生；`lowerEffort` 按协议写字段：`openai-completions`→`reasoning_effort`、`anthropic-messages`→`payload.output_config`、其他→`payload.reasoning.effort`；`resolveCallBudget` 只对 `anthropic-messages` 扣 thinking budget；`resolveDynamicMaxTokens` 不变。
- **移动端**：`PROTOCOL_OUTPUT_FIELDS` 支持四种协议（`max_tokens` / `max_completion_tokens` / `max_output_tokens` / `generationConfig.maxOutputTokens`），`payload` 每次按新协议重构造（`bunny-actions.mjs:585`）；无 thinking 迁移、无媒体降级投影、无 orphan toolResult 清理；工具调用/结果格式为移动端自有的简化 `role:'tool'` 形态。

---

## 4. 结论与差异指向

- **已对齐部分**：模型切换“下一 Turn 生效、运行中请求不受影响、下一 Turn 按新模型重算预算”在两端都存在（移动端有真实代码与测试）。
- **未对齐部分**（详见 12 号文档）：
  - X-G13：官方 `model-changed` 前缀冻结刷新（system prompt + 工具定义一起）、`model_switch` 触发、跨模型请求裁剪（65%/50%、保护 5 轮工具、prefix-bound 跳过）、出站归一化（thinking 三档处理、媒体降级、orphan toolResult、tool id 保留）；移动端均无对应实现，但每 Turn 重算与 anchor 失效可视为部分缓解。
  - X-G03/X-G04：预算与阈值不同（第 3 节表）；移动端无 provider 输入上限/默认阶梯分层。
  - X-G12：移动端压缩不用专用模型、不区分 `cache_expired/always/off`、不降 effort 到 low、无 shared_prefix 缓存复用。
  - X-G09：移动端无 `model_switch` / `tool_result_watermark` 触发、无 Turn 开始提交点。
- **本阶段 UNKNOWN**：
  1. 官方“用户选择模型”写入链与 Turn preparation 之间的具体时序（本阶段只核验了 Turn state 读取 `input.preparation.llm.model` 与 `modelKey` 比较，以及 `preparation/llm` 的消费点）。
  2. 官方 UI 是否在切换后的后台重建期间展示状态（只确认 `onRebuildStarted` 钩子与 trace 事件）。
  3. 32K 窗口下官方默认阶梯最终是压缩成功还是失败（无运行环境，只有静态阈值可推）。
  4. 移动端设置页具体切换入口（`native-model-runtime.mjs:13-22` 的读取方）未在本阶段追完，第四阶段 T10/T11 可用模块级测试验证行为。
