# V15 集成 SHA 同夹具复测计划

首轮固定 V14 基线已完成；V15 集成 SHA 尚未提供，因此 N01 为 `NOT_RUN`。收到 V15 集成 SHA 后，在同一会话、同一夹具上复测，并分目录留存，不覆盖首轮证据。

## 前置

1. 核对仓库为 `Wzdhehe/minimax-bot-android`；V14 对照固定 `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`，不因远端前进更换基线。
2. 按提供的 V15 集成 SHA 建立/检出独立工作树（不得改动其他组工作树；先核对 `git rev-parse`、分支归属与工作树干净状态）。
3. 复用本分支 `qa/v15-lease` 的工具（`dsh-go/tooling/bunny-reliability/v15-lease/run.mjs` 及 `lib/`）；不改产品源码、旧断言或其他组产物。若 V15 源码有意修改了锚点行，更新锚点时应记录漂移原因与映射，不得凭结果调整断言。

## 复测命令

```bash
# 以 V15 工作树为被测对象，证据单独输出到 v15 子目录
cd /workspace/v15/lease
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs \
  --root <V15_WORKTREE> \
  --label v15-integration \
  --out docs/research/v15-lease/v15/evidence \
  --expect fixed

cd docs/research/v15-lease/v15/evidence && sha256sum -c SHA256SUMS
```

- `--expect fixed`：要求源码锚点全部命中且所有可执行场景无 FAIL；若 DEF-V15L-01/02 未修复，S04/S19 保持 FAIL，命令以非零退出并输出 `expect=fixed => NOT_OK`。
- 若只想先看原始结果，可先 `--expect none`，人工比对后再次使用 `--expect fixed`；最终留存目录必须为 `docs/research/v15-lease/v15/evidence/`，不得写入首轮 `docs/research/v15-lease/evidence/`。
- 运行后核对 `results.json` 的 `head` 等于提供的 V15 集成 SHA，而不是 V14 基线；记录环境、锚点数、场景计数与产品文件哈希。

## 验收检查清单

- [ ] `results.json.head` == V15 集成 SHA；`baseline.sha` 仍为 `f411d72...`；分支/工作树记录正确。
- [ ] 源码锚点全部命中（若因 V15 预期改动导致漂移，已记录差异并只更新 QA 锚点映射）。
- [ ] S04（DEF-V15L-01）全部断言 PASS：无槽位/路由覆盖不再 12 秒挂起，失败时不保留隐藏租约/页面阻塞其他任务。
- [ ] S19（DEF-V15L-02）全部断言 PASS：撤销/释放立即清未消费 grant，其他任务不被占用 30 秒，release 不再假成功。
- [ ] S01–S03、S05–S18、S20–S21 无回归；`--expect fixed` 返回 OK；证据校验和通过。
- [ ] 若本次环境仍无 Kotlin/Flutter/Android 工具链或设备，B01–B04 继续如实标记 `BLOCKED`，不得用模型 PASS 冒充真机 PASS；若工具链可用，补跑 `BrowserLeaseTest`/Flutter Widget/真机清单并记录。
- [ ] 在 `docs/research/v15-lease/00-REPORT.md` 或独立 V15 报告中补充 V15 SHA、结果差异、风险变化；仅暂存本组文件，`git diff --cached --check` 后提交 `[skip ci]`；仅非强推 `qa/v15-lease`，不合并联合分支、不建 PR。

## 结果留存结构

```text
docs/research/v15-lease/
  evidence/                 # 首轮 V14 基线（不覆盖）
    results.json
    SUMMARY.md
    SHA256SUMS
  v15/
    evidence/               # V15 复测
      results.json
      SUMMARY.md
      SHA256SUMS
    V15-REPORT.md           # 可选：本轮差异摘要
```
