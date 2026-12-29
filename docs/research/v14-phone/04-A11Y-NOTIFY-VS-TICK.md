# 04 · 区分 2 秒检查、通知确认计时与真正的无障碍服务

> 目标：确认“关/开、系统受限、无监听、观察者增删、App 退后台、任务结束、停止、重启”等场景中，哪些计时在跑、哪条属于无障碍服务、哪些只是旧手机控制的框架轮询。

## 1. 机制对照

| 机制 | 触发/周期 | 关闭（Phone Use 未启用/旧开关 false）时 | 源码 |
|---|---|---|---|
| **2 秒 tick**（旧 PhoneControl 状态轮询） | `scheduleWithFixedDelay({ tick() }, 2, 2, SECONDS)`，进程存活期间每 2 s | **仍在跑**（Preview 与旧 DSH 均如此）；无 sink 时只 1 次 prefs 读 + 内存检查；有 sink 时再算完整 `status()` | `PhoneControl.kt:149,536-544` |
| 启动一次性 keep | `ticker.execute(::keep)` 在 `PhoneControl.init` 执行 1 次 | **仍执行 1 次**（关闭时立即返回，仅 1 次 prefs 读；不读写 Settings） | `PhoneControl.kt:151`、`A11yKeeper.kt:41-48` |
| 引擎就绪 5 s 检查 | `onEngineReady()` 后一次性 `ticker.schedule({ checkReached() }, 5, SECONDS)` | 仅旧 DSH 引擎就绪路径调用；Preview 默认不调用 | `PhoneControl.kt:254-257` |
| 无障碍自动恢复（旧） | 只在 `on && !connected && granted` 时读 `Settings.Secure`，必要时 ADD/REBIND 写设置；REBIND 在 ticker 线程 sleep 1 s；退避 5 s..10 min | **不可达**：旧 `PhoneA11yService` 无 manifest 声明、`WRITE_SECURE_SETTINGS` 被 remove；关闭时 `granted=false` 短路 | `A11yKeeper.kt:41-66,110-145,172-181`；`main/AndroidManifest.xml:14`；`release.py:99-100` |
| 通知确认等待（旧手机确认） | `NotificationGate.ask()` 中 `latch.await(timeoutMs, MILLISECONDS)` 阻塞等待用户点通知；`confirm()` 将超时 clamp 到 5–120 s | 只有发起了确认请求才存在；与 2 s tick 无关；不轮询 | `NotificationGate.kt:67,238` |
| 提示（prompt）30 s deadline | 引擎提示 ticket：30 000 ms deadline；ticket 存活期间主线程 `postDelayed(..., min(250, remaining))` 轮询；启动/展示等待每 100 ms | 仅在存在 prompt ticket 时；默认不创建 ticket | `PhonePrompts.kt:45,111,163` |
| Bunny phone=start 60.1 s 到期 | 接受 `phone=start` 且成功才 `postDelayed({ gate.expire() }, 60_100)` 一次 | 默认不执行；一次性，不是周期任务 | `BunnyPhoneHost.kt:81-83`；`PhoneFlow.kt:116,157-162` |
| **真正的无障碍服务（旧）** `PhoneA11yService` | 无 declaration，系统无法绑定 | **不存在运行实例** | 仅有资源 `src/main/res/xml/phone_accessibility_service.xml`；三个 manifest 均无 `PhoneA11yService` 声明 |
| **真正的无障碍服务（Bunny）** `BunnyPhoneService` | 清单 `enabled=false`；安装+开启插件后组件置 ENABLED，仍需用户在系统设置开启无障碍才会绑定；服务存活时才有 `monitor` 单线程 | **不绑定**（默认禁用且未在系统设置开启） | `src/bunny/AndroidManifest.xml:30-37`；`BunnyPhoneHost.kt:89-103,119-126`；`BunnyPhoneService.kt:52-65` |
| Bunny Host 其它周期任务 | 扫描 `BunnyPhoneHost + PhoneFlow + BunnyPhoneService` 中无 `scheduleAtFixedRate/scheduleWithFixedDelay` | 无 | 扫描 `bunny.hasOtherPeriodicTimer=false` |

## 2. 结论

1. **2 秒检查不是无障碍服务**。它属于旧手机控制的 `PhoneControl` 状态机（任务空闲到期、A11yKeeper、状态发布），在 Preview 关闭时仍存在（DEF-V14P-01/02）。
2. **通知确认计时与 2 秒 tick 独立**：确认等待是阻塞 `CountDownLatch.await(timeout)`（5–120 s clamp），提示是 30 s deadline + 仅在 ticket 存活时的 ≤250 ms 主线程轮询；Bunny 的 60.1 s 是 `phone=start` 后的一次性 `postDelayed`。这些都不依赖 `PhoneControl.tick`，修复 tick 不得改变它们（NEG-G04）。
3. **默认 ARM64 Preview 没有任何无障碍服务在运行**：旧 `PhoneA11yService` 无声明且无权限，`A11yKeeper` 读写分支不可达；Bunny 的 `BunnyPhoneService` 默认禁用、按用户安装/开启/系统授权后才绑定。没有任何测试真实启用了无障碍、恢复了权限或触碰了真实账户。
4. 系统受限场景：SDK 36 隐藏 `adb_wifi_enabled`（`AdbStarter.kt:68-73`）使单次 status() 的 Settings.Global 读取从 2 降到 0；其余读取（Settings.Secure、pingBinder、InstallSourceInfo、AppOps、通知 API）不变。WRITE_SECURE_SETTINGS 被 remove 时 keeper 不会写设置。App 退后台不会把 `ScheduledExecutorService` 变成系统唤醒源，但进程存活时仍会每 2 秒唤醒一次线程（Android 可能在 Doze/省电下延迟，未测）。
