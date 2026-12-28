# V9 A · Flutter 空闲轮询与页面生命周期

基线 `origin/fix/v8-combined@19b0732bccad73d1705bfb0a0e7805e746c32284`，分支 `fix/v9-flutter-idle`，独立工作树。仅 Flutter 调度、可见性及专属测试。没有重新应用 V8 接线，没有 Node、Android、动效或跨组改动。

## 调用链及定时条件

路径均相对 `dsh-go/app/lib/bunny/`。

|入口|运行条件与基线问题|V9 行为|
|---|---|---|
|bunny_home.dart · BunnyClient._connect|start 后 descriptor 为空且宿主处于 stopping、starting 或 ready，250 ms 后重读，最多 100 次。不是常驻轮询。|同客户端共享在途连接，关闭取消等待，保留只读重试上限。|
|同文件 · _load、_poll|有活动轮次才查 progress，350 ms 起，连续相同后至 700 ms。本地文件授权回合固定 350 ms 并保留后台终态检测。状态、历史、收件箱、进度读取有 12 秒超时。|在途冲突只保留一个待查标记，由请求结束释放。普通回合按 TickerMode 和应用生命周期暂停，恢复时合并状态，旧恢复响应不继续翻历史。|
|同文件 · _scheduleTaskInbox|主聊加载成功后查 task/inbox。活跃或旧协议每 4 秒，确认空闲后 8、16、30 秒退避。透明路由下 TickerMode 可继续启用，之前每 4 秒仅检查路由后重挂。|订阅当前路由状态，覆盖撤表，返回恢复。保留报告签名、请求去重、审批响应与通知监听。恢复时状态及审批可并行，慢历史不能挡住新审批。|
|bunny_task_detail.dart · _load、_refreshTail|running 有流时 280 ms，无流时 650 ms，静止后上限 1 秒。queued、待审批、待答或复核 checking 为 3 秒。其余终态无表。首段可能引出第二段。|先判可见性，失效首段不再读下一段或提交已读。首次可见从已提交游标补读，未接收过快照时为 0，与宿主 bunny-task-events.mjs 缺省游标相同。分页和尾部读完成后再挂表。|
|bunny_task_sidebar.dart|无周期表。初次、搜索、返回、归档、项目变化和终态等会请求 tasks，搜索可翻页。原先代次只防止旧结果覆写，不能阻止多次并发。|单次读取中合并后续刷新，按最后一次状态补读。背景、离屏和销毁使旧代次失效。|
|bunny_mmx.dart|仅当前前台 MMX 页有 jobs 且非 busy、非 dirty 时，15 秒轮询一个作业，随后读取 mmxState。|作业结果迟到时推迟后续状态读取，恢复只对账一次，不重发作业，不重放保存或验证。|
|bunny_ask_card.dart、bunny_permission_panel.dart、bunny_task_controls.dart|独立问答卡可见时按秒倒计时，隐藏保留绝对到期检查，队列卡由队列管到期。任务卡仅可操作且待处理时挂截止表。|队列单遍求最近截止时间，同一截止点复用定时器。任务卡只在可操作性、请求、状态或截止变化时重挂。保留恢复时校时、执行前检查和原 TTL。|
|bunny_performance.dart、bunny_diagnostics.dart|主动采样时有结束表（最多 60 秒）、前台 10 秒周期资源读取，停止后 1.3 秒收尾。原生读取有 1 秒超时，普通诊断已有 30 秒节流。|只在采样可见性真正变化时切换周期表，重复 resumed 不推迟下一次采样。帧回调跟随观察者，未新增逐帧操作。|

另查思考点动画的 1320 ms 周期，仅在动效开启、TickerMode 允许且非隐藏、暂停、脱离时运行，属 C 范围未动。任务通知监听不是计时器。Future.timeout 只结束 Dart 等待，不能证明底层 I/O 已被取消。

## 同夹具对比

Flutter 假时钟与模拟通道，输出 V9 前缀聚合计数。每组清空初始化调用，空闲夹具先用一次活跃回执建立 4 秒起始间隔。峰值为同一 action 尚未完成的模拟调用数。定时器计数按被测来源，收件箱用 Zone 记录对应间隔和 isActive，其他用定时器身份或触发行为。没有测进程全局定时器、Node 扫描次数、绘制帧数、物理唤醒、真机温升或节电比例。下列毫秒均为虚拟时间，零延迟表示没有额外推进虚拟时钟。

|夹具|基线|V9|
|---|---|---|
|前台确认空闲 600 秒|task/inbox 23，峰 1，末尾 1 表|相同。progress、state、task、tasks、spaces 均 0|
|全屏覆盖 600 秒|上述 action 全 0，收件箱 0 表|相同|
|透明覆盖 600 秒|task/inbox 0，但 150 次空回调，余 1 表|0 请求、0 回调、0 表，退出后 4 秒内恢复|
|后台 10 秒再恢复，30 轮|state 30、task/inbox 30，各峰 1|相同，每轮恢复立即各一次，末尾 1 张收件箱表，销毁后 0|
|慢 progress 遇覆盖与返回，阻塞 3 秒|重试表 1，释放后 1 ms 累计 1 次|重试表 0，释放后 1 ms 累计 2 次，峰仍 1|
|快速两次恢复，旧 state 迟到|state 1、task/inbox 2，漏新结果|state 2、task/inbox 2，各峰 1，释放后 1 ms 已显示新结果|
|恢复读遇全屏覆盖|隐藏 history 1，state 1|隐藏 history 0，返回 2 ms 内 state 累计 2，峰 1|
|任务首段迟到|覆盖时 task 累计 2，返回 2 ms 共 3|覆盖时 1，返回 2 ms 共 2，峰 1|
|侧栏慢读叠加刷新|tasks 5，峰 5|覆盖前 1，返回后共 2，峰 1|
|MMX 15 秒时查询后切后台|mmxPoll 1，后台结束前 mmxState 累计 2|mmxPoll 1，后台累计 1，后台无表，恢复 1 ms 对账后共 2|
|相同审批截止点重复构建 10 次|原表复用 0/10|10/10，修改截止点重挂，销毁取消|
|采样第 9 秒重复 resumed|到 10 秒读 1 次|到 10 秒读 2 次，含启动读取|
|流式中途新审批，4 秒|progress 8，task/inbox 1，state 0|相同，各峰 1，有审批卡，销毁 60 秒无调用|
|授权文件回合切后台|progress 2，state 1，task/inbox 0|相同，各峰 1，endTurn 仅一次|
|任务完成及取消分别测试|各 task 2|相同，终态及销毁后各推进 60 秒无新增调用|
|服务一直处于 starting，两次并发 connect，首次等待中关闭，推进 30 秒|start 2、descriptor 202、status 200，两条重试链|start、descriptor、status 各 1，关闭后等待表 0|
|首次 state 在途时暂停并恢复，随后推进 4 秒|state 1，task/inbox 2|丢弃旧快照，state 2 串行，task/inbox 2，均峰 1|

计数口径补充：MMX 只有一个在途作业，恢复对账后作业为空，不再挂 15 秒表。审批队列最多一张最近截止表；没有减少审批或变更校验。慢进度的 1 ms 指释放后观察到第二次读取的上界。计数没有包含 UI 动效、测试框架、系统或网络层的所有计时器。基线中的 150 次透明路由回调都没有到达 Node。侧栏的 5 次 tasks 是 Flutter 发起的请求，不能直接换算成数据库全表扫描。设备上平台通道延迟和线程调度需独立验收。

## 复跑

Linux，Flutter 3.47.9，离线现有 package_config 中 test_api 为 0.7.12，仓库锁定 0.7.14，未改依赖锁。测试字体由 DSH_TEST_FONT_DIR 提供，临时目录和测试构建缓存使用 /dev/shm。隔离基线用 git archive 导出指定 SHA 的应用源码、依赖包与测试，复制同一份新增测试，使用相同离线依赖。基线的失败是新增行为断言，不是既有测试失败。

在 dsh-go/app 下运行（Bash）：

```bash
flutter test --no-pub -r expanded test/bots/bunny_v9_idle_test.dart
flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_{v9_idle,poll_policy,poll_wiring,permission_panel,tasks,home,home_state,v8_performance,performance,mmx,ask_card,local_files,telemetry,background,navigation,settings}_test.dart
dart analyze lib/bunny/bunny_{home,mmx,task_detail,task_sidebar,permission_panel,task_controls,performance}.dart test/bots/bunny_v9_idle_test.dart
```

中途问题：第一次联合回归发现 2 和 4 页堆叠时，首次可见没有立即从游标查询。改为先解析可见性，首次露出读取未提交过的起始游标。原测试保持不动，复测 1/2/4 页对应 60 秒尾部读取为 [62]、[62, 0]、[62, 0, 0, 0]，峰值均为 1，切换后 1 ms 内目标页读取一次。另修正测试夹具的 Map 值类型、前台初始状态以及预热回执，统一口径后重新跑基线。

## 小米 14 纯界面验收

1. 由主控提供同模式基线包与候选包，保留数据，记录版本、亮度、网络、充电状态和系统刷新率。每轮保持相同起始条件。选择无敏感内容的已有会话。无需脚本、真实付费调用或清数据。
2. 冷启动一次，主聊静置 10 分钟。第二轮分别在设置全屏、模型选择弹层停留 10 分钟，返回后确认消息、输入框、侧栏未卡住。记录起止时间、电池页面的耗电和发热体感。弹层保持打开期间不要求其下面的卡片可操作。
3. 利用已有任务，交替打开详情、侧栏、设置，快速返回；切后台、锁屏、恢复，重复 30 次。检查后台任务完成、通知点入、审批展示、过期拒绝和主动取消。检查切换时不会把旧审批带回来，重复点击不会产生重复提交。若无在途任务应记录未验，不能用空闲数据代替。
4. 有现成 MMX 作业时查看作品页，切后台再返回，确认不会重复创建作业、失败原因可见。已有授权文件回合结束后核对授权释放。普通聊天与设置不应启动 Ubuntu。
5. 如需定位短时间卡顿，另做一次设置 → 诊断 → 性能采样 60 秒，重复操作，结束后等待 2 秒再导出诊断日志。按时间对照 lifecycle、请求聚合和资源记录。请勿把单次采样外推为十分钟耗电，分享前检查脱敏。

未接真机，无 APK、真实账号、付费模型或系统级功耗测试。未改 Node 调度及后台通知、审批规则、签名、双环境和 Ubuntu 启动策略。无跨区接线补丁。

## 最终结果

同一份 V9 用例在基线 6 通过、10 失败。修复后 16 项均通过，计入上述 16 个测试文件合计 187/187，不重复加总。定向 dart analyze 无错误、无警告，保留 11 条 info，git blame 核对这些行属于既有 permission_panel 与 task_controls 代码，包括一处异步间隔后的 BuildContext 提示。未跑全仓测试。
