# 00 · 执行摘要（V14 联合候选独立复验）

## 1. 基本事实

| 项 | 值 |
| --- | --- |
| 仓库 | `Wzdhehe/minimax-bot-android` |
| 固定基线（仅对照） | `origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 唯一被测版本 | `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（tree `c85bf86b…`，parent `7be66b41…`） |
| 验收分支 / 工作树 | `qa/v14-combined` / `/workspace/v14/combined` |
| 祖先核对 | A `3db01251…`、B `0d04e47d…`、C `71522cf5…`、主聊活动 `4c57d653…` 均为目标祖先（`git merge-base --is-ancestor` exit 0） |
| 改动规模（相对 V13） | 58 files changed, 2269 insertions(+), 269 deletions(-)；未改依赖锁/pin/签名/.github/build.gradle/pubspec/bunny-plugins/mobile-runtime-bundle |
| 主运行器 | Node `v24.22.3`（`node:sqlite`）；JDK `17.0.21.1` + Kotlin `2.4.0` + JUnit 4.13.2 仅 JVM 夹具；Python 3.11.2、git 2.39.5 |
| 交付边界 | 只新增 `docs/research/v14-combined/` 与 `dsh-go/tooling/bunny-reliability/v14-combined/`；产品源码/老测试/断言零改动；无 PR、未合并联合分支 |
| 验收日期（UTC） | 2026-12-29 |

## 2. 结论

**可以有条件进入受控 ARM64 Bunny Preview 真机验收；不建议宣布生产就绪或发布。**

- 支持进入真机验收：V14 目标项在主机/夹具/虚拟时钟的可执行范围内全部通过——活动 26/26（真实 `coordinate()`）、高刷模型 11/11 + 适配 display QA 12/12 与 repro 5/5、通知唤醒 23/23（256 项状态查询降至 **1 次/轮**）、transport 适配 busy 探针 5/5、Phone 适配 `ALL_GREEN` 10/10+13/13、Guest Node 27/27 + Gate、既有专项 86/86、宿主 608/608、MCode8 t01 2/2 + t03 4/4、V12 25/25 + 172/172、V14 92.00 分钟三臂真实墙钟长稳 0 错误。
- 不支持直接发布或宣称完成：**DEF-V14T-01（P1，Dart 逐 token 触发全量 `/state`+inbox 放大）仍未修复**；DEF-V14-01（P2，A15 通知落盘前强杀重复投递）仍红；DEF-V14C-001（P2 建议，memfs 4.51.1 `rm/rmdir` 保留 inode/buffer 导致 store 重开 external 持续增长）根因已定位但未修；DEF-V14SOAK-001（P3，审批保留期清理 API 缺失）仍开放；Ubuntu 默认开关口径（opt-out）与 V13 QA 预置契约 D0“默认禁用”不一致（OBS-V14C-01）待主控确认。
- **若发布门禁要求 P1=0：当前候选不应发布**，应先修复 DEF-V14T-01 或由主控书面豁免；真机验收可并行准备。真机验收必须带上的专项见 15 节。
- 所有“通过”均在各自可测范围成立；Flutter/Dart、Android 构建/APK、真机/模拟器、Guest 完整 D0–D11/QEMU 因缺工具链/设备**阻塞或未测**，未计为通过（见 14）。

## 3. 最重要结果

| 领域 | V14 结果 | 对照/说明 | 文档 |
| --- | --- | --- | --- |
| 活动/审批当前动作 | 探针 26/26；`test-bunny-activity.mjs` 4/4 | V13 基线 26/26 但无 `activity` 字段；覆盖普通工具延迟、审批前/后、拒绝、执行失败、并行乱序、停止、任务时间线；不泄露参数/推理，失败不写 done | 04 |
| 进度发布 | `send_to_user` 两段 progress 0→2、publish 1 次（2 段）、2 次 patch；重复不重发；SSE 3 token progress=0 | 基于真实 `coordinate()` + 等价 publish 回调；未起完整 Preview HTTP 服务 | 04 |
| 高刷/显示 | 模型 11/11（惯性长滚窗口 [1000,5700]ms；思考/返回前台无帧 0ms；max→auto 立即释放）；适配 display 12/12 + repro 5/5 | V13 对照复现旧缺陷（6/6）；原版 display 在 V14 为 12/12+3/5（旧形态误报）。`bunny_v14_refresh_test.dart` 未运行（无 Flutter/Dart），虚拟结果不是真机 FPS | 05 |
| 通知唤醒 | 探针 23/23；0/1/64/256 项 SQL：0/0、2/1、2/1、2/**1**（状态查询 V13 为 0、1、65、257）；过期→expired/failed/wake=false；隐藏账号隔离；缺行初始化 1 次 | 通知 QA：Node 6/6、Kotlin 24/24、Android 18 pass + **A15 红**（DEF-V14-01）；JVM/主机非设备 | 06 |
| Transport 重试/连接 | transport 原版 9 节 ok；FD 1–64 全过、65 边界 64/65 且 ingress `bot_transport_unavailable`；适配 busy 探针 V13 2/5 → V14 5/5（同槽重试） | **DEF-V14T-01 仍开放**（旧复现 exit 1：60s/120 token → 407 请求/1,324,696 B）；旧静态审计 14/15 为过期字面量；真实网络断连/锁屏未测 | 07 |
| Ubuntu Guest | Node 27/27（500.87 ms）；Gate exit 0（禁用后旧审批不执行、不启 run/release、重启仍禁用）；probes 输出 | 默认允许（opt-out）与预置 D0 默认禁用不一致（OBS-V14C-01）；完整 D0–D11、Java Grants/Deadlines/CacheTest、QEMU `live.mjs` 未测 | 08 |
| Phone | 适配 QA V14 `ALL_GREEN` 10/10 + 13/13；自测 12/12；`PhoneTickerTest` OK (4 tests) | 原版 V14 must-fix 10/10、guards 9/13（旧 `scheduleWithFixedDelay` 字面量误报，exit 2），非产品回归；Android 真机未测 | 09 |
| MCode 8 / store | t01 2/2、t02 0/4（`retention_api_missing`，不计通过）、t03 4/4；插件独立构建 6 生成物 SHA 记录 | `probe-store-open`：空库 30 次 external +393,256 B、带插件 +1,114,152 B（与主控对照一致）；根因 memfs 4.51.1 `rm/rmdir`（见 DEF-V14C-001）；memfs witness rm-read +393,256/+393,216，unlink 对照 +40/0 | 10 |
| V12 复跑 | `run-all` 9 文件 25/25；`run-regression` 13 套件 172/172 | 逐项语义变化（解析兼容、t06 不覆盖 V14 新开关、V12 不覆盖 V14 新行为、owner-switch 归因更新）见 12 | 12 |
| 既有/宿主 | `run-existing` 10 套件 86/86；V13 宿主 51 文件 608/608 | 原有测试未改写 | 02 |
| 90+ 分钟长稳 | V14 三臂（bounded/no-cleanup/empty）各 **92.00 min** 真实墙钟，7 段/独立进程；合计 88,502 次迭代、**0 错误、0 密钥泄漏**；GC 后 heap 9.4–9.9 MiB、external 3.948 MiB 与 arrayBuffers 0.206 MiB 恒定、fd 24、activeResources 0 | bounded 950 行/0.43 MiB（产品清理 API 缺失→夹具侧清理）；no-cleanup 88,450 行/33.04 MiB SQLite（非内存泄漏）；empty 空载基线；约 181 s QA 清理误删临时链接导致的分段中断已恢复并披露；V13 92 分钟数据未使用 | 11 |

## 4. 缺陷与观察（全部开放，未静默关闭）

| 编号 | 级别 | 摘要 | 最小复现 |
| --- | --- | --- | --- |
| DEF-V14T-01 | **P1** | Dart 逐 token 触发全量 `/state`+inbox 放大（`bunny_home.dart:1117,1311-1312,1387,1404-1405,1486-1489`），V14 未修 | `qa/v14-transport` 的 `repro/progress-token-amplification.mjs`（V14 exit 1） |
| DEF-V14C-001 | P2（建议） | memfs 4.51.1 `rm/rmdir` 仅 `deleteLink` 保留 inode/buffer（`mobile.generated.mjs:2220-2241` 对比 `unlink` `:2113-2123`），plugin store 重开 external/arrayBuffers 线性增长；非 V14 回归，V14 未改 bunny-plugins | `dsh-go/tooling/bunny-reliability/v14-combined/repro/DEF-V14C-001.md`（或 `tests/memfs-rm-witness.mjs --mode=rm-read --opens=30`） |
| DEF-V14-01 | P2 | 通知落盘前强杀重复投递（`BunnyNotifications.kt:44-48,125-139`：`apply()` 且先 show 后 persist）；A15 `expected=1 actual=2` | `qa/v14-notify` `run-all.sh --android-only --only A15` |
| DEF-V14SOAK-001 | P3 | 审批历史保留期清理 API 缺失；t02 四项全部 `retention_api_missing` | `qa/v14-soak` `tests/t02-approval-retention.mjs` |
| OBS-V14C-01 | 观察 | Ubuntu 默认允许（opt-out）与 V13 预置契约 D0 默认禁用不一致 | 请主控确认或改实现后重跑 D0–D11 |
| OBS-V14C-02/03/04 | 观察 | 旧 QA 工具按 V13 字面量/夹具的假阳性（transport 静态、display repro-03/05、Phone 4 guard）；V12 TAP 计数兼容；V13 报告与 92 分钟数据不可当 V14 结论 | 以原版+适配副本对照为准 |

详见 13（文件/行号/期望/实测）与 16（命令/证据）。

## 5. 未测与阻塞（不计为通过）

- **Flutter/Dart 阻塞**：`bunny_activity_test.dart`、`bunny_v14_refresh_test.dart`、`bunny_v14_settings/navigation/ubuntu_test.dart`、render 10 场景与既有 Flutter 回归未执行；宿主/虚拟时钟结果已标注非 Dart 运行/非真机。
- **Android 构建与真机阻塞**：无 Android SDK/Gradle/adb/模拟器/设备，未构建 V14 ARM64 Preview APK；Kotlin 全量编译、WebView/设置覆盖交还、通知渠道/锁屏/Doze/真实刷新率/FPS/耗电/系统唤醒、无障碍/Binder、真实网络断连恢复、强杀重启未测。
- **Guest 完整链路未测**：D0–D11 全项、Java Grants/Deadlines/CacheTest、真实 QEMU `live.mjs`、`catalog.mjs` 未执行；仅 Node 27/27、Gate 与 probes。
- **MCode8 插件路径额外 ~24 KB/次**：有源码路径与 attribution 支持，但未单独做插件 ZIP memfs witness；真机 APK 内未测。
- 8 个 V13 QA 分支均无 V14 集成复验结论，本报告为首份；缺失清单见 03。已知预期红（t02、A15）与旧工具假阳性均未计通过（14）。

## 6. 主控接线要求（摘要，完整见 15）

保持：activity 仅公开工具码/过滤标题、成功才写 done；progress 按 `send_to_user` 发布段数推进（SSE token 不 publish/不改进度）；Bunny 自动高刷仅触摸/滚动续期（`idleAfter=700`、无 persistent callback、后台/切档释放、默认关闭）；通知每轮最多 1 次批量状态读取并保留过期/缺行/账号隔离；sweep 同槽 retry-safe 仅在成功后消耗小时槽；`PhoneTicker` 需求驱动 2s 常数不延长；Ubuntu 禁用后旧审批不执行且**默认口径待确认**；插件 store 修复方向为释放 inode 的清理（逐文件 unlink + rmdir 或修补 memfs）并复验 30 次回落；不改上游 pin/签名/CI/依赖锁/发布 APK，不新增电量档位，不限制正常滚动帧率，不用自然语言关键词路由。

## 7. 交付与文档

- 文档：`00`–`16` + `README.md` + `CHECKPOINT.json`（本目录）；工具与脱敏证据：`dsh-go/tooling/bunny-reliability/v14-combined/`（`run-all.mjs`、`tests/`、`tools/soak-analyze.mjs`、`repro/DEF-V14C-001.md`、`evidence/INDEX.md`、`evidence/SHA256SUMS`）。
- 最短复现：见 16 第 4 节与 `repro/DEF-V14C-001.md`；一键探针见 16 第 2 节。
- 提交/推送/还原核验：见 `CHECKPOINT.json` 的 `delivery` 字段与最终回复（仅非强推 `qa/v14-combined`，不建 PR；若无推送权限则交付经还原验证的增量 ZIP）。
