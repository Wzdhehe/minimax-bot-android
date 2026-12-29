# V15 异步汇报、限频与投递可靠性 QA

本目录为独立 QA 组 `qa/v15-reports` 的交付目录，固定 V14 基线 `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`。

- 正式中文报告：[REPORT.md](REPORT.md)
- 基线证据：[evidence/baseline-v14/results.json](evidence/baseline-v14/results.json)、[evidence/baseline-v14/SUMMARY.md](evidence/baseline-v14/SUMMARY.md)
- 运行器与夹具：`dsh-go/tooling/bunny-reliability/v15-reports/`
- 最短复现：`dsh-go/tooling/bunny-reliability/v15-reports/repro/`

当前状态：V14 基线完成（PASS 9 / FAIL 5 / BLOCKED 1 / NOT_RUN 1，5 个最短复现均按预期 exit 1）。V15 被测 SHA 尚未收到；收到后使用同一夹具、`--root <V15 工作树> --out docs/research/v15-reports/evidence/v15-<sha> --expect fixed` 复测，预期修复目标为功能场景全 PASS 且 5 个复现 exit 0（官方运行时 BLOCKED 与 Android 真机 NOT_RUN 依环境如实记录）。
