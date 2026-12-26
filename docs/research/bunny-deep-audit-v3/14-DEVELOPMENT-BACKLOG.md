# 14 — 开发任务清单（Development Backlog）

- 任务：T-MCode-Bunny-Deep-Audit-V3 / Stage 4 之后最终交付
- 审计日期：2026-12-27
- 移动端基线：`Wzdhehe/minimax-bot-android` 分支 `feat/t-plugins`，commit `bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 官方对照：`MiniMax-AI/minimax-code` main `83d6ef829e74471eef2ab0adfac9fad361c71967`；release `v0.8.5` commit UNKNOWN；fork pin `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`；Preview pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`
- 使用说明：每张任务卡是一份可独立交给开发 Agent 的工作单。所有“官方依据”均为静态源码对照（`STATIC`），Stage 4 的移动端实测见 `13-BEHAVIOR-TESTS.md`（`EXECUTED_MOBILE`）。行号对应上述固定快照；实现前请以快照为准复核行号与符号。

## 0. 总览

| 编号 | 优先级 | 任务 | 覆盖差异 | 主要证据 |
|---|---|---|---|---|
| BL-P0-01 | P0 | 模型切换保护：Turn 前缀冻结 + 跨模型请求裁剪 + model_switch 触发 | X-G13、X-G14 | T10、T11 通过；X-G13/X-G14 |
| BL-P0-02 | P0 | 出站消息归一化与孤立工具结果清理 | X-G15、X-G17（配对部分） | T13、T17 通过；X-G15 |
| BL-P0-03 | P0 | 压缩触发分层：硬线 / 水印 / 后台触发 + Turn 开始提交 | X-G03、X-G09、X-G17（水印部分） | T08、T09、T12、T14、T16 通过 |
| BL-P0-04 | P0 | 压缩交接头、保留文本、最近用户输入与媒体描述块 | X-G01、X-G02、X-G05、X-G06、X-G08 | T08、T09、T13、T15 通过 |
| BL-P0-05 | P0 | 删除 / 遗忘 / 上下文重置的一致性 | M-G08、X-G10 | T07、T15 通过 |
| BL-P1-01 | P1 | 工作账本服务（working-state）与工具契约对齐 | M-G03、M-G04、X-G07、C-G05 | T08 通过 |
| BL-P1-02 | P1 | 长期记忆整理、注入格式与开关语义 | M-G01、M-G02、M-G05 | T06 通过 |
| BL-P1-03 | P1 | Assignment 工具契约与任务报告字段 | C-G16、C-G12、C-G18、C-G08 | T01–T05 通过 |
| BL-P1-04 | P1 | 系统提示词 / 状态块 / 环境事实 / 目录层 | C-G01、C-G02、C-G03、C-G06、C-G07 | T18 通过 |
| BL-P1-05 | P1 | 历史聊天搜索：FTS5 + BM25 + 时间衰减 | M-G06 | 静态；FTS5 已在本机 `node:sqlite` 验证可用 |
| BL-P1-06 | P1 | 动态输出上限与思考预算扣减 | X-G16、X-G04（锚点部分） | T10、T11、T12、T16 通过 |
| BL-P1-07 | P1 | 媒体记忆（描述表 + 检索复用） | M-G07、X-G08 | 静态 |
| BL-P2-01 | P2 | 压缩模型选择、共享前缀与可选 BPE 估算 | X-G12、X-G04 | T16 通过；X-G12 |
| BL-P2-02 | P2 | Space / 项目简报镜像与记忆存储迁移治理 | M-G09、M-G10、M-G11 | T07 通过 |
| BL-P2-03 | P2 | 控制面契约细节：wake、verdict gate、回合预算、并发槽位、定时工具 | C-G08、C-G09、C-G10、C-G11、C-G13、C-G14、C-G15 | T01–T03 通过 |
| BL-P2-04 | P2 | 把 Stage 4 行为测试纳入常规回归 | T01–T18 | `13-BEHAVIOR-TESTS.md` |

优先级口径（来自任务书）：**P0** = 可能导致任务丢失、重复执行、数据不一致、上下文爆炸或核心工作流中断；**P1** = 明显影响智能程度、主动性、记忆连续性和复杂任务完成率；**P2** = 性能、成本、体验和进一步对齐。

---

## 1. 官方 TypeScript 模块复用评估

### 1.1 可直接复用（MIT、纯逻辑、无桌面宿主依赖）

以下模块是纯 TypeScript 逻辑，输入输出为数据结构，不直接依赖 Electron / 桌面 keychain / GUI。可复用时建议**按文件复制或编译为 JS 后放在新目录**，不要改动上游 pin 与既有 bundle 输入清单；同时保留 MIT 版权与 `NOTICE` 归属。

| 官方模块（`packages/...`） | 作用 | 复用前提 |
|---|---|---|
| `shared/src/segment-context-budget.ts` | 分段上下文预算公式（`resolveSegmentContextBudget` 等） | 纯函数；`:28-63` |
| `agent-modules/context-manager/src/provider-budget.ts` | `resolveCompactionTokenBudget` 等预算 | 纯函数 `:3-65` |
| `harness/src/compaction/algorithm/checkpoint-protocol.ts`、`checkpoint-format.ts` | 八段 checkpoint 协议与校验 | 纯解析/格式化 |
| `local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/{contracts,output-parser,retention,handoff-header,segment-rebuild}.ts` | 输出块解析、保留策略、交接头、重建 | 依赖 `contracts` 类型；需编译；需确认是否间接导入 workspace 包 |
| `local-runtime-v2/src/service/coordinator-text/segment-compaction.ts`（协议常量部分） | `SEGMENT_PROTOCOL` 等文本 | 只复用常量/构造文本，不整文件搬 coordinator |
| `harness/src/compaction/execution/request-projection/cross-model-request-trim.ts` | 跨模型请求裁剪 | 需要传入 window/触发阈值等纯参数 |
| `agent-core/src/pi-turn-runner/outbound-message-normalizer.ts` | 出站消息归一化 | 纯消息投影；按协议/模型参数调用 |
| `local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts`（纯计算部分） | 动态 max_tokens | 参考 `:11-19,55,91-112`；宿主上下文可能需拆开 |
| `local-runtime-v2/src/service/working-state/{contracts,entries,render,compactor-delta}.ts` | 账本条目模型与渲染 | 依赖 bunny 库表；需移植到移动端表或新建 schema |
| `local-runtime-v2/src/service/bunny/memory/format.ts` | 记忆 Markdown 格式与 `parseForgotten` | 纯格式函数 |

### 1.2 需要 Android 适配（宿主端口 / SQLite / 文件系统 / 模型网关）

| 官方模块 | 适配内容 |
|---|---|
| `turn-system/compaction/segment/coordinator/*`（`coordinator`、`background`、`request-decision`、`commit`、`manual`、`reset`） | 依赖 host ports（模型调用、消息仓库、时钟、checkpoint 文件、通知）；需用移动端 Node runtime 的 SQLite/SQLite 文件、`bunny-preview.mjs` 的模型流与设置替代；同时接入移动端现有 `bunny-context-*` 存储 |
| `service/bunny/memory/*`（`memory.service`、`triggers`、`remember.tool`） | 需要后台模型网关、应用私有目录文件存储、空闲定时器（Android 进程可能被杀）与设置项；不能假设 Electron 常驻 |
| `service/memory-system/*` | 依赖 `packages/config` 配置与 memory 表迁移；官方 main 默认关闭且未找到应用层调用者（见 08 号文档 M-G02），不建议整包移植 |
| `service/working-state/working-state.service.ts` | 需要 SQLite 绑定（官方 bunny 库表已在移动端 bundle 迁移中，但自研表在主库；二者需选一处） |
| `session-system/messages/search-index/*` | 使用 SQLite FTS5 + 触发/索引表；本机 `node:sqlite` Node 22.19.0 实测 `CREATE VIRTUAL TABLE ... USING fts5` 成功；仍需处理既有历史回填与 tokenizer 移植 |
| `service/bunny/conversation-search/media-descriptions.ts` | 需要附件管线（mmx 审批后或压缩边界）与存储绑定 |
| `assets/agents/bunny/system-prompt.md`、`runtime-facts.md` | 作为文本资产打包进 Android runtime；需裁剪 Android 不具备的桌面能力描述（不伪造 shell/git 能力） |
| `local-runtime-v2/src/service/coordinator-text/state-block.ts`、`events.ts`（渲染） | 需要移动端消息存储（`preview_messages` / `local_runtime_message_rows`）与投影查询端口 |
| `packages/local-runtime-v2/src/service/assignment/report.service.ts` 等 | 依赖 assignment 存储与主会话消息写入；移动端已有等价 `bunny-task-reports.mjs`，建议按字段补齐而非整搬 |

### 1.3 建议保留移动端现有实现（不要为了“对齐”而替换）

| 移动端实现 | 原因 |
|---|---|
| `bunny-context-store.mjs` 的 CAS + checkpoint 冗余 + digest 自恢复 | 官方为消息仓库内交接头 + 内存 pending；移动端额外 digest 自愈是**增强**，且 T15 实测通过（提交后重启复用、篡改投影自愈）。保留并在其上补“提交前 digest 校验”即可 |
| `bunny-task-reports.mjs` 报告表 / 待投递队列 | 移动端离线通知与主聊天写入语义更贴近 Android；按 C-G12 补字段即可，不必替换为官方 SQLite 表 |
| `bunny-workbench.mjs` 的自动复核开关 | 移动端已有 `auto_review/auto_rework` 与 `followupLedger`（T03 通过）；按 C-G13 显式隔离默认值即可 |
| `bunny-child-sessions.mjs` / `bunny-subagents.mjs` | 子任务隔离（owner/project/epoch）与 child journal 已实测（T18）；官方子 Agent 运行时未打包，保留自研并补目录层 |
| `bunny-briefs.mjs` / `bunny-event-digest.mjs` | 移动端 SQLite 简报适合离线；只需考虑与官方空间 `context.md` 的镜像（M-G09） |
| `bunny-notes.mjs` 审批流与 `bunny-mobile-briefs` | 隐私审批是 Android 产品选择；可保留为“审批模式”，另加官方式后台整理作为可选 |
| 虚拟文件系统 / 交付物 / `run_code` / `browser` / `phone_flow` / `mmx` / 审批卡 / 权限 | 官方桌面工具面无法在 Android 直接运行（MOBILE_ADAPTED，见 04 号文档 §3） |
| 产品入口与上游 pin 管理 | 任务禁止修改 pin / 既有测试；新能力通过新增模块接入 |

### 1.4 依赖、许可证、Node 运行时、原生依赖与隔离边界

**许可证（已核对快照文件）**

- 官方根 `LICENSE`：MIT；`LICENSE-STATUS.md`：first-party 默认 MIT，但第三方与文件级声明优先；`third_party/sandbox-runtime` 为 Apache-2.0；Pi / derived terminal code / model catalog 为 MIT；QuickJS 与 Mediabunny（媒体容器去音轨）中 Mediabunny 为 MPL-2.0；npm 依赖声明记录在 `release/dependency-licenses.json`，以 `pnpm-lock.yaml` 为准（本审计未逐项核对该 JSON，采用前需读一次）。
- 移动端 `dsh-go/LICENSE` 为 AGPL-3.0；`dsh-go/runtime/minimax-bot-host/*.mjs` 文件头为 `SPDX-License-Identifier: AGPL-3.0-only`；`docs/UPSTREAM-RUNTIME.md` 记载产品 runtime 跟 `mcode-webui/minimax-code` fork（MIT）。**复用官方 MIT 代码进入 AGPL 项目时需保留 MIT 归属与 NOTICE；不要复制 `third_party/sandbox-runtime`。**

**Node 运行时**

- 官方根 `package.json`：`engines.node = ">=22.19 <23 || >=24.2 <27"`；`packageManager = "pnpm@9.12.0"`；workspace 包名为 `@mavis/*`（不是 `@minimax/*`），复制导入时需改路径或打包别名。
- 移动端：`docs/HANDOFF.md` 记载 Linux Node 24.22.3 / Ubuntu 客体内 Node 24.24.0 测试；本审计沙箱为 Node v22.19.0，`node:sqlite` 可用（ExperimentalWarning 无害），FTS5 已验证可用。
- 纯逻辑复用模块不需要新 npm 依赖；若引入 `gpt-tokenizer`、`zod`、`@sinclair/typebox`、`pino`、`js-yaml`、`proper-lockfile`、`@modelcontextprotocol/sdk`、`mediabunny`、`@earendil-works/pi-*` 等官方依赖，需逐项核对许可证、包体与 Android 运行时兼容。

**原生依赖与隔离边界**

- 纯上下文/记忆/账本逻辑不需要 JNI；官方 `@vscode/ripgrep`（原生二进制）与 `mediabunny`（WASM/媒体）不应为了编译这些模块而引入；Android 文件/媒体能力继续走移动端现有 Kotlin/Node 桥。
- 新代码必须留在应用私有目录与既有 Node runtime 隔离边界内：不得给子任务继承父会话历史、文件授权或凭据（T18 已验证移动端当前行为，新接口必须保持）；不得在子代理/压缩/记忆模块中直接读取系统凭据。
- 新模块需加入 `dsh-go/tooling/mobile-runtime-bundle` 的打包输入清单（该目录当前缺 `node_modules/re2js`，本审计的测试已避开 4 个不可导入模块）；不要修改 `upstream-runtime-pin.mjs` 或上游 pin。
- 本任务只新增 `docs/research/bunny-deep-audit-v3/` 与 `dsh-go/tooling/bunny-reliability/v3/`；以下任务卡是“建议修改文件”，实现属于后续开发任务，请勿在本审计分支直接改产品源码。

---

## 2. P0 任务卡

### BL-P0-01 模型切换保护：Turn 前缀冻结 + 跨模型请求裁剪 + model_switch 触发

- **唯一编号**：BL-P0-01
- **开发目标**：模型/供应商/协议切换时，下一 Turn 只在前缀变化时刷新 system+tools，并按目标模型窗口对 pre-switch 历史做请求级裁剪（65%→50%，保护最近 5 个含 toolCall 的 assistant），不永久改历史；切换后若仍超软线，Turn 结束触发一次后台压缩。
- **官方源码依据**：
  - `packages/harness/src/agent-host/execution/turn-state-layer/turn-state.ts:42-130`（`prepareTurnStateLayer`，`modelKey` 于 :93）
  - `.../turn-state-layer/prefix-freeze.ts:9,12,23,33,109,135-158,216-235,242-248`（`FrozenTurnPrefixes.apply`、`sharedRefreshReason`、`freezeTools`）
  - `packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/background.ts:64-108`（`afterTurn` / `backgroundTrigger`）、`segment/trace.ts:15,29`
  - `packages/harness/src/compaction/execution/request-projection/cross-model-request-trim.ts:24-26,51-102,112-176,207-315`（`projectCrossModelRequestTrim`、`resolvePreSwitchWindow`、`trimPass`、`partitionTrimCandidates`）
  - `packages/agent-core/src/pi-turn-runner/thinking-prefix-binding.ts:32`（prefix-bound 跳过）
- **移动端现状**：每步重新拼 system prompt 与工具（`bunny-actions.mjs:1394-1432`）；模型在每 Turn 开始前解析（`native-model-runtime.mjs:13-22`、`runtime-host-session.mjs:137-152`、`agent-port.mjs:24-28`）；无 `modelKey`/前缀冻结/`model_switch`；无跨模型裁剪，只有 `trimOldestTurn`（`bunny-context-budget.mjs:107-128,455`）、`omitOldestLargeToolOutput`、`compactSteps`（`bunny-harness.mjs:276`、`bunny-actions.mjs:725`）。T10/T11 已验证窗口重算、输出收缩、锚点隔离这些基础正确。
- **建议修改文件**：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（Turn 前缀缓存/step 调用）、`dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs`（裁剪纯函数或新增）、`dsh-go/runtime/minimax-bot-host/native-model-runtime.mjs`（模型键）、`bunny-preview.mjs`（Turn 结束后台触发接线）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-request-projection.mjs`（前缀冻结键、模型切换检测、请求级裁剪）；`bunny-prefix-freeze.mjs`（可并入前者）。
- **前置依赖**：BL-P0-03（需要 `hardLine`/`trigger` 公式）用于计算 65%/50% 目标；不使用外部依赖也可先按 `computeContextBudget.triggerTokens` 实现。
- **禁止破坏的现有行为**：T10/T11/T16 的预算与锚点行为；模型切换在每 Turn 解析的具体时点；当前不会把内部消息/凭据注入请求；不得改写持久化历史（只改请求副本）。
- **自动化验收测试**：新增 `t19-model-switch-trim.mjs`：合成 128K→32K 切模型，构造 8 轮含工具调用的 pre-switch 历史；断言请求副本被裁到目标阈值、最近 5 个含工具调用 assistant 完整保留、持久化 turns 不变、prefix-bound 场景跳过、tools/system 未变时不重建（用哈希计数）。
- **人工验收步骤**：在 Preview 用合成模型配置（大→小窗口）走两轮对话；观察日志只重建一次前缀、切换后一轮内出现 `model_switch` 后台压缩；查看历史消息未被修改。
- **适合开发 Agent**：`Coder`（Node.js 运行时 / 上下文专家），由 `Verifier` 复核测试。

### BL-P0-02 出站消息归一化与孤立工具结果清理

- **唯一编号**：BL-P0-02
- **开发目标**：在把消息发给模型前，统一投影：thinking 按同模型/同 provider+api 兄弟/其他三档处理；非原生文档媒体与退化图片转占位；错误工具结果图片按协议降级；删除没有对应 toolCall 的孤立 toolResult；从请求层面避免 provider 拒绝。
- **官方源码依据**：`packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts:21-55,55-113,166-228,242-290,292-447`（`projectAgentMessagesForModel`、`normalizeAssistantMessage`、`thinkingToPortableText`、`removeOrphanToolResults`、`projectNonNativeDocumentMedia`、`projectErrorToolResultImages`、`projectDegenerateImageBlock`）。
- **移动端现状**：`bunny-text-executor.mjs:21-95` 的 `delta`/`payload`/`extractTurns` 不保留 thought（:82-95），`payload` 按四种协议直接构造请求；未发现 thinking 归一化、媒体降级占位、孤立 toolResult 清理；配对只在压缩时检查（`bunny-context-compaction.mjs:449-452`）。T13/T17 已验证压缩边界配对与卸载的基础正确。
- **建议修改文件**：`dsh-go/runtime/minimax-bot-host/bunny-text-executor.mjs`（`payload` 前调用投影）、`dsh-go/tooling/android-node-probe/bunny-actions.mjs:585`（协议/模型参数传入）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-outbound-normalizer.mjs`。
- **前置依赖**：无；需先读 10 号文档 §2.4 的投影顺序。
- **禁止破坏的现有行为**：四种协议现有请求字段；T13 的压缩边界配对；T17 的卸载占位格式（`omitted` 标记、`toolCallId`、字符数）；不要删除正常媒体或把错误结果内容清空。
- **自动化验收测试**：新增 `t20-outbound-normalizer.mjs`：合成 4 协议 ×（同模型/兄弟/其他/BYOK）矩阵；断言 thinking 三档处理、孤立 toolResult 被移除、退化图与文档媒体转占位、正常工具结果与图片不变；快照断言消息顺序。
- **人工验收步骤**：Preview 切换 openai-completions ↔ anthropic-messages 的同一段含图/思考的合成对话；确认不出现 provider 400 类“孤立 tool result/不支持块”错误（用本地模型桩记录请求体）。
- **适合开发 Agent**：`Coder`（Node.js / LLM 协议方向）。

### BL-P0-03 压缩触发分层：硬线 / 水印 / 后台触发 + Turn 开始提交

- **唯一编号**：BL-P0-03
- **开发目标**：在 Turn 结束后做本地量测并触发软线/工具结果水印（单工具结果 >256 KiB）/模型切换三类后台压缩；请求前新增“超硬线但可照发”的层（超过自动触发线但低于 provider 输入上限时照发并后台重建），避免只能用“硬顶等待/回退原始历史”；把已提交 checkpoint 的消费前置到下一 Turn 的 `prepareTurn` 开头。
- **官方源码依据**：
  - `packages/shared/src/segment-context-budget.ts:7-15,28-63`（`resolveSegmentContextBudget`、`resolveSegmentCompactionBudget`、`computeCompactionTriggerAt`）
  - `packages/agent-modules/context-manager/src/provider-budget.ts:3-65,97-104,136-161`；`packages/config/src/settings.ts:3-37`
  - `packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/{coordinator.ts:134-171,211-248; background.ts:23,64-138,218-224; request-decision.ts:33-36,73-247; commit.ts:69-136}`
  - `.../segment/segment-checks.ts:9-22`（`exceedsToolResultWatermark`）
  - 参考 10 号文档 §2 与 09 号文档 §4.2/4.6：`E=W−min(maxOut,W/4)`、`S=0.6E`、`B=min(0.2S,25k)`、`G=S−20k−2.5k−B`
- **移动端现状**：只有 `prepareTurn` 内的两档：`≤ triggerTokens` → not_needed；`≤ availableInputTokens` → 后台 scheduled；否则同步硬顶循环（最多 8 次）。触发路径在 `bunny-context-compaction.mjs:530-697,698-760,803-810`；调用点 `bunny-text-executor.mjs:139-178,192`、`bunny-actions.mjs:725,1136,1151,1439-1445`、`bunny-harness.mjs:276`。T08/T09/T12/T14/T16 已证明现有两档、取消、不可行回退行为正确。
- **建议修改文件**：`bunny-context-budget.mjs`（新增 `hardLineTokens`/`providerInputLimitTokens` 字段，兼容旧字段）、`bunny-context-compaction.mjs`（`prepareTurn` 开头消费已提交 checkpoint；触发判断加硬线层）、`bunny-text-executor.mjs`（run 结束量测 + 后台触发）、`bunny-actions.mjs`（watermark 检查/调用点）、`bunny-preview.mjs`（后台任务接线与退避）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-compaction-scheduler.mjs`（软线/水印/model_switch 排队、失败退避、generation 作废）。
- **前置依赖**：无；BL-P0-01 会用到这里新增的硬线字段。
- **禁止破坏的现有行为**：T12 的 `context_window_too_small`/`bunny_format_unsupported`/`not_feasible` 语义；T14 的取消丢弃迟到输出、不自动重试；T15 的单事务 CAS/checkpoint 自愈；T08/T09 的 version/cutoff 顺序；每会话唯一写入者与 FIFO。
- **自动化验收测试**：新增 `t21-compaction-trigger.mjs`：单工具结果 256 KiB → 触发 `tool_result_watermark`；模型变化 + 超软线 → `model_switch`；超硬线但低于输入上限 → 响应照发且后台压缩只执行一次；提交的 checkpoint 在下一轮 `prepareTurn` 开头被消费且不重复请求摘要；失败退避不无限重试。
- **人工验收步骤**：Preview 长对话（合成脚本）到阈值附近，观察日志：Turn 结束即开始压缩，下一轮发送无等待；取消/杀进程后不出现半提交（对照 T15 脚本）。
- **适合开发 Agent**：`Coder`（Node.js 上下文/状态机方向）。

### BL-P0-04 压缩交接头、保留文本、最近用户输入与媒体描述块

- **唯一编号**：BL-P0-04
- **开发目标**：补全注入上下文的交接头：状态/事项/检索提示/时间线索、旧用户原话与最后回复预览、最近用户输入附录、八段 TASK 的格式错误可重试（不直接 fail 丢失压缩），并在压缩协议中加入 `<media_descriptions>` 块与 `context_gap` 的 space scope；输出块解析保持严格但把已覆盖内容以交接头形态注入。
- **官方源码依据**：
  - `.../segment/algorithm/segment-rebuild.ts:167-209,217`（`buildSegmentPrefix`、`composeSegmentReplacement`）；`coordinator/commit.ts:69-136`
  - `.../algorithm/handoff-header.ts:27,29,67,156,215,247`（`renderHandoffHeader`、`buildHeaderMessage`、`handoffHeaderText`）
  - `.../algorithm/retention.ts:71-104,151-208,266-322,346-354`（`planRetention`、`reduceLastTurn`、`olderUserItem`、`noteMessage`）
  - `packages/local-runtime-v2/src/service/coordinator-text/segment-compaction.ts:19-32,134-183,221-244,250-300`
  - `.../algorithm/output-parser.ts:21-45,54-120,127-245`；`contracts.ts:46-96`
  - `packages/harness/src/compaction/algorithm/checkpoint-protocol.ts:6-26,33-48`；`checkpoint-format.ts:28-187`
  - `.../service/bunny/conversation-search/media-descriptions.ts:30,40,55,92,101,134,151`
- **移动端现状**：`bunny-context-compaction.mjs:12-37,57-160,162-276,317-332,381-395,397-510`；`buildContextBlock` 只有五段摘要 + active notes（一条 system 消息）；`planSegmentCompaction` 保留原始轮次；无状态快照/事项/检索/时间线索/旧原话/最近用户输入附录/媒体块；`parseLedgerBlock` 无 `context_gap`、无 scope、无 7 天关闭期；task 八段严格匹配无软回退。T08/T09/T13/T15 已证明现有协议、配对与提交的正确性。
- **建议修改文件**：`bunny-context-compaction.mjs`（协议文本、解析、交接头渲染、保留策略）、`bunny-context-store.mjs`（notes 表加 scope/closedAtMs 等需迁移；checkpoint 兼容）、`bunny-history.mjs:139`（注入形态）、`bunny-briefs.mjs`（事项要点的来源）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-handoff.mjs`（交接头组装与保留文本）；`bunny-media-descriptions.mjs`（与 BL-P1-07 共用）。
- **前置依赖**：BL-P0-03（触发）；BL-P1-07（若媒体块依赖描述表，可先写空块解析）。
- **禁止破坏的现有行为**：T08 的 `ledger_delta` add/update/close 与来源；T09 的累积事实与 raw suffix；T13 的不完整/错配工具轮阻止 cutoff、摘要拒绝工具标记；T14 的取消不提交；T15 的 CAS/checkpoint。解析器不得接受不完整输出后静默提交。
- **自动化验收测试**：新增 `t22-handoff-retention.mjs`：构造多段摘要，断言交接头含各节且按份额裁剪；旧用户原话保留且 messageId 可追溯；最近 2 条用户输入附录存在；`media_descriptions` 空块/非空块解析；`context_gap` 缺 space 被拒；TASK 八段格式错误走重试不丢失原历史。
- **人工验收步骤**：长对话（>5 轮压缩）后查看注入块：用户早先明确要求仍在、任务状态/事项/时间线索可见；在 Preview 检查原始消息仓库未被改写。
- **适合开发 Agent**：`Coder`（Node.js / 压缩协议与解析方向）。

### BL-P0-05 删除 / 遗忘 / 上下文重置的一致性

- **唯一编号**：BL-P0-05
- **开发目标**：把所有“删除历史 / 清除上下文 / 忘记”的入口统一到同一个派生上下文失效钩子；新增按文本遗忘（改 notes/摘要/notebook + 抑制规则）；上下文重置不丢“未回复的用户消息”（重置摘要或至少保留最近未回复用户消息）；补保留期清理。
- **官方源码依据**：
  - `packages/local-runtime-v2/src/service/memory-system/orchestration/governance-service.ts:39,335,416,496,519,559,603,635`（`MemoryGovernanceService.forgetContent/forgetSession/resetScope/resetScopeByKey/excludeSession/onSessionDeleted/applyRetention`）
  - `.../memory-system/adapters/runtime-bridge.ts:117`（`createMemorySessionDeletionHook`）
  - `.../service/bunny/memory/format.ts:236`（`parseForgotten`）、`memory.service.ts:82`（lint 处理 forget）
  - `.../segment/coordinator/reset.ts:32,37,53,78,89-176,178`（`SegmentContextReset.reset`、`composeHeader`）；`.../coordinator-text/segment-compaction.ts:319-339`（`contextResetSessions`）
  - `.../runtime/emergency/context-reset.ts:20,24,34,49,119`；`segment/coordinator/manual.ts:21`、`coordinator.ts:244`
- **移动端现状**：`createContextStore.invalidateHistory`（`bunny-context-store.mjs:108`）清 summaries/notes/checkpoints 与 child 表、generation+1；`bunny-notes.mjs` 的 `wasForgotten`/`change` 有文本指纹抑制；`'fresh'` 操作在 `bunny-preview.mjs:779,1745-1758` 调 invalidateHistory 并清 briefs/焦点；无按文本遗忘 API、无保留期清理、重置无“未回复消息”说明。T07 已证明 invalidateHistory 本身与候选消失、curated notes 保留、延迟提交 conflict。
- **建议修改文件**：`bunny-preview.mjs`（所有删除/重置入口改调统一钩子；重置写说明）、`bunny-context-store.mjs`（补 reset/summary 迁移）、`bunny-notes.mjs`（按文本遗忘入口与抑制规则表）、`bunny-maintenance.mjs`（保留期定时）、`bunny-history-directory.mjs`（策略联动）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-forget.mjs`（按文本/按会话遗忘与抑制规则）。
- **前置依赖**：无（与 BL-P1-02 记忆改造共享 notes/摘要存储）。
- **禁止破坏的现有行为**：T07 的 curated `bunny_mobile_notes` 不被误删、旧 generation 延迟提交返回 `conflict`、来源删除后候选消失；T15 的 checkpoint 自愈；删除历史后不能从旧摘要“回魂”。
- **自动化验收测试**：新增 `t23-forget-reset.mjs`：按文本遗忘后 notes/摘要相关句不再注入且后续扫描不重新提取；重置写包含未回复用户消息的说明且新一段可读到；遍历`bunny-preview.mjs` 删除入口（用搜索确认调用点）至少覆盖两个入口；保留期到期条目不注入但保留历史。
- **人工验收步骤**：Preview 发一条消息让模型未回复即重置，看到新会话模型仍知道用户刚说的话；删除历史后让维护扫描，确认被删来源的候选不再出现。
- **适合开发 Agent**：`Coder`（Node.js / 数据治理方向）。

---

## 3. P1 任务卡

### BL-P1-01 工作账本服务（working-state）与工具契约对齐

- **唯一编号**：BL-P1-01
- **开发目标**：把移动端 `work_ledger` 升级为官方语义的账本：条目 kind `correction/constraint/open_question/context_gap`（context_gap 必须 `space:<id>`）；`scope` 默认 global；status `active/superseded/done` 与 `closedAtMs`；update = add + supersedes；关闭后 7 天内仍向交接头注入；ever-expiring（`expires_at`）；提供 `list`/关闭动作；写入/关闭与压缩 delta 共用同一账本；明确“关闭长期记忆只停 memory、不停工作账本”或按产品决定显式声明。
- **官方源码依据**：`packages/local-runtime-v2/src/service/working-state/{contracts.ts:6-31,40-172; working-state.service.ts:89,137,166,216,243,263,291,300,312,327,429,458; render.ts:35,43,74,97,123,195; compactor-delta.ts:100,137,284; working-state.tool.ts:16,137}`；`coordinator-text/state-block.ts:16-18,225-351,359-366`；`packages/local-runtime-v2/src/service/agent/builtin/round-budget.ts:70,98-103`（仅 add/update/close 免轮）。
- **移动端现状**：`bunny-context-store.mjs:7-13,73-85,250,269-360`（`NOTE_KINDS` 无 context_gap、无 scope、无 7 天关闭期）；`bunny-notes.mjs:9-23,37-45,116-160`（`work_ledger` save/delete，每次审批，key≤32、text≤160、≤12 条）；`bunny-chief-state.mjs:9-35`（状态块 JSON）。T08 已验证 `ledger_delta` add/update/close 与来源合并。
- **建议修改文件**：`bunny-context-store.mjs`（notes 表迁移：scope/closed_at_ms/expires_at/status/supersedes；保持旧列兼容）、`bunny-context-compaction.mjs`（parseLedgerBlock 与交接头注入）、`bunny-notes.mjs`（工具契约与兼容映射）、`bunny-chief-state.mjs`、`bunny-actions.mjs`（工具面与权限/审批）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-working-state.mjs`（账本服务与 delta 适配；可复用官方 `contracts/entries/render` 纯逻辑）。
- **前置依赖**：BL-P0-04（交接头 7 天关闭期注入与 scope 解析）。
- **禁止破坏的现有行为**：T08 的 add/update/close 与 `buildContextBlock`；T06 的偏好审批与碎片抑制；T07 的 curated notes 保留；旧 `work_ledger` 调用需兼容至少 6 个月（save→add/update，delete→close(withdrawn)）。
- **自动化验收测试**：新增 `t24-working-state.mjs`：kind/scope 校验（context_gap 无 space 拒绝）；close 后 7 天内仍注入、过期不注入；`expires_at` 到期不注入；update 产生 supersedes 且保留 kind/scope；仅 add/update/close 免回合计数；旧工具映射兼容。
- **人工验收步骤**：Preview 让模型 add 一条约束、关闭、再压缩；确认交接头在 7 天内仍显示；设置中关闭 memory 开关时确认账本行为与文案一致。
- **适合开发 Agent**：`Coder`（Node.js / SQLite 数据模型）。

### BL-P1-02 长期记忆整理、注入格式与开关语义

- **唯一编号**：BL-P1-02
- **开发目标**：为移动端 notes 增加官方式后台模型整理（空闲触发 capture/lint，游标推进以成功发布为准）与 `remember` 工具（add/update/forget），保留审批模式作为可选隐私设置；记忆注入改为人类可读 Markdown（超 5000 tokens 先淘汰旧/低价值条目）；明确 Memory V2 暂不整包移植的决策。
- **官方源码依据**：`packages/local-runtime-v2/src/service/bunny/memory/memory.service.ts:49,65,73,82,140,195,259,336`、`triggers.ts:6-9,60,74-90,113-115,151`、`remember.tool.ts:7`、`format.ts:23,63`；`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts:15,28`（`renderBunnyMemorySections`）；`packages/config/src/bunny-config.ts:482-491`（`isBunnyMemoryEnabledInConfig`）；Memory V2 边界：`packages/config/src/memory-config.ts:112-137`、`packages/config/src/config.ts:1822-1829`（默认 `memory.enabled:false`）。
- **移动端现状**：`bunny-notes.mjs`（`createBunnyNotes.propose/commit/change`、`context`、`prepareMemory`）、`bunny-maintenance.mjs:4,77`（idle 30 min 的 `sweep`，正则 `preference()` + 可选 semantic 分类，全部需审批）、`bunny-preferences.mjs`（`preference/meaning/topic/matches`）。T06 已验证分类、冲突替换、指纹抑制。
- **建议修改文件**：`bunny-notes.mjs`、`bunny-maintenance.mjs`、`bunny-actions.mjs`（工具面）、`bunny-preview.mjs`（设置项与后台任务接线）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-memory-lint.mjs`（后台整理/游标）；如选择引入官方 Memory V2，则另建独立目录与迁移，不混入主表。
- **前置依赖**：BL-P1-01（账本/记忆开关语义统一）。
- **禁止破坏的现有行为**：T06 的窄分类与审批替换、指纹抑制；T07 的删除/遗忘清理；关闭记忆后不产生无人批准的新长期条目（除非用户显式开启自动模式）。
- **自动化验收测试**：新增 `t25-memory-lint.mjs`：空闲触发只处理游标后消息；成功发布才推进游标；失败可重试不丢消息；Markdown 注入总量超 5000 tokens 截断规则；`remember` add/update/forget 语义与 `forgotten` 抑制；审批模式下候选仍待批。
- **人工验收步骤**：Preview 与合成模型对话后触发空闲（可用可调时钟/harness 调小 idle）；确认候选/整理结果按设置出现；关闭记忆后不再新增。
- **适合开发 Agent**：`Coder`（Node.js / 记忆子系统），先由 `General` 复核 Memory V2 取舍。

### BL-P1-03 Assignment 工具契约与任务报告字段

- **唯一编号**：BL-P1-03
- **开发目标**：补齐官方 `assignment_create` 契约（`title/content/user_words/done_when{text,check}` 必填语义；`assignment_send` 的 reason/next_turn/attachments；`send_to_user` 的 `quote_question`）；任务报告补发起者原话、完成标准、交付物与证据分组；唤醒标签统一（7 类 wake reason 写隐藏消息，报告唤醒带 `task_report` 标签）；工具面把 `review_of` 与 `auto_review/auto_rework` 显式隔离，默认与官方一致（verdictGate 关闭时不在默认工具面/拒绝）。
- **官方源码依据**：`packages/agent-tools/src/desktop/local-assignment-tools.ts:79,108,122,131-135,506,558-563`；`packages/local-runtime-v2/src/service/coordinator-text/events.ts:85-141`（`renderTaskReport`、`reportFiles`）；`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts:92-93,225,725,756-788,848-863,889-897,930-969`；`packages/harness/src/agent-host/preparation/turn-wake-reasons.ts:16-42,46-72,75-93,176-182,200-213,225-237`；`packages/config/src/bunny-config.ts:499-527`；`packages/local-runtime-v2/src/service/assignment/verdict/verdict-gate.ts:67-78,112-130`。
- **移动端现状**：`bunny-chief.mjs:20-42,49-160`（`chiefTools`、`invoke`；`assignment_create` `:28-30` 单 `prompt` 必填，无 `title/content/user_words`、`done_when` 仅字符串数组、`send_to_user` `:22-23` 无 quote、`review_of` 分支 `:108-122`、`assignment_summary` gate `:133-141`）；`bunny-assignments.mjs:88-200,328-400`；`bunny-task-reports.mjs:19-47,133-200,202-233,235-330,511-569`；`bunny-workbench.mjs:10-19,24`。T01–T05 已证明报告/唤醒/复核/追加/恢复现行为正确。
- **建议修改文件**：`bunny-chief.mjs`、`bunny-assignments.mjs`、`bunny-task-reports.mjs`、`bunny-chief-wake.mjs`、`bunny-workbench.mjs`、`bunny-preview.mjs`（wake 路由与报告字段）、`bunny-task-scheduler.mjs`（首消息渲染 userWords/criteria）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-wake-reasons.mjs`（枚举与隐藏消息构造，可移植官方纯函数）。
- **前置依赖**：无；BL-P2-03 处理剩余控制面细节。
- **禁止破坏的现有行为**：T01 的报告写入与一次唤醒；T02 的同组合并（含降级）；T03 的 revise 单次返工、证据哈希、重复拒绝；T04 的 append 幂等/排队/重开；T05 的中断不重放与瞬时恢复去重；旧审批卡 digest/字段兼容（嵌套形态适配必须保持）。
- **自动化验收测试**：新增 `t26-assignment-contract.mjs`：新 schema 必填校验与旧调用兼容；报告输出含 user_words/criteria/deliverables/evidence；`send_to_user` quote 字段；`verdictGate` 关闭时 `review_of` 被拒/不在工具面、开启时两步门；唤醒标签与隐藏消息路由。
- **人工验收步骤**：Preview 发起一个带完成标准的任务，完成后查看报告字段与唤醒消息；切换 verdictGate 开关观察工具面。
- **适合开发 Agent**：`Coder`（Node.js / 任务编排方向）。

### BL-P1-04 系统提示词 / 状态块 / 环境事实 / 目录层

- **唯一编号**：BL-P1-04
- **开发目标**：把系统提示词迁为可版本化分段资产并按官方层序（`<bunny>`/`<principles>`/`<red_lines>`/`<situation>`/`<turn>`/`<methods>`/`<dispatch>`/`<tasks>`/`<results>`/`<replies>`/`<ask_user>`/`<context_md>`/`<memory>`）渲染；状态块从系统提示词移到本轮隐藏消息并支持 full/delta；补 `# Environment` 块（按 Android 能力裁剪）；补 Skills 目录层与子 Agent 目录层（explore/verifier 说明、能力限制、并发与取消语义）。
- **官方源码依据**：`packages/local-runtime-v2/assets/agents/bunny/system-prompt.md:1-630` 与 `runtime-facts.md`；`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts:15-68,77-104`（`renderBunnyHelperAgentSections`、`renderBunnyMemorySections`、`renderBunnyVerdictGateSections`、`bunnyAgentRenderer`）；`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts:34-170`；`environment-prompt-facts.ts:58-78`；`coordinator-text/state-block.ts:1-12,16-22,26-42,53-57,113-215,225-351,359-385`；`local-agent-config-builder.ts:464-495`（`planSkillCatalog`）；`agent-profile.ts:171`（`BUNNY_HELPER_AGENTS`）；`local-turn-tool-authority.ts:236-258`。
- **移动端现状**：`bunny-actions.mjs:580-584,1391-1412`（`systemPromptFor` 三短段英文 + `buildSystem` 片段拼接；`:1393` skill 固定片段；`:1398-1399` helper 固定句；`:1420-1434` 拼接状态 JSON）；`bunny-rounds.mjs:3-17`（`chiefPrompt`）；`bunny-chief-state.mjs:1-37`（8 任务简版 JSON）；`bunny-preview.mjs:582-593`；`bunny-evidence.mjs:118-153,155-175`（helperTool/mainHelpers）；`bunny-workbench.mjs:12-13,30-31`。T18 已验证子任务隔离与 child 限制。
- **建议修改文件**：`bunny-actions.mjs`（`buildSystem` 组装与层序）、`bunny-chief-state.mjs`、`bunny-preview.mjs`、`bunny-evidence.mjs`、`bunny-rounds.mjs`。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-prompt-sections.mjs`（提示词资产加载/渲染）；`dsh-go/runtime/minimax-bot-host/assets/bunny/`（打包的 Markdown 资产，裁剪 Android 能力说明）。
- **前置依赖**：无；BL-P1-03 决定状态块字段；BL-P2-03 决定唤醒行。
- **禁止破坏的现有行为**：T01–T05 的工具面与审批；Android 专有工具描述（phone/browser/skydive/PTC）仍需存在；T18 的子任务不继承父历史；不得把“提示词约束”当作宿主强制校验（安全/权限仍由代码校验）。
- **自动化验收测试**：新增 `t27-prompt-assembly.mjs`：分段渲染顺序与开关（helper/memory/verdict）快照；Environment 块字段来自合成 Android 能力集；state full/delta 分离且 delta 只含变化行；Skill/子 Agent 目录缺省与开启时内容；提示词中不出现凭据/真实路径。
- **人工验收步骤**：Preview 查看实际发送给合成模型的 system 消息与隐藏状态消息；逐段核对是否与资产一致；关闭 helperAgents/记忆开关观察对应段消失。
- **适合开发 Agent**：`Coder`（Node.js / 提示词工程），文本资产由 `General` 复核。

### BL-P1-05 历史聊天搜索：FTS5 + BM25 + 时间衰减

- **唯一编号**：BL-P1-05
- **开发目标**：把线性子串扫描改为 SQLite FTS5 索引检索：每页 8 条、摘要 200 字符、输出预算 3000 tokens；`rankScore = -bm25 * 0.5 ** (ageMs / 30d)`（30 天半衰期）；多词 AND 优先→放宽任一→单字列收窄；支持 since/until/role/task/space 过滤；索引随消息写入与删除同步更新；旧数据启动时回填；无 FTS5 时回退线性扫描（兼容）。
- **官方源码依据**：`packages/local-runtime-v2/src/service/session-system/messages/search-index/{search.ts:71-75,80-92,108-113,136,155,244,303-312; query.ts:49,68; tokenizer.ts:53}`；迁移 `0055` 第 12–38 行（索引表结构）。说明：官方检索是 FTS5+BM25，不使用向量/embedding。
- **移动端现状**：`dsh-go/runtime/minimax-bot-host/bunny-history.mjs` 的 `createBunnyHistory`/`search`/`read`/`terms`/`dateLimit`/`invoke`：无索引表，每页线性回扫 48 行、单次最多 1536 行，子串包含匹配（空格=AND、`OR` 分组、引号短语），无词元/BM25/时间衰减；按时间倒序。本机 Node v22.19.0 的 `node:sqlite` 实测 FTS5 可用。
- **建议修改文件**：`bunny-history.mjs`、`bunny-preview.mjs`（消息写入/删除钩子）、`bunny-history-directory.mjs`（删除时清索引）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-history-index.mjs`（FTS5 建表/回填/查询/降级）。
- **前置依赖**：无；BL-P0-05 删除钩子需同步清索引。
- **禁止破坏的现有行为**：现有 SQL 线性搜索的回退路径与结果上限；`conversation_read` 的只读语义；T07 的删除一致性；不引入外部网络/向量服务。
- **自动化验收测试**：新增 `t28-history-search.mjs`（临时 SQLite 文件）：中文/英文分词行为；时间衰减排序；AND→OR→单字降级；分页 8 条与 3000 token 截断；删除消息后索引同步；缺 FTS5 走回退。测试数据全合成。
- **人工验收步骤**：Preview 写入 200+ 条合成历史后检索一个旧词，确认能命中且已删除消息不再出现；对比旧实现处理 1536 行以外记录的结果。
- **适合开发 Agent**：`Coder`（Node.js / SQLite FTS）。

### BL-P1-06 动态输出上限与思考预算扣减

- **唯一编号**：BL-P1-06
- **开发目标**：每次调用计算 `desired = min(configured, max(min(configured,16384), W−est−2048))`；当 `desired < configured` 且模型为 `anthropic-messages` 且有 reasoning 时，再扣 `thinkingBudgetTokens`（high 16384；xhigh/max→high）；下限 1024；异常路径回退 `maxTokens=1` 并关闭 reasoning；usage 估算可补视觉计价（图片按尺寸/28×28 patch，上限 4784），保留字节估算回退。
- **官方源码依据**：`packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts:11-19,55,91-112,114-140,150-157`（`withLocalDynamicMaxTokens`、`resolveCallBudget`、`thinkingBudgetTokens`、`resolveDynamicMaxTokens`）；`packages/agent-modules/context-manager/src/provider-budget.ts:7-17`；`.../context-manager/src/{usage-anchor.ts:5,59,68-165,346; token-estimator.ts:91-106,279-302,516-523; visual-token-pricing.ts:41-88,118-241}`。
- **移动端现状**：`bunny-context-budget.mjs:165-172,183-215,249-260`（`resolveOutputLimit`、`resolveRequestOutputLimit`、`thinkingReserveForRank`）与 `bunny-actions.mjs:585`（payload 写输出字段）；无 per-call 扣 thinking；附件固定 +4800、无 BPE。T10/T11/T12/T16 已验证窗口收缩、effort 排位/预算、错误码与工具预算。
- **建议修改文件**：`bunny-context-budget.mjs`（新参数 `reasoningBudgetTokens` 与视觉计价函数；旧返回字段与 `outputFloor` 保持兼容）、`bunny-actions.mjs`。
- **建议新增模块**：可并入 `bunny-context-budget.mjs`；视觉计价单独 `bunny-visual-pricing.mjs`（如需要）。
- **前置依赖**：无；与 BL-P2-01（BPE 可选）共享预算接口。
- **禁止破坏的现有行为**：T10/T11/T12/T16 的断言与返回字段；`resolveOutputLimit` 对未知协议的 `bunny_format_unsupported`；`context_window_too_small`；thinking reserve 封顶 16384。
- **自动化验收测试**：新增 `t29-dynamic-output.mjs`：anthropic-messages + 各 effort 排位扣减；非 anthropic 不扣；`desired<configured` 边界；异常回退 1；图片合成尺寸计价与 4784 上限；旧断言回归。
- **人工验收步骤**：用合成请求检查 anthropic 高思考档请求体 `max_tokens` 不超过剩余预算；切换模型/effort 对比。
- **适合开发 Agent**：`Coder`（Node.js 预算/计费方向）。

### BL-P1-07 媒体记忆（描述表 + 检索复用）

- **唯一编号**：BL-P1-07
- **开发目标**：建立媒体描述持久化与检索：压缩边界的 `<media_descriptions>` 写入表（session+message+asset 主键，description/seen/compaction_id）；mmx 审批成功后的描述可 upsert；搜索索引用描述附加到附件行；后续会话可搜到附件内容文字；原始附件失效后仍保留描述；明确的 `seen` 语义避免把已看过的媒体重复提交给模型。
- **官方源码依据**：`packages/local-runtime-v2/src/service/bunny/conversation-search/media-descriptions.ts:30,40,55,92,101,134,151`（`createBunnyMediaDescriptionRepository`）；`.../segment/algorithm/output-parser.ts:196-213`（`parseMediaLine`）；`.../coordinator/commit.ts:364`；`.../segment/algorithm/retention.ts:302-308`；`packages/local-runtime-v2/src/infra/db/bunny-store-migrations.ts` v8 与 `schema/bunny-store.ts:336`。
- **移动端现状**：无描述表与索引；`bunny-mmx.mjs` 的 vision describe/speech transcribe 需审批、结果截断 12000 字并标 untrusted；`bunny-chief-knowledge.mjs` 的 `mediaLookup` 只在当前可见会话扫描最近 100 条已批准且 executed 的 mmx 收据；`bunny-attachments.mjs` 管理 `preview_attachments`。`media_description_search` 工具仅在项目范围检索（`bunny-chief.mjs:24`）。
- **建议修改文件**：`bunny-mmx.mjs`、`bunny-chief-knowledge.mjs`、`bunny-context-compaction.mjs`、`bunny-history.mjs`（搜索附加描述）。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-media-descriptions.mjs`。
- **前置依赖**：BL-P0-04（压缩块）；BL-P1-05（搜索索引附加描述）。
- **禁止破坏的现有行为**：mmx 权限审批与 untrusted 标记；T07 删除历史时清派生描述（若含来源）；不把原始附件字节重复提交模型；不虚构 OCR/未发生的转录。
- **自动化验收测试**：新增 `t30-media-descriptions.mjs`：压缩空块/非空块写入；同 asset 二次压缩按 seen 去重；原始附件删除后描述仍可检索但不可读原图；搜索命中描述行；审批未通过的 mmx 不写描述。
- **人工验收步骤**：Preview 上传合成图片并执行 mmx 描述，压缩后搜索描述关键词；删除原附件后再次搜索仍返回描述（如产品要求保留）。
- **适合开发 Agent**：`Coder`（Node.js / 媒体与存储）。

---

## 4. P2 任务卡

### BL-P2-01 压缩模型选择、共享前缀与可选 BPE 估算

- **唯一编号**：BL-P2-01
- **开发目标**：增加压缩模型配置（mode：off / cache_expired / always；专用模型；requestShape：shared_prefix / isolated；TTL 默认 3600 秒）；`cache_expired` 只在请求已隔离或缓存已冷时用专用模型；共享前缀形态把协议作为最后一条控制消息而不是 system；保留 120 秒超时与 `reply_limit` 回退；评估引入 BPE 估算（`gpt-tokenizer` `o200k_base`，≤4096 字符且符号段 ≤256，超界回退字节上界），保留现有字节估算作降级。
- **官方源码依据**：`packages/config/src/compaction-config.ts:7-42`；`packages/config/src/config.ts:1880,2256`；`packages/harness/src/agent-host/compaction/model/compaction-model-selection.ts:64-136`；`.../compaction-model-source.ts:30,108`；`.../compaction-model-transport.ts:18`；`.../host-compaction-model-wiring.ts:38`；`packages/agent-modules/context-manager/src/token-estimator.ts:91-106,279-302,516-523`。
- **移动端现状**：`bunny-preview.mjs:470-517`（`requestSummary` 用当前模型、正常压缩 effort none）；`bunny-context-compaction.mjs:26-37,46-55,602-695`；`bunny-chief-policy.mjs:28,53`；无专用压缩模型/requestShape/缓存诊断；无 BPE。T16 已验证工具目录预算。
- **建议修改文件**：`bunny-preview.mjs`（设置读取与 `requestSummary` 选择）、`bunny-context-compaction.mjs`（请求形态）、`bunny-context-budget.mjs`（估算器接口）、设置 UI 模型层。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-token-estimator.mjs`（可选 BPE + 回退；若引入依赖需评估包体/许可）。
- **前置依赖**：BL-P0-04（协议/请求形态）；BL-P1-06（预算接口）。
- **禁止破坏的现有行为**：T08/T09/T14/T15 压缩全流程；T12 的不可行回退；不支持的协议路径；摘要模型失败/超时仍回退。
- **自动化验收测试**：新增 `t31-compaction-model.mjs`：三种 mode 的模型选择；`cache_expired` 冷/热行为；shared_prefix 请求体形态（协议不在 system）；off 时回退当前模型；BPE 可选开关与字节回退一致性。
- **人工验收步骤**：Preview 设置专用压缩模型（合成端点）观察请求与计费日志；切换 requestShape 比较缓存命中（若 provider 日志可得，否则用本地桩记录）。
- **适合开发 Agent**：`Coder`（Node.js / 成本与配置）。

### BL-P2-02 Space / 项目简报镜像与记忆存储迁移治理

- **唯一编号**：BL-P2-02
- **开发目标**：保留移动端 SQLite 简报，同时把空间简报镜像到官方空间目录的 `context.md`（两库互通），或在文档/设置中显式声明“移动端简报为移动专属投影”；为自研表补版本化迁移/备份清单；评估把自研记忆/账本表迁到 `bunny.sqlite` 或继续留主库的取舍；登记移动端打包的官方模块范围与版本（M-G11），避免升级 pin 时遗漏。
- **官方源码依据**：`packages/local-runtime-v2/src/service/bunny/space-tidy.service.ts`（`afterLint` 调用，内部部分 UNKNOWN——见 08 号文档）、`service/bunny/memory/triggers.ts:27,90`；`packages/local-runtime-v2/src/infra/db/bunny-store-open.ts:74,79,191,274`；`bunny-store-migrations.ts` v1/v7/v13/v20；`service/bunny/memory/disk-layout.ts:16-42`；`memory-system/adapters/file-store.ts`；`migrate.ts:44-90`。
- **移动端现状**：`bunny-briefs.mjs`、`bunny-brief-rank.mjs`、`bunny-event-digest.mjs`（`bunny_mobile_briefs` 存 7 段）；空间由官方 787f87a `workline.service`（bundle）管理（`bunny-store-session.mjs:18,243-269`）；自研 notes/context/briefs 表都在主库 `runtime-state.sqlite`，模块内 `CREATE TABLE IF NOT EXISTS` 幂等 DDL 无版本表。
- **建议修改文件**：`bunny-briefs.mjs`、`bunny-brief-rank.mjs`、`bunny-store-session.mjs`、`bunny-notes.mjs`、`bunny-context-store.mjs`、打包清单。
- **建议新增模块**：`dsh-go/runtime/minimax-bot-host/bunny-space-context-sync.mjs`（如选镜像路线）；迁移登记模块。
- **前置依赖**：无；M-G09 的 space-tidy 内部行为需先补读（当前 UNKNOWN）。
- **禁止破坏的现有行为**：T06/T07 的 notes/context 数据；`bunny-store-session` 对官方空间表的读写；删除/重置时的 briefs.reset；不得改官方迁移文件本身。
- **自动化验收测试**：新增 `t32-space-context-sync.mjs`（如镜像）：合成空间 + 简报后校验 `context.md` 写入与回读一致、冲突不覆盖；迁移测试：旧库打开自动加列且旧数据可读；备份清单覆盖所有自研表。
- **人工验收步骤**：Preview 建一个空间与简报，查看空间目录文件；把 `bunny.sqlite` 与主库分别备份/恢复验证不丢数据。
- **适合开发 Agent**：`Coder`（Node.js / 存储与迁移），`General` 补读 space-tidy。

### BL-P2-03 控制面契约细节：wake、verdict gate 默认、回合预算、并发槽位、定时工具

- **唯一编号**：BL-P2-03
- **开发目标**：统一 7 类 wake reason 与 `wakeReasonsAllowSilence` 语义（隐藏行写规范历史）；`verdictGate` 默认关、关闭时 `review_of` 拒绝且不在工具面，开启保持两步门（claim→summary），自动复核/返工为显式扩展默认关闭；回合预算与官方一致（仅账本 add/update/close 豁免；run_code 计数按官方方式）；并发槽位语义对齐（官方 20 槽；Android 可按资源设更低默认，但等待审批/输入/复核/失败/停止不占槽、排队顺序一致）；定时工具字段与 `self_reminder` 审批流差异登记。
- **官方源码依据**：`packages/harness/src/agent-host/preparation/turn-wake-reasons.ts:16-42,46-72,75-93,176-182,200-213,225-237`；`packages/config/src/bunny-config.ts:499-527`；`packages/local-runtime-v2/src/service/agent/builtin/round-budget.ts:70,98-103`；`packages/local-runtime-v2/src/service/assignment/contracts.ts:64`；`assignment/orchestration/assignment-queue.ts:30-45,95-115`；`prompt-snapshots/bunny-main-conversation.md:1555-1872`（cron/self_reminder 工具定义）。
- **移动端现状**：`bunny-preview.mjs:1057`（cron 用 `<wake reasons="cron" />`）；`bunny-chief-wake.mjs:8-70`；`bunny-task-reports.mjs:511-569`（摘要队列）；`bunny-chief-autonomy.mjs:10-43,66-69`；`bunny-workbench.mjs:8-26,37-48,78-79`（默认 2 槽、校验 0/2/3）；`bunny-task-scheduler.mjs:389-430`；`bunny-chief.mjs:20-42,49-160`（review_of/claim/summary 门控）；`bunny-cron-tools.mjs:19-22`（kind reminder/task 与本地通知）。T01–T03 已证明现报告/复核路径行为。
- **建议修改文件**：`bunny-chief-wake.mjs`、`bunny-task-reports.mjs`、`bunny-preview.mjs`、`bunny-chief-autonomy.mjs`、`bunny-workbench.mjs`、`bunny-task-scheduler.mjs`、`bunny-actions.mjs`（工具面/回合计数）、`bunny-cron-tools.mjs`。
- **建议新增模块**：`bunny-wake-reasons.mjs`（与 BL-P1-03 共用）。
- **前置依赖**：BL-P1-03（报告字段与 wake 标签）。
- **禁止破坏的现有行为**：T01–T05 的调度/报告/复核/恢复；T04 的排队与重开；Android 本地通知与审批卡；默认 2 槽的 Android 资源限制若保留必须在配置中说明，不得悄悄降低官方语义。
- **自动化验收测试**：新增 `t33-control-plane.mjs`：7 类 wake reason 渲染与 silence 允许表；verdictGate 关/开行为矩阵；回合计数豁免（仅账本 add/update/close 免）；槽位占用/释放顺序；cron/self_reminder 字段与审批流。
- **人工验收步骤**：Preview 依次触发 cron、报告、复核三类唤醒，检查消息与通知；用 4 个合成任务观察排队与槽位。
- **适合开发 Agent**：`Coder`（Node.js / 编排控制面）。

### BL-P2-04 把 Stage 4 行为测试纳入常规回归

- **唯一编号**：BL-P2-04
- **开发目标**：把 `dsh-go/tooling/bunny-reliability/v3/tests/` 的 T01–T18（以及后续 t19–t33）作为常设回归：提供统一的串行运行脚本（`node --test --test-concurrency=1`）、在既有 Node 回归清单中登记、对时间敏感的 T15（真实子进程 SIGKILL）设置稳定超时、避免依赖真实模型/网络/凭据；为新增测试保持“文件头七项说明”规范。
- **官方源码依据**：不适用（测试基础设施任务）。参考 `13-BEHAVIOR-TESTS.md` 与 `TESTS.md`。
- **移动端现状**：v3 测试位于 `dsh-go/tooling/bunny-reliability/v3/tests/`，20 个文件（`_lib`、`_scheduler-world`、t01–t18），33 个用例全部通过；尚未登记到全仓回归入口（本审计禁止改现有测试/CI）。
- **建议修改文件**：后续开发分支的测试运行脚本/清单（本任务卡不授权在本审计分支修改）。
- **建议新增模块**：`dsh-go/tooling/bunny-reliability/v3/run-tests.sh`（可选，执行 18 个文件并输出 `TOTAL pass/fail`）。
- **前置依赖**：无；需先确认 Node 版本 ≥22.19 且 `node:sqlite` 可用（低版本直接失败）。
- **禁止破坏的现有行为**：不改 V1/V2 测试；不改既有测试夹具来源（`_scheduler-world.mjs` 已声明为夹具，不代表官方运行时）；测试不读取真实用户数据。
- **自动化验收测试**：在干净 worktree 上跑完 18 个 T 文件，期望 33 pass / 0 fail；重复运行 2 次结果一致；单文件独立运行通过。
- **人工验收步骤**：按 `TESTS.md` 的命令复跑并核对输出；检查没有生成大于 10 MB 的临时文件残留。
- **适合开发 Agent**：`Verifier`（测试工程），`Coder` 协助脚本。

---

## 5. 不建议做的“对齐”

- 不要把官方 Memory V2 整包搬进主库：官方 main 默认 `memory.enabled:false`，且本审计未找到 `initializeMemorySystem`/`loadSummaryForNewTurn` 的应用层调用者（`05-MEMORY-ARCHITECTURE.md`/M-G02）；整包会引入大量未接线代码与破坏性迁移。
- 不要删除移动端扩展能力（`depends_on`/waiting plan/`assignment_replan`/`session_send`/`media_description_search`/虚拟文件/交付物/`run_code`/browser/phone/`mmx`/`ubuntu_*`/审批卡）：它们在 04 号文档 §3 登记为扩展或 `MOBILE_ADAPTED`，不是缺陷。
- 不要为了“与官方一致”把 `verdictGate` 默认打开或默认开启自动返工：官方默认关；移动端扩展应显式隔离。
- 不要把演示/夹具测试写成官方实测：官方 TS 在沙箱内仍为 STATIC；新增测试必须沿用 `13-BEHAVIOR-TESTS.md` 的证据等级口径。
- 不要改 `upstream-runtime-pin.mjs`、现有测试、GitHub Actions、`docs/HANDOFF.md` 或 Roadmap 来“顺手对齐”。
