<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V13 C · 聊天、工作台与渲染

基线为 `fix/v12-combined` 的 `59452f2481edf754c36920c1c72fb983bb91eed5`。分支为 `fix/v13-chat-polish`。

## 集成与数据

- 主聊沿用 `BunnyHomeState.quoteTask(String sessionId, String title)` 和 `locateMessage(String messageId)`。工作台、项目、侧栏及详情仍使用 `onQuoteTask` 和 `onLocateMessage`。嵌套任务通过 `BunnyTaskChat.onQuoteTask` 和 `onLocateMainMessage` 把操作交回主聊。定位必须传 `originMessageId`，`originHistoryId` 仅用于历史查询。归档任务可查看、可定位来源，按既有发送协议隐藏新增引用。草稿中途失效仍由发送端复验。
- 合并时一并带上主聊与任务的 JS 引用元数据改动。沿用可选 `quote.messageId`，传给模型的引用只含 role 和 text。任务引用继续使用 `taskRefs: [{sessionId}]`。没有新端点、权限、模型请求、表迁移或插件运行时改动。旧版引用仅在本地有明确映射时可定位，不推测文本相似度。已带 ID 的记录按 ID 处理删除与保护，旧记录保留原清理语义。
- 任务的回复目标使用消息 ID，未读边界使用事件 ID。两类键各自索引，挂载行才持有渲染上下文。长任务从尾部惰性布局，跨页定位只在命中后合并。主聊检索最多 400 页、约 12000 条唯一 ID，任务最多 200 段、每段 50 个序号。两者均在 30 秒后停止发起新请求，单次请求最多 12 秒。重复游标、无进展、隐藏、拖动或更新的定位会阻止旧定位继续跳转。限制之外的历史可能需要先手动分页。
- Todo 收起优先显示当前执行项，展开后的高度同时受屏幕和输入区上方剩余空间约束，列表内部滚动。无条目不占位。保留顶部原有浅色压白、深色压暗渐变，移除回底按钮局部模糊。覆盖页面时解绑浏览器状态监听、暂停可暂停的轮询并取消定位。后台清理主聊行缓存，已授权的本地文件仍沿用原有终态回收流程。

## 可重复的宿主对照

使用 Linux Flutter widget test，Flutter 3.47.7、Dart 3.13.5。把同一份 V13 profile 用例放入基线目录运行，基线会触发新增性能断言，表内记录断言前已采集的计数。通过 Flutter 调试钩子统计元素构建和渲染对象绘制调用。气泡用稳定键计数，页面只统计 BunnyHome 和 BunnyTaskDetailPage。并行编译和调度会影响墙钟时间，故只比较同一负载的工作量。

| 场景 | V12 | V13 |
|---|---:|---:|
| 千条事件首次打开，800 条用户消息和 200 条工具事件，气泡构建 | 800 | 5 |
| 同场景全部构建 / 绘制 | 18979 / 1830 | 1115 / 1599 |
| 同一步思考连续 10 次更新，每次推进 280 ms，页面 / 气泡构建 | 20 / 60 | 0 / 0 |
| 同场景全部构建 / 绘制 | 4921 / 3354 | 116 / 2842 |
| 390 × 800，万条历史上连续三次进入设置、模型面板并逐级返回，主聊页面 / 气泡构建 | 9 / 90 | 0 / 0 |
| 同场景全部构建 / 绘制 | 12720 / 11364 | 7158 / 9138 |
| 万条混合消息，三次 4500 逻辑像素/秒滑动，GptMarkdown 构建 | 12 | 4 |
| 同场景主聊整页重建 / 滑动后挂载气泡 | 0 / 9 | 0 / 9 |
| V9 设置往返，构建 / 绘制 | 13200 / 7878 | 7356 / 6171 |
| V9 主聊跳转 10 次，构建 / 绘制 | 4950 / 1370 | 4950 / 1370 |
| V9 任务草稿 10 次增量，构建 / 绘制 | 190 / 1820 | 190 / 1770 |
| V9 返回后静置 600 次泵帧，构建 / 绘制 | 0 / 0 | 0 / 0 |

快速滑动夹具包含 Markdown、代码、表格、公式、缩略图和历史审批。单行短纯文本跳过富文本解析，附件、链接和语法仍走原链路。折叠预览只缓存有限条目并在内存压力时清理。上述测试不测 GPU、合成或屏幕实际呈现时间。页面构建降为零时，原有思考指示器仍可能绘制。

## 复测

在 dsh-go/app 下准备好 Flutter 依赖和测试字体后运行

```bash
flutter test --no-pub -j 1 -r expanded test/bots/bunny_{v13_profile,scrolling,v9_render_idle}_test.dart
flutter test --no-pub -j 2 -r expanded test/bots/bunny_{v13_navigation,chat_interactions,v12_workbench,worker_scrolling,tasks,performance,v9_idle}_test.dart
flutter test --no-pub --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{v8_wiring,spaces,v13_profile}_test.dart test/plugin_compat/v10_plugin_entry_test.dart
```

在 dsh-go 下使用 Node 24 和 mobile-runtime-bundle 的锁定依赖运行

```bash
node --test --test-concurrency=1 runtime/minimax-bot-host/bunny-{history,task-events,store-session,text-executor}.test.mjs tooling/android-node-probe/test-bunny-{workbench-v12,local-files}.mjs
```

新增用例覆盖同文用户引用、SQLite 关闭再打开、任务和事件 ID 冲突、同名归档、删除缓存、空页换游标、后台迟到响应、离底 30 像素刷新、展开清单与软键盘。Flutter 重挂载和 Node 数据库重开分别验证，尚未在 Android 上杀进程后重启。

本轮 Flutter 广泛回归通过 295 项。首轮设置测试因屏外行尚未挂载而失败，改用实际滚动后再验证原有开关和持久化断言。归档与 Markdown 调整后定向通过 114 项，另在 Preview 开关下通过 8 项，单独复测性能通过 2 项，以上有重叠。Node 通过 75 项。变更文件 Dart 分析无错误或警告，保留基线测试第 156 行的一条大括号风格提示。

## 真机剩余验证

使用同一设备、刷新率、亮度和历史样本，在两个版本各预热一次。分别录制万条历史快速上滑及反向回底、滚动中流式更新、展开长代码、设置到二级页面往返十次、长任务开关清单及键盘、切后台后恢复。使用 FrameTiming 或 Perfetto 记录 UI 与 raster 的 P50/P90/P99、超刷新预算帧比例、输入延迟和恢复后内存。核对刚收到的回复不抢滚动，杀进程恢复后可定位同文消息。当前环境无 Android 设备，未构建 APK，未测真机帧率、发热或功耗。
