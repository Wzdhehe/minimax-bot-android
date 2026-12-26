<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V2 测试清单与运行方式（TESTS）

- 测试入口：`dsh-go/tooling/bunny-reliability/v2/run-v2.mjs`
- 执行环境：Linux 宿主 Node.js v22.19.0（**不是** Android 真机/Flutter/Kotlin 验收）。环境细节见 [ENVIRONMENT.md](ENVIRONMENT.md)。
- 全部场景使用真实产品模块 + 真实 SQLite；只替换模型 Provider 传输（本地回环假 broker）、系统时钟（按需）与官方 Assignment 边界。不使用真实收费模型、真实凭据或真实用户数据。

## 1. 运行入口

```bash
# 全部 V2 场景（7 个文件，44 个测试；按文件顺序串行）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/run-v2.mjs

# 只跑部分场景（按文件名子串匹配：v2-01 / v2-02 …）
node dsh-go/tooling/bunny-reliability/v2/run-v2.mjs --only=v2-03,v2-04 --json-out=/workspace/qa-runs/results/v2-all.json

# 单文件（node 原生测试，1.3 核下保持 --test-concurrency=1）
node --test --test-concurrency=1 --test-reporter=spec dsh-go/tooling/bunny-reliability/v2/scenarios/v2-06-background-schedule.test.mjs

# V2-07 单独包装（Python + Playwright + 本地 Chromium，经 V2_RESULT_DIR 落盘）
V2_RESULT_DIR=/workspace/qa-runs/results node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v2/scenarios/v2-07-browser-fixtures.test.mjs
python3 dsh-go/tooling/bunny-reliability/v2/scenarios/browser/v2-browser-fixtures.py --json-out /workspace/qa-runs/results/browser-fixtures.json

# 缺陷最小复现（exit=1 表示缺陷仍存在）
node dsh-go/tooling/bunny-reliability/v2/fixtures/def-v2-01-cancel-probe.mjs

# V2.4 soak（两种模式分开编号，可 --resume 断点续跑）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs --round=1 --mode=continuous --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs --round=2 --mode=segmented --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak

# V2.4 强制 GC 保留量诊断
node --expose-gc dsh-go/tooling/bunny-reliability/v2/soak/retention-probe.mjs --iterations=240
node --expose-gc dsh-go/tooling/bunny-reliability/v2/soak/retention-isolate.mjs --iterations=120
```

`run-v2.mjs` 选项：`--only=<子串列表>`、`--json-out=<文件>`、`--timeout=<每文件毫秒，默认 300000>`、`--verbose`（打印失败/完整 TAP）、`--seed=<默认 20261226>`。退出码：全部场景 ok 为 0，否则 1。输出汇总行 `V2BENCH {json}` 供机器读取。

环境变量：`V2_RESULT_DIR`（把 `long-session-scale.json`、`crash-recovery.json`、`browser-fixtures.json` 写入目录）、`V2_LIFECYCLE_TASKS`（V2-02 总任务数，默认 1000）、`V2_CRASH_PER_STAGE`（默认 26）、`V2_SEED`（默认 20261226）。

## 2. 场景文件与结果

| 阶段 | 文件 | 测试数 | 关键配置 | 结果 |
| --- | --- | --- | --- | --- |
| V2.1 | `v2/scenarios/v2-01-model-faults.test.mjs` | 26 | 真实 `coordinate()` + `streamSafely` + broker 客户端，假回环 Provider | **26/26 通过**（取消错误码契约缺陷单列为 DEF-V2-01 探针） |
| V2.1 | `v2/scenarios/v2-02-lifecycle-concurrency.test.mjs` | 1 | 并发 1/2/4/8 × 250 任务 = 1000 次，`V2_LIFECYCLE_TASKS=250` 时每档 250 | **通过**（约 35.1 s，结果 `v2.1-lifecycle.json`） |
| V2.2 | `v2/scenarios/v2-03-long-session.test.mjs` | 4 | 100/1k/10k/50k/100k 行、四层区分、压缩取消、窗口缩小 | **4/4 通过**（约 7.8 s，结果 `long-session-scale.json`） |
| V2.2 | `v2/scenarios/v2-04-crash-recovery.test.mjs` | 1 | 8 阶段 × 26 次 = 208 次真实子进程 SIGKILL | **通过**（约 120.4 s，结果 `crash-recovery.json`） |
| V2.3 | `v2/scenarios/v2-05-permission-tool-consistency.test.mjs` | 7 | 真实 TOOL_REGISTRY / toolsForRequest / PTC / 权限摘要 / SQLite 权限存储 | **7/7 通过** |
| V2.3 | `v2/scenarios/v2-06-background-schedule.test.mjs` | 4 | 真实 `bunny-schedules` + 真实调度器（假 dispatch 绑定） | **4/4 通过** |
| V2.3 | `v2/scenarios/v2-07-browser-fixtures.test.mjs` | 1（包装 14 个浏览器 case） | Python Playwright + 本地无头 Chromium 159.0.8154.6 + 生产 `bunny-browser.js`（18,195 B） | **通过**（14/14 case，约 8.2 s，结果 `browser-fixtures.json`） |
| V2.4 | `v2/soak/run-soak.mjs` | 2 轨道 × 15 分钟 | 连续（单进程）/ 分段（每段新子进程），8 槽循环 + 6 种故障 | 见 [BENCHMARK.md](BENCHMARK.md) |
| V2.5 | `docs/qa/reliability-v2/official-gap.json` / `OFFICIAL-GAP.md` | 16 项 | 官方快照 `MiniMax-AI/minimax-code@787f87a` 静态审计 | 16/16 项 `STATIC`（DIFF 4 / PARTIAL 12） |

V2 套件合计 **7 个场景文件 44 个测试**；另有 2 个可独立运行的探针（DEF-V2-01 取消探针、soak 保留量诊断）与 V2.4 soak 运行器。V1 既有场景（6 文件 44 测试）在本次基线重跑：38 通过、3 失败（1 条 DEF-V2-01 + 2 条首事件前重试用例）、3 条 R6 为 `skip(BLOCKED)`。

## 3. 覆盖明细

### V2.1 模型故障注入（v2-01，26 个测试）

- **正常路径**：SSE 文本回合到达调用方；正常工具调用只执行一次并返回后续文本（2 个请求：工具调用 + 后续回复）。
- **重复/冲突事件**：重复完整 `response.output_item.done` function_call 只启动一次工具；同 `call_id` 但参数不同的重复事件被拒绝；同 `sequence_number` / 同 SSE `id` 且载荷相同被去重；同 `sequence_number` 载荷冲突报 `conflicting_stream_event` 且无事件泄露。
- **分帧与解码**：工具参数跨多个 delta 拼接；UTF-8 多字节字符跨 TCP 分片完整解码；半截 JSON 工具参数在工具启动前拒绝。
- **空/断流**：空回复显式失败且无副作用；收到首个事件后断流不重试；首个事件前断流最多重试 2 次后失败；工具参数未收完断流不执行工具；已完成工具调用后断流不重复执行工具。
- **HTTP 与错误帧**：429/500/502/503 不泄露 Provider 正文、不重试工具副作用；未知工具名拒绝且无副作用；非对象工具参数报 `invalid_action`；上下文窗口过小在发请求前失败；`context_length_exceeded` 错误帧上报且不重试；瞬时限流错误帧重试两次后失败，后续回合可恢复。
- **多模型与参数**：回合间切换模型分别发送正确 model id；reasoning effort 切换进入每次请求体。
- **取消/迟到/超时**：Provider 应答前取消快速返回且后续回合可用（兼容 DEF-V2-01 的已知错误形状，严格契约见探针）；取消后迟到响应不能覆盖下一回合状态；模型超时关闭真实 socket（复用 V1 原生 FD 子进程驱动）。
- 覆盖的故障类型与 soak 探针一致：`normal / http503 / preEventDisconnect / postEventDisconnect / conflictingSequence / duplicateTool`（定义于 `v2/helpers/fault-cases.mjs` 与 `v2/helpers/soak-probes.mjs`）。

### V2.1 任务生命周期并发（v2-02，1 个测试）

- `runLifecycleLimit`（`v2/helpers/lifecycle-runner.mjs`）在真实调度器/任务世界/交付物存储/权限存储上按并发 1、2、4、8 各跑 250 个任务（合计 1000，`V2_LIFECYCLE_TASKS` 可调）。
- 任务类型按索引轮转：完成、失败、取消、追加消息、审批后继续（允许/拒绝各半）、返工（`rework`）。
- 断言：stuck=0、lostReports=0、duplicateEnded=0、duplicateTasks=0、errorCount=0、broker 最大并发 ≤ limit、观察到的实际在途 ≤ limit；结果按类型与状态统计并输出 JSON（`v2.1-lifecycle.json`）。
- 记录排队等待（queueWait）、任务耗时 P50/P95/P99、broker 请求总数与最大活跃数。

### V2.2 长会话与四层区分（v2-03，4 个测试）

1. **五档规模**（100 / 1,000 / 10,000 / 50,000 / 100,000 条合成消息）：首屏分页 30 条并有游标；`stats.messages` 等于存储字节和；近期标记检索命中第一页且状态为 `raw`、无锁；最旧标记通过全量搜索在 ≤80 页内找到并返回稳定 `message_id`；删除近期原始消息后行数减少且旧标记仍可检索；结果写 `long-session-scale.json`。
2. **四层区分**：原始消息行、历史搜索、模型上下文注入、摘要与工作账本互不混用（删除/压缩不把原始层与摘要层混淆）。
3. **压缩取消**：压缩请求进行中取消，摘要与工作账本保持原版本不变，随后可重试恢复。
4. **窗口缩小**：模型上下文窗口缩小时注入上下文随之缩小，绝不静默溢出。

### V2.2 崩溃恢复（v2-04，1 个测试 / 208 次注入）

- `v2/helpers/crash-runner.mjs` 为每次注入启动两个真实子进程（`v2/fixtures/crash-v2-child.mjs`）：第一进程到达持久状态并等待，父进程发送 **SIGKILL**；第二进程重新打开同一 SQLite 文件，调用真实 `recover()` 并报告状态。
- 8 个阶段各 26 次：`before_create`、`after_create`、`running`、`approval_waiting`、`approval_resolved`、`approval_denied`、`completed`、`compaction_committed`。
- 每阶段断言：`PRAGMA integrity_check = ok`；崩溃前/重启后状态机符合预期（如 `running` 重启后显式 `failed` + `bunny_task_interrupted` 且不重放、待审批保留且只恢复一次、已消费/已拒绝审批不可复用、已完成任务不重跑、已提交压缩摘要与账本保留）。结果写 `crash-recovery.json`。

### V2.3 权限与工具一致性（v2-05，7 个测试）

- 工具注册表名称唯一，assistant / task / worker 的 `toolsForRequest` 与 `toolCatalog` 暴露项一致，child 角色无任何工具，task/worker 不继承 `assignment_create`。
- 关闭 recall / notes 等特性开关后对应工具从目录消失，重新开启恢复，核心文件工具不受影响。
- PTC 开关只重写 `run_code` schema（`code` 仍为唯一 required），普通脚本调用保持可用。
- Skydive 与 PTC 开关相互独立且跨重启持久化（真实 workbench）。
- 审批摘要绑定精确工具名与参数；权限模式分类门控覆盖写与破坏性动作。
- 权限存储拒绝 `permission_digest_mismatch` / `permission_closed`（重复消费）/ `permission_expired`（过期后记录 `completed/expired`）。

### V2.3 后台调度联合（v2-06，4 个测试）

- 到期任务只派发一次：重复 `tick`、同时唤醒信号竞态、`runNow` 都不重复；派发后绑定 `sessionId`；任务完成后状态 `submitted`。
- `pause` / `resume` / `delete` 与过期版本编辑控制是否派发（陈旧版本被拒）。
- 离线时不派发；在宽限内恢复在线只派发一次；同时到期的两个任务都派发。
- 时钟前跳/回拨不双发；时区与 DST 边界解析正确；长跳 3 天时 ≥60 秒的迟到任务标 `missed` 且只通知一次（设计边界，不补跑）。

### V2.3 浏览器夹具（v2-07，14 个 case）

驱动生产资产 `dsh-go/app/android/app/src/bunny/assets/bunny-browser.js`，页面全部由 Playwright route 拦截 `https://fixture.example` 提供，每 case 新建 context/page，无外部网络请求（违规即失败）。14 个 case：

| case | 覆盖点 |
| --- | --- |
| `dynamic_dom_invalidation` | 页面重渲染后旧 ref 失效且能重新定位 |
| `async_loading_wait` | 异步内容加载后等待并读取 |
| `form_submit_boundaries` | 表单提交边界与凭据表单保护 |
| `select_dropdown` | 原生下拉按可见标签匹配选项 |
| `iframe_isolation` | 不暴露/不操作 iframe 内容 |
| `shadow_dom_isolation` | 不暴露/不操作 Shadow DOM 内容 |
| `infinite_scroll` | 滚动加载更多并收集新条目 |
| `link_navigation_guard` | 外链/危险链接被拦截，导航不外泄 |
| `download_guard` | 下载事件被拦截且判失败 |
| `chinese_input` | 中文输入与 NFKC 归一化 |
| `dialog_and_modal` | alert/dialog 遮挡处理 |
| `stale_element_relocation` | 失效元素重新定位后重试 |
| `multi_step_flow` | 多步表单流程端到端 |
| `protected_page_handback` | 保护页清空状态并交还人工 |

结果文件：`browser-fixtures.json`（含 Chromium 版本、资产字节数、viewport 390×700、每 case 明细与 wallMs）。**边界**：宿主 Chromium 不能替代 Android WebView 与 APK CSP 验收。

### V2.4 稳定性与资源基线（soak）

- 工作负载（`v2/helpers/soak-probes.mjs`）：按 `SLOT_PLAN` 8 槽循环——lifecycle×3（限流 1/2/4 轮换，每探针 8 个任务）、fault×2（6 种故障按 `(iteration>>3)%6` 轮换）、schedule、permission、catalog；每次迭代带确定性 `iterationSeed(baseSeed, iteration)`。
- 连续轨道：单进程持续 15 分钟，每 60 秒一段写入 `round-N.json`（种子、迭代区间、指标、资源、失败、下一轮起点），状态 `running/paused/completed`，`--resume` 从最后一段继续；采样含 RSS / Heap Used / Heap Total / External / FD / activeResources / CPU / 加载均值 / 事件循环延迟 / 延迟分位数。
- 分段轨道：每段由父进程 `spawn` 新的子进程（`--mode=segmented-child`，独立 2048 MB 堆），父进程累计；同样逐段落盘、可续跑、可 `--max-segments` 暂停。
- 资源预算：RSS > 1.5 GiB 或 heapUsed > 1.85 GiB 记 `soak_memory_budget_exceeded` 并终止当前段。
- 两条轨道分开编号、分开汇总在 `soak-summary.json.tracks`，不混算；实测数据见 [BENCHMARK.md](BENCHMARK.md)。

### V2.5 官方差异审计

- 入口文档 [OFFICIAL-GAP.md](OFFICIAL-GAP.md)，机器可读 [official-gap.json](official-gap.json)，共 16 项 GAP-01…GAP-16，每项含官方与移动端文件/行号/符号、差异、用户影响、现有测试与 V2 测试、未知项。全部 `evidence=STATIC`。

## 4. 证据等级与未覆盖

| 等级 | 用于 |
| --- | --- |
| CONFIRMED | 本机可重复执行的测试/探针结果（V2.1–V2.4、DEF-V2-01、OBS-V2-01） |
| STATIC | V2.5 官方快照与移动端源码静态对照 |
| DESIGN | 已确认的产品设计边界（首事件前重试、迟到 `missed`、浏览器隔离） |
| BLOCKED / UNKNOWN | Android 真机、Flutter、Kotlin/JNI、Gradle、Android WebView、真实 Provider、官方桌面运行时实际行为 |

## 5. 维护约定

- 新增场景放 `v2/scenarios/v2-NN-*.test.mjs`，使用 `node:test` + `node:assert/strict`，文件名以 `v2-` 开头即被 `run-v2.mjs` 自动发现；首行 SPDX 注释。
- 稳定缺陷用独立探针（`v2/fixtures/def-*.mjs`，exit=1 表示复现），在 `docs/qa/reliability-v2/defects.json` 登记完整字段；不把已知未修复缺陷伪装成通过。
- 所有测试保持串行（`--test-concurrency=1`）；长场景必须支持结果落盘/分段，避免超过单条命令 270 秒限制。
- 断言只允许基于真实产品导出与可观察状态；不复制产品算法、不弱化断言、不使用真实凭据/收费模型/用户数据。
