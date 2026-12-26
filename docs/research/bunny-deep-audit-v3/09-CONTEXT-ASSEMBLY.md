# 09 · 上下文装配与 Token 预算（X01 / X02）

> 审计基线：官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（main，2026-12-18）；移动端 `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（feat/t-plugins，2026-12-26）。
> 另登记：官方 release v0.8.5（commit UNKNOWN）；移动端产品 fork pin `mcode-webui/minimax-code@97818b28`（无 Bunny 代码）；移动端 Preview pin `MiniMax-AI/minimax-code@787f87a`（被打包进移动端 bundle）；移动端自研宿主 `dsh-go/runtime/minimax-bot-host/bunny-*.mjs` + `dsh-go/tooling/android-node-probe/bunny-*.mjs`。
> 证据等级：全部 `STATIC`（第四阶段 T09/T12/T16/T17 补移动端实测）；下文所有数值均由源码常量按公式推导，不是运行实测。
> 路径约定：官方路径相对官方仓库根；移动端路径相对移动端仓库根。行号以 2026-12-27 的固定快照核对。

## 0. 版本口径与本阶段结论的适用边界

| 来源 | 固定标识 | 与本阶段的关系 |
|---|---|---|
| 官方最新 main | `83d6ef829e74471eef2ab0adfac9fad361c71967` | 本文“官方行为”的唯一来源 |
| 官方最新 release | tag `v0.8.5`，commit UNKNOWN | 未取得对应源码，本阶段不引用 |
| 移动端产品 fork pin | `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628` | 无 Bunny 代码（08 号文档已证），本阶段不涉及 |
| 移动端 Preview 所钉官方 | `MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2` | 被打包进移动端 bundle；本阶段 9 处上下文核心文件与 main 逐字节相同（0.1） |
| 移动端自研宿主 | `bf0c346062fe278a0be7203ca86ef613ccc5e0c8` | 实际接线的是自研 `bunny-*.mjs` 层（0.2） |

### 0.1 版本一致性核对（2026-12-27 执行）

对 Preview pin 快照（`/workspace/v3-src/preview/minimax-code-787f87a…`）与官方 main 快照执行 `diff -rq`：

| 路径 | 结果 |
|---|---|
| `packages/local-runtime-v2/src/service/turn-system/compaction/segment/`（33 个文件） | 全部相同 |
| `packages/local-runtime-v2/src/service/coordinator-text/` | 全部相同 |
| `packages/shared/src/segment-context-budget.ts` | 相同 |
| `packages/agent-modules/context-manager/src/provider-budget.ts`、`settings.ts` | 相同 |
| `packages/harness/src/compaction/algorithm/checkpoint-protocol.ts`、`checkpoint-format.ts` | 相同 |
| `packages/harness/src/agent-host/execution/turn-state-layer/prefix-freeze.ts` | 相同 |
| `packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts` | 相同 |

### 0.2 官方实现是否在移动端“可用”

- 移动端 bundle 输入清单 `dsh-go/tooling/android-node-probe/test-bunny-store.mjs:22-156`：包含 `service/coordinator-text/{contracts,initialize,state-block,events,task-session}.ts`（133-137 行）；**不含** `service/turn-system/compaction/segment/*`、`service/coordinator-text/segment-compaction.ts`、`packages/shared/src/segment-context-budget.ts`、`context-manager/src/provider-budget.ts`、`checkpoint-protocol.ts`（对该清单 `rg` 关键词 `compaction`、`segment-context`、`provider-budget`、`token-estimat`、`prefix-freeze`、`outbound-message` 均零命中）。
- 移动端非测试代码对 `createSegmentCompactionCoordinator`、`SegmentCompactionCoordinator`、`usesSegmentProfile`、`turn-system/compaction/segment` 零引用（`rg` 限定 `dsh-go/runtime` 与 `dsh-go/tooling/android-node-probe`）。
- 结论：官方分段压缩/预算/前缀冻结代码存在于被钉的官方版本中，但**既未打包进移动端运行时，也没有调用点**；移动端实际使用的是自研 `dsh-go/runtime/minimax-bot-host/bunny-context-*.mjs` + `bunny-text-executor.mjs` + `dsh-go/tooling/android-node-probe/bunny-actions.mjs`。下文凡称“移动端实际行为”均指该自研层。

---

## 1. X01 · 一次真实模型请求的装配顺序（官方）

```mermaid
flowchart TD
  A["Turn 开始（用户消息 / 唤醒）"] --> B["SegmentCompactionCoordinator.beginTurn<br/>coordinator/coordinator.ts:134"]
  B --> C["commitReadyAtTurnStart<br/>coordinator/commit.ts:69"]
  B --> D["emergency.begin（开关打开时）<br/>emergency/session.ts:62"]
  B --> E["beforeLlm：预算 + 本地量测<br/>coordinator/request-decision.ts:73"]
  E --> F{"tokens 与 budget 比较"}
  F -->|"≤ hardLine"| G["continue：宿主组装主请求"]
  F -->|"≤ providerInputLimit"| H["照发请求 + 后台重建<br/>overHardLine:120"]
  F -->|"> providerInputLimit"| I["有界等待重建（120s/180s）<br/>overInputLimit:157"]
  H --> G
  I --> G
  G --> J["TurnStateLayers 分层<br/>turn-layers.ts:9"]
  J --> J1["① systemPrompt + tools（固定层）"]
  J --> J2["② memory 层"]
  J --> J3["③ handoffHeader（role=compactionSummary）"]
  J --> J4["④ retainedText（保留的旧原话/最后回复）"]
  J --> J5["⑤ segmentConversation（未覆盖的段内记录）"]
  G --> K["createMainRequestProjection<br/>request-projection.ts:41"]
  K --> K1["turnContext"]
  K1 --> K2["session filter"]
  K2 --> K3["projectCrossModelRequestTrim<br/>cross-model-request-trim.ts:51"]
  K3 --> K4["projectRequestMedia<br/>request-media-projection.ts:22"]
  K4 --> L["projectAgentMessagesForModel<br/>outbound-message-normalizer.ts:55"]
  L --> M["resolveCallBudget：动态 max tokens / thinking budget<br/>dynamic-max-tokens.ts:114"]
  M --> N["Provider 请求"]
  N --> O["onPayload → fingerprintRequest<br/>request-fingerprint.ts:44"]
  N --> P["Turn 结束 endTurn:211 → afterTurn<br/>background.ts:64：量测并决定是否后台重建"]
```

### 1.1 步骤与源码位置

| # | 步骤 | 源码位置 | 说明 |
|---|---|---|---|
| 1 | Turn 开始前提交 | `packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/coordinator.ts:134-144` | 先 `commitReadyAtTurnStart`（提交失败不影响 Turn）；再做紧急重建 `emergencies.begin`；最后构造 `beforeLlm` 钩子 |
| 2 | 请求前判定 | `.../coordinator/request-decision.ts:73-88` | `tokens = core.measure(…) ≤ hardLine` → continue；`≤ providerInputLimit` → overHardLine；否则 overInputLimit |
| 3 | 主请求前缀快照 | `.../coordinator/coordinator.ts:117-131` | 钩子 `scope==='agent'` 时保存 `systemPrompt`、`tools` 与时间戳；`onPayload` 记录请求指纹（`request-fingerprint.ts:44`） |
| 4 | Turn state 分层 | `packages/harness/src/agent-host/execution/turn-state-layer/turn-layers.ts:9-67` | `TurnStateLayers` 五个字段；`splitTurnStateLayers`:24；`splitMemory`:45；`isHandoffHeader`:64（`role==='compactionSummary'`） |
| 5 | 前缀冻结 | `packages/harness/src/agent-host/execution/turn-state-layer/prefix-freeze.ts:109-248` | `FrozenTurnPrefixes.apply`:135；`sharedRefreshReason`:216；`freezeTools`:242；TTL 常量 9、12，`resolvePromptCacheTtlMs`:23 |
| 6 | system prompt 组装 | `packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts:40`（层 34-170） | 细节与注入顺序见 02 号文档；Bunny 段落由 `bunny-prompt.ts:77-104` 渲染；环境事实 `environment-prompt-facts.ts:58-78`；交接头 system 注入 `coordinator-text/initialize.ts:41` |
| 7 | 工具 / Skills / MCP / PTC | 见 02 号文档与 `chief-tools.json` | 工具定义计入固定层 ①（`local-context-footprint.ts:65`）；前缀冻结按 `tool-settings-changed` 刷新（`prefix-freeze.ts:33`） |
| 8 | 历史与交接头 | `.../segment/algorithm/segment-rebuild.ts:167-209`（`buildSegmentPrefix`）、`:217`（`composeSegmentReplacement`）、`algorithm/handoff-header.ts:156`（`buildHeaderMessage`） | messages = [compactionSummary 头, ...保留项] + covered 之后的原样记录 |
| 9 | 出站投影 | `packages/harness/src/compaction/execution/request-projection/request-projection.ts:41`；`cross-model-request-trim.ts:51`；`request-media-projection.ts:22` | 顺序固定：turnContext → session filter → 跨模型裁剪 → 媒体投影；`prefix-bound` 模型跳过媒体投影与跨模型裁剪 |
| 10 | 出站消息归一化 | `packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts:55-113` | 详见 11 号文档（thinking 归一化、媒体降级、孤立 toolResult 移除） |
| 11 | 调用预算 | `packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts:114` | `resolveCallBudget`、`withLocalDynamicMaxTokens`:91、`thinkingBudgetTokens`:150、`resolveProviderInputLimit`:76、`estimatePiContextTokens`:55 |
| 12 | Turn 结束量测 | `.../coordinator/background.ts:64-93`（`afterTurn`）、`:94`（`backgroundTrigger`） | 量测后：超 softLine → 按是否换模型取 `model_switch`/`soft_line`；否则工具结果超 watermark → `tool_result_watermark` |

### 1.2 优先级规则（谁覆盖谁）

- 交接头位于历史最前：`buildSegmentPrefix` 的 messages 为 `[buildHeaderMessage(...), ...retention.items]`（`segment-rebuild.ts:197-208`），header 的 role 是 `compactionSummary`（`handoff-header.ts:156`；`splitTurnStateLayers` 的 `isHandoffHeader` 以该 role 判定 `turn-layers.ts:64`）。
- 交接头之后依次是保留文本（旧用户原话、最后回复/预览）与未覆盖的 tail：`composeSegmentReplacement`（`segment-rebuild.ts:217`）原样保留 covered 之后的记录，仅删非运行 Turn 的 delta 块。
- “后面的历史优先于前面的历史、包括上一次交接头”属于**提示词规则**（`SEGMENT_PROTOCOL` 与 checkpoint 协议文本，见 10 号文档 X04），不是宿主校验逻辑；宿主强制的只有：覆盖区间被替换、未覆盖 tail 不动、提交前校验 prefix digest 不一致即判冲突（`prefixConflict` `segment-checks.ts:92`）。
- 系统提示词、记忆、工具定义与历史分层存放（`TurnStateLayers` `turn-layers.ts:9`），由前缀冻结按刷新原因整层替换（`prefix-freeze.ts:109-248`）。

---

## 2. 层 ① 系统提示词、记忆与工具

### 2.1 system prompt

- 统一入口 `composeSystemPromptSections`（`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts:40`，层定义 34-170）；完整注入顺序、静态/动态分段、用户偏好/账本/项目/活跃任务等章节已在 `02-CHIEF-PROMPT-ASSEMBLY.md` 逐项调查，此处不重复。
- Bunny 提示词渲染：`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts` 的 `renderBunnyHelperAgentSections:15`、`renderBunnyMemorySections:28`、`bunnyAgentRenderer 77-104`。
- 环境事实：`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/environment-prompt-facts.ts:58-78`。
- 交接头与状态块的 system 侧注入：`coordinator-text/initialize.ts:41` `bunnyHandoffBlock`；标签常量 `coordinator-text/contracts.ts:18-31`（`MCODE_STATE_TAG='mcode-state'` 18、`BUNNY_HANDOFF_OPEN` 21、`BUNNY_HANDOFF_CLOSE` 22、`BUNNY_MEMORY_TAG='bunny-memory'` 25）；状态块在 `coordinator-text/state-block.ts`。
- 前缀冻结（决定何时重渲染系统提示与工具定义）：
  - `PrefixRefreshReason`（`prefix-freeze.ts:33`）= `first-turn | segment-rebuild | cache-expired | model-changed | memory-edited | memory-readable | tool-settings-changed`；
  - `FrozenTurnPrefixes`（109）、`apply`（135）、`sharedRefreshReason`（216）、`freezeTools`（242）；
  - 缓存 TTL：`MESSAGES_PROTOCOL_PROMPT_CACHE_TTL_MS=5*60_000`（9）、`LONG_PROMPT_CACHE_TTL_MS=3600_000`（12）、`resolvePromptCacheTtlMs`（23）按 provider/模型/api 决定；
  - 模型键 `modelKey = ${provider}/${id}`（`turn-state.ts:93`）；`resolveTurnPrefix`:42、`prepareTurnStateLayer`:69、`lastModelRequestFacts`:193、`assistantModelKey`:209。
- 压缩请求与主请求共享前缀：`core.ts:221-236` 的 `sharedPrefix` 调用 `resolveCheckpointSharedPrefix`（`packages/harness/src/compaction/execution/checkpoint-shared-prefix.ts:29`），复用主请求快照的 systemPrompt 与 tools（逐字一致），把协议放在最后一条控制消息（见 10 号文档 X04）。

### 2.2 记忆层

- 独立层 `TurnStateLayers.memory`（`turn-layers.ts:9`），拆分函数 `splitMemory`（45）。
- 预算中按约 2500 token 估算：`SEGMENT_MEMORY_LAYER_TOKENS = 2_500`（`packages/shared/src/segment-context-budget.ts:13`，注释 “Layer ②: the rendered MEMORY.md is capped at about 2.5k tokens”）。
- 记忆的写入、更新、检索属于阶段 2（05–08 号文档）；本阶段只关心它作为上下文层如何计入预算与冻结。

### 2.3 工具 / Skills / MCP / PTC

- 目录与可见性见 `02-CHIEF-PROMPT-ASSEMBLY.md`、`chief-tools.json`。
- 预算上工具 schema 属于固定层 ①：`createLocalContextFootprintMeasurer`（`packages/harness/src/compaction/execution/local-context-footprint.ts:65`）对 system+tools 固定部分只算一次（36 行常量 `PAIRED_FOOTPRINT_SOURCE='local_estimate'`）。
- 前缀冻结按 `tool-settings-changed` 刷新（`prefix-freeze.ts:33`），`freezeTools`（242）保留已冻结定义、丢弃已消失工具、新工具等下一次刷新。

---

## 3. 历史消息与保留内容（segment 模式）

### 3.1 记录模型

- `SegmentRecord`：`messageId`、`turnId`、`message`（`algorithm/contracts.ts:5-9`，注释 “One active canonical record, as the history lane reads it”）。
- 用户记录四分类 `SegmentUserKind`（`contracts.ts:16`）：`typed`、`questionnaire`（二者算用户自己的话，参与旧原话保留，`retention.ts:324-328`）、`report`（任务回传压成一行：`reportDigestLine` `coordinator-text/segment-compaction.ts:202`、`reduceTaskReport` `algorithm/transcript.ts:143`）、`system`（cron/系统/纯唤醒）。
- 隐藏的 per-turn delta 块：`SegmentRecordFacts.isDeltaBlock`（`contracts.ts:33`），保留时被丢弃（`retention.ts:125`）。
- 隐藏宿主消息：`noteMessage` 返回 role `custom`、customType `bunny_segment_note`、`display:false`（`retention.ts:346-354`，类型常量 `SEGMENT_NOTE_TYPE` 21）。
- 附件 `SegmentAsset`（`contracts.ts:19-23`）：`assetId`、`name`、`kind ∈ image|video|text|file`。

### 3.2 交接头消息

- 类型：role `compactionSummary`，由 `buildHeaderMessage`（`algorithm/handoff-header.ts:156`）创建；正文由 `coordinator-text/segment-compaction.ts:250-281` 的 `handoffHeaderText` 生成，外层经 `bunnyHandoffBlock` 包在 `<bunny-handoff>` … `</bunny-handoff>`（`initialize.ts:41`、`contracts.ts:21-22`）。
- 小节顺序（`handoffHeaderText` 259-280）：
  1. 前言行 `HANDOFF_PREAMBLE`（`segment-compaction.ts:221-222`：这是主对话分段后的交接头，写给接着工作的 Bunny。压缩不结束任何任务：不要从头开始，不要重新确认已经定下的事。）
  2. `## 交接摘要`（`HANDOFF_SUMMARY_HEADING` 226；其中五段以 `### {五段标题}` 由 `handoffSummarySection` 291-296 输出）
  3. `## 账本现行条目`（227）
  4. 状态快照：`handoffStatusHeading`（299-300）= `## 任务状态快照（截至 …）`
  5. `## 事项要点`（228）
  6. `## 检索提示`（229）+ `RETRIEVAL_HINT`（223-224）
  7. `## 时间线索`（230）+ `handoffTimeLine`（283-288：`本段开始：…；上一轮：…`）
  8. 仅上下文重置：`## 重置说明`（235）
  9. 仅紧急重建：`## 异常说明`（233）
- 交接头之后的各节清单：`HANDOFF_SECTIONS_AFTER_SUMMARY`（237-244）；截断提示 `HANDOFF_SUMMARY_CUT_NOTE`（217）、`HANDOFF_STATUS_CUT_NOTE`（219）。
- 各节裁剪：`renderHandoffHeader`（`handoff-header.ts:67`）；`MAX_DETAILED_SPACES=4`（27）、`LAST_SECTION_RESERVE=0.25`（29）、`fitExcerpt`（215）、`fitChars`（230）、`fitSummary`（247，末段“检索线索”保留最多 25% 份额）、`fitLines`（275）。

### 3.3 保留文本与未覆盖的 tail

- `planRetention`（`algorithm/retention.ts:71-104`）：由新到旧把最近完整 Turn 放进 `recentTurnsTokens` 份额；一个也放不下时 `reduceLastTurn`（151）只保留该 Turn 的用户消息与 Bunny 最后可见文本（`final_text`），仍放不下则保留首尾预览（`preview`，`PREVIEW_START_CHARS=600`、`PREVIEW_MIN_CHARS=24`，60-61）；随后 `planOlderUserWords`（266）由新到旧填旧用户原话份额。
- 旧用户消息（`olderUserItem` 293-322）：纯用户原话且无媒体 → `kind:'source'` 按源索引引用，原消息身份与字节不变（301）；含媒体或含宿主前导文本（wake 行、system-reminder、per-turn 提示）→ 生成新的隐藏宿主消息 `retainedUserWords`（313），媒体换成 assetId + 描述。
- `turnItems`（117-144）：delta 块丢弃；`report` 记录压成一行结论；`dropThinking` 时删除 assistant 的 thinking 块。
- `composeSegmentReplacement`（`segment-rebuild.ts:217`）：重建前缀 + covered 之后所有活动记录原样保留，仅丢弃非运行 Turn 的 delta 块。
- `buildSegmentPrefix`（167-209）：messages = `[headerMessage, ...retention.items]`；`sourceIndexes` 同步标记保留项是源索引还是新宿主记录（202-205）。
---

## 4. X02 · Token 预算

### 4.1 窗口、输出与保留的取值来源

**官方**

- 模型窗口与输出上限来自路由模型对象：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/core.ts:252-266` 用 `route.model.contextWindow`、`route.maxTokens ?? route.model.maxTokens`；主请求动态输出见 `packages/agent-modules/context-manager/src/provider-budget.ts:7-17`（`resolveDynamicMaxTokens`）。
- 全局默认 `DEFAULT_CONTEXT_MANAGER_SETTINGS`（`packages/agent-modules/context-manager/src/settings.ts:3-11`）：`enabled: true`、`reserveTokens: 16_384`、`keepRecentTokens: 20_000`、`minMessagesToCompact: 4`、`contextWindowFallback: 128_000`、`safetyMarginTokens: 2_048`、`strategyVersion: 'agent-modules-context-manager-v1'`。
- 用户可调 `contextManagement.compactionTriggerAt`：接受 (0,1] 的窗口比例或 >1 的安全整数 token；只能把自动触发**下调**，非法值忽略（`provider-budget.ts:19-26, 68-86`）。
- 动态输出下限：`outputFloor = min(configuredMaxTokens, reserveTokens)`（`provider-budget.ts:88-90`）；`resolveDynamicMaxTokens` 的 `remaining = W − estimated − 2048`，结果 `min(configured, max(outputFloor, remaining))`。
- 单次调用预算：`packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts` 的 `resolveCallBudget:114`、`withLocalDynamicMaxTokens:91`、`thinkingBudgetTokens:150`（仅 `anthropic-messages`，xhigh/max 归入 high）；常量 `MIN_OUTPUT_TOKENS=1024`（11）、`EMERGENCY_OUTPUT_TOKENS=1`（12）、`PI_DEFAULT_THINKING_BUDGETS`（13）：minimal 1024 / low 2048 / medium 8192 / high 16384。

**移动端**

- `resolveWindowTokens`（`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:153-163`）：`contextLimit` 覆盖值只有当模型窗口未知或 ≤ `model.contextWindow` 时才可用；否则取 `model.contextWindow`；两者都无 → `DEFAULT_CONTEXT_WINDOW_TOKENS=128000`（12），并标注 `windowSource: override | model | fallback`。
- `resolveOutputLimit`（183-215）先校验 `apiFormat` 属于 `PROTOCOL_OUTPUT_FIELDS`（39-44：`max_tokens` / `max_completion_tokens` / `max_output_tokens` / `generationConfig.maxOutputTokens`），否则抛 `bunny_format_unsupported`。
- `contextLimit` 若大于 `model.contextWindow` 被忽略（154-157）——与官方“覆盖窗口不得超模型窗口”的取向一致，但实现是移动端自有的。

### 4.2 官方三套预算公式

**(a) segment profile 的前台预算**（`packages/shared/src/segment-context-budget.ts:28-55`）：

```
quarter      = floor(W / 4)
outputReserve = maxOutputTokens 已知且 >0 ? min(maxOutputTokens, quarter) : quarter
E = W - outputReserve                         // effectiveWindow
S = floor(0.6 * E)                            // softLine
B = min(floor(0.2 * S), 25_000)               // rebuildBudget
G = S - systemTokens - memoryTokens - B       // system 默认 20_000，memory 默认 2_500
```

- 份额（`provider-budget.ts:97-104, 136-147`），每项各自向下取整：`summary 30%`、`recentTurns 22%`、`userWords 20%`、`ledger 10%`、`spaces 10%`、`status 8%`。
- 硬线 `hardLine = automaticTriggerAt`（`provider-budget.ts:148-151`），**不读**用户 `compactionTriggerAt`（`core.ts:246-251` 注释；`core.ts:278-280` 明确说明只有主自动压缩器读取该设置）。
- 弱调度模型判定：`G < 24_000`（`segment-context-budget.ts:15, 58-63`）。
- footprint 只用本地估算，**故意不传 usageAnchor**（`core.ts:269-296` 注释：三条后果均为有意设计）。

**(b) 主自动压缩的触发与输入上限**（`provider-budget.ts:19-66`）：

```
outputFloor        = min(configuredMaxOutput, 16_384)
providerInputLimit = max(1, min(floor(W * 0.95), W - 16_384, W - outputFloor - 2_048))
outputReserve      = min(configuredMaxOutput, floor(W / 4))
outputReservedTrigger = floor((W - outputReserve) * 95 / 100)
builtInTrigger     = min(providerInputLimit, max(1, outputReservedTrigger))
automaticTriggerAt = min(builtInTrigger, 用户 compactionTriggerAt 解析值)
```

- 另有 `computeCompactionTriggerAt`（`settings.ts:18-37`）：`MiniMax-M3` 且窗口为 `512_000` 或 `1_000_000` 时取 `floor(0.9 * W)`；否则 `max(1, W - max(reserveTokens, perTurnMaxTokens + safetyMarginTokens))`。

**(c) 压缩请求的最大输出**（`packages/harness/src/compaction/execution/checkpoint-prompt.ts:66-74`）：

- `CHECKPOINT_OUTPUT_WINDOW_DIVISOR = 8`；`checkpointMaxOutputTokens(reserveTokens, modelMaxOutputTokens, contextWindow)`：`reserveCap = floor(reserveTokens * 4 / 5)`（BigInt 运算）；结果 `min(max(reserveCap, floor(W / 8)), modelMaxOutputTokens)`。
- segment 调用处传 `DEFAULT_COMPACTION_SETTINGS.reserveTokens`（`core.ts:238-244`）与 `route.maxTokens ?? model.maxTokens`。

### 4.3 Token 估算与 API usage 校正

| 机制 | 源码 | 关键数字/行为 |
|---|---|---|
| BPE 精确估算 | `packages/agent-modules/context-manager/src/token-estimator.ts:302`（`BpeTokenEstimator`；52 行 import `gpt-tokenizer/encoding/o200k_base`） | 精确编码仅限 `MAX_EXACT_TOKENIZER_CHARS=4_096`（99）与 `MAX_EXACT_SYMBOL_RUN_CHARS=256`（106）；超界回退 UTF-8 字节上界；文本缓存 `MAX_INLINE_CACHE_KEY_UNITS=279`、`MAX_CACHED_TEXT_ENTRIES=32_768`（288）；导出 `createDefaultTokenEstimator`:516、`createDefaultContextTokenEstimator`:521 |
| 结构开销与视觉占位 | `token-estimator.ts:91, 94` | `MESSAGE_STRUCTURAL_OVERHEAD=4`；`VISUAL_TOKEN_STAND_IN=4_800` |
| 上下文估算锚点 | `token-estimator.ts:56`（`ContextTokenEstimate`）及 `estimateContextTokens` | 取最后一个带 usage 的 assistant 作为“实测前缀”，只估其尾部（`tokens/usageTokens/trailingTokens/lastUsageIndex`） |
| usage 锚点存储 | `packages/harness/src/compaction/execution/usage-anchor.ts` | `ContextUsageAnchorKey`:5；`MAX_TRACKED_SESSIONS=512`:59；`bind`:68、`recordBound`:105、`advanceHistory`:117、`invalidate`:123、`reset`:129、`record`:136、`resolve`:165；`COMPARABLE_USAGE_KEYS`:346 |
| 回放消息计数 | `packages/agent-modules/context-manager/src/replay-token-counting.ts` | `countProjectedReplayMessages`:15；`countAssistantReplay`:29 经 pi-ai `convertMessages`/`convertResponsesMessages` 后按文本 + tool_calls 计价，签名/ID/加密载荷不计 |
| 本地 footprint | `packages/harness/src/compaction/execution/local-context-footprint.ts:36, 65` | `PAIRED_FOOTPRINT_SOURCE='local_estimate'`；system+tools 固定部分只算一次；`measureDetailed` 可带 usageAnchor，`measurePair` 永不用锚 |
| 视觉计价 | `packages/agent-modules/context-manager/src/visual-token-pricing.ts:41-88` | `MAX_IMAGE_EDGE=2576`、`MAX_IMAGE_TOKENS=4784`、`IMAGE_PATCH_SIZE=28`、`MAX_MEDIA_DIMENSION=1_000_000`、`MAX_BINARY_SEARCH_ITERATIONS=64`、`MINIMAX_M_MIN_SHORT_SIDE=112`、`MINIMAX_M_FACTOR=28`、`MINIMAX_M_IMAGE_LONG_SIDE`（low 672 / default 2016 / high 3584）、`MINIMAX_M_VIDEO_LONG_SIDE`（low 504 / default 672 / high 1288）、`HEADER_SNIFF_BASE64_CHARS=131_072`、`VISUAL_CHARGING_ROLES`（user/toolResult/custom，88）；函数 `countMessagesWithVisualPricing`:118、`estimateImageBlockTokens`:144、`estimateVisualTokensForDimensions`:172、`estimateMiniMaxMVisualTokensForDimensions`:209、`parseImageDimensionsFromBase64`:241 |
| 缓存读取对比 | `packages/local-runtime-v2/src/service/turn-system/compaction/segment/rebuild-pipeline.ts:466`（`lowCacheDifference`） | `cacheRead * 2 < total` 时记录 `prefixDifference`（用 `request-fingerprint.ts:75` 的 `firstRequestDifference`），用于诊断压缩请求共享前缀是否命中缓存 |

### 4.4 工具 schema、图片、缓存与未知模型

- **工具 schema**：计入固定层 ①，`createLocalContextFootprintMeasurer` 对 system+tools 只计一次；`estimatePiContextTokens`（`dynamic-max-tokens.ts:55`）在计算 provider 输入上限时也含 system + tools + 视觉计价。
- **图片/附件请求上限**（`packages/agent-modules/context-manager/src/request-media.ts`）：`PROVIDER_IMAGE_MAX_BASE64_BYTES=5 MiB`（31）、`DEFAULT_REQUEST_BODY_BYTES=64 MiB`（35）、`IMAGE_SHARE_OF_REQUEST_BODY=2/3`（37）；`resolveRequestMediaBudget`:50、`halfRequestMediaBudget`:62、`selectRequestImages`:79、`boundRequestMedia`:106、`isRequestMediaRejection`:126、`withoutThinking`:143。
- **缓存 token**：缓存读写在 `COMPARABLE_USAGE_KEYS`（`usage-anchor.ts:346`）内参与可用性比较；不同供应商/模型/请求形状的锚点不互用（`anchorKey` 逻辑在移动端对应为 10 字段键，官方以 `ContextUsageAnchorKey` 承载）。
- **未知模型降级**：`contextWindowFallback=128_000`；`maxOutputTokens` 未知时 `outputReserve = quarter`；`isWeakCoordinatorModel` 以 `G < 24_000` 判定；移动端对应 `DEFAULT_CONTEXT_WINDOW_TOKENS=128000`、`DEFAULT_MAX_OUTPUT_TOKENS=16384`（`bunny-context-budget.mjs:12-13`）。

### 4.5 移动端预算与估算（全部数字）

常量（`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs:12-24`）：`DEFAULT_CONTEXT_WINDOW_TOKENS=128000`、`DEFAULT_MAX_OUTPUT_TOKENS=16384`、`OUTPUT_FLOOR_RESERVE_TOKENS=16384`、`MAX_OUTPUT_RESERVE_RATIO=0.5`、`SAFETY_MIN_TOKENS=1024`、`SAFETY_WINDOW_RATIO=0.05`、`TRIGGER_RATIO=0.75`、`RETAINED_TARGET_RATIO=0.6`、`REQUEST_WRAPPER_TOKENS=64`、`MESSAGE_OVERHEAD_TOKENS=4`、`MEDIA_TOKEN_STAND_IN=4800`、`USAGE_ANCHOR_MAX_ENTRIES=256`、`TOOL_OUTPUT_OMIT_MIN_TOKENS=200`。

| 项目 | 源码 | 规则 |
|---|---|---|
| 字符串估算 | `stringTokens`:48-69 | ASCII `ceil(n/3)` + 非 ASCII UTF-8 字节 `ceil(bytes/2)`（代理对按 4 字节，孤立代理按 3 字节）；对 CJK 保守 |
| 消息估算 | `estimateMessageTokens`:87-101 | 每条 +4，再加 `content`、`name`、`toolCallId`、`toolCall` |
| 附件估算 | `estimateAttachmentTokens`:130-142 | 每个身份字段 +1；媒体（image/video/pdf/ref/data）+4800；`text` +32；`localFileId/local` +24 |
| 运行强度 | `EFFORT_RANKS`:33-37、`normalizeEffort`:174-181、`thinkingReserveForRank`:165-172 | rank≤1→0；≤3→1024；4→2048；5→8192；其余 16384（xhigh/max 归入 high 预算）；未知强度按 rank 5 |
| 输出上限 | `resolveOutputLimit`:183-215 | `safety = max(1024, floor(0.05W))`；`cap = max(1, floor(0.5W))`；`outputReserve = min(max(configured, thinkingReserve), cap)`；`maxOutput = min(configured, cap)`；`outputFloor = min(maxOutput, 16384)` |
| 上下文预算 | `computeContextBudget`:217-247 | `fixed = system + tools + attachments + 64`；`capacity = W - outputReserve - safety`；`available = max(0, capacity - fixed)`；`available ≤ 0` 或 `latestUser > available` → 抛 `context_window_too_small`；`trigger = floor(0.75 * available)`；`retained = floor(0.6 * available)` |
| 单请求输出 | `resolveRequestOutputLimit`:249-260 | `remaining = W - estimatedInput - safety`；`< 1` 抛错；`dynamic = min(maxOutput, max(outputFloor, remaining))`；`maxOutput = min(dynamic, floor(remaining))` |
| 摘要预算 | `bunny-context-compaction.mjs:46-55`（`summaryBudgetTokensFor`） | `share = floor(available * 0.12)`；`budget = min(8192, max(512, share))`；再 `min(budget, max(1, floor(available * 0.25)))` 与 `min(budget, maxOutputTokens)` |
| usage 锚点 | `anchorKey`:354、`createUsageAnchorStore`:371、`projectAnchorInputTokens`:433 | 键 = `[sessionId, providerId, modelId, apiFormat, effort, rank, window, maxTokens, systemHash, toolsHash]`；LRU 256；前缀 hash 必须一致才返回锚定输入，否则 `null` |
| 早期大工具输出 | `omitOldestLargeToolOutput`:107-128 | 只替换 `REFETCHABLE_TOOL_NAMES`（28-30：glob/grep/read/list_deliverables/search_files/read_deliverable/list_attachments/read_attachment）中 `≥200` token 的旧结果，写 `{ok:true,omitted:true,…}` 占位；仅改请求视图 |
| 请求字节上限 | `dsh-go/tooling/android-node-probe/bunny-actions.mjs:269, 719, 725-...` | `MODEL_REQUEST_MAX_BYTES = 1024 * 1024`；`requestByteLength` 按 `{providerId, modelId, request}` UTF-8 计；`planRequest` 超限先 `omitOldestLargeToolOutput`（`optionalState` 时不做），否则抛 `request_too_large` / `context_window_too_small` |
| 原生回退 | `dsh-go/runtime/minimax-bot-host/bunny-text-executor.mjs:14, 227-260` | 固定 `FALLBACK_NATIVE_MAX_OUTPUT_TOKENS=4096`、无工具、`trimOldestTurn` 循环到可用预算 |

### 4.6 数值对照表（按源码公式计算，非实测）

参数：configured max output = `16_384`；移动端 effort 未设置（rank 1，thinkingReserve 0）；固定层（system+tools+attachments）取 0 与 20 000 两档。官方列：`E/S/B/G` 见 4.2(a)；`hardLine` 为 `automaticTriggerAt`（无用户设置）；`ckptOut` 为 `checkpointMaxOutputTokens(16384, 16384, W)`；份额按 B 拆分。

| W | 官方 E | 官方 S | 官方 B | 官方 G | 官方 hardLine | 官方 providerInputLimit | 份额（摘要/近轮/旧原话/账本/事项/状态） | 官方 ckptOut（modelMax=16384） |
|---|---|---|---|---|---|---|---|---|
| 1,000,000 | 983,616 | 590,169 | 25,000 | 542,669 | 934,435 | 950,000 | 7,500 / 5,500 / 5,000 / 2,500 / 2,500 / 2,000 | 16,384 |
| 512,000 | 495,616 | 297,369 | 25,000 | 249,869 | 470,835 | 486,400 | 7,500 / 5,500 / 5,000 / 2,500 / 2,500 / 2,000 | 16,384 |
| 128,000 | 111,616 | 66,969 | 13,393 | 31,076 | 106,035 | 109,568 | 4,017 / 2,946 / 2,678 / 1,339 / 1,339 / 1,071 | 16,000 |
| 32,000 | 24,000 | 14,400 | 2,880 | −10,980 | 13,568 | 13,568 | 864 / 633 / 576 / 288 / 288 / 230 | 13,107 |

| W | 移动端 safety | outputReserve | maxOutput | capacity | available（fixed=0） | trigger（fixed=0） | retained（fixed=0） | available（fixed=20,000） | trigger（fixed=20,000） | retained（fixed=20,000） |
|---|---|---|---|---|---|---|---|---|---|---|
| 1,000,000 | 50,000 | 16,384 | 16,384 | 933,616 | 933,552 | 700,164 | 560,131 | 913,552 | 685,164 | 548,131 |
| 512,000 | 25,600 | 16,384 | 16,384 | 470,016 | 469,952 | 352,464 | 281,971 | 449,952 | 337,464 | 269,971 |
| 128,000 | 6,400 | 16,384 | 16,384 | 105,216 | 105,152 | 78,864 | 63,091 | 85,152 | 63,864 | 51,091 |
| 32,000 | 1,600 | 16,000 | 16,000 | 14,400 | 14,336 | 10,752 | 8,601 | 0（抛 `context_window_too_small`） | — | — |

读表要点：

- 同为 128K 窗口，官方 segment 软线 S=66,969、硬线 106,035；移动端在固定层 20,000 时触发线 63,864、保留目标 51,091。两套公式的基准量都不同：官方 S 基于 `E = W − min(maxOut, W/4)`，移动端 trigger 基于 `max(0, W − outputReserve − safety − fixed)` 的 75%，且输出预留可因 thinking 强度上调到 `max(configured, thinkingReserve)`。
- 32K 窗口是硬约束场景：官方 `G = −10,980` 判为弱调度模型但仍有 `hardLine=13,568`；移动端在固定层 20,000 时 `available ≤ 0` 直接抛 `context_window_too_small`，连请求都不会发出（`bunny-text-executor.mjs` 的调用方会走原生回退，需在第四阶段验证）。
- 官方 segment 的 hardLine 与 main 自动触发在相同 W 下数值相同（`resolveSegmentCompactionBudget` 复用 `resolveCompactionTokenBudget` 且不传用户设置）；移动端只有一套触发线（0.75×可用输入）。

### 4.7 本阶段的预算结论（差异编号见 12 号文档）

- 官方：两套预算（主自动触发 + segment 前台预算），触发器/软线/硬线/输入上限分离，segment 使用纯本地估算且忽略 `compactionTriggerAt`，主请求用 usage 锚点校正。
- 移动端：一套 `computeContextBudget`（trigger 0.75 / retained 0.6 / safety 0.05），`planRequest` 会把 usage 锚点纳入估算取 max（`bunny-actions.mjs:725`），并有 1 MiB 请求字节上限与可重取工具输出的省略占位。
- 对应差异：X-G03（预算模型/阈值）、X-G04（token 来源与 usage 锚点）、X-G14（工具输出卸载）。
