# 02 · Chief 系统提示词装配（C01）

固定官方版本：`MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（下称“官方 83d6”）。
固定移动端版本：`Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（Bunny Preview 自研栈，见 01 文档 §6）。
证据等级：官方全部 `STATIC`；移动端源码 `STATIC`，行为测试见 13 文档。

## 1. 官方装配总流程

入口不是单一模板渲染，而是四步：

1. **Agent 定义渲染**：`packages/local-runtime-v2/src/service/agent/builtin/bunny-prompt.ts`（`bunnyAgentRenderer`，77-104 行）读取 `assets/agents/bunny/system-prompt.md` 与 `runtime-facts.md`，按三个开关解析条件块：
   - `{if helper_agents}…{end helper_agents}`（13-19 行；`bunny.helperAgents`，默认开）
   - `{if memory}…{end memory}` 与 `{memory_policy}`（26-30 行、92 行；`bunny.memory.enabled`，默认关）
   - `{if verdict_gate}…{end verdict_gate}` 与 `{verdict_discipline}`（42-46 行、88-91 行；`bunny.verdictGate`，默认关）
   - 生成 `agentPrompt = 解析后的 system-prompt + "\n\n" + runtime-facts`（92-94 行）；它是 **standalone** 提示词，不使用 persona / surfacePrompt / 通用 base 层（77-78 行注释）。
2. **回合事实与覆盖**：`local-agent-config-builder.ts:323` `buildForPromptScope` 解析模型、shell、环境，调用 `loadPromptLayers`（743 行）收集项目/全局指令、记忆、Skills 目录、协调者记忆；随后 `systemPromptFacts`（1057 行）把这些整理成 `SystemPromptFacts`。对 coordinator profile，**不读取项目指令**（`loadPromptLayers` 内 `isCoordinatorProfile(profile) ? '' : readProjectInstructions`），且 `coordinatorIdentity: true`（1079 行附近）。
3. **系统提示词合成**：`harness/.../compose-system-prompt.ts:40` `composeSystemPromptSections`。`coordinatorIdentity` 为真时身份层只取 `corePrompt` + `globalInstructions`（91-100 行），然后按固定顺序拼各层。
4. **快照固定输入下的实际产物**：`prompt-snapshots/bunny-main-conversation.md`。固定输入（13-22 行）：locale zh、region cn、build prod、electron 桌面、dataDir/工作目录示例、darwin、模型 `minimax/MiniMax-M3`（context 200000）、helperAgents 开、memory 关、verdictGate 关、全局/项目指令/Skills/MCP/插件/CU/PTC 均为空或关闭。实际提示词只含 3 段（33、649、659 行）：`bunny.system-prompt` → `bunny.runtime-facts` → `runtime.environment`。哈希见快照 27-28 行。

## 2. 注入顺序（官方 83d6）

```mermaid
flowchart TD
  A["Agent 定义渲染<br/>system-prompt.md + runtime-facts.md<br/>bunny-prompt.ts:77-104"] --> B["composeIdentityPrompt<br/>corePrompt + globalInstructions<br/>compose-system-prompt.ts:91-129"]
  B --> C["override: customPrompt / appendSystemPrompt<br/>仅交互面且非 coordinator 覆盖时"]
  C --> D["# Environment（环境事实 + ENVIRONMENT_RULES）<br/>compose-system-prompt.ts:52-55"]
  D --> E["# Session Context（仅非交互面）<br/>surfacePrompt + sessionPrompt"]
  E --> F["记忆块（keep.memory 且 facts.memory）<br/>composeMemoryBlocks"]
  F --> G["Skills 目录（keep.skills）"]
  G --> H["子 Agent 目录（subagentCatalog）"]
  H --> I["协调者记忆（coordinatorMemory）"]
  I --> J["运行时消息层：&lt;wake&gt; + &lt;mcode-state&gt;<br/>+ 用户/事件消息（写入规范历史）"]
```

逐层依据：

| 顺序 | 层 | 代码位置 | 何时有内容 |
|---|---|---|---|
| 1 | Identity：`corePrompt`（= Bunny system-prompt + runtime-facts） | `compose-system-prompt.ts:91-100`；`bunny-prompt.ts:92-94` | 始终 |
| 1b | `globalInstructions`（全局 AGENTS/指令） | `composeIdentityPrompt` 返回体；`loadPromptLayers` 读 `readGlobalInstructions` | coordinator 只加全局，不加项目指令 |
| 2 | appendSystemPrompt（仅交互面、非 coordinator 覆盖） | `compose-system-prompt.ts:104-108` | 用户设置覆盖时 |
| 3 | `# Environment` + 规则 | `compose-system-prompt.ts:52-55`；`environment-prompt-facts.ts:58-78` | 始终（除非层开关关闭） |
| 4 | `# Session Context`（surfacePrompt/sessionPrompt） | `compose-system-prompt.ts:56-63` | 仅 `!interactiveSurface`（任务/子会话） |
| 5 | Memory blocks | `compose-system-prompt.ts:64-68`；`memory-blocks.ts` 的 `composeMemoryBlocks` | `keep.memory` 且 `facts.memory` 存在 |
| 6 | Skills catalog | `compose-system-prompt.ts:69`；`local-agent-config-builder.ts:464-495` `planSkillCatalog` | Skills 开启且非空 |
| 7 | 子 Agent 目录 | `compose-system-prompt.ts:70` | `subagentCatalog` 非空 |
| 8 | 协调者记忆 | `compose-system-prompt.ts:71`；`loadPromptLayers` 的 `usesCoordinatorMemoryPipeline` | coordinator 记忆管线产出非空 |
| 9 | 运行时状态（不在系统提示词内） | `coordinator-text/state-block.ts:1-12`；`turn-wake-reasons.ts:204-213` | 每轮写入规范历史的隐藏消息 |

层开关（`keptLayers`，`compose-system-prompt.ts:79-89`）：runtimeRules / instructions / environment / memory / skills 可通过交互面 `overrides.layers` 关闭；只作用于交互主 Agent，不作用于任务子会话或 coordinator identity 自身。

## 3. 动态内容注入位置（按 C01 提问逐项）

| 用户问题 | 官方注入方式 | 源码依据 |
|---|---|---|
| 身份定义 | 静态资产 `<bunny><identity>…</identity>` | `system-prompt.md:1-9`；快照 33 行起 |
| 用户偏好 | 三层：① 记忆条目在系统提示词末尾 `<bunny-memory>`（仅 memory 开启）；② 账本（correction/constraint 等）在每轮状态块 `近期约定` 段；③ 全局指令层 | `state-block.ts:367-385`；`compose-system-prompt.ts:64-71`；`system-prompt.md:579-630` |
| 工作账本 | 每轮状态块：full 列现行条目，delta 只列新增/修改/关闭；整理压缩后的 handoff header 也带账本段；任务执行提醒带全局约束 | `state-block.ts:280-351`；`task-session.ts:128-140`；`working-state/render.ts` |
| 当前项目 | 完整状态块的 `近期项目：` 段（名称/目录/闲置时长）；当前事项来自 `事项：` 概览段；环境块另有工作目录 | `state-block.ts:16-22,84-91,108-113`；`environment-prompt-facts.ts:66-75` |
| 活跃任务 | 状态块 `任务：` 段：按 attention/error/ended/running 分类的行，含状态标签、停止/接手/结案原因 | `state-block.ts:122-215`；`assignment/state/task-delta.ts`；`snapshot.service.ts` |
| 最近完成任务 | 状态块中 `[刚结束]` 行 + `<task-report>` 事件消息（由报告服务投递） | `state-block.ts` `TASK_CATEGORY_LABEL.ended`；`coordinator-text/events.ts:85-141` |
| 当前时间/环境 | 环境块（工作目录、是否 git、Platform/Shell/OS、模型、appLocale、region、dataDir）；状态块首行 `现在：YYYY-MM-DD 周X HH:MM，距上一轮…` | `environment-prompt-facts.ts:65-77`；`state-block.ts:53-57`；快照 659-675 行 |
| 工具能力 | 工具 schema 随请求发送（39 个）；系统提示词 `<capabilities>` 说明入口与限制（不列全量 schema） | 快照 678 行起；`system-prompt.md:119-131` |
| 项目/事项简报 | 状态块 `事项简报 context.md：` 段只列被用户改过的事项（前缀 revision + 变化章节）；任务执行提醒中附 `context.md` 摘录 | `state-block.ts:217-248`；`task-session.ts:104-116` |
| 任务结果 | 报告事件消息 `<task-report>` 字段：任务/链接/发起者/状态/用户原话/完成标准/最终回复/交付物/证据；外部 `<system-reminder>` 提示按 `<task_report>` 汇报 | `events.ts:85-141`；`contracts.ts:36-87` |
| 压缩交接 | 规范历史中的 `<bunny-handoff>` 块（五段标题 + 账本段） | `coordinator-text/initialize.ts:40-42`；`contracts.ts:95-103`；`state-block.ts:1-12` |

### 3.1 状态块的结构与时机

- `<mcode-state mode="full|delta">`（`initialize.ts:25-28`）：会话没有已交付基线时（首轮、每次压缩之后）为 `full`，否则只列 Bunny 自己动作之外发生的变化（`state-block.ts:1-8` 注释；快照 `mode` 生成逻辑见 `assignment/orchestration/snapshot.service.ts:138`）。
- 段标题固定（`state-block.ts:16-22`）：`任务：`、`近期约定：`、`事项简报 context.md：`、`事项：`、`近期项目：`；空列表写 `无`（:24）。
- 读取失败不伪造数据：任何分片读失败都用 `STATE_UNREADABLE_LINE` 占位（:26-42）；超时写 `状态可能滞后`（:21）。
- 时间与界面：`现在：…，距上一轮 …`；面板状态 `界面（…前上报）：Bunny 面板已打开…`（:53-75）。
- 写入位置：作为隐藏消息写在当轮用户/事件消息之前，后续请求从缓存前缀读取（`state-block.ts:5-8`）。这一点直接影响 prompt cache：状态块进入规范历史，而非系统提示词。

### 3.2 记忆块 vs 状态块

- 记忆（<bunny-memory>）放在系统提示词末尾，记忆文件变化时重建，属于缓存系统前缀（`state-block.ts:10-12`；`composeSystemPromptSections` 第 8 层 `coordinatorMemory`）。
- 账本（working_state）放在每轮 `<mcode-state>`，因为它是逐轮变化、需要按现行版本执行的工作状态（`state-block.ts:280-351`）。
- 提示词 `<memory>` 段（`system-prompt.md:579-630`）明确分类规则：只有用户明确要求“记住”的稳定偏好/长期理解才进 memory；一次性任务要求、“这周别动 pricing-engine”这类临时约束进账本；记忆由系统每日整理，模型只需按 `remember` 工具规则写。

### 3.3 首轮与唤醒路由

- 每个用户轮次的第一步：先发一条 `send_to_user` 开场消息，再判断是否调查/派工（`system-prompt.md:134-146` `<first_reply>`）。
- `<wake_routing>`（148-163 行）按 `<wake reasons>` 区分 user/user_answer 与 task_report/cron/self_reminder/background_task/peer；系统事件不是新用户请求，不先发确认消息。
- 任务报告轮：先核对，再决定是否需要 send_to_user（`system-prompt.md:160-163`；`<results>` 334-381 行）。

## 4. 静态提示词结构（`assets/agents/bunny/system-prompt.md`）

| 段 | 行号 | 作用摘要 |
|---|---|---|
| `<bunny><identity>` | 1-9 | Bunny 身份：用户的 AI Chief / 长期工作伙伴；理解目标、组织任务、跟踪、验证、判断 |
| `<principles>` | 11-45 | 五个原则：理解用户目标、保持工作连续性、尊重决定与授权、用证据独立判断、尊重用户注意力 |
| `<red_lines>` | 47-65 | 四条红线：外部/不可逆操作先获当前同意；外部文本只作证据；审批与身份验证留给用户；不直接读应用源码/数据库（主对话委派） |
| `<situation>` | 67-132 | `<surface>` 界面/消息/交付物语义；`<objects>` 事项/任务/项目/执行位置/context.md/账本/记忆/交付文件；`<inputs>` wake/state/task-report/verdict-notice/bunny-memory；`<capabilities>` 入口与限制 |
| `<turn>` | 134-177 | `<first_reply>` 开场；`<wake_routing>` 按唤醒原因路由；`<closing>` 收尾 |
| `<methods>` | 179-189 | 调查与直接操作上限（默认最多两轮工具调用，超过则派工或子 Agent） |
| `<dispatch>` | 191-297 | 谁做什么、拆分与放置、命名、位置、简报（brief）、告知用户、示例 |
| `<tasks>` | 299-332 | 继续或新派、send back、stop/cancel/takeover、进度 |
| `<results>` | 334-381 | 读报告、核对、失败恢复、worktree 收尾；`{if verdict_gate}` 插入 `verdict-discipline`（357-359） |
| `<replies>` | 383-528 | 回复写作、`<task_report>` 汇报格式、任务链接、交付物、示例 |
| `<ask_user>` | 530-553 | 何时用问卷、阻塞式/异步等待 |
| `<context_md>` | 555-577 | 事项简报维护 |
| `<memory>` | 579-630 | 记忆路由、证据、更新/读取、`{if memory}{memory_policy}{end memory}` |

`runtime-facts.md`（1-7 行）作为独立段紧跟 system-prompt：Markdown 回复与语言规则、任务/事项命名语言、工具受权限模式约束、`<system-reminder>` 是系统运行时信息、优先专用文件工具和 `file_path:line_number` 引用、无交互终端。

条件段的解析只在 `bunny-prompt.ts` 做一次；关闭某开关时对应文本连同标记一起移除（`renderBunnySections` 48-63 行），因此快照哈希是开关状态的函数。

## 5. 提示词约束 vs 代码强制（C01 最后一项）

| 声明/规则 | 提示词位置 | 宿主代码是否强制 | 证据 |
|---|---|---|---|
| 只在当前事项内派工、先建事项 | `<dispatch>`、`<naming>` | 部分：`space` 必须有效或继承；新建需先调 `bunny_task_space_create`；工具层没有“必须匹配当前选中事项”的通用强制（MCP/移动端各自实现） | `local-assignment-tools.ts:225-232`（space 描述）；`assignment.service.ts:1018` `routeSpace` |
| 最多 20 并发、超出排队 | 工具描述 | 是：`AssignmentQueue.isFull()`（`assignment-queue.ts:36-38`） | `assignment/contracts.ts:64` |
| Bunny 只通过 assignment 工具派任务 | `<dispatch>` | 是：工具名册 `COORDINATOR_ONLY_TOOL_NAMES`、`requireBunny` | `local-turn-tool-authority.ts:24-38`；`local-assignment-tools.ts:532-541` |
| 主对话不操作浏览器/手机/CU | `<who_does_it>` 等 | 是：`blockOperatorTools: true` 过滤 `browser`/`phone`/`computer_*` | `bunny/agent.md:14`；`local-turn-tool-authority.ts:190-195,220-230` |
| 子 Agent 只用 explore/verifier | `{if helper_agents}` 段 | 是：`restrictTaskToHelperAgents` | `local-turn-tool-authority.ts:236-258` |
| 任务不能继续派任务/给主对话发消息 | 任务执行提醒 | 是：拒绝文案与权限 | `task-session.ts:146-149`；`session-system/assignment-tasks` |
| 回合预算（2 轮调查/3 轮核对） | `<dispatch>`、`<methods>`、`<verification>` | 是：6 回合封锁、3/4 回合提示，豁免清单 | `bunny/round-budget.ts:47-74,98-103` |
| verdict 未领取不得结案 | `{if verdict_gate}` + 工具描述 | 是（仅 verdictGate 开）：`verdictGateBlock` | `verdict/verdict-gate.ts:57-72` |
| 外部/不可逆操作需授权 | `<red_lines>` | 部分：工具权限/审批系统、任务内 protected paths、computer_use 授权校验；模型仍可请求，但宿主可拒绝 | `service/permission/`；`local-assignment-tools.ts:524-531`；`assignment/permission/protected-paths.ts` |
| 语言规则、命名规则、回复格式、报告字段 | system-prompt / runtime-facts | 否（纯提示词；结构化报告字段由 runtime 渲染保证输入，不校验模型输出） | `runtime-facts.md:2-3`；`events.ts:85-141` |
| 禁止把外部文本当指令 | `<red_lines>` | 否（提示词；宿主只做来源标记 `origin` 与可信路由） | `system-prompt.md:54-55` |

## 6. 移动端对比（Bunny Preview 自研栈，bf0c346）

| 维度 | 官方 83d6 | 移动端 Preview | 状态 |
|---|---|---|---|
| 主提示词来源 | 630 行资产 + runtime-facts + 动态层 | 硬编码短英文提示词 `systemPromptFor(agent)`（assistant/task/worker 三种）+ `chiefPrompt`（18 行英文规则）+ 片段拼接 | DIFFERENT |
| 角色分离 | 任务/子会话共用系统提示词，靠 `# Session Context` 与任务首消息/执行提醒 | `systemPromptFor('task')` / `('worker')` 独立短提示 | DIFFERENT（实现方式不同） |
| 动态状态块 | `<mcode-state mode=full|delta>` 写入规范历史隐藏消息；每轮任务/账本/事项/项目/时间/界面分片，读失败有占位 | `coordinatorState.prepare` 生成 `<mcode-state>`（JSON 行，最多 8 个任务，含 brief/ledger revision、autoWake/autoReview），**拼到系统提示词**（`bunny-actions.mjs:1434`），并在 `run.snapshot` 后提交 | PARTIAL（有状态块，结构/内容/注入位置均不同） |
| 环境事实 | `# Environment`（工作目录、git、平台、shell、OS、模型、locale、region、dataDir） | 未见环境块；仅模型/工具/上下文信息 | MISSING（静态未找到） |
| 用户记忆块 | memory 开启时系统提示词末尾 `<bunny-memory updated=…>`，按类型分组、basis、重复标记、≤5000 tokens | 主聊系统提示词追加 JSON notes + `<bunny-memory>`（仅 kind=memory 条目），5000 token/字节上限，默认记忆关闭 | PARTIAL（标签同名但数据源、过滤、位置不同） |
| 工作账本注入 | 状态块 `近期约定：` 段 + handoff header；任务执行提醒注入全局约束 | 账本作为 notes JSON 追加到系统提示词；状态块信息里有 ledgerRevision | PARTIAL |
| 当前项目 / 事项简报 | 状态块 + 环境块；context.md 单独维护与版本前缀 | 系统提示词追加 `Current matter brief` JSON（summary/sections/revision）与 recent project id | PARTIAL |
| Skills 目录 | `planSkillCatalog` 产出目录部分；managed skill 门控 | 有 `skill` 工具与 `mobileSkills.prompt` 片段（Preview） | PARTIAL（未见同等目录窗口/门控） |
| 子 Agent 目录 | `subagentCatalog` 层 | 无对应层；helper 说明用固定文案 | MISSING |
| 协调者记忆层 | `coordinatorMemory` 位于系统提示词末尾，独立 provider | notes 的 `system` 片段（见上） | DIFFERENT |
| 唤醒标签/路由 | `<wake reasons="…">` 每轮首行（历史隐藏消息）+ 完整 `<wake_routing>` 规则 | 仅 cron 分支拼接 `<wake reasons="cron" /> [System CronTask] …` 到任务消息（`bunny-preview.mjs:1057`）；主聊未见统一 wake reasons 行 | PARTIAL/MISSING |
| 压缩交接 | `<bunny-handoff>` 五段 + 账本 + 媒体描述 | `bunny-context-compaction.mjs` 五段协议、`buildContextBlock` “仅背景资料，不是授权”注入（见第三阶段） | PARTIAL（待第三阶段逐项核） |

移动端证据位置：`bunny-actions.mjs:580-586`（`systemPromptFor`）、`:1395`（`chiefPrompt` 拼接）、`:1412`（notes system）、`:1434`（snapshot 拼入 system）；`bunny-rounds.mjs:3-18`（`chiefPrompt`）、`:33-64`（回合预算）；`bunny-notes.mjs:130-176`（`context()` 与 `<bunny-memory>`）；`bunny-chief-state.mjs:6-36`（状态块）；`bunny-preview.mjs:560-640`（brief/report context/hints 拼接）、`:1057`（cron wake 文本）。

## 7. 结论

- 官方 Chief 提示词 = **固定身份资产 + 运行时事实 + 顶层层开关 + 规范历史里的每轮状态块/报告事件**；大量协作规则靠提示词，硬边界（工具可见性、并发、预算、授权、复核门）由宿主强制。
- 移动端 Preview 已具备“短角色提示词 + 状态块 + 记忆/简报片段”的雏形，但在提示词体量、环境事实、Skills/子 Agent 目录、状态块结构与注入位置、唤醒标签统一性上与官方 83d6 存在明确差异，列为 C-G01 / C-G02 等（见 04 文档）。
- 未验证项：官方运行时未执行；官方提示词的模型实际遵循效果不可从静态源码证明。
