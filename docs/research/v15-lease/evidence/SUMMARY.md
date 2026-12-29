# V15 Lease QA 运行摘要

- 标签：v14-baseline
- 被测工作树：/workspace/v15/lease
- HEAD：f411d72ff246aa0153a8c7fa5c9ff3a6771451bf（分支 qa/v15-lease）
- 固定 V14 对照：origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
- 官方参考：MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967（只读对照）
- 环境：Node v22.19.0 / linux x64
- 源码锚点：59 / 59
- 计数：total=26 PASS=19 FAIL=2 BLOCKED=4 NOT_RUN=1
- 已知缺陷复现 FAIL：S04-covered-route-no-slot(DEF-V15L-01), S19-cancel-grant-leak(DEF-V15L-02)
- 非预期 FAIL：无

| 场景 | 套件 | 状态 | 断言 | 失败 | 关联缺陷 |
| --- | --- | --- | --- | --- | --- |
| S01-acquire-main | android-model | PASS | 9 | 0 |  |
| S02-contention-four-owners | android-model | PASS | 13 | 0 |  |
| S03-fold-expand-task-switch | android-model | PASS | 17 | 0 |  |
| S04-covered-route-no-slot | android-model | FAIL | 9 | 2 | DEF-V15L-01 |
| S05-foreground-background-idle | android-model | PASS | 13 | 0 |  |
| S06-lock-screen | android-model | PASS | 7 | 0 |  |
| S07-settings | android-model | PASS | 13 | 0 |  |
| S08-activity-recreate | android-model | PASS | 9 | 0 |  |
| S09-renderer-lost | android-model | PASS | 6 | 0 |  |
| S10-load-timeout-retry | android-model | PASS | 8 | 0 |  |
| S11-command-timeout | android-model | PASS | 7 | 0 |  |
| S12-grant-expiry | android-model | PASS | 7 | 0 |  |
| S13-close-release-manual | android-model | PASS | 13 | 0 |  |
| S14-old-owner-stale | android-model | PASS | 8 | 0 |  |
| S15-node-result-binding | product-node | PASS | 7 | 0 |  |
| S16-node-owner-question-policy | product-node | PASS | 24 | 0 |  |
| S17-approval-queue-fairness | product-node | PASS | 9 | 0 |  |
| S18-flutter-auto-queue | android-model | PASS | 5 | 0 |  |
| S19-cancel-grant-leak | android-model | FAIL | 8 | 1 | DEF-V15L-02 |
| S20-profile-retire | android-model | PASS | 6 | 0 |  |
| S21-used-set-growth | android-model | PASS | 2 | 0 |  |
| B01-kotlin-compile | blocked | BLOCKED | 0 | 0 |  |
| B02-flutter-tests | blocked | BLOCKED | 0 | 0 |  |
| B03-android-webview | blocked | BLOCKED | 0 | 0 |  |
| B04-existing-browser-node-tests | blocked | BLOCKED | 0 | 0 |  |
| N01-v15-retest | notrun | NOT_RUN | 0 | 0 |  |
