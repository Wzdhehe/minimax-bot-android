# 唤醒/帧/重建来源归因与焦点、覆盖、后台、销毁对照

所有数字均为 Flutter 测试绑定在合成时间与假客户端下的计数，按调用栈分类；栈样本保存在
`evidence/v16-instrumentation.json` 的 `timerSamples` / `frameSamples` / `buildsByType` / `buildsByKey`。
**这些计数不能换算成 Android 真机帧率、CPU 或功耗。** 每个场景 5 次实测的计数均相同（最小=中位=最大）。

## 1. `main_browser_approval_60s`：40→136 唤醒、25→59 帧、`rebuilds=8077` 归因

### 定时器唤醒 136 = 光标 121 + 轮询 15 + 到期 0

| 分类 | 唤醒 | 本轮新建 | 调用栈来源（来自栈样本/源码） |
|---|---:|---:|---|
| 光标 `cursor` | 121 | 0 | `EditableTextState._startCursorBlink`（`editable_text.dart:4913`）在测量窗口开始前（`enterText` 聚焦草稿时）创建的周期光标 timer；60 s 内约 2 次/秒。`timerCreated_cursor=0` 说明它不是每帧新建，而是保留 composer 的既有 timer |
| 轮询 `polling` | 15 | 15 | `BunnyHomeState._scheduleTaskInbox`（`bunny_home.dart:1456`，由 `_refreshTaskInbox:1526` 重排）单次 Timer；请求持续待处理 → `_confirmedIdle=0`，保持 4 s 间隔 |
| 超时 `timeout` | 0 | 1 | `_QueueState.schedule()`（`bunny_permission_panel.dart:202`，由 `didUpdateWidget:186` 触发）为最近到期审批创建 1 个到期 Timer；夹具 TTL=120 s > 60 s 窗口，因此本窗口无到期唤醒 |
| 动画/键盘/其它 | 0 | 0 | 无 thinking 动效（主聊无活动轮），无键盘 inset 注入 |

**无焦点对照**：同一 60 s 场景只去掉 `enterText` 后的焦点（`main_browser_approval_60s_unfocused`）：
- 唤醒 16 = 轮询 15 + 光标 1；比有焦点 136 少 **120**（几乎全部是光标周期唤醒）。
- 帧 15（重建类 14 + 其它 1）；比有焦点 59 少 **44**（几乎全部是光标重绘帧）。
- `rebuilds` 仍为 8077，`reads` 仍为 15：证明重建与读不是有/无焦点造成。

因此，MCode08 的 V14 40→V15 136 唤醒与 25→59 帧，在本环境可归因为：
1. V15 保留 composer（`draftVisible=true`）后，草稿输入框保持聚焦 → `EditableText` 光标闪烁 timer（121 次唤醒）和
   `_CaretPainter.caretColor` 重绘请求（57 帧）持续发生；V14 在该场景 `draftVisible=false`（composer 被审批/占位替换），
   不会产生这部分开销。V14 的 40 次唤醒构成未在本轮重测（只有 V15 原夹具可复现），此因果属**源码 + 对照实验支持的推断**。
2. 收件箱轮询在 V14/V15 都是 15 次读（与本轮有/无焦点、覆盖对照一致）；不是 40→136 的来源。

### 帧 59 = 光标重绘 57 + 重建帧 1 + 滚动语义 1

- `frame_cursor=57`：栈样本 `_CaretPainter.caretColor= -> RenderEditable.cursorColor= -> ChangeNotifier.notifyListeners -> RenderObject.markNeedsPaint`，
  与光标 timer 同为聚焦 `EditableText` 的重绘路径，不是列表滚动掉帧或定时器回调重绘。
- `frame_rebuild=1`：栈样本 `BunnyHomeState._onComposerSize`（`bunny_home.dart:904,4435-4444`）后置回调因 composer 高度变化
  （折叠入口出现/消失）`setState` 一次。
- `frame_other=1`：`ScrollableState._handleScrollMetricsNotification -> RenderObject.markNeedsSemanticsUpdate`，
  滚动度量为内容变化做一次语义更新。
- `frame_polling=0`：轮询本身不请求帧。

### 重建 8077 = 14 次整页 `BunnyHome` 重建（约 577 widget/次）

- 读 15 次中，请求在 t=8 s 到达后变为非空；此后 `_refreshTaskInbox` 每 4 s 检查 `if (requests.isNotEmpty || _taskRequests.isNotEmpty)
  setState(() => _taskRequests = requests)`（`bunny_home.dart:1510-1512`），即使待处理请求内容完全相同、只是新 List 实例，
  也触发整页重建；60 s 内共 14 次测量窗口内重建。
- `buildsByKey`：`bunny.arrival.m3`、`bunny.bubble.m4`、`bunny.read.m3`、`__browser__bunny_main` 等每个 key 均 14 次，
  说明重新构建了整棵主聊树（消息行、浏览器卡、composer、审批折叠入口）而不是单个局部子树。
- `buildsByType` 前几名：`DefaultSelectionStyle 352`、`IconTheme 338`、`RawGestureDetector 309`、`GestureDetector 253`、
  `Builder 239`、`Actions/_ActionsScope 225`、`Focus/_FocusInheritedScope 211`、`NotificationListener<LayoutChangedNotification> 196`、
  `AnimatedDefaultTextStyle 196`、`Material 196`、`DefaultTextStyle 196`。
- 对照：折叠入口 `BunnyApprovalQueue` 的 `ListenableBuilder(ApprovalLedger.shared)` 只在 ledger 变化时触发，
  本场景不是它的重复重建；但每次整页重建仍会重建这个折叠入口和所有可见行。

### 页面覆盖对照（路由 push 盖住主聊）

`main_browser_approval_60s_covered`：读 15（全 `task/inbox`）、重建 8053、帧 15（重建类 14 + 其它 1）、
唤醒 15（全轮询；无光标，因路由 push 后草稿失焦 `draftFocusedBefore=false`）。
- `_ChatVisibility` 将 `covered=true` 传给 `_visibilityChanged`，进度轮询可停；但夹具收件箱 `active:true` 使
  `_trackInbox = !_backgrounded && (_inboxVisible || _autoMode || _workersActive)` 仍为 true（`bunny_foreground.dart:14`），
  所以后台任务收件箱继续轮询；同时 `_refreshTaskInbox` 的 `setState` 在页面被覆盖时仍重建主聊树（8053 次）。
- 这是可优化点：覆盖时仍可保留必要收件箱读，但可跳过不可见页面的整页 `setState`，恢复可见时补一次同步。

### 切后台对照（AppLifecycleState.paused）

`main_browser_approval_60s_background`：读 **0**、重建 **0**、帧 **0**、轮询唤醒 **0**。
`didChangeAppLifecycleState`（`bunny_home.dart:940-953`）在 paused/hidden 取消 `pollTimer` 与 `_taskInboxTimer`、
清 `_rowCache`、`_backgrounded=true`，因此没有任何网络读或整页重建。
- 测试绑定下 `EditableText` 光标 timer 仍唤醒 121 次（未产生 `scheduleFrame`：`frame_*` 均为 0）。这是宿主测试绑定不模拟
  Android 暂停 vsync/系统电源管理的现象；**不能据此断言真机后台行为或功耗**，需 ARM64 真机复测。

### 销毁对照（20 s 后销毁）

`main_browser_approval_20s_dispose`：销毁前 20 s：读 5、重建 2327、帧 19（光标 17 + 重建 1 + 其它 1）、
唤醒 46（光标 41 + 轮询 5）。`pumpWidget(SizedBox())` 卸载并 flush 卸载帧后：
- `pendingTimersAfterDispose=0`、`wakesAfterDispose=0`、`framesAfterDispose=0`、`readsAfterDispose=0`（继续 30 个 1 s 帧），
  `disposeClean=true`；卸载瞬间有 2 个 teardown 帧（`framesJustAfterDispose=2`，来自卸载重建本身，非后续运行）。
- 对应源码：`BunnyHome.dispose` 取消 poll/inbox timer、移除 `BunnyBrowser.state` listener/observer、释放 controller/notifier；
  `_QueueState.dispose` 取消到期 timer；`BunnyThinkingDots.dispose` 取消周期 timer。

## 2. `busy_main_typing_20`：999→1640 重建归因

原 MCode08 的 V14→V15 为 999→1640（+641，约 +64.2%）；本轮 V15 原夹具复验 = 1640。
同一 V15 下的对照：`busy_main_idle_focus_20s` = 85、`busy_main_idle_nofocus_20s` = 80，
因此 20 次输入相对“有焦点空闲”增加 **1555** 次重建（约 77.75 次/键入）；读与唤醒分类如下：

| 场景 | 读（progress/task_inbox） | 重建 | 帧（animation/other） | 唤醒（cursor/polling/animation/other） |
|---|---:|---:|---:|---:|
| 忙碌空闲无焦点 20 s | 34（29/5） | 80 | 21（21/0） | 50（0/34/16/0） |
| 忙碌空闲有焦点 20 s | 34（29/5） | 85 | 20（20/0） | 92（41/34/16/1） |
| 忙碌输入 20 次 20 s | 34（29/5） | **1640** | 40（39/1） | 130（60/34/16/20） |
| 键盘 inset 20 s | 34（29/5） | 1049 | 22（22/0） | 92（41/34/16/1） |

- **重建来源**：`buildsByKey` 中 `bunny.steer` 每轮 20 次（每次输入重建引导按钮）；`buildsByType` 相对有焦点空闲的增量前几名：
  `Builder +82`、`RawGestureDetector +82`、`DefaultTextStyle +60`、`Actions/_ActionsScope +60`、`AnimatedBuilder +59`、
  `Container +57`、`Focus/_FocusInheritedScope +49~50`、`_OverlayEntryWidget/_RenderTheaterMarker/TickerMode +42`、
  `ValueListenableBuilder<TextEditingValue> +40`（20 次输入×2 条监听链：引导按钮 `bunny_main_steering.dart:83-101`、
  输入区展开按钮 `bunny_home.dart:3810-3830`；发送按钮在等待/忙碌时被停止按钮替换，不在本场景）、
  `InputDecorator/AnimatedOpacity/Text/_BorderContainer +20`。
  `EditableText` 更新文本/选区时会重建自身输入装饰、焦点与 overlay 相关节点，这是剩余增量。
- **帧**：40 = `frame_animation 39` + `frame_other 1`，相对有焦点空闲 20 增加 20，主要来自 `tester.enterText` 每次触发的测试 pump/thinking ticker 推进；
  原 MCode08 的 V14→V15 帧数均为 40（无变化），与本轮一致。可见输入主要只抬高**重建**，没有新增产品定时轮询帧。
- **唤醒**：130 = `cursor 60` + `polling 34` + `animation 16` + `other 20`。
  其中 `polling 34`（29 `progress` + 5 `task/inbox`）与空闲相同；`animation 16` 来自既有 `BunnyThinkingDots` 1320 ms timer；
  `cursor 60` 相对有焦点空闲 41 增加 19（文本编辑重启/刷新光标 blink）；
  **`other 20` 来自 `TestWidgetsFlutterBinding.idle` 的 `Timer.run`**（每次 `tester.enterText` 一个测试绑定 timer），
  不是产品定时器。产品调用栈合计 110，加测试绑定 20 得 130。

## 3. `task_detail_running_60s` 归因

- 读 61（全 `task`），`_schedulePoll`（`bunny_task_detail.dart:788-806`）running 时 650 ms/280-1000 ms 节奏，60 s 共 61 次；
  无事件内容变化时不触发页面 `setState`（`_refreshTail` 中 `if (!changed) return` 路径）。
- 唤醒 107 = `polling 61` + `animation 46`（`BunnyThinkingDots` `Timer.periodic(1320 ms)`，`bunny_motion.dart:85`，60 s≈45.45→46 次）。
- 帧 61 = `frame_animation 61`（思考点 `AnimatedBuilder`/AnimationController 的 ticker）；无滚动/键盘/轮询帧。
- 重建 240 = `Container 180`（3 个点 × 60）+ `AnimatedBuilder 60`（每帧 1 次），即全部来自思考点动效子树，
  不包含时间线/输入区整页重建（`loadMessages=0/db=0/rendered=0`，该页是事件时间线）。

## 4. `keyboard_inset_20s` 与已加载/DB/渲染分离

- 键盘 inset 对照：模拟底部 inset 300 → 0 两次变化，重建 1049（相对空闲 85 增加的全页重排，来自 `MediaQuery`/
  `_onComposerSize` 路径）；帧 22（animation 22）、唤醒 92（cursor 41 + polling 34 + animation 16 + other 1）；
  未模拟真实 IME 动画、输入法候选栏或 Android 合成。
- `history_paged_600_24`（10 s 窗口）：DB 共 600 行，初始只加载最新 24 行（`itemCount=25` 含“加载更早”行，
  `renderedRows=6`）；滚动到底触发 1 次 `history` 请求，加载第二页 24 行后：`itemCount=49` →
  **已加载 48 行**、**DB 总量 600 行**、**实际渲染行 8 行**；`reads_history=1`、`reads_task_inbox=1`、重建 858、帧 2、唤醒 1。
- 口径说明：`loadedMessages` 取 `ListView.childrenDelegate.estimatedChildCount - 1`（减去 `nextCursor!=null` 时的“加载更早”尾行），
  或回退到 `client.olderServed`；不是页面挂载行数，也不是 DB 总行数。`renderedRows` 只统计已挂载且 key 匹配 `m\d+` 的行。

## 5. 结论与风险

1. **136 唤醒/59 帧的绝大多数来自聚焦草稿的光标**：有焦点 136/59 vs 无焦点 16/15，光标贡献 120 唤醒、44 帧；
   这是保留 composer（产品行为）的成本，不是轮询增加；如需降低，先真机测输入态/光标策略，不能把宿主计数当作耗电结论。
2. **8077 重建来自收件箱轮询后整页 `setState`**：14 次全页重建 × 约 577 widget，即使待处理请求列表内容不变；
   这是最明确可优化的局部刷新点（见 `HANDOFF.md`）。
3. **1640 重建来自 20 次键入触发多条 `ValueListenableBuilder<TextEditingValue>` 及输入装饰/焦点/overlay 重建**；
   每键入约 82 次重建，读/轮询不变；`other 20` 为测试绑定 timer，不计入产品。
4. **任务详情 60 s 的 240 重建全部是思考点动效**，轮询无变化时不整页重建；轮询 61 次与动效 46 次唤醒分别归档。
5. **后台/销毁干净**：后台 0 读/0 重建/0 帧；销毁后 30 s 0 timer/0 唤醒/0 帧/0 读；
   覆盖页因 active workers 仍 15 次收件箱读与 8053 次不可见整页重建，是可优化但非硬性阻塞。
6. **未覆盖**：真机 ARM64 输入/滚动/浏览器 WebView 的实际帧率、GPU 合成、电源管理、IME 动画、真实网络时延；
   不得把以上任何数字作为 Android 帧率或功耗结论。
