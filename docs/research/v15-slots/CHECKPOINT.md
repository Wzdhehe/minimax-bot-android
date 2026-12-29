# V15 Slots QA · 检查点

- 状态：**首轮 V14 基线交付完成，等待 V15 被测 SHA**。
- 仓库：`Wzdhehe/minimax-bot-android`；分支：`qa/v15-slots`；工作树：`/workspace/v15/slots`。
- 固定基线：`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（已用 `git rev-parse` 核对）。
- 官方对照：`MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`（`/workspace/v14/official-src`，只读）。
- 首轮结果：22 场景（15 PASS / 7 FAIL）、157 检查（148 PASS / 9 FAIL）；overLimit=0、doubleRun=0、无死锁。
  - GAP-01 续跑优先缺失：scheduler `:790` 仅按 orderMs/sessionId 排序；6 个场景 FAIL。
  - GAP-02 `ask.blocking=false` 仍阻塞：scheduler `:1020-1029`、`:1122`；1 个场景 FAIL。
  - PASS：名额矩阵、等待释放、超时、取消/竞态、手动停止、重启保留与不确定审批 fail-closed、同时回答、子 Agent 权限隔离、workbench 接线。
- 产物：
  - `docs/research/v15-slots/REPORT.md`、`README.md`、`CHECKPOINT.md`
  - `docs/research/v15-slots/evidence/v14-baseline/{results.json,SUMMARY.md}`
  - `dsh-go/tooling/bunny-reliability/v15-slots/{run.mjs,lib/world.mjs}`
- 环境：Node v22.19.0 linux x64 沙箱；无 flutter/dart/adb/java/gradle/kotlinc。
- 复测命令：

```bash
node /workspace/v15/slots/dsh-go/tooling/bunny-reliability/v15-slots/run.mjs \
  --root <V15 worktree> \
  --official-root /workspace/v14/official-src \
  --out /workspace/v15/slots/docs/research/v15-slots/evidence/v15-<shortsha> \
  --label v15-<shortsha>
```

- 下一步：
  1. 收到 V15 SHA 后建独立工作树，用同一夹具复测，结果分目录留存；
  2. 期望 22/22 场景 PASS；若 GAP-01/GAP-02 仍复现则阻断 V15；
  3. 复测通过后补充 V15 报告章并更新本检查点；
  4. 仅显式暂存本组目录，提交带 `[skip ci]`，只非强推 `qa/v15-slots`，用 `git ls-remote` 核对完整 SHA；不建 PR、不合并联合分支。
- 备注：远端 `fix/v15-orchestration` 已前进到 `f7e34cc918755e518eba188a5bc31d481df469e2`，仅记录，不换基线。`git ls-remote` 曾因 TLS 失败，已用 GitHub connector 核对远端分支。
