# 11 缺陷清单（DEF-V4）

- 基线：`9c938a968831e1a01bddbd646b7d60f0009005c0`
- 合计：**5 项** — P0 × 0、P1 × 1、P2 × 2、P3 × 2。机器可读版本见 `defects.json`。
- 证据等级口径：CONFIRMED（本轮可重复执行）> STATIC_CONFIRMED（完整源码调用链；含策略纯函数已执行）> LIKELY > UNKNOWN。本轮无推测型缺陷计入。

## 汇总

| 编号 | 严重度 | 证据 | 模块 | 标题 | 建议组 |
|---|---|---|---|---|---|
| DEF-V4-001 | P2 | CONFIRMED | 主聊审批队列 | 已接受授权排队超 TTL 静默 failed 不执行 | B + 协调者 |
| DEF-V4-002 | **P1** | STATIC_CONFIRMED | 浏览器路由 | “我不希望使用浏览器”被判为启用；非 deny 不撤销任务会话 | C + D |
| DEF-V4-003 | P2 | STATIC_CONFIRMED | 浏览器路由/任务追加 | 普通引导降级 route 并释放页面租约 | C + D |
| DEF-V4-004 | P3 | STATIC_CONFIRMED | MMX 页面生命周期 | 15s 周期定时器不随遮挡/后台暂停 | A |
| DEF-V4-005 | P3 | STATIC_CONFIRMED | 诊断日志 | 导出请求被记为 other | 协调者 |

---

## DEF-V4-001 主聊审批 FIFO 中已接受的授权超过原始 TTL 后被静默标记为 failed 且不执行

- **严重度**：P2　**证据**：CONFIRMED　**模块**：主聊审批 / bunny-preview 审批队列　**基线**：`9c938a9`
- **文件与行号**：
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:243-256`：`createApprovalQueue`，`advance()` 对 `job.expired()` 直接 `job.cancel()`
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:417-431`：acknowledge 时 `claim` 已持久化并立即回执；job 的 `expired` 用 `claimed.expiresAt`，`cancel` 调 `permissions.finish(requestId,'failed',null,now())`
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1753`、`:1789-1799`：scheduleApproval 包装与 onFinish→`approvals.advance()`
  - `dsh-go/app/lib/bunny/bunny_permission_panel.dart:16-79`：`ApprovalLedger` 只要 accepted 就把 id 加入 `_closed`，不区分 outcome=failed
- **相关函数**：`createApprovalQueue`、`createPreviewSendController`、`scheduleApproval`、`ApprovalLedger.decide`
- **完整调用链**：Flutter 审批提交 `/send {acknowledge:true, askId, permission}` → controller `permissions.claim` 条件更新成功 → `scheduleApproval(job)` → `busy()=Boolean(current||closed)` 为真，job 进 pending → 前一个 run 继续流式输出 → 时钟越过 `expiresAt` → 前一个 run 完成，`onFinish` 调 `approvals.advance()` → `job.expired()` 为真 → `job.cancel()` → `permissions.finish('failed')` → 第二个 `resume()` 永不执行。
- **根因**：授权卡片的“待决策有效期”在 claim 之后继续被用作“排队执行截止时间”；过期路径把已批准的 durable decision 写成 failed；Flutter 端又把 accepted 视为已关闭，导致用户无感知。
- **触发条件**：主聊有活动 run 时批准第二个权限；该 run 的剩余运行时间超过第二张卡剩余 TTL（最长 60s）。
- **最小复现**：`cd dsh-go/tooling/bunny-reliability/v4 && node --test --test-concurrency=1 tests/r02-approval.test.mjs`（用例名含 `DEF-V4-001`，见 `tests/r02-approval.test.mjs:163`）
- **实际行为**：第二个请求回执 `accepted:true, decision:'allow'`；`submissions=1`、`started=1`；记录 `status='completed', outcome='failed'`；回执最终 `outcome:'failed'`，工具从未执行。
- **预期行为**：已 claim 的允许应在受理时刻起获得独立的执行窗口并执行一次；若确实必须作废，应为 `needs_review` 并在 UI/历史中明确显示“已批准但未执行，可重新授权”，不得静默 failed。
- **用户影响**：用户点“允许”后操作没有发生，卡片关闭/状态显示已处理；可能误以为文件已改或任务已续跑，导致重复操作或任务停滞。
- **修复建议**：见 defects.json（队列不以卡片 createdAt 过期；cancel 改 `markUncertain(...,'approval_queue_expired')`；Flutter 对 failed/needs_review 显式提示并可重新发起）。
- **回归测试建议**：更新 r02 用例断言排队超过原 TTL 仍执行一次；新增停止时排队项标 needs_review；Flutter widget 文案测试。
- **建议分组**：B + 协调者；**共享文件/跨组冲突**：是（`bunny-preview.mjs` 主聊控制器共享；`bunny_permission_panel.dart` 与 D 组历史展示耦合）。

## DEF-V4-002 浏览器自然语言拒绝“我不希望使用浏览器”被解析为启用交互式浏览器，且非 deny 措辞不撤销既有任务会话

- **严重度**：**P1**　**证据**：STATIC_CONFIRMED（策略函数已执行 + 完整接线静态证明）　**模块**：浏览器路由　**基线**：`9c938a9`
- **文件与行号**：`dsh-go/tooling/android-node-probe/bunny-browser.mjs:205,210,216,218-220`；`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1759-1764`
- **相关函数**：`browserPolicy.user`、`browserPolicy.allowed`、主聊 `onStart` 路由更新
- **调用链**：主聊消息 → `onStart`（非权限 run，且无 askId 或文本含 浏览器/browser）→ `routes.user('main', text)` → deny 正则不命中“不希望使用浏览器” → explicit 正则命中“用浏览器”子串 → `put('main','interactive')` → `allowed('main')=true` → 主聊 run 调用 `refreshBrowser`/`routes.status` 并保留 browser 工具；其它拒绝句（“不要打开网页”）落到 `:220` 写 data，不写 deny，`allowed` 仍为 true 的既有 interactive 任务会话不撤销，`:1761-1763` 的清理也不触发。
- **根因**：deny 词表不完整；explicit 无否定处理；非 deny 的拒绝无法传播。
- **触发条件**：主聊输入“我不希望使用浏览器”“不想用浏览器”“不要打开网页”“浏览器别用了”等。
- **最小复现**：`node --test --test-concurrency=1 tests/r03-browser.test.mjs`（`browser policy language matrix` 与 `default is data…` 两项）
- **实际行为**：`我不希望使用浏览器` → `allowed('main')=true`、`denied('main')=false`；`不要打开网页，直接回答` → main 降 data 但已 interactive 的 `task-y` 仍 `allowed=true`。
- **预期行为**：拒绝表达统一写 `deny`，把所有 interactive 会话改为 deny、释放浏览器租约、移除 browser 工具；任何情况下不得把拒绝句判成 interactive。
- **用户影响**：旧真机反馈 #19（用户明确不用浏览器，模型仍尝试浏览器搜索）仍可复现；主聊会向模型提供浏览器工具（虽每次动作仍需审批），增加不必要授权卡与误解。
- **修复建议**：扩充 deny 词表（含 不希望/不想/别用/别打开/浏览器别/上网搜/不要打开网页 等）；归一化后先判 deny；explicit 加否定/边界（避免匹配“使用/不希望使用”）；拒绝一律走 deny 传播并释放 lease；中英表驱动测试。
- **回归测试建议**：r03 语言矩阵扩到 30+ 句；preview onStart 用替身记录释放调用。
- **建议分组**：C + D；**共享文件/跨组冲突**：是（bunny-browser.mjs 与 bunny-preview.mjs）。

## DEF-V4-003 任务追加普通引导会把继承的 interactive 浏览器路由降为 data 并释放页面租约

- **严重度**：P2　**证据**：STATIC_CONFIRMED（策略函数已执行；释放调用静态）　**模块**：浏览器路由 / 任务追加　**基线**：`9c938a9`
- **文件与行号**：`bunny-browser.mjs:218-220`；`bunny-preview.mjs:1726-1727,2096,2103,1103-1110`
- **相关函数**：`browserPolicy.user`、`tasks.append` 的 `onUserConstraint`、`releaseBrowser`
- **调用链**：任务从主聊继承 interactive（`routes.inherit`）→ 运行中用户追加“重点看价格那一栏”/“好的，继续” → `scheduler.append` 事务内 `onUserConstraint → routes.user(task,text)` → 兜底写 data → 返回后 `!routes.allowed` → `releaseBrowser` → broker 收 `browser:'release'`，页面关闭，下一步无 browser 工具。
- **根因**：把“每轮消息重新判定”的路由策略套用到任务追加引导；普通引导默认降级 data，而租约与路由强绑定。
- **触发条件**：任务已有 interactive 授权，用户追加任意非 deny、非显式交互、非裸“继续/重试”的文本。
- **最小复现**：`node --test --test-concurrency=1 tests/r03-browser.test.mjs`（用例 `ordinary task guidance downgrades an inherited interactive route`）
- **实际/预期**：实际 `allowed(task)=false` 并释放页面；预期普通引导保持任务既有 interactive 路由与租约，仅明确拒绝/显式切换才改变。
- **用户影响**：交互式长任务在用户补充要求后丢页、需重新授权打开；追加引导看起来把功能“说坏了”。
- **修复建议**：已有 interactive 的 task 在非明确 deny 时保持路由；或把“本轮消息同意”与“任务会话租约”解耦；preview 仅在 deny/explicit switch 时 release；补回归测试。
- **建议分组**：C + D；**跨组冲突**：是（`c698a4c` 的 onUserConstraint 与 C 的 user 策略）。

## DEF-V4-004 MMX 页面 15 秒周期定时器不随页面遮挡或应用后台暂停

- **严重度**：P3　**证据**：STATIC_CONFIRMED　**模块**：Flutter 生命周期 / MMX 页面　**基线**：`9c938a9`
- **文件与行号**：`dsh-go/app/lib/bunny/bunny_mmx.dart:94-106,110-113`
- **相关函数**：`initState`、周期回调、`dispose`
- **调用链**：打开 MMX 页创建 `Timer.periodic(15s)` → 切到其它路由或后台，State 仍 mounted → 每次唤醒检查 `isCurrent/resumed` 后早退（无请求）→ 直到 dispose 才取消。
- **根因**：未按 `bunny_schedules.dart:106-121` / `bunny_motion.dart:75-109` 接入 `WidgetsBindingObserver` + TickerMode 同步定时器。
- **触发条件**：访问过 MMX 页后切页/后台/锁屏且该路由保留。
- **最小复现**：静态对照 `bunny_mmx.dart:94-113`；无 Flutter 运行环境（BLOCKED）。
- **实际/预期**：实际 15s 持续唤醒（无网络）；预期不可见/非 resumed 取消，恢复可见再建。
- **用户影响**：轻微额外唤醒；无功能错误。
- **修复建议**：按 `bunny_schedules.dart` 的 `_syncTimer` 模式接入生命周期与 TickerMode；flutter test 验证。
- **建议分组**：A；**共享文件**：否。

## DEF-V4-005 Flutter 诊断导出请求被 BunnyLog 归类为 other

- **严重度**：P3　**证据**：STATIC_CONFIRMED　**模块**：诊断日志 / Flutter 客户端　**基线**：`9c938a9`
- **文件与行号**：`bunny_diagnostics.dart:20-51`（_actions 无 diagnostics）；`bunny_home.dart:97-99,101-113,120-123`
- **相关函数**：`BunnyLog.record`、`BunnyClient._trace`、`_diagnostics`
- **调用链**：导出 → `runtimeTrace() → _diagnostics() → _request('diagnostics')` → `_trace` finally `record('diagnostics', code, ms)` → 不在白名单 → `name='other'`。
- **根因**：新增 diagnostics 客户端动作未同步 Flutter 动作白名单。
- **触发条件**：任意诊断导出。
- **最小复现**：静态对照；无 Dart 运行环境（BLOCKED）。
- **实际/预期**：实际归 other；预期计入 diagnostics。
- **用户影响**：导出自身耗时/失败无法在报告中识别（可观测性）。
- **修复建议**：`_actions` 加入 `'diagnostics'`；补测试。
- **建议分组**：协调者；**共享文件**：否。

## 不计入缺陷的观察项

- 完全访问模式下浏览器仍要求一次原生确认：`bunny-actions.mjs:416` 在 bypass 判断 `:422` 之前返回 highRisk；设置文案 `bunny_settings.dart:36` 与 HANDOFF:331 明确“前台可自动浏览公开网页，仍有单次原生授权”。任务侧 `bunnyBrowserAutomatic`（`bunny_browser.dart:450-487`）只在任务请求路径接入。标记 **DESIGN**，但旧反馈 #11 需真机按主聊/任务与模式分别复测。
- diagnostics 的 `needs_review` 不可被迟到 `finish` 覆盖：r09 验证为正确保护。
- 30 分钟 soak（60,131 轮、6,013,100 诊断回合、2,405 次调度器周期）0 错误；RSS 首/末/峰值 75.6/116.5/117.3 MiB（首四分位均值 114.2→末四分位 116.7 MiB，平台期），heapUsed 末四分位 19.7 MiB（首 20.3），event-loop 15s 窗口最大滞后 44 ms，activeResources 0–1（首末差 -1）、handles 最大 0；未见持续增长，不得以单次 RSS 断言泄漏。详见 12。
