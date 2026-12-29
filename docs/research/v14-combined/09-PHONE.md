# 09 · Phone 旧路径与禁用（PhoneTicker 需求驱动）

**对象**：V14 用 `PhoneTicker`（需求驱动 2s ticker）与 `PhoneControl` 条件门控替换 V13 无条件常驻 ticker。产品源码未改。

## 1. V14 源码事实

- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/PhoneTicker.kt:13-23`（`Demand` 内 `:20-22`）：`Demand.enabled/visible/observed/recovering/task` → `watch = enabled && visible && observed`、`repair = enabled && recovering`、`needed = task || watch || repair`；`refresh()` 仅当 `needed` 时 `schedule(2000L)`（`:39`），否则 `cancel?.invoke()`（`:35-36`）。
- `PhoneControl.kt:144-153`：`Demand(tasks.isActive, (observed || recovering) && isEnabled(), ...)`，任务清理独立于可见性；观察者/恢复由现有主线程与 keeper 提供；`:277` 到点提醒仍保留一次 5s 调度（不是常驻 2s）。
- 旧 DSH `dsh/phone` 路径与 `sink` 保留（guard G05/G06 通过）；开关关闭后 ticker 不启动/停止；重新启用恢复；旧 `A11yKeeper`/权限边界不变（G02/G03/G07/G08/G09/G13 通过）。

## 2. V13 Phone QA 原版与适配对照

| 版本 | V13 基线 | V14 目标 | 说明 |
| --- | --- | --- | --- |
| V13 原版 `tests/upstream-phone`（`qa/v14-phone @ b9b5608c`） | must-fix 0/10（预期红）、guards 13/13，`EXPECTED_RED_GREEN`，exit 0 | must-fix 10/10 通过，但 guards **9/13**（NEG-G01、G10、G11、G12 失败），exit 2 | 失败原因：原版按 V13 源码形态检查 `ticker.scheduleWithFixedDelay(...2s...)` 等字面量；V14 已改为 `PhoneTicker.schedule(2000L)`/`Demand`，导致旧 guard 误报。**不是产品回归**（must-fix 10/10 已通过） |
| 适配副本 `tests/phone-adapted` | must-fix 0/10、guards 13/13，`EXPECTED_RED_GREEN` | **must-fix 10/10、guards 13/13，`ALL_GREEN`** | 适配保留原版；新增解析 `PhoneTicker`/`schedule(2000L)` 与需求驱动虚拟时钟：`needed` 才 tick、关闭取消、重开恢复；证据行指向 `PhoneTicker.kt:20-22`、`:35-36`、`:39` 等 |
| 适配自测 | — | `tests/phone-adapted/tests/self.test.mjs` **12/12 通过**（约 1.14 s） | 防适配器自身退化 |
| `PhoneTickerTest.kt`（JVM 夹具） | 24/24 既有 Kotlin 纯测试（通知 QA）通过 | `PhoneTickerTest` **OK (4 tests)**（JDK 17 + Kotlin 2.4.0 + JUnit 4.13.2，非 Android 构建） | 覆盖需求驱动/关闭/重开/空闲到期等纯 JVM 逻辑 |

必过项覆盖（V14 适配全部通过）：Preview 默认不创建 ticker/线程；旧 DSH 关闭无监听 0 tick；关闭 + 有监听不再每 2s 重算 status；`setEnabled(false)` 300s 窗口停止、重开恢复；观察者添加一次初始推送、不周期重算；进程重启/引擎停止不复活；构造时一次性 `keep` 不执行；旧 DSH 开启时有监听仍计算状态（G12 适配后通过）；不新增电量档位/唤醒 API 或周期定时器（G02）；通知确认 30s/250ms/5–120s 保持（G04）；权限/无障碍边界保留（G03/G07/G08/G09/G13）。

## 3. 未测与边界

- 适配 QA 与 PhoneTickerTest 都是**静态源码事实 + 虚拟时钟模型**，不是 Android 运行时；未编译 APK、未启动 emulator/真机。
- 未测：真实 `HandlerThread`/Looper 行为、Binder/Shizuku、通知渠道、无障碍绑定、锁屏/Doze 下 ticker 是否如期停止、实际耗电/唤醒；`MainActivity.kt:50` / `PhonePlugin.kt:41` 仍无条件创建 `PhoneControl` 但 `PhoneControl` 本身按需驱动 ticker，冷启动计数器仍需真机确认。
- 结论：V14 针对 `DEF-V14P-01/02/03` 的需求驱动修正在可测的源码/模型/JVM 范围内通过；Android 真机与构建仍阻塞。
