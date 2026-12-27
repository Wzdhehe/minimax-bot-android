# 03 功耗、定时器、生命周期与轮询

证据来源：`dsh-go/tooling/bunny-reliability/v4/results/static-inventory.json`（扫描 57 个 Flutter `bunny/*.dart`、232 个 Node `.mjs`、278 个 Kotlin `.kt`）与逐文件阅读。所有“请求数”为代码推导（DERIVED），**不是手机实测**；不将 Node CPU 换算为手机功耗。

## 1. Flutter 定时器 / 动画 / 订阅全清单

| 文件:行 | 原语 | 所有者 / 触发 | 释放与可见性 |
|---|---|---|---|
| bunny_home.dart:951 | 单次 Timer → 递归 | 主聊活动 turn 进度 | `_poll` 先 cancel 旧定时器；`dispose` cancel；后台/被覆盖（`_covered`）暂停，活动 turn 经 `_localTurnAuthorized` 保留 350ms |
| bunny_home.dart:1000 | 单次 Timer → 递归 | 任务收件箱轮询 | `_scheduleTaskInbox/dispose` cancel；`_canPoll` 控制；退避 4/8/16/30s |
| bunny_home.dart:408 | StreamSubscription | 通知点击 | dispose `:620-627` cancel |
| bunny_ask_card.dart:165 | **Timer.periodic 1s** | Ask/审批倒计时 | 仅 pending 或 skipped 倒计时；队列模式（`panel`）不建自己的定时器（`:163`），由队列 deadline 单次 Timer 负责 |
| bunny_permission_panel.dart:172 | 单次 Timer | 审批队列到期汇总 | `schedule`（`:167-178`）创建/重建；dispose 取消（`:181-185`） |
| bunny_task_detail.dart:554 | 单次 Timer → 递归 | 任务尾事件 | `_schedulePoll` 检查 `_hidden/_covered`、mounted、非终态；运行 280–1000ms，等待审批 3s；调度守卫 `:543-557`；covered/hidden 取消 `:108-130`；dispose 取消 `:184-193` |
| bunny_task_controls.dart:75 | 单次 Timer | 队列引导 deadline | 单次 |
| bunny_schedules.dart:120 | Timer.periodic 12s | 定时任务页可见时钟 | `_syncTimer` 在不可见/非 resumed 时 cancel（`:114-121`），didChangeDependencies 监听 TickerMode |
| bunny_mmx.dart:94 | **Timer.periodic 15s** | MMX 服务状态轮询 | 仅在 dispose `:110-111` cancel；**未随 TickerMode/前后台暂停** → DEF-V4-004。回调内检查 isCurrent/resumed，因此隐藏时不发网络请求，但定时器仍每 15s 唤醒 |
| bunny_motion.dart:99 | Timer.periodic 1320ms + AnimationController 1200ms | “正在思考”点动画 | 通过 WidgetsBindingObserver + TickerMode + disableAnimations 在后台/隐藏停止（`:75-109`），dispose 取消 |
| bunny_task_sidebar.dart:951 | AnimationController 1100ms | 运行中任务点动画 | 依赖页面 TickerMode（静态） |
| bunny_model_sheet.dart:428/432 | 2× AnimationController | 模型面板过渡 | dispose 释放两者（`:492-496`） |
| widgets/message.dart:95 | AnimationController 5s | 消息气泡动画 | 一次性 |
| bunny_files.dart:1330 | 单次 300ms debounce | 文件搜索 | 单次 |
| plugin_compat/market_page.dart:131 | 单次 300ms debounce | 市场搜索 | 单次 |
| plugin_compat/mobile_pages.dart:100 | 单次 Timer | 兼容页 | 单次 |
| bunny_theme.dart:153/197 | BackdropFilter ×2；ShaderMask :185 | 顶栏/输入框视觉 | 无自刷新时钟；静态读代码，真机 GPU 开销需实测 |
| RepaintBoundary ×6 | bunny_motion.dart 等 | 动画隔离 | — |

观察者：12 个 `WidgetsBindingObserver`；主聊 `didChangeDependencies` 读取 `TickerMode.valuesOf(context).enabled` 写入 `_covered`（`bunny_home.dart:391-406`），`didChangeAppLifecycleState` 处理 paused/hidden/resumed（`:584-609`）。`BunnyLog.watchFrames` 与 `unwatchFrames` 的守卫条件一致（均在 `taskChat == null` 分支，`:563-568` vs `:621-622`），未发现帧回调泄漏。

## 2. Node 与 Android 侧

- Node 产品代码仅 1 处常驻 `setInterval`：`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs:581`（10s 调度轮询，按设计常驻）。其余 57 处 `setTimeout` 为工具/流超时或单次退避，14 处 `AbortSignal.timeout`（含浏览器 release 5s）。本轮未在常驻宿主源码发现新增无界 `setInterval`。
- Kotlin：`bot/BrowserPage.kt:20/117` 创建并在关闭时销毁 WebView（只做静态审查；未在设备验证 WebView 进程/GPU 占用）。`static-inventory` 在 `bot/` 路径未匹配到 `WakeLock/AlarmManager/WorkManager/startForeground` 字面量；前台服务与隔离进程由 Kotlin/Flutter 宿主管理，未编译验证。
- Ubuntu Guest：本轮未运行桌面/Linux 容器，普通聊天是否启动 Guest 只能从工具目录条件判断（Ubuntu 工具仅在任务/主聊需要时注册）；**未验证**，列为待真机/宿主验证。

## 3. 状态表（预期请求数量来自代码；实际可测仅宿主机）

| 状态 | 主聊轮询 | 任务收件箱 | 任务详情 | 其他 | 宿主机可验证 |
|---|---|---|---|---|---|
| 前台空闲 | 无活动 turn 不轮询 | 4→8→16→30s（确认空闲后 120 次/小时，DERIVED） | 不打开无 | 15s 的 MMX 定时器仅在 MMX 页存活时唤醒（无请求） | bench 中 `derivedPolling`；soak 无空闲轮询 |
| 主聊生成中 | 350ms（本地授权）或 `_progressPace` 350–700ms 退避 | 若 active 为 true 则维持 4s | — | — | 静态 |
| 审批等待 | 无 turn 轮询（ask 已落 history） | active=true → 4s | 任务等待审批 3s；审批卡 1s 倒计时（队列用单次 deadline） | — | 静态 + 服务端审批测试 r02 |
| 任务运行 | 无 | active=true → 4s | 运行 280–1000ms 自适应；`task/inbox` 与 detail 并存 | 侧栏 1100ms 动画 | 服务端 r04/r08；Dart 未运行 |
| 切页/被覆盖 | `_covered=true` 暂停（非活动 turn）；活动 turn 保留 | 暂停 | `_covered` 暂停 | schedules/motion 暂停；MMX 定时器不暂停（DEF-V4-004） | 静态 |
| 后台/锁屏 | 取消（活动 turn 例外，靠终端态释放本地文件） | 取消；resumed 重启并 epoch 防旧回包 | 取消 | ask 1s 定时器在 pending 时持续到 60s 过期 | 静态 |
| 退出 | dispose cancel、generation++、关闭 client | 同左 | dispose | watchFrames 仅主聊实例；MMX/schedules dispose cancel | 静态 |

## 4. A 组优化前后代码对比

| 项 | e0703ca（V4 起点） | 9c938a9（当前） | 评价 |
|---|---|---|---|
| 任务收件箱退避 | `_taskInboxSeconds` 在空闲时 4→8→16（上限 16s，旧版 e0703ca `bunny_home.dart:973`） | 4→8→16→30s；仅 active=false 且无请求/变更/busy/sending 时累计 `_confirmedIdle`（需 baseline 存在且非 waiting），≥5 到 30s（`bunny_home.dart:1031-1036`） | 稳态 225→120 次/小时（约 1.875× 降低，DERIVED）；旧版已具备基础退避，A 组并非从 900 次降下来 |
| 页面被覆盖 | 只有前后台 `_backgrounded` | 新增 `didChangeDependencies` + TickerMode `_covered`（`:391-406`） | 真改进：被新路由覆盖时停止轮询 |
| 回包竞态 | 无 epoch | `_visibilityEpoch` 丢弃跨可见性旧回包（`:385,397,588,957-961,1017-1022`） | 正确性改进 |
| 进度轮询重入 | 可能并行 | `_progressInFlight` 合并（`:956-990`） | 改进 |
| `watchFrames` | 无 | 主聊单实例观察帧，dispose 配对 | 未发现泄漏 |

**结论**：A 组改动方向正确，没有引入新的无界定时器；但 MMX 页 15s 定时器遗漏（DEF-V4-004），且旧版已有 16s 退避，实际收益应表述为“上限 16→30s + 被覆盖暂停 + 竞态修复”，而非“从 4s 降到 30s”。真实手机耗电需用新版诊断导出的 `cpuMs/uptimeMs/thermalStatus/frameStages` 在小米 14 上复测。

## 5. 可疑 CPU / 内存热点排序（静态 + 宿主基准，非手机结论）

1. 主聊历史大列表重建 + Markdown/公式解析（D 组与 A 组已有 memo/分页，本轮未做 Flutter profile）。
2. 任务详情 280–1000ms 轮询 + 尾事件重复 JSON 解析（运行中任务；`bunny_task_detail.dart:543-557, 559-595`）。
3. 审批等待期间 ask 卡 1s `setState`（仅 pending；60s 后停止）。
4. `bunny_theme.dart` BackdropFilter×2（无自刷新，但真机 GPU 成本未测）。
5. MMX 页 15s 唤醒（DEF-V4-004）。
6. Node：本轮基准显示 diagnostics 9.81µs/回合、权限状态转换 86.62µs/次、路由判定 5.21µs/次——均为微秒级，不构成宿主 CPU 热点；SQLite 文件写入在本沙箱受共享文件系统限制约 44ms/次（见 12，不可外推手机）。
