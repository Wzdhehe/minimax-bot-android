# MCode08 四场景复验与扩展夹具结果

## 环境与可复现参数

- 被测基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`（`HEAD`、树 `4c278f3c5b043a5ab87bd66a8b7d818ee91248e4`）；
  独立工作树 `/workspace/v16/flutter`，分支 `qa/v16-flutter`；产品 app 树与基线一致（`appMatchesBaseline=true`，
  允许目录外工作树改动为空）。
- 运行：Flutter 3.50.4 / Dart 3.14.4，Linux x86\_64 Flutter 测试绑定；
  `BUNNY_PREVIEW=true`、`V10_WIRING=true`；`--concurrency=1`；seed `20261230`，预热 1 次 + 实测 5 次（每轮重新挂载组件树）。
- 插桩只在一次性副本中叠加测试文件；运行后删除叠加文件并比对树哈希（`evidence/instrumentation/restore.json`，
  `productRestored=true`、`overlayRemoved=true`）。
- 原有 MCode08 夹具可直接取得（`/workspace/v15/surface`），本仓将其逐字副本作为同环境参考（
  `mcode08_reference_perf_test.dart`），另提供保留相同合成载荷/时序的扩展夹具 `v16_flutter_perf_test.dart`。
- 所有指标为测试绑定计数（模拟时间、假客户端、
  mock MethodChannel）：**不是手机帧率、CPU 或功耗**；未构建 APK/未用真机/未用真实账号或付费模型。

## 一、原夹具同环境参考（单次，可逐项与 MCode08 对比）

命令：`evidence/flutter-mcode08-reference.log`（`EXIT=0`，4/4 通过）

| 场景（合成载荷/时序同 MCode08） | 读请求 | 重建 | 帧请求 | 计时器唤醒 | 结束标志 |
|---|---:|---:|---:|---:|---|
| `idle_main_600s`：主聊 24 行，收件箱空闲，600 s 模拟 | 23（全 `task/inbox`） | 0 | 0 | 24 | `inboxReads=23` |
| `main_browser_approval_60s`：主聊+浏览器 live+草稿，t=8 s 到达 1 权限+1 提问，60 s | 15（全 `task/inbox`） | 8077 | 59 | 136 | `draftVisible=true`, `approvalRestoreShown=true` |
| `busy_main_typing_20`：主聊运行中 `canSteer=true`，20 次输入，20 s | 34（`progress` 29 + `task/inbox` 5） | 1640 | 40 | 130 | `draftValue=输入-20` |
| `task_detail_running_60s`：任务详情运行中，60 s | 61（全 `task`） | 240 | 61 | 107 | `taskReads=61` |

与 MCode08 V15 报告（`/workspace/v15/surface/docs/research/v15-surface/performance/PERF.md`）逐项一致：
23/0/0/24、15/8077/59/136、34/1640/40/130、61/240/61/107。V14→V15 的变化（40→136 唤醒、25→59 帧、
999→1640 重建）在本环境同样被原夹具复现，且 V15 保留草稿与折叠入口（`draftVisible=true`、`approvalRestoreShown=true`）。

## 二、扩展夹具（5 次实测 + 1 次预热，中位数与范围）

完整原始数据：`evidence/summary.json`、`evidence/flutter.log`、`evidence/v16-instrumentation.json`。
所有场景 5 次实测的 min = median = max（同值，范围写成 `[中位, 中位]`），因此下表列 `n=5` 与中位数（范围）。
`已加载/DB/渲染` 分开列出：

| 场景 | n/范围 | 已加载 | DB 总量 | 渲染行 | 读请求 | 重建 | 帧 | 唤醒 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `idle_main_600s` | 5 [23,23]（唤醒） | 24 | 24 | 8 | 23 | 0 | 0 | 23 |
| `main_browser_approval_60s` | 5 [136,136] | 4 | 4 | 4 | 15 | 8077 | 59 | 136 |
| `main_browser_approval_60s_unfocused` | 5 [16,16] | 4 | 4 | 4 | 15 | 8077 | 15 | 16 |
| `main_browser_approval_60s_covered` | 5 [15,15] | 4 | 4 | 4 | 15 | 8053 | 15 | 15 |
| `main_browser_approval_60s_background` | 5 [121,121] | 4 | 4 | 4 | 0 | 0 | 0 | 121 |
| `main_browser_approval_20s_dispose` | 5 [46,46] | 4 | 4 | 4 | 5 | 2327 | 19 | 46 |
| `busy_main_typing_20` | 5 [130,130] | 24 | 24 | 7 | 34 | 1640 | 40 | 130 |
| `busy_main_idle_nofocus_20s` | 5 [50,50] | 24 | 24 | 7 | 34 | 80 | 21 | 50 |
| `busy_main_idle_focus_20s` | 5 [92,92] | 24 | 24 | 7 | 34 | 85 | 20 | 92 |
| `keyboard_inset_20s` | 5 [92,92] | 24 | 24 | 7 | 34 | 1049 | 22 | 92 |
| `history_paged_600_24` | 5 [1,1]（唤醒） | 24→48 | 600 | 6→8 | 2 | 858 | 2 | 1 |
| `task_detail_running_60s` | 5 [107,107] | 0 | 0 | 0 | 61 | 240 | 61 | 107 |

注：范围完整值均相同（例：`main_browser_approval_60s` 的 rebuilds 5 次均为 8077，frames 均为 59，唤醒均为 136）；
`history_paged_600_24` 的已加载从 24 增到 48（`itemCount` 25→49，减 1 个“加载更早”尾行），数据库总量 600，
实际渲染行 6→8；第二次报告与 `task_detail` 的 `loaded/db/rendered` 为 0 是因为该场景没有消息列表（任务详情事件时间线）。

### 与 MCode08 口径的差异说明

- **空闲唤醒 24 vs 23**：原夹具的窗口包含边界处一次初始唤醒（`timerWakeups=24`、`reads=23`）；
  扩展夹具在 `_begin` 完成初始 `pump` 后重置计数窗口，实测稳定为 23 次唤醒、23 次 `task/inbox` 读（预热轮为 24，因为
  预热轮继承了一次跨轮边界 timer）。其余场景的读/重建/帧/唤醒与原夹具完全一致。此 1 次差为测试窗口边界，
  不是 V15/V16 产品差异；原夹具参考结果已作为直接可比的权威复验值保留。
- **忙碌输入 20 次**：扩展夹具的 `timer_other=20` 来自 `TestWidgetsFlutterBinding.idle`（每次 `tester.enterText` 的测试绑定
  `Timer.run`），不属于产品定时器；产品调用栈的来源为 60 光标 + 34 轮询 + 16 动画，共 110，加测试绑定 20 得 130。

## 三、当前 `bunny-preview.mjs` 的 `taskReport` 契约

- 静态核实（基线 `bunny-preview.mjs:1143-1151`）：hydrate 输出 `taskReport:{reportKey, taskId, title, state, createdAtMs}`，
  恰好 5 个键；同一 hydrate 构造中不含旧 `reportReply` 字段（runner 检查 `oldReportReplyFieldInTaskReportRow=false`）。
- 行为路径：`taskReportMessageId`（`bunny-preview.mjs:73,1507,1516`）按 `reportKey` 定位报告消息；
  `bunny-task-reports.mjs:83` `taskReportKey` 生成键；`bunny-preview.mjs:1177,1495` 使用任务报告存储。
- 本次报告与夹具**没有**把旧 `reportReply` 混入 `taskReport` 行或作字段替代；runner 的 `taskReportContract.passed=true`。
  本轮未启动真实 Preview/宿主服务对 `taskReport` 做端到端投递实测（仅源码契约 + 静态检查），列为未覆盖项。

## 四、未覆盖/不能运行项

- Android ARM64 真机/APK/WebView、真实浏览器页面、系统刷新率、真实 IME 键盘、功耗/温度：
  本环境无 Android SDK/NDK/adb/设备，且产品基线未改；不能用宿主计数换算设备帧率或功耗。
- 真实 MiniMax 账号、付费模型、真实网络服务未使用（全部合成数据/假客户端）。
- 未构建 APK、未发布、未改锁文件/CI/签名/上游 pin/原测试断言。
- 上游 `flyerhq/flutter_chat_ui` 已成功只读取得（供 02 文档对照），无“上游拿不到”阻塞。
