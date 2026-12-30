# V16 联合复验归因与焦点/覆盖/后台/销毁对照

所有计数是 Linux Flutter 测试绑定（AutomatedTestWidgetsFlutterBinding）在合成时间、合成载荷和假客户端下的计数；
不是 Android 真机帧率、CPU 或功耗。每组预热 1 + 实测 5（n=5），本轮所有数值指标每次相同（最小=中位=最大）。
原始栈样本在 `evidence/v16-combined/v16-instrumentation.json` 的 `timerSamples`/`frameSamples`/`buildsByType`/`buildsByKey`。

## 1. 有焦点审批场景 main_browser_approval_60s

V15→V16：读 15→15、整页 build 14→2、全量 rebuild 8077→1175、帧 59→59、唤醒 136→136。

### 唤醒 136 = 光标 121 + 收件箱轮询 15（+ 到期 0）

- 光标 121：`EditableTextState._startCursorBlink` 周期 timer；测量窗口开始前 `enterText` 聚焦草稿时创建，
  `timerCreated_cursor=0`，60 s 约 2 次/秒。V16 与 V15 完全相同。
- 轮询 15：`BunnyHomeState._scheduleTaskInbox`（`bunny_home.dart:1657-1665`，由 `_refreshTaskInbox:1728` 重排）单次 Timer；
  请求待处理时保持 4 s 间隔（15 次）。
- 超时 0（新建 1）：`_QueueState.schedule`（`bunny_permission_panel.dart:191-214`，`didUpdateWidget:186`）为最近到期审批创建 1 个
  timer；夹具 TTL=120 s > 60 s 窗口，未到期。

### 帧 59 = 光标重绘 57 + composer 尺寸 rebuild 1 + 滚动语义 1

- 57：cursor 栈样本 `_CaretPainter.caretColor= -> RenderEditable.cursorColor= -> notifyListeners -> markNeedsPaint`，与焦点相关。
- 1：rebuild 栈样本 `BunnyHomeState._onComposerSize`（`bunny_home.dart:919-921`，`_MeasureSizeState.build:4653`）在审批折叠入口出现/高度变化时 setState。
- 1：other 栈样本 `ScrollableState._handleScrollMetricsNotification -> RenderObject.markNeedsSemanticsUpdate`。
- 与 V15 相同，说明这次提交没有改变光标 blink 帧或尺寸变化帧。

### 整页重建 14→2（8077→1175）

- V15 的 `_refreshTaskInbox` 在每次非空响应都 `setState`，60 s 内 14 次整页重建（约 577 widget/次）。
- V16 在 `bunny_home.dart:1710-1714` 先构造值投影 `views = requests.map(_entryView)`，仅 `!_sameViews(_requestViews, views)` 时
  `setState(() {})`；投影定义在 `bunny_inbox_view.dart:5-69`（嵌套列表按值、顺序敏感、不比较闭包/Map 身份）。
  等价非空快照不触发整页重建，但仍执行 `_workersActive`、退避、`_dispatchPending()` 等副作用。
- 实测 `pageBuilds=2`：首次新请求到达 t=8 s 的投影变化 1 次 + composer 折叠入口高度变化 1 次；
  后续 12+ 次等价轮询为 0 次。`buildsByKey` 中每个消息行/浏览器卡 key 计数均为 2（V15 为 14），
  证明重建范围确为整页减少而非子组件计数漂移。
- 全量 rebuild 1175 含这 2 次整页构建（约 2×~575）及审批队列/折叠入口的少量局部/尺寸重建；详见 `buildsByType`。

## 2. 无焦点与路由覆盖对照

- **无焦点**（`main_browser_approval_60s_unfocused`）：读 15、整页 2、rebuild 1175；唤醒 16 = cursor1 + polling15；
  帧 15→3 = rebuild 14→2 + other1。有焦点比无焦点多出的 120 次唤醒几乎全是光标 tick，44 帧差值为光标重绘；
  两者 rebuild 相同证明整页刷新下降与焦点无关。
- **路由覆盖**（`_covered`）：读 15（收件箱 15，全 `task/inbox`）、整页 2、rebuild 1151、帧 15→3（rebuild2+other1）、
  唤醒 15（全 polling，无 cursor 因路由 push 后草稿失焦）。覆盖时仍跟踪后台任务收件箱（`bunny_foreground.dart` 的
  `_trackInbox` 语义未改），但等价快照不再每 4 s 整页重建；相比 V15 的 14 次整页显著下降。
- **后台**（`main_browser_approval_60s_background`，paused）：读 0、整页 0、rebuild 0、帧 0、唤醒 121（全部 cursor）。
  `didChangeAppLifecycleState`（`bunny_home.dart:958-977`）在 paused/hidden 取消 `pollTimer` 与 `_taskInboxTimer`、
  清行缓存并置 `_backgrounded=true`；121 次光标 timer 仍在测试绑定中 tick（0 帧/0 读），是宿主测试绑定不模拟
  Android 暂停 vsync/电源管理的现象，不能据此断言真机后台行为或功耗。V15 与 V16 相同。
- **销毁**（`main_browser_approval_20s_dispose`）：销毁前 20 s 读 5、整页 2（V15 4）、rebuild 1175（V15 2327）、帧 19、
  唤醒 46（cursor41+polling5）；`pumpWidget(SizedBox())+pump()` 卸载后另测 30 个 1 s 帧：
  `pendingTimersAfterDispose=0`、`wakesAfterDispose=0`、`framesAfterDispose=0`、`readsAfterDispose=0`，
  5/5 次 `disposeClean=true`。对应 `BunnyHome.dispose`（`bunny_home.dart:1033-1075`）取消 poll/inbox timer、
  移除浏览器监听/observer、释放 controller/notifier，以及 `_QueueState.dispose`（`bunny_permission_panel.dart:211-215`）。

## 3. 忙碌输入 20 次（busy_main_typing_20）

V15→V16：读 34→34（progress29 + task_inbox5）、rebuild 1640→**1032**、帧 40→40、唤醒 130→130。

- 唤醒分类：cursor60（新建 44）+ polling34 + animation16 + other20。
  other20 来自测试绑定 `enterText` 产生的 idle timer（旧 V16-flutter 归因已确认，不计入产品）；cursor 中新增 44 个来自
  输入触发的 EditableText 光标计时器；polling/animation 与 V15 相同。
- 帧分类：animation39 + other1（与 V15 相同），无光标重绘帧；说明重建下降未转化为绘制帧下降。
- rebuild 下降 608（-37.1%）：相对同场景有焦点空闲 85，20 次输入增加 947（约 47.4 次/输入），V15 为增加 1555（约 77.8 次/输入）。
  与 V16 UI 改动相符：`bunny_home.dart:3895` 的 `ValueListenableBuilder<TextEditingValue>` 仅用于溢出测量/发送/引导的
  去空白空/非空变化，`bunny_main_steering.dart:83-102` 引导按钮也改为监听去空白就绪值；原逐键整组按钮构建减少。
  输入内容、焦点、引导与停止入口均保留（`draftFocusedAfter=true`、`guideVisible=true`、`stopVisible=true`，5/5）。
- 空闲对照：无焦点 rebuild80/帧21/唤醒50（polling34+animation16）；有焦点 rebuild85/帧20/唤醒92（cursor41+polling34+animation16+other1），
  V15 与 V16 完全一致。

## 4. 其它对照

- **键盘 inset 20 s**：读 34、整页 2、rebuild 1049、帧 22、唤醒 92（cursor41+polling34+animation16+other1），两版相同。
- **历史分页 600_24**：读 2（history1+inbox1）、整页 1、rebuild 858、帧 2、唤醒 1（polling1），两版相同；
  已加载 24→48、DB 600、渲染 6→8（`ListView.childrenDelegate.estimatedChildCount - 1` 与 `olderServed` 分开口径）。
- **任务详情 running 60 s**：读 61、整页 0、rebuild 240、帧 61、唤醒 107（polling61+animation46），两版相同；
  rebuild 240 全部来自思考点动效（Container 180 + AnimatedBuilder 60），帧全部为 animation。
- **空闲主聊 600 s**：读 23、rebuild 0、帧 0、唤醒 23（polling23），两版相同。
