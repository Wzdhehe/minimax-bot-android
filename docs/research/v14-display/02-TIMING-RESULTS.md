# 02 · 时序结果：源基线、变体对比与 Timer 分配

## 读数说明

- 所有数值来自 `evidence/measurements.json`；除非特别说明，均为**预热 1 次后的 5 次测量中位数 [最小,最大]**，事件抖动上限 2ms、seed `20261229`。
- “高刷”指虚拟时钟上 `preferredDisplayModeId` 指向最快显示模式（fixture 中 modeId 3 = 120Hz）的持续时间；“帧”是模型交付的 vsync 帧数。
- “总高刷”包括启动/恢复等窗口；分窗口名称与时间范围见 `lib/scenarios.mjs`。
- **这些是宿主虚拟时钟的请求高刷统计，不是手机 FPS、系统唤醒或耗电。**
- canonical 零抖动结果在 `measurements.json.results[].canonical`；其事件日志（如模式写入时刻）用于解释，因边界取整/抖动可能与 5 次中位数相差 1 个 Timer 或 0.9ms 尾巴，报告正文以中位数为主。

## 1. 源基线（`source` 变体）21 场景完整结果

表中：`setMode / T/F` 列为 `setRefreshRateMode` channel 调用数 / `setFrameActive(true)` 次数 / `setFrameActive(false)` 次数；`定时器` 为应用创建的 `refreshRateIdle` + `thinkingCycle` Timer 数；`末活` 为结束时活动应用 Timer 数；`模式写` 为 `preferredDisplayModeId` 实际属性写入次数（不是 apply 调用次数）。

| 场景 | 模拟视野(s) | 总高刷 ms（中位[范围]） | 分窗口高刷 / 帧（中位） | 模式写 | setMode / T/F | 定时器 | idle Timer | 末活 |
| --- | ---: | --- | --- | ---: | --- | ---: | ---: | ---: |
| static-reading | 12 | 1500.9 [1500.0,1501.6] | idle: 0.0ms / 0f | 2 | 1 / 1/1 | 6 | 6 | 0 |
| scroll-fling | 10 | 4192.6 [4183.3,4193.3] | scroll: 1998.4ms / 240f; afterScrollRelease: 0.0ms / 0f | 4 | 1 / 2/2 | 246 | 246 | 0 |
| fast-gestures | 12 | 5184.5 [5175.0,5192.6] | merged: 2491.7ms / 144f; gap: 0.0ms / 0f; separate: 1191.7ms / 60f; after: 0.0ms / 0f | 6 | 1 / 3/3 | 210 | 210 | 0 |
| typing-focused | 15 | 14500.0 [14491.7,14500.0] | typing: 1998.8ms / 20f; afterKeysFocused: 10000.0ms / 20f | 3 | 1 / 2/1 | 48 | 48 | 2 |
| cursor-focused-static | 15 | 14500.0 [14491.7,14500.0] | afterTapSettle: 12000.0ms / 24f | 3 | 1 / 2/1 | 32 | 32 | 2 |
| typing-then-unfocus | 10 | 6201.2 [6200.0,6208.3] | focusedIdle: 2000.0ms / 4f; afterUnfocus: 0.0ms / 0f | 4 | 1 / 2/2 | 31 | 31 | 0 |
| static-thinking | 60 | 42200.9 [42191.7,42201.6] | thinking: 39998.4ms / 4398f; thinkingAfterSend: 39000.0ms / 4278f; after: 0.9ms / 0f | 4 | 1 / 2/2 | 4406 | 4405 | 0 |
| streaming-thinking | 30 | 26400.9 [26391.7,26401.6] | stream: 17750.0ms / 1960f; afterStreamWhileThinking: 5200.0ms / 570f; after: 0.9ms / 0f | 4 | 1 / 2/2 | 2675 | 2674 | 0 |
| streaming-thinking-anim-off | 30 | 21042.6 [21033.3,21043.3] | stream: 17750.0ms / 64f; afterStreamWhileThinking: 0.0ms / 0f; after: 1.6ms / 0f | 6 | 1 / 3/3 | 72 | 72 | 0 |
| thinking-out-of-view | 20 | 8909.3 [8891.7,8909.9] | visible1: 2998.4ms / 333f; outOfView: 9.3ms / 0f; visible2: 2998.4ms / 333f; after: 0.9ms / 0f | 6 | 1 / 3/3 | 677 | 675 | 0 |
| animations-off | 12 | 2900.9 [2900.0,2901.6] | thinking: 700.0ms / 1f; quiet: 0.0ms / 0f; afterSend: 700.0ms / 1f | 6 | 1 / 3/3 | 8 | 8 | 0 |
| animations-off-mid-thinking | 12 | 5900.9 [5891.7,5901.6] | beforeOff: 2998.4ms / 333f; afterOffQuiet: 0.0ms / 0f; afterOff: 700.9ms / 1f | 6 | 1 / 3/3 | 342 | 341 | 0 |
| scroll-while-thinking | 10 | 8200.9 [8191.7,8201.6] | thinkingPreScroll: 1500.0ms / 166f; scroll: 1000.0ms / 120f; afterScroll: 2300.0ms / 249f | 4 | 1 / 2/2 | 687 | 686 | 0 |
| resume-inactive-static | 30 | 21500.9 [21500.0,21501.6] | beforePause: 0.0ms / 0f; paused: 0.0ms / 0f; afterResume: 20000.0ms / 0f | 3 | 1 / 1/1 | 6 | 6 | 0 |
| resume-inactive-with-frame | 15 | 2210.2 [2208.3,2211.6] | afterResumeFrame: 709.3ms / 1f; afterRelease: 0.0ms / 0f | 4 | 1 / 2/2 | 7 | 7 | 0 |
| resume-background-full | 15 | 2203.2 [2201.8,2208.3] | afterResume: 701.6ms / 1f; afterRelease: 0.0ms / 0f | 4 | 1 / 2/2 | 7 | 7 | 0 |
| mode-switch-max-auto-no-frame | 25 | 23500.0 [23491.7,23500.0] | max: 2800.0ms / 0f; afterAuto: 19000.0ms / 0f | 3 | 3 / 2/1 | 7 | 7 | 0 |
| mode-switch-with-frame | 25 | 5209.3 [5200.0,5209.9] | afterAuto: 709.3ms / 1f; afterRelease: 0.0ms / 0f | 4 | 3 / 3/2 | 8 | 8 | 0 |
| mode-same-no-dup | 5 | 1500.9 [1500.0,1501.6] | — | 2 | 1 / 1/1 | 6 | 6 | 0 |
| max-mode | 12 | 11500.8 [11499.9,11502.0] | foregroundMax: 3000.0ms / 0f; background: 3000.0ms / 0f; afterResume: 4000.0ms / 1f | 3 | 2 / 1/1 | 6 | 6 | 0 |
| system-mode | 8 | 1500.9 [1500.0,1501.6] | afterSystem: 0.0ms / 120f | 2 | 2 / 1/1 | 6 | 6 | 0 |

### 逐项解读

1. **静止阅读（static-reading）**：启动帧只带来 1500.9ms 高刷；2–12s 静置窗口 0ms/0 帧，最终 `preferredDisplayModeId=0`、无活动 Timer。该路径正常。
2. **滚动/惯性（scroll-fling）**：2–4s 滚动窗口 1998.4ms 高刷、240 帧（120Hz×2s，模型满帧交付）；停止后 `afterScrollRelease` 0ms；共 4 次模式写入（启动 on/off + 滚动 on + 松手 700ms 后 off）。说明 700ms 释放窗口本身工作正常，滚动高刷被保留。
3. **快速手势（fast-gestures）**：2–2.4s、2.7–3.1s、3.4–3.8s 三段间隔 300ms < 700ms，合并为 2491.7ms/144 帧；随后 1.1s 间隔 >700ms，在 4.5s 释放，6–6.5s 分段重新获得 1191.7ms/60 帧；3 次 true/false，无抖动式反复切换。
4. **打字/聚焦输入框（typing-focused / cursor-focused-static）**：焦点光标每 500ms 产生一帧，重设 700ms Timer，因此永不到期；`typing-focused` 停键后 `afterKeysFocused` 窗口 10000.0ms/20 帧仍高刷；无输入的 `cursor-focused-static` 在点击稳定后的 12s 窗口 12000.0ms/24 帧高刷，总 14500.0ms；窗口内只有 3 次模式写入（启动 on/off + 聚焦 on）。`typing-then-unfocus` 在 6s 失焦后释放，`afterUnfocus` 0ms，说明焦点存在期间才会持续占用。
5. **静态思考（static-thinking）**：思考点动画 1200ms 控制器 + 1320ms 周期 Timer；动画相邻帧间隔约 8ms，远小于 700ms，因此 2–42s 的 `thinking` 窗口 39998.4ms/4398 帧持续高刷；发消息后的 `thinkingAfterSend` 窗口 39000.0ms/4278 帧高刷；思考卸载后 700ms 释放（`after` 0.9ms 边界取整）。共 31 个思考周期，应用 Timer 创建 4406（idle 4405 + 思考周期 1）。
6. **流式思考（streaming-thinking）**：流式期间（2.5–20.25s）每 280ms 有新内容帧，高刷 17750.0ms/1960 帧；流式在 20.25s 结束后，思考点仍继续到 26.2s，导致 `afterStreamWhileThinking` 20.25–26.2s 窗口额外高刷 5200.0ms/570 帧。对照 `streaming-thinking-anim-off`：动画关闭时流式结束后 `afterStreamWhileThinking` 为 0ms/0 帧，说明额外 5.2s 完全由思考 ticker 造成。
7. **思考滚出视口（thinking-out-of-view）**：5s 滚出后 `outOfView` 0 帧、高刷 9.3ms（释放时刻落在窗口起点 5700ms 的边界取整，不是保持高刷）；`visible1/2` 各 2998.4ms/333 帧；动画停止计数 `stops=2`（出视口与卸载）。说明 `BunnyMotionVisibility` 的视口门控生效，不泄漏帧；问题是“思考在视口内时每帧都触发高刷”。
8. **动画关闭（animations-off / animations-off-mid-thinking）**：关闭动画后思考 ticker 帧 0、无 `thinkingCycle` Timer；`quiet`/`afterOffQuiet` 窗口 0ms/0 帧。剩余 700ms/1 帧来自挂载/卸载/切换动画时的普通重建帧，不是 ticker。该路径正常。
9. **滚动同时思考（scroll-while-thinking）**：思考期间 4–5s 滚动仍保留 1000.0ms 高刷/120 帧，但思考本身在滚动前后都持续占用高刷（`thinkingPreScroll` 1500ms、`afterScroll` 2300ms）。
10. **仅 inactive 恢复（resume-inactive-static）**：5s `onPause`（inactive 但不停止，Flutter `framesEnabled` 保持 true）→10s `onResume`。Flutter 从 inactive 恢复不会 `scheduleFrame()`（无状态变化），原生 `MainActivity.onResume` 却直接置 `framesActive=true` 并 `applyRefreshRate`，导致 10–30s 窗口 20000.0ms/0 帧高刷；总 21500.9ms。canonical 中原生最终 `framesActive=true`、`preferredDisplayModeId=3`、模式写入 3 次（启动 on、1508 off、10000 resume on），`setFrameActive` 只发了启动 true/false 各 1 次。若恢复后有 1 帧（`resume-inactive-with-frame`），709.3ms 后释放，证明缺少的只是“无帧也保持”的修正。
11. **完整后台恢复（resume-background-full）**：5s `onPause` + 5.1s `paused`（Flutter `framesEnabled=false`），10s 恢复时 Flutter 因 `paused→resumed` 调度 1 帧；模型 `afterResume` 701.6ms/1 帧，随后释放 `afterRelease` 0ms。该路径有界，不列为缺陷。
12. **模式切换（mode-switch-max-auto-no-frame / with-frame）**：3s 点击后 `framesActive=true`；3.2s 切 `max` 保持最快；6s 切回 `auto`。由于原生 `setRefreshRateMode` 未清 `framesActive`，且无新帧触发 Dart 的 idle Timer，6–25s 窗口保持 19000.0ms/0 帧高刷，原生最终 `framesActive=true`、`preferredDisplayModeId=3`；canonical 写入 3 次，6s 切回 auto 时没有任何写入。若切回后有 1 帧（`mode-switch-with-frame`），`afterAuto` 709.3ms/1 帧后释放，`afterRelease` 0ms；说明是“无新帧时复用陈旧 native active”的问题。
13. **同模式/模式语义（mode-same-no-dup / max-mode / system-mode）**：连续 10 次 `setMode(auto)` 只发 1 次 `setRefreshRateMode`（启动时），模式属性写入 2 次；`max` 固定最快（`foregroundMax` 3000ms；`background` 3000ms 也保持，这是 max 语义的设计结果，不作为缺陷）；`system` 模式 `afterSystem` 0ms 高刷但 120 帧正常到达，`preferredDisplayModeId=0`，从不声明偏好。

## 2. 变体对比（source / conservative / activity-scoped）

| 指标或窗口高刷 ms | source（基线） | conservative（单 Timer+清 active） | activity-scoped（推荐） |
| --- | ---: | ---: | ---: |
| scroll-fling 滚动窗口 / 帧 | 1998.4 / 240f | 1998.4 / 240f | **1998.4 / 240f** |
| scroll-fling 松手后窗口 | 0.0 | 0.0 | 0.0 |
| scroll-fling 总高刷 | 4192.6 | 4191.7 | 4191.7 |
| fast-gestures merged / separate | 2491.7 / 1191.7 | 2491.7 / 1191.7 | **2491.7 / 1191.7** |
| cursor-focused-static afterTapSettle | 12000.0 | 12000.0（未修复） | **0.0** |
| typing-focused afterKeysFocused | 10000.0 | 10000.0（未修复） | **0.0** |
| static-thinking thinkingAfterSend | 39000.0 | 39000.0（未修复） | **0.0** |
| static-thinking 总高刷 | 42200.9 | 42200.0 | **2200.0** |
| streaming-thinking afterStreamWhileThinking | 5200.0 | 5200.0（未修复） | **0.0** |
| resume-inactive-static afterResume | 20000.0 | **0.0** | **0.0** |
| mode-switch-max-auto-no-frame afterAuto | 19000.0 | **0.2**（边界） | **0.2**（边界） |
| cursor-focused-static 模式属性写入 | 3 | 3 | 4（多一次释放写入） |
| scroll-fling 应用 Timer 创建 | 246 | 7 | 7 |
| static-thinking 应用 Timer 创建 | 4406 | 65 | 5 |
| cursor-focused-static 应用 Timer 创建 | 32 | 29 | 4 |

（表中加粗表示该变体满足对应验收窗口或保留滚动高刷；0.2ms 是释放时刻落在 6000ms 窗口起点的边界取整，0 帧。）

**结论**：

- `conservative` 修复了 DEF-01/03，并把 Timer 创建量降低约 1–2 个数量级，但仍把每个 persistent frame 当活动，因此 DEF-02（光标）和 DEF-04（静态思考）仍失败，不能作为最终方案。
- `activity-scoped` 保留滚动/快速手势高刷，同时把光标、静态思考、流式结束后思考、无帧恢复和 max→auto 无帧全部压到 0ms 量级；是当前最符合“保留滚动高刷的最小改法”。它仍需要主控在产品中真实接线，本报告不把模型结果当已修复。

### 被否决的 `idle-450`（直接缩短全量 700→450ms）

| 场景 | 总高刷 ms（中位[范围]） | 模式写 | 高刷会话数 | true/false | 应用 Timer | 观察 |
| --- | --- | ---: | ---: | --- | ---: | --- |
| cursor-focused-static | 12950.0 [12941.7,12950.0] | 54 | 27 | 27/27 | 29 | 500ms 光标 > 450ms，持续闪烁切换，产生 27 个会话/54 次模式写入 |
| static-thinking | 41700.0 [41683.3,41700.0] | 4 | 2 | 2/2 | 96 | 思考帧仍把高刷保持在 41.7s，问题未解决 |
| scroll-fling | 3691.7 [3675.0,3691.7] | 4 | 2 | 2/2 | 9 | 滚动结束后的高刷尾窗被缩短，总高刷减少约 501ms |
| fast-gestures | 4433.3 [4416.7,4441.7] | 6 | 3 | 3/3 | 12 | 快速手势尾窗同样被缩短 |

因此**不能靠缩短全部 idle 间隔解决问题**；它既没有解决思考，也没有解决光标，反而削减正常滚动的高刷尾部。

## 3. Timer 分配明细与解释

应用 Timer 口径：`appTimersCreated = refreshRateIdle.created + thinkingCycle.created`；框架光标 Timer 单独统计（`frameworkCursor`）。表中为 5 次测量中位数；括号内为 canonical/owner 拆分时注明。

| 场景 | source | conservative | activity-scoped | 说明 |
| --- | ---: | ---: | ---: | --- |
| scroll-fling | 246（246 idle） | 7（7 idle） | 7（7 idle） | 基线每帧 cancel+新建 idle Timer；改法只保留一个自续排 Timer |
| fast-gestures | 210（210 idle） | 10（10 idle） | 10（10 idle） | 同上 |
| cursor-focused-static | 32（32 idle；另有 1 个框架光标 Timer） | 29（29 idle+光标） | 4（4 idle；光标 Timer 仍存在） | 光标闪烁帧数 24 不变，改法只是不把它计为活动 |
| static-thinking | 4406（4405 idle + 1 思考周期） | 65（64 idle + 1 思考周期） | 5（4 idle + 1 思考周期） | source canonical 为 4399（4398 idle + 1），差异来自抖动边界；中位数以 4406 计 |
| streaming-thinking | 2675（2674 idle + 1 思考周期） | 41（40 idle + 1 思考周期） | 38（37 idle + 1 思考周期） | 流式期间每 280ms 一帧，基线仍逐帧新建 Timer |
| resume-inactive-static | 6（6 idle） | 3 | 3 | 无帧恢复不创建新 Timer |
| mode-switch-max-auto-no-frame | 7（7 idle） | 4 | 4 | 模式切换清 active 后不等待帧 |

补充：

- 基线所有非聚焦场景结束时活动应用 Timer 为 0（无泄漏）；聚焦光标场景结束有 2 个活动 Timer（1 个 idle + 1 个框架光标 Timer），失焦场景（typing-then-unfocus）结束为 0；这是框架光标行为，不是应用 Timer 泄漏。
- `peakActiveTimers` 基线最大 2（idle + thinkingCycle 或 idle + cursor），没有随时间增长的活跃 Timer；主要问题是**创建的 Timer 数量**（每帧一个）而不是同时活跃数。
- 宿主虚拟时钟下 `static-thinking` 的 4398 个思考 ticker 帧仍会在 `activity-scoped` 中全部产生（动画没有停，只是不再触发高刷）；所以帧数不变而高刷窗口降为启动+首次挂载的 2.2s 量级。这与“保留正常滚动帧率，不靠限帧/延长间隔”一致。
