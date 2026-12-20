<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Code Review：feat/t-plugins @ 68898b0

## 概要

- **审查基线**：`68898b0bb605b4b540c357ca3786381be99f0ddd`（`feat/t-plugins`）。
- **审查工作树**：`D:/mbotapp-code-review`，分支 `review/t-plugins-68898b0`。报告提交前快进到远端最新文档提交 `f371b5f`（含 `96f90d1`，均仅变更文档；产品代码仍等同 `68898b0`）。
- **范围**：近期合并增量 `68e7c09..68898b0`（43 files changed, 3943 insertions, 193 deletions），重点覆盖 Agent 执行与审批、Chief 调度/自治/证据复核、记忆压缩与简报、项目与回访日程、浏览器/Phone Use/Ubuntu/插件工具、Android/Flutter 接线与账号/订阅状态、性能与资源回收。
- **方法**：只读源码审查 + 隔离工作树内轻量 Node 定向测试与最小复现；9 个只读 verifier 子审查覆盖各子系统，其候选均须由父会话回源码或最小复现核实后才写入本报告。未修改产品源码。
- **结论**：未确认 P0（确定性的审批越权或凭据泄露）问题。确认 **4 项 P1、9 项 P2、3 项 P3**；另有 1 项待确认设计取舍、1 项未复现候选，均不混入确定缺陷计数。
- **边界**：未构建 APK，未连接模拟器或真机，未调用真实模型或付费接口，未做性能基准。除注明“最小复现”外，均未在完整 Android/Flutter 应用内动态复现；性能结论是静态调用链判断。

### 严重级别

- **P0**：安全越权、凭据泄露、不可逆数据损坏或全量阻断。
- **P1**：核心流程确定性失效或用户明确约束被绕过，常见路径可达，需优先修复。
- **P2**：边界、时序、状态一致性问题，局部功能受影响或存在明显性能风险。
- **P3**：低频竞态、维护性风险或未量化的潜在退化。

### 发现索引

| ID | 级别 | 主题 | 证据强度 |
|---|---|---|---|
| P1-1 | P1 | 浏览器租约/WebView 未随任务自然终态释放 | 源码链路确定；高 |
| P1-2 | P1 | 审批或问答续轮丢失 `directOnly` | 源码链路确定；高 |
| P1-3 | P1 | 自动复核按 sessionId 复用进行中的旧轮 Promise | 最小复现；高 |
| P1-4 | P1 | 回访 `missed/reviewed` 状态无法改期 | 源码链路确定；高 |
| P2-1 | P2 | 空 `observedSources` 时来源门禁可被答案自带 URL/“来源：”绕过 | 源码+既有测试固化；高 |
| P2-2 | P2 | 任务结束事件与新报告落库的异步窗口复用旧轮 finalReply | 时序静态；中高 |
| P2-3 | P2 | 旧分页消息的 reaction/caption 刷新失效且无法取消 reaction | 源码链路确定；高 |
| P2-4 | P2 | 同派发组 ≥21 个 peer 时截断导致末项漏复核/错误摘要、依赖计划卡住 | 边界源码可达性；高 |
| P2-5 | P2 | Ubuntu picked 文件在工作区过期后永久触发 `input_budget` | 源码链路确定；高 |
| P2-6 | P2 | 退出登录残留订阅模型开关与目录，请求返回 `provider_request_failed` | 源码链路确定；高 |
| P2-7 | P2 | `invalid_grant` 后仍显示已登录并隐藏登录入口 | 源码链路确定；高 |
| P2-8 | P2 | 自治等待计划 create 失败后永久标记 claimed 并丢失 payload | 源码链路确定；高 |
| P2-9 | P2 | 首页固定 4 秒轮询 `task/inbox`，服务端每次全量枚举任务/请求 | 静态性能风险；中 |
| P3-1 | P3 | TaskBroker 成功返回与 watchdog retire 的窄竞态 | 静态推导；中 |
| P3-2 | P3 | 日程页 12 秒刷新无在途合并/队列上限 | 静态风险；中 |
| P3-3 | P3 | 偏好维护游标一次跳 100 条，积压>100 时永久跳过旧消息 | 确定性边界；高但低频 |

---

## P1 发现

### P1-1 浏览器租约和 WebView 未随任务自然结束释放

- **路径**：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt:98-107,130`；`.../bot/BunnyBrowser.kt:122,128-138,163-186`；`.../runtime/BotRuntimeExecution.kt:235`；`dsh-go/tooling/android-node-probe/bunny-preview.mjs:932-934`；`dsh-go/app/lib/bunny/bunny_browser.dart:86-90,145,155`；`dsh-go/app/lib/bunny/bunny_task_detail.dart:163-170,261`；`dsh-go/app/lib/bunny/bunny_home.dart:3057-3060`。
- **触发条件**：任务 A 调用浏览器后自然完成、失败或被调度器取消，而非用户在卡片点 “Stop/Close” 或任务详情页点停止。`claim` 将 `lease.owner` 设为 A；`approve` 要求 `owner == null || owner == task`（`BrowserLease.kt:99`），`claim` 要求当前 session 等于 owner（`:107`），`BunnyBrowser.ui` 也要求 `task == lease.owner`（`BunnyBrowser.kt:183`）。预览层 `onTaskEnded` 只释放 Ubuntu 并投递报告（`bunny-preview.mjs:932-934`）；原生仅运行时整体关闭才 `retire`（`BotRuntimeExecution.kt:235`）；Flutter 的 `closeTask` 仅绑定在卡片 Close/Stop 与详情停止（`bunny_browser.dart:145,155`；`bunny_task_detail.dart:261`）。只要 owner 仍为 A，首页会继续渲染旧浏览器卡（`bunny_home.dart:3057-3060`）。
- **影响**：任务 A 结束后，任务 B 的浏览器导航/审批持续被拒或报 `browser_unavailable`，直到用户手动找到并关闭旧卡、停止任务或重启运行时；同时旧 WebView/租约及临时状态被无故保留。
- **修复建议**：在任务终态（completed/failed/cancelled/超时）回调原生关闭属于该任务的浏览器租约并销毁 WebView；保留手动接管中的保护分支。增加“A 自然结束→关闭租约→B 可正常导航/审批”的回归测试。
- **置信度**：高（源码链路完整；未做真机 WebView 复现）。

### P1-2 审批或问答续轮丢失 `directOnly`

- **路径**：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1239`；`dsh-go/app/lib/bunny/bunny_home.dart:1456-1465`；`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1315,1543-1550,1742-1760`；`dsh-go/tooling/android-node-probe/bunny-chief-projects.mjs:20-28`。
- **触发条件**：用户消息命中 `directOnly`（如“不要派发任务/不要创建任务/只需回答”），首轮 `run.directOnly=true` 会过滤 `assignment_create/background_task/bunny_task_space_create` 并有运行时兜底拦截。若本轮随后展示任一种需要 `askId` 的审批或问答卡片，用户点击允许/回答时 Dart 固定发送 `askId`（`bunny_home.dart:1458,1464`）；续轮在 `bunny-preview.mjs:1239` 重新计算 `run.directOnly = !body.askId && directOnly(body.text)`，因 `askId` 存在恒为 `false`，下一模型请求的工具清单恢复上述三个工具，`:1547` 的 `directOnly` 拦截也不再触发。
- **影响**：用户明确说“不要派发”的约束只在首次调用模型时生效；一次普通工具审批/澄清回答后，模型若忽略历史约束即可创建付费后台任务。原指令仍在上下文中，但确定性防线已消失。
- **修复建议**：把 `directOnly` 归属到原用户轮次或 ask 元数据，并在所有 `askId` 续轮继承；不要仅按本次回复文本重算。增加“directOnly 首轮→权限允许/问答回答→仍不可创建任务”的测试。
- **置信度**：高（调用链与数据流确定）。

### P1-3 自动复核按 sessionId 复用进行中的旧轮 Promise

- **路径**：`dsh-go/runtime/minimax-bot-host/bunny-workbench.mjs:114-120,143-169`；`dsh-go/tooling/android-node-probe/bunny-chief-evidence.mjs:184-199`；`dsh-go/tooling/android-node-probe/bunny-chief-autonomy.mjs:220-260`。
- **触发条件**：任务首轮 t1 完成并触发自动复核（`reviews.start(id,t1,{wait:true,...})`）尚未结束时，任务续跑并完成 t2，自动复核再调用 `reviews.start(id,t2,{wait:true})`。`start` 先用 t2 校验任务状态与 `turnId` 通过，随后在 `:119` 仅按 `active.has(id)` 返回 t1 的 `done`，不会为 t2 新建 `ask`。t1 结束时 `:159-161` 取到最新任务 t2，指纹不一致，因此不保存 verdict、也不触发返工；t2 最终无复核记录。
- **影响**：t2 的独立复核与自动返工被静默跳过；`inspect` 只能得到 `not_reviewed`，依赖“父任务 `review.verdict === 'pass'`”的自治等待计划（`bunny-chief-autonomy.mjs:225`）不会释放。
- **验证**：最小 Node 复现（内存 SQLite，真实 `createIndependentReview`）中 t1 复核等待 gate 时切换任务到 t2 并再次 `start(wait:true)`，结果 `{askCalls:1, t2Review:null}`。
- **修复建议**：`active` 以 `sessionId + turnId + fingerprint` 为键；不同轮次排队而非复用旧 Promise；仅在完全相同轮次/指纹时去重。补一个并发两轮的回归测试。
- **置信度**：高（最小复现）。

### P1-4 回访 `missed/reviewed` 状态无法按 UI 承诺改期

- **路径**：`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs:104-123,249-283`；`dsh-go/app/lib/bunny/bunny_schedules.dart:216-217,237,260-273`。
- **触发条件**：用户的单次回访（带 `followup` 的 self-reminder）在派发超时、执行报错或延迟 ≥10 分钟时进入 `missed`（`bunny-schedules.mjs:249-251,268-281`）；或进入 `unknown` 后经 `acknowledge` 变为 `reviewed`（`:121-124`）。UI 分别显示“已错过，请重新安排 / 已核对，可重新安排”（`bunny_schedules.dart:216-217`），但菜单只在 `followup && status == 'ready' && next != null` 才显示“回访改期”（`:266-267`）；`missed/reviewed` 仅剩删除/取消回访。后端 `reschedule` 也硬性要求 `previous.status === 'ready'`（`bunny-schedules.mjs:104-112`），其余带 `followup` 的非 `acknowledge` 操作直接抛 `invalid_schedule`（`:119`）。
- **影响**：回访错过或结果待核对后没有任何正常改期入口；用户只能删除（丢失原回访关联上下文与审批记录）再去主聊重建，容易永久漏掉回访。这是确定的 UI 承诺与后端状态机不一致。
- **修复建议**：允许 `missed/reviewed`（必要时含 `silent/reminded` 等可再次调度的终态）经直接用户操作改期，保留原 `followup` 与授权上下文；同步调整菜单条件和版本校验；补“missed→改期→再次 ready”和“reviewed→改期”测试。
- **置信度**：高（源码链路确定；未运行 Flutter UI 测试）。

---

## P2 发现

### P2-1 `sourceGap` 在空 `observedSources` 时可被答案自带 URL/“来源：”绕过

- **路径**：`dsh-go/tooling/android-node-probe/bunny-chief-evidence.mjs:5-25,72-89,224-263`；`bunny-preview.mjs:1042-1044`；`dsh-go/tooling/android-node-probe/test-bunny-chief-mobile.mjs:226-233`。
- **触发条件**：自动复核启用 `auto_wake`，任务答案没有成功的 `web_fetch` 工具事件（`observedSources` 返回 `[]`），但目标或答案命中价格/引用词（如“价格”“来源”或金额），且答案自带 `https://...` 或“来源：…”文本。`sourceGap` 的金额校验只在 `e.sources?.length` 为真时执行（`:13`），随后第 `:22-24` 的正则直接用答案中的 URL/来源标签判为无缺口，返回 `false`，`checkEvidence` 不会强制 `uncertain`。现有测试 `test-bunny-chief-mobile.mjs:226-233` 正是“答案含 `2299元 https://shop.example/b`、无对应工具来源”却断言 `pass`，把该行为固化成期望。
- **影响**：来源门禁对“模型自己写出链接/来源标签”放行，与文件顶部“A citation is not proof of what the linked page says”及门禁意图相冲突，自动复核结论可能把未经抓取核验的来源当作充分证据。
- **修复建议**：当 `e.sources` 为空时，答案内自报 URL 或“来源：”不得作为已核实来源；应要求 `observedSources` 至少包含一个匹配来源，或强制 `uncertain`。若产品确实想区分“文字线索”和“已核验”，应显式改注释和用例，不要继续用 `pass` 表示未核验来源。
- **置信度**：高（源码与现有测试共同确认；属门禁规则弱化，不定为 P1 是因为既有测试已明确写出该期望）。

### P2-2 任务结束事件与新报告落库的异步窗口可能复用上一轮 `finalReply`

- **路径**：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:475-495`；`bunny-task-reports.mjs:320-355,405-408`；`bunny-event-digest.mjs:10-41,60-76`；`bunny-briefs.mjs:101-130`。
- **触发条件**：`recordTaskEnded` 同步写入 `task.ended` 后立即调用异步 `onTaskEnded`；`taskReports.deliver` 在 `prepare` 内先 `await readTask(sessionId)`（`bunny-task-reports.mjs:333`）才插入新报告行（`:342-354`）。若这段异步窗口内项目简报读取并发执行 `digestEvents`，它会看到新轮的 `task.ended`，但 `bunny_task_reports` 最新行仍是上一轮；`:40` 只按 `meta.state === row.state` 校验，上一轮同样为 `completed` 时通过，`:73` 使用旧轮的 `finalReply` 生成摘要并写入简报（`bunny-briefs.mjs:127-130`）。若报告投递持续失败，旧报告也会继续作为最新结果被复用。
- **影响**：新轮简报/上下文可能显示上一轮结论，造成错误进展或错误引用；重试前简短刷新多次时重复写入旧内容。该竞态窗口较窄，但状态匹配条件无法阻止它。
- **修复建议**：摘要必须以本轮 `task.ended` 的轮次/去重键绑定对应报告，不能仅比对 `state`；在报告落库前不要把新终态暴露给摘要读取，或让摘要等待本轮的异步报告准备完成；投递失败应显式显示待补而非回退旧报告。
- **置信度**：中高（时序与查询逻辑确定；未做并发动态复现）。

### P2-3 旧分页消息的 reaction/caption 刷新失效且无法取消 reaction

- **路径**：`dsh-go/app/lib/bunny/bunny_home.dart:2039-2053,2251,637-709`；`bunny_timeline.dart:96-137`；`bunny-preview.mjs:1355-1360,723-725,1255-1266`。
- **触发条件**：用户加载超过最新 30 条的旧分页消息，对其中旧行设置/取消 reaction 或编辑 caption。服务端 `/recall` 保存 patch 成功（`bunny-preview.mjs:1355-1360`），Flutter 随后 `_reloadMessages → _load → /state`；`/state` 只返回最新窗口，而 `mergeBunnyLatest` 会原样保留不在最新页里的旧 prefix 行对象（`bunny_timeline.dart:127-137`），不会更新旧行 meta。UI 渲染和二次操作仍读取旧行 `row['reaction']`/`caption`（`bunny_home.dart:2041-2048,2251`）：若原来无 reaction，用户看到未更新；再点同一 emoji 时仍因旧值不等于 action 而发送“设置”而非“取消”。caption 对话框也回填旧值。
- **影响**：老消息的表情/caption 显示与服务器不一致，无法通过反复点击取消反应，必须等该消息重新进入最新 30 条或重启/重新进入会话才能恢复。
- **修复建议**：保存成功后用返回记录或本地乐观更新直接更新对应 id 的行；或让服务端对 `/recall` 返回更新后的行元数据并在客户端合并到旧 prefix。补旧分页 reaction 设置、二次点击取消和 caption 预填测试。
- **置信度**：高（源码链路确定；未在 Flutter 中动态运行）。

### P2-4 同派发组 ≥21 个 peer 时末项被截断，可能漏复核/错摘要并卡住等待计划

- **路径**：`dsh-go/tooling/android-node-probe/bunny-chief-evidence.mjs:142-170`；`dsh-go/tooling/android-node-probe/bunny-chief-wake.mjs:28-31,53,77,84-92,105,117-126`；`bunny-actions.mjs:1296-1300`；`bunny-rounds.mjs:19-24`。
- **触发条件**：同一派发组一次产生 ≥21 个任务且报告同时排队。`reportGroups.peers` 用 `LIMIT 21` 检测超限（`bunny-chief-evidence.mjs:148-155`），`chiefWake` 的待处理查询 `LIMIT 20`（`bunny-chief-wake.mjs:28-31`），`batch` 对组内 `slice(0,20)`（`:53`），`rows` 又固定取前 20 个 peer（`:77`）。首轮处理前 20 个后，第 21 个虽然会被下一轮 claim，`rows/data` 仍取前 20 个：第 21 个自身从未被 `inspect/assess`，却把针对前 20 个的摘要保存到第 21 个的 key（`:126`）；`autonomy.release` 也只收到前 20 个（`:105`），依赖第 21 个的等待计划无法释放。单模型步可发出多个并行工具调用，且 `assignment_create` 在协调预算豁免名单中，源码未见每步派发数量上限。
- **影响**：超过 20 个同组任务时，最后若干报告会漏复核/漏评估、摘要错配，依赖它们的自动后续任务可能永久停在 waiting；`incompleteGroup` 只做标记，不修复最终结果。该场景属极端批量，但代码路径可达。
- **修复建议**：按稳定 key 分页处理完整组，保留已处理集合与真正尾项；不要用前 20 个数据给第 21 个 key 写回复；让 `autonomy.release` 能基于完整 peer 集合工作，或明确拒绝单组 >20 的派发并提示拆批。
- **置信度**：高（源码路径确定；未构造 21 peer 端到端测试）。

### P2-5 Ubuntu picked 文件在工作区过期后持续触发 `input_budget`

- **路径**：`dsh-go/tooling/android-node-probe/bunny-ubuntu-runtime.mjs:80-98,105-143`；`bunny-ubuntu-inputs.mjs:7-18,44-51,74-77`；`dsh-go/runtime/bunny-ubuntu/client/bunny/ubuntu/TaskBroker.java:21,163-179`；`bunny-preview.mjs:1364-1370`。
- **触发条件**：任务通过 `/files op=ubuntuInputs` 选择了手机 picker streaming 的 `picked` 文件，`choices` 记下 `{kind:'picked',id,...}`；首次上传成功后 `picked.drop(session)` 删除暂存块（`bunny-ubuntu-runtime.mjs:140`），但 `choices` 仍保留旧 id。若随后工作区因空闲 120 秒、内存压力或 guest 退出被 native `retire`（`TaskBroker.java:21,163-179`），下次 `connect` 检测 `lost` 后重新调用 `selectedFiles(selected, store, picked, session)`，`picked.item` 找不到已丢弃的暂存 id 而抛 `input_budget`（`bunny-ubuntu-inputs.mjs:44-51` 默认 code）。`connect` 捕获后设 `invalid='input_budget'`，而 `plan` 在 `:127` 执行 `check(!invalid, invalid)`，只要用户不重新选择输入，该会话的后续 Ubuntu 计划全部失败。
- **影响**：带 picked 输入的 Ubuntu 任务在等待审批/回答或内存回收触发 120 秒空闲后无法继续；错误被固定为输入预算问题，UI 可能误导用户，且仅重选输入或重建任务可恢复。
- **修复建议**：上传成功且 guest 仍存活时，把 `choices` 转为已上传的持久引用或以 native digest/lease 标识；工作区丢失时清理旧 `choices` 并返回可恢复的 `workspace_lost/input_reselect_required`，不要把不可重放的 picked id 留到下次连接。
- **置信度**：高（源码链路确定；未做 Android/TaskBroker 真机验证）。

### P2-6 退出登录残留订阅模型开关与目录，模型请求失败

- **路径**：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts/AccountBroker.kt:100-106`；`.../bot/BotSettingsPlugin.kt:30-34`；`.../bot/BotProviderStore.kt:109-113,181-199`；`.../accounts/Profiles.kt:112-123,137-140`；`.../runtime/BotRuntimeExecution.kt:120-131`；`dsh-go/app/lib/bunny/plugin_compat/mobile_pages.dart:90-116,137-152,201-208`。
- **触发条件**：用户在账号页开启“在模型选择器中显示订阅模型”（`subscription_enabled=true`），之后退出登录。`AccountBroker.handle` 的 `logout` 路径只删除档案，不清 `subscription_enabled`；`BotSettingsPlugin.kt:32` 仅对 `op == "models"` 调 `catalogChanged`，`logout` 不触发。重新或继续运行时的 `guestCatalogJson()` 仍因 `subscriptionEnabled()` 为真附加 `bunny-subscription`，`BotRuntimeExecution` 会把其模型加入 `permitted`；发起请求时 `resolveForModelBroker` 调 `AccountBroker.route`，无登录档案抛异常，最终经 `NativeModelBroker.kt:240-252` 变成 `provider_request_failed`。同时 UI 登录态为 false，订阅模型开关与账号区被隐藏（`mobile_pages.dart:137-152,201-208`），用户不易找到关闭入口。
- **影响**：退出后仍保留订阅模型目录与可选状态；选择该模型会持续失败，也可能在运行时重启后把不可用 provider 暴露给模型目录；用户只能重新登录或清数据/改偏好。
- **修复建议**：退出登录时清除 `subscription_enabled`（或至少在无有效登录账号时禁用/移除订阅 provider）并触发 `catalogChanged`；UI 在无账号时提供关闭该开关的明确入口或自动隐藏且同步从 `permitted`/catalog 剔除。
- **置信度**：高（源码链路确定；未在真机调用真实账号）。

### P2-7 `invalid_grant` 后仍显示已登录并隐藏登录入口

- **路径**：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts/DeviceSession.kt:126-137`；`.../accounts/Profiles.kt:45-48,71,97-102,137-140`；`dsh-go/app/lib/bunny/plugin_compat/mobile_pages.dart:90-116,137-175`；`.../model/NativeModelBroker.kt:240-252`。
- **触发条件**：刷新令牌失败返回 `invalid_grant`，`DeviceSession.lease()` 调 `vault.write(null)`；`Profiles` 的写入只从档案行删除 `login`/`media` 字段，不删行（`Profiles.kt:45-48`），而 `status()` 的 `authenticated` 仍用 `rows.has(active)` 判断（`:71`），因此为 true，仅 `profiles[].valid` 为 false。UI 据 `signed` 显示“可使用插件市场”、隐藏登录按钮，只显示退出/刷新；当前失效档案行也不能点切换（`:173`）。任何模型请求经 `Profiles.modelRoute` 的 `require(row.has("login"))` 失败（`:140`），映射为 `provider_request_failed`。
- **影响**：登录态与真实可用性相反；用户看到已登录却无法调用模型，且主界面没有重新登录按钮，只能点退出后重新登录或发现有其他有效档案。
- **修复建议**：`invalid_grant` 时删除失效档案或把 `authenticated` 定义为当前 active 行确有有效登录字段；UI 显示“授权已过期”并提供重新登录/移除操作；错误映射区分账户失效与 provider 请求失败。
- **置信度**：高（源码链路确定；未接入真实账号）。

### P2-8 自治等待计划 create 失败后永久丢失

- **路径**：`dsh-go/tooling/android-node-probe/bunny-chief-autonomy.mjs:75-79,220-260`；`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1139-1143`。
- **触发条件**：等待依赖的计划在全部父任务 `completed` 且复核 `pass` 后进入 `release`（`bunny-chief-autonomy.mjs:225`）。代码先 `if (!retire(p.key,'claimed')) continue`（`:247`），而 `retire` 会同时执行 `payload=NULL,status='claimed'`（`:75-79`）；随后才 `await create({...payload...})`。若 `create` 失败（无 task worker、`valid()` 在等待中变 false、项目被删除、运行时异常等；preview `:1139-1143` 会抛错），`catch` 只设置 `rows[0].dependencyError`（`:257-259`），不恢复 plan。之后 `plans()` 只查 `status='waiting'`（`:75`），该计划不会再被扫描或重试。
- **影响**：用户已批准依赖的就绪后续任务被永久消费，既无自动重试也无法在计划表恢复；`dependencyError` 仅在本次内存行/摘要中短暂存在，重载后更难发现。
- **修复建议**：先完成 `create` 再清理 payload，或把失败保留为可重试状态并持久记录错误；利用 `callId:p.key` 的幂等性允许重试；补“worker 暂时不可用后恢复”的测试。
- **置信度**：高（源码链路确定；未做完整 Chief 端到端复现）。

### P2-9 首页固定 4 秒轮询 `task/inbox`，服务端每次全量枚举任务/请求

- **路径**：`dsh-go/app/lib/bunny/bunny_home.dart:495-512,788-789,869-885,1835-1853`；`bunny-preview.mjs:1267-1270`；`bunny-task-events.mjs:684-720`；`bunny-assignments.mjs:793-840`；`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:150-155,211-212,544-547,1044-1072,1204-1233`。
- **触发条件**：首页 `data != null` 且未处于失败/后台状态时，每次 inbox 请求完成后都会重新调度下一次 4 秒定时器；`_scheduleTaskInbox` 不判断首页是否被任务详情覆盖（只有 `_backgrounded` 判断），空闲且无待处理请求时也持续轮询，`_openTaskDetail` 返回时还会主动刷新一次（`:1835-1853`）。服务端 `/bunny/task/inbox` 每次执行 `taskReports.flushPending()`、`taskQuery.listPendingRequests()`、`taskReports.stats()` 与 `chiefWake.revision()`；`listPendingRequests` 先 `tasks.listTasks()` 全量遍历主会话任务，再对每个 waiting 任务 `getTask`/`latestSeq`。`bunny-task-scheduler` 的 `listTasks/getTask` 均调用 `expireRequestsLocked()`，请求表只有 `(session_id,status)` 索引，而过期查询按 `status IN (...) AND expires_at_ms <= ?` 扫描（索引 `:155`，查询 `:211-212`），`listTasks` 还逐任务 sessions.get/taskView（`bunny-assignments.mjs:815-839`）。
- **影响**：长会话/任务较多时，即使完全空闲也会产生周期性全表/逐任务同步工作，增加耗电和应用卡顿风险；在低端手机上可能进一步拖慢模型流式响应。尚未基准量化耗时。
- **修复建议**：首页被覆盖/无待处理请求时暂停或退避轮询，或改为事件通知；`/task/inbox` 增加轻量 revision/pending 计数短路；`expireRequestsLocked` 按 `expires_at_ms` 建复合/部分索引并只查到期请求；避免每次 inbox 都先全量 `listTasks`。加空闲与详情覆盖场景的请求计数测试/基准。
- **置信度**：中（静态调用链明确；无性能基准数据）。

---

## P3 发现与潜在风险

### P3-1 TaskBroker 成功返回与 watchdog retire 的窄竞态

- **路径**：`dsh-go/runtime/bunny-ubuntu/client/bunny/ubuntu/TaskBroker.java:355-396,173-179`。
- **说明**：`execute` 在 `synchronized(this)` 内检查 `s.stopped==null`、设置 `s.resultId` 并构造成功结果（`:379-383`），随后 finally 才 `watch.cancel(false)`（`:391`）。若 50ms 周期的 watchdog 在锁释放后、`cancel` 前触发并因超时/取消执行 `retire`（关闭 guest、删 output、置 `stopped`），主线程仍会返回成功，后续取结果却失败。属静态推导的极窄竞态，未动态复现。
- **建议**：在取消 watchdog 后再次在同一临界区确认 `stopped==null` 再返回成功，或将结果提交与完成标记放在同一个原子状态中。

### P3-2 日程页 12 秒周期刷新无在途合并/队列上限

- **路径**：`dsh-go/app/lib/bunny/bunny_schedules.dart:59-62,67-113`。
- **说明**：页面在前台且未失败时每 12 秒调用 `refresh()`，`refresh` 以 `_tail = _tail.then((_) => _refresh(change))` 串行排队，没有 `busy` 检查、合并或队列上限；若某次本地 RPC 很慢/挂起，后续周期会持续堆积闭包并延迟页面刷新，`dispose` 只取消定时器不会停止已排队链。属潜在风险，未做慢 RPC 实测。
- **建议**：使用单飞（single-flight）/丢弃重叠 tick 策略，并给 RPC 增加超时与 dispose 取消。

### P3-3 偏好维护游标一次跳 100 条，积压>100 时会跳过旧消息

- **路径**：`dsh-go/runtime/minimax-bot-host/bunny-maintenance.mjs:68-80`。
- **说明**：`SELECT ... WHERE m.id>? ORDER BY m.id DESC LIMIT 100` 取最新 100 条，反转后把游标更新为 `rows.at(-1).id`（即本页最大 id）。若距离上次 sweep 新增超过 100 条用户消息，落在游标与这 100 条之间的较早消息会被游标越过，后续永远不再扫描，可能漏掉偏好候选。频率低但逻辑确定。
- **建议**：改为 `ORDER BY m.id ASC LIMIT 100` 分页循环直到无新行，或逐页推进游标；补 >100 条积压测试。

---

## 待确认设计取舍与未列入候选

- **`/task/append`、`/task/stop` 在校验/成功前调用 `chiefControl.invalidate`**：`bunny-preview.mjs:1467,1475` 在参数校验、版本校验与任务追加/取消实际成功之前就取消所有依赖该 session 的 waiting plans（`bunny-chief-autonomy.mjs:192-194`）。失败请求、版本冲突或幂等重放也会取消依赖计划。如果产品语义是“用户一旦触碰父任务就 fail-closed 取消后续自动计划”，这是有意设计；否则应在状态变更成功后再失效并补失败请求不取消的测试。因意图尚无明确文档，不列为缺陷。
- **项目简报 read 补全 tracking 状态导致 revision 递增的候选**：子审查曾提示 `bunny-briefs.mjs:92-130` 可能让纯读取触发 `store` 并增版本。父会话在内存 SQLite 按正常“read→read→write”流程复现，revision 序列为 `[1,1,1,1]`，随后写返回 `revision=2`，未复现无内容变化递增，故不列入缺陷；仅在历史数据缺少 `bunny_brief_auto` 行等迁移态可能需要额外验证。
- **既有产品边界（非本轮缺陷）**：插件市场/MCP/Hooks/外部脚本未开放、浏览器第三方脚本/跨站/登录/表单提交未开放、Ubuntu 镜像仅显式配置的 ARM64 Preview 可用等，属于仓库文档已记载的范围边界；本报告不把未开放能力误报为缺陷，但相关发布声明若超出这些边界需另行确认。

## 验证记录与限制

### 已实际执行

- 工作树与基线确认：`D:/mbotapp-code-review`，分支 `review/t-plugins-68898b0`；审查产品代码等同 `68898b0`；原始工作树 `D:/mbotapp` 未触碰。
- **核心运行时 Node 定向测试**：8 个文件（`bunny-task-events.test.mjs`、`bunny-task-scheduler.test.mjs`、`bunny-task-reports.test.mjs`、`bunny-context-compaction.test.mjs`、`bunny-history.test.mjs`、`bunny-notes.test.mjs`、`bunny-access.test.mjs`、`bunny-context-safety.test.mjs`）以 `--test-concurrency=1` 重跑：**62/62 pass，exit 0**。
- **`test-bunny-timeline.mjs`**：**1/1 pass，exit 0**。
- **最小动态复现**：`createIndependentReview` 两轮并发复核显示第二轮复用旧 Promise（`askCalls=1`，第二轮状态 `null`）。
- **已排除候选**：项目简报 revision 最小复现（见上）。

### 未能执行或环境限制

- 探针/Chief/Harness 的 8 个 Node 测试文件（`test-bunny-chief-mobile.mjs`、`test-bunny-autonomy.mjs`、`test-bunny-harness.mjs`、`test-bunny-continuity.mjs`、`test-bunny-browser.mjs`、`bunny-workbench.test.mjs`、`bunny-schedules.test.mjs`、`bunny-assignments.test.mjs`）在隔离树加载阶段失败，已验证的直接原因是缺少预构建 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js/build/index.js`（另有原生 addon/环境依赖边界）；**0 项执行，不计为通过，也不计为断言失败**。
- 未在父会话直接运行 Flutter/Dart 完整测试与分析、未构建 APK、未使用模拟器/真机、未调用真实模型/付费 API、未做并发性能基准；P1/P2 中标注“源码链路”的结论均需在完整 Android/Flutter 环境复验。
- 子审查临时目录清理：按用户要求尝试删除 `D:/mbot_tmp_test`、`D:/bunny-review-tmp-v2`、`D:/mbotapp-review-tmp-v1`，但宿主机安全策略拒绝了 `Remove-Item`（要求走可恢复 launcher），未绕过。当前残留：`D:/mbot_tmp_test` 5 个文件约 0.01 MB，`D:/bunny-review-tmp-v2` 约 200.68 MB，`D:/mbotapp-review-tmp-v1` 约 48.24 MB。

## 建议修复顺序

1. 先修 4 项 P1：浏览器任务终态回收、`directOnly` 跨 `askId` 继承、自动复核按轮次去重、回访状态可改期。
2. 再处理状态与门禁类 P2：账号/订阅失效恢复、Ubuntu picked 失效、等待计划持久化、证据门禁与旧分页元数据。
3. 最后做性能与边界加固：inbox 轮询/索引、21 peer 分组上限或分页、TaskBroker 竞态与维护游标。
