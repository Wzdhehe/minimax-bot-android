# 03 · Assignment 生命周期与 Chief 行为契约（C03–C10）

官方版本：`83d6ef829e74471eef2ab0adfac9fad361c71967`。移动端：`bf0c346` 的 Bunny Preview 自研栈（对照官方 `787f87a` 注释，见 01 文档 §6）。
证据等级：官方 `STATIC`；移动端 `STATIC` + 可执行测试（见 13 文档）。未执行的官方行为不写成实测。

## C03 直接回答 vs 派发任务

| 决策 | 由谁控制 | 证据 |
|---|---|---|
| 直接回答 / 自己调查 | 模型 + 提示词；宿主只给调查轮数预算 | `system-prompt.md:179-189`（`<methods>` 最多两轮工具调用）、`:191-206`（`<who_does_it>`）“不清楚就先做最多两轮” |
| 自己调用工具 | 模型；工具目录由宿主门控（无 bash/read 给 Bunny，见工具清单） | 快照 678-2556 行；`local-turn-tool-authority.ts:24-38` |
| 创建独立任务 | 模型调用 `assignment_create`；宿主强制：非 Bunny 会话拒绝、并发 20、done_when 合法性、授权校验 | `local-assignment-tools.ts:546-612`；`assignment.service.ts:573-590,864-939` |
| 请求用户补充信息 | 模型用 `ask_user`（阻塞/异步）；或 `send_to_user` 先问再结束 | `system-prompt.md:530-553`；快照 `ask_user` 1874-2016 行 |
| 发起多个并行任务 | 模型在一个回合内多次调用 `assignment_create`；宿主逐个校验名额/排队 | `local-assignment-tools.ts:546`；`assignment-queue.ts:36-38` |
| 保持原任务继续工作 | 模型调用 `assignment_send`；运行中默认 steered，空闲/已完成 activated | 快照 1351-1412 行；`local-assignment-tools.ts:614-656`；`assignment.service.ts:506-545` |
| 复用历史任务 | 模型先 `session_list/session_get/session_messages` 再决定 send；`takes_over` 仅用于不可恢复任务；闭环任务用 send | `system-prompt.md:299-332`；快照 `takes_over` 描述 1193-1349 行；`assignment.service.ts:328-383` |
| 暂停等待 | 任务自身等审批/回答时状态 waiting_approval / waiting_answer，不占并发槽；主对话用 `assignment_stop` 停当前轮次（任务保持打开） | `assignment/contracts.ts:42-53`；快照 1493-1513 行 |
| 主动放弃/取消 | 模型调用 `assignment_cancel`（永久取消）或 `assignment_stop`（仅当前轮） | 快照 1466-1513 行；`local-assignment-tools.ts:679-710` |
| 硬性宿主决策 | 派发/追加/停止/取消/汇总都要求调用者是活跃 Bunny 会话；任务内不能再派任务 | `requireBunny`（`local-assignment-tools.ts:532-541`）；`requireAssigner`（`assignment.service.ts:1155-1162`，注释明确任务树只有两级）；`NESTED_TASK_REFUSAL`（`task-session.ts:146`） |
| 配置控制 | helperAgents、verdictGate、memory 开关改变提示词与工具面；任务模型只能由用户设置（`bunny_task_model_set`），`assignment_create` 没有 model 参数 | `config/src/bunny-config.ts:482-524`；`local-assignment-tools.ts:508-511` 注释；快照 `bunny_task_model_set` 1168-1191 行 |

结论：C03 的“是否派发”本身不是宿主写死的规则，而是 **提示词 + 模型判断**；宿主强制的是工具权限、并发、任务树深度、授权、复核门与回合预算。

## C04 工具清单与 assignment 生命周期

### C04.1 主助手可用工具（快照固定输入，39 个）

解析快照 678-2556 行得到（名称、起始行）：

`read`(680)、`write`(713)、`edit`(739)、`bash`(776)、`grep`(811)、`glob`(877)、`skill`(927)、`bunny_task_space_list`(948)、`bunny_task_space_get`(964)、`bunny_task_space_create`(989)、`bunny_task_space_update`(1026)、`bunny_task_space_context_read`(1066)、`bunny_task_space_context_write`(1091)、`bunny_task_model_list`(1152)、`bunny_task_model_set`(1168)、`assignment_create`(1193)、`assignment_send`(1351)、`assignment_summary`(1414)、`assignment_cancel`(1466)、`assignment_stop`(1493)、`send_to_user`(1515)、`cron_create`(1555)、`cron_read`(1671)、`cron_update`(1718)、`cron_delete`(1809)、`self_reminder`(1834)、`ask_user`(1874)、`request_feature_enable`(2018)、`web_fetch`(2041)、`web_search`(2092)、`task`(2125)、`task_query`(2172)、`task_output`(2223)、`task_stop`(2254)、`tool_search`(2279)、`mcp_invoke`(2319)、`conversation_search`(2352)、`conversation_read`(2411)、`working_state`(2442)。

快照外按开关出现的工具：
- `assignment_claim_verdict`：仅 `verdictGate=true` 注册（`local-assignment-tools.ts:360-374,711-729`）。
- `assignment_create.review_of`：仅 `verdictGate=true` 出现在 schema（同上 `143-175,279-285`）。
- `remember`：coordinator 且有 memoryPipeline 时允许（`local-turn-tool-authority.ts:128-129`；`remember.tool.ts`）；快照 fixed input 记忆关所以未列出。
- `run_code`：PTC 开启的回合才进入目录（快照固定输入 PTC 关，故未列出；相关代码 `harness/src/agent-host/execution/ptc/`、`harness/src/engine/kernel/turn-runtime.ts:87`）。
- `project_list` 等动态/按 Skill 门控工具：`COORDINATOR_HIDDEN_TOOL_NAMES` 之外的命名空间工具按 allowlist/Skill 出现（`local-turn-tool-authority.ts:59-67`；工具描述里 `project_list` 见 `system-prompt.md:119`）。

### C04.2 `assignment_create`

| 项 | 官方定义 | 证据 |
|---|---|---|
| 必填 | `title`(string nonempty)、`content`、`done_when`(array min 1)、`user_words` | 快照 1193-1349 行；`createSchema` `local-assignment-tools.ts:203-270` |
| 可选 | `attachments`、`project`、`space`、`worktree`(default false)、`agent_name`、`request_id`、`takes_over`、`computer_use`；verdictGate 开启时 `review_of` | 同上 |
| done_when 项 | 字符串，或 `{text, check:{kind:'file_exists'|'contains'|'not_contains'|'heading', file, all?, any?}}`；校验失败拒绝（`checkProblem`） | `local-assignment-tools.ts:134-180` |
| 校验流程 | 非空校验 → checkProblem → requireBunny → 可选 GPU/computer_use 授权校验 → verdictGate 关闭时拒绝 `review_of` → `adapter.createAssignment` | `local-assignment-tools.ts:552-611` |
| 默认值 | `worktree=false`；`attachments` 省略=本轮用户附件全部附带（最多 64 个、总计 256 MiB、秘密路径排除，本轮用户附件豁免）；`space` 省略时由运行时按当前 launch dir/项目回退；`agent_name` 省略=用户主 Agent；`reportBack=true` | schema 描述；`local-assignment-tools.ts:594-603`；`assignment-queue.ts:68-90` 注释 |
| 幂等 | `request_id` 作为 caller+requestId key；重复请求返回 `reused:true`（同进程 in-flight map + 持久 replay） | `assignment.service.ts:573-590,1113-1121`；`AssignmentAccepted.reused`（`contracts.ts:152-174`） |
| 返回 | `sessionId,title,projectDir,projectName,agentName,status:'accepted',reused,space?,locationHint?,executionLocation{directory,label},queued?,worklineId?,reportBack,attachments?` | `contracts.ts:152-174`；`assignment.service.ts:1123-1146` |
| 持久化 | 任务记录 `SessionAssignment`（goal/doneWhen/userWords/reviewOf/pendingStart/verdict/reviewTask/completion 等）；会话记录 `purpose=createBunnyAssignmentPurpose(caller)` | `assignment.service.ts:941-977,979-1016`；`session-system/assignment-tasks/repo/` |
| 失败处理 | 创建前所有可拒绝检查先做；创建后失败删除会话、释放执行位置；`TakesOver` 原任务在替换启动前关闭；验证/条目失败抛结构化错误 | `assignment.service.ts:864-939`（try/catch 清理） |

### C04.3 `assignment_send`

| 项 | 官方定义 | 证据 |
|---|---|---|
| 必填 | `session_id`、`content`、`reason ∈ {rework,supplement,decision}` | 快照 1351-1412 行；`local-assignment-tools.ts:286-305` |
| 可选 | `attachments`（只校验可读，不套新建任务的排除/大小限制）、`next_turn`(默认 false)、`computer_use` | 同上 |
| 投递模式 | 描述：运行中→steered（并入当前轮）；空闲/停止/已完成（含复核/用户关闭）→activated（新一轮并回报）；`next_turn=true`→queued。取消/被接手任务不可恢复 | 快照工具描述；`local-assignment-tools.ts:631-636` |
| 继承 | 目标是 Bunny 自己派的任务且未取消/被接手；保留原 `goal/doneWhen/userWords/reviewOf/completion/requestId/requestAssigner`；写入新 assigner，报告对象为新 assigner；保留 IM followUpOrigin；Computer Use 需本轮新授权 | `assignment.service.ts:506-545,655-705`（`assign`） |
| 授权 | “A follow-up does not grant permission; the user answers permission requests.” 新授权只对 computer_use 单轮校验；旧授权不继承 | 快照描述；`local-assignment-tools.ts:516-523,624-628` |
| 返回/失败 | 先行写 assignment 再投递消息，投递被拒则回滚 assignment；`forceQueue` 用于 next_turn | `assignment.service.ts:506-562`；`local-assignment-tools.ts:631-656` |

### C04.4 `assignment_summary`

- 输入：`items[]`，每项 `session_id`、`summary`、可选 `deliverables`（仅当任务交付物角色标错/未标时提供，替换任务自己的 deliverables）、`user_asked_recheck`（只在用户明确要求重开被停止的复核时 true）。
- 行为：记录“已核对结论”；不发聊天消息；处于复核的任务会立即且不可逆标记完成；缺少结论的任务保持等待复核（含中断后）；批量写入前统一校验，失败抛 `ASSIGNMENT_CONCLUSION_NOT_RECORDED`。
- 门控：verdictGate 开启且任务被复核时，`verdictGateBlock` 要求先 `assignment_claim_verdict`（verdict 已存储且 revision 已被领取）；未领取则拒绝结案。
- 证据：快照 1414-1464 行；`local-assignment-tools.ts:659-678`；`verdict/verdict-gate.ts:57-72,105-115`；`verdict/verdict-wiring.ts:430-499`。

### C04.5 `assignment_cancel` / `assignment_stop`

- cancel：永久取消并中断当前轮；不可恢复；可带 `reason`；返回更新后的状态（`local-assignment-tools.ts:679-695`；`assignment.service.ts:309-327`）。
- stop：只停当前轮，任务保持打开（stopped），之后可由用户选择继续/完成/取消；工具描述称本轮不发报告且不自动恢复；返回状态（`local-assignment-tools.ts:696-710`；`assignment.service.ts:386-404`）。注意报告服务把 `stopped` 也列为会回报的轮次终态（`report.service.ts:103-108`），区别在 `stoppedByUser`（`events.ts:58-64`）：用户手动停止时不自行续派。
- 被接手：`takes_over` 成功创建新任务时，原任务先停止并作为 superseded 关闭（`assignment.service.ts:328-385`，`takeoverOriginal`/`stopTakenOver`/`closeTakenOver`）。

### C04.6 `send_to_user`

- 主助手对用户的唯一输出通道（`SEND_TO_USER_DESCRIPTION`，`local-assignment-tools.ts:412-415`）；`content` 为字符串或字符串数组（每项一个气泡），`quote_question` 在派发/接手/汇总结论卡片隔开问题后返回时引用当前问题一次，`end_turn` 表示发送后结束本轮（可省略 content 静默结束）。
- 工具要求同时是主对话顶层调用（PTC 回合也不放进 run_code，`system-prompt.md:119-131`）；只在 `coordination.replyChannel === 'send_to_user'` 时给 coordinator（`local-turn-tool-authority.ts:128`）。
- 返回/错误：`run` 包装为 ToolResult；空内容由 `readSendToUserDelivery` 判无效（`local-assignment-tools.ts:420-458`）。

### C04.7 实际参数、默认值、持久化位置汇总

| 工具 | 参数（快照） | 返回关键字段 | 持久化 |
|---|---|---|---|
| assignment_create | title, content, done_when, attachments, user_words, project, space, worktree, agent_name, request_id, takes_over, computer_use（+review_of 门控） | AssignmentAccepted（上表） | `SessionAssignment` + 任务会话 + space link + 计划/队列状态 |
| assignment_send | session_id, content, attachments, reason, next_turn, computer_use | 投递结果/回执（adapter.sendSession） | 重新 `reassign` 目标任务 assignment；消息写入任务会话 |
| assignment_summary | items[{session_id, summary, deliverables?, user_asked_recheck?}] | 每项结论状态；失败 error code | 任务 conclusion/completion、deliverables、verdict/claim |
| assignment_cancel | session_id, reason? | 更新后的状态 | completion(state=cancelled)、事件 |
| assignment_stop | session_id | 更新后的状态 | 当前轮停止、任务保持打开 |
| assignment_claim_verdict（门控） | session_id | claim/verdict | `verdictClaim`（revision 绑定） |
| send_to_user | content(string|string[]), quote_question?, end_turn? | 投递/结束 | 聊天消息（由 UI/会话层） |

## C05 任务追加、接手与继承

| 场景 | 官方行为 | 证据 |
|---|---|---|
| rework / supplement / decision | `assignment_send.reason` 三值必填；描述分别对应复核失败返工、需求补充/变更/进度询问、用户决定变化 | 快照 1351-1412 行；`assignment.service.ts:516-518`（枚举拒绝） |
| next_turn | 仅用户明确要求等当前轮结束后再送时 true；否则运行中默认 steered 合并进当前轮；`forceQueue` 在工具层由 next_turn 触发 | 快照描述；`local-assignment-tools.ts:631-634` |
| takes_over | 只能接手自己未关闭的任务（running/stopped/failed/waiting）；closed/canceled/superseded 不可接手；原任务先停止并以 superseded 关闭后才启动新任务；省略 space 时继承原空间；描述要求写清已核实进展、文件位置与剩余工作；不重放不确定副作用 | 快照 248-256 行；`assignment.service.ts:328-385,341-350`（`successorSpace`） |
| 跨会话 peer 消息 | 官方提供 `session_send`? 快照 39 工具中**没有** `session_send`（仅移动端 Preview 有）。官方主对话对用户自建会话只读（`system-prompt.md:125-127`），任务间通过报告回传；跨会话消息未出现在快照固定输入，记为未观察到，不断言不存在 | 快照工具清单 678-2556 行；`system-prompt.md:119-131` |
| 任务转交 / 模型切换 | 任务模型由用户设置，主对话不能传 model 给 assignment_create；`bunny_task_model_set` 只影响未来任务；运行中任务模型变更规则见 hint 文案 | `local-assignment-tools.ts:225-232`、`508-511`；快照 `bunny_task_model_set` |
| 历史任务恢复 | 撤销/重启后由 `report.service.ready()` 恢复未报告轮次与未领取 verdict；任务状态与 review 保存在任务记录；取消/被接手不可恢复 | `report.service.ts:225-251,253-274`；`transitions.ts:63-82`（reopen 仅 completed 或未结案 review） |

继承表：

| 状态 | 追加（send） | 接手（takes_over 新任务） |
|---|---|---|
| goal / done_when / user_words | 保留（`assign` 显式复制） | 新任务使用新传入的 content/done_when/user_words；space 可继承，原任务结论/verdict 不继承；新任务重新建立自己的 review |
| reviewOf | 保留（复核关系属于任务） | 新任务不继承原任务 review；若显式 `review_of` 则作为新复核任务 |
| completion | 关闭后的任务 send 会保留 completion 直到新消息被消费并启动（注释） | 新任务无 completion；原任务 superseded 关闭 |
| 授权（权限/Computer Use） | 明确不继承；本轮 computer_use 需重新校验 | 新任务 separately 授权（computer_use 仅本轮用户直接授权） |
| 上下文 | 任务会话自身历史被保留；新轮指令进入该会话 | 描述要求 Bunny 把已核实进展、文件位置、剩余工作写进新任务首消息；会话历史不继承 |
| 报告归属 | 目标任务的 assigner 更新为本轮 caller；IM followUpOrigin 保留 | 新任务为 assigner 的新任务 |

## C06 子 Agent

| 项 | 官方行为 | 证据 |
|---|---|---|
| 主对话 helperAgents | `BUNNY_HELPER_AGENTS = ['explore','verifier']`；`bunny.helperAgents` 默认开；开启时把这两个只读角色注入 coordination | `agent-profile.ts:170-186`；`config/src/bunny-config.ts:499-505` |
| 内置角色与工具白名单 | explore: bash/read/grep/glob/web_fetch/skill/save_run_code_script；worker: read/write/edit/bash/task_query/task_output/task_stop/grep/glob/todowrite/web_fetch/website_deploy/skill/save_run_code_script；verifier: read/grep/glob/bash/task_query/task_output/task_stop/web_fetch/skill/save_run_code_script。explore/verifier 声明 `mavis:false, delegation:false`，worker 另含 `delegation:false` | `assets/agents/{explore,worker,verifier}/agent.md:1-18` |
| 启动条件 | 主对话调用 `task` 且 `agent_name ∈ helperAgents`；其他 agent_name 返回拒绝文案 | `local-turn-tool-authority.ts:236-264` |
| 运行方式 | coordinator 的 `task` 被强制 `run_in_background=false`（前台，同一轮内拿结果），避免“helper 还在检查就结案” | `local-turn-tool-authority.ts:236-256` 及注释 230-235 |
| 最大并发 | 子 Agent 每父会话默认 4（`SUBAGENT_CONFIG_DEFAULTS.maxConcurrentPerSession`），超限拒绝 `policy:subagent:concurrency-limit` | `config/src/subagent-config.ts:1-8`；`subagent-concurrency-admission.ts:16-18,87-102` |
| 禁止递归 | task-child 面被剔除 `task`/`task_append`/`todowrite`/`ask_user`（`DELEGATION_TOOL_NAMES` 等）；worker/explore/verifier 自身声明 `delegation:false` | `local-turn-tool-catalog.ts:878-884,1049-1054`；角色 `agent.md` |
| 上下文继承 | task 子会话有自己的上下文；`task` 描述说明子 Agent 不继承父上下文（“It keeps its own context … but not yours” 于 task_append 描述）；任务会话的 helper 由 `restrictTaskToHelperAgents` 包装 | `builtin-defs.ts:421-450`（task_append 描述）；`local-turn-tool-authority.ts:236-258` |
| 结果返回 | 前台 helper 结果回到当前轮；后台 task 通过 `task_query/task_output/task_stop` 与 `<background-task-finished>` 通知（`task_output` 描述：Completion automatically notifies and resumes the owning conversation） | `builtin-defs.ts:475-510`；`turn-wake-reasons.ts:27-33`（`background_task` 可静默） |
| 父任务取消后的处理 | 未在官方源码中定位到显式 kill 规则；`task_stop` 可中止子会话；不写成已证实行为（UNKNOWN） | `builtin-defs.ts` `task_stop` 描述：“running child sessions are aborted” |
| 与移动端对照 | 移动端 Preview：主聊 `task` 只允许 explore/verifier（`helperTool` enum）、无 `task_query/task_output/task_stop` 给主聊（只主聊 helper 控柄）；任务子 Agent 有 worker/explore/verifier；`child_limit` 默认 4 | `bunny-evidence.mjs:4-5,118-136,155-249`；`bunny-workbench.mjs:11-14` |

## C07 自动复核与“真正完成”

| 项 | 官方行为 | 证据 |
|---|---|---|
| 默认开关 | `bunny.verdictGate` 默认 **off**：不注册 `assignment_claim_verdict`、不暴露 `review_of`；直接传 `review_of` 会被拒绝并提示改用 verifier/explore 子 Agent 或 assignment_send | `config/src/bunny-config.ts:511-524`；`local-assignment-tools.ts:143-150,578-585` |
| 开启后的两步门 | ① `assignment_create.review_of={session_id, report_key?}` 创建复核任务（独立 review 任务，runtime 把原任务目标、完成标准、最终回复、交付物附到其首消息）；② 复核任务报 verdict 并存储；③ 主对话必须调 `assignment_claim_verdict` 读 verdict，gate 才放行结案 | `local-assignment-tools.ts:160-175,367-374,711-729`；`verdict-gate.ts:57-72`；`verdict-wiring.ts:500-541` |
| verdict 不自动结案 | “A verdict alone never closes anything”：即使 verdict 通过，也必须主对话 claim 后调用 summary 才关闭 | `verdict-gate.ts:37-56` 注释 |
| 完成标准检查 | done_when 可带机器可判定 check（file_exists/contains/not_contains/heading），运行在交付文件上；`done-checks.ts` 解析标记、找匹配文件、读取/运行、`runDoneChecks` | `review-checks/done-checks.ts:20-270`；`local-assignment-tools.ts:134-180` |
| 复核分级 | 由运行时可计事实决定 light/standard/heavy：重档阈值 200 KB 或 20+ 文件共 100 KB；判定型标准数只区分 light/standard（启发式初始值，非实测最优） | `review-checks/review-tier.ts:1-56`（`HEAVY_TIER_BYTES=200_000`） |
| 复核计划 | `buildReviewPlan` / `renderReviewChecks` 生成检查项与返工调用提示 | `review-checks/review-plan.ts:16-105` |
| 自动返工 | 源码未发现“verdict 失败自动 send 返工”的引擎；提示词与 `review-plan` 让主对话根据报告/verdict 决定 `assignment_send(reason='rework')`。自动复核/返工是模型决策，不是宿主机（移动端 Preview 另有 `auto_rework` 开关与 autonomy，列为差异 C-G07） | `system-prompt.md:343-381`（`<verification>`/`<failure_recovery>`）；`verdict-wiring.ts` 无自动 rework 调用 |
| 复核重试/放弃 | 复核未完成最多重试 `MAX_REVIEW_RETRIES=2`；超过或重启/超时后 `reviewGaveUp` 释放门，保留已存 verdict，主对话可自行重新核对结案或用户标记完成/返工 | `verdict/review-give-up.ts:26-109`；`verdict-gate.ts:..transitions.ts abandonVerdictReview`；`events.ts:189-253` |
| 无法确认时 | 提示词要求说明缺失证据与核对限制，不编造；结案需显式 summary；verdict gate 未通过时 reject `ASSIGNMENT_CONCLUSION_NOT_RECORDED` | `system-prompt.md:334-381`；`verdict-gate.ts:105-115` |
| 模型自称完成 vs 宿主确认 | 模型可停止轮次/声称完成，但任务完成状态由宿主记录：用户发起轮次正常结束由 report service 直接按“用户完成”关闭（`closeUserRound`）；Bunny 发起轮次需主对话核对并 `assignment_summary`（或 verdict 门通过后的 summary）才记录 completion | `report.service.ts:788-805`；`assignment.service.ts:171-259`；`verdict-gate.ts` |

## C08 多任务协调

| 项 | 官方行为 | 证据 |
|---|---|---|
| 并发上限 | 每用户跨所有 space 20 个执行中任务；审批/回答等待、失败、停止、复核中的任务不占槽位 | `assignment/contracts.ts:42-64`；`assignment-queue.ts:139-157` |
| 等待队列 | 满额时新任务写 `pendingStart`，返回 `queued:true` 与队列位置；有名额释放时按 `queuedAt` FIFO 启动（跨 space） | `assignment-queue.ts:30-34,95-137`；`assignment.service.ts:591-596` |
| 排队期间文件失效 | 启动时重新检查附件（`unreadableDispatchAttachments`），缺失文件在首消息追加 `missingTaskAttachments` 说明，不静默丢弃 | `assignment-queue.ts:124-130`；`task-session.ts:60-70` |
| 任务依赖 | 官方 83d6 的 assignment 模块未发现 `depends_on`/计划依赖字段（`rg depends_on` 无命中）；提示词让模型自行等报告（“Wait for reports without polling” 仅移动端文案；官方为 <verification> 与报告驱动）。移动端 Preview 有 waiting plan/depends_on（`bunny-chief.mjs:25,28,30`；`bunny-chief-autonomy.mjs`） | 官方：无命中（未找到，不等于永久不存在，标 MISSING/UNKNOWN 见 04）；移动端：有 |
| 多任务拆分/合并 | 提示词 `<split_and_place>`/`<naming>` 指导；宿主不自动拆分合并 | `system-prompt.md:207-246` |
| 多个结果同时返回 | ReportService 按目标会话合批：2 秒防抖，一次投递多个 `<task-report>`（按 `items` 串联），60 秒窗口最多 3 次 | `report.service.ts:848-863,920-929` |
| 汇总报告 | 主对话收到合批报告后按 `<task_report>` 规则汇总；`assignment_summary` 逐个记录结论，不自动生成用户消息 | `events.ts:115-141`；快照 1414-1464 行 |
| 用户新消息打断 | 用户消息与系统事件同轮到达时先回复用户再合并处理；任务报告不会插入正在运行的主对话轮（`targetSession.status==='started'` 时保持 pending）；compaction-active 被记为 compacting 稍后重试 | `system-prompt.md:150-163`；`report.service.ts:889-946` |
| 重复报告去重 | 报告 key = session:turn:state，`reported` 集合上限 1000；`supersededByNewerTurn` 发现任务已有更新轮次时丢弃旧报告并记审计事件；verdict 以 idempotency key 去重唤醒 | `report.service.ts:946-1010`；`verdict-gate.ts:158-167` |
| 失败后重新规划 | 提示词 `<failure_recovery>`；报告把失败原因映射为可操作的短原因（不把长英文 provider 错误灌进主对话）；主对话决定 send/rework 或新派 | `system-prompt.md:361-381`；`events.ts:169-253` |

## C09 主动工作与唤醒

| 项 | 官方行为 | 证据 |
|---|---|---|
| self_reminder | 仅一个未完成提醒；`action=set` 需 delay_seconds(≥1)+prompt；`cancel` 不带其他字段；用于没有自动完成通知的外部工作，不可用于等待用户回复 | 快照 1834-1872 行 |
| cron | `cron_create/read/update/delete` 为主对话内联工具（coordinator 强制 `loading:default`）；cron 支持 schedule/after/at/timezone/enabled/model/project 等；session 模式 new/sessionId；用户请求创建 | 快照 1555-1832 行；`local-turn-tool-authority.ts:47-55,190-198` |
| 任务完成自动唤醒 | 任务轮次结束→ReportService→`communication` 入站→wake reason `task_report`→主对话新轮；verdict 记录也通过 `verdict-wake` 唤醒（`verdictWake` 而非 `assignmentReport`） | `report.service.ts:725-947`；`verdict/verdict-wake.ts:1-25`；`turn-wake-reasons.ts:230-237` |
| 主动回访 / 内部 wake | 后台任务完成以 `background_task` 唤醒；peer 以 `peer`；cron 以 `cron`；self_reminder 以 `self_reminder`。主对话没有独立“模型主动重新进入协调轮次”的定时器：只有外部事件/定时器/后台完成会启动新轮 | `turn-wake-reasons.ts:17-33,49-65` |
| 静默处理 | 系统事件轮无用户输入、无可见文本、正常结束时 `silent:true`；客户端不通知、不标未读；`<closing>` 指导无需更新时不发消息 | `turn-wake-reasons.ts:176-199`；`system-prompt.md:165-176` |
| 用户可见通知 | 由 `send_to_user` 或普通回复产生；静默轮不产生；任务报告本身有 UI 提醒/未读语义由客户端处理 | 快照 `send_to_user`；`turn-wake-reasons.ts:181-199` |
| 防止重复唤醒 | 报告 key 去重、verdict idempotency+deltake 去重、`reported` 上限、任务项目 pendingStart 单次消费；`schedule` 同批只允许一个 timer；`flushing` 防重入 | `report.service.ts:848-863,946-1010`；`verdict-gate.ts:150-167`；`assignment-queue.ts` |
| 主动工作额度 | 主对话回合预算 6 次（工具回合计数规则：并行调用算一轮、run_code 依赖步骤逐轮、豁免清单；3/4 提示，6 拒绝），review round 4 次提示；另 prompt 的调查轮限制（2/3 轮） | `bunny/round-budget.ts:21-74,98-103`；`events.ts:265-287`；`system-prompt.md:201,352` |
| 模型不可用/失败 | 失败原因规范化（refusal/cooldown 等），不自动重派；eval 等待超时等见 verdict give-up；主对话模型调用失败由通用 Turn 错误处理（未执行） | `events.ts:169-215` |

## C10 最终答复：任务完成后为什么能主动汇报

完整链路（官方）：

```mermaid
sequenceDiagram
  autonumber
  participant T as 任务会话（轮次结束）
  participant RS as ReportService
  participant IG as conversation.ingress
  participant H as 主对话 Turn
  participant M as 主对话模型
  participant U as 用户
  T->>RS: 终态事件 completed/failed/stopped
  RS->>RS: reportGate（reportBack、未结案、无待答问题、目标存在）
  RS->>RS: makePending + closeUserRound（用户发起轮次）
  RS->>RS: 2s 合批；目标忙/压缩中→等待
  RS->>IG: submit(source='communication', allowQueue=false, origin=assignmentReport)
  IG->>H: 新 Turn（wake reason=task_report）
  H->>H: 写 <wake reasons="task_report" /> + <mcode-state> 到规范历史
  H->>H: 系统提示词 + 工具目录 + <task-report> 事件消息
  H->>M: 推理
  M->>U: send_to_user / 最终答复（按 <task_report> 格式）
  M->>H: assignment_summary 等工具
  H->>RS: 记录报告已送达/结论
```

关键点：

1. **报告是真实入站消息**：不是 UI 卡片回放。ReportService 用 `source:'communication'` 提交，带有 `assignmentReport` origin；报告正文包含任务标题、状态、用户原话、完成标准、最终回复（长回复截断并提示用 session_messages 读全文）、交付物/证据分组（`events.ts:85-141`）。
2. **主对话被唤醒**：`resolveInputWakeReason` 把 `communication + assignmentReport` 识别为 `task_report`（`turn-wake-reasons.ts:230-237`）；`<wake reasons="task_report" />` 隐藏行写在规范历史（`state-delta-message.ts`；`turn-wake-reasons.ts:204-213`）。
3. **上下文重建**：每轮开始写完整或增量 `<mcode-state>`；首轮/压缩后 full，否则 delta（`state-block.ts:1-12`；`snapshot.service.ts:138`）；主对话因此看到任务状态变化与账本/事项变化。
4. **汇报规则由提示词驱动**：`<task_report>`（`system-prompt.md:416-493`）规定用户汇报结构；`<replies>` 规定只在有交付物/需决策/被阻塞等情况下发消息，不重复播报。模型是否真的汇报取决于模型遵循，不是宿主强制发消息。
5. **用户正在输入**：如果用户消息与报告同轮，先发开场回复再一起处理（`system-prompt.md:150-160`）；如果主对话正在运行，报告留在批次里等本轮结束（`report.service.ts:893-897`）。
6. **多个任务同时完成**：同一目标会话的 pending 合批，2 秒后一次投递多个 `<task-report>`；60 秒内超过 3 次投递会延迟；`currentReports` 逐个校验 `canReport` 与 assignment 一致性（`report.service.ts:848-863,946-969`）。
7. **模型不可用**：报告本身已落库，失败由 backstop 每 5 分钟重试最多 6 次；重启后 `ready()` 恢复；若报告轮模型失败，任务报告仍留在会话（用户可见），不会丢失（`report.service.ts:92-93,225-251,275-307`）。
8. **任务报告与任务卡片的关系**：任务 UI 卡片是独立展示；主对话“口头汇报”来自报告消息 + 模型回复，而不是卡片副作用。

移动端对照（Preview）：

- 报告持久化在 `bunny_task_reports`（`bunny-task-reports.mjs:19-47`），由 `createReportWake` 在 2 秒防抖、1 分钟最多 3 次、`busy()` 时等待下生成摘要回复（`bunny-task-reports.mjs:511-569`）；另有 `createChiefWake` 持久队列 + 触发器（仅 auto_wake=1 且 state in completed/failed），通过 `bunny_chief_queue` 去重后再调用模型综合（`bunny-chief-wake.mjs:8-60`）。
- 移动端报告正文格式为 `## 任务报告：标题` + 状态/错误/任务链接/资料空间/交付物/最终回复（`buildBunnyTaskReport`，`bunny-task-reports.mjs:133-192`），字段与官方不同（无用户原话、完成标准、发起者、deliverables/evidence 角色分组）。
- 移动端主聊不是由 `source:'communication'` 入站消息触发，而是由 Preview 自己合成的消息/唤醒队列；详见 04 差异 C-G08/C-G09。

## 状态与证据等级

| 编号 | 主题 | 官方证据 | 移动端证据 | 状态 | 证据等级 |
|---|---|---|---|---|---|
| C01 | 提示词装配 | 见 02 文档 | 见 02 文档 | PARTIAL | STATIC |
| C02 | 工具目录 | 快照 + 代码 | mobile TOOL_REGISTRY/chiefTools | PARTIAL | STATIC |
| C03 | 直接回答/派发 | 提示词+工具门控 | 有同类规则 | PARTIAL | STATIC |
| C04 | assignment 生命周期 | 工具+schema+service | 工具契约差异较大 | PARTIAL/DIFFERENT | STATIC |
| C05 | 追加/接手/继承 | service+描述 | 有 append/takeover/plans | PARTIAL | STATIC |
| C06 | 子 Agent | helperAgents+限制 | task explore/verifier + child_limit | PARTIAL | STATIC |
| C07 | 自动复核 | verdictGate/tier/checks/retry | auto_review/auto_rework 设置 | DIFFERENT | STATIC |
| C08 | 多任务协调 | 20 slots/batch/dedupe | slots 默认 2 + 自研队列 | DIFFERENT | STATIC |
| C09 | 主动工作/唤醒 | 唤醒枚举/静默/预算 | cron 子集/chief queue/预算 | PARTIAL | STATIC |
| C10 | 最终汇报 | report.service→task_report→主对话 | report table + reportWake + chiefWake | PARTIAL | STATIC |

详细差异记录见 `04-CHIEF-GAP.md`。
