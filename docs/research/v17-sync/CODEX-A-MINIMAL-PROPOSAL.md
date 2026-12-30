# 给 Codex A 的最小方案与回归反例（V17 阶段 3）

基线：`cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`；工具：`dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs`（支持 `--root`）、`phase3_compare.mjs`、`run.mjs`。
原始计数：`docs/research/v17-sync/raw/phase3-baseline.json`、`phase3-candidate.json`、`phase3-compare.json`（预热 1 次 + 5 次重复；逐次原始值在 `runs`，统计为 n=5 的 min/median/max；所有确定性计数均为 min=median=max、范围 0）。执行时共享锁 `Local\BunnyV17Bench` 被另一组 soak 占用（`LOCK_HELD_DURING_PROBE=True`），本探针以轻量确定性计数方式并行运行（基线+候选 5+1 次合计 1.05s），结论不使用 `durationMs` 等时间值；严格锁内复跑用 `run-locked.ps1`。

## 1. 无变化读与成本实测

### 1.1 能量化的部分（Node，真实运行时模块 + 真 SQLite 内存库）

真实模块：`bunny-task-reports.mjs`（`createBunnyTaskReports`）、`bunny-history.mjs` + `bunny-history-directory.mjs`（`createBunnyHistory.sweep`）、`bunny-task-events.mjs`（`createBunnyTaskEventStore`/`createBunnyTaskQuery`）、`bunny-chief-wake.mjs`（`createChiefWake`）。
复刻层（Windows 无法原样启动完整 preview，已在探针 JSON 的 `replicas` 字段声明）：`bunny-preview.mjs` 的 `progress/state/taskInbox` 路由壳（按 2529-2532、2017-2029、1133-1180、2030-2035 的调用顺序重放）；`state` 的 `session.history(limit:30)` 用 1 条 `local_runtime_message_rows` 分页 SELECT 代替官方 lazy store；`tasks` 适配器执行调度器源码里的 waiting/active/过期/请求/输入 SQL 子集（`bunny-task-scheduler.mjs` 141-225、2047-2052）。`state` 顶层 toolCatalog/selection 等额外设置读未计入，故 state 的 DB 计数是**下界**。

单次调用（基线，30 条主聊消息，1 条已投递汇报，0 待处理）：

| 路由 | SQL 语句 | 返回行 | 响应字节（合成 fixture） | 说明 |
|---|---:|---:|---:|---|
| `GET /bunny/progress`（空闲 active:null） | 0 | 0 | 15 | 仅 `controls.list()` + `active()`，无 DB |
| `GET /bunny/task/inbox` 首轮（空闲） | 8 | 3 | 177 | 多 1 条 `bunny_history_rules`（`recall.sweep` 首个 1 小时后置 `nextSweep`） |
| `GET /bunny/task/inbox` 稳定态（空闲） | 7 | 3 | 177 | `flushPending` listPending 1 + `listPendingRequests` 2 + `hasActiveTasks` 1 + `stats()` 2 + `chiefWake.revision` 1；sweep 0 SQL |
| `GET /bunny/task/inbox`（等待授权，1 个 pending 请求） | 14 | 8 | 777 | 多出 getTask/事件 latestSeq/过期查询/pending 投影；仍为同一 main_session_id 作用域 |
| `GET /bunny/state`（30 条主聊 + 1 条汇报 + active） | 33 | 61 | 6200（最小信封） | 1 条历史页读 + 1 条 steering 存在性读 + **30 条 `preview_messages` 逐条点查** + 1 条汇报 chiefReply 读；无变化也每次重做 |

虚拟 60 秒汇总（按 Flutter 实际请求节奏模拟，不含设备帧率/耗电换算）：

| 场景 | 请求次数 | SQL 语句 | 返回行 | 响应字节 |
|---|---:|---:|---:|---:|
| 60s 空闲（无活动 turn；inbox 按 4/8/16/16/16s 退避，6 次） | 6 | 43 | 18 | 1062 |
| 60s 等待授权（inbox 每 4s，16 次） | 16 | 209 | 128 | 12432 |
| 60s 持续输出（progress 171 + state 171 + inbox 16） | 358 | 5756 | 10479 | 1081797（≈1.03 MiB） |

`recall.sweep` 细项：
- `expiry=0`：首次 1 条 `SELECT archive,expiry,changed FROM bunny_history_rules WHERE id=1`，设 `nextSweep=now+1h`；1h 内再次调用 0 SQL。
- `expiry=7` 且无过期任务：4 SQL（rules 2 + tasks 列表 1 + names 1），不删除。
- `expiry=7` 且任务过期：首次 52 SQL / 27 行 / 44 次 `db.prepare`（`clearHistory` 内临时 prepare 与 sqlite_master 检查），删除该任务 1 条消息行；随后 1h 内再次调用 0 SQL。过期清理语义与退避保持正常。

### 1.2 候选修复对比（一次性副本 `candidate/bunny-task-reports.mjs`，补丁 `candidate/bunny-task-reports.patch`）

方向：**同作用域读合并**。`taskInbox()` 每轮都会调用 `taskReports.stats()`；基线在同一个 `main_session_id` 上先 `statsStmt`（COUNT + MAX visited）再 `pendingStmt`（COUNT pending）两条聚合 SQL；候选合并为一条 `SUM(CASE ...)` 聚合，字段 `{total, latestAtMs, pending}` 不变，路由与 `flushPending()` 不改。

| 指标 | 基线 | 候选 | 差值 |
|---|---:|---:|---:|
| taskInbox 空闲首轮 SQL | 8 | 7 | -1 |
| taskInbox 空闲稳定 SQL | 7 | 6 | -1（-14.3%） |
| taskInbox 等待授权 SQL | 14 | 13 | -1（-7.1%） |
| 60s 空闲 SQL | 43 | 37 | -6（=6 次轮询） |
| 60s 等待授权 SQL | 209 | 193 | -16（=16 次轮询） |
| 60s 持续输出 SQL | 5756 | 5740 | -16（state 5643 未变） |
| 各场景响应字节 | 1062 / 12432 / 1081797 | 相同 | 0 |
| taskInbox JSON 结果（空闲/等待） | 基线 | 逐字段深比较相同 | 0 |

保留语义验证（`phase3_compare.mjs` 断言）：
- 失败重试：首次 `postMessage` 失败后 pending 保留（stats pending=1），下轮 taskInbox 重试成功：`postCalls=2`、`onDelivered=1`、`annotate=1`、`recordOfficialReport=1`、stats total=1/pending=0；候选与基线完全一致。
- 过期：`expiry7ExpiredFirst` 仍删除过期任务消息（rows 1→0），`expiry7Fresh` 保留（rows 1），`expiry0` 不删除且 1h 内 0 SQL；候选与基线一致。
- 通知计数：`chiefWake.revision()` 返回 1，候选未改 `bunny-chief-wake.mjs`，结果一致。

### 1.3 UI 成本（真实 `BunnyHome` widget 测试，虚拟时间，主聊 30 条消息）

- 空闲等待审批 inbox 完全相同的响应连续 3 次（每 4s）：home context 重建 **0** 次，state/progress 调用 0，累计接收 2220 字节（约 740 字节/次，含 JSON 外壳），待审批卡保持可见。
- 持续输出 5 个 progress 步进（355ms 虚拟步进，state 同步返回相同 30 条消息）：progress 5 次、state 5 次、inbox 0 次，累计 13285 字节（约 2.66KB/步），home context 重建 **0** 次、消息列表 identity 复用 `true`（`_load(progressOnly)` 走 quiet 路径且尾页无变化）。未统计子级 ticker/语义树重建；该口径只说明 `BunnyHome` 顶层 rebuild 不是主要成本，主要成本在网络字节与 Node 侧 30 次 meta 点查。

## 2. 最小方案（建议合入顺序）

1. **先合候选同作用域读合并**（风险最低，1 文件 `bunny-task-reports.mjs`，补丁已通过 `git apply --check`）：
   - 将 `stats()` 的两条聚合查询改为一条 `COALESCE(SUM(CASE WHEN delivered_at_ms IS NOT NULL THEN 1 ELSE 0 END),0) AS total, COALESCE(MAX(CASE WHEN delivered_at_ms IS NOT NULL THEN delivered_at_ms END),0) AS latest_at_ms, COALESCE(SUM(CASE WHEN delivered_at_ms IS NULL THEN 1 ELSE 0 END),0) AS pending`。
   - 不改路由、不改 `flushPending`、`markDelivered`、`onDelivered`、`recordOfficialReport`、不改过期与 chiefWake。
   - 预期收益：每轮 inbox 少 1 条 SQL 与 1 次 `bunny_task_reports` pending 索引扫描；无响应字节变化。收益有限（持续输出场景 -0.28%），属于低风险止血，不要把它描述成解决 state 读放大。
2. **另开小任务处理真正的读放大**（建议但不在本次补丁内）：`bunny-preview.mjs` 的 `history()`/`hydrate()` 每次 state 对 30 条消息逐条 `SELECT meta FROM preview_messages WHERE id=?`（171 次 state/分钟 → 5130 次 meta 点查/分钟）。可在 `history()` 先按当前页消息 id 批量 `SELECT id, meta FROM preview_messages WHERE id IN (SELECT value FROM json_each(?))`，`hydrate` 接受预取 Map；必须保留 ask 过期/权限投影、taskReport 归属过滤与 files 投影，并加差异对比测试。先做影子对比（逐条 vs 批量 JSON 字节一致）再切流。
3. **修正阶段 2 反例（不属阶段 3 补丁）**：`ApprovalLedger` 与 `_attemptedGrants/_granting` 按 `(historyScope/historyEpoch, requestId)` 作用域键控或切号重置 + epoch 守卫；详见 `docs/research/v17-sync/CHECKPOINT-02.md`。

## 3. 回归反例（建议直接写成产品测试）

1. **stats 合并等价性**（无批处理、纯 SQL）：
   - 空表：`stats() == {total:0, latestAtMs:0, pending:0}`（注意 `SUM` 空集返回 NULL 必须 `COALESCE`）。
   - 2 条已投递（不同 delivered_at_ms）+1 条 pending：`total=2, latestAtMs=较晚值, pending=1`；把 pending 标记投递后 `total=3, latestAtMs=now, pending=0`。
   - 同一 `main_session_id` 之外插入其他 main 的报告，计数不受影响。
2. **失败重试与通知**（本探针 `retrySuite` 可作蓝本）：
   - 第一次 `postMessage` 抛错 → `flushPending()` 返回 failed=1，行仍 pending；第二次 taskInbox → delivered=1，`onDelivered` 恰 1 次、`annotateMessage` 1 次、`recordOfficialReport` 1 次、`postMessage` 共 2 次，无重复消息。
   - 已投递报告再 `flushPending()` 不重复调用 `postMessage`。
3. **过期/退避不被候选破坏**（`sweepSuite`）：
   - `expiry=0`：首次 sweep 仅 1 条 rules 查询并设置 1h 退避；1h 内第二/第三十次 sweep 0 SQL。
   - `expiry=7` 过期 completed 任务被清理、未过期任务保留、`busy()=true` 时 sweep 直接返回且不推进 nextSweep（本轮未单测 busy 变体，建议补）。
   - `clearHistory` 失败（如 `version_conflict`）时 `nextSweep` 不推进，下一个 4s 轮询会重试。
4. **响应字节与字段顺序**：同一 fixture 下基线/候选 `JSON.stringify(taskInbox())` 完全相等（`phase3_compare.mjs` 已断言）。
5. **当前未覆盖/未验证**：
   - 未在 ARM64 真机跑完整 preview/Flutter；Node 探针为宿主机 Windows + `node:sqlite` 内存库，state 路由为复刻层且未计 toolCatalog/settings 查询，不能把 171 次 state 直接换算真机 CPU/省电。
   - 未测真实 `bunny-main-steering` 有数据时的 IN 查询行数；未测 `schedules.runForReport`/`permissions.get` 等 hydrate 分支。
   - 未修改产品源码、锁文件、上游 pin 或 CI。

## 4. 最短真机操作（若需升级为设备结论）

1. 在 ARM64 Android 设备安装同基线 debug/profile 包，使用合成账号配置（不调用付费模型）。
2. 本机 `node tooling/android-node-probe/...` 启动 preview 后抓取 `/bunny/task/inbox` 与 `/bunny/state` 的 `dumpsys`/日志计数（或临时在 preview 加计数器），跑 60s 空闲、等待授权、持续输出各一轮。
3. 用 `adb shell dumpsys gfxinfo`/Macrobenchmark 取真实帧耗时；仅在真机结果上报告帧率/省电，不换算本报告的宿主机计数。
