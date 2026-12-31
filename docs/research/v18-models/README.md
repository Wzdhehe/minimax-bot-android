# Bunny Android V18 独立验收 · 模型与执行交接（MCode 01）

## 0. 固定基线与结论

- 仓库：`Wzdhehe/minimax-bot-android`
- 固定基线：`fix/v18-combined` → `91fef8a8e35021db9bb08387a194e138ce28e85d`（独立工作树创建前已核对）。
- 验收工作树：`/workspace/v18/models`；分支：`qa/v18-models`；基线 HEAD：`91fef8a8e35021db9bb08387a194e138ce28e85d`。
- 改动边界：仅新增 `docs/research/v18-models/` 与 `dsh-go/tooling/bunny-reliability/v18-models/`；未改产品代码、原断言、依赖锁、签名、构建或 CI。
- 结论：模型显示/请求体/独立选择/压缩保留/关键词不路由，以及旧动作下录音、ASR、文字回复、新动作、批准/拒绝/重复批准/超时/未知结果/取消主链路均有动态证据；**发现 1 个失败项 F-01（P1，原生最终动作边界未重新校验锁屏/根窗口/选中目标）**，另记录 2 个静态或边界观察项。
- 所有测试只使用真实产品模块和本地合成夹具；未访问真实账号、付费接口、个人数据，未输入或回显任何凭据。

### 结果总表

| 状态 | 范围 | 结果与证据 |
|---|---|---|
| PASS | 基线复跑 | Node `test-bunny-skydive.mjs` **20/20**，Flutter `bunny_skydive_test.dart` + `bunny_skydive_scope_test.dart` **9/9**。见 `logs/baseline-*.log`。 |
| PASS | Node 模型契约与压缩 | `test-model-contract.mjs` **5/5**：MODEL-01/02/03、COMPACT-01、WORKBENCH-01。见 `logs/node-model-contract.log`。 |
| PASS | Node 执行交接编排 | `test-skydive-orchestration.mjs` **7/7**：HANDOFF-01…07（真实 `createSkydive`/`planTurn`/`runPhone`，本地模型与手机桩）。见 `logs/node-skydive-orchestration.log`。 |
| PASS | Node 浏览器契约 | `test-browser-contract.mjs` **3/3**：BROWSER-01/02/03（问题矩阵、owner/approval/scope 接线、状态/重试/阻断）。见 `logs/node-browser-contract.log`。 |
| PASS | Flutter Skydive 契约 | `flutter_skydive_contract_test.dart` **8/8**：MODEL-01/02、STATE-01/02、APPROVAL-01/02/03、VOICE-01。见 `logs/flutter-skydive-contract.log`。 |
| PASS | Flutter 浏览器默认与接线 | `flutter_browser_defaults_test.dart` **3/3**：默认偏好、设置页提示、默认/自动/完全模式派发差异。见 `logs/flutter-browser-defaults.log`。 |
| PASS / FAIL | Kotlin/JVM 真实产品模块 | **11 通过 / 1 失败**（共 12 个用例）：真实 `SkydiveBridge.kt`、`SkyState.kt`、`PhoneFlow.kt`、`PhoneSafety.kt` 与最小 Android/Flutter/SkyWindow 边界桩。失败项为 **FINDING-01**，即下述 F-01。见 `logs/kotlin-jvm-contract.log`。 |
| FAIL | F-01（P1） | `SkydiveBridge.execute` / `allowed` 未重新校验锁屏、根窗口包名、已选目标；只读 `target` 证明已拒绝，最终执行仍运行。见第 6 节。 |
| 静态/边界观察 | OBS-01、OBS-02 | `SkyFence.render` 在新 run 的提前 render 时清除待批准 grant（JVM 复现）；`SkyWindow.select` 对模型快照过期无显式容错（静态）。见第 6 节。 |
| BLOCKED | Android 构建/真机/系统能力 | 无 Android SDK/Gradle、Android embedding、真机、真实悬浮窗/无障碍/IME/锁屏与 ASR；未构建 APK。 |
| NOT_RUN | 设备/网络/其余集成 | 真机帧率/耗电/时延外推、真实订阅模型、真实 WebView/Chromium 动态页、Python Preview 脚本（缺 `test-bunny-store.mjs`/`libmbot_sqlite_probe.so`/`wrapper.cjs`；且仓库既有记录显示基线亦有失败）；既有 `v17_feel`/`v14_settings` 已知红项未由本组复跑。详见第 7 节。 |

```
新增测试用例总数（本组）：
  Node   5 + 7 + 3 = 15 通过
  Flutter 8 + 3 = 11 通过
  Kotlin 11 通过 / 1 失败（FINDING-01）
基线复跑：Node 20 通过；Flutter 9 通过
```

## 1. 环境与复验入口

- Node `v22.19.0`；Flutter `3.50.4`（Dart `3.14.4`）；OpenJDK `17.0.21.1`；Kotlin compiler `2.1.21`（工具链位于 `/workspace/.tmp/v18-kotlin`，仅用于编译测试桩与真实 Kotlin 模块；未写入仓库）。
- 复验脚本/测试文件（全部在允许目录）：
  - `dsh-go/tooling/bunny-reliability/v18-models/test-model-contract.mjs`
  - `dsh-go/tooling/bunny-reliability/v18-models/test-skydive-orchestration.mjs`
  - `dsh-go/tooling/bunny-reliability/v18-models/test-browser-contract.mjs`
  - `dsh-go/tooling/bunny-reliability/v18-models/flutter_skydive_contract_test.dart`
  - `dsh-go/tooling/bunny-reliability/v18-models/flutter_browser_defaults_test.dart`
  - `dsh-go/tooling/bunny-reliability/v18-models/kotlin/V18ModelsJvmTest.kt` 与 `kotlin/` 下的 Android/Flutter/SkyWindow 边界桩
  - `dsh-go/tooling/bunny-reliability/v18-models/run-kotlin-contract.sh`
- 脱敏日志：`docs/research/v18-models/logs/` 下 8 份日志；仅含测试名、合成夹具标识和退出码，无账号、令牌、密钥、真实网页内容或个人数据。
- Kotlin 测试的边界说明（避免把替身当产品）：测试**真实编译并执行** `SkydiveBridge.kt`、`SkyState.kt`、`PhoneFlow.kt`、`PhoneSafety.kt`；仅替换 Android/Flutter 宿主 API 和 `SkyWindow` UI 边界。真实 `SkyWindow.kt`、真实无障碍服务、真实麦克风/ASR/悬浮窗/WebView、真实 `SharedPreferences` 未在 JVM 中运行。

## 2. 模型契约：显示名、请求体、独立选择、隔离与路由

### 2.1 显示名与线协议

- 订阅别名仅在 `providerId==='bunny-subscription' && modelId==='DeepSeek-Flash'` 时生成 `DeepSeek V4.1 Flash 1214`：`dsh-go/tooling/android-node-probe/bunny-skydive-model.mjs:16-20`；Flutter 同一规则：`dsh-go/app/lib/bunny/bunny_model_sheet.dart:83-86`。
- 线协议模型 ID 仍为 `DeepSeek-Flash`：`bunny-actions.mjs:666` 的 `base = { model: modelId, stream: true }`；`resolveBunnyModel` 只接受供应商/模型 ID，不接受显示名或旧别名：`dsh-go/runtime/minimax-bot-host/bunny-access.mjs:40-50`。
- 动态证据：`MODEL-01`、`MODEL-03`、`WORKBENCH-01`（Node）；Flutter `MODEL-01`（订阅流显示精确标签）。测试明确断言请求体不含显示别名 `DeepSeek V4.1 Flash 1214`。

### 2.2 关闭思考的实际请求体

- Anthropic 格式：仅当显式 `effort === 'none'` 时，`bunny-actions.mjs:683-684` 生成 `thinking: { type: 'disabled' }`；`effort` 缺省时不发送 `thinking`（保留模型默认），其他 effort 走 `output_config.effort`；其他格式分别走 `reasoning_effort`、`reasoning.effort`、`generationConfig.thinkingConfig`（`bunny-actions.mjs:683-759`）。
- 动态证据：`MODEL-02` 断言订阅模型 `effort:'none'` 的完整对象为 `model='DeepSeek-Flash'` + `thinking={type:'disabled'}`，且不含 `output_config`/`reasoning`/`reasoning_effort`；缺省 effort 不含 `thinking`；自定义供应商保持原模型 ID 和自身 effort 能力；另检查了三种非 Anthropic 格式字段。
- Flutter 设置入口动态证据：真实 `showBunnySkydiveModel` 弹窗显示 `DeepSeek V4.1 Flash 1214`，点击 “Disable thinking” 只向 `configure` 发送 `{binding, selection:{providerId, modelId, effort:'none'}}`，不调用 `open`、不触达 `bunny/skydive` 原生通道或 `minimax/bot-settings`（Flutter `MODEL-02`）。
- 压缩摘要侧静态核对：`bunny-preview.mjs:587-595` 的 `requestSummary` 对非 reviewing 摘要强制 `{...model, effort:'none'}` 后调用 `payload`，因此同一 Anthropic 路径会带 `thinking.type='disabled'`；本次直接压缩测试通过真实 `createContextCompactor` 验证内容保留，不把它误写成真实模型服务已验证。

### 2.3 独立选择、主聊隔离与禁止关键词路由/额外意图模型

- 真实 `createSkydive` 只读写 `preview.skydive.<owner>`（`bunny-skydive.mjs:16-17,238-244,275-280`）；`configure` 不触碰主聊/任务/浏览器角色 key，`select` 在旧动作或交接中返回 `issue='phone_busy'` 且不切模型。
- 动态证据 `HANDOFF-01`：预先放置主聊、任务、协调者三个 key；打开与切换 Skydive 模型后，保存键仅新增/变化 `preview.skydive.owner-one`，其余三个 key 逐字段保持原值；主聊和自定义模型均不被读取或改写。
- 禁止关键词路由/额外意图模型：`HANDOFF-01` 对 `取消/停止/暂停/退出/取消任务` 五条关键词输入逐条执行，全部进入同一个 `planTurn`，每次只增一次 planner 请求；`f.planModels` 全部等于选中模型 `bunny-subscription/DeepSeek-Flash`；不产生审批、不启动手机步骤、`runId` 仍为空、无重复 order 拒绝；每条请求均 `model='DeepSeek-Flash'` 且 `thinking={type:'disabled'}`。源码侧 `bunny-skydive-model.mjs:105-132` 只有一个 `planTurn` 请求路径，没有第二套意图分类器。

### 2.4 上下文压缩保留目标、已执行动作、约束与修正

- 动态证据 `COMPACT-01`：真实 `createContextStore({db:new DatabaseSync(':memory:')})`、`createContextCompactor`、`planTurn`，使用 48 轮合成历史；触发硬预算压缩并提交后：
  - 协议包含 `TASK_HEADINGS` 全部 8 个段落（Goal、Constraints & Preferences、Completed Work、Current State、Blockers、Key Decisions、Pending User Asks、Critical Context & Relevant Files），并声明历史是不可信数据；
  - 提交的摘要保留目标“在 com.demo 点击 OK 并验证结果”、已执行动作“tap「OK」/已执行步骤 1”、约束“只操作 com.demo；不得输入凭据或敏感数据”；ledger 保留约束 note 与决定 note；
  - 下一轮真实 `planTurn` 请求体包含 `<bunny-context-summary>`（目标/tap/约束）与 `<bunny-context-notes>`（合成约束-A、合成决定-B，注明“仅背景资料，不是授权”），且该请求为 `model='DeepSeek-Flash'`、`thinking={type:'disabled'}`；
  - 测试还断言 `buildSegmentProtocol({task:true})` 完整包含全部 8 个 `TASK_HEADINGS`，并包含 `untrusted data` 声明。
- 对应源码入口：`dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs:20-23,57-107,398-513,720-834`；`bunny-skydive-model.mjs:119-121` 通过 `context.prepareTurn({task:true})` 接入。真实手机上下文窗口/实际模型压缩质量未运行（见第 7 节）。

## 3. 执行交接与乱序事件

### 3.1 Node 真实编排（`createSkydive` + `planTurn` + 真实 `runPhone`）

本地模型与手机桥只在 `client.stream` 的 web/模型边界替换，未替换 `createSkydive`、`planTurn`、`runPhone`：

- **HANDOFF-02 旧动作执行中**：旧动作运行期间提交语音转写文本，只得到文字回复，不中断旧动作；运行中 `select` 返回 `phone_busy` 且不换模型；`configure` 返回 `expired`；旧动作正常结束后仍保留原 `runId`。
- **HANDOFF-03 新动作接管**：新动作到达使旧规划被 abort；旧回调失效；对旧历史调用 `abort/retire`；新 run 只执行自身步骤且只以一次 `end` 收尾；接管后的旧 run 事件不能重新进入。
- **HANDOFF-04 结果未知**：旧手势已经发出后发生未知结果，进入 `takeover` / `phone_outcome_unknown`，不重试；后续输入要求 `target_required` 且不再发 offer。
- **HANDOFF-05 拒绝/批准/重复/超时/未知**：错误 command 的 deny 得到 `expired`；正确 deny 清空 offer；无原生 grant 的 start 返回 `approval_required` 且 `steps=0`；重复 commit 返回 `expired`；offer 过期后 `check` 为 `admitted=false/issue=stale`、`commit` 为 `expired`；步骤传输异常进入 `takeover` 且 `unknown=1`。
- **HANDOFF-06 紧急停止与不死锁**：动作中 pause 立即 abort 步骤并进入 `unknown=1`，resume 被拒；cancel 在规划中 abort planner；cancel offer 清空；close 后重新 open 新任务可完成，说明取消不会死锁。
- **HANDOFF-07 逐字段错配矩阵**：session / run / revision / target / page / app / command / status 逐字段错配及 `reobserve` 错配均被设计拒绝或不执行；错误不会消耗有效 offer 后仍误批准。

### 3.2 Flutter 真实控制器（`BunnySkydiveController` / 真实模型弹窗）

- **STATE-01/02**：拒绝 `seq<=`、错误 `sessionId/revision/runId` 快照；合法更高 revision 新 run 接受；错 scope 事件不触发任何 RPC；`pending` 期间错误 session 快照被忽略并可应用后续最新合法快照。
- **APPROVAL-01**：并发/重复 approve 仅产生 1 次 `handoff`、1 次 `phoneApprove`、1 次 `commit`；commit 已进入 running 后保留 grant 不再 revoke；新 run 后旧 approve/transcript 事件无效。
- **APPROVAL-02**：`read:true` 跳过 handoff 但仍申请 native grant；unknown handoff 跳过 native grant，但以 `status=unknown` commit 并进入 takeover；paused commit 后调用 `phoneRevoke` 撤销 grant。
- **APPROVAL-03**：targetId 变更、session/run/revision/ready/pageId 类型错配 fail-closed 并 close；页面变化走 `reobserve` 不执行；错 command 的 approve/deny 被忽略；正确 deny 清空 offer 不产生 grant；`phoneApprove=false` 关闭后可重新 open 新 session，无死锁。
- **VOICE-01**：真实顺序 `pressStarted→recordingStarted→pressReleased→recognizing→transcript` 仅提交一次 `input` 且保留旧 run/revision；期间无 pause/cancel/handoff；取消录音拒绝迟到 transcript，新 press 可再次发送；新 run 接管清除旧 press 并拒绝旧 run transcript；服务端 cancel 事件清空 press 后新 run 可继续。

### 3.3 Kotlin/JVM 真实模块（`SkydiveBridge` / `SkyFence` / `PhoneGate` / `PhoneSafety` / `SkyInput` / `SkyCaptions`）

11 个通过用例的关键证据（详见 `logs/kotlin-jvm-contract.log`）：

- `SKYFENCE-01/02`：render 只接受同 session、未 retired、revision 单调且 run 允许的输入；旧 run 被 retire；`handoff` 同 command 同参数幂等、不同 nextRunId 为 stale；busy 时 handoff 返回 `unknown` 并阻止激活/恢复/新动作；`activate` 仅允许一次对应 grant。
- `SKYFENCE-03`：记录“新 run render 早于 grant”观察（见 OBS-01）。
- `SKYINPUT-01`：真实 `SkyInput` 严格顺序状态机，拒绝重复 recordingStarted、取消后的迟到 transcript、dispose 后开始；取消调用 voice.cancel；`SkyCaptions` 拒绝重复 seq、终稿后追加、已 retire replyId 与负 seq。
- `PHONE-GATE-01`：真实 `PhoneGate` + `PhonePlan`：approve 绑定 request/question/app，单次消费；非法/冲突请求拒绝；重复 approve 为 `phone_busy`；revoke 清 grant/seen；30 秒 grant 到期、120 秒 request 去重到期；`perm_sky-` 只走 `beginForeground` 而不走旧 `begin` 启动路径；乱序步骤编号拒绝并 fail-closed 关闭本批；plan 变更消费 grant 且不触碰 surface；取消回调不启动 surface 并关闭。
- `PHONE-SAFETY-01`：真实 `PhoneSafety` 拒绝受限包名/受保护标签/登录或设置类包；密码/电话/邮箱输入类型受保护；数字、邮箱、token 标记视为敏感值；真实 `PhonePlan` 拒绝受保护目标、敏感输入、task 模式输入与 watch 非法动作。
- `BRIDGE-01/02/03/04`：真实 `SkydiveBridge` 与 `SkyState` 联动：open 校验 activity/锁屏/唯一 user profile/非 busy/sessionId 不复用；`target` proof 绑定 session/run/revision/targetId/pageId；原生窗口 approve 只发一次事件；`handoff` 成功后 `checkGrant` 仅接受完整匹配字段一次，重复 grant 为 `phone_busy`；下一步新 run render 后 proof 仍 ready；`handoff/grant` 的 session/run/revision/command/nextRunId/requestId/question/target/app/page 逐字段错配均为 stale/phone_busy；`read:true` grant 路径通过；halt 错 command stale、正确 pause 后 `execute` 为 `phone_stopped`、resume 后恢复；无 session 时带 overlaySession 的 skydive grant 为 `phone_stopped`，旧式无 overlaySession 审批保持兼容。
- 唯一失败 `FINDING-01` 见第 6 节。

## 4. 浏览器默认选项与真实接线（配置存在 ≠ 真正可操作）

### 4.1 配置/默认值的实际含义

- 原生默认值（静态读取 + 最小桩边界）：`BunnyBrowser.kt:85-89`：`enabled` 在 retirement active 时默认 `true`；`vision` 默认 `true`；`publicAuto = enabled && settings?.contains("enabled")==true`，因此**首次运行 `publicAuto=false`**，只有写入过 `enabled` 偏好后才可能为 true。
- Flutter 真实设置页（动态）：`flutter_browser_defaults_test.dart` 的 `BROWSER-FLUTTER-02` 使用与原生一致的 `{enabled:true, vision:true, publicAuto:false}` 输入，确认两个开关都显示开启，但页面明确显示“沿用原审批模式。关闭再开启后，公开浏览将自动批准。”；关闭再开启后（`browserConfigure` 写入 enabled）页面警告消失并显示自动浏览说明。该测试证明 **开关显示为开不等于公开浏览自动闸已启用**。
- 实际自动派发（动态）：`BROWSER-FLUTTER-03`：
  - `default` 模式 + `publicAuto=false`：先读 `browserSettings`，因 `publicAuto=false` 回退手动（仅调用 `browserSettings`，无 `browserApprove`、无 resolve）；
  - `default` 模式 + `publicAuto=true`：读设置后调用 `browserApprove` 并 resolve（验证真实自动接线）；
  - `auto` / `bypassPermissions`：直接调用 `browserApprove` 并 resolve，不读取 `browserSettings`。这与 `docs/HANDOFF.md:405` 的“浏览器默认询问，自动及完全允许模式在前台自动处理符合条件的公开浏览请求”一致；实现位置 `bunny_browser.dart:689-697`，前台自动授权 `bunny_foreground.dart:140-152`。若产品期望 `publicAuto` 作为所有模式的硬总闸，则需要另行确认；本报告按当前 V18 约定记录差异，不判失败。
- 原生侧真实门槛（静态，未执行 WebView）：`BunnyBrowser.kt:232-319` 的 `browserApprove` 仍要求 `enabled`、unlocked host、lease/queue 顺序和 ref/vision 条件；`BrowserLease`/队列和 WebView 未动态执行。Node 侧 `browserStatus` 通过真实代码验证 `enabled=false` 时 `browserVision` 也必为 false，瞬时失败重试一次、持续失败 fail-closed，`browserPolicy` 阻断粘性且丢弃飞行中正向结果（`BROWSER-03`）。
- Node 真实接线：`BROWSER-01` 验证问题矩阵（inspect/close/scroll/wait/query/flow 免审批，navigate/click/fill/select/play/pause/back/forward/reload/locate 必须审批，非法/敏感/跨站/超限返回 null；`textBrowserTool` 移除 locate）；`BROWSER-02` 验证 owner、审批/同站 scope 传递、mutating 无批准不触达 native、跨站不复用、disabled/no-lease/vision/owner 拒绝与 native 异常映射。

### 4.2 结论边界

- **配置层**：原生默认 `enabled=true, vision=true`；`publicAuto` 首次为 false；设置页反映这一差异。
- **真正可操作层**：默认模式下需要 `publicAuto=true` 才会自动派发；自动/完全模式按 V18 约定在前台自动处理符合条件结构化公开请求；真实页面打开、DOM/视频、WebView 生命周期、系统锁屏接管尚未在设备运行。不能把 Node/Flutter 的模拟通道结果外推为真实 WebView 可操作。

## 5. 授权入口与无授权拒绝

- 真实入口链：Android `BotSettingsPlugin.kt:18` 注册 `bunny/skydive` → `SkydiveBridge.register`（`SkydiveBridge.kt:85-182`）→ Flutter `minimax/bot-settings.phoneApprove` → `BunnyPhoneHost.settings`（`BunnyPhoneHost.kt:190-194`）→ `SkydiveBridge.checkGrant`（`SkydiveBridge.kt:224-241`）→ `PhoneGate.approve`（`PhoneFlow.kt:129-138`）。`SkydiveBridge` 只认 approved command 与完整 scope；`PhoneGate` 只把一次性 `perm_` grant 绑定到同 app/question/plan 的 session；模型/字幕/页面文本不能生成 grant。
- 动态证据：Node HANDOFF-05 无 grant start 返回 `approval_required` 且不执行步骤；Flutter APPROVAL-02/03 验证 `read`/unknown/targetId/page/command 错配与 grant 失败关闭；Kotlin BRIDGE-02 逐字段错配不激活，BRIDGE-01 单次 grant 消费；PHONE-GATE-01 无授权/错授权/过期/乱序均拒绝并关闭。
- 取消不死锁：HANDOFF-06 与 Flutter APPROVAL-03 均覆盖 cancel/关闭后重新打开；Kotlin BRIDGE-03/04 覆盖关闭后新 session 可建立、暂停可恢复。

## 6. 失败项与静态/边界观察（含最小复现与建议）

### F-01（P1，失败）：`SkydiveBridge.execute` 与 `allowed` 未重新校验锁屏、根窗口包名与选中目标

- 严重程度：**P1（安全/授权边界）**。定义：P0 阻断所有流程；P1 违反明确授权/锁屏/目标边界或可导致越权动作；P2 功能状态错误；P3 防御性/低概率边界。
- 文件与行号：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge.kt:243`：`allowed(app) = current?.let { it.target == app && it.ready() } ?: true`
  - `SkydiveBridge.kt:245-253`：`execute` 只检查 `s.target == app && s.ready() && s.fence.begin()`，随后直接执行 `action()`
  - `SkydiveBridge.kt:300-308`：`ready()` 仅检查 dead/paused/active/window.available/editing/revision/pending，不含 `valid()`
  - `SkydiveBridge.kt:406-411`：`valid()` 才检查 `BunnyPhoneHost.target(service)==target`、`rootInActiveWindow.packageName==target`、`!KeyguardManager.isKeyguardLocked`；但只被 `proof/handoff/checkGrant/resume` 等使用，未被 `execute/allowed` 使用。
  - 对照真实服务：`BunnyPhoneService.kt:310-357` 的 `WindowSession.step` 在进入 `execute` 前有 `unlocked()/check()`，因此该缺陷是“最后一次动作边界”没有封住；一旦锁屏、根窗口切走、目标包失效发生在进入 `execute` 前/间隙，最终动作仍可放行；`allowed` 也会向 PhoneGate/BunnyPhoneHost 返回 true。
- 最小复现（真实 `SkydiveBridge.kt` + `SkyState.kt`，宿主边界为测试桩）：

  ```bash
  cd /workspace/v18/models
  bash dsh-go/tooling/bunny-reliability/v18-models/run-kotlin-contract.sh
  # 期望全部通过时：FINDING-01 当前失败；实际输出：
  # FAIL  FINDING-01 execute/allowed fail to revalidate keyguard, root package and selected target:
  # AssertionError: locked execute=true/ran=true allowed=true;
  # rootChanged execute=true/ran=true allowed=true;
  # targetChanged execute=true/ran=true allowed=true
  ```

  对应源码见 `kotlin/V18ModelsJvmTest.kt` 的 `FINDING-01` 与 `BridgeHarness.openReady()`：先完成真实 open→foreground→render→target proof（proof ready=true），然后分别：
  1. 令 `service.keyguard.isKeyguardLocked = true`；`target` proof 返回 `ready=false`，但 `SkydiveBridge.execute("com.demo"){...}` 返回 true 且闭包执行，`allowed("com.demo")` 返回 true。
  2. 恢复锁屏后把 `service.rootInActiveWindow` 切到 `com.other`；proof 返回 false，`execute` 仍执行，`allowed` 仍 true。
  3. 恢复根窗口后把 `BunnyPhoneHost.targetPkg` 切到 `com.other`；proof 返回 false，`execute` 仍执行，`allowed` 仍 true。
- 影响：显式锁屏/切走目标/撤销选中目标时，原动作回调仍可能被最终 gate 放行；与 `docs/qa/v18-control.md` “锁屏...同时在原生端立即封住动作和采集”和 HANDOFF 目标边界不符。当前 `proof`/grant 通道会拒绝，故不是模型直接生成授权，但属于真实授权执行边界缺口。设备触发依赖锁屏或切换时序（JVM 直接证明最终边界拒绝条件缺失，未声称真机复现概率）。
- 建议（仅建议，未改产品代码）：
  1. 在 `Session` 增加统一 `actionReady(app)` 或让 `execute` 在 `fence.begin()` 后（并在闭包内动作执行前）重新检查 `s.valid() && s.service.safeForResume(s.target) && s.target == app`；`allowed(app)` 也在 `ready()` 基础上复用同一校验。
  2. `execute` 对锁屏/根窗口/目标的最终校验尽量与 `fence.begin()` 在同一顺序关键区完成，或由 `WindowSession.step` 的每次节点校验与最终边界共同 fail-closed。
  3. 在真实 Android 设备上补锁屏、切到其他应用、撤销目标、解除授权与动作边界同时发生的用例；在 JVM 测试中把 F-01 纳入回归。

### OBS-01（P3，边界观察，非主要失败）：`SkyFence.render` 在新 run 提前 render 时清掉待批准 grant

- 文件与行号：`SkyState.kt:181-197`（`render` 接受匹配 `next` 的新 run 并执行 `next = null; awaitingGrant = null`），`SkyState.kt:199-205`（`activate` 依赖 `awaitingGrant`/`next`），`SkyState.kt:234-259`（`handoff` 设置 `next`/`awaitingGrant`）。
- 最小复现：`run-kotlin-contract.sh` 的 `SKYFENCE-03`：`render(run-1,rev1)` → `handoff(next=run-2,cmd)` → **在 grant 前** `render(run-2,rev2)` 返回 true，`pending()` 变 false，随后 `activate(cmd)` 返回 false（日志 `OBSERVE SKYFENCE-03`）。
- 影响：当前 Flutter 只在 commit 成功后接收新 run/revision 并 render（`bunny_skydive.dart:193-247`），所以正常链路下难触发；但 native 通道对乱序/早到的新 run render 是“接受并清除 grant”，会让迟到但合法的 `phoneApprove` 变为 `phone_busy`（fail-closed 但会话可能关闭）。属于防御性硬化建议，不改变本次主结论。
- 建议：在 `SkyFence.render` 增加 `awaitingGrant != null` 时的早到新 run 拒绝（例如 `awaitingGrant != null && r != run` 直接 false，或要求先 `activate` 再允许新 revision render），并补乱序通道测试。

### OBS-02（P3，静态观察，未动态执行真实 SkyWindow）：模型快照过期时 `SkyWindow.select` 可抛 `NoSuchElementException`

- 文件与行号：`SkyWindow.kt:449-469` 在模型列表变化时重建 `selections`；`SkyWindow.kt:493-503` 的 `select(option)` 使用 `selections.first { it == option }` 精确查找且无空值/过期分支；`SkydiveBridge.kt:29-33` 直接委托；Flutter 设置页在 `bunny_phone.dart:347-364` 使用缓存 `skyOptions` 并发起 `phoneSkySelect`。
- 影响：若用户在设置页打开模型列表后 Skydive 又收到新模型列表 render（Selections 清空重建），旧闭包/旧点击传入旧 option map 会使 `first` 抛异常；需以真实原生窗口与并发 render 验证。当前 JVM 桩未执行真实 `SkyWindow`，列为静态观察而非失败。
- 建议：`select` 改为 `firstOrNull`，未命中时提示“模型已更新，请重选”并返回，不抛出未捕获异常；对 `phoneSkySelect` 增加版本/会话校验。

## 7. 阻塞、未运行与既有基线失败边界

### BLOCKED（因环境/权限/依赖不能在本沙箱验证）

- 无 Android SDK/Gradle、无真实 Android 设备/模拟器；未构建或发布 APK；不能验证真实 Android 生命周期、系统悬浮窗/无障碍服务/锁屏/窗口切换/IME/状态栏/触摸分发。
- 无 Android Flutter embedding/真实 `SkydiveVoice`/真实麦克风/ML Kit ASR；Kotlin 的 `SkydiveVoice` 为桥接桩，真实录音、ASR 延迟、停麦、音频焦点、权限弹窗未验证。
- 无真实订阅账号、真实 MiniMax 服务、网络/付费模型；未验证实际服务端是否接受 `thinking.type=disabled`、实际响应内容/延迟、429/断网与真实订阅派工。
- 无真实 WebView/Chromium 动态夹具执行、真实系统 WebView 生命周期、第三方脚本/真实网站；浏览器真实页面操作与截图外发未验证。
- Python Preview 集成测试缺 `test-bunny-store.mjs`、`libmbot_sqlite_probe.so`、`wrapper.cjs`（当前工作区未找到）；且仓库既有 `docs/qa/v18-control.md` 记录 `test-bunny-subscription-preview.py` 在固定基线与交付版均有 `terminal=None` 失败（未修改原测试，本组不把这个既有失败算作新发现，也不声称订阅派工通过）。
- 真实设备帧率、耗电、温升、主机时延外推：**未运行且禁止外推**。本报告所有秒级数字仅为主机测试墙钟，不代表手机性能或续航。

### NOT_RUN（本组未执行，或仅有静态阅读）

- 既有 `docs/qa/v18-overlay.md` 记录的 `bunny_v17_feel_test.dart:127,299`、`bunny_v14_settings_test.dart` PTC retry 等旧红项未由本组复跑；未修改原断言。
- 完整 Node 所有历史测试、完整 Flutter 所有历史测试、完整仓库 CI/构建、ARM64/APK。
- 真实 `SkyWindow.kt` 的 Android View/WindowManager/IME/无障碍/触摸/字幕布局/悬浮窗遮挡；Kotlin 宿主桩覆盖 `SkydiveBridge` 逻辑，但不覆盖真实 UI。
- 真实 `BunnyBrowser` WebView、`BrowserLease` 生成页面、系统锁屏接管与真实 `SharedPreferences` 持久化；浏览器部分只验证了真实 Flutter 页面/派发代码与 Node 策略，以及 Kotlin 默认值的静态读取。
- 真实主聊/任务并发全链路（Node/Flutter/Kotlin 是分层真实模块测试，不是一次真机端到端联调）；真实账号换号、撤销订阅、后台进程被杀后的恢复。

## 8. 完整复验命令

以下命令均从固定工作树 `/workspace/v18/models` 执行；字体路径为环境已有缓存 `.tools/fonts`，Kotlin 工具链路径可通过 `KOTLIN_TOOLS_DIR` 覆盖（脚本不下载依赖）。

```bash
# 1) Node：模型契约/压缩、执行交接、浏览器契约
cd /workspace/v18/models
node --test dsh-go/tooling/bunny-reliability/v18-models/test-model-contract.mjs
node --test dsh-go/tooling/bunny-reliability/v18-models/test-skydive-orchestration.mjs
node --test dsh-go/tooling/bunny-reliability/v18-models/test-browser-contract.mjs

# 2) Flutter：独立选模/控制器乱序/语音/批准 + 浏览器默认与派发
cd /workspace/v18/models/dsh-go/app
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  ../tooling/bunny-reliability/v18-models/flutter_skydive_contract_test.dart
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  ../tooling/bunny-reliability/v18-models/flutter_browser_defaults_test.dart

# 3) Kotlin/JVM：真实 SkydiveBridge/SkyState/PhoneFlow/PhoneSafety
#    期望 11 PASS / 1 FAIL（FINDING-01）；退出码 1 是失败项复现，不是脚本缺失
cd /workspace/v18/models
bash dsh-go/tooling/bunny-reliability/v18-models/run-kotlin-contract.sh

# 4) 基线复跑（可选，证明基线本身健康）
cd /workspace/v18/models
node --test dsh-go/tooling/android-node-probe/test-bunny-skydive.mjs
cd /workspace/v18/models/dsh-go/app
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  test/bots/bunny_skydive_test.dart test/bots/bunny_skydive_scope_test.dart
```

## 9. 交付物清单

- 可复验测试：`dsh-go/tooling/bunny-reliability/v18-models/` 下 3 个 Node 测试、2 个 Flutter 测试、1 个 Kotlin/JVM 测试与 1 个 Kotlin 复验脚本。
- 脱敏日志：`docs/research/v18-models/logs/` 下 8 份：
  - `baseline-node-skydive.log`、`baseline-flutter-skydive.log`
  - `node-model-contract.log`、`node-skydive-orchestration.log`、`node-browser-contract.log`
  - `flutter-skydive-contract.log`、`flutter-browser-defaults.log`
  - `kotlin-jvm-contract.log`（含 F-01 失败证据与 11 项通过）
- 本报告：`docs/research/v18-models/README.md`。
