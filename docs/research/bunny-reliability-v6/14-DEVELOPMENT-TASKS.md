# 14 · 开发任务清单（P1–P3）

来源：本轮缺陷（`13-DEFECTS.md`）、诊断缺口（`12-DIAGNOSTICS-GAP.md`）、官方对照（`11-OFFICIAL-GAP.md`）、资源审计风险（`02-RESOURCE-LIFECYCLE.md`）与未验证层（`15-DEVICE-ACCEPTANCE.md`）。每条给出优先级、验收标准与证据来源；不包含对产品源码的实际改动（本轮只读）。

## P1（下一迭代优先）

| ID | 任务 | 来源 | 验收标准 | 备注/依赖 |
|---|---|---|---|---|
| DEV-V6-01 | **诊断错误码/动作白名单收口**：Ubuntu 运行时错误码（`workspace_lost`/`guest_exit`/`transfer_timeout`/`read_interrupted`/`denied`/`cancelled`）、插件错误码（`PLUGIN_BUSY` 等）、`wake` 动作加入 JS `codes` 与 Dart `_codes`/`_actions` 白名单；`device` 导出补上 Kotlin 已有的 `display` 字段；把白名单抽为单一来源生成/校验 | `12-DIAGNOSTICS-GAP.md` §白名单缺口 | 三类错误码在 JS 与 Dart 分类均不再落入 `unknown`；`device` 导出含 `display`；为 12 类故障各写一条断言测试；无敏感字段新增 | 不改产品也能过的现有测试需保持 255 项通过 |
| DEV-V6-02 | **诊断增量字段（低采集成本）**：`frames` 掉帧增量计数、`display` 刷新率/尺寸（已有 Kotlin 来源）、导出时间戳与分辨率；只存封闭数值 | `12-DIAGNOSTICS-GAP.md` P1 | 导出 JSON 增字段、类型有界（整型/枚举），单次导出体积增量 < 2 KB；无正文/路径/URL/Token | 与 DEV-V6-01 同批发布 |
| DEV-V6-03 | **Flutter 测试在 CI 可执行**：`flutter test`（bunny 目录 widget/单元）+ 至少一条 integration_test 冒烟，覆盖长列表滚动与页面 dispose 后无遗留 timer | `09-V5-REGRESSION.md` 阻塞项；`10-V6-SCROLLING.md` | CI 产出 Flutter 测试日志；`bunny_home`/`bunny_task_detail`/`bunny_schedules`/`bunny_ask_card` 的 timer/controller dispose 有测试锁定 | 需要 Flutter SDK 的 CI runner |
| DEV-V6-04 | **Kotlin/Java 构建与单测恢复到 CI**：`gradle test`、`assembleDebug`；Kotlin 侧至少覆盖 `BunnyStorage` 分类统计、`DiagnosticsPlugin` 导出、`TaskBroker` 租约 | `09-V5-REGRESSION.md`、`17-ENVIRONMENT.md` | CI 有 APK 构建与单测通过记录；`15-DEVICE-ACCEPTANCE.md` 可在真机跑 | 需要 JDK/Android SDK |

## P2

| ID | 任务 | 来源 | 验收标准 | 备注 |
|---|---|---|---|---|
| DEV-V6-05 | **恢复原因码**：`recoverInterrupted` 写入封闭原因（`restart`），统一 `markUncertain` 的 `turn_interrupted`/`submit_failed`，诊断/回执可区分 | OBS-V6-01、`08-RECOVERY.md` | S4-07 断言 `result` 为封闭枚举；审批回执与诊断分类一致；无自由文本 | 只新增枚举值，不改审批状态机 |
| DEV-V6-06 | **定时任务 unknown 通知去重**：通知层按 `scheduleUnknown`+`jobId` 去重，重启多次不重复提醒 | OBS-V6-02 | S1-03 扩展断言：多实例重建通知后去重为 1 条 | 需要通知层改动 |
| DEV-V6-07 | **诊断增量字段（结构类）**：`approvalTrace`（决策/认领/完成的状态迁移序号与时间戳）、`opSeq`（操作序号以关联跨日志事件）、`model` 枚举字段（provider 类型/是否切换/上下文窗口档位） | `12-DIAGNOSTICS-GAP.md` P2 | 能回答“审批提交后卡住”的 4 个问题（何时提交、何时认领、卡在何状态、是否重启恢复过）；字段严格枚举/数值 | 与 DEV-V6-01 共用序列化器 |
| DEV-V6-08 | **官方可复用项评估与移植**：① `tool-result-compaction-config.ts` 的 64KiB/32KiB 阈值与 `memory-context-budget.ts` 引用；② `cron` 的 busy-queue/active-hours、`browser-core/operation-timeout.ts` 时机约束（见 `11-OFFICIAL-GAP.md` P1/P2 清单） | Stage 6 | 每项给出“适配/不采用”的决策记录与新测试；移动端行为不回归 | 官方 TS 不可运行，以静态+移动端动态测试为准 |
| DEV-V6-09 | **Soak/性能基线纳入夜间任务**：按 `dsh-go/tooling/bunny-reliability/v6/run.mjs` 在自托管 runner 跑 30–60 min 连续 + 12×5 min 分段，输出趋势阈值（RSS 四分位、heapUsed、FD、event-loop delay） | Stage 3 | 夜间报告生成；阈值越界自动告警；基线数据归档 | 沙箱不可做，需 CI runner |
| DEV-V6-10 | **Ubuntu Guest 真机指标采集**：启动耗时、退出/取消后僵尸进程与内存回收、Guest 磁盘增长、overlay 与临时盘上限 | `02-RESOURCE-LIFECYCLE.md` §4–5、`15-DEVICE-ACCEPTANCE.md` | 真机报告：启动/释放/磁盘 3 组数据，无资源累积 | BLOCKED 直到有 ARM64 设备 |

## P3

| ID | 任务 | 来源 | 验收标准 | 备注 |
|---|---|---|---|---|
| DEV-V6-11 | **修复 DEF-V6-001**（`bunny-briefs.mjs`）：`read()` 不因补齐追踪状态推进内容修订；失败 `write` 不修改存储；一次写全 6 分栏状态；收紧 S5-14 | `13-DEFECTS.md` | S5-14 改为断言“读不变、冲突写不落地、跨重启稳定”；既有 brief 测试 4 项仍通过 | 预计改动小、需回归 rankBriefs/维护 |
| DEV-V6-12 | **诊断 P3 字段**：storage 内部计数（只数值）、功耗增量（`dumpsys` 摘要的数值）、浏览器租约持有状态、插件执行槽位占用 | `12-DIAGNOSTICS-GAP.md` P3 | 默认关闭/低频率；字段有界；脱敏检查通过 | 采集成本需评估 |
| DEV-V6-13 | **真机验收脚本化**：把 `15-DEVICE-ACCEPTANCE.md` 清单转为可执行 checklist（gradle/instrumentation/adb 采集），并归档到 `docs/qa/` | Stage 5/7 阻塞项 | 每次发布前可复跑并产出证据 | 依赖 DEV-V6-04 |

## 官方对照可复用清单（摘自 `11-OFFICIAL-GAP.md`，供排期）

- **可直接复用**（1 个主题：11-10 Cache）：结果压缩配置（`config/src/tool-result-compaction-config.ts`，64 KiB/32 KiB 阈值）与记忆预算（`shared/src/memory-limits.ts`、`memory-context-budget.ts`）；落地时按移动端场景做适配（DEV-V6-08）。
- **需移动端适配**（7）：工具结果压缩配置、记忆上限/上下文预算、cron busy-queue 与 active-hours、浏览器操作超时、上下文管理器、诊断脱敏（redaction 字段白名单）、插件 hook 生命周期约束。
- **不适合 Android**（1）：plugin-system 的服务端模型。
- **移动端已有更好实现**（4）：Memory、Skydive、Worker、Recovery（保持现状，不引入官方实现）。

## 排期建议

1. 先做 DEV-V6-01/02（小改动、直接提升 12 类故障的可诊断性）与 DEV-V6-11（消除 P3 幻影修订）。
2. 与 CI 能力建设并行推进 DEV-V6-03/04/09/13，补齐本轮 `BLOCKED` 的 Flutter/Kotlin/真机/长跑证据。
3. DEV-V6-05/06/07/08/10/12 按迭代节奏排入。
