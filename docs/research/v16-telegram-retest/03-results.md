# V16 联合复验结果明细（原始数值与复现）

- 运行命令：`node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run.mjs --root /workspace/v16-telegram-retest`
- 结果：`results/results-v16-retest.json` 的 `ok=true`，`productCheck.head=cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`、`tree=2f9ebe3da74d157e5dc150112a2893ab0e296b6f`、`branch=qa/v16-telegram-retest`、`headMatches=true`、`productTrackedStatus=''`。
- 环境：Node v22.19.0，Flutter 3.50.4 / Dart 3.14.4（`/workspace/.tools/flutter/bin/flutter`），离线 pub cache；Linux x64 Flutter 测试 VM。
- 方法：固定 seed 20261230；计时 warmup=2、reps=5（n=5，中位数与 min/max，全部样本保留）；全部合成事件/任务；旧 Map 访问通过夹具 Map 包装计数。

## 1. 实际产品投影 oracle

| 测试 | 关键结果 |
| --- | --- |
| 随机步进（`cleanRetest/oracle`，产品 `BunnyTaskProjection` vs `bunnyBuildTaskTimeline`） | seeds `[1,7,20261230,424242,99991]`，425 步，`mismatches=0`，`fallbacks=325`，`oldCardChangesObserved=279`，`droppedEventsObserved=135` |
| 产品夹具独立差分（`productFixture/oracle`，产品投影 vs `bunnyBuildTaskTimelineV15`） | 425 步，`mismatches=0`，`fallbacks=325`，旧卡变化 279，丢弃 135 |
| 定向 60 事件 fixture | 53 timeline items；2 tool 卡（`call-x` seq3 合并 finished seq51 duration321 artifact 1；`call-y` permissionRequestId req-1）；1 request（answered/allow，resolvedAtMs=seq55）；permission message 跳过；stage seq57；terminal seq59；与全量一致 |
| 跨页审批 late tool（新增） | `req-cross` 页 1（seq49）pending、页 2（seq54）answered；权限气泡跳过；`perm-tool` 保留 `req-cross`；`late-tool` 合并 artifact seq52 与 finished seq53（duration 777）；`fallbacks=0`；页 1 旧快照仍 pending/running/artifacts=[]；changed=4；全量一致 |
| 更正回退（新增） | 更正 seq3 payload 后替换 buffer + `rebuild()`：`fullRebuildFallbacks` 0→1、`rebuilt=true`、与全量一致、更正后文本生效、旧已发布对象 JSON 不变；下一次追加恢复快速路径（fallback 仍 1、rebuilt=false）；items=81 |
| live 首次与落盘（新增） | 瞬态 `thinking:r-live:1` seq61 未进入持久 events（仍 2 条）；落盘后同 id 仅 1 项、text=`落盘后的思考`、createdAtMs=`1735600000793`（base+61×13）、fallbacks=0、与全量一致；events=61 |
| 默认 50 / prepend / activity | 50 事件→32 项、fallbacks=0；旧页前插后首项 seq901、fallbacks=1；ahead seq2000 后较低批次回退至 fallbacks=2、末项 2000、均与全量一致；活动扫描 4 条、文本 `运行脚本` |

## 2. 默认打开 5 万库 vs 已加载 5 万后追加 1/8/10

### 2.1 默认打开 5 万事件库（只加载最新 50 条）

- 控件请求：`{"sessionId":"task-1"}`、`{"sessionId":"task-1","afterSeq":49950}`；无 `limit`；`itemCount=53`；`message.50000` 可见，`message.1`/`49951` 未构建。
- 探针：`updateTailCalls=1`、`rebuildTimelineCalls=1`、`buildInputEvents=50`、`actualBatch=50`、`taskActivityCalls=1`（扫描 1）、`detailBuilds=1`、`taskRowsBuilt=1`、`taskRowsCount=50`、`timelineItemCount=50`、`itemBuilderCalls=53`。
- 纯基准（n=5）：`open_default_50k_db` 中位 **0.601 ms**，范围 **[0.375, 0.827]**，样本 `[0.793,0.827,0.601,0.43,0.375]`；输出 35 items；Map 操作 813（reads 792/contains 21）；`fallbacks=0`。

### 2.2 已加载 5 万条后追加 1/8/10 条（纯投影/行计划，不是默认打开）

| 追加 | 纯投影中位 [min,max] ms (n=5) | 含活动扫描中位 [min,max] ms | 产品夹具投影+行计划+活动 中位 [min,max] ms | legacy 全量同条件 中位 [min,max] ms | 旧 Map 操作（新/legacy） | 行数变化 | 行 writes / changed | 节点复制 | 锚点位置 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| +1 | 0.027 [0.026,0.085] | 0.066 [0.048,0.078] | 0.056 [0.053,0.061] | 273.845 [268.788,294.18] | **0** / 1,746,370 | 33333→33334 | 1 / 1 | 37 | 16199→16199；末旧项 32397→32397 |
| +8 | 0.034 [0.033,0.042] | 0.064 [0.060,0.076] | 0.079 [0.076,0.112] | 187.4 [167.964,294.742] | **0** / 1,746,475 | 33333→33341 | 8 / 8 | 296 | 同上不变 |
| +10 | 0.035 [0.035,0.044] | 0.061 [0.059,0.065] | 0.084 [0.081,0.102] | 274.184 [261.269,282.981] | **0** / 1,746,521 | 33333→33343 | 10 / 10 | 370 | 同上不变 |

- 纯基准追加的 items 32398→32399/32406/32408；`fallbacks=0`、`retimeFallbacks=0`；所有 samples 见 `results-v16-retest.json`。
- 50k 行计划测试（`retestPlan`）：`rowsAtLoad=33333`、`itemsAtLoad=32398`；+1/+8/+10 行计划耗时中位 0.038 [0.031,0.123] / 0.053 [0.053,0.078] / 0.077 [0.059,0.097] ms；旧 Map 读取 0；`verify(null)` 与 `verify('req-1')` 全部通过（焦点请求隐藏一个秩，行 key/位置/marks/byEvent/byMessage 与 legacy 行计划一致）。
- 全量 50k 打开参考（手动预载，不是默认 UI 路径）：实际投影中位 118.091 [76.81,207.508] ms；legacy 全量中位 92.563 [69.24,120.445] ms；噪声较大，同量级。

### 2.3 产品夹具 compare 1k/10k/50k（n=5，单位 ms；incremental 含产品行计划+活动）

| 已加载+追加 | legacy 中位 [min,max] | incremental 中位 [min,max] | 节点复制 | rows / 增量 | 旧 Map 读取（增量） |
| --- | --- | --- | --- | --- | --- |
| 1k+1 | 7.837 [7.064,41.861] | 0.070 [0.066,0.269] | 26 | 668 / 1 | 0 |
| 1k+8 | 6.484 [6.24,7.687] | 0.098 [0.078,0.745] | 208 | 675 / 8 | 0 |
| 1k+10 | 6.051 [5.837,7.966] | 0.093 [0.079,0.168] | 260 | 677 / 10 | 0 |
| 10k+1 | 25.848 [25.385,62.318] | 0.052 [0.048,0.077] | 32 | 6667 / 1 | 0 |
| 10k+8 | 26.205 [25.572,35.841] | 0.070 [0.067,0.105] | 256 | 6674 / 8 | 0 |
| 10k+10 | 26.067 [23.687,27.668] | 0.081 [0.076,0.088] | 320 | 6676 / 10 | 0 |
| 50k+1 | 273.845 [268.788,294.18] | 0.056 [0.053,0.061] | 37 | 33334 / 1 | 0 |
| 50k+8 | 187.4 [167.964,294.742] | 0.079 [0.076,0.112] | 296 | 33341 / 8 | 0 |
| 50k+10 | 274.184 [261.269,282.981] | 0.084 [0.081,0.102] | 370 | 33343 / 10 | 0 |

## 3. 控件契约与锚点（真实 `BunnyTaskDetailPage`）

- `open_50000`：请求 2 次（无 afterSeq；afterSeq=49950），itemCount=53，message.50000 可见、1/49951 不可见。
- `append_1_then_8`：请求依次 afterSeq=10、60、61；itemCount 53→54→62（+1、+8）。
- `live_then_persisted`：打开后 itemCount=53；首次 live 54（+1，请求 afterSeq 仍 60）；live 文本变化仍 54（请求 60）；落盘替换仍 54（persistDelta=0，请求仍 60）；下一请求 afterSeq=61；请求序列 `[60,60,60,61]`。
- `anchor_append_10`：加载 50 后追加 10，itemCount 52→62；`scroll.offset 100→100`；锚点 `message.5` 顶部 `(16,304)→(16,304)`；`anchorPreserved=true`。

## 4. 一次性插桩探针（适配后的旧探针，旧断言全部保留 + actualBatch）

- 打开 5 万库：见 2.1；`itemBuilderCalls=53`。
- 运行中 30 s 空轮询：32 次请求；`refreshTailCalls=32`、`refreshNoChangePolls=32`；`rebuildTimelineCalls=0`、`taskRowsBuilt=0`、`timelineValueNotifications=0`、`detailBuilds=0`、`taskActivityCalls=0`。
- 追加 1 条持久事件：1 次轮询；`refreshChangedPolls=1`、`updateTailCalls=1`、`rebuildTimelineCalls=1`、`buildInputEvents=51`、`actualBatch=1`、`taskActivityCalls=1`、`timelineValueNotifications=1`、`detailBuilds=1`、`taskRowsBuilt=1`、`taskRowsCount=51`、`timelineItemCount=51`、`itemBuilderCalls=23`。
- 一次追加 8 条：1 次轮询；`buildInputEvents=59`、`actualBatch=8`、`taskRowsCount=59`、`timelineItemCount=59`、`itemBuilderCalls=31`、通知 1。
- live 首次：1 次轮询；`refreshChangedPolls=1`、`rebuildTimelineCalls=1`、`buildInputEvents=51`、`timelineValueNotifications=1`、`taskRowsBuilt=1`、`taskRowsCount=51`、`itemBuilderCalls=23`。
- live 文本 delta：`refreshNoChangePolls=1`、`liveDeltaPolls=1`、`liveNotifications=1`；重建/行构造 0。
- live 同文本：`refreshNoChangePolls=1`，无通知/重建。30 s 流式：108 次轮询（3.6 次/s），`liveDeltaPolls=108`、`liveNotifications=108`、`refreshNoChangePolls=108`，0 重建/0 行构造/0 页面构建/0 activity 调用。live 空闲 30 s：34 次轮询，0 通知/0 重建。
- todo/updatedAt-only：15 s 17 次轮询，`refreshNoChangePolls=17`，0 重建/0 行构造/0 列表通知/0 页面构建。
- 补丁还原：apply/reverse status=0；`restoredMatchesOriginal=true`、`patchedDiffersFromOriginal=true`；原始/打补丁/还原 sha256 见 `results-v16-retest-probe.json` 与 `instrumentation/RESTORE-EVIDENCE.md`。

## 5. 联合产品回归测试（干净副本，未修改产品源码）

| 套件 | 结果 | 关键记录 |
| --- | --- | --- |
| `bunny_v16_task_test.dart`（A 投影/锚点） | 4/4 PASS | 旧事件 Map 0 读取；迟到文件/决策/取消重试快照；重复 seq 重放一次后恢复；50 条追加 10 条锚点保持 |
| `bunny_v16_combined_test.dart`（联合收件箱隔离） | 2/2 PASS | 同 id 同内容问题切换 owner 不继承旧回答/迟到回执不移除新卡（submit=false/true） |
| `bunny_v16_main_test.dart`（主聊历史） | 10/10 PASS | 5 次进度递增：`**v16 state=5 progress=5 inbox=0 bytes=30400 reused=true**`；同窗相同/更正/分页回显/身份代次/迟到收件箱均通过 |
| `bunny_v16_ui_test.dart`（审批/输入局部更新） | 6/6 PASS | 稳定非空收件箱保页保草稿、同 id 选项变化失效旧答案、队列自动前进（empty=false/true）、最短截止期重折、卡片等价复用/字段替换、浏览器草稿跨后台到达/编辑/撤回保持挂载 |
| `bunny_v16_cost_test.dart`（主聊成本矩阵） | 12/12 PASS | append=false 六轮：`states=5 progress=5 inbox=0 bytes=12500 builds=0 reused=5 replacedRows=0`；append=true 六轮：`builds=5 reused=5 replacedRows=0` |

注：上述为真正的 V16 联合提交测试文件，不包含完整 App 套件、Android 构建或真机。

## 6. 产物与校验

- `dsh-go/tooling/bunny-reliability/v16-telegram-retest/results/results-v16-retest.json`
- `.../results-v16-retest-probe.json`（探针补丁 sha256 `1a19f45b8aafa556baf59b27028f7003caf9741e7a0df9fb056ccfa156eca8f0`）
- 日志：`product-task.log`、`product-combined.log`、`product-main.log`、`product-ui.log`、`product-cost.log`、`retest-oracle.log`、`retest-bench.log`、`retest-widget.log`、`fixture-oracle.log`、`fixture-compare.log`、`fixture-widget.log`、`fixture-probe.log`、`retest-anchor-plan.log`、`probe-flutter.log`。
- 原始 JSON 包含每个样本数组、日志 sha256、适配摘要与完整记录；所有数值均为宿主 Flutter VM 合成测量，不可换算手机 FPS/功耗/系统唤醒。
