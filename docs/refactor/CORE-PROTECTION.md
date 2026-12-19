# mbot 核心功能保护清单（R1.3）

- 基线：feat/t-plugins @ 15b880f
- 目的：明确独立化重构不得退化的现有功能、对应代码/数据契约、依赖的历史或上游模块，以及五类模块的边界。
- 保护原则：以下条目在 R2–R6 中均为不可删除、不可静默改语义的红线；若需改名、搬目录或拆模块，必须先建立等价测试与双写/迁移验证。

## 1. 功能模块五类归档

### 1.1 已经废弃的 DSH 功能

| 功能 | 真实位置 | 证据与边界 | 处理 |
|---|---|---|---|
| 根目录 Java 原型 | app/、tests/、根 Gradle 文件、.github/workflows/android.yml | README.md:27-40 明确标记“早期独立 Java 原型（废弃）”；根 settings.gradle include ':app' 只构建它；产品工作流不依赖它 | 唯一 GREEN 可直接删除 |
| 旧 DSH/PRoot/Ubuntu rootfs 引擎 | dsh-go/runtime/{build-runtime.sh,lib,locks,patches,boot,direct,bridge,media,session-deletion,tests} 等 | 默认 BotEntry 走 minimax-bot-host；旧 runtime assets 缺失；CI 不引用；但 Kotlin DshService/RuntimeController/RuntimePlugin/LaunchStart 仍接线 | YELLOW；先断线后删 |
| 旧 DSH 安装引导/旧工作台默认流程 | ui/shell/root_gate.dart、ui/onboarding、ui/web、旧 ui/chat 页面 | main.dart:36-40 已把 home 设为 BotEntry/BunnyHome；app.dart:170 仍以 RootGate 兜底；旧 UI 仍静态编译 | YELLOW；不能整块删 |
| 手机操控 | 旧 phone Dart/UI + Android phone/ + strings | Manifest 已用 tools:node=remove 移除权限/组件，test_bot_manifest.py 锁定；README/AGENTS 目标不做；但 MainActivity 仍注册 PhonePlugin | YELLOW；属目标废弃，清理时同步许可证 |
| DSH Go 桌宠/宠物与部分旧社区/分享展示页 | lib/pets、ui/pets、Android pet/、assets/pets、assets/star、lib/forum、ui/community | 不在当前 BotEntry 核心路径；但被旧 RootGate/共享 UI 引用，且宠物/品牌素材受限（E） | 暂留 YELLOW，R4 再替换/归档 |

说明：旧 DSH 功能“产品目标上废弃”不等于“现在可安全删”。上面除根 Java 原型外全部存在编译、入口、资源、许可证或未来复用约束。

### 1.2 来源于 DSH Go、但仍被 mbot 使用的基础设施

| 模块 | 当前使用证据 | 保护要求 |
|---|---|---|
| 共享主题/通用 UI 与系统栏覆盖 | app.dart:17/21/84-94 使用旧 buildLightTheme/buildDarkTheme 与 DshUiAppAccent；bunny_home.dart:20 导入 ui/theme/app_theme.dart 的 dshSystemOverlay；bunny_files.dart 导入 typography | 可重写外观，不可在未拆分前删除；保留 PiPilot/DS Bot/DeepSeek 派生文件头和许可 |
| 设置/配置共享状态 | bunny_home.dart:17 导入 state/settings_state.dart，19 导入 ui_config/ui_config_state.dart；app.dart:126 uiThemeModeProvider | 需要同步改 UI/Bunny 依赖后再替换；旧 ui_config 的测试仍依赖 |
| 语音输入/ASR 桥 | bunny_home.dart 导入 ui/chat/voice/voice_bridge.dart；MainActivity 注册 VoicePlugin；RECORD_AUDIO | 与原生渠道一起保护；改名需要双端和权限回归 |
| Markdown/代码块渲染 | bunny_files.dart 使用 ui/chat/render/code_block.dart；bunny_markdown.dart 复用 markdown_math/math_syntax/table_syntax | 属于 Bunny 当前渲染质量的一部分；保留 MIT 声明 |
| 通知渠道桥 | bunny_notifications/bunny_schedules/bunny_home 导入 notify/notify_channel.dart；NotifyPlugin 注册 dsh/notify | 通知渠道名与系统设置属于兼容性，不能直接换；与 Bunny 通知逻辑一起拆 |
| 启动画面/启动主题 | main.dart:25 LaunchController.begin；bot_app/bunny_home 导入 launch_state；LaunchPlugin/LaunchScreen | 属于启动链；和旧 DSH LaunchStart 自动启动分开处理 |
| 国际化基础设施 | l10n/parts/*.arb → l10n_merge.py → l10n/gen；main/app/bot/bunny 全部使用 | 保留生成器入口；改文案必须走 ARB 输入与测试 |
| 网络/API 客户端 | 12 个 bot 文件导入 package:dsh_client；MiniMaxBotApi、McodePluginsApi 被 Bot/Bunny 使用；bot-host.yml 单独测试 | 可拆包、改名，不可在未迁移前删旧 package；保留 minimax_bot_api/mcode_plugins_api 及测试 |
| 原生文件/链接/分享/快捷方式/启动插件 | MainActivity 注册 Files/Links/Share/Shortcuts/Launch/Notify/Voice/WebFiles 等；bunny_files 与 dshgo 深度链接 | 按插件逐项做调用方清单；链接 scheme 与通知属于 C 类兼容 |
| 应用信息/语言/外观 | AppInfo.name = 'DSH Go'（state/app_info.dart:19），但 MaterialApp 在 botAppearance 时 title 使用 mbot/Bunny，Android label 为 MiniMax Bot/Bunny Preview | 品牌替换属于 R4；保留结构与测试 |

### 1.3 已经重新开发或深度改造的 mbot 功能

- Flutter：lib/bunny（28 文件、594,248 字节、15,730 行）与 lib/bot（19 文件、121,950 字节、3,224 行）是 mbot 自有产品层；packages/mbot_settings（21 个 lib 文件、9 个测试）是自有设置模块。
- Android/原生：bot/ 12 文件 93,998 字节、runtime/ 48 文件 389,830 字节、isolation/ 34 文件 197,076 字节、model/ 8 文件 52,680 字节，以及 NativeRuntimePublication、EmbeddedBotNode、NativeSqliteBackupBindings、BotProviderStore 等，是独立 UID/原生模型/双库持久化核心。
- Node：dsh-go/runtime/minimax-bot-host（119 文件、1,397,531 字节）中的 bunny-*、runtime-*、provider-broker、model-*、native-*、workspace 等，是在官方 runtime 之上新增或改造的 mbot 适配层。
- 构建：dsh-go/tooling/mobile-runtime-bundle 与 android-node-probe、model-sdk-probe、runtime-host-probe、android-broker-probe 是把官方 Node/ICU/SQLite/JNI 组合成可交付运行时的工具链。
- 数据：bunny 相关表（bunny_workbench、bunny_reviews、bunny_task_runtime、bunny_task_inputs、bunny_task_requests、bunny_task_events、bunny_task_order、bunny_mobile_notes、bunny_context_summaries、bunny_context_notes、bunny_context_generations、preview_trash 等，见 docs/HANDOFF.md）及双库布局是深度改造资产。

### 1.4 官方 MiniMax Code 及社区上游模块

| 来源/模块 | 位置与版本 | 约束 |
|---|---|---|
| 官方 MiniMax Code 运行时 pin | dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs；commit 97818b2890b4acae1c6bd1200a226ff506680628；tree 5d79407ffcd54715567b49e0fac46c8ccc6e2ec8；MIT | 不得升级/改摘要；CI upstream-runtime-pin job checkout mcode-webui/minimax-code 校验 |
| Bunny Preview 官方素材 pin | prepare-product.py PREVIEW_PIN=787f87af8420e55fb7f3c51e254db696e6eb3ab2；bunny-preview.mjs 与 preview 包名 | 与产品 pin 分开；仅 x64 debug 使用，不得合并成一个 pin |
| vendored MiniMax Bot | dsh-go/runtime/vendor/minimax-bot（93 文件、2,690,262 字节，MIT，LICENSE 在包内） | 快照尽量不变，适配写在外层；APK 保留 MIT 许可与资源通知 |
| 官方插件协议客户端/市场源 | dsh_client/lib/src/mcode_plugins_api.dart；sdk/plugin-kit（MIT）；market；assets/skills/dsh-go-plugin | 官方 WebUI protocol pin 与 SDK/市场不能当历史残留删；见 1.5 |
| 社区派生代码 | PiPilot（MIT）、DeepSeek Harness（MIT）、DS Bot（Apache-2.0）、ds-harness-remote（MIT）、DSHA（MIT）、Phase（作者许可）、discourse_*、Phosphor、Material Icons、JetBrains Mono、WebRTC 等 | 逐文件头与 THIRD_PARTY_NOTICES、third_party_licenses.dart 保留；不得去除版权声明 |

### 1.5 尚未接通但后续有明确用途的功能

| 功能 | 现有基础设施 | 现状与保护理由 |
|---|---|---|
| 官方插件市场/安装与启用 | bot_plugins.dart（BotPluginsPort）、bot_settings_hub.dart、McodePluginsApi、mbot_settings 的 MbotPluginSettingsPage、ui/plugins、sdk/plugin-kit、market | docs/handoff/NEXT-AGENT.md:96：BotPluginsPort api=null/canMutate=false，McodePluginsApi 与 UI 已在库；需可信插件端点与 Android 兼容策略；官方 deliveryTargets 只有 desktop/cloud，不伪造 android。不能删 SDK/market/API/UI |
| OAuth/账号登录与浏览器授权 | lib/state/account_api.dart、account_state.dart、ui/account、旧 Web 端 PKCE/回调流程 | bot_usage.dart:14 明确 native API providers 无 MiniMax OAuth account lease；OAuth 属后续可复用基础设施；保留但不要声称当前 Bot 已接通 |
| Sub-Agent/Agent Teams | state/agents_state.dart（subagent lineage、agentTeam 投影）、ui/agents、dsh_client 的 agents/dsh_go API | 旧 DSH Host 功能，本机多 Bot/多 Agent 目标可能复用；未接 BotEntry，但不得删 |
| DSH Remote/远程控制 | packages/dsh_remote、lib/remote/relay、ssh、lib/ui/remote、hosts_state | RootGate 静态可达，BotEntry 未接通；AGENTS 明确提到不要误删远程控制基础设施；保留 YELLOW + BLUE |
| 旧 DSH Bot/群聊能力 | ui/bots、bots_state.dart、dsbot_api.dart、ui/chat/dsh_ui 等 | 与当前 lib/bot 不同；项目目标含本机多 Bot；保留观察，YELLOW/GRAY |
| MiniApp/插件其他形态 | runtime/vendor/minimax-bot/miniapp、ui/plugins、sdk/plugin-kit | AGENTS 说 Mini App 暂不适配，但不是可删证据；保留上游快照与协议资产 |

## 2. 必须完整保留的功能清单

| 编号 | 功能 | 代码/资源保护点（关键证据） | 依赖的历史/上游模块 | 最小回归验证 |
|---|---|---|---|---|
| 1 | Bunny 主聊天界面 | lib/bunny/bunny_home.dart（3,025 行，BunnyClient 通过 minimax/bot-runtime start/descriptor/status 连接）；bunny_theme.dart、bunny_art.dart、bunny_queue.dart、bunny_attachments.dart、bunny_model_sheet.dart；main.dart:38 BUNNY_PREVIEW 分支 | Flutter、Riverpod、mbot_settings、dsh_client(MiniMaxBotApi)、notify_channel、launch_state、ui/theme、voice_bridge、ui_config_state | flutter test test/bots/bunny_home_test.dart、bunny_home_state_test.dart、bunny_redesign_test.dart；真机/Preview 主聊连续对话、取消、重试、引用、附件、语音、模型切换 |
| 2 | 官方 MiniMax Code 运行时相关模块 | runtime/minimax-bot-host（119 文件）；runtime/vendor/minimax-bot（93 文件）；upstream-runtime-pin.mjs / upstream-runtime-pin-check.mjs；runtime-bundle-entry.mjs、runtime-host-session.mjs、service.mjs、runtime-build-plugin.mjs；tooling/mobile-runtime-bundle/build.mjs、prepare-product.py | 官方 MiniMax Code pin 97818b2（Preview 787f87af）、esbuild 0.28.2、Photon 0.3.4、official gateway/agent-gateway | bot-host.yml 全部 node --test、upstream pin job、runtime-bundle/restricted-service/runtime-host-session、mobile bundle test、test-bunny-preview.py（Linux Preview）；不得改 pin/摘要 |
| 3 | 自定义模型供应商及四协议接入 | BotProviderStore.kt:24-27（anthropic-messages、openai-completions、openai-responses、google-generative-ai）；NativeProvider.kt、NativeModelBroker.kt、ProviderStream.kt；mbot_settings 的 MbotProviderSettingsPage；bunny/bunny_model_sheet.dart；bot/bot_providers.dart | DSH Go provider/settings 壳、dsh_client（部分旧 providers API）、Kotlin Keystore/SharedPreferences | bot-settings.yml 的 bot_provider/bot_usage/bot_settings_hub 测试；native-model-broker.yml 的 model-sdk-probe 四协议流；设备保存/切换/删除供应商与 Key 隔离 |
| 4 | Android 独立 UID 运行架构 | AndroidManifest.xml:221-222 IsolatedBotService isolatedProcess=true、:mbot_runtime；BotRuntimeService（216-220）；BotRuntimeManager/Coordinator/Execution；IsolatedBotService.kt；EmbeddedBotNode；NativeRuntimePublication；RuntimeDatabaseFiles；proguard-rules.pro keep 规则 | Android Binder/JNI、native-node/native-sqlite、libmbot_node_runtime.so、libmbot_sqlite_backup.so、libmbot_runtime_files | bot-host.yml 的 isolation/probe 测试、android-node-probe 与 native-model-broker CI、test_scope、设备启动到 bot_ready、杀进程/重启后恢复；不得改回主进程或 useLegacyPackaging=true |
| 5 | 原生凭据与模型通道 | BotProviderStore.kt（minimax_bot_provider、providers_v2、provider_key_/provider_iv_、alias mbot_provider_v2_$id、AAD mbot-provider-v2:$id）；BotSettingsStore 迁移；NativeModelBroker/NativeModelChannels/NativeModelRequestHost/ProviderStream；RuntimeDescriptorPayload 可选 broker URL/token；key 不进入 descriptor/env/log | DSH Go 原生存储/安全壳、Keystore、Conscrypt/BouncyCastle/OkHttp | native-model-broker.yml 全流程、test_scope 备份排除、Kotlin ProviderStorageTest/ExternalStorageBoundaryTest（androidTest）；设备真实模型前先离线验证凭据不落盘/不日志 |
| 6 | B4 长期记忆 | lib/bunny/bunny_notes.dart（memory/ledger 两分区，各限 12 条，默认关闭记忆，版本保护）；runtime/minimax-bot-host/bunny-notes.mjs；主库 bunny_mobile_notes；docs/HANDOFF.md:88-96；bunny_notes_test.dart | 官方 runtime 的会话/工具/审批、mbot_settings、SharedPreferences/主库 | node --test bunny-notes.test.mjs；flutter test test/bots/bunny_notes_test.dart；Preview 端到端 remember/work_ledger 审批、关闭记忆、版本冲突、重启保留 |
| 7 | MMX 工具及相关能力 | lib/bunny/bunny_mmx.dart（mmxState/mmxMic/mmxApprove/mmxPoll/mmxVerify/mmxSave/mmxDelete）；Android bot/BunnyMmx.kt 与 model/Mmx.kt、model/BunnyModelMedia.kt、model/BunnyWeb.kt；bunny_mmx_test.dart；docs/HANDOFF.md:98-110 | MiniMax 官方 API（MiniMax-AI/cli@95de8fee 子集）、原生 MethodChannel、供应商凭据 | node host 的 test-bunny-tools/model-media/model-budget；flutter test bunny_mmx_test.dart；设备真实 MMX 媒体/搜索/余额验证；确认不调用 CLI 二进制/不嵌套 run_code |
| 8 | 历史聊天搜索与原文回溯 | lib/bunny/bunny_history.dart:63-107（recall read/preview 打开来源）、169-186 list、233 preview；bunny-actions 的 conversation_search/conversation_read；runtime/minimax-bot-host/bunny-history.mjs；bunny_history_test.dart；HANDOFF.md:72-74 | 主库 SQLite、官方 session/queue、主聊模型工具、认证 Preview | node bunny-history.test；flutter bunny_history_test；设备全局/当前会话搜索、关键词/日期/角色/附件过滤、来源查看、失效提示、只读边界（不读附件正文/思考/工具输出/审批参数） |
| 9 | 选择性历史清理 | bunny_history.dart 勾选/确认/clearPreview/clearHistory；HANDOFF.md:35、76-80；Node recall clear 逻辑与 bunny_context_generations；bunny_context-compaction/store | 主库 SQLite、上下文摘要、附件引用计数、任务/审批状态 | node bunny-context/recall 测试；flutter bunny_history_test；Preview 清理确认票据绑定、并发/活动任务锁定、保留资料空间原件/B4 记忆/工作账本、不误删其他会话 |
| 10 | 后台任务及任务多轮会话 | bunny_tasks.dart（BunnyTaskModel、queued/running/waiting/review/archived）、bunny_task_detail.dart、bunny_task_sidebar.dart、bunny_task_activity.dart、bunny_timeline.dart；Node bunny-assignments.mjs、bunny-task-scheduler.mjs、bunny-text-executor.mjs、bunny-task-events.mjs、bunny-task-reports.mjs；HANDOFF.md:328-334；22 个 bunny 测试 | 官方 Assignment/SessionRecordService/queue/ingress、主库双库、原生 4 流通道、审批与权限端口 | bot-host.yml bunny host tests、test-bunny-assignment.py、test-bunny-preview.py、flutter bunny_tasks/task 相关测试；设备多轮任务、主聊与任务并行、取消/恢复/重开不重放 |
| 11 | 思考和工具调用详情 | bunny_task_detail.dart、bunny_task_activity.dart、bunny_timeline.dart；bunny_task_scope/详情面板；HANDOFF.md:29；thinking.summary 事件与 liveThinking 快照 | 官方 runtime 事件投影、主库 bunny_task_events、Markdown 渲染 | node bunny-task-events 测试；flutter bunny_timeline/task 相关测试；Preview 详情页过程分组、思考摘要、工具输入/输出/错误、截断标记、无可见思考不补写 |
| 12 | 消息排队、排序、插话、撤回 | bunny_queue.dart:61/121-131/173（move/cancel/edit）；bunny_home.dart:1374-1380 stop；HANDOFF.md:23-27；Node bunny-task-scheduler.mjs 的 task/stop?（POST /bunny/task/stop）与 bunny_task_order | 官方 queue/ingress、主库 bunny_task_order、附件授权释放 | node bunny-task-scheduler/queue 测试；flutter bunny_tasks/queue 测试；Preview 拖柄排序、引导插话、立即发送、编辑撤回、停止本轮、过期 version_conflict、队列去重 |
| 13 | 权限确认与用户问答 | bunny_ask_card.dart；bunny_tasks.dart 的 BunnyTaskRequest ask/permission（permissionAction/Risk/ExpiresAt）；bunny_task_controls.dart；bunny_settings.dart:14-44 三档权限模式；Node permissionStore/ask 请求与 judge | 官方 permission/ask schema、原生文件授权、主聊/任务审批卡 | node test-bunny-preview/ask/permission/permission-decisions；flutter bunny_ask_card/tasks/settings 测试；设备审批/拒绝/超时/过期/重复 claim、主聊回答不越权 |
| 14 | 分类后台通知与点击定位 | bunny_notifications.dart:66-81/159-173；Android BunnyNotifications/BunnyNoticePreferences/NotifyPlugin/ChatNotifier；SharedPreferences bunny_notice_categories；HANDOFF.md:39-41；notify_channel.dart | 旧 DSH 通知渠道桥（dsh/notify）、系统通知权限/渠道、BotRuntimeService 轮询、Preview locate | Kotlin 通知账本 JVM 测试（仓库记录 6/6）；flutter bunny_notifications_test；设备分类开关、关闭撤回、权限拒绝跳转、点击按 message/report/request ID 定位、失效提示、通知不直接批准 |
| 15 | 独立设置页 | lib/bunny/bunny_settings.dart（模型/ASR Key/权限/归档/清理/MMX）；lib/bot/bot_settings_hub.dart；packages/mbot_settings/lib/*（provider/settings_groups/plugin_port/schedule_port/notification_prefs/usage_quota）；bot_settings_hub.dart:73-74 | mbot_settings、ui_config 状态、SharedPreferences、原生 BotSettingsPlugin/MbotSystemSettingsPlugin | bot-settings.yml 的 mbot_settings flutter test/dart analyze 与 dsh-go/app 关键页面测试；设备设置页进入/保存/迁移/深色/窄屏 |
| 16 | 模型快选和自动归档 | bunny_model_sheet.dart:108-166（模型/effort/context window）；bunny_task_sidebar.dart:50-57/95（_archiveDays 默认 7，bunny_archive_days）；bunny_settings.dart:100-109；HANDOFF.md:33 | mbot_settings、供应商模型目录投影、主库任务状态、SharedPreferences | flutter bunny_model_budget/model_media/tasks 测试；设备顶部 Bunny › 模型快选、思考强度、上下文显示、7/0/1/3/7/14/30/60/90 天归档不影响运行 |
| 17 | 资料空间及文件管理 | bunny_files.dart（73,133 字节）、bunny_local_files.dart、bunny_file_actions.dart、bunny_attachments.dart；Android bot/BunnyFileUploadPlugin/BunnyLocalFilesPlugin、nativefiles/nativemedia、isolation/BunnyLocalFileHost/Registry | 旧 DSH 文件/媒体插件壳、SAF/MediaStore、主库双库、官方 ArtifactLibraryService、Bunny 文件协议 | flutter bunny_files/local_files/attachments/artifact_navigation/delivery 测试；node bunny workbench/files 测试；设备资料空间浏览/搜索/筛选/复制地址/大文件分块/导出/打开 |
| 18 | 多选分享、回收站与恢复 | bunny_files.dart 多选/分享；bunny_trash.dart:27/43-61/163-172；HANDOFF.md:45/66-68；主库 preview_trash/trash_files/trash_folders | 主库 SQLite、FileProvider/SharePlugin、官方文件协议、版本校验 | flutter bunny_files/trash 测试；Preview 多选分享、移入回收站、还原重名加序号、空目录/冲突回滚、永久删除确认、旧指令拒绝 |
| 19 | 事项空间 Space | bunny_spaces.dart（列表/编辑/选择/任务与文件；settings/autoReview）；runtime/minimax-bot-host/bunny-workbench.mjs、bunny-preview.mjs；主库 bunny_workbench；HANDOFF.md:6 | 官方 Workline/Assignment、主库、主聊请求上下文 | node bunny-workbench/assignment 测试；flutter bunny_spaces_test；Preview 新建/编辑/切换事项、主聊派生摘要丢弃、任务保留 Workline、跨 Space 历史隔离（HANDOFF:595） |
| 20 | 1–4 个并行任务调度 | bunny_spaces.dart:222-239（slots 1-4、autoReview）；bunny_tasks.dart 状态；Node bunny-task-scheduler.mjs（单任务串行、共享运行槽）、mobile runtime 4 原生流通道；HANDOFF.md:7 | 官方 queue/assignment、Node Promise 串行控制、原生模型流通道 | node bunny-task-scheduler/concurrency 测试；flutter bunny_spaces/tasks 测试；Preview 同时 2 任务/逆序完成、调到 1–4 不打断已有、审批/问答不占槽、4 通道竞争 |
| 21 | 独立结果复核 | bunny_spaces.dart:253-314（BunnyReviewPanel/review，POST review 绑定 sessionId/turnId）；runtime/minimax-bot-host/runtime-native-review.mjs；主库 bunny_reviews；HANDOFF.md:8-9 | 主聊模型（无工具请求）、任务事件/交付文本、主库版本绑定、不调用第一方假回答 | node runtime-native-review 测试；flutter bunny_spaces_test；Preview 手动/自动复核、输入范围、截断证据不判通过、版本变化丢弃旧结论、失败重试、清理历史同步移除 |
| 22 | 定时任务 | bunny_schedules.dart（focus/show/权限/时区）；runtime/minimax-bot-host/bunny-schedules.mjs、bunny-task-scheduler.mjs；bot_schedules.dart、bot_schedule_notifications.dart、Android 定时通知；HANDOFF.md:135-147 | 官方 scheduled/计划 ID/requestId、主库本地来源表、NotifyPlugin、BunnyNotifications | node bunny-schedules/task-scheduler 测试；flutter bunny_schedules/schedule_notifications 测试；Preview 创建/改期/暂停/删除、超时核对、重复 requestId、通知定位、设备权限 |
| 23 | SQLite 双库及压缩机制 | RuntimeDatabaseLayout.kt（PRIMARY/primary+bunny）；RuntimeDatabaseFiles.kt:88-115（v2/sqlite/runtime-state.sqlite 与 bunny/data/bunny.sqlite 各 4 文件族）；mobile-runtime-entry.mjs:9-32（4/8 FD、state.db/bunny.db）；runtime-sqlite-*、bunny-store-session.mjs；上下文压缩见 bunny-context-compaction.mjs（每会话摘要压缩） | 官方双库 table/queue 事务、native sqlite addon、NativeRuntimePublication lease、备份 worker | bot-host.yml 的 runtime-sqlite-binding/runtime-sqlite-fs/runtime-snapshot/sqlite-backup/snapshot-stages、bunny-context-compaction/concurrency、test-bunny-store；设备重启后双库恢复、压缩后原文不丢、FD 顺序不变 |
| 24 | 上下文管理 | runtime/minimax-bot-host/bunny-context-budget.mjs（planRequest/系统/工具/输出预留/1 MiB 硬上限）、bunny-context-compaction.mjs（单飞摘要、CAS/version、超时/abort/硬上限）、bunny-context-store.mjs（bunny_context_summaries/notes）；HANDOFF.md:369/375 | 官方 history/usage 锚点、主库双库、四协议请求格式 | node bunny-context-budget/compaction/concurrency/test-bunny-context；Preview 长会话压缩、并发/取消/超时/重启一致性、上下文窗口过小错误、不静默丢最后回合、不删原文 |
| 25 | 附件、文件授权及安全隔离 | bunny_attachments.dart、bunny_local_files.dart、bunny_file_actions.dart；Android bot/BunnyFileUploadPlugin/BunnyLocalFilesPlugin、isolation/BunnyLocalFileHost/BunnyLocalFileRegistry/BunnyLocalFileBounds、RuntimeFileCommitHost、RuntimeDescriptor、NativeRuntimePublication；HANDOFF.md:165-175/415 | SAF/MediaStore、native 文件租约/Binder、独立 UID、官方附件协议 | flutter bunny_attachments/local_files/authorized-files/context-safety；node local-files/authorized-files；android-node-probe 文件授权测试；设备进程换代旧句柄失效、排队期不可读、附件授权释放、1 MiB/文件大小边界 |
| 26 | 所有当前有效的测试和构建工具 | .github/workflows 的 9 个产品工作流（bot-host、bot-scope、bot-settings、docs-links、native-model-broker、android-node-probe、android-node-source、android-node-arm64-source、android-broker-device）；tooling/mobile-runtime-bundle、android-node-probe、model-sdk-probe、runtime-host-probe、android-broker-probe；app/test/bots 22 个 bunny 测试；packages/mbot_settings/test；packages/mbot-workspace-guard/test；tooling/docs-links；tooling/refactor-audit/inventory.py | 全部上游/原生/Flutter 构建链 | 每次重构提交按影响面执行对应测试；记录实际执行环境和失败；不得删测试/跳过校验或改 pin 换绿 |

---

## 3. 保护红线摘要

1. 默认入口 **BotEntry()** 与 **BunnyHome()** 两条界面链都必须可编译、可测试；不能只保留 BotEntry 而误删 Bunny 直接依赖的旧主题、状态、通知、语音、文件与设置桥接。
2. 官方 runtime 的两套 pin（产品 97818b2、Bunny Preview 787f87af）与其许可证、摘要、校验脚本均为红线；任何目录迁移后必须重新证明 pin 校验仍通过。
3. Android isolatedProcess 独立 UID、双 SQLite 文件族与 FD 契约、Keystore 加密凭证、RuntimeDescriptor broker token、ProGuard/JNI 类名保持规则都是数据与安全红线，不与普通目录迁移混合。
4. 26 项功能对应的测试、golden、CI 工作流、构建工具和许可资产在独立化过程中不得静默删除或跳过；无法执行的验证必须明确记录为“未运行”，不能写成通过。
5. 尚未接通的官方插件市场/OAuth/Sub-Agent/DSH Remote 属于“保留待接”，不得按当前未调用判为废弃。
