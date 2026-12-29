# Evidence INDEX · v14-combined

- 基线：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 被测：`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`
- 证据均为本轮在 V14 工作树或 V13 对照工作树实际运行产生的脱敏统计/日志；仅合成数据与公开源码统计，无依赖、密钥、凭据或用户数据。
- 文件校验见同目录 `SHA256SUMS`（`sha256sum -c SHA256SUMS`）。

| 文件 | 字节 | 内容 |
| --- | ---: | --- |
| activity-v13.json | 7412 | 活动探针 V13 基线对照（26 项，无 activity 字段） |
| activity-v14.json | 7922 | 活动探针 V14 结果（9 场景 26/26） |
| ancestors.txt | 216 | 基线/目标 SHA、祖先与 tree 核验 |
| display-adapted-baseline-summary.json | 4068 | 适配 display QA 在 V13 基线（12/12 + repro 0/5 预期红） |
| display-adapted-combined-summary.json | 2849 | 适配 display QA 在 V14（12/12 + repro 5/5） |
| display-original-summary.json | 3339 | 原版 display QA 在 V14（behavior 12/12，repro 3/5；旧形态误报） |
| environment.txt | 725 | Node/JDK/Kotlin 工具版本与平台 |
| existing-regression-summary.json | 2748 | 既有 10 套件回归（86/86） |
| guest-gate.log | 216 | Ubuntu Gate 脚本输出（late release / restart） |
| guest-node-tests.tap | 2423 | Ubuntu Node 测试 TAP（27/27） |
| guest-probes.txt | 226 | Ubuntu 运行时探测（enabled/disabled/not_bundled） |
| host-v13-summary.json | 325 | V13 宿主测试 51 文件 608/608 摘要 |
| mcode8-t01.tap | 530 | MCode8 t01 TAP（2/2） |
| mcode8-t02.tap | 4963 | MCode8 t02 TAP（0/4，retention_api_missing 预期红） |
| mcode8-t03.tap | 1048 | MCode8 t03 TAP（4/4） |
| mcode8-test-summary.json | 967 | MCode8 run-tests 汇总 |
| memfs-rm-witness-rm-read.json | 853 | memfs rm+read 30 次 witness（+393,256 external/AB） |
| memfs-rm-witness-unlink-control.json | 840 | memfs unlink 对照（+40/0） |
| notify-android-bench.json | 1279 | 通知 JVM 夹具基准（JVM 非设备） |
| notify-android-results.json | 5859 | 通知 Android 夹具结果（18 pass + A15 fail） |
| notify-node-bench.json | 1564 | 通知 Node 基准 |
| notify-node-results.json | 2067 | 通知 Node 测试（6/6） |
| notify-unmodified-tests.json | 413 | 通知既有 Kotlin/Node 测试结果 |
| notify-wake-v13.json | 9105 | 通知唤醒探针 V13 对照（18/23） |
| notify-wake-v14.json | 9066 | 通知唤醒探针 V14（23/23，256 项状态查询 1 次） |
| phone-adapted-baseline-summary.json | 4711 | 适配 Phone QA 在 V13 基线（EXPECTED_RED_GREEN） |
| phone-adapted-combined-summary.json | 4691 | 适配 Phone QA 在 V14（ALL_GREEN 10/10+13/13） |
| phone-adapted-self.log | 1289 | Phone 适配自测（12/12） |
| phone-baseline-original-summary.json | 4696 | 原版 Phone QA 在 V13 基线（EXPECTED_RED_GREEN） |
| phone-original-combined-summary.json | 4676 | 原版 Phone QA 在 V14（guards 9/13，旧字面量误报） |
| phone-ticker-test.log | 2478 | PhoneTickerTest JVM（OK 4 tests） |
| plugin-build-sha256.txt | 744 | V14 插件独立构建 6 个生成物 SHA256 |
| refresh-v13.json | 13884 | 高刷虚拟探针 V13 对照（6/6） |
| refresh-v14.json | 15653 | 高刷虚拟探针 V14（11/11） |
| soak-analysis.json | 16540 | V14 三臂长稳汇总统计（真实墙钟，V14 92 分钟） |
| source-diff-stat.txt | 3628 | V13→V14 git diff --stat |
| store-attribution-summary.json | 6985 | store external/AB 归因与 memfs 触发路径 |
| store-open-v14-summary.json | 1649 | probe-store-open 复现（空库/插件各 30 次） |
| transport-adaptation-baseline.json | 1821 | transport 适配 busy 探针在 V13（2/5 预期红） |
| transport-adaptation-combined.json | 1753 | transport 适配 busy 探针在 V14（5/5） |
| transport-summary.json | 3858 | transport 原版 QA 在 V14 JSON 摘要 |
| transport-summary.md | 6489 | transport 原版 QA 在 V14 摘要说明 |
| v12-regression.log | 903 | V12 run-regression 日志（13 套件 172/172） |
| v12-run-all.log | 780 | V12 run-all 日志（9 文件 25/25） |
| v12-summary.json | 2402 | V12 复跑汇总与旧断言语义说明 |
