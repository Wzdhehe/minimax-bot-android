<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V6 性能诊断与功耗审计

T-V6-C-Performance-Telemetry · fix/v6-performance-telemetry

从 15f270868 开始，交付前对齐 feat/t-plugins 的 3d07257dd37cc90b4923da9af4c811741c87bc4f。聊天列表、Markdown 缓存和工具栏沿用 [A 组滚动实现](bunny-v6-scrolling.md)。主聊的流式草稿已改为 ValueNotifier，观察层只读取是否有内容，不订阅每一段文字。没有改签名、构建变体、授权、模型或业务数据格式。

## 小米 14 纯界面验收

1. 记录当前构建和系统设置的刷新率，固定亮度、网络和充电条件。各组尽量从相近温度开始，先用日常电量模式，避免边充电边比温升。
2. 进入 Bunny 设置，在原有「导出诊断日志」上方点「性能采样 · 60 秒」。返回长主聊，静置 5 秒，轻拖 10 秒，快速上下甩动 15 秒，触顶加载历史，打开输入法，再展开侧栏。记下肉眼卡顿距开始的大概秒数。
3. 回设置点「停止性能采样」，也可等 60 秒自动结束。等待汇总后查看样本数和超预算数。点「导出诊断日志」，检查预览，选择保存位置。未确认保存时不生成外部文件。下一次开始会覆盖上次窗口，进程退出也会丢失窗口。
4. 每个场景单独再做一轮，分别测长任务聊、流式回复、交互卡片、审批队列、浏览器展示和交还。仅使用愿意执行的正常业务操作。诊断本身不会调用模型或授予权限。屏幕设为 60 Hz 和高刷各重复，按导出中实际观察的 Hz 分组。
5. 前后台组在第 10 秒按 Home，20 秒后返回，确认窗口没有重启、后台无周期资源读取、已有任务与通知仍可工作。再试不开始采样直接进入应用、导出，查看 first5sAfterAttach。这个指标覆盖挂接后的早期帧，无法计量进程创建、原生初始化或挂接前的首帧。
6. 发热组分开测空闲、聊天、浏览器。每次先记起始温度和充电状态，再看 CPU 窗口与热状态是否同步变化。长待机测试关闭详细采样，按相同时间和条件对照系统电池页。60 秒电量整数差不适合推算续航。无需 USB、ADB、Root、无障碍或新权限，日志自行保管，不自动上传。

## 如何判读一次卡顿

先核对 build.mode、display、window 和 warnings。Debug 模式的 JIT、校验与调试开销会影响结果，应在相同设备和内容上用 Profile 或 Release 重复。对比 scenes.scroll 与 scenes.fling 的 buildUs、rasterUs 和 totalSpanUs，再按 worstStages.offsetUs 对照 sceneTimeline、lifecycle、resources。单次尖峰与可重复的长尾需要分开看。

- UI P95/P99 升高时优先检查历史合并、构建、布局、Markdown 与同步工作。Raster 升高时优先检查纹理、图片、图层与绘制。两者可流水线并行。
- 两个阶段都不慢而跨度较长时，需要进一步区分等待、系统调度、队列和合成。Flutter 的超预算统计不能直接换算成实际丢帧、屏幕 FPS 或触控延迟。
- 设备发热、CPU 占用和帧尖峰重合只能说明相关。当前没有小米 14 真机采样，无法确定用户反馈的主因、功耗变化或省电百分比。

## 诊断契约

继续使用 bunny-diagnostics-v1、BunnyLog、dsh/diagnostics 的 bunnySample、原有 runtimeTrace、frameStages、uiProcessSamples 和存储统计。新增 performance.schemaVersion 为 1。详细采样默认 off，另有 sampling、draining、stopped。未开始时只输出状态、构建和早期帧摘要。缺失的系统值省略或记为 UNKNOWN，不按 0 解读。

| 字段 | 单位、来源与边界 |
|---|---|
| build | mode、Flutter 构建标识 flutter、Dart 版本 dart、android、model、sdkInt。未注入 FLUTTER_VERSION 时显示 UNKNOWN。 |
| first5sAfterAttach | 主聊天注册原有回调后前 5 秒的 count、maxBuildUs、maxRasterUs、maxSpanUs。只累计数字，无额外定时器。 |
| window | startedUtc 为 UTC 起点，elapsedUs 为采集时长。capacity 10000，超出后淘汰最旧帧，discarded 计数。帧偏移均相对窗口开始。 |
| display / budgets | FlutterView.display.refreshRate 报告值、来源、最后值、观察到的变化次数及各档 budgetUs。预算为 1000000 / Hz，60、90、120、144 Hz 分别约 16667、11111、8333、6944 微秒。无效值归入 unknownBudget。系统报告可能是标称频率，不能逐帧确认 LTPO 面板物理刷新。 |
| frames / scenes | count、firstUs / lastUs（全局）、buildUs、rasterUs、totalSpanUs 的 P50/P90/P95/P99 和 max。百分位按向上取整的秩，空值为 null。uiOver、rasterOver 分别计数，overBudget 取并集，severe 为任一阶段超过两倍预算。maxConsecutive 为连续超限样本最大长度，超过 250 ms 间隔、场景中断、预算未知或正常帧断开。 |
| worstStages | 取较慢阶段除以当时预算，选最高的最多 12 个超限帧，含 offsetUs、hz、buildUs、rasterUs、spanUs 和标签。 |
| sceneTimeline / lifecycle | 最近 512 个场景或频率变更及 64 个生命周期节点。按单调时钟 Timeline.now 和 FramePhase.buildStart 二分关联，晚到批次不回填当前页。被淘汰的关联归 unknown，窗口外的帧丢弃。停采后等 1.3 秒接收延迟帧，仍可能缺少更晚批次。 |
| resources | 最多 12 个数字和布尔快照。offsetUs 是请求发起偏移，uptimeMs 来自 Android elapsedRealtime，cpuMs 是主进程累计 CPU 时间。相邻有效窗口至少 500 ms，cpuOneCorePercent 为 CPU 增量除以 cpuWindowMs 再乘 100，多核可超过 100。requests 为原有请求累计值。 |
| 内存与进程 | rssBytes 为 Dart ProcessInfo 当前进程 RSS，javaUsedBytes、javaLimitBytes 为 Java 堆，nativeAllocatedBytes 为 native heap，javaThreadsEstimate 是当前线程组估计。processImportance、systemAvailBytes、systemLowMemory 来自 ActivityManager。visibleOtherUidPeers 是同 UID 可见的其他进程数，nodeProcessObserved 只在发现隔离宿主时标 true。缺失不证明进程已退出。 |
| runtime / thermal | botForegroundService、noticePolls（端点可用时轮询尝试数）、dshRuntimeWakeLockHeld 只描述本进程可观测的服务与锁。WorkManager、系统和其他库的锁未知。Node CPU、RSS 见原 runtimeTrace.samples。Guest、WebView 与隔离 UID 无独立可靠归因。thermalStatus 为 API 29+ 系统热等级，batteryDeciC 为电池温度十分之一摄氏度。charging、powerSave、batteryPercent、deviceBatteryDeltaPoints 属于整机。 |
| warnings / samplingOverhead | 记录部分窗口、未知源、缺样等提示。batches、callbackUs、maxCallbackUs 是额外帧处理批数、累计与单批最高墙钟耗时。resourceRequests 是触发尝试数，原通道仍防并发。unknownAssociations、invalidFrames 为异常计数。 |

场景标签可叠加，不能跨标签求和。mainChat、taskChat、settings 使用可见路由，sidebar 使用抽屉开关，transition 观察转场动画状态，keyboard 根据底部遮挡估计。scroll 标记顶层竖向拖动，fling 以拖动后的非手指更新和约 1200 逻辑像素每秒的阈值估计，刷新率未知时仅此分类使用 60 Hz 参考。history、approval、thinking、stream 分别来自加载、待审批、主聊等待和已有流式草稿。browser、widgets 是挂载且路由可见的卡片信号，缓存区域也可能命中。idle 指聊天页无其他已知标签，不能证明系统或模型空闲。background 包括非 resumed 状态。未接入的路由保留 unknown。

## 生命周期和功耗审计

| 位置 | 证据及处理 |
|---|---|
| Flutter 帧与导出 | 复用 watchFrames 引用计数和一个 addTimingsCallback。没有申请新帧、每帧跨通道或写盘。已有活动采样节流 30 秒，详细模式前台每 10 秒及边界采样，最多 8 次主动触发。离开前台停周期读取，窗口仍到期。最后一次解绑取消本地读取超时，忽略迟到结果。导出在独立 isolate 做排序、聚合、JSON 和 UTF-8 编码，预览按长度分块。测试绑定用同步编码以兼容虚拟时钟。 |
| UI 和订阅 | bunny_home / bunny_task_detail 已按生命周期、TickerMode、代次与在途请求限制刷新。保留本地授权回合的终态检查和清理。通知订阅、浏览器监听及滚动控制器随页面释放。定时页可见时 12 秒刷新。Thinking 动画在覆盖或后台停用，交互组件在失去前台时停止。模型滑块高档位可有动画，仅在该面板挂载期间，未改视觉策略。 |
| 审批 | 原非队列 Ask 在后台仍每秒刷新。现隐藏时仅留按剩余时间计算的单次截止检查，恢复后重读有效期，队列仍独占自己的截止计时。未更改提交、跳过、授权或终态规则。 |
| 通知和 SQLite | FGS 仍按 5 秒固定延迟轮询，网络超时和 Worker 交接保持原状。相同已投递集合且不需撤销时，跳过 UI 线程重复 JSON 编码及持久化比较。前台待决、投递失败和新静音状态仍可重试或撤销。Node /notifications 以前为布尔判断生成完整任务列表，现保留调用者过滤、超时处理和缺失行初始化，已有行只查 state。仍可能遍历大量任务，未以过期缓存取代实时状态。 |
| Node 维护与调度 | Preview 用 externalClock，未同时启动 schedules 的兼容 setInterval。有计划时 10 秒重排时钟。wakeRuntime 复用最近期限计时器，忙时 500 ms、异常 5 秒退避；Chief 报告有合并等待。模型请求、消息暂存、取消与文件授权均有业务超时，未放宽。V5 维护是 touch 后约 30 分钟的单次定时，忙时延迟 60 秒。已启用语义记忆且有候选，或已启用简报排序时可能发出后台模型请求。关闭时中止执行，未新增模型或常驻心跳。 |
| Android 后台 | BunnyBackground 对相同计划与精确闹钟状态短路。Worker 在拥有宿主时约 2 秒检查一次，有停止信号和 8 分钟界限。未修改 AlarmManager、WorkManager、前台所有权、网络恢复或已运行任务。DshService 持有自己的网络回调及锁并在销毁时释放；只弱引用现有锁，采样不加锁。 |
| 浏览器与 Guest | Activity 分离时已有 lease 失效、页面暂停与 120 秒回收，返回时按宿主逻辑恢复。未调用全局 pauseTimers 或改授权。Guest 沿用已有按需及空闲释放。无法从主进程直接判定 GPU、网页渲染器或 Guest 单独耗电。 |

采样只接收封闭枚举、数值、布尔和已选的设备/版本字段。窗口不包含聊天文本、任务或设备 ID、屏幕、文件路径、网页地址、令牌或模型思维。无新权限、后台心跳、自动上传或诊断常驻服务。当前实现不能跨进程保留尚未导出的窗口。

## 实验与复跑

Linux 宿主，Flutter 3.50.3、Dart 3.14.3、Node 24.22.3。依赖使用原锁文件与本地缓存。模拟帧、虚拟时钟、假任务客户端和内存 SQLite 不代表真实移动设备表现。

- 在 dsh-go/app 运行下列测试。脚本和完整原始证据随 ZIP 提供。首轮缺少字体、shader 和 Widgets 示例，后续补齐稀疏检出并恢复标准测试资源。测试暴露了两个页面销毁后遗留的 1 秒诊断超时，已通过可取消的等待和销毁测试修复。
- Flutter 观察到模拟 600 秒空闲主聊共 23 次收件箱读取，无额外 state、progress。覆盖 60 秒无主聊或任务尾部读取，恢复可见后补读。连续打开并销毁 30 个任务页没有额外轮询。主聊 100、1000、5000、10000 条混合历史的合成滑动均记录 dragHome=0。这是现有 A 组优化与本次接线共存的检查。
- 在 dsh-go/runtime/minimax-bot-host 执行 6 组 Node 测试，包含审批过期、任务调度、取消和恢复、定时任务、记忆和简报。首次缺 gpt-tokenizer，补齐锁定的 3.4.0 后 92/92。另对 500 个已完成的模拟任务交替运行旧列表判定和新状态判定，6 轮每组每轮 30 次。单次进程 CPU 中位数分别为 12.39 和 7.82 ms。受 JIT、克隆测试夹具和机器负载影响；没有减少 5 秒通知周期，也不能据此推算电量。
- Kotlin/JVM 编译诊断插件、采样、通知台账及所需依赖，通过 12/12，包括 10000 次不变通知集合、前台待决转后台、重试、撤销及存储、日志尾部测试。Android 使用 minSdk 26 现有接口，热状态 API 29 起才读取，系统拒绝读取时保留其余字段。未做 Android 整包编译或 API 26–36 系统矩阵、真机耗电、流畅度和冷启动验收。实际服务与 Worker 并发交接、分离进程可见性、刷新率变更是否由厂商及时上报仍需设备验证。

```bash
# dsh-go/app
flutter test --no-pub --concurrency=2 -r expanded test/bots/bunny_{telemetry,frame_window,background,notifications,diagnostics,performance,home,home_state,poll_policy,poll_wiring,motion,ask_card,browser,schedules,tasks,scrolling,worker_scrolling,redesign}_test.dart test/bots/widgets/visual_test.dart
dart compile exe tool/bunny_performance_bench.dart -o /tmp/bunny-bench
/tmp/bunny-bench
/tmp/bunny-bench --enabled
# dsh-go/runtime/minimax-bot-host
node --test bunny-{task-events,task-scheduler,schedules,notes,brief-rank,background-turns}.test.mjs
```

### 采样开销和结论

最终在 3d07257d 上跑完 Flutter 189/189，包括真实设置入口、拖动和 fling、动态刷新率、批量延迟、手动与自动停止、后台、销毁取消、双导出、通道失败、脱敏、空窗、间断与容量上限。A 组任务聊天 100 至 10000 个事件的合成用例均无预制全部列表行。最后 10000 条事件的单页测试仍耗时约 81 秒，包含主机测试环境、合成、布局、跳转和回收；不能外推为常规分页耗时。静态分析在选定文件中得到 0 错误、0 警告和 24 条提示，主要是 SDK 的 Material 废弃提示及既有代码风格。

Linux Dart AOT 合成测试，两种模式交替各 12 轮，每轮 100000 帧、10000 次模拟批次。关闭时保留原帧计数。下列为各列中位数。

| 模式 | 输入阶段墙钟 | 子进程 CPU | 输入前后 RSS 差 | JSON 子集 | 保留帧 |
|---|---:|---:|---:|---:|---:|
| 关闭 | 11.72 ms | 24.60 ms | 720896 B | 189 B | 0 |
| 开启 | 57.72 ms | 83.29 ms | 10170368 B | 76979 B | 10000 |

模拟输入额外约 0.46 微秒/帧。两组批数相同，启用采样没有新增引擎回调。进程 CPU 包括启动、排序与编码。RSS 受分配器、GC 和 VM 堆预留影响，不等于活跃对象大小。JSON 只计基准构造的帧和场景子集，未计其余诊断内容。此测试不覆盖 GPU、Flutter 引擎、跨通道、设备频率变化及 Android 资源读取成本。详细模式仅限用户短时开启。没有真实功耗数字。
