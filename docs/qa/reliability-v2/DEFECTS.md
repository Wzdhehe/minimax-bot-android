<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V2 缺陷与设计边界（DEFECTS）

- 上游仓库：`Wzdhehe/minimax-bot-android`，分支 `feat/t-plugins`
- 基线提交：`7017a4b6ed7abbd4a568900c9792be33e70b8220`
- 证据等级：`CONFIRMED`（本机可重复执行并观察）/ `STATIC`（静态代码审计）/ `SUSPECTED` / `BLOCKED`（环境不可验证）/ `DESIGN`（产品既定边界）
- 机器可读版本：[defects.json](defects.json)

## 1. 已确认缺陷

### DEF-V2-01 取消模型回合泄露 DOMException AbortError，丢失稳定的 broker_cancelled 错误码

| 字段 | 内容 |
| --- | --- |
| 编号 | DEF-V2-01 |
| 严重级别 | **MEDIUM**（P2，错误分类契约不一致；不影响取消速度与副作用隔离） |
| 证据等级 | **CONFIRMED** |
| 基线 SHA | `7017a4b6ed7abbd4a568900c9792be33e70b8220` |
| 标题 | 取消模型回合经由 `streamSafely` 泄露 `DOMException AbortError`，丢失稳定的 `broker_cancelled` 错误码 |
| 文件 / 行号 | `dsh-go/tooling/android-node-probe/bunny-stream-v3.mjs:55-57`（`stopped` Promise 用 `reject(signal.reason)`，第 56 行 `onAbort`）<br>`dsh-go/tooling/android-node-probe/bunny-stream-v3.mjs:80`（`signal.throwIfAborted()`）<br>`dsh-go/tooling/android-node-probe/bunny-stream-v3.mjs:82-92`（catch 只保留 `code==='broker_cancelled'`，第 91 行判定失败后第 92 行再次 `throwIfAborted()` 抛出 DOMException）<br>`dsh-go/tooling/android-node-probe/bunny-actions.mjs:1451`（`coordinate()` 调用 `streamSafely` 的入口）<br>对照：直接 broker 客户端 `dsh-go/runtime/minimax-bot-host/model-broker.mjs:120` 返回 `BrokerError('broker_cancelled')` |
| 触发条件 | 调用方在模型请求进行中通过 `AbortController.abort()` 取消，且回合走 `coordinate()` → `streamSafely()` 路径（任务与主聊的正常模型回合都走这里）。`stopped` Promise 以 `signal.reason`（`DOMException AbortError`，`code=20`）拒绝；`Promise.race([result, stopped])` 的拒绝先被 catch 为 `failure`，因 `code` 不是 `'broker_cancelled'`，第 91 行不重抛；随后第 92 行 `options.signal.throwIfAborted()` 抛出 DOMException，覆盖了 broker 客户端已经分类好的稳定错误。 |
| 最小复现命令 | `node dsh-go/tooling/bunny-reliability/v2/fixtures/def-v2-01-cancel-probe.mjs`（**exit=1 表示缺陷仍存在**；JSON 结果写入 stdout，可另存文件） |
| 预期 | `viaCoordinate.error.code === 'broker_cancelled'`（与直接调用 broker 客户端一致；调用方可用稳定错误码区分用户取消/超时/网络错误） |
| 实际 | `viaCoordinate.error` 为 `DOMException`：`name='AbortError'`、`code=20`、`message='This operation was aborted'`；同一次运行里 `directClient.error.code='broker_cancelled'`。取消本身仍快速返回（约 28 ms）、只发 1 个请求、迟到响应被跳过（`lateSkipped=true`）、无文件副作用、无事件泄露。 |
| 复现次数 | **3/3**（每次运行 exit=1；结果文件 `qa-runs/results/def-v2-01-cancel-run{1,2,3}.json`） |
| 影响 | 上层按错误码判断“用户取消”的逻辑需要同时识别 `DOMException.code=20` 与 `name='AbortError'`；统一错误契约被破坏，直接客户端/其他传输与协调路径行为不一致。取消延迟与副作用隔离未受影响。 |
| 现有测试为何没发现 | V1 既有回归不仅没漏掉，反而在本次基线重跑中直接失败：`dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs:162`（`R1 cancel wins over late provider response…`）断言 `error.code === 'broker_cancelled'`，在基线上共 3 条失败中的 1 条即来自该断言（另 2 条是首事件前重试的请求计数，见设计边界）。V2-01 取消用例为了覆盖“取消行为本身”先兼容了两种错误形状，严格错误码契约由独立探针与 V1 回归守住。 |
| 修复方向 | 在 `streamSafely` 的 catch/normalize 路径统一取消分类：当 `options.signal?.aborted` 或 `failure` 是 `DOMException AbortError` 时，转换为稳定错误（如 `BrokerError('broker_cancelled')`）再抛出，不把 `signal.reason` 直接泄露给调用方；或在 `coordinate()` 入口对取消错误做一次归一化。不要移除 `stopped` 竞速（它保证取消不等待慢 Provider）。 |
| 修复后断言 | ① `node .../def-v2-01-cancel-probe.mjs` 退出码 0 且 `cases.viaCoordinate.error.code === 'broker_cancelled'`；② V1 `r1-model-faults.test.mjs` 的取消用例重新通过（3 条失败降到 2 条设计边界）；③ V2-01 取消/迟到/超时用例保持通过且不出现 `DOMException` 分类；④ 探针仍要求 `requests=1`、`lateSkipped=true`、`files=0`、`events=0`。 |

## 2. 基线已修复缺陷（正式回归通过）

| 编号 | 基线状态 | 验证方式 |
| --- | --- | --- |
| DEF-R1-01（重复完整 SSE function_call 导致工具启动两次） | **FIXED** | V1 `r1-model-faults.test.mjs` 回归通过；V2-01 新增“同 call_id 冲突参数重复事件被拒绝”“重复 sequence/id 相同载荷去重”与 soak 中 `duplicateTool` 探针（round 1 共 574 次、round 2 共 564 次） |
| DEF-R4-01（主聊 >10,000 条后近期原始消息无法预览删除） | **FIXED** | V1 `r4-long-session-memory.test.mjs` 正式回归通过；V2-03 在 100/1k/10k/50k/100k 五档验证 recent 标记为 `raw` 且可删除 |

## 3. 设计边界（DESIGN，不计缺陷）

1. **首事件前断流重试**：`bunny-stream-v3.mjs` 的 `streamSafely` 在尚未收到任何事件时对瞬时断流/限流最多重试 2 次（共 3 个请求），收到首个事件后不再重试。V1 的 2 条请求计数失败即为此边界（用例断言 1 个请求，产品发送 3 个）；V2-01 与 soak 以 3 个请求断言该行为，且验证工具不重复执行、无副作用。
2. **后台调度迟到边界**：`bunny-schedules.mjs` 的 `tick` 对 `kind==='task'` 且超过宽限（≥60 秒）的槽位标记 `missed` 并只发一次 `notify({kind:'missed'})`，不补跑；离线时 `time - nextAtMs < grace` 的槽位跳过，恢复在线后只派发一次。
3. **浏览器资产隔离边界**：`bunny-browser.js` 不暴露 iframe/Shadow DOM 内容，不发起下载，保护页会清空并交还人工；危险链接/外链被拦截。宿主 Chromium 夹具无法覆盖 APK 的 CSP（`script-src/frame-src/form-action none`）与 Android WebView 真机行为。

## 4. 资源观察（OBS-V2-01，非产品缺陷）

**现象**：V2.4 连续轨道（单进程 15 分钟）RSS 从 81 MB 升到峰值 514 MB（heapUsed 峰值约 385 MB），在第 12 段 major GC 后回落到约 437 MB；分段轨道每段新进程，无累计增长。

**定位**：强制 GC 诊断（`v2/soak/retention-probe.mjs`，`node --expose-gc`）显示混合负载每迭代保留约 23 KB（228 次迭代 heapUsed 12.1→17.2 MB），逐类型拆分为 lifecycle 28.8 KB/次、fault 23.7 KB/次，schedule/permission/catalog 基本为 0。隔离诊断（`v2/soak/retention-isolate.mjs`）：

| 场景 | 强制 GC 后每迭代保留 |
| --- | --- |
| 仅创建并关闭 fake broker（无 HTTP 请求） | 约 2.8 KB |
| 每次新随机端口（新 origin）发起一次 fetch 后关闭 broker | **约 28.9 KB** |
| 复用同一个长期存活的 broker origin | 约 1.3 KB |

**结论**：保留来自 **测试夹具**为每次探针新建随机端口 broker，而 Node 全局 `fetch`（undici）按 origin 缓存连接池且不回收旧 origin 条目；生产环境 broker 端点是固定回环地址，只有一个 origin，不会按请求增长。因此 **不是产品内存泄漏**，不计缺陷。证据等级：CONFIRMED（宿主 Node v22.19.0）。后续可在 soak 夹具中复用固定 origin 的 broker 以降低连续轨道 RSS，但当前数据已按现状如实记录。

## 5. 静态审计与未验证项

- V2.5 官方实现差异审计：16 项（GAP-01…GAP-16），全部 `evidence=STATIC`，判定 `DIFF` 4 项 / `PARTIAL` 12 项，没有 `ALIGNED` 或 `MISSING`；详见 [OFFICIAL-GAP.md](OFFICIAL-GAP.md) 与 [official-gap.json](official-gap.json)。
- Android 真机/模拟器、Flutter、Kotlin/JNI、Gradle、真实模型 Provider、Android WebView CSP 在本次环境中 **BLOCKED / UNKNOWN**，未编写臆测结论。
