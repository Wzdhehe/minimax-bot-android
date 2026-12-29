# 风险清单与主控接线点（V14 基线 f411d72）

## 1. 风险清单

| 编号 | 级别 | 风险 | 依据 | 缓解/验收 |
| --- | --- | --- | --- | --- |
| R-01 | P2 | 无预览槽/路由覆盖时命令 12 秒超时并保留隐藏租约，阻塞其他任务自动授权 | DEF-V15L-01；S04；`BunnyBrowser.kt:100-107,337-366,387-434`、`bunny_browser.dart:339-352` | 修复后 S04 全部断言 PASS；真机设置/任务切换路径补测（B03） |
| R-02 | P2 | 取消/结束落在授权已发、命令未 claim/未登记窗口，30 秒阻塞且 release 假成功 | DEF-V15L-02；S19；`BrowserLease.kt:105-122`、`BunnyBrowser.kt:318-320`、`bunny-preview.mjs:1185-1203,1441,1913` | 修复后 S19 PASS；新增 Kotlin/Node 取消竞态测试；真机取消路径验证 |
| R-03 | P3 | `used` 集合无界增长、旧授权 ID 永久占位 | OBS-V15L-01；S21；`BrowserLease.kt:95,131,149` | 评估裁剪策略；压测长时运行内存（本轮未测真机） |
| R-04 | P3 | 主聊优先导致任务自动授权饥饿 | OBS-V15L-03；S18；`bunny_foreground.dart:19-100,180` | 公平轮转 + Flutter Widget 测试（B02） |
| R-05 | P3 | 旧 `BunnyBrowserDispatch` 占用直接失败，与前台队列不一致 | OBS-V15L-04；`bunny_browser.dart:556,628,134` | 统一派发路径或补 automatic 重试；旧 Ask 卡片回归 |
| R-06 | 验证风险 | 模型/静态检查不能证明 WebView 真机可持续运行；Kotlin/Flutter/Android 证据缺失 | B01–B03；环境无工具链/设备 | 在有工具链环境执行 `BrowserLeaseTest`、Flutter 测试与真机清单 |
| R-07 | 工具链风险 | 既有 Node 浏览器套件因缺 `re2js` 未复跑 | B04；干净工作树无 `node_modules` | 在具备依赖的环境恢复后独立复跑，不得改锁文件绕过 |
| R-08 | 行为/UX | 关闭 vision 会结束当前浏览会话 | `BunnyBrowser.kt:190-198`；S07 | 产品确认语义并在设置文案提示；若需仅停截图则拆开关 |

## 2. 主控接线点（符号、依赖与职责）

### 2.1 主聊（主控）

- `bunny_home.dart:4037-4038`：`browserTask = BunnyBrowser.state.value?['task'] ?? (summary(mainOwner)!=null ? mainOwner : null)`；主聊卡片取当前 owner 或主聊 summary。依赖 `BunnyBrowser.state` 与 `BunnyBrowser.summary`。
- `bunny_home.dart:4283`：`BunnyBrowserCard(task: browserTask!, call: _browserCall)`；仅在对应历史行插入卡片时构建。**注意**：若 owner 是任务且用户停留在主聊/其他路由，卡片 `active` 判定（`bunny_browser.dart:339-352`）可能不创建 PlatformView 槽位，直接关联 DEF-V15L-01。
- `bunny_home.dart:968-980`：`_browserChanged()` 监听 `BunnyBrowser.state`，更新 `_browserTask` 并调 `_dispatchPending()`；`bunny_home.dart:933-965` 的 `didChangeAppLifecycleState` 在 `resumed` 恢复派发、非 resumed 递增 `_grantEpoch` 并取消轮询。
- 依赖与边界：主控负责路由/导航栈、底部面板、未读与跨组整合；需要与 C 约定“无可见 PlatformView 时浏览器命令如何处理”，并确保 owner 变化与卡片生命周期、`_browserTask` 同步；不修改共享 `bunny-preview.mjs` 的无关逻辑。

### 2.2 任务详情 / 任务取消（主控 + A）

- `bunny_task_detail.dart:246-249`：监听 `BunnyBrowser.state` 并维护 `_browserTask`；`:1215-1216`：仅 `state.task == sessionId || BunnyBrowser.summary(sessionId) != null` 时渲染 `BunnyBrowserCard(task: widget.sessionId, ...)`；`:457`：停止任务时 `await BunnyBrowser.closeTask(widget.sessionId).timeout(5s)`。
- `bunny_browser.dart:116-120`：`closeTask` 仅当 `state.task == task` 时调 `browserClose`；不撤销未消费 grant。
- 接线要求：任务停止/取消路径必须同时触发未消费授权撤销（配合 Node/B），否则 DEF-V15L-02 在用户停任务时重现；任务详情仅在 owner/summary 存在时显示卡片，需与主控/路由可见性统一。

### 2.3 前台审批派发（主控 + B）

- `bunny_foreground.dart:16-100`：`_dispatchPending` 先遍历 `history.approvals`（主聊审批，`:19`），再遍历 `_taskRequests`（任务请求，`:75`）；`:102-188` 的 `_offer` 检查 `permission`/epoch/ledger/deadline/当前状态后，`_webQueue = _webQueue.then((_) => grant())`（`:180`）串行执行；`:150` 调 `BunnyBrowser.approve(... automatic:true)`；`:151-153` 遇 `BunnyBrowserOccupied` 移除 `_attemptedGrants` 等下次 owner 变化/收件箱更新重试。
- 依赖：`BunnyBrowser.channel`（`browserSettings`/`browserApprove`/`browserRevoke`）、`ApprovalLedger.shared`、`_grantEpoch`、`_foreground`。
- 接线要求：公平性修复（OBS-03）放在 `_dispatchPending` 的遍历顺序/轮转；不要通过模型文本、网页或关键词决定授权；取消/停止时确保 `browserRevoke` 触达未消费 grant；所有跨会话事件带账号、会话、轮次/请求/租约归属并拒绝过期串线。

### 2.4 Flutter 浏览器封装与旧卡片（主控 + C）

- `bunny_browser.dart:122-143`：`BunnyBrowser.approve` 校验 `valid()`，调用 `browserApprove`（仅 `automatic` 传标志），`automatic` 遇 `occupied` 抛 `BunnyBrowserOccupied`，`submit` 异常时 `browserRevoke`；`:339-352`：`active = ModalRoute.isCurrentOf(context) != false` 且 `Platform.isAndroid` 时才渲染 `AndroidView(viewType:'minimax/browser')`，否则 `SizedBox.expand()`；`:556,628`：旧 `BunnyBrowserDispatch` 自动派发调用 `approve` 时无 `automatic`。
- 接线要求：统一自动派发路径或补 `automatic` 语义；路由不可见时的 `PlatformView` 行为需与原生槽位约定；不要修改旧断言或把 PlatformView 改为常驻后台（不得新增无关常驻能力）。

### 2.5 原生浏览器与租约（C；B 协作）

- `BunnyBrowser.kt:100-107`：`mount()` 挂载 owner 对应 slot；`:108,115-126`：后台 120 秒过期与 `detach`（finishing/config change 立即 close）；`:137-148`：`close()` 顺序；`:186-285`：`ui`（`browserConfigure`、`browserClear`、`browserClose`、`browserApprove`、`browserTake`/`browserReturn` 等）；`:290-367`：`command`（release 分支 `:318-320`、`claim` `:337`、navigate 启动 `:350`、12 秒超时 `:360-366`）；`:387-390`：`eval` 可见性；`:429-434`：`whenReady`。
- `BrowserLease.kt:95-149`：`owner`/`token`/`grant`/`used`；`occupied` `:105-106`、`approve` `:108-114`（30s TTL）、`revoke` `:115`、`release` `:117-122`、`claim` `:123-136`、`handoff` `:142-147`、`clear` `:149`。
- `BrowserPage.kt:39`（`canShareIcons`）、`:45-50`（`pause`）、`:131-132`（10s 加载超时）、`:370-376`（渲染进程 gone）、`:437`（destroy）。
- 接线要求：DEF-01/02 的修复优先落在 `BunnyBrowser`/`BrowserLease`，保持旧协议与事件兼容；新增字段可选；不得新增常驻轮询、独立 Chromium、无关 Guest 唤醒；不改变上游 pin、签名、构建配置、生产 CI 或锁文件。

### 2.6 Node 预览与协议（A/B/C 共享边界）

- `bunny-browser.mjs:69-125`：`browserQuestion` 生成需人工审批的问题文案；`:127-162`：`browserResult` 绑定 `browserOwner`/`browserLease`/approval，发送 `{browser, session, lease, input, approval}`，返回 `untrusted:true`；`:190-199`：`MAIN_BROWSER='bunny_main'` 与 `browserOwner` 规则；`:204-216`：`browserPolicy` latch。
- `bunny-preview.mjs:246-260`：真实 `createApprovalQueue` FIFO（已从源码抽取执行，S17）；`:1180-1203`：`browserLeases`、`bindBrowser`、`releaseBrowser`；`:1277-1279,702-704`：主聊/任务 `browserLease` 与 `onBrowserCommand` 登记；`:1441`：任务结束释放；`:1913`：主聊非完成释放；`:2039`：清空主聊释放；`:2464`：关闭预览释放所有登记 owner。
- 接线要求：取消/结束未登记或未 claim 时仍需撤销未消费 grant；新增可选字段必须让旧宿主回退；跨会话事件必须明确账号、会话、轮次、请求或租约归属并拒绝过期串线；普通搜索优先现有搜索与 `WebFetch`，不新增独立 Chromium。

### 2.7 原生 Broker 路由（C）

- `NativeModelBroker.kt:147-148`：`if (request.web?.optString("browser") == "release")` 绕过模型解析直接处理；`:186`：`request.web?.has("phone") == true || request.web?.has("browser") == true` 的 browser web 路由；`:141` 附近为绑定；`BotRuntimeExecution.kt:141`：`browser = if (preview) BunnyBrowser::command else null`。
- 接线要求：新字段/新路由保持可选并做归属校验；不改变原生权限边界；release 语义变更需兼容旧宿主返回结构。

## 3. A/B/C/主控协作边界

| 角色 | 负责内容 | 本轮证据/待办 |
| --- | --- | --- |
| A 调度与引导 | 任务调度、任务取消/结束事件、路由/引导、Node 任务释放时机（`:1441`） | 需保证取消时撤销未消费授权；回归 S02/S18/S19 |
| B 审批决策与回执 | `browserApprove` 决策、`browserRevoke`/回执、`createApprovalQueue`、无模型文本授权 | 需补取消窗口撤销语义与旧宿主兼容；回归 S16/S17/S19 |
| C WebView 与浏览器会话 | `BunnyBrowser`、`BrowserLease`、`BrowserPage`、槽位 mount/可见性、超时/释放/渲染进程 | 需修 DEF-01/02 原生侧；Kotlin/真机测试因无工具链为 BLOCKED |
| 主控 | Flutter 主聊、任务详情、底部布局、未读、跨组整合、卡片/PlatformView 与路由 | 需协调路由覆盖与 owner 槽位（DEF-01）、前台派发公平性（OBS-03）、旧 Dispatch 路径（OBS-04） |

共享文件（`bunny-preview.mjs`、`bunny-actions.mjs` 等）只动本组必要位置，新增逻辑优先独立模块；接线单独提交并列出符号和依赖；独立分支应能运行，不要求其他组先推送；禁止修改产品源码之外的越权范围（本轮 QA 未修改产品源码）。
