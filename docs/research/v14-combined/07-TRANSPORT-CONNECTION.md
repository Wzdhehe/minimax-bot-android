# 07 · 传输、历史清理与连接恢复

**工具来源**：`qa/v14-transport @ 6370481fa144` 的原版工具在 V14 上以 `node run.mjs --product-root /workspace/v14/combined --runs 5` 运行（Node 24.22.3，`wall=12,423 ms`，9 个 section 全部 ok）；另新增适配探针 `tests/transport-adaptation-probe.mjs`。产品源码未改。

## 1. 原版运行结果（V14 目标）

| Section | 状态 | 关键结果 |
| --- | --- | --- |
| staticAudit | ok | 15 项中 14 通过；唯一失败 `sweep_slot_consumed_before_recheck` 检查 V13 旧字面量 `if(!rule.expiry||busy())return;`，V14 已替换为 retry-safe 顺序（见下），属**过期检查**，不是回归 |
| historySweep | ok | 小时门控、策略重置、batch cap 8 保持；原夹具 `busyRace.defect=true` 为夹具重复置 busy 的假阳性（见 13） |
| taskQuery / notificationCost | ok | 任务查询与通知扫描成本套件在 V14 上通过；旧全扫描复现 `notification-full-scan.mjs` exit 0（V14 已修复，见 06） |
| clientScenarios | ok | 11 个 Dart 源码镜像场景（非 Flutter 运行）；逐 token 场景仍显示 407 请求，见下 |
| isolatedVariants | ok | revision/long-poll 设计试验 15/15（不是产品现状） |
| fdConcurrency | ok | 并发 1..64 全过；65 边界见下 |
| existingNodeTests | ok（exit 0） | 工具内置计数在 Node 24 的 reporter 格式下解析为 0/0，**不计为通过**；既有回归通过数见本报告 02 B2/B3 与 12（86/86、608/608、172/172） |
| reproExpectedCurrentFailures | ok | `sweep-busy-hour.mjs` exit 1（旧夹具假阳性）；`progress-token-amplification.mjs` exit 1（DEF-V14T-01 仍开放）；`notification-full-scan.mjs` exit 0（已修复） |

### 1.1 FD 并发与上限（真实 `bot-fd-transport.mjs` + `bot-fd-ingress.mjs`，5 次）

| 并发 | 成功/请求（5 次） | 墙钟中位 [最小,最大] ms |
| ---: | --- | --- |
| 1 | 1/1 ×5 | 21.31 [20.25, 21.96] |
| 4 | 4/4 ×5 | 23.58 [22.89, 24.48] |
| 8 | 8/8 ×5 | 26.88 [25.85, 31.93] |
| 16 | 16/16 ×5 | 30.01 [29.49, 32.47] |
| 32 | 32/32 ×5 | 33.10 [32.38, 34.64] |
| 64 | 64/64 ×5 | 42.22 [38.26, 56.44] |
| 65 | 64/65 成功，1 失败（`BrokenPipeError`）；子进程统计 `served=64, peak=64, ingressCode=bot_transport_unavailable` | 41.89 ms |

### 1.2 V14 sweep 修复（适配探针）

原版夹具在 `renameTask` 的 setup 阶段以及后续每次 `tasks()` 都把 `busy` 置 true 且不复位，因此在 V13/V14 上都会让 sweep 在入口 busy 处直接返回，测不出修复。适配探针只在 sweep 的 `await tasks()` 期间 arm 一次 busy：

- V13 基线：5 条断言中 **2/5 通过、3 失败**（同槽重试不能清除 job、旧字面量仍在、静态顺序不满足）——预期红。
- V14 目标：**5/5 通过**（同槽重试清除 job；`nextSweep` 不在 `await tasks()` 前消耗；`if(!rule.expiry||busy())return;` 字面量已消失；无 race 的 control 清除正常；batch cap 8 保持）。
- 源码位置：`dsh-go/runtime/minimax-bot-host/bunny-history.mjs:425-439`（`sweeping` 守卫、`await tasks()` 后再次 `if(busy())return;` 成功后才 `nextSweep=now()+3600000`）。

## 2. 仍开放：DEF-V14T-01（P1，逐 token 全量放大）

V14 的 Dart 传输代码未在该区域改动（`bunny_home.dart` 仅新增 activity 相关行；行号较 V13 后移约 5–7 行）：

- `dsh-go/app/lib/bunny/bunny_home.dart:1117` `_load({bool reconnect = true, bool refreshInbox = true})` 默认刷新 inbox；
- `:1311-1312` `if (refreshInbox)` 立即触发 inbox 并清 `_confirmedIdle`；
- `:1387` 进度轮询调用 `progress`；`:1404-1405` 当 `progress > _progressCount` 立即 `await _load(reconnect:false)`（默认带上 inbox）；
- `:1486-1489` inbox 退避基于 `_confirmedIdle`，被逐 token 触发的 inbox 刷新打断，无法退回 8→16→30 秒。

V14 上原版最小复现 `repro/progress-token-amplification.mjs` 仍 **exit 1**，诊断：

`DEFECT: each token causes one full /state reload plus one immediate /task/inbox request and resets inbox idle`

客户端镜像实测（模拟 60 秒、120 个 token）：`state` 121 次 / 1,295,520 B；`inbox` 120 次 / 13,680 B；`progress` 154 次 / 14,476 B；`notifications` 12 次 / 1,020 B；合计 **407 请求 / 1,324,696 B**。该结果与 V13 基线一致，V14 未修复；本轮不将其计入通过，建议在进入长稳/真机前由主控决定是否单独修复。

## 3. 连接断开与恢复、网络相关

- FD 并发 64 正常、65 触发 `bot_transport_unavailable` 的有界拒绝，未崩溃/无泄漏迹象（主机）。
- 通知调度 Node 6/6 通过（含离线/恢复宽限、时钟偏移、重启不重放等 V13 既有用例）；Android 夹具 A17 网络坏→好/好→坏与 resume/pause 通过；host 608 含浏览器/传输重连与 stale approval 拒绝用例。
- `test-bunny-continuity.mjs` 等 3 个既有 Node 文件 exit 0。
- 未测（阻塞）：真实网络切换、Wi‑Fi/蜂窝切换、锁屏/Doze 下的连接断开与恢复、真实 Android 通知投递、真实模型流式。主机 socketpair 与合成网络不能替代。
