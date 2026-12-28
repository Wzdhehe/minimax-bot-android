# 缺陷清单（P0–P3）

## 结论

本轮独立验收**未确认新的产品缺陷**：P0=0，P1=0，P2=0，P3=0。  
所有失败/断言问题均定位为验收测试自身夹具问题（t08 测试错误地从未过滤的 `modelEvents` 查找 finish 事件；仅修改验收测试断言，未触碰产品代码/既有断言），并已复跑通过。

严重度定义：
- **P0**：阻断发布/数据损坏/安全越权；
- **P1**：核心功能不可用或可稳定复现的越权/数据丢失；
- **P2**：明显功能错误、可恢复的数据一致性或显著体验问题；
- **P3**：低影响边界问题、文案/提示/可维护性观察。

| 严重度 | 数量 | 确认缺陷 |
| --- | --- | --- |
| P0 | 0 | — |
| P1 | 0 | — |
| P2 | 0 | — |
| P3 | 0 | — |

## 已检查的关键竞争/失败路径（均通过）

| 场景 | 最小复现入口 | 证据 | 源码位置 | 结果 |
| --- | --- | --- | --- | --- |
| 切页/重复进入退出导致 receipt 残留 | `t01-plugin-isolation.mjs` test 3（30 轮冷启动）；`t07` test 2（12 轮页面进入退出） | `evidence/tap/t01-plugin-isolation.tap`、`t07-long-history-cold-start.tap` | `dsh-go/tooling/bunny-plugins/mobile.mjs:153,430` | 通过（主机） |
| 审批队列收起/取消/过期跳过 | `t04-permission-matrix-races.mjs` test 3；`t09` test 1 | `evidence/tap/t04-permission-matrix-races.tap`、`t09-task-parallel-permissions.tap` | `bunny-preview.mjs:213,246,262,1862,1867,2313`；`bunny_permission_panel.dart:142,258`（静态） | 通过（Node）；Flutter 收起 UI 静态/阻塞 |
| 多任务并行审批 | `t09` test 1（concurrency=2） | `evidence/tap/t09-task-parallel-permissions.tap` | `bunny-task-scheduler.mjs:1606` | 通过 |
| 迟到审批（TTL 过期） | `t04` test 2/3；`t09` test 2 | 同上 TAP | `bunny-permissions.mjs:156`；`bunny-preview.mjs:165,175`；`bunny-task-scheduler.mjs:1619` | 通过（拒绝本次、不认领、无新轮次） |
| 重复审批 | `t04` test 2/3；`t09` test 1/2；`t02` test 3（MCP） | 对应 TAP | `bunny-permissions.mjs:155,164`；`bunny-preview.mjs:304,378`；`bunny-task-scheduler.mjs:1618`；`bunny-mcp-android.mjs:12` | 通过 |
| 取消任务/停止审批 | `t09` test 1 `cancelTask`；`t04` 队列 cancel；`/stop` 路由 | TAP | `bunny-task-scheduler.mjs:1680`；`bunny-preview.mjs:2313` | 通过（Node）；停止按钮 UI 静态 |
| 授权执行失败/结果未知 | `t04` test 2；`t09` test 2 | TAP | `bunny-permissions.mjs:177,184`；`bunny-actions.mjs:1336-1344`；`bunny-task-scheduler.mjs:1637-1669` | 通过（failed/needs_review 不重放） |
| 搜索/抓取/浏览器边界与无 MMX 路径 | `t05-web-search-boundary.mjs` 3 项 | `t05-web-search-boundary.tap` | `bunny-web-tools.mjs:26-125`；`bunny-browser.mjs:29-216` | 通过（不含原生 broker/WebView） |
| 诊断脱敏/定位能力 | `t08-diagnostics-redaction.mjs` 2 项 + verify 静态词表一致性 | `t08-diagnostics-redaction.tap`、`evidence/verification.json` | `bunny-runtime-diagnostics.mjs:5-145`；`bunny_diagnostics.dart:426-468` | 通过（主机/静态） |

## 遗留观察（非本轮新增缺陷，不计入 P0–P3 确认缺陷）

### OBS-01 权限请求表无自动清理（P3 级别遗留观察，V4 已记录，本轮复测仍存在）

- **最小复现**：新建内存 SQLite，调用 `createPermissionStore({db})`，循环 `create()` N 次（或使用 `dsh-go/tooling/bunny-reliability/v4/tests/r02-approval.test.mjs` 的 1000 行夹具）；关闭后统计 `SELECT COUNT(*) FROM preview_permission_requests` = N（无 TTL 后台清理，仅在 `claim` 时过期、或在 `recoverInterrupted` 标记 needs_review）。
- **证据**：本轮源码中该表仍无 DELETE/归档语句（见源码索引 `bunny-permissions.mjs:53-92`；既有 `docs/research/bunny-deep-review-v4/04-MEMORY-STORAGE.md` 记录约 365 B/行、无历史清理）。本轮 soak 为满足“夹具必须有界”在夹具侧每 50 轮清理 completed 行（`dsh-go/tooling/bunny-reliability/v12-combined-final/soak/soak.mjs:48-50,215`），不将其归因产品。
- **源码位置**：`dsh-go/tooling/android-node-probe/bunny-permissions.mjs:53-92`（建表/语句无清理），`bunny-preview.mjs:538`（启动仅 `recoverInterrupted`）。
- **影响范围**：单机权限审批行线性增长（每次审批约数百字节；按每天 100 次约 36 KB/天、约 13 MB/年，量级可控）；不导致越权或正确性错误，不属于 V12 新增回归。
- **修复建议**：在启动恢复或空闲维护时删除 `status='completed'` 且 `outcome<>'needs_review'` 且超过保留期（如 30 天）的已终态行；保持 `needs_review`/最近审批供审计；为删除行数加上限并保留测试。

### 设计确认（行为符合当前设计/既有测试，不计为缺陷）

1. **更新/回退后插件默认 `enabled=false`**：`mobile.mjs:687-699` 更新与 `:719-721` 回退均写入 `enabled:false`，需用户再次开启；安装/更新不会自动复活 disabled 技能（`:694,718-720`）。符合“发布默认停用/不复活旧授权”的设计，已由 t02 覆盖。
2. **跳过（/skip）权限 ask 不立即关闭持久记录**：`skipPreviewAsk` 只把 ask 标记 skipped（`bunny-preview.mjs:213-225`），权限记录在 `classifyAskSend` 层面因 ask 非 pending 无法再被批准（`bunny-preview.mjs:181`），记录随后按 TTL 自然过期；不产生重复执行或越权。
3. **更新/回退需要人工 enable 才进入 turn**：与上条一致，测试中若未显式 enable，`store.turn()` 返回 null（设计行为）。
4. **旧 V1 内置插件开关按设备继承**：`owner-store.mjs:18-35` 仅把已知内置插件（`builtin`）的 V1 开关迁移到 device 命名空间，其他旧行不进入账号数据；t01 test 5 验证。属于迁移策略而非越权。

## 环境阻塞（不是产品缺陷，未计入通过）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Android 构建/签名/APK 安装 | 阻塞 | 无 java/javac/gradle/Android SDK/JVM；无法构建 APK 或运行模拟器 |
| Kotlin MCP rebind/owner 测试（`PluginOwnerTest.kt` 等） | 阻塞 | 无 kotlinc/JVM；`McpRegistry.kt`、`BunnyMcp.kt` 仅静态审查 |
| Flutter widget/idle/滚动/性能测试、dart analyze | 阻塞 | 无 Flutter/Dart SDK；UI 文件仅静态审查 |
| Android 真机 / WebView / 浏览器边界 | 未验证 | 无设备/模拟器；原生 broker 的 DNS/TLS/重定向/响应限制与 WebView 行为未实测 |
| 原生 Ubuntu Guest 45s/30s 空闲回收与进程退出 | 未验证 | Node 侧 lease/approval/unref 定时器实测通过，原生回收需真机 |
| 真实模型/真实网络/真实账号登录 | 按约束禁止 | 全量使用合成夹具、假传输、本地临时/内存 SQLite |
| Node 版本差异 | 说明 | 本机 Node v22.19.0，目标记录为 Node 24.22.3；`node:sqlite` ExperimentalWarning |

## 复现要求

每条缺陷/观察的最小复现脚本、脱敏证据与源码位置均已在对应表格给出；本轮没有需要 P0–P3 跟踪的确认缺陷，因此无 DEF-V12-* 条目。后续若真机发现新问题，沿用本文件字段（最小复现、证据、源码位置、影响、修复建议）追加。
