# 一次性插桩补丁与还原证据

- 补丁：`detail-probe.patch`（sha256 `d70e4e9bcb76809879c246dc8c028d8124910498e484bcddafda96ac08030cd4`；零上下文 unified diff，避免空白上下文行），只修改临时副本中的 5 个文件：
  - `lib/bunny/bunny_activity.dart`（增加 `taskActivityCalls` / `taskActivityScannedEvents` 计数）
  - `lib/bunny/bunny_task_activity.dart`（`_TaskTimeline.value` 通知计数与 live notifier 计数）
  - `lib/bunny/bunny_task_detail.dart`（更新/重建/轮询分支/detail build/itemBuilder 计数）
  - `lib/bunny/bunny_task_rows.dart`（`_TaskRows` 构建计数与行数/条目数）
  - 新增 `lib/bunny/v16_diag.dart`（全局计数器与 reset）
- 运行方式：`node dsh-go/tooling/bunny-reliability/v16-telegram/run-probe.mjs --root /workspace/v16-telegram`；脚本把 app（lib/assets/pubspec/.dart_tool）与相对路径依赖复制到仓库外临时树 `/workspace/.tmp/v16-probe-run`，只在副本中 `patch -p1`，跑完后 `patch -R -p1` 并删除副本。
- 补丁应用与反向输出（来自 `results-v16-probe.json.events`）：apply status=0，reverse status=0，均覆盖 5 个文件。
- 原始 → 打补丁 → 还原后 sha256（`results-v16-probe.json`）：

| 文件 | 原始 sha256 | 打补丁后 sha256 | 还原后 sha256 | 一致 |
| --- | --- | --- | --- | --- |
| bunny_activity.dart | `821aa986c1b51921e55fcadb3ed0b9ff8505ec8dad5eed301e510229d5579629` | `069adfa0df11120f28d5a013d3c9040c46d36a2bedc13002f1c74b8ec8d38d63` | `821aa986c1b51921e55fcadb3ed0b9ff8505ec8dad5eed301e510229d5579629` | 是 |
| bunny_task_activity.dart | `cd7ab06e615931952170f6f37c220e7bc4616d2b92d94cd8d2fd64ea15562825` | `2fd73c954b475f7c4b5d890335d17e3e02ef351fce2a1216ee5d94b083d70dbb` | `cd7ab06e615931952170f6f37c220e7bc4616d2b92d94cd8d2fd64ea15562825` | 是 |
| bunny_task_detail.dart | `381d0bc33938c2edcf303b679d8212940c89bbdeeaf604848461e7ed128bba1e` | `e7340842c16f3649b29db5d27a12911b7e1402613de2c8486efae9b4ce9a4d06` | `381d0bc33938c2edcf303b679d8212940c89bbdeeaf604848461e7ed128bba1e` | 是 |
| bunny_task_rows.dart | `9c80af0bdf46f13b77717d8b60216491dd6a3912f344fb1265a86872b6c0638a` | `1f286e18988ed90127405dbafafe750613cf8c77d54ab101c5075d7ef9359962` | `9c80af0bdf46f13b77717d8b60216491dd6a3912f344fb1265a86872b6c0638a` | 是 |

- 结论：`restoredMatchesOriginal=true`、`patchedDiffersFromOriginal=true`、`ok=true`；产品工作树从未被修改（`git status --short` 只有本任务新增的 `dsh-go/tooling/bunny-reliability/v16-telegram/` 目录）。
