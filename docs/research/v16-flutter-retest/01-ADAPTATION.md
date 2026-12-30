# 旧夹具到 V16 联合复验的适配记录

来源：`qa/v16-flutter @ c9efb254833c49c41717245ce1cc1530f6966666` 中的
`dsh-go/tooling/bunny-reliability/v16-flutter/`。本复验只在独立目录
`dsh-go/tooling/bunny-reliability/v16-flutter-retest/` 中复制并适配，未修改旧工作树、旧测试或产品源码。
完整差异见 `evidence/tooling-adaptation.diff`。

## 未改动的文件（逐字节相同）

- `flutter/v16_background_questions_test.dart`：后台提问折叠/展开 25 项断言原样复用。
- `flutter/mcode08_reference_perf_test.dart`：MCode08 原四场景对照夹具原样复用。

## run.mjs

1. 基线常量从 `2335517184bbb50ae05b49c20772f4c023c64792` 改为被测联合提交
   `cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，并新增 `--baseline` 参数用于 V15 对照运行。
2. `ALLOWED_PREFIXES` 改为只允许新增的
   `dsh-go/tooling/bunny-reliability/v16-flutter-retest/` 与 `docs/research/v16-flutter-retest/`。
3. 夹具测试列表新增 `v16_retest_contracts_test.dart`；新增 `--product-tests` 参数，在一次性副本中复跑仓库既有测试并记录
   `flutter-product.log`。
4. 一次性副本除 `lib/assets/android` 外，只复制 `test/bots`（供契约测试与产品测试的既有支持文件导入），不复制 323 MB 的整个
   `test/` 目录。
5. 静态锚点列表加入 V16 联合提交的新实现位置：
   `bunny_home.dart` 的 `final redraw = !_sameViews(_requestViews, views);`，
   `bunny_inbox_view.dart` 的 `_sameViews` 与 `_ActionKey`；原有全部旧锚点仍可在新提交中找到，仅行号变化。
6. `schema` 改为 `bunny-v16-flutter-retest/v1`，摘要中增加 `productRun`。叠加测试还原校验、
   `taskReport` 五键契约和 `outsideAllowed` 检查保持原逻辑，并修正一次性副本的完整性判定：`flutter pub get` 会在
   disposable 内生成两个被忽略文件（`android/app/src/main/java/io/flutter/plugins/GeneratedPluginRegistrant.java`、
   `android/local.properties`），因此改为在 pub get 前后记录差异并要求仅允许这两个生成文件，再对测试运行前后源码树做
   逐个文件哈希比对（`testRunChangedPaths=[]` 才判定 `productRestored=true`）。
7. 新增 `--skip-contracts` 选项，只用于 V15 基线对照运行排除新增的 V16 行为契约测试（V15 上这些断言预期失败），
   12 个性能场景、后台提问测试和 MCode08 对照不受影响；V16 联合运行完整执行三家夹具。
8. 新增 `compare.mjs`，读取两份 `summary.json` 输出逐场景中位数/范围对照 JSON 与 Markdown。

## v16_flutter_perf_test.dart

- 12 个场景、合成载荷、事件时序、`disposeClean` 等行为检查与旧夹具相同，未放宽任何行为断言。
- 在同一 `debugOnRebuildDirtyWidget` 探针上新增 `pageBuilds`（`BunnyHome` 重建次数）与
  `queueBuilds`（`BunnyApprovalQueue` 重建次数），用于把整页刷新与子组件重建分开，输出到日志与
  `v16-instrumentation.json`。

## 新增 v16_retest_contracts_test.dart

- 等价非空 inbox 连续 3 次轮询：断言 `task/inbox` 各调用 1 次、`BunnyHome` 整页重建 0 次、
  `BunnyApprovalQueue` 实例不变、已输入的自定义答案保留。
- 同一 requestId 仅更换选项：断言触发页面投影更新且旧自定义答案被清空。
- 同一 requestId、同内容但 `historyScope` 归属切换：断言旧自定义答案被清空。

## 行号变化示例（联合提交 cc5a6d9b）

| 锚点 | V15 / 旧工具记录 | cc5a6d9b |
|---|---:|---:|
| `_visibilityChanged` | 729 | 743 |
| `_onComposerSize` | 904 | 919 |
| `dispose` | 996 | 1033 |
| `_poll` | 1384 | 1587 |
| `_scheduleTaskInbox` | 1452 | 1657 |
| `_refreshTaskInbox` | 1520 附近 | 1667 |
| `BunnyApprovalQueue(pendingPermissions` | 4391 | 4602 |
| `bunny.draft` key | 3759 | 3965 |
| `ValueListenableBuilder<TextEditingValue>` | 3810 附近 | 3895 |
| `_schedulePoll`（task detail） | 788 | 791 |

旧工具只在输出中记录当前锚点行号，不硬编码旧行号做断言；复制到新目录后由 runner 在 `cc5a6d9b` 上重新计算并写入
`summary.json`。
