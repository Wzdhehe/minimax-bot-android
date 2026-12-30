<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android V17 · 离线复测工具

基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`。本目录只包含复测工具与文档，不修改产品源码、旧断言、锁文件、pin、CI、签名或联合分支。

## 环境

- Windows x64 + Node `v24.14.0`（实测；需要 `node:sqlite`）
- PowerShell 7（`pwsh`）；锁包装脚本 `run-locked.ps1` 使用命名互斥锁 `Local\BunnyV17Bench`
- 不需要 Android 设备、Flutter SDK、JDK 或付费模型；不会联网
- 所有输出/临时目录显式放在 D 盘（`--out`、`--tmp`），不写 C 盘缓存

## 用法

所有导入均从显式 `--root` 解析（拒绝相对 cwd）。`--root` 必须指向基线 worktree。

```powershell
# Phase 1 唤醒/轮询/通知（虚拟时钟 + 真实 Node 模块 + 计数 SQLite）
node dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase wake --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p1

# Phase 2 浏览器 / Ubuntu Node 状态机
node dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase lifecycle --seed 20261107 --repeats 5 --warmup 1 `
  --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p2

# Phase 3 短基准 + 30 分钟混合负载 + 5 分钟空对照（真实墙钟，耗时约 36 分钟）
# 必须经 run-locked.ps1 持有 Local\BunnyV17Bench 同步执行
& dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase soak -Seed 20261107 -Repeats 5 -Warmup 1 `
  -SoakMs 1800000 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3

# 最小权限表清理建议的独立 DB 回归（快速）
node dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs `
  --root D:/Bunny-V17/MCode03/src --phase cleanup --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p3

# 可选：单独跑 5 分钟空对照（逐分钟采样；主 soak 已含一段空对照时不必重复）
& dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase idle -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
```

常用参数：`--phase wake|lifecycle|soak|idle|cleanup|all`、`--seed N`（默认 1，报告用 20261107）、`--repeats N`（默认 5）、`--warmup N`（默认 1）、`--soak-ms N`（默认 1800000）、`--idle-ms N`（默认 300000）、`--out`、`--tmp`、`--root`。

每个阶段在 `--out` 写出：

- `v17-wake.json`：11 个虚拟场景 ×（预热冷跑 + 5 次重复）、9 项签名探针、冷启动字段、每次 poll 的 SQL 读写/通知写计数。
- `v17-lifecycle.json`：7 个浏览器 + 9 个 Ubuntu 场景 ×（预热 + 5 次重复）、反例 `BROWSER_MANUAL_TERMINAL_RELEASE`。
- `v17-idle.json` 与 `soak-idle-minute-samples.jsonl`（`--phase idle` 单独运行时的逐分钟空对照）：真实 `setTimeout` 墙钟、无应用流量的基线采样。
- `v17-soak.json` 与 `soak-mixed-samples.jsonl` / `soak-idle-samples.jsonl`：每分钟 `memory{rss,heapUsed,heapTotal,external,arrayBuffers}`、`handles{activeHandles,activeResources,libuvHandles}`、`fd`（win32 为 N/A）、临时文件（fixture/product/cache 分开）、SQLite 表行数/文件字节/page、清理计数；短基准 5 次重复中位数/范围与各操作延迟分位数（标注 sampleN）；冷启动单列；权限表清理实验。
- `v17-cleanup.json`：拟议清理 SQL 的独立 DB 回归检查。

## 时间与证据口径

- **虚拟时间**：Phase 1/2 场景使用 `VirtualClock`（epoch `1_800_000_000_000` ms），5 次重复完全确定；每分计数由虚拟时长换算。
- **真实时间**：Phase 3 真实 `setTimeout`/`Date.now` 墙钟；`hostElapsedMs`/各操作延迟为宿主机结果，**不能换算真机帧率或省电比例**。
- **静态路径**：Phase 2 的 Kotlin/Java 状态机来自逐行源码核对；Android 原生未执行。
- **推断**：Kotlin/Java 行为镜像（`lib/runtime-model.mjs`、`lib/lifecycle-scenarios.mjs`）及 Ubuntu cache 目录模型，已明确标注。

## Windows / 新 worktree 适配（与原样运行分别报告）

- **原样导入**：`bunny-schedules.mjs`、`bunny-task-scheduler.mjs`、`bunny-task-events.mjs`、`bunny-task-reports.mjs`、`bunny-permissions.mjs` 通过 `--root` 绝对路径动态导入；SQLite 为 Node 内置 `node:sqlite`。
- **适配 1（re2js 兜底）**：全新 worktree 缺少未跟踪的 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js/build/index.js`，导入 `bunny-permissions.mjs → bunny-actions.mjs → bunny-file-tools.mjs` 会 `ERR_MODULE_NOT_FOUND`。`lib/product-core.mjs` 用 `node:module.registerHooks` 仅在解析失败时把该路径指到最小 `lib/re2js-shim.mjs`；基线没有 `node_modules` 时不改仓库、不复制依赖。若真实依赖存在则优先使用真实模块。
- **适配 2（Windows FD）**：win32 无 `/proc/self/fd`，`fd.count=null` 并注明；同时记录 `activeHandles`、`activeResources` 直方图、`process.report` 的 libuv handle 数。采样不在 Node 内 fork 进程，避免扰动 handles。
- **适配 3（锁）**：重测/基准/soak 统一经 `run-locked.ps1` 获取 `Local\BunnyV17Bench`，一次获取一次释放；锁内只跑当前批次，不在锁内等待他人。
- **适配 4（路径）**：临时目录默认 D 盘 `../tmp/v17-run-<seed>`；主权表 DB、合成 fixture/缓存文件都落在 `--tmp`，不写 C 盘。

## 覆盖边界与未测

- `bunny-preview.mjs` 顶层依赖重，未整文件导入；`/notifications`、`/task/inbox` 与 main ask meta 过期是带源码行号的镜像（`lib/product-core.mjs`），其 SQL 走真实 SQLite 表/真实调度/任务/报告/权限模块。inbox 的 `recall.sweep()` 为空操作计数，故 SQL 读数是下界。
- 无 Android 真机/模拟器：未验证 AlarmManager、WorkManager、Doze、通知权限、WebView/Activity 生命周期、Ubuntu QEMU/Guest 进程；未编译 Kotlin/Java。
- 未执行 Flutter 构建/测试；未运行 ARM64 Gradle 构建（`BUNNY_PREVIEW=true` 仅用于 Flutter main/browser 与 arm64 build；`V10_WIRING=true` 仅用于 `app/test/plugin_compat/v10_plugin_entry_test.dart`，不属于正式 ARM64 入口）。
- 未测项与最短真机操作见 `docs/research/v17-runtime/REPORT.md` 与 `HANDOFF.md`。

## 基线不动

- 本工具不写 `dsh-go/app/`、产品断言、锁文件、CI 或签名；基线 worktree 只新增 `docs/research/v17-runtime/` 与 `dsh-go/tooling/bunny-reliability/v17-runtime/`。
- 如需复测：显式传 `--root <绝对路径>`；不要用相对导入在别的 cwd 运行（会读错基线）。
