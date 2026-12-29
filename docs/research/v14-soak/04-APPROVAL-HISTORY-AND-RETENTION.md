# 04 审批历史、保留期、限量清理与重启恢复

## V13 基线结论（本轮实测）

V13 基线 `20d96ca6` 的持久化审批表 `preview_permission_requests` 建表与语句位于
`dsh-go/tooling/android-node-probe/bunny-permissions.mjs:53-92`；对外只返回
`get/create/claim/revoke/finish/markUncertain/recoverInterrupted`（同文件 `:196`），
没有任何按保留期/限量删除或归档的语句或 API。Preview 启动只调用
`permissions.recoverInterrupted(now())`（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:541-542`）；
维护任务 `bunny-maintenance.mjs` 只清理记忆候选/复核与任务扫描（如 `:136-148`），不触碰审批表。
因此 **V12 记录的 OBS-01（权限请求表无自动清理，P3 遗留观察）在 V13 仍存在**，不属于 V13 新增
回归，但会随审批次数无限增长，且与本轮 V14“审批历史”目标直接相关。

### 已检查的状态语义（t01/t02 夹具覆盖）

| 状态/结果 | 写入路径 | V13 行为 |
| --- | --- | --- |
| `pending`（进行中/待决定） | `create` | 保留；到期后 `claim` 先置 `completed/expired` 再报 `permission_expired`（`bunny-permissions.mjs:159-162,145-173`） |
| `claimed`（进行中/已放行） | `claim allow` | 只能一次性认领；重启后 `recoverInterrupted` 转 `completed/needs_review`（`:190-194`） |
| `completed/executed|failed|queue_cancelled|queue_expired` | `finish` | 终态；`finish` 只允许 claimed+allow，重复调用返回 false |
| `completed/denied` | `claim deny` | 终态；之后 `finish` 返回 false |
| `completed/expired` | 迟到 `claim` | 无 decision；`projectPermissionAsk` 映射为 skipped |
| `completed/needs_review` | `markUncertain` / `recoverInterrupted` | 保留供人工复核；不允许再 `finish` |

### 本轮独立用例结果

- `tests/t01-approval-states.mjs`：**PASS 2/2**（Node 24.22.3；Node 22.19 也通过）。
  覆盖全部状态、重复 create 幂等/冲突、重复 claim 拒绝、finish/recover 幂等、
  receipt 最小字段（`requestId/accepted/decision/outcome`，无 params/result/source）、
  DB 关闭重开后 pending/claimed/executed 保留与唯一一次恢复。
- `tests/t02-approval-retention.mjs`：**FAIL 4/4（基线缺口，不计为通过）**，失败原因均为
  `retention_api_missing`：
  1. 保留期：45 天前 completed 行应删除、近期 completed 保留、needs_review 保留，且
     `retentionMs=365d` 时 45 天行保留、30d 时删除；
  2. 限量清理：`limit=3` 每次删除不超过 3 条，多轮清完 12 条历史终态行，且不得删除
     needs_review、近期 pending、近期 claimed、近期 completed；过期 pending 不得继续
     以活动 pending 残留；
  3. 幂等：连续清理第二次/第三次删除 0 条且保留行逐字段不变；
  4. 重启恢复：关闭/重开 DB 后 `recoverInterrupted` 把中断 claimed 转为 needs_review
     （保留），旧 executed 被清理，重复恢复/清理幂等，再次重开状态一致。

### 对 V14 的验收契约（t02 断言）

V14 实现应提供可被 `lib/retention.mjs` 发现的清理 API，并满足：

1. **保留期**：按调用提供或模块固定的保留期（默认 30 天量级）删除过期终态行；近期行不删；
   `needs_review` 不自动删除；pending/claimed 等进行中行不删。
2. **过期记录**：超过 TTL 仍 pending 的记录应被置 expired/清理，不能继续以活动 pending 堆积。
3. **限量清理**：单次删除有上限（参数/常量），积压需多次调用分批清完，避免一次长事务。
4. **幂等**：重复调用不报错、不重复计数、不修改保留行。
5. **重启恢复**：先 `recoverInterrupted`（claimed→needs_review）再清理；回收的 needs_review
   仍被保留；关闭重开后再调用结果一致。
6. **计数结果**：返回 number 或含 `deleted/removed/count/changes/pruned` 字段的对象，便于
   测试与运行状态核对。

`lib/retention.mjs` 当前已兼容常见命名（prune/cleanup/sweep/trim/retain/purge/compact）与
`{nowMs, now, retentionMs, limit, olderThanMs, cutoffMs}` 选项对象；收到 V14 集成 SHA 后按
实际签名固定适配并复跑同一断言。

## Soak 中审批历史与夹具清理的观察

见 03-SOAK.md（2026-12-29 92 分钟真实墙钟实测）：V13 `bounded` 臂必须依赖夹具侧每 50 轮限额删除
（总 `fixturePruned=81,778`、830 次调用，`productPruned=0`）才能把已终态历史行控制住；
最终仍保留 864 行，其中 `needs_review=842` 行按设计保留、`pending=14` 行（每段遗留 2 行，
产品 `recoverInterrupted` 不处理 pending）、`claimed=2`、零散 completed=6，最大瞬时 935 行。
`no-cleanup` 臂绝不删任何产品审批行：最终 82,816 行（needs_review=844、pending=14、claimed=2，
其余为 completed 终态），SQLite 主库 30.926 MiB；`empty` 臂 0 行、DB 0.012 MiB。

该实测把“产品保留期/清理缺失”与“夹具主动清理”分开计数：不把夹具每 50 轮删行算作产品行为，
也不把行数增长误判为内存泄漏（同机同夹具 GC 前后 external/arrayBuffers 保持稳定，见 06）。
V14 实现清理 API 后，bounded 臂应转为 `productPruned>0`、`fixturePruned=0`，且 needs_review 保留。
