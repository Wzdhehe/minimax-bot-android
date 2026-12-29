# 03 · 每种状态的调度表与不可移除的观测点

## 1. 口径

- 表中“间隔/期限”均来自基线源码常量与分支；源码位置见 02。
- “宿主已验证”指 04 的 A/N 夹具或既有未改测试覆盖；**不代表真机系统调度或耗电**。
- Android 侧持久镜像只有一个 SharedPreferences 文件 `bunny_wake_v1`（键 `enabled/running/at/network/active/recheck/exact`）；通知去重/展示状态在 `bunny_delivery_v1`（`seen/posted`）；分类开关在 `bunny_notice_categories`。这些键/文件都是验收查询点，**不可在 V14 接线时静默改名或移除**。

## 2. Android 状态 / 调度表

| # | 状态或触发 | `bunny_wake_v1` / 内存状态 | AlarmManager | WorkManager（唯一名） | 服务轮询 | 通知/账本行为 | 宿主证据 |
|---|---|---|---|---|---|---|---|
| S1 | **未启用 / 非 Preview 包名** | 无 `enabled=true`；非 Preview 时 `enabled()` 恒 false | 不排；启动时旧计划取消 | 不排、不 pulse、不修改 | 不启动 poll loop | 无 | A02、A05（disabled）、A16（null intent disabled） |
| S2 | **启用，空闲（无期限、active=false）** | `enabled=true`，`at=0`、`network=0`、`active=false`、`recheck=false`、`running=true`（FGS） | 取消闹钟 | 仅 `bunny.recover` 周期 KEEP，15 分钟周期，initialDelay 15 分钟 | 首次 1 s，之后稳定退避 5→10→20→30 s（封顶 30 s） | 无变化不重发；poll 成功刷新 `lastPoll` | A01、A02、A03（unchanged）、既有 1h 模拟 720→122 次读 |
| S3 | **启用，未来本地期限** (`at>now`) | `at` 持久化（commit） | `RTC_WAKEUP`，API<31 或 `canScheduleExactAlarms()` 且非 active 时 `setExactAndAllowWhileIdle`，否则 `setAndAllowWhileIdle`；时间钳制 `max(now+1000, at)`；`SecurityException` 回退非精确 | `bunny.clock`：OneTimeWorkRequest initialDelay=`max(0, at-now)`，REPLACE，无约束 | 下次间隔 `min(cadence, at-now)`（最多 30 s；接近期限提前到 ≤2 s） | 若为 pending 最早 expiry 会 `withExpiry` 把 `at` 提前到 expiry | A03、A10（expiry=at 且布闹钟）、A01（near/far deadline） |
| S4 | **启用，未来网络期限** (`network>now`) | `network` 持久化 | 不因 network 单独布闹钟（闹钟只看 at） | `bunny.online`：OneTimeWorkRequest initialDelay=`max(0, network-now)`，`NetworkType.CONNECTED` 约束，REPLACE | 同 S3 的 cadence（plan.network 不直接缩短，靠 worker/网络回调/常规轮询） | 无网络通知 | A03、A04（network-only due 需 validated online）、A17（validated 变化触发轮询） |
| S5 | **active=true（有发布/保存/任务写入/延迟通知/任务 wake 工作）** | `active` 持久化；`at` 被 `updated()` 钳定为固定 2 分钟检查点（不随每次 poll 后滑） | 始终非精确（`precise && !next.active` 才精确） | `bunny.clock` 在 `at`（下一步 active 检查点） | 间隔回到 **5 s**；Node `wakeState.active` 叠加 current/saving/pendingTaskWrites/deferredNotices/tasks.hasWakeWork | 新事件照常按账本；无静默重报 | A01（active→5s）、A03（active 非精确闹钟）、既有 BunnyWakePlanTest watchdog |
| S6 | **本地到期 / 闹钟到达**（at<=now，action=`bunny.clock`） | `due()` 或 orphan | 触发后不再重排（除非后续 sync 有变化） | `receive` 只 `pulse`：`bunny.pulse` OneTimeWorkRequest(`run=true`，API≥31 expedited + `RUN_AS_NON_EXPEDITED_WORK_REQUEST`) KEEP；`recover` 仍周期 | 若 FGS 存在：poll 立即（收到 wake? 注意广播只 pulse Worker；FGS 的 `wakeAndConfirm` 由 Worker 交接触发） | 由 Worker/FGS 后续 poll 取 events/pending | A04（TIME_SET due pulse、WAKE due 只 pulse 不 rearm）、A05（delayed worker due→pulse、KEEP）、A06（4 次结算） |
| S7 | **网络到期（`network<=now && online`）** | `due()` 真 | 不单独布 network 闹钟 | 同上 pulse；`bunny.online` worker 由 CONNECTED 约束触发 | 同上 | 同 S6 | A04（network due 需 validated online）、A17 |
| S8 | **离线，Node 侧宽限内** | Node `wakeState`：`networkAtMs=at`，`nextAtMs=at+grace`（task 1 分钟 / followup 10 分钟 / reminder 0） | 到点仍按闹钟/Work 触发，但 Node 跳过不消费 | `bunny.clock` / `bunny.online` 按各自期限 | Node tick 尾部必有 nextAtMs，blocked 时最多 10 s 安全检查；Android 端照常轮询（plan active? wakeState active false，若无其他工作可退避） | 不产生 missed/reminder；在线恢复后可在宽限内派发一次 | N02（离线 30 s 后在线，1 分钟宽限内派发且无 missed）、N04（10 s safety） |
| S9 | **离线超过宽限 / 在线迟到** | Node `wakeState` 无该 job due | — | — | — | 任务迟到 ≥1 分钟记 missed；followup 离线/在线 ≥10 分钟记 missed；写 `status=missed`、`nextAtMs=null`，发 `missed`；重启不重放 | N02（missed 一次且重启不重放、followup 10 分钟） |
| S10 | **orphan（`running` 或 `recheck`，且 phase failed/stopped）** | `running` 或 `recheck` 为 true；phase failed/stopped | 无新增 | `recover` 每 15 分钟 KEEP 检查，`due` 或 `orphan` → pulse；`bunny.pulse` KEEP 去重 | 无 FGS 时由 pulse run worker 接管 | 重试 blocked/pending；恢复后不重放已完成 | A04（orphan 条件）、A05（orphan pulse、KEEP、failed→retry）、A13（blocked→recheck→orphan→恢复→不再重复） |
| S11 | **Worker 延时路径（run=false）** | 可能 `at`/`network` 期限 | — | 仅 `bunny.clock`/`bunny.online` 到期调用；`due` 或 `orphan` 时 `pulse` 并等 8 s；KEEP 已有 pulse 时不再入队 | 无 | 无直接通知 | A05（due/orphan/KEEP/disabled/failed），延迟返回 success/retry |
| S12 | **Worker 执行路径（run=true）— 自有 runtime** | `beginWake` 成功：`wakeOwner=id`，`running=true`，`enabled=true`；FGS 启动后 `wakeOwner=null`（交接） | — | 同一时刻最多一个 `bunny.pulse`（KEEP） | Worker 自建 `BunnyNotifications(app, owner)`，第一次 poll 发 `wake=true`；后续每 2 s 轮询（`stop.await(2s)`）；连续 4 次成功+fresh+非 due 结算 success；deadline 8 分钟 → retry；phase failed → retry | 每次 poll 走完整账本/HTTP 路径；事件只展示一次（A06） | A06（4 次 poll ~6.4 s、次 poll wake=true、settled 后 running=false）、A19（单调时钟推进 8 分 5 秒 → retry，模拟时间） |
| S13 | **Worker 执行路径 — 交接常驻 FGS** | `beginWake` 失败或 `ownsWake` 变 false（服务已存在/takes over）；`endWake` 后仅释放自己的 owner | — | Worker 调 `BunnyNotifications.wakeAndConfirm()`，25 s 内 ack + `fresh()` → 进入 `while(due)` 每 2 s 检查 fresh/deadline；fresh 失效/超 8 分钟 → retry；phase failed/stopped → retry | 常驻 FGS 的 `BunnyPollLoop` 收到 `signal(true)` 立即读，下一次 publication 完成 confirmation；发布读取带 `wake=true` | 交接期间不重复通知（A07 实测 1 次 show） | A07（handoff 约 2.0 s 等待、总 3.1 s、无 beginWake、仅 1 次 show） |
| S14 | **常驻 FGS，前台（MainActivity inForeground）** | `botForeground=true`；enabled/running true | 按 plan | 按 plan | 主界面 resume/pause 触发 `signal(false)`；分类变更触发 `signal()`；服务 ready 触发 `signal()` | 非 schedule 事件前台静默消费；schedule 事件仅当 `NotifyPlugin.foregroundSchedule` true 才消费，否则前台保留转后台再展示；pending attention 前台仍保留，离前台后再展示；已消费事件不重放 | A09（complete consume、schedule inApp、拒绝后转后台重试、pending 离前台展示）、A17（MainActivity resume/pause、非 MainActivity 忽略） |
| S15 | **常驻 FGS，后台** | 同上 | 按 plan | 按 plan | 周期 5/10/20/30 s（受 plan/changed/pending/active/urgent 影响） | 新事件按分类（未静音）展示并记 posted；重复/静音/过期撤下；pending 过期过滤并取消 | A08、A10、A11、A13、A14 |
| S16 | **通知权限/渠道被拒** | poll 时 `show` 返回 false → `blocked=true`，`ledger.retry`，plan.recheck=true，persist commit；sync 返回后 `lastPoll` 更新 | 若 pending 有 expiry，plan.at 为最早 expiry；否则按原 at | 按 plan；无新期限时依赖 recover 周期（15 分钟）或 FGS 自身轮询 | FGS 仍在时按 cadence（blocked 非 pending 会从 5 s 退到 10→20→30 s；pending 会保持 5 s）；权限恢复后下一 poll 重试并只展示一次 | blocked 不算已投递（从 seen 移除）；恢复后不重复；recheck/orphan 驱动恢复 | A13（全局/渠道拒绝→recheck→恢复只展示一次、pending 过期取消）；既有 BunnyNoticeLedgerTest |
| S17 | **待确认/待处理（pending attention）及 expiry** | plan.at 取 `withExpiry` 最早 `expiresAtMs`，recheck 标记无 expiry 的 pending | 在 expiry 设 RTC_WAKEUP（若精确可用且非 active，否则非精确） | 按 plan | pending=true → cadence 5 s | 展示 attention（channel attention，expiresAtMs 透传）；过期过滤不展示，已展示的过期后 cancel；审批回答/撤下后 cancel 且不重放 | A10（expiry 过滤/闹钟/畸形条目）、A09（回答后 cancel）、A13（blocked pending 过期取消） |
| S18 | **分类静音/取消** | 不改调度；poll 时 muted 集合生效 | — | — | 分类变更调 `signal()` 立即读 | 已 posted 且被静音的取消并移除；静音期间的新事件记 seen 但不展示；解除静音不重放旧事件 | A11、既有 ledger 测试 |
| S19 | **显式停止（STOP action）** | `enabled=false`（commit）；`BotRuntimeManager.stop()`；`running` 重置由 endWake/服务停 | 取消 PendingIntent（requestCode 73） | 取消 `bunny.clock/online/recover/pulse` 四个唯一 Work | 服务停止，timers/callback 取消 | `onDestroy` 时 `retire=!enabled=true`：取消 attention posted，保留已完成 seen，清空 posted；下次启动待确认重新通知、已完成不重放 | A14（retire 语义）、A16（STOP 取消 Work/闹钟、注销回调） |
| S20 | **系统销毁/杀进程（enabled 仍 true）** | `enabled=true`，`running/recheck` 等保留 | 系统保留已排闹钟（若进程死亡） | WorkManager 持久工作保留（系统会按约束/重启恢复）；`recover` KEEP | 服务 START_STICKY：系统重启服务且 null intent 时若 enabled → 返回 START_STICKY 并重新初始化；若 disabled → stopSelf + NOT_STICKY | `retire=!enabled=false`：保留 seen/posted；重启恢复账本不重放已读（A08/A14）；但 A15 揭示 apply 落盘前死亡的窗口 | A08（重启恢复 seen 不重放）、A14（non-retire 不取消不重放）、A16（null intent enabled→sticky/restart；disabled→NOT_STICKY） |
| S21 | **开机/应用升级/调时/时区/精确权限变化广播** | `receive`：非 WAKE → `restore(force=true)`；若 due → pulse，否则 `signal(true)` | restore 重排/取消闹钟（force 下 local/alarm 都重建；精确看当前权限） | restore 重建 clock/online（REPLACE）；不重建 recover（已在 enable 时 KEEP） | 若 FGS 存活：signal(true) 立即读；若死亡：due 则 pulse worker | 由后续 poll 消费 events/pending | A04（BOOT、TIME_SET、WAKE 行为；未执行真实系统广播）、A03（force/sync 路径）；N03/N05（Node 时钟/时区/DST） |
| S22 | **精确闹钟权限撤销/无权限** | `exact` 偏好随 sync 写入 | API<31 或不能精确时一律 `setAndAllowWhileIdle`；SecurityException 回退；`SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` 广播触发 restore(force=true) 重排 | 不受直接影响（WorkManager 按自身期限） | 无 | 无 | A03（inexact 默认、active 强制 inexact、SecurityException 回退、precision 变化只重排 alarm 不重排 Work）；真实权限/系统广播未上机（06） |
| S23 | **双投递竞态（alarm + 延时 Work 同时到期 / Worker 与 FGS 并发）** | KEEP 唯一工作；Worker 执行前重查 `due` 或 `orphan`；`ownsWake` 与 `current()` 门禁；`endWake` 只释放自身 owner | 与 Work 两者可能都到达，但只 pulse 一个 KEEP 工作 | `bunny.pulse` KEEP：已有活跃 worker 时重复入队被忽略；`bunny.clock` REPLACE 只替换延时信号，不取消正在执行的 pulse | `wakeAndConfirm` 等待下一次 publication；旧 reader 在 owner 转移后 `close(false)` 且 delivery 前重验 `current()` | A06/A07 观测到单次展示；A18 为“双实例旧账本”模型级观察（当前单服务/主线程顺序下不可达）；真机 alarm+Work 同刻到达未上机 | A05（KEEP 去重、执行前重查）、A06、A07、A18、A19；N01（Node 原子 claim/重启不重放） |
| S24 | **Node 定时任务恰好到期** | Node 持久状态（job.status/nextAtMs/lastSlotMs/disabled） | Android 仅按 wake 计划拉取 | 同上 | 到点 `tick` 才消费（`nextAtMs > time` 才跳过） | reminder 一次、task 一次、重启不重放；提前不触发 | N01（59999ms 不动、60000ms 恰好触发一次、restart 不重放）、N06（150ms 定期提醒经 wakeRuntime 真实 timer 触发） |
| S25 | **Node 派发失败/结果未知** | job status/unknown | — | — | — | `scheduleFailed` / `scheduleUnknown` 通知由既有未改测试覆盖 | 既有 `bunny-schedules.test.mjs:69,108,198,444`（29/29 通过） |

## 3. Node 状态 / 调度表（`bunny-schedules` + `bunny-wake-runtime`）

| 状态 | `wakeState` / timer 行为 | 结果 | 证据 |
|---|---|---|---|
| 无截止任务 | `nextAtMs=null, networkAtMs=null, active=false`；tick 不调用 requestClock | 不排 clock | 代码 `bunny-schedules.mjs:533-543,548-563` |
| 未来 reminder/task（在线） | `nextAtMs=at`；tick 尾部 `requestClock(min(remaining, 15min))`（距期限近则更短） | 到点触发一次 | N01、N04（600000ms 级别剩余延迟） |
| 远期限安全上限 | 无 blocked 时 safety=15 分钟 | 至少每 15 分钟醒来检查一次；N04 验证请求约 600000ms 的剩余延迟 | `bunny-schedules.mjs:541-543` + N04 |
| active/dispatching 或离线宽限内 blocked | safety=10000ms；`remaining<=0` 时也 10000ms | 最多 10 秒复查；不会 10 秒循环扫描远期限 | N04（离线 blocked 请求 10000ms）、代码 `:541-543` |
| nextAtMs 已过期（≤now） | tick 会执行该 job；requestClock 用 10000ms 兜底 | 迟到提醒/任务按规则处理 | N01/N02、代码 `:543` |
| Web/wall clock 跳变 ≥1s | `checkTime()` 更新 offset；仅当已有 due clock 才 `request('clock')`；相对 timer 用 monotonic 不重算 | 旧相对 timer 不会挡住墙钟期限 | N05（500ms 忽略、1500ms 重排；无 due clock 不排） |
| 其他 handler busy（如 peer） | `pulse` 中非 clock 到期项推迟 500ms；clock 照常执行 | 定时唤醒不被长任务阻塞 | N05（peer pending 时 clock 仍执行）；代码 `bunny-wake-runtime.mjs:37-51` |
| handler 抛错 | 5s 后重试同 kind | 失败重试 | 代码 `:47`（静态 + 既有套件间接） |
| 时区/DST | `nextDaily` 按 job 存储时区；纽约 2026-03-08 02:30 缺口→07:00Z；纽约 2026-11-01 01:30 重叠只一次；上海 09:00 正确 | 不受设备时区影响 | N03 |
| 通知投递队列 | 启动清 >24h；Map 上限 256 淘汰最旧；每次返回全部 events；无投递 ack | Android ledger 去重；A15 暴露落盘前死亡窗口 | N?（我们未测 preview 队列本体，见 06）；代码 `bunny-preview.mjs:1473-1485,2169`；A08/A14/A15 |

## 4. 不可移除的查询与观测点（验收/排障必须保留）

| 观测点 | 位置/键/字段 | 用途 | 约束 |
|---|---|---|---|
| 后台镜像偏好 | SharedPreferences `bunny_wake_v1`：`enabled`、`running`、`at`、`network`、`active`、`recheck`、`exact` | 判断启用/持有 wake/期限/恢复标记；V14 验收逐项核对 | 只存时间与布尔提示，不存 prompt/URL/session/凭据/可执行载荷（源码注释 `BunnyBackground.kt:12`）；不得移除或静默改名 |
| 投递账本偏好 | `bunny_delivery_v1`：`seen`、`posted`（StringSet，每项 JSON `["session","kind","id"]`） | 去重/重启恢复/retire 语义 | 与 DEF-V14-01 修复相关；任何改字段必须迁移并重跑 A08/A14/A15 |
| 通知分类偏好 | `bunny_notice_categories`：`chat/completed/failed/ask/permission/schedule`，默认 true | 静音/取消与恢复不重放 | 迁移须保持默认 true 与 key 名 |
| 唯一 Work 名 | `bunny.clock`、`bunny.online`、`bunny.recover`、`bunny.pulse` | 核对 REPLACE/KEEP、约束、周期 15 分钟与取消清空 | 不得改名（会留下旧工作成为孤儿） |
| 闹钟 PendingIntent | requestCode `73`，action `bunny.clock`，Receiver `BunnyWakeReceiver` | 验证取消/替换/发送 action | 不得改 requestCode/action 而不提供取消迁移 |
| 系统设置状态查询 | `minimax/bot-settings` → `bunnyBackground`（仅 Preview）`op=status/exact/battery/app`；返回 `brand/exact/enabled/restricted/saver/idle/optimized/online` | 设置面板与验收读状态；打开系统页面 | Preview 包名守护；不直接请求电池优化豁免；不新增电量档位 |
| 通知桥与分类 | `dsh/notify`：`status`、`bunnyNoticeOptions`、`setBunnyNoticeOption`、`requestNotifications`、`foregroundSchedule`；事件 `dsh/notify/taps`、`/actions` | 核对分类/权限/前台 schedule 消费/点击导航 | 不在本验收改；保留 screen/tap 仅导航边界 |
| 进程诊断字段 | `BunnyServiceFacts`（`noticePolls` 原子计数、`botForeground`、`dshLock`）与 `BunnyProcessSample` 输出 `noticePolls`、`botForegroundService`、`dshRuntimeWakeLockHeld` | 区分 FGS 是否在、Bunny 是否读通知、旧 DSH 锁是否在；**不能用 FGS 通知推断 CPU 持锁** | 诊断名/语义保持；不采集账号/消息/凭据；真机 CPU/电量/FPS 另测 |
| Node `/notifications` 契约 | 请求 `{online:boolean, wake:boolean}`；响应 `events[]`、`pending[]`（含 `expiresAtMs` 仅 when online bool）、`wake{nextAtMs,networkAtMs,active}` | 端到端落点；在线/离线恢复、wake 触发、过期 | 字段/类型（尤其 online 必须 boolean）不得改；改则 Android 与工具同步 |
| Node `/schedules` 契约 | `options/list/runs/runNow/pause/resume/delete/acknowledge/reschedule/manualSave` | 查询/创建/重排任务与待办查询 | 保留确认（manualSave confirmed）与版本检查 |
| Node 通知队列表 | `bunny_notice_queue(id,kind,sessionId,created)`；启动清 >24h；Map >256 淘汰最旧 | 审计重报来源 | 如 V14 增加 ack/删除，必须同步更新 A15/OBS-V14-03 并重跑 |
| 日志 | Log tag `MiniMaxBotRuntime`（`bot_fgs_foreground`、`bot_fgs_requested`） | 真机 logcat 核对 FGS 启动路径 | 不输出 token/消息正文/账号；仅事件标签 |

**每种状态对应的查询**：见第 2/3 表“宿主证据”列；真机还需对同一状态查 `bunny_wake_v1`、`bunny_delivery_v1`、`dumpsys jobscheduler`、`dumpsys alarm`、`dumpsys notification`、`dumpsys activity services`、`dumpsys power`（是否持有旧 `dsh-app:runtime` 锁）、logcat `MiniMaxBotRuntime`。这些系统 dumpsys 本轮未执行。
