# 01 · 方法、环境与样本规模

## 1. 入口与范围核对

- 实际入口按 Android ARM64 Bunny Preview 核对：
  - `dsh-go/app/lib/main.dart:38`：`bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry()`。Preview 构建走 `BunnyHome()`，旧 `BotEntry()` 是 `BUNNY_PREVIEW=false` 的另一条路径。
  - `dsh-go/tooling/bunny-arm64/README.md:77`：产品构建命令为 `flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true`。
  - `dsh-go/app/android/app/build.gradle.kts:70`：Preview 的 `applicationId` 为 `io.github.ccch1mneyyy.dsh_app.bunny.preview`，并受 `bunnyPreview` 控制。
- 显示链路以共享的 `app.dart` 为入口，与旧/新首页共用，因此本次联合时序对两个入口都相关，但结论以 Preview 实际入口为准：
  - `dsh-go/app/lib/app.dart:68` 调用 `RefreshRateService.instance.start()`；
  - `dsh-go/app/lib/app.dart:124` 根据性能偏好调用 `setMode(...)`。
- 本组只新增 `docs/research/v14-display/` 与 `dsh-go/tooling/bunny-reliability/v14-display/`；未修改任何产品源码、老测试、断言、CI、上游 pin、签名、依赖锁或 APK。

## 2. 源码事实核对

工具 `lib/source.mjs` 从产品根目录提取以下文件并记录 SHA256、行号与语义标志：

| 文件 | 关键事实与行号（基线 `20d96ca6`） |
| --- | --- |
| `dsh-go/app/lib/main.dart` | `:38` Preview 选择 `BunnyHome()` |
| `dsh-go/app/lib/app.dart` | `:68` 启动 `RefreshRateService.start()`；`:124` `setMode(...)` |
| `dsh-go/app/lib/performance/refresh_rate.dart` | `:29` `idleAfter = 700ms`；`:44` 生产环境注册 `addPersistentFrameCallback(_onFrame)`；`:48` 检测 `FLUTTER_TEST`；`:51-57` `setMode`；`:59-66` 每帧取消/重建 idle Timer 并发送 `setFrameActive(true)`；`:68-72` `_release` |
| `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt` | `:131-138` `onResume` 置 `framesActive=true` 后 `applyRefreshRate`；`:151-166` `applyRefreshRate` 选择最快模式/0；`:168-175` `onPause` 置 false；`:199-210` `setRefreshRateMode`/`setFrameActive`，模式切换不清 `framesActive`；`:236` 默认 `refreshMode="auto"`，`:239` 默认 `framesActive=true` |
| `dsh-go/app/lib/bunny/bunny_motion.dart` | `:75` 1200ms `AnimationController`；`:78-86` 启动 1200ms 动画并创建 1320ms `Timer.periodic`；`:89-94` dispose |
| `dsh-go/app/lib/bunny/bunny_motion_visibility.dart` | `:24-29` TickerMode/禁用动画/路由检查；`:45-48` 生命周期；`:50-63` post-frame 视口检查；`:66-71` `play` 条件；`:74-86` deactivate/activate；`:89-94` dispose |
| `dsh-go/app/test/performance/refresh_rate_test.dart` | 全 66 行只覆盖偏好存储与 `setRefreshRateMode`；未断言 `setFrameActive`、未覆盖生产 persistent frame 路径 |

提取的语义标志（见 `evidence/source-facts.json`）：

```json
{
  "resumeForcesFramesActive": true,
  "resumeClearsFramesActive": false,
  "modeSwitchResetsFramesActive": false,
  "defaultFramesActiveTrue": true,
  "perFrameIdleTimer": true,
  "persistentFrameCallback": true,
  "testingSkipsPersistent": true,
  "setModeClearsActive": true,
  "setModeCancelsIdle": true,
  "activityScopedHint": false,
  "timestampTimerHint": false
}
```

- 常量：`idleAfterMs=700`、`motionDurationMs=1200`、`motionCycleMs=1320`。
- 源码摘要：`sourceDigest=e2c8eae43950b8535b09930a3ebf8670d86757a7a0294c79722049edf8f307f0`。
- 关键源码 SHA256（完整表见 `evidence/source-facts.json`）：
  - `refresh_rate.dart` `7a905385cc2e60994aef490254b5c97d30c13f01bc376f4cc95756111f54b7ad`
  - `MainActivity.kt` `770d747e40d93ab676849ed85750cbc744ed84df9aeaf03ea05f35219037e2e5`
  - `bunny_motion.dart` `0a04db6565746c3bee7b39ce3810dc9318a5457baba5424ffb965c4a7d8decf3`
  - `refresh_rate_test.dart` `6d36238ae6e835edc5fe9c73a59c98a58614440397aae975afe719b764f5da9c`

### Flutter 框架事实（仅假设依据，不是产品源码/真机测量）

固定 Flutter stable **3.50.4**，commit `fd84ba6db81a704a5cc59ea539c3ecc244c930b3`，Dart 3.14.4，来源为 jsDelivr CDN 固定 commit 文件：

| 文件 | SHA256 | 摘录事实 |
| --- | --- | --- |
| `packages/flutter/lib/src/scheduler/binding.dart` | `bb36e2e1424b352d4ddd7763764b6756b9e45d537ef59e943f0b3c49fa430a9c` | `:416-430` `inactive` 保持 `framesEnabled=true`；只有 `paused/hidden→resumed` 才经 `:878-886` `scheduleFrame()`。因此仅 `inactive→resumed` 没有新帧。 |
| `packages/flutter/lib/src/widgets/editable_text.dart` | `d8e9c987f0d6cc5185df2a66b535655c373df8a57533dc3c9ca1c972ae43973a` | `:111` 光标半周期 500ms；`:4909-4915` 周期 Timer；`:4856-4864` 光标颜色变化触发重绘。聚焦输入框即使静止也每 500ms 产生一帧。 |

> 该版本是上游 stable 的固定事实快照，用于说明模拟器假设；产品移动端实际 pin 可能不同，需在 V14 构建/真机环境复核。框架事实文件本身哈希 `8a4912707b942d740c8bab20cf5d0833d05bcdd27919e26c78e2f1bf792d3367`。

## 3. 工具版本与运行环境

| 项 | 值 |
| --- | --- |
| 主机 | Linux x86_64（Debian 12 沙箱），内核 `5.10.134-18.0.15.lifsea8.x86_64` |
| CPU / 内存 | 2 个逻辑 CPU（AMD EPYC）/ 5,368,709,120 bytes（5 GiB） |
| Node | `v22.19.0`（内置 `node --test` TAP reporter） |
| Python | `3.11.2`（仅用于主机信息记录，不参与验收逻辑） |
| Git | `2.39.5` |
| 验收脚本 | `measure.mjs` / `run-all.mjs` schema v1；`lib/display-world.mjs` 离散事件模型；`lib/source.mjs` 源码事实提取器 |
| 缺失工具（未执行项原因） | 无 Flutter/Dart、无 JDK 17/Android SDK/Build Tools、无 adb/真机 |
| 网络/凭据 | 验收只用本地源码与离线 Node 模型；未连接真实账号、真实手机或付费模型；未使用凭据 |

## 4. 命令与退出码

在任意产品根目录 `<PRODUCT_ROOT>` 下执行：

```bash
# 测量 + 行为测试 + 5 个最小复现用例；生成脱敏 evidence/
node dsh-go/tooling/bunny-reliability/v14-display/run-all.mjs \
  --root <PRODUCT_ROOT> --runs 5 --warmup 1 --seed 20261229

# 只重跑测量（默认 --out 到工具目录 evidence/）
node dsh-go/tooling/bunny-reliability/v14-display/measure.mjs \
  --root <PRODUCT_ROOT> \
  --out dsh-go/tooling/bunny-reliability/v14-display/evidence \
  --runs 5 --warmup 1 --seed 20261229

# 单独运行行为测试 / 复现用例（PRODUCT_ROOT 可指定任意产品根）
PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
  dsh-go/tooling/bunny-reliability/v14-display/tests/behavior.test.mjs
PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
  dsh-go/tooling/bunny-reliability/v14-display/tests/repro-01-resume-inactive.test.mjs
# repro-02..repro-05 同理
```

命令结果（本次最终证据）：

- `run-all.mjs` 退出码 0（未加 `--gate`；该模式表示“套件已执行”，**不代表测试全绿**）。完整运行墙钟约 **6.9s**（沙箱测得；包含 Node 测试进程启动）。
- 子步骤 `measure.mjs` 退出码 0；`measurements.json.totalWallMs = 602.1ms`（覆盖全部 469 次场景执行，不含 Node 测试进程）。
- 行为测试：`tests=12, pass=12, fail=0, skipped=0`，exitCode 0。
- 复现测试：5 个文件均 exitCode 1、各 1 个用例、1 fail；均记录为 `expectedOnV13Baseline: "fail"`，不计为通过。
- 所有证据中的绝对路径已由 `run-all.mjs` 脱敏为 `<PRODUCT_ROOT>`（`grep -R '/workspace/\|/run/csi/' evidence` 无命中）。

## 5. 模型与夹具设计

`lib/display-world.mjs` 是**离散事件虚拟时钟**，不是 Flutter engine：

- 时间单位微秒；120Hz 虚拟 vsync 周期 8.333ms（`DISPLAY_MODES`：id 1/2/3 为同分辨率 1080×2400 的 60/90/120Hz，id 4 为 1220×2712@60Hz；`preferredDisplayModeId=3` 代表最快，`0` 代表无偏好）。
- 复刻产品源码状态机：
  - `RefreshRateService`：`start()` 注册 persistent frame callback（production 路径）；`_onFrame` 每帧取消/创建 700ms Timer 并发送 `setFrameActive(true)`；`_release` 发送 false；`setMode` 取消 Timer、非 auto 清 `_active`、发送 `setRefreshRateMode`。
  - `MainActivity.applyRefreshRate`：按 `refreshMode`/`framesActive` 计算目标 `preferredDisplayModeId`，仅在变化时写入属性；`onResume` 强制 `framesActive=true`；`onPause` 清零；channel 处理 `setRefreshRateMode`/`setFrameActive`。
  - `BunnyThinkingDots` + `BunnyMotionVisibility`：1200ms 动画/1320ms 周期 Timer；TickerMode、禁用动画、路由、视口、生命周期门控。
  - 光标闪烁：聚焦输入框后每 500ms 产生一次重绘帧（按 Flutter 事实建模），但此类帧不计为“活动”。
- 所有 mock channel 调用/属性写入均记录时间、方法和参数；用于统计请求高刷时长、模式写入次数、channel 调用次数和 Timer 分配。
- 帧分类：`activity=true` 的帧来自真实用户/流式活动（启动帧、点击、按键、滚动/fling、焦点结束、流式 chunk、用户触发切换）；`activity=false` 的帧来自 ticker、光标闪烁、生命周期调度帧、思考挂载以外的纯重绘。source 变体不区分 activity（使用每帧 persistent callback），仅改法变体使用。
- 两个测量层次：
  - 5 次测量运行：每次注入最多 2ms 事件抖动（`jitterUs=2000`），seed `20261229+...`；报告**中位数 [最小,最大]**。
  - 1 次 canonical：`jitterUs=0`、seed `20261229`；用于 `measurements.json.canonical` 中的精确事件日志/最终原生状态；事件日志不参与中位数。
- 变体：
  - `source`：逐行映射基线源码语义，默认 evaluator。
  - `conservative`：700ms + 单 idle Timer + resume/模式切换清 `framesActive`，仍使用 persistent frame 回调。
  - `activity-scoped`：700ms + 单 idle Timer + 仅活动脉冲触发 + resume/模式切换清 `framesActive`；用于最小改法对比。
  - `idle-450`：仅用于验证“直接缩短全量 idle 到 450ms”的反例（4 个场景：cursor-focused-static、static-thinking、scroll-fling、fast-gestures）。

## 6. 样本规模、墙钟与模拟时间

| 项 | 数值 |
| --- | --- |
| 场景数 | 21（source/conservative/activity-scoped 全量）+ 4（idle-450 子集） |
| 组合数 | 3×21 + 4 = 67（`measurements.json` 共 67 条结果） |
| 每组合执行 | 1 预热 + 5 测量 + 1 canonical = 7 |
| 总执行次数 | 67×7 = 469 |
| 测量执行次数 | 67×5 = 335（用于中位数/范围） |
| 模拟时间合计 | 469 次执行按各场景 horizon 之和 = **8,722,000ms（8,722s = 2h25m22s）** |
| 宿主墙钟 | `measurements.json.totalWallMs=602.1ms`；`run-all` 墙钟约 6.9s（沙箱） |
| 行为测试 | 12 个用例，1 个文件，12/12 通过 |
| 最小复现用例 | 5 个文件，各 1 用例；基线 5/5 失败（预期红测） |
| 抖动/种子 | `jitterUs=2000`；seed `20261229`；canonical `jitterUs=0` |

> 模拟时间远大于墙钟是因为离散事件模型没有真实等待；**墙钟与模拟时间都不能换算为真机耗时**。

## 7. 边界与未测项

1. **不是真机 FPS/功耗测量**：所有“高刷时长/帧数/Timer 分配”都是主机虚拟时钟上的模型计数；不能当作手机刷新率、GPU 渲染帧率、系统唤醒次数、耗电或温度。主机 CPU 使用率也没有测量/不适用。
2. **未执行真实 Flutter/Dart**：沙箱无 Flutter/Dart 工具链；`FLUTTER_TEST` 跳过生产 persistent callback 的事实来自源码与模型，不是实际跑出的 Flutter 测试结果。
3. **未执行 Android/Kotlin/APK**：无 JDK 17、Android SDK/Build Tools、adb；未构建、安装、签名或发布 APK。
4. **未做真机/小米 14 实测**：无设备与 ADB；06/05 仅为流程与人工清单。未测 HyperOS 真实刷新率策略、省电模式、屏幕常亮/息屏、分屏小窗、通知栏遮挡、来电/悬浮窗、外接显示、系统动画缩放、可访问性设置与不同温度/亮度。
5. **模型简化**：假设每个请求的 vsync 都按 120Hz 到达；不模拟 GPU jank、掉帧、OEM 调度、线程阻塞、启动引擎差异；mock channel 调用立即生效。
6. **框架事实版本差异**：Flutter stable 3.50.4 的 lifecycle/光标事实≠产品移动端 pin 的保证；V14 复测应在实际构建工具链或真机上复核。
7. **未复测 V14**：V14 集成 SHA 尚未收到；当前结论只对 V13 基线 `20d96ca6` 有效。
8. **未覆盖旧 DSH 入口差异**：显示服务是共享的，但 Preview/非 Preview 的包名、窗口和入口差分未在真机验证；本报告以 ARM64 Preview 为准。
