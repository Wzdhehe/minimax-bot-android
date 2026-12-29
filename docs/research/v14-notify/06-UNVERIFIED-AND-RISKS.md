# 06 · 未测项、阻塞原因与剩余风险

## 1. 未测/阻塞清单（均不计为通过）

| 领域 | 本轮未执行/未验证的内容 | 原因（BLOCKED/UNTESTED） | 对结论的影响 |
|---|---|---|---|
| Flutter / Dart | 未运行任何 `flutter test` / Dart 测试；未运行 `dsh-go/app/test/bots/bunny_background_test.dart`、`bunny_notifications_test.dart` 等；未验证 UI 面板与 channel 真实执行、真实滚动帧率/FPS | 环境无 Flutter、Dart、pub 依赖 | 后台/通知设置界面与插件调用仅做静态核对（02 第 3.6 节）；真机 FPS 未测 |
| Android 构建 | 未编译 APK；未用 Android SDK/`android.jar` 编译产品；未跑 Gradle；未验证 WorkManager 2.10.1 实际行为 | 无 Android SDK/build-tools/android.jar/Gradle；夹具使用最小 Android/WorkManager 桩 | 宿主 JVM 编译通过≠Android 构建/运行通过；specialUse FGS 声明与系统审核行为未验证 |
| 系统调度 | AlarmManager 精确/非精确实际触发、Doze/省电/待机、WorkManager 约束与 expedited 配额、任务持久化/重启后恢复、START_STICKY 系统重启、BOOT_COMPLETED/MY_PACKAGE_REPLACED/TIME_SET/TIMEZONE/精确权限广播真实投递 | 无 adb/真机/模拟器；Android 系统服务用桩替代 | “到点唤醒”只在代码路径/模拟时钟/调用参数层面通过；不能承诺真机准时或省电表现 |
| 锁屏与解锁 | 锁屏时通知可见性/公开版、`USER_PRESENT` 解锁后重发（`ChatNotifier.kt:164-180,417` 静态存在）、锁屏下 pending 过期/按钮隐藏、锁屏+进程死亡恢复 | 无 KeyguardManager/NotificationManager 真机；`ChatNotifier` 是替身，真实 `ChatNotifier` 未编译运行 | A09/A13 只验证“前台/后台切换”“权限被拒恢复”，**不能代表锁屏/解锁**；V9 声明的锁屏解锁重发本轮未复核 |
| 通知系统 | POST_NOTIFICATIONS 系统弹窗与拒绝、`areNotificationsEnabled()` 真实返回值、渠道 `attention/done` 被系统关闭、分组摘要、声音/横幅/悬浮通知、`setTimeoutAfter` 到期撤下、点击/审批按钮的真实 PendingIntent 行为 | 系统通知由替身 `NotifySink`/`ChatNotifier` 替代；无设备 | A13 只证明代码在 `status` 异常时重试/恢复；真实系统表现未测 |
| 强杀/重启/停止 | 真实系统杀进程（非应用内 `onDestroy`）、设置里强制停止、重启后通知/账本/唤醒恢复、划掉通知后的重报可见性、真实 `SharedPreferences.apply()` 掉电/崩溃窗口 | 无设备；仅 `FakePrefs` 模拟 apply 延迟与崩溃（A15）；真实强停后 Android 不投递行为未测 | DEF-V14-01 的真机可见重复程度未定；A15 只是逻辑窗口证据 |
| 端到端 Preview | 未启动 `bunny-preview.mjs` 完整服务与 SQLite 原生 addon；未把 Android `BunnyNotifications` 的 HTTP 请求接到真实 `/notifications` 端点；未验证完整 SQLite schema、`bunny_notice_queue` 与 task/ask 联表 | 缺 Preview SQLite 原生扩展/sqlite3 CLI；无完整 Flutter/Preview 运行环境 | Android 与 Node 两端是**分别对合成对端**验证（A 系列用 FakeServer；N 系列直接 import `bunny-schedules.mjs`/`bunny-wake-runtime.mjs`）；协议字段按源码静态对齐，但端到端接线可能仍有集成差异，须在 V14/真机复测 |
| 真机功耗/唤醒/FPS | 电池消耗、CPU 持锁时长、物理唤醒次数、Doze 下定时器实际频率、帧回调/FPS、厂商后台策略（自启动/后台限制/休眠名单） | 无设备与系统 profiling 工具 | 本报告所有毫秒、次数、RSS/线程等待均为**宿主 JVM/Node 夹具观测**，**不得当作手机耗电、系统唤醒或真机 FPS**；V9 也把物理唤醒/耗电/FPS 列为 UNKNOWN |
| 真实模型/账号/网络 | 真实账号登录、账号隔离、付费模型调用、真实 Supabase/远端服务、真实网络抖动 | 任务边界要求仅用合成数据/离线或模拟服务，且无真实账号 | 不将本轮结果外推到真实账号/云端/计费路径 |
| 诊断脱敏/数据边界 | 诊断导出在真机上的脱敏、日志/数据库不泄露消息/凭据、账号隔离 | 本轮未运行完整诊断导出/账号流程；仅源码与替身观测 | 报告只引用源码声明的字段与静态边界，未做独立真机隐私审计 |

## 2. 与用户指定验证项的对应缺口

| 指定验证项 | 本轮已覆盖（宿主） | 仍缺（不计通过） |
|---|---|---|
| 5→30 秒退避 | A01 纯 cadence 全分支；既有 BunnyPollingTest、1 小时虚拟时钟 720→122 次读；A06/A07 真实线程轮询 | 真机 30 s 空闲下真实系统调度/耗电与收不到唤醒时的行为 |
| 失败重试 | A01 plan=null 固定 5 s；A12 HTTP 500/302/中断/超限/坏 JSON；A13 show 失败 retry+recheck；A05 failed→retry；N? schedules 失败既有测试 | 真实 WorkManager 退避/配额、HTTP 真实网络抖动、OkHttp 真机连接状态 |
| 前台和 Worker 交接 | A06 Worker 自有 runtime 4 次结算；A07 常驻 FGS `wakeAndConfirm` 无重复；`current()/ownsWake/endWake` | 真机 FGS 启动限制（specialUse/Android 12+ 后台启动）、进程优先级、系统杀 Worker 时交接、expedited 实际运行 |
| 锁屏和恢复 | A09 前台/后台切换；A13 通知权限恢复；A14 显式停止 vs 非 retire 重启恢复 | **锁屏/解锁 Keyguard、USER_PRESENT 重发、锁屏公开版与通知行为未测**；真机重启/内存压力下恢复未测 |
| 时区和时钟变化 | N03 墙钟前拨/回拨、时区独立、DST；N05 墙钟偏移≥1 s 重排；A04 TIME_SET/TIMEZONE 处理器 restore/pulse | 真机系统 TIME_SET/TIMEZONE 广播投递与闹钟重排；NTP/用户手动改时钟的实际系统行为 |
| 断网恢复 | N02 离线 1 分钟/10 分钟宽限、恢复派发、迟到 missed；A17 网络 validated 下/上与 wake 标志；A04 network-only due | 真机 ConnectivityManager 回调、Doze 下网络恢复、飞行模式/VPN/多网络切换 |
| 通知被拒 | A13 全局/渠道 status=false→retry/recheck→恢复只展示一次→pending 过期取消；A11 分类静音 | 真机系统 POST_NOTIFICATIONS 弹窗、通知渠道被系统关闭后状态读取、设置跳转与权限授予流程 |
| 重启 | A08/A14 账本重启不重放；A16 null intent + enabled START_STICKY / disabled NOT_STICKY；A04 BOOT restore | 真机重启、应用升级、系统强杀后的实际恢复；A15 落盘前崩溃窗口（已知红测） |
| 停止服务 | A14 retire 语义；A16 STOP 取消四类 Work+闹钟、移除前台、NOT_STICKY；A05 disabled 不工作 | 真机通知“停止”按钮/设置停止/强制停止的系统行为；强制停止后 Android 不投递的验证 |
| 定时任务恰好到期 | N01 59999/60000 ms 精确边界、一次、重启不重放；N06 150 ms 真实短定时器经 wakeRuntime 触发；A01 到期 2 s | 真机 AlarmManager/WorkManager 在精确/非精确/Doze 下实际到达时刻 |
| 双投递竞态 | A05 KEEP+执行前重查；A06/A07 Worker/FGS 交接无重复；A18 旧双实例模型观察；N01 Node 原子 claim/重启不重放；N05 clock 不被 peer 阻塞 | 真机闹钟与延时 Work 同刻到达、双接收器/双 Worker 并发、系统重复投递；A18 若 V14 引入多实例发布需重新证明 |
| 无漏报重报 / 已处理不重放 | A08/A09/A11/A13/A14/N01/N02 正常与恢复路径；A15 **失败**（强杀窗口重报） | 真机强杀/划掉/重启/通知权限变化后的用户可见结果；Node 队列无 ack 的 24h 内重放风险（OBS-V14-03） |

## 3. 剩余风险（按影响排序）

1. **DEF-V14-01（P2）**：通知已展示、账本未落盘前的进程死亡会触发再次 `show`；真机是否可见重复通知/再次提醒取决于 `ChatNotifier` 同 tag/id 与 `setOnlyAlertOnce(true)`（`ChatNotifier.kt:110,132-139`）以及通知是否仍存在/被划掉/重启后清空，未上机确认。Node 队列无 ack（`bunny-preview.mjs:1473-1485,2169`）放大该窗口。
2. **Android↔Node 端到端未实测**：两端各自用合成对端验证，真实 `/notifications` 响应嵌套字段/异常格式、SQLite 队列与 pending/task 联表行为、真实 Flutter/Preview 运行时均未合在一起跑；V14 接线最可能在这里暴露差异。
3. **系统调度/OEM 行为风险**：FGS `specialUse` 审核与启动限制、WorkManager expedited 配额、AlarmManager 精确权限与 Doze、厂商自启动/后台限制/省电策略、重启解锁前 Keystore/存储可用性等均可导致实际唤醒延迟或丢失；V13/V9 也未声称保证精确后台定时。
4. **锁屏与通知体验未测**：`ChatNotifier` 真实渠道、锁屏公开版、`USER_PRESENT` 重发、通知动作按钮/点击导航、`setTimeoutAfter` 到期撤下均未在设备验证；A 系列只覆盖替换实现。
5. **通知队列增长/重放**：Node `bunny_notice_queue` 只启动清 >24h、上限 256、无 ack；长期运行 24h 内队列最多 256 条可接受，但每次全量返回 events 增加 HTTP/账本负荷（A08 没有性能问题结论，仅功能）；若账本损坏则 24h 内事件可重放（OBS-V14-03）。
6. **recheck 恢复时延**：若用户关闭通知后进程死亡且未被强停，依赖 15 分钟 recover + 系统调度才 pulse；FGS 存活时按 10→30 s 退避。对“通知恢复及时性”的验收需按此实际时延定义，不能按 5 s 保证（OBS-V14-02）。
7. **宿主指标被误读风险**：微基准、线程等待、轮询次数、A19 模拟 8 分钟都不是手机耗电、物理唤醒或 FPS；任何对外汇报须保留此口径。
8. **V14 变更未测**：本轮只测 V13 基线；收到集成 SHA 前，不能把首轮结果当作 V14 集成验收通过。远端 `fix/v13-combined` 之后可能前进，需要 V14 复测时核对基线/被测 SHA 与后端/清单变更。

## 4. 复测触发条件

- 收到明确的 V14 集成 SHA 后，在同一对话用本目录工具（`--product-root` 指向该 SHA 的独立工作树）复测；复测命令、结果与新增/变化项追加到报告，不覆盖首轮基线记录。V14 若声称修复 DEF-V14-01，A15 必须转绿并补充真机/反向崩溃验证；否则仍按未修复记录。
