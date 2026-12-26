# 12 · Context 差异报告（X01–X08 / X-G01–X-G17）

> 审计基线：官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（main，2026-12-18）；移动端 `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（feat/t-plugins，2026-12-26）。
> 另登记：官方 release v0.8.5（commit UNKNOWN，本阶段不引用）；移动端产品 fork pin `mcode-webui/minimax-code@97818b28`（无 Bunny 代码）；移动端 Preview pin `MiniMax-AI/minimax-code@787f87a`（本阶段 9 处上下文核心文件与 main 逐字节相同，但 **未打包进移动端 bundle且零调用**）；移动端自研宿主 `bf0c346…`。
> 证据等级：全部 `STATIC`（无 EXECUTED；第四阶段将以 T09–T18 补移动端实测，官方仍不可运行）。
> 状态只用：`ALIGNED / PARTIAL / DIFFERENT / MISSING / MOBILE_ADAPTED / UNKNOWN`。**不输出完成百分比。**

## 0. 前置事实与判定口径

1. **移动端实际运行的上下文实现**是自研层：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`bunny-context-compaction.mjs`、`bunny-context-store.mjs`、`bunny-text-executor.mjs`、`bunny-history.mjs` + `dsh-go/tooling/android-node-probe/{bunny-actions.mjs,bunny-preview.mjs,bunny-harness.mjs,bunny-harness-v2.mjs,bunny-chief-policy.mjs}`。官方 `turn-system/compaction/segment/*`、`coordinator-text/segment-compaction.ts`、`segment-context-budget.ts`、`provider-budget.ts`、`checkpoint-protocol.ts`、`prefix-freeze.ts`、`outbound-message-normalizer.ts` 均未出现在 bundle 输入清单（`test-bunny-store.mjs:22-156`）也未在移动端非测试代码中被引用（`rg` 零命中）。
2. 因此“MISSING”指：**官方能力在移动端运行时中不存在或未接线**，不等于移动端产品没有相近能力；相近但有差异的一律取 `DIFFERENT` 或 `PARTIAL`。
3. 所有行号以固定快照核对；官方代码不可执行（无 workspace 依赖与构建产物），官方证据一律 `STATIC`。
4. 阶段 2 遗留的官方 `service/bunny/space-tidy.service.ts`、`conversation-search/media-descriptions.ts`、`conversation-search.service.ts` 本阶段已补读，结论回写到 05/08 号文档的引用处（本文件 X-G08 另列媒体描述）。

---

## X-G01 · 分段压缩后的历史形态（真实替换 vs 摘要注入）

编号：X-G01
模块：Context · 压缩形态
功能名称：压缩后 covered 区间的替换与历史存储
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/segment-rebuild.ts`、`.../segment/coordinator/commit.ts`、`.../segment/coordinator/coordinator.ts`
官方函数：`composeSegmentReplacement`、`buildSegmentPrefix`、`commitReadyAtTurnStart`、`SegmentCompactionCoordinator.beginTurn`
官方代码行号：`segment-rebuild.ts:217`、`segment-rebuild.ts:167-209`、`commit.ts:69-136`、`coordinator.ts:134-171`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`bunny-context-store.mjs`、`bunny-history.mjs`、`bunny-text-executor.mjs`
移动端函数：`buildContextBlock`、`createContextCompactor.prepareTurn`、`createContextStore.commitCompaction`、`createBunnyTextExecutor.run`
移动端代码行号：`bunny-context-compaction.mjs:317-332, 698-760`；`bunny-context-store.mjs:269`；`bunny-history.mjs:139`；`bunny-text-executor.mjs:192`
官方实际行为：压缩产物在下一 Turn 开始（或同步 limit 内）真实替换历史前缀：`[compactionSummary 交接头, ...保留文本]` + covered 之后的原样记录（`composeSegmentReplacement`）；`beginTurn` 先 `commitReadyAtTurnStart`，提交失败保留 pending 下次再试。
移动端实际行为：压缩成功只写 `bunny_context_summaries` + `bunny_context_notes`；每 Turn 用 `splitTurnsBySummary` 按 cutoff 切分，再由 `buildContextBlock` 生成一条 `role:'system'` 的 `<bunny-context-summary>`（带 active notes）拼在未覆盖轮次前（`bunny-history.mjs:139`）；原始消息仓库从不重写，被覆盖轮次仅因 cutoff 不在请求中。
用户可感知影响：短期对话体验相近；但官方交接头是 `compactionSummary` 角色并携带状态/事项/账本/检索/时间线索，移动端只是一条 system 摘要+notes。依赖 compactionSummary 角色的下游（分支、显示、搜索索引）在移动端不可用；旧轮次仍在仓库中，可能被其他读取路径看到。
已有测试：移动端 `bunny-context-compaction.test.mjs`、`bunny-context-concurrency.test.mjs`；官方 `packages/harness/src/compaction/algorithm/compact-context.test.ts`（本环境不可运行）。
新增复现测试：T09（多次压缩后的事实保留）、T13（工具调用与结果跨压缩边界）。
建议修改文件：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`bunny-history.mjs`、`bunny-context-store.mjs`。
建议实现方式：保持自研存储；在 `buildContextBlock` 补齐交接头各节（状态/事项/检索/时间/账本）并按需要把注入角色映射为 `compactionSummary`（若消息仓库支持）；中期评估接入官方 segment coordinator（需补齐缺失 33+ 文件的 bundle 与宿主 ports，见 14 号任务卡）。
依赖模块：消息仓库、上下文存储、压缩器、历史拼接。
验收标准：① 压缩后请求不再包含 covered 轮次原文；② 未覆盖 tail 的 toolCall/toolResult 配对原样保留；③ 交接头含五段 + 账本/状态/事项/检索/时间节；④ T09/T13 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G02 · 交接头结构与保留文本（旧原话、最后回复/预览）

编号：X-G02
模块：Context · 头信息与保留
功能名称：交接头分节渲染、保留份额与最后 Turn 降级
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/handoff-header.ts`、`.../algorithm/retention.ts`、`packages/local-runtime-v2/src/service/coordinator-text/segment-compaction.ts`
官方函数：`renderHandoffHeader`、`buildHeaderMessage`、`handoffHeaderText`、`planRetention`、`reduceLastTurn`、`olderUserItem`、`noteMessage`
官方代码行号：`handoff-header.ts:67, 156, 215, 247, 27, 29`；`segment-compaction.ts:250-300, 221-244`；`retention.ts:71-104, 151-208, 266-322, 346-354`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-history.mjs`
移动端函数：`buildContextBlock`、`planSegmentCompaction`、`summaryModelBudget`
移动端代码行号：`bunny-context-compaction.mjs:317-332, 397-510, 381-395`；`bunny-history.mjs:139`
官方实际行为：交接头含前言行、`## 交接摘要`（五段以 `###` 小标题）、`## 账本现行条目`、`## 任务状态快照（截至 …）`、`## 事项要点`（最多 4 个 space，带 goal/revision/excerpt）、`## 检索提示`（引导 `conversation_search`/`conversation_read`）、`## 时间线索`；各节按份额裁剪（摘要末段保留最多 25%）；保留阶段按 `recentTurns` 保留最近完整 Turn（工具对不拆），至少保留最后一个 Turn，放不下则降为“最后回复”或首尾预览（600/24 字符）；旧用户原话按 `userWords` 份额由新到旧保留，含媒体/前导文本时改写为带 assetId+描述的隐藏消息。
移动端实际行为：注入内容只有 `summaryText`（五段）+ active notes（`- [kind] text`）；无状态快照、无事事项/space 高亮、无检索提示、无时间线索、无旧用户原话保留、无最后 Turn 降级预览；`planSegmentCompaction` 只用 `retainedTarget - contextBlock` 选一条 cutoff（`keepFrom`），上下文内保留的最近轮次是原始轮次（不降级、不抽取原话）。
用户可感知影响：长对话后官方能保留“用户早先说过的话”与可检索线索，并让模型看到任务/事项/当前时间；移动端容易丢失早期用户原话与跨段任务线索，模型更可能重复询问或遗漏事项。
已有测试：移动端 `bunny-context-compaction.test.mjs`；无对应官方结构测试可在本环境运行。
新增复现测试：T09（多次压缩后的事实保留）、T18（子任务与主聊天上下文隔离）。
建议修改文件：`bunny-context-compaction.mjs`、`bunny-history.mjs`、`bunny-briefs.mjs`（事项要点来源）。
建议实现方式：在自研摘要注入结构中增加“状态快照/事项要点/检索提示/时间线索”节；用 `retainedTargetTokens` 之外独立的小份额（建议 20%）保留旧用户原话与最后回复预览；保留项引用原始 messageId 以不破坏去重。
依赖模块：任务状态快照、space briefs、摘要存储、轮次切分。
验收标准：① 摘要块含 5 个附加节；② 压缩后仍保留最近完整 Turn 且工具对完整；③ 至少 1 条旧用户原话或最后回复预览能出现在请求中；④ T09 通过。
状态：MISSING
证据等级：STATIC

---

## X-G03 · Token 预算模型与阈值（触发/保留/份额）

编号：X-G03
模块：Context · 预算
功能名称：两套官方预算（主自动触发 + segment 前台预算）vs 单一移动端预算
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/shared/src/segment-context-budget.ts`、`packages/agent-modules/context-manager/src/provider-budget.ts`、`settings.ts`、`packages/harness/src/compaction/execution/checkpoint-prompt.ts`
官方函数：`resolveSegmentContextBudget`、`resolveSegmentCompactionBudget`、`resolveCompactionTokenBudget`、`computeCompactionTriggerAt`、`resolveDynamicMaxTokens`、`checkpointMaxOutputTokens`
官方代码行号：`segment-context-budget.ts:7-15, 28-63`；`provider-budget.ts:3-65, 97-104, 136-161`；`settings.ts:3-37`；`checkpoint-prompt.ts:66-74`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`bunny-context-compaction.mjs`
移动端函数：`resolveOutputLimit`、`computeContextBudget`、`resolveRequestOutputLimit`、`summaryBudgetTokensFor`
移动端代码行号：`bunny-context-budget.mjs:12-24, 183-215, 217-247, 249-260`；`bunny-context-compaction.mjs:26-37, 46-55`
官方实际行为：见 09 号文档 4.2/4.6：`E=W−min(maxOut,W/4)`；`S=0.6E`；`B=min(0.2S,25k)`；`G=S−20k−2.5k−B`；份额 30/22/20/10/10/8；`hardLine=automaticTriggerAt`（`min(providerInputLimit, floor((W−min(configured,W/4))×0.95))` 再 min 用户设置）；segment 不读用户 `compactionTriggerAt`；checkpoint 输出 `min(max(floor(reserve×0.8), floor(W/8)), modelMax)`。128K 示例：S=66,969、hardLine=106,035。32K：G=−10,980（弱调度模型）。
移动端实际行为：只有一套：`safety=max(1024,0.05W)`、`cap=0.5W`、`outputReserve=min(max(configured,thinkingReserve),cap)`、`maxOutput=min(configured,cap)`；`available=max(0, W−outputReserve−safety−fixed)`；`trigger=0.75×available`、`retained=0.6×available`；摘要预算 `min(8192,max(512,floor(0.12×available)))` 且 ≤25% available 与 maxOutput；`available ≤ 0` 抛 `context_window_too_small`。128K（fixed=20,000）：trigger=63,864、retained=51,091。
用户可感知影响：同样的历史长度下两端触发/保留时机不同；32K 等小窗口下移动端会因固定层超限直接失败（回退原始轮次），官方则给出弱调度警告且仍有分层阈值。移动端没有“硬线照发+后台重建”的层次，只有 trigger/available 两档。
已有测试：移动端 `bunny-context-budget.test.mjs`（17 个）、`tooling/android-node-probe/test-bunny-model-budget.mjs`。
新增复现测试：T12（上下文预算不足）、T16（工具目录变化后的预算重算）。
建议修改文件：`bunny-context-budget.mjs`、`bunny-context-compaction.mjs`、`bunny-actions.mjs`（planRequest）。
建议实现方式：保留现有函数命名，新增“硬线/输入上限”两档并采用官方公式（或可配置的 profile 层）；在 `computeContextBudget` 返回 `hardLineTokens`/`providerInputLimitTokens` 并保留旧字段兼容现有测试；摘要份额向官方 B 的 30% 靠拢需先确定 B 定义。
依赖模块：模型窗口/输出上限来源、上下文预算、planRequest。
验收标准：① 给定 W=128000、maxOut=16384 时新公式输出与 09 号文档 4.6 表一致；② 32K 窗口不再直接抛错而是给出弱调度结果；③ 现有 `bunny-context-budget.test.mjs` 全绿或经明确迁移更新；④ T12/T16 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G04 · Token 估算与 usage 锚点（含官方 segment 不用锚点的设计）

编号：X-G04
模块：Context · 估算
功能名称：Token 估算方法与 API usage 校正来源
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/agent-modules/context-manager/src/token-estimator.ts`、`visual-token-pricing.ts`、`replay-token-counting.ts`、`count-tokens-body.ts`、`packages/harness/src/compaction/execution/usage-anchor.ts`、`local-context-footprint.ts`
官方函数：`BpeTokenEstimator`、`estimateContextTokens`、`createLocalContextFootprintMeasurer`、`ContextUsageAnchorStore.record/resolve`、`countProjectedReplayMessages`、`countMessagesWithVisualPricing`
官方代码行号：`token-estimator.ts:91-106, 279-302, 516-523`；`visual-token-pricing.ts:41-88, 118-241`；`usage-anchor.ts:5, 59, 68-165, 346`；`local-context-footprint.ts:36, 65`；`replay-token-counting.ts:15, 29`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`
移动端函数：`stringTokens`、`estimateTokens`、`estimateMessageTokens`、`estimateAttachmentTokens`、`createUsageAnchorStore`、`anchorKey`、`projectAnchorInputTokens`、`planRequest`
移动端代码行号：`bunny-context-budget.mjs:48-69, 71-101, 130-142, 354, 371, 433`；`bunny-actions.mjs:725`
官方实际行为：默认 `BpeTokenEstimator` 用 `gpt-tokenizer` 的 `o200k_base` 精确估算（≤4096 字符且符号段 ≤256），超界回退 UTF-8 字节上界；结构开销 4/条、视觉占位 4800；图片按真实尺寸定价（MiniMax M 系列 / 通用 28×28 patch，上限 4784）；API usage 以“最后一条带 usage 的 assistant”为实测前缀，只估尾部；usage 锚点按会话 LRU 512，`COMPARABLE_USAGE_KEYS` 限定可比较字段。**segment 前台足迹故意不传 usageAnchor**（`core.ts:269-296`），只用本地估算；主自动压缩才用 usage 锚点校正。
移动端实际行为：无 BPE，只用 UTF-8 字节上界（ASCII/3 + 非 ASCII 字节/2）；消息每条 +4；附件媒体固定 +4800（不按尺寸计价）；usage 锚点按 10 字段键（含 sessionId、providerId、modelId、apiFormat、effort、rank、window、maxTokens、systemHash、toolsHash）LRU 256；`planRequest` 把本地估算与可用锚点取 max；`projectAnchorInputTokens` 要求前缀 hash 一致。
用户可感知影响：移动端估算偏保守，CJK/代码场景可能提前触发压缩；图片一律按 4800 计价可能与真实价格偏差；模型/强度/系统提示变化即使锚点失效（更保守但更频繁重算）。官方 segment 不读锚点导致触发行为更稳定但可能与 provider 实际计数有偏差（官方有意）。
已有测试：移动端 `bunny-context-budget.test.mjs`、`tooling/android-node-probe/test-bunny-context-usage.mjs`。
新增复现测试：T12（预算不足）、T16（工具目录变化后锚点/预算重算）。
建议修改文件：`bunny-context-budget.mjs`；如需 BPE，新增依赖引入模块（评估详见 14 号任务卡）。
建议实现方式：保留字节估算作降级，新增可选 BPE 估算器（若引入 `gpt-tokenizer` 需评估 Android 包体/许可/运行时）；图片计价按官方 `visual-token-pricing.ts` 参数简化实现；锚点保持现有键，但增加 `providerInputLimit` 与 `hardLine` 对照。
依赖模块：模型注册表（窗口/输出）、估算器、usage 解析（`extractUsage`）。
验收标准：① 同输入下估算值与官方公式一致（测试向量）；② 锚点命中条件与现有测试兼容；③ 图片/附件估算不再固定 4800 或可按配置切换；④ T12/T16 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G05 · 压缩协议文本、输出块与严格解析

编号：X-G05
模块：Context · 压缩协议
功能名称：五段摘要 + `<ledger_delta>` + `<media_descriptions>` 的协议与解析器
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/coordinator-text/segment-compaction.ts`、`.../segment/algorithm/output-parser.ts`、`.../segment/algorithm/contracts.ts`
官方函数：`SEGMENT_PROTOCOL`、`buildSegmentControlText`、`parseSegmentCheckpoint`、`parseSections`、`parseBlocks`、`parseLedgerAdd`、`parseMediaLine`
官方代码行号：`segment-compaction.ts:19-32, 134-183`；`output-parser.ts:21-45, 54-120, 127-245`；`contracts.ts:46-96`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`bunny-context-store.mjs`
移动端函数：`buildSegmentProtocol`、`buildSegmentControlText`、`parseCompactionOutput`、`parseSections`、`parseLedgerBlock`
移动端代码行号：`bunny-context-compaction.mjs:12-37, 57-160, 162-276`；`bunny-context-store.mjs:7-13`
官方实际行为：协议含 11 条规则（见 10 号文档 2.2），输出必须为五段逐字标题 + `<ledger_delta>` 块 + `<media_descriptions>` 块（两块都必须存在，空块合法）；解析器极严：段数/标题/非空/首段前无杂文、块正则、每行 JSON 对象、允许键白名单、`kind ∈ {correction,constraint,open_question,context_gap}`、`scope` 默认 global 且 context_gap 必须 `space:\S+`、`replaces` 仅 correction、`update/close` 必须引现存条目（解析层只要求 id 非空，语义层另查）、`close.reason` 必填、文本 ≤4000、media 行 `seen=false` 必须以“没有看过内容”开头。唯一宽容：输出恰停在 `<media_descriptions>` 开标签时视为空块。
移动端实际行为：协议仅五段（task 时八段）+ `<ledger_delta>` 块，无 `<media_descriptions>` 块；账本 kind 为 `constraint/correction/open_question/decision/artifact_ref`（无 context_gap/scope/replaces）；add 仅允许 `op,kind,text,source`；update/close 必须指向 activeNotes；`close.reason` 可省、`note` ≤1000；文本 ≤1000、摘要 ≤16000；额外禁止 `FORBIDDEN_SUMMARY_MARKERS`（工具标签、角色行、ledger/media 标签）并限制总输出长度；不检查 media 描述，无 unseen 前缀规则。
用户可感知影响：官方可把“纠正/约束/未决问题”以带 scope 的账本条目结构化保存并记录媒体是否看过；移动端能保存基础账本，但无 context_gap 绑定到 space、无 media 描述入库，且对摘要的禁令更多（可能拒绝本可接受的输出）；注：`decision`/`artifact_ref` 是移动端自有 kind，官方账本无这两类（官方把决定/文件线索放摘要各节）。
已有测试：移动端 `bunny-context-compaction.test.mjs`；官方解析器测试在官方仓库（不可运行）。
新增复现测试：T09（多次压缩事实保留）、T13（工具调用与结果跨压缩边界）。
建议修改文件：`bunny-context-compaction.mjs`、`bunny-context-store.mjs`。
建议实现方式：若保留自研路径：在协议中补 `<media_descriptions>` 块与 unseen 规则、给 `context_gap` 加 scope、`replaces` 仅 correction；修正移动端自造 kind 的归类（decision/artifact_ref 映射到官方五段或账本已有 kind），或明确保留为移动端扩展并在文档标记。
依赖模块：账本存储、媒体表（需新建）、输出解析器。
验收标准：① 缺 `<media_descriptions>` 或块后有多余文字时解析失败；② `context_gap` 非 `space:` 作用域被拒；③ 现有 `bunny-context-compaction.test.mjs` 通过或有明确迁移；④ T09/T13 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G06 · 八段 TASK 协议与默认阶梯 checkpoint 能力

编号：X-G06
模块：Context · 协议（八段）
功能名称：八段 checkpoint（Goal…Critical Context）的校验、补充字段与修复
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/harness/src/compaction/algorithm/checkpoint-protocol.ts`、`checkpoint-format.ts`、`packages/local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts`、`compaction-context-usage.ts`
官方函数：`CHECKPOINT_SYSTEM_PROMPT`、`parseCheckpointHeadings`、`validateCheckpointGeneration`、`buildCheckpointMessage`、`StaleCompactionMessageRepair`、`readPostCompactionContextUsage`
官方代码行号：`checkpoint-protocol.ts:6-26,33-48`；`checkpoint-format.ts:28-187`；`stale-compaction-repair.ts:25`；`compaction-context-usage.ts:18`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`
移动端函数：`TASK_HEADINGS`、`buildSegmentProtocol`（`task=true`）、`parseSections`（`task` 分支）
移动端代码行号：`bunny-context-compaction.mjs:20-23, 57-113, 162-200`
官方实际行为：默认阶梯 checkpoint 使用固定的八段标题（Goal / Constraints & Preferences / Completed Work / Current State / Blockers / Key Decisions / Pending User Asks / Critical Context & Relevant Files），空段写 `(none)`；`validateCheckpointGeneration` 校验 stopReason、内容类型、输出 token 数、文本非空，`hasExactCheckpointSections` 判定 `exact` 或 `soft_fallback`；`buildCheckpointMessage` 追加 `earlierFilesText`（压缩前快照/工具输出文件）与最近 2 条用户真实输入（排除 `/compact`）及优先级说明；`appendCompactionState` 携带 todo/后台/子代理状态；过时 compaction_start 消息改写为 compaction_failed；压缩后用量标记 `LOCAL_ESTIMATE`。
移动端实际行为：定义了同名 `TASK_HEADINGS` 与 task 模式（八段 + 同一账本块，但协议文本为移动端自写英文规则），`parseSections` 要求 8 段逐字标题、非空、禁 marker、总长 ≤maxChars；没有 `schemaStatus` 软回退（必须严格匹配）、没有最近用户输入附录、没有快照文件提示、没有 todo/后台/子代理状态、没有 stale repair、没有压缩后用量估算字段。
用户可感知影响：移动端 task 模式更严格（输出不严格即 fail，没有 soft_fallback）；缺少最近用户输入保护时，压缩后可能丢失用户最新的明确请求；缺少快照文件提示时，模型无法回查被压掉的细节。
已有测试：移动端 `bunny-context-compaction.test.mjs`（可能覆盖 task 分支，未列具体用例名）。
新增复现测试：T09、T12、T15。
建议修改文件：`bunny-context-compaction.mjs`、`bunny-context-store.mjs`。
建议实现方式：为 task 模式补最近 2 条用户真实输入附录与优先级说明；不要求软回退也可，但要保证格式错误时可重试而非直接失败；在摘要消息中保留 kept 计数/timestamp 供裁剪边界判定。
依赖模块：消息仓库（真实用户输入判定）、快照/文件存储、状态存储。
验收标准：① task 模式输出含八段且缺一段时明确报错并可重试；② 摘要消息携带最近用户输入附录；③ 过时压缩标记可被修复（若消息仓库支持）；④ T09/T12/T15 通过。
状态：PARTIAL
证据等级：STATIC
---

## X-G07 · 工作账本条目模型（scope、关闭期、复核、更新语义）

编号：X-G07
模块：Context · 账本
功能名称：压缩账本条目的种类/作用域/关闭后注入/复核拒绝/幂等写入
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/ports.ts`、`.../algorithm/contracts.ts`、`.../algorithm/output-parser.ts`、`.../coordinator/commit.ts`、`packages/local-runtime-v2/src/application/session/bunny-compaction-features.ts`
官方函数：`SegmentLedgerKind`、`SegmentLedgerEntryView`、`isValidScope`、`workingStateLedger`、`applyLedgerDelta`、`toWorkingStateOperation`、`startSegment`
官方代码行号：`contracts.ts:46-47, 100-109`；`output-parser.ts:215-218`；`ports.ts:24, 69`；`bunny-compaction-features.ts:182, 205, 225, 256`；`commit.ts:327`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs`、`bunny-context-compaction.mjs`
移动端函数：`NOTE_KINDS`、`NOTE_CLOSE_REASONS`、`createContextStore.commitCompaction`、`listNotes`、`parseLedgerBlock`
移动端代码行号：`bunny-context-store.mjs:7-13, 73-85, 250, 269-360`；`bunny-context-compaction.mjs:202-252`
官方实际行为：账本条目 `kind ∈ {correction, constraint, open_question, context_gap}`；`scope` 默认 `global`，`context_gap` 必须 `space:<id>`；条目有 `status ∈ {active, superseded, done}` 与 `closedAtMs`，离开 active 后仍向交接头注入 7 天；update 实际转换成 add + `supersedes` 并保留 kind/scope/replaces/expiresAtMs；账本 delta 写入前经内容审查，拒绝返回 `LEDGER_REVIEW_REFUSED='content-review'`；`startSegment` 调 `markInHeader(entryIds,{clearWithdrawn:isMainConversation})`；账本写入为单事务且 `operationId = compactionId:n` 幂等（`rebuild-pipeline.ts:392`）。
移动端实际行为：`NOTE_KINDS = ['constraint','correction','open_question','decision','artifact_ref']`（无 context_gap；多 decision/artifact_ref）；无 `scope` 列；`status` 只有 active/closed 语义（关闭后 `listNotes` 不注入，`buildContextBlock` 行 319 只取 `status==='active'`）；无 7 天关闭期；无内容审查拒绝；`commitCompaction` 为 CAS（expectedVersion + expectedCutoffMsgId，`bunny-context-store.mjs:269`），在 `resetLedger` 时把旧 active 以 `withdrawn` 关掉（reason `checkpoint source no longer present`），无 `supersedes`/expiresAtMs 字段。
用户可感知影响：官方能在压缩后保留“刚关闭但有上下文意义的条目”7 天并拒绝不合规内容；移动端关闭即不再注入，模型可能遗忘近期已关闭的约束/决定；无 scope 意味着无法按 space 维护 context_gap。
已有测试：移动端 `bunny-context-compaction.test.mjs`；官方无对应可运行测试。
新增复现测试：T08（工作账本增量更新）、T09（多次压缩事实保留）。
建议修改文件：`bunny-context-store.mjs`（表结构变更需迁移）、`bunny-context-compaction.mjs`、`bunny-preview.mjs`（ledger 视图传入）。
建议实现方式：若保留自研路径，至少补 `scope` 列、7 天关闭期注入、`supersedes` 语义与可选的审查拒绝钩子；将 mobile 自有 kind 映射到官方四类或注明扩展；表迁移放入新建迁移路径（不改官方迁移）。
依赖模块：上下文存储、交接头渲染、内容审查（若实现）。
验收标准：① 关闭条目 7 天内仍出现在交接/摘要块；② context_gap 仅接受 space 作用域；③ update 保留旧条目并以 supersedes 关联；④ T08/T09 通过。
状态：PARTIAL
证据等级：STATIC

---

## X-G08 · 媒体描述表（bunnyMediaDescriptions）与复用

编号：X-G08
模块：Context · 媒体
功能名称：压缩输出中的媒体描述入库、搜索索引行与紧急重建复用
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/bunny/conversation-search/media-descriptions.ts`、`.../segment/algorithm/output-parser.ts`、`.../segment/coordinator/commit.ts`、`.../segment/algorithm/retention.ts`
官方函数：`createBunnyMediaDescriptionRepository`（upsert/list/describedAssets）、`storedMediaDescriptions`、`createMediaDescriptionReset`、`parseMediaLine`、`storeMedia`、`olderUserItem`
官方代码行号：`media-descriptions.ts:30, 40, 55, 92, 101, 134, 151`；`output-parser.ts:196-213`；`commit.ts:364`；`retention.ts:302-308`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：无对应实现。证据：全仓非文档 `rg "bunny_media_descriptions|bunnyMediaDescriptions|media-descriptions"` 零命中（阶段 2 M07 已记录）；移动端压缩协议与表（`bunny-context-compaction.mjs:12-37`、`bunny-context-store.mjs:60-95`）无媒体描述块/表。
移动端函数：无
移动端代码行号：无
官方实际行为：压缩协议含 `<media_descriptions>` 块（每行 `{asset, source, description, seen}`）；解析后 `storeMedia` 写入 `bunnyMediaDescriptions`（键 session_id/message_id/asset_id，upsert）并写入搜索索引（`storedMediaDescriptions` 把描述拼到附件文件名行）；保留旧用户话时媒体换成 assetId+描述（`olderUserItem`）；紧急重建经 `describedAssets` 复用已有描述；重置/紧急路径可 snapshot/clear/restore（分块 100）。
移动端实际行为：无媒体描述表；压缩输出不包含媒体描述；上下文压缩保留/注入中没有“资产 ID + 描述”的替代表达；媒体是否看过也无记录。阶段 2 记录的移动端“媒体只认可见收据”是另一套机制（附件收据），不服务压缩。
用户可感知影响：压缩后模型忘掉历史图片/附件内容，可能要求用户重传；搜索找不到图片内容；重复发图时无描述可复用。
已有测试：无。
新增复现测试：T09（压缩后事实保留，可含附件描述用例）、T13（工具结果/媒体跨压缩边界）。
建议修改文件：`bunny-context-compaction.mjs`、`bunny-context-store.mjs`，新增媒体描述存储模块。
建议实现方式：在 `runtime-state.sqlite` 新建同类表（session_id, message_id, asset_id, description, seen, compaction_id, timestamps）；协议增 `<media_descriptions>` 块与 unseen 规则；保留/摘要/搜索引用该表。需先确认移动端附件资产 ID 与消息 ID 的对应关系。
依赖模块：附件资产表、摘要存储、历史检索。
验收标准：① 压缩输出含媒体描述时入库；② `seen=false` 描述必须以“没有看过内容”开头；③ 旧用户消息含附件时保留文本为 assetId+描述；④ T09/T13 通过。
状态：MISSING
证据等级：STATIC

---

## X-G09 · 压缩触发与调度（软线/硬线/水印/模型切换、Turn 开始提交、前台等待）

编号：X-G09
模块：Context · 触发
功能名称：后台触发条件、提交点、前台等待与退避去重
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/{coordinator,background,request-decision,commit,manual}.ts`、`.../segment/trace.ts`、`.../segment/segment-checks.ts`
官方函数：`afterTurn`、`backgroundTrigger`、`startBackground`、`discardPending`、`beforeLlm`、`overHardLine`、`overInputLimit`、`commitReadyAtTurnStart`、`compactManual`
官方代码行号：`coordinator.ts:134-171, 211-248`；`background.ts:23, 64-138, 218-224`；`request-decision.ts:33-36, 73-247`；`commit.ts:69-136`；`trace.ts:15, 29`；`segment-checks.ts:9-22`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`bunny-text-executor.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`bunny-harness.mjs`
移动端函数：`createContextCompactor`（serialize/prepareTurn）、`createBunnyTextExecutor.run`、`planRequest`、`compactSteps`
移动端代码行号：`bunny-context-compaction.mjs:530-697, 698-760, 803-810`；`bunny-text-executor.mjs:139-178, 192`；`bunny-actions.mjs:725, 1136, 1151, 1439-1445`；`bunny-harness.mjs:276`
官方实际行为：触发包括 afterTurn 的 `soft_line`/`model_switch`/`tool_result_watermark`（单工具结果 text 字节 > 256 KiB），beforeLlm 的 `hard_line`/`mid_turn_hard_line`，超 `providerInputLimit` 的 `overInputLimit`（120s/180s），`manual`，`provider_recovery`，以及 emergency/reset；后台单会话单飞（inFlight/ready/replacePending）；失败退避 60/300/900s；下一个 Turn 开始为提交点；Turn 结束量测超软线即使没超硬线也会压；`turn_start_replaced` 防重复。
移动端实际行为：只有 `prepareTurn` 里的触发：`estimatedTokens ≤ triggerTokens` → not_needed；`≤ availableInputTokens` → 后台 `startCompaction` 并返回 scheduled；超过 availableInputTokens → 硬顶循环（即使压缩状态不确定，最多 8 次）等待本会话唯一写入者；每会话 FIFO `serialize`；请求超时 120s；无 Turn 结束水印/软线触发，无 model_switch，无 Turn 开始提交点（后台完成只能等下次 prepareTurn 才被重新读），无失败退避（失败即返回/下次再试），无 `provider_recovery`/`pending` 作废语义；`bunny-actions` 失败分支先清 notices/snapshot 重试，再 `compactTurn` 删旧工具对（保留最近 4 对、每次最多 8 对）重试。
用户可感知影响：官方在长聊天中会在 Turn 结束就预压，下一轮几乎无感；移动端要等到下次 prepareTurn 才发现超线，且没有“超硬线照发+后台重建”的中转层，可能直接进入硬顶等待或回退原始历史；也没有 256 KiB 大水印工具结果的提前处理。
已有测试：移动端 `bunny-context-concurrency.test.mjs`（12 个）、`bunny-context-compaction.test.mjs`（13 个）。
新增复现测试：T12（预算不足/硬顶）、T14（压缩期间取消）、T15（压缩期间进程终止）、T17（大型工具结果卸载）。
建议修改文件：`bunny-context-compaction.mjs`、`bunny-text-executor.mjs`、`bunny-actions.mjs`。
建议实现方式：在 `bunny-text-executor.run` 结束处增加本地量测与后台触发（软线/水印/模型变化）；增加 `hardLine` 档使超硬线但可发时照发并后台压；为后台任务加失败退避与作废 generation；提交点前置到下一 Turn 开始（`prepareTurn` 开头先尝试应用已提交检查点）。
依赖模块：上下文预算、压缩器、存储、任务执行器。
验收标准：① 超软线但未超 available 时后台开始压；② 单工具结果超 256 KiB 触发水印压缩；③ 失败后 60s/300s/900s 退避且不推进 generation；④ 切换模型/重置时在飞任务作废；⑤ T12/T14/T15/T17 通过。
状态：PARTIAL
证据等级：STATIC

---

## X-G10 · 手动压缩与上下文重置

编号：X-G10
模块：Context · 重置
功能名称：手动压缩入口与“新对话”上下文重置
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/manual.ts`、`reset.ts`、`runtime/emergency/context-reset.ts`、`coordinator-text/segment-compaction.ts`
官方函数：`compactManual`、`SegmentContextReset.reset`、`composeHeader`、`contextResetSessions`、`productionContextResetPort`
官方代码行号：`manual.ts:21`；`coordinator.ts:244`；`reset.ts:32, 37, 53, 78, 89-176, 178`；`context-reset.ts:20, 24, 34, 49, 119`；`segment-compaction.ts:319-339`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs`
移动端函数：`createContextStore.invalidateHistory`、`'fresh'` 操作、`board.invalidate`
移动端代码行号：`bunny-context-store.mjs:108`；`bunny-preview.mjs:779, 1745-1758`
官方实际行为：`compactManual` 提供手动压缩（trigger manual，覆盖全段，`limit: Number.MAX_SAFE_INTEGER` 只要求不增长）。上下文重置不调模型：`composeHeader`（`noteUnreadable:true` + `HANDOFF_RESET_UNREAD` + `handoffResetNote({resetAt, unreplied})`，未回复用户消息预览 60 字符）→ `resetCommitting` → `port.resetHistory(header)`（返回 backupFile）→ `writeSeparator('新对话')`（失败则 `restoreHistory(backupFile)`）→ `afterReset`（discardPending/emergency resetCommitted/segmentReset）→ `startSegment(prefixLength:1, user_reset)`；`resetId = reset-${turnId}`；记录写 `bunny-context-reset.jsonl`；无 lastRoute 时用 `REFERENCE_ROUTE`（200K/32K）渲染。
移动端实际行为：无手动压缩 API；`'fresh'` 操作在 `SAVEPOINT fresh_segment` 内 `invalidateHistory(mainSessionId, …, true)`（generation+1、清 summaries/notes/checkpoints 与 child 表）、`chiefControl.focus(null)`、`briefs.reset`、`releaseBrowser`、清 ptcCache/plugins/anchors；不写交接头、不记录重置历史、无备份/回滚（依赖 SQLite savepoint），无未回复消息预览。
用户可感知影响：官方重置后新一段对话仍能读到“重置说明（含未回复用户消息）”，不会丢用户刚问的问题；移动端重置后摘要与账本全清，模型可能重复询问用户刚说的话；移动端用户没有手动瘦身入口。
已有测试：移动端无对应重置测试（本审计未发现）；`bunny-context-store.mjs` 的 invalidate 行为被并发/预算测试间接触及（未验证）。
新增复现测试：T12（预算不足时用户重置/清理路径）、T15（进程终止与恢复）。
建议修改文件：`bunny-context-store.mjs`、`bunny-preview.mjs`、新增重置记录模块。
建议实现方式：新增 `resetContext` 端口：合成含未回复预览的交接头摘要（或至少保留最近未回复用户消息）→ 清 generation → 写重置记录 → 回滚保护；新增手动压缩入口调用现有 `prepareTurn` 同步执行路径（`limit` 型）。
依赖模块：上下文存储、消息仓库、briefs。
验收标准：① 手动压缩后历史估算下降且不增长；② 重置后首轮请求包含“重置说明 + 未回复用户消息预览”；③ 写重置记录且失败可回滚；④ T12/T15 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G11 · 上下文恢复与持久化差异

编号：X-G11
模块：Context · 恢复
功能名称：进程重启后的待处理结果、历史一致性校验、快照与修复
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`.../segment/coordinator/coordinator.ts`、`core.ts`、`commit.ts`、`segment-checks.ts`、`algorithm/segment-rebuild.ts`、`runtime/emergency/emergency-state.repository.ts`、`service/session-system/messages/stale-compaction-repair.ts`、`packages/harness/src/compaction/execution/usage-anchor.ts`
官方函数：`SegmentCompactionCoordinator.forgetMainRequest`、`refreshSegment`、`segmentPrefixDigestOf`、`prefixConflict`、`createEmergencyFileStore`、`StaleCompactionMessageRepair`、`UsageAnchorStore.hydratePersistedMessage`
官方代码行号：`coordinator.ts:33-38, 108-111`；`core.ts:171-181, 307-315`；`segment-rebuild.ts:251`；`segment-checks.ts:92-102`；`emergency-state.repository.ts:12-24, 93, 103`；`stale-compaction-repair.ts:25`；`usage-anchor.ts:87, 117`；`checkpoint-format.ts:156-165`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs`、`bunny-context-compaction.mjs`、`bunny-text-executor.mjs`、`bunny-history.mjs`
移动端函数：`createContextStore.recover`、`getSummary`、`invalidateHistory`、`commitCompaction`、`createContextCompactor.prepareTurn`
移动端代码行号：`bunny-context-store.mjs:108, 208, 240, 269`；`bunny-context-compaction.mjs:530-697, 698-760`；`bunny-text-executor.mjs:192`；`bunny-history.mjs:139`
官方实际行为：pending 结果只在内存，重启丢弃；主请求快照/指纹丢，重开后首个请求重新捕获；已提交交接头在消息仓库中作为 `compactionSummary` 持久存在；前缀长度在“非本进程提交的段”置 unknown，`segmentGrowth` 返回 undefined；提交前用 `segmentPrefixDigestOf` 与 `segmentId` 双重校验，历史被改则 `prefix_changed`/`segment_changed` 拒绝；过时 `compaction_start` 改写为 `compaction_failed`；紧急/重置各有 JSON/JSONL 状态文件与快照目录（原子写 0600）；压缩前历史有逐次 JSONL 快照（`g<generation>`）与工具输出文件提示。
移动端实际行为：摘要/账本持久在 `runtime-state.sqlite`；`bunny_context_checkpoints` 存同代冗余副本与 digest；`getSummary` 发现 digest 不匹配调 `recover`；`commitCompaction` 用 CAS（expectedVersion+expectedCutoffMsgId），冲突返回 conflict；`invalidateHistory` 递增 generation 并清派生表；无 pending 持久化（重启丢在飞摘要）、无历史消息快照文件、无 stale compaction 消息修复、无重置记录文件；`prepareTurn` 每次从原始轮次重建并捕获异常回退原始轮历史。
用户可感知影响：官方重启后依赖“消息仓库里的交接头”继续；移动端重启后依赖“已提交的摘要行”，在飞压缩丢失需重试（可能重复一次模型调用）；移动端多一层 digest 自恢复（是增强，见附表 A）。两者均能避免半提交状态污染。
已有测试：移动端 `bunny-context-concurrency.test.mjs`、`bunny-context-compaction.test.mjs`；未发现覆盖“提交后重启/中断”的测试。
新增复现测试：T15（压缩期间进程终止）、T14（压缩期间取消）。
建议修改文件：`bunny-context-store.mjs`、`bunny-context-compaction.mjs`。
建议实现方式：保持现有 checkpoint 自恢复；补“提交前对当前原始轮次做 digest 校验”（若已有 expectedCutoffMsgId 可扩展）；在 `prepareTurn` 里检测 desync 并以 digest 复校；如需对齐官方快照，可另建快照目录（不在本审计范围内部署）。
依赖模块：SQLite 存储、压缩器、历史读取。
验收标准：① 进程在压缩请求返回前被终止，重启后不出现半摘要；② 人工修改原始轮次后 digest/CAS 拒绝提交；③ 重置/恢复不丢已提交摘要；④ T14/T15 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G12 · 压缩模型选择与成本控制

编号：X-G12
模块：Context · 成本
功能名称：专用压缩模型、缓存过期策略、shared_prefix/shared 缓存复用与 effort 降低
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/config/src/compaction-config.ts`、`packages/config/src/config.ts`、`packages/harness/src/agent-host/compaction/model/compaction-model-selection.ts`、`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/compaction-model/*`、`.../segment/checkpoint-request.ts`、`.../rebuild-pipeline.ts`、`.../background.ts`
官方函数：`CompactionConfig`、`selectCompactionModel`、`createCompactionModelSource`、`compactionStreamFn`、`checkpointSharedPrefixEnabled`、`requestSegmentCheckpoint`、`lowerEffort`、`lowCacheDifference`
官方代码行号：`compaction-config.ts:7-42`；`config.ts:1880, 2256`；`compaction-model-selection.ts:64-136`；`compaction-model-source.ts:30, 108`；`compaction-model-transport.ts:18`；`host-compaction-model-wiring.ts:38`；`checkpoint-request.ts:37, 100-152, 248-266`；`rebuild-pipeline.ts:466`；`background.ts:23`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-preview.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-policy.mjs`
移动端函数：`requestSummary`、`createContextCompactor`、`summaryBudgetTokensFor`、`bunny_compaction_counts`
移动端代码行号：`bunny-preview.mjs:470-517`；`bunny-context-compaction.mjs:26-37, 46-55, 602-695`；`bunny-chief-policy.mjs:28, 53`
官方实际行为：压缩模型可配置 `mode ∈ {off, cache_expired, always}`、专用模型、`requestShape ∈ {shared_prefix, isolated}`、`defaultCacheTtlSeconds=3600`；`cache_expired` 只在请求已隔离或缓存已冷（>TTL）时才用专用模型，热缓存沿用 Turn 模型以命中共享前缀；`always` 但专用模型不可用时退回 Turn 模型（`no_model`/`same_model`）；压缩请求默认 shared_prefix（除非本地 requestShape==='isolated' 或当前 effort 已在 none/minimal/low），否则 isolated；effort 降到 low 并按协议写字段；流层 scope='compaction'、metric='compact'；`lowCacheDifference` 在 cacheRead*2 < total 时记 prefixDifference；空闲跟踪 270s（5 分钟缓存的 90%）；主请求缓存 TTL 5 分钟（Messages）或 1 小时（long）。
移动端实际行为：摘要请求一律用同一模型；`summaryModel = reviewing ? model : {...model, effort:'none'}`（即正常压缩用 effort none）；无专用压缩模型配置、无 cache_expired/always/off、无 requestShape 区分（`buildSegmentProtocol` 直接把协议当 system，转写为消息）、无缓存命中诊断、无 idle 跟踪；120s 超时、输出超 64000 字符判 `reply_limit`；只有 `bunny_compaction_counts` 计数（day/turns/transcript/summary）。
用户可感知影响：官方可在缓存冷时用更便宜的模型并保持主模型缓存完整，压缩输出可共享主请求缓存降低费用；移动端所有压缩都用当前模型且 effort=none，无缓存复用；长会话频繁压缩时移动端成本更高、也缺少专家模型可用。
已有测试：移动端无压缩模型选择/成本测试。
新增复现测试：T12（预算/摘要输出上限）、T14（压缩取消与超时）。
建议修改文件：`bunny-preview.mjs`（requestSummary 与配置读取）、`bunny-context-compaction.mjs`（请求形态与 effort）、新增设置项解析。
建议实现方式：在设置中增加压缩模型模式与模型选择；`requestSummary` 按模式选模型；共享前缀需把协议作为“最后一条控制消息”而非 system（否则无法复用主请求前缀）；保留 120s 超时与 reply_limit 作为回退。
依赖模块：模型路由/设置、请求层、计量（bunny_compaction_counts）。
验收标准：① mode=off 时用当前模型；② mode=cache_expired 且缓存冷时用配置的专用模型；③ effort 降到 low 作用于协议字段；④ T12/T14 通过。
状态：MISSING
证据等级：STATIC
---

## X-G13 · 模型切换时的前缀冻结（model-changed）与 model_switch 压缩触发

编号：X-G13
模块：Context · 模型切换
功能名称：Turn 级前缀冻结、modelKey 变化刷新、切换触发后台压缩
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/harness/src/agent-host/execution/turn-state-layer/turn-state.ts`、`prefix-freeze.ts`、`turn-layers.ts`、`.../segment/coordinator/background.ts`、`.../segment/trace.ts`
官方函数：`prepareTurnStateLayer`、`FrozenTurnPrefixes.apply`、`sharedRefreshReason`、`freezeTools`、`afterTurn`、`backgroundTrigger`
官方代码行号：`turn-state.ts:42-130`（`modelKey` 93）；`prefix-freeze.ts:9, 12, 23, 33, 109, 135-158, 216-235, 242-248`；`turn-layers.ts:9-67`；`background.ts:64-108`；`trace.ts:15, 29`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/native-model-runtime.mjs`、`runtime-host-session.mjs`、`agent-port.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`
移动端函数：`resolveModelKeyFor`、`setSessionModel`、`buildSystem`（`bunny-actions.mjs` 内系统提示拼装）、`step`
移动端代码行号：`native-model-runtime.mjs:13-22`；`runtime-host-session.mjs:137-152`；`agent-port.mjs:24-28`；`bunny-actions.mjs:1394-1432`
官方实际行为：每个 Turn 的 Turn state 准备阶段按 `modelKey = provider/id` 与冻结前缀比较，不同则以 `model-changed` 同时刷新 system prompt 与工具定义；还有 `cache-expired`（TTL 5 分钟/1 小时）、`memory-edited`/`memory-readable`、`tool-settings-changed`、`segment-rebuild`、`first-turn` 等刷新原因；`freezeTools` 保留已冻结定义、丢弃消失工具、新工具等下次刷新；Turn 结束量测超软线且模型变化 → 后台压缩 trigger 记 `model_switch`；运行中请求不重选模型。
移动端实际行为：模型确实在每 Turn 开始前解析一次，运行中切换下一 Turn 生效（与官方生效时点一致）；但**没有前缀冻结概念**：每步重新拼 system prompt 与工具（`bunny-actions.mjs:1394-1432`），没有 `modelKey`、没有 `model-changed`/TTL 级刷新原因，也没有 `model_switch` 后台触发；模型切换后仅靠 usage anchor 键变化使锚点失效。
用户可感知影响：官方切换模型后只刷新一次前缀并保持稳定，缓存可复用；移动端每步重建提示可能频繁丢缓存（未实测是否每步都变化，但结构上无冻结）；官方切换后下一轮前可提前后台压缩，移动端要到下次 `prepareTurn` 才发现超线。
已有测试：移动端 `bunny-context-concurrency.test.mjs:153`（切换模型复用在途压缩请求且锚点失效）；无前缀冻结测试。
新增复现测试：T10（大上下文→小上下文）、T11（思考强度切换）、T16（工具目录变化后的预算重算）。
建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`bunny-context-compaction.mjs`。
建议实现方式：在会话层增加“Turn 前缀哈希/模型键缓存”，模型键变化或工具设置变化时刷新，否则复用上次 system+tools；在 Turn 结束量测到模型变化且超软线时排 `model_switch` 压缩。
依赖模块：模型解析、系统提示拼装、工具目录、预算。
验收标准：① 连续同模型 Turn 的 system prompt 与工具定义逐字相同；② 切换模型后首次 Turn 刷新前缀且记录原因；③ 超软线切换触发后台压缩（即使未超输入上限）；④ T10/T11/T16 通过。
状态：MISSING
证据等级：STATIC

---

## X-G14 · 跨模型请求裁剪（65%/50%、保护最近 5 轮工具、prefix-bound 跳过）

编号：X-G14
模块：Context · 跨模型裁剪
功能名称：切换模型后的请求级（不落库）裁剪
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/harness/src/compaction/execution/request-projection/cross-model-request-trim.ts`、`request-projection.ts`、`packages/agent-core/src/pi-turn-runner/thinking-prefix-binding.ts`、`packages/harness/src/compaction/algorithm/history-reduction.ts`
官方函数：`projectCrossModelRequestTrim`、`resolvePreSwitchWindow`、`trimPass`、`partitionTrimCandidates`、`hasThinkingPrefixBinding`、`omitMessageMediaForRequest`、`trimToolResultBodyForRequest`
官方代码行号：`cross-model-request-trim.ts:24-26, 51-102, 112-176, 207-315`；`request-projection.ts:41`；`thinking-prefix-binding.ts:32`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`dsh-go/tooling/android-node-probe/bunny-harness.mjs`、`bunny-actions.mjs`
移动端函数：`trimOldestTurn`、`omitOldestLargeToolOutput`、`compactSteps`、`planRequest`
移动端代码行号：`bunny-context-budget.mjs:107-128, 455`；`bunny-harness.mjs:276`；`bunny-actions.mjs:725`
官方实际行为：非 prefix-bound 模型切到另一个模型后，只看 pre-switch 新鲜段：若 pre-switch token 超目标模型 `automaticTriggerAt` 的 65% → 先裁 older（保护最近 5 个含 toolCall 的 assistant 之前）再裁 recent，每轮先抽媒体再裁工具结果体，降到 50% 即停；只改请求副本；prefix-bound（含 Claude 正则/声明）完全跳过以保护带签名的 thinking 前缀。
移动端实际行为：没有跨模型裁剪；只有：`omitOldestLargeToolOutput`（仅可重取只读工具、≥200 token 的最旧一个，逐条换占位）；`compactSteps`（删最新用户消息之后最旧的 assistant/tool 成对记录，保留最近 4 对、每次最多 8 对，把汇总写进保留的 assistant 文本前缀）；native 回退的 `trimOldestTurn` 整轮删除直到可用预算。均不区分是否刚切换模型，也不按 65%/50% 阈值工作。
用户可感知影响：切到小模型时，官方能在不永久改历史的前提下降载 pre-switch 媒体/工具体，保住最近 5 轮工具上下文；移动端要么删工具对+提示语，要么整轮删，粒度粗且可能删掉最近上下文，或直接触发压缩。
已有测试：移动端 `bunny-context-budget.test.mjs`（覆盖 omitOldestLargeToolOutput 部分，未覆盖切换裁剪）。
新增复现测试：T10（大上下文→小上下文）、T17（大型工具结果卸载）。
建议修改文件：`bunny-context-budget.mjs`、`bunny-actions.mjs`（planRequest 前投影）、`bunny-harness.mjs`（compactSteps 与裁剪协调）。
建议实现方式：在 `planRequest` 前加入请求级“切换后裁剪”：记录上一条 assistant 的模型键，若与当前不同且当前模型非 prefix-bound，按目标 `resolveCompactionTriggerAt`（需先实现官方自动触发公式）的 65%/50% 跑两轮裁剪（抽媒体→裁工具体，保护最近 5 轮工具）；只改请求副本。
依赖模块：历史消息结构（需标注 assistant 的 provider/api/model）、媒体块、工具体。
验收标准：① 切换后 pre-switch 段降到 65%/50% 阈值以下；② 最近 5 轮工具调用不动；③ 持久历史不被修改；④ prefix-bound 模型不裁；⑤ T10/T17 通过。
状态：MISSING
证据等级：STATIC

---

## X-G15 · 出站消息归一化（thinking 三档、媒体降级、孤立 toolResult）

编号：X-G15
模块：Context · 出站投影
功能名称：不同模型/供应商/协议下的出站消息变换
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts`
官方函数：`projectAgentMessagesForModel`、`normalizeAssistantMessage`、`thinkingToPortableText`、`removeOrphanToolResults`、`projectNonNativeDocumentMedia`、`projectErrorToolResultImages`、`projectDegenerateImageBlocks`
官方代码行号：`outbound-message-normalizer.ts:21-55, 55-113, 166-228, 242-290, 292-447`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-text-executor.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`bunny-context-compaction.mjs`
移动端函数：`delta`、`payload`、`extractTurns`、`planSegmentCompaction`
移动端代码行号：`bunny-text-executor.mjs:21-95`；`bunny-actions.mjs:585`；`bunny-context-compaction.mjs:397-510`（工具对校验 449-452）
官方实际行为：按 10 号文档 2.4 流程投影：去 host-only、合并 immediateSendBatch、视频→图片、非原生文档媒体→占位（仅 google-generative-ai 原生）、不支持媒体→占位、退化图→占位（<8px 或宽高比 >200）、错误 toolResult 图→占位（仅 anthropic-messages）、thinking 按同模型/同 provider+api 兄弟（anthropic-messages、bedrock-converse-stream）保留原生并标目标 model/否则便携文本/BYOK 丢弃、移除孤立 toolResult、prefix-bound 跳过媒体限额与卡片元数据剥离。
移动端实际行为：历史轮次由 `extractTurns` 整理为移动端简化消息（assistant 文本 + toolCall，tool 结果为 `role:'tool'`），`delta()` 不保留 thought（82-95）；`payload()` 按四种协议直接构造请求；**未发现**模型感知的 thinking 归一化、媒体降级占位、孤立 toolResult 清理、视频转图片等投影层；`planSegmentCompaction` 仅要求候选 Turn 的工具调用/结果成对（449-452）。
用户可感知影响：跨供应商/协议切换或模型能力变化时，官方会自动降级不兼容的思考块/媒体，移动端可能把不接受的块直接发给 provider 导致报错（未实测），或者永久丢失思考内容；工具调用与结果不成对时移动端只在压缩时检查，请求可能被 provider 拒绝。
已有测试：移动端 `bunny-context-compaction.test.mjs`（仅压缩侧）；无出站投影测试。
新增复现测试：T11（思考强度切换）、T13（工具调用与结果跨压缩边界）、T18（子任务与主聊天上下文隔离）。
建议修改文件：`bunny-text-executor.mjs`、`bunny-actions.mjs`，新增出站投影模块。
建议实现方式：在 `payload()` 前增加 `projectMessagesForModel(messages, model)`：按 provider/api/model 判定同模型/兄弟/其他；BYOK 丢弃 thinking；其他转 `<|prior-thinking|>` 文本；非原生文档媒体与退化图占位；过滤孤立 toolResult（基于历史 assistant toolCall id 集合）。
依赖模块：模型注册表（provider/api/model）、消息结构、请求构造。
验收标准：① 同模型消息逐字不变；② 跨协议 thinking 不原样发送；③ 孤立 toolResult 被移除；④ 媒体降级为文本占位；⑤ T11/T13/T18 通过。
状态：MISSING
证据等级：STATIC

---

## X-G16 · 单次调用的动态输出上限与思考预算

编号：X-G16
模块：Context · 动态输出
功能名称：调用级 maxTokens 预算与 anthropic thinking budget 扣减
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts`、`packages/agent-modules/context-manager/src/provider-budget.ts`
官方函数：`withLocalDynamicMaxTokens`、`resolveCallBudget`、`thinkingBudgetTokens`、`resolveDynamicMaxTokens`
官方代码行号：`dynamic-max-tokens.ts:11-19, 55, 91-112, 114-140, 150-157`；`provider-budget.ts:7-17`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`
移动端函数：`resolveOutputLimit`、`resolveRequestOutputLimit`、`thinkingReserveForRank`、`resolveRequestOutputLimit` 调用处
移动端代码行号：`bunny-context-budget.mjs:165-172, 183-215, 249-260`；`bunny-actions.mjs:585`（payload 写入各协议输出字段）
官方实际行为：每次调用先 `desired = min(configured, max(min(configured,16384), W−est−2048))`；若 `desired < configured` 且模型为 `anthropic-messages` 且有 reasoning，则再扣 `thinkingBudgetTokens`（high 16384，xhigh/max→high，forceAdaptiveThinking 不扣），下限 1024；异常时回退 `maxTokens=1` 并禁用 reasoning；重试复用同一次调用预算。
移动端实际行为：没有 per-call 扣 thinking 的逻辑：`resolveRequestOutputLimit` 用 `remaining = W − estimatedInput − safety`，`dynamic = min(maxOutput, max(outputFloor, remaining))`；thinking 通过规划层的 `outputReserve = min(max(configured, thinkingReserve), cap)` 预留（影响 trigger），而非从单次 maxTokens 中扣；无 `maxTokens=1` 应急回退。
用户可感知影响：anthropic 协议下开启高 thinking 时，官方会实时扣减避免超出上下文；移动端可能在估算不足时把 maxTokens 设得偏大，导致 provider 侧拒绝（需实测验证）；移动端无应急 1-token 回退。
已有测试：移动端 `bunny-context-budget.test.mjs`（17 个，含边界）。
新增复现测试：T11（思考强度切换）、T12（预算不足）。
建议修改文件：`bunny-context-budget.mjs`、`bunny-actions.mjs`。
建议实现方式：在 `resolveRequestOutputLimit` 增加可选 `reasoningBudgetTokens` 并从 `remaining` 扣除（仅 anthropic-messages），下限 1024；异常路径回退 `maxTokens=1` 并关闭 reasoning；保留现有 `outputFloor` 与返回字段兼容。
依赖模块：模型 apiFormat、effort 等级映射、请求构造。
验收标准：① anthropic + high 时单次 maxTokens 扣除 16384（下限 1024）；② 非 anthropic 不扣；③ 异常回退 1 且不带 reasoning；④ T11/T12 通过。
状态：DIFFERENT
证据等级：STATIC

---

## X-G17 · 长工具结果、工具调用配对与紧急重建分级

编号：X-G17
模块：Context · 工具结果与异常降级
功能名称：大水印触发、工具结果体裁剪、紧急重建四级（image/tight/safety）
官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
官方源码路径：`.../segment/segment-checks.ts`、`.../segment/emergency/content.ts`、`.../segment/emergency/session.ts`、`.../runtime/emergency/turn-failure-classification.ts`、`packages/harness/src/compaction/algorithm/history-reduction.ts`
官方函数：`exceedsToolResultWatermark`、`applyRebuildLevel`、`moveTurnContentOut`、`levelCounter`、`classifyTurnFailure`、`levelOf`、`trimToolResultBodyForRequest`
官方代码行号：`segment-checks.ts:9-22`；`emergency/content.ts:82-108, 109, 151, 171, 267, 288`；`emergency/session.ts:62-327`；`turn-failure-classification.ts:20-196`；`emergency/turn.ts:16-28`
移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`、`dsh-go/tooling/android-node-probe/bunny-harness.mjs`、`bunny-actions.mjs`、`bunny-context-compaction.mjs`
移动端函数：`omitOldestLargeToolOutput`、`compactSteps`、`planRequest`、`planSegmentCompaction`、失败分支
移动端代码行号：`bunny-context-budget.mjs:107-128`；`bunny-harness.mjs:276`；`bunny-actions.mjs:725, 1439-1445`；`bunny-context-compaction.mjs:449-452`
官方实际行为：单个 toolResult 文本超 256 KiB → Turn 结束触发 `tool_result_watermark` 后台压缩；紧急重建分四级：image（全部图/视频→文本占位）、tight（+删 thinking）、safety（+运行中 Turn 的 toolResult 移文件只留 toolCall），由失败分类（context_overflow→standard；request_too_large/image_limit→image；safety→safety；其余→tight）与 `RESEND_FIRST` 决定先重发还是重建；紧急状态持久化到 `bunny-emergency.json` 等文件；`trimToolResultBodyForRequest` 用于普通（非 segment）裁剪。
移动端实际行为：`omitOldestLargeToolOutput` 仅替换可重取只读工具（glob/grep/read/list_deliverables/search_files/read_deliverable/list_attachments/read_attachment）中 ≥200 token 的最旧一个，逐条写到请求预算为止；`compactSteps` 删最旧 assistant/tool 对（保留最近 4 对、每次最多 8 对）并加文本提示；`planSegmentCompaction` 要求候选 Turn 的工具调用/结果成对；无 256 KiB 水印触发、无四级紧急重建、无 toolResult 移文件、无 provider 失败分类/自动重发阶梯。
用户可感知影响：遇到超大工具输出或 provider 拒绝时，官方会分级降级并保留任务可继续（工具结果存文件）；移动端只能删工具对或压缩，且没有失败分类判断何时重发何时重建，任务中断风险更高。
已有测试：移动端 `test-bunny-model-budget.mjs`、`bunny-context-budget.test.mjs`；无紧急重建测试。
新增复现测试：T13（工具调用与结果跨压缩边界）、T17（大型工具结果卸载）、T05（任务失败后恢复，见阶段 1 测试规划）。
建议修改文件：`bunny-context-budget.mjs`、`bunny-harness.mjs`、`bunny-actions.mjs`、`bunny-text-executor.mjs`。
建议实现方式：继承现有 `omitOldestLargeToolOutput` 作为请求级手段；在 `bunny-text-executor` 结束量测处增加 256 KiB 水印触发；新增错误分类（context_overflow/request_too_large/image_limit/safety/环境错误）与分级降级（占位→去 thinking→工具结果落盘），先做最小安全集合。
依赖模块：消息存储、附件/文件存储、模型调用错误、压缩器。
验收标准：① 单个 toolResult 超 256 KiB 触发后台压缩；② 工具调用/结果在压缩边界成对保持；③ 大工具结果被占位后仍可重取（保留现有测试）；④ T13/T17 通过。
状态：PARTIAL
证据等级：STATIC

---

## 附表 A · 移动端新增/不同但属于合理设计（不计缺陷）

| 能力 | 源码 | 说明 |
|---|---|---|
| 摘要/账本独立表，原始消息不重写 | `bunny-context-store.mjs:60-95`；`bunny-text-executor.mjs` / `bunny-history.mjs:139` | 与官方“重写历史前缀”哲学不同；保留审计/回溯能力，代价是下游看不到 `compactionSummary` 角色（已在 X-G01 记差异而非缺陷） |
| checkpoint 同代冗余 + digest 自恢复 + generation 防回魂 | `bunny-context-store.mjs:108, 208, 240, 269` | 移动端增强；官方靠 prefix digest + 消息仓库，不冲突 |
| 摘要禁区 markers 与总长上限 | `bunny-context-compaction.mjs:39-44, 254-276` | 防注入/工具标签的安全加强 |
| 每会话 FIFO serialize + abort 立即 reject | `bunny-context-compaction.mjs:546` | 并发保护；官方为单飞 + 内存 pending |
| 原生回退（4096 output、无工具、trimOldestTurn） | `bunny-text-executor.mjs:14, 227-260` | 模型/协议失败时保住可用性 |
| 省略仅限可重取只读工具、副作用保留 | `bunny-context-budget.mjs:28-30, 107-128` | 避免误丢写操作结果 |
| 用量锚点 10 字段键（含 effort/systemHash/toolsHash） | `bunny-context-budget.mjs:354` | 比官方更保守，不会跨系统提示/工具误用锚点 |
| 压缩/成本计量 | `bunny-chief-policy.mjs:28, 53`；`bunny-harness-v2.mjs:26` | `bunny_compaction_counts`、`bunny_context_cost_v3` |
| 模型每 Turn 解析一次、运行中保持旧模型 | `native-model-runtime.mjs:13-22`；`runtime-host-session.mjs:137-152` | 与官方“下一 Turn 生效”一致 |

## 附表 B · UNKNOWN 清单

| # | 事项 | 位置/依据 | 影响 |
|---|---|---|---|
| 1 | 默认阶梯 `compact-context.ts` 采样/保留/重试细节 | `packages/harness/src/compaction/algorithm/compact-context.ts:120`（只读了协议与格式） | 默认阶梯内部行为不在本次对比范围 |
| 2 | 官方计费/用量归集方式 | 未读官方 usage/billing 模块 | 不给金额与节省比例，只给字段与估算方法 |
| 3 | 官方 UI 是否展示压缩提示/前台等待 | 仅确认 `onRebuildStarted`（`request-decision.ts:48-50, 164`）与 trace 事件 | 无法断言“用户看不到压缩过程” |
| 4 | 用户删除“已提交”历史后的官方修复路径 | `segment` 代码中未找到专门路径 | X-G11 只写提交前校验 |
| 5 | 账本 delta 写入后、历史替换前崩溃的对账幂等代码 | `rebuild-pipeline.ts:392` 有 `operationId`，未读到重启回收 | X-G11 标 UNKNOWN |
| 6 | `conversation-search/precheck.ts`（295 行）与 `tools.ts:89` 调用细节 | 阶段 2 只读服务层可见性 | 搜索可见性细则未知 |
| 7 | 官方 release v0.8.5 的 commit | GH API 限流 | 本次不引用该版本 |
| 8 | 移动端 UI：压缩状态提示、模型切换入口、设置页 | 只核验运行时模块，未读 Flutter/Compose | 不影响运行时结论 |

## 附表 C · X01–X08 覆盖对照与阶段 2 遗留项回写

| 任务项 | 本文档 | 差异编号 |
|---|---|---|
| X01 完整上下文组成 | 09 §1–3 | X-G01、X-G02 |
| X02 Token 预算 | 09 §4 | X-G03、X-G04 |
| X03 压缩触发 | 10 §1 | X-G09、X-G13 |
| X04 压缩算法 | 10 §2 | X-G01、X-G02、X-G05、X-G06、X-G07、X-G08 |
| X05 模型切换 | 11 §1–4 | X-G13、X-G14、X-G15、X-G16 |
| X06 上下文恢复 | 10 §3 | X-G11 |
| X07 压缩成本 | 10 §4 | X-G12 |
| X08 用户无感体验 | 10 §5 | X-G02、X-G09、X-G10 |

阶段 2 遗留 UNKNOWN 的本阶段回写（均仅静态证据）：

- `service/bunny/space-tidy.service.ts`：已通读要点（`BunnySpaceTidyService` 85、`BACKOFF_BASE_MS=60_000` 59、`BACKOFF_MAX_MS=3_600_000` 60、`MIN_PASS_INTERVAL_MS=20h` 62、`SPACES_PER_RUN=3` 64、`SUMMARY_FILE='context.md'` 66、每日空闲窗口 memory upkeep 之后、候选须更短且锁定节逐字节不变、旧摘要归档到 `context-archive.md`、后台模型走 `createConsolidationWorkdirTools`）；移动端无对应服务，仍为阶段 2 的 M 系列差异证据，不改状态。
- `conversation-search/media-descriptions.ts` 与 `conversation-search.service.ts` 的可见性：本阶段已补读，媒体部分成为 X-G08；搜索可见性（仅主会话、排除已问消息、fork/任务会话报 `ConversationSearchScopeError`）作为 X-G11 的恢复背景证据，不单列差异编号。
- 阶段 2 的 M-G 差异编号不受本阶段影响；未发现需要推翻的阶段 2 结论。
