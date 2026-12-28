# Bunny V9 C · 静帧、动效与局部重建

共同基线 `origin/fix/v8-combined@19b0732bccad73d1705bfb0a0e7805e746c32284`，工作分支 `fix/v9-render-idle`。使用独立工作树和两份临时 Flutter 副本。未重放 V8 接线，未修改验收分支、账号、权限、网络、Android 服务、Node 调度、插件、依赖或构建配置。

## 合并须知

主控纳入分支后，在仓库根目录检查并应用一次 [任务页接线补丁](v9-render-idle-wiring.patch)。若 A 已调整任务页，合并时保留 A 的轮询策略及代次校验。补丁只涉及 bunny_task_detail.dart，工作树未直接修改它或 bunny_home.dart。未接线时任务预览的专项断言会失败。

```bash
git apply --check docs/qa/v9-render-idle-wiring.patch
git apply docs/qa/v9-render-idle-wiring.patch
```

原先任务页把 widgetDraft 一起放进尾部快照。即使只有草稿字符串变化，也会 setState 重建任务页。补丁把草稿单独交给 ValueNotifier，使用同一个气泡构造器和局部重绘边界。快照继续比较任务、控件开关、live、游标与分页。草稿改变照常通知原有退避策略，保留新事件、待审批、追尾、取消和销毁逻辑。主聊已有局部订阅，沿用其选择和引用路径。

## 证据

Linux Flutter 3.50.3 widget 测试，内存设置、模拟客户端、虚拟时钟。两份代码使用同一测试文件和字体。预热显式推进 8 × 300 ms。静止窗口每 100 ms 推进一次，共 600 次。没有在新增用例里使用 pumpAndSettle。数值按 **帧请求 / build / paint** 记录。

|场景|显式 pump|基线|接线后|
|---|---:|---:|---:|
|高档位滑块静置|600|600 / 600 / 14400|0 / 0 / 0|
|思考点已滑出但仍挂载|600|600 / 2400 / 0|0 / 0 / 0|
|已跳过且折叠|600|60 / 1980 / 0|0 / 0 / 0|
|待回答秒数|600|60 / 6960 / 6420|60 / 120 / 5700|
|隐藏审批|600|0 / 0 / 0|0 / 0 / 0|
|inactive 3 秒|30|30 / 120 / 352|0 / 0 / 0|
|前台思考 2 秒|20|20 / 80 / 240|20 / 80 / 240|
|回到视口 2 秒|20|20 / 80 / 256|20 / 80 / 240|
|恢复前台 2 秒|20|20 / 80 / 240|20 / 80 / 240|
|TickerMode 关闭|600|0 / 0 / 0|0 / 0 / 0|
|万条主聊失焦静置|600|0 / 0 / 0|0 / 0 / 0|
|浏览器静态预览|600|0 / 0 / 0|0 / 0 / 0|
|键盘开关与输入|16|6 / 1501 / 1417|6 / 1501 / 1417|
|万条主聊往返|10|11 / 3960 / 1280|11 / 3960 / 1280|
|设置三进三出|18|18 / 12822 / 7728|18 / 12822 / 7728|
|返回后静置|600|0 / 0 / 0|0 / 0 / 0|
|任务草稿更新|10|10 / 3540 / 2780|10 / 160 / 1790|

- 自定义 AutomatedTestWidgetsFlutterBinding 在 scheduleFrame 前后检查 hasScheduledFrame，仅统计从没有待处理帧变为已有的次数。同一帧内的重复请求合并。pump 是时钟推进，手势和路由场景也包含输入事件导致的调度。窗口边界可能已有待处理帧。
- build 来自 debugOnRebuildDirtyWidget。paint 来自 debugOnProfilePaint 对 paintChild 的回调，含合成已有图层。均统计夹具整树，不能推算 GPU 实际光栅次数、物理屏幕刷新、CPU 唤醒、FPS 或省电比例。计时窗口并非 10 Hz 限帧策略。
- 键盘夹具为输入文本、模拟底部 240 px、关闭并失焦。主聊 960×850、DPR 1，1 万条消息在 0 与 3200 之间往返五次，检查末条与偏移。三次真实设置路由进退，显式推进转场。另跑 V8 混合内容、反甩、定位、任务时间线各档规模和预测返回测试。这些数字不能证明小米 14 上设置过渡或快滑已达目标帧率。
- 可见倒计时仍逐秒反馈，卡片本身的 build 由 60 次变为 0。任务草稿用 10 × 650 ms 采样，保持 10 次模拟尾部调用，任务页 build 从 10 次变为 0。测试分别验证最新内容和完成后移除草稿。未将轮询次数或列表扫描混入帧统计。
- 基线和修复后均检查思考控制器销毁标志。卸载后验证无待处理帧和瞬态回调，含高档位滑块拖动取消、重复进入退出、模拟后台 60 秒再恢复。侧栏切换减少动画两轮，基线在重建第二个 Ticker 时触发 SingleTickerProvider 断言。

## 渲染审查与改动

1. `bunny_model_sheet.dart` 在高档位一直 repeat。现在进入或选中相应档位时播放一次 1600 ms 流光，CustomPainter 直接订阅控制器，结束后静止。保留拖动、吸附、触觉和强度展示。
2. `bunny_motion.dart` 的思考点仅依赖 TickerMode 时，滑出可见区域但仍留在列表缓存的行继续推进。新增 `bunny_motion_visibility.dart`，根据当前路由、前后台、减少动画、TickerMode 与最近视口相交状态启停。只在滚动、依赖与尺寸等变化时安排几何检查，每个实例至多一个待执行的 post-frame 回调，不调用 scheduleFrame。停用时取消循环定时器并停止控制器。保持原 1200 ms 动画和 1320 ms 周期。最近视口检测无法识别所有局部遮挡和嵌套裁剪。
3. `bunny_task_sidebar.dart` 搜索结果的运行点复用同一个控制器和曲线，保留语义与静态图标，销毁时移除观察器和滚动监听。运行中的可见反馈有意保留。
4. `bunny_ask_card.dart` 折叠已跳过的卡只在过期时更新，重新展开时也在相对时间的分钟边界更新。待回答只更新秒数子树，过期再刷新整卡。隐藏时保留绝对截止检查。结构化审批面板仍由原队列管理截止时间，不重复提交。状态变化和销毁都会取消旧定时器。倒计时文本布局仍有绘制成本。
5. 浏览器预览按状态通知更新，Flutter 静止卡片未发现持续 Ticker，不涉及原生网页和媒体解码。输入框用原生 Flutter 编辑焦点、光标和选区，未禁用光标。原有挂载行锚点、有限追尾和测量回调保留。设置页复用 V8 路由动画，240/200 ms 曲线按路由释放。保留深色压暗、浅色压白单层渐变、高对比模式及实色输入框。未新增模糊、遮罩或限帧。
6. 无新增跨页缓存。保留 V8 页面级缩略图 32 项和约 512 KiB 双上限、折叠测量 128 项及长文本跳过策略。任务流只持有当前草稿，销毁释放。滚动可见性只为挂载的相应组件持有一个 ScrollPosition 引用。Flutter 全局图像缓存及 GPU 资源不计入这些上限。

## 回归与复跑

在已接线临时副本的 dsh-go/app 内，使用项目字体及已解析依赖。测试夹具需要同级 ../tooling/bunny-widgets/examples.json 与本地路径包。基础夹具先在原版源码运行，预期暴露上述问题。

```bash
flutter test --no-pub -r expanded test/bots/bunny_v9_render_idle_test.dart
flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_*test.dart test/bots/widgets/visual_test.dart test/{chat/image_viewer_theme,common/theme_controls,theme/palette_contrast,theme/palette_preview,ui_config/app_theme}_test.dart
flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_{v9_render_idle,ask_card,delivery,motion,permission_panel,tasks,home,redesign,v8_performance}_test.dart test/bots/widgets/visual_test.dart
dart analyze lib/bunny/bunny_{ask_card,model_sheet,motion,motion_visibility,task_sidebar,task_detail}.dart test/bots/bunny_v9_render_idle_test.dart
```

第一轮缺少路径包和可视化示例，补入同基线文件。试验缩短思考点动画后，任务队列发送和思考详情增量两个既有用例未通过。已恢复原有前台节奏，保留离屏停止。初版新测试错误地将 paused 直接切到 resumed，改为经过 hidden 与 inactive 的完整迁移。流测试从 700 ms 调整到与 650 ms 既有轮询周期一致，断言 10 次回调。并行启动多套编译时容器发生一次内存不足，放弃未完成批次，改为单套件运行。

- 基线同一夹具 3 通过、7 失败。最后一个后台到期用例受前一例 Ticker 异常后焦点树断言影响，单独复跑基线通过，不能当成第七个独立缺陷。
- 最终接线树完整 Flutter 批次 533 通过、0 失败。1 个已有调色板预览测试需要输出目录，另设 DSH_PALETTE_PREVIEW 后连同 V9 十项复跑 11/11 通过。两批重叠，计数不相加。V9 两轮输出计数完全一致。测试源码和产品文件与临时副本逐字节比对一致，任务页补丁正向和反向检查通过。
- dart analyze 覆盖 5 个实现文件、任务页和新测试，0 错误、0 警告、8 条 info，含 6 条 Material 导入弃用和 2 条已有 if 语句风格提示。

```bash
DSH_PALETTE_PREVIEW=/tmp/bunny-palette flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_v9_render_idle_test.dart test/theme/palette_preview_test.dart
flutter test --no-pub -r expanded test/bots/bunny_v9_render_idle_test.dart --plain-name 'expiry in background'
```

## 小米 14 纯界面待验

1. 使用主控已接线的同模式版本。两版保持相同亮度、刷新率策略、电量区间、充电状态和起始温度。每轮从设置打开“性能采样 · 60 秒”，返回目标页面。结束后在设置导出诊断日志，先核对脱敏预览。每种场景单独采样，重复三轮。
2. 主聊历史加载完保持失焦静止，再对比高档位模型面板静置。记录实际刷新率、样本量、build 和 raster 的 P95/P99、连续超预算、进程 CPU 窗口与热状态。静止期无帧可能是预期行为，零样本不能得出 FPS。
3. 在已有运行任务中把思考点刚好滑出屏幕，再滑回、切到设置、锁屏、恢复并取消任务。检查可见时反馈恢复，隐藏期间不重复提交审批，过期后不可继续批准。系统“移除动画”开关来回切换，检查任务搜索页。
4. 主聊和任务长历史交替快甩，点击回底、长按选区，打开键盘并保持草稿，反复进退设置及取消返回。检查深浅色顶部、输入框、滚动锚点、任务流和浏览器预览。分别保存报告，按动态刷新预算比较 UI 与 raster，单独记录导航和键盘过渡。
5. 未连接手机、未使用真实账号或付费模型、未构建 APK。宿主数据不能证明整机发热或耗电已经改善。真实系统后台行为、高刷新率、输入法、TalkBack 和 GPU 瓶颈均待设备验证。
