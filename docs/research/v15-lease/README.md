# V15 Lease QA（`qa/v15-lease`）

本目录记录 Bunny Android 浏览器租约、排队与生命周期独立 QA 的首轮（固定 V14 基线）成果。

- 仓库：`Wzdhehe/minimax-bot-android`
- 分支：`qa/v15-lease`
- 独立工作树：`/workspace/v15/lease`
- 固定 V14 对照：`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`
- 官方只读参考：`MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`
- 首轮被测 SHA：`f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（同固定基线）
- V15 集成 SHA：尚未提供，复测项为 `NOT_RUN`

## 目录

- `00-REPORT.md`：主报告（SHA、结果、风险、主控接线点、复现命令）
- `01-OFFICIAL-REFERENCE.md`：官方 / Android 适配 / 产品要求三层对照
- `02-SCENARIO-MATRIX.md`：S01–S21、B01–B04、N01 场景矩阵与断言汇总
- `03-DEFECTS.md`：缺陷、最短复现、事件时间线、期望与实测、修复方向
- `04-RISKS-WIRING.md`：风险清单、主控接线点与 A/B/C/主控协作边界
- `05-V15-RETEST-PLAN.md`：收到 V15 集成 SHA 后的同夹具复测步骤
- `CHECKPOINT.json`：机器可读检查点
- `evidence/results.json`、`evidence/SUMMARY.md`、`evidence/SHA256SUMS`：本轮基线证据

## 首轮结果

- 场景：21 个可执行场景 + 4 个 `BLOCKED` + 1 个 `NOT_RUN`（total 26）
- 状态：`PASS=19 / FAIL=2 / BLOCKED=4 / NOT_RUN=1`
- 断言：200 项检查，197 项满足；3 项失败断言全部是缺陷复现的预期不符项（S04 两项指向 DEF-V15L-01，S19 一项指向 DEF-V15L-02）；非预期失败 0
- 源码锚点：`59 / 59 OK`
- 缺陷：`DEF-V15L-01`（P2，无预览槽/路由覆盖时命令 12 秒超时并保留隐藏租约）、`DEF-V15L-02`（P2，取消后未消费授权占用 30 秒）；无 P0/P1
- 工具目录：`dsh-go/tooling/bunny-reliability/v15-lease/`

## 复现

```bash
cd /workspace/v15/lease
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs \
  --root /workspace/v15/lease \
  --out docs/research/v15-lease/evidence \
  --label v14-baseline --expect baseline
cd docs/research/v15-lease/evidence && sha256sum -c SHA256SUMS
```

本环境为 Linux Debian 12 amd64 云沙箱（Node v22.19.0），无 Java/Kotlin/Flutter/Android SDK/设备；Kotlin 编译、Flutter Widget、真机 WebView/Activity/锁屏/渲染进程与既有 Node 浏览器套件均为 `BLOCKED`。本地模型由源码派生并配合 59 条源码锚点检查，不能替代真机验证，也不能证明 WebView 真机可持续运行。

V15 复测方式见 `05-V15-RETEST-PLAN.md`；首轮不得以 V14 结果冒充 V15 结果。
