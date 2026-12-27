# 00 · 执行摘要（T-MCode-Bunny-Reliability-V6）

> 集成说明：本报告记录 3eb06818a 的历史结果。DEF-V6-001 已在后续集成中修复，S5-14 已改为验证普通读取和过期写入不改变修订号。原长时间测试未覆盖后续性能采样改动。
- 任务：对 `Wzdhehe/minimax-bot-android` 分支 `feat/t-plugins` 的冻结基线 `3eb06818ad3389ccb59612d82917d8f9d478d97d`（2026-12-27T02:45:00Z）做**独立深度可靠性 / 资源泄漏 / 长时间运行 / 官方实现对照**审查。
- 边界：只新增 `docs/research/bunny-reliability-v6/` 与 `dsh-go/tooling/bunny-reliability/v6/`；**未改动任何产品源码、既有测试、CI、权限策略、上游 pin、既有报告、HANDOFF、Roadmap**（交付前 `git status --short` 仅两个未跟踪目录）。
- 证据等级：Node 侧真实执行 = `EXECUTED_MOBILE`；官方侧（TS 不可运行）= `STATIC_CONFIRMED`；Flutter/Dart/Kotlin/Java/APK/真机 = `BLOCKED` / `UNKNOWN`（沙箱无工具链、禁止连手机）。
- 审查日期：2026-12-27 UTC。证据根：`/workspace/review/v6-runs/`；交付目录：`/workspace/output/bunny-reliability-v6/`。

## 1. 结论

1. **未发现 P0–P2 缺陷**；唯一确认缺陷为 **DEF-V6-001（P3）**：`bunny-briefs.mjs` 带 scope 的简报在普通 `read()` 时仍推进内容修订号（残余幻影修订），S5-14 100% 复现，无数据丢失/安全影响（详见 `13-DEFECTS.md`）。
2. **内存泄漏未找到产品侧证据**：轨道 A 的 GC 堆增长约 94%（RSS 增长约 96%）可由合成夹具 `askStrings` Map（实测 1,271.4 B/条）解释；轨道 B（24 个新进程）终态稳定（RSS 均值 124.17 MiB，分段斜率 +0.022 MiB/段）；轨道 C（10,000 轮、64 槽位复用、19 次重启）在预热后进入平台（GC 堆 12.21–12.47 MiB、RSS 117.7–120.6 MiB、FD 23、activeResources 0、无 FD/句柄累积）（详见 `04-MEMORY-LEAK.md`）。
3. **三轨真实墙钟 Soak 全部 0 错误**：轨道 A 120 min 连续进程；轨道 B 24 × 5 min 独立新进程；轨道 C 10,000 轮完整生命周期 + 19 次关闭重开 DB/全部 store（详见 `06-SOAK.md`）。
4. **持久化线性扩展**：100 → 100,000 条消息 0 错误，121.29 MiB（≈1.27 KB/消息），最近 50 条分页 P50 恒 17–18.5 ms，删除不随规模退化，`integrity_check` 全 ok，FD 恒 23（详见 `03-DATABASE-SCALE.md`）。
5. **故障注入 30/30 场景、5,752/5,752 次试验通过**（含 20 次真实子进程 SIGKILL）；无重复派工、审批绕过、永久卡死或资源累积（详见 `07-FAULT-INJECTION.md`、`08-RECOVERY.md`）。
6. **V5/V6 回归通过**：新增 14/14；既有 host 155 + Ubuntu tools 6 + probe 94 = 255 项复跑通过；Flutter 滚动/V6-A 只能静态 + 引用既有 QA（`BLOCKED`）（详见 `09-V5-REGRESSION.md`、`10-V6-SCROLLING.md`）。
7. **官方对照 13 主题**（官方 main `83d6ef82`；fork pin `97818b2` 无 bunny 目录）：可直接复用 1、需移动端适配 7、不适合 Android 1、移动端已有更好实现 4（详见 `11-OFFICIAL-GAP.md`）。
8. **诊断日志**：对 12 类故障均只有部分字段可见；关键缺口是错误码/动作白名单未覆盖 Ubuntu/插件/wake（落入 `unknown`/`other`），已列为 P1 开发任务 DEV-V6-01/02（详见 `12-DIAGNOSTICS-GAP.md`、`14-DEVELOPMENT-TASKS.md`）。

## 2. 关键数字

| 项 | 结果 |
|---|---|
| Stage 1 资源生命周期测试 | 10/10（`tests/s1-resource-lifecycle.test.mjs`） |
| Stage 2 DB 规模 | 6 规模（100→100,000）0 错误；100k：121.29 MiB、1,270.4 B/消息、构建 7.0 s、最近 50 P50 18.5 ms、RSS 118.3 MiB、FD 23 |
| Stage 3 轨道 A | 120.0 min / 139,192 轮 / 0 错误；RSS 80.86 → 313.04 MiB；GC 堆 10.15 → 190.30 MiB（夹具 Map 占增长 93.7%）；FD 23；DB 120.72 MiB（主库 116.74 MiB） |
| Stage 3 轨道 B | 24 × 5 min = 120.0 min / 139,597 轮 / 0 错误；终态 RSS 均值 124.17 MiB（分段斜率 +22,731 B/段）；GC 堆 19.50 MiB；FD 23 |
| Stage 3 轨道 C | 10,000 轮 / 8.1 min / 0 错误 / 19 次重启；GC 堆平台 12.21–12.47 MiB；RSS 119.7 MiB；FD 23；DB 12.41 MiB（8.51 MiB 主库） |
| Stage 4 故障注入 | 30 场景 / 5,752 试验 / 5,752 通过 / 0 失败（≈26 s） |
| Stage 5 回归 | 新增 14/14；既有 155 + 6 + 94 = 255 通过 |
| Stage 6 官方对照 | 13 主题：1 / 7 / 1 / 4（直接复用 / 适配 / 不适合 / 移动端更好） |
| Stage 7 诊断 | 静态覆盖矩阵（12 类）+ S7 白名单特征化 4/4（`EXECUTED_MOBILE`） |
| 已确认缺陷 | 1（P0=0，P1=0，P2=0，P3=1） |
| 观察项 / 已排除项 | 3 / 3 |
| 新增文件 | 51 个（`docs/research/bunny-reliability-v6/` 25 个 + `dsh-go/tooling/bunny-reliability/v6/` 26 个） |

## 3. 缺陷与观察项

- **DEF-V6-001（P3，CONFIRMED）**：`dsh-go/runtime/minimax-bot-host/bunny-briefs.mjs:103-111,129-134,149-151,163-175` — `read()` 补齐 6 分栏追踪键触发 `store()` 使 `revision+1`；`write()` 先 `read(id)` 再比较 `patch.revision`，过期写抛 `version_conflict` 前已推进存储修订号。复现：S5-14（100%）。修复建议与回归测试见 `13-DEFECTS.md` / `14-DEVELOPMENT-TASKS.md` DEV-V6-11。
- **OBS-V6-01**：`recoverInterrupted()` 仅置 `needs_review`、`result_json=null`，中断原因不可区分。
- **OBS-V6-02**：定时任务重启对 `unknown` 重建同 id 通知，通知层需按 job 去重。
- **OBS-V6-03**：Android 恢复路径（Alarm/WorkManager/服务拉起）仅静态，真机 `UNKNOWN`。
- 已排除误报：RSS 首末差（夹具/页缓存/GC）、NAS 50 ms autocommit、诊断白名单缺口（列为质量任务而非功能缺陷）。

## 4. 未执行 / 阻塞（不声称已通过）

| 项 | 状态 | 说明 |
|---|---|---|
| Flutter / Dart 测试与滚动基准 | `BLOCKED` | 沙箱无 Flutter/Dart SDK；`10-V6-SCROLLING.md` 只做静态核对并引用既有 QA 报告（标注非本轮执行） |
| Kotlin / Java / Gradle / APK | `BLOCKED` | 无 JDK/Kotlin/Gradle/Android SDK；仅静态锚点 |
| 真机 / 模拟器验收 | `UNKNOWN` | 禁止连手机；给出手动+脚本化清单 `15-DEVICE-ACCEPTANCE.md`（A1–I3） |
| 官方实现动态对照 | `EXECUTED_OFFICIAL` 未达成 | 官方 TS 缺 `node_modules`/构建不可运行；官方侧全部 `STATIC_CONFIRMED` |
| Preview runtime pin `787f87af` | `UNKNOWN` | `bunny-preview.mjs:80` 记录；本轮未拉取，与 `83d6ef82` 的差异未核验 |
| 设备端 2 h 长跑/功耗/温升 | `UNKNOWN` | 仅 Node 侧 Soak + 手动清单 |

## 5. 交付物与校验（`/workspace/output/bunny-reliability-v6/`）

- 报告：`00–17` 共 18 份 Markdown + `defects.json`、`benchmarks.json`、`resource-inventory.json`、`official-gap.json`、`CHECKPOINT.json`（连同 `README.md`、`PLAN.md`）。
- 工具：`dsh-go/tooling/bunny-reliability/v6/`（`run.mjs --resume`、`tests/`、`bench/`、`soak/`、`fixtures/`、`faults/`、`helpers/`、`tools/`）。
- 包：`stage1.zip` … `stage7.zip`、`bunny-reliability-v6-final.zip`、`full.patch`（仅新增两目录，可在干净基线 `git apply --check`）、`SHA256SUMS`、`VERIFY.txt`、独立副本（00/13/14/15 与 defects/benchmarks）。
- 自检：`tools/check-refs.mjs`（文档中全部 `file:line` 引用可解析）、`tools/sanitize-check.mjs`（0 敏感命中）、新增测试复跑（s1/s4/s5/s7）、`run.mjs --resume` / `--verify`。

## 6. 建议的下一步（详见 `14-DEVELOPMENT-TASKS.md`）

1. **P1** DEV-V6-01/02：诊断错误码/动作白名单收口 + 低成本增量字段（`display`、`frames`、`approvalTrace`、`opSeq`）。
2. **P3** DEV-V6-11：修复 DEF-V6-001 并收紧 S5-14（读不变、冲突写不落地、跨重启稳定）。
3. **P1/P2** DEV-V6-03/04/09/13：把 Flutter/Kotlin CI、真机验收与夜间 Soak 纳入流水线，补齐本轮 `BLOCKED`/`UNKNOWN` 证据。
4. **P2** DEV-V6-05/06/07/08/10/12：恢复原因码、unknown 通知去重、官方可复用项评估与 Ubuntu Guest 指标采集。
