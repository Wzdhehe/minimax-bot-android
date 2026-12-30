# 定向产品测试与夹具证据

## 产品测试（在一次性副本中运行，产品源码未改）

命令（由 runner 的 `--product-tests` 自动执行，`--no-pub`、`BUNNY_PREVIEW=true`、`V10_WIRING=true`、`--concurrency=1`）：
日志 `evidence/v16-combined/flutter-product.log`，最终 `00:50 +86: All tests passed!`，`EXIT=0`。

|文件|用例数|覆盖点|
|---|---:|---|
|test/bots/bunny_v16_combined_test.dart|2|同 ID 同内容归属切换时旧答案清空；提交在途（pending submit=false/true）迟到回执不移除新卡、保留新答案|
|test/bots/bunny_v16_ui_test.dart|7|等价非空 inbox 保留页面/草稿、报告变化才 hydrate；同 ID 换选项清旧答案；浏览器草稿跨后台到达/编辑/撤回；自动队列无轮询推进；最近期限先收起不替换；字段变化逐次换卡、等价响应不换页|
|test/bots/bunny_v16_main_test.dart|10|作用域切换、同尾窗身份复用与嵌套更新、游标回显拒绝、进度快照收敛、部分更正保留、定位与未读等 V16 B 行为|
|test/bots/bunny_v16_task_test.dart|4|任务时间线增量投影、乱序/重复重放、历史更正、活动路由等 V16 A 行为|
|test/bots/bunny_v15_work_test.dart|3|引导回执/撤回、未确认保留草稿同 ID 重试；浏览器期间其他任务提问保持折叠|
|test/bots/bunny_permission_panel_test.dart|16|审批面板自动派发/占用重试、期限、迟到回执、只读核对、迟到浏览器卡恢复、最小化/恢复等|
|test/bots/bunny_browser_test.dart|17|浏览器借还/接管/手动、授权单次、账号切换、关闭释放、晚到事件不复活旧页等|
|test/bots/bunny_foreground_test.dart|12|路由覆盖/后台/销毁/模式切换/接管时迟到授权撤销与不重试等|
|test/bots/bunny_home_test.dart|10|主聊/主界面回归|
|test/bots/bunny_poll_wiring_test.dart|5|收件箱 4 s 节奏与退避、覆盖首页跳过重建、恢复刷新、暂停后迟到响应不重启轮询|
|合计|86|全部 PASS|

## V16 新增契约测试（夹具 overlay）

`dsh-go/tooling/bunny-reliability/v16-flutter-retest/flutter/v16_retest_contracts_test.dart`，2 项 PASS
（日志 `evidence/v16-combined/flutter.log` 尾部）：

1. `equivalent non-empty inbox skips page rebuild; changed option clears answer`：
   挂载主聊、收件箱已有 ask 请求、输入 `old answer` 后重置 `BunnyHome` 重建探针；连续 3 次 4 s 轮询（每次收到等价非空 JSON）
   断言 `task/inbox` 3 次、`BunnyHome` 重建 0 次、`BunnyApprovalQueue` 实例不变、答案仍为 `old answer`；
   随后仅把选项 A 改为 B，断言新选项出现、页面重建 >0、旧答案清空。
2. `same id and content under another owner clears custom answer`：
   `historyScope` 从 first 切到 second（同 requestId、同内容），轮询后旧自定义答案清空。

## 既有夹具（原样复用）

- `v16_background_questions_test.dart`（与 `qa/v16-flutter c9efb254` 逐字节相同）：25 项断言 PASS。
  到达先折叠、手动展开一次只 1 张卡、无重复 `bunny.task.inbox.bubble`、标题 `任务待处理 · 2`、无程序化抢焦点、
  skip_next 单卡、持续轮询不重复、最小化后草稿文本保留且停止入口恢复、stop 仅调用 1 次。
  展开分支按现有设计替换 composer 槽位（展开时 `bunny.draft`/`bunny.stop` 不在树中，最小化后恢复），
  记录 `expandedComposerReplaced=true`。
- `mcode08_reference_perf_test.dart`（与旧目录逐字节相同）在 V16 联合上 4/4 PASS：
  `idle_main_600s` 23/0/0/24、`main_browser_approval_60s` 15/1175/59/136、
  `busy_main_typing_20` 34/1032/40/130、`task_detail_running_60s` 61/240/61/107（读/重建/帧/唤醒；该夹具无唤醒分类）。
  V15 对照在同环境复验为旧值 23/0/0/24、15/8077/59/136、34/1640/40/130、61/240/61/107，与 `qa/v16-flutter` 旧交付一致。

## 摘要验收字段

|字段|V15 对照|V16 联合|
|---|---|---|
|head|2335517184bbb50ae05b49c20772f4c023c64792（detached）|cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af|
|productCheck.baselineAncestor|true|true|
|productCheck.appMatchesBaseline|true|true|
|productCheck.outsideAllowed|[]|[]|
|flutterRun.status|PASS|PASS|
|referenceRun.status|PASS|PASS|
|productRun.status|NOT_RUN（未要求）|PASS（10 文件 86 项）|
|disposable.productRestored|true|true|
|disposable.overlayRemoved|true|true|
|disposable.pubGetGeneratedOnly|true|true（仅 GeneratedPluginRegistrant.java、android/local.properties）|
|disposable.testRunChangedPaths|[]|[]|
|anchors 命中|25/28（3 个 V16 新锚点不存在，预期）|28/28|
|taskReportContract.passed|true（5 键）|true（5 键）|

所有数值与证据文件由 runner 写入；本目录的 `evidence/comparison.json` 是 `compare.mjs` 对两份 `summary.json` 的只读汇总。
