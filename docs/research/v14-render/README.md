<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V13 独立验收与 V14 功能等价验收基线

- 工作分支：`qa/v14-render`（从固定基线 `origin/fix/v13-combined` 派生）。
- 固定基线 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`。
- 本次被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（即 V13 固定基线；V14 集成 SHA 收到后在**同一对话**用同一工具复测，当前不给出 V14 等价结论）。
- 变更边界：仅新增 `docs/research/v14-render/` 与 `dsh-go/tooling/bunny-reliability/v14-render/`。`summary.json` 记录 `trackedModified: []`；未改产品源码、既有测试或断言、上游 pin、签名、生产 CI、依赖锁或发布 APK。
- 数据边界：只用合成对话/任务/技能包与模拟通道、临时 SQLite、离线数据；未接真实账号、手机、远程服务或付费模型，未读写凭据。
- 证据目录：[`dsh-go/tooling/bunny-reliability/v14-render/results/baseline-20d96ca/`](../../../dsh-go/tooling/bunny-reliability/v14-render/results/baseline-20d96ca/)（`summary.json`、`report.md`、`environment.json`、`flutter-metrics.json`、原始脱敏日志、`node-market-1000.json`）。

## 1. 结论

- **V13 独立验收通过**：新增 10 个验收场景全部通过（每个场景先弃掉 1 次预热，再记录 5 轮）；既有基线回归 4 个测试文件共 21 项通过；千技能插件市场合成样本探针通过。未观察到产品失败项。
- **V14 功能等价基线已建立**：验收用例只依赖稳定行为键与公开布局关系（列表气泡、输入框、设置与模型入口、期望高亮、Todo 栏、权限通道等），可在收到 V14 集成 SHA 后原样复跑并用同一统计口径对照。
- **未测项明确**：沙箱无 Java/Android SDK/adb 与真机，未构建 APK、未跑 Kotlin/JVM、Android WebView/真实权限弹窗/通知、真机帧率/输入延迟/耗电/系统唤醒；这些不得由宿主 widget test 指标替代。
- **插件千技能**：清空/重开索引命中 20/20 个包、1000 个技能且不重压缩；篡改 5 行索引后 15 命中、5 失效回退重解析并自愈（重压缩 250 个技能）；源记录损坏 1 个包时报告 `broken`、隐藏其 50 个技能；市场缓存 20 页/1000 条命中，陈旧/畸形/首屏刷新失效行为符合预期。

## 2. 环境、工具版本与命令

| 项目 | 实测值 |
|---|---|
| 主机 | Linux x64，AMD EPYC（2 逻辑 CPU），5 GiB 内存（云沙箱，未固定 CPU 频率） |
| Node | v22.19.0（`node:sqlite` 输出 experimental warning） |
| Flutter / Dart | Flutter 3.47.9 stable（revision `c197ca5199`）/ Dart 3.13.7 |
| Git | 2.39.5 |
| Java / Android SDK / adb | 均不存在（见未测项） |
| 测试字体 | `NotoSansCJK-Regular.ttc`、`NotoSansCJK-Bold.ttc` 来自系统；**Light 面下载失败，用 Regular 复制替代**，属环境差异 |
| 插件生成物 | `mobile.generated.mjs` SHA-256 `d4a8ea027940c6689159f0d2e035cf92375e706bfa3dfb8672efd5cd7b350edb`；上游固定 `MiniMax-AI/minimax-code @ 83d6ef82…`、`mcode-webui/minimax-code @ 78ff70e6…`；`store-v13.test.mjs` 3/3 通过 |

录制运行总墙钟 206.5 s（包含临时副本准备、`flutter pub get`、基线回归 61.1 s、验收 75.5 s、Node 探针 2.3 s）。Flutter 侧 `simMs` 为 widget test 虚拟时钟；下表 `hostMs` 是本机 `Stopwatch` 墙钟，受 JIT/调度噪声影响，只用于同机同夹具对照，**不是手机帧率、耗电或系统唤醒**。

核心命令（完整命令、退出码和耗时在 `summary.json` 与证据文件；运行器不会修改产品根）：

```bash
node dsh-go/tooling/bunny-reliability/v14-render/run-acceptance.mjs \
  --product-root /path/to/minimax-bot-android \
  --out dsh-go/tooling/bunny-reliability/v14-render/results/<label> \
  --label <label> --repeat 5 \
  --flutter /path/to/flutter/bin/flutter \
  --font-dir /path/to/test-fonts --pub-cache /path/to/pub-cache \
  --plugins-root /path/to/built/bunny-plugins
```

- 运行器把 `<product-root>/dsh-go/app`、`dsh-go/packages`、`packages/mbot_settings` 复制到临时目录，只在副本的 `test/bots/` 注入验收测试文件，然后执行 `flutter pub get`、基线文件和验收文件。
- 基线回归命令：`flutter test --no-pub -j 1 -r expanded test/bots/bunny_v13_profile_test.dart test/bots/bunny_foreground_test.dart test/plugin_compat/v13_performance_test.dart test/bots/bunny_skill_market_test.dart`（21/21 通过）。
- 验收命令：`flutter test --no-pub -j 1 -r expanded --dart-define=V14_REPEAT=5 test/bots/v14_render_acceptance_test.dart`（10/10 通过；每场景 1 次预热 + 5 次记录）。
- 插件探针命令：`node dsh-go/tooling/bunny-reliability/v14-render/node/market-1000-skills.mjs --plugins-root <built-bunny-plugins> --out <out>/node-market-1000.json`。
- 插件生成物重建必须先准备固定提交的干净 checkout，再在 `bunny-plugins` 副本中 `npm ci --ignore-scripts --no-audit --no-fund`、`OFFICIAL=… WEBUI=… node build.mjs`；生成物与依赖不提交。

## 3. V13 入口清单

| # | 用户入口 / 路由 | 代码与稳定行为键 | 本次覆盖 | 结果 |
|---|---|---|---|---|
| 1 | Preview 启动入口 | `lib/main.dart:38`：`BUNNY_PREVIEW` 为真进 `BunnyHome`，否则旧 `BotEntry` | 全部场景在 Preview 主机树运行 | 通过 |
| 2 | 主聊列表、输入、回底 | `lib/bunny/bunny_home.dart:370`；`bunny.draft`（`:3734`）；`bunny.jumpBottom` | `chat_10k_variable_height`、`three_fast_flings`、`streaming_updates`、`keyboard_and_theme_changes` | 通过 |
| 3 | 设置入口 → 模型二级页往返 | `bunny.preferences`（`bunny_home.dart:3975`）；`bunny.models.$id`（`bunny_preferences.dart:254`）；`bunny.models.assistant`（`bunny_home.dart:1649`） | `settings_30_roundtrips`（30 次往返 × 5 轮） | 通过 |
| 4 | 任务详情 / 千条事件 | `BunnyTaskDetailPage`（`bunny_task_detail.dart:39`）；`bunny.task.header`（`:924`） | `task_1000_events` | 通过 |
| 5 | Todo 展开、任务输入与软键盘 | `bunny.todo`（`bunny_task_todos.dart:65`）；`bunny.todo.items`（`:129`）；`bunny.task.append.field` | `todo_expand_keyboard` | 通过 |
| 6 | 引用任务、同题归档返回来源 | `bunny.task.link.$id`（`bunny_markdown.dart:347`）；`bunny.ref.*`（`bunny_home.dart:545`）；`bunny.highlight.$id`（`bunny_chat_rows.dart:269`）；归档无“引用任务” | `return_to_source` | 通过 |
| 7 | 浏览器权限、跨页手动接管与交还 | `BunnyBrowser.channel` / `BunnyBrowser.state`（`bunny_browser.dart:21`）；`bunny_foreground.dart:132-150`；`bunny.approvals.minimize`（`bunny_permission_panel.dart:259`） | `cross_page_manual_takeover_handback` + 基线 `bunny_foreground_test.dart` 12 项 | 通过 |
| 8 | 明暗主题切换 + 键盘变化 | 主题 `Brightness`；`bunny.draft`；聊天列表滚动位置 | `keyboard_and_theme_changes` | 通过 |
| 9 | 插件市场 / 技能库 | `BunnyMarketPage`（`plugin_compat/market_page.dart:22`）；`mobilePlugins`（`mobile.mjs:116`）；`projection.mjs` 索引；`market-cache.mjs` | Node 千技能探针 + 基线 `v13_performance_test.dart` 3 项、`bunny_skill_market_test.dart` 4 项 | 通过；千项 UI 可视渲染未在本组新增 |
| 10 | V13 既有 profile 回归 | `test/bots/bunny_v13_profile_test.dart`（千事件尾部惰性、思考 10 增量、设置 3 次往返） | 基线回归 2 项 | 通过 |

## 4. V14 功能等价验收（合成数据，稳定行为键）

夹具与断言均为行为键和公开布局关系，不绑定 V13 内部实现细节；用于 V14 集成后原样复跑对照。以下为 V13 固定基线参考值（5 轮记录的中位数与 [最小–最大]）：

| 场景 | 样本规模 | 关键断言 | hostMs 中位 [范围] | 模拟时间 `simMs` | 构建 / 绘制 / 帧 |
|---|---|---|---:|---:|---|
| `chat_10k_variable_height` | 10,000 条变高消息，末条 19,203 字符 Markdown；390×800 | 尾部挂载且 `bunny.bubble.v14-big` 在树；挂载气泡 4（有界 1–60）；销毁后 60 s 无帧/请求 | 199 [182–231] | 300 ms | 974 / 903 / 4（气泡构建 4） |
| `large_markdown_isolated` | 单条 19,203 字符/字节 Markdown（120 段、200 行代码、100 行表格、行内公式） | 1 个 `GptMarkdown`；无异常、卸载无残留回调 | 375 [214–482] | 0 ms | 641 / 849 / — |
| `three_fast_flings` | 同一万条历史，先 70 px 拖动，再 +220/+220/−110 px 三次 4500 px/s 抛动（每次 12×16 ms） | 结束后挂载气泡 11（前 4）；`homeBuilds=0`；回底按钮使 offset 回 0；60 s 静置 0 帧/请求 | 201 [132–369] | 691 ms | 439 / 1125 / 44（气泡构建 23，Markdown 2） |
| `streaming_updates` | 100 条历史 + 10 次每秒 `widgetDraft` 增量；阅读位置 1100 | `homeBuilds=0`、`bubbleBuilds=0`；位置保持 1100；末次草稿可见 | 4 [3–9] | 10,000 ms | 1 / 289 / —（气泡构建 0） |
| `task_1000_events` | 任务详情 1000 事件（800 用户消息 + 200 工具事件）+ 10 次思考增量（每次 280 ms） | 末项可见；挂载气泡 6（<80）；10 次增量期间页面/气泡构建均 0；调用 10 次 | 150 [104–175] | 128 ms | 940 / 1327 / —（任务页 2，气泡 6；实时帧 19） |
| `todo_expand_keyboard` | 40 条 Todo；360×700，底部键盘 inset 300 | 展开后 `bunny.todo.items` 在树；聊天高 123.2；栏底 156.8 ≤ 聊天顶；输入底 337 ≤ 400；聊天在输入上方；无残留动画 | 138 [80–170] | 1,200 ms | 1035 / 1473 / — |
| `return_to_source` | 1000 条主聊消息，两个同名任务 a/b（b 归档、来源 s-4；a 来源 s-8） | 从 b 任务页返回主聊后定位 s-4；`bunny.ref.a` 与 `bunny.highlight.s-4` 均在树；归档页无“引用任务” | 605 [542–713] | 4,300 ms | 6970 / 8862 / —（气泡 64，主聊 11，请求 4） |
| `cross_page_manual_takeover_handback` | 设置路由覆盖主聊；`bypassPermissions`；worker version 5 浏览器权限请求 | 手动接管期间 0 授权且设置页保持可见；交还后恰 1 次 `grant:worker` + `allow:5`；返回主聊不重放 | 315 [218–594] | — | — |
| `settings_30_roundtrips` | 万条历史；连续 30 次“设置→模型→两级返回” | `homeBuilds=0`、`bubbleBuilds=0`；无残留动画；未访问子页请求 0；总请求 90（files 30、spaces 60）；滚动位置保持，`row 9999` 可见 | 3215 [2695–4912] | 63,000 ms | 71,580 / 91,380 / 630（5 轮完全一致） |
| `keyboard_and_theme_changes` | 万条历史；每轮暗/亮切换 + 输入 + 键盘 inset 240 | 暗/亮 `Brightness` 均正确，4 个气泡保持，offset 保持 0；输入底 489 ≤ 560；无残留动画；偶发周期轮询最多 1 次 | 157 [136–201] | 1,600 ms | 3,420 / — / —（气泡构建 16，主聊 4） |

补充：

- `settings_30_roundtrips` 与 `keyboard_and_theme_changes` 结束后各卸载一次主树，单独记录 `*_dispose`：`disposeTransientCallbacks=0`、`disposeHasScheduledFrame=false`、销毁后 60 秒虚拟时间 `idleFrames60s=0`、`idleRequests60s=0`。`chat_10k_variable_height`、`three_fast_flings`、`streaming_updates` 每轮也执行同样的 60 秒静置检查，结果均为 0。
- `keyboard_and_theme_changes` 的 `requestsDuringChanges` 5 轮中位数 0、范围 0–1（其中 2 轮各出现 1 次周期宿主调用，未导致页面或气泡重建）；未将其伪称为“零请求”。
- 上述 `builds/paints/frames/hostMs` 是 Flutter 调试钩子与宿主调度数据；`simMs` 是虚拟时钟。它们不能换算为真机 FPS、耗电、温度或系统唤醒。
- 基线回归 21 项：`bunny_v13_profile_test.dart` 2、`bunny_foreground_test.dart` 12、`v13_performance_test.dart` 3、`bunny_skill_market_test.dart` 4；全部通过。

## 5. 插件市场千技能合成样本（索引命中 vs 失效）

探针文件：[`node/market-1000-skills.mjs`](../../../dsh-go/tooling/bunny-reliability/v14-render/node/market-1000-skills.mjs)。夹具全部为合成：20 个本地包 × 50 个声明式 Skill = 1000 个插件技能（另 1 个内置 Skill），20 个市场页 × 50 条 = 1000 条目录；每个 ZIP 含 `SKILL.md` 与 `references/help.md`；临时 SQLite 文件绑定合成账号 `synthetic-owner / synthetic-session`；无服务、脚本、Hooks、MCP、网络。

| 阶段 | 结果 | 判定依据 |
|---|---|---|
| 安装 / 启用 | 20 个包、1000 个本地技能 + 1 内置；安装墙钟 1.88 s；快照压缩 1000 次 | 技能名唯一、无 broken |
| 干净重开（索引命中） | 20/20 包命中索引，1000 个技能；重开 13.2 ms；`deflateRawSync=0`、列表 `inflateRawSync=0` | 只读 4 个样本正文时恰好 4 次解压，证明索引懒恢复、不批量展开 |
| 索引失效（自愈） | 篡改 5/20 行：seal 2、body 2、version 1；重开后命中 15、失效 5、修复 5；重压缩 250 个技能（5×50）；技能仍 1000、broken 0 | 索引损坏不是源损坏；5 行均被重写为有效 seal/body/version |
| 源记录损坏 | 1 个包源 body 置空：`broken=[该包]`、列表 19、本地可见技能 950（隐藏 50）、`versions` 返回 `unavailable/broken`、`view` 返回 `SKILL_UNAVAILABLE` | 即使旧索引行还在也不得误报命中 |
| 市场缓存 | 20 页/1000 条全部命中；`updated=0` 陈旧页未命中 1；畸形 JSON 页未命中 1；新首页写入驱逐旧游标 1；新页 2 条可读 | 对应 `market-cache.mjs` 的 7 天过期、损坏回退、首页刷新清尾 |
| 总耗时 | 2.26 s（安装 1.88 s + 市场种子 0.05 s + 重开/失效/损坏/缓存约 0.33 s） | Node 22 墙钟，非手机测量 |

## 6. 脱敏统计与夹具摘要

- 所有证据只含合成数据：固定字符串 `synthetic-owner`、`synthetic-session`、`sample0…`、`cat0…`、`item0…`；无真实账号、设备 ID、令牌或用户内容。
- 运行器把产品根、临时目录、SDK/字体/插件目录替换为 `<PRODUCT>`、`<TEMP>`、`<FLUTTER>`、`<PLUGINS_ROOT>` 等占位符；未采集环境变量值。已对证据目录做路径/凭据关键词扫描（`report.md` 的脚本路径也已脱敏为 `<TOOLING>`）。
- 夹具摘要：
  - 主聊：10,000 条变高消息；末条 19,203 字符 Markdown；100/1000 条辅助场景；屏幕 390×800 与 360×700。
  - 任务：1000 事件（`message.user` 与 `tool.started` 交替）；40 条 Todo；软键盘 inset 240/300。
  - 权限/接管：1 个合成 worker 任务、version 5、浏览器权限；设置路由覆盖主聊；手动/交还状态由 `BunnyBrowser.state` 模拟。
  - 插件：20 ZIP（50 技能/包）、20 个市场页；索引篡改 5 行（seal/body/version）；源损坏 1 包；缓存失效 3 类。
- 原始文件：`flutter-acceptance.log`、`flutter-baseline.log`、`flutter-metrics.json`（含每次 `V14RENDER` 原始行与汇总）、`node-market-1000.json`、`summary.json`、`environment.json`。

## 7. 失败项、阻塞项与未测项

- **产品失败项**：无。验收 10/10、基线 21/21、Node 探针 1/1 通过。
- **测试夹具级红测（已修复，不计产品缺陷）**：`cross_page_manual_takeover_handback` 初版在预热与记录轮复用同一合成 `requestId`，触发产品有意保留的进程级 `_attemptedGrants` 去重闩锁（`bunny_foreground.dart:132,193`），导致记录轮为空；改为每轮唯一合成 ID 后 5/5 通过。`settings_30_roundtrips` 初版每轮销毁主树导致下一轮找不到设置入口，改为全部轮次后统一卸载并单列 dispose 样本。详见 [`failures/`](../../../dsh-go/tooling/bunny-reliability/v14-render/failures/README.md) 与 [`test-fixture-latch-requestid.md`](../../../dsh-go/tooling/bunny-reliability/v14-render/failures/test-fixture-latch-requestid.md)。
- **阻塞/未测项（不计通过）**：
  - 无 Java/Gradle/Android SDK：APK 构建、Kotlin/JVM 26 项基线、Android 资源/清单验证未执行。
  - 无 Android 设备/模拟器：原生 WebView 布局与加载、系统权限弹窗、浏览器租约、后台限制、通知点击、杀进程恢复未执行。
  - 真机帧率（UI/raster P50/P90/P99）、输入延迟、耗电、发热、系统唤醒未测；宿主帧回调/定时器/CPU 计数不能替代。
  - 插件市场千项 Flutter 可视渲染未新增到本组（本组覆盖真实 store 索引/缓存 + 现有 V13 插件 UI 基线 7 项）；未接真实远程市场、登录或下载。
  - 测试字体 Light 面用 Regular 代替；与 V13 文档中 Light 字重环境存在差异。
  - 未改上游 pin、签名、生产 CI、依赖锁或发布 APK。

## 8. 重跑命令（可指定产品根目录与待测 SHA）

```bash
node dsh-go/tooling/bunny-reliability/v14-render/run-acceptance.mjs \
  --product-root /path/to/minimax-bot-android \
  --expect-sha <待测完整SHA> \
  --baseline-sha 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff \
  --out dsh-go/tooling/bunny-reliability/v14-render/results/<label> \
  --label <label> \
  --repeat 5 \
  --flutter /path/to/flutter/bin/flutter \
  --font-dir /path/to/test-fonts \
  --pub-cache /path/to/pub-cache \
  --plugins-root /path/to/built/bunny-plugins
```

- 只跑一组可用 `--skip-node` 或 `--skip-flutter`，此时状态记为 `partial`，退出码 3，不视为通过。
- 缺工具/缺生成物会失败（或按显式跳过标记 `partial`），不会伪报通过；`--expect-sha` 不符立即退出 2。
- 目录结构与选项说明见 [`dsh-go/tooling/bunny-reliability/v14-render/README.md`](../../../dsh-go/tooling/bunny-reliability/v14-render/README.md)。

## 9. V14 复测与主控接线要求

1. 收到 V14 集成 SHA 后，在同一对话用上述命令指定 `--product-root` 为该 SHA 的干净 worktree、`--expect-sha <V14_SHA>`、`--out results/v14-<短SHA>`；固定基线仍是 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，不改基线 SHA。
2. 主控集成需保持既有接入契约：Node、Android、Flutter **成套接入**（旧 Node 不能与新增字段混搭）；保留 Preview 入口语义、`BunnyBrowser` 原生租约/一次性凭据边界、后台/手动接管/取消规则、账号隔离与诊断脱敏、默认节能与离线双环境。不得在 V14 集成中改上游 pin、签名、生产 CI、依赖锁或自动发布 APK。
3. 行为键与公开布局关系是本次功能等价判据（见第 3、4 节）。若 V14 有意改键或改布局，先更新验收工具并说明变更，不得通过修改产品代码绕过验收。
4. 插件 bundle 只能由固定提交的干净上游重新生成（见工具 README），生成物和 `node_modules` 不入库、不提交；若 Node 探针失败，保留最小失败用例并附文件/行号/复现/期望与实测到 `failures/`。
5. 对比时保持同机同夹具、预热后至少 5 次并报中位与范围；缺工具、跳过或预期红测不得计为通过；手机真机项（FPS/功耗/WebView/权限/通知/杀进程）仍需在 Android 设备上补测后再下最终真机结论。
