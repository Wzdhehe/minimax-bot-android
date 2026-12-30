<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android V17 · MCode03 · 独立复测报告

基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`
独立 worktree：`D:\Bunny-V17\MCode03\src`，分支：`qa/v17-runtime`（仅新增 `docs/research/v17-runtime/` 与 `dsh-go/tooling/bunny-reliability/v17-runtime/`，未改产品源码、旧断言、锁文件、pin、CI、签名或联合分支）。
环境：Windows 10.0.26300 x64；Node `v24.14.0`（内置 `node:sqlite`，SQLite `3.51.2`）；没有 Android 设备/模拟器。

## 实测状态表

| 阶段 | 状态 | 证据 | 说明 |
| --- | --- | --- | --- |
| Phase 1 唤醒/轮询/通知 | 完成（无设备） | `PHASE1.md`、`raw/v17-wake.json` | 11 个虚拟场景 ×(预热冷跑+5 重复) 全部通过且确定性一致；9 项签名探针通过；Kotlin 为 Node 镜像。 |
| Phase 2 浏览器/Ubuntu | 完成（无设备） | `PHASE2.md`、`raw/v17-lifecycle.json` | 16 个 Node 状态机场景 ×(预热+5 重复) 实测通过（deterministic=true、expectations OK，除刻意反例断言）；记录首个可复现反例 `BROWSER_MANUAL_TERMINAL_RELEASE`。 |
| Phase 3 真实墙钟 30 分钟 + 空对照 | 完成（宿主机墙钟，无设备） | `PHASE3.md`、`raw/v17-soak.json`、`raw/v17-idle.json`、`raw/soak-*-samples.jsonl`、`raw/v17-cleanup.json` | 真实墙钟混合 30 分钟（1800.206s）+ 5 分钟空对照（300.184s）+ 独立逐分钟空对照 5 分钟；短基准 1 次冷启动单列 + 预热 1 次 + 5 次测量；建议清理 SQL 17/17 回归通过。 |
| 离线工具 | 完成 | `dsh-go/tooling/bunny-reliability/v17-runtime/` | 全部导入强制 `--root`；`run-locked.ps1` 持 `Local\BunnyV17Bench`；冻结构建/锁文件未改。 |
| CHECKPOINT / HANDOFF | 完成 | `CHECKPOINT-01-wake.md`、`CHECKPOINT-02-lifecycle.md`、`CHECKPOINT-03-soak.md`、`CHECKPOINT-04-delivery.md`、`HANDOFF.md` | 每阶段落盘。 |

## 三项最重要发现

### 1. 浏览器手动接管中任务结束会销毁页面（已证反例，高优先级）

- **现象**：用户手动接管/登录后（`handoff(true)`），普通 `close` 命令返回 `user_control` 且不销毁页面；但任务结束（或主轮非 completed）时 Node `releaseBrowser` 发送 `{browser:'release'}`，Kotlin 以 `terminal=true` 调 `BrowserLease.release`，绕过 `manual && !terminal` 保护，随后 `close()` 销毁 WebView，登录态丢失。
- **证据**：`raw/v17-lifecycle.json` 的 `browser_end_during_manual` 场景：`closeCommandResult={ok:false,error:"user_control"}`，`releaseResult={ok:true,closed:true}`，`stateAfter.pageAlive=false`。源码链路：`bunny-preview.mjs:1275`（releaseBrowser）→ `:1505-1507`（onTaskEnded 无条件释放）→ `:1989`（非 completed 主轮）；`BunnyBrowser.kt:413-428`（close 拒 manual）与 `:430-435`（release terminal）、`BrowserLease.kt:136-146`（`:144` 只拦 `manual && !terminal`）、`bunny-browser-sessions.mjs`（manual 时 refresh 返回 browser=false 但保留 record）。
- **最小修复（Codex C）**：在 `BunnyBrowser.command` 的 `release` 分支（或 `BrowserLease.release`）当 `lease.manual==true` 时不清理/不 `close()`，只移 queue 引用并返回 `ok`（与 close 的 `user_control` 契约一致）；Node 侧应在 `bindBrowserSession` 记住 state.manual，手动页面不发送 terminal release 或忽略其结果。回归反例：`handoff(true)` → release → `pageAlive=true, manual=true`；`handoff(false)` → close 仍销毁；普通自动流程 release 仍关闭。

### 2. `preview_permission_requests` 没有清理路径，审批卡按次永久留存

- **静态核对**：全仓 `dsh-go` 检索 `preview_permission_requests`：只有 `bunny-permissions.mjs:55-76` 建表/索引与 SELECT/INSERT/UPDATE（`claim`、`expireStmt` 把过期 pending 标为 completed/outcome=expired，`:169` `revoke` 同理）；没有 `DELETE FROM preview_permission_requests`、启动清理或保留期任务。`pending()` 过滤 `expires_at>now` 但不改状态；`recoverInterrupted` 只处理 `status='claimed'`。
- **实测量化**（真实代码 + D 盘真实 SQLite 文件，合成卡片）：独立短基准 1000 条 = 6,280.788 ms 中位数（5 次 5,633.095–6,585.428 ms），SQLite 文件 +327,680 B（5 次一致，≈328 B/行）；混合 30 分钟创建 901 条、`permissionRowsDeleted=0`、最终 `preview_permission_requests=901` 行（另有 58 次过期 claim 被拒只标记 `completed/expired`，不删行）。独立一次性 DB 的清理实验：删 999/1000 过期 pending，保留 1 条被迟到 claim 标记为 `completed/expired` 的行；未过期 pending 仍可 claim，claimed 行在过期后仍被 `recoverInterrupted` 转 `needs_review`，executed/denied/revoked 回执与 3 张调度表行数不变；再填充 1000 条后为 1,001 行且 DB 仍 520,192 B（页复用）。负对照 `DELETE ... WHERE expires_at<=now` 会删掉 claimed/executed 等 4 条受保护行（事务回滚）；`raw/v17-cleanup.json` 17/17 checks 通过。
- **保留/依赖**：`bunny-chief-knowledge.mjs:11-39` 的 `mediaLookup` 依赖 `action='mmx' AND decision='allow' AND status='completed' AND outcome='executed'` 的旧回执行回执；`recoverInterrupted` 依赖 `status='claimed'` 行做崩溃恢复。因此清理不能粗暴清空全表。
- **最小修复（Codex C）**：在 `createPermissionStore` 初始化（`:76` 之后）执行只清“未决且已过期”的行：`DELETE FROM preview_permission_requests WHERE status='pending' AND expires_at<=?`（`now()`）；不要删 `claimed`、不要删 `completed/executed` 回执、不要删未过期 pending；如需控制记录量可另设长保留期清 `outcome IN ('denied','expired','queue_cancelled','failed') AND completed_at<now-retention`，保留 executed 媒体回执。独立抛掷 DB 回归（`run.mjs --phase cleanup`，`raw/v17-cleanup.json`，17/17 通过）：过期 pending 被删；未过期 pending 保留并可 allow/claim；claimed 行过期后仍被 `recoverInterrupted` 转 `needs_review`；executed/denied/revoked 回执保留，撤销/拒绝后的迟到点击返回 `permission_closed`；3 张调度表行数不变、清理后调度仍按原 `runAtMs` 触发恰好 1 次 reminder（`schedule-fires-once-after-prune`）且权限表无外键；过期行再次点击拒绝（`permission_missing`）；负对照证明按 `expires_at<=now` 过宽删除会丢受保护回执（事务回滚未改结果）。

### 3. 唤醒/轮询成本结构：空闲与活动任务；待审批 5s 轮询与双端点重复查询

- **空闲（`idle_empty`，5 分钟）**：通知 poll 2.4/min + Flutter inbox poll 2.8/min（合计 5.2 次/分）；通知 handler SQL 读 3.08 次/调用、inbox handler 7.00 次/调用；共 **27 SQL 读/分、0 SQL 写、0 通知写**（12 次通知 poll、14 次 inbox poll、5 分钟 135 次 SQL 读；首轮镜像偏好写 1 次）。inbox 每次 7 读来自 `flushPending` 1 + `listPendingRequests` 2 + `hasActiveTasks` 1 + `stats` 2 + `chiefWake.revision` 1。
- **活动任务（`active_task`，5 分钟）**：通知 12/min + inbox 15.2/min；SQL 读 154.6/min（5 分钟 773 次）；活动计划每 120s 才重排一次 local work/alarm（5 分钟 3 次），没有每 poll 重排；通知写 0。
- **待审批/过期**：`BunnyPollCadence` 在 `pending=true` 时固定 5s 轮询（`deadline_order` 12.3/min、`approval_deadline` 7.5/min），直到最后 pending 过期才回落 30s；`listPendingRequests` 在通知和 inbox 两个 handler 每轮各查一次（空闲合计 5.2 次/分，活动 27.2 次/分）。这是低成本但可合并的重复读。
- **复核“最近截止时间优先”**：`deadline_order` 中请求按 createdAt 返回 `['req-late','req-early']`，但 Kotlin `withExpiry`/审批队列取最小 `expiresAtMs`，计划 `at` 先取 60s 再取 180s（`approval_deadline` 任务 permission 60s 先于主聊天 permission 120s）；非 permission 主聊天 ask 按 `createdAt+ASK_TIMEOUT_MS(60s)`。
- **复核缓存签名**：`bunny_home.dart:1689` 签名 `${total}:${latestAtMs}:${replies}`；9 项探针确认首答建基线、空闲退避 4→8→16→30s、`total/latestAtMs/replies` 任一变化触发一次 `_load`、owner 变更重置基线；`reports.pending` 既不进签名也不进 `bunnyParseTaskInbox`（`bunny_tasks.dart:409-455`），当前渲染投影未发现遗漏；新审批与 active 由 `_taskRequests`/`_workersActive` 每轮独立消费。
- **失败/恢复**：HTTP 失败 60–120s 时 11 次读失败，`plan==null` 使 cadence 固定 5s（`failure-backoff-stays-5s` 全 5000ms），不误退避为 30s；`online=false` 可达本地服务时服务端返回无 wake 字段 → Kotlin 解析失败为 null；恢复 `online=true` 时 `restored=true` 触发 1 次 `wakes.request('clock')` + `chiefWake.schedule` + `notifyIdle`。
- **定时/恢复**：40s 等 1 次 clock tick 触发 reminder 通知；kind=task 到点 dispatch 恰好 1 次并 submitted；进程恢复后 pending 主聊天 ask 重新载入、ready 定时保留、`dispatching` 转 `unknown/disabled` 不重复派发。
- **最小建议（Codex C，可选）**：让 `/bunny/notifications` 与 `/task/inbox` 共享同轮 `listPendingRequests()` 结果（带 account/session 校验），并将 `taskReports.stats()` 的 `pending` 合并进单条 SQL；不要用放宽 5s 待审批轮询换取省电，除非产品重新定义审批注意态。

## Phase 3 墙钟数字摘要

- **短基准**（同一 seed/规模 N=1000 permission create；1 次冷启动单列、预热 1 次、5 次测量）：每千次插入中位数 **6,280.788 ms**（5 次范围 5,633.095–6,585.428 ms），DB 增量 5 次均为 **327,680 B**；插入单条 p50 5.514 ms / p95 7.240 / p99 9.898 ms（sampleN=5000，max 557.79）；通知 handler p50 0.0816 ms（sampleN=1000）、inbox p50 0.0877 ms（sampleN=500）；冷启动每千次 9,633.135 ms、p50 9.351 ms（sampleN=1000）。
- **30 分钟混合**（1800.206 s）：901 次权限创建、901 次通知 poll、450 次 inbox poll、361 次报告投递、100 个一次性调度创建与 100 次 tick、121 次 fixture 临时文件创建/删除、60 次缓存轮换；DB 192,512→974,848 B（最终 2,009 行，其中 permission 901、reports 361、notice_queue 256 封顶、msg 90、schedules/receipts/origins/cron_runs 各 100、runtime 1）；RSS 68.3→56.5 MB（峰值 68.7），heapUsed 14.76→14.40 MB，activeHandles 1 / libuv 10 全程不变；win32 FD N/A；`permissionRowsDeleted=0`，仅产品自身 105 次 notice 上限淘汰与 59 次缓存 unpack 轮换（rootfs 缓存保留 1 文件 4,096 B）；fixture 目录与产品目录分开统计。
- **空对照**：主 soak 内 5 分钟（300.184 s）应用流量 0、行数/文件/句柄不变；独立 `--phase idle` 5 分钟补 6 个逐分钟采样（见 PHASE3.md）。
- **建议清理 SQL**：独立一次性 DB 17/17 检查通过；删 999/1000 过期 pending，保留 claimed/executed/denied/revoked/未过期 pending 与调度表，再填充 1000 条后页复用（DB 520,192 B 不变）。

## 复测命令

```powershell
# Phase 1（虚拟时钟，约 20s）
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase wake --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p1
# Phase 2（Node 状态机）
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase lifecycle --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p2
# Phase 3b 独立 5min 逐分钟空对照（可选；必须经锁包装）
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase idle -Seed 20261107 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
# Phase 3（真实墙钟 30min 混合 + 5min 空对照，必须经锁包装，约 36min）
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase soak -Seed 20261107 -Repeats 5 -Warmup 1 `
  -SoakMs 1800000 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
# 权限清理建议独立 DB 回归
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase cleanup `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p3
```

工具目录 README：`dsh-go/tooling/bunny-reliability/v17-runtime/README.md`。

## 工具链与路径检查（原样 vs Windows 适配）

- `node v24.14.0`（PATH）；`java/javac 17`；`python`、`git/gh` 可用。
- 找到但未在 PATH：`D:\toolchains\flutter\bin\flutter.bat`、`D:\toolchains\kotlinc\bin\kotlinc.bat`、`D:\toolchains\gradle-9.3.1`、测试字体 `D:\toolchains\test-fonts`；Android SDK `D:\android-sdk\platforms\android-35/36`、`build-tools\36.0.0`。
- 入口核对：真实 ARM64 构建入口是 `flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true`（`dsh-go/tooling/bunny-arm64/README.md`）；`V10_WIRING=true` 只用于 `dsh-go/app/test/plugin_compat/v10_plugin_entry_test.dart`，不是正式 ARM64 产品入口；`BUNNY_PREVIEW=true` 亦用于 Flutter main/browser 测试。
- **未执行**：Flutter `pub get`/`flutter test`、Kotlin 编译、Gradle/ARM64 APK 构建、真机安装与设备脚本；未改 `pubspec.lock`/pin/CI/signing。测试字体路径仅在 v10 文档检查，本 worktree 无 `.dart_tool` 未验证 `--no-pub`。
- **Windows/新 worktree 适配（与原样运行分开）**：
  1. 原样导入真实 Node 模块（schedules/task-scheduler/task-events/task-reports/permissions）通过 `--root` 绝对 URL；SQLite 用 `node:sqlite`。
  2. 新 worktree 缺少未跟踪 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js/build/index.js`，`bunny-permissions → bunny-actions → bunny-file-tools` 首次导入失败；仅在该解析失败时用 `registerHooks` 指向 `lib/re2js-shim.mjs` 兜底，不改仓库/不复制依赖；有真实依赖时优先真实模块。
  3. win32 无 `/proc/self/fd`：`fd.count=null` 注明 N/A，记录 `activeHandles`、`activeResources`、`process.report.libuv` handle 数；未在 Node 内 fork 采 HandleCount。
  4. 所有临时文件/DB/样本落在 D 盘 `--tmp` / `--out`，不写 C 盘缓存。

## 未测项与最短真机操作

| 未测项 | 最短真机/设备操作 |
| --- | --- |
| ARM64 APK 构建与安装 | 按 `dsh-go/tooling/bunny-arm64/README.md` 配齐 NDK r27d、SQLite/Node 源、SDK 36/Build Tools 36.0.0、Flutter arm64 引擎；`flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true`；`device.py --install --allow-stop --report first.json`。 |
| 浏览器反例真机复核 | 专用测试机打开 Bunny 浏览器任务 → 手动接管/登录 → 结束或取消任务 → 观察页面/登录是否仍在；当前代码预期被销毁。 |
| Alarm/WorkManager/Doze 与通知 | 真机静置/后台 10min，`adb shell dumpsys alarm`、`dumpsys jobscheduler`、通知渠道计数；本工具虚拟计数不能代替。 |
| 权限表长期增长 | 真机运行 1000 次审批卡（过期/拒绝/放行混合）后拉取 `preview_permission_requests` 行数与 DB 大小；当前预期无自动清理。 |
| Ubuntu 首次/空闲/进程死亡 | 真机（arm64-v8a）打开 Ubuntu 任务，`adb shell` 核对 `ubuntu-v2/{cache,jobs,transfer}`、guest 进程；空闲 45s/30s 内存压力/120s 传输/进程 kill 后重启。 |

只用合成数据和本地服务；未读私密聊天、未调用付费模型或生产账号；未把宿主计数换算真机帧率/省电比例。
