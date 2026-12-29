# 06 · 通知唤醒查询与 send_to_user / SSE（V14 联合调整）

**对象**：V14 修改 `bunny-task-scheduler.mjs` / `bunny-preview.mjs` 的通知批量状态读取与进度发布。`notify-wake-probe.mjs` 直接 import 真实 scheduler 模块（未改源码），对 SQL 逐条计数；5 次采样为预热后（1 warmup + 5 measured，中位与范围）。

## 1. 唤醒 SQL 次数（V14 23/23 通过；`notify-wake-v14.json`）

| 任务数 | V14 SQL/轮 | V14 其中状态查询/轮 | V14 中位 ms [最小,最大] | V13 SQL/轮 | V13 其中状态查询/轮 | V13 中位 ms [最小,最大] |
| ---: | ---: | ---: | --- | ---: | ---: | --- |
| 0 | 1（requestSelect 1） | 0 | 0.013 [0.012, 0.034] | 1 | 0 | 0.018 [0.012, 0.034] |
| 1 | 2（requestSelect 1 + state 1） | 1（ids=1） | 0.089 [0.069, 0.104] | 2 | 1 | 0.070 [0.053, 0.105] |
| 64 | 2 | 1（ids=64） | 1.115 [0.744, 1.161] | 65 | 64 | 1.691 [1.091, 1.756] |
| 256 | 2 | **1**（ids=256） | 3.951 [3.480, 6.709] | 257 | 256 | 4.580 [3.496, 5.167] |

- 256 项同一轮状态查询降至 **1 次**（requestSelect 单独计 1 次，共 2 SQL）；V13 为 256 次状态查询 + 1 次 requestSelect。
- **状态即时变化**（256 项）：`before=false → after=true → back=false`；变化与恢复均在同一轮生效，状态查询保持每轮 1 次（3 轮共 3 次状态查询，ids 最大 256）。
- **缺行初始化**（64 项）：无 seed 写入，可在同轮补齐行并只查 1 次状态，`wake=false`。
- **过期审批**：过期前 pending 且不 wake；到期/推进后 `status=expired`、runtime `{state:"failed",error:"permission_expired"}`、taskState failed、wake=false；2 条 SQL（requestSelect+state）。
- **账号隔离**：隐藏账户的 running 任务不进入 state ids、不触发 wake（`hiddenIncluded=false`，捕获 ids=64）；取消隐藏后恢复 wake=true；2 轮共 4 条 SQL、每轮 1 次状态查询。V13 基线在隐藏任务隔离、1/64/256 批量计数上共 5 条断言失败。
- V13 对照结果：18/23 通过、5 失败（N1 1/64/256、N2、N5）。

## 2. `send_to_user` 分段发布 vs SSE token

| 项 | V14 实测 |
| --- | --- |
| 真实 `coordinate()`（`bunny-actions.mjs`）一次 `send_to_user` 两段 | `progress=2`，`publishCalls=1`（publishedParts=2），progress patch 2 次（`reply-0`/`reply-1`），结果“结论 C” |
| 重复相同分段 | 不重复发布（publish 仍 1 次、2 patch） |
| 终局发布 | 只发布新段，terminal 对旧 progress 去重（`progress` 仍为 2） |
| 纯 SSE token（3 token） | `progress=0`，`publishCalls=0`，文本“流式token完成” |
| 源码核对 | `bunny-preview.mjs:802-805` 中 `progress` 仅在 `publish(parts)` 回调内按 `parts.length` 累加；SSE token 不经过该回调 |
| 边界 | 使用真实 `coordinate()` + 与 preview 相同形态的 publish 回调；**未启动完整 Preview HTTP 服务**（未执行 `test-bunny-chat-preview.py`） |

## 3. 通知 QA 复跑（V13 基线工具，在 V14 上执行）

| 项 | 结果 |
| --- | --- |
| Node 夹具（`node-results.json`） | 6/6 通过，0 失败 |
| Android 夹具（`android-results.json`） | 18 通过，**1 失败：A15** `duplicate after simulated abrupt kill window: expected=1 actual=2`（DEF-V14-01，已知红测，不计通过） |
| 既有 Kotlin 纯测试（`unmodified-tests.json`） | 24/24，exit 0；3 个既有 Node 测试 exit 0 |
| Node benchmark（5 次中位） | `schedules.tick 25 reminders ×100` 40.52 ms；`wakeRuntime.checkTime ×200k` 4.65 ms；`nextDaily ×20k` 2,278.70 ms |
| JVM benchmark（5 次中位） | `BunnyPollCadence.next ×2e6` 4.90 ms；`BunnyWakePlan.due ×2e6` 1.71 ms；`BunnyNoticeLedger.update ×50k` 53.69 ms |

边界：Node/JVM 微基准只是宿主 CPU 墙钟，不是手机耗电、系统唤醒或 FPS；真实 Android 通知渠道、锁屏、Doze 未测。A15 对应用户可见的“落盘前意外终止可能重复投递”窗口，V14 未修复；按用户要求仍按失败项列出，未计入通过。
