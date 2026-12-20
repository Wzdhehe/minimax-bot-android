<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 可靠性测试报告（基线 68898b0）

- 基线提交：`68898b0bb605b4b540c357ca3786381be99f0ddd`（`Wzdhehe/minimax-bot-android`，分支 `feat/t-plugins`）
- 本次测试工作树：`review-68898b0`；工作树相对基线仅新增 `dsh-go/tooling/bunny-reliability/`
- 执行环境：Linux 宿主，Node.js v22.19.0（`linux x64`，内核 `5.10.134-18.0.13.lifsea8.x86_64`，Intel Xeon Platinum 2 vCPU，5 GiB 内存）
- 实际运行时间（UTC，宿主时钟）：2026-12-20T09:17–09:23
- 主要命令：`node dsh-go/tooling/bunny-reliability/run-tests.mjs --all --json-out=...`
- 汇总结果：`RESULT: PASS`（6 个场景文件，42 个测试项：36 pass / 0 fail / 4 skip(BLOCKED) / 2 todo(已确认缺陷)，stress 与 benchmark 均 ok）

> **范围声明（必读）**：本报告全部结果来自 **Linux 宿主 Node.js 模拟测试**。测试调用真实产品模块与真实 SQLite 状态机，但模型 Provider 由本地回环脚本化假 broker 替代，官方 Assignment/ingress 边界由测试世界替代；未进行任何 **Android 真机、Flutter、Kotlin/JNI、Gradle、APK 或真实收费模型**验收。第七节的性能数字是 Linux 宿主进程指标，**不能代表也不能替代 Android 真机性能**。未验证项见第八节。

## 一、结论摘要

1. R1–R5 共 34 个测试项通过，另有 R1、R4 各 1 个已确认缺陷以 `todo` 执行并稳定复现失败，R6 的 2 个清单/防臆造校验通过，12 步联合验收因三大 V2 模块尚未合入而标记 `BLOCKED`（4 个 `skip` 占位）。
2. 发现真实缺陷 2 个：**P1 缺陷 DEF-R1-01**（重复完整 SSE function_call 事件使同一工具启动两次）与 **P2 缺陷 DEF-R4-01**（主聊 >10,000 条消息时历史状态全部降级 unknown，近期原始消息无法选择性删除）；无 P0、无 P3。详见 [DEFECTS.md](DEFECTS.md)。
3. 压力 soak 120 个任务全部完成、0 失败，活跃文件描述符基线/结束均为 22（delta 0），RSS 增长 +2.10%，无资源泄漏迹象（仅 Linux 宿主）。
4. 当前环境能完成的测试、基线、缺陷复现与交付打包均已完成；Android 真机与 R6 联合验收仍为未验证/阻塞项。

## 二、审查基线与参考

| 仓库 | 审查版本 SHA | 说明 |
| --- | --- | --- |
| `Wzdhehe/minimax-bot-android` | `68898b0bb605b4b540c357ca3786381be99f0ddd`（分支 `feat/t-plugins`） | 测试目标基线；本次仅在 `dsh-go/tooling/bunny-reliability/` 新增文件，未改动产品源码/现有测试/构建配置；未推送共享分支 |
| `MiniMax-AI/minimax-code` | `787f87af8420e55fb7f3c51e254db696e6eb3ab2`（v0.8.5，`docs/HANDOFF.md` 与 `UPSTREAM-RUNTIME.md` 钉住的官方参考；审查时默认分支 HEAD 为 `83d6ef829e74471eef2ab0adfac9fad361c71967`） | 仅通过 GitHub 只读 API 查看 `787f87af` 的源码树（5,738 个 blob，630 个测试相关路径）；参考其测试与恢复设计，不复制代码、不改上游 pin |

已阅读的项目文档与目录：`AGENTS.md`、`docs/HANDOFF.md`、`docs/BUNNY-ROADMAP.md`、`docs/ARM64-PLAN.md`、`dsh-go/tooling/android-node-probe/`、`dsh-go/runtime/minimax-bot-host/`。

官方 `minimax-code@787f87af` 审查到的相关模式（作为设计参考而非搬运）：

- 模型调用故障/超时回归测试：`packages/agent-core/test/unit/pi-turn-runner/llm-retry.test.ts`、`llm-stream-timeout.test.ts`（假 Provider/本地 HTTP、首包与流空闲超时、显式取消）。
- 上下文压缩检查点计划：`packages/harness/src/agent-host/compaction/segment-checkpoint-plan.ts`，以及 `packages/agent-modules/context-manager/test/` 下的压缩预算/输出上限测试。
- 恢复路径：`packages/local-runtime-v2/src/infra/db/legacy-session-recovery.ts`、`turn-ingress-allocator-recovery.ts`、`migrations/session/migration-0064-create-session-auto-resume.ts`、`packages/local-runtime-v2/src/infra/db/bunny-store-restore.ts`；`packages/local-runtime-v2/src/application/session/bunny-composition-lifecycle.ts`。
- 本目录采用相同的原则：用可控本地 Provider 注入故障、以持久化状态/检查点验证恢复、测试崩溃窗口不产生重复副作用、为未合入契约保留显式阻塞记录。

## 三、测试体系与边界

- **框架**：Node 原生测试框架 `node:test` + `node:assert/strict`；零第三方依赖。一键入口 `run-tests.mjs` 顺序运行场景、soak 与基准，并输出 TAP 摘要/可选 JSON 汇总。
- **真实产品模块**：`bunny-actions.mjs`（动作循环与工具协调）、`bunny-context-store.mjs`、`bunny-context-compaction.mjs`、`bunny-notes.mjs`、`bunny-maintenance.mjs`、`bunny-history.mjs`、`bunny-schedules.mjs`、`bunny-task-scheduler.mjs`、`bunny-task-events.mjs`、`bunny-task-reports.mjs`、`bunny-permissions.mjs`、`bunny-files.mjs`、`bunny-file-tools.mjs`、`model-broker.mjs` 等，均从基线源码直接导入；测试用 SQLite（`node:sqlite`）建立真实表结构和事务语义。`helpers/common.mjs` 的 `attachTransactions` 仅补足测试数据库的事务接口并透传返回值。
- **替换边界**：仅替换模型 Provider（`fixtures/fake-broker.mjs`，监听 127.0.0.1 随机端口，校验 Bearer 与 `x-mbot-broker-protocol`，可脚本化 429/500/502/503、SSE 中断、畸形帧、空回复、超时、重复帧等）、测试时钟/ID、官方 Assignment/ingress 状态（`helpers/task-world.mjs` 的 `assignmentState` / 调度边界）、以及历史/空间/文件元数据回调。
- **不复制产品算法**：合成历史（`helpers/synthetic-history.mjs`）仅构造消息/附件/压缩输入与调用产品接口；压缩、检索、删除、调度、权限、交付物写入全部由真实产品代码执行。
- **真实子进程**：R2 通过 `fixtures/crash-child.mjs` 在指定崩溃点用 `SIGKILL` 杀死子进程并重启新进程恢复；R1 原生 FD 场景通过 `fixtures/native-fd-child.mjs` 使用真实 TCP socket 验证超时/取消关闭连接（Linux 宿主 Node 进程，不等同 Android Kotlin/JNI 真机验证）。
- **约束遵守**：未修改产品源码、现有测试、Flutter、Kotlin、JNI、Gradle、CI、上游 pin 或权限策略；未调用真实收费模型、未使用真实用户数据或密钥；未安装大型环境；未构建 APK；未推送共享分支。

## 四、实际执行结果

运行命令：

```bash
node dsh-go/tooling/bunny-reliability/run-tests.mjs --all --json-out=reliability-result.json
```

实际输出摘要（2026-12-20T09:22:15Z 采集，退出码 0）：

```text
Bunny reliability suite - baseline 68898b0bb605b4b540c357ca3786381be99f0ddd
Scope: Host-only Linux execution. Not Android device, Flutter, Kotlin/JNI, Gradle, APK or real-provider acceptance.
Scenarios (6 files)
[PASS] r1-model-faults - tests 8, pass 7, fail 0, todo(defect) 1 (958ms)
[PASS] r2-lifecycle-recovery - tests 9, pass 9, fail 0 (16336ms)
[PASS] r3-permission-consistency - tests 8, pass 8, fail 0 (574ms)
[PASS] r4-long-session-memory - tests 6, pass 5, fail 0, todo(defect) 1 (11141ms)
[PASS] r5-concurrency-stress - tests 5, pass 5, fail 0 (2618ms)
[PASS] r6-v2-joint-acceptance - tests 6, pass 2, fail 0, skip(BLOCKED) 4 (148ms)
Stress soak
[PASS] stress/soak.mjs (844ms)
Linux host benchmark
[PASS] benchmarks/host-baseline.mjs (4645ms)
Summary: files 6, pass 6, fail 0, tests 42, pass 36, fail 0, skip(BLOCKED) 4, todo(defect) 2
RESULT: PASS
```

| 场景 | 测试文件 | tests | pass | fail | skip(BLOCKED) | todo(缺陷) | 本次耗时 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| R1 模型故障注入 | `scenarios/r1-model-faults.test.mjs` | 8 | 7 | 0 | 0 | 1 | 958ms |
| R2 任务生命周期与崩溃恢复 | `scenarios/r2-lifecycle-recovery.test.mjs` | 9 | 9 | 0 | 0 | 0 | 16336ms |
| R3 权限与工具一致性 | `scenarios/r3-permission-consistency.test.mjs` | 8 | 8 | 0 | 0 | 0 | 574ms |
| R4 长会话与记忆压力 | `scenarios/r4-long-session-memory.test.mjs` | 6 | 5 | 0 | 0 | 1 | 11141ms |
| R5 多任务并发压力 | `scenarios/r5-concurrency-stress.test.mjs` | 5 | 5 | 0 | 0 | 0 | 2618ms |
| R6 V2 联合验收预留 | `scenarios/r6-v2-joint-acceptance.test.mjs` | 6 | 2 | 0 | 4 | 0 | 148ms |
| **合计** | 6 个文件 | **42** | **36** | **0** | **4** | **2** | 约 37 秒（含脚本） |

说明：

- 两个 `todo` 测试实际执行了测试函数并稳定失败，分别复现 **DEF-R1-01**（`2 !== 1`）与 **DEF-R4-01**（`version_conflict`）；Node 以 `todo` 归类表示已登记的预期失败，不是未运行或通过。
- 4 个 `skip(BLOCKED)` 是 R6 的三大 V2 模块及联合场景占位；原因与解锁条件见 `fixtures/r6-v2-acceptance.json`。
- 单独运行任一文件（`node --test dsh-go/tooling/bunny-reliability/scenarios/rX-*.test.mjs`）结果相同；R2/R4 耗时随宿主调度波动。

## 五、需求覆盖对照

### R1 模型故障注入

- HTTP 429/500/502/503：`R1 HTTP 429/500/502/503 never retries automatically or leaks provider bodies` —— 每种状态各触发一次显式用户回合仅产生 1 次上游请求，不自动重试、不向用户/事件泄露供应商正文，错误码稳定传播，连接释放。
- SSE 中断、畸形响应与空回复：`R1 SSE disconnect, malformed framing and empty replies fail without side effects` —— 断流、非 JSON/畸形事件、空回复（`bunny_empty_reply`）均失败且无工具执行/文件副作用。
- 工具参数 JSON 不完整：`R1 incomplete tool arguments JSON is rejected before any tool executes` —— 在解析阶段拒绝（`invalid_action`），不执行任何工具。
- 用户取消与迟到响应：`R1 cancel wins over late provider response and releases the connection` —— 取消在 750ms 内返回 `broker_cancelled`，迟到帧被跳过（`lateSkipped`）；原生 FD 场景验证取消时真实 socket 先于迟到帧关闭。
- 首包超时：`R1 native FD deadline and cancel close the real socket before a late frame` 的 `timeout` 模式 —— 子进程 120ms 首包 deadline 触发 `broker_stream_failed`，认证已发生、服务端观察 socket 关闭、耗时满足 deadline。
- 连续失败后的恢复：`R1 consecutive failures recover on a later explicit turn, never inside the failed turn` —— 两次不同失败（500/503）后只有新的显式回合才恢复，请求数 1→2→3，不在失败回合内隐蔽重试。
- 工具执行后断线：`R1 disconnect after tool execution does not execute the completed tool twice` —— 第一轮工具执行后断线，仅一个交付物与一次 `completed` 工具事件，不重复执行。
- 重复事件：`R1 duplicate complete SSE tool event is de-duplicated before tool execution` —— **DEF-R1-01**，当前启动两次而失败，以 `todo` 跟踪。
- 资源释放：`assertNoResidualSockets` 检查；原生 FD 场景检查 `serverClosed` 与 `wroteLate`；R5 结束后 `fdCount` 稳定 23。

### R2 任务生命周期与崩溃恢复

- 派发前后进程退出：`SIGKILL before dispatch keeps the task queued and it starts exactly once after restart`；`SIGKILL while dispatch acceptance is pending never replays the interrupted turn`；`SIGKILL after dispatch acceptance leaves a running turn; restart marks it interrupted without replay`。
- 工具执行前后进程退出：`SIGKILL during a real model call before tool execution writes nothing and never replays`；`SIGKILL before/after tool execution` 窗口通过真实子进程强杀覆盖；结果未知的外部写不被当作成功安全重试。
- 写入成功但回执尚未保存：`tool result survives SIGKILL before the report receipt; restart flushes exactly one report` —— 重启后唯一一次报告回执，不重复写入。
- 等待审批时进程重启：`SIGKILL while waiting approval preserves one pending permission and resumes only after restart approval`。
- 等待 Ask 时进程重启：`SIGKILL while waiting for Ask preserves the request and accepts one answer after restart`。
- 取消后迟到结果与重复恢复：`late result after cancellation and double recovery never rewrite the single terminal state`。
- 完成报告重复回传与 SQLite/内存不一致：`SQLite running rows reconcile with official turn status and dedupe completion reports across restarts` —— 真实 SQLite 行与官方 turn 状态对账，重启后重复完成报告去重。
- 崩溃子进程通过真实 `SIGKILL` 终止并启动新进程恢复；非同一进程内存模拟。

### R3 权限与工具一致性

- 同一审批重复提交：`duplicate approval submission consumes a permission exactly once across scheduler races`。
- 主聊与任务详情同时审批：`main-chat and task-detail cannot cross-claim the same decision; source isolation is enforced`。
- 审批过期：`expired approval fails closed, records expiry and never starts a follow-up round`。
- 任务停止后旧审批：`stale approval after task stop cannot resume or execute`。
- 批准后目标文件/参数变化：`changed target file and changed parameters are rejected; unchanged approval executes once`。
- 不同任务授权隔离：`two tasks keep their approvals isolated and resume independently`。
- 子 Agent 权限继承边界：`subagents never inherit parent permissions, file grants or tools and mark interrupted children on restart`。
- 工具被撤销后的旧调用：`revoked tools and stale note approvals reject old calls without writing`。

### R4 长会话与记忆压力

- 1,000 / 10,000 / 50,000 条消息：`1k, 10k and 50k message histories page, search and stay free of tool bytes` —— 分页首屏 30 条、按游标翻页、最早标记定位页数 1/7/33，禁止工具参数/结果/思考文本进入搜索与模型工具结果，附件与媒体描述可检索，任务历史可检索/读取。
- 多次上下文压缩：`multiple context compactions preserve pending ledger items, fail safely and survive restart` —— 500 turn 触发 2 次提交、范围内 no-op 不重复注入；坏摘要失败保留旧摘要/账本；恢复推进到 version 3；已关闭条目不再注入；待办全程保留；重启后从 SQLite 读回。
- 选择性删除与长期记忆：`selective deletion resets only derived context memory while curated memory stays intact` —— 删除摘要覆盖消息会重置摘要与派生 notes、递增 generation、保留 curated notes；过期 preview token 报冲突；清空主聊历史不影响 curated 记忆。
- >10,000 条降级与缺陷：`>10,000 message main history loses summary state and selective deletion fails closed` 固化当前 fail-closed 行为；`DEF-R4-01` 以 `todo` 复现近期原始消息无法选择性删除。
- 长期记忆维护与工作账本：`maintenance never resurrects a deleted memory and the work ledger survives restart`。

### R5 多任务并发压力

- 并发 1 / 2 / 4：`concurrency 1, 2 and 4 overlaps real model streams without exceeding capacity` —— 真实 `model-broker` 客户端访问本地假 broker，`maxActive` 精确等于 1/2/4，无超限、无失败。
- 同时等待用户审批与单任务失败：`simultaneous approvals and one failure never block other tasks` —— 批准/拒绝均正确落权限存储，失败任务不阻塞其余任务。
- 同交付物并发写与主聊并行：`concurrent same-deliverable writes conflict safely and main chat overlaps background tasks` —— 仅一方提交成功，另一方 `version_conflict`；主聊与两个后台任务模型流并行。
- 定时任务与普通任务同时派发：`scheduled task and normal task dispatch together without duplicate runs` —— 重复 tick 不重复派发。
- 长循环资源回收与指标：`long concurrency loop recycles resources and records Linux host metrics` —— 40 个任务，RSS、Heap、CPU、活跃 FD、事件循环延迟、P50/P95、吞吐量、失败率与增长趋势见第七节。

### R6 为三大 V2 模块预留联合验收场景

- 清单文件：`fixtures/r6-v2-acceptance.json`（`schemaVersion: 1`，`status: "BLOCKED"`）。
- 模块缺口与证据：`harness_v2`、`tool_runtime`、`chief_v2` 均列出基线证据文件（均已存在）、缺口、所需能力、接线要求与验收条件；测试验证证据文件存在。
- 12 步场景 `R6-E2E-CSV-01`：S1 用户提交 CSV → S2 Chief 自动派发 → S3 工作模型分析 CSV → S4 请求工具权限 → S5 用户批准 → S6 工具第一次执行失败 → S7 工作模型修复并重跑 → S8 中途模拟进程退出 → S9 重启并恢复 → S10 最终生成交付物 → S11 Chief 复核 → S12 主聊收到一次完整总结。每步均带 `blockedBy`、`wiringRequirements`、`acceptanceCriteria`。
- 防臆造验证：`R6 manifest freezes the 12-step joint scenario...` 校验清单结构与覆盖主题；`R6 V2 interfaces remain absent from the baseline and no API was invented` 校验产品目录中不存在 V2 命名模块、清单未伪造 `exports` 列表或 `import` 路径；4 个 `skip(BLOCKED)` 占位分别覆盖 3 个模块与端到端场景。
- 当前状态：**BLOCKED**，未执行任何 V2 端到端步骤，未臆造接口。

## 六、缺陷清单摘要

完整源码位置、复现步骤、实际/预期行为与修复建议见 [DEFECTS.md](DEFECTS.md)。

| 级别 | 编号 | 摘要 | 跟踪方式 |
| --- | --- | --- | --- |
| P0 | — | 未发现 | — |
| P1 | DEF-R1-01 | 重复完整 SSE `function_call` 事件使同一工具启动两次（`2 !== 1`）；同一路径适用于写操作工具，存在重复副作用风险 | `r1-model-faults.test.mjs` 的 `todo` 用例 |
| P2 | DEF-R4-01 | 主聊 >10,000 条消息或 >8 MiB 时 `bunny-history.mjs` 的 `sources()` 返回空 Map，全部条目 `unknown`，近期原始消息 `preview` 抛 `version_conflict` 无法选择性删除；当前为 fail-closed，无数据丢失 | `r4-long-session-memory.test.mjs` 的 `todo` 用例 |
| P3 | — | 未发现 | — |

## 七、Linux 宿主性能基线

> **再次强调**：以下全部是 Linux 宿主 Node.js 进程的数字，测试对象为合成历史/任务与本地回环假 broker；**不是 Android 真机性能**，也不代表真实网络/真实供应商延迟、Android 内存管理、主线程阻塞或电池表现。运行间存在宿主调度噪声，请以同一环境重复测量的量级为准。

机器可读基线文件：`benchmarks/host-baseline-68898b0.json`（2026-12-20T09:17:34.191Z 采集）。测量脚本只替换 Provider/Assignment 边界，任务调度、SQLite 与 broker 客户端均为真实产品模块。

### 7.1 环境

| 项目 | 值 |
| --- | --- |
| Node | v22.19.0 |
| 平台/架构 | linux / x64 |
| 内核 | 5.10.134-18.0.13.lifsea8.x86_64 |
| CPU | Intel(R) Xeon(R) Platinum，2 vCPU |
| 内存 | 总计 5,368,709,120 B（5 GiB），空闲约 5.0 GB |
| 模型侧 | 本地回环假 broker，脚本化 SSE 文本响应；无外网、无真实模型 |

### 7.2 R4 合成历史规模（`benchmarks/host-baseline.mjs`）

| 消息数 | 种子写入 | 首屏 list | 近期标记搜索 | 最早标记搜索 | 最早标记所需页数 | 消息字节 stats |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 7.26ms | 14.41ms | 35.96ms | 37.25ms | 1 | 158,197 B |
| 10,000 | 45.28ms | 71.33ms | 194.88ms | 347.54ms | 7 | 1,517,695 B |
| 50,000 | 225.44ms | 51.76ms | 84.70ms | 1,729.85ms | 33 | 7,697,693 B |

同次提交下 R4 场景内复测（2026-12-20T09:19Z）：1k 为 13.79/35.11/35.41ms（1 页）；10k 为 69.38/125.91/327.16ms（7 页）；50k 为 49.50/83.23/1,776.30ms（33 页）。单样本受 GC/JIT 波动，量级一致；仅反映 Linux 宿主。

### 7.3 R5 并发矩阵（limit 1 / 2 / 4，每档 6 任务）

| 并发上限 | 任务数 | 完成 | 失败 | 实际 maxActive | broker 请求数 | 任务耗时 P50 | 任务耗时 P95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 6 | 6 | 0 | 1 | 6 | 4.080ms | 30.853ms |
| 2 | 6 | 6 | 0 | 2 | 6 | 7.213ms | 11.377ms |
| 4 | 6 | 6 | 0 | 4 | 6 | 7.225ms | 10.736ms |

实际并发精确受控于上限（1/2/4），无超限与失败。场景内复测（`r5-concurrency-stress.test.mjs` 最后一次全量）为：maxActive 1/2/4，P50 4.899/8.379/11.334ms，P95 28.898/35.305/16.565ms。

### 7.4 R5 40 任务循环基准（limit 4，10 轮 × 4 任务，delay 3ms）

| 指标 | 实测值 |
| --- | --- |
| 任务数 / 完成 / 失败 | 40 / 40 / 0 |
| 失败率 | 0 |
| 墙钟耗时 | 194.192ms |
| 吞吐量 | 205.982 任务/秒 |
| 任务延迟 mean / P50 / P95 / P99 / max | 10.851 / 9.773 / 15.713 / 16.985 / 16.985ms |
| CPU（user / sys / 占墙钟） | 170.853ms / 4.838ms / 90.473% |
| 事件循环延迟 mean / P50 / P95 / P99 / max（resolution 10ms） | 15.016 / 14.516 / 20.529 / 29.098 / 29.098ms |
| RSS 基线 / 峰值 / 结束 | 167,448,576 / 167,448,576 / 157,028,352 B |
| RSS 增长趋势（逐轮样本 first→last，min–max） | 155,140,096→157,028,352 B（delta +1,888,256 B，+1.217%；范围 155,140,096–157,028,352 B） |
| Heap 基线 / 峰值 / 结束 | 46,113,576 / 48,942,744 / 41,952,208 B |
| Heap 增长趋势（逐轮样本 first→last，min–max） | 47,548,904→41,942,768 B（delta -5,606,136 B，-11.79%；范围 38,159,032–48,942,744 B） |
| 活跃文件描述符 基线 / 峰值 / 结束 | 23 / 23 / 23（delta 0） |
| broker 请求数 / maxActive / 结束 openSockets | 41（40 个测量任务 + 1 个预热）/ 4 / 4 |

补充说明：

- 预热任务在测量前执行，避免首次连接/JIT 误判为泄漏；`openSockets: 4` 是 Node `undici` 的空闲 keep-alive 连接，同进程 FD 始终为 23 且 R1 原生 FD 场景验证了真实 socket 关闭，不构成 FD 泄漏。
- 同一提交的 R5 场景内重复测量：`runConcurrencyBenchmark` 40 任务 wall 179.441ms、吞吐 222.914/s、P50 10.075ms/P95 17.955ms、CPU 123.585%、事件循环 mean 16.938ms/P95 22.921ms、RSS 101,187,584→110,272,512 B（+7.404%）、Heap 17,100,040→21,915,376 B（+35.821%）、FD 23→23。与独立基线脚本的差异来自宿主调度/GC 噪声，量级一致，均保留原始数值不修饰。

### 7.5 压力 soak（`stress/soak.mjs`，3 轮 × 10 回合 × 4 任务，limit 4，delay 2ms）

| 指标 | 实测值 |
| --- | --- |
| 预热 | 40 任务全部完成、0 失败（不计入下方合计） |
| 测量任务数 / 完成 / 失败 | 120 / 120 / 0 |
| 失败率 | 0 |
| 总墙钟 / 吞吐量 | 440.656ms / 272.321 任务/秒 |
| 各轮耗时 / P95 | 138.092 / 146.300 / 133.420ms；P95 11.494 / 11.777 / 11.457ms |
| 内存基线 → 结束 | RSS 96,821,248→98,852,864 B（+2,031,616 B，+2.098%）；Heap 12,505,320→15,694,712 B（+3,189,392 B，+25.504%） |
| 活跃 FD 基线 → 结束 | 22→22（delta 0）；各轮稳定在 23 |
| 校验项 | `warmupCompleted`、`allCyclesCompleted`、`fdRecycled`、`rssBounded`、`heapBounded`、`everyCycleMatchesRequestedTasks` 全部 true |

soak 的 Heap 百分比增长主要来自冷启动后模块/JIT 分配（绝对值约 +3.0 MiB），仍远低于 96 MiB 阈值；测量前已加入 1 轮预热。此处同样只是 Linux 宿主数据。

## 八、未验证项（明确声明）

以下项目在本次环境中 **未验证**，不得由上述宿主模拟测试或性能基线替代：

1. **Android 真机/模拟器**：当前环境无 Android 设备、无 ADB/Android Runtime；未做真机安装、启动、崩溃恢复、前后台切换、进程被杀恢复验收。
2. **Flutter / Dart / Kotlin / Java / javac / Android SDK / Gradle / JNI / APK**：环境未提供；未构建 APK，未验证 Flutter 侧 UI、权限弹窗、原生桥接、JNI 网络栈或 Android 原生序列化层。
3. **真实供应商与真实收费模型**：未调用任何真实模型 API；模型故障均由本地回环假 broker 的脚本化 SSE 注入；未验证真实供应商的重试/限流/网络代理行为或真实计费边界。
4. **官方 Assignment/ingress 与远端服务**：测试中用测试世界/状态替身模拟官方 Assignment 状态与边界；未连接真实官方服务、未验证跨进程/跨设备一致性。
5. **真实用户数据与凭据**：未使用；假 broker 使用测试 token；日志/事件断言不包含密钥或本地绝对路径（R6 清单与测试夹具检查不含密钥模式）。
6. **Android 真机性能**：RSS/Heap/CPU/FD/事件循环延迟/吞吐/P50/P95 等全部为 Linux 宿主 Node.js 指标；未测 Android 内存、CPU、FPS/掉帧、ANR、耗电、热、真实网络延迟或 SQLite 真机 I/O。
7. **R6 端到端联合验收**：Harness V2、Tool Runtime、Chief V2 未合入，R6 全部步骤保持 `BLOCKED`；已提供接线需求与验收条件，未执行端到端 CSV 流程。
8. **CI 与共享分支**：未修改或运行仓库 CI；未推送共享分支，增量补丁待主控 Codex 统一合并。
9. **上架/签名/权限策略与上游 pin**：未改动，也未做真机权限策略/签名验收。

## 九、交付物与复现

新增目录内主要文件：

- 一键入口：`run-tests.mjs`（`--only`、`--verbose`、`--stress`、`--benchmarks`、`--all`、`--timeout`、`--json-out`）
- 文档：`README.md`、`REPORT.md`（本文件）、`DEFECTS.md`
- 场景：`scenarios/r1-model-faults.test.mjs` … `r6-v2-joint-acceptance.test.mjs`
- 夹具与助手：`fixtures/`、`helpers/`
- 压力与基准：`stress/soak.mjs`、`benchmarks/host-baseline.mjs`、`benchmarks/host-baseline-68898b0.json`
- R6 清单：`fixtures/r6-v2-acceptance.json`

交付包（与目录并列提供于包根）：

- `Bunny-Reliability-V1-68898b0.patch`：可直接在干净 `68898b0` 基线应用的 Git 增量补丁（只新增目录内文件，含可执行位）。
- `SHA256SUMS`：上述文件与补丁的 SHA-256 校验清单。
- `Bunny-Reliability-V1-68898b0.zip`：目录、补丁与校验清单的归档。

复现命令：

```bash
# 在基线仓库根目录
node dsh-go/tooling/bunny-reliability/run-tests.mjs
node dsh-go/tooling/bunny-reliability/run-tests.mjs --all --json-out=reliability-result.json

# 单场景
node --test dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs
node --test dsh-go/tooling/bunny-reliability/scenarios/r2-lifecycle-recovery.test.mjs
node --test dsh-go/tooling/bunny-reliability/scenarios/r3-permission-consistency.test.mjs
node --test dsh-go/tooling/bunny-reliability/scenarios/r4-long-session-memory.test.mjs
node --test dsh-go/tooling/bunny-reliability/scenarios/r5-concurrency-stress.test.mjs
node --test dsh-go/tooling/bunny-reliability/scenarios/r6-v2-joint-acceptance.test.mjs

# 缺陷最小复现
node --test --test-name-pattern="duplicate complete SSE" dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs
node --test --test-name-pattern="DEF-R4-01" dsh-go/tooling/bunny-reliability/scenarios/r4-long-session-memory.test.mjs

# 应用增量补丁（在干净的 68898b0 工作树）
git apply --check Bunny-Reliability-V1-68898b0.patch
git apply Bunny-Reliability-V1-68898b0.patch
```

## 十、后续建议

1. **修复 P1/P2 缺陷**：按 [DEFECTS.md](DEFECTS.md) 的修复建议处理 DEF-R1-01（SSE function_call 去重）与 DEF-R4-01（大历史来源状态降级策略）；修复后移除对应 `todo` 标记使其转为正式回归测试。
2. **解除 R6 阻塞**：三大 V2 模块合入后，由模块所有者提供真实路径/导出/调用示例，更新 `fixtures/r6-v2-acceptance.json` 与 `scenarios/r6-v2-joint-acceptance.test.mjs`，按 S1–S12 逐步联合验收；仍只替换 Provider/Assignment 边界。
3. **Android 真机验收**：在具备 Flutter/Android SDK/真机的环境补做 APK 构建、安装、启动、权限、崩溃恢复与真机性能测量；在此之前所有结论仅限 Linux 宿主模拟。
4. **合并方式**：不推送共享分支，由主控 Codex 在干净 `68898b0` 上应用补丁并复跑 `node dsh-go/tooling/bunny-reliability/run-tests.mjs`。
