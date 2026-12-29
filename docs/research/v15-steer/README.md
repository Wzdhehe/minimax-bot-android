# V15 主聊插话与副作用去重 · QA

- 主报告：[REPORT.md](REPORT.md)
- 基线证据：[evidence/v14-baseline/results.json](evidence/v14-baseline/results.json)、[SUMMARY.md](evidence/v14-baseline/SUMMARY.md)
- 入口脚本：`dsh-go/tooling/bunny-reliability/v15-steer/run.mjs`（支持 `--root`、`--out`、`--official-root`、`--label`、`--expect baseline|fixed`）

快速复跑（V14 基线）：

```bash
cd /workspace/v15/steer
/workspace/v14/node24/bin/node dsh-go/tooling/bunny-reliability/v15-steer/run.mjs \
  --root /workspace/v15/steer \
  --out docs/research/v15-steer/evidence/v14-baseline \
  --label V14-baseline --expect baseline
```

结果口径：V14 基线目标矩阵 0/14 PASS（14 项预期红测，不算通过）、守卫 7/7 PASS、本地静态 23/23、官方静态 15/15（官方 SHA `83d6ef829e74471eef2ab0adfac9fad361c71967` 匹配）；整体 V15 验收在 V14 为 FAIL。未收到 V15 SHA 前不空等；收到后同一夹具复测并分目录留存。
