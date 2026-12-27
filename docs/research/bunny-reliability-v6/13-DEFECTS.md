# 13 · 缺陷清单（DEF）

> 集成说明：本报告记录 3eb06818a 的历史结果。DEF-V6-001 已在后续集成中修复，S5-14 已改为验证普通读取和过期写入不改变修订号。原长时间测试未覆盖后续性能采样改动。
- 日期：2026-12-27 UTC；基线 `3eb06818ad3389ccb59612d82917d8f9d478d97d`
- 统计：**已确认缺陷 1 项**（P0=0，P1=0，P2=0，P3=1）；另列 3 项非缺陷观察项（OBS）与 3 项已排除项。
- 证据等级：DEF-V6-001 为 `EXECUTED_MOBILE`（真实产品模块 + `node --test` 100% 复现）。
- 机器可读：`defects.json`。

## DEF-V6-001 · 带 scope 的项目简报普通 `read()` 仍推进内容修订号（残余幻影修订）

| 字段 | 内容 |
|---|---|
| ID | `DEF-V6-001` |
| 严重度 | **P3**（低） |
| 状态 | **CONFIRMED**（已复现，未修复；本轮按约束不改产品源码） |
| 证据等级 | `EXECUTED_MOBILE` |
| 文件 | `dsh-go/runtime/minimax-bot-host/bunny-briefs.mjs` |
| 行号 | `:103-111`（`store`：`revision = current.revision + 1`）、`:129-134`（`read` 为 6 个分栏补齐追踪状态）、`:149-151`（`priorState !== JSON.stringify(state)` 触发 `store`）、`:163-165`（`write` 先 `read(id)` 再比较 `patch.revision`）、`:167-175`（`write` 仅记录变化分栏状态） |
| 关键函数 | `createBriefs(db, now)` 内的 `read(id, refresh?)`、`write(id, patch)`、`store(record)`、`stateOf` 逻辑 |
| 触发条件 | 1) 简报带 `scope`；2) 先 `write` 一次（revision=1，追踪状态只记变化分栏）；3) 再普通 `read(id)`（无内容变化）→ 补齐其余分栏追踪键 → 判定状态变化 → `store()` → revision 变为 2；或 4) 用旧 revision（如 0）调用 `write` → 抛 `version_conflict` 之前已经把存储从 rev 1 推到 rev 2。 |
| 复现步骤 | 见下 §复现；测试用例 `S5-14` |
| 实际行为 | 普通 `read(id)` 返回 `revision: 2`，但简报内容与之前完全一致；用过期 revision 的 `write` 抛 `version_conflict` 后存储的 revision 也已从 1 变成 2（副作用发生在失败前）。 |
| 预期行为 | `read()` 不改变内容修订号（或追踪状态与内容版本解耦，不因补齐内部追踪键而推进 revision）；失败的 `write` 不应改动存储的 revision；“避免幻影简报修订”的修复（提交 `00b92664`）应覆盖该残余路径。 |
| 复现次数 | **100%**（S5-14 每次运行均复现；两个探针脚本一致） |
| 影响 | 仅影响乐观并发语义与修订号可读性：并发/顺序写入方可能收到无谓的 `version_conflict`，UI/日志中的 revision 与真实内容变更不一一对应。**无数据丢失、无越权、无安全影响。** |
| 证据文件 | `dsh-go/tooling/bunny-reliability/v6/tests/s5-v5-regression.test.mjs`（S5-14）；`/workspace/review/v6-runs/tmp/probe-briefs.mjs`、`probe-briefs2.mjs`；运行日志 `/workspace/review/v6-runs/logs/s5.log` |
| 修复建议 | 1) `read(id)` 只在“可见内容/用户状态真的变化”时 `store`；若只是补齐追踪状态，则单独持久化追踪状态而不增加内容 revision（或让首次 `write` 一次写全 6 个分栏追踪状态）；2) `write(id, patch)` 在比较 `patch.revision` 前调用不落盘的读取（例如 `read(id, { persist: false })`）或先校验再刷新；3) 保证一次 `store` 写入全部分栏状态，消除“只记录变化分栏”导致的后续补齐触发。 |
| 负责人 | bunny 主机运行时维护者（`dsh-go/runtime/minimax-bot-host/bunny-briefs.mjs`） |
| 回归测试建议 | 保留并收紧 S5-14：①写后普通 `read` 两次 revision 不变；②过期 revision 的 `write` 抛 `version_conflict` 且存储 revision 不变；③补齐 6 分栏追踪状态不产生内容版本推进；④跨重启重开 DB 后 revision 稳定。 |
| 证据等级 | `EXECUTED_MOBILE` |

### 复现（确定性）

```bash
cd /workspace/review/repo-v6/dsh-go/tooling/bunny-reliability/v6
V6_RUNS=/workspace/review/v6-runs node --test --test-reporter=spec --test-concurrency=1 tests/s5-v5-regression.test.mjs
# S5-14 通过 = 该缺陷的当前行为被锁定（写入后 read → revision+1）；观察已记录的两个探针输出：
# node /workspace/review/v6-runs/tmp/probe-briefs.mjs
# node /workspace/review/v6-runs/tmp/probe-briefs2.mjs
```

行为序列（S5-14 的核心断言）：
1. `createBriefs(db, now)`，对 space `space-1` 首次 `write`（带 sections）→ `revision = 1`。
2. 普通 `read('space-1')` → 返回 `revision = 2`，内容未变。
3. 用 revision 0 再 `write` → 抛 `version_conflict`；随后 `read` 显示存储 revision 已被推进到 2。

## 观察项（非缺陷，不计入缺陷统计）

### OBS-V6-01 · 恢复路径不记录中断来源
- `bunny-permissions.mjs` 的 `recoverInterrupted()` 仅把 `claimed` 行置为 `completed/needs_review`，`result_json` 为 `null`；`result` 无法区分“进程重启中断 / 轮次取消中断（`turn_interrupted`）/ 提交失败（`submit_failed`）”。
- 动态证据：S4-07 断言 `rec.result === null`；`markUncertain` 在取消/提交失败时写 reason（S4-06 断言 `turn_interrupted`）。
- 建议：为 `recoverInterrupted` 写入封闭原因码（如 `restart`），与 `markUncertain` 的 reason 统一词表；仅保留枚举，不写自由文本。

### OBS-V6-02 · 定时任务重启后的 unknown 通知需按 job 去重
- `bunny-schedules.mjs` 重启对未确认的 `unknown` 每次重建同一 id 的通知（`scheduleUnknown`/`jobId`）；S1-03 断言同 id 通知存在。通知层需按 id 去重，避免重复提醒。
- 非缺陷：测试已验证通知 id 稳定、可去重。

### OBS-V6-03 · Android 端恢复路径仅静态
- `BunnyBackground.kt:27-98`（Alarm + WorkManager 15 min 周期）、`BunnyWakeWorker.kt`、`BotRuntimeService.kt:67-75` 的进程死亡后拉起路径未在真机验证（`BLOCKED`/`UNKNOWN`）；见 `15-DEVICE-ACCEPTANCE.md`。

## 已排除项（避免误报）

1. **“RSS 首末差即泄漏”**：Soak 中识别出夹具内存（`askStrings`）、SQLite 页缓存增长与 Node/GC 行为，未据此作为缺陷；详见 `04-MEMORY-LEAK.md`。
2. **NAS autocommit ≈ 50 ms 的删除/认领延迟**：与产品无关的挂载盘 fsync 成本；同环境对照（事务内 0.02 ms vs autocommit 55 ms）已排除。
3. **诊断错误码落入 `unknown` 的白名单缺口**：属于诊断质量缺口而非功能缺陷，列入 `12-DIAGNOSTICS-GAP.md` 与 `14-DEVELOPMENT-TASKS.md` 的 P1 任务，不在缺陷表计数。

## 与前一版审查的关系

- V5/V4 已修复项（`DEF-R1-01`、`DEF-R4-01`、V4 浏览器策略等）在基线中已包含，本轮回归通过（见 `09-V5-REGRESSION.md`）；未重新登记。
- 本轮未发现 P0–P2 新缺陷；未修改任何产品源码。
