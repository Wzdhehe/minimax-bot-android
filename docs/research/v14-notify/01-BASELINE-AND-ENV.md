# 01 · 基线、环境、命令、样本与时间口径

## 基线核验

```bash
cd /workspace/repo
git fetch --depth=1 origin refs/heads/fix/v13-combined   # 普通 fetch 因部分克隆 pack 慢/超时，使用浅抓取
git branch -f qa/v14-notify FETCH_HEAD
git worktree add /workspace/review/repo-v14 qa/v14-notify
git ls-remote origin refs/heads/fix/v13-combined refs/heads/qa/v14-notify refs/heads/qa/v12-combined-final
```

结果：基线 `fix/v13-combined = 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；`qa/v12-combined-final = e0d2a038d575e0e8ae8d1344b3553fdc27fc0918`；当时远端无 `qa/v14-notify`。参考材料用 `git archive e0d2a038… docs/research/v12-combined-final dsh-go/tooling/bunny-reliability/v12-combined-final` 导出到独立目录 `/workspace/review/ref-v12`，未合并任何旧 QA 分支。产品树在验收期间保持干净，只新增本组两个目录（见最终 git 状态）。

## 工具版本（本次实测）

| 工具 | 版本 / 路径 |
|---|---|
| JDK | Eclipse Temurin `17.0.21.1+2`（下载 SHA256 校验通过；`/workspace/review/toolchain/jdk17`） |
| Kotlin 编译器 | `kotlin-compiler-embeddable-2.4.0.jar`（与产品 `settings.gradle.kts` Kotlin 2.4.0 同版本）；K2JVMCompiler，`-jvm-target 17` |
| Kotlin stdlib/reflect/annotations | `kotlin-stdlib-2.4.0.jar`、`kotlin-reflect-2.4.0.jar`、`annotations-13.0.jar` |
| JUnit / Hamcrest | 4.13.2 / 1.3 |
| OkHttp / Okio | 4.12.0 / 3.6.0（A 系列用真实 OkHttp 请求本机 127.0.0.1 合成服务） |
| org.json | `json-20240303.jar`（产品 build.gradle.kts 的 testImplementation 同版本） |
| Node | v22.19.0（`node:sqlite` 输出 ExperimentalWarning，不影响结果） |
| Python | 3.11.2（仅汇总结果 JSON） |
| 宿主 | Linux x86_64，内核 `5.10.134-18.0.15.lifsea8.x86_64` |

**未安装/未使用**：Flutter、Dart、Android SDK、Gradle、`android.jar`、adb、真机/模拟器、sqlite3 CLI、Android NDK/Preview SQLite 原生扩展。它们对应的验收项在 06 中列为 UNTESTED/BLOCKED。

## 夹具性质（未改源码 vs 测试替身）

- **未改产品源码、直接编译执行**：`BunnyWakePlan.kt`、`BunnyPolling.kt`、`BunnyNoticeLedger.kt`、`BunnyNoticePreferences.kt`、`BunnyNoticeSignals.kt`、`BunnyBackground.kt`、`BunnyNotifications.kt`、`BunnyWakeWorker.kt`、`BotRuntimeService.kt`、`BotRuntimeEndpoint.kt`；既有 24 个 JVM 测试直接编译未改产品纯逻辑源文件；Node 夹具直接 import 未改 `bunny-schedules.mjs`、`bunny-wake-runtime.mjs`。
- **测试替身（在 `dsh-go/tooling/bunny-reliability/v14-notify/android/stubs`，独立工具目录）**：Android/WorkManager API 最小桩；`FakePrefs` 模拟「apply() 立即可见内存 + 延迟落盘，commit() 同步落盘」，并可模拟落盘前崩溃；`Handler` 同步执行（产品真实主 Looper 行为未运行）；`ChatNotifier`、`NotifyPlugin`、`BotRuntimeManager`、`BunnyServiceFacts` 为可配置替身（真实通知渠道/锁屏解锁/系统弹窗/真实运行时执行器未运行）；`BotRuntimeEndpoint` 使用产品真实实现发布到本机合成 HTTP 端口。
- **构建输出**：均写入产品树外 `/workspace/review/toolchain/out`（或 `BUILD_DIR`）；未提交任何依赖、构建产物、APK、密钥或用户数据。夹具仅使用合成事件、合成 package 名、固定 64 位十六进制假 token 与 127.0.0.1 服务。

## 复跑命令

完整命令见工具 `README.md`；入口支持指定产品根目录：

```bash
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --with-existing --bench --allow-known-red
```

> `--allow-known-red` 只让脚本在 **唯一已知红测 A15** 存在时继续汇总其余项；A15 仍以 `failed` 写入结果、不计通过。去掉该参数时，A15 会使脚本以非零退出。

单项手命令（本次实际执行）：

```bash
# 既有 Node（29/29、1/1、45/45）
cd /workspace/review/repo-v14
node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/bunny-schedules.test.mjs
node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/schedule.test.mjs
node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-continuity.mjs
# 新增 Node（6/6）
PRODUCT_SHA=$(git rev-parse HEAD) node dsh-go/tooling/bunny-reliability/v14-notify/node/run-node.mjs \
  "$PWD" dsh-go/tooling/bunny-reliability/v14-notify/results/node-results.json
# 新增 Android（18 通过 + A15 预期红测）
# 由 run-all.sh --android-only 编译并运行，见工具 README 与 Harness.kt 顶部注释
```

## 样本规模与时间口径

| 项 | 样本/规模 | 时间 |
|---|---|---|
| 新增 Node 夹具 | 6 用例、71 断言；模拟调度时钟覆盖 2026-01-01 起多天、2 小时前拨/回拨、DST 跳变与重叠、10 分钟 followup 宽限 | 宿主墙钟合计约 0.8 s（N06 真实等待 0.6 s）；调度时间为注入的模拟时钟 |
| 新增 Android 夹具 | 19 用例、249 断言；A01–A05/A08–A16/A18 即时或毫秒级；A06 4 次轮询约 6.4 s；A07 交接约 3.1 s；A17 信号约 1.8 s；A19 用模拟单调时钟推进 8 分 5 秒 | 宿主墙钟单例合计约 13.9 s（含真实线程等待）；A19 模拟单调时间 485 s；未把模拟时间计为真实执行时间 |
| 既有 Node | 29 + 1 + 45 = 75 测试 | 约 10 s 宿主墙钟（continuity 约 9.35 s） |
| 既有 Kotlin | 24 测试（含 1 小时虚拟时钟模拟 8 场景 × 基线/当前） | 约 2.2 s 宿主墙钟 |
| 微基准 | 每个 1 次预热 + 5 次采样（同机同夹具；仅 JVM/Node 主机耗时） | 见 04 表（中位/范围），不代表手机 CPU/耗电/唤醒/FPS |

## 已知环境限制

- 普通 `git fetch` 在部分克隆大包上超时，采用 `--depth=1` 浅抓取；不影响目标提交完整 SHA 核验。
- Node 22.19 的 `node:sqlite` 是实验 API，仅使用内存库并只用产品已有 SQL 语义；不影响 Android 真机 SQLite/Preview 结论。
- `ChatNotifier` 为测试替身，因此 A 系列不验证真实 Android 通知 tag/id 更新、锁屏 redacted 版、系统渠道重要性、点击导航、通知权限系统弹窗与「通知被拒」系统状态读取；这些只能由真机验收完成。
- A 系列 `Handler.post` 同步执行、`BunnyNoticeSignals` 回调由夹具线程触发，未模拟 Android 主 Looper 排队、进程优先级与系统调度延迟。
