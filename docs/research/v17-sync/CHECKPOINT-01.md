# V17 阶段 1 CHECKPOINT · 慢响应、超时与晚响应

分支 `qa/v17-sync`，基线 `cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，独立 worktree `D:/Bunny-V17/MCode01`。只新增 `docs/research/v17-sync/` 与 `dsh-go/tooling/bunny-reliability/v17-sync/`；未改产品源码、锁文件、生成 l10n、CI、签名或上游 pin。

## 已执行（真实时间）

命令（PowerShell，工作目录 `dsh-go/app`）：

```powershell
$env:PUB_CACHE='D:/android-setup/pub-cache'
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'
$env:TMP='D:/Bunny-V17/tmp'; $env:TEMP='D:/Bunny-V17/tmp'
$env:BUNNY_V17_SERVER='.../v17-sync/slow_server.mjs'
$env:BUNNY_V17_LONG='1'
flutter --no-version-check test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v17-sync/client_timeout_test.dart
```

- 环境：Windows 10.0.26300 x64；Flutter 3.47.9 / Dart 3.13.7；Node v24.14.0；离线 `PUB_CACHE=D:/android-setup/pub-cache`（锁中 test_api 0.7.14，离线解析 0.7.12，仅忽略的 .dart_tool 变化；跟踪的 pubspec.lock 与 l10n 生成物已还原）；字体 `D:/toolchains/test-fonts`。
- 原始日志：`docs/research/v17-sync/raw/phase1-client-long.log`（退出码 0，全部通过）；`phase1-home.log`（退出码 0）。
- 真实 BunnyClient 对仅绑定 `127.0.0.1` 的 `slow_server.mjs`，使用真实 HTTP/定时器；客户端通过 mock MethodChannel 取得回环 descriptor 与 64 位十六进制测试 token。Flutter test 默认拦截 HTTP，测试内仅设 `HttpOverrides.global = null` 允许本机回环（测试适配，不改产品）。

## 真实时间结果（n=1 边界矩阵，原始计数来自日志）

快速基线 n=5：直接调用 14.6–32.6 ms，外层 12s 超时包装 13.7–16.1 ms；server 10 次请求 peak inflight=1。

| 读/调用 | 注入 | 结果 | 实测 |
|---|---:|---|---|
| 直接 `BunnyClient.call`（无外层） | 0s | 成功 | 62 ms |
| 直接 | 11.9s 响应头 | 成功 | 11956 ms |
| 直接 | 12.1s 响应头 | 成功 | 12159 ms |
| 直接 | 17s 响应头 | 成功 | 17052 ms |
| 直接 | 45s 响应头 | 成功 | 45059 ms（低于客户端 60s 响应头限制） |
| 直接 | 61s 响应头 | TimeoutException | 60040 ms（60s 响应头超时）；server 在 62.98s 仍正常完成响应 |
| 直接 | 头立即 + 体 11s | TimeoutException | 10064 ms（10s 响应体超时）；server 在 12.98s 发出完整 body，completed=true |
| 直接分段体 | 4 段 × 1.2s | 成功 | 4877 ms |
| 外层 `.timeout(12s)` | 0s | 成功 | 63 ms |
| 外层 | 11.9s 响应头 | 成功 | 11965 ms |
| 外层 | 12.1s | TimeoutException | 12003 ms；底层实际 12180 ms 结束（外层后 +168ms） |
| 外层 | 17s | TimeoutException | 12003 ms；底层 17094 ms 结束（+5082ms） |
| 外层 | 45s | TimeoutException | 12002 ms；底层 45086 ms 结束（+33074ms） |
| 写路由 `send` / `task/answer` / `task/permission` 外层 12s @ 12.1s | 超时 | 三次均 TimeoutException @ ~12002ms；底层 ~12231ms 完成；server 请求数各 **1**，无自动重发 |
| 分段体中断 | 第 3 段后断流 | HttpException | 94 ms；action 请求数 1 且 aborted=true；后续 `state` 成功恢复 |

整批并发（16 请求）server peak in-flight=**14**（快速 0s 的 2 个请求在其它慢请求到达前已结束；其余 14 个同时在途），证明外层 `Future.timeout` 不会取消底层请求。直接客户端无 UI，晚响应写 UI 次数记为 0 只代表无 UI；UI 晚响应另见下。

## 真实 BunnyHome + 可控 Future（虚拟时间，seed 不适用）

`home_timeout_test.dart`（原始日志 `phase1-home.log`，退出码 0）：

- 收件箱：初始立即读取后挂起；12s 超时触发重排，下一次读取在第一次开始后 **16000 ms**（即超时后 4s）；第二次同样间隔 **16000 ms**。超时后迟到完成携带新审批的响应，BunnyHome 重建 **0** 次、卡片不出现（`Future.timeout` 丢弃晚结果），证明 4s 重试且晚响应不写 UI。
- 主聊 progress：初始 state 报告活动轮次可引导；350ms 后第一次 progress 挂起，12s 后超时。结果 `failed=true, waiting=false`；`bunny.stop` 与 `bunny.steer` 均消失，`bunny.reconnect` 出现；5s 内无自动 progress 重试；无自动 stop/send；晚完成 progress 的 UI 重建 0 次。state 中轮次仍为 active（未被取消），点击重试后重新读取 state，停止/引导恢复，二者各成功执行 1 次（stop 携带原 turn id；send 携带 steer.turn/session）。结论：progress 超时后运行本身未被取消，但停止与引导在手动重试前不可用；不会自动重发。

## 真实 BunnyTaskDetailPage + 可控 Future（虚拟时间）

`task_detail_timeout_test.dart`（原始日志 `phase1-task-detail.log`，退出码 0，6/6）：

- 首次 `_load`：唯一一次 `task` 读取挂起 12s 超时 -> 显示错误页与重试按钮；之后 20s 内无自动重试（`task` 调用仍=1）；超时后迟到响应 UI 重建=0、错误页保留；点击重试发出第 2 次 `task` 调用并成功恢复。
- `_refreshTail`：初始 `task` 读取成功（保留最后时间线），650ms 后第 2 次尾读挂起 12s 超时 -> 最后一次好时间线保留、无错误横幅；超时后 finally 重新排程，再 650ms 发出第 3 次 `task` 读取（不并发重叠）。
- 显式刷新：点击刷新（第 2 次 `task`）挂起 12s 超时 -> 显示「刷新失败，已保留上次状态。请核对后再操作。」并保留原时间线。
- `_stopTask`：确认停止后 `task/stop` 只发 1 次，挂起 12s 超时 -> 显示「停止结果未确认，请刷新核对」，并触发重新 `task` 读取（随后 5s 内持续 tail poll 增加读取次数）；额外等待 5s 后 `task/stop` 仍=1，无自动重发。
- `_sendAppend`：发送追加后 `task/append` 只发 1 次，挂起 15s 超时 -> 显示操作错误；额外 5s 后 `task/append` 仍=1，无自动重发。
- `_loadMore`：初始两段读取（首段 + 自动补前 50 条）后点「加载更多」发出第 3 次 `task` 并挂起 12s -> 显示 `bunny.task.loadMoreError`，按钮仍可用；超时后 700ms 轮询恢复，`task` 调用增至 4。

## 边界与未测

- 真实时间矩阵仅 n=1（每边界）；延迟值受 Windows 调度与 Dart 定时器粒度影响（约 ±60ms）。快速基线 n=5 中位数：直接 16.1ms，范围 14.6–32.6；外层 15.0ms，范围 13.7–16.1（延迟分位数样本过少不报 p95/p99）。
- `_request` 的 10s 连接/openUrl 超时未单独注入（仅本地连接立即成功）。
- 这是宿主机回环与 widget 虚拟时间结果，不能换算 Android 真机时延、帧率或耗电。未测真实 Android 线程/网络、后台系统限制、真实模型。
- 产品代码零改动；原始既有测试未在此阶段全量运行。
