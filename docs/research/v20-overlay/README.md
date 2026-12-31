<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20 悬浮窗与交互独立验收

- **基线**：`fix/v20-combined` @ `4b134ef767213cacb4653da50a7cc73b0f93538f`（`Integrate V20 Skydive controls, foreground policy and cross-app navigation [skip ci]`）。
- **独立工作树/分支**：`D:\mbotapp-qa-v20-overlay` / `qa/v20-overlay`，HEAD 即上述基线。未触碰主工作树 `D:\mbotapp` 的未提交改动。
- **范围限制**：只新增 `docs/research/v20-overlay/` 与 `dsh-go/tooling/bunny-reliability/v20-overlay/`；未修改产品代码、原测试、依赖锁、CI 或签名。全程未连手机、未使用真实账号/私人内容/付费服务。
- **证据文件**：[`evidence/run-all.json`](evidence/run-all.json)、[`evidence/static-contract.json`](evidence/static-contract.json)。
- **配套文档**：[缺陷清单](defects.md)、[小米 14 真机验收步骤](xiaomi14-acceptance.md)、[独立验收工具与复现命令](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md)。

## 一句话结论

宿主侧一键独立验证 **pass=9 / redConfirmed=3 / bad=0**；必跑 `bunny_v20_navigation_test.dart` 通过（1 项），6 个存量 V20 套件通过（26 项）。重点场景红测确认 **3 个运行期缺陷**（D1/D2 P1，D3 P2），静态审计另确认 **2 个发现**（D4 P2、D5 P3）。**未构建 APK、未跑 Gradle、未做 Android 真机/模拟器验证**；凡涉及“Android 实际渲染、真实输入法、真实触摸、真实音频、真实模型”的结论均不得由本报告外推。

## 验收状态表

证据强度标记：`实测` = 在本机运行真实产品模块/真实组件并命中合成输入（宿主，不是手机）；`替身` = 真实控制器/Widget 搭配模拟原生或 Node 端口；`静态` = 只读源码契约审计；`未测` = 本次未执行。

| 验收项 | 结论 | 证据强度 | 证据位置 |
|---|---|---|---|
| 基线固定与独立工作树 | 已确认 HEAD=`4b134ef7…538f`，工作树仅两处新增目录 | 实测（git） | 本文件；`git -C D:\mbotapp-qa-v20-overlay status --short` |
| 必跑 `test/bots/bunny_v20_navigation_test.dart` | **PASS**（1 项；`Dart ordinary navigation: scoped switch, refusal, late and duplicate replies passed`） | 实测（Flutter 3.47.9 host） | `evidence/run-all.json` → `flutter required bunny_v20_navigation_test.dart` |
| 6 个存量 V20 Flutter 套件 | **PASS**（26 项；Preview + V10 wiring defines） | 实测（Flutter host） | `evidence/run-all.json` → `flutter existing V20 suites (6 files, Preview wiring)` |
| 无目标直接开窗 | 控制通过：无选择应用时显示“打开悬浮窗”，不出现“Choose one app/Allowed app”，开窗不请求 target 预选；文案含“开窗不会开启麦克风。禁止使用的应用和系统保护页面不可操作。” | 替身（真实 Flutter Widget + 假 MethodChannel）＋静态 | `flutter/contract_ui_test.dart` 第 1 项；static `open_without_target`、`launch_copy_no_selection_promise` |
| 禁止应用搜索与开关 | 控制通过：按“已禁止 / 系统保护 · 不可关闭 / 普通应用”分组；按名称与包名搜索；开关写回宿主回执并更新计数；锁定行只有盾牌/锁、无开关、不请求图标；宿主端 `skyEligible` 黑名单公式核对 | 替身（Widget）＋静态 | `contract_ui_test.dart` 第 2 项；static `blocked_list_search_and_toggle`、`blocked_host_enforcement` |
| 系统保护 | 产品纯逻辑通过：`PhoneSafety.allowed/protected/sensitiveValue`、`ProtectedPages.isProtected`（含设置/无障碍/开发者/MIUI 安全中心等合成断言）；静态核对阻断入口与文案 | 实测（Kotlin JVM 纯逻辑）＋静态 | `kotlin/SkyLogicCheck.kt` → `captions+safety passed`；static `system_protection_and_copy` |
| 普通模式与全双工切换 | 控制通过：设置页“交互模式”下通用/全双工互切，切全双工调用 `enable` 并显示配置入口，切回调用 `general`；无“赠送/签到”；失败时保留当前模式并显示“请先结束悬浮窗会话或检查配置，点按重试”；`DuplexPlugin/DuplexState` 接线与文案静态核对 | 替身（Widget）＋实测（Kotlin JVM DuplexControls）＋静态 | `contract_ui_test.dart` 第 3、4 项；`DuplexLogicCheck.kt`；static `mode_switch_host`、`mode_switch_ui_copy` |
| 键盘与横屏 | 产品几何与展示状态机通过：648 组纯几何边界组合（密度/高度/偏移/字幕/y）+ 横屏/极矮屏；IME insets 合并与位置复位逻辑静态核对。**真实 IME、旋转和字体缩放未测** | 实测（Kotlin JVM 纯几何）＋静态 | `SkyLogicCheck.kt` → `geometry cases=648 plus landscape/tiny`；static `keyboard_landscape_layout` |
| 上滑取消 | `SkySlide` 阈值/迟滞/多指取消与 `SkyFence` 状态机通过；静态核对 `touch()` 上滑取消与“松开发送，上滑取消/松手取消”提示。**真实触摸注入未测** | 实测（Kotlin 纯逻辑）＋静态 | `SkyLogicCheck.kt` → `swipe+fence passed`；static `swipe_up_cancel` |
| 字幕 | `SkyCaptions` 与 `DuplexCaption` 的去重、序号、final/晚到/退休、非法文本/超长、关闭后拒绝等通过；静态核对黑色字幕附属层与双模式契约。**实际悬浮层绘制/触摸穿透/分页时长未测** | 实测（Kotlin 纯逻辑）＋静态 | `SkyLogicCheck.kt` → `captions+safety passed`；`DuplexLogicCheck.kt` → `duplex captions passed`；static `subtitle_native_contract` |
| 静音与紧急停 | `DuplexControls`（FakePort 替身）通过：静音不改变会话、扬声器关闭吊销旧播放票据、重新开启新票据、异常关闭、无效作用域关闭；静态核对“结束”紧急行/服务/控制器停止路径与全双工结束按钮。**真实麦克风/音频路由/连接计费提示/真机按键未测** | 实测（Kotlin JVM + 替身端口）＋静态 | `DuplexLogicCheck.kt` → `duplex controls passed`；static `mute_uploads_silence_and_controls`、`emergency_stop_contract` |
| **空闲进入黑名单后返回** | **D1 P1 红测确认**：已完成任务保留旧 goal/runId；暂停返回允许应用点“继续”后仍为 `paused` 且生成旧 goal 的 observe 审批；空闲切到允许应用直接生成旧 goal 观察审批。新会话无 goal 对照通过（`ready`、无审批、0 次模型请求）。**真机黑名单切换未测** | 实测（真实 Node `bunny-skydive.mjs`＋合成 fixture，红测 2 项）＋对照 | `node/red-idle-return.test.mjs`、`node/control-idle-fresh.test.mjs`；见 [D1](defects.md#d1-p1) |
| **执行中暂停再继续** | Node 安全契约 **PASS**：在途 step 暂停后记录 `unknown=1`，resume 被 `expired` 拒绝且不重放/不请求模型；但 UI 仍启用“继续”且控制器遇拒绝直接关窗丢状态 → **D3 P2**。**真机未测** | 实测（Node 安全对照 + Kotlin SkyPresentation）＋替身（Flutter 控制器红测） | `node/control-pause-safety.test.mjs`、`SkyLogicCheck.kt`（canResume）、`flutter/red_resume_close_test.dart`；见 [D3](defects.md#d3-p2) |
| **输入中切换** | **D2 P1 红测确认**：已有目标 A 的会话在编辑草稿时切到允许应用 B，`foregroundChanged` 因原生 proof 在 editing 时返回未就绪而不发送 `foreground`；之后发送只带 B 的 targetId 调 `input`，Node 以 `target_required` 关会话，原生在 emit 后立即清空草稿、控制器 catch 关窗 → 草稿与会话丢失。真实 Node 目标错配关闭行为有对照。**真机未测** | 替身（真实 Flutter 控制器 + FakeNative/FakeNode）＋实测（真实 Node 对照）＋静态 | `flutter/red_input_switch_test.dart`、`node/control-target-mismatch.test.mjs`；见 [D2](defects.md#d2-p1) |
| **恢复后的模型列表与草稿状态** | 正常恢复链路控制通过：pause/foreground/resume 快照不含 models 时，控制器保留模型列表、选中项与标签，且每次 render 都传 `draft:null`（草稿由原生持有）；暂停/受限期间改选模型能更新选中并返回目录；未编辑时切应用经 `foreground` 协议后提交成功。**注意**：原生草稿只在 `SkyWindow.render/focus(false)` 静态核对为不清除；失败路径 D2（`submit()` 在服务端接受前清草稿）与 D3（rejected resume 关窗）会造成丢草稿。真机 UI 回显未测 | 替身（Flutter 控制器）＋静态（SkyWindow）；D2/D3 见上 | `flutter/control_restore_test.dart`（2 项）；静态 `SkyWindow.kt:301-315`、`bunny_skydive.dart`；见 [D2](defects.md#d2-p1)/[D3](defects.md#d3-p2) |
| Android 实际生效逻辑与界面文案 | 静态契约 **13/13 通过**，另 2 个发现：`STATIC-V20-API34`（D4 P2：全双工硬性要求 Android 14/API 34，但 minSdk 26 且 UI 未披露、失败只怪麦克风权限）与 `STATIC-V20-L10N`（D5 P3：全双工/部分原生控件只硬编码中文）。**设备行为未测** | 静态（源码读取/正则）＋Kotlin JVM 产品逻辑 | `evidence/static-contract.json`；见 [D4](defects.md#d4-p2)、[D5](defects.md#d5-p3) |
| 小米 14 真机验收步骤 | 已输出可执行步骤（未执行；本验收未连机、未提供 APK） | 文档，未测 | [xiaomi14-acceptance.md](xiaomi14-acceptance.md) |

## 环境

| 项 | 值 |
|---|---|
| 宿主 | Windows 10.0.26300 x64（win32），PowerShell 工具链 |
| Node | v24.14.0 |
| Flutter / Dart | 3.47.9 stable（`c197ca5199`）/ Dart 3.13.7；`D:\toolchains\flutter\bin\flutter.bat`；测试字体 `D:\toolchains\test-fonts` |
| Kotlin / JVM | kotlinc-jvm 2.1.21；OpenJDK 17.0.10 LTS |
| Android 编译类路径 | `D:\android-sdk\platforms\android-35\android.jar`（仅用于 JVM 编译真实产品 Kotlin 源，未运行 Android） |
| 依赖缓存/工具链 | 均在 D 盘；`PUB_CACHE=D:\android-setup\pub-cache`；未新增 C 盘常驻依赖 |
| 账号/网络/设备 | 无真实账号、密钥、私人内容、付费服务；无 Android 设备/模拟器；无 APK 构建 |

## 准确命令

### 1. 基线抓取与独立工作树

```powershell
git -C D:\mbotapp -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 fetch origin fix/v20-combined
git -C D:\mbotapp worktree add -b qa/v20-overlay D:\mbotapp-qa-v20-overlay 4b134ef767213cacb4653da50a7cc73b0f93538f
git -C D:\mbotapp-qa-v20-overlay rev-parse HEAD
# 输出 4b134ef767213cacb4653da50a7cc73b0f93538f
```

（本机直连 GitHub 失败，故用临时 `http.proxy=https.proxy=http://127.0.0.1:7897`；未改全局 git 配置。）

### 2. 一键独立验收（最终证据生成命令）

```powershell
node D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\run-all.mjs
```

最后一次输出摘要：`pass=9 redConfirmed=3 bad=0 skipped=0`，退出码 0。脚本实际执行的子命令、cwd、退出码和输出尾部都保存在 `evidence/run-all.json`。脚本会在缺失时为 Node 测试临时建立 `dsh-go/tooling/mobile-runtime-bundle/node_modules` junction，并保证结束后移除（已验证最终不存在）。

### 3. 必跑 Flutter 导航测试（单跑命令）

```powershell
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 test/bots/bunny_v20_navigation_test.dart
```

输出：`Dart ordinary navigation: scoped switch, refusal, late and duplicate replies passed`，`+1: All tests passed!`。

### 4. 6 个存量 V20 套件（摘要跑法与结果）

```powershell
Set-Location D:\mbotapp-qa-v20-overlay\dsh-go\app
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 `
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true `
  test/bots/bunny_overlay_test.dart test/bots/bunny_phone_test.dart test/bots/bunny_duplex_test.dart `
  test/bots/bunny_skydive_test.dart test/bots/bunny_skydive_scope_test.dart test/bots/bunny_v20_navigation_test.dart
```

输出末行 `+26: All tests passed!`。注意：这 26 项是**存量测试**，不能替代本次新增的 3 项红测与 2 项 Kotlin 校验/5 项 Flutter 对照；红测与对照命令见 [工具 README](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md)。

### 5. 过程与依赖说明

- 第一次尝试 `flutter pub get --offline` 曾修改 `pubspec.lock`（`test_api 0.7.14→0.7.12`）并重生成 l10n 文件；立即 `git checkout --` 还原，之后全部使用 `--no-pub` 与既有 `.dart_tool/package_config.json`。最终未改动锁文件或产品代码。
- Node 独立测试直接导入真实 `dsh-go/tooling/android-node-probe/bunny-skydive.mjs`；因 `bunny-file-tools.mjs` 依赖共享 `node_modules/re2js`，新工作树使用 junction 指向 `D:\mbotapp\dsh-go\tooling\mobile-runtime-bundle\node_modules`；脚本已自动清理。
- Kotlin harness 的临时编译输出（`D:\temp\v20-overlay-kotlin-run` 等）与误生成的临时目录已移入回收站；最终工作树只有两个新增目录。

## 脱敏与证据边界

- 所有测试输入仅含合成包名 `qa.synthetic.one` / `qa.synthetic.two` / `qa.synthetic.blocked` / `qa.synthetic.bank`、合成模型 `qa-synthetic/qa-model`、合成文本与 UUID；无真实账号、密钥、令牌、聊天内容、剪贴板或手机截图。
- 已对 `evidence/*.json` 检索本机用户名、`Users\`、`sk-`、`api_key`、`Authorization`、`Bearer`、`token`：无命中。证据只保留本机工具链/工作树路径与合成测试输出；路径不含用户名。
- **未测**：Gradle/APK 构建、Android 真机或模拟器、AccessibilityService 实际连接、悬浮窗 WindowManager/Insets 实测、真实 IME/旋转、真实触摸注入、真实麦克风/扬声器/录音上传、MediaProjection/截图/OCR、ML Kit、真实双工服务与付费 API、HyperOS 后台拉起/电池/功耗/帧率、账号隔离真机测试。宿主测试、JVM 逻辑与静态审计均不能替代这些项目。

## 相关文档

- [缺陷清单（D1–D5，含路径/行号/复现/严重度）](defects.md)
- [小米 14 真机验收步骤](xiaomi14-acceptance.md)
- [独立验收工具目录（Node/Kotlin/Flutter/静态 harness 与命令）](../../../dsh-go/tooling/bunny-reliability/v20-overlay/README.md)
