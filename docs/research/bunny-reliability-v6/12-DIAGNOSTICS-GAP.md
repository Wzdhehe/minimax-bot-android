# 12 · 诊断日志质量审查（12 类故障）

- 任务：T-MCode-Bunny-Reliability-V6
- 冻结基线：`3eb06818ad3389ccb59612d82917d8f9d478d97d`
- 审查对象（静态，Kotlin/Dart/JS）：
  - `dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs`（运行时追踪：`runtimeDiagnostics`）
  - `dsh-go/app/lib/bunny/bunny_diagnostics.dart`（Flutter 侧 `BunnyLog` 与导出 `report()`）
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/diagnostics/{DiagnosticsPlugin.kt,BunnyProcessSample.kt,BunnyStorage.kt}`
- 证据等级：导出结构与 Dart/Kotlin 侧为 **STATIC_CONFIRMED**（无 Flutter/JDK/真机，无法动态导出真实报告）；与 V6 Stage 4 的 `EXECUTED_MOBILE` 结果（S4-25 诊断导出期间任务变化 100 次）交叉引用。JS 诊断生产者的白名单行为另有 `tests/s7-diagnostics.test.mjs` 4/4 通过（`EXECUTED_MOBILE`，`logs/s7.log`）：未入白名单的运行时/插件错误码 → `unknown`、未入白名单的审批动作/工具名 → `other`、已知码与别名（429→provider_rate_limit、ECONNRESET→provider_network）保留、异常消息不落盘。本文所有表项均已核对冻结基线源码行号；**未声称任何建议字段已存在**。

## 1. 当前导出结构（`bunny-diagnostics-v1`）

`bunny_diagnostics.dart:542-582` 的 `report()` 输出：

| 顶层键 | 来源/字段 | 上限/说明 |
|---|---|---|
| `schema`, `exportedAt`, `scope`, `diagnosticsRevision`, `flutterMode` | 固定字符串/时间/模式 | 固定 |
| `app` | `versionName/versionCode/abi` | 白名单 |
| `device` | `manufacturer/model/android/sdkInt/memoryMb/freeStorageMb` | **未包含** Kotlin `info` 已有的 `display`（widthPx/heightPx/density/densityDpi/fontScale）与 `abis`（`DiagnosticsPlugin.kt:23-27` 文档声明有，Dart 导出未选） |
| `runtimeTrace` | `events`(≤96)/`failures`(≤24)/`samples`(≤32)，每行仅白名单数值与枚举（`bunny-runtime-diagnostics.mjs:58-132`、`bunny_diagnostics.dart:354-391`） | 纯内存环形，事件驱动采样，不保活 |
| `recentFailures` | UI `record()` 中 http/失败类事件（≤32）（`bunny_diagnostics.dart:418-423`） | action/result/count/ms/http |
| `requests` | UI 请求动作计数：`count/totalMs/maxMs/exceptions`（`:323-330`） | 动作名白名单（`:20-37`） |
| `uiProcessSamples` | ≤32 条，30s 或按需：`atMs/rssBytes/lifecycle/requests/frames` 及 Kotlin `bunnySample` 的 `uptimeMs/cpuMs/thermalStatus/batteryPercent/charging/powerSave`（`:290-321`、`BunnyProcessSample.kt:11-27`） | 设备级电量为整机口径，非单应用能耗 |
| `frameStages` | `count/maxBuildUs/maxRasterUs/over8333Us/over16667Us/over33333Us` 累计（`:278-288`） | 仅在 `watchFrames()` 挂载期间累计 |
| `storage` | `complete/baseApkBytes/visited/elapsedMs/errors/skipped/duplicates/androidUid{appBytes,dataBytesIncludingCache,cacheBytes}/total/groups`（25 个分类，每类 `files/directories/logicalBytes/allocatedBytes/largestFileAllocatedBytes`）（`:489-522`、`BunnyStorage.kt:72,135,143-145,193`） | 导出时扫描，≤12000 条/24 层/1200ms，不输出路径/文件名 |
| `contextMetrics` | `count/before/after` + ≤16 行：`input/output/cacheRead/cacheCreation/uncached/estimatedTools/estimatedSystem/estimatedHistory/estimatedDynamic/elapsedMs/firstTokenMs/messageIndex/change/role`（`:454-486`） | 白名单数字枚举 |
| `observedTaskTools` | ≤60 行：`atMs/tool/status/error/durationMs`（`:427-448`） | 仅 `tool.finished` |
| `events` | ≤200 行：`at/lastAt/action/result/count/ms/http`，同 action+result+http 合并计数（`:396-424`） | 动作与结果码白名单 |
| `processRssBytes`, `runtime{phase,code}`, `errors[{at,source,frames≤6}]` | 当前 RSS、运行时阶段/码、应用错误日志（仅 Dart 栈帧路径正则） | 无异常文本/参数 |

生产端白名单（必须保持）：JS `bunny-runtime-diagnostics.mjs:4-46` 的 `codes`（约 70 个故障码）、`aliases`（HTTP/供应商别名→固定码）、`tools`（约 50 个工具名）、`results`；Dart `_actions/_codes/_known/_stages/_modes/_roles/_phases`（`bunny_diagnostics.dart:20-245`）。任何新字段必须先加白名单枚举再采集，**不允许**透传异常消息、请求/工具参数、消息正文、路径、URL、会话/任务 ID 或密钥。

## 2. 12 类故障覆盖矩阵

| # | 故障 | 目前可见 | 关键缺失 | 同事件关联 | 采集成本 |
|---:|---|---|---|---|---|
| 1 | 快速滚动掉帧 | `frameStages` 累计、`uiProcessSamples[].frames`、`lifecycle`、RSS | 帧统计为累计非增量；只有 `watchFrames` 挂载期计数；无显示刷新率（`display` 未导出）；无滚动/列表规模上下文；无主线程 vs raster 时间线 | 仅能按 30s 样本时间对齐，无法关联具体滚动段 | 低（内存计数）/中（wall 采样上下文） |
| 2 | 功耗高 | 30s `cpuMs/uptimeMs/batteryPercent/thermalStatus/charging/powerSave/rssBytes/lifecycle/requests` | `cpuMs` 为进程累计值（`Process.getElapsedCpuTime()`），无增量/单请求归因；无 wakelock/FGS/网络/闹钟/传感器计数；整机电量与热度非本应用 | 可看前后样本差，但无法归因到具体动作/工具 | 低（导出时算差/累计）/中（新增系统计数查询） |
| 3 | 审批提交后卡住 | runtimeTrace `stage=approval`（`allowed/denied` + 工具白名单）、`events` action=`permission` 结果码、`runtimeTrace.tool` 的 `ms/status` | approval 事件仅记录 allow/deny 一次；无排队/claim/expired/cancelled/needs_review 时序与耗时；无 `approvalEpoch` 变化；`events` 不记录 `requestId` 或条目序号（不可按单次审批串联）；UI 提交到运行时的阶段不可见 | 只能靠同进程时间窗+工具名推断 | 低（事件枚举+耗时） |
| 4 | 模型回复失败 | runtimeTrace `stage=model`（`started/retry/failed/completed` + `code/retries/firstEventMs/ms`）、`recentFailures`、`requests.model` | 无 provider/model 类别（匿名枚举）、无 apiFormat、无流中断阶段（首事件前/半途）、无最后事件序号/已收字节、无重试退避与 `retryAfter` 是否超阈 | 同一 turn 的 model/tool 事件可关联；与 UI `events` 无共享 turn id | 低（枚举与计数） |
| 5 | 浏览器页面加载失败 | `events` action=`browser` 的结果码（`browser_timeout/page_timeout/page_network/page_blocked/protected_page/page_interrupted/page_changed_or_protected`）、`runtimeTrace.tool` 的 `browser` `status/code/ms`、`observedTaskTools` | 无页面阶段（`_phases` 集合存在但只在 `bunnyLog.browser` 状态流转用，不区分加载/动作）；无导航 vs 动作类型；无 WebView 进程存活/渲染进程崩溃；无失败前最后阶段 | 可在 runtimeTrace 按 turn+tool 关联；UI events 只按时间 | 低 |
| 6 | 浏览器控制权异常 | `events.browser` 的 phase（`manual/loading/ready/.../failed/closed`）、`runtimeTrace` approval `tool=browser`、结果码 `browser_busy/user_control/stale_ref/browser_stopped/invalid_browser_action`、`observedTaskTools` | 无租约代次/owner 切换事件（接管、交还、释放各一次）；无“被拒后是否重试”；无主聊 vs 任务角色标识（runtimeTrace role 仅 assistant/task，但 UI events 不区分） | 仅能按时间/工具名近似 | 低（枚举计数） |
| 7 | Worker 卡死 | runtimeTrace `role=task` 的 turn/tool/model 事件（`ms/status/code`）、`observedTaskTools`（`durationMs`）、`recentFailures.bunny_task_busy/bunny_task_interrupted`、`runtime{phase,code}` | 无队列等待时长、无“最后进展至今”心跳年龄、无事件持久化游标/stage 卡在哪个阶段（tool started 未 finished 只能看无配对）、无调度 unknown/missed 计数、无任务级匿名句柄（不能区分多个并发任务） | 同进程 turn 号可关联；无跨任务标识 | 低（需运行时环形增加计数器/心跳时间戳） |
| 8 | Ubuntu 异常启动 | runtimeTrace 工具事件可含 `ubuntu_*` 工具名与 `status/ms`；`events` 无 ubuntu 动作 | **两层白名单缺 Ubuntu 运行时错误码**：`bunny-ubuntu-runtime.mjs` 的 `workspace_lost/guest_exit/transfer_timeout/read_interrupted/denied/cancelled` 在 JS `codes`（`bunny-runtime-diagnostics.mjs:4-32`）与 Dart `_codes`（`bunny_diagnostics.dart:44-180`）均不在集合内 → `safeCode`/Dart `_safe` 落入 `unknown`；无启动阶段（资产校验/缓存修复/引擎启动/Guest 就绪/租约）；无镜像/磁盘不足计数 | 工具名+时间可粗定位，原因码丢失 | 低（扩充枚举） |
| 9 | 存储占用异常增长 | `storage` 完整分类（25 组×5 计数字段）、`complete/errors/skipped/duplicates/androidUid`、`visited/elapsedMs` | 无历史对比（每次导出仅当前快照，无上次快照摘要）；无 SQLite 内部计数（page_count/freelist/WAL 大小/任务事件行数/定时任务行数）；缓存/旧镜像分类已细分但无增长原因标记 | 每次导出独立文件，排序/对比靠用户保存的多次导出 | 低（导出时本地比较上次摘要，需用户同意保存摘要） |
| 10 | 后台唤醒失败 | `events` action=`schedules/notifications` 结果码（`schedule_uncertain/invalid_schedule` 等）、`uiProcessSamples` 的 `batteryPercent/powerSave/charging/lifecycle` | 无唤醒类型（clock/report/schedule/self_reminder）、无到期→实际触发延迟、无被抑制原因（busy/offline/省电/权限/任务被系统杀）、无前台服务/精确闹钟授权状态；JS `bunny-wake-runtime.mjs` 的 busy 延迟没有诊断计数 | 无 wake 事件，无法与 schedules 事件关联 | 低（运行时计数器）/中（Android 调度状态查询） |
| 11 | 模型切换上下文溢出 | `contextMetrics`（before/after/count、样本 16 行的 input/output/cacheRead/cacheCreation/uncached/estimated*/elapsedMs/firstTokenMs/messageIndex/change/role）、`recentFailures` 中的 `context_window_too_small/request_too_large/reply_limit`、runtimeTrace model `code` | 无模型切换事件（from/to 模型类别，匿名枚举或哈希桶）；无当前窗口大小/预算阈值（trigger 0.75/retained 0.6）；无溢出前后 tokens 与超出量；无压缩（compaction）触发/结果/耗时；无 usage anchor 命中情况 | contextMetrics 样本无 turn 号，不能直接与 model failed 行对齐 | 低（枚举+数值） |
| 12 | 插件执行失败 | `events` action=`plugins` 结果码、`observedTaskTools` 中 `mcp_invoke/skill/skill_run` 的 `status/error/durationMs` | 无插件生命周期阶段（publish/restore/disable/invoke/lifecycle）；`PLUGIN_BUSY` 等错误码不在白名单→`unknown`；无插件匿名槽位（区分同一插件多次/多插件）；无超时 vs 崩溃区分；无钩子被杀进程计数 | 只能按 action=`plugins` 聚合；工具事件只能靠时间 | 低（枚举+匿名槽位 index） |

## 3. 逐项说明与建议字段（全部非敏感）

### 3.1 快速滚动掉帧

- 现状：`frameSample` 统计 `maxBuildUs/maxRasterUs` 与 8333/16667/33333µs 超限计数（`bunny_diagnostics.dart:278-288`）；样本每 30s 或用 `request()` 节流触发（`:290-330`）；累计值不是窗口增量。`device` 导出未带 `display`（刷新率/密度），无法判断 60/120Hz 目标。
- 建议：把 `frames` 改为“样本窗口增量 + 累计”双字段；在 `device` 加入 `display.refreshRateHz` 与 `densityDpi`（Kotlin `info` 已返回，纯数值）；新增 `uiScroll` 事件：`listKind` 枚举（chat/worker/history）、`rowCount` 分桶（≤100/≤1k/≤10k/>10k）、`direction`、`frameCount`、`maxBuildUs`、`maxRasterUs`、`over16ms/over33ms`、`durationMs`（不含消息文本/ID）；仅在实际滚动或 fling 期间用内存计数，不采样渲染内容。
- 采集成本：低（纯内存计数，导出时读取）；`refreshRateHz` 为导出时一次 Display 查询或 Kotlin 已有字段。

### 3.2 功耗高

- 现状：`bunnyProcessSample` 返回 `uptimeMs/cpuMs/Process.getElapsedCpuTime()/batteryPercent/charging/powerSave/thermalStatus`（`BunnyProcessSample.kt:11-27`），注释明确“电池容量与热状态为整机口径”。`uiProcessSamples` 每 30s 一条（≤32），`lifecycle` 由 Dart 记录。无 wakelock/前台服务/网络/闹钟/CPU 分核。
- 建议：导出时计算相邻样本的 `cpuMsDelta` 与 `rssDelta`（避免误读累计值）；新增每 30s 的 `wakeLocksHeld`（0/1 计数）、`foregroundServiceActive`（bool）、`networkRequests`（计数增量）、`alarmsScheduled`（计数）；`powerProfile` 枚举（normal/powerSave/charging）已具备。**不要**采集应用列表、传感器原始数据、位置或电池序列号。
- 采集成本：低（Android 侧已有 PowerManager/BatteryManager 查询，导出时或样本时一次）。

### 3.3 审批提交后卡住

- 现状：`runtimeDiagnostics.begin()` 在 turn 开始记录 `stage=approval`（只区分 `allow` 与否与工具名，`bunny-runtime-diagnostics.mjs:80-82`）；Dart `events` 的 action=`permission` 记录结果码（如 `permission_expired/ask_state_changed/permission_outcome_not_recorded/stale_approval`），`ms` 可选但无阶段。无排队（`createApprovalQueue`）与 claim/finish 的时间点、无 `approvalEpoch` 变更。
- 建议：在运行时诊断增加 `approvalTrace`（≤16 条环形）：`seq`、`tool` 白名单、`phase` 枚举（`requested/claimed/queued/expired/cancelled/executed/denied/needs_review`）、`turn`、`msSinceRequested`、`queueDepth`；不记录 askId/requestId/用户文本/工具参数；把 `approval` 的 allow/deny 扩展为上述 phase，并让 UI `events` 的 permission 结果码使用同一枚举。
- 采集成本：低（事件驱动，纯内存）。

### 3.4 模型回复失败

- 现状：runtimeTrace `model` 行含 `code`（约 70 个固定码及其 HTTP/供应商别名映射，`bunny-runtime-diagnostics.mjs:35-46`）、`retries`、`firstEventMs`、`ms`；`events.model` 统计异常次数；`recentFailures` 收集失败。缺失：模型类别、接口格式、流阶段、重试退避、是否限流 `retryAfter` 超限。
- 建议：新增 `model` 行的非敏感字段：`modelClass`（`small/medium/large/unknown` 或模型 ID 的稳定哈希前 8 位，非完整 ID）、`apiFormat` 枚举（`anthropic-messages/openai-completions/openai-responses/google-generative-ai/unknown`）、`streamPhase` 枚举（`before_first/last_event/final_event`）、`attempt`（已有 retries）、`retryAfterMs` 分桶（0/<5s/5–30s/>30s）、`lastSeq`（流内事件序号整数）；不要记录 provider 响应体/请求头/错误文本。
- 采集成本：低（枚举与整数；已有 `streamSafely` 状态可注入）。

### 3.5 浏览器页面加载失败

- 现状：结果码集合已覆盖 `browser_timeout/page_timeout/page_network/page_blocked/protected_page/page_interrupted/page_changed_or_protected/user_control/stale_ref/browser_busy/browser_stopped/browser_unavailable/browser_disabled/invalid_browser_action`（`bunny_diagnostics.dart:88-99`、`bunny-runtime-diagnostics.mjs:24-28`）；`events.browser` 记录 phase 流转（`loading/ready/timeout/network/blocked/interrupted/paused/failed/closed/manual`，`:236-245,332-342`）。
- 建议：补 `browserOp` 枚举（`navigate/load/wait/query/click/type/scroll/close`）、`viewPhase` 枚举（`attached/detached/recreated`）、`rendererAlive`（bool，导出时查询一次 WebView 进程状态，成本中）；在 `observedTaskTools` 增加 `phase`；保持不输出 URL/host/标题/页面文本。
- 采集成本：低（现有码表扩展）；`rendererAlive` 为中（Android WebView 进程查询）。

### 3.6 浏览器控制权异常

- 现状：`bunnyLog.browser(state)` 只把 phase 变化记录到 events（`bunny_diagnostics.dart:332-342`）；`runtimeTrace` 仅记录 approval 工具名与 turn；`observedTaskTools` 有工具结果。
- 建议：新增 `browserLease` 事件：`phase` 枚举（`claimed/released/takeover/returned/refused_closed/refused_owner`）、`generation`（递增整数，非用户标识）、`actor` 枚举（`main/task/user`）、`refusedAction` 枚举（白名单动作）、`msSinceClaim`；不记录页面、标签页 ID 或用户输入。
- 采集成本：低（浏览器策略模块已有 owner/latch 状态，只需计数事件）。

### 3.7 Worker 卡死

- 现状：runtimeTrace 记录 `role=task` 的 `turn started/completed/failed`、tool started/finished（含 `ms/step`）、model retry/failed（含 `ms/retries/firstEventMs`），但 started 未 finished 时无配对标记；无队列等待、无心跳、无并发任务匿名句柄；`observedTaskTools` 只在 `tool.finished` 时写入（`bunny_diagnostics.dart:427-448`）。
- 建议：在 runtimeDiagnostics 增加：`taskSlot`（0..7 匿名槽位，按当前并发任务顺序复用）、`queueWaitMs`、`stageSinceMs`（当前 turn/tool/model 阶段开始时间）、`unfinishedTools`（计数）、`lastProgressAgeMs`（导出时计算）；`schedules` 事件记录 `dispatchOutcome` 枚举（`started/busy/offline/unknown`）与计数；不要记录任务内容/会话 ID/工具参数。
- 采集成本：低（内存时间戳/计数）。

### 3.8 Ubuntu 异常启动

- 现状：`bunny-ubuntu-runtime.mjs` 可返回 `workspace_lost/guest_exit/transfer_timeout/read_interrupted/denied/cancelled` 等错误，但 **JS `codes` 与 Dart `_codes` 都不包含这些字符串**（已核对 `bunny-runtime-diagnostics.mjs:4-32`、`bunny_diagnostics.dart:44-180`），导致 `safeCode()` 与 Dart `_safe()` 只能记录 `unknown`；`events` 无 `ubuntu` 动作（`_actions` 列表 `bunny_diagnostics.dart:20-37`），只有 `ubuntu_read/write/edit/unzip/export` 作为工具名出现（`:218-222`）。无启动阶段与资源不足原因。
- 建议：在两层码表加入固定 Ubuntu 码：`ubuntu_asset_invalid/ubuntu_cache_repair_failed/ubuntu_engine_start_failed/ubuntu_guest_boot_timeout/ubuntu_workspace_lost/ubuntu_guest_exit/ubuntu_transfer_timeout/ubuntu_read_interrupted/ubuntu_denied/ubuntu_disk_insufficient`；新增 `ubuntuTrace`（≤16）：`phase` 枚举（`asset_check/cache_repair/engine_start/guest_boot/ready/released`）、`ms`、`attempt`、`code`、`tempDiskFreeMbBucket`（分桶，非精确路径）。不要记录 rootfs 路径、任务目录名或 stdin/stdout 内容。
- 采集成本：低（运行时已有状态机与错误码，仅做映射）。

### 3.9 存储占用异常增长

- 现状：`storage` 已是本产品最强的诊断面：25 类分组、logical/allocated、最大文件分配、`complete/errors/skipped/duplicates`、`androidUid` 系统对账、`baseApkBytes` 单列（`bunny_diagnostics.dart:489-522`、`BunnyStorage.kt:72,135,143-145,193`）；S5/09 静态核对上限 12000/24 层/1200ms 且不输出路径/文件名。缺失：多次导出间对比、SQLite 内部与行数、增长原因标签。
- 建议：导出时附带 `storageSummary` 的紧凑摘要（各分组 logical/allocated、文件数）并允许客户端在**本机**与上一次导出比较（不自动上传）；新增低成本的内部计数：`sqlite` 页面数/空闲页、WAL 字节、`taskEventsRows`、`schedulesRows`、`permissionRows` 分桶或精确整数（不读消息内容）；新增 `storageNote` 枚举（`ubuntu_cache_present/legacy_runtime_present/webview_data_present`）。
- 采集成本：低（导出时一次 SQLite 查询/文件 stat；不新增定时扫描）。

### 3.10 后台唤醒失败

- 现状：`_actions` 有 `schedules/notifications/self_reminder`（`cron_create` 等工具名），`_codes` 有 `schedule_uncertain/invalid_schedule`（`:170-171`），但无 `wake` 动作/结果码；`bunny-wake-runtime.mjs` 的 busy 延迟（非 clock 类延后 500ms 并等待 pulse）没有诊断计数；`uiProcessSamples` 有 `powerSave/charging/batteryPercent/lifecycle`，可作环境线索但无匹配关系。
- 建议：新增 `wake` 事件：`kind` 枚举（`clock/report/schedule/self_reminder/notification`）、`dueBucket`（<1s/1–10s/10–60s/>60s）、`firedDeltaMs`、`outcome` 枚举（`fired/deferred_busy/deferred_offline/coalesced/dropped_closed`）、`count`；在 Android 导出时附带一次 `exactAlarmAllowed`（bool）/ `batteryOptimizationIgnored`（bool），不读通知内容与应用列表。
- 采集成本：低（WakeRuntime 已有计时器与 busy 判断）；Android 状态查询为中（导出时一次）。

### 3.11 模型切换上下文溢出

- 现状：`contextMetrics` 提供 token 计数与估算（输入/输出/cacheRead/cacheCreation/uncached/estimatedTools/System/History/Dynamic、firstTokenMs、change 枚举），`recentFailures` 可含 `context_window_too_small/request_too_large/reply_limit`；runtimeTrace model 行有 `code`（`provider_rejected/provider_request_failed/request_too_large?` 见白名单）。缺失：模型切换事件、窗口与预算阈值、溢出量、压缩触发/结果。
- 建议：新增 `contextSwitch` 事件（≤16）：`fromClass/toClass`（模型类别枚举或哈希前 8 位）、`windowTokens`（枚举桶：≤32k/≤64k/≤128k/≤200k/>200k）、`triggerTokens`、`retainedTargetTokens`、`usedRatioPct`（整数）、`compaction` 枚举（`none/triggered/committed/failed`）、`overflowTokens`（整数上限字段）；在 `contextMetrics` 样本 add `turn`（已有 runtime turn 计数时）以与 model failed 对齐。
- 采集成本：低（预算计算已有常量与 usage，无需新扫描）。

### 3.12 插件执行失败

- 现状：`events` 有 action=`plugins`，但 `_codes` 无 `PLUGIN_BUSY/PLUGIN_DISABLED` 等插件生命周期码（`bunny-plugin-publication.mjs:4-23` 抛出 `PLUGIN_BUSY`/自定义失败码），会落入 `unknown`；`observedTaskTools` 可记录 `mcp_invoke/skill/skill_run` 的 `status/error`，但无插件槽位与生命周期阶段。
- 建议：在两层码表加入固定插件码：`plugin_busy/plugin_disabled/plugin_publish_failed/plugin_restore_failed/plugin_timeout/plugin_crashed/plugin_invalid/plugin_session_end`；新增 `plugin` 事件字段：`slot`（0..15 匿名槽位）、`phase` 枚举（`load/publish/restore/disable/invoke/lifecycle/unload`）、`code`（上述白名单）、`ms`、`retry`（bool）；不记录插件名、路径、工具参数或返回内容。
- 采集成本：低（publication guard 与插件桥已有生命周期点）。

## 4. 关联性与隐私红线

- **关联缺口**：JS runtimeTrace 用 epoch ms（`atMs`）+ 数值 `turn`；Dart `events` 用 ISO 时间（同进程 `DateTime.now()`）+ 动作名，二者无共享 turn/操作号。虽然同一个应用进程内时间可比对，但窗口上限不同（runtime `events` ≤96、`failures` ≤24、UI `events` ≤200）且导出为两次独立快照，长任务可能已淘汰早期事件。建议新增一个仅本进程有效的递增 `opSeq`（整数）贯穿 UI 请求、runtime turn、approval、tool 与 model 行（不持久化、不跨设备），以提高同事件关联性。
- **绝不默认采集**（现有代码已遵守，建议字段必须继续遵守）：
  - 聊天正文、思维链/隐藏推理、助手/用户原文、附件内容；
  - 完整文件路径、文件名、rootfs/工作目录、包名列表、会话/任务/请求 ID、用户/设备标识符；
  - 完整 URL（含路径与查询串）、页面标题/文本、Cookie、Token、API Key、Authorization、密钥、密码、验证码；
  - 截图、录屏、剪贴板、用户文件、通知正文、联系人/位置；
  - 原始异常消息/堆栈文本（仅允许白名单 `code` 与正则提取的 Dart 栈帧路径，现状 `bunny_diagnostics.dart:567-578`）。
- 导出确认文案（`bunny_diagnostics.dart:608`）声明“无聊天正文、附件或密钥”，新增字段后应同步更新说明，但仍无需新增系统权限或定时任务。

## 5. 建议优先级（按诊断价值/成本）

1. **P1**：补齐 Ubuntu / 插件 / 唤醒三组固定错误码白名单（当前真实故障被折叠为 `unknown`，属“有数据但不可读”）。
2. **P1**：`frames` 增量化 + `display.refreshRateHz` + 滚动会话计数（快速滚动掉帧目前只能看累计值）。
3. **P2**：approvalTrace 阶段/排队耗时与 `opSeq` 关联号（审批卡住、Worker 卡死均缺少阶段时间线）。
4. **P2**：model 失败/上下文溢出的非敏感枚举字段（modelClass、apiFormat、streamPhase、windowTokens、compaction 结果）。
5. **P3**：storage 内部计数与可选本机快照对比；功耗增量与系统状态计数；浏览器租约事件；插件槽位/阶段。

## 6. 未执行与边界

- 无 Flutter / JDK / 真机：未实际导出 `bunny-diagnostics-v1` 报告，未验证 Kotlin `bunnyStorage`/`bunnySample` 真机返回；上述字段以静态源码为准（`STATIC_CONFIRMED`）。
- S4-25（诊断导出期间任务变化，100 次）在 Node 侧验证 `runtimeDiagnostics.snapshot()` 的快照隔离与事件上限，见 `tests/s4-storage-schedule.test.mjs`；不覆盖 Flutter 导出 UI。
- 本轮不修改产品源码（含诊断代码）；本文件仅给出字段建议与成本评估。
