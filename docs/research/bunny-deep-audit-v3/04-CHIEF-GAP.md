# 04 Chief 差异报告（官方 83d6ef82 vs 移动端 bf0c346 · Bunny Preview 自研栈）

审计日期：2026-12-26（UTC）/ 2026-12-27（Asia/Shanghai）。

## 0. 基线与证据说明

| 版本来源 | 仓库 / 版本 | SHA | 日期 | 本报告中的用法 |
|---|---|---|---|---|
| 官方最新 main（简称“官方”） | MiniMax-AI/minimax-code / main | `83d6ef829e74471eef2ab0adfac9fad361c71967` | 2026-12-18T09:00:05Z | 所有“官方仓库 SHA / 官方源码路径 / 官方行号”均指此 SHA（快照 `/workspace/v3-src/official/minimax-code-83d6ef82…`） |
| 官方最新 release | MiniMax-AI/minimax-code | `v0.8.5`（tag commit 未解析） | 2026-12-07T17:36:05Z | 本报告不引用 release 源码（commit UNKNOWN） |
| 移动端产品运行时 fork 钉点 | mcode-webui/minimax-code | `97818b2890b4acae1c6bd1200a226ff506680628` | 2026-10-31T15:27:15Z | 只用于“该钉点不含 Bunny”这一事实（见 C-G19） |
| 移动端 Bunny Preview 所钉官方版本 | MiniMax-AI/minimax-code | `787f87af8420e55fb7f3c51e254db696e6eb3ab2` | 2026-12-12T12:49:07Z | 移动端注释声称对照该 pin；本报告不把它当作 83d6 的行为 |
| 移动端自研宿主 / Preview 代码（简称“移动端”） | Wzdhehe/minimax-bot-android / feat/t-plugins | `bf0c346062fe278a0be7203ca86ef613ccc5e0c8` | 2026-12-26T08:13:51Z | 所有“移动端仓库 SHA / 移动端源码路径 / 行号”均指此 SHA（工作树 `/workspace/v3-work`） |

- 证据等级：本阶段全部为 `STATIC`（官方源码静态阅读 + 移动端源码静态阅读）。没有执行官方模块（缺 workspace 构建/依赖，见 01 §7），也没有执行移动端模块；第四阶段 T01–T18 才会补行为实测。下文不再逐条重复“官方静态”说明，仅在每条“证据等级”字段标注。
- 移动端“Chief 行为”指 **Bunny Preview 自研栈**：`dsh-go/tooling/android-node-probe/bunny-*.mjs` 与 `dsh-go/runtime/minimax-bot-host/bunny-*.mjs`。产品 fork 钉点 97818b2 没有任何 bunny 文件（C-G19）。
- 行号均已在上述快照中人工核对；官方快照内路径写作 `packages/...`（前缀 `/workspace/v3-src/official/minimax-code-83d6ef829e74471eef2ab0adfac9fad361c71967/`），移动端路径以仓库根为前缀。
- 状态枚举：`ALIGNED | PARTIAL | DIFFERENT | MISSING | MOBILE_ADAPTED | UNKNOWN`。
- 证据等级枚举：`EXECUTED_BOTH | EXECUTED_MOBILE | STATIC | INFERRED | BLOCKED`。

## 1. 差异一览

| 编号 | 主题 | 状态 | 证据等级 | 一句话结论 |
|---|---|---|---|---|
| C-G01 | 系统提示词静态结构与体量 | DIFFERENT | STATIC | 官方是 630 行分段资产 + runtime-facts；移动端是 3 段短英文硬编码 + 拼接片段 |
| C-G02 | 状态块结构与注入位置 | DIFFERENT | STATIC | 官方多分片状态块写入规范历史隐藏消息；移动端 8 任务简版 JSON 拼进系统提示词 |
| C-G03 | 环境事实块 | MISSING | STATIC | 移动端系统提示词没有 `# Environment` 段 |
| C-G04 | 记忆块与记忆子系统边界 | PARTIAL | STATIC | 双方默认关；官方有文件记忆子系统与 `remember`，移动端是单文档 notes 表 + 审批卡 |
| C-G05 | 工作账本结构与注入 | PARTIAL | STATIC | 官方是独立 working-state 子系统 + 状态块段；移动端是 notes 里的约束/纠正条目 + JSON 注入 |
| C-G06 | Skills 目录层 | PARTIAL | STATIC | 双方有 skill 机制；官方有 `planSkillCatalog` 目录层，移动端只有固定提示片段 |
| C-G07 | 子 Agent 目录层 | MISSING | STATIC | 移动端没有 `subagentCatalog` 层，只有固定 helper 提示句 |
| C-G08 | 唤醒标签与唤醒路由 | DIFFERENT | STATIC | 官方 7 类 wake reason 写隐藏行；移动端只有 cron 用 `<wake reasons="cron" />`，报告唤醒走自研 summary 队列 |
| C-G09 | 主对话工具名册 | DIFFERENT | STATIC | 官方 39 个桌面工具；移动端另有一套虚拟文件/交付物/浏览器/手机/run_code 等工具 |
| C-G10 | 工具可见性门控与 PTC/MCP 目录 | PARTIAL | STATIC | 双方都有门控；官方按角色权威表裁剪，移动端按 roles/requires/grant 过滤 |
| C-G11 | 并发上限与排队 | DIFFERENT | STATIC | 官方 20 槽；移动端默认 2 槽（0/2/3），另有 child_limit 4 |
| C-G12 | 任务报告格式与字段 | DIFFERENT | STATIC | 官方报告含用户原话/完成标准/交付物与证据分组；移动端缺这些字段 |
| C-G13 | Verdict 门与自动复核/返工 | DIFFERENT | STATIC | 官方 `verdictGate` 默认关且关闭时拒绝 `review_of`；移动端默认即可用 review_of + auto_review/auto_rework 开关 |
| C-G14 | 回合预算计数与豁免 | PARTIAL | STATIC | 都是 6 轮 3/4/6 提示；豁免清单与 run_code 计数方式不同 |
| C-G15 | 定时任务与 self_reminder | PARTIAL | STATIC | 同名 5 个工具；字段与审批流不同（移动端 `kind`、审批卡、本地通知） |
| C-G16 | assignment 工具参数契约 | DIFFERENT | STATIC | 官方 `title/content/user_words/done_when{text,check}` 必填；移动端 `prompt` 单字段必填 |
| C-G17 | 任务依赖 / waiting plan / replan | DIFFERENT | STATIC | 移动端新增依赖图与等待计划；官方 83d6 无对应工具/字段 |
| C-G18 | `send_to_user` 缺 `quote_question` | DIFFERENT | STATIC | 官方有引用当前问题标志；移动端参数无此项 |
| C-G19 | Bunny 运行时来源与产品路由 | DIFFERENT | STATIC | 产品 fork 钉点无 Bunny；Preview 用自研栈并钉 787f87a；官方 83d6 栈未被产品入口直接使用 |

---

## 2. 逐条差异（统一格式）

### C-G01 系统提示词静态结构与体量

- 编号：C-G01
- 模块：Chief / Prompt Assembly
- 功能名称：系统提示词静态资产、条件渲染与体量
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/assets/agents/bunny/system-prompt.md`、`packages/local-runtime-v2/assets/agents/bunny/runtime-facts.md`、`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts`、`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts`
- 官方函数：`bunnyAgentRenderer.renderParts`（`bunny-prompt.ts:77-104`）、`renderBunnyHelperAgentSections`（:15）、`renderBunnyMemorySections`（:28）、`renderBunnyVerdictGateSections`（:44）、`composeSystemPromptSections`（`compose-system-prompt.ts:40`）
- 官方代码行号：`bunny-prompt.ts:15-68,77-104`；`compose-system-prompt.ts:34-170`；`system-prompt.md:1-630`（段表：`<bunny>` 1-9、`<principles>` 11-45、`<red_lines>` 47-65、`<situation>` 67-132、`<turn>` 134-177、`<methods>` 179-189、`<dispatch>` 191-297、`<tasks>` 299-332、`<results>` 334-381、`<replies>` 383-528、`<ask_user>` 530-553、`<context_md>` 555-577、`<memory>` 579-630）；快照系统提示词 33-648 行，runtime-facts 649-658 行
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-rounds.mjs`
- 移动端函数：`systemPromptFor(agent)`（`bunny-actions.mjs:580-584`）、`buildSystem`（`bunny-actions.mjs:1391-1412`）、`chiefPrompt`（`bunny-rounds.mjs:3-17`）
- 移动端代码行号：`bunny-actions.mjs:580-584,1391-1412`；`bunny-rounds.mjs:3-17`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：Bunny 提示词是独立 plain-text 资产（630 行、13 个 XML 风格段落），由 `bunnyAgentRenderer` 拼接 `runtime-facts.md`，并按三个配置开关解析 `{if helper_agents}` / `{if memory}` / `{if verdict_gate}` 与 `{memory_policy}` / `{verdict_discipline}` 占位；不叠加 persona/共享 base 层（`standalone: true`）。段落覆盖身份、原则、红线、对象语义、回合与唤醒路由、调查预算、派工规则、任务续做/接手、结果核对、汇报写作、问卷、context.md、记忆路由。
- 移动端实际行为：三段角色提示词为内联英文单段（assistant/task/worker，`bunny-actions.mjs:580-584`），主对话再拼接固定英文 `chiefPrompt`（18 行，`bunny-rounds.mjs:3-17`）、若干条件片段（PTC/skills/ubuntu/helper/skydive/browser/phone/history/web/notes/child notice）与动态状态块（C-G02）。没有分节的身份/原则/红线/派工/任务/结果/汇报/问卷/context_md/记忆规则资产，也没有按 `helperAgents/memory/verdictGate` 条件渲染的提示词段。
- 用户可感知影响：主助手在派工拆分、追加/接手/停止选择、报告落款与汇报格式、问卷时机、记忆与账本路由上的行为更依赖模型自由发挥；多轮与多任务场景下规则遵从度与输出结构一致性较弱，且提示词被硬编码无法随配置开关变化。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-chief.mjs`、`test-bunny-chief-mobile.mjs`、`test-bunny-chief-v2.mjs`、`test-bunny-preview-ask.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T01（主动汇报行为）与 T05（失败恢复）中补充系统提示词片段断言；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（`systemPromptFor`、`buildSystem`）；新增提示词资产目录（建议名为 `bunny-prompt-assets/`，由打包脚本纳入 `system-prompt.md`、`runtime-facts.md`、`verdict-discipline.md` 等）与渲染模块。
- 建议实现方式：把静态提示词迁为可版本化资产并分段渲染（helper/memory/verdict 开关按官方结构对齐），保留 Android 专有段（phone/browser/skydive/ubuntu/PTC）作为追加层；不改变现有工具描述。
- 依赖模块：配置读取（workbench/bunny config）、工具可见性门控（C-G10）、状态块（C-G02）。
- 验收标准：同一配置下渲染结果稳定可快照；开关关闭时对应段与占位不出现；提示词令牌数随资产更新可测量；`systemPromptFor` 的既有测试断言更新后全通过。

### C-G02 状态块结构与注入位置

- 编号：C-G02
- 模块：Chief / Runtime State
- 功能名称：`<mcode-state>` 状态投影、full/delta 与注入位置
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/coordinator-text/state-block.ts`、`packages/local-runtime-v2/src/service/coordinator-text/initialize.ts`、`packages/harness/src/agent-host/execution/turn-state-layer/state-delta-message.ts`、`packages/local-runtime-v2/src/service/assignment/orchestration/snapshot.service.ts`
- 官方函数：`stateTimeLine`（:53）、`stateUnreadableLine`（:45）、`recentProjectLine`（:96）、`taskRow`（:116）、`taskCountLine`（:174）、`contextRevisionLine`（:204）、`ledgerDeltaLine`（:344）、`memoryInjectionLine`（:370）
- 官方代码行号：`state-block.ts:1-12,16-22,26-42,53-57,113-215,225-351,359-385`；`snapshot.service.ts:138`（首轮/压缩后 full，其余 delta）；`turn-wake-reasons.ts:204-213`（隐藏 wake 行同层机制）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-chief-state.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs`
- 移动端函数：`coordinatorState().prepare`（`bunny-chief-state.mjs:9-35`）、`run.snapshot`（`bunny-preview.mjs:582-593`）、`buildSystem`（`bunny-actions.mjs:1391-1412`）、`plannedSystem` 拼接（`bunny-actions.mjs:1420-1434`）
- 移动端代码行号：`bunny-chief-state.mjs:1-37`；`bunny-actions.mjs:1420-1434`；`bunny-preview.mjs:582-593`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：每轮由宿主生成状态分片（`STATE_SECTIONS`：任务/近期约定等；另有时间行、事项、事项简报、近期项目、面板、空间概览、未读占位）。首轮或压缩后写 full，其余写 delta；任何分片读失败写固定占位（`STATE_UNREADABLE_LINE` 26-42），超时写“状态可能滞后”（:21）。状态块作为**规范历史里的隐藏消息**随本轮用户输入写入（与唤醒行同一层），系统提示词保持稳定可缓存；记忆块是独立例外，位于系统提示词末尾并由文件变更驱动重建（:1-12）。
- 移动端实际行为：`coordinatorState().prepare` 仅在进程内保存基线，按 `scope/generation/model` 判断 full/delta；输出 JSON 行：首行 `{briefRevision,ledgerRevision,autoWake,autoReview,taskCount,truncated}`，随后最多 8 条 `{id,state}`，末行提示“Task list changed” 仅在成员变化时出现。状态块被拼到**系统提示词末尾**（`plannedSystem = buildSystem()+reminders+(snapshot?.text??'')+notices`），不是历史隐藏消息；没有时间行、任务标题/停止/结案原因、账本内容、事项/简报、项目、读失败占位；restart/switch/compaction 通过 `reset()` 丢基线并以 full 重发（`bunny-chief-state.mjs:2-3,9-12`）。
- 用户可感知影响：主助手每轮看到的状态信息更少（只有 id+state 与两个 revision），任务标题、停止原因、账本与事项变化需额外工具调用才能看到；状态块拼在系统提示词后，每次变化都会改变请求前缀，削弱 prompt cache 命中；重启/切换/压缩后可能重复发 full 或丢失变化行。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-chief-mobile.mjs`、`test-bunny-chief-runtime.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T08（工作账本增量更新）与 T01（主动汇报）中补充状态块断言；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-chief-state.mjs`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（`plannedSystem` 拼接处）；`dsh-go/tooling/android-node-probe/bunny-preview.mjs`（`run.snapshot`）；历史消息写入层（把状态块作为隐藏消息注入，需与 Preview 消息存储对接）。
- 建议实现方式：扩展投影字段（时间、任务行标签、账本/事项/简报/项目分片、读失败占位）；把状态块从系统提示词移到本轮隐藏消息；full/delta 基线持久化到上下文存储以支持进程重启续用。
- 依赖模块：`bunny-task-scheduler` 的 `listTasks`、`bunny-briefs`、`bunny-notes`、`bunny-context-store`、Preview 消息历史。
- 验收标准：首轮/full 与后续/delta 内容稳定；状态变化只影响隐藏消息而不改动系统提示词哈希；重启后不丢变化；读失败有占位文本；8 条上限/截断标志与现有测试兼容。

### C-G03 环境事实块

- 编号：C-G03
- 模块：Chief / Prompt Assembly
- 功能名称：`# Environment` 环境事实注入
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/environment-prompt-facts.ts`、`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts`、`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`
- 官方函数：`environmentPromptFacts`（`environment-prompt-facts.ts:58-78`）、`composeSystemPromptSections`（层 3，`compose-system-prompt.ts:52-55`）
- 官方代码行号：`environment-prompt-facts.ts:58-78`；快照 659-675 行
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（检索 `# Environment` / `Platform:` / `activeDataDir` 无命中）
- 移动端函数：`buildSystem`（`bunny-actions.mjs:1391-1412`）
- 移动端代码行号：`bunny-actions.mjs:1391-1412`（未发现环境块构造）
- 状态：MISSING
- 证据等级：STATIC
- 官方实际行为：系统提示词层 3 始终注入 `# Environment`：工作目录、是否 Git 仓库、平台、Shell、OS 版本、模型名、appLocale、region、activeDataDir，并附 4 条使用规则（除非用户指定否则用工作目录、按 Shell/OS 写命令、运行时文件从 activeDataDir 解析、不要写删 MiniMax Code 自身状态）。
- 移动端实际行为：在 Preview 主对话的 `buildSystem` 及其追加片段中未发现环境事实段；没有工作目录/平台/Shell/OS/模型/locale/region/dataDir 的系统提示词注入（模型与审批信息在请求 payload/工具层携带，不在提示词文本内）。
- 用户可感知影响：模型不知道当前运行环境（Android 沙箱/虚拟文件系统约束、可用 shell 能力边界、语言与地区），更容易给出不可执行的桌面路径/命令建议，或靠工具报错纠正；首次使用与跨语言场景更明显。
- 已有测试：未发现针对环境块的移动端测试；本轮未运行。
- 新增复现测试：计划第四阶段 T01/T16 补充“系统提示词包含环境事实”静态断言；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（`buildSystem`）；新增 `environment-facts` 模块（Android 适配字段：平台/应用版本/工作根目录/语言与时区，不含敏感设备信息）。
- 建议实现方式：在 `systemPromptFor('assistant')` 后追加 `# Environment` 块，字段按 Android 实际能力裁剪（不伪造桌面 shell/git 能力）；内容稳定、与请求无关的部分放系统前缀。
- 依赖模块：应用/运行时环境信息（Build/配置读取）、locale/region 设置。
- 验收标准：所有主对话请求的系统提示词均包含该块；Android 上不声称不存在的 shell/git 路径；字段值与系统设置一致；不泄露设备标识/凭据。

### C-G04 记忆块与记忆子系统边界

- 编号：C-G04
- 模块：Memory / Prompt Injection
- 功能名称：用户长期记忆的存储、注入与开关
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/config/src/bunny-config.ts`、`packages/local-runtime-v2/src/service/coordinator-text/state-block.ts`、`packages/local-runtime-v2/src/service/bunny/memory/`（`memory.service.ts`、`remember.tool.ts`、`format.ts`、`file-store.ts` 等）、`packages/local-runtime-v2/src/service/memory-system/`、`packages/local-runtime-v2/assets/agents/bunny/{memory-policy,memory-format,memory-capture,memory-lint,memory-v2-extraction,memory-v2-consolidation,memory-v2-migration}.md`、`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts`
- 官方函数：`isBunnyMemoryEnabledInConfig`（`bunny-config.ts:482-491`）、`renderBunnyMemorySections`（`bunny-prompt.ts:28-30`）、`memoryInjectionLine`（`state-block.ts:370-378`）、`memoryInjectionGroup`（:379）、`composeSystemPromptSections` 记忆层（`compose-system-prompt.ts:64-68`）
- 官方代码行号：`bunny-config.ts:482-491`；`bunny-prompt.ts:28-30,77-104`；`state-block.ts:367-385`；快照固定条件为 memory 关（快照无 `<bunny-memory>`）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`
- 移动端函数：`createBunnyNotes`（`bunny-notes.mjs:37`）、`context()`（`bunny-notes.mjs:161-176`）、`noteTools`（`bunny-notes.mjs:9-23`）、`visibleTool`（`bunny-actions.mjs:200`）
- 移动端代码行号：`bunny-notes.mjs:4-10,37-45,150-176`；`bunny-actions.mjs:200-204,216-233`
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：记忆默认关闭，只有 `bunny.memory.enabled: true` 才启用（`isBunnyMemoryEnabledInConfig`）；关闭时不渲染记忆段、`remember` 不出现在工具面。开启后由 `service/bunny/memory/*`（文件型 `memory/memory.md` + daily 记录、捕获/整理/校验）与 `memory-system` 管线支撑，系统提示词末尾按类型分组的 `<bunny-memory>` 注入（`memoryInjectionGroup`、`MEMORY_INJECTION_TAIL` 指明细在 memory 文件里，用 grep/read 查），随记忆文件变化重建以进入缓存前缀；快照条件 memory 关，因此 39 工具无 `remember`。
- 移动端实际行为：单一 JSON 文档存于 `bunny_mobile_notes`（`{enabled:false, items:[]}` 默认关闭）；`remember`/`work_ledger` 同属 notes（kinds：memory/constraint/correction/question），`remember` 仅在 `enabled` 时可见；每次写入是“提议 + 用户审批卡”（`propose`/`commit`，一次一条，`op: save|delete`）；`context()` 取 kind=memory 条目渲染 `<bunny-memory>`（≤5000 token/字节，最新在前，超出裁注入不裁存储），并把非 memory 条目以 JSON 数组与说明一起拼进系统提示词；无独立记忆服务/文件/日常记录/整理/召回工具。
- 用户可感知影响：移动端只保留“用户明确同意的一条条偏好”，没有官方记忆的自动捕获、冲突整理、按类型分组与明细文件可查；记忆体量受 5000 token 上限，超限时静默丢最旧注入；账本与记忆混在同一文档中，删除/关闭粒度较粗。
- 已有测试：`dsh-go/runtime/minimax-bot-host/bunny-notes.test.mjs`、`dsh-go/tooling/android-node-probe/test-bunny-continuity.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T06（偏好更新与冲突）、T07（删除历史后记忆一致性）；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs`；新增记忆注入模块与（如对齐官方）文件存储/召回服务；`bunny-actions.mjs` 的 notes 片段拼接。
- 建议实现方式：先对齐注入格式与 token 上限语义（分组、basis、重复标记、尾注），再评估是否引入官方记忆文件格式与提取/整理管线（第二阶段 05–08 文档给出证据与缺口）。
- 依赖模块：`bunny-preferences`（敏感词/规范化）、SQLite 存储、主对话 note 审批流。
- 验收标准：memory 关闭时无 `remember` 与记忆段；开启后注入与存储一致且可重复构建；超限裁剪不丢存储；切换开关不丢已有文件/条目。

### C-G05 工作账本结构与注入

- 编号：C-G05
- 模块：Memory / Work Ledger
- 功能名称：working-state 工作账本条目、增量合并与注入
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/working-state/`（`working-state.service.ts`、`entries.ts`、`render.ts`、`working-state.tool.ts`、`compactor-delta.ts`）、`packages/local-runtime-v2/src/service/coordinator-text/state-block.ts`、`packages/local-runtime-v2/src/service/coordinator-text/task-session.ts`
- 官方函数：`ledgerDeltaLine`（`state-block.ts:344`）、`formatLedgerEntry`（:299）、`ledgerHeaderText`（:321）、`ledgerOmittedLine`（:331）、`ledgerWithdrawnLine`（:339）；快照工具 `working_state`（2442-2556）
- 官方代码行号：`state-block.ts:16-18,225-351,359-366`；`working-state.service.ts`（732 行，条目字段/状态/过期）；`round-budget.ts:70,98-103`（`working_state` 仅 add/update/close 免计轮）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-state.mjs`
- 移动端函数：`noteTools` 的 `work_ledger`（`bunny-notes.mjs:9-23`）、`createBunnyNotes().change/propose`（:37-160）、`coordinatorState().prepare`（`bunny-chief-state.mjs:9-35`）
- 移动端代码行号：`bunny-notes.mjs:9-23,37-45,116-160`；`bunny-chief-state.mjs:9-35`
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：账本由独立 `working-state` 服务维护：条目含 kind/text/scope/replaces/expires_at/status/reason 等字段；`working_state` 工具支持 add/update/close/list；每轮状态块给出 full 段的现行条目或 delta 段的新增/修改/关闭行（含到期时间、撤回行、截断计数），压缩后的 handoff header 复用账本段，任务执行提醒注入全局约束。
- 移动端实际行为：`work_ledger` 是 notes 的一个工具名，仅支持 `op: save|delete` + key(≤32 字) + text(≤160 字) + kind（constraint/correction/question，无 memory）；每次变更需用户确认卡；存储与记忆同表 `bunny_mobile_notes`；注入方式为 `context()` 把非 memory 条目整体 JSON 数组写进系统提示词；状态块仅含 `ledgerRevision` 数字，不列条目，也没有独立 list 读取动作（`work_ledger` 只有 save/delete）。
- 用户可感知影响：约束/纠正会被注入，但模型无法按 scope/过期时间管理条目、无法关闭或列出历史条目，也没有 handoff 账本段；条目一多全部进系统提示词，且每轮以 JSON 形式重复；用户审批粒度为“一条一次”。
- 已有测试：`dsh-go/runtime/minimax-bot-host/bunny-notes.test.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T08（账本增量更新）；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs`（拆分 ledger 数据模型/动作）；`bunny-chief-state.mjs`（状态块账本段）；`bunny-actions.mjs`（注入位置）。
- 建议实现方式：按官方字段扩展条目（scope/expires_at/status/replaces/close），提供 list 读动作并区分计入轮次；状态块输出 delta 行；压缩/交接时复用账本段。
- 依赖模块：notes 存储、状态块投影、上下文压缩（第三阶段）。
- 验收标准：新增/更新/关闭条目的 delta 输出正确；过期条目不再注入现行段；list 可读全量；存储与注入一致。

### C-G06 Skills 目录层

- 编号：C-G06
- 模块：Chief / Prompt Assembly
- 功能名称：Skills 目录注入与门控
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts`、`packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/local-agent-config-builder.ts`
- 官方函数：`composeSystemPromptSections`（层 6，`compose-system-prompt.ts:69`）、`planSkillCatalog`（`local-agent-config-builder.ts:464-495`）
- 官方代码行号：`compose-system-prompt.ts:69`；`local-agent-config-builder.ts:464-495`；快照固定输入技能为空（无目录段）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-browser.mjs`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs`
- 移动端函数：`buildSystem`（`bunny-actions.mjs:1393`：`tools.some(t=>t.name==='skill') ? mobileSkills?.prompt : ''`）、`skillTool`（`bunny-browser.mjs`）
- 移动端代码行号：`bunny-actions.mjs:1391-1413`；`bunny-browser.mjs:6` 起（`browserTool`、`skillTool`）
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：Skills 目录是独立装配层（层 6），由 `planSkillCatalog` 计算目录窗口；工具面有 `skill`；快照条件技能为空时无目录段，`skill` 工具仍在 39 个工具内（927 行）。
- 移动端实际行为：有 `skill` 工具（`skillTool` 或其替代 `mobileSkills.tool`），系统提示词仅在存在 `skill` 工具时追加 `mobileSkills.prompt` 固定片段；没有独立的目录窗口/预算裁剪逻辑（未发现等价 `planSkillCatalog` 结构）。
- 用户可感知影响：技能多时目录可能无窗口/裁剪，Android 技能注入依赖 Preview 的 `mobileSkills` 字段；技能选择准确率与官方对齐度取决于该片段实现。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-dispatch-browser.mjs`、`test-bunny-browser.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T16（工具目录变化后的预算重算）补充技能目录窗口断言；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`；新增技能目录规划模块（Android skill 来源）。
- 建议实现方式：按官方 `planSkillCatalog` 的窗口语义（按 token/条目截断）实现 Android 技能目录；保留 `skill` 工具门控。
- 依赖模块：mobileSkills、工具目录、上下文预算（第三阶段）。
- 验收标准：技能为空时无目录段；多技能时按窗口裁剪且总令牌不超预算；`skill` 工具可见性与目录一致。

### C-G07 子 Agent 目录层

- 编号：C-G07
- 模块：Chief / Sub-agents
- 功能名称：子 Agent 目录注入（explore/verifier/helperAgents）
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/harness/src/agent-host/preparation/system-prompt/compose-system-prompt.ts`、`packages/local-runtime-v2/src/service/agent/application/agent-profile.ts`、`packages/harness/src/agent-host/assembly/local-turn-tool-authority.ts`、`packages/config/src/bunny-config.ts`
- 官方函数：`composeSystemPromptSections`（层 7，`compose-system-prompt.ts:70`）、`BUNNY_HELPER_AGENTS`（`agent-profile.ts:171`）、`restrictTaskToHelperAgents`（`local-turn-tool-authority.ts:236-258`）、`isBunnyHelperAgentsEnabledInConfig`（`bunny-config.ts:499-505`）
- 官方代码行号：`compose-system-prompt.ts:70`；`agent-profile.ts:171`；`local-turn-tool-authority.ts:236-258`；`bunny-config.ts:499-505`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-evidence.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`
- 移动端函数：`buildSystem`（`bunny-actions.mjs:1398-1399` helper 固定句）、`helperTool`（`bunny-evidence.mjs:118-153`）、`mainHelpers`（`bunny-evidence.mjs:155` 起）、`child_limit`（`bunny-workbench.mjs:12-13`）
- 移动端代码行号：`bunny-actions.mjs:1398-1399,2400-2435`；`bunny-evidence.mjs:118-153,155-175`；`bunny-workbench.mjs:12-13,30-31`
- 状态：MISSING
- 证据等级：STATIC
- 官方实际行为：系统提示词层 7 由 `subagentCatalog` 生成子 Agent 目录；`bunny.helperAgents` 默认开（`!== false`），主对话的 `task` 被限制为 `explore`/`verifier` 只读 helper，提示词用 `{if helper_agents}` 段描述其用法与限制。
- 移动端实际行为：工具面存在 `task`（`helperTool`，agent_name 仅 explore/verifier）、`task_query`、`task_output`、`task_stop`、`task_append`（运行时加入，`bunny-actions.mjs:2400-2435`），并发由 workbench `child_limit`（默认 4）限制；但系统提示词没有 `subagentCatalog` 目录层，只有 `buildSystem` 里一句固定提示“For a quick, read-only investigation or verification use task with explore or verifier…”。
- 用户可感知影响：主助手对 helper 的能力边界/可用角色/何时使用的信息更少，目录为空时仍显示固定句；不同模型/配置下的子 Agent 可见性无法随目录变化。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-chief-v2.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-helper-host.test.mjs`、`bunny-subagents.test.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T18（子任务与主聊天上下文隔离）补充 helper 工具面断言；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（`buildSystem` 的 helper 段）；新增 `subagent-catalog` 渲染模块；`bunny-evidence.mjs`（角色元数据导出）。
- 建议实现方式：把 explore/verifier 的角色说明、能力限制、并发与取消语义整理为目录层，由 helperAgents 等价开关控制；替换固定提示句。
- 依赖模块：`bunny-evidence`、`bunny-workbench`（child_limit）、工具目录。
- 验收标准：目录随开关/角色配置变化；`task` 仅暴露 explore/verifier；提示词不再含重复固定句；子 Agent 限制与实际工具一致。

### C-G08 唤醒标签与唤醒路由

- 编号：C-G08
- 模块：Chief / Wake
- 功能名称：唤醒原因枚举、`<wake reasons>` 隐藏行与路由
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/harness/src/agent-host/preparation/turn-wake-reasons.ts`、`packages/harness/src/agent-host/execution/turn-state-layer/state-delta-message.ts`、`packages/local-runtime-v2/assets/agents/bunny/system-prompt.md`（`<turn><wake_routing>` 134-177）
- 官方函数：`resolveInputWakeReason`（:46）、`resolveTurnWakeReasons`（:75）、`wakeReasonsAllowSilence`（:176）、`renderWakeLine`（:200）、`createWakeLineMessage`（:205）
- 官方代码行号：`turn-wake-reasons.ts:16-42,46-72,75-93,176-182,200-213,225-237`；`system-prompt.md:134-177`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-preview.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-wake.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-autonomy.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs`
- 移动端函数：cron 唤醒拼接（`bunny-preview.mjs:1057`）、`createChiefWake`（`bunny-chief-wake.mjs:8`）、`createReportWake`（`bunny-task-reports.mjs:511`）、`readWake` / `wakeContract`（`bunny-chief-autonomy.mjs:10-43`）
- 移动端代码行号：`bunny-preview.mjs:1057`；`bunny-chief-wake.mjs:8-70`；`bunny-task-reports.mjs:511-569`；`bunny-chief-autonomy.mjs:10-43`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：定义 7 类 wake reason：`user, user_answer, task_report, cron, self_reminder, background_task, peer`（渲染顺序 17-26）；除用户来源外均可静默收尾（`SILENCEABLE_WAKE_REASONS` 29-37）；每轮把 `<wake reasons="..." />` 以隐藏规范消息写入历史（`createWakeLineMessage` 205-213；前缀来自 state-delta-message）；提示词 `<wake_routing>` 按 reason 指导首轮/系统轮的行为；任务报告由 `communication + assignmentReport` 映射为 `task_report`（225-237）。
- 移动端实际行为：仅在 cron 触发处以文本形式追加 `<wake reasons="cron" /> [System CronTask]…`（`bunny-preview.mjs:1057`）；任务报告唤醒走自研路径：`createReportWake` 在 2 秒防抖/1 分钟 3 次/忙碌时等待，生成摘要回复；`createChiefWake` 用 SQLite 触发器在报告 delivered 后写 `bunny_chief_queue`，由 `assess` 模型读批次并用 JSON `{calls,summary}` 契约（`readWake`/`wakeContract`）决定后续，不是把 `task_report` 唤醒行写进规范历史。
- 用户可感知影响：除 cron 外的系统唤醒没有统一的 wake 标记与静默规则；报告唤醒语义取决于自研队列/摘要提示词与 JSON 解析，模型无法从规范历史区分 user/task_report/cron/self_reminder/background_task/peer，影响开场行为与“是否要回复”的判断；并发唤醒/重复唤醒的风险面不同。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-autonomy.mjs`、`test-bunny-chief-v2.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-reports.test.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T01（任务完成后主动汇报）与 T02（两任务同时完成汇总）覆盖唤醒路径；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-preview.mjs`（cron 唤醒拼接与报告唤醒）；`bunny-chief-wake.mjs`；`bunny-task-reports.mjs`；新增 `wake-reasons` 模块。
- 建议实现方式：统一 wake reason 枚举与“隐藏消息写规范历史”的机制（Android 侧写入 Preview 消息存储的隐藏/系统消息），报告唤醒携带 `task_report` 标签；保留自治队列作为防重复机制但不再以摘要 prompt 代替唤醒路由。
- 依赖模块：消息历史存储、任务报告队列、cron 调度、自治队列。
- 验收标准：四类以上系统唤醒在规范历史中都有对应 wake 行且不显示给用户；静默规则生效；同一报告不重复唤醒；用户输入优先于系统唤醒且可合并。

### C-G09 主对话工具名册

- 编号：C-G09
- 模块：Chief / Tool Catalog
- 功能名称：主助手实际可用工具清单与来源
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`、`packages/agent-tools/src/desktop/local-assignment-tools.ts`、`packages/local-runtime/src/api/local-native-tools.ts`、`packages/harness/src/agent-host/assembly/local-turn-tool-catalog.ts`
- 官方函数：`buildLocalTurnToolCatalog`（`local-turn-tool-catalog.ts:518`）、`buildLocalAssignmentTools`（`local-assignment-tools.ts:506`）
- 官方代码行号：快照 678-2556（39 个工具）；`local-turn-tool-catalog.ts:518,878,1049`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief.mjs`、`bunny-coordinator.mjs`、`bunny-cron-tools.mjs`、`bunny-file-tools.mjs`、`bunny-web-tools.mjs`、`bunny-mmx.mjs`、`bunny-ptc.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-notes.mjs`、`bunny-history.mjs`
- 移动端函数：`TOOL_REGISTRY`（`bunny-actions.mjs:44`）、`toolsForRequest`（:216）、`toolCatalog`（:235）、`chiefTools`（`bunny-chief.mjs:20-42`）、`coordinatorSpecs`（`bunny-coordinator.mjs:43-48`）、`noteTools`（`bunny-notes.mjs:9`）、`historyTools`（`bunny-history.mjs:12`）、`cronTools`（`bunny-cron-tools.mjs:16`）、`fileTools`（`bunny-file-tools.mjs:19`）、`webTools`（`bunny-web-tools.mjs:12`）
- 移动端代码行号：`bunny-actions.mjs:44-192,216-233,2400-2435`；`bunny-chief.mjs:20-42`；`bunny-coordinator.mjs:43-48`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：快照固定条件下主对话可见 39 个工具：`read, write, edit, bash, grep, glob, skill, bunny_task_space_list/get/create/update/context_read/context_write, bunny_task_model_list/set, assignment_create/send/summary/cancel/stop, send_to_user, cron_create/read/update/delete, self_reminder, ask_user, request_feature_enable, web_fetch, web_search, task, task_query, task_output, task_stop, tool_search, mcp_invoke, conversation_search, conversation_read, working_state`；`remember` 与 `assignment_claim_verdict` 由配置开关加入（见 C-G13、C-G04）；桌面普通工具 `browser/phone/computer_*` 被 `blockOperatorTools` 挡在主对话之外（`local-turn-tool-authority.ts:190-195,220-230`）。
- 移动端实际行为：主对话可见集合由 `TOOL_REGISTRY` 按 `roles/requires/visibleTool` 过滤：包含 cron 5（`cron_read/create/update/delete/self_reminder`）、note 2（`remember/work_ledger`）、history 2（`conversation_search/read`）、chief 23（含 8 个 `bunny_task_*`、`send_to_user/media_description_search/assignment_replan/session_send/session_list/session_get/session_messages/assignment_create/send/stop/cancel/claim_verdict/summary`）、`ask_user`、`run_code`、交付物与附件工具（`deliver_file/list_deliverables/search_files/read_deliverable/edit_deliverable/rename_deliverable/move_deliverable/rename_folder/move_folder/delete_deliverable/delete_folder/list_attachments/read_attachment`）、虚拟文件工具（`read/write/edit/grep/glob`）、`web_search/web_fetch`、`mmx`、`browser`/`phone_flow`/`ubuntu_*`/远程 MCP 工具（按能力注入）、helper `task/task_query/task_output/task_stop/task_append`。没有 `bash/request_feature_enable/tool_search/mcp_invoke/working_state` 这些官方名称（对应能力以 `run_code`、本地目录 `bunny-ptc.mjs` `catalog/prepareSources`、`work_ledger` 等实现）。
- 用户可感知影响：移动端工具面更贴合 Android（虚拟文件系统、交付物、浏览器/手机、离线 JS），但与官方提示词/契约的“工具名与语义”不一致，导致官方技能/提示词片段无法直接复用；部分官方能力（如按需发现 `tool_search`、`request_feature_enable`、MCP 统一 `mcp_invoke`）在移动端以不同形态存在或缺失（是否缺失需按阶段 4 实测/第二阶段确认，不在此处扩大结论）。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-tools.mjs`、`test-bunny-tool-runtime-v2.mjs`、`test-bunny-tool-runtime-wiring.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T16（工具目录变化后的预算重算）；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`（`TOOL_REGISTRY` / `toolsForRequest`）；`bunny-chief.mjs`；`bunny-ptc.mjs`；`bunny-file-tools.mjs`。
- 建议实现方式：以“官方名称/语义为对齐目标、Android 必要适配单独列 MOBILE_ADAPTED”为原则，先补工具名与 schema 映射（`bash` → 受限 `run_code`/ubuntu 代理、`working_state` → 扩展 `work_ledger`、`tool_search/mcp_invoke` → 统一本地目录入口），保留安全过滤。
- 依赖模块：工具权限/审批（APPROVAL_ACTIONS）、PTC 配置、MCP 目录、工作台设置。
- 验收标准：主对话工具目录与官方差异有机器可读对照（chief-tools.json）；新增/改名不影响既有审批与安全约束；所有工具 schema 通过校验。

### C-G10 工具可见性门控与 PTC/MCP 目录

- 编号：C-G10
- 模块：Chief / Tool Authority
- 功能名称：角色权限上限、模型能力裁剪、Skill 门控、PTC/MCP 目录
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/harness/src/agent-host/assembly/local-turn-tool-authority.ts`、`packages/harness/src/agent-host/assembly/local-turn-tool-catalog.ts`、`packages/local-runtime/src/api/local-native-tools.ts`
- 官方函数：`shapeCoordinatorTools`（:174）、`isOperatorTool`（:220）、`restrictTaskToHelperAgents`（:236）
- 官方代码行号：`local-turn-tool-authority.ts:24-38,47-65,67-80,174-218,220-230,236-258`；`local-turn-tool-catalog.ts:878,1049`；`local-native-tools.ts:67,262,286`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-actions.mjs`、`dsh-go/tooling/android-node-probe/bunny-ptc.mjs`、`bunny-mcp-catalog.mjs`、`bunny-permissions.mjs`
- 移动端函数：`visibleTool`（`bunny-actions.mjs:200-204`）、`toolsForRequest`（:216-233）、`toolsForBudget`（:210-214）、`toolCatalog`（:235-260）、`APPROVAL_ACTIONS`（:194-198）、`localCatalog`/`configurePtc`/`catalog`（`bunny-ptc.mjs:21,48,55`）
- 移动端代码行号：`bunny-actions.mjs:194-260`；`bunny-ptc.mjs:21-60`；`bunny-mcp-catalog.mjs:37-45`
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：主对话工具面按角色权威表裁剪：`COORDINATOR_ONLY_TOOL_NAMES`（24-38，仅协调者可用）、`DROPPED_`（47-65，从主面对话丢弃）、`HIDDEN_`（67-80）、`shapeCoordinatorTools` 统一改写/裁剪；`isOperatorTool` 把浏览器/手机/Computer Use 挡在主对话外；`restrictTaskToHelperAgents` 把 `task` 限为 explore/verifier；目录构建按模型能力/授权（`buildLocalTurnToolCatalog` 518 起，task-child 封锁 878/1049）；PTC/按需工具通过 `tool_search`/`mcp_invoke` 发现并调用。
- 移动端实际行为：可见性在请求期由 `visibleTool` 与 `toolsForRequest` 决定：history 工具需 `recall`；`remember` 需 notes.enabled；`work_ledger` 需 notes 对象；`assignment_*` 仅在 chief 时可见；assistant 角色按 `requires` 检查 `worker-model`/`current-attachment`；`toolsForBudget` 先配置 PTC schema 再估算；`APPROVAL_ACTIONS` 汇总风险等级与审批动作；PTC/本地目录由 `configurePtc`/`localCatalog`/`catalog` 提供；MCP 目录来自 `bunny-mcp-catalog.mjs`（`tools` 37 起）；没有官方 `COORDINATOR_ONLY/DROPPED` 表，也没有统一的 `tool_search/mcp_invoke` 发现入口（移动端以目录/直接注入为主）。
- 用户可感知影响：移动端门控点分散在多个函数与模块，新增工具容易漏掉角色/审批过滤；官方式按需发现（tool_search/mcp_invoke）缺失会使 MCP/技能较多时工具面膨胀或需要自研目录注入；模型能力裁剪的边界与官方不同（是否支持 PTC、图片媒体等按模型选择，在第三阶段继续核对）。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-tools.mjs`、`test-bunny-permission.mjs`、`test-bunny-permission-decisions.mjs`、`test-bunny-tool-runtime-wiring.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T16（目录变化后预算重算）与 T18（子任务/主聊隔离）；本阶段未编写、未运行。
- 建议修改文件：`bunny-actions.mjs`（门控集中化）、`bunny-ptc.mjs`、`bunny-mcp-catalog.mjs`、新增权威表/目录模块。
- 建议实现方式：把角色/会话/模型/配置门控收敛为一个权威函数（对齐官方表结构），在目录估算与请求发送使用同一结果；保留 Android 审批流。
- 依赖模块：权限/审批、模型目录、PTC、MCP 插件。
- 验收标准：每个工具的可见性有唯一来源；预算估算与最终请求工具集一致；主对话无法看到/调用 operator 类工具；task 只能 explore/verifier。
### C-G11 并发上限与排队

- 编号：C-G11
- 模块：Chief / Task Scheduling
- 功能名称：并发槽上限、排队与超额行为
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/assignment/contracts.ts`、`packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts`
- 官方函数：`MAX_ACTIVE_ASSIGNMENTS`（:64）、`AssignmentQueue.isFull`（`assignment-queue.ts:42`）
- 官方代码行号：`assignment/contracts.ts:64`；`assignment-queue.ts:30-45,95-115`；快照工具描述 1193 起（“Up to 20 tasks per user… additional tasks queue”）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief.mjs`
- 移动端函数：`createWorkbench` 默认/校验（`bunny-workbench.mjs:10,24,42`）、`createBunnyTaskScheduler`（`bunny-task-scheduler.mjs:389`，concurrency 默认 1 参数约 410）
- 移动端代码行号：`bunny-workbench.mjs:8-26,37-48,78-79`；`bunny-task-scheduler.mjs:389-430`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：单用户跨所有 space 最多 20 个活跃任务（`MAX_ACTIVE_ASSIGNMENTS = 20`）；满额后新任务排队，按入队时间先进先出；等待审批/输入/复核、失败、停止的任务不占槽（快照描述）；并发槽在 assignment 队列层统一判断（`AssignmentQueue.isFull`）。
- 移动端实际行为：工作台 `slots` 默认 2，只允许 0/2/3（`bunny-workbench.mjs:10,24,42`）；另有 `child_limit` 默认 4（helper 并发）；任务调度器的并发参数默认 1（`bunny-task-scheduler.mjs` 约 410），队列/运行由自研 scheduler 管理；没有 20 槽等价常量。
- 用户可感知影响：默认只能同时执行 2 个任务（远低于官方 20），大量独立任务会排队等待，进度慢；UI 设置项与调度器容量耦合，若 slots 被设为 0 则全部延后；并发容量与官方契约不可比，后续对齐 backstop/报告会受容量影响。
- 已有测试：`dsh-go/runtime/minimax-bot-host/bunny-workbench.test.mjs`、`bunny-task-scheduler.test.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T02（两个任务同时完成汇总）与 T05（失败恢复）覆盖并发/队列片段；本阶段未编写、未运行。
- 建议修改文件：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`、`bunny-task-scheduler.mjs`、`bunny-task-reports.mjs`。
- 建议实现方式：引入与官方一致的容量常量与“等待审批/输入/复核、失败、停止不占槽”的判定；Android 端可按设备资源设更低默认，但槽位语义与排队顺序对齐；报告/批次按容量调整。
- 依赖模块：task scheduler、报告服务、workbench 设置 UI。
- 验收标准：达到上限后新任务进入等待队列并可按序启动；非占槽状态不占容量；并发上限变更不丢任务/不重复执行。

### C-G12 任务报告格式与字段

- 编号：C-G12
- 模块：Chief / Task Report
- 功能名称：任务完成报告内容结构与投递条件
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/coordinator-text/events.ts`、`packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts`
- 官方函数：`renderTaskReport`（`events.ts:85-132`）、`reportFiles`（:135）、`reportGate`（`report.service.ts:756`）、`deliver`（:930）
- 官方代码行号：`events.ts:85-141`；`report.service.ts:92-93,225,725,756-788,848-863,889-897,930-969`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs`
- 移动端函数：`buildBunnyTaskReport`（:133）、`buildBunnyTaskReportContext`（:202）、`selectReportContext`（:207）、`createReportWake`（:511）
- 移动端代码行号：`bunny-task-reports.mjs:19-47,133-200,202-233,235-330,511-569`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：报告由 `renderTaskReport` 生成：任务标题+位置+sessionId 头、任务链接、发起者（用户/派工者）、状态或错误、**用户原话**（逐行引用）、**完成标准**（逐条）、最终回复（可能多条）、**交付物/证据**按角色分组、以及 `<system-reminder>` 要求按 `<task_report>` 汇报；投递前 `reportGate` 检查终态可报告、无待答问题、任务未在运行（stopped 例外）且目标可解析；同一目标 2 秒合批、60 秒内超过 3 次投递延迟；每 5 分钟 backstop 重试最多 6 次。
- 移动端实际行为：`buildBunnyTaskReport` 生成“`## 任务报告：标题`”+ 状态/错误/任务链接/资料空间/交付物/最终回复；`selectReportContext` 汇总未投递报告；`createReportWake` 在 2 秒防抖、1 分钟 3 次、`busy()` 时等下一轮；没有用户原话/完成标准/发起者/证据角色分组字段，也没有系统提醒要求按 `<task_report>` 格式汇报（该格式本身也未存在于移动端提示词，见 C-G01）。
- 用户可感知影响：主助手拿到报告后不知道用户当时原话与完成标准（可能只有标题和结果），复核/汇报质量下降；多任务同批时摘要上下文缺少这些判别字段；报告内没有“按结构化格式向用户汇报”的约束。
- 已有测试：`dsh-go/runtime/minimax-bot-host/bunny-task-reports.test.mjs`、`dsh-go/tooling/android-node-probe/test-bunny-chief-mobile.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T01（主动汇报）与 T02（两任务同时汇总）；本阶段未编写、未运行。
- 建议修改文件：`bunny-task-reports.mjs`（报告字段与渲染）；`bunny-assignments.mjs`（创建时保留 user_words/done_when 以生成报告）；`bunny-task-scheduler.mjs`（终态事件带 criteria/user_words）。
- 建议实现方式：在任务记录与报告中补齐发起者/user_words/criteria/deliverables/evidence 字段；报告文本增加结构化提醒；保持现有 `bunny_task_reports` 表兼容迁移。
- 依赖模块：任务调度状态、交接/交付物（handoff/deliverables）、notes/历史。
- 验收标准：报告包含用户原话与完成标准；多任务同批不重复/不丢失报告；60 秒窗口节流与 backstop 重试可验证。

### C-G13 Verdict 门与自动复核/返工

- 编号：C-G13
- 模块：Chief / Review & Verdict
- 功能名称：独立复核、verdict 门、自动复核与自动返工
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/config/src/bunny-config.ts`、`packages/agent-tools/src/desktop/local-assignment-tools.ts`、`packages/local-runtime-v2/src/service/assignment/verdict/verdict-gate.ts`、`verdict-wiring.ts`、`review/review-give-up.ts`、`review-checks/review-tier.ts`
- 官方函数：`isBunnyVerdictGateEnabledInConfig`（`bunny-config.ts:517-527`）、`verdictGateBlock`（`verdict-gate.ts:67-78`）、`startVerdictReview`（`verdict-gate.ts:112` 起）、`claimVerdict`/`recordVerdict`（`verdict-wiring.ts:160,295`）、`MAX_REVIEW_RETRIES`（`review-give-up.ts:26`，值为 2）、`HEAVY_TIER_BYTES`（`review-tier.ts:22`，200000）
- 官方代码行号：`bunny-config.ts:499-527`；`local-assignment-tools.ts:131-135,361,510-515,558-563`；`verdict-gate.ts:31-80,112-130`；`verdict-wiring.ts:160,295,430,500,519`；`review-give-up.ts:26,44,83`；`review-tier.ts:22`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-chief.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-autonomy.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs`
- 移动端函数：`createChief().invoke`（`bunny-chief.mjs:49-160`，`review_of` 分支、`assignment_claim_verdict`、`assignment_summary` 门控）、`bunny-workbench` 默认开关（:10-19）、`autonomy`（`bunny-chief-autonomy.mjs:66-69`）
- 移动端代码行号：`bunny-chief.mjs:28-30,42,54-59,108-160`；`bunny-workbench.mjs:10-19,24`；`bunny-chief-autonomy.mjs:66-69`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：`bunny.verdictGate` 默认关（仅显式 `true` 开启）。关闭时 `assignment_claim_verdict` 与 `assignment_create.review_of` 不在工具面，原始调用带 `review_of` 会被拒绝并建议改用 verifier/explore 子 Agent；开启时独立 review 任务（`review_of={session_id,report_key?}`）产出 verdict，verdict 写入后目标任务结案受 `verdictGateBlock` 两步门限制：必须先存 verdict、再由协调轮显式 `assignment_claim_verdict` 领取（claim 的 revision 要对上），之后才可 `assignment_summary` 结案；复核轮有重试上限（`MAX_REVIEW_RETRIES=2`）、重载 tier 200KB；官方没有自动 `auto_rework` 引擎，返工由主对话按提示词决定 `assignment_send(reason='rework')`。
- 移动端实际行为：不区分 `verdictGate` 配置，`assignment_create.review_of` 与 `assignment_claim_verdict` 始终在工具面（受审批卡/状态校验约束）；`assignment_summary` 在 gate 为 unread 时返回 `ASSIGNMENT_VERDICT_REQUIRED`（`bunny-chief.mjs:133-141`）；workbench 默认 `auto_review=0, auto_rework=0, auto_wake=1`，且自治路径要求三者同时为真（`autonomy enabled()`）；有独立的自动复核/返工/唤醒开关与定时/失败恢复自治逻辑（`bunny-chief-autonomy.mjs`）。
- 用户可感知影响：移动端默认即可触发独立复核（产生额外模型费用与审批卡），而官方桌面默认关闭；自动复核/返工开关是移动端独有语义，开启时可能自动派发额外恢复/复核任务，与官方“模型决策返工”不同；关闭开关时移动端与官方默认行为接近（都不自动 review/rework），但 review_of 工具仍可被模型看到。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-autonomy.mjs`、`test-bunny-chief-v2.mjs`、`test-bunny-chief-mobile.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T03（自动复核与返工）、T05（失败恢复）；本阶段未编写、未运行。
- 建议修改文件：`bunny-chief.mjs`（review_of/claim/summary 门控）、`bunny-workbench.mjs`（默认开关与配置名对齐）、`bunny-chief-autonomy.mjs`、`bunny-actions.mjs`（工具面按开关裁剪）。
- 建议实现方式：增加与官方等价的 `verdictGate` 语义（默认关；关时不在工具面并拒绝 review_of；开时保持两步门）；把 `auto_review/auto_rework` 保留为移动端扩展但显式隔离、默认与官方一致（关闭自动行为）；复核重试/分级与官方常量对齐。
- 依赖模块：任务调度、报告服务、审批/权限、模型选择（复核模型）。
- 验收标准：verdictGate 关闭时 review_of/claim 不可见且被拒绝；开启时两步门/领取出错码与官方一致；自动复核/返工默认不触发；重试上限与失败降级可测。

### C-G14 回合预算计数与豁免

- 编号：C-G14
- 模块：Chief / Turn Budget
- 功能名称：6 回合上限、豁免清单、提示阈值与 run_code 计数
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/src/service/bunny/round-budget.ts`
- 官方函数：`isBunnyRoundCountedCall`（:98）、`BUNNY_UNCOUNTED_TOOLS`（:47-67）
- 官方代码行号：`round-budget.ts:47-67,70-74,92,98-103,228-230`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-rounds.mjs`、`dsh-go/tooling/android-node-probe/bunny-actions.mjs`
- 移动端函数：`newBudget`（`bunny-rounds.mjs:33-64`）、`roundHint` 使用（`bunny-actions.mjs:1413,1418`）
- 移动端代码行号：`bunny-rounds.mjs:19-64`；`bunny-actions.mjs:1413-1418`
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：最多 6 个计轮回合（`BUNNY_ROUND_BLOCK_AT=6`），第 3 轮提醒、复核轮第 4 轮提醒（`BUNNY_ROUND_REMIND_AT=3`、`BUNNY_REVIEW_ROUND_REMIND_AT=4`）；并行调用算一轮；`run_code` 内部子调用按“是否在更早计轮 sibling 完成前启动”归轮；豁免：`assignment_create/send/summary/claim_verdict, send_to_user, remember, cron_create/update/delete, self_reminder, bunny_task_space_create/update/context_write, bunny_task_model_set`，以及 `working_state` 的 add/update/close（list 计轮）。（注意：`assignment_stop/cancel` 不在豁免清单。）
- 移动端实际行为：同样 6 轮上限（`rounds >= 6` 拒绝），第 3/4/6 轮给出不同 hint（`Finish investigation…`/`Review evidence…`/`Investigation limit reached…`）；豁免集合为 `send_to_user, assignment_create, assignment_claim_verdict, assignment_send, assignment_summary, self_reminder, background_task, remember, work_ledger, cron_create, cron_update, cron_delete` 加上 `coordinatorWrite(name)`（正则 `/^bunny_task_.*_(create|update|write|set)$/`，覆盖 `space_create/space_update/space_context_write/model_set`）；`work_ledger` 全部动作豁免；`run_code` 用 `nested()` 只在第一个嵌套调用免费、其后 `spend()`（与官方按完成时序归轮不同）。
- 用户可感知影响：主对话在调查/派工回合上的“免费额度”略有不同（移动端全部 `work_ledger` 免费、额外 `background_task` 免费；官方 `working_state list` 计轮）；`run_code` 内部多步的计数方式不同，复杂脚本可能提前触发“Investigation limit reached”。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-model-budget.mjs`、`test-bunny-context-usage.mjs` 存在（是否覆盖 budget 未核实）；本轮未运行。
- 新增复现测试：T 列表未单列预算测试；建议 V3 附加测试（计划中），本阶段未编写、未运行。
- 建议修改文件：`bunny-rounds.mjs`；`bunny-actions.mjs`（run_code 嵌套计数、roundHint 注入）。
- 建议实现方式：豁免表与官方逐项对齐（补 `bunny_task_space_read` 不豁免、work_ledger 仅写动作免费并补 list 读动作）；run_code 嵌套按官方时序归轮；保留移动端“提示文案”与现有 UI 提示。
- 依赖模块：run_code 调度器、工具循环、状态块。
- 验收标准：第 6 轮后拒绝；第 3/4 轮提示分别出现；各豁免工具调用不计轮；run_code 内部调用计数与官方规则一致（以测试用例表验证）。

### C-G15 定时任务与 self_reminder

- 编号：C-G15
- 模块：Chief / Schedules
- 功能名称：cron_create/read/update/delete 与 self_reminder
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`（1555-1872 行工具定义）
- 官方函数：快照中的 `cron_create`（1555）、`cron_read`（1671）、`cron_update`（1718）、`cron_delete`（1809）、`self_reminder`（1834）
- 官方代码行号：快照 1555-1872 行
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-cron-tools.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs`
- 移动端函数：`cronTools`（`bunny-cron-tools.mjs:16-31`）、`createBunnySchedules`（`bunny-schedules.mjs`）
- 移动端代码行号：`bunny-cron-tools.mjs:1-31`
- 状态：PARTIAL
- 证据等级：STATIC
- 官方实际行为：`cron_create` 必填 `cron_name,prompt,session`，可选 `space/agent_name/schedule/after/at/timezone/enabled/model/project`；`cron_read` 读任务/历史；`cron_update`/`cron_delete`；`self_reminder` 参数 `{action, delay_seconds, prompt}`，仅一个未完成提醒，用于外部工作（无完成通知时），不能用来轮询委派任务或等待用户回复。
- 移动端实际行为：`cron_read` 支持 `view: list|detail|runs` + cursor/limit；`cron_create` 必填 `cron_name,prompt,kind`（`kind: reminder|task`），支持 `after/at/schedule/timezone/enabled` 与 `session:{mode:'new'}`，要求显式审批卡（risk sensitive）；`cron_update` 同字段 + `cron_id`；`cron_delete` 按 `cron_id`；`self_reminder` 为 `{action: set|reschedule|cancel, on_success, success_marker, delay_seconds, prompt}` 并要求审批，限定为“用户给出的公开 HTTPS 状态 URL + 精确 success_marker + on_success 任务”，且提示“Android 唤醒时间 best effort”。与官方相比：多了 `kind`、审批流、`on_success/success_marker` 与 URL 限制；`cron_create` 缺少官方 `session/model/project/agent_name/space` 字段（仅结构化 `session:{mode:'new'}`）。
- 用户可感知影响：移动端定时任务更受限（本地通知/新会话二选一、审批卡、需要网络状态检查的提醒仅限 HTTPS），不会像官方那样可用 model/project/agent_name 精细指定；Android 后台唤醒精度不能保证，用户可能感知提醒延迟。
- 已有测试：`dsh-go/runtime/minimax-bot-host/bunny-schedules.test.mjs`、`dsh-go/tooling/android-node-probe/test-bunny-tools.mjs` 含 cron 片段；本轮未运行。
- 新增复现测试：T 列表未单列定时任务测试；建议 V3 附加（计划中），本阶段未编写、未运行。
- 建议修改文件：`bunny-cron-tools.mjs`、`bunny-schedules.mjs`；Preview 调度入口。
- 建议实现方式：在保留 Android 审批与 best-effort 前提下补齐官方字段（model/project/agent_name/space/session）；`self_reminder` 语义与官方对齐（单条外部完成提醒，不轮询任务）并保留 URL/marker 安全限制。
- 依赖模块：Android 通知/WorkManager、SQLite 调度表、模型选择、空间路由。
- 验收标准：cron schema 与官方字段映射表完整；审批卡不绕过；重启后调度可恢复；重复/漏触发有幂等处理。

### C-G16 assignment 工具参数契约

- 编号：C-G16
- 模块：Chief / Assignment Tools
- 功能名称：`assignment_create/send/summary` 参数、必填项、默认值与返回
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`（1193-1513 行）、`packages/agent-tools/src/desktop/local-assignment-tools.ts`、`packages/local-runtime-v2/src/service/assignment/task-input.ts`
- 官方函数：`buildLocalAssignmentTools`（`local-assignment-tools.ts:506`）、`doneWhenItem`（:79）、`checkProblem`（:108）、`storedCriterion`（:122）、`validateCreateInput`（`task-input.ts:21`）、`taskInstruction`（:39）
- 官方代码行号：`local-assignment-tools.ts:70-130,220-240,506-612`；`task-input.ts:21-58`；快照 1193-1513
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-chief.mjs`、`dsh-go/tooling/android-node-probe/bunny-coordinator.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.mjs`
- 移动端函数：`chiefTools`（`bunny-chief.mjs:20-42`：`assignment_create/send/stop/cancel/summary` 定义）、`createChief().invoke`（:48-160）、`normalizeCreateInput`（`bunny-assignments.mjs:135`）
- 移动端代码行号：`bunny-chief.mjs:20-42,49-160`；`bunny-assignments.mjs:88-200,328-400`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：`assignment_create` 必填 `title/content/done_when/user_words`；可选 `attachments/project/space/worktree/agent_name/request_id/takes_over/computer_use`；`done_when` 为字符串 **或** `{text, check}` 对象（机器检查：file_exists/contains/not_contains/heading，含 file/all/any 校验，存储为文本+`⟦check:{json}⟧`）；返回含 session id、space、执行目录、队列状态；`assignment_send` 必填 `session_id/content/reason`，可选 `attachments/next_turn/computer_use`；`assignment_summary` 必填 `items[]`，item 必填 `session_id/summary`，可选 `deliverables/user_asked_recheck`；`assignment_stop` 仅 `session_id`；`assignment_cancel` `session_id/reason`。
- 移动端实际行为：`assignment_create` 工具面只暴露 `prompt/review_of/takes_over/purpose/space_id/depends_on/done_when/doneWhen`（`bunny-chief.mjs:28-30`，必填 `prompt`；注释称“Advertise the official nested forms”，但仅对 `review_of` 与 `assignment_summary.items` 做嵌套适配），没有 `title/content/user_words/project/worktree/agent_name/request_id/attachments/computer_use`；`done_when` 仅字符串数组（max 8，别名 `doneWhen`），无机器 `check`；`assignment_send` 参数 `sessionId/text/fileIds`（必填 sessionId,text；fileIds ≤4 只读交付物），无 reason/next_turn/attachments/computer_use；`assignment_summary` 适配 `items[{session_id,summary,user_asked_recheck}]`（→ 内部 sessionId/summary/user_asked_recheck），无 `deliverables`；所有变更类调用需审批卡并带 `version/title` 校验（`bunny-chief.mjs:131-159`）。
- 用户可感知影响：移动端任务缺“用户原话”“标题”“完成标准机器检查”，报告与复核质量受影响；模型若按官方习惯传 `title/content/user_words` 会被拒（只接受 prompt），工具调用失败率上升；`assignment_send` 无 reason/next_turn，无法区分补充/返工/接续，也没有 attachments 传递。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-assignment.mjs`、`test-bunny-chief.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-assignments.test.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T04（任务追加与继续）、T03（复核/返工）；本阶段未编写、未运行。
- 建议修改文件：`bunny-chief.mjs`（schema 与适配）、`bunny-assignments.mjs`（`normalizeCreateInput`/存储字段/`storedCriterion` 等价机器检查标记）、`bunny-task-scheduler.mjs`（任务首消息渲染 userWords/criteria）、`bunny-task-reports.mjs`。
- 建议实现方式：提供官方字段的兼容层（title/content/user_words/done_when 对象/check、reason/next_turn/attachments），内部映射到移动端现有任务模型；保留审批卡与版本校验；`assignment_summary` 增加 deliverables。
- 依赖模块：任务调度、交付物存储、审批/权限、报告、done-checks 执行器（若启用 check）。
- 验收标准：官方参数形态可直接调用并落库；旧参数（prompt/done_when 字符串/items 嵌套）仍兼容；`done_when` check 在文件交付后可执行并产生通过/失败结果；审批与版本冲突错误码不变。

### C-G17 任务依赖 / waiting plan / replan

- 编号：C-G17
- 模块：Chief / Task Planning（移动端扩展）
- 功能名称：`depends_on`、等待计划、`assignment_replan`
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：在 `packages/local-runtime-v2/src`、`packages/agent-tools/src`、`packages/harness/src` 内检索 `depends_on` 无命中（官方 83d6 无依赖图/等待计划工具）
- 官方函数：无对应（官方只有 `AssignmentQueue` 并发排队，见 C-G11；官方没有 `assignment_replan` 工具，39 个快照工具中无此项）
- 官方代码行号：不适用（无对应代码；见 `assignment-queue.ts:30-45,95-115` 的并发排队）
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-chief.mjs`、`dsh-go/tooling/android-node-probe/bunny-chief-autonomy.mjs`、`dsh-go/tooling/android-node-probe/bunny-preview.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs`
- 移动端函数：`chiefTools` 的 `assignment_replan` 与 `assignment_create.depends_on`（`bunny-chief.mjs:25,30`）、`autonomy`（`bunny-chief-autonomy.mjs:38-120`：`bunny_chief_plan`/`bunny_chief_edges` 表、waiting plans、`replan`）、`createTaskForRun` 的 `parents` 分支（`bunny-preview.mjs:1598-1605`）
- 移动端代码行号：`bunny-chief.mjs:25,30,73`；`bunny-chief-autonomy.mjs:38-120`；`bunny-preview.mjs:1598-1605`；`bunny-task-scheduler.mjs`（`closeForSuccessor` 1859 等）
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：官方 83d6 主对话工具面没有 `depends_on`、`assignment_replan`，也没有 waiting plan 持久表（检索无命中）；任务只有并发队列（满 20 排队）与 `assignment_create.takes_over` 接手；等待/串行由模型自行决定先后或由用户推动。
- 移动端实际行为：`assignment_create` 支持 `depends_on`（此前同一 dispatch 的 sibling session IDs，minItems 1，uniqueItems）；`assignment_replan` 调整等待计划依赖（需审批）；`autonomy` 维护 `bunny_chief_plan`（等待计划，无 session id 直到依赖满足）与 `bunny_chief_edges`（父子关系），`createTaskForRun` 在 `parents` 存在时 `chiefControl.defer`；`session_get` 返回 `depends_on`；`session_list` 返回 `waiting`。等待计划不是运行中的任务，不能形成环或二次派发。
- 用户可感知影响：移动端可表达“等前序任务验证成功再派下一个”，官方主对话在该版本没有这一显式能力；两者提示词/工具契约不一致，直接移植官方提示词会与移动端 `depends_on` 规则冲突（或反之）。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-autonomy.mjs`、`test-bunny-chief-mobile.mjs`、`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs` 涉及；本轮未运行。
- 新增复现测试：计划第四阶段 T02/T04/T05 中覆盖等待计划与依赖重排；本阶段未编写、未运行。
- 建议修改文件：保留移动端扩展（不需要删除）；在提示词与 `session_list/session_get` 文档中对齐说明；官方若后续提供依赖能力再做映射。相关文件：`bunny-chief.mjs`、`bunny-chief-autonomy.mjs`、`bunny-task-scheduler.mjs`。
- 建议实现方式：作为移动端扩展明确登记在版本差异表，不与官方 39 工具契约混淆；等待计划继续禁止环/自动二次派发；在验收测试中把“等待计划未开始/不能当运行任务”作为硬约束。
- 依赖模块：`bunny_chief_plan`/`bunny_chief_edges` 表、任务调度、审批卡。
- 验收标准：依赖成功后才创建子任务；等待计划不占并发槽/不被当运行任务；replan 需审批且不破坏依赖合法性；重启后等待计划可恢复（见 T15）。

### C-G18 send_to_user 缺 quote_question

- 编号：C-G18
- 模块：Chief / Replies
- 功能名称：`send_to_user` 参数 `quote_question`
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 官方源码路径：`packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md`（1515-1553 行）
- 官方函数：快照 `send_to_user` schema（1515-1553）；提示词 `<replies>`（`system-prompt.md:383-528`）
- 官方代码行号：快照 1515-1553；`system-prompt.md:383-528`
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/tooling/android-node-probe/bunny-chief.mjs`
- 移动端函数：`chiefTools` 中 `send_to_user`（`bunny-chief.mjs:22-23`）
- 移动端代码行号：`bunny-chief.mjs:22-23`
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：`send_to_user` 参数：`content`（字符串或字符串数组，1 条或多条 Markdown，可只发一条后续再补）、`quote_question`（boolean，当在派工/接手/任务摘要卡片把问题隔开后回到当前问题时引用一次）、`end_turn`（boolean，默认 false；content 可省略仅在 end_turn=true 的系统静默轮）；`additionalProperties: false`。
- 移动端实际行为：`send_to_user` 参数为 `content: string[]（1-6 条）` 与 `end_turn: boolean`，必填 `content`；没有 `quote_question`，也没有“省略 content 仅 end_turn”的语义（content 必填）。
- 用户可感知影响：当主助手在问卷/派工卡片后回应用户问题时无法引用并复述当前问题，回复可能失去问题上下文；系统静默收尾需要发一条内容或依赖其它路径，可能与官方 `end_turn` 语义不同。
- 已有测试：`dsh-go/tooling/android-node-probe/test-bunny-chief.mjs`、`test-bunny-chief-v2.mjs`、`test-bunny-preview-ask.mjs` 存在；本轮未运行。
- 新增复现测试：计划第四阶段 T01（主动汇报）覆盖 send_to_user 参数校验；本阶段未编写、未运行。
- 建议修改文件：`bunny-chief.mjs`（`send_to_user` schema 与校验）；`bunny-actions.mjs`（发送实现读取 quote_question）。
- 建议实现方式：加 `quote_question` 布尔并在 UI/消息层引用当前问卷问题；支持 content 省略 + end_turn=true 的静默结束（与现有“必须 content”测试协调）。
- 依赖模块：消息发送、问卷 UI、回合结束逻辑。
- 验收标准：传 `quote_question` 时消息带问题引用；不传时行为不变；静默 end_turn 不产生空气泡；参数校验拒绝未知字段。

### C-G19 Bunny 运行时来源与产品路由（版本事实）

- 编号：C-G19
- 模块：Runtime / Product Routing
- 功能名称：Bunny 实现来源、上游 pin 与产品入口
- 官方仓库 SHA：`83d6ef829e74471eef2ab0adfac9fad361c71967`（对照官方）；`787f87af8420e55fb7f3c51e254db696e6eb3ab2`（Preview 注释所钉官方）
- 官方源码路径：`packages/local-runtime-v2/`、`packages/harness/`、`packages/agent-tools/`（官方 Bunny 实现）；移动端 fork 快照 `mcode-webui/minimax-code@97818b2` 无 bunny 文件/无 assignment_create
- 官方函数：不适用（版本事实项）
- 官方代码行号：不适用
- 移动端仓库 SHA：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`
- 移动端源码路径：`dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35`（产品 fork pin 97818b2）、`dsh-go/tooling/mobile-runtime-bundle/prepare-product.py:34`（`PREVIEW_PIN=787f87a`）、`dsh-go/tooling/android-node-probe/bunny-preview.mjs:75`、`dsh-go/app/android/app/src/main/kotlin/.../runtime/BotCodeAssets.kt:49`（preview 用 787f87a，否则 97818b2）、`dsh-go/tooling/bunny-plugins/build.mjs:9`（按 83d6ef82 构建 bunny-plugins）
- 移动端函数：不适用（版本/入口常量）
- 移动端代码行号：见上各文件行号
- 状态：DIFFERENT
- 证据等级：STATIC
- 官方实际行为：官方 main 83d6 的 Bunny = `local-runtime-v2`（service/bunny、assignment、coordinator-text、working-state、memory-system）+ `harness`（prompt assembly、tool catalog、turn-wake）+ `agent-tools`（desktop local-assignment-tools 等）；UI 通过官方入口启动。
- 移动端实际行为：① 产品 fork pin `97818b2`（2026-10-31）解压完整 `packages/` 后 `find -iname '*bunny*'` 为 0、`rg assignment_create` 无命中、`local-runtime-v2/src/service/` 下无 `bunny/`、`coordinator-text/`、`working-state/`、`memory-system/`；② Bunny Preview 以 `BUNNY_PREVIEW=true` 启动，入口 `bunny-preview.mjs`，Import 大量自研 `bunny-*.mjs`，所钉官方版本为 `787f87a`（与 83d6 相差 6 天/若干提交）；③ 产品 Kotlin 资产选择在 preview 时用 787f87a、否则 97818b2（`BotCodeAssets.kt:49`）；④ `dsh-go/tooling/bunny-plugins/build.mjs:9` 按官方 `83d6ef82` 构建 bunny-plugins。以上四条并存，说明“产品默认入口是否使用官方 83d6 Bunny 栈/插件”在当前快照中不能仅凭静态源码下单一结论。
- 用户可感知影响：如果用户运行的是非 Preview 产品入口，可能看到的是基于 97818b2 的行为（无官方 Bunny）；Preview 才看到自研 Bunny 栈（本文档所对照的“移动端实际行为”）。插件构建用 83d6 与否也会影响实际能力集合。
- 已有测试：`dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.test.mjs`（pin 真值）、`product-bootstrap.test.mjs`、`runtime-bundle.test.mjs` 存在；本轮未运行。
- 新增复现测试：T 列表未单列；建议 V3 附加“入口与 pin 断言”（计划中），本阶段未编写、未运行。
- 建议修改文件：本项不改产品源码，作为对齐开发前置决策项写入 `14-DEVELOPMENT-BACKLOG.md`；涉及文件：`upstream-runtime-pin.mjs`、`prepare-product.py`、`BotCodeAssets.kt`、`bunny-plugins/build.mjs`、`bunny-preview.mjs`。
- 建议实现方式：在开发任务卡中先确认产品默认入口与 Preview 的 Bunny 来源（继续自研栈 vs 引入官方 83d6 模块 vs bunny-plugins 通路），再决定哪些官方 TS 模块直接复用、哪些 Android 适配；不得在未确认前悄悄切入口或修改 pin。
- 依赖模块：移动端打包/构建（prepare-product、bunny-plugins）、Kotlin 资产选择、Preview 入口。
- 验收标准：团队明确记录“产品入口 → Bunny 实现来源 → 官方 pin”的唯一映射；任何入口切换有回归测试与文档；不修改 pin 除非任务明确允许。

---

## 3. 移动端新增能力（官方 83d6 无对应，非缺陷）

以下能力在官方 83d6 主对话工具面/契约中未发现等价物，属移动端扩展或 Android 必要适配，对齐开发时应登记为 `DIFFERENT`/`MOBILE_ADAPTED` 而不是判官方缺失或移动端缺陷：

| 能力 | 移动端位置 | 归类 | 说明 |
|---|---|---|---|
| `depends_on` / waiting plan / `assignment_replan` | `bunny-chief.mjs:25,30`；`bunny-chief-autonomy.mjs:38-120` | 扩展（C-G17） | 见 C-G17 |
| `media_description_search` | `bunny-chief.mjs:24` | 扩展 | 仅检索本项目已批准媒体描述/转录，第二/三阶段核对数据源 |
| `session_send`（跨会话 peer 参考消息） | `bunny-chief.mjs:26-27` | 扩展 | 官方有 `peer` 唤醒原因但 39 工具中无同名工具 |
| `session_list/session_get/session_messages` | `bunny-chief.mjs:31-34` | 扩展 | 移动端任务浏览工具，官方快照无此三工具 |
| 虚拟文件系统 `/deliverables`、`/attachments` + `read/write/edit/grep/glob` | `bunny-file-tools.mjs:19-31`；`systemPromptFor` `bunny-actions.mjs:583` | MOBILE_ADAPTED | Android 无桌面 cwd，改用交付物库与当前轮附件视图 |
| 交付物工具集（deliver/list/read/edit/rename/move/delete 等） | `bunny-actions.mjs:72-192` | MOBILE_ADAPTED | 移动端交付物库 |
| `run_code` 受限离线 JS | `bunny-actions.mjs:62-72`；`bunny-js-runtime.mjs`/`bunny-code-executor.mjs` | MOBILE_ADAPTED | 替代桌面 `bash`/本地执行（官方另有 PTC） |
| `browser` / `phone_flow` / `mmx` / `ubuntu_*` / 远程 MCP 工具 | `bunny-browser.mjs`、`bunny-phone.mjs`、`bunny-mmx.mjs`、`bunny-ubuntu-runtime.mjs`、`bunny-mcp-catalog.mjs` | MOBILE_ADAPTED | Android 设备能力与远程工具；官方主对话主动屏蔽 operator 工具 |
| 审批卡（`APPROVAL_ACTIONS`、sensitive/destructive 风险） | `bunny-actions.mjs:194-198`；`bunny-permissions.mjs` | MOBILE_ADAPTED | 移动端交互与安全边界；官方为桌面权限模式 |
| `cron` 的 `kind: reminder/task` 与本地通知 best effort | `bunny-cron-tools.mjs:19-22` | MOBILE_ADAPTED | Android 后台调度差异（见 C-G15） |
| `task_append`、helper `task/task_query/task_output/task_stop` 的运行时注入 | `bunny-actions.mjs:2400-2435` | 扩展/适配 | 官方快照有 `task/task_query/task_output/task_stop`，无 `task_append`（官方 builtin-defs 有定义但不在快照 39 内） |

## 4. 已对齐/同名工具（ALIGNED 或名称一致）

- 名字一致的官方工具（详见 `chief-tools.json` 对比）：`bunny_task_space_list`、`bunny_task_space_get`、`bunny_task_space_create`、`bunny_task_space_update`、`bunny_task_space_context_read`、`bunny_task_space_context_write`、`bunny_task_model_list`、`bunny_task_model_set`、`assignment_create`、`assignment_send`、`assignment_summary`、`assignment_cancel`、`assignment_stop`、`send_to_user`、`cron_create`、`cron_read`、`cron_update`、`cron_delete`、`self_reminder`、`ask_user`、`web_fetch`、`web_search`、`task`、`task_query`、`task_output`、`task_stop`、`conversation_search`、`conversation_read`、`read`、`write`、`edit`、`grep`、`glob`、`skill`。
  - 说明：名称一致不等于参数/语义完全一致；`assignment_*` 见 C-G16，`cron/self_reminder` 见 C-G15，文件工具见 MOBILE_ADAPTED（虚拟路径）。
- 相同语义且行为一致的机制：回合上限 6 / 提示点 3、4（C-G14 主体一致）；`send_to_user` 的“唯一对用户发言渠道 + content 多条 + end_turn”（除 C-G18 的 `quote_question` 外）；`conversation_search/conversation_read` 的只读检索定位；`task` 仅 explore/verifier 只读 helper 的定位。

## 5. 与第二阶段/第三阶段/第四阶段的衔接

- 第二阶段 Memory（05–08）将细查 C-G04/C-G05 背后的官方 `service/bunny/memory`、`service/memory-system`、`service/working-state` 与移动端 `bunny-notes/bunny-preferences/bunny-briefs/bunny-context-store` 的写入/检索/注入链路，本文档只给 Chief 侧缺口。
- 第三阶段 Context（09–12）将细查 C-G02 的注入位置对缓存/上下文预算的影响、X05 模型切换、压缩算法与恢复。
- 第四阶段 T01–T18 将为本文件每条差异补齐“新增复现测试”的真实文件与运行结果；本阶段所有“计划”均未声称已执行。

## 6. 自检（阶段 1 范围）

- 所有官方路径/行号均来自 `83d6ef82` 快照；`bunny-prompt.ts` 实际路径为 `packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts`（02 文档已用该路径）。
- 所有移动端路径/行号均来自 `bf0c3460` 工作树；`bunny-actions.mjs:580-584` 为 `systemPromptFor`，`1391-1412` 为 `buildSystem`，`1420-1434` 为 snapshot/plannedSystem。
- `MAX_REVIEW_RETRIES` 值为 2（`review-give-up.ts:26`，26 是行号不是值），已在 C-G13 中修正表述。
- `depends_on` 在官方 83d6 的 `local-runtime-v2/src`、`agent-tools/src`、`harness/src` 检索无命中（C-G17）。
- 未把官方提示词规则写成宿主强制；未把移动端扩展判为缺陷；未用百分比估计完成度。
