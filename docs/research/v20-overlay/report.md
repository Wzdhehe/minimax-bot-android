<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20 悬浮窗与交互独立验收报告

## 1. 基线与范围

- 仓库：`Wzdhehe/minimax-bot-android`；抓取 `origin fix/v20-combined` 后固定提交 `4b134ef767213cacb4653da50a7cc73b0f93538f`（`Integrate V20 Skydive controls, foreground policy and cross-app navigation [skip ci]`）。
- 独立工作树：`D:\mbotapp-qa-v20-overlay`；分支 `qa/v20-overlay`；HEAD 与固定提交一致。主工作树 `D:\mbotapp` 的未提交改动未触碰。
- 只新增本目录 `docs/research/v20-overlay/` 与 `dsh-go/tooling/bunny-reliability/v20-overlay/`；未修改产品源码、原测试、`pubspec.lock`、CI 或签名。
- 证据强度约定：
  - **实测（宿主）**：在 Windows 宿主运行真实产品模块/真实组件并输入合成数据；不代表 Android 设备行为。
  - **替身**：运行真实控制器或 Flutter Widget，外部边界（原生 MethodChannel、Node 协议、设备媒体端口）用最小合成替身替换。
  - **静态**：只读源码/正则契约核对，不执行 Android 运行时。
  - **未测**：本次未执行，不能用其他项替代。
- 无真实账号、密钥、私人内容、付费服务；未连接手机或模拟器；未构建 APK。

## 2. 环境

| 项 | 值 |
|---|---|
| 宿主 | Windows 10.0.26300 x64（win32），PowerShell |
| Node | v24.14.0 |
| Flutter / Dart | 3.47.9 stable（`c197ca5199`）/ Dart 3.13.7；`D:\toolchains\flutter\bin\flutter.bat` |
| 测试字体 | `DSH_TEST_FONT_DIR=D:\toolchains\test-fonts` |
| Kotlin / JVM | kotlinc-jvm 2.1.21；OpenJDK 17.0.10 LTS |
| Android 编译类路径 | `D:\android-sdk\platforms\android-35\android.jar`（供 JVM 编译真实 Kotlin 源；不运行 Android） |
| 依赖缓存 | `PUB_CACHE=D:\android-setup\pub-cache`；共享 Node 依赖在 `D:\mbotapp\dsh-go\tooling\mobile-runtime-bundle\node_modules`（junction 临时链接，结束移除） |

工具链、依赖缓存与临时编译目录均尽量置于 D 盘；最终只有两个新增目录进入版本控制。

## 3. 准确命令与执行结果

### 3.1 一键独立验证（最终证据命令）

```powershell
node D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\run-all.mjs
```

退出码 0，摘要 `pass=9 redConfirmed=3 bad=0 skipped=0`。各子项（完整命令/输出尾部/cwd/耗时在 [evidence/run-all.json](evidence/run-all.json)）：

| 子项 | 类型 | 结果 |
|---|---|---|
| static Android contract audit（13/13 + 2 findings） | 静态 | PASS |
| node control-idle-fresh | 实测（真实 Node） | PASS |
| node control-pause-safety | 实测（真实 Node） | PASS |
| node control-target-mismatch | 实测（真实 Node） | PASS |
| node red-idle-return（2 项） | 实测（真实 Node，红测） | RED_CONFIRMED |
| kotlin SkyLogicCheck（648 几何 + 状态/手势/字幕/安全） | 实测（JVM 产品逻辑） | PASS |
| kotlin DuplexLogicCheck（控件/静音/扬声器/字幕） | 实测（JVM + FakePort 替身端口） | PASS |
| flutter required bunny_v20_navigation_test.dart | 实测（Flutter host） | PASS |
| flutter existing V20 suites（6 文件，Preview/W10 wiring） | 实测（Flutter host） | PASS（26 项） |
| flutter V20 controls（restore + UI contracts，6 项） | 替身（真实 Widget/控制器） | PASS |
| flutter red input-switch | 替身（Flutter 控制器，红测） | RED_CONFIRMED |
| flutter red resume-close | 替身（Flutter 控制器，红测） | RED_CONFIRMED |

### 3.2 必跑 Flutter 测试单跑命令

```powershell
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 test/bots/bunny_v20_navigation_test.dart
```

结果：`+1: All tests passed!`，输出 `Dart ordinary navigation: scoped switch, refusal, late and duplicate replies passed`。

### 3.3 存量 6 套件

```powershell
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 `
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true `
  test/bots/bunny_overlay_test.dart test/bots/bunny_phone_test.dart test/bots/bunny_duplex_test.dart `
  test/bots/bunny_skydive_test.dart test/bots/bunny_skydive_scope_test.dart test/bots/bunny_v20_navigation_test.dart
```

结果 `+26: All tests passed!`。这 26 项只用于确认既有基线没有回归，不作为本次独立红测/对照的替代。红测与各 Kotlin/Flutter 独立 harness 的命令与依赖见 [工具 README](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md) 与 [缺陷清单](defects.md)。

## 4. 分项验收详情

### 4.1 必跑与存量套件

- `bunny_v20_navigation_test.dart` PASS（1 项，见上）。
- `bunny_overlay/phone/duplex/skydive/skydive_scope/v20_navigation` 6 文件共 26 项 PASS（Preview + V10 wiring defines）；这是**现有测试**，不是本次新增验收。
- 本次新增可独立执行测试：Node 3 对照 + 1 红测（2 子项）、Kotlin 2 个 JVM 校验、Flutter 2 对照文件（6 项）+ 2 红测；全部由 `run-all.mjs` 一次执行。

### 4.2 无目标开窗、禁止应用搜索/开关、系统保护

- **无目标开窗（替身 + 静态）**：`flutter/contract_ui_test.dart` 第 1 项用真实 `BunnySkyLaunch` + 假 MethodChannel 返回 `enabled:true, connected:true, overlayOpen:false` 且 `permitted:[]`；断言渲染“Open overlay”、无“Choose one app/Allowed app”文案、不调用 `settings`（不要求选目标）、文案“Opening keeps the microphone off…”与“Blocked apps and protected screens are off limits…”，点击 `sky.launch.open` 仅触发一次 `open`、`phoneState` 被调用两次。静态审计进一步核对 `bunny_phone.dart:238,580`、`SkydiveBridge.kt:126`、`BunnyPhoneHost.kt:230` 与 `openWindow` 无 `permitted` 限制（13/13 项中的 `open_without_target`、`launch_copy_no_selection_promise`）。
- **禁止应用搜索与开关（替身 + 静态）**：`contract_ui_test.dart` 第 2 项驱动真实 `BunnyPluginsPage(embedded:true)` → `phone.restrictions`；模拟 3 个应用（普通、已拉黑、锁定）。断言分组“Blocked by you · 1 / Always blocked · 1 / Other apps · 1”；锁定行 `phone.locked.qa.locked` 存在且无 `phone.block.qa.locked`、不请求其图标；按包名“qa.blocked”和显示名“Synthetic Notes”搜索过滤正确；切换普通应用写回 `{app:'qa.safe',blocked:true}`，随后计数变“Blocked by you · 2 / Other apps · 0”，且未写锁定应用。静态审计核对 `bunny_phone.dart:419,464`、`BunnyPhoneHost.kt:178` 与宿主端 `skyEligible/skydive` 黑名单公式（`blocked_host_enforcement` 等）。
- **系统保护（Kotlin JVM 产品逻辑 + 静态）**：`SkyLogicCheck.kt` 调用真实 `PhoneSafety` 与 `ProtectedPages`：ICBC/Settings/含“Bank”标签/保护启动器标签均拒绝，普通合成应用允许；中英文验证码/密码提示受保护、纯数字与 `sk-qa-synthetic` 敏感值识别；`com.miui.securitycenter`、设置“无障碍/开发者选项”受保护，而普通 Wi-Fi 设置页不升级为包级保护；输出 `captions+safety passed`。静态审计核对普通模式与全双工共用保护入口（`PhoneSafety.kt:9`、`ProtectedPages.kt:21`、`SkydiveBridge.kt:393`）。注意：这些是宿主 JVM 合成断言，不是 Android 系统实际窗口识别测试。

### 4.3 普通模式与全双工切换

- **替身 Widget 测试（2 项）**：`contract_ui_test.dart` 第 3 项断言 `BunnyDuplexSettings` 显示“交互模式/通用模式/全双工模式”，不含“赠送/签到”；点 `duplex.omni` 调 `enable`，正文切换为“MiniCPM-o 5.5 配置”；点 `duplex.general` 调 `general`，恢复通用正文。第 4 项让 `enable` 抛异常 `overlay_open`，断言出现“请先结束悬浮窗会话或检查配置，点按重试”且保留当前通用模式正文。
- **Kotlin JVM（替身端口）**：`DuplexLogicCheck.kt` 用真实 `DuplexState.kt` 的 `DuplexControls` + FakePort：首次启动、重复启动拒绝、静音不改播放票据、扬声器关闭吊销旧票据并拒绝旧碎片、重新开启产生新票据、approval/pause 转发、无效 scope 关闭且不再重启、端口异常关闭；输出 `duplex controls passed`。
- **静态**：审计 `DuplexPlugin.kt:97,128`、`DuplexState.kt:55`、`bunny_duplex.dart:151-153` 等模式切换接线与文案（`mode_switch_host`、`mode_switch_ui_copy`）。
- **未测**：真实全双工引擎启动/连接、开始 30 秒窗口、MiniCPM 配置实际保存/校验、音频/视频链路、真机模式切换后的重建行为。

### 4.4 键盘与横屏

- `SkyLogicCheck.kt` 对真实 `SkyBounds.place` 进行 648 组纯几何输入：density∈{1,2,3}、高度∈{140,220,300,360,420,780}、offset∈{0,48,72}、caption∈{0,40,112}、y∈{-999,0,60,9999}；断言窗口在安全边界内、字幕不越界且不与控制窗重叠、可录音时上滑手势不会滑入系统边缘。另加横屏 844×300 与极矮 640×130（`!canRecord` 且仍在边界内）。静态审计核对 API 30+ `WindowInsets` 合并 systemBars/displayCutout/systemGestures/ime（`SkyWindow.kt:815,875`）与 `BunnyPhoneService.kt:73`。
- **未测**：小米 14 真实 IME 弹出/收起动画、旋转、分屏/折叠、字体缩放、真实刘海/手势边距与渲染测量；步骤见 [小米 14 真机验收步骤](xiaomi14-acceptance.md)。

### 4.5 上滑取消

- `SkyLogicCheck.kt` 调用真实 `SkySlide(64, 8)`：63px 未达阈值、64px 触发取消、8px 迟滞保持取消再恢复、其他 pointerId 返回 null、第二次上滑再次取消；调用真实 `SkyFence`：未 render 禁止 begin、忙时 pause/resume 未确认、handoff 忙时返回 unknown、跨 run 授权一次性/重复拒绝、退休 run 不可重新 render、暂停后 handoff stale。输出 `swipe+fence passed`。
- 静态审计核对 `SkyWindow.kt:747,751` 的 `touch()` 上滑取消路径与 `SkyState.kt:124` 阈值定义，以及“松开发送，上滑取消/松手取消”提示。
- **未测**：真实手指事件、系统多指中断、悬浮窗触摸坐标系与 Android 手势冲突；步骤见真机文档 Case 5。

### 4.6 字幕

- `SkyLogicCheck.kt` 对真实 `SkyCaptions`：首条接受、重复序号拒绝、final 后 delta 拒绝、新 replyId 复位序号、退休旧 reply 拒绝、clear 使当前 reply 退休。`DuplexLogicCheck.kt` 对真实 `DuplexCaption`：乱序缓存再按序输出、重复拒绝、大间隔拒绝、turn_eos 覆盖、eos 后拒绝、下一轮复位、负序号/旧序号拒绝、retire 后晚到丢弃、新轮恢复、含标记样字符丢弃并结束本轮、新轮恢复、4097 字符拒绝、close 后拒绝。输出 `duplex captions passed`。
- 静态审计核对 `SkyWindow.kt:54,160` 字幕附属层与 `DuplexState.kt:203` 字幕状态（`subtitle_native_contract`）。
- **未测**：真实悬浮层绘制、触摸穿透、双行分页排版、最短 3 秒与 70ms 合并、旋转/键盘压缩下的字幕真实位置（仅几何纯函数覆盖）；无模型连接时无法在设备上触发真实字幕流。

### 4.7 静音与紧急停

- `DuplexLogicCheck.kt` 验证 `DuplexControls` 静音（仅关麦克风不改播放票据与会话，可恢复）、扬声器（关闭吊销旧票据，重开新票据）、approval/pause 转发、无效作用域关闭且不可重启、FakePort 抛异常关闭并忽略后续操作。
- 静态审计核对四个紧急/停止路径：`SkyWindow.kt:140` 红色“结束”按钮（`SkydiveBridge.shutdown()`；全双工时 contentDescription 改为“结束全双工会话并关闭”）、`SkydiveBridge.kt:251`、`DuplexLink.kt:383`、`DuplexService.kt:78`；全双工静音与“连接仍可能计费”提示在 `DuplexPanel.kt:67,105,122`、`DuplexState.kt:174`、`NativeMedia.kt:94`。
- **未测**：真实麦克风采集/静音是否持续上传静音帧、扬声器本机播放、音频焦点/来电打断、真实紧急停按钮在途动作处置；含“连接可能计费”文案不意味着本次发生了任何计费（未连接模型）。

### 4.8 空闲进入黑名单后返回（D1 P1）

见 [defects.md · D1](defects.md#d1-p1)。要点：

- 真实 Node 模块两子项红测均确认：完成后暂停→回允许应用→continue 仍为 `paused` 且 `hasApproval=true`（`approvalTargetId='qa:return'`，问题为旧 goal observe）；空闲切允许应用直接得到 `targetId='qa:second-page'` 的旧 goal observe 审批。
- 新会话无 goal 对照通过（`ready`、无审批、0 次模型请求），说明空闲语义在“有旧 goal”时退化。
- 属宿主 Node 状态机实测（合成 fixture）；小米真机黑名单/系统窗口切换路径未测，步骤见真机 Case 10。

### 4.9 执行中暂停再继续（D3 P2）

见 [defects.md · D3](defects.md#d3-p2)。三层证据：

1. 真实 Node `control-pause-safety` PASS：在途 step 暂停后 `unknown=1`、resume 抛 `expired` 且不新增模型请求——**安全契约正确**。
2. 真实 Kotlin `SkyPresentation`（SkyLogicCheck）通过：允许应用返回后 `canResume=true`，且 `SkyWindow.pause.isEnabled` 在 `owner.paused&&canResume` 时启用。
3. 真实 Flutter 控制器红测确认：`resume` 被拒绝（`expired`）后 `event()` catch 调用 `close()`，关闭原生窗口与会话（`nativeCloseCalls=1, nodeClosed=true, nodeCalls=[open,pause,foreground,resume,close]`）。
- 结论：Node 不应放宽；应修复 UI 使“继续”在 attempted 未确定时不可用/提示重新观察，并让控制器保留会话与状态。真机未测。

### 4.10 输入中切换（D2 P1）

见 [defects.md · D2](defects.md#d2-p1)。要点：

- 真实 Flutter 控制器 + 替身边界：目标 A 会话、编辑草稿中切允许应用 B，`foregroundChanged` 因原生 `proof` 在 editing 时 `ready:false` 而失败返回，未发送 Node `foreground`；随后提交只带 B targetId 的 `input`，Node 目标不一致 `close()`，控制器 catch 关窗；原生 `SkyWindow.submit` 在 emit 后立即清空草稿 → 事实 `foregroundOpsBeforeSubmit:[], inputTargets:[qa:1,qa:2], nativeCloseCalls:1, nodeClosed:true`。
- 真实 Node 对照（`control-target-mismatch`）确认：首条 input 记录 A 后，后续不同 target 的 input 确实抛 `target_required` 并关闭会话、`watch` `expired`；替身不是伪造失败。
- Android 侧 editing proof 返回与草稿清空为静态源码；真机未测。

### 4.11 恢复后模型列表与草稿状态

- **正常路径（替身）**：`flutter/control_restore_test.dart` 2 项 PASS。
  - 第 1 项：open 后 render 携带 1 个合成模型、标签 `QA Synthetic Model`、`draft:null`；pause 返回不含 models/selection 的快照后 resume 仍通过；最终 render 仍含 1 个模型、选中项 `{providerId:'qa-synthetic', modelId:'qa-model'}`、标签不变、`draft:null`、`native.closes=0`；暂停中 `configure` 改选带 `effort:'none'` 后 render 的 selection 更新，controller 仍只传基础 `modelLabel`（原生再拼 effort），`draft:null`。
  - 第 2 项：非编辑状态下切应用，控制器向 Node 发送 `foreground`（targetId `qa:2`、app B、pageId page-2），随后 submit 成功、无关闭。
- **原生草稿所有权（静态）**：`SkyWindow.kt` 的 `render`/`focus(false)` 不主动清草稿，只有 `submit()`（`:314-315`）在 emit 后立即清空。因此失败路径 D2（Node 拒绝/关闭）与 D3（resume 拒绝→控制器关窗）确实会丢草稿；正常 pause/foreground/resume/切模型路径不会由控制器重置草稿。
- **未测**：Android 真机上模型菜单的实际渲染、原生草稿在旋转/收起展开/后台返回中的保留、真实 provider 模型目录；步骤见真机 Case 11。无模型配置时界面应显示“等待模型设置”，不虚构选项（静态/现有一致）。

### 4.12 Android 实际生效逻辑与界面文案（静态）

- 静态审计 `static/check-android-contract.mjs` 共 13 项，全部 PASS（详见 [static-contract.json](evidence/static-contract.json) 与 [README](README.md) 状态表）：open_without_target、launch_copy_no_selection_promise、blocked_list_search_and_toggle、blocked_host_enforcement、system_protection_and_copy、mode_switch_host、mode_switch_ui_copy、keyboard_landscape_layout、swipe_up_cancel、subtitle_native_contract、mute_uploads_silence_and_controls、emergency_stop_contract、manifest_wiring。
- 2 个静态 finding：
  - **D4 P2 STATIC-V20-API34**：`DuplexService.kt:80` 要求 `SDK_INT>=34`；`build.gradle.kts:73 minSdk=26`；`bunny_duplex.dart:152` 无条件提供全双工；`bunny_phone.dart:600` 失败仅提示授权麦克风。详见 [defects.md · D4](defects.md#d4-p2)。
  - **D5 P3 STATIC-V20-L10N**：`bunny_duplex.dart:150-153,157-158,308`、`DuplexPanel.kt:65,67,72,105,111-126,136-152` 等硬编码中文；`SkyWindow.kt` 悬浮窗按钮/提示亦多为中文；`bunny_phone.dart` 多数使用 `t(zh,en)`。详见 [defects.md · D5](defects.md#d5-p3)。
- 结论仅限静态源码；未运行 Android 系统上的无障碍服务、悬浮窗权限、包可见性、系统保护窗口、真实界面文案。**Android 实际生效**仍需真机按 [xiaomi14-acceptance.md](xiaomi14-acceptance.md) 验证。

## 5. 未测与边界

以下项本报告**没有执行**，不计入通过：

- 完整 Gradle 构建、APK 打包/安装/签名、CI 工作流；本次未生成 APK。
- Android 真机或模拟器：AccessibilityService 连接与事件、`TYPE_ACCESSIBILITY_OVERLAY` 悬浮窗实际显示、WindowInsets/IME/旋转/字体缩放、真实触摸注入、上滑取消、多指中断、刘海/手势边距。
- 真实麦克风/扬声器/录音上传/静音静音帧、音频焦点与来电打断、MediaProjection/截图授权窗口、OCR/ML Kit、全双工引擎真实连接、模型目录与真实流式回复、付费调用（未发生）。
- HyperOS 后台拉起、省电策略、跨应用切换稳定性、功耗/帧率/性能。
- 真机账号隔离、锁屏/断线/权限撤销与系统保护页面的实际行为（仅静态/JVM/Flutter 替身覆盖部分逻辑）。
- 设备上的多语言切换（D5 仅静态观察）。
- 宿主结果（Flutter test / Node / Kotlin JVM / 静态）不能替代上述真机与整包验证。

## 6. 过程说明与清理

- 初始为离线准备依赖曾试跑 `flutter pub get --offline`，它改写了 `pubspec.lock`（`test_api 0.7.14→0.7.12`）并重新生成本地化文件；随即用 `git checkout --` 还原，之后全程使用既有 `.dart_tool/package_config.json` 与 `--no-pub`。最终锁文件/产品文件无差异。
- 共享 Node 依赖通过临时 junction 提供，`run-all.mjs` 每次运行结束删除；已确认最终 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 不存在。
- 临时红测（旧 `red-pause-resume.test.mjs`）、早期探针 `_probe_test.dart`、D 盘 Kotlin 临时编译目录（`D:\temp\v20-overlay-*`）、此前脚本路径解析错误产生的 `D:\docs`、`D:\dsh-go` 均已移入回收站并复核不存在。
- `git status --short` 最终仅显示 `?? docs/research/v20-overlay/` 与 `?? dsh-go/tooling/bunny-reliability/v20-overlay/`；仅这两个目录被提交（提交信息含 `[skip ci]`），分支 `qa/v20-overlay` 推送并核对远端 SHA（见交付回复）。

## 7. 交付索引

- [README.md](README.md) — 状态表、环境、准确命令、脱敏声明
- [defects.md](defects.md) — D1–D5 路径/行号/复现/严重度/修复方向与“已核实正常”
- [xiaomi14-acceptance.md](xiaomi14-acceptance.md) — 小米 14 真机验收步骤与记录模板
- [evidence/run-all.json](evidence/run-all.json)、[evidence/static-contract.json](evidence/static-contract.json) — 脱敏证据
- [工具目录 README](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md) — 可执行红测/对照/harness 与单独命令
