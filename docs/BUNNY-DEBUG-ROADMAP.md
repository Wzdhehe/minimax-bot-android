<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Preview 故障排查路线图

## Chief 与 Harness V4 联合验收 · bf0c346 + 60a332d

- 同步 7017a4b 后台唤醒、f3fd42f 可靠性修复和 [Harness V4](qa/HARNESS-V4.md)。合入 [Chief V2](qa/chief-v2-reliability.md) 后，任务计划工具、派发参数和回执校验同时生效。保留直接插话、Chief 审批后插话和受控恢复三项 Preview 场景。
- 对照官方 83d6ef82 的 local-assignment-tools.ts，兼容移动端原参数。批准后只在任务版本匹配且可安全插话时推进，忙时排队，版本过期则拒绝。汇总期间交付文件或复核结果改变时重新检查，防止沿用旧结论。
- Node 联合测试 576/576，Reliability V2 的 01、05、06 共 37/37，Harness 离线评测 21/21，Ubuntu 工具及 Broker 22/22。七组 Linux Preview 通过，覆盖 Chief、后台、主流程、主聊浏览器、任务浏览器、Phone Use 和 MCP。各组存在重叠。
- 原生代理脚本使用 Android API 35 编译依赖，JVM 123/123，Node 64/64，无跳过。Linux QEMU ARM64 实测 Python、Shell、丢帧恢复、追加文件重新授权、CSV 和办公文件回传、进程退出与重启隔离通过。
- 使用模拟推理，未构建 APK。Android 真机仍需核验后台唤醒、系统回收、工具执行中追加指令及权限弹窗。

## Codex A · Ubuntu Runtime

- 主进程首次准备 Ubuntu 时清理异常退出遗留的解包临时文件，跳过符号链接、目录及其他文件。进程内仅清扫一次，避免重建 Broker 时影响旧线程。JVM 42 项及任务授权测试通过，Android API 35 Java 源码编译通过。
- BUNNY3 需重建镜像。Linux 真启 ARM64 Ubuntu，Python、pip、Node.js 24.24.0、Bash、192 MiB 单文件、64 MiB ZIP、CSV 与 Excel、追加约 96 KiB 后复用结果、强杀重开、工具和产物回传通过。无附件按需解压 Node 相对直接内置的两次冷启动中位数 15.85 → 14.12 秒，就绪峰值少约 64 MiB，热 Bash 未测到提速。大输入提高虚拟内存上限。超大文件中途追加、Android Binder、设备功耗与 APK 仍待验证。详见 [Ubuntu 验收](../dsh-go/runtime/bunny-ubuntu/TESTS.md)。
- Termux 原锁定的 libnghttp2、libnghttp3 和 libngtcp2 返回 404。按官方密钥验签的 stable AArch64 索引更新三项，保留其他 56 项。全部 59 个安装包核对摘要，70 个 ELF 通过静态检查，设备兼容性仍待实测。
- 同步 c59bab1。Ubuntu 引擎与 JNI 桥增加 ARM64 ELF 加载段偏移、地址同余、对齐值和文件边界检查，覆盖 4 KiB 和 16 KiB 页映射前提。Python 合成 ELF 专项通过，仍需 4 KiB 和 16 KiB Android 真机验证。
- 运行中工作区支持上一条命令完成后追加资料和手机文件。新批次清除任务授权，重新核对清单和审批，Guest 独占发布只读文件，拒绝覆盖。需重建 BUNNY2 镜像。Node 22/22、Python 11/11、Flutter 9/9 和 JVM 模拟串口、授权检查通过，尚未真机验收。
- 无附件和额外 wheel 时直接使用已校验的完整 root.zst，省去整份临时镜像写入。无租约时停止每秒轮询。JVM 缓存与模拟串口 38 项和授权测试、Node 21/21、Python 10/10 通过。实机启动、耗电和内存仍待测。

## T-Bunny-Context-V2 · 集成记录

- 基于 ecc2bec 修复 PTC 开关与上下文预估工具参数不一致，四种模型协议验证开关两态及切换后旧用量记录失效。定时创建、修改回执复用官方适配器投影已提交快照，删除返回 success，保留原移动端字段，转换失败不重写。Node 544/544 通过，Flutter 主聊与定时任务 24/24、Linux Preview 六组通过。8ef263a 的 Android API 26、35 检查在下载固定构建 41826964330 的依赖时失败，该构建已无可下载产物。未构建 APK、未验真机或真实模型。
- 同步官方 Bunny 的 cron 系统事件提示，依据当前尚未交回报告的运行记录识别，不信任消息前缀。Linux Preview 核对连续三次调度、一条普通用户追加，系统标记依次为 1110。未改变授权设置或既有任务唤醒路径。Node 534/534、Linux Preview 六组通过、可靠性 43 通过 1 跳过，未验真机或真实模型。
- cron_read 的 list、detail、runs 均调用官方桌面适配器，按官方创建顺序与作用域翻页。列表省略指令正文，详情按 ID 回读。支持周期计划创建即暂停，布尔字符串按官方精确转换。官方 Bunny 主聊唤醒与现有移动端独立任务的区别已记入[官方对照](qa/cron-official-alignment.md)，本次未改任务执行归属。Node 联合 534/534、移动模块 28/28、Linux Preview 六组通过。
- 同步 ba724ab 后直接复用官方 83d6ef82 的 createLocalMavisCronAdapter 和 parseOnceRunAtMs。支持按时区解析本地时间、组合时长，执行记录改为官方 response.sessions、触发来源、时间和分页格式。详见[定时任务官方对照](qa/cron-official-alignment.md)。Node 联合 534/534、移动模块 28/28、Flutter 计划及插件 41/41、重建后 Linux Preview 六组通过。未验 Android 或真实模型。
- R6 新增主聊 CSV 中断分支。真实 Linux Preview 进入第二次编辑的回执写入前强杀进程，两次重启均仅一条 needs_review，旧批准拒绝、唯一文件内容与版本稳定、工作模型无重放、不复核或汇总为成功。可靠性 43 通过、1 项跨会话引用跳过，压力与基准通过。另验 Linux 官方迁移、双 FD、派单、SSE 取消与历史、快照及打包探针 6/6。合成数据和模型，不代表 Android 真机或真实服务。
- 拆分受限 JS 执行器的墙钟超时与真实事件循环让出断言，前者保留 30ms 限制，后者通过检查点时钟验证实际调度。保留 4000 个共享字符串引用和 9000 个空值的扁平数组，减少测试准备中的解释器循环。未修改运行时及上限。与 Linux Preview 并跑，Node 联合 532/532，执行器两文件连续 12 轮均 43/43，Preview 通过。
- 基于 222f924 重建技能 bundle，对照官方 agent-tools/src/cron/tool-defs.ts。主聊经审批支持单一星期和月日计划（无对应月日跳过），可修改、暂停与恢复。cron_read 的 runs 接受工作计划 ID，按计划分页且区分派发与完成，游标不能跨计划使用。仅限移动端支持的日、周、月及单次表达式，未开放任意 Cron。联合 Node 531/531、移动插件 24/24、Linux Preview 六组通过。未验 Android 设备与真实模型。
- 定时任务列表失败后禁用过期操作，保持可见时只重读列表，回到前台立即读一次。模拟立即执行回执丢失后只发出一次 runNow，后台 48 秒不轮询，返回后恢复。新建入口标明在聊天中新建，保留主聊草稿。Flutter 定时任务、轮询与主聊状态 38/38。879cd5c 的 GitHub 设置、宿主、原生组件和模型边界通过，Android Node 候选仍缺固定构件。
- 修复 V5 导致的 CSV Preview 测试入口失效。Chief、浏览器、Phone、MCP 和 CSV 共用带显式边界的启动与清理段，各自控制重启次数。主 Preview 全流程通过，另开 BUNNY_HELPER_ONLY=1 验证助手与五组独立脚本均通过。可靠性 42 通过、1 跳过，压力与基准通过。跨会话附件引用与写入结果不明的完整组合仍未覆盖。Android API 26/35 候选仍因固定 full-ICU 构件缺失而失败。
- 在 9307211（含 Context V5、派工与 Android MCP）上修复定时任务改期。手动暂停和中断后待恢复的周期计划经编辑仍保持暂停，主聊审批说明与页面一致，显式恢复按未来时段排程，不回放旧时段。Node 联合 531/531、插件 mobile 20/20、Flutter 计划和插件 37/37、重建插件后 Linux Preview 六组通过，含改期和恢复两次审批。R6 CSV 独立脚本仍需适配 V5 测试入口。未做设备或真实模型验收。
- 设置页 CI 兼容 Flutter 3.47/3.50。Bot 外壳的 12 处导入集中到同一 Material 导出，保留与宿主一致的 Theme 和 Scaffold 类型，仅在兼容导出处标记旧库弃用，不放宽全局分析规则。Flutter 3.47.9 按工作流执行分析无问题、8 文件 26/26 通过，范围检查 4/4。3.50.3 等待 GitHub 验证。
- 宿主 CI 启动测试恢复。签名入口已使用 node:util 校验 JNI 字节视图，旧 VM 测试未提供该依赖，启动失败后仍等待工厂回调。补齐真实类型检查，启动前退出立即报告固定阶段，增加错误数组回归。Node 24 启动与诊断 10/10，通过宿主模拟验证，未改 APK 启动代码。
- R2 实际进程在 SQLite 交付物写入后、批准回执写入前被 SIGKILL。连续两次重启保留同一版本，审批和任务均需核对，新增提交为零。可靠性 42 通过、1 跳过，压力与基准通过。尚未把跨会话引用和该窗口串入同一 R6 场景。GitHub API 26/35 Node 候选仍因固定 full-ICU 输入不可下载而失败。
- 修复已批准操作排队期间进程退出后可能重复提交的问题。调度器执行前复查持久化批准记录，保留已执行、失败和待核对状态；任务详情提示核对后再决定是否重试。回归先复现提交 3 次，修复后 2 次。Node 508/508，Flutter 任务页 40/40，Linux Preview 五组、CSV 审批与双重启及 Context 双链路通过。未验证真实设备。
- R6 CSV 追加两轮并发审批、错误编辑后版本不变、重新申请、待批强杀与恢复、最终文件和总结去重。主聊 Phone Use 与 Context V4 集成后 Node 504/504、Flutter 专项 40/40、Preview 五组及 Context 双链路通过。可靠性 41 通过、1 跳过，压力循环及主机基准通过。剩余联合验收缺口包括跨会话附件引用和写入结果未知时的强杀，未做设备验收。
- 同步 V4 子助手 20f45a19 和后续主聊 Phone Use f7c4098d。接入 Linux R6 CSV，覆盖本地附件读取、派单、实际交付物、无工具复核、单次汇总及提交后强杀重启。V4 基线 Node 503/503、Context 双链路、Preview 五组及 R6 5 通过 1 跳过。审批重试与中途崩溃尚未串联，Phone Use 更新另测。
- 回归补齐简报模型筛选独立开关与版本校验，推理强度测试按真实滑轨坐标操作，点击警告已清除。Flutter Bunny 与 plugin_compat 267/267，全量主机 Node 联测 501/501，独立可靠性 40 通过、2 项仍跳过。未构建 APK。
- 已批准交接的项目文件在任务内转给子助手时，仅允许同提供商同模型的临时只读子集。拒绝混入附件或重复 ID，结束撤销，不保存为可续问的子助手输出，父任务保留原授权。Node 501/501、Context V3 双链路、Linux Preview 五组通过。
- 合入 Context V3 d47fdf75 及共享入口，已包含 Context V2 变化，不再重复接线。主聊五段、任务八段检查点，支持父轮内的离线并行助手、插话、停止与结果回读，长简报筛选单独授权。保留 Chief 文件审批，后台不接收文件授权。Node 500/500，主聊和任务两条模拟链路、Flutter 专项 45/45 和 Linux Preview 五组通过。未支持跨父轮中断续跑，未测设备或真实模型。
- 保留 4f6c3008 的 Skydive 选择，集成 Chief 5ecd9a96。进程内统一调度、审批后 Peer 唤醒、插话、验收通知与复核停止及重查已接线。Node 468/468、Flutter 专项 52/52（推理强度控件有点击命中警告）、Linux Preview 五组通过；未测真机、真实模型或系统级唤醒。
- 按官方 local-task-control 对齐私有助手 task_output 等待语义。已有数据或终态立即返回，运行中到末尾才等待，最多 30 秒；等待取消、超时均不停止助手，唤醒重新核验权限与历史代次。Node 453/453。当前追加仍为同步，未扩展后台派工。
- 普通任务已有有效 Bunny 汇总时，在同一 SQLite 事务内保存汇总和模型投递回执，避免下一轮重复注入原报告。写入故障、删除与重启已覆盖，未解决主聊与汇总同时起跑的竞争。Node 451/451，Linux Preview 五组通过。
- P3-1 每次 Ubuntu 执行独立监视，提交结果时持锁核验截止时间并解除监视，阻止迟到的取消或超时删除结果。JVM Grants 含锁竞争测试通过，Ubuntu Node 21/21，未运行 QEMU 或真机。
- P2-9 收件箱按状态和到期索引筛选，逐项复核归属。Flutter 模拟空闲 60 秒轮询由 15 次降至 5 次，页面覆盖期间定时请求为零，活跃与旧端保留 4 秒刷新，空闲最长 16 秒。Node 449/449、Flutter 24/24、Linux Preview 五组通过，未量测真机耗电。
- P2-3 历史分页消息保存表情或备注后按消息 ID 就地更新，支持同表情取消及备注回填、清空。远端主聊浏览器接线合入后 Flutter 首页、时间线、浏览器、手机和审批卡 65/65，未做设备验收。
- 主聊和任务可向同模型、同提供商的离线子助手临时传入本轮明确指定的单个 UTF-8 文本附件（≤256 KiB）。按页复核内容，结束撤销，不保留子助手对话。未开放跨模型或主聊到独立任务转交。适配浏览器动态提示的用量校验，Node 449/449，Linux Preview 五组通过，未测真机和真实模型。
- Verdict 第二阶段。主聊可请求 assignment_create(review_of, prompt, report_key?)，绑定报告、复核版本、模型及核对重点，审批后才调用无工具复核。按官方 round-budget 豁免领取回执、请求验收、任务补充和回访写入。Node 435/435，Linux Chief 四组通过。移动端仍用独立请求，不创建新的核验会话。
- Verdict 回执第一阶段。主聊通过 assignment_claim_verdict(session_id) 读取独立复核结论和理由，记录当前版本的已读回执。已读不代表同意，仍需通过复核和用户审批才能结案。原任务重新复核或交付物失效时旧回执不可用。超过最近 8 条的已知要求被省略时禁止完整通过。Node 433/433，Linux Chief 四组通过，含未读拦截、领取后拒绝结案。尚未开放 review_of 主动请求。
- 运行中插话。普通纯文字在模型或工具步骤边界插入同轮，未执行的过时动作和答复丢弃，完成后连同原目标恢复。已领取插话异常终止不按旧指令恢复。已开始工具无法撤销，附件、授权续轮保留原处理。初跑计时测试 ticks=0，未改超时断言，单测复跑 18/18，联合重跑 430/430。Flutter 任务与设置 42/42（前阶段全套 256/256），Linux Chief 四组通过。
- 动态 mcode-state 对照官方 83d6ef82 coordinator-text。主聊按项目投影最多 8 个任务状态、简报和账本版本、自动化开关。回复落库后推进差量基线，重启、换项目、换模型或压缩后重发全量投影。预算不足先省略附加状态，保留工具证据。Node 427/427，Linux Chief 三组通过。未实现官方全部界面状态。
- Peer 即时核对。审批绑定当前任务版本和唤醒选择。仅已完成未结案的空闲任务可获准启动无工具核对，忙时沿用收件箱。开关、项目、过期与用户操作在执行前重检。Node 425/425，Linux Chief 三组通过，包含汇报后同会话审批唤醒。忙时双向对话、入库到入队之间被杀后的即时重试未实现。
- 复测 52c22bd 的 Linux Preview。官方双库、派工、主聊、基础 Preview 全通过。修复 Chief 联测漏给独立交叉复核响应，验证两次单项复核、一次交叉复核、一次汇总唤醒，三组通过。使用模拟模型。c95f5ac 的 GitHub Android Broker API 26/35 和原生模型边界检查通过，独立 Node CI 仍缺固定 ICU 产物。
- 执行页新增按阶段展示模型已报告的输入、输出、缓存命中和请求覆盖数，按准入 UTC 日期逐流去重。仅成功落库的压缩累计原文与摘要估算值，与账单数据分开。无新增自动化次数限制。Node 421/421、Flutter 执行页 6/6，未连真实模型。
- 修复 Android Broker 独立编译时账号模块找不到 BunnyMmx 和 BotRuntimeManager。宿主在设置和运行服务入口安装退出回调，保留先清订阅/模型、再主线程撤销授权并刷新目录的顺序。按探针 Gradle 包含清单编译全部共享 Kotlin 源通过，DeviceSession、AccountRouting 两组 JVM 测试通过，未构建整包。
- 项目简报按任务来源补充明确的用户约束、本轮下一步和报告中的交付文件名。新轮清除旧计划，手改内容保留，文件名不授予读取权限。Node 420/420，含重启、移组、版本稳定和人工编辑回归。仍为本机提取，不调用模型改写项目文档。
- 长期记忆增加独立的模型整理开关，默认关闭。仅筛选启用后的用户原话，模型只能选择索引，替换前核验原文与旧记忆、由用户确认。已认领的失败批次不自动重试。Node 419/419，Flutter 记忆页 3/3，分类使用模拟响应，未调用付费模型。
- 任务用户补充可进入记忆候选。仅对已开启记忆、从 UI 直接追加且无引用或附件的本人文本记录来源，并在完成后校验原文。定时派单、Peer、自动返工与工具结果无资格。关闭后不追扫，删除或更改原文使候选失效，确认后才写入长期记忆。调度与连续性测试 56/56，联合 417/417。尚未接入模型整理。
- 轻量子助手追加与回读。对照 minimax-code@83d6ef82 的 builtin-defs.ts，新增 task_append(task_id, content) 与 task_output(task_id, offset)，主聊和工作任务均按父会话、项目及历史代次隔离。原目标与最近完整问答有界保留，按 UTF-8 字节分页，每父级最多 32 个助手，每个输出最多 256 KiB。清空历史清除副本，停止不写未完成结果。修正 executeLeaf 在缺少授权时自动授予联网的问题。联合 416/416。当前沿用同步等待与父级取消，尚无后台异步独立唤醒、运行中追加或无限历史。未验真机。
- 检查点恢复。已复现摘要损坏后无法读取。提交时在同一事务内保存同版本摘要及活跃账本副本，核对会话、版本、历史代次和校验值。清空历史同步移除副本。Node 上下文 36/36、联合 413/413，含 SIGKILL、损坏后跨进程恢复、无重复摘要请求。保护范围限派生数据，不能修复损坏的 SQLite 文件。旧数据在下次压缩提交时生成副本。
- 合入 feat/chief-v2-reliability 至 f76c0eb。协调四个文件中的六处冲突，保留动态子助手并发限制、单独取消与用量、按实际选中报告确认、接手及远端工具审批。保留集成分支网页审批策略。针对已复现的禁止派单失效，同时在请求和执行时检查，四协议覆盖三种禁用工具。Node 联合测试 411/411，Python 预览脚本语法通过，未运行该脚本的 Linux 模拟或真实设备。此合入不代表统一唤醒与 Peer 即时投递已完成。
- 合入 feat/bunny-context-memory 的 4 个提交至 b8c7461。保留按实际注入报告确认、Cron 每轮归属、并发名额释放及 5000 token 记忆预算。解决预览导入与 ALPHA 测试目标冲突。Node 24 联合测试 382/382，含 SQLite 子进程恢复。未重跑 Linux Preview、Flutter、Android 或真实模型。
当前由 A 独立接手，以下五路分工仅保留历史。没有新增外部工具或自动唤醒、复核、返工的每日上限。所有验收按实际执行环境记录。

## Bunny · 历史分工

[五路任务单](qa/bunny-five-lanes.md) 保留原分工，其他实例额度耗尽，A 接手。

| 负责人 | 分支 | 范围 |
| --- | --- | --- |
| A 满额 | feat/t-plugins | 集成、Cron、收件箱后端，接回 Android 编译探针、系统唤醒和 Ubuntu P3-1。 |
| B 满额 · 暂停 | fix/bunny-main-browser | T-Bunny-Browser-Fix，基于 b1b5917。主聊浏览、模型路由、真实派工回执、Phone Use 权限及预览。尚未验证。 |
| C 50 | feat/bunny-context-memory | 上轮成果与本轮 Context V2 规划已交 A。 |
| D 30 · 暂停 | feat/chief-v2-reliability | Peer 即时唤醒、统一 Wake Runtime、Chief P1。保留已有提交，新增工作避开浏览器和审批链。 |
| E 30 | work/bunny-node-input | Node full ICU 验证产物恢复。 |

B 报告的文件清单和 D 的 f76c0eb 在 bunny-actions.mjs、bunny-preview.mjs 重叠。B 使用独立接线补丁，A 对照双方基线分段集成，保留接手确认、远端工具审批和用户明确禁止派发的约束。C 的主聊调用点待 B 接线后集成。未收到 B 的代码或验证结果。

### Chief V2 合入前检查

454e478 与 f76c0eb 隔离试合并发现 bunny-actions.mjs、test-bunny-preview.py 两处冲突。试解后 Node 子集 63/63。另用四种协议模拟显式禁止派单，均仍调用一次创建任务替身。详见[复现与验收要求](qa/bunny-five-lanes.md)。D 的 4 项完成、7 项部分完成、2 项未完成是分支自报，尚未计入集成完成。A 暂停与 D 重叠的 Chief 接线改动，按阶段验收。

### 本次验证基线

- c9a03b1 远端设置检查在测试替身缺少 readKey 时失败。两处替身改为继承接口已有的空返回实现。设置包 31/31，应用壳 8 文件 26/26，设置包 dart analyze 仅 2 条提示。未改变产品凭据读写。
- 子进程恢复测试改为相对模块定位，宿主子目录下重跑 Bunny 和 Chief 238/238。未构建 APK，未验证真实手机登录、系统唤醒或模型服务。

## Bunny · 周期计划恢复与通知（基线 d6a1834）

- 运行时重启按未决状态重建派发待核对通知，主动核对、回访删除或自动确认后撤销。沿用原事件 ID，不重播已送达提醒、不补派。新增回归先失败后通过。Node 调度等 64/64。宿主与 Chief 扩大回归首轮 237/238（子进程依赖仓库根目录），根目录复测 238/238。上一阶段 Dart 分析仅 7 条已有括号风格提示。未验系统通知。
- 中断后确认已派发或用户已核对的周期计划可显式恢复，只安排未来时刻。未核对和已结束单次计划不可恢复。复用工作会话的旧完成事件重复到达时保留原关联，避免唯一键冲突打断汇报。两个问题均先用 Node 复现，修后调度、工作队列及报告 55/55。Flutter 新测试首轮替身未保留正文，修正替身后计划与回访 12/12。未验 APK、真机、真实模型。上轮 8ceaff1 原生编译与 Broker 模拟器 CI 通过，非登录实测。Node 候选在 API 26/35 下载阶段失败，固定输入 node-full-icu-verification-input 当前可用数量为零。

## Bunny · 模拟器登录（基线 f9005bd）

- 账号与凭据 → 登录 MiniMax → 用手机扫码登录。保留系统浏览器入口。Android 在本机用 ZXing 生成本次官方验证页二维码，校验账号版本、授权码、有效期。手机自行完成官网验证，原设备继续轮询。网络短暂失败后重试，结束时收起二维码。不要分享二维码或授权码。
- Android Broker 编译检查补入账号源码和二维码依赖。Kotlin/JVM 设备授权、路由专项及模拟链接二维码编解码通过，Flutter plugin_compat 14/14，Dart 分析仅 1 条已有括号风格提示。对 Tool Runtime full.patch 本次涉及文件仅做适用性检查，未合入。
- 待验收。模拟器保留登录页，用自己的手机核对官方域名及授权码，验证完成后确认原设备登录，另测取消和过期。未构建应用 APK，未连接模拟器、真机或真实账号，验证码图片失败原因及服务端跨设备兼容性未确认。

## Bunny · 定时任务链路（基线 65c2cb3）

- S3 独立汇报。Bunny 忙时保留待处理报告，定时工作不与普通任务或其他 Cron 合批。主聊展示整理结果和会话卡，空结果、静默返回或推理报错时提供查看指引。沿用自动唤醒开关。Node 361/361，含双计划审批、独立派发、报告、重启测试（模拟模型及工作端）。可靠性 39 通过、3 跳过，压力和基准通过。Flutter 31 文件首轮 230 通过，1 项新增汇报标题断言失败；完成编辑后单独重跑 bunny_tasks_test.dart 39/39，最终 31 文件复测 231/231。Dart 4 文件无错误和警告，5 条括号风格提示。Android Node CI 固定输入缺失，未构建 APK 或验证真实模型。
- S2 Cron 派发与独立会话。对照 [官方会话创建](https://github.com/MiniMax-AI/minimax-code/blob/787f87af/packages/local-runtime-v2/src/service/cron/adapters/session-creation.adapter.ts) 和 [投递协议](https://github.com/MiniMax-AI/minimax-code/blob/787f87af/packages/local-runtime-v2/src/service/cron/runtime-delivery.ts)，移动端采用每次新会话模式。计划与执行分表，使用稳定 runId 幂等派发，在 kick 前绑定 sessionId，保留来源与定时时刻。派发状态不等于任务成功。失败、错过和编辑不再链接前次会话。Node 调度、任务事件、派发和报告 68/68；未做真机验证。
- S1 列表与主聊入口。侧栏定时任务显示标题、两行预览与待执行或暂停标记。新建返回主聊并聚焦，保留草稿，用户发送后依照 cron 工具审批。保留既有编辑与回访改期。刷新在途不再堆积（P3-2）。Flutter 3.47.9 的 schedules、followup、home_state 三文件 22/22。未构建 APK。外部 Tool Runtime 包涉及相同文件，合入时需按功能对照。

### 定时工作验收步骤

1. 侧栏打开「定时任务」，验证手动编辑入口，再选择聊天创建，应回到 Bunny 输入框，原草稿仍在。用自然语言发送「两分钟后请用独立任务把 7、35、11 排序并汇报总和」。拒绝审批应无新增计划。重新请求并同意后列表显示待执行，暂停时不能派发。
2. 在运行时存活、工作模型已配置的设备上恢复计划。核对定义 ID、触发时间、runId、sessionId，同一时刻重复扫描不新增会话，下一次触发应使用新会话。任务详情展示本次定时时刻。普通本地提醒不应付费调用模型。
3. 对照 [官方执行器](https://github.com/MiniMax-AI/minimax-code/blob/787f87af/packages/local-runtime-v2/src/service/cron/orchestration/executor.ts) 和 [官方报告服务](https://github.com/MiniMax-AI/minimax-code/blob/787f87af/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts)。工作会话结束后，报告按 reportKey 交回主聊。开启自动唤醒时由 Bunny 整理，检查主聊有对应卡片和汇报（总和 53）。同时到期两项不拼接，不把投递成功当作工作完成。关闭自动唤醒后不额外付费生成摘要。
4. 复测工作模型失效、派发超时、暂停、跨日、重启和设备休眠。派发不确定时核对持久化 assignment，不重发。记录第一处失败及脱敏 ID，勿记录原始对话、令牌或凭据。

75ac7b2 起默认每次新建，也支持专用对话复用和指定空闲工作对话，沿用 Android 本地运行时与受限工具集。进程存活时每 10 秒检查，工作任务迟到满一分钟跳过。手机被杀进程后的系统唤醒、通知送达和真实模型结果需设备验收。下文为早期排查基线。

适用分支 `feat/t-plugins`，源码基线 `68898b0bb605b4b540c357ca3786381be99f0ddd`。本页按这个版本的行为排查。若设备包更旧，先记录实际 SHA 和 APK 摘要，再用对应版本查行号。尚未合入的 V2 不计入验收。

用户反馈任务派发失败、内置浏览器无法使用、Ubuntu 起不来。三项暂待设备复现。下面的条件和错误分支来自源码，均未认定为本次事故根因。先找第一个失败的环节，避免把一个上游故障重复记成三个 Bug。

## 先做这四步

| 顺序 | 本机动作 | 通过信号 | 不通过去哪里 |
|---|---|---|---|
| 0 | 核对包、ABI、启动、助手和工作模型 | 当前 Preview 就绪，主聊能回答 | 看环境检查，暂缓模型驱动测试 |
| 1 | 派一个无附件、无联网、无代码的任务 | 有独立任务，工作模型回复，主聊收到结果 | 按 T1–T5 定位，先查派发 |
| 2 | 在已能回话的任务详情直接请求浏览器，再从主聊委派 | 网页可见，可读取标题，可接管再交还 | 按 B1–B4 区分工具、页面和展示 |
| 3 | 按 ABI 分流 Ubuntu | x64 明确显示不支持，ARM64 含资源包能按需启动 | 看 U1–U3。x64 不反复重装 |

本机 QA 只上报问题，沿用 `docs/qa/android-smoke-<实际构建短SHA>.md`。不改源码，不清数据，不更改系统安全策略。仅在已授权的测试额度内调用模型。没有授权时保留静态、包内与界面证据，标记未运行的步骤。

### 环境检查

在 Windows 仓库根目录执行。只读核对已有安装，先记录现场再考虑重建。

```powershell
git rev-parse HEAD
git status --short
$pkg = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
adb -s emulator-5554 shell getprop ro.product.cpu.abi
adb -s emulator-5554 shell getprop ro.build.version.sdk
adb -s emulator-5554 shell pm path $pkg
adb -s emulator-5554 shell ps -A -o PID,UID,NAME | Select-String 'bunny.preview|mbot_runtime|ubuntu_guest'
$apk = 'dsh-go/app/build/app/outputs/flutter-apk/app-x64-debug.apk'
if (Test-Path $apk) { Get-FileHash $apk -Algorithm SHA256 }
```

本地 APK 摘要只标识该文件。结合安装记录确认和设备一致，缺记录就标未知。检查本次启动窗口的 `MiniMaxBotRuntime`、`bot_ready`、主进程和隔离 Node UID。不要把历史日志、旧 mbot 或探针包当证据。重建时优先使用 `python dsh-go/tooling/android-node-probe/run-bunny-device.py --preview`，该命令会安装并打开 x64 Preview。仅构建 Flutter 外壳不能证明新版 JS 已进包。

下表路径均相对下列目录。行号固定于上面 SHA，版本变化时按函数名查。

- P = `dsh-go/tooling/android-node-probe/`
- H = `dsh-go/runtime/minimax-bot-host/`
- K = `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/`
- F = `dsh-go/app/lib/bunny/`
- U = `dsh-go/runtime/bunny-ubuntu/`

## T · 任务派发优先排查

先用「你好」作直接回答对照。再发「请派发一个独立后台任务，把 7、35、11 按降序排列并复核总和。不要联网，不用附件或代码。完成后向我汇报。」预期 35、11、7，总和 53。只发一次，观察侧栏、详情、主聊。主聊自行答对只能证明文本回合成功。若已有可用的专用测试任务，追加同一要求能单独测试工作模型。

| 编号 | 首个异常 | 查什么 |
|---|---|---|
| T1 | 助手能聊，任务工具缺失 | P/bunny-preview.mjs 693–700 的 selection('task') 读取独立工作模型。核对供应商和模型启用、工作模型 ID、推理等级、上下文是否合法。解析异常可变成 null。P/bunny-chief-projects.mjs 的 directOnly 与 P/bunny-actions.mjs 1315 会过滤简单问答和明确禁止委派的请求。区分未提供工具、模型未选择工具、模型调用被拒。 |
| T2 | 调用了工具却没生成会话 | P/bunny-actions.mjs 1742–1775 校验 assignment_create 参数、项目、完成标准与依赖。P/bunny-preview.mjs 1193–1231 的 createTaskForRun 调 H/bunny-assignments.mjs。查 bunny_model_unavailable、bunny_task_invalid、bunny_task_unavailable。最后一个可能是异常归并，不能直接判为模型故障。检查是否复用了旧会话或等待依赖。 |
| T3 | 已有任务，长时间排队 | 对照任务创建事件、排队与等待状态、占用槽位及 H/bunny-task-scheduler.mjs。普通派发的 tasks.kick() 拒绝会被捕获且不向创建方报告，排队回执无法证明已开工。等待审批、等待输入与等待依赖分别处理。不要连点重派。 |
| T4 | 已开工但无正文 | P/bunny-preview.mjs 796–800、877–892 核对任务模型解析和回合初始化。对照 H/bunny-text-executor.mjs、模型失败码与任务终态。若重启后报 bunny_task_interrupted，查调度器 647 附近的孤立运行记录处理。先确认已有副作用，再考虑重试。 |
| T5 | 详情有结果，主聊无总结或侧栏不更新 | 分查 H/bunny-task-reports.mjs、P/bunny-chief-wake.mjs 和 P/bunny-preview.mjs 的 /tasks、/task/inbox，再看 F/bunny_task_sidebar.dart 与 bunny_task_detail.dart。按同一会话核对结束、报告、复核与主聊展示。区分报告未生成、已生成未唤醒、仅 UI 未刷新。 |

若普通任务成功，仅带项目、依赖、附件或复核失败，每次只加一个条件。保留第一次出现差异的输入，避免综合任务掩盖故障。

## B · 浏览器从已有任务单独测

保持应用前台、只开一个任务。用「使用内置 browser 浏览器打开 https://example.com/ ，读取页面标题，保留页面让我接管」作静态 HTTPS 对照。先确认测试网络可达。只读网页，按现有权限设置处理审批。网页抓取返回正文不能代替实时页面验收。

| 编号 | 观察结果 | 下一步 |
|---|---|---|
| B1 | 主聊失败，已存在的任务成功 | 先查 T1–T3。P/bunny-actions.mjs 1326、1993 将交互浏览交给任务。主聊没有直接浏览工具符合当前分工。 |
| B2 | 工作模型也没有 browser | 核对浏览器设置，查 P/bunny-browser.mjs 112–123 的 browserStatus，经 K/model/NativeModelBroker.kt 154–156 到 K/bot/BunnyBrowser.kt 220–225。状态请求异常和开关关闭都会导致未注册。视觉开关关掉时仍应有文本工具。 |
| B3 | 有调用但没有页面 | 对照 K/bot/BrowserLease.kt、BunnyBrowser.kt 225–277。user_control 表示用户持有控制权，browser_busy 表示已有操作，browser_unavailable 还要查前台 Activity、入参和授权。browser_timeout 记录耗时、网络和 WebView 版本。invalid_browser_action 先查 JS 角色与参数。 |
| B4 | 加载了，但卡片不更新或无法操作 | 对照 K/bot/BrowserPage.kt、BrowserFrame.kt 和 F/bunny_browser.dart。分别记标题读取、内嵌画面、全屏接管、交还后再次读取。页面更新后 stale_ref 先重新 inspect。静态页通过后再比较目标网站，第三方脚本、登录提交、跨站跳转受限。不要关闭安全检查。 |

若没有可用旧任务且派发失败，浏览器端到端标为被 T 阻塞，仍可检查开关、WebView 和包内注册。不要把缺少工具证据写成 WebView 崩溃。

## U · Ubuntu 先查设备与包

1. **U1 设备资格**。U/client/bunny/ubuntu/UbuntuHost.java 21–46 要求 Preview、API ≥29、64 位进程、首选 ABI 为 arm64-v8a、调用发生在应用 UID。x86_64 的 unsupported_device 符合预期。若界面显示可运行或反复加载，单列提示或状态同步缺陷。x64 缺 Ubuntu 不应影响普通任务和浏览器。
2. **U2 ARM64 包内容**。检查 dsh-go/app/android/app/build.gradle.kts 32–44、94–120、170–176。auto 取标准目录或显式 bundle，off 排除，required 要求资源齐全。标准目录为 `dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a`。核对 APK 的 assets/ubuntu 下 boot.json、kernel.dat、root.dat 和 lib/arm64-v8a 下 libbunny_vm_bridge.so、libbunny-qemu.so。缺项可能返回 not_bundled。三期 boot.json 为 format 3，root.zst 装入 root.dat，二期 root.gz 不兼容。invalid_bundle 是归并错误，按[构建与验包](../dsh-go/runtime/bunny-ubuntu/BUILD.md)继续核对。
3. **U3 任务启动**。P/bunny-ubuntu-runtime.mjs 105–111 在状态请求失败或不可用时返回 null。P/bunny-actions.mjs 1990 按任务能力加入工具。空闲时没有 Guest 进程正常。仅在合格 ARM64 包上按[设备步骤](../dsh-go/runtime/bunny-ubuntu/DEVICE.md)用顶层任务执行 Python print(6*7)，核对审批、服务绑定、独立 UID、JNI 加载、客体启动、输出 42 与释放。分开记录哪一步失败。禁止改同 UID 或放宽 SELinux。

## 最近合并索引

按旧到新排列。下列为定位候选，不能根据提交标题直接归责。可用 `git show --stat <SHA>` 查看改动范围，使用 `git diff <旧SHA> <新SHA> -- <路径>` 只比对首个失败环节。无需切换本机工作区。

| 提交 | 影响及优先复查点 |
|---|---|
| 6c347a4、66f5711 | ARM64 Preview 准备和验收工具。区分 ARM64 主应用和额外 Ubuntu 资源。 |
| 018e959、9dcc39d、29ae99a | Chief 早期接线、任务内浏览卡、前后台轮询。页面能打开但展示停滞时看这里。 |
| 6ba520e、f5cc941 | Ubuntu 初始离线模块、APK 验包与残留目录处理。当时尚未启用。 |
| 5b680b0、96c9cd3、b1267fa | 插件与账号、浏览器交互和接管、前台权限模式、Ubuntu 可选接入。 |
| be9cd72、642a41e、49a52f6 | 浏览器局部更新与图标定位、订阅路由、Ubuntu 二期任务授权与多文件输入。 |
| 57a5ff5、49593a5 | 项目派发、导航、Ubuntu 三期镜像与插件资源。升级旧包时优先查构建输入。 |
| 68e7c09、20b46c5 | Harness 回执和工具编排、浏览器三期控件与等待。检查任务工具注册、页面刷新和预算。 |
| ec00996、17a3e70、68898b0 | Chief 自主调度、记忆与项目简报、复核和重启回传。先查纯文本，再查项目与结果汇报。 |

## 交接标准

每个问题一行，至少写明实际构建 SHA、设备 ABI、步骤编号、脱敏输入、最后成功点、首个失败点、错误码、复现次数和下一处代码入口。不可观察的内部状态标未知，不导出数据库、鉴权头、原始对话和日志。将设备失败、依赖阻塞、按设计不支持、仅静态推断分开。主聊能回话、工作模型能执行、浏览器能操作、Ubuntu 能启动分别判定。

优先上报第一个能稳定复现的 T 阶段失败。若 T 通过，独立上报 B。U1 不满足则留给 ARM64 设备验证。修复后按原样本复测，再做一条组合任务确认从派发、工具执行到主聊总结全程只完成一次。
