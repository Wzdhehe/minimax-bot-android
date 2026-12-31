<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20 悬浮窗与交互独立验收 · 缺陷清单

基线：`fix/v20-combined` @ `4b134ef767213cacb4653da50a7cc73b0f93538f`，分支 `qa/v20-overlay`。行号均为该基线（`dsh-go/...` 相对仓库根；Kotlin 文件位于 `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/`，除特别注明外）。

| ID | 严重度 | 类型 | 主题 |
|---|---|---|---|
| D1 | P1 | 宿主运行红测（真实 Node 模块） | 空闲且已完成任务从黑名单返回时重放旧 goal / 生成陈旧观察授权 |
| D2 | P1 | 跨层替身红测 + 真实 Node 对照 + 静态 | 编辑草稿时切换应用后发送：会话被关闭且草稿丢失 |
| D3 | P2 | Node/Kotlin 实测 + Flutter 控制器替身 | 在途步骤暂停后 UI 仍可“继续”，Node 安全拒绝时控制器关窗丢状态 |
| D4 | P2 | 静态 | 全双工要求 Android 14+，UI 未披露且失败文案只归因麦克风权限 |
| D5 | P3 | 静态（观察项） | 全双工与部分原生控件文案硬编码中文 |

全部复现均为合成数据；`run-all.mjs` 一键跑法见 [README](README.md) 与 [工具 README](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md)。证据原文在 [evidence/run-all.json](evidence/run-all.json)、[evidence/static-contract.json](evidence/static-contract.json)。

---

<a id="d1-p1"></a>
## D1 · P1：空闲完成后从黑名单返回重放旧 goal，并生成陈旧观察授权

**类型/证据强度**：宿主运行红测（真实产品模块 `dsh-go/tooling/android-node-probe/bunny-skydive.mjs` ＋合成身份/模型/设备 fixture）。`node/red-idle-return.test.mjs` 2 项均 `RED_CONFIRMED`；同目录新会话对照 `node/control-idle-fresh.test.mjs` PASS。真机黑名单切换未测。

**位置（基线行号）**

- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:125`：`stop()` 只在 `op==='cancel'` 时清 `w.goal=null; w.runId=''`；`pause` 完成后旧 `goal/runId` 仍保留。
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:299`：`foreground()` 取 `goal=w.offer?.text||w.goal`；`:312` 在空闲（`!w.paused`）且存在 `goal&&w.runId` 时调用 `observeAgain(w,goal,false)`。
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:360-361`：`resume` 只在 `!w.goal` 时走“回到 ready”的空闲分支；已完成任务仍有 `goal`，继续走旧文本/观察路径。
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:370`：`if(w.mustObserve){observeAgain(w,text,resume);return snap(w);}` 生成旧 goal 的 observe offer，且不把 phase 从 `paused` 置回 `ready`。

**宿主实测事实（合成）**

- 场景 A（已完成任务 → 暂停 → 回允许应用 → 继续）：`red-idle-return.test.mjs` 第 1 项实际
  `{"phase":"paused","hasApproval":true,"approvalTargetId":"qa:return","pending":false,"modelRequestsAfterResume":0}`
  ；审批问题为旧 goal 的 `Phone Use · qa.synthetic.one · observe …`。期望：`phase=ready`、无审批、无后台规划、0 次模型请求。
- 场景 B（已完成任务空闲 → 直接切到另一个允许目标）：第 2 项实际出现
  `{op:'phone_flow', read:true, targetId:'qa:second-page', pageId:'page-2', question:'Phone Use · qa.synthetic.one · observe …'}`
  ；期望 `approval === undefined` 且不调用模型。
- 对照：`control-idle-fresh.test.mjs`（新会话无 goal）open→pause→foreground→resume 返回同一会话 `ready`、无审批、0 次模型请求 → 证明问题只在“已完成任务仍保留 goal/runId”。

**影响**：任务已经完成后悬浮窗不是干净空闲态；用户从禁止/受限应用返回并点“继续”，或切到允许应用时，会出现针对旧目标的陈旧观察审批（批准后按旧 goal 继续），破坏“空闲返回无需重新授权/不复活旧任务”的语义，并可能引起额外授权弹窗与不必要的模型/页面读取。未观察到 resume 当下自动发起模型请求（`modelRequestsAfterResume=0`），风险在陈旧 offer 与后续批准后的旧任务重放。

**复现**

```powershell
# 一键脚本已含此红测与对照（脚本自动链接 node_modules 依赖）
node D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\run-all.mjs
# 或依赖链接就绪后单独跑红测（预期退出码 1，两项均为 RED）
node --test D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\node\red-idle-return.test.mjs
node --test D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\node\control-idle-fresh.test.mjs
```

**修复方向（未实施）**：在 `pause` 完成（`phase==='paused'` 且任务已完成/无活动计划）或空闲 `foreground/resume` 分支明确清理旧 `goal/runId/mustObserve/receipt`，并用红测回归；保留在途步骤的 `attempted` 安全语义（不要用 D1 修复放宽 D3 的拒绝重放）。

---

<a id="d2-p1"></a>
## D2 · P1：编辑草稿时切到允许应用再发送，导致会话关闭且草稿丢失

**类型/证据强度**：跨层复现。Flutter 红测 `flutter/red_input_switch_test.dart` 用**真实产品控制器** `BunnySkydiveController` ＋替身边界 `FakeNative/FakeNode`（`RED_CONFIRMED`）；真实 Node 对目标不一致输入关闭会话的行为由 `node/control-target-mismatch.test.mjs` 用**真实 `bunny-skydive.mjs`** 验证 PASS；Android 侧 proof/草稿逻辑为静态源码核对。真机未测。

**位置（基线行号）**

- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge.kt:374-380`：`Session.ready()` 含 `!window.editing`（`:380`）。
- `SkydiveBridge.kt:189,336-343`：`target` 方法返回 `s.proof(args)`；`proof()` 在 `!ready(forGrant=true)` 时仅返回 `{"ready": false}`（无 `targetId/app/pageId`）。
- `SkydiveBridge.kt:384-412`：`foreground()` 在切换前台应用时（非编辑自身包）更新 access 并 `invokeMethod("foregroundChanged", … "ready" to active)`（`:407-409`）。
- `dsh-go/app/lib/bunny/bunny_skydive.dart:292-304`：`foregroundChanged` 调 `_target()`，因 proof 仅 `ready:false`（`targetId` 不匹配）而提前返回，**不发送 Node `foreground`**。
- `dsh-go/app/lib/bunny/bunny_skydive.dart:179-204`：`_submit` 仅对 `resume` 且 `navigation==true` 前发 `foreground`（`:197`）；普通 `input` 直接带 `_target()` 的结果（`:190,:202`），没有先同步前台目标。
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:358`：Node 在 `w.targetId && (b.targetId!==w.targetId||b.app!==w.app)` 时 `close(); fail('target_required')`。
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkyWindow.kt:301-315`：`submit()` 在 `focus(false)` 后重新检查 `owner.ready()`（此时编辑结束，故通过），`owner.emit("submit", value=text)`（`:314`）后**立即** `draft.text.clear()`（`:315`），不等控制器/Node 接受。
- `dsh-go/app/lib/bunny/bunny_skydive.dart:368-369`：`event()` 捕获到异常（非 foregroundChanged）且 epoch 有效时 `await close()`，关窗清状态。

**宿主实测事实（合成）**

- Flutter 红测（真实控制器＋替身）：先经一条提交建立目标 A（与真实 Node 由首条 input 记录 `targetId` 一致），tapping 草稿后 `target()` 因 editing 返回 `ready:false`；切到 B；再发送后得到：
  `{foregroundChangedReturn:false, foregroundOpsBeforeSubmit:[], submitReturn:false, inputTargets:['qa:1','qa:2'], nativeCloseCalls:1, nodeClosed:true}`
  ——期望：切换时至少发送一次 `foreground` 同步 B，且不关闭会话、草稿保留或成功提交到 B。
- Node 对照：真实 `bunny-skydive.mjs` 先经首条 input 记录 A，随后 input 带 `targetId:'qa:2',app:'qa.synthetic.two'` → `assert.rejects(/target_required/)` 成立、`ctrl.busy()===false`（会话已关闭）、后续 `watch` 返回 `expired`。证明替身 Node 的关闭行为与产品模块一致。

**影响**：用户在已有会话中编辑草稿（键盘/输入框聚焦）时切到另一个允许应用，再点发送：Node 因目标不一致关闭会话；控制器 catch 关闭原生悬浮窗，草稿已在 `SkyWindow.submit` 被清空，整段草稿与当前会话状态丢失。属于可见数据丢失与跨应用连续性破坏，P1。

**复现**

```powershell
# Flutter 红测（预期退出码 1，测试名含 RED: submit after switching app while editing loses the session and draft）
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 ..\tooling\bunny-reliability\v20-overlay\flutter\red_input_switch_test.dart
# 对照（真实 Node；需依赖链接）：node --test ...
odecontrol-target-mismatch.test.mjs
```

真机手测见 [小米 14 真机验收步骤 · Case 8](xiaomi14-acceptance.md#case8)。

**修复方向（未实施）**：原生在 `editing` 状态下切换前台时仍需让控制器拿到已确认的 B 目标身份（或允许 `proof` 返回目标身份并区分“可授权”与“可执行”），并在控制器/原生提交路径先完成目标同步再 emit；不要在校验/提交被接受前清空草稿，或在失配关闭前保留可回显草稿并明确提示。修复需同时回归 `control_restore` 中未编辑切换的成功路径与 D1/D3 安全拒绝。

---

<a id="d3-p2"></a>
## D3 · P2：执行中暂停后“继续”被 Node 安全拒绝，控制器直接关窗丢状态

**类型/证据强度**：真实 Node 安全对照 PASS（`control-pause-safety.test.mjs`）＋真实 Kotlin 展示状态机 PASS（`SkyLogicCheck.kt` 确认允许应用返回后 `SkyPresentation.canResume=true`）＋真实 Flutter 控制器替身红测（`red_resume_close_test.dart` `RED_CONFIRMED`）＋静态源码。**Node 的拒绝是正确安全契约，不是缺陷**；缺陷在跨层 UI 启用与错误处理。真机未测。

**位置（基线行号）**

- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:360`：`resume` 条件包含 `w.receipt.attempted` → 在途步骤未确定时 `fail('expired')`。
- `SkyLogicCheck.kt`（真实 `SkyPresentation.kt`）：`foreground(…, AVAILABLE)` 返回允许应用后 `canResume=true`（`SkyPresentation.kt:19,26-38`）。
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkyWindow.kt:139`（暂停按钮点击：`owner.paused` 时调 `owner.resume()`）、`:411`（`pause.isEnabled = !retired && (!owner.paused || presentation.canResume)`）：UI 在安全点/返回允许应用后显示可点的“继续”。
- `SkydiveBridge.kt:313`：`execute()` 的 `finally` 在安全点后 `if (s.paused) main.post { … s.window.paused(true) }`，确认“动作已暂停”。
- `dsh-go/app/lib/bunny/bunny_skydive.dart:190-204`：`_submit(resume: true)` 先发 `foreground` 再发 `resume`；`:368-369` 的 `event()` catch 对任意非 foregroundChanged 异常在有效 epoch 下调用 `close()`。
- `SkydiveBridge.kt:251` 等关闭路径销毁窗口/原生状态（`SkyWindow` 草稿、模型展示等随之消失）。

**宿主实测事实（合成）**

- 真实 Node 对照：在途 step 时 `pause('stopped')` → staging `stopping` → 结算后 `phase='paused'`、`unknown=1`；随后回允许应用再 `resume` 抛出 `expired`，模型请求数不增加（`control-pause-safety.test.mjs` PASS）。
- Flutter 红测：`pause` 返回 `true`（`phase='paused'`），`resume` 被 FakeNode 以 `expired` 拒绝（与真实 Node 契约一致），控制器 catch 后返回 `false` 并关窗：
  `{pauseReturn:true, resumeReturn:false, nativeCloseCalls:1, nativeMethods:['open','render','render','target','close'], rendersAfterOpen:2, nodeClosed:true, nodeCalls:['open','pause','foreground','resume','close']}`
  ——期望：拒绝继续时保持会话（保留草稿/模型列表与原生窗口），用提示解释需重新观察/无法继续，而不是静默关闭。
- Kotlin 展示状态机：允许应用返回后 `canResume=true`，与 Node 对 `receipt.attempted` 的拒绝形成跨层矛盾。

**影响**：用户在动作执行中按暂停、看到“动作已暂停”后再按“继续”，悬浮窗可能直接消失，草稿与会话（模型选择）丢失；违反“拒绝重放但保留状态可见/可反馈”的预期。因为 Node 拒绝本身正确、数据丢失在特定时序触发，定 P2。

**复现**

```powershell
# 真实 Node 安全对照（PASS，非红测）
node --test D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\node\control-pause-safety.test.mjs
# Flutter 红测（预期失败，测试名 RED: rejected resume closes the overlay and drops draft/model state）
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 ..\tooling\bunny-reliability\v20-overlay\flutter\red_resume_close_test.dart
```

真机手测见 [小米 14 真机验收步骤 · Case 9](xiaomi14-acceptance.md#case9)。

**修复方向（未实施）**：在确认暂停且 `receipt.attempted` 存在时禁用/改写“继续”按钮（如提示需重新观察），控制器对 `expired/需重新观察` 不调用 `close()`，保留原生窗口/草稿/模型状态并展示可操作提示；不得通过放宽 Node 的拒绝来修复。

---

<a id="d4-p2"></a>
## D4 · P2（静态）：全双工要求 Android 14（API 34），UI 未披露且失败文案只怪麦克风权限

**类型/证据强度**：静态源码审计（`static/check-android-contract.mjs` 产出 finding `STATIC-V20-API34`，13/13 检查通过、2 findings 之一）。未在 Android <14 设备/模拟器运行，未构建 APK。

**位置（基线行号）**

- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/duplex/engine/DuplexService.kt:80`：`check(Build.VERSION.SDK_INT >= 34 && activity.hasWindowFocus() && !activity.isFinishing)`。
- `dsh-go/app/android/app/build.gradle.kts:73`：`minSdk = 26`（应用可安装在 Android 8+ 设备）。
- `dsh-go/app/lib/bunny/bunny_duplex.dart:152`：`option(true, '全双工模式', 'MiniCPM-o 5.5 · Omni 音视频')` 在设置页无条件提供。
- `dsh-go/app/lib/bunny/bunny_phone.dart:600`：全双工准备失败（`prepareVoice` false）统一显示“请授权麦克风后重新准备 / Grant microphone access and prepare again.”。

**影响**：Android 8–13 的 minSdk 支持设备仍能看到并切换到全双工模式；在准备/开始时会因 API 级别检查失败，却得到只指向麦克风权限的误导提示，用户无法定位系统版本限制。静态推断，未做设备实测。

**复现**

```powershell
# 在 worktree 根 D:\mbotapp-qa-v20-overlay 执行（或把相对路径换成绝对路径）
node dsh-go/tooling/bunny-reliability/v20-overlay/static/check-android-contract.mjs
```

输出含 `FINDING STATIC-V20-API34 (P2)`。

**修复方向（未实施）**：在 UI 按 `Build.VERSION.SDK_INT`/平台能力显式展示 Android 14+ 限制并禁用不可用入口，失败提示区分系统版本、窗口焦点与麦克风权限。

---

<a id="d5-p3"></a>
## D5 · P3（静态观察）：全双工与部分原生控件文案硬编码中文

**类型/证据强度**：静态源码审计（finding `STATIC-V20-L10N`，P3）。仅记录，不视为阻塞；产品可能有意中文优先。无设备/语言切换实测。

**位置（基线行号）**

- `dsh-go/app/lib/bunny/bunny_duplex.dart:150-153`：`Text('交互模式')`、`option(false, '通用模式', ...)`、`option(true, '全双工模式', ...)`、`请先结束悬浮窗会话或检查配置，点按重试`；`:157-158` “MiniCPM-o 5.5 配置”“文字与语音回复/仅文字回复”；`:308` “删除密钥并恢复通用模式”等直接中文字面量，无 `t()/ARB` 分支。
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/DuplexPanel.kt:65,67,72,105,111-126,136-152`：按钮/状态文案（如“开始全双工会话”“麦克风”“扬声器”“麦克风 · 开/关”“扬声器 · 开/关”“连接可能计费”等）硬编码中文。
- 对比：`bunny_phone.dart` 多数文案通过 `t(zh,en)` 双语；`SkyWindow.kt` 的悬浮窗按钮/提示也多为硬编码中文（如“暂停”“结束”“按住说话”“发送”“输入指令”等）。

**影响**：非中文 locale 下全双工设置/面板与悬浮窗控件仍为中文，与相邻双语界面不一致；不影响功能安全。未进行系统语言切换真机验证。

**复现**：运行上述静态审计脚本，输出含 `FINDING STATIC-V20-L10N (P3)`；或直接读上述文件行。

---

## 已核实为正常/不要误改

- **Node 拒绝 attempted 后的 resume**（`control-pause-safety`）是 V20 安全契约“结果未确定不重放”，应保留；D3 要改的是 UI/控制器对拒绝的呈现，不是放宽拒绝。
- **新会话空闲从黑名单返回**（无 goal）走 `resume` 空闲分支返回 ready、无审批、0 次模型请求（`control-idle-fresh` PASS）；不要为修 D1 破坏该分支。
- **目标错配关闭**（`bunny-skydive.mjs:358`）是保护旧授权不被新页面继承的契约（`control-target-mismatch` PASS）；D2 应修前台同步/草稿处理，不要移除目标校验。
- **控制器模型列表保留**：`control_restore_test.dart` 确认 pause/foreground/resume 快照省略 models/selection 时，控制器仍保留内部列表/选中/标签，且每次 render `draft:null`；不要为了“恢复模型”给控制器写草稿，草稿归原生。
- **原生正常路径不清草稿**：`SkyWindow.render/focus(false)` 不清草稿；只有 `submit()`（`:315`）在 emit 后清空，这正是 D2 放大点。
- **SkyPresentation 100 次重复 AVAILABLE 无变化、旧 epoch 不回滚**（`SkyLogicCheck` PASS）；不要为修 D3 重新引入重复渲染或旧状态回滚。
- **文案中已移除“赠送/签到”**：`contract_ui_test.dart` 断言全双工设置页不含这些文案，属于已核实通过项。
