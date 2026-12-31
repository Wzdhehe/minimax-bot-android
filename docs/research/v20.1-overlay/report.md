<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20.1 悬浮窗与交互独立验收报告（MCode 03）

## 1. 基线与范围

- 仓库：`Wzdhehe/minimax-bot-android`；获取 `fix/v20.1-combined` 并固定提交 `f41959fea4b49da24f984f4b218720ab4ebe4d05`（`git rev-parse HEAD` 核对）。
- 独立工作树：`/workspace/v20.1/overlay`，分支 `qa/v20.1-overlay`，HEAD 即上述固定提交；未使用旧版或其他提交替代。
- 已读 `AGENTS.md`、`dsh-go/AGENTS.md`、`docs/HANDOFF.md` 及 V20.1 自带说明 `docs/qa/v20.1-{native-policy,skydive-state,duplex-safety}.md`。
- 仅新增两个允许目录：`docs/research/v20.1-overlay/` 与 `dsh-go/tooling/bunny-reliability/v20.1-overlay/`；未修改产品源码、原测试、依赖锁、CI 或签名。工作树仅临时链接离线 `node_modules`（提交前移除）。
- 证据强度约定：
  - **实测（宿主）**：Linux 宿主运行真实产品模块/真实组件（Node 真实 `bunny-skydive.mjs`、JVM 真实 Kotlin 源）并输入合成数据；**不代表** Android 运行时/真机结果。
  - **替身**：运行真实 Flutter 控制器或真实 Widget，外部边界（MethodChannel/Node 协议/媒体端口）用最小合成替身替换。
  - **静态**：只读源码/正则契约核对，不执行 Android 运行时。
  - **未测**：本次未执行（真机/模拟器/APK 构建/真实账号/真实麦克风与网络），见 [xiaomi14-acceptance.md](xiaomi14-acceptance.md)。
- 无真实账号、密钥、私人内容、付费服务；未连接手机/模拟器，未构建或发布 APK。

## 2. 环境

| 项 | 值 |
|---|---|
| 宿主 | Linux 5.10.134 x86_64 / Debian GNU/Linux 12 (bookworm) |
| Node | v22.19.0（`/usr/local/bin/node`） |
| Flutter / Dart | Flutter 3.50.4 stable（`fd84ba6db8`）/ Dart 3.14.4；`/workspace/.tools/flutter/bin/flutter` |
| 测试字体 | `DSH_TEST_FONT_DIR=/workspace/.tools/fonts`；`PUB_CACHE=/workspace/.tools/pub-cache` |
| Kotlin / JVM | kotlinc-jvm 2.1.21；OpenJDK 21.0.5 LTS（Zulu） |
| Android 编译类路径 | `/workspace/.v18-tools/libs/android-all.jar`（仅用于宿主 JVM 编译/运行真实 Kotlin 源；未运行 Android） |
| 离线 Node 依赖 | `/workspace/v20.1/npm-test/node_modules`（由 `mobile-runtime-bundle/package-lock.json` 离线 `npm ci` 得到；运行后移除临时链接） |
| 临时工具/证据 | `/workspace/v20.1/old-qa-extract`（旧 QA 23 文件解包）、`/workspace/v20.1/old-qa-run`（一次性运行树，HEAD 同为 `f41959f`）、`/workspace/v20.1/old-qa-evidence2` |

## 3. 旧 `qa/v20-overlay` 原样复跑

- 原分支 `qa/v20-overlay` @ `6f9b3627d316f30e1910d51c400d32429d539ed6`（23 个 QA/文档文件原样解包到临时目录，未改任何断言/脚本）。
- 运行方式：在一次性工作树 `/workspace/v20.1/old-qa-run` 中，把原 QA 文件放回原相对路径，产品源码 HEAD 为 V20.1 `f41959fea4b49da24f984f4b218720ab4ebe4d05`；按旧 `run-all.mjs` 原样执行。注意旧工具输出的 `baseline` 字段硬编码为旧值 `4b134ef767213cacb4653da50a7cc73b0f93538f`，**实际受测源码**已用 `git rev-parse HEAD` 核对为 `f41959fea4b49da24f984f4b218720ab4ebe4d05`。

准确命令：

```bash
cd /workspace/v20.1/old-qa-run
FLUTTER_BIN=/workspace/.tools/flutter/bin/flutter \
PUB_CACHE=/workspace/.tools/pub-cache \
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
KOTLINC=/workspace/v20.1/toolchain/bin/kotlinc \
ANDROID_JAR=/workspace/.v18-tools/libs/android-all.jar \
JAVA_BIN=/workspace/.v18-tools/jdk/bin/java \
MBOT_NODE_MODULES=/workspace/v20.1/npm-test/node_modules \
node dsh-go/tooling/bunny-reliability/v20-overlay/run-all.mjs \
  --evidence-dir=/workspace/v20.1/old-qa-evidence2
```

结果（`evidence/old-qa-run-all.json`）：`pass=6 redConfirmed=0 bad=6 skipped=0`（`exit 0` 是旧脚本自身汇总退出）。

| 旧子项 | 结果 | 说明 |
|---|---|---|
| static Android contract audit | FAIL（9/13，0 findings） | 4 项旧正则与新源码格式/本地化不匹配：`blocked_host_enforcement`（`BunnyPhoneHost.kt:37,200`）、`mode_switch_host`（`DuplexPlugin.kt:133`/`DuplexState.kt:55` 等）、`mode_switch_ui_copy`（`bunny_duplex.dart:158-163` 已本地化）、`mute_uploads_silence_and_controls`（`DuplexPanel.kt:89` 改为 `button(t("麦克风","Microphone"))`）。旧 finding 正则不再匹配，不代表 D4/D5 消失。 |
| node node/control-idle-fresh.test.mjs | PASS | 真实 Node 对照通过 |
| node node/control-pause-safety.test.mjs | PASS | 真实 Node 对照通过 |
| node node/control-target-mismatch.test.mjs | PASS | 真实 Node 对照通过 |
| node red idle-return tests | RED_NOT_REPRODUCED（exit 0） | D1 旧红测已转绿，2 项通过 |
| kotlin SkyLogicCheck | PASS | 648 几何 + 状态断言通过 |
| kotlin DuplexLogicCheck compile | FAIL（exit 1） | 旧 harness 只编译 `DuplexState.kt`；新源码 `DuplexState.kt:295` 引用 `SkyFence`，缺 `SkyState.kt`，非产品缺陷；新 `DuplexV201Check` 同时编译两文件替代 |
| flutter required bunny_v20_navigation_test.dart | PASS | `+1: All tests passed!`，输出 `Dart ordinary navigation: scoped switch, refusal, late and duplicate replies passed` |
| flutter existing V20 suites（6 文件，Preview/W10 wiring） | PASS | 26 项 |
| flutter V20 controls（restore + UI contracts） | FAIL | `contract_ui_test.dart:166,209` 在默认英文 locale 期望旧硬编码中文（「交互模式/通用模式/全双工模式」、中文重试文案）；V20.1 `bunny_duplex.dart:141-174` 改为 `_t` 本地化，由新 `v201_ui_test.dart` 中英文分别覆盖 |
| flutter red input-switch test | RED_NOT_REPRODUCED（exit 0） | D2 旧红测已转绿 |
| flutter red resume-close test | RED_NOT_REPRODUCED（exit 0） | D3 旧红测已转绿 |

旧红测两条命令由旧 `run-all.mjs` 逐文件原样执行（`cwd=/workspace/v20.1/old-qa-run/dsh-go/app`；完整命令/输出见 `evidence/old-qa-run-all.json` 的 `results`）：

- `flutter test --no-pub -r expanded --concurrency=1 ../tooling/bunny-reliability/v20-overlay/flutter/red_input_switch_test.dart` → exit 0，`RED_NOT_REPRODUCED`，输出 `+1: All tests passed!`。
- `flutter test --no-pub -r expanded --concurrency=1 ../tooling/bunny-reliability/v20-overlay/flutter/red_resume_close_test.dart` → exit 0，`RED_NOT_REPRODUCED`，输出 `+1: All tests passed!`。

首次旧套件尝试（`evidence/old-qa-run-all-first-attempt.json`）为 `pass=5 bad=7`：宿主 `kotlinc` 包装器缺 `-kotlin-home` 导致 Kotlin 标准库不可见（`SkyLogicCheck` 编译失败）；修正包装器后得到上表结果，未改旧测试。旧红测两条命令/输出亦保存在 `evidence/old-qa-run-all.json` 的 `results` 中。

## 4. V20.1 新增独立验证

### 4.1 一键命令

```bash
cd /workspace/v20.1/overlay
FLUTTER_BIN=/workspace/.tools/flutter/bin/flutter \
PUB_CACHE=/workspace/.tools/pub-cache \
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
KOTLINC=/workspace/v20.1/toolchain/bin/kotlinc \
ANDROID_JAR=/workspace/.v18-tools/libs/android-all.jar \
JAVA_BIN=/workspace/.v18-tools/jdk/bin/java \
MBOT_NODE_MODULES=/workspace/v20.1/npm-test/node_modules \
node dsh-go/tooling/bunny-reliability/v20.1-overlay/run-all.mjs
```

结果（`evidence/run-all.json`）：**`pass=9 fail=0 skipped=0`**。

| 子项 | 类型/证据强度 | 结果 |
|---|---|---|
| static V20.1 Android contract audit | 静态（14 项 checks + 2 项残余 findings） | PASS |
| node V20.1 skydive state tests（8 项） | 实测（真实 Node 模块 + 合成 fixture） | PASS |
| kotlin SkyV201Check | 实测（JVM 真实 `SkyState/SkyPresentation/PhoneSafety/ProtectedPages/UiTree`） | PASS |
| kotlin DuplexV201Check | 实测（JVM 真实 `DuplexState.kt` + `SkyState.kt` + 合成端口） | PASS |
| flutter required `bunny_v20_navigation_test.dart` | Flutter host | PASS |
| flutter existing V20 suites（6 文件） | Flutter host（Preview/W10 wiring） | PASS（26 项） |
| flutter V20.1 controller（5 项） | 替身（真实 `BunnySkydiveController` + 合成协议 2 端口） | PASS |
| flutter V20.1 duplex emergency stop（2 项） | 替身（真实 `BunnyDuplex` agent） | PASS |
| flutter V20.1 localized UI（18 项，en/zh） | 替身（真实 Widget + 合成 MethodChannel） | PASS |

### 4.2 逐项行为覆盖（按用户要求）

| 要求 | 证据与结果 | 证据强度 | 真机 |
|---|---|---|---|
| 无选择目标直接开窗 | `v201_ui_test.dart` en/zh 2 项：`ready = enabled && connected`，不出现 Choose one app/Allowed app，按钮直接调用 `open`，说明文案匹配；静态 `open_without_target`/`launch_copy_no_selection_promise` | 替身 + 静态 | 未测（Case 1） |
| 禁止应用搜索与开关 | `v201_ui_test.dart` en/zh：按包名/显示名过滤、普通应用开关写 `phoneBlock` 且计数更新、锁定行无开关且不请求 icon；静态 `blocked_list_search_and_toggle`/`blocked_host_enforcement`（`classification.eligible`、`require(if deny supported else in current)`、锁定逻辑） | 替身 + 静态 | 未测（Case 2） |
| 系统保护 | Widget 分组 en/zh「系统保护 · 不可关闭/Always blocked」+ 提示；`SkyV201Check` 验证 `PhoneSafety.allowed/protected/sensitiveValue`、`ProtectedPages`（MIUI 安全中心/设置无障碍/开发者选项）；静态 `system_protection_and_copy` | JVM 实测 + 替身 + 静态 | 未测（Case 2/3） |
| 普通模式 ↔ 全双工切换 | `v201_ui_test.dart` en/zh：互斥切换 enable/general、文案、失败重试、`supportsOmni==false` 禁用选项与保存按钮、Android 14 要求文案；静态 `mode_switch_host_gate`/`mode_switch_ui_copy_localized`（`DuplexPlugin` SDK≥34 门禁 + `DuplexPanel` 提示） | 替身 + 静态 | 未测（Case 3） |
| 中英文 locale 模式切换及重试文案 | `v201_ui_test.dart` en + zh 各 mode switch 与 failed-switch retry（含点击重试触发 `read`、保持通用模式） | 替身 | 未测（Case 3/15） |
| 键盘与横屏 | 静态 `keyboard_landscape_layout`（`SOFT_INPUT_ADJUST_NOTHING`、IME/挖孔 insets、空间不足收键盘、面板 maxHeight、`onConfigurationChanged → reconfigure`）；宿主无 Android 运行时，实际布局未执行 | 静态 | 未测（Case 4） |
| 上滑取消 | `SkyV201Check` 几何 648 组合 + `SkySlide` 阈值/滞回；静态 `swipe_up_cancel`（64dp/16dp、`input?.up(outside...)`、`SkyInput.abort` 发 `voiceCancelled`）；`SkyVoice` 语音端口未在宿主运行 | JVM 实测 + 静态 | 未测（Case 5） |
| 字幕 | `SkyV201Check` `SkyCaptions`；`DuplexV201Check` `DuplexCaption`（乱序缓冲/重复/过期/retire/closed/危险字符/超长）；静态 `subtitle_native_contract`（两行白字黑底、被动不可触摸、面板 retire） | JVM 实测 + 静态 | 未测（Case 6） |
| 静音与紧急停止 | `DuplexV201Check` `DuplexControls`（静音转发 false、播放 ticket 失效与重建、异常关闭、终态/失败码）；`v201_duplex_test.dart` 2 项（`stop` 调 native `emergencyStop` + `close`、停止后 `forward` 返回 closed、幂等；native 失败仍派发 close）；静态 `mute_uploads_silence_and_controls`（`NativeMedia` fill(0)/stop/unit，文案 en/zh）、`emergency_stop_and_resume_contract` | JVM 实测 + 替身 + 静态 | 未测（Case 7） |
| 空闲进入黑名单后返回（D1） | Node 8 项实测（完成任务后 ready/idle、无审批、0 模型请求；空闲切允许应用无观察 offer；仅待审批 offer 暂停继续回 idle）；`v201_controller_test.dart` D1；旧 `red-idle-return` 原样 `RED_NOT_REPRODUCED`；静态 `node_state_v201` | 实测（真实 Node）+ 替身 + 静态 | 未测（Case 8） |
| 执行中暂停再继续（D3） | Node 实测（attempted 暂停后 taskState unknown、unknown=1、issue phone_outcome_unknown，resume `accepted:false rejection:phone_outcome_unknown` 且不重放）；`SkyV201Check` presentation uncertainty/canResume；`v201_controller_test.dart` D3（不关窗、保留 2 模型/选择/issue、仍可切换模型）；旧 `red-resume-close` 原样 `RED_NOT_REPRODUCED` | 实测 + JVM + 替身 + 静态 | 未测（Case 9） |
| 输入中切换（D2） | `v201_controller_test.dart` D2（编辑中仅 `invalidateOnly`，发送前 `foreground(beforeInput)` 再 `input(B)`，会话不关、缺 targetId/重复 commandId 拒绝）；Node 实测目标错配带内拒绝不关窗、`invalidateOnly` 行为；`SkyV201Check` `SkyDraft` 生命周期；静态 `protocol2_and_draft_receipts`（原生草稿仅在匹配 accepted 回执后清空）；旧 `red-input-switch` 原样 `RED_NOT_REPRODUCED` | 实测 + JVM + 替身 + 静态 | 未测（Case 10） |
| 普通模式跨应用草稿确认 | 同上 D2；静态 `SkydiveBridge` submit 带 targetId/commandId + `matches && ack.commandId==id && accepted==true` 才清草稿；原生 EditText 队列未在宿主运行 | 替身 + 静态 | 未测（Case 10） |
| 恢复后模型列表与草稿状态 | `v201_controller_test.dart` D3：拒绝继续后渲染仍含 2 个模型、当前选择，随后 select 成功更新；D2 渲染 `draft:null` 由原生持有；静态 `SkyWindow.render` 重建模型 choices 且不清草稿 | 替身 + 静态 | 未测（Case 11） |
| 迟到回执 | `v201_controller_test.dart` receipts：错误 commandId 不接受且不重放，新 commandId 正常接受一次；resume 错误 order 不接受；Node 实测重复 commandId 返回 expired；JVM `SkyDraft` 错误 id 忽略、编辑后迟到 ack 仅清 pending；`DuplexAction` 迟到回调不解锁下一动作 | 实测 + JVM + 替身 | 未测（Case 11） |
| 完成任务不复活 | Node 实测 + `v201_controller_test.dart` D1（切换允许应用/暂停继续无审批、无 input、最终 ready/idle、0 关闭）；静态 `complete()` 清 goal、`resume&&!w.goal` 回 ready、`foreground` `!w.finished` 才 observe | 实测 + 替身 + 静态 | 未测（Case 8/11） |
| 语音准备失败提示 | `v201_ui_test.dart` en/zh 各 4 组（duplex=false/true × ok=false/true）：成功/失败 SnackBar 文案、`prepareVoice` 携带 `sessionId`；静态 finding `V201-OBS-2`（仅布尔 + 失败文案只提麦克风授权） | 替身 + 静态 | 未测（Case 12） |
| 紧急停止与继续 | `v201_duplex_test.dart` 2 项（stop 调用 native emergencyStop + close、停止后 forward closed、幂等、native 失败仍 close）；`DuplexV201Check` controls/phase/action；静态 `emergency_stop_and_resume_contract`（SkyWindow end/shutdown/DuplexLink disarm、暂停按钮 unknown 禁用与 canResume、Bridge resume 校验） | JVM + 替身 + 静态 | 未测（Case 7/9） |
| 必跑 `bunny_v20_navigation_test.dart` | 宿主 `flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_v20_navigation_test.dart` 通过（+1） | Flutter host | — |

### 4.3 新增测试/工具文件

- `dsh-go/tooling/bunny-reliability/v20.1-overlay/run-all.mjs` — 一键运行与证据 JSON 输出。
- `static/check-android-contract.mjs` — 14 项静态契约检查 + 2 项残余发现（V201-OBS-1/2）。
- `node/helpers.mjs` + `node/test-v201-skydive.mjs` — 8 项真实 Node 模块测试（推导/协议 2/目标错配/invalidateOnly/重复 commandId/cancel/审批准入/完成不复活）。
- `kotlin/SkyV201Check.kt` + stubs — 真实 Kotlin 源（SkyState/SkyPresentation/PhoneSafety/ProtectedPages/UiTree）断言：SkyDraft 生命周期、SkyPresentation uncertainty/前台上限、648 几何、上滑取消、SkyFence、SkyCaptions、安全保护。
- `kotlin/DuplexV201Check.kt` — 真实 DuplexState + SkyState（SkyFence）：DuplexControls、DuplexPhase、DuplexCaption、DuplexAction 迟到回调。
- `flutter/v201_fixture.dart`、`v201_controller_test.dart`、`v201_duplex_test.dart`、`v201_ui_test.dart` — 合成协议 2 fixture 与 25 项测试（5 控制器 + 2 急停 + 18 中英文 Widget）。

## 5. 缺陷与结论

- 上轮 D1/P1、D2/P1、D3/P2：V20.1 已修复，宿主实测 + 替身 + 静态复验通过，旧红测原样运行均转为 `RED_NOT_REPRODUCED`（退出 0）。
- 上轮 D4/P2：Android 14+ 要求与 `supportsOmni` 门禁已补齐（中英文披露、宿主门禁、面板二次检查；Widget 测试验证）；**残余 P3** `V201-OBS-2`：`prepareVoice` 仍只回传布尔，失败文案只归因麦克风权限（`SkydiveBridge.kt:180-188`、`bunny_phone.dart:592-615`）。
- 上轮 D5/P3：`DuplexPanel`/`DuplexPlugin` 已本地化；**残余 P3** `V201-OBS-1`：原生共享 `SkyWindow.kt` / `SkyPresentation.kt` 仍硬编码中文（`SkyWindow.kt:106,139-161,303-336,419-430,515-535` 等），英文 locale 下与英文面板混杂。详见 [defects.md](defects.md)。
- 旧套件失败的 4 项静态检查、Kotlin 编译失败、2 项 Widget 失败均已逐条归因于旧断言/旧 harness 与新源码结构/本地化不匹配，不是产品功能回退；未修改旧断言以“修绿”。
- **未测边界**：Android 真机/模拟器（小米 14）全部未测；APK 未构建；真实麦克风/扬声器/无障碍/系统保护页面/跨应用 IME 行为未测；真实账号与付费模型未使用。请按 [xiaomi14-acceptance.md](xiaomi14-acceptance.md) 在小米 14 执行并记录。

## 6. 复现与证据索引

- 新证据：[evidence/run-all.json](evidence/run-all.json)、[evidence/static-contract.json](evidence/static-contract.json)。
- 旧 QA 原样复跑：[evidence/old-qa-run-all.json](evidence/old-qa-run-all.json)、[evidence/old-qa-static-contract.json](evidence/old-qa-static-contract.json)、首次宿主工具链尝试：[evidence/old-qa-run-all-first-attempt.json](evidence/old-qa-run-all-first-attempt.json)。
- 克隆/固定提交与工作树建立命令：

```bash
cd /workspace/v20.1
git -c http.version=HTTP/1.1 clone --filter=blob:none --no-checkout --depth 1 \
  --branch fix/v20.1-combined https://github.com/Wzdhehe/minimax-bot-android.git repo
cd repo
git rev-parse HEAD   # f41959fea4b49da24f984f4b218720ab4ebe4d05
git fetch --depth 1 origin qa/v20-overlay
git fetch --depth 1 origin 4b134ef767213cacb4653da50a7cc73b0f93538f
git worktree add -b qa/v20.1-overlay /workspace/v20.1/overlay \
  f41959fea4b49da24f984f4b218720ab4ebe4d05
```

说明：直连普通克隆曾遇 `GnuTLS recv error (-110)`，改用 `-c http.version=HTTP/1.1` 成功；`git worktree add` 在前台 120s 超时后由后台完成。工作树内有离线 `.dart_tool`（已 gitignore）和提交前移除的 `mobile-runtime-bundle/node_modules` 临时链接。

- 单独跑新增测试：

```bash
cd /workspace/v20.1/overlay
node --test dsh-go/tooling/bunny-reliability/v20.1-overlay/node/test-v201-skydive.mjs
# Kotlin：见 run-all.mjs 中 SkyV201Check / DuplexV201Check 的 kotlinc + java 命令
cd dsh-go/app
DSH_TEST_FONT_DIR=/workspace/.tools/fonts PUB_CACHE=/workspace/.tools/pub-cache \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  ../tooling/bunny-reliability/v20.1-overlay/flutter/v201_controller_test.dart \
  ../tooling/bunny-reliability/v20.1-overlay/flutter/v201_duplex_test.dart \
  ../tooling/bunny-reliability/v20.1-overlay/flutter/v201_ui_test.dart
```
