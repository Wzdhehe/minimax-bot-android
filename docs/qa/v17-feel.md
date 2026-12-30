# V17 B 设置进退与聊天快滑

## CHECKPOINT 1 · 起点

fix/v17-feel 独立工作树。HEAD 和 origin/fix/v16-combined 均为 cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af。git ls-remote origin refs/heads/qa/v17-motion 为空，fetch 提示 couldn't find remote ref，无 QA 提交可读。改用独立 Flutter 行为测试。
Android ARM64 入口见 dsh-go/tooling/bunny-arm64/README.md:77，app/lib/main.dart:38、app.dart:43。BUNNY_PREVIEW 选择 BunnyHome，V10_WIRING 仅见于插件入口测试。bunny_home.dart:1890 推入 BunnySlideRoute，:3334,3389 构建 BunnyMarkdown。未改 A 的页面。

## CHECKPOINT 2 · 先复现

基线 bunny_preferences.dart:47–48,61–74,91–104 的两次异步结果分别 setState，连带重建归档行。真实设置页 20 次重新进入和 20 次保留设置根页进入任务与执行，两个响应错开 32 ms，每组无关归档行重建 40 次。列表、Skydive、PTC、state 各 20 次，无重复读证据。冷暖在此指路由，不是重启 Android 进程。bunny_markdown.dart:204,275 的短文本路径排除普通英文半角标点，导致混排双向快滑反复构建 Markdown 子树。先固定基线，用构建回调区分普通句子和必须保留的富文本。

## CHECKPOINT 3 · 设置分离

两个开关读和重试交给对应的已挂载组件，写仍经过原 _run 互斥。第一轮单独改设置，两组分批回包构建各由 6400 到 3240，归档行由 40 到 0，paint 回调仍为 13720。V14 设置相关测试通过。此时混排专项仍按预期失败，23 次 Markdown 构建中 14 次为普通短句。下一步独立核对绘制边界和短文本路径。

## CHECKPOINT 4 · 快滑和绘制

bunny_markdown.dart 的短句分支仅接收限定字符、长度不超过 512、无附件且单行的内容。新增标点路径以字母或汉字开头，英文冒号和句点后须为空格或结尾。保留链接、数字列表、LaTeX、换行及格式语法的富文本路径。无自然语言决策或历史缓存。四次双向 fling 中 Markdown build 23→9，普通句子 14→0。两开关各自增加 RepaintBoundary 后，相同进退轨迹每组再减少 1980 次绘制回调，保留该改动。未更改主题、转场或刷新率。

分页初次测试在 jumpTo 估测的最大滚动位置后一帧即送页，基线和改后均出现 84.43 逻辑像素位移。追加控制实验，在闸门未释放时先观察 40 帧，再测回包时的位移，保留小于 1 的响应断言。快速退出时另外检查路由已经 pop 而组件尚未 dispose 的窗口。

## CHECKPOINT 5 · 返回竞态和跨组观察

基线 bunny_execution.dart:48–53 在 spaces/list 返回后仅检查 mounted。在已点击返回、退出动画尚未结束时释放请求，旧页仍接着调用一次 state。增加 isActive 校验，单纯被覆盖的有效路由仍可完成读取。未变更模型选择和写入协议。

输入归因纠正：早期夹具同时设置不相交的选区 1–3 和 composing 4–6，初看是审批后 composing 清空。把检查前移，在两条审批插入前已经失败，两版一致，不能归因于审批。Flutter editable_text.dart:343 的选区规则明确允许清除选区外的组合区。最终分两种输入，在输入刚建立、旧页仍挂起、完成前插、出现两条阻塞审批四个时点检查完整 TextEditingValue。一种是光标 6、组合区 4–6，另一种是选区 1–3、无活跃组合。未改输入框或审批组件，不主张已解决不相交的合成输入。

## 最短真机 Profile 清单（NOT_RUN）

1. 主控用同签名同配置的 ARM64 Profile 两版本、合成本地账号与同一夹具，开启 BUNNY_PREVIEW 和 V10_WIRING。不清用户数据、不联网。固定设备方向、系统刷新率、温度起点、动画倍率和字体。DevTools Performance 分开记录 UI、Raster、GC、shader 与 missed frame，另轮开启 Track widget builds/layouts/paints 排查，不把带追踪的耗时混入无追踪样本。
2. 设置 → 任务与执行。冷组每次退回主聊，暖组只退到设置，各 20 次。另在列表读取未完成时边缘返回，确认退出后不会接着取 state。切深浅主题和 320 dp 等效宽度、1.6 倍字体。延迟开关读，离开再打开并修改，释放旧结果，检查值、标题、读屏和返回手势。
3. 300 条混排主聊，持续双向快滑再反向，记录帧时间分布、中途卡顿和尾端偏移。旧页加载到一半时保留拼音组合及选区，插入页、检查引用与未读。再分别触发两条阻塞审批及浏览器后台审批，观察键盘和焦点，不点授权。离开 30 秒记录宿主请求、动画和残留对象。每项至少 5 轮，报中位和范围；电量要另做长时设备实验。

未改 bunny_home.dart、bunny_task_detail.dart、转场、主题、系统刷新率、滚动策略、授权及 V16 时间线。没有跨区接线补丁。两个开关只保留各自挂载期状态，未加轮询、整页缓存、keepAlive 或历史预建。

## 宿主同轨迹对照

Linux x86_64，Flutter 3.47.9、Dart 3.13.7。独立稀疏工作树，以临时目录补齐未变文件和字体，基线及改后同一 SDK、离线缓存和夹具，临时副本 pub get --offline 解析 test_api 0.7.12（仓库锁为 0.7.14），未改仓库锁。debugOnRebuildDirtyWidget 和 debugOnProfilePaint 记录全树构建、绘制回调，Markdown 计 GptMarkdown build，不是解析器 CPU 采样。BunnyHome 实际组件，FakeBunnyClient + MockMethodChannel。冷组浅色每次重建设置根路由，暖组深色保留根路由。两组只各自与原版比，不互相比。390×844，64 ms 后开始分批释放两项读取，间隔 32 ms。

|轨迹|构建前→后|绘制前→后|宿主调用前→后|
|---|---:|---:|---|
|冷组 20 次，模拟 36560 ms|58560→55540|78140→76160|80→80，另账号状态 20→20|
|暖组 20 次，模拟 18560 ms|36180→33160|39420→37440|80→80，另账号状态 0→0|
|其中开关回包阶段，每组|6400→3240|13720→13420|无额外读取|
|进入后在 list 返回之前 pop|单独测请求|单独测请求|后续 state 1→0|
|300 条混排双向 fling|763→707|2096→2068|0→0|

两组正常路径的 80 次分别是 list、state、skydive、ptc 各 20。卸载后再模拟 30 s 额外客户端调用和瞬态帧回调均 0，不等于堆泄漏证明。混排包括普通中英文、表格、粗体和用户消息。位移 ±260、速度 4500、每次 15×16 ms，正反各两次，峰值采样 2319.24、结束 0，稳定 1 s 漂移 0，两版一致。只对本轨迹计数，不推断 Android 功耗、FPS 或真实首帧。

## 复现步骤

从固定基线另建对照工作树，仅复制新增的 dsh-go/app/test/bots/bunny_v17_feel_test.dart，不替换原测试。改后在本分支运行。两者准备相同的离线依赖和 DSH_TEST_FONT_DIR。在各自 dsh-go/app 执行以下 Bash 命令。对照组执行第一条，改后执行第二条，第二条包括第一条的测试。

```bash
flags=(--no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true)
flutter test "${flags[@]}" test/bots/bunny_v17_feel_test.dart
flutter test "${flags[@]}" --concurrency=3 test/bots/bunny_{v17_feel,v14_settings,v14_refresh,v14_navigation,v8_performance,v8_wiring,v9_idle,v9_render_idle,v15_work,v16_combined,v16_ui,v16_main,settings,home,home_state,chat_interactions,scrolling,worker_scrolling,permission_panel,motion,timeline,foreground}_test.dart test/plugin_compat/v10_plugin_entry_test.dart
```

按 FEEL 前缀读取原始计数。专项文件中 Meter 只在测试时安装，finally 还原原回调。全程合成数据，不接生产账号。没有新增运行时埋点。

## CHECKPOINT 6 · 最终夹具

产品及测试提交 a667132702a7c42b6673b85015fa9222cc3ff3d8。基线仅替换回 3 个产品文件，测试源码一致。基线专项墙钟 49.077 s，4 项 PASS、4 项 FAIL（冷暖归档重建各一、普通句子进入 Markdown、路由退出后额外 state），预期红测不计通过。改后 8 项专项均 PASS。未修改任何原测试。

- 旧页 20 条前插到原 20 条，随后恢复时两条合成阻塞审批入列。组合输入与普通选区两组各自基线→改后为构建 2434→2342，绘制 1901→1887，Markdown 23→0，history、state、task/inbox 均各 1 次。每次均在输入建立、等待、前插后和审批后核对完整编辑值。不能由此推断真实键盘仍显示。
- 未解决的独立现象：jumpTo 估测最大位置后等待 40 × 16 ms，在旧页尚未返回时锚点纵坐标已变化 −96.50 逻辑像素。释放旧页后差 0.495，两版一致。请 A 组对照手势与程序化跳转，分别记录滚动边界估值、实际 extent 和回弹，不宜直接补偿 96.50。定位见 bunny_v17_feel_test.dart 的 prepend 用例和 bunny_home.dart:4484 附近的逆序列表。
- 窄屏 320×620、字号 1.6 深色环境下，旧开关读取被延迟，退出再进、改值、释放旧响应，仍显示新值。转场最初 64 ms 即可找到返回控件。未引入不可见动画，退出残留检查只覆盖测试宿主。原 V9 静置和浏览器场景单独纳入回归。

## CHECKPOINT 7 · 回归结论

- PASS。a667132 的定向 Flutter 套件 23 个测试文件、179 项通过，含上述 8 项，墙钟 129.982 s（含临时准备与编译）。V14 另做根页进退预热 2 次，5 组各 30 次，构建 33660 [33660,33660]，账号状态 30 [30,30]，FakeBunnyClient 0，模拟每组 27000 ms，宿主墙钟中位 8090 ms，范围 5364–9292 ms。V9 主聊 600 次模拟静置记录请求、构建、绘制、瞬态回调均 0。包含 V10 两入口、V15 引导和浏览器、V16 身份隔离、审批、引用、未读、聊天与任务滚动。
- BLOCKED。开工及验收前均未获取 qa/v17-motion，独立夹具不证明与 QA 原始轨迹完全相同。
- NOT_RUN。全仓测试、Android ARM64 构建、设备 Profile、真实手势返回、读屏和功耗。未测对象堆留存与真实 GPU 图层内存。
- 第一轮静态检查只在新增测试发现四条 avoid_print 和一处括号提示。随后仅调整测试输出为 debugPrint 并加括号，未改断言或产品。
- PASS。测试输出清理后再跑专项 8/8（与上面重叠，不累加）。在 dsh-go/app 执行 dart analyze lib/bunny/bunny_preferences.dart lib/bunny/bunny_execution.dart lib/bunny/bunny_markdown.dart test/bots/bunny_v17_feel_test.dart，No issues found。
