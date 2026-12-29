# V15 MCode05 · 多会话审批竞态与重复执行（qa/v15-races）

本目录是独立 QA 分支 `qa/v15-races` 的 V15 MCode05 交付物。首轮在 V14 固定基线
`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（tree
`c85bf86b74d37ea5595a85c67500aeea2f1d77e2`）上完成；V15 集成 SHA 尚未收到，
复测入口与分目录约定见 `05-V15-RETEST-PLAN.md`。

## 文档索引

| 文件 | 内容 |
| --- | --- |
| `00-REPORT.md` | 中文主报告：基线/被测 SHA、环境、可复制命令、PASS/FAIL/BLOCKED/NOT_RUN、关键结论、性能与缺口 |
| `01-OFFICIAL-REFERENCE.md` | 官方只读实证：`MiniMax-AI/minimax-code @ 83d6ef82` 四份参考文件与官方/Android/产品要求分层 |
| `02-REQUEST-LIFECYCLE.md` | Android ARM64 `BUNNY_PREVIEW=true` 实际审批调用路径、requestId 状态机、归属与 UI 回执 |
| `03-CASES.md` | 64 项用例全量结果、关键事件时间线、复现、期望与实测 |
| `04-DEFECTS-RISKS-WIRING.md` | 缺陷/观察/风险与主控接线点（A 调度引导 / B 审批回执 / C 浏览器会话 / Flutter 整合） |
| `05-V15-RETEST-PLAN.md` | 收到 V15 SHA 后的同夹具复测与分目录留存步骤 |
| `evidence/results.json` | 机器可读全量结果（`meta`、`summary`、`defects`、`observations`、`bench`、`cases[64]`、`gaps`） |
| `evidence/SUMMARY.md` | 首轮摘要（由运行器生成） |
| `evidence/SHA256SUMS` | 本目录文档与证据校验和 |

## 工具位置

- 主运行器：`dsh-go/tooling/bunny-reliability/v15-races/run.mjs`
- 夹具库：`dsh-go/tooling/bunny-reliability/v15-races/lib/fixtures.mjs`
- 仅新增上述工具目录与 `docs/research/v15-races/`；未修改产品源码、既有测试、构建配置或锁文件。

## 复跑命令

```bash
cd /workspace/v15/races
NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v15-races/run.mjs \
  --root /workspace/v15/races \
  --out /workspace/v15/races/docs/research/v15-races/evidence/results.json
```

若被测工作树缺少 `re2js` 依赖，须先提供只读本地依赖（本沙箱使用软链，未提交）：

```bash
ln -s /workspace/v14/soak/dsh-go/tooling/mobile-runtime-bundle/node_modules \
  <被测树>/dsh-go/tooling/mobile-runtime-bundle/node_modules
ln -s /workspace/v14/soak/dsh-go/tooling/bunny-plugins/node_modules \
  <被测树>/dsh-go/tooling/bunny-plugins/node_modules
```

运行器支持 `--root` 指向独立被测工作树；V15 复测追加 `--expect-head <V15_SHA>`，
结果放 `docs/research/v15-races/v15/`，不覆盖基线 `evidence/`。

## 首轮结果

```json
{"PASS":57,"FAIL":2,"BLOCKED":2,"NOT_RUN":3,"total":64}
```

- P0/P1 缺陷：0。
- P2 缺陷：1 项 `DEF-V15R-01`（任务取消未结算权限存储，对应 2 个 FAIL 红测）。
- P3 观察：2 项 `OBS-V15R-02`、`OBS-V15R-03`。
- BLOCKED：2 项（缺少 Android/Flutter/Kotlin 工具链与真机）。
- NOT_RUN：3 项（真实账号切换运行时、官方 TypeScript 运行时、V15 集成复测）。
