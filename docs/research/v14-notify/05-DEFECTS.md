# 05 · 缺陷与观察项（基线 20d96ca6）

本轮唯一确认缺陷 **DEF-V14-01**；另有 3 个观察项（不是本轮确认缺陷，不夸大）。所有结论只对被测 SHA `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` 的未改源码成立；V14 集成后需复测。

## DEF-V14-01（P2，夹具级确认，真机窗口未测）

**标题**：通知已展示后、SharedPreferences.apply() 落盘前进程死亡，重启会再次对同一事件调用通知（账本重放）。

**位置（精确行号）**：

- Android 投递与账本：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyNotifications.kt:44-49` — `persist()` 使用 `history.edit()...apply()`（异步落盘）；比较仅在内存 Set 与当前 prefs 不同才写。
  - `.../BunnyNotifications.kt:121-151` — 主 Looper `FutureTask` 中先 `ledger.update(... show ...)`，其中 `BunnyNoticeLedger.update` 先 `posted.add(event)` 再 `show(event)`（`BunnyNoticeLedger.kt:38-61`，尤其 `:57-58`），成功后才 `persist()`（`BunnyNotifications.kt:139-140`）。
  - `.../BunnyNotifications.kt:33-34` — ledger 是从 prefs `bunny_delivery_v1.seen/posted` 惰性恢复的实例内存状态；新进程只能从磁盘旧值恢复。
  - `.../BunnyNoticeLedger.kt:33-36,63-67` — `retry`/退场语义。
  - 对照既有 V9 文档自述残余窗口：`docs/qa/bunny-v9-android-idle.md:12`（“系统通知与 SharedPreferences.apply 之间没有跨进程原子事务，极端强杀窗口仍需实测”）。
- Node 队列侧（放大窗口：无投递确认，保留并重复返回全部事件）：
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1473-1485` — SQLite 表 `bunny_notice_queue(id,kind,sessionId,created)`；只在启动时删 >24h（`:1475`）；Map 从表加载（`:1476`）；`notice()` 以 `INSERT OR IGNORE` 写入（`:1482`），超过 256 淘汰最旧（`:1484`）；**无确认/删除调用**。
  - `.../bunny-preview.mjs:2144-2169` — 每次 `/notifications` 返回 `[...notices.values()]`（`:2165,2169`），只要事件仍在 24h 队列内就会再次下发。
- 真实通知器的缓解（**只静态阅读，未上真机**）：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/notify/ChatNotifier.kt:110` 设置 `setOnlyAlertOnce(true)`，`:132-139` 以 `tag/id`（group/key 派生）调用 `nm.notify`；若系统里同一 tag/id 通知仍在，重复 `notify` 通常原地更新且不再次响铃/横幅；若通知已被清除（用户划掉/重启后系统清空）再投递则可能重新出现。**真实 Android 上这一窗口是否导致可见重复通知/再次提醒，未在设备验证，不得据此断言必然出现两条独立通知，也不能据此把 A15 计为通过。**

**复现（可重复，最小失败用例）**：

```bash
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --android-only --only A15
```

夹具 `dsh-go/tooling/bunny-reliability/v14-notify/android/harness/Harness.kt` A15（说明另见 `fixtures/repro-def-v14-01.md`）：

1. 启用后台（`bunny_wake_v1.enabled=true`），服务返回合成事件 `{sessionId:"s1",kind:"chat",id:"c1"}`；
2. `BunnyNotifications.poll(false)` 经替身 `ChatNotifier.show()` 展示一次（`NotifySink.shows.size==1`），随后 `persist()` 用 `apply()` 排队写 `bunny_delivery_v1.seen`；
3. 在落盘前模拟进程死亡：`FakeAndroid.crashBeforeFlush()` 丢弃 pending 写，再从磁盘旧值重载内存（`seen` 为空）；
4. 新进程创建 `BunnyNotifications`，Node 侧仍返回同一事件；再次 `poll(false)` 再次调用 `show`；
5. **期望**：重启后不重放已展示事件，`NotifySink.shows.size == 1`；**实测**：`2`，A15 failed（`expected=1 actual=2`，3 断言中末尾失败）。

**根因链**：展示（系统通知已发出）→ 账本仅在内存 `posted/seen` → `persist()` 异步 `apply()` → 进程在落盘前死亡 → 新进程从磁盘恢复不到该事件 → Node 队列无 ack 且每次返回全部 events → `ledger` 认为全新 → 再次 `show`。即使把 `apply()` 改成 `commit()`，也需分析相反窗口（先落盘成功但通知尚未发出/被系统拒绝时进程死亡会漏报），因此修复应是跨层/两阶段设计，而非单行替换。

**建议修复方向（不改本轮产品源码，仅给主控）**：

- Android 侧：引入明确的两阶段状态（如 `pending-show → shown`）与启动对账：落盘“待展示”后再 `show`，成功后可靠记录“已展示”；启动时对“待展示但可能已展示”的事件按通知身份（tag/id/key）查活跃通知或系统去重，避免重复展示与漏报；或至少先同步 `commit()` 再 `show` 并接受/补齐漏报补偿（需评估）。
- Node 侧：增加按事件 id 的投递确认/过期策略（Android 成功展示/消费后 ack），与 Android 账本联动；保留 24h/256 上限与离线友好；注意 ack 丢失/重启的幂等。
- 验收：A15 必须转绿；新增反向崩溃窗口用例（落盘后通知发出前死亡不丢报）；真机测试强杀、划掉通知、重启三场景。若决定接受该窗口，需书面豁免并更新 V9/V14 文档与测试预期（不能静默把 A15 标通过）。

## OBS-V14-01 双实例旧账本模型（观察，不是已确认可达缺陷）

- 现象：A18 构造两个 `BunnyNotifications` 实例，均在事件到达前加载空账本；事件到达后 A 展示一次，B 用自己旧内存账本再展示一次（当前模型 `staleDuplicateShows=2`）。
- 位置：`BunnyNotifications.kt:33-34`（每实例 `ledger by lazy` 从 prefs 恢复一次）；`BunnyNoticeLedger.kt:38-61`（`seen` 仅内存，不跨实例刷新）。
- 可达性：当前单服务/主 Looper 串行 + Worker `current()`/`ownsWake` 门禁（`BunnyNotifications.kt:77-78`；`BotRuntimeManager.kt:35-49,93-108`；A06/A07 未观察到重复）下，**不是已确认可达缺陷**；若 V14 引入多实例/多线程发布，必须改为进程级共享账本或主线程串行验证。A18 已把断言设为 1..2，若 V14 修复为共享账本（1 次）仍可通过，不会误报回归。

## OBS-V14-02 recheck 的恢复节奏（观察，设计边界）

- `recheck` 由 blocked 通知或无过期时间 pending 写入（`BunnyNotifications.kt:141`），但 `due()` 不包含 recheck（`BunnyBackground.kt:40-45`）；`orphan()` 仅当 `running||recheck` 且 phase failed/stopped（`:34`）。
- 因此：FGS 存活时靠服务自己的轮询恢复（blocked 非 pending 事件从 5 s 退到 10→20→30 s；plan.pending 时保持 5 s）；进程死亡/phase stopped 后靠 `bunny.recover` 15 分钟 KEEP 周期 Worker 检查 orphan→pulse（或被系统强停时只能等用户重新打开，Android 强停本就不投递）。A13 已验 blocked→recheck→orphan→恢复仅一次。
- 不是缺陷，但 V14 若调整 cadence/orphan/recover 常量或把 recheck 当成 due，需重跑 A01/A05/A13/A19 并在真机确认恢复时延可接受。

## OBS-V14-03 Node 通知队列无投递确认（观察，放大 DEF-V14-01）

- `bunny-preview.mjs:1473-1485,2165-2169`：队列只在启动清 >24h、Map 上限 256 淘汰最旧，无 ack/删除；每次 `/notifications` 返回全部 events，Android 的 `bunny_delivery_v1.seen` 是唯一去重屏障。正常稳态不会重复通知（A08/A14），但账本丢失/损坏/落盘前崩溃（A15）或首次切到新设备/重装（队列已空则不会）时窗口暴露。建议与 DEF-V14-01 一并考虑 ack；若保留现状，需在文档明确 24h 内重放风险并保持 Android 账本可靠落盘。

## 附：精确闹钟权限/系统广播（已归入 06 未测项，不列为缺陷/观察项）

- 已核对源码：无精确权限、API<31、active 计划、`SecurityException` 均走非精确回退（`BunnyBackground.kt:25-26,93-95`）；`BunnyMirrorChange` 对精确权限变化、active 变化、本地期限变化会重排闹钟（`BunnyWakePlan.kt:22-28`）；`SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` 广播触发 `restore(force=true)` 重排（`bunny/AndroidManifest.xml:38-45`；`BunnyBackground.kt:47-61,101-103,111-121`）。
- 但**系统是否投递精确权限变化广播、`canScheduleExactAlarms()` 真机行为、精确/非精确闹钟在 Doze/省电下的实际到达时间均未上机**，归入 06 未测项，不作为缺陷计数。
