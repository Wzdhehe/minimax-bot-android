# V17 阶段 3 CHECKPOINT：Node 状态同步读放大、字节、UI 成本与候选修复

基线：`cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`；工具：`dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs`（`--root` 支持）、`phase3_compare.mjs`、`phase3_ui_cost_test.dart`；候选副本 `v17-sync/candidate/bunny-task-reports.mjs` + `.patch`。
原始计数：`docs/research/v17-sync/raw/phase3-baseline.json`、`phase3-candidate.json`、`phase3-compare.json`、`phase3-ui-cost.log`（预热 1 次 + 5 次重复；JSON 内含每次重复原始值和统计）。

锁状态：本批执行时共享锁 `Local\BunnyV17Bench` 被另一组 soak 占用（`LOCK_HELD_DURING_PROBE=True`），5+1 次重复作为轻量确定性计数验证执行（基线+候选合计 1.05s），未把 `durationMs` 或任何时间值作为结论；所有计数 5 次重复均为 **n=5，min=median=max，范围 0**（例如 taskInbox 空闲稳定 SQL 基线 7/7/7、候选 6/6/6；60s 持续输出 5756/5756/5756、5740/5740/5740；字节 1081797/1081797/1081797）。

## 口径与模块边界

- **真实模块**：`createBunnyTaskReports`（`bunny-task-reports.mjs`；候选变体为一次性副本）、`createBunnyHistory`（`bunny-history.mjs` + `bunny-history-directory.mjs`）、`createBunnyTaskEventStore`/`createBunnyTaskQuery`（`bunny-task-events.mjs`）、`createChiefWake`（`bunny-chief-wake.mjs`）、Node 内置 `node:sqlite` 真 SQLite 内存库。
- **复刻层**（已在探针 JSON `replicas` 写明）：完整 `bunny-preview.mjs` 依赖 `re2js` 与 Android native descriptor/fd，Windows 无法原样 `startPreview`；因此按源码行号重放 `progress`（2529-2532，`controls.list()+active()`）、`taskInbox`（2030-2035，调用顺序与 `try/catch` 相同）、`state`（2017-2029 + 1133-1180 hydrate）的路由体。`state` 的 `session.history(limit:30)` 用 1 条 `local_runtime_message_rows` 分页 SELECT 代替官方 lazy store；`tasks` 适配器执行 `bunny-task-scheduler.mjs` 的 waiting/active/过期/请求/输入查询 SQL 子集；state 顶层 toolCatalog/settings 读未计入，故 state DB 计数为下界。
- 无设备真机数据，不把字节/SQL 数换算为真机帧率或耗电。

## 单次调用计数（基线；30 条主聊消息、1 条已投递汇报、0 等待请求、1 条 chief 回复）

| 路由 | SQL 语句 | 行数 | JSON 字节 | 主要构成 |
|---|---:|---:|---:|---|
| progress（active:null） | 0 | 0 | 15 | 无 DB |
| taskInbox 空闲首轮 | 8 | 3 | 177 | listPending 1 + `recall.sweep` rules 1 + listPendingRequests 2 + hasActiveTasks 1 + stats 2 + chiefWake.revision 1 |
| taskInbox 空闲稳定（1h 内） | 7 | 3 | 177 | sweep 0 SQL（nextSweep 已设） |
| taskInbox 等待授权（1 pending 请求） | 14 | 8 | 777 | 增加 getTask/最新事件/过期/输入查询等；同一作用域 |
| state（active，30 消息） | 33 | 61 | 6200（最小信封） | 历史页 1 + steering 存在性 1 + **preview_messages 逐条 meta 30** + 汇报 chiefReply 1 |

`recall.sweep` 细项：`expiry=0` 首次 1 SQL、同小时后续 0 SQL；`expiry=7` 无过期 4 SQL / 3 行 / 0 删除；`expiry=7` 有过期任务首次 52 SQL / 27 行 / 44 次 lazy prepare，删除 1 条归档消息，随后同小时 0 SQL（`nextSweep` 1h）。

## 60 秒虚拟窗口汇总（n=5 重复，min/median/max 均相同）

| 场景 | 请求构成 | 总请求 | SQL 语句 | 行数 | 响应字节 |
|---|---|---:|---:|---:|---:|
| 空闲 | inbox 6 次（4/8/16/16/16s 退避） | 6 | 43 | 18 | 1062 |
| 等待授权 | inbox 16 次（每 4s） | 16 | 209 | 128 | 12432 |
| 持续输出 | progress 171 + state 171 + inbox 16 | 358 | 5756 | 10479 | 1081797（≈1.03MiB） |

持续输出中 171 次 state 占 5643/5756 SQL（98.0%），progress 本身 0 SQL；state 的主要成本是每条消息一次 `preview_messages` 点查（30×171=5130 次 meta 查询/虚拟分钟）。

## 候选修复对比（同作用域读合并，`candidate/bunny-task-reports.mjs`）

`stats()` 基线 2 条聚合 SQL（已投递 total/max + pending count）合并为 1 条三聚合 SQL；路由、`flushPending`、投递标记、`onDelivered`、`recordOfficialReport`、sweep、chiefWake 均未动。

| 指标 | 基线 | 候选 | 变化 |
|---|---:|---:|---:|
| taskInbox 空闲首轮 SQL | 8 | 7 | -1 |
| taskInbox 空闲稳定 SQL | 7 | 6 | -1 |
| taskInbox 等待授权 SQL | 14 | 13 | -1 |
| 60s 空闲 SQL | 43 | 37 | -6 |
| 60s 等待授权 SQL | 209 | 193 | -16 |
| 60s 持续输出 SQL | 5756 | 5740 | -16（state 部分未变） |
| 响应字节 | 1062/12432/1081797 | 相同 | 0 |
| taskInbox 返回结果（JSON 深比较） | 基线 | 相同 | 0 |
| 失败重试 | `postCalls=2`、`onDelivered=1`、pending 1→0 | 相同 | 0 |
| 过期 sweep（expiry=0/7 过期/7 未过期） | 52 语句、删除 1 行；fresh 保留 | 相同 | 0 |

`phase3_compare.mjs` 逐项断言上述等价与减少（详见 `raw/phase3-compare.json` 的 `ok/checks/delta`）。

## UI 成本（真实 BunnyHome，虚拟时间）

`phase3_ui_cost_test.dart`（原始日志 `raw/phase3-ui-cost.log`）：
- 相同等待审批 inbox 响应连续 3 次轮询（每 4s）：home context 重建 0 次、state/progress 0 次、接收 2220 字节（约 740 字节/次）、待审批卡保持可见。
- 持续输出 5 步（每 355ms）：progress 5 次、state 5 次、inbox 0 次、接收 13285 字节（约 2.66KB/步）；home context 重建 0 次、`h.messages` identity 复用 true（quiet progressOnly 路径 + 30 条相同尾页）。仅统计 home context，未统计子级 ticker/语义树重建。

## 结论与待办

- 无变化轮询的 Node 成本可控部分：progress 0 DB；空闲 inbox 稳定 7 SQL/177B（主要可省项是 taskReports 同表两次聚合读，候选已验证 -1 SQL/轮）。
- 最大读放大在 `state()` hydrate 的逐消息 meta 点查（30 条消息/次 × 171 次/分钟），候选刻意未改该路由；建议后续批量 IN 预取 + 影子等价测试（见 `CODEX-A-MINIMAL-PROPOSAL.md`）。
- `recall.sweep` 在 `expiry=0` 稳定后 0 SQL/小时；开启过期清理时首次会做大量 lazy prepare（44 次）和表存在性检查，之后 1h 退避。
- 冷启动/首轮单列：`taskInbox` 首轮 8 SQL（多 1 条 `recall.sweep` 的 rules 读）vs 预热后的稳定 7 SQL；数值以 `single.taskInboxIdleFirst` / `taskInboxIdleSteady` 分开记录。
- 延迟口径：每个单测/场景在 5 次重复中各取 1 个 `durationMs` 样本（n=5，min/median/max 见 JSON）；样本过少不报 p95/p99，且宿主机计时受锁竞争影响，仅作记录，不作为结论或真机换算。
- 未在 ARM64 真机启动完整 preview 验证，也未调用付费模型；真实设备帧率/耗电未测。
