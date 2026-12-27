<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V6 聊天滚动复查

T-V6-A-Flutter-Scrolling · 基线 `15f2708683c080cff544ff6a35fa3529ba694e35` · 独立分支 `fix/v6-flutter-scrolling`

小米 14 的反馈来自 ARM64 Debug Preview。本次只使用 Linux Flutter 3.47.9、合成数据和假客户端。结果能说明 Flutter 层重复工作量，不能判定设备是 UI 线程、光栅化、调频还是后台负载主导，也不能由此推算手机帧率、发热或续航。

## 逐段排查和改动

以下文件在 `dsh-go/app/lib/bunny/`。

| 路径 | 证据、处理和保留项 |
|---|---|
| 主聊 `bunny_home.dart`、`bunny_chat_rows.dart` | 原本就是反向 ListView.builder，但每次 build 筛两遍历史再生成时间标记。现在按列表版本建立普通行、审批、时间和索引。替换历史、发送重试、删除临时行、权限状态就地变更均使索引失效。动态尾部只包含浏览器、请求、草稿、思考和待批行。代价为 O(N) 行引用及索引，不复制正文。 |
| 锚点、搜索、历史 | 消息 ID 配合 findChildIndexCallback，在尾部插入时迁移已挂载状态。以挂载登记替换每个访问过的 ID 一个 GlobalKey，按屏幕中心选取锚点。保留 Scaffold 和侧栏控制键。恢复前检查加载代次和拖动状态。通知仍使用 ensureVisible 或独立详情。bunny_history.dart、bunny_history_hub.dart 已用 builder，检索、附近消息和预览不走聊天缓存。bunny_timeline.dart 仍按 ID 合并历史，反向加载旧页不改变底部原点。 |
| Worker `bunny_task_detail.dart`、`bunny_task_rows.dart` | 旧 ListView(children) 虽按需挂载，但先调用所有消息工厂。改成按时间线对象及置顶请求缓存行计划，用事件序号和附件槽位定位。按需生成时间标签、气泡、操作组和产物，动态面板随位置迁移。元数据单独变化且无 live 时不重算事件时间线。保留真实变高、底部跟随、置顶请求、刷新、队列和引导。 |
| 滚动、合成 | 主聊回底按钮单独监听方向和阈值，Worker 只在可见性切换时更新按钮，尺寸变化也复核。去掉主聊额外的逐行 RepaintBoundary，保留 Flutter 列表默认边界。未增大预取区、未整表常驻、未设固定高度。bunny_theme.dart 顶部 ShaderMask 和 BackdropFilter、输入框与裁剪保持不变。实际离屏层开销仍需 GPU 追踪。 |
| 流式内容、Markdown | 主聊已有草稿的文本改为独立监听，插入或移除才改列表。widgets/message.dart 已按文本和流式状态缓存切分，流式文字保留原逻辑。bunny_markdown.dart 在每个挂载段只复用一个配置，内容、样式、文件名或 ID、Inherited 依赖变化即失效。点击走当前回调。无全局历史缓存。保留交付标记清理、公式、引用、代码等宽渲染、表头和横滑表格，未引入语法高亮器。表格 IntrinsicColumnWidth 和超长单条首次解析仍可能昂贵。 |
| 图片、选中、引用 | bunny_attachments.dart 已生成 160/112 像素元数据预览，历史气泡不读原文件。按挂载周期复用 Base64 解码字节，换图即更新，保持 48 逻辑像素与原错误回退。Markdown 外链图片保持文字展示。选中、长按、复制、回复和附件操作仍走原行数据。 |
| 审批、工具、浏览器、图表、动画 | bunny_permission_panel.dart 保留到期定时器与底部操作。bunny_task_activity.dart 继续仅合并连续思考和工具，文件独立显示。bunny_browser.dart 卡片监听宿主状态，滚动不执行接管、交还或停止。未新建 WebView。widgets/message.dart 保留有效性检查、交互和销毁逻辑。bunny_motion.dart 已有生命周期、减弱动画、TickerMode 和销毁处理。预取区内仍挂载的动画可能继续运行。 |
| 侧栏、同步计算 | bunny_task_sidebar.dart 侧栏分批显示，搜索仍有筛选、排序和组装开销。未改导航。普通聊天无嵌套 shrinkWrap 历史列表，选择弹窗有小列表。整页合并、时间线重建、首次富文本处理仍在主 isolate，不为每条消息启动 isolate。 |

## 复测方法

使用已有依赖及仓库测试字体环境，在 dsh-go/app 下运行。对照组将两个新测试复制到基线同路径。基线预期触发新增性能断言，读取断言前打印的 CHAT、WORKER 行，不调整产品或断言。正式复测分开运行，避免并行测试影响进程内存和时长。

```sh
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_scrolling_test.dart
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_worker_scrolling_test.dart
```

主聊每 12 条重复一组短文、长 Markdown、Dart 围栏、表格、公式引用、PNG 缩略图和已答权限记录。真实主页挂载后用 ListBase 包装历史，预热一次再触发五次无变化重建。随后小拖 70、两次向下 220 和反向 110 逻辑像素，fling 初速度每秒 4500，每次推进 12 个 16 ms 虚拟步，再点回底。记录气泡键与 GptMarkdown 的构建回调及存活键数。Worker 每五条包含一次工具事件，刻意返回一整页并自动定位末尾。任务汇报、浏览器、流式草稿、分页、选中和交互图表另用专项场景，避免不同数据形态混淆计数。

## 代理测量

| 条数 | 五次重建历史读取 | 五次 GptMarkdown 构建 | 滚动主页重建 | 滚动气泡构建 | 滚动 GptMarkdown 构建 | 挂载气泡起/止，两版相同 | Worker 预制列表子项 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 1500 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 101 → 0 |
| 1000 | 15000 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 1001 → 0 |
| 5000 | 75000 → 0 | 15 → 0 | 1 → 0 | 26 → 17 | 18 → 12 | 5/7 | 5001 → 0 |
| 10000 | 150000 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 10001 → 0 |

历史读取只计原列表下标访问。Worker 统计 SliverChildListDelegate 预制的 children 数，改后 builder 仍会创建常量数量的头尾组件、O(N) 数据计划及布局所需的行。GptMarkdown 构建是解析入口代理，库内部实际解析次数、实际命中率、设备内存、布局和重绘区域均为 UNKNOWN。

### 宿主时长和常驻集

| 条数 | 主页初次挂载至稳定，ms | 挂载前至 fling 结束的进程 RSS 差，KiB |
|---:|---:|---:|
| 100 | 1861 → 1638 | +71712 → +48712 |
| 1000 | 187 → 282 | +5964 → +13240 |
| 5000 | 356 → 254 | +1276 → +9200 |
| 10000 | 297 → 281 | −5844 → +14084 |

单次串行采样，首组含字体等预热。基线主聊和 Worker 在同一测试文件交替运行，最终版分文件运行，GC、JIT 和运行顺序会影响 RSS，负值代表采样期间发生回收等净变化。1000 条本次挂载更慢，后面三档 RSS 增量更大。没有证据表明冷启动或内存全面改善。建议后续用相同进程预热条件多次重复并记录堆快照。

### 验证入口

分阶段代码提交为 `dfb85987dc9ba51a056f5906eee102e044ac8b0a`、`c6d08d840549585be6632ce6bbc69ccc8aeb20b2` 和 `870c68811e9179fdc4df60ade455ef6ab380ead9`。仅改 Flutter 聊天渲染及测试，未动打包、模型、权限或诊断代码。交互组件宿主测试为 bunnySample 提供即时空响应，避免页面销毁后遗留平台超时；在测试中仍检查 3 个滑块及所有定时器释放。

```bash
cd dsh-go/app
dart analyze lib/bunny/bunny_{home,task_detail,task_rows,chat_rows,markdown}.dart test/bots/bunny_{worker_scrolling,scrolling}_test.dart test/bots/widgets/visual_test.dart
flutter test --no-pub --concurrency=1 -r expanded test/bots/bunny_{scrolling,home_state,permission_panel,history,history_hub,attachments,motion,poll_wiring,home,tasks,browser,navigation,timeline,redesign,performance,artifact_navigation,notifications,worker_scrolling}_test.dart test/bots/widgets/visual_test.dart
```

## 边界与下一次设备验证

- 单页压力场景故意让 Worker 一次接收全部事件。Flutter 的变高 SliverList 从头跳到估算末尾时仍须沿途测量。单次 10000 条 Worker 测试的运行器时间约 43 秒 → 32 秒，包含合成、加载、布局、跳转和销毁，基线还包含失败断言开销。不能据此承诺降幅。生产任务在 hasMore 且 latestSeq 大于 50 时请求最新 50 条，后续按需加载。重复跳转超长已加载时间线仍是风险。
- 手动快速滑动仍可能遇到首次挂载大型 Markdown、公式和表格的计算量。未将文本替换成占位符，也未通过降刷新率、缩短正文或切换全局动画来降负载。浏览器只验证 Flutter 控制权与卡片，宿主 WebView、平台纹理和真实内存释放为 UNKNOWN。
- 用 B 产出的同版 ARM64 Profile 及 C 的帧采集，在小米 14 固定亮度、温度和刷新率后分开测冷启动、连续同向与反向 fling、回底、分页、流式输出、审批、浏览器和交互图表。对照同规模合成数据，记录 UI/raster P50、P95、P99、长帧、RSS、温度、电量和回收。60 Hz 的 16.67 ms、120 Hz 的 8.33 ms 仅作目标。检查亮暗主题顶部渐变、输入框、末行完整显示、上滑不抢位、回底后跟随与接管交还。

## 最终结果

8 个 Dart 文件静态分析无问题。以上 19 个测试文件串行 193/193 通过，耗时约 3 分 34 秒。早期并行执行曾因临时字体目录空间不足而加载失败，最终整组串行重跑。生命周期代理测试中连续 30 次打开关闭任务页为 30 次读取、0 次额外读取。四个运行任务页的尾部读取为 [62, 0, 0, 0]，峰值并发 1。该结果仅覆盖假客户端的测试窗口。未构建 APK，未操作手机，未使用真实聊天数据。
