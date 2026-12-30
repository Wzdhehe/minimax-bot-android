<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# HANDOFF · Bunny Android V17 · MCode03 · 唤醒、浏览器与双环境回收

## 交付标识

- 基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`（full SHA）。
- 分支：`qa/v17-runtime`；worktree：`D:\Bunny-V17\MCode03\src`。
- 交付提交：本分支 HEAD 的单个 `[skip ci]` 提交（只含本任务的两个新增目录）；提交后以 `git ls-remote origin refs/heads/qa/v17-runtime` 核对完整 SHA，SHA 见最终汇报；本文件不能内嵌自身所在提交的哈希。
- 变更范围：`docs/research/v17-runtime/` 与 `dsh-go/tooling/bunny-reliability/v17-runtime/`。**未修改产品源码、旧断言、锁文件、pin、CI、签名或联合分支**；未改 main/dev/integration；未发版/PR。

## 交付物

| 路径 | 内容 |
| --- | --- |
| `docs/research/v17-runtime/REPORT.md` | 总报告：状态表、三项最重要发现、复测命令、工具链/适配、未测项与最短真机操作 |
| `docs/research/v17-runtime/PHASE1.md` + `raw/v17-wake.json` | Phase 1：带时间戳调用链、每分钟计数、11 场景 + 9 签名探针 |
| `docs/research/v17-runtime/PHASE2.md` + `raw/v17-lifecycle.json` | Phase 2：浏览器/Ubuntu 状态机 16 场景与首个可复现反例 |
| `docs/research/v17-runtime/PHASE3.md` + `raw/v17-soak.json`、`raw/v17-idle.json`、`raw/v17-cleanup.json`、`raw/soak-*-samples.jsonl` | Phase 3：30min 墙钟混合、5min 空对照（含独立逐分钟）、短基准、权限/缓存与每千次成本 |
| `docs/research/v17-runtime/CHECKPOINT-01-wake.md` … `CHECKPOINT-04-delivery.md` | 各阶段检查点与交付核对 |
| `dsh-go/tooling/bunny-reliability/v17-runtime/` | 离线复测工具 `run.mjs`（强制 `--root`）、锁包装 `run-locked.ps1`、`lib/{stats,db,product-core,runtime-model,re2js-shim,wake-scenarios,lifecycle-scenarios,soak,permission-cleanup}.mjs`、`README.md` |

## 三项最重要发现与最小修复建议（给 Codex C）

1. **浏览器手动接管中任务结束会销毁页面（已证反例，高）**：`BROWSER_MANUAL_TERMINAL_RELEASE`（`raw/v17-lifecycle.json` `browser_end_during_manual`）：`handoff(true)` 后普通 `close` 返回 `user_control`，但任务结束 `releaseBrowser` → Kotlin `release(terminal=true)` 绕过 `manual && !terminal` 守卫 → `close()` 销毁页面。最小修复：`BunnyBrowser.command` 的 `release` 分支或 `BrowserLease.release` 在 `lease.manual` 时只清队列引用、不 `close()`；Node 侧记录手动状态不发送/忽略 terminal 释放。回归：`handoff(true)→release` 页面仍存活、`handoff(false)→close` 仍销毁、自动流程 release 仍关闭。
2. **`preview_permission_requests` 无清理路径，审批卡永久留存**：静态全仓无 DELETE/保留期任务；短基准 1000 条 = 中位数 6,280.788 ms（范围 5,633.095–6,585.428）且 DB +327,680 B；30min 混合创建 901 条、删除 0、最终 901 行。最小修复：初始化/维护 tick 执行 `DELETE FROM preview_permission_requests WHERE status='pending' AND expires_at<=?`（now），**保留** `claimed`（会话恢复）、`completed/executed`（mediaLookup 回执）、`denied`/`revoked`（撤权/审计/迟到点击）、未过期 pending 与调度表；可选更长保留期另清非 executed 的 terminal 行。独立一次性 DB 回归 17/17（`raw/v17-cleanup.json`），含撤权/拒绝后 `permission_closed`、claimed 恢复、清理后 reminder 仍触发 1 次、过宽删除负对照回滚。
3. **唤醒/轮询成本结构**：空闲 2.4 通知 poll + 2.8 inbox poll/min、27 SQL 读/min、0 写；活动任务 12 + 15.2/min、154.6 SQL 读/min；待审批固定 5s 轮询；`/bunny/notifications` 与 `/task/inbox` 每轮各自 `listPendingRequests()`（可合并同轮快照并合并 `taskReports.stats()` 的 pending 计数）。缓存与三阶段限制详见 `PHASE1.md` / `PHASE3.md`。

补充 Phase 3 观察：通知队列 256 上限在 30min 触发 105 次淘汰，且每次 `/bunny/notifications` 回带全部保留 notices（累计 148,838 条 events / 901 polls，均值约 165 条/响应），属于产品响应形状的负载成本（未做字节级/真机测量）。

## 复测命令（显式 `--root`；重测经锁；输出/临时均在 D 盘）

```powershell
# 1) Phase 1（虚拟时钟，约 20s）
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase wake --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p1
# 2) Phase 2（Node 状态机）
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase lifecycle --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p2
# 3) Phase 3 主 soak（真实墙钟 30min 混合 + 5min 空对照；约 36min；持本地锁）
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase soak -Seed 20261107 -Repeats 5 -Warmup 1 `
  -SoakMs 1800000 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
# 4) 独立 5min 逐分钟空对照（持本地锁）
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase idle -Seed 20261107 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
# 5) 建议清理 SQL 独立一次性 DB 回归（快速；持本地锁更稳妥）
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase cleanup `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
# 6) 全阶段（重跑耗时最长；可选）
node D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase all --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/all
```

锁约定：本机重基准/压测/soak/大编译统一使用 PowerShell 命名互斥锁 `Local\BunnyV17Bench`（`run-locked.ps1` 已封装 wait/AbandonedMutex/release）；一批一次获取/释放，不在锁内等其他组。

## 已验证 / 未验证边界

- 已验证（证据见 raw/ 与各阶段文档）：
  - 真实加载 `--root` 下 Node 模块（`bunny-schedules.mjs`、`bunny-task-scheduler.mjs`、`bunny-task-events.mjs`、`bunny-task-reports.mjs`、`bunny-permissions.mjs`、`bunny-actions.mjs`）+ 计数 SQLite；Phase 1 11 场景×5 次重复确定性一致、9 项签名探针通过。
  - Phase 2 16 个 Node 状态机场景×（预热+5 重复）通过；首个反例 `BROWSER_MANUAL_TERMINAL_RELEASE` 可复现。
  - Phase 3 真实墙钟 30min mixed（1800.206s）+ 5min idle（300.184s）+ 独立逐分钟 idle（300.190s，6 样本）+ 短基准 1 预热/5 次 + 冷启动单列；独立清理回归 17/17。
  - 全程合成数据、本地无网络服务；所有临时/输出在 D 盘（`D:\Bunny-V17\MCode03\tmp` 与仓库 `raw/`）；不读私密聊天、不调用付费模型/生产账号。
- Windows / 新 worktree 适配（与原样运行分开报告）：
  1. 所有产品模块用 `--root` 绝对 URL 动态导入（避免默认 cwd 读错基线）；SQLite 用 Node `node:sqlite`。
  2. 新 worktree 缺少未跟踪的 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js/build/index.js`；`lib/product-core.mjs` 仅在该解析失败时用 `registerHooks` 指向最小 `re2js-shim.mjs`，存在真实依赖时不启用，不改仓库依赖。
  3. win32 无 `/proc/self/fd`：`fd.count=null` 标注 N/A；记录 activeHandles/libuv/activeResources，未 fork 采系统句柄数。
- **未验证**（不得声称已测）：Android 真机/模拟器、ARM64 APK 构建与安装、Flutter `pub get`/`flutter test`、Kotlin/Java 编译、AlarmManager/WorkManager/Doze/通知渠道、WebView 生命周期、Ubuntu QEMU/JVM/Guest 进程、真实 rootfs 解包/网络/付费模型；宿主指标不能换算真机帧率或省电比例。最短真机操作见 `REPORT.md` 未测项表与 `dsh-go/tooling/bunny-arm64/README.md`。

## 交接建议（Codex C）

1. 先修浏览器 terminal release 对 `manual` 页面销毁（高优先级，已带回归反例）。
2. 再落 `preview_permission_requests` 最小清理 SQL（保留 claimed/executed/denied/revoked/未过期与调度表），并补产品单测覆盖调度触发、撤权后迟到点击、崩溃恢复。
3. 可选降低轮询成本：合并 `/bunny/notifications` 与 `/task/inbox` 的 `listPendingRequests()` 同轮结果、合并 `taskReports.stats()` 的 pending 计数；不要放宽 5s 待审批轮询，除非产品重新定义注意态。
4. 真机复核项按 `REPORT.md` 未测项表执行；改动产品后可用本工具 `--phase wake|lifecycle|cleanup` 离线回归。
