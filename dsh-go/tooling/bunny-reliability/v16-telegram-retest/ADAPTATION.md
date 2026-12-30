# 适配记录（旧 qa/v16-telegram → 联合复验）

旧基线工作树 `/workspace/v16-telegram`（`qa/v16-telegram @ 38ea8c4e`）及旧结果保持原样，
本目录所有文件均为独立副本/新写；未修改产品源码、旧测试、依赖、锁文件或 CI。
行为断言未放宽；仅替换被测对象、硬编码 SHA/行号/路径，并新增更严格用例。

| 旧工具/文件 | 旧值（38ea8c4e） | 复验值（cc5a6d9b） | 原因/说明 |
| --- | --- | --- | --- |
| `run.mjs` 产品 head 门禁 | `--expect-head 2335517184...`（V15） | 默认 `--expect-head cc5a6d9b...`（V15 作为 oracle 基线保留） | 被测从 V15 改为联合提交 |
| 工具根路径 | `dsh-go/tooling/bunny-reliability/v16-telegram` | `.../v16-telegram-retest` | 独立复验目录，不覆盖旧结果 |
| 运行方式 | 直接在 `--root` 的 app 目录跑测试并可能 `pub get` | 先 `git archive HEAD` 到临时副本，再在副本 `pub get --offline` 与测试 | 保持被测工作树只读 |
| `v16_support.dart` | 含 `V16IncrementalTimeline` 夹具候选 | 删除候选实现，保留事件流/随机序列/快照/计数/计时辅助 | 不再用夹具候选冒充产品投影 |
| oracle 被测对象 | `V16IncrementalTimeline` vs `bunnyBuildTaskTimeline` | 实际产品 `BunnyTaskProjection` vs 全量 `bunnyBuildTaskTimeline`；另由产品夹具生成 `BunnyTaskProjection` vs 独立 `bunnyBuildTaskTimelineV15` | 满足“使用 A 的实际产品投影对比全量 oracle” |
| oracle 新增覆盖 | — | 跨页 permission created/resolved、页面 1 快照不可变、更正回退（替换 buffer + rebuild + 恢复快路径）、live-only 不落盘/落盘后同 id 仅一项、旧 Map/节点 | 明确覆盖 late tool、跨页审批、更正回退、live 首次与落盘 |
| 基准 | 全量 vs 夹具候选；sizes 50/1k/10k/50k | 实际投影；默认打开 50k 库（最新 50 条）与已加载 50k + 追加 1/8/10 分开测量；warmup=2、reps=5（n=5）；旧 Map 访问计数与锚点/节点 | 区分数据库总量、已加载量、实际构建量 |
| widget 契约 | `v16_widget_contract_test.dart`（open_50000/append/live_only） | 复制旧断言并新增 live 首次→文本变化→落盘替换（cursor 60→61）、50 条后追加 10 条读者锚点 | 直接在真实页面观察 live 落盘与锚点 |
| 探针补丁 | `detail-probe.patch` 硬编码旧行号；修改 4 个文件（含 `bunny_task_rows.dart` 的 `_TaskRows` 构造） | 重新生成补丁：`bunny_activity.dart`、`bunny_task_activity.dart`、`bunny_task_detail.dart` 三文件 + 新增 `v16_diag.dart`；`taskRowsBuilt/taskRowsCount/timelineItemCount` 移到 `bunny_task_detail.dart` 的 `!identical(previous, plan)` 分支；新增 `actualBatch` 计数 | 联合版 `bunny_task_activity.dart` 已承载 `_TaskTimeline`，行计划复用逻辑在 detail；旧断言全部保留，仅新增 `actualBatch` 断言 |
| `run-probe.mjs` | 只复制已有 `.dart_tool`（本工作树无） | 复制后在一次性副本 `flutter pub get --offline`；记录 `pubGet`、`exitCode`、补丁应用/反向事件、3 文件原始/打补丁/还原 sha256 | 适配只读工作树与联合版文件清单 |
| 产品夹具生成器 | 旧分支仅有 `qa/v16-telegram` 夹具 | 直接运行联合提交自带 `dsh-go/app/test/bots/bunny_v16_fixture.py --probe`（不修改它），只作用于临时副本 | 复用 A 提供的独立 V15 差分与 50k 行计划增强；旧工具仅作为参考/适配基础 |

旧工具硬编码的 V15/旧 QA SHA 未删除：它们分别作为全量 oracle 基线与原测试来源；
联合复验还运行了联合提交自带的 `bunny_v16_task/combined/main/ui/cost_test.dart` 回归。
