# V15 基线静态发现与最短复现（V14 f411d72）

说明：本轮没有 Flutter/Dart 工具链，下列“实测”均为对固定 V14 源码的静态核对（行号可在 static-audit.json 与源码复核），不是 widget 运行结果。repro 测试已写入 dsh-go/tooling/bunny-reliability/v15-fling/flutter/bunny_v15_fling_repro_test.dart，但本轮未运行；一旦在有 Flutter 的环境运行，它是预期红测，不能算 PASS。

## 0. 最短复现（先报）

### V15F-01（P1 候选，静态未运行）长纯文本折叠预览仍走完整 Markdown 管线

- 最短复现（单测，已写入 repro 文件，预期失败）：
  1. 用 BunnyHome 装载一条消息：role=assistant，text='a' * 1601（无任何 Markdown 语法，只有 ASCII 字母）。
  2. 期望：折叠预览仍应命中纯文本快速分支，find.byType(GptMarkdown) 数量为 0。
  3. 静态追踪的实际：_foldReply 因 length>1600 走折叠（bunny_home.dart:3032），_rowCache.preview(text) 取 720 个 grapheme 并拼 '…'（bunny_chat_rows.dart:125-126），得到 721 字符；BunnyMarkdown.build 的纯文本条件要求 text.length<=512 且 _plain 匹配（bunny_markdown.dart:204,276-278），721>512 必定失败，于是执行 normalizeDeliverAssets/_withFileLinks/normalizeMath/blankLineBeforeTables/boldTableHeaders 并构造 GptMarkdownTheme+GptMarkdown（bunny_markdown.dart:279-371）。
- 期望：折叠预览命中纯文本分支，离屏重访不重复完整解析；或至少折叠阈值与快速阈值一致。
- 实测（静态）：_plain 仅允许空格、CJK 标点与省略号，ASCII 逗号/句点/问号等也会留在 Markdown 路径（bunny_markdown.dart:204）。
- 解释什么：小幅拖动停留在已挂载且 _rendered 命中的行；长距离快速 fling/折返会不断 mount 新行或重挂载旧行，每行首次挂载同步跑完整管线，_rendered 随 State dispose 丢失（bunny_markdown.dart:205-225），同路第二遍与设置返回重走时重解析。
- 不能解释什么：没有运行时耗时、布局次数、掉帧率、FPS；不能排除图片引擎解码、平台刷新率切换、GC、主线程轮询等叠加因素。

### V15F-03（P2，静态确认功能缺口）任务时间线丢弃 fileThumb

- 最短复现（已写入 repro 测试）：
  1. task 事件为 message.user，payload 含 file/fileKind/fileSize/fileThumb（合法 PNG base64）。
  2. 期望：任务页气泡出现 Key('bunny.user.thumb.job:6')（或对应事件 id）。
  3. 实际静态路径：bunnyBuildTaskTimeline 的 messageExtras 只复制 messageId/quote/file/fileSize/fileKind（bunny_tasks.dart:1043-1049），不含 fileThumb；_userBubble 的 _HistoryThumbnail 从 row['fileThumb'] 取图（bunny_home.dart:3465），因此走 bytes==null 的通用文件图标分支（bunny_chat_rows.dart:79-90）。
- 期望：任务页与主聊共用渲染器，协议字段应传播，或明确在事件契约中说明不携带缩略图。
- 实测（静态）：确定缺失；若运行 repro 测试会红。
- 解释什么：任务页“缩略图混合”验收必须按缺图路径测，两页渲染路径不一致。
- 不能解释什么：不能证明真实后端事件是否携带 fileThumb；不影响主聊帧率结论。

## V15F-02（P2，静态未运行）缩略图在 build 内同步 base64 解码且解码尺寸无上界

- 证据：bunny_chat_rows.dart:79（late _thumb = _decode()，首次 build 读取时求值）、150（base64Decode(raw) 在主 isolate 同步执行）、100-111（Image.memory 固定 48x48 布局，未设 cacheWidth/cacheHeight）、145-163（缓存最多 32 个/512 KiB；cost>limit 直接返回 bytes 不入缓存；命中时按字节对象身份复用）。
- 复现：混合夹具含 user 缩略图；快速 fling 越过数十行再折返，每行首次挂载同步解码；超大缩略图（256x256 随机像素，base64 约 262 KiB，cost 约 723 KiB）每次重挂载都重新解码且不入 LRU。probe 测试 probe_oversize_thumb 与主测试 oversize_thumbnail_cache_budget 已准备。
- 期望：解码不落在 build 主路径或可丢弃缓存有界；Image.memory 按显示尺寸约束解码。
- 实测：静态确认路径；未运行。去图消融 noImages 可量化其贡献（夹具已支持）。
- 不能解释什么：不能量化 base64 解码与 GPU 解码占比；未验证服务端缩略图最大尺寸。

## V15F-04（P2，静态未运行）表格 IntrinsicColumnWidth

- 证据：bunny_markdown.dart:331-332 MinColumnWidth(IntrinsicColumnWidth(), FixedColumnWidth(260)) 与 TableOverflow.scroll；完整管线入口 279。
- 复现：连续表格行（夹具每 8 行一类，含 4 列较长中英单元格），快速 fling 经过时每个新 mount 行都运行 GptMarkdown 表格布局与固有宽度计算；同一手势下对比 plainSyntax/plainShort 消融。
- 期望：表格不因快速滚动重复高成本固有宽度测量（可固定列宽或缓存布局）。
- 实测：仅静态；无运行时布局计数。
- 不能解释什么：无法确认 GptMarkdown 内部是否缓存 intrinsic 结果；不能独立断言它是主因。

## V15F-05（P3，静态未运行）刷新时 O(已加载条数) 重建索引

- 证据：bunny_chat_rows.dart:7 _ChatHistoryIndex 构造中调用 bunnyTimelineMarks(messages)；bunny_home.dart:1217 每次 state 刷新 new _ChatHistoryIndex(merged.messages)；bunny_home.dart:1151 也按需构造；bunny_timeline.dart 内逐条 DateTime 比较生成时间标记。
- 复现：50,000 条已加载且 active 轮询/刷新触发 _load；纯离线 fling 不触发该路径，需启用轮询或直接触发状态刷新。
- 期望：刷新不每次全量扫描/重建时间线标记。
- 实测：仅静态；属于长会话刷新掉帧候选，不是本次纯手势主因的静态证据。
- 不能解释什么：未测扫描耗时；需单独计时。

## V15F-06（P3，静态未运行）高刷只在交互期开启与 700ms 释放；不能换算真机 FPS/省电

- 证据：lib/performance/refresh_rate.dart:29（idleAfter=700ms）、51-70（setMode/interaction 定时释放）、71-75（_release 发送 setFrameActive(false)）；lib/performance/bunny_refresh.dart:36-57（Listener pointer down/move/signal/up 与 NotificationListener<ScrollUpdateNotification> 续期；pointer up 也会续期一次）；app.dart:69,165；MainActivity.kt:130-175（auto 模式按 framesActive 选最快显示模式）、199-208（setRefreshRateMode/setFrameActive 通道）。
- 复现/事件时间线（静态，运行时待验证）：
  t0 用户 pointerDown -> BunnyRefresh._touch -> RefreshRateService.interaction -> Timer(700ms) 重置、首次发送 setFrameActive(true)；
  t0..fling 期间每帧 ScrollUpdateNotification（dragDetails 可为空）继续调用 interaction -> Timer 不断重置，active 保持 true；
  tEnd 最后一次滚动更新/指针后 700ms 无新通知 -> _release 发送 setFrameActive(false)；
  onPause/非 resumed -> endInteraction 立即释放；切到 max/system 模式先 endInteraction 再发送 mode。
- 期望：小幅与长 fling 期间均续期；松手 700ms 后释放；后台立即释放。
- 实测：现有 bunny_v14_refresh_test.dart 已覆盖短场景，但本轮未运行；新增 bunny_v15_fling_refresh_test.dart 在真实混合列表上验证长 fling 不中途释放、空闲释放、后台释放，本轮未运行。
- 解释什么：交互期切换到 120Hz 会把帧预算从 16.7ms 收紧到约 8.3ms，使原本 60Hz 可接受的挂载开销表现为掉帧；这是放大因素。
- 不能解释什么：不能给出 FPS、掉帧率、功耗或省电百分比；没有真机；高刷实现本身不新增行挂载。

## 已验证的边界/保护（静态）

- 断链：bunny_markdown.dart:120-165 校验 #bunny/task|space|cron、bunny-file id（拒绝 / 与反斜杠、点段、query/fragment），只允许 http/https 外部链接；bunny_markdown_test/broken link 测试已准备（bunny_v15_fling_test.dart broken_link_guard_callbacks，未运行）。
- 主题/样式/文件/taskTitles 失效：didChangeDependencies 清空 _rendered（209-212）；didUpdateWidget 比较 taskTitles/text/style/files.length 与 (name,id)（217-225）；探针测试与主测试断言 gptMarkdownBuilds 增量，未运行。
- 缓存边界：previews 24、thumbs 32/512KiB（超限不缓存）、folds 128；命中 remove+reinsert 为 LRU；clear 在 didHaveMemoryPressure（bunny_home.dart:930）、后台 paused/hidden（937-940）、会话切换（2754-2755）、dispose（1013）。主题/字体变化不整体 clear，而是命中键包含 TextStyle/width/scaler/locale，旧条目靠容量淘汰；此为设计选择，需运行时验证内存峰值。
- 不常驻全部 Widget：主聊/任务页均用 ListView.builder / SliverList.builder（bunny_chat_interactions.dart:176,194）；任务页 >100 行新建 pivot 仅定位到最新行（bunny_task_detail.dart:1255-1256），不预建全部子项。
- 账号隔离：_ChatRowCache 为 _BunnyHomeState 实例字段（bunny_home.dart:887），随页面 dispose 清理（1013）；跨账号切换不复用 preview/thumb/fold；全局 Flutter ImageCache 仍可能按相同字节复用解码图，测试记录 imageCache 统计并断言页面文本不串号，本轮未运行。
- 静态工具卡：任务页连续 thinking/tool 折叠为 StatelessWidget _ActivitySummary（bunny_task_activity.dart:71），无 AnimationController/Ticker；主聊卡片为 ask/approval/report。代码块无高亮（仅 bunny_files.dart:14,874 的文件查看器调用 highlightCode）。

## 事件时间线说明

- 手势/生命周期测试会由探针或 hooks 记录：cold -> slowDrag -> flingFirst -> leaveReturn -> samePathSecond -> settingsReturn -> samePathAfterSettings -> unmount；每阶段记录 wallMs/simMs、builds、gptMarkdownBuilds、actualDistance、firstTimeIds/revisitIds、disposedCount。本轮未运行，故无实测事件时间线；不伪造。
