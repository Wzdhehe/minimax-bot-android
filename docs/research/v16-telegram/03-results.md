# V16 结果明细（原始数值与复现方式）

- 运行：`node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs --root /workspace/v16-telegram --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 --with-probe`
- HEAD：`2335517184bbb50ae05b49c20772f4c023c64792`，tree `4c278f3c5b043a5ab87bd66a8b7d818ee91248e4`，分支 `qa/v16-telegram`；`productCheck.headMatches=true`。
- 环境：Linux x64 沙箱，Node `v22.19.0`，Flutter `3.50.4` / Dart 3.14.4，测试使用 Flutter 测试 VM 与离线 `PUB_CACHE`；全部合成数据。
- 总体：`results-v16.json.ok=true`；bench/oracle/widget/probe 全部 PASS；探针补丁反向还原哈希一致。

## 1. 全量重建耗时（ms，warmup=2，n=5，中位数 [min, max]）

| 已加载事件 | 打开全量 | 单条追加全量 | 8 条批量全量 | 单条增量候选* | 8 条批量增量候选* |
| --- | --- | --- | --- | --- | --- |
| 50 | 0.379 [0.335, 0.59] | 0.544 [0.342, 18.607] | 0.623 [0.613, 0.627] | — | — |
| 1k | 6.292 [6.215, 6.64] | 5.901 [5.781, 6.417] | 5.943 [5.542, 41.517] | 0.881 [0.8, 1.855] | 0.255 [0.221, 0.543] |
| 10k | 9.126 [8.747, 10.761] | 9.291 [9.189, 15.817] | 9.165 [8.796, 9.502] | 0.687 [0.645, 0.699] | 0.698 [0.655, 0.894] |
| 50k | 105.096 [72.8, 129.397] | 82.71 [68.328, 124.872] | 104.238 [91.857, 126.778] | 7.957 [4.768, 10.005] | 5.208 [4.474, 9.278] |

- `*` 增量候选只是夹具侧（`v16_support.dart`）的参考实现，不是产品代码；每档 1k/10k/50k 在计时前先验证其与全量 `bunnyBuildTaskTimeline` 输出一致（`matchesFullOnAppend1=true`），10k/50k 的 oracle 校验只比较一次单条追加结果，不整段快照（大对象编码成本高）。
- 50 档单条追加有 1 个 18.607 ms 离群样本（GC/调度），因此同时报告范围与中位数；不删样本。
- `live_only`（单条 live thinking 构建）：中位 0 ms，样本 `[0.001, 0.001, 0, 0, 0]` ms（低于本地计时器分辨率）。

## 2. 构建与扫描工作量（每场景一次计数，单位=次）

| 已加载事件（追加 1 条输入长度） | 复制事件 | 外层列表复制 | 镜像排序比较 | Map 读取+contains+迭代总量 | 其中 reads/contains | 输出 timeline item | 活动扫描事件数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50（51） | 51 | 1 | 122 | 953 | 932 / 21 | 33 | 1 |
| 1k（1001） | 1,001 | 1 | 6,460 | 27,070 | 26,632 / 438 | 651 | 7 |
| 10k（10001） | 10,001 | 1 | 90,940 | 323,236 | 318,861 / 4,375 | 6,492 | 2 |
| 50k（50001） | 50,001 | 1 | 519,814 | 1,746,403 | 1,724,528 / 21,875 | 32,399 | 2 |

- `复制事件` = 构建器输入事件数（`[...events]`）；`外层列表复制` = `_rebuildTimeline` 的 `[..._events, ?_live]`，源码证据而非计数探针；`镜像排序比较` 在同一输入顺序上用镜像比较器计数（产品排序用内置 `List.sort`，未插桩）；Map 操作通过包装夹具 Map 统计，含排序时读取 `seq` 的比较读取。
- 活动摘要：上述流尾部实际只扫 1–7 条，`bunnyTaskActivity` 计时在 0.002–0.008 ms 量级；另造 70 条无屏障 `tool.finished` 尾部的最坏情况，扫满 64 条，中位 0.07 ms [0.065, 0.078]，Map 操作 192 次。
- `dbTotalEvents`：仅“默认打开 5 万库”场景与测试/WIDGET 记录区分数据库总量 50000 与已加载 50；1k/10k/50k 预加载基准中数据库总量=已加载量。`renderedRowsProxy` 在纯函数基准里等同 `outputTimelineItems`，真实渲染挂载量由探针 `itemBuilderCalls` 给出（首屏 53、追加 1 条 23、批量 8 条 31；不是屏幕子视图总数而是本次构建调用次数）。

## 3. 增量 oracle 原始摘要

`results-v16.json.tests.oracle.records`：

- `random-step-compare`：`seeds=[1,7,20261230,424242,99991]`，`stepsCompared=425`，`mismatches=0`，`fallbacks=325`，`oldCardChangesObserved=279`，`droppedEventsObserved=135`；mutationExamples 均为 tool 卡（tool.finished/artifact 挂载引起），实际随机流也包含 request.resolved/round.ended 对旧卡修改（由快照比对覆盖）。
- `targeted-fixtures`：
  - 定向 60 事件 fixture：输出 53 项、2 张 tool 卡（`call-x` seq=3 被 seq=51 finished 合并，durationMs=321，artifacts=1；`call-y` 带 permissionRequestId=req-1）、1 个 request 卡（seq=53，status=answered、decision=allow、resolvedAtMs 来自 seq=55）、1 个 stage（seq=57，durationMs=13）、1 个 terminal（seq=59），permission 类型的 message.user 被跳过；与全量完全一致。
  - `default50`: 50 事件→32 项（无合并回退）。
  - `liveOnly`: 单条构建=1 项，id `thinking:r-live:2`，持久事件快照不变。
  - `outOfOrderAndPrepend`: 旧页前插后首项 seq=901（fallback=1）；再追加 ahead seq=2000 与较小 seq 批次后末项 seq=2000（fallback=2），均与全量一致。
  - `activity`: 屏障后只扫 4 条，返回最近未结束工具的 `运行脚本`。

## 4. 干净控件契约（`BunnyTaskDetailPage`）

- `open_50000`：请求体仅 `{"sessionId":"task-1"}`、`{"sessionId":"task-1","afterSeq":49950}`；无 `limit` 大于 50 的请求；`BunnyChatList.itemCount=53`（50 行 + 2 前缀 + 1 尾部）；`bunny.task.message.50000` 可见、`...message.1` 与 `...message.49951` 未构建/不可见。
- `append_1_then_8`：请求体依次 `{sessionId}`、`{sessionId, afterSeq:10}`（初始尾部窗口）、`{sessionId, afterSeq:60}`、`{sessionId, afterSeq:61}`；`itemCount` 53→54（+1）→62（+8）。
- `live_only`：打开后 `itemCount=53`；首次 live 出现 54（仅多 1 条临时 thinking 行）；live 文本变化后仍 54；后续轮询请求 `afterSeq` 始终 60（cursor 不前进）；持久消息行数不变。

## 5. 一次性插桩探针（仅临时副本）

`results-v16-probe.json` 与 `probe-flutter.log`：

- 打开 50k 库：`_updateTailCalls=1`、`_rebuildTimeline=1`、`buildInputEvents=50`、`taskActivityCalls=1`（扫描 1 条）、`timelineValueNotifications=1`、`detailBuilds=1`、`taskRowsBuilt=1`（50 行）、`itemBuilderCalls=53`。
- 运行中 30 s 空轮询：请求 32 次、`refreshTailCalls=32`、`refreshNoChangePolls=32`；`rebuildTimelineCalls=0`、`taskRowsBuilt=0`、`timelineValueNotifications=0`、`detailBuilds=0`、`taskActivityCalls=0`。
- 追加 1 条持久事件：1 次轮询；`refreshChangedPolls=1`、`updateTailCalls=1`、`rebuildTimelineCalls=1`、`buildInputEvents=51`、`taskActivityCalls=1`、`timelineValueNotifications=1`、`detailBuilds=1`、`taskRowsBuilt=1`（51 行）、`itemBuilderCalls=23`。
- 一次批量追加 8 条：同样 1 次重建，`buildInputEvents=59`、`taskRowsBuilt=1`（59 行）、`itemBuilderCalls=31`、通知仍 1 次。
- live：首次出现触发 1 次全量重建（输入 51，因为 `_updateTail` 中 `_live != null`）；随后文本 delta 走 `liveDeltaPolls=1`、`liveNotifications=1`、`refreshNoChangePolls=1`，`rebuildTimelineCalls=0`；30 s 流式文本变化：108 次轮询（3.6 次/秒）、108 次 `liveDeltaPolls`/`liveNotifications`、`refreshNoChangePolls=108`、0 次全量重建/0 页面重建/0 `taskActivityCalls`；live 空闲 30 s（文本不变）请求 34 次、0 通知/0 重建。
- todo/updatedAt-only：15 s 17 次轮询、`refreshNoChangePolls=17`、0 重建/0 行构造/0 列表通知/0 页面重建。
- 还原证据：patch apply/reverse 均 status=0；4 个被改文件 + 新增 `v16_diag.dart` 均被反向补丁处理；还原后 4 文件 sha256 与原始逐一相同，`restoredMatchesOriginal=true`，`patchedDiffersFromOriginal=true`（见 `instrumentation/RESTORE-EVIDENCE.md`）。

## 6. 不能跑的项目（如实列出）

- 无 Android ARM64 真机/模拟器；无 APK 构建、签名、安装、真实 WebView/键盘/刷新率/功耗/Doze 测量。
- 未运行上游 Telegram Android 工程（离线缺 Gradle/Android 依赖），未取得 `MessagesAdapter.java`（404）。
- 未使用真实账号、付费模型或手机；所有事件/任务/权限/请求均为合成。
- 未测微信/QQ 内部实现，未做任何相关推断。

## 7. 原始文件

- `results/results-v16.json`（含全部样本数组、工作量、oracle 完整记录、widget 记录、环境、日志 sha256）
- `results/results-v16-probe.json`（含 3 组探针记录与补丁前后哈希）
- `results/bench-flutter.log`、`oracle-flutter.log`、`widget-flutter.log`、`probe-flutter.log`
