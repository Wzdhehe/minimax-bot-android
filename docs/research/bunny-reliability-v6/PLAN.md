# T-MCode-Bunny-Reliability-V6 执行计划书（本地防偏移）

创建：2026-12-27 04:05 UTC（北京时间 12:05）
仓库：Wzdhehe/minimax-bot-android，分支 feat/t-plugins
冻结基线：3eb06818ad3389ccb59612d82917d8f9d478d97d（2026-12-27T02:45:00Z，"docs(bunny): record V6 scrolling benchmarks and device checks"）
基线说明：拉取时分支 HEAD 为 3eb06818a；03:58:39Z 分支又出现 3d07257dd（仅 Flutter 顶栏配色与测试，[skip ci]），冻结后到达，不纳入基线，只在 01-BASELINE.md 记录。
本地对象：/workspace/review/repo（git 对象含 3eb06818a），干净工作树 /workspace/review/repo-v6（detached 3eb06818a）。
工作区：/workspace/review/v6-runs/{results,evidence,logs,zips}；交付输出 /workspace/output/bunny-reliability-v6/。

## 0. 不可违背的约束
1. 只新增 docs/research/bunny-reliability-v6/ 与 dsh-go/tooling/bunny-reliability/v6/；不改产品源码、现有测试、CI、权限策略、上游 pin、既有报告、HANDOFF、Roadmap。
2. 不调用真实付费模型、不连手机、不访问真实账号/用户资料；全部临时数据库、本地替身、合成消息、模拟模型。
3. 证据等级只用：EXECUTED_MOBILE / EXECUTED_OFFICIAL / EXECUTED_BOTH / STATIC_CONFIRMED / SUSPECTED / BLOCKED / UNKNOWN。沙箱无 Flutter/Dart/JDK/Kotlin/Gradle/adb/gh → Flutter/Kotlin/APK/真机一律 STATIC_CONFIRMED 或 BLOCKED，绝不重写 Dart 算法冒充通过。
4. 不靠模拟时钟冒充 Soak；RSS 首末差≠泄漏，需预热期/稳定期/四分位/线性趋势/GC 后保留量/同 origin 夹具对照。
5. 不为凑数造缺陷；缺陷必须有文件+准确行号+调用链+触发+复现次数+证据文件。
6. 证据脱敏：测试产生的合成日志不得含真实 key/token/cookie/用户路径。
7. 沙箱规则：前台命令 270s 上限；长任务 setsid nohup 或 run_in_background + 短轮询；5GB 工作区配额（当前 /workspace 约 1.2GB 已用）；磁盘为 NAS，du/大量小文件慢。

## 1. Stage 1 全项目资源生命周期审计
- 读 AGENTS.md、dsh-go/AGENTS.md、docs/HANDOFF.md、docs/DEVELOPMENT.md、docs/sandbox.md、docs/qa/bunny-v{4,5,6}-*.md、docs/BUNNY-ROADMAP.md。
- 枚举资源：Node（timer/interval/AbortController/AbortSignal 监听/EventEmitter/Promise/连接池/Worker/子进程/Stream/SQLite 连接/Prepared statements/FD/内存缓存/Map/Set/全局单例/任务队列）、Flutter（Timer/StreamSubscription/ChangeNotifier/ValueNotifier/AnimationController/Ticker/ScrollController/TextEditingController/FocusNode/GlobalKey/ImageCache/WebViewController/WidgetsBindingObserver/FrameCallback/页面缓存/Markdown 缓存）、Android（Service/FGS/WakeLock/Handler/Runnable/Coroutine/Executor/BroadcastReceiver/PendingIntent/AlarmManager/WorkManager/WebView/Binder/ParcelFileDescriptor/AccessibilityService）、Ubuntu（Guest/QEMU/WorkerClient/TaskBroker/IsolatedEngine/overlay/临时盘/工作目录/stdin-stdout/网络/任务租约）。
- 每资源列：创建位置、拥有者、正常/异常/取消释放位置、进程恢复行为、潜在泄漏条件、证据等级。
- 输出 resource-inventory.json + 02-RESOURCE-LIFECYCLE.md。
- 验收：每类至少覆盖代码中全部创建点；调用链可复核。

## 2. Stage 2 大规模会话与数据库测试
- 用真实产品模块 + node:sqlite 临时库，规模 100/1000/5000/10000/50000/100000。
- 场景：单超长主会话、多任务会话、大量并发历史项目、Markdown 长消息、工具调用记录、多轮审批、失败重试、附件元数据、上下文压缩、记忆建议、任务报告、诊断日志、定时任务、任务删除、项目删除、历史清理。
- 指标：DB/WAL/临时文件大小、单条平均存储成本、读最近/翻页/写/删/恢复/首查耗时 P50/P95/P99、RSS/heapUsed/external/arrayBuffers/活跃资源/FD。
- 查 O(N²)、全量历史读取、重复 JSON 序列化、无限缓存、删除残留、WAL 膨胀、分页内存上限。
- 输出 03-DATABASE-SCALE.md + benchmarks.json（DB 部分）。

## 3. Stage 3 三轨真实时长 Soak
- 轨道A：连续进程 2h（可延 6h），每 30s 采样，全量指标（event loop delay、CPU、RSS、heapUsed、external、arrayBuffers、activeResources、FD、SQLite/WAL、每轮事件计数）。
- 轨道B：≥24 段 × 5 分钟独立新进程（累计 2h）。
- 轨道C：≥10000 轮完整生命周期（会话/回复/引导/工具/审批允许/拒绝/取消/失败/恢复/关开会话/切换/重开/定时任务创建取消/进程重启模拟）。
- 分析：预热/稳定期、四分位均值、线性回归趋势、GC 后保留量、同 origin 对照（避免新 origin 连接池假阳性）。
- 输出 04-MEMORY-LEAK.md + 06-SOAK.md + benchmarks.json（soak 部分）。

## 4. Stage 4 故障注入与恢复（30 场景）
1 首事件前断流 2 半途断流 3 网络恢复 4 限流 5 额度不足 6 工具执行中取消 7 审批允许后进程退出 8 审批排队过期 9 审批重复提交 10 审批迟到 11 浏览器手动关闭 12 浏览器接管后取消 13 Ubuntu 启动失败 14 Ubuntu 执行中断 15 Ubuntu 临时盘不足 16 SQLite 写失败 17 SQLite busy 18 压缩中强退子进程 19 已派工后模型失败 20 定时任务执行时进程退出 21 后台恢复重复投递 22 Worker 取消后迟到结果 23 Worker 完成时主聊仍在处理 24 文件生成后任务取消 25 诊断导出期间任务变化 26 模型切换更小上下文 27 插件禁用后待执行操作 28 权限模式变化 29 子 Agent 意外递归 30 同任务多次恢复。
- 关键场景 ≥100 次；竞争场景尽量 1000 次；只杀自启测试子进程。
- 验证：无重复派工/重复副作用/越权/审批绕过/永久卡死/任务消失/资源积累/旧模型结果污染。
- 输出 07-FAULT-INJECTION.md + 08-RECOVERY.md。

## 5. Stage 5 V5/V6 专项回归
- V5-A 存储分类诊断、Ubuntu 流式镜像、Guest 按需启动闲置释放；V5-B APK 体积统计、Zstd19、构建资源一致性、运行时清单；V5-C 结构化语义判断/记忆建议/Chief/派工/项目简报；V6-A 聊天历史索引/动态尾部/Markdown 复用/Worker 按需构建/滚动锚点/离屏回收。
- Node 侧能跑则动态测试（存储诊断、流式镜像、Guest 生命周期、语义决策模块），Flutter 侧仅静态+已有 QA 文档对照。
- 重点：旧缓存错误复用、消息变化未刷新、权限状态未更新、索引失效、任务列表错位、消息 ID 冲突、异常清理遗漏、隐藏页面耗资源、长跑性能退化。
- 输出 09-V5-REGRESSION.md + 10-V6-SCROLLING.md。

## 6. Stage 6 官方实现深度对照
- 取项目固定上游 pin（mcode-webui/minimax-code@97818b2）与官方当前/Preview 版本源码（本地 /workspace/review 若无则 codeload），MIT 许可。
- 对照 Chief/Memory/Context/Scheduler/Tool Execution/PTC/Skydive/Browser/Worker/Cache/Recovery/Diagnostics/Plugin Lifecycle。
- 聚焦性能、资源管理、生命周期：内存控制、工具结果清理、后台活动限制、避免重复初始化、上下文增长、Agent 资源释放、取消、成本控制、稳定系统提示词前缀。
- 四类结论：可直接复用/需移动端适配/不适合 Android/移动端已有更好实现。官方不可运行则 STATIC。
- 输出 11-OFFICIAL-GAP.md + official-gap.json。

## 7. Stage 7 诊断日志质量审查
- 审查当前诊断 JSON 字段对 12 类故障的定位能力：快速滚动掉帧、功耗高、审批提交后卡住、模型回复失败、浏览器页面加载失败、浏览器控制权异常、Worker 卡死、Ubuntu 异常启动、存储占用异常增长、后台唤醒失败、模型切换上下文溢出、插件执行失败。
- 每项列：可见字段/缺失/同一事件可关联性/建议非敏感字段/采集成本；禁止默认采集正文、完整路径、密钥、完整 URL、Cookie、Token、思维链、截图、用户文件。
- 输出 12-DIAGNOSTICS-GAP.md。

## 8. 交付清单
docs/research/bunny-reliability-v6/：00..17 共 18 份 md + defects.json benchmarks.json resource-inventory.json official-gap.json CHECKPOINT.json（+ README.md、PLAN.md）。
dsh-go/tooling/bunny-reliability/v6/：tests/ fixtures/ bench/ soak/ faults/ v5v6/ tools/ run.mjs（--resume）/ README.md。
输出 /workspace/output/bunny-reliability-v6/：stage1..7 zips、final zip、full.patch、SHA256SUMS、独立 00-EXECUTIVE-SUMMARY.md / 13-DEFECTS.md / 14-DEVELOPMENT-TASKS.md / 15-DEVICE-ACCEPTANCE.md / defects.json / benchmarks.json。
自检：路径行号存在（check-refs）、patch 可在干净 3eb06818a 上 git apply --check、数字与原始输出一致、失败/跳过/阻塞分列、无源码改动、无敏感信息、ZIP 校验正确、全部新增测试复跑。

## 9. 时间与检查点
- T0=2026-12-27 04:05 UTC。目标：Stage1-2 约 1.5h；Soak 后台并行（3.5h+）；故障注入约 1.5h；V5/V6 约 1h；官方对照约 1h；诊断审查与文档约 1.5h；打包校验 0.5h。总计约 8–10h 墙钟（Soak 并行）。
- 检查点：/workspace/review/v6-runs/CHECKPOINT.json（同时同步到 docs/.../CHECKPOINT.json），每 Stage 结束 + 每 5–10 分钟更新已完成项、当前测试状态、证据路径、失败原因、resume 命令。
- resume：node dsh-go/tooling/bunny-reliability/v6/run.mjs --resume --stage=<s> 读取 CHECKPOINT.json 跳过已完成测试。

## 10. 风险与对策
- NAS 慢：避免 du/全目录遍历，工作文件放在 /workspace/review/v6-runs（同盘但少量大文件），及时删除临时 DB。
- 270s 前台限制：长任务 run_in_background 或 setsid nohup；轮询间隔短。
- 5GB 配额：100000 消息 DB 可能数百 MB，做完立即压缩摘要并删原库；Soak 日志 jsonl 每 30s 一条很小。
- 无 Flutter：V6 滚动只能静态审查 + 引用已有 V6 报告数据（标注来源为已有 QA 报告，非本轮执行）。
- 无手机：EXECUTED_MOBILE 不可得，给手动验收清单。
