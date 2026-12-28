# Bunny V8 A · 全应用性能与资源生命周期

基线为 `feat/t-plugins@5b689a6d33822f68937e7d362a96e9d36371954e`，交付分支为 `fix/v8-performance`。未重放 V7 补丁。范围为 Flutter 外层，MCode 单独验收。

## 已复现的重复工作

使用 Linux Flutter widget 夹具、内存偏好、FakeBunnyClient 和模拟平台通道。先在基线运行新增用例，再用相同参数复跑。计数从首次加载稳定之后开始。

|操作及观测点|基线|修改后|
|---|---:|---:|
|960×850、DPR 1，三次进入设置、供应商，逐级退出，无写入。侧栏 tasks|3|0|
|同场景主聊 state|3|0|
|同场景 mmxState|3|0|
|同场景客户端 ubuntu 调用|0|0|
|500 条消息，五次从 0 跳到 3200 并确认缩略图卸载，再回到 0。ImageProvider 与首次相等|0/5|5/5|

窄屏未常驻侧栏，不应把宽屏的 tasks 差值套用到手机。缓存键一致可使 Flutter 复用已缓存的图像，不能证明 GPU 命中或实际解码次数。模拟 ubuntu 调用为零只覆盖该路径，不代表已经检查真机进程。上述计数不能推算帧率、温度或节电比例。

## 路径、根因和改动

- `dsh-go/app/lib/bunny/bunny_home.dart` 的 _preferences 无条件要求侧栏 reload，_providers 无条件刷新 MMX 并重新连接读取主聊。改为在归档天数写入和历史清理后刷新侧栏。供应商页由 `bunny_preferences.dart` 的端口转发原生读写，不捕获密钥。退出时等待在途写入，成功变更才刷新。模拟一次删除后检查 state 和 MMX 各刷新一次。麦克风显示偏好与 MMX 状态并行读取。语音及 MMX 专页仍在返回时刷新配置。
- 二级页返回时 _run 总是 setState，重建整组 ListTile。保留防重复点击，导航返回仅在显示值变化或控件曾渲染为禁用时刷新。设置的本地项、版本、回收站、Skydive 和 PTC 原有读取互相独立。未新增同步文件读取。
- `bunny_theme.dart` 中 BunnySlideRoute 在每次 buildTransitions 新建 CurvedAnimation，后者会订阅父动画。改为路由持有一组曲线与位移，随路由释放，保留 240/200 ms、方向和曲线。未改顶栏渐变、输入框实色、高刷或动画开关。
- 现有主聊反向 ListView 按需构建，索引在结构变化时失效，锚点只遍历挂载行。Markdown 及交互组件的解析缓存随行存活。离屏重建时，旧缩略图反复解码 Base64，且相同用户文本重复 TextPainter.layout。新增 `bunny_chat_rows.dart` 页面内有界缓存。缩略图以原数据为键，最多 32 项，按字节和字符串双字节估计合计上限 512 KiB（不含对象开销及 Flutter 全局图像缓存）。超限仍显示。折叠测量按内容、样式、宽度、行数、方向、缩放和语言缓存 128 个布尔值，超过 4096 字符跳过缓存。主聊内存压力、清缓存、删历史和页面销毁释放引用。不缓存完整文件、段落或交互回调。长 Markdown 离屏后仍可能重新解析。
- `bunny_performance.dart` 与 `bunny_frame_window.dart` 复用 60 秒采样。主路由、设置的 secondaryAnimation 只订阅状态变化，销毁移除监听。导出时在原有报告计算路径按场景和刷新率分组，不逐帧 setState。未增加常驻定时器或记录正文、网址、凭据。

## 生命周期与跨组边界

|状态|观察与约束|
|---|---|
|前台空闲|保留收件箱退避。模拟 600 秒确认空闲，task/inbox 23 次，state、progress 为 0。不能停掉接收新任务消息所需的检查。|
|遮挡|TickerMode 抑制主聊和任务页的普通轮询及思考动画。转场中页面可能同时可见，完全遮挡后停止。浏览器卡片继续使用 ModalRoute.isCurrentOf 与 TickerMode，内部归 B。|
|后台、锁屏|按 hidden / paused 处理，停止常规 UI 轮询与采样周期请求。已授权本地文件任务保留终态确认。锁屏实机事件顺序待验。|
|恢复|十次模拟恢复各补一次 state 与收件箱请求。慢请求用既有代次保护。十次后台切换后采样器在下一周期仅发一次请求。|
|销毁|取消轮询、监听、动画和采样，测试推进 70 秒无新增采样。保留原有任务调度、审批到期及消息通道。|

无其他组接线补丁。未修改浏览器内部、Node、搜索、权限、账户协议、Ubuntu、签名或 CI。未使用真实账号或付费模型，未构建 APK。

## 小米 14 仅用手机复测

1. 使用主控提供的同模式基线包和候选包，保留用户数据。记录版本、系统刷新率选项、亮度、电量、是否充电和初始温度条件。每个场景分开采样，尽量在相同热状态下重复三遍。真机数据尚缺，UI/Raster P50、P95、P99、超预算率、CPU、温度与电量变化均留待实测。
2. 在设置底部「诊断」点「性能采样 · 60 秒」。返回聊天后开始操作。首次打开设置发生在点击采样之前，不能从该段反推冷启动。可从聊天冷启动后直接导出查看入口计数，另测采样中的第一次及后续进退。
3. 第一段反复进入设置、供应商二级页，交替用顶部返回键和系统侧滑，含一次拖到中途取消。观察输入框、页面亮暗和返回位置。第二段用含长文、代码、图表、审批、任务卡与图片的历史，快速上下反甩，翻页，在回复到达时停在上方，最后主动回底部。第三段空闲、切后台、锁屏、恢复，另在已有任务时观察审批与结果到达。普通聊天和设置不主动进入 Ubuntu。
4. 每段结束等待约 2 秒接收尾批帧，在下一段开始前点「设置 → 诊断 → 导出诊断日志」，核对提示后保存到本机。记录各动作的大致相对秒数，分享前检查脱敏。不要附聊天截图、密钥或原始私有资料。
5. 在 JSON 的 performance 下按 sceneTimeline 对照 mainChat、settings、settingsDetail、transition、opening、returning、scroll、fling、background。settingsDetail 包含覆盖设置的其他路由，不能仅据此推断具体菜单。场景允许重叠，不能相加。按 scenes 下各场景的 byRefreshHz 比较 buildUs、rasterUs、overBudgetPercent。60/90/120 各容许 ±1 Hz，其余已知值归 other。使用每帧实际报告频率，任一阶段超过 1 秒除以 Hz 即记一次，未知频率从分母排除，无有效分母显示 null。Flutter 报告值不保证等于面板瞬时刷新率。检查 worstStages、samplingOverhead、resources 和 warnings。超预算并不等于实际丢帧，电池数据属于全机。

## 自动化验证

在 `dsh-go/app` 下执行。Linux，Flutter 3.47.9，使用现成离线 package_config，test_api 为 0.7.12，仓库锁文件要求 0.7.14。本次没有修改依赖或锁文件，严格锁定环境仍需由主控复跑。测试字体使用本地目录，临时目录使用 /dev/shm。

```bash
flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_{v8_performance,frame_window,telemetry,home,settings,performance,poll_policy,poll_wiring,scrolling,worker_scrolling,diagnostics,attachments,navigation,motion,background,history_hub,redesign,mmx}_test.dart test/bots/widgets/visual_test.dart
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_{v8_performance,frame_window,telemetry,diagnostics}_test.dart
dart analyze lib/bunny/{bunny_home,bunny_performance,bunny_frame_window,bunny_theme,bunny_preferences,bunny_chat_rows}.dart test/bots/bunny_v8_performance_test.dart
```

- 既有混合主聊 100、1000、5000、10000 条，五次无变化重建的历史索引读取和 Markdown 重建均为 0，拖动未重建 BunnyHome。另测任务时间线、流式回复、翻页定位和长列表返回。
- `test/bots/bunny_v8_performance_test.dart` 覆盖分组预算、三次进退和实际写入回调、图片复用与内存压力、同一路由动画复用及返回、采样周期回收、1000 条含折线图和任务卡的混合列表反甩及进退设置后位置。定时器通过模拟时钟下的可观察调用计数验证，不做进程级定时器总数推断。
- 回归中单独复现预测返回拖动被标为 opening。按导航器手势状态归入 returning 并加 backGesture，测试使用 Flutter 路由的开始、更新、取消及提交 API。系统若只发普通 pop，则仅记录 returning。系统手势分发和真实显示帧须另验。

扩展回归 115/115 通过。其后补充预测返回方向修复，定向复跑 26/26 通过，两批重叠，不合计。最终 6 个实现文件及新增测试的 dart analyze 无问题。未跑整个应用的全量测试。
