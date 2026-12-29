# 00 · 执行摘要：V13 基线高刷与思考动效联合时序验收

## 验收元信息

| 项 | 值 |
| --- | --- |
| 验收类型 | 云 MCode 独立验收，V13 基线首轮（不等待 V14） |
| 仓库 / 分支 | `Wzdhehe/minimax-bot-android` / `qa/v14-display` |
| 基线 SHA | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`fix/v13-combined`，已用 `git ls-remote` 核对存在） |
| 被测 SHA | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（同基线；产品源码未改） |
| 实际运行入口 | Android ARM64 Bunny Preview：`--target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true`；`main.dart:38` 选择 `BunnyHome()`；包名 `io.github.ccch1mneyyy.dsh_app.bunny.preview`（`build.gradle.kts:70`） |
| 验收时间（UTC） | 2026-12-29（证据生成于 06:16:55Z 至 06:17:01Z） |
| 工具版本 | Node `v22.19.0`、Python `3.11.2`、git `2.39.5`、`measure.mjs` schema v1 |
| 样本规模 | 21 个场景；source/conservative/activity-scoped 全量 + idle-450（4 场景）；每组合 1 预热 + 5 测量 + 1 零抖动 canonical，共 469 次执行（335 次测量执行） |
| 时间尺度 | 模拟时间合计 8,722s（约 2 小时 25 分 22 秒）；measure 套件宿主墙钟 `totalWallMs=602.1ms`；完整 `run-all` 墙钟约 6.9s（沙箱） |

## 结论

**V13 基线不满足“默认 `auto` 下静止/思考/聚焦光标/无新帧恢复后释放高刷”的验收目标；正常滚动高刷路径本身正常。**

- 运行时缺陷 4 项（均为 P1）：DEF-V14D-01 仅 inactive 恢复无帧锁死高刷；DEF-V14D-02 聚焦光标 500ms 闪烁持续占用 auto；DEF-V14D-03 `max→auto` 无帧复用原生 `framesActive=true`；DEF-V14D-04 静态思考动效持续占用 auto。
- 测试接缝缺陷 1 项（P2）：DEF-V14D-05 `FLUTTER_TEST` 跳过生产 persistent frame 路径，现有 `refresh_rate_test.dart` 又不断言 `setFrameActive`，导致上述回归没有自动化保护。
- P0 = 0；无崩溃、无权限/账号/数据边界问题（本轮未触及这些路径）。
- 行为测试 `tests/behavior.test.mjs` 12/12 通过；5 个最小复现用例在基线上均失败（预期红测，不能计为通过）。

## 源基线核心结果（中位数 [范围]，单位 ms；虚拟时钟）

| 场景 | 关键窗口 | 关键窗口高刷 / 帧 | 总高刷时长 | 模式属性写入 | 应用 Timer 创建 | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `static-reading` | 静置 2–12s | 0.0 / 0 | 1500.9 [1500.0,1501.6] | 2 | 6 | 通过（仅启动 1.5s） |
| `scroll-fling` | 滚动 2–4s | 1998.4 / 240 | 4192.6 [4183.3,4193.3] | 4 | 246 | 通过（保留滚动高刷，松开 700ms 后 0） |
| `fast-gestures` | 合并 2–4.5s；分段 6–7.2s | 2491.7 / 144；1191.7 / 60 | 5184.5 [5175.0,5192.6] | 6 | 210 | 通过 |
| `cursor-focused-static` | 点击后 3–15s | 12000.0 / 24 | 14500.0 [14491.7,14500.0] | 3 | 32 | **失败：DEF-V14D-02** |
| `typing-focused` | 停键后 5–15s | 10000.0 / 20 | 14500.0 [14491.7,14500.0] | 3 | 48 | **失败：DEF-V14D-02** |
| `static-thinking` | 思考 2–42s | 39998.4 / 4398 | 42200.9 [42191.7,42201.6] | 4 | 4406 | **失败：DEF-V14D-04** |
| `streaming-thinking` | 流式结束后思考 20.25–26.2s | 5200.0 / 570 | 26400.9 [26391.7,26401.6] | 4 | 2675 | **失败：DEF-V14D-04** |
| `resume-inactive-static` | 恢复后 10–30s | 20000.0 / 0 | 21500.9 [21500.0,21501.6] | 3 | 6 | **失败：DEF-V14D-01** |
| `mode-switch-max-auto-no-frame` | 切回 auto 后 6–25s | 19000.0 / 0 | 23500.0 [23491.7,23500.0] | 3 | 7 | **失败：DEF-V14D-03** |
| `resume-background-full` | 恢复后 10–15s | 701.6 / 1 | 2203.2 [2201.8,2208.3] | 4 | 7 | 通过（完整后台恢复有界） |

> 更完整结果和所有场景见 [02-TIMING-RESULTS.md](02-TIMING-RESULTS.md)。

以下路径经模型验证正常，不列为缺陷：

- 思考滚出缓存视口：`outOfView` 0 帧，高刷仅 9.3ms 边界取整，回视口重新启动；动画关闭：ticker 帧 0，静置窗口 0ms；
- 完整后台（paused）恢复：Flutter 调度 1 帧，701.6ms 后释放；`inactive` 恢复后有后续帧：709.3ms 释放；
- 同模式重复 `setMode` 不产生重复 channel 调用；`system` 模式从不声明偏好；`max` 按设计保持最快模式。

## 最小改法摘要（详见 04）

- 直接缩短 `idleAfter`（如 450ms）被否决：会削减滚动结束后的高刷尾窗（`scroll-fling` 总高刷 4192.6→3691.7ms），且光标仍导致 27 个高刷会话/54 次模式写入；静态思考仍保持 41700ms。
- 只做“保守修复”（单 Timer + resume/模式切换清零）可修复 DEF-01/03 并把静态思考 Timer 从 4406 降到 65，但光标和思考仍会持续触发，DEF-02/04 仍在。
- 推荐的 **activity-scoped**：仅真实活动脉冲（滚动/惯性滚动、指针、键盘/输入变化、流式内容更新、明确的用户触发动画）驱动 auto；700ms 保持不变；单 idle Timer；`onResume` 与 `setRefreshRateMode("auto")` 清 `framesActive`。模型结果：
  - 滚动 `scroll-fling` 窗口仍为 1998.4ms/240 帧，松手后 0ms；快速手势合并 2491.7ms、分段 1191.7ms 不变；
  - `cursor-focused-static` `afterTapSettle` 0ms/24 帧（动画照常，但不占高刷）；
  - `static-thinking` `thinkingAfterSend` 0ms/4278 帧；`streaming-thinking` 流式结束后 0ms；
  - `resume-inactive-static` 恢复后 0ms；`mode-switch-max-auto-no-frame` 切回 auto 后 0.2ms/0 帧（边界取整）；
  - 静态思考应用 Timer 创建 4406→5，滚动 Timer 246→7。
- **重要**：以上是模型变体结果，不是产品已修复。主控需按 [04-MINIMAL-FIX.md](04-MINIMAL-FIX.md) 接线，再在 V14 SHA 上复测。

## 主控接线要求（摘要）

1. `refresh_rate.dart`：停止把 persistent frame 当作活动；增加显式活动脉冲入口，由滚动（含 fling 惯性阶段）/指针/输入/流式更新调用；保留 700ms；单个可复用 idle Timer，不逐帧创建/取消。
2. `MainActivity.kt`：`onResume()` 置 `framesActive=false` 再 `applyRefreshRate()`；`setRefreshRateMode("auto")` 先清 `framesActive=false`；默认值改为 `false`；`onPause()` 继续清零；保持 max/system 语义不变。
3. Dart 与原生两侧在进入 auto 时都不能保留上一模式/上次会话的 active 状态；进入 auto 后等真实活动再发 `setFrameActive(true)`。
4. 测试接缝：生产 auto 路径必须在 Flutter 测试中实际执行，不再因 `FLUTTER_TEST` 跳过；补充 `setFrameActive` 断言与上述 5 个回归场景（至少覆盖光标、静态思考、inactive-only 恢复、max→auto 无帧、滚动高刷保留）。
5. 其它用户触发的长动画（路由/弹层等）如需要 120Hz，由该动画显式发活动脉冲；禁止重新退化为“每个 persistent frame 都算活动”，否则思考/光标回归会复现。
6. 保持既有边界：不新增电量档位、不限制滚动帧率、不靠延长全部间隔掩盖问题、不接入真实账号/手机/付费模型。

## 剩余风险与未测项

- **未执行真实 Flutter widget test / Dart 编译**：沙箱无 Flutter/Dart 工具链；模型是离散事件模拟，不是 Flutter engine。
- **未执行 Android/Kotlin 编译、instrumentation 或 APK 构建**：沙箱无 JDK 17、Android SDK/Build Tools、adb；未产出或修改 APK。
- **未做真机/小米 14 实测**：无真机、无 ADB；[05-XIAOMI14-NO-ADB.md](05-XIAOMI14-NO-ADB.md) 是人工对照清单，不能当作已实测结果。无手机 FPS、耗电、系统唤醒、温度数据。
- **模型假设**：每次请求的 vsync 都按 120Hz 交付，未模拟 GPU jank、OEM 刷新率策略（HyperOS/OriginOS/ColorOS）、系统电源状态、分屏/小窗差异；鼠标/键盘/手柄等外设未测。
- **框架事实版本**：光标 500ms 与 lifecycle 行为取自 Flutter stable 3.50.4 固定 commit，不代表产品移动端 pin 的精确实现；需在 V14 真机/构建工具链中复核。
- **V14 未复测**：尚未收到 V14 集成 SHA；收到后按 06 流程在同一对话复测，首轮结果仅对应 V13 基线。
