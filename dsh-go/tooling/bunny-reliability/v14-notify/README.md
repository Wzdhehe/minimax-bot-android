# V14-notify 验收工具（Bunny Android 后台/通知/到点唤醒）

独立验收基线与 **V14 集成后** 复测均可使用本目录。工具不修改产品源码、老测试、断言、依赖锁、签名或上游 pin；所有模拟依赖与构建产物均在独立位置（默认 `/workspace/review/toolchain`，可通过环境变量覆盖）。

## 目录

- `android/stubs/`：仅编译期/运行期使用的最小 Android / WorkManager / 产品边界测试桩（SharedPreferences 模拟内存即时可见 + `apply()` 延迟落盘，Handler 同步执行，`SystemClock.elapsedRealtime` 可注入；`ChatNotifier`、`NotifyPlugin`、`BotRuntimeManager` 为行为记录替身）。**这些是测试替身，不是 Android 系统服务/真实通知/真实运行时管理器。**
- `android/harness/Harness.kt`：A01–A19，直接与未改产品的 `BunnyBackground.kt`、`BunnyWakePlan.kt`、`BunnyPolling.kt`、`BunnyNoticeLedger.kt`、`BunnyNoticePreferences.kt`、`BunnyNoticeSignals.kt`、`BunnyNotifications.kt`、`BunnyWakeWorker.kt`、`BotRuntimeService.kt`、`BotRuntimeEndpoint.kt` 同一 Kotlin 编译单元编译。`FakeServer.kt` 是本机 127.0.0.1 的合成 HTTP 服务（真实 OkHttp 4.12.0 请求）。
- `node/run-node.mjs`：N01–N06，直接加载产品的 `bunny-schedules.mjs` 与 `bunny-wake-runtime.mjs`（Node 22.19 `node:sqlite` 内存库；`now`/`monotonic` 可注入）。
- `node/bench-node.mjs`、`android/harness/Bench.kt`：同机微基准（1 次预热 + 5 次采样，报中位与范围；仅主机 JVM/Node 耗时，不代表手机 CPU/耗电/唤醒/FPS）。
- `fixtures/repro-def-v14-01.md`：最小失败用例 A15 的复现说明。
- `results/`：脱敏结果 JSON（`android-results.json`、`node-results.json`、`android-bench.json`、`node-bench.json`、`unmodified-tests.json`）。不含账号、密钥、真实消息、真实 URL 或设备数据。

## 环境（本次实测）

| 项 | 版本/路径 |
|---|---|
| 基线/被测 SHA（首轮） | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`origin/fix/v13-combined`） |
| JDK | Temurin 17.0.21.1+2（`/workspace/review/toolchain/jdk17`，SHA256 校验） |
| Kotlin | 2.4.0 可嵌入编译器（`kotlin-compiler-embeddable-2.4.0.jar` 及依赖） |
| JUnit / Hamcrest | 4.13.2 / 1.3 |
| 真实 HTTP 依赖 | OkHttp 4.12.0、Okio 3.6.0、org.json 20240303 |
| Node | v22.19.0（`node:sqlite` 仅告警 ExperimentalWarning） |
| Python | 3.11.2（仅用于汇总 JSON） |

未安装/未执行：Flutter/Dart、Android SDK/Gradle/build-tools/android.jar、adb、真机/模拟器、sqlite3 CLI、完整 SQLite 探针 .so。相关项在报告中明确标为未测/阻塞，**不计为通过**。

## 复跑命令（可指定产品根目录）

```bash
# 1) 全量（Node 夹具 + Android 夹具 + 既有未改测试 + 微基准）
PRODUCT_ROOT=/workspace/review/repo-v14 \
TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --with-existing --bench

# 2) 只跑 Android 夹具（含已知红测 A15；脚本默认以非零退出提示失败）
PRODUCT_ROOT=/workspace/review/repo-v14 \
TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --android-only

# 3) 最小失败用例
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --android-only --only A15

# 4) 只跑 Node 夹具（不依赖 JDK/Kotlin）
PRODUCT_ROOT=/workspace/review/repo-v14 node dsh-go/tooling/bunny-reliability/v14-notify/node/run-node.mjs \
  "$PWD" dsh-go/tooling/bunny-reliability/v14-notify/results/node-results.json
```

`run-all.sh` 接受 `--product-root DIR`（等价 `PRODUCT_ROOT`）、`--toolchain DIR`（等价 `TOOLCHAIN_DIR`）、`--android-only`、`--node-only`、`--only A15`、`--bench`、`--with-existing`、`--allow-known-red`。缺工具会退出非零并打印缺失项，不会静默跳过计为通过。

## 既有未改测试手工命令（本次结果 29/29、1/1、45/45、Kotlin 24/24）

```bash
cd /workspace/review/repo-v14
node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/bunny-schedules.test.mjs
node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/schedule.test.mjs
node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-continuity.mjs
# Kotlin 纯逻辑（以工具链目录为准）
T=/workspace/review/toolchain
R=dsh-go/app/android/app/src
pkg=kotlin/io/github/ccch1mneyyy/dsh_app/runtime
CP="$T/lib/kotlin-stdlib-2.4.0.jar:$T/lib/kotlin-reflect-2.4.0.jar:$T/lib/junit-4.13.2.jar:$T/lib/hamcrest-core-1.3.jar:$T/lib/annotations-13.0.jar"
"$T/jdk17/bin/java" -Xmx768m -cp "$T/lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 17 -cp "$CP" -d "$T/out/v14-pure-tests.jar" \
  "$R/main/$pkg/BunnyPolling.kt" "$R/main/$pkg/BunnyWakePlan.kt" "$R/main/$pkg/BunnyNoticeLedger.kt" "$R/main/$pkg/ForegroundStartGate.kt" \
  "$R/test/$pkg/BunnyPollingTest.kt" "$R/test/$pkg/BunnyWakePlanTest.kt" "$R/test/$pkg/BunnyNoticeLedgerTest.kt" \
  "$R/test/$pkg/ForegroundStartGateTest.kt" "$R/test/$pkg/BunnyIdleSimulationTest.kt"
"$T/jdk17/bin/java" -Xmx768m -cp "$T/out/v14-pure-tests.jar:$CP" org.junit.runner.JUnitCore \
  io.github.ccch1mneyyy.dsh_app.runtime.BunnyPollingTest \
  io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakePlanTest \
  io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeDeliveryTest \
  io.github.ccch1mneyyy.dsh_app.runtime.BunnyNoticeLedgerTest \
  io.github.ccch1mneyyy.dsh_app.runtime.ForegroundStartGateTest \
  io.github.ccch1mneyyy.dsh_app.runtime.BunnyIdleSimulationTest
```

## 结果与判读

- Android 夹具 19 例：A01–A14、A16–A19 通过；**A15 为预期红测**（模拟 `BunnyNotifications` 已 `notify` 后、`SharedPreferences.apply()` 落盘前进程被杀，重启后同一事件被再次投递；实测 `shows=2`，期望 `1`）。`ChatNotifier` 是替身，不覆盖真实 Android 通知渠道、锁屏/解锁、系统权限弹窗、通知展示与系统去重行为。
- Node 夹具 6 例全通过，覆盖恰好到期、1 分钟/10 分钟宽限、断网恢复、missed 门限、时区/DST、时钟前拨回拨、`wakeRuntime.checkTime` 重排和真实短定时器。
- 未在设备上执行：Android 系统广播（BOOT/TIME_SET/TIMEZONE_CHANGED）、AlarmManager 精确/非精确实际触发、WorkManager 约束与系统调度、FGS 生命周期/系统强杀、锁屏与解锁重发、Doze/省电、通知权限系统弹窗与渠道、真机功耗/唤醒/FPS、Flutter 面板与 Dart 测试。它们在报告中标为 UNTESTED/BLOCKED，不计为通过。
