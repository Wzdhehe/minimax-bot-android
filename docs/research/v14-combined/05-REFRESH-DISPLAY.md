# 05 · 高刷与显示交互（V14 联合调整）

**被测改动**：目标相对 V13 调整了 `refresh_rate.dart`、新增 `bunny_refresh.dart`、`app.dart` 包装与 `MainActivity.kt` onResume 行为（`f411d72f`）。产品源码未改。

## 1. 源码事实（V14 实测）

| 事实 | V14 | V13 基线 |
| --- | --- | --- |
| `RefreshRateService.idleAfter` | 700 ms（`refresh_rate.dart:29`） | 700 ms |
| `start({bool interactionOnly = false})` | 存在；`interactionOnly` 时不注册 persistent frame callback（`:39-44`） | 不存在，总是 `addPersistentFrameCallback` |
| `endInteraction()` / `interaction()` | 存在（`:58-70`）；`setMode` 调 `endInteraction` | 无 |
| `BunnyRefresh` widget | 存在（`bunny_refresh.dart`，61 行）；监听 `onPointerDown/Move/Signal/Up` 与 `ScrollUpdateNotification`；非 resumed 时 `endInteraction`；dispose 也 end | 不存在 |
| `app.dart` 使用 | 用 `BunnyRefresh` 包装 Bunny 树；`start(interactionOnly: true)` | 否 |
| `MainActivity` | 默认 `framesActive=false`；只在非 Bunny 路径的 resume 恢复 `true` | 默认 `true`；resume 强制 `true` |
| `bunny_v14_refresh_test.dart` | 存在（52 行），源码包含 touch/fling/resume/mode 断言 | 不存在 |

## 2. 虚拟时钟模型结果（`refresh-probe.mjs`）

**边界：由源码派生的虚拟时钟模型，不是 Flutter/Dart 测试，也不是手机真实刷新率、耗电或 FPS。**

V14：11/11 通过（`refresh-v14.json`）。V13 对照：6/6 通过（`refresh-v13.json`，用于确认复现旧缺陷）。

| 检查 | V14 实测 | V13 基线对照 |
| --- | --- | --- |
| R1 静态启动不锁高刷 | 0 ms | 冷启动无帧仍锁 5,000 ms（旧缺陷） |
| R2 惯性长滚持续续期，最后一次更新约 700 ms 后释放 | 高刷 4,700 ms，窗口 [1000, 5700] ms | — |
| R3 光标闪烁不续期（仅初始点击窗口） | 25 帧闪烁仅高刷 700 ms，窗口 [500, 1200] ms | 光标闪持续高刷 13,200 ms（旧缺陷） |
| R4 思考动画不续期 | 4,800 帧动效高刷 0 ms | 思考动画持续 42,691.667 ms（旧缺陷） |
| R5 返回前台无新帧不续期 | 空窗口（0 ms） | 返回前台锁 12,000 ms（旧缺陷） |
| R6 返回后仅触摸续期并释放 | 高刷 700 ms，窗口 [7000, 7700] ms | — |
| R7 `max` 固定；切回 `auto` 无新帧立即释放；随后触摸再激活 | 高刷 3,700 ms；窗口 [2000,2500]（auto 触摸→释放）、[2500,5000]（max）、[8000,8700]（auto 触摸）；setFrameActive / setRefreshRateMode 转换符合预期 | `max→auto` 保持锁 12,000 ms（旧缺陷） |
| R8 被动流式帧不续期 | 0 ms | — |
| R9 长滚结束后光标阶段不再续期 | 高刷 2,691.667 ms，窗口 [1000, 3691.667] ms | — |
| R10 `max` 固定到 `system` | 窗口 [1000,4000] ms，system 不声明 | — |

## 3. display QA 原版与适配副本

| 工具版本 | V13 基线 | V14 目标 | 说明 |
| --- | --- | --- | --- |
| V13 原版（`tests/upstream-display`，来自 `qa/v14-display`） | behavior 12/12；repro 0/5（预期红） | behavior 12/12；repro **3/5** | repro-03 失败：`afterAuto 19000ms > 750ms; frames=0; nativeFramesActive=true`；repro-05 失败：`FLUTTER_TEST` 跳过 + 旧 refresh_rate_test 不测 `setFrameActive`。原因：原版按 V13 源码形态建模（persistent frame / setMode 不清 framesActive / 检查旧测试名）；**不是产品行为回归** |
| 适配副本（`tests/display-adapted`） | behavior 12/12；repro 0/5（预期红） | behavior 12/12；repro **5/5** | 适配内容：解析 `start({interactionOnly})`、`endInteraction()`、`bunny_refresh.dart` 与 `bunny_v14_refresh_test.dart`；虚拟模型仅将 scroll/tap 作为续期；`setMode` 触发 `endInteraction`；修复 V14 零 timer 时 `timerStats.byOwner` 未初始化；启动计数按 `interactionOnlyStart` 条件化。原版完整保留 |
| 适配后 V14 源码事实 | — | `interactionOnlyStart=true`、`setModeEndsInteraction=true`、`resumeClearsFramesActive=true`、`persistentFrameCallback=false`、`bunnyRefreshWidget=true`；识别 `bunny_v14_refresh_test.dart`，`assertsSetFrameActive=true`、`assertsInteractionOnly=true` | — |

## 4. 未测与边界

- `bunny_v14_refresh_test.dart` **未运行**（无 Flutter/Dart SDK），不计通过；宿主虚拟模型不能替代它。
- 真机刷新率、FPS、触控延迟、耗电、温升、系统 LTPO/刷新率切换均未测（阻塞）。
- 未观察到新增常驻定时器/轮询或对正常滚动帧率的限制（源码核对 + 模型：Bunny 只在触摸/滚动续期，700 ms 后释放；无电量档位）。
