# 适配记录（V16 联合复验）

旧基线 `/workspace/v16-telegram`（`qa/v16-telegram @ 38ea8c4e`）及旧输出 ZIP 保持原样。本分支只新增 `docs/research/v16-telegram-retest/` 与 `dsh-go/tooling/bunny-reliability/v16-telegram-retest/`；被测工作树只读，所有测试在一次性 `git archive` 副本中运行。没有放宽行为断言。

| 项 | 旧工具（38ea8c4e） | 联合复验（cc5a6d9b） | 说明 |
| --- | --- | --- | --- |
| 产品 SHA 门禁 | `--expect-head 2335517184...` | 默认 `cc5a6d9b...`（保留 V15 作为 oracle 基线、旧 QA 作为夹具来源） | 被测改为联合提交 |
| 目录 | `.../v16-telegram/` | `.../v16-telegram-retest/` | 不覆盖旧结果 |
| 运行位置 | 直接在 `--root` app 目录跑，可能在该目录 `pub get` | `git archive HEAD` 到 `/workspace/.tmp-v16-retest`，副本内 `pub get --offline` 与测试，结束删除 | 被测工作树只读取，`productTrackedStatus=''` |
| oracle 被测 | 夹具候选 `V16IncrementalTimeline` | 实际产品 `BunnyTaskProjection`；全量 oracle `bunnyBuildTaskTimeline`；另跑产品夹具生成的 `BunnyTaskProjection` vs 独立 `bunnyBuildTaskTimelineV15` | 满足 A 实际产品投影对比全量 oracle |
| oracle 新增 | — | 跨页权限（req-cross）、页 1 快照不变、更正回退（replace + rebuild + 恢复快速路径）、live 首次出现不落盘/落盘同 id 去重、默认 50 条、prepend/乱序、活动扫描 | 加强而非放宽 |
| 基准 | sizes 50/1k/10k/50k，全量 vs 候选 | 实际投影；默认打开 50k 库（加载最新 50 条）与已加载 50k 后追加 1/8/10 条分开；seed 20261230、warmup=2、reps=5（n=5）；Map 包装计数旧 Map 访问；TaskSequence 锚点 | 明确区分库总量/已加载/实际分批 |
| 控件测试 | `v16_widget_contract_test.dart` 3 例 | 复制旧断言，新增 live 首次→文本变化→落盘替换（游标 60→61）与 50 条后追加 10 条锚点 | 真实 `BunnyTaskDetailPage` |
| 探针补丁 | `detail-probe.patch` 旧行号/上下文；修改 4 文件（含 `bunny_task_rows.dart` 的 `_TaskRows`） | 重新生成补丁（sha256 `1a19f45...`）：`bunny_activity.dart`、`bunny_task_activity.dart`、`bunny_task_detail.dart` 三文件 + 新增 `v16_diag.dart`；`taskRowsBuilt/taskRowsCount/timelineItemCount` 移到 `bunny_task_detail.dart` 的 `!identical(previous, plan)` 分支；新增 `actualBatch` 计数 | 旧断言全部保留，仅新增 `actualBatch` 断言 |
| 探针运行器 | 复制已有 `.dart_tool`；4 文件哈希 | 副本内 `flutter pub get --offline`；记录 `pubGet`、`exitCode`、3 文件原始/打补丁/还原 sha256；还原后删副本 | 工作树无 `.dart_tool` |
| 产品夹具 | 旧分支仅有旧夹具 | 直接运行联合提交自带 `dsh-go/app/test/bots/bunny_v16_fixture.py --probe`（未修改），只写临时副本 | 获取独立 V15 差分、compare 1k/10k/50k 行计划与探针增强 |

硬编码旧 SHA 未删除的理由：V15 SHA 是独立全量 reducer 基线，旧 QA SHA 是历史夹具来源；只有产品门禁改为联合 SHA。探针补丁每次应用/反向均在一次性副本，原始 3 文件 sha256 记录于 `results-v16-retest-probe.json` 与 `instrumentation/RESTORE-EVIDENCE.md`。
