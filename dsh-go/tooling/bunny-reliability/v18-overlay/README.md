<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V18 overlay 独立验收工具

本目录只放 V18 悬浮窗与应用边界的独立验收测试和编排脚本，不修改产品源码、原测试断言、依赖锁、签名或 CI。测试全部使用合成夹具、本地 mock 与真实产品模块，不访问真实账号、录音、付费接口或个人数据，不构建/发布 APK。

基线：`fix/v18-combined @ 91fef8a8e35021db9bb08387a194e138ce28e85d`（脚本默认要求该提交是 HEAD 的祖先，且该提交与当前工作树之间只允许新增 `docs/research/v18-overlay/` 与 `dsh-go/tooling/bunny-reliability/v18-overlay/`）。

## 文件

| 路径 | 作用 |
|---|---|
| `run.mjs` | 可复验编排脚本：校验基线/新增边界、在一次性副本里跑 Flutter/Node/Kotlin 原测试与新增测试、写出脱敏日志 |
| `flutter/v18_overlay_extra_test.dart` | 14 项 Flutter 交互测试（放入一次性树的 `test/v18_overlay/` 运行） |
| `node/test-v18-overlay.mjs` | 5 项 Node 宿主测试（直接导入真实 `bunny-skydive.mjs`、`bunny-skydive-model.mjs`、`bunny-phone.mjs`） |
| `kotlin/V18SkyOverlayTest.kt` | 10 项 JUnit 测试（真实 `SkyState.kt`、`PhoneFlow.kt`、`PhoneSafety.kt`、`ScreenMask.kt`、`PhoneOcrPolicy.kt`） |
| `kotlin/SkydiveVoiceStub.kt` | 仅用于主机 JVM 编译的最小 `SkydiveVoice` 替身；真实录音/ASR 链**未运行**（见报告 BLOCKED） |

## 运行

```bash
export PUB_CACHE=/path/to/pub-cache
export DSH_TEST_FONT_DIR=/path/to/real-test-fonts
cd <repo>
node dsh-go/tooling/bunny-reliability/v18-overlay/run.mjs \
  --work /tmp/v18-overlay-run \
  --out docs/research/v18-overlay/logs \
  --node-modules /path/to/mobile-runtime-bundle/node_modules \
  --kotlin-libs /path/to/v18-kotlin-libs \
  --flutter /path/to/flutter/bin/flutter \
  --flutter-jar /path/to/flutter/bin/cache/artifacts/engine/android-arm64/flutter.jar \
  --java /path/to/jdk/bin/java
```

- `--only flutter,node` 可只跑子集（注意 Kotlin 套件复用 Flutter 套件复制到工作目录的源码）。
- 不传 `--node-modules` 时会在一次性副本里执行 `npm ci --ignore-scripts --no-audit --no-fund`（需要 npm 网络/缓存）。
- 缺 `--kotlin-libs`、JDK、Flutter engine `flutter.jar` 时 Kotlin 套件记录为 `BLOCKED`，不会用替身结果冒充通过。
- 退出码：0 全部通过；1 有测试失败；2 基线或前置条件阻塞。当前固定 pin 上预期退出 1：两项新增测试分别命中报告里的 F1/F2 产品发现。

## 主机工具链（本次实测版本）

- Node `v22.19.0`；`npm ci` 安装 `dsh-go/tooling/mobile-runtime-bundle`（284 包，`--ignore-scripts`）。
- Flutter `3.50.4` / Dart `3.14.4`，`flutter --no-version-check pub get --offline --enforce-lockfile`。
- JDK 21（Zulu）`java`；Kotlin 编译器及依赖放在 `--kotlin-libs` 目录（文件名按前缀发现）：
  - `kotlin-compiler-embeddable-2.1.21.jar`、`kotlin-stdlib-2.1.21.jar`、`kotlin-reflect-2.1.21.jar`、`kotlin-script-runtime-2.1.21.jar`、`kotlin-daemon-embeddable-2.1.21.jar`
  - `trove4j-1.0.20200330.jar`、`kotlinx-coroutines-core-jvm-1.8.0.jar`、`annotations-24.1.0.jar`
  - `android-all.jar`（Android 15 / API 35 robolectric 桩）、`junit-4.13.2`、`hamcrest-1.3`、`json-20240303`、`okhttp-4.12.0.jar`、`okio-jvm-3.6.0.jar`
  - Flutter engine `flutter.jar`（`--flutter-jar` 或从 `--flutter` 推导）
- 原 Kotlin 测试中 `SkydiveVoiceTest.kt` 依赖 `SkydiveAsr/SkydiveVoice` 引用的 `nativemedia/voice/accounts` 源集，本仓库该源集不可得，未编译未运行；其余 `PhoneFlowTest`、`PhoneSafetyTest`、`PhoneOcrTest`、`PhonePointerTest`、`PhoneScreenshotTest`、`SkyStateTest`、`SkyParallelTest` 共 57 项通过主机 JVM 运行。
- OCR 仅编译 `src/noBunnyOcr` 变体；ML Kit `src/bunnyOcr` 与真机窗口截图/OCR 未运行。

主机 JVM/Flutter/Node 结果只是主机证据，不等于手机帧率、耗电、输入法/无障碍交互或录音延迟。
