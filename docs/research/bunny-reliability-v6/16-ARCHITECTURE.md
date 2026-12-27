# 16 · 架构审查与建议

基于基线 `3eb06818a` 的静态结构与本轮动态证据（Stage 1–5），评估资源所有权、进程边界、持久化与可观测性；不改动产品源码。

## 1. 分层与进程边界

```text
Flutter UI (dsh-go/app/lib/bunny/*.dart)
   │  MethodChannel / 插件（Kotlin：runtime/*, notify/*, phone/*, web/*, ubuntu/…）
   ▼
Android 主进程
   ├─ BotRuntimeService（FGS，持有 UI 通知；进程内 Node 运行时）
   ├─ DshService（FGS + PARTIAL_WAKE_LOCK）
   ├─ IsolatedBotService（独立 UID 进程，单线程 executor；仅主 UID 才服务）
   ├─ AgentIsolationService（隔离服务）
   └─ Ubuntu：TaskBroker（主进程租约/watchdog）+ WorkerService（隔离进程）+ IsolatedEngine/Guest
   ▼
Node 运行时（dsh-go/runtime/minimax-bot-host + tooling/android-node-probe/bunny-preview.mjs）
   ├─ 预览运行时 HTTP server（本地）
   ├─ 模型：model-broker / model-fd-client / native-probe-client / provider-broker（FD/本地回环）
   ├─ 持久化：SQLite（state.db / bunny.db，WAL）
   └─ 业务 store：task-events、permissions、notes、briefs、schedules、reports、context、subagents、background-turns、child-sessions、workbench…
```

- **边界清晰**：模型密钥、网络、资料空间、权限与 Phone Use 只在主应用；隔离进程只做受限执行（`IsolatedBotService` 非主 UID 才运行，`IsolatedBotService.kt:44,65,140`）。Ubuntu 通过一次性 Binder 所有者 + 任务租约隔离（`TaskBroker.java`、`bunny-ubuntu/README.md:61`）。
- **FD 传递而非复制大对象**：模型流通过 FD/Unix socket 传输（`bot-fd-transport`/`model-fd-client`/`native-probe-client`），有字节计数队列（`QUEUE_BYTES`）避免 Web Stream 按 Buffer 计数导致的高水位膨胀。
- **错误码封闭词表**：Node/Dart 各自维护 `codes`/`_codes` 白名单（诊断导出只保留白名单码）；好处是隐私与稳定性，代价见 `12-DIAGNOSTICS-GAP.md`（新错误码未同步时落入 `unknown`）。

## 2. 持久化与一致性设计

- **单一 SQLite 家族**：任务事件、权限、笔记、简报、定时任务、上下文摘要/笔记、报告回执、子会话上下文、Chief 队列等都在 WAL 数据库；读多写少；显式事务聚批。
- **先闸门后副作用**：权限 `claim`、报告 `INSERT OR IGNORE` 占位、定时任务 `dispatching`、压缩事务、插件发布候选、交付物 `publishNew` 原子批次。崩溃恢复只标记不重放（Stage 4 全过）。
- **CAS/版本号**：briefs、notes、tasks、插件、子 Agent 预算全部用 revision/version 乐观并发；冲突显式返回 `version_conflict` 等封闭码。
- **已发现的耦合缺陷**：`bunny-briefs.mjs` 把“分栏追踪状态”与“内容 revision”耦合，导致普通 `read` 也推进 revision（DEF-V6-001，P3）。

## 3. 资源生命周期评价

| 维度 | 结论 | 证据 |
|---|---|---|
| 定时器 | 生产点全部可枚举（host 14 + probe 6 + bridge 3），长期 timer 全部 `unref()`，close/discard 可清零 | S1 10/10；`resource-inventory.json` |
| 取消/超时 | AbortController 贯穿流/工具/调度/压缩/浏览器/Ubuntu；finally 清理监听与 timer | S1-05/06/07、S4 |
| 内存有界 | 诊断环 96/24/32、notes 12/scope、briefs 7 段/15000、staging 32 槽/64 MiB、回执窗口 | S1-10、S5、Soak |
| FD | 基准 100→100000 恒 23；Soak 每 30 s 稳定 | `03-DATABASE-SCALE.md`、`06-SOAK.md` |
| 持久化规模 | 1.27 KB/消息线性；读最近 50 条与规模无关；全量分页线性；删除不随 N 退化 | `03-DATABASE-SCALE.md` |
| 崩溃恢复 | 30 个场景 5752 次试验全过；真实 SIGKILL 20 次（18/20） | `07-FAULT-INJECTION.md` |
| Flutter | 全部页面 timer/controller/observer 成对 dispose（静态）；无 `AutomaticKeepAliveClientMixin` 常驻 | `02-RESOURCE-LIFECYCLE.md` §3（动态 BLOCKED） |
| Android | Service onDestroy 释放 WakeLock/executor/observer；WorkManager 唯一任务 | 静态；真机 UNKNOWN |
| Ubuntu | 租约/watchdog/暂存池/临时文件白名单删除；失败路径 release | S1-09、S4-13/14/15；Java 侧静态 |

## 4. 官方对照的架构启示（详见 `11-OFFICIAL-GAP.md`）

1. **可直接复用/适配**：官方 `tool-result-compaction-config.ts`（工具结果 64 KiB/32 KiB 阈值）与 `shared/src/memory-limits.ts`/`memory-context-budget.ts` 的预算思路；`agent-modules/cron/src/busy-queue.ts`、`active-hours.ts` 的调度约束；`browser-core/src/operation-timeout.ts` 的超时分类；`shared/src/local-runtime-diagnostics/redaction.ts` 的字段脱敏白名单。
2. **不适合 Android**：官方服务端 `plugin-system` 模型（移动端已经以插件发布/禁用闸门实现）。
3. **移动端已有更好实现**：Memory、Skydive、Worker、Recovery 的移动端版本已具备更严格的本地闸门与资源约束，不建议替换为官方服务端实现。
4. **官方 runtime pin**：项目固定的 fork 上游 `97818b2` 没有 `service/bunny`，对照以官方 main `83d6ef82` 为准；Preview pin `787f87af` 未拉取，差异 `UNKNOWN`。

## 5. 改进建议（按影响/成本排序）

1. **诊断白名单单源化**（P1）：把 Node/Dart/Kotlin 三处错误码、动作码、字段名改为单一声明生成，避免新模块（Ubuntu/插件/wake）落入 `unknown`；同时补 `display`、`frames`、`approvalTrace`/`opSeq` 等低成本字段（`12-DIAGNOSTICS-GAP.md`）。
2. **修订号与追踪状态解耦**（P3）：修复 DEF-V6-001 并补跨重启回归。
3. **把 Soak/故障注入纳入 CI 夜间**（P2）：现有工具（`run.mjs --resume`）已可无凭证运行，建议在自托管 runner 固定 30–60 min 轨道 + 12×5 min 分段，并对 RSS 四分位、heapUsed、FD、event-loop delay 设阈值。
4. **设备层验证补齐**（P1/P2）：Flutter/Kotlin CI 与 ARM64 真机验收（`15-DEVICE-ACCEPTANCE.md`），重点验证 WorkManager/FGS、Ubuntu Guest 资源、滚动/内存平台期。
5. **可观测性边界**：保持“默认不采集聊天正文、完整路径、密钥、完整 URL、Cookie、Token、思维链、截图、用户文件”的红线；新增字段一律封闭枚举/数值（`12-DIAGNOSTICS-GAP.md` §隐私红线）。
6. **测试夹具的资源语义**：Soak 夹具的 `askStrings` Map 每轮新增一条（见 `04-MEMORY-LEAK.md`）；产品侧无此问题，但后续长跑夹具应改为固定池或显式 trim，避免把夹具内存误判为产品泄漏。

## 6. 总体判断

- 移动端运行时在资源所有权、取消/超时、一次性闸门、崩溃恢复、有界内存与数据库线性扩展方面达到可交付的可靠性水平；30 个故障场景与 5,752 次试验、三轨 Soak（120 min 连续 / 24×5 min 新进程 / ≥10000 轮完整生命周期）与 10 万条 DB 规模基准均未发现 P0–P2 问题。
- 唯一确认缺陷是 P3 的简报幻影修订（DEF-V6-001）；其余为可观测性/工具链缺口与仅静态可证的平台层。
