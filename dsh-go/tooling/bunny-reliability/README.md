<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 独立可靠性测试体系（R1–R6）

> 合并后更新：下方统计与缺陷记录保留原始基线。R1 重复调用与 R4 长历史已改为正式断言。R6 已接入真实 Harness V2 重试边界测试和 Tool Runtime 发现前授权测试，Chief CSV 主流程可用 Linux Preview 和 SQLite 探针运行。已串联审批竞争、编辑失败重试和待审批重启。已覆盖写入与回执之间的进程中断。按引用跨会话授权尚未串联。

基线提交：`68898b0bb605b4b540c357ca3786381be99f0ddd`（`Wzdhehe/minimax-bot-android` 的 `feat/t-plugins`）
唯一新增内容：`dsh-go/tooling/bunny-reliability/`。不修改产品源码、现有测试、Flutter、Kotlin、JNI、Gradle、CI、上游 pin 或权限策略。

> **重要边界**：本目录所有可执行测试都在 **Linux 宿主 Node.js（实测 v22.19.0）** 上运行，使用真实产品模块与真实 SQLite 状态机，只替换模型 Provider、网络/ingress、模型绑定和官方 Assignment 边界；模型侧使用本地回环（127.0.0.1）假 Provider 的脚本化 SSE 响应。
> 这些结果 **不是 Android 真机验收**，也不能代表 Android 真机性能；未验证项见 [REPORT.md](REPORT.md)。不调用真实收费模型、不使用真实用户数据或密钥、不构建 APK。

## 快速开始

在仓库根目录执行：

```bash
# 默认：运行 R1–R6 全部场景
node dsh-go/tooling/bunny-reliability/run-tests.mjs

# 只运行部分场景（r1、r4 等）
node dsh-go/tooling/bunny-reliability/run-tests.mjs --only=r1,r4

# 输出完整 TAP（含通过用例细节）
node dsh-go/tooling/bunny-reliability/run-tests.mjs --verbose

# 仅长循环压力 soak（默认 3 轮 × 40 任务）
node dsh-go/tooling/bunny-reliability/run-tests.mjs --stress

# 仅 Linux 宿主性能基线（R4 规模 + R5 并发矩阵 + 基准）
node dsh-go/tooling/bunny-reliability/run-tests.mjs --benchmarks

# 场景 + soak + 宿主基准全部运行，并输出机器可读汇总
node dsh-go/tooling/bunny-reliability/run-tests.mjs --all --json-out=reliability-result.json

# 也可直接用 Node 原生测试框架运行单个文件
node --test dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs
```

说明：

- Node 原生测试框架（`node --test`），无第三方依赖；`node:sqlite` 的 ExperimentalWarning 属 Node 22 预期提示，不影响测试。
- 默认单场景超时 240s；真实子进程强杀场景与 50k 历史场景使全量约需 40 秒。React/Flutter/Android 侧不需要安装或启动。
- 退出码仅在存在失败、超时或脚本异常时为非 0；已确认缺陷以 `todo` 跟踪、尚未合入的 R6 以 `skip(BLOCKED)` 占位，都不计为失败，但在汇总中单独统计并打印。
- 机器可读汇总（`--json-out`）包含每个场景文件的 pass/fail/skipped/todo、耗时，以及 soak/benchmark 的原始 JSON。
- 测试不写仓库文件；仅在系统临时目录创建 SQLite 临时目录并在结束时清理（`helpers/common.mjs` 的 `makeTempDir`），大多数场景使用内存 SQLite。

## 目录结构

```text
dsh-go/tooling/bunny-reliability/
├── fixtures/
│   ├── fake-broker.mjs            # 本地 127.0.0.1 假模型 broker（SSE 事件、故障注入、并发计数）
│   ├── native-fd-child.mjs        # 原生 FD 超时/取消子进程
│   ├── crash-child.mjs            # 真实子进程崩溃与重启恢复子进程
│   └── r6-v2-acceptance.json      # R6 12 步联合验收清单（BLOCKED，不臆造 API）
├── helpers/
│   ├── common.mjs                 # 事务包装、临时目录、FD/内存采样、轮询
│   ├── task-world.mjs             # 真实调度器/事件存储/权限存储/交付物存储测试世界
│   ├── permission-cards.mjs       # 权限卡与目标版本构造
│   ├── synthetic-history.mjs      # 合成 1k/10k/50k 历史与历史 API 测试世界
│   ├── measure.mjs                # RSS/Heap/CPU/FD/事件循环延迟/分位数
│   ├── r5-harness.mjs             # 真实 broker 客户端并发基准
│   └── native-fd.mjs              # 原生 FD 场景驱动
├── scenarios/
│   ├── r1-model-faults.test.mjs
│   ├── r2-lifecycle-recovery.test.mjs
│   ├── r3-permission-consistency.test.mjs
│   ├── r4-long-session-memory.test.mjs
│   ├── r5-concurrency-stress.test.mjs
│   └── r6-v2-joint-acceptance.test.mjs
├── stress/
│   └── soak.mjs                   # 多轮并发 soak，校验任务完成率与资源回收
├── benchmarks/
│   ├── host-baseline.mjs          # 可复现的 Linux 宿主基准脚本
│   └── host-baseline-68898b0.json # 本次实际采集的基线数据（机器可读）
├── run-tests.mjs                  # 一键入口
├── README.md
├── REPORT.md                      # 实际测试结果、性能基线、未验证项
└── DEFECTS.md                     # P0/P1/P2/P3 缺陷清单与最小复现
```

## 场景覆盖

| 场景 | 文件 | 覆盖重点 |
| --- | --- | --- |
| R1 模型故障注入 | `scenarios/r1-model-faults.test.mjs` | HTTP 429/500/502/503 不自动重试且不泄露正文；首包超时；SSE 中断/畸形帧/空回复；工具参数 JSON 不完整；取消与迟到响应；连续失败后显式恢复；重复事件（DEF-R1-01 正式回归）；执行后断线不重复执行；原生 FD 真 socket 关闭 |
| R2 任务生命周期与崩溃恢复 | `scenarios/r2-lifecycle-recovery.test.mjs` | 真实子进程 SIGKILL：派发前后、工具执行前后、写入成功但回执未保存、等待审批/Ask、取消后迟到结果、重复完成报告、重复恢复、SQLite 与官方状态不一致 |
| R3 权限与工具一致性 | `scenarios/r3-permission-consistency.test.mjs` | 重复审批只消费一次；主聊与任务详情竞态审批；审批过期；任务停止后的旧审批；批准后目标文件/参数变化；跨任务隔离；子 Agent 权限继承边界；工具/笔记撤权后的旧调用 |
| R4 长会话与记忆压力 | `scenarios/r4-long-session-memory.test.mjs` | 1k/10k/50k 消息分页与搜索、工具参数/结果/思考不可检索、附件与媒体描述、多次压缩、失败恢复、选择性删除、长期记忆维护不复活、工作账本重启恢复、>10k 降级（DEF-R4-01） |
| R5 多任务并发压力 | `scenarios/r5-concurrency-stress.test.mjs` | 并发 1/2/4 真实模型流上限；同时等待审批与单任务失败；同交付物并发写冲突；主聊与后台任务并行；定时与普通任务同时派发；40 任务循环资源回收与宿主指标 |
| R6 V2 联合验收预留 | `scenarios/r6-v2-joint-acceptance.test.mjs` + `fixtures/r6-v2-acceptance.json` | 12 步 CSV 端到端场景 S1–S12 的接线需求与验收条件；使用 Harness V2 验证首包前重试和收到事件后禁止重试，验证 Tool Runtime 在授权撤销后不会发起远程发现。联合场景仍为 `BLOCKED` |

各场景的详细覆盖对照、实际运行结果与性能数据见 [REPORT.md](REPORT.md)。

## 设计边界

- **只替换外部边界**：假模型 Provider（本地回环 HTTP/SSE）、测试时钟/ID、官方 Assignment/ingress 状态与模型绑定；产品状态机、SQLite 表与事务、调度器、权限存储、交付物存储、历史/压缩/笔记/维护模块以及 `bunny-actions` 协调器都调用真实代码。
- **不复制产品算法**：`helpers/` 只构造测试世界、合成数据、样本与测量；所有业务断言通过真实产品模块导出执行。
- **不使用真凭据**：假 broker 使用测试 token（`reliability-test-token`）并强制 Bearer/协议头校验；不读取环境中的真实 API Key，不发外网请求。
- **原生 FD 场景**在 Linux 下用 Node 子进程与真实 TCP socket 验证超时/取消关闭未到帧的 socket；它不等同于 Android Kotlin/JNI 网络栈真机验证。
- **R6 不臆造接口**：Harness V2 / Tool Runtime / Chief V2 未合入前不导入、不猜测导出名；清单只描述接线需求与验收条件。

## 缺陷与 R6

- 缺陷分级、源码位置、最小复现、实际/预期行为与修复建议见 [DEFECTS.md](DEFECTS.md)。
  - `DEF-R1-01`（P1）：重复完整 SSE function_call 事件导致同一工具启动两次。已转为正式回归测试。
  - `DEF-R4-01`（P2）：主聊超过 10,000 条消息后全部条目 unknown，近期原始消息无法选择性删除。已转为正式回归测试。
  - 单独复现：`node --test --test-name-pattern="duplicate complete SSE" dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs` / `node --test --test-name-pattern="DEF-R4-01" dsh-go/tooling/bunny-reliability/scenarios/r4-long-session-memory.test.mjs`
- **R6 解除 BLOCKED 的步骤**：三大 V2 模块合入并提供真实路径与导出后，更新 `fixtures/r6-v2-acceptance.json`（`status`、`presentInBaseline`、每步绑定与验收断言），将 `scenarios/r6-v2-joint-acceptance.test.mjs` 中 `BLOCKED` 占位替换为可执行场景；当检测到 V2 命名模块出现而清单未更新时，现有 `R6 only the wired Harness V2...` 测试会失败提醒。请勿在接口公布前写入猜测的导出符号或导入路径。

## 重新生成宿主基线

```bash
node dsh-go/tooling/bunny-reliability/benchmarks/host-baseline.mjs --out=dsh-go/tooling/bunny-reliability/benchmarks/host-baseline-68898b0.json
node dsh-go/tooling/bunny-reliability/stress/soak.mjs --cycles=3 --rounds=10 --tasks=4 --delay=2
```

可用 `--sizes=1000,10000,50000`、`--rounds=10`、`--limits=1,2,4` 调整基准参数；soak 支持 `--out=<path>`。基准只应标注为 **Linux 宿主 Node.js 基线**，不得当作 Android 真机性能。

## 新增场景约定

- 新测试放在 `scenarios/*.test.mjs`，使用 `node:test` 与 `node:assert/strict`，文件名以 `rN-` 开头可被 `run-tests.mjs` 自动发现。
- 所有新增 `.mjs` 文件首行使用 `// SPDX-License-Identifier: AGPL-3.0-only`；Markdown 使用对应 HTML 注释；JSON 无注释，因此用 `"spdxLicense": "AGPL-3.0-only"` 字段标注。
- 如需接入新的产品模块，先在真实源码中确认导出路径与语义；缺少接口时按 R6 方式记录 `BLOCKED` 与接线需求，禁止复制产品实现。

## R6 Chief CSV 联测

在仓库根目录指定本次源码生成的 Linux Preview 目录、SQLite 探针及配套包装脚本。三个路径均未提供时跳过该用例，部分提供或路径错误会失败。

```bash
BUNNY_PREVIEW_BUNDLE=/path/to/preview \
BUNNY_SQLITE_ADDON=/path/to/libmbot_sqlite_probe.so \
BUNNY_SQLITE_WRAPPER=/path/to/wrapper.cjs \
node dsh-go/tooling/bunny-reliability/run-tests.mjs --only=r6 --verbose
```

用例使用合成 CSV 和本地模型套接字。主聊读取附件后把两行内容写入派单说明。工作模型创建草稿，两路提交同一批准，只有一路成功。第一次编辑找不到目标文本，原文件和版本保持不变。修正参数后产生新审批，进程在待审批时被强杀。重启后旧批准不可复用，新审批竞争仍只有一路成功。用例核对唯一文件及其版本、无工具复核的文件内容和单次汇总。再次强杀并重启后核对模型调用数和文件版本不变。

第二条 CSV 路径使用同一主聊派工和重试流程，在修正后的文件已提交、审批回执即将写入时发送 SIGKILL。故障注入只作用于测试子进程的临时 SQLite 包装脚本。两次重启后核对任务失败且记录一次 needs_review，旧审批不能复用，只有一个文件，内容、版本和工作模型调用次数保持稳定，没有复核和成功汇总。

原始十二步验收仍有未覆盖项。此处未将附件引用直接授权给工作会话，未模拟真实模型的推理准确度。

R2 另有独立的写入中断测试。它在 SQLite 文件提交后、批准回执保存前强杀进程，连续启动两次，检查原版本不变、任务与审批记录都显示需要核对且没有重新提交。该用例直接驱动任务调度器和交付物存储。
