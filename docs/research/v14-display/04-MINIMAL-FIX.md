# 04 · 保留滚动高刷的最小改法（activity-scoped）与主控接线要求

> 本节是**设计与模型验证方案**，不是已合入产品的补丁。仓库产品源码、老测试、断言、CI、pin、签名、依赖锁、APK 均未修改。主控落地后应在 V14 SHA 上按 06 复测。

## 1. 问题约束

- 默认节能：静止阅读、仅光标闪烁的聚焦输入框、静态思考、仅 inactive 恢复无帧、max→auto 无帧都不应持续请求最快显示模式。
- **保留滚动高刷**：正常滚动/fling 期间不能降帧率；不靠缩短全部间隔、不靠延长全部间隔、不加电量档位、不靠禁用思考动画。
- 不改变思考动效参数：`bunny_motion.dart:75,78-86` 的 1200ms/1320ms 保留；动画可以继续跑，只是不能每帧触发高刷。
- 不改变 max/system 语义：max 固定最快，system 从不声明偏好。

## 2. 为什么否决其它选项

### 2.1 否决 `idle-450`（直接缩短全量 idle 间隔）

- `cursor-focused-static`：500ms 光标 > 450ms，模型产生 27 个高刷会话、54 次模式属性写入、高刷 12950ms（虽然低于 14500ms，但是周期性开关抖动，不是节能稳态）。
- `static-thinking`：仍高刷 41700ms，问题几乎没有改善。
- `scroll-fling`：总高刷 4192.6→3691.7ms，滚动结束尾窗从 700ms 缩到 450ms，削减正常滚动高刷尾部；`fast-gestures` 同样从 5184.5→4433.3ms。
- 结论：违反“不靠延长/缩短全部间隔掩盖问题”和“保留滚动高刷”。

### 2.2 否决只做 `conservative`

- 修复：resume-inactive-static `afterResume` 20000→0ms；mode-switch-max-auto-no-frame `afterAuto` 19000→0.2ms；静态思考 Timer 4406→65；滚动 Timer 246→7。
- 未修复：光标 `afterTapSettle` 仍 12000ms；静态思考 `thinkingAfterSend` 仍 39000ms；因为 persistent frame 仍把每个 ticker/光标帧当作活动。
- 结论：必要但不充分，不能作为最终方案。

## 3. 推荐的 `activity-scoped` 最小改法

### 3.1 策略

1. 保留 `idleAfter = 700ms` 不变。
2. `auto` 的“活动”只来自**真实会引起用户可见内容变化的来源**：
   - 滚动/fling（包括惯性/ballistic 阶段，直到滚动停止）；
   - 指针事件（按下/移动/抬起/取消）与点击；
   - 键盘/文本输入变化（`TextField.onChanged`、按键事件；不包含光标闪烁本身）；
   - 流式内容到达/追加（模型每 280ms 一帧的流式 chunk）；
   - 明确的用户触发长动画（路由转场/弹层/进度等）若需要 120Hz，则由该动画显式发活动脉冲；
   - 冷启动/首屏是否保留高刷由产品明确：模型把启动帧标为活动（保留约 1500ms 启动高刷）；若主控不标启动帧则更省电，但需确认首屏体验。
3. 以下帧**不再计为活动**：思考点 ticker 帧、光标闪烁帧、无新内容的生命周期/重绘帧、后台调度帧。它们继续由 Flutter/系统以当前系统刷新率渲染，但不会延长 auto 高刷。
4. 使用**单个 idle Timer**：记录最近活动单调时间戳；Timer 到期时若 `now - lastActivity < 700ms`，只续排剩余时间，不释放也不重置窗口；否则 `_release()`。这样滚动期间不再每帧创建/取消 Timer。
5. 状态清理：
   - `MainActivity.onResume()` 把 `framesActive=false` 并 `applyRefreshRate()`（恢复本身不等于有新帧；有活动时 Dart 会再发 `setFrameActive(true)`）；
   - `MainActivity.setRefreshRateMode` 当新模式为 `auto` 时先 `framesActive=false` 再 `applyRefreshRate()`（清除 max→auto 的陈旧 true）；
   - `framesActive` 默认值改为 `false`；
   - `onPause()` 保持清零；
   - Dart `setMode` 取消 idle、非 auto 清 `_active`；进入 auto 时不要假设 active，等真实活动再发 true。
6. 保持 `setRefreshRateMode` / `setFrameActive` channel 协议不变；只在状态跃迁时发消息，避免每帧 channel 调用。

### 3.2 模型对比结果（证据见 02）

| 场景/指标 | source 基线 | conservative | activity-scoped |
| --- | ---: | ---: | ---: |
| scroll-fling 滚动窗口高刷 / 帧 | 1998.4ms / 240 | 1998.4 / 240 | **1998.4ms / 240** |
| scroll-fling 松手后窗口 | 0.0ms | 0.0ms | 0.0ms |
| fast-gestures merged / separate | 2491.7 / 1191.7ms | 2491.7 / 1191.7 | **2491.7 / 1191.7ms** |
| cursor-focused-static afterTapSettle | 12000.0ms / 24f | 12000.0 / 24f | **0.0ms / 24f** |
| static-thinking thinkingAfterSend | 39000.0ms / 4278f | 39000.0 / 4278f | **0.0ms / 4278f** |
| streaming-thinking afterStreamWhileThinking | 5200.0ms / 570f | 5200.0 / 570f | **0.0ms / 570f** |
| resume-inactive-static afterResume | 20000.0ms / 0f | 0.0ms / 0f | **0.0ms / 0f** |
| mode-switch-max-auto-no-frame afterAuto | 19000.0ms / 0f | 0.2ms / 0f | **0.2ms / 0f** |
| static-thinking 应用 Timer 创建 | 4406 | 65 | **5** |
| scroll-fling 应用 Timer 创建 | 246 | 7 | **7** |

> 0.2ms 为释放时刻落在窗口起点 6000ms 的边界取整，事件数为 0 帧。

### 3.3 示意改动（仅说明接线，不直接应用到产品；非可编译补丁）

**Dart：`dsh-go/app/lib/performance/refresh_rate.dart`（示意）**

```dart
// 示意：保留 700ms；由真实活动调用 markActivity，而非 persistent frame 回调
static const idleAfter = Duration(milliseconds: 700);

Timer? _idle;
Duration? _lastActivity;
final _clock = Stopwatch()..start();

/// 由滚动/指针/输入/流式更新等真实活动来源调用；同一帧内可只调一次。
void markActivity() {
  if (_mode != RefreshRateMode.auto) return;
  _lastActivity = _clock.elapsed;
  _armIdle();
  if (_active) return;
  _active = true;
  _sendActive(true);
}

void _armIdle() {
  if (_idle?.isActive ?? false) return;
  _idle = Timer(idleAfter, _onIdle);
}

void _onIdle() {
  _idle = null;
  if (_mode != RefreshRateMode.auto) return;
  final last = _lastActivity;
  final elapsed = last == null ? idleAfter : _clock.elapsed - last;
  if (elapsed < idleAfter) {
    _idle = Timer(idleAfter - elapsed, _onIdle);
    return;
  }
  _release();
}

Future<void> setMode(RefreshRateMode mode) async {
  if (_mode == mode) return;
  _mode = mode;
  _idle?.cancel();
  _idle = null;
  if (mode != RefreshRateMode.auto) _active = false;
  _sendMode();
  // 进入 auto 时不要复用旧 active；native 在 setRefreshRateMode("auto") 时清 framesActive=false。
}
```

说明：
- 不再在 `start()` 里注册 persistent frame callback（除非保留仅用于调试的旁路，且绝不能恢复为活动判定）。
- `_testing` 不再用于跳过生产路径；测试通过注入活动/假时钟来覆盖 `markActivity/_onIdle/_release`。
- 实际实现中可用 Flutter 的单调帧时间戳或自己的 `Stopwatch`；关键是单 Timer + 最近活动时间。

**Kotlin：`MainActivity.kt`（示意，对应 :131-210, :239）**

```kotlin
override fun onResume() {
    super.onResume()
    if (packageName.endsWith(".bunny.preview")) io.github.ccch1mneyyy.dsh_app.bot.BunnyBrowser.attach(this)
    inForeground = true
    // 恢复不等于已经有新帧；活动由 Flutter 的 setFrameActive(true) 声明
    framesActive = false
    applyRefreshRate()
}

"setRefreshRateMode" -> {
    when (call.argument<String>("mode")) {
        "auto", "max", "system" -> refreshMode = call.argument<String>("mode")!!
    }
    if (refreshMode == "auto") framesActive = false
    applyRefreshRate()
    result.success(null)
}

private var framesActive = false // 原 :239 为 true
```

注意：
- `max` 分支仍忽略 `framesActive` 固定最快；`system` 仍返回 0 不声明。
- `onPause` 保持 `framesActive=false; applyRefreshRate()` 不变。
- 如担心切模式时旧 `setFrameActive(false)` 尚未到达，Dart 侧也可在切回 auto 时显式发送 `setFrameActive(false)`，但原生清状态是必要的兜底。

### 3.4 活动源接线清单（主控要求）

| 活动来源 | 建议接线位置（基线行号，供定位） | 要求 |
| --- | --- | --- |
| 列表滚动/fling | `bunny_home.dart:1027` `_onScrollNotification`、`:4242-4243` `NotificationListener<ScrollNotification>`、`:455/919` `scroll.addListener(_onScroll)`；任务详情 `bunny_task_detail.dart:1023,1253` 滚动通知 | 每次滚动位置变化/惯性滚动帧触发活动脉冲，**不能只在手指拖动时触发**；必须覆盖 fling 尾部，滚动立即 0 延迟获得高刷 |
| 输入框打字/聚焦 | `bunny_home.dart:3644,3733` 的 `TextField`（及任务详情输入框） | `onChanged`/按键/点击聚焦发活动脉冲；不要因光标闪烁（无输入）发脉冲 |
| 流式回复内容更新 | `bunny_home.dart:3147` 的 `streaming: row['_stream']` 渲染路径/消息状态更新点 | 每个内容块到达/文本追加发一次脉冲；若流式暂停 >700ms，高刷自然释放，恢复到达时再申请 |
| 指针/点击/拖动 | 可在 `app.dart` 外层加全局 `Listener`，或各页面交互回调 | 点击/按下/抬起/拖动算活动；避免在无交互的定时重建中误发 |
| 其它用户触发长动画 | 路由/弹层/进度等对应动画控制器（基线未逐一列出） | 如需要 120Hz，在动画存续期间显式脉冲；禁止回到 persistent frame 全局判定 |
| 启动/首屏 | 现有首屏初始化/启动帧 | 模型保留启动 1500ms 高刷；主控若不加启动脉冲只会更省电，需产品确认首屏效果 |

**不要**在 `BunnyThinkingDots` 或输入框光标/Flutter 全局 transparent/persistent frame 里调用 `markActivity`；思考动效与光标闪烁保持原动画/闪烁，不占高刷。

### 3.5 测试接缝要求（对应 DEF-V14D-05）

1. `RefreshRateService` 暴露可注入的活动/假时钟/测试模式（例如 `@visibleForTesting` 的 `markActivity()`/`resetForTest()`）；`start()` 不在 `FLUTTER_TEST` 下静默跳过生产逻辑；至少让测试能驱动 `markActivity → _onIdle → _release` 并断言 channel 序列。
2. 保留并扩展 `dsh-go/app/test/performance/refresh_rate_test.dart`：
   - 断言 `setRefreshRateMode` 与 `setFrameActive` 的顺序/次数（初始 false 状态、活动 true、700ms 后 false）；
   - 滚动/fling 持续活动：滚动期间不释放，停止后 700ms 释放；
   - 聚焦光标：无输入 2s 后仅一次释放，不反复翻转；
   - 静态思考：思考挂载但无活动时 700ms 后释放，动画帧照常计数（可注入 ticker 帧但不发活动）；
   - `inactive` 仅恢复无帧：不发送 `setFrameActive(true)`；
   - `max→auto` 无帧：`setRefreshRateMode("auto")` 后原生状态清 false（配合原生单元/仪器测试或状态检查）；
   - 动画关闭/视口外/失焦路径不泄漏 Timer（`resetForTest` 后无挂起 Timer）。
3. 把本轮 5 个复现用例（`dsh-go/tooling/bunny-reliability/v14-display/tests/repro-*.test.mjs`）作为 V14 回归门禁：修复后应全部通过；若 V14 改了语义，需更新期望并说明理由，不能静默跳过或改成恒绿。
4. 原生 Android 侧至少补 `MainActivity` 的生命周期/模式切换状态测试（仪器测试或 Robolectric，如主控工具链具备），覆盖 `onResume` 无帧与 `setRefreshRateMode("auto")` 两个分支；无工具链时按 05 人工清单验收并保留未测标记。

## 4. 交付前检查清单（给主控）

- [ ] 产品源码改动仅限于上述接线，不包含新电量档位/自然语言关键词路由/延长全部间隔/限制滚动帧率。
- [ ] `RefreshRateService` 不再把 persistent frame 当活动；思考/光标帧不触发 `setFrameActive(true)`。
- [ ] 滚动/fling 全程 `preferredDisplayModeId=3`，停止后约 700ms 释放；快速手势无闪烁抖动。
- [ ] `onResume` / `setRefreshRateMode("auto")` 清原生 `framesActive`；默认 false。
- [ ] 单 idle Timer；静态思考 40s 创建 Timer 从 4406 降到个位数（模型 5）。
- [ ] Flutter 测试真正执行生产 auto 路径并断言 `setFrameActive`；5 个复现代码接入 CI 门禁。
- [ ] 真机/小米 14 无 ADB 对照按 05 记录；真实 FPS/耗电仍未测，不得用模型值替代。
