# 探针补丁还原证据（一次性副本）

- 被测工作树：`/workspace/v16-telegram-retest` @ `cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`；产品文件未修改。
- 适配后补丁：`instrumentation/detail-probe.patch`，sha256 `1a19f45b8aafa556baf59b27028f7003caf9741e7a0df9fb056ccfa156eca8f0`。
- 补丁只作用于 `run-probe.mjs` 创建的临时副本（先 `git archive`，副本内 `pub get --offline`）；应用事件 `patch-apply status=0`，反向事件 `patch-reverse status=0`，`v16_diag.dart` 在应用后创建、反向补丁及显式删除后不存在。
- 原始/打补丁/还原 sha256（3 个现有文件）：

| 文件 | original | patched | restored |
| --- | --- | --- | --- |
| `bunny_activity.dart` | `821aa986c1b51921e55fcadb3ed0b9ff8505ec8dad5eed301e510229d5579629` | `069adfa0df11120f28d5a013d3c9040c46d36a2bedc13002f1c74b8ec8d38d63` | `821aa986c1b51921e55fcadb3ed0b9ff8505ec8dad5eed301e510229d5579629` |
| `bunny_task_activity.dart` | `84cc55e97411f2b6d09deee12ab462f20ac2a976e84b2a44d1948fe75145100a` | `7ce3daaefd87c9be00fc90417c5ad5bf966f2a153929f73fee0faf205b604357` | `84cc55e97411f2b6d09deee12ab462f20ac2a976e84b2a44d1948fe75145100a` |
| `bunny_task_detail.dart` | `08ccffbee16c6caead646816c3dfb9ece2753a4c63ff8c875d5e7cbcfa009332` | `1b6314ac3d2f4d3db54a3912312a466f9c7537fafde5a23b6c5407b1482c06ee` | `08ccffbee16c6caead646816c3dfb9ece2753a4c63ff8c875d5e7cbcfa009332` |

- `restoredMatchesOriginal=true`、`patchedDiffersFromOriginal=true`、`diagCreated=true`、探针 3 个用例全部通过（`ok=true`）。
- 适配说明：旧补丁 4 个文件中的 `bunny_task_rows.dart` hunk 在联合版移到 `bunny_task_detail.dart` 的 `!identical(previous, plan)` 行计划复用分支，计数键不变；新增 `actualBatch` 计数；旧探针测试原有断言全部保留，仅新增 3 条 `actualBatch`（50/1/8）断言。
- 临时副本在 finally 中删除；原始/打补丁/还原哈希写入 `results/results-v16-retest-probe.json`。
