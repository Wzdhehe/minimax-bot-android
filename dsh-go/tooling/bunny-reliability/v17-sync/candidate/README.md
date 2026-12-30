# V17 阶段 3 候选修复（一次性副本，不改产品）

- 文件：`bunny-task-reports.mjs` —— 基线 `dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs` 的完整副本，仅应用 `bunny-task-reports.patch`。
- 方向：**同作用域读合并**。`taskInbox()` 每轮轮询都会调用 `taskReports.stats()`，基线用两条独立 SQL（`statsStmt` 统计已投递 total/latest，`pendingStmt` 统计 pending 数量）扫描同一张 `bunny_task_reports` 同一 `main_session_id` 作用域。候选把这两次聚合读合并为一条 `SUM(CASE ...)` 查询，返回字段 `{total, latestAtMs, pending}` 完全不变。
- 保留语义：`flushPending()` 的 listPending 查询、失败保持 pending 下轮重试、`postMessage` 失败不标 delivered、`annotateMessage/markDelivered/onDelivered/recordOfficialReport` 的顺序与次数均未改动；`recall.sweep()` 的过期清理与 1h 退避、`chiefWake.revision()` 通知计数均未改动。
- 对比方法：
  ```powershell
  node dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs --root dsh-go --repeats 5 --warmup 1 --variant baseline --out <baseline.json>
  node dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs --root dsh-go --repeats 5 --warmup 1 --variant candidate --out <candidate.json>
  node dsh-go/tooling/bunny-reliability/v17-sync/phase3_compare.mjs <baseline.json> <candidate.json> --out <compare.json>
  ```
- 还原：该目录只被 `phase3_probe.mjs --variant candidate` 读取；删除 `candidate/` 或把 `.patch` 反向应用到 `dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs` 即可还原（本轮未修改产品源文件）。
- 局限：只减少每轮 1 条聚合 SQL/1 次 pending 索引扫描；更大的读放大在 preview `state()`（每条消息一次 `preview_messages` 点查，`continuousOutput60s` 中 171 次 state 占 5643/5756 条 SQL），本候选刻意不改那条路由，避免牵动 hydrate 过期/权限投影。
