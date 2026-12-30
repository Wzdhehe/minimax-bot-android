# V17 慢响应、状态同步与后台审批 · HANDOFF

- 仓库：`https://github.com/Wzdhehe/minimax-bot-android.git`
- 基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`
- 工作区：`D:\Bunny-V17\MCode01`；分支：`qa/v17-sync`（跟踪 `origin/qa/v17-sync`）
- 允许目录：`docs/research/v17-sync/`、`dsh-go/tooling/bunny-reliability/v17-sync/`（未改产品源码、旧断言、锁文件、l10n、上游 pin、CI、签名或联合分支）

## 当前状态

| 阶段 | 状态 | 证据 |
|---|---|---|
| 1. 真实 BunnyClient 慢服务 + BunnyHome/TaskDetail 虚拟时间 | 完成并已提交 `7b5a2e7c81d7ca54fb78796971dbaef21777109e` | `CHECKPOINT-01.md`、`raw/phase1-client-long.log`、`phase1-home.log`、`phase1-task-detail.log` |
| 2. 审批同步/焦点/归属/切号/过期/完全访问/手动接管/本机文件/`_progressPace` | 完成，测试全过（6+6+2） | `CHECKPOINT-02.md`、`raw/phase2-approval-sync.log`、`phase2-approval-matrix.log`、`phase2-local-progress.log` |
| 3. Node 无变化读 DB/字节/UI 成本/候选修复对比 | 实现与功能验证完成；5 次重复（warmup=1, seed=1717）基线/候选对比见 `raw/phase3-*.json`，`phase3-compare.json` 41 项断言全过（详见 CHECKPOINT-03） | `CHECKPOINT-03.md`、`CODEX-A-MINIMAL-PROPOSAL.md`、`raw/phase3-baseline.json`、`phase3-candidate.json`、`phase3-compare.json`、`phase3-ui-cost.log` |
| 统一离线复测入口（`--root`） | `run.mjs` / `run-locked.ps1` 已完成，语法校验通过 | `dsh-go/tooling/bunny-reliability/v17-sync/run.mjs`、`run-locked.ps1` |

## 复跑命令

```powershell
# 统一入口；--root 可为 dsh-go 或其上级仓库根
pwsh -NoProfile -File D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode01/dsh-go -Out D:/Bunny-V17/tmp/v17-run -Phase all -Repeats 5 -Warmup 1 -Variant both

# 仅阶段3 Node 探针（需持有 Local\BunnyV17Bench）
node D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs `
  --root D:/Bunny-V17/MCode01/dsh-go --repeats 5 --warmup 1 --seed 1717 --variant baseline --out <baseline.json>
node D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/phase3_probe.mjs `
  --root D:/Bunny-V17/MCode01/dsh-go --repeats 5 --warmup 1 --seed 1717 --variant candidate --out <candidate.json>
node D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/phase3_compare.mjs <baseline.json> <candidate.json> --out <compare.json>
```

环境：Windows x64；Flutter 3.47.9 / Dart 3.13.7（`D:/toolchains/flutter/bin/flutter.bat`）；Node v24.14.0；`PUB_CACHE=D:/android-setup/pub-cache`；`DSH_TEST_FONT_DIR=D:/toolchains/test-fonts`；临时目录 `D:/Bunny-V17/tmp`。

锁说明：运行窗口内 `Local\BunnyV17Bench` 被另一组 `v17-runtime --phase soak --soak-ms 1800000` 持续占用（探针执行时二次探测 `LOCK_HELD_DURING_PROBE=True`）；阶段 2 功能测试与阶段 3 的 5 次重复确定性计数探针按“轻量功能复现可并行”执行，未等待/抢占共享锁（阶段 3 基线与候选两组 5+1 次重复合计 1.05s）。阶段 3 结论只使用 SQL 语句/行数/JSON 字节，未使用 `durationMs`。需要严格锁内重跑时使用 `run-locked.ps1`，锁忙会返回 `LOCK_BUSY`/退出 2。

## 三项最重要发现（详见 CHECKPOINT-02/03 与提案）

1. **跨账号同 requestId 被进程全局审批账本隐藏（首个可复现反例）**：`v17-s2-11` 在真实组件上复现——账号 A 关闭 `v17p2-reused-id` 后切到 B（bypass），B 的同 id 请求卡/恢复按钮/气泡均不可见，且自动派发只执行对照 id。需按 `(historyScope/historyEpoch, requestId)` 作用域化 `ApprovalLedger` 与 `_attemptedGrants/_granting`（详见 CHECKPOINT-02）。
2. **Node 读放大集中在 `state()` hydrate 的逐消息 meta 点查**：30 条主聊消息时每次 state 33 SQL（其中 30 次 `preview_messages` 点查）；持续输出场景 171 次 state/60s 占 5643/5756 SQL，响应字节累计 1.03MiB/虚拟分钟；progress 路由 0 SQL，空闲 inbox 稳定 7 SQL/177B，`recall.sweep` 在 `expiry=0` 首次 1 SQL 后 1h 内 0 SQL。
3. **低风险同作用域读合并候选已验证**：`taskReports.stats()` 两条聚合 SQL 合并为一条后，空闲 inbox 7→6 SQL、等待授权 14→13、60s 场景分别 -6/-16/-16 SQL，响应字节与结果完全一致；失败重试（postCalls=2、onDelivered=1）、过期清理（删过期留未过期）与 chiefWake 计数不变。

## 次日接续（若继续）

- 把 `CODEX-A-MINIMAL-PROPOSAL.md` 中 `stats()` 一行 SQL 合并与回归反例交给产品分支；`state()` 批量 meta 预取需另开任务并做影子等价对比。
- 阶段 2 反例修复按作用域键控账本后，将 `approval_matrix_test.dart` 的 `v17-s2-11` 改为期望通过（当前期望仍记录缺陷行为）。
- 真机 ARM64 验证最短步骤见 `CODEX-A-MINIMAL-PROPOSAL.md` 第 4 节；本轮未测真实设备帧率/耗电、真实模型。

## 未做/边界

- 未在真机 Android 上启动完整 preview（Windows 缺 `re2js` 与 native fd 夹具）；Node state 路由为按源码重放的复刻层，toolCatalog/settings 读未计入（下界）。
- 未改产品源码；未运行全量既有测试套件；未调用付费模型/生产账号；未读取真实私密聊天。
- `phase3_probe.mjs` 的 durationMs 受宿主机调度影响，报告中不用于结论；统计结论只使用 SQL 语句/行数/JSON 字节等确定性计数与 5 次重复的 min/median/max 记录。
