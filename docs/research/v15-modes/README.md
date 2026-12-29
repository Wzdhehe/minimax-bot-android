# V15 MCode04 · 官方权限模式与派工矩阵（qa/v15-modes）

本目录是独立 QA 分支 `qa/v15-modes` 的 V15 MCode04 交付物。首轮在 V14 固定基线
`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（tree
`c85bf86b74d37ea5595a85c67500aeea2f1d77e2`）上完成；V15 集成 SHA 尚未收到，
复测入口与分目录约定见 `05-V15-RETEST-PLAN.md`。

## 文档索引

| 文件 | 内容 |
| --- | --- |
| `00-REPORT.md` | 中文主报告：SHA、环境、命令、PASS/FAIL/BLOCKED/NOT_RUN、关键结论、风险、接线点 |
| `01-OFFICIAL-REFERENCE.md` | 官方只读实证：`@83d6ef82` 四份参考文件逐段结论与行号 |
| `02-MODE-MATRIX.md` | 逐行权限模式与派工矩阵：全局/follow/默认/自动/完全访问 × 主聊/任务/子 Agent，allow/ask/deny 与审批次数 |
| `03-CASES.md` | 284 项用例分组、关键事件时间线、复现、期望与实测 |
| `04-RISKS-WIRING.md` | 风险/观察清单与主控接线点（A 调度引导 / B 审批回执 / C 浏览器会话） |
| `05-V15-RETEST-PLAN.md` | 收到 V15 SHA 后的同夹具复测与分目录留存步骤 |
| `evidence/results.json` | 机器可读全量结果（284 用例、矩阵、meta、gaps） |
| `evidence/SUMMARY.md` | 首轮摘要（由运行器生成） |
| `evidence/SHA256SUMS` | 本目录证据与文档校验和 |

## 工具位置

- 主运行器：`dsh-go/tooling/bunny-reliability/v15-modes/run.mjs`
- 夹具库：`dsh-go/tooling/bunny-reliability/v15-modes/lib/fixtures.mjs`
- 既有回归复用：`dsh-go/tooling/bunny-reliability/helpers/task-world.mjs`、`permission-cards.mjs`

## 复跑命令

```bash
cd <被测工作树>
node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root <被测工作树> \
  --out <被测工作树>/docs/research/v15-modes/evidence/results.json
```

V15 复测追加 `--expect-head <V15_SHA>` 并输出到 `docs/research/v15-modes/v15/`，
首轮基线结果保留在 `docs/research/v15-modes/evidence/`。

## 首轮结果

```json
{"PASS":276,"FAIL":0,"BLOCKED":5,"NOT_RUN":3,"total":284}
```

P0/P1 缺陷：0。BLOCKED 全部因沙箱缺少 Android/Flutter/Kotlin 工具链与真机；
NOT_RUN 为切号运行时、PTC 嵌套动态执行、V15 复测。
