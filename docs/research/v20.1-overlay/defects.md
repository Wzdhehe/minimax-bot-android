<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20.1 悬浮窗与交互独立验收 · 缺陷清单

基线：`fix/v20.1-combined` @ `f41959fea4b49da24f984f4b218720ab4ebe4d05`，分支 `qa/v20.1-overlay`。
旧缺陷编号沿用 `qa/v20-overlay` @ `6f9b3627d316f30e1910d51c400d32429d539ed6` 的 D1–D5；行号均为 V20.1 基线（`dsh-go/...` 相对仓库根；Kotlin 文件位于 `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/`，除特别注明外）。

| ID | 严重度 | 状态 | 类型 | 主题 |
|---|---|---|---|---|
| D1 | P1 | 已修复（宿主实测） | 真实 Node 模块实测 + Flutter 控制器替身 | 空闲已完成任务从黑名单返回重放旧 goal / 陈旧观察授权 |
| D2 | P1 | 已修复（宿主实测） | Flutter 控制器替身 + 真实 Node 实测 + 静态 | 编辑草稿时切应用再发送导致关窗丢草稿 |
| D3 | P2 | 已修复（宿主实测） | JVM 产品逻辑 + Flutter 控制器替身 + 静态 | 在途暂停后仍可继续/拒绝继续时关窗丢状态 |
| D4 | P2→残余 P3 | 部分修复（静态） | 静态 + Widget 替身 | 全双工 Android 14+ 要求已披露与门禁；prepareVoice 失败文案仍只归因麦克风权限 |
| D5 | P3 | 部分修复（观察项） | 静态 | DuplexPanel/Plugin 已本地化；SkyWindow/SkyPresentation 仍硬编码中文 |

V20.1 新增残余发现（不阻塞本次验收，但应记录）：
- [V201-OBS-1](#v201-obs-1)（P3，D5 残余）：原生共享悬浮窗标题/按钮/状态/提示仍只有中文。
- [V201-OBS-2](#v201-obs-2)（P3，D4 残余）：`prepareVoice` 仍只回传布尔，失败提示仍只提麦克风授权。

全部复现为合成数据/本地替身；真机黑名单切换、键盘横屏与录音/扬声器硬件行为**未测**。证据见 [evidence/run-all.json](evidence/run-all.json) 与 [evidence/static-contract.json](evidence/static-contract.json)。

---

## D1 · P1：空闲已完成任务从黑名单返回重放旧 goal（已修复）

**证据强度**：宿主实测（真实 `dsh-go/tooling/android-node-probe/bunny-skydive.mjs` + 合成 fixture，8 项通过）；Flutter 真实控制器 + 协议 2 替身；静态；真机未测。

**V20.1 修复位置**
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:52-56` `complete()` 清空 `goal`、置 `finished=true`，`:40-47` `taskState` 在 `finished` 时返回 `idle/completed`；`:57-62` `resetHistory`。
- `bunny-skydive.mjs:365` 前台切换仅在 `!b.finished && !w.paused && !w.blocked && goal && runId` 时生成观察；`:420-424` 无 goal 的 `resume` 直接回到 `ready` 并返回 `accepted:true`，不调用模型/不生成 offer；`:436-438` 新输入先 `resetHistory`。
- Flutter 控制器 `dsh-go/app/lib/bunny/bunny_skydive.dart:208`（beforeInput）、`:332-350`（invalidateOnly 与前台处理）。
- 旧红测 `qa/v20-overlay: node/red-idle-return.test.mjs` 原样复跑：`RED_NOT_REPRODUCED`（退出 0）。

**V20.1 复验事实（合成）**
- 真实 Node 探针：完成任务后返回空闲 `ready/idle`、无审批、0 新增模型请求；空闲切允许应用不生成陈旧观察审批；暂停仅待审批 offer 后继续回到 `ready/idle`。
- Flutter 控制器测试 `V20.1 D1`：允许应用前台切换后 `approval=null`、无 `input`；暂停后继续回到 `ready/idle`、所有渲染无审批、不关窗。
- 真机黑名单/系统保护页切换**未测**（见小米 14 Case 8）。

---

## D2 · P1：编辑草稿时切应用再发送导致关窗丢草稿（已修复）

**证据强度**：Flutter 真实控制器 + 合成协议 2 替身；真实 Node 模块（目标错配带内拒绝不关窗）；JVM 产品逻辑（`SkyDraft`/`SkyFence`）；Widget 替身（普通模式跨应用提交由控制器覆盖）；静态；真机未测。

**V20.1 修复位置**
- `dsh-go/app/lib/bunny/bunny_skydive.dart:57` 所有带作用域 RPC 携带 `protocol: 2`；`:208` 输入/继续前若具备跨应用导航先发送带 `beforeInput:true` 的 `foreground`；`:332-354` 编辑中 proof 不可用时仅发送 `invalidateOnly` 作废目标；`:320-329` 已知拒绝码留在会话内渲染 issue，不关窗。
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:413-416` 协议 2 目标错配改为带内 `fail('target_required')`（协议 1 仍 `close()`）；`:451-458` `request()` 将已知错误映射为 `{...snap, accepted:false, rejection}`，`uncertain` 时映射 `phone_outcome_unknown`。
- `SkydiveBridge.kt:481-482` submit 事件带 `targetId` 与 `commandId=pendingSubmitId`；`:501-502` 仅当 `matches(data) && ack.commandId==id && ack.accepted==true` 才调用 `window.submissionResult(id, true)`。
- `SkyWindow.kt:303-321` `submit()` 只 `submissions.begin()` 与 `emit`，不立即清草稿；`:324-336` `submissionResult` 仅在 `SkyDraft.Result.CLEAR` 时 `draft.text.clear()`，拒绝时提示「发送未确认，文字已保留，请核对当前页面」。
- Flutter `bunny_skydive.dart:308-318` `nativeEvent` 对 submit 强制要求非空 `commandId`/`targetId`，返回 `{commandId, accepted}`；`:221-225` 仅 `accepted && commandId && order` 匹配才确认。

**V20.1 复验事实（合成）**
- 控制器测试 `V20.1 D2`：编辑中 `foregroundChanged` 只发 `invalidateOnly`（不关窗）；切到 B 后发送先 `foreground(beforeInput)` 再 `input(B)`，返回 `{commandId, accepted:true}`，`native.closes=0`、`node.closed=false`，渲染保留两份模型与 `draft:null`（草稿由原生持有），重复 commandId 被忽略，缺 targetId 不调用 Node。
- 真实 Node 探针 8 项：目标错配带内 `accepted:false, rejection:target_required` 且会话存活；重复 `commandId` 返回 `expired`；`invalidateOnly` 空字段拒绝、带 targetId 仅作废。
- 旧红测 `red_input_switch_test.dart` 原样复跑：`RED_NOT_REPRODUCED`（退出 0）。
- 真机 IME/跨应用目标证明**未测**（见小米 14 Case 10）。

---

## D3 · P2：在途暂停后仍可继续/拒绝继续时关窗丢状态（已修复）

**证据强度**：JVM 产品逻辑（`DuplexState.kt`+`SkyState.kt`、`SkyPresentation.kt`）；Flutter 真实控制器替身；真实 Node 模块探针；静态；真机未测。

**V20.1 修复位置**
- `bunny-skydive.mjs:149-167` `stop()` 对未确认/有 `receipt.attempted` 的暂停置 `uncertain=true`、`blocked=true`、issue `phone_outcome_unknown`；`:424` `resume` 在 `phase!=='paused' || blocked || receipt.attempted` 时 `fail('expired')`，协议 2 经 `:455-457` 转为 `rejection:'phone_outcome_unknown'`。
- `SkyPresentation.kt:19-28,49-57` `uncertain()` 后 `canResume=false`，`title` 为「操作结果未知，请手动检查，勿重复执行」；`SkyWindow.kt:419-430` unknown 时按钮「核对」且 `isEnabled=false`，`resume()` 需 `fence.resume()`。
- `SkydiveBridge.kt:543-551` `resume()` 前置校验 `paused/active/valid/safeForResume/fence.resume()`，否则提示「请先返回可操作的应用」；`:514-516` 原生收到 `resume` 返回 false 时重新暂停并提示「继续未获确认，请核对当前页面与动作结果」。
- `bunny_skydive.dart:320-329` 已知拒绝码不关窗，只渲染 issue；`:221-225` 收到 resume 结果 `accepted:false` 不确认。

**V20.1 复验事实（合成）**
- Kotlin `SkyV201Check`：`SkyPresentation.uncertain` 禁用继续、新 foreground 不复活；`SkyDraft` 生命周期；`SkyFence` 暂停/恢复/交接；`DuplexV201Check`：`DuplexPhase.terminal/failure`、`DuplexAction` 迟到回调不解锁下一动作。
- 真实 Node 探针：在途 attempted 暂停后 `taskState=unknown`、`unknown=1`、issue `phone_outcome_unknown`；`resume` 返回 `accepted:false rejection:phone_outcome_unknown`，不重放、不新增模型请求。
- 控制器测试 `V20.1 D3`：拒绝继续后 `native.closes=0`、`node.closed=false`，渲染保留 2 个模型、当前选择与 issue；随后切换模型仍成功。
- 旧红测 `red_resume_close_test.dart` 原样复跑：`RED_NOT_REPRODUCED`（退出 0）。
- 真机真实在途步骤暂停**未测**（见小米 14 Case 9）。

---

## D4 · P2→残余 P3：Android 14+ 要求与 prepareVoice 失败文案

**V20.1 已修复部分**
- `dsh-go/app/lib/bunny/bunny_duplex.dart:9-14,160` 中英文披露「需 Android 14 及以上、无障碍安全窗口截图能力和麦克风权限」；`:144` `supportsOmni==false` 禁用全双工选项；`:161-162` 显示设备不支持文案；`:307` 编辑器保存按钮在 `supportsOmni==false` 时禁用。
- `DuplexPlugin.kt:92-96` `SDK_INT >= 34` 门禁（enable/save 返回 `android_14_required`）；`:133-157` `openIfSelected` 对不支持/无障碍/安全截图失败给出中英文 Toast；`:159` 返回 `supportsOmni`。
- `DuplexPanel.kt:168` 再次检查 `SDK_INT < 34` 并本地化提示。

**残余（V201-OBS-2，P3，部分修复）**
- `SkydiveBridge.kt:180-188` `prepareVoice` 仍只回传布尔 `result.success(it && s === current)`，无法区分无窗口焦点、会话失效、权限缺失、`DuplexLink` 忙/超时等原因；`DuplexLink.kt:53-70` `prepare()` 在 active 占用、userStart 异常或超时时 `finish(false)`。
- `dsh-go/app/lib/bunny/bunny_phone.dart:592-600`（全双工）失败固定显示「请授权麦克风后重新准备 / Grant microphone access and prepare again.」；`:604-612`（通用）固定显示「请检查麦克风授权后重试，或使用文字 / Check microphone access and retry, or type instead.」。
- Widget 替身证据（`v201_ui_test.dart`，en/zh，各 duplex=false/true × ok=false/true）确认当前文案；静态 `V201-OBS-2` 记录；真机验证见小米 14 Case 12。
- 复现：已授予麦克风权限但悬停/切到后台使 `activity.hasWindowFocus()` 为 false，或已有活动全双工会话，点击「准备全双工（不开麦、不连接）」→ 仍提示授权麦克风。建议回传结构化失败码或中性提示（如「准备失败，请返回 Bunny 并确认授权后重试」）。严重度 P3（文案误导，无数据/安全损失）。

---

<a id="v201-obs-1"></a>
## V201-OBS-1 · P3：D5 残余 — SkyWindow/SkyPresentation 原生共享悬浮窗文案仍硬编码中文

**证据强度**：静态（`static-contract-audit` 检查项 + finding V201-OBS-1）；真机/中英文界面视觉**未测**。

**位置（基线行号）**
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkyWindow.kt`：`:106` `hint = "输入指令"`；`:139-161` 状态/收起/暂停/结束/模型/按住说话/发送标签；`:303-336` 提交提示与回执文案；`:419-430` 「暂停/继续/等待/核对」；`:515-535` issue 映射（`select_model`/`phone_busy`/`phone_outcome_unknown`/`expired` 等）；`:721` 上滑提示；`:624-716` 语音识别提示；`:506` 允许一次/拒绝。
- `SkyPresentation.kt:7-9,51-56` `BLOCKED("应用已禁止")`、`PROTECTED("系统保护")`、`UNAVAILABLE("页面不可用")` 及标题「操作结果未知，请手动检查，勿重复执行」「动作已暂停」等。
- `SkyWindow.kt` 与 `SkyPresentation.kt` 无任何 `locales/language/Locale` 分支；`DuplexPanel.kt` 与 `DuplexPlugin.kt` 已有 `t(zh,en)`，因此英文系统下共享头部（结束/暂停/收起/输入指令/状态）与面板英文并存，界面混杂。
- 静态统计：`SkyWindow.kt` 约 60+ 行含中文字面量。
- 影响：仅界面语言一致性/英文用户体验；不影响安全拒绝逻辑。严重度 P3（观察项）。
- 复现：系统/应用语言切为 English，打开 Skydive 悬浮窗（普通或全双工），查看输入提示、按住说话/发送、「结束」「暂停」「收起」按钮与状态标题仍为中文；全双工面板内部按钮为英文。真机步骤见小米 14 Case 15。

---

## 旧 `qa/v20-overlay` 原样复跑失败归因（非产品回退）

原分支 `qa/v20-overlay` @ `6f9b3627d316f30e1910d51c400d32429d539ed6` 的测试文件**原样**解包到一次性工作树 `/workspace/v20.1/old-qa-run`（HEAD = `f41959f...` V20.1 源码），按旧 `run-all.mjs` 原样执行；未改任何旧断言或旧脚本。旧 JSON 摘要中的 `baseline: 4b134...` 是旧工具的硬编码元数据；实际受测源码 HEAD 为 `f41959fea4b49da24f984f4b218720ab4ebe4d05`（已验证）。

最终复跑：`pass=6 redConfirmed=0 bad=6 skipped=0`（`evidence/old-qa-run-all.json`）：

| 旧子项 | 结果 | 归因（均为旧工具/旧断言与新源码不匹配） |
|---|---|---|
| static Android contract audit（9/13，0 findings） | FAIL | 4 项旧正则匹配旧格式/旧硬编码：`blocked_host_enforcement` 现走 `BunnyPhoneHost.kt:37` `PackageClassification().eligible(...)` 与 `:200`；`mode_switch_host` 现 `DuplexPlugin.kt:133` 先查 `SDK_INT>=34` 且 `DuplexState.kt:55` 文案/结构变化；`mode_switch_ui_copy` 现 `bunny_duplex.dart:158-163` 使用 `_t(zh,en)`；`mute_uploads_silence_and_controls` 现 `DuplexPanel.kt:89` 使用 `button(t("麦克风","Microphone"))`。旧 finding 正则不再匹配新源码故 0 findings，不代表 D4/D5 已消失（见上）。 |
| node control-idle-fresh / control-pause-safety / control-target-mismatch | PASS ×3 | 真实 Node 对照通过 |
| node red idle-return tests | RED_NOT_REPRODUCED | D1 已修复（旧红测退出 0） |
| kotlin SkyLogicCheck | PASS | 648 几何 + 状态断言通过 |
| kotlin DuplexLogicCheck compile | FAIL | 旧 harness 只编译 `DuplexState.kt`，新源码 `DuplexState.kt:295` 引用 `SkyFence` 需要 `SkyState.kt`；非产品缺陷，由新 `DuplexV201Check` 同时编译两文件替代 |
| flutter required bunny_v20_navigation_test.dart | PASS | +1 |
| flutter existing V20 suites（6 文件） | PASS | 26 项 |
| flutter V20 controls（restore + UI contracts） | FAIL | `contract_ui_test.dart:166,209` 在默认英文 locale 期望旧硬编码中文（「交互模式/通用模式/全双工模式」及中文重试文案），V20.1 `bunny_duplex.dart:141-158` 已本地化；新 `v201_ui_test.dart` 中英文分别覆盖 |
| flutter red input-switch | RED_NOT_REPRODUCED | D2 已修复（旧红测退出 0） |
| flutter red resume-close | RED_NOT_REPRODUCED | D3 已修复（旧红测退出 0） |

首次旧套件尝试（`evidence/old-qa-run-all-first-attempt.json`）为 `pass=5 bad=7`，原因仅为宿主 `kotlinc` 包装器未传 `-kotlin-home` 导致 Kotlin 标准库不可见（`SkyLogicCheck` 编译失败）；修正宿主工具链后得到上表最终结果，未改动任何旧测试。
