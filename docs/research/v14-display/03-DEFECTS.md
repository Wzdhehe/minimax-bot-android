# 03 · 缺陷、复现与观察项

## 缺陷总表

| ID | 严重度 | 状态 | 标题 | 基线复现 |
| --- | --- | --- | --- | --- |
| DEF-V14D-01 | P1 | CONFIRMED（模型+源码） | 仅 inactive→resumed 且无新帧时 auto 被原生 `framesActive=true` 锁死 | `repro-01-resume-inactive.test.mjs` 失败 |
| DEF-V14D-02 | P1 | CONFIRMED（模型+源码+框架事实） | 聚焦输入框 500ms 光标闪烁持续占用 auto 高刷 | `repro-02-cursor-focus.test.mjs` 失败 |
| DEF-V14D-03 | P1 | CONFIRMED（模型+源码） | max→auto 且无后续帧时复用陈旧 native `framesActive=true` | `repro-03-mode-switch.test.mjs` 失败 |
| DEF-V14D-04 | P1 | CONFIRMED（模型+源码） | 静态思考点动画（1200ms/1320ms）每帧触发高刷，700ms 释放永不生效 | `repro-04-thinking-idle.test.mjs` 失败 |
| DEF-V14D-05 | P2 | CONFIRMED（源码审计） | `FLUTTER_TEST` 跳过生产 persistent frame 路径，现有测试不断言 `setFrameActive` | `repro-05-test-seam.test.mjs` 失败 |

P0 = 0。以下严重度为验收内部分级：P1 为默认能耗策略的确定性行为缺陷；P2 为测试/可维护性缺口；不涉及权限、账号隔离、数据或安全边界。

---

## DEF-V14D-01 · 仅 inactive 恢复且无新帧时 auto 保持高刷

- **文件/行号**：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt:131-138`：`onResume()` 在 `:136` 无条件 `framesActive = true` 后 `:137` 调用 `applyRefreshRate()`。
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt:151-166`：`applyRefreshRate()` 在 auto 且 `framesActive=true` 时写入最快模式（`preferredDisplayModeId=3`）。
  - `dsh-go/app/lib/performance/refresh_rate.dart:44,59-72`：生产环境注册 persistent frame callback；只有新帧才会重置 700ms idle Timer 并最终 `_release()`。
  - Flutter 框架事实：`scheduler/binding.dart:416-430` 中 `inactive` 保持 `framesEnabled=true`；`:878-886` 仅在 `framesEnabled` 从 false 变 true 时 `scheduleFrame()`；所以 `inactive→resumed` 不产生新帧。
- **最小复现**：`tests/repro-01-resume-inactive.test.mjs`（场景 `resume-inactive-static`）：
  ```bash
  cd <PRODUCT_ROOT>
  PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
    dsh-go/tooling/bunny-reliability/v14-display/tests/repro-01-resume-inactive.test.mjs
  ```
- **期望**：仅 inactive 后恢复且没有任何新帧/活动脉冲时，auto 不应重新声明最快模式；若随后有一帧，则在 700ms 内释放（模型阈值设为 ≤750ms）。
- **实测（5 次中位数 / canonical 断言）**：`afterResume`（10–30s）高刷 **20000.0ms**、**0 帧**、模式属性写入 3 次；canonical 最终 `preferredDisplayModeId=3`、`native.framesActive=true`、`channelCounts.setRefreshRateMode=1`、`setFrameActiveTrue=1`/`False=1`；总高刷 21500.9 [21500.0,21501.6]ms；`tailHighAfterLastFrameMs=20700`。repro 首错：`afterResume high refresh 20000ms > 750ms; frames=0 writes=3 preferredMode=3 nativeFramesActive=true`。
- **对比正常路径**：`resume-background-full`（paused→resumed，Flutter 调度 1 帧）701.6ms 后释放；`resume-inactive-with-frame`（恢复后 5ms 有一帧）709.3ms 后释放。缺陷只在“无新帧”的分支触发。
- **修复方向**：见 04（onResume 清零 framesActive；不把恢复本身当作活动；活动脉冲驱动）。

---

## DEF-V14D-02 · 聚焦输入框 500ms 光标闪烁持续占用 auto

- **文件/行号**：
  - `dsh-go/app/lib/performance/refresh_rate.dart:29`：`idleAfter = 700ms`。
  - `dsh-go/app/lib/performance/refresh_rate.dart:59-66`：每个 persistent frame 取消并重建 700ms Timer，然后保持/发送 active。
  - Flutter 框架事实：`widgets/editable_text.dart:111` 光标半周期 500ms；`:4909-4915` 周期 Timer；`:4856-4864` 光标颜色变化使可编辑文本重绘产生一帧。500ms < 700ms 导致 Timer 永不到期。
  - 输入框挂载位置（接线参考）：`bunny_home.dart:3644,3733`（TextField），`bunny_task_detail.dart` 同页；本轮未改这些文件。
- **最小复现**：`tests/repro-02-cursor-focus.test.mjs`（场景 `cursor-focused-static`）：
  ```bash
  PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
    dsh-go/tooling/bunny-reliability/v14-display/tests/repro-02-cursor-focus.test.mjs
  ```
- **期望**：点击/聚焦输入框可视为一次活动（最多保留 700ms 高刷尾窗）；之后仅光标闪烁、没有输入/滚动/流式新内容时，`afterTapSettle` 窗口高刷应 ≤50ms（模型 0ms），光标仍可每 500ms 正常闪烁。
- **实测**：`cursor-focused-static` 的 `afterTapSettle`（3–15s）高刷 **12000.0ms**、**24 帧**；总高刷 14500.0ms；模式属性写入 3；应用 idle Timer 创建 32；框架光标 Timer 1；结束时 2 个活动 Timer。`typing-focused` 停键后的 `afterKeysFocused`（5–15s）也为 10000.0ms/20 帧，总 14500.0ms。repro 首错：`afterTapSettle high refresh 12000ms > 50ms; frames=24 writes=3 (cursor blink every 500ms < 700ms idleAfter)`。
- **对照**：`typing-then-unfocus` 在 6s 失焦后 `afterUnfocus` 0ms/0 帧，说明焦点存在是持续高刷的唯一原因；`animations-off` 不涉及焦点，不影响此缺陷。
- **备注**：`typing-focused` 本身输入期间高刷是正常需求；缺陷是停键后从光标闪烁到无限期保持的 10s+ 窗口。

---

## DEF-V14D-03 · max→auto 且无后续帧时复用陈旧 native `framesActive`

- **文件/行号**：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt:199-210`：`setRefreshRateMode` 只改 `refreshMode` 后调用 `applyRefreshRate()`，没有在切回 `auto` 时清 `framesActive`。
  - `MainActivity.kt:151-166`：`max` 分支忽略 `framesActive` 直接选最快；切回 auto 时目标仍为最快，且 `applyRefreshRate` 因目标未变化早退（不产生新写入）。
  - `dsh-go/app/lib/performance/refresh_rate.dart:51-57`：`setMode` 在 `mode != auto` 时清 Dart `_active`，但不发送 `setFrameActive(false)`；切回 auto 后若无新帧，不会建立/触发 idle Timer 释放。
- **最小复现**：`tests/repro-03-mode-switch.test.mjs`（场景 `mode-switch-max-auto-no-frame`）：
  ```bash
  PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
    dsh-go/tooling/bunny-reliability/v14-display/tests/repro-03-mode-switch.test.mjs
  ```
- **期望**：切回 auto 且之后没有新帧/活动时，不应复用切 max 之前/点击留下的 `framesActive=true`；`afterAuto`（6–25s）高刷应 ≤750ms（模型 0ms 量级），原生状态应为 false / `preferredDisplayModeId=0`。切回 max 前的 max 2800ms 高刷本身符合 max 语义，不算缺陷。
- **实测**：`afterAuto`（6–25s）高刷 **19000.0ms**、**0 帧**；总高刷 23500.0 [23491.7,23500.0]ms；模式属性写入 3 次（启动 on、1508 off、3008 点击 on；6000 切回 auto 无新写入）；canonical 最终 `preferredDisplayModeId=3`、`native.framesActive=true`；`tailHighAfterLastFrameMs=21991.667`。repro 首错：`afterAuto high refresh 19000ms > 750ms; frames=0 writes=3 preferredMode=3 nativeFramesActive=true`。
- **对照**：`mode-switch-with-frame` 在 6.005s 有一帧，`afterAuto` 709.3ms/1 帧后释放，`afterRelease` 0ms；`mode-same-no-dup` 连续同模式调用只发 1 次 `setRefreshRateMode`。缺陷仅在“切回 auto 后无新帧”的路径。
- **修复方向**：`MainActivity` 在 `refreshMode == "auto"` 的模式切换时清 `framesActive=false`；Dart `setMode` 同步清 `_active`/取消 idle；不要依赖后续帧来清状态。

---

## DEF-V14D-04 · 静态思考动效持续占用 auto（700ms 释放冲突）

- **文件/行号**：
  - `dsh-go/app/lib/performance/refresh_rate.dart:29,59-66`：每帧重置 700ms idle Timer。
  - `dsh-go/app/lib/bunny/bunny_motion.dart:75`：`AnimationController(duration: 1200ms)`；`:78-86`：`_motion.forward(from: 0)` + `Timer.periodic(1320ms, (_) => _motion.forward(from: 0))`。1200ms 动画覆盖 1200ms，周期 1320ms 的间隔仅 120ms，远小于 700ms，因此思考挂载期间帧连续不断。
  - `dsh-go/app/lib/bunny/bunny_motion_visibility.dart:66-71`：`play = _active && _enabled && _inView && (state == null || state == resumed)`。该门控只保证视口外/动画关闭时停止，不等于“在视口内时不高刷”；视口内思考应继续显示动画，但不应该每帧申请 120Hz。
  - 挂载位置（接线参考）：`bunny_home.dart:4431` `const BunnyThinkingDots()`，`bunny_home.dart:3147` `streaming: row['_stream'] == true`；本轮未改这些文件。
- **最小复现**：`tests/repro-04-thinking-idle.test.mjs`（场景 `static-thinking`）：
  ```bash
  PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
    dsh-go/tooling/bunny-reliability/v14-display/tests/repro-04-thinking-idle.test.mjs
  ```
- **期望**：按本轮验收目标（默认节能、静止阅读/静态思考不靠动效持续占用高刷），发消息后 3–42s 的 `thinkingAfterSend` 窗口内，仅有思考点动画、没有滚动/输入/流式新内容时，高刷应 ≤50ms（模型建议 0ms，允许最初挂载/点击的 700ms 尾窗）；思考动画本身仍应继续以系统刷新率运行，不得被禁用（动画关闭场景另行验证）。
- **实测**：`static-thinking`：
  - `thinking`（2–42s）高刷 **39998.4ms** / **4398 帧**；
  - `thinkingAfterSend`（3–42s）高刷 **39000.0ms** / **4278 帧**；
  - 总高刷 42200.9 [42191.7,42201.6]ms；应用 Timer 创建中位数 **4406**（其中 4405 个 refreshRateIdle + 1 个 thinkingCycle；canonical 4399/4398+1）；模式属性写入 4；thinking 帧 4398、31 个周期、1 次停止；
  - 思考卸载 42s 后 700ms 释放（`after` 0.9ms 边界取整）。
  - repro 首错（canonical）：`thinkingAfterSend high refresh 39000ms > 50ms; frames=4273 motionFrames=4391 timers=4399`。
- **流式对照**：`streaming-thinking` 在流式结束后思考仍持续 26.2s，`afterStreamWhileThinking` 额外高刷 **5200.0ms/570 帧**；`streaming-thinking-anim-off` 同一流式时间线关闭动画后该窗口 **0ms/0 帧**，绑定缺陷来自思考 ticker 而非流式内容本身。
- **视口对照**：`thinking-out-of-view` 出视口窗口 0 帧/9.3ms 边界，说明不是帧调度泄漏；问题是“视口内 ticker 每帧都走 persistent frame 活动判定”。
- **修复方向**：见 04（thinking ticker 帧不计为活动；不改变 1200/1320 动画参数；不要用缩短全局 700ms 或禁用动画掩盖）。
- **产品策略说明**：如果产品要明确选择“思考动画期间保留 120Hz”作为例外，需在验收标准/设置中明示并由主控确认；按本轮“默认节能 + 检查静态/流式思考”的验收口径，当前行为判为缺陷。

---

## DEF-V14D-05 · `FLUTTER_TEST` 跳过生产 auto 帧路径，测试未断言 `setFrameActive`

- **文件/行号**：
  - `dsh-go/app/lib/performance/refresh_rate.dart:44`：`if (!_testing) WidgetsBinding.instance.addPersistentFrameCallback(_onFrame);`
  - `dsh-go/app/lib/performance/refresh_rate.dart:48`：`_testing = Platform.environment.containsKey('FLUTTER_TEST')`。
  - `dsh-go/app/test/performance/refresh_rate_test.dart:36-64`：现有 3 个测试名 `the stored choice loads and saves`、`the default is auto, and old installs read as auto`、`mode changes reach the platform once`，只断言 `setRefreshRateMode` 序列，未断言 `setFrameActive`，也未覆盖 idle 释放/恢复/模式切换无帧/光标/思考。
- **最小复现**：`tests/repro-05-test-seam.test.mjs`（静态源码审计，场景 `AUDIT-01`）：
  ```bash
  PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
    dsh-go/tooling/bunny-reliability/v14-display/tests/repro-05-test-seam.test.mjs
  ```
- **期望**：生产 auto 路径（帧活动判定、idle 释放、`setFrameActive` channel 调用）在 Flutter 测试中可执行、可断言；测试不得因为 `FLUTTER_TEST` 就完全跳过生产路径，或必须用等价的可注入帧/时钟接缝覆盖。
- **实测**：`facts.flags.testingSkipsPersistent=true`、`facts.flutterTest.assertsSetFrameActive=false`、测试名如 JSON 所示；repro 首错：`FLUTTER_TEST skips addPersistentFrameCallback=true; refresh_rate_test asserts setFrameActive=false; test names=[...]`。
- **说明**：这是审计/测试覆盖缺陷，不是运行时功能直接失败；它使 DEF-01..04 无法被现有测试捕获。修复方向见 04（测试接缝与回归用例清单）。

---

## 非缺陷观察项与正常路径

### OBS-V14D-01（P3）· 每帧创建/取消 idle Timer 的分配开销

- `refresh_rate.dart:59-66` 每帧 `_idle?.cancel()` 再 `Timer(idleAfter, _release)`；模型统计：
  - `scroll-fling` 2s 滚动期间应用 Timer 创建 **246** 个（每帧 1 个）；`fast-gestures` **210** 个；`static-thinking` 40s 思考 **4406** 个（4405 idle + 1 思考周期）；`streaming-thinking` 2675 个。
  - 同时活跃 Timer 峰值只有 2，结束时非聚焦场景 0；因此不是 Timer 泄漏，但产生大量短命对象/取消操作，属于可消除的开销。
- `activity-scoped` 单 Timer 方案把上述数字降为 7 / 10 / 5 / 38；推荐在最小改法中一并处理。

### 正向验证（不是缺陷）

| 行为 | 证据 | 结论 |
| --- | --- | --- |
| 静止阅读释放 | `static-reading` idle 窗口 0ms/0 帧，最终 `preferredDisplayModeId=0` | 通过 |
| 滚动尽保持高刷、松手 700ms 释放 | `scroll-fling` scroll 1998.4ms/240 帧，after 0ms | 通过 |
| 快速手势合并不抖动 | `fast-gestures` merged 2491.7ms，gap 0ms，separate 1191.7ms | 通过 |
| 思考出视口停止 ticker、回视口重启 | `thinking-out-of-view` outOfView 0 帧，visible1/2 各 333 帧，stops=2 | 通过 |
| 动画关闭无 ticker 帧 | `animations-off` motionFrames=0、quiet 0ms；`animations-off-mid-thinking` afterOffQuiet 0ms | 通过 |
| 完整后台恢复有界 | `resume-background-full` afterResume 701.6ms/1 帧，afterRelease 0ms | 通过 |
| 模式切换后有帧时释放 | `mode-switch-with-frame` afterAuto 709.3ms/1 帧，afterRelease 0ms | 通过 |
| 同模式不重复调用 | `mode-same-no-dup` setRefreshRateMode=1，模式写=2 | 通过 |
| system 不声明偏好 | `system-mode` preferredDisplayModeId=0，afterSystem 0ms 高刷、120 帧 | 通过 |
| max 固定最快 | `max-mode` foregroundMax 3000ms、preferredDisplayModeId=3 | 按设计；background 3000ms 也保持最快是 max 语义结果，不列缺陷 |
| 失焦后释放 | `typing-then-unfocus` afterUnfocus 0ms/0 帧 | 通过（前提是显式失焦） |

### 边界与未判定/未测

- 未在真实 HyperOS/小米 14 上验证刷新率开关、屏幕刷新率浮层、省电模式、温度降频、GPU jank、分屏/小窗、悬浮窗、通知栏遮挡等；模型假设每次 vsync 都按时到达，不是真机测量。
- 未测量手机耗电、系统唤醒、温度、FPS；主机 CPU/帧回调/Timer 次数不能替代这些指标。
- 未判定 max 模式后台保持最快是否影响功耗（无真机/系统级测量；按源码 max 语义保持）。
- 未执行真实 Flutter widget test/Android instrumentation/APK 构建；工具链缺失，相关项目 BLOCKED/NOT_RUN，不计入通过。
