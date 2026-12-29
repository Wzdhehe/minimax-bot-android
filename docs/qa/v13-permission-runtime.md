# V13 A 权限与浏览器执行

独立分支 fix/v13-permission-runtime，起点 fix/v12-combined 59452f2481edf754c36920c1c72fb983bb91eed5。验证只使用合成对话、模拟模型与本地测试数据。

## 为什么开启完全访问仍会看到审批

Node 的 permissionRequired 对 WebFetch 和内置浏览器采用不同策略。匿名抓取可按模式直接放行，浏览器导航等仍产生高风险结构化请求，以便 Android 为特定会话、请求 ID 和操作签发一次性凭据。此前 BunnyBrowserDispatch、MmxDispatch、UbuntuDispatch 依赖卡片挂载及当前路由。BunnyHome 被覆盖又会停收件箱和进度读取。即使主聊把一张网页卡排到队首，转入设置后仍可能永远等不到 Flutter 提交。

在基线使用 FakeBunnyClient 和模拟 MethodChannel，完全访问下先进入设置，再产生 worker 的 version 5 公开网页请求。推进三次 5 秒，预期 grant:worker、allow:5，实得空数组。修复后设置页保持打开，两项各 1 次，返回主聊未重放。主聊生成中进入工作台、手动卡排在前面的用例也覆盖了。这里的秒数是 Widget Test 虚拟时钟，不是手机耗时。

独立复现了运行中的降级问题。合成删除操作在完全访问切到自动后仍记录 deleteFile(f1)。现在调用数为 0，生成正式审批。反向切换也不扩大在途轮次的权限。

## 权限矩阵

“自动”仅表示不需点击聊天确认。下表的浏览器、媒体和 Ubuntu 自动路径仍经过原生授权及运行时校验。应用前台包括设置、工作台、其他任务页；锁屏、切出应用不在此范围。

| 操作 | 修复前 | 修复后默认 | 修复后自动 | 修复后完全访问 |
|---|---|---|---|---|
| 主聊与任务公开 HTTPS 导航、受限同站操作 | 符合规则也依赖卡片可见 | 已显式启用 publicAuto 时可自动，否则手动 | 前台调度 | 前台调度 |
| 浏览器 inspect、滚动、只读查询和受限等待 | 已持有页面租约时无需新卡 | 同前 | 同前 | 同前 |
| 图标截图外发、登录、支付、敏感表单及人工接管 | 人工或原生拒绝 | 同前 | 同前 | 同前 |
| web_fetch 匿名 GET、默认 MiniMax web_search | 默认和自动需确认，完全访问可执行 | 确认 | 确认 | 直接执行，仍校验 URL、网络及凭据 |
| 其他搜索目的地 | 单独同意 | 确认 | 确认 | 确认，SearXNG 还绑定配置版本 |
| MMX 生图、语音合成 | 自动和完全访问依赖卡片 | 确认 | 前台调度，可计费 | 前台调度，可计费 |
| MMX 视频生成 | 仅完全访问可自动，依赖卡片 | 确认 | 确认 | 前台调度，可计费 |
| MMX 识图和语音转写 | 用户选文件 | 确认并选择 | 确认并选择 | 仍需用户选择，不在设置页自动拉起选择器 |
| Ubuntu 任务 | 已授权的后续操作仍依赖卡片 | 逐次审查 | 已明确授权的同任务读、glob、grep、Python 可前台复用 | 另可复用写、编辑、解压、Bash、pip 的任务授权 |
| Ubuntu 技能执行、产物导出 | 不在复用清单 | 审查 | 审查 | 审查 |
| 插件技能读取、插件发起的工具 | 按启用状态、角色、owner 和具体工具判断 | 同前 | 同前 | 同前 |
| MCP 调用与资源、日历、闹钟、时钟、定位 | 服务或设备授权和逐请求审批 | 同前 | 同前 | 同前 |
| Phone Use | 主聊逐计划确认，任务仅既有白名单可自动 | 同前 | 同前 | 同前，系统权限、选定应用、接管和图像保护不变 |
| 记忆、工作账本、计划变更、需审批的 Chief 操作 | 逐请求审批 | 同前 | 同前 | 同前 |
| 常规交付物移动、覆盖与删除 | 直接工具只看本轮初始模式 | 需审批的移动、覆盖、删除均确认 | 普通移动免确认，覆盖、删除等确认 | 维持原有模式规则，运行中降级立即限制下一次调用 |
| Ask 问题、定时或后台任务 | 提问需回答，离开聊天可能卡在审批 | Ask 仍需回答 | 同一任务收件箱，按上列权限执行 | 同左，不在 Android 后台签发前台凭据 |

## 接线与复核

- Flutter 的 bunny_home.dart、bunny_foreground.dart 从主聊状态和 task/inbox 驱动。主聊沿用结构化 ask、摘要、目标版本、截止时间与消息 ID。任务只调度 waiting_approval 的带版本请求。详情发现新请求仅触发一次权威收件箱刷新。旧格式保留原有兼容路径。没有新增自然语言意图规则。
- 复用现有计时器。自动和完全访问模式下，被覆盖的活动主轮常规进度改用 3 秒，已有本地文件授权的终态清理节奏不变。任务收件箱仍为 4 秒活跃、空闲最长 30 秒。未增加轮询源。隐藏和暂停停止前台授权，恢复后同步。空闲退避期间新后台任务可能延后发现。默认模式不承诺在无已知活动任务时持续跟踪被覆盖的主聊。
- 自动授权与常规发送、引导、停止分开。主聊走 /send 的 acknowledge，任务走 /task/permission。ApprovalLedger 统一去重，提交超时查询 receipt，状态不确定不重放。手动审批可收起以继续使用输入框。任务追加进入原队列，不越过待审批动作。不同会话不共享操作凭据。浏览器单租约仍会串行。
- bunny-actions.mjs 直接调用和 PTC 都受本轮及当前模式约束。bunny-preview.mjs 与 bunny-task-scheduler.mjs 在 claim 前复核可选 automaticMode。它只会收紧授权。原有 source、digest、targetVersion、sessionId、version、状态、失效和取消检查保留。重启恢复以持久化权限记录和回执为准，不靠 Flutter 内存集合。
- BrowserLease 和 BunnyBrowser 在 Activity 前台、开关、页面、手动控制及一次性凭据边界内执行。只有原生明确返回 occupied 表示未发出凭据，才可后续重查。Native 的浏览器 30 秒和 MmxGate 的 60 秒有效期不变。迟到或提交失败按 ID 撤销。已消费的动作无法靠撤销回滚。UbuntuChannel 和 Broker.automatic 仍核验窗口焦点、任务、操作、模式及先前明确授权。
- 需成套接入 Node、Android 与 Flutter。旧 Node 对新增字段严格拒绝，不能混搭部署。未改变聊天视觉、插件市场、CI、签名或上游 pin。

## 回归与复现命令

| 范围 | 最终结果 | 证据边界 |
|---|---:|---|
| Flutter 12 个测试文件 | 157 通过，0 失败 | 含 11 个新前台调度用例。模拟通道、真实 Widget 树和虚拟时钟 |
| Node 24 联合回归 | 604 通过，0 失败，0 跳过 | 包括权限矩阵、切换模式、等待时追加、独立任务、审批重启和迟到结果。早期专项 134 项与此组有重叠 |
| Kotlin/JVM | 26 通过，0 失败 | 编译浏览器和 MMX 相关源文件，执行 BrowserLeaseTest、BunnyWebTest，含占用与定向撤销 |
| Linux Preview | 7 通过，0 失败 | 主聊浏览器、派工浏览器、后台回访、工作台、聊天、MCP、Phone Use。真实 Preview 服务与 SQLite，模拟设备和模型 |
| Dart 定向分析 | 0 error，0 warning，18 info | 仍有代码风格等提示 |

初次联合回归暴露旧 MMX 无外层截止时间的兼容问题，已保留它的可见卡片路径。模式切换测试需先收起面板才能点权限按钮。后台和手机 Preview 的模拟模型原先只发草稿，修正为按实际协议调用 send_to_user，保留原有调用数、投递、拒绝重放等断言。未改变产品的投递规则。

以下为 Bash 命令，依赖已准备的 SDK、测试字体、现有 pin 的插件 bundle、Node 依赖及 SQLite 探针。宿主磁盘空间有限，Flutter 和 Preview 使用临时内存目录中的源码副本，包含本轮改动。插件生成物复用同源码版本的缓存。

```bash
cd dsh-go/app
DSH_TEST_FONT_DIR=/workspace/fonts flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_{foreground,permission_panel,browser,home_state,ask_card,poll_wiring,mmx,ubuntu,v9_idle,tasks}_test.dart test/plugin_compat/mmx_dispatch_test.dart test/bots/mmx_mode_test.dart
dart analyze lib/bunny/{bunny_foreground,bunny_home,bunny_ask_card,bunny_task_controls,bunny_permission_panel,bunny_mmx,bunny_browser,ubuntu/ubuntu,plugin_compat/mmx_dispatch}.dart test/bots/bunny_foreground_test.dart
cd ../tooling/android-node-probe
export h=../../runtime/minimax-bot-host
node test-bunny-permission.mjs
node --test --test-concurrency=2 test-bunny-{workbench-v12,local-files,v11-composer,mcp-android,tool-runtime-v2,tool-runtime-wiring,search-v8,autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{assignments,schedules,notes,workbench,brief-rank,context-*,task-reports,task-scheduler,task-events,text-executor,history}.test.mjs
node test-bunny-store.mjs --preview "$OUT" "$PIN"
for f in test-bunny-{main-browser,dispatch-browser,background,workbench,chat,mcp-chain,phone-chain}-preview.py; do
  BUNNY_V11_COMPOSER=1 python3 "$f" "$OUT" "$SQLITE_SO" "$WRAPPER"
done
cd ../../..
K=dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app
k=/workspace/kotl
cp="/workspace/bflutter.jar:$k/probe:$k/classes:$k/api35.jar:$k/kotlin-stdlib.jar:$k/okhttp.jar:$k/okio-jvm.jar:$k/core.jar:$k/json.jar:/workspace/k64/junit-4.13.2.jar:/workspace/k64/hamcrest-core-1.3.jar"
java -cp "$k/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -Xfriend-paths=$k/probe,$k/classes -cp "$cp" -d /tmp/k13 $K/model/{Mmx,BunnyWeb,NativeModelBroker,NativeProvider,ProviderStream}.kt $K/bot/{BrowserFlow,BrowserFrame,BrowserLease,BrowserLoadBudget,BrowserMedia,BrowserPage,BrowserPixels,BrowserUrls,BunnyBrowser,BunnyMmx,PhoneSafety}.kt $K/accounts/Profiles.kt ${K/main/test}/{model/BunnyWebTest,bot/BrowserLeaseTest}.kt && java -cp "/tmp/k13:$cp" org.junit.runner.JUnitCore io.github.ccch1mneyyy.dsh_app.{model.BunnyWebTest,bot.BrowserLeaseTest}
```

## 真机待验

未构建或发布 APK，未使用手机、真实账户、付费模型或生产外部服务。宿主通过不能证明 Android WebView 在没有可见预览槽时的布局、实际网页加载与视频行为。需在真机交叉检查设置页、工作台和任务页切换，后台锁屏再恢复，接管后交还、系统权限弹窗、网络抖动、租约争抢以及原生进程被杀。实际耗电、帧率及等待时长 UNKNOWN。
