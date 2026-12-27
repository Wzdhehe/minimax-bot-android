# 08 诊断日志（74207c984 及后续）

实现位置：Node `dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs`（约 140 行）、`bunny-preview.mjs` `runtimeDiagnostics(now)` 与 `/bunny/diagnostics`、`bunny-stream-v3.mjs` `onDiagnosticRetry`、`bunny-text-executor.mjs` `publicChatCode`；Flutter `bunny_diagnostics.dart`（604 行，`BunnyLog`/`exportBunnyLog`）、`BunnyClient._trace`（`bunny_home.dart:83-118`）；Kotlin `diagnostics/BunnyProcessSample.kt` + `DiagnosticsPlugin.kt`（MethodChannel `dsh/diagnostics` `bunnySample`）。

## 1. 十四个检查项逐一回答

| # | 问题 | 结论与证据 |
|---|---|---|
| 1 | 区分审批已允许与工具执行失败 | 是：`begin(run)` 记 `approval allowed/denied`（tool 白名单），工具完成记 `tool executed/failed`，失败带 `code`（如 permission_denied）；r07 用例验证失败 event 仍在 failures 环 |
| 2 | 区分模型/网络/业务失败 | 是：`model failed` 带 code（provider_rate_limit/provider_timeout/provider_network 等）；turn failed 带 code；tool failed 带 tool code；r01/r07 验证映射 |
| 3 | 识别 SSE 重试、超时、首事件耗时 | 是：`model.retry({code,retries,ms})`、`event()` 记 `firstEventMs`、`finish()` 记 `ms/retries`；r07 第 3 项断言 firstEventMs=3520、retries=1 |
| 4 | 识别浏览器网页加载失败 | 部分：code 白名单含 page_network/page_blocked/page_timeout/page_interrupted/protected_page/stale_ref/browser_timeout 等，但 `runtimeDiagnostics` 只记录工具/模型/回合，不接收 WebView 内部页面事件；需从工具失败 result.error 映射（r07 code 映射已验） |
| 5 | 识别任务派工成功但后续回复失败 | 部分：主聊 turn/tool/approval 与 task 角色可区分；派工成功以工具结果与 `confirmedDispatch` 发布，但“派工成功后回复失败”在 trace 中只能靠 tool executed + turn failed 推断，没有独立 dispatch 事件 |
| 6 | 长时间正常轮询后保留历史错误 | 是：`failures` 独立环 24 条；r07 用 300 个健康回合（1500+ 事件）验证早期 tool/model 失败仍在 failures |
| 7 | 识别性能异常和请求风暴 | 部分：Flutter `BunnyLog` 按 action 统计 count/totalMs/maxMs/exceptions（`bunny_diagnostics.dart:322-329`）、帧耗时分级 over8333/16667/33333us、slow 帧计数、0–32 个 30s 进程采样；Node events 有 `ms`；**没有**跨 action 的请求速率阈值/告警字段，需要人工看导出 |
| 8 | Node/Flutter/Kotlin 日志关联 | 部分：`turn` 序号 + `atMs` + `seq` 在 Node 内可关联；Flutter `events` 为 ISO 时间无 turnId；Kotlin 只读进程采样；三者靠导出时间窗口对齐，缺统一 trace/session id |
| 9 | 进程重启后丢失证据 | 全部内存环：Node events/failures/samples、Flutter events/faults/samples/tools、Kotlin 无持久化；重启后仅剩 `appErrorLog` 与持久化权限/任务记录；导出报告标注 `scope: current app process` |
| 10 | 日志自身 CPU/内存/定时器负担 | 低：Node 无定时器（事件驱动 + snapshot 强制采样），r07/bench 10000 回合 98.12ms（9.81µs/回合）；Flutter `sample()` 30s 限频（`bunny_diagnostics.dart:289-320`）、记录合并；帧回调只在主聊 `watchFrames` 期间存在 |
| 11 | 严格容量上限 | 是：96/24/32（Node）、200/32/32/60/16（Flutter）、`_tools` 60；r07 5000/10000 回合与 bench 验证 JSON 约 13.9 KB |
| 12 | 导出失败是否影响聊天 | 否：`exportBunnyLog` 捕获全部异常并只提示保存失败（`bunny_diagnostics.dart:548-604`，catch `:598-603`）；`sample` 1s 超时、`runtimeTrace` 2s、原生 info/status 各 2s，均在导出动作内 |
| 13 | runtime 不可用时降级导出 | 是：`_trace(raw)` 对非 Map/无 events 返回 `{'available':false}`，其余 Flutter 事件/采样/原生信息仍输出（`bunny_diagnostics.dart:353-390, 487-545`）；`/bunny/diagnostics` 认证 GET（需运行时在线） |
| 14 | 时间戳与耗时正确关联 | Node 使用注入 `now` 的单调整时钟计算 `ms/firstEventMs`（r07 验证）；Flutter `at` UTC ISO + `_elapsed` 用于采样节流；Kotlin `uptimeMs/cpuMs` 来自 SystemClock/Process |

## 2. 诊断能力矩阵

| 故障 | 当前可见字段 | 能否定位 | 缺失字段 | 建议 |
|---|---|---|---|---|
| 审批允许但工具未执行 | approval allowed + 无 tool started | 部分（可看出未开始） | 排队状态/排队耗时、队列丢弃原因 | 增加 `approval queued/expired` 事件与 requestId 仅存哈希？当前状态行可加 `queueMs` |
| 工具执行失败 | tool failed + code + ms + step | 是 | 参数与错误原文（有意不存） | 保留白名单 code，补充 result 是否截断标志 |
| 模型限流/超时/网络 | model retry/failed + code + retries + ms + firstEventMs | 是 | HTTP 状态未入 trace（仅经 code） | 保留 code；可选白名单 http 数值 |
| SSE 首事件慢 | model started/completed + firstEventMs | 是 | — | — |
| 网页加载失败 | tool failed code=page_*（若有） | 部分 | 当前 URL 主机（不可存全 URL）、WebView 错误码 | 记录 URL 主机哈希或 phase 枚举，不存查询串 |
| 派工成功后续失败 | tool executed + 派发回执 + turn failed | 部分 | 独立 dispatch 事件（taskId 不能明文？可用序号） | 加 `dispatch accepted step=N` 与关联 task turn 序号 |
| 长轮询后历史错误 | failures 环 24 | 是 | 超过 24 条的更早失败 | 容量已平衡；可加失败总数计数 |
| 请求风暴 | Flutter requests count/maxMs、frame over 计数 | 人工判断 | 每秒速率、告警阈值 | 导出增加 `requestsPerMinute`（基于 200 事件窗口） |
| 三端关联 | atMs/ISO 时间、turn | 弱 | 统一 trace id | 主聊/任务创建时生成随机短 trace 并贯穿 Flutter/Node（不入历史正文） |
| 重启前证据 | 无 | 否 | 任何持久化 | 若产品需要，可落盘最近 32 条失败（脱敏后）；注意容量与隐私 |

## 3. 脱敏验证（r07，CONFIRMED）

注入 10 类合成敏感串：API Key（sk-ant-…/sk-proj-…）、Authorization Bearer、Cookie、聊天正文、用户目录（C:\Users\alice…、/data/user/0/…）、URL 查询参数（?q=secret-query）、模型返回原文、工具参数（{id:"f1",folder:"Trash"}）、任意异常字符串，分布在 error.message/code/status/result/unknown tool name 中，跑 5000 回合后断言导出快照：
- 所有敏感串不出现（含 'private'、'?q='）；事件行只有 16 个白名单字段；`code` 形如 `^[a-z_]+$`；
- 快照 events≤96、failures≤24、samples≤32，JSON 约 13.9 KB。

发现 **DEF-V4-005（P3）**：Flutter `BunnyLog._actions`（`bunny_diagnostics.dart:20-51`）缺少 `'diagnostics'`，而 `BunnyClient._diagnostics()` 以 action=`diagnostics` 调 `_request`（`bunny_home.dart:120-123`），`_trace` 仍调用 `bunnyLog.record('diagnostics', code, ms:…)`（`:97-99, 101-113`）→ 被归入 `other`；诊断导出自身耗时/失败无法在报告中识别。修复：白名单加入 `diagnostics`（同步 Kotlin/Node 文档无需改动），加回归测试。

## 4. 限制

- 本轮无法编译 APK，Kotlin `BunnyProcessSample` 仅静态审查（`Process.getElapsedCpuTime`、`BatteryManager` 容量、`PowerManager.isPowerSaveMode`、API≥29 thermalStatus；设备级数值明确注释为 device-wide，不是每应用能耗）。
- 未收集真机日志原件（禁止连接手机）；导出降级路径由 Dart 静态与 Node 测试覆盖，Flutter 运行未执行。
