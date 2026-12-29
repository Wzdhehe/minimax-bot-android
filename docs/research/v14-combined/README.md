# V14 联合候选独立复验（qa/v14-combined）

- 固定基线：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 被测版本：`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`
- 验收分支：`qa/v14-combined`（独立工作树 `/workspace/v14/combined`）
- 只新增：`docs/research/v14-combined/` 与 `dsh-go/tooling/bunny-reliability/v14-combined/`；不改产品源码、老测试/断言、pin、签名、CI、依赖锁或发布 APK；不建 PR、不合并联合分支。

## 文档索引

| 文件 | 内容 |
| --- | --- |
| [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md) | 执行摘要、结论、缺陷与建议、最短复现入口 |
| [01-BASELINE-ENVIRONMENT-SCOPE.md](01-BASELINE-ENVIRONMENT-SCOPE.md) | 基线/被测 SHA、祖先、diff、工具链、插件构建 SHA |
| [02-SCENARIO-STATUS.md](02-SCENARIO-STATUS.md) | 每个场景按通过/失败/未测/阻塞总表 |
| [03-QA-DELIVERABLES-COLLECTED.md](03-QA-DELIVERABLES-COLLECTED.md) | 8 个 QA 分支的交付物收集与缺失清单 |
| [04-ACTIVITY-APPROVAL.md](04-ACTIVITY-APPROVAL.md) | 当前动作/审批前后/拒绝/失败/乱序/停止/进度发布 |
| [05-REFRESH-DISPLAY.md](05-REFRESH-DISPLAY.md) | 高刷模型、原版与适配 display QA |
| [06-NOTIFY-WAKE.md](06-NOTIFY-WAKE.md) | 通知 0/1/64/256 SQL、过期/隔离/缺行/即时、send_to_user vs SSE |
| [07-TRANSPORT-CONNECTION.md](07-TRANSPORT-CONNECTION.md) | FD 并发、sweep 重试、遗留 DEF-V14T-01 |
| [08-UBUNTU-GUEST.md](08-UBUNTU-GUEST.md) | 禁用开关、旧审批、Gate/Node、D0–D11 状态 |
| [09-PHONE.md](09-PHONE.md) | PhoneTicker 需求驱动、原版/适配对照、JVM 夹具 |
| [10-MCODE8-STORE.md](10-MCODE8-STORE.md) | MCode8 t01–t03、store 归因、memfs 根因 |
| [11-SOAK-90MIN.md](11-SOAK-90MIN.md) | V14 92 分钟三臂真实墙钟长稳 |
| [12-V12-RERUN.md](12-V12-RERUN.md) | V12 可用测试复跑与旧断言语义变化 |
| [13-DEFECTS-OBSERVATIONS.md](13-DEFECTS-OBSERVATIONS.md) | 缺陷/观察、行号、复现、期望实测、最小用例 |
| [14-UNTESTED-BLOCKED.md](14-UNTESTED-BLOCKED.md) | 未测/阻塞清单（不计通过） |
| [15-RECOMMENDATION-MAIN-WIRING.md](15-RECOMMENDATION-MAIN-WIRING.md) | 是否可进真机验收与主控接线要求 |
| [16-REPRODUCE-EVIDENCE.md](16-REPRODUCE-EVIDENCE.md) | 复跑命令、证据索引、核验 |

## 可复跑工具

`dsh-go/tooling/bunny-reliability/v14-combined/`：

- `run-all.mjs`：一键运行本组全部探针（详见该目录 `README.md`）。
- `tests/`：activity、notify-wake、refresh、transport-adaptation、store-attribution、memfs-rm-witness，以及原版/适配 phone 与 display QA 副本。
- `tools/soak-analyze.mjs`：v14-soak 三臂结果汇总。
- `repro/DEF-V14C-001.md`：memfs 最小失败用例。
- `evidence/`：原始脱敏统计与 `SHA256SUMS`、`INDEX.md`。
