# V15 测试矩阵与夹具口径（V14 f411d72 基线）

状态说明：本环境无 Flutter/Dart SDK，下面所有 widget 测试均未执行，统一为 BLOCKED / NOT_RUN；已执行的是 Node 自检、静态审计与临时副本插桩锚点校验。不得将本文的期望写成实测结果。

## 1. 共同口径

- 被测工作树：入口 --root 指向独立工作树，绝不修改其中的产品文件；运行器将 dsh-go/app 与本地路径依赖复制到临时目录，再把本目录的 flutter/*.dart 夹具拷入临时副本 test/bots/ 后执行。
- 主路径：Android ARM64，--dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true；widget 测试使用真实 BunnyHome / BunnyTaskDetailPage / BunnyChatList / BunnyMarkdown / _ChatRowCache / RefreshRateService / BunnyRefresh，不使用行为镜像替代。
- 数据：合成数据，seed=150314，无账号、无外网、无付费模型。三种规模 1,000 / 10,000 / 50,000。
- 三个规模分列：libraryN（合成后端数据集，主聊 library==loaded==N，任务页 libraryN 为请求事件序号上限）、loadedN（实际进入页面状态的消息/事件条数）、mounted（元素树中存活的消息气泡数；另记录 offstage 计数与可见数量）。任务页因 tool pair 与 artifact 事件占用序号，loadedN 可能小于 N，原始行按实际值记录。
- 视口与文字：390x844 逻辑像素、devicePixelRatio=1、textScaleFactor=1.0；固定宽度与字号。v15LoadFonts 从 V15_FONT_DIR（默认 /usr/share/fonts/opentype/noto）加载 NotoSansCJK-Regular/Bold 作为 Roboto/RobotoBold/monospace；缺字体时回退 Ahem，并在每行 fonts 字段记录（loaded_* 或 missing_fonts_fallback_Ahem），不同字体结果不可直接横比。
- 时间：hostMs/wallMs 是 Linux 宿主墙钟 Stopwatch；simMs 是 WidgetTester pump 推进的模拟时钟；两者每阶段分列。真机 FrameTiming/实际刷新率/FPS/功耗/省电百分比本轮及本工具均不采集、不换算。
- 统计：每个测量场景先跑 1 次 warmup:true，再跑 V15_REPEAT 次（默认 5）warmup:false；aggregateRuns 排除 warmup，输出每组 samples、repeatValues、min/median/max 与原始脱敏 JSON（metrics-raw-main.json、probe-raw.json）。

## 2. 夹具内容与消融变体

夹具文件：dsh-go/tooling/bunny-reliability/v15-fling/flutter/bunny_v15_fling_fixture.dart（全部为合成内容）。

- mixed：每 8 条轮换：短纯文本 user、长 Markdown assistant（>1800 字符，含标题/列表/行内代码/链接/代码围栏）、代码围栏块、表格（3 列 6 行较长中文单元格）、行内+块级公式、带 PNG 缩略图的 user（data:image/png;base64，由内置最小 PNG 编码器生成）、amble 工具卡（ask.permission 已答复）、短纯文本 assistant。主聊消息 id 前缀 m；任务页事件 id job:<seq>，每 7 条 tool.started/finished 成对、每 11 条 artifact.delivered（noToolCards 变体去 artifact 与主聊 ask 卡）。
- plainSyntax：去掉 Markdown 标记，把长文本、代码、表格、公式替换为等量/相近长度的无语法纯文本，保留结构行数与缩略图/工具卡开关外的布局近似；用来单因素替换“语法管线”而仍覆盖长文本。
- plainShort：全部改为短纯文本（<512 字符）以退出完整管线；仍保留缩略图与工具卡。
- noImages：移除 file/fileThumb，其余结构与 mixed 相同。
- noToolCards：移除主聊 ask 卡与任务 artifact 事件，其余结构相同。

说明：任务页缩略图当前在 V15F-03 缺口下不会渲染（payload.fileThumb 未被传播），因此任务页“去图”消融与 mixed 的图片路径需结合该静态结论解读；任务页工具卡（thinking/tool 连续折叠为静态 _ActivitySummary）与 artifact 仍可区分。

## 3. 既有指定测试（真实产品测试文件）

在临时 app 副本中依次运行，任何失败计 FAIL，不把“存在测试文件”当作已通过：

| 名称 | 文件 | 状态 | 目的 |
|---|---|---|---|
| target-scrolling | test/bots/bunny_scrolling_test.dart | NOT_RUN（flutter_missing） | 既有滚动回归 |
| target-worker-scrolling | test/bots/bunny_worker_scrolling_test.dart | NOT_RUN（flutter_missing） | worker 滚动回归 |
| target-v13-profile | test/bots/bunny_v13_profile_test.dart | NOT_RUN（flutter_missing） | v13 性能/画像断言 |

运行参数统一：--no-version-check test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true。

## 4. 主测试矩阵（bunny_v15_fling_test.dart）

每个测试使用真实 BunnyHome 或 BunnyTaskDetailPage，按先 warmup 后 measured 的重复方式输出 V15FLING JSON 行。

| 场景/测试名 | 页面 | 规模 | 关键手势与阶段 | 期望断言 | 状态 |
|---|---|---|---|---|---|
| main mixed render fling scale=N | 主聊 | 1k/10k/50k | cold -> slow（180px，10 步）-> flingFirst（dy=190，velocity=5200，最多 4 次 fling，目标 50 个不同气泡 id）-> jump 回首位置 leaveReturn -> samePathSecond -> 跳回起点经设置页（bunny.preferences -> bunny.models.models，返回）settingsReturn -> samePathAfterSettings -> unmount | 阶段记录实际距离/触达 id 数/mounted/disposed 数；unmount 后不再挂载气泡；不直接断言 FPS | BLOCKED / NOT_RUN |
| task mixed render fling scale=N | 任务页 | 1k/10k/50k | cold -> slow（180px，10 步）-> flingFirst（dy=190，velocity=5200，最多 4 次 fling，目标 50 个不同气泡 id）-> jump 回首位置 leaveReturn -> samePathSecond -> unmount（任务页 >100 行启用 pivot；本测试不含设置页路径） | 记录实际距离/触达 id 数/mounted/disposed 数；unmount 后不再挂载气泡；不直接断言 FPS | BLOCKED / NOT_RUN |
| main/task ablation <variant> scale=1000 | 两页 | 1000 | plainSyntax / plainShort / noImages / noToolCards；默认跑 cold -> slow -> flingFirst -> leaveReturn -> samePathSecond（同手势；设置页路径仅 --dart-define=V15_ABLATE_ALL=true 时包含） | 与 mixed 同组比较，定位变异贡献；不把差异归因为单一已证实根因 | BLOCKED / NOT_RUN |
| long row dispose and remount lifecycle | 主聊 | 300 | 长行首次 mount -> fling（dy=220，velocity=5600，最多 5 次，目标 70 个 id）离开 cacheExtent -> 记录 initialMounted/farMounted/disposedOffscreen -> jumpTo(0) 折返 -> 记录 returnedMounted/remountedPreviouslySeen 及 gptMarkdownBuilds 增量 | disposedOffscreen 非空；returnedMounted <120；重访产生 revisit build；_rendered 计数/命中对照由 probe 测试补证 | BLOCKED / NOT_RUN |
| theme style text and attachment invalidation | Markdown | 1 | 同一长文本依次切换深色主题、fontSize 16->18、files 增加一项、taskTitles ValueNotifier 身份变化 | 每次失效都必须使 gptMarkdownBuilds 增量 >=1；用真实 didChangeDependencies/didUpdateWidget 路径 | BLOCKED / NOT_RUN |
| memory pressure and cache bound smoke | 主聊 | 500 | 装载后触发 handleMemoryPressure，再 fling | mounted 气泡数 <120（不常驻全部 Widget）；缓存清理由 probe 测试补证 | BLOCKED / NOT_RUN |
| account isolation across remount | 主聊 | 1 | 账号 A 同 id 'same' 内容挂载 -> unmount -> 账号 B 同 id 不同内容重新挂载 | 只显示 B 内容，A 文本不再出现；页面实例缓存不串号（全局 ImageCache 边界记入 findings） | BLOCKED / NOT_RUN |
| broken link guard callbacks | Markdown | 1 | 点击 bunny-file:///..%2Fsecret、bunny-file:///../x、javascript:alert(1)、#bunny/task/job-1 | 仅合法 task 回调 job-1；非法 file 不回调且无异常 | BLOCKED / NOT_RUN |
| oversize thumbnail cache budget | 主聊 | 201 | 256x256 随机像素 PNG（base64 体积超 512KiB 缓存字节上限）首屏可见 + fling | 有效缩略图仍渲染；配合 probe 验证 thumbOversize 与 thumbBudgetOk | BLOCKED / NOT_RUN |

## 5. 生命周期/缓存/成本计数探针（bunny_v15_fling_probe_test.dart）

仅在临时副本运行 instrument.mjs 后执行；instrument.mjs 修改 bunny_markdown.dart、bunny_chat_rows.dart、bunny_motion.dart 注入只读计数器到临时副本，diff 保存在 results/<label>/probe.diff，绝不修改被测工作树。未插桩的主测试与插桩探针结果分开保存。

| 测试 | 观测字段（V15Probe.snapshot） | 代理边界 | 状态 |
|---|---|---|---|
| probe main/task mixed scale=N（立刻 warmup + V15_PROBE_REPEAT 次） | probeCold/probeSlow/probeFling/probeReturn/probeSecond/probeUnmount：mdInit/mdDispose/mdActive/mdHit/mdPlain/mdFull/mdInvalidateDeps/mdInvalidateContent/mdInvalidateFiles；previewHit/Miss/Evict/Count；thumbHit/Miss/Evict/Oversize/DecodeCalls/Count/Bytes；foldHit/Miss/Layout/Evict/Count；anchorInit/Dispose/Active；arrivalInit/Dispose/Active；thumbStateInit/Dispose/Active；cacheClear | mdFull 是进入完整 Markdown 管线的进入次数 proxy，不等同 gpt_markdown 内部 parse 次数；foldLayout 是 _rowCache.overflows 中 TextPainter.layout 次数 proxy，不是引擎全部文本 layout；thumbDecodeCalls 是 base64Decode 次数 proxy，不是 GPU 解码耗时；active 计数证明 State 是否真的 dispose | BLOCKED / NOT_RUN |
| probe plain fast path characterization | 500 字符纯文本、5000 字符纯文本、1601 字符被折叠回复的 mdPlain/mdFull | 证明 512 阈值与折叠 721 字符绕过快速路径的静态结论（运行后才有实测值） | BLOCKED / NOT_RUN |
| probe memory pressure clears caches | cacheClear、preview/thumb/fold Count 与 thumbBytes | 证明 didHaveMemoryPressure 后驱逐，不证明 Dart heap/GPU 精确内存 | BLOCKED / NOT_RUN |
| probe oversize thumbnail bypasses cache | thumbOversize、thumbBudgetOk、thumbDecodeCalls | 证明超上限缩略图不入缓存且重挂载再解码 | BLOCKED / NOT_RUN |
| probe theme and content invalidation | mdInvalidateDeps / mdInvalidateContent | 证明依赖与内容失效路径 | BLOCKED / NOT_RUN |

验收断言（探针测试内置）：unmount 后 mdActive/anchorActive/arrivalActive/thumbStateActive 全为 0；thumb/preview/foldBudgetOk 为 true；fling 中 mdFull、anchorInit、anchorDispose 大于 0；thumbDecodeCalls 大于 0；纯文本 500 命中 mdPlain 且 mdFull=0；折叠 1601 字符 mdPlain=0 且 mdFull>=1；内存压力后各 Count=0；oversize 命中 thumbOversize。

## 6. 高刷接线（bunny_v15_fling_refresh_test.dart）

真实 BunnyRefresh + RefreshRateService + 1000 条 mixed 列表，只观察 MethodChannel('bunny/refresh_rate') 的 setFrameActive 与模式调用。不是真机刷新率或 FPS 实测。

| 测试 | 步骤（可控时钟） | 期望 | 状态 |
|---|---|---|---|
| long fast fling renews high-refresh interaction and releases after idle | start(interactionOnly:true) -> flingFrom 220px/5600 -> 每 16ms pump 到 ballistic 结束（最多 160 帧）-> 继续 60 次 100ms pump -> setMode(max) -> setMode(auto) | fling 开始后至少一次 setFrameActive(true)；fling 期间从未发布 false（ScrollUpdateNotification 续期 700ms）；空闲后 active=false；模式切换后 false | BLOCKED / NOT_RUN |
| background ends interaction even during drag | pointer down -> moveBy 24 -> lifecycle inactive | 后台立即 setFrameActive(false)，拖动续期不能覆盖 | BLOCKED / NOT_RUN |

## 7. 预期红测（bunny_v15_fling_repro_test.dart）

这些测试断言“应有的正确行为”，在固定 V14 上预期失败，用于给出最短复现；本轮未运行。预期红测不算 PASS，不因 repro 文件存在而改变验收计数。

| 缺陷 | 复现 | 期望断言 | 静态结论 | 状态 |
|---|---|---|---|---|
| V15F-01（P1 候选） | BunnyHome 一条 assistant 消息 text='a'*1601 | find.byType(GptMarkdown, skipOffstage:false) == 0（折叠预览应走纯文本快速路径） | 实际折叠为 720 grapheme + '…' = 721 字符 > 512 阈值；_plain 也不含 ASCII 标点，走完整管线 | NOT_RUN（预期红） |
| V15F-03（P2 功能缺口） | 任务页 message.user payload 含合法 PNG fileThumb | 出现 Key('bunny.user.thumb.job:6') | 实际 bunny_tasks.dart:1043-1049 未复制 fileThumb，走无 bytes 的通用文件图标分支 | NOT_RUN（预期红） |

## 8. 聚合与判读

- run-v15-fling.mjs 将各阶段输出行写入 metrics-raw-main.json / probe-raw.json / metrics-refresh.json / metrics-repro.json，并由 metrics.mjs 汇总 metrics-summary.json。
- 聚合键为 scenario|page|variant|scale；每组记录 samples、repeatValues 与每个指标的 n/min/median/max。warmup=true 的行全部排除在统计外（aggregateRuns.excludedWarmup 记录数量）。
- 主指标：冷启动/手势阶段 hostMs 与 simMs、bubbleBuilds、gptMarkdownBuilds、bunnyMarkdownBuilds、layoutBuilderBuilds、paints、firstTimeIds/revisitIds、mountedBefore/After、disposedCount、rssDeltaKiB、ImageCache 字节与条目、probe 计数器。build 次数不得等同解析次数。
- 结论边界：宿主墙钟只代表该 Linux 容器中的 Flutter widget 测试耗时（若将来运行）；widget 测试模拟时钟不代表真机帧间隔；任何数字都不能换算成真机 FPS 或省电百分比。