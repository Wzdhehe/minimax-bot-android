# V16 Flutter 消息列表与局部刷新调用链

- 产品基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`。
- 独立工作树/分支：`/workspace/v16/flutter` / `qa/v16-flutter`（未改产品代码）。
- 测试入口：`dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs` 以
  `--dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true` 运行 Flutter 测试绑定。
- 下文行号均为基线提交中的源码行号；省略路径的 `bunny_home.dart` 等文件位于 `dsh-go/app/lib/bunny/`。

## 1. 入口与生命周期

```
main.dart:38  bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry()
  -> bunny_home.dart:908-936 initState()
       bunnyLog.watchFrames()
       WidgetsBinding.addObserver(this)
       BunnyBrowser.watch()                    // bunny_browser.dart:57-70：仅 Android + BUNNY_PREVIEW 启动
       BunnyBrowser.state.addListener(_browserChanged)
       _backgrounded = lifecycle is hidden/paused
       scroll.addListener(_onScroll)           // bunny_home.dart:1031-1037：接近底部才 _loadOlder
       _load()                                 // bunny_home.dart:1128：state + 合并历史，末尾 _refreshTaskInbox
```

- `BunnyBrowser.state`、`BunnyBrowser.queue` 是静态 `ValueNotifier<Map?>`（`bunny_browser.dart:22,24`）。
  `_update`（30-55）只接受更大的 `revision`；`queue` 只保留有限字段，`_closed` 只保留有限摘要，不保存 URL/页面文本。
- `BunnyBrowserCard`（`bunny_browser.dart:199`）在 build 中通过 `ValueListenableBuilder<Map?>`（342 等）订阅浏览器状态；
  主聊 tail 的 `__browser__` 行由 `bunny_home.dart:4102` 插入。
- `_ChatVisibility`（`bunny_chat_rows.dart:281-293`）在 build 读取 `TickerMode.valuesOf(context).enabled` 与
  `ModalRoute.isCurrentOf(context)`，回调 `_visibilityChanged(covered, current)`（`bunny_home.dart:729-760`）。

## 2. 消息列表与行级局部刷新

### 列表容器

- `BunnyChatList`（`bunny_chat_interactions.dart:152-214`），默认 `reverse = true`：
  - 无 pivot：`ListView.builder`（`reverse`、`findChildIndexCallback`、`itemCount`）；
  - 有 pivot（远距离跳转）：`CustomScrollView(reverse, center: pivot, anchor: .38/.5)` 内两个 `SliverList.builder`，
    不为跳转中间的变高行做布局；
  - `bunny_home.dart:4272` 将 `ValueKey(_pivotRevision)` 作为列表 key，pivot 变化时重建列表。
- 行构建（`bunny_home.dart:4279-4350`）：
  - `row['_browser']` -> `BunnyBrowserCard`；
  - 任务请求行 -> `_taskRequestBubble`（只在非 liveBrowser 时进入 tail，见 4102-4107）；
  - `_thinking` -> `ValueListenableBuilder<BunnyActivity?>(_activity)`；
  - streaming 占位 -> `ValueListenableBuilder<String?>(_widgetDraft)`；
  - 其它用户/助手气泡 -> `_userBubble` / `_assistantBubble`；
  - 行外层 `KeyedSubtree(ValueKey(id), child: _arrivals.wrap(...))`（4330-4335）；
  - 锚点行包 `_ChatAnchor(_mountedRows, id, _ChatDecoration(id, _unread, _highlight, entry))`（4328-4329），
    用于定位、未读线、高亮，不改变行内容。
- 页面级有界缓存：`_ChatRowCache`（`bunny_chat_rows.dart:118-186`）缓存缩略图和折叠测量；
  `didHaveMemoryPressure` 清空（`bunny_home.dart:940`），页面销毁清空（`bunny_home.dart:1023`）。

### 历史前插与已加载量

- `_fetchOlder`（`bunny_home.dart:1357-1382`）以 `nextCursor` 请求 `history`，通过 `mergeBunnyOlder` 合并更早消息并更新
  `nextCursor`；`_onScroll`（1031-1037）只把接近 maxScrollExtent 的滚动转成 `_loadOlder`，不靠全局轮询。
- `ListView.builder` 的 `itemCount` = `rowCount + (nextCursor != null ? 1 : 0)`（`bunny_home.dart:4270-4271`），
  因而扩展夹具可以用 `itemCount - 1` 读“已加载消息数”，与数据库总量、实际挂载的渲染行数分开统计。
- 对比：上游 `flutter_chat_ui` 用 `SliverAnimatedList` + `_oldList`；其非 reverse 分页锚定依赖 `scrollview_observer`。
  本仓用 pivot 双 sliver + 反向列表 + `findChildIndexCallback`，不引入该依赖。

## 3. 轮询关闭条件与定时器

| 定时器/入口 | 位置 | 触发/周期 | 关闭/清理 |
|---|---|---|---|
| 进度轮询 `_poll` | `bunny_home.dart:1384-1449` | 单次 `Timer` 递归；covered 且无本地授权 3 s；本地 turn 350 ms；否则 `_progressPace.delay(350,700)`；`_progressInFlight` 时只记一次 trailing `_progressDue` | `dispose` 取消 `pollTimer`；`_canTrackTurn` 为 false 不启动；只更新 `_steer/_activity/_widgetDraft` 等 ValueNotifier，仅预览出现/消失或 read 变化才 `setState` |
| 收件箱轮询 `_scheduleTaskInbox` / `_refreshTaskInbox` | `1452-1529` | 单次 `Timer`，`_taskInboxSeconds` 4/8/16/30 s（按 `_confirmedIdle` 退避）；请求超时 12 s；in-flight 时 trailing | `dispose` 取消；`_trackInbox` 为 false 不调度；请求内检查 `epoch == _visibilityEpoch` 和 mounted；仅空→空不 `setState` |
| `_trackInbox` 条件 | `bunny_foreground.dart:14` | `!_backgrounded && (_inboxVisible || _autoMode || _workersActive)` | 后台时恒 false；路由覆盖时若后台仍有 workers（本夹具 `active:true`）仍为 true，因此覆盖场景仍有 15 次收件箱读 |
| 页面可见性 | `729-760`；`_ChatVisibility` `bunny_chat_rows.dart:281-293` | covered 时取消进度轮询、调度收件箱；`_inboxVisible` / `_visibilityEpoch` 控制过期响应 | 恢复可见重置退避并补一次收件箱 |
| 生命周期 | `bunny_home.dart:943-977` | hidden/paused：`_cancelLocation`、`_backgrounded=true`、清行缓存、epoch++、取消非本地处理中的 `pollTimer` 与 `_taskInboxTimer`；resumed：重算 pace、重载/补收件箱 | `dispose` 移除 observer 并取消全部 timer（996-1029） |
| 任务详情轮询 | `bunny_task_detail.dart:788-860` | running：`650` 或 pace `280-1000` ms；非 running 3 s；hidden/covered 不调度；响应无变化不 `setState` | 页面 hidden/covered 与 dispose 取消；finally 里重新 `_schedulePoll` |
| 审批到期计时 | `bunny_permission_panel.dart:191-214` | `_QueueState.schedule()` 只为最近 `expires` 创建一个 `Timer`；`_deadline` 相同且激活时去重；到期 `setState` 后重算 | `dispose` 取消 timer 并移除 observer（216-221） |
| 思考点动效 | `bunny_motion.dart:64-127` | 可见时 `Timer.periodic(1320 ms)` + `AnimationController(1200 ms)`；`motionChanged` 不可见时取消 | `dispose` 取消 timer 并释放 controller（97-101） |
| 到达动效 | `bunny_motion.dart:11-62` | `BunnyArrivals` 240 ms 过渡，按 id 包装，不改列表结构 | 随行卸载销毁 |

## 4. 审批/后台提问折叠与焦点

- 主聊 build 计算（`bunny_home.dart:4055-4108`）：
  - `liveBrowser = BunnyBrowser.state.value?['task'] != null`；
  - `_taskRequests` 来自 `task/inbox` 的待处理 request（`_refreshTaskInbox` 中 `setState(() => _taskRequests = requests)`，1510-1512）；
  - `pendingPermissions` 合并主聊历史审批卡 + 任务 request（任务 ask 仅在 `liveBrowser` 时纳入，4081-4107）；
  - `BunnyApprovalQueue(pendingPermissions, backgroundOnly: liveBrowser && approvals.isEmpty,
    questions: ask requestId 集合, publicBrowserIds: ..., composer: _composer(context, compact), onReconciled: ...)`（4391-4395）。
- `BunnyApprovalQueue`（`bunny_permission_panel.dart:142-300`）：
  - `_QueueState.initState`：`mini = backgroundOnly && publicBrowserIds.isEmpty`（172）；`didUpdateWidget` 在 entries 清空或 publicBrowser 变化时展开，在 backgroundOnly/entries 变化时重新按条件折叠（177-188）；
  - build 外层 `ListenableBuilder(ApprovalLedger.shared)`（223），按 id 去重并过滤 closed / 过期 / busy / uncertain（224-228）；
  - 标题：后台或提问卡为 `任务待处理 · N`（234-236）；
  - mini 分支（239-252）：`TextButton.icon(Key('bunny.approvals.restore'))` + `widget.composer`；
  - 展开分支（254-299）：顶部标题、可选 `skip_next`、`Key('bunny.approvals.minimize')`，主体为当前卡
    `KeyedSubtree(ValueKey(current.id), ...)`，**不再包含 composer**。展开时草稿输入框/停止按钮离开 widget 树，草稿文本由
    `BunnyHome` 的 `draft` controller 持有，最小化后恢复；这是现有设计，不是重复注入或状态丢失。
  - `ApprovalLedger`（17-93）：进程内 `ChangeNotifier` 共享提交闩锁，只存 requestId，不存参数；提交超时 10 s、回执读取 5 s；
    用 `closed/busy/uncertain` 三个集合防重复提交和重复发问。
- 非浏览器会话时任务请求作为 tail 行（`_taskRequestBubble` + `Key('bunny.task.inbox.bubble.<id>')`，`bunny_home.dart:3884,4102-4107`）
  展示，`liveBrowser` 时不进入 tail，避免与折叠队列重复。
- 草稿与停止入口：
  - 草稿输入框 `Key('bunny.draft')` / 任务会话 `Key('bunny.task.append.field')`（`bunny_home.dart:3759`），
    绑定 `draft` controller 与 `_draftFocus`；
  - 停止按钮 `Key('bunny.stop')`（3846）与发送按钮 `bunny.send` 在同一 composer 内，等待/忙碌时停止替换发送；
  - `_composer` 中展开按钮（3810-3830）与发送按钮（3852 起）都通过 `ValueListenableBuilder<TextEditingValue>(draft)` 逐键重建；
  - 引导按钮 `_guideButton`（`bunny_main_steering.dart:83-101`）再次嵌套监听 `draft`；
  - 因此键盘输入时同一草稿变化触发多个局部 builder（及可能的 composer 高度 `setState`），这是 `busy_main_typing_20`
    重建数远高于空闲的主要入口；按 widget 类型的实测归因见 `04-ATTRIBUTION.md` 与 `evidence/v16-instrumentation.json`。

## 5. 销毁清理

- `BunnyHome.dispose`（`bunny_home.dart:996-1029`）：
  - 移除 `BunnyBrowser.state` listener 与 `WidgetsBinding` observer；
  - 取消 `_noticeTaps`、`pollTimer`、`_taskInboxTimer`、`_flash`；`generation++`；
  - 移除滚动 listener、释放 `ScrollController`、`_rowCache`、`_mountedRows`；
  - 释放 `_draftFocus`、`draft`、`_steer`、`_activity`、`_widgetDraft`；若自己持有 client 则关闭。
- 队列与动效：`_QueueState.dispose` 取消 timer/observer；`BunnyThinkingDots.dispose` 取消周期 timer、释放 controller。
- 扩展夹具的销毁场景（`main_browser_approval_20s_dispose`）在卸载并 flush 一帧后继续 30 s：待定 timer、timer 唤醒、frame 请求、读请求均为 0（细节见 04）。
