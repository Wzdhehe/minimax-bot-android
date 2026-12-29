# Bunny Android V15 · MCode14 · 快速滚动、富文本和缓存生命周期 QA（V14 基线）

- 仓库：Wzdhehe/minimax-bot-android
- 独立分支：qa/v15-fling（从固定 V14 提交建独立工作树；未改基线）
- 固定 V14 对照：origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
- 本轮被测 SHA（基线）：f411d72ff246aa0153a8c7fa5c9ff3a6771451bf（本地独立工作树实测，git rev-parse 已核对）
- 远端核对：本轮环境访问 github.com 时 TLS 连接被终止（git ls-remote 失败），未发现也无法拉取远端 V15 分支；仅记录，不更换基线。待主控给出 V15 SHA 后，在同一会话用同一夹具与 --root 指向 V15 工作树分目录复测。
- 入口口径：Android ARM64 / BUNNY_PREVIEW=true / V10_WIRING=true。源码入口见 dsh-go/app/lib/main.dart:38（BUNNY_PREVIEW -> BunnyHome）、dsh-go/app/lib/app.dart:69,165（RefreshRateService 仅交互启动、BunnyRefresh 包裹）、android/app/build.gradle.kts:20-29,70,94-96,110-112（bunny preview 应用 id、arm64-v8a、bunny 清单与资源）。
- 唯一新增目录：docs/research/v15-fling/ 与 dsh-go/tooling/bunny-reliability/v15-fling/。未改产品源码、旧断言、依赖锁或其他组产物。

## 1. 结论先行

1. 当前环境没有 Flutter/Dart 工具链（command -v flutter 与 find 均为空），因此所有真实产品 widget 测试、计数插桩运行、微基准和中位数统计均为 BLOCKED / NOT_RUN，没有伪造任何实测数字。已交付可在有 Flutter 环境直接复跑的测试、夹具、插桩脚本与编排器，并实际运行了 Node 静态审计与工具自检。
2. V14 基线源码静态审计 19/19 项 PASS，识别 6 条静态发现，其中 1 条 P1 候选：长回复折叠预览为 720 grapheme + 省略号（721 字符），超过 _BunnyMarkdownState 的 512 字符纯文本快速阈值；即使原文是完全无 Markdown 语法的长纯文本，首次挂载与离屏重访都会走完整 Markdown 管线（bunny_home.dart:3031-3040、bunny_chat_rows.dart:121-131、bunny_markdown.dart:204,276-279）。_rendered 仅存在 State 内，行被 sliver 卸载后即丢失（bunny_markdown.dart:205-225）。
3. 另一条 P2：缩略图在 _HistoryThumbnailState 的 build 读取 late _thumb 时同步 base64Decode（bunny_chat_rows.dart:79,150），Image.memory 未设置 cacheWidth/cacheHeight（100-111），超过 512 KiB cost 的缩略图永不入缓存（152-153）。任务页时间线没有把 payload.fileThumb 传入气泡（bunny_tasks.dart:1043-1049），任务页无法出现缩略图，属确定的功能/契约缺口（V15F-03）。
4. 对“用户小幅滚动流畅、长距离快速上下滑掉帧”的静态解释：小幅滑动停留在已挂载且 _rendered 命中的行；长距离快速 fling 让大量新行进入 cacheExtent，每行首次 mount 同步执行 normalizeMath/table/Markdown/GptMarkdown 构建与布局（代码块无高亮，代价在 Markdown 管线与文本布局；表格还使用 IntrinsicColumnWidth）；折返、同路第二遍和设置返回重走时，旧行已被 dispose，_rendered 不在，重新解析/解码。另一个放大因素是 BUNNY_PREVIEW 交互期自动高刷把帧预算压到更短（700ms 空闲释放，MainActivity.kt:130-175），但静态无法证明实际掉帧率或占比，需真机 FrameTiming 与未插桩对照验证。
5. 没有给出任何 FPS、掉帧百分比、功耗或省电百分比；没有真机、账号、付费模型、外网内容、APK 或 CI 改动。性能口径只区分宿主墙钟、widget 测试模拟时钟与真机（后两者本轮未采集）。

## 2. 验收状态（本轮基线）

| 项目 | 状态 | 说明 |
|---|---|---|
| 源码事实/行号静态审计（19 项检查） | PASS | Node v22.19.0 实际运行；结果在 results/baseline-v14/static-audit.json |
| 工具自检（中位数/范围、脱敏、JSON 提取、预热排除、seed） | PASS | results/baseline-v14/logs/selftest.log |
| SHA 与作用域（仅两组 QA 目录可脏） | PASS | HEAD=f411d72...，git status 仅 QA 自有路径 |
| 临时副本插桩锚点与 diff 生成 | PASS（仅静态/脚本校验） | instrument.mjs 在一次性副本上匹配 3 个文件、产出 245 行 probe.diff；未编译/未运行，见 instrument-validation.json |
| 指定 3 个既有测试（bunny_scrolling_test / bunny_worker_scrolling_test / bunny_v13_profile_test） | BLOCKED / NOT_RUN | 无 Flutter，未运行 |
| 主聊与任务页混合渲染手势矩阵、首次/重访/设置返回、离屏 dispose | BLOCKED / NOT_RUN | 已写入 bunny_v15_fling_test.dart，未运行 |
| 生命周期/缓存/布局/文本测量/解析/图片解码与峰值挂载计数（插桩） | BLOCKED / NOT_RUN | 已写入 probe 测试与 instrument.mjs，未运行 |
| 1,000 / 10,000 / 50,000 三档微基准（预热 1 次 + 5 次，中位数/范围） | BLOCKED / NOT_RUN | 夹具与编排就绪，未执行 |
| 单因素消融（同内容纯文本/去图/短纯文本/去工具卡、有限缓存原型） | BLOCKED / NOT_RUN | 数据变体已就绪；有限缓存原型仅完成锚点与脚本，未运行 |
| 高刷交互/惯性续期与空闲释放（真实 RefreshRateService/BunnyRefresh） | BLOCKED / NOT_RUN | 新增 refresh 测试文件，未运行；不换算真机 FPS/功耗 |
| 预期红测最短复现 V15F-01 / V15F-03 | NOT_RUN | repro 测试文件已写入；静态证据成立 |

汇总：PASS 3（静态/工具类）、FAIL 0、BLOCKED 3、NOT_RUN 1（runner 的 stage 计数）；另有 6 条静态发现（见 findings.md），不把未运行冒充实测。

## 3. 实际渲染器与证据路径

- 应用入口：dsh-go/app/lib/main.dart:36-40 BUNNY_PREVIEW 选择 BunnyHome；app.dart:69 仅 Bunny Preview 用 interactionOnly 启动 RefreshRateService；app.dart:165 用 BunnyRefresh 包住根 child。
- 主聊列表：bunny_home.dart:4251-4316 构建 BunnyChatList（反向 ListView，itemCount=regular+tail，KeyedSubtree ValueKey(id)）；bunny_chat_interactions.dart:152-213 在无 pivot 时 ListView.builder，定位跳转时双 SliverList + center。
- 任务页列表：bunny_task_detail.dart:1255-1257 行数 >100 时 pivot 设为最新行；1265-1318 用同一 BunnyChatList（reverse:false）与 _TaskRows；任务消息气泡仍走内嵌 BunnyHome 的 _assistantBubble/_userBubble（bunny_task_detail.dart:890 附近构造 BunnyHome(taskChat:...)）。
- 气泡渲染：bunny_home.dart:3031-3050 _foldReply（>1600 字符或 >=24 换行折叠）；3120-3230 _assistantBubble；3268-3295 _outgoingText（LayoutBuilder + _rowCache.overflows）；3312 起 _userBubble，3465 使用 _HistoryThumbnail(fileThumb)。
- Markdown：bunny_markdown.dart:199-371；_plain 204，_rendered 205，didChangeDependencies 209-212，didUpdateWidget 217-225，build 缓存返回 271，纯文本阈值 276-278，完整管线 279，代码块 codeBuilder 231-260（纯 Text，无高亮），表格样式 331-332（IntrinsicColumnWidth）。
- 缓存：bunny_chat_rows.dart:118-190 _ChatRowCache（previews 24/16384 上限 121-131，thumbs 32/512KiB 145-163，folds 128/4096 上限 165-190）；bunny_home.dart:930 内存压力清理、937-940 后台清理、1013 dispose 清理、2754-2755 会话切换清理。
- 任务时间线：bunny_tasks.dart:1010-1053 消息事件转 messageExtras（1043-1049 缺 fileThumb）；bunny_task_activity.dart:6-201 连续 thinking/tool 折叠为静态 _ActivitySummary（无 AnimationController/Ticker）。
- 高刷：lib/performance/refresh_rate.dart:19-94（idleAfter 700ms 29，interaction Timer 65-67，release 71-75）；lib/performance/bunny_refresh.dart:36-57（pointer down/move/signal/up 与 ScrollUpdateNotification 续期）；MainActivity.kt:130-175,199-208（auto 模式按 framesActive 选最快显示模式，Bunny Preview resume 默认 framesActive=false）。
- 代码高亮：bunny_markdown.dart 的 _codeBuilder 不调用 highlightCode/re_highlight；仓库中的 highlightCode 仅用于 bunny_files.dart:14,874 的文件查看器预览。聊天代码块渲染成本为文本布局 + Markdown 管线，不存在高亮器成本。

## 4. 三个规模与测量口径（夹具已定义，未运行）

- 合成数据 seed=150314，规模 1,000 / 10,000 / 50,000。
- 库内（library）：合成后端数据集规模 N；主聊夹具由 FakeBunnyClient state/history 提供 N 行（本夹具 library==loaded==N），任务页提供 N 条事件（实际生成事件条数因 tool pair/artifact 序列略不同，以 loaded 字段记录）。
- 已加载（loaded）：BunnyHome 的实际 messages/_events 长度；本轮夹具中主聊等于 N，任务页为实际事件数。
- 已挂载（mounted）：元素树中存在的消息气泡数量（find key skipOffstage:false 统计）与探针 anchor/arrival state 活跃数；同时记录可见数量与首尾 ID；离屏项是否真的 dispose 用元素消失 + 探针 anchorDispose/Markdown dispose 双证据判定。
- 时间：hostMs/wallMs 为 Linux 宿主墙钟 Stopwatch；simMs 为 widget 测试 pump 推进的模拟时钟；两者分列。真机时间/FrameTiming 本轮未采集。
- 代理指标边界：GptMarkdown 构建次数不等同内部解析次数（真实解析发生在依赖包内部，未修改依赖；用进入完整管线的次数 proxy）；布局次数用 debugOnProfilePaint 之外的 LayoutBuilder 回调与插桩 overflows 中 TextPainter.layout 次数作为 proxy，不是引擎 layout 计数；图片解码用 base64Decode 次数 + ImageCache live/size 字节作为 proxy，不是 GPU 解码耗时；内存用 ProcessInfo.currentRss 差值 + 探针 active state 计数，不是 Dart heap/GPU 精确值。未插桩运行与插桩运行分开，插桩仅施加于临时副本并保留 diff。

## 5. 风险与主控接线点

- 主控复测入口：给出 V15 SHA 后，用同一脚本：node dsh-go/tooling/bunny-reliability/v15-fling/run-v15-fling.mjs --root <V15 独立工作树> --expect-sha <V15 完整 SHA> --label v15-<sha前8位> --out dsh-go/tooling/bunny-reliability/v15-fling/results/v15-<sha前8位> --flutter <flutter> --pub-cache <pub-cache> --font-dir <字体目录> --repeat 5。结果按目录分存，不覆盖 baseline-v14。
- 需要主控确认的产品行为决策：V15F-01（折叠预览长度与 512 快速阈值不匹配；是否扩大阈值或对折叠预览做纯文本判定）、V15F-02（缩略图同步解码与 cacheWidth）、V15F-03（任务事件消息是否应传播 fileThumb，属契约修复）、V15F-04（表格固有列宽）。
- 主控需在真机（ARM64 BUNNY_PREVIEW=true，V10_WIRING=true）用 FrameTiming/性能采样核对：小幅拖动、长距离快速上下 fling、离屏折返、同路第二遍、设置返回重走；对比 60/90/120Hz 设置与 auto；记录实际刷新率切换与掉帧阶段。本报告不给出 FPS 或省电百分比。
- 复现/期望/实测明细见 findings.md；静态审计证据表见 static-audit.md；测试矩阵与夹具见 test-matrix.md；环境与可复制命令见 environment.md。
