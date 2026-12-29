# 13 · 缺陷、观察与最小复现

## 1. 缺陷列表（均未关闭；不在本报告中静默通过）

### DEF-V14C-001 · P2（建议） · memfs 4.51.1 `rm/rmdir` 保留 inode 与 buffer，plugin store 重开持续增长

- **状态**：开放（V14 未改 `bunny-plugins` 源码；是 V12/V13 观察的根因定位，**不是 V14 新回归**）。
- **文件/行号**：
  - 打包 memfs：`dsh-go/tooling/bunny-plugins/mobile.generated.mjs:2220-2225`（`rmdir`）、`:2226-2241`（`rm`）只 `deleteLink`；对比 `unlink` `:2113-2123`（`nlink--` + `deleteNode`）。
  - 产品路径：`dsh-go/tooling/bunny-plugins/mobile.mjs:300` 每次 open 解析 builtin；`mobile.mjs:72` `fs.rm(root)`；`mobile.mjs:336` 重解析持久化插件；`archive.mjs:198` `rm(dir)`；`owner-store.mjs:56-95` binding ticket 变化重开；`bunny-preview.mjs:497` 启动时调用 `mobilePlugins()`。
- **复现**：见 `dsh-go/tooling/bunny-reliability/v14-combined/repro/DEF-V14C-001.md`（或 `tests/memfs-rm-witness.mjs`，`--mode=rm-read --opens=30`）。观察：`deltaExternal=+393,256`、`deltaArrayBuffers=+393,216`、30 个 fileInode、`bufferBytes=122,880`；`unlink-control` 仅 +40 / 0。产品 `probe-store-open.mjs`：empty +393,256、plugin +1,114,152（与主控对照一致）；store-attribution：30→120 近线性、same-instance list +40/0、owner-switch +720,936、`db.close()` 后不降。
- **期望 vs 实测**：期望删除后释放 inode/buffer；实测保留并随 open 次数增长（13,108.5 B/open 空库；37,138 B/open 带 1 个 demo 插件）。
- **影响与严重度建议**：长期运行/频繁切换账号或运行时重启会累积外部内存（V12 66 分钟 +17.45 MiB 与此吻合）；无数据损坏；主机证据确认、真机未测 → 建议 **P2**。
- **边界**：空库路径已由 memfs witness 精确复现；插件模式的额外 ~24 KB 有源码路径支持但未单独做插件 ZIP witness；不是 Android 运行时实测。

### DEF-V14-01 · P2 · 通知落盘前意外终止的重复投递窗口（A15 仍红）

- **状态**：开放（V14 未修复；V13 QA 已登记）。
- **文件/行号**：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyNotifications.kt:44-48`（`persist()` 用 `SharedPreferences.apply()`）、`:125-139`（先 `show` 再 `persist`）；A15 夹具 `dsh-go/tooling/bunny-reliability/v14-notify/android/harness/Harness.kt:702-715`。
- **复现**：`qa/v14-notify` 的 `run-all.sh --android-only --only A15`（本轮在 V14 上跑 Android 夹具：`expected=1 actual=2`）。
- **期望 vs 实测**：落盘前进程被杀，重启后同一事件不再显示（shows=1）；实测 shows=2。
- **影响**：用户可能看到重复通知；真实 Android 同 tag/id 通常原地更新，但“账本落盘前死亡→重启重报”逻辑窗口已由可重复夹具证实；真机强杀窗口未测。不计通过。

### DEF-V14T-01 · P1 · Dart 逐 token 触发全量 /state + inbox 放大（未修复）

- **状态**：开放（V13 QA P1；V14 未改相关 Dart 传输逻辑）。
- **文件/行号**：`dsh-go/app/lib/bunny/bunny_home.dart:1117`（`_load` 默认 refreshInbox）、`:1311-1312`（刷新 inbox 立即执行并重置 idle）、`:1387`、`:1404-1405`（progress 增加即 `_load(reconnect:false)`）、`:1486-1489`（退避被重置）。
- **复现**：原版 `qa/v14-transport` 的 `repro/progress-token-amplification.mjs` 在 V14 仍 exit 1；客户端镜像模拟 60s/120 token：407 请求 / 1,324,696 B（state 121/1,295,520 B、inbox 120/13,680 B、progress 154/14,476 B、notifications 12/1,020 B）。
- **期望 vs 实测**：token 流不应触发全量状态/收件箱重载；实测每 token 一次全量 `/state` 加立即 inbox，退避失效。
- **影响/建议**：流式长回复产生大量流量/解析/渲染压力；V14 的发送端 progress 改为按 `send_to_user` 分段计数（见 06），但 Dart 客户端的逐 token 放大仍在；建议单独立项修复。

### DEF-V14SOAK-001 · P3 · 审批历史保留期/清理 API 缺失（t02 预期红）

- **状态**：开放（V13 QA 登记；V14 未新增 API）。
- **证据**：V14 上 `v14-soak/run-tests.mjs`：`t02-approval-retention.mjs` 0/4 失败，全部为 `retention_api_missing`（测试位置 `tests/t02-approval-retention.mjs:24,170`，V14 临时路径引用见 `evidence/mcode8/t02-approval-retention.tap`）；t01 2/2、t03 4/4 通过。
- **期望 vs 实测**：应有保留期清理/限量清理 API；实测缺失。
- **影响**：审批历史会持续增长（V14 soak 的 bounded 依赖夹具清理，no-cleanup 不清理）；不计为通过。

## 2. 观察项（非缺陷结论，不夸大为回归）

| 编号 | 内容 | 处理建议 |
| --- | --- | --- |
| OBS-V14C-01 | **Ubuntu 默认口径与 V13 预置契约不一致**：`UbuntuHost.java:27-35` 无标记时 `enabled=true`（默认允许/opt-out）；`docs/qa/v14-guest.md:24-25` 同述；V13 QA `V14-DISABLED-SWITCH-CONTRACT.md` D0 预置要求“全新安装默认禁用”。禁用后旧审批/直接调用拦截已在 Node/Gate 通过 | 请主控确认是否接受 opt-out 设计；若契约仍要求默认禁用，应改默认与迁移并重跑 D0–D11 |
| OBS-V14C-02 | **旧 QA 工具/夹具按 V13 源码形态产生假阳性/误报**：① transport 静态审计 `sweep_slot_consumed_before_recheck` 查旧字面量 `if(!rule.expiry||busy())return;`（V14 已改为 retry-safe），且旧 busy 夹具每次 tasks() 都置 busy 导致无法观察重试；② display 原版在 V14 上 repro-03（afterAuto 19000ms）与 repro-05（FLUTTER_TEST 跳过）因旧源码形态失败；③ phone 原版在 V14 上 4 条 guard（NEG-G01/G10/G11/G12）因查旧 `scheduleWithFixedDelay` 字面量误报，must-fix 10/10 实际已绿 | 以本组保留原版+适配副本对照为准；不要把旧工具失败当产品回归；后续 QA 工具跨版本应读取行为而非旧字面量 |
| OBS-V14C-03 | **V12 工具 TAP 计数在 Node 24 为 0**：其正则解析 spec reporter 失败；实际 25/25 通过 | 仅工具兼容问题，不计失败；已按 `✔` 计数复核 |
| OBS-V14C-04 | **旧 V13 报告不可当 V14 结论**：8 个 QA 分支全部只针对 V13 基线；`qa/v14-soak` 的 92 分钟数据仅属于 V13 | 本报告 V14 结果均来自本轮 V14 运行；V13 仅作对照 |

## 3. 未发现的问题类别（本轮验证范围内）

- 未发现 V14 在活动/审批状态上的旧动作残留、失败伪装完成或参数/内部推理泄漏。
- 未发现 V14 高刷模型在触摸/滚动续期、惯性长滚、光标、思考动画、返回前台无帧、max↔auto 上的行为偏差（虚拟时钟范围）。
- 未发现通知批量状态查询在 256 项或状态变化时退化（1 次/轮）；未发现新增常驻轮询。
- 未发现 V14 在 PhoneTicker 需求驱动、Ubuntu 禁用后旧审批拦截、sweep 同槽重试、通知批量扫描上的剩余失败（在各自可测范围）。
