<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20 overlay 独立验收工具

基线 `fix/v20-combined` @ `4b134ef767213cacb4653da50a7cc73b0f93538f`，独立验收分支 `qa/v20-overlay`。仅使用合成包名、合成模型标识和本地测试替身；不访问网络、真实账号、密钥、付费服务，也不连接 Android 设备。结论与缺陷见 [docs/research/v20-overlay/](../../../../docs/research/v20-overlay/README.md)。

## 一键运行

在独立工作树根目录执行（Windows 默认工具链路径按本机 D 盘环境配置，其他环境用环境变量覆盖）：

```powershell
node D:\mbotapp-qa-v20-overlay\dsh-go\tooling\bunny-reliability\v20-overlay\run-all.mjs
```

脚本按顺序执行静态审计、Node 对照/红测、Kotlin JVM 产品逻辑校验、Flutter 必跑测试、6 个存量 V20 套件、Flutter 对照/红测，最后写：

- `docs/research/v20-overlay/evidence/run-all.json`
- `docs/research/v20-overlay/evidence/static-contract.json`

成功条件：所有对照为 `PASS`，所有红测为 `RED_CONFIRMED`（非零退出且输出命中预期测试名），`bad=0`。任一对照失败、红测意外转绿（`RED_NOT_REPRODUCED`）或失败原因不匹配（`RED_WRONG_FAILURE`）时脚本退出码为 1。可通过 `--evidence-dir=<dir>` 改证据输出目录。

## 依赖与隔离

- **Node**：实测 v24.14.0。`node/helpers.mjs` 直接导入真实产品模块 `dsh-go/tooling/android-node-probe/bunny-skydive.mjs`（及其依赖 `bunny-file-tools.mjs` 等），后者需要共享的 `dsh-go/tooling/mobile-runtime-bundle/node_modules`（gitignored，含 `re2js`）。`run-all.mjs` 在缺失时自动建 Windows junction/其他平台符号链接，`finally` 删除；可用 `MBOT_NODE_MODULES` 指向已安装依赖目录。单独运行 `node --test node/*.test.mjs` 前需先自行提供该依赖链接，否则会 `ERR_MODULE_NOT_FOUND`。
- **Flutter**：实测 Flutter 3.47.9 stable、Dart 3.13.7。脚本默认 `FLUTTER_BIN=D:\toolchains\flutter\bin\flutter.bat`，测试字体 `DSH_TEST_FONT_DIR=D:\toolchains\test-fonts`（缺字体时 widget 测试会缺字形/失败）。所有 Flutter 命令均用 `--no-pub`，依赖既有 `.dart_tool/package_config.json`，不写锁文件、不重新生成代码。若在其他工作树复现，需先准备好离线依赖；不要用 `pub get` 改写锁定版本。
- **Kotlin/JVM**：实测 kotlinc-jvm 2.1.21、JRE 17.0.10、`D:\android-sdk\platforms\android-35\android.jar`。编译输出默认 `D:\temp\v20-overlay-kotlin-run`（可用 `V20_KOTLIN_OUT` 覆盖），脚本不清理该目录；可按需删除。若 `KOTLINC` 或 `ANDROID_JAR` 不存在，Kotlin 项标为 `SKIPPED_TOOLCHAIN` 而不是通过。
- 其他环境变量：`JAVA_BIN`；`FLUTTER_BIN`、`DSH_TEST_FONT_DIR`、`KOTLINC`、`ANDROID_JAR`、`MBOT_NODE_MODULES`、`V20_KOTLIN_OUT`。

## 文件说明

| 路径 | 作用 | 预期 |
|---|---|---|
| `run-all.mjs` | 一键入口、临时依赖链接、证据汇总 | pass=9 / redConfirmed=3 / bad=0 |
| `static/check-android-contract.mjs` | 只读产品源码的 13 项静态契约核对；产出 `STATIC-V20-API34`(P2) 与 `STATIC-V20-L10N`(P3) | PASS，2 findings |
| `node/helpers.mjs` | 合成 fixture：真实 `createSkydive` + 合成身份/模型/流式响应/设备回执 | — |
| `node/control-idle-fresh.test.mjs` | 对照：新会话无 goal，暂停→回允许应用→继续应回到 `ready`、无审批、0 次模型请求 | PASS |
| `node/control-pause-safety.test.mjs` | 对照：在途 step 的暂停后 `unknown=1`，Node 拒绝 resume（`expired`）且不重放/不请求模型；这是安全契约，不是缺陷 | PASS |
| `node/control-target-mismatch.test.mjs` | 对照：真实 Node 先由首条输入建立目标 A，之后收到目标 B 的 input 会 `close()` 并抛 `target_required` | PASS |
| `node/red-idle-return.test.mjs` | 红测 D1：已完成任务保留旧 goal/runId，空闲返回仍 `paused` 且出现旧 goal 观察审批；切允许应用也生成旧 goal 观察审批 | 预期失败（RED_CONFIRMED） |
| `kotlin/SkyLogicCheck.kt` | 真实 `SkyState/SkyPresentation/PhoneSafety/ProtectedPages/UiTree`：648 组几何（密度 1–3 × 高度 6 × 偏移 3 × 字幕 3 × y 4）加横屏/极矮屏、展示状态机、上滑阈值/迟滞与 SkyFence、字幕去重/退休、安全/保护规则 | PASS |
| `kotlin/DuplexLogicCheck.kt` | 真实 `DuplexState.kt`（DuplexControls/DuplexCaption），FakePort 替身 + 最小 `JSONObject`/`Vault` 桩：静音、扬声器票据、异常关闭、字幕去重/退休 | PASS |
| `flutter/v20_fixture.dart` | 替身边界：FakeNative 模拟 SkydiveBridge（open/render/target/foregroundChanged/submit），FakeNode 模拟 Node 协议（含 target 错配关闭、resume 拒绝） | — |
| `flutter/control_restore_test.dart` | 对照：控制器在缺少 models 的 pause/foreground/resume 快照中保留模型列表/选中/标签且 `draft:null`；暂停中改选模型；未编辑时切应用经 `foreground` 后提交成功 | PASS（2 项） |
| `flutter/contract_ui_test.dart` | 真实 Flutter 组件 + MethodChannel 替身：无目标开窗、禁止应用搜索/分组/开关/锁定行、普通↔全双工切换与失败文案 | PASS（4 项） |
| `flutter/red_input_switch_test.dart` | 红测 D2：已有目标 A 时会话编辑草稿→切允许应用 B→发送导致会话关闭、草稿丢失 | 预期失败（RED_CONFIRMED） |
| `flutter/red_resume_close_test.dart` | 红测 D3：Node 拒绝 resume 时控制器直接关窗，模型/草稿状态丢失 | 预期失败（RED_CONFIRMED） |

## 单独运行

```powershell
# 静态
node dsh-go/tooling/bunny-reliability/v20-overlay/static/check-android-contract.mjs

# Node（需先有 mobile-runtime-bundle/node_modules；run-all 会自动链接）
node --test dsh-go/tooling/bunny-reliability/v20-overlay/node/control-idle-fresh.test.mjs
node --test dsh-go/tooling/bunny-reliability/v20-overlay/node/control-pause-safety.test.mjs
node --test dsh-go/tooling/bunny-reliability/v20-overlay/node/control-target-mismatch.test.mjs
node --test dsh-go/tooling/bunny-reliability/v20-overlay/node/red-idle-return.test.mjs

# Flutter 必跑（工作目录 dsh-go/app）
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_v20_navigation_test.dart
# Flutter 独立对照
flutter test --no-pub -r expanded --concurrency=1 ../tooling/bunny-reliability/v20-overlay/flutter/control_restore_test.dart ../tooling/bunny-reliability/v20-overlay/flutter/contract_ui_test.dart
# Flutter 红测（预期失败）
flutter test --no-pub -r expanded --concurrency=1 ../tooling/bunny-reliability/v20-overlay/flutter/red_input_switch_test.dart
flutter test --no-pub -r expanded --concurrency=1 ../tooling/bunny-reliability/v20-overlay/flutter/red_resume_close_test.dart
```

Kotlin 单跑命令见 `run-all.mjs` 的编译参数：Sky 需把产品 `bot/SkyState.kt`、`SkyPresentation.kt`、`PhoneSafety.kt`、`phone/a11y/ProtectedPages.kt`、`UiTree.kt` 与 `kotlin/SkyLogicCheck.kt` 一起用 `-jvm-target 17 -cp <android.jar>` 编译；Duplex 只需 `bot/DuplexState.kt`、`kotlin/stubs/**`、`kotlin/DuplexLogicCheck.kt`。不要把 Android 源集整体编译当运行时；这些是 JVM 产品逻辑校验，不含 Android UI inflate、真实手势注入、IME、录音或悬浮层绘制。

## 产物与清理

- 工具只写两个 evidence JSON 与临时编译目录；不修改产品代码、原测试、`pubspec.lock`、CI 或签名。
- 运行结束会删除自己创建的 `node_modules` junction。若进程被强杀，只剩一个空目录/junction 时可用 `node -e "require('fs').unlinkSync('dsh-go/tooling/mobile-runtime-bundle/node_modules')"` 仅移除链接（不要删共享目标目录）。
- 本文与证据只含合成数据与脱敏路径，不含账号、密钥、用户聊天内容或设备截图。
