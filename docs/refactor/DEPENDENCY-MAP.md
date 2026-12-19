# mbot 实际依赖地图（R1.2）

- 基线：feat/t-plugins @ 15b880f
- 目标：从产品真实入口追踪 Flutter、Android、Kotlin、JNI、Node.js、Python、生成器、CI、测试和资源引用，判断各历史模块是已废弃、仍复用、需重写还是后续复用。
- 判定原则：不能仅凭文件名、目录名或“默认入口未调用”判断废弃；必须同时看静态导入、进程/渠道、Manifest、Gradle/CMake、构建脚本、CI 与测试引用。

## 1. 真实入口与静态闭包

### 1.1 Flutter 入口链

1. dsh-go/app/lib/main.dart:18-40：
   - main() → runWithFrameProbe(_startApp)；
   - 启动时加载 AppLanguageController.load()、LaunchController.begin()，注册 registerThirdPartyLicenses() 与 registerFontLicenses()；
   - runApp(ProviderScope(child: DshApp(home: bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry(), botAppearance: true)))。
2. 普通构建默认进入 BotEntry（官方 Bot 界面）；只有 --dart-define=BUNNY_PREVIEW=true（Gradle 仅在 x64 debug 下允许，dsh-go/app/android/app/build.gradle.kts:20-23、142）才进入 BunnyHome。
3. dsh-go/app/lib/app.dart:25-30 的 DshApp 接收可选 home；170 行仍为 home: widget.home ?? const RootGate()。main.dart 传入了 BotEntry/BunnyHome，所以 RootGate 不是当前默认分支，但它仍在 app.dart 的静态导入中，且 app.dart:57-68 初始化旧 tileStyleProvider、usageStatsProvider、starPrompt、RefreshRateService，84-94 行仍构造旧 buildLightTheme/buildDarkTheme，139-171 行仍使用 DshUiAppAccent、旧主题、旧壁纸 accent。
4. dsh-go/app/lib/ui/shell/root_gate.dart:1-24 仍导入旧 onboarding、remote、web、hosts_state、notify_state、runtime_bridge、runtime_state 等，是旧 DSH 工作台/安装引导的总门控。
5. 因此“默认入口换成 BotEntry”不等于旧 DSH UI 已完全退出编译；只说明默认运行时路径不再经过 RootGate。

### 1.2 Flutter 静态导入闭包（只分析 dsh-go/app/lib 内）

- lib 下共 813 个 Dart 文件；从 main.dart 出发静态可达 798 个，不可达 15 个。
- bot_app.dart 的静态闭包只有 26 个文件；bunny_home.dart 的静态闭包为 769 个文件，说明 Bunny 虽然自成一套 UI，却通过 shared state/theme/notify/voice 间接带入大量旧代码。
- 15 个静态不可达文件（不等于可删除）：

    bot/bot_settings.dart
    dev/minimax_bot_main.dart
    dev/pet_actions_probe_main.dart
    dev/pet_probe_support.dart
    dev/remote_p2p_probe_main.dart
    dev/runtime_probe_main.dart
    dev/seams_e2e_main.dart
    state/plugin_config/plugin_config_memory.dart
    ui/bots/drawer_row.dart
    ui/common/glass_pill.dart
    ui/plugins/islands/islands.dart
    ui_config/ui_config.dart
    ui_config/ui_config_labels.dart
    ui_config/widgets/from_ui_json_badge.dart
    ui_config/widgets/ui_config_status.dart

  其中 minimax_bot_main.dart 被 .github/workflows/bot-settings.yml 的 flutter analyze 明确点名；多个文件被测试直接 import；其余需逐项做反射/动态调用/生成物确认，不能据此标 GREEN。

### 1.3 Android 原生入口

- dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt:40-75 在 provideFlutterEngine 里手动注册 28 个插件，既有新 Bot 插件，也有旧 DSH 插件：
  BotSettings、BunnyFileUpload、BunnyLocalFiles、MbotSystemSettings、Runtime、Phone、Notify、Files、Links、Update、Voice、Share、Shortcuts、Diagnostics、Media、LauncherIcon、DynamicColor、Performance、PetOverlay、Islands、NativeMedia、NativeFiles、BotRuntime、WebFiles、Launch、LaunchClip、PictureShortcut、Usage。
- MainActivity.kt:87-98 的 onCreate 仍调用 LaunchStart.onActivityCreate(this)（旧 DSH 自动启动）与 LaunchScreen.onActivityCreate；shouldDestroyEngineWithHost() 返回 false（77 行），engine 常驻进程。
- AndroidManifest.xml:216-230 同时声明 BotRuntimeService（新）、IsolatedBotService（isolatedProcess=true、:mbot_runtime）与 DshService（旧 DSH specialUse foreground service）；后者仍能出现在合并清单中。
- 28 个插件的渠道名并不全是新产品渠道；旧插件如 RuntimePlugin 注册 dsh/runtime 与 dsh/runtime/events，PhonePlugin 注册手机操控渠道，而新 Bot 使用 minimax/bot-runtime、minimax/bot-settings、minimax/bunny-files、minimax/bunny-local-files、mbot/system-settings。

## 2. R1.2 逐模块审计

### 2.1 DSH 原版聊天界面与旧工作台

- 位置与规模：dsh-go/app/lib/ui/chat 114 文件 1,751,607 字节（约 1.75 MB）；另有 ui/shell 28 文件 284,870 字节、ui/onboarding 12 文件 106,143 字节、ui/web 11 文件 98,031 字节、ui/engine 5 文件 46,018 字节、ui/engine_settings 17 文件 217,669 字节、ui/remote 9 文件 104,873 字节、ui/settings 33 文件 335,696 字节、ui/bots 29 文件 227,432 字节、ui/plugins 49 文件 420,791 字节。
- 调用链：main.dart 不直接把 RootGate 作为 home；但 app.dart:170 保留兜底，app.dart 静态导入 root_gate.dart；root_gate.dart 再导入 onboarding、hosts_state、notify_state、runtime_state、web/mode_home 等旧页面。Bunny 直接复用 ui/chat 的语音桥、代码块/数学/表格渲染，以及 ui/theme。
- 影响：不能整块删除 ui/chat 或 ui/shell；可先把旧 RootGate 从 app.dart 的可达路径拆出，再按“共享组件/旧页面”拆清单。原版聊天页面、旧安装引导、旧远程页、旧 Web 页面按 YELLOW 记录。
- 判定：旧默认工作台功能已被 BotEntry 旁路，但静态依赖和共享组件仍在；YELLOW，不 GREEN。

### 2.2 DeepSeek Harness 引擎（旧 DSH 引擎）

- 旧引擎运行时：dsh-go/runtime/{build-runtime.sh,lib,locks,patches,boot,direct,bridge,media,session-deletion,tests,test-host.sh}，合计 222 文件 2,107,846 字节。
- 旧引擎 Android 接线：RuntimeController.kt:51-53 懒加载 RuntimeManifest/RuntimeInstaller 并持有 DshProcess；RuntimeController.kt:189-353 做 unpack、GuestSetup、DshProcess.start、direct launch、safe mode；RuntimePlugin.kt:41-42 注册 dsh/runtime 与 dsh/runtime/events；DshService 在 AndroidManifest.xml:223-230 声明；LaunchStart.kt:55-78 根据 FlutterSharedPreferences 决定是否启动旧 RuntimeController。
- 当前仓库缺资产：dsh-go/app/assets/runtime 目录不存在，仓库也没有 rootfs 压缩包、proot/talloc/android-shmem 二进制；旧 runtime/build-runtime.sh:17-21 描述的输出 assets/runtime/rootfs-<abi>.tar.xz 与 jniLibs/libproot 等需要单独构建，当前未在跟踪文件中。
- 当前产品引擎：新链是 BotRuntimePlugin（minimax/bot-runtime）→ BotRuntimeService → IsolatedBotService → EmbeddedBotNode/libmbot_node_runtime.so → runtime/minimax-bot-host/mobile-runtime-entry.mjs → @mbot/compiled-host → 官方 MiniMax Code pin 97818b2 / minimax-bot。它不使用旧 DSH 引擎、PRoot、Ubuntu 或 runtime/bridge。
- CI 证据：.github/workflows/bot-host.yml 的 working-directory 与命令只覆盖 runtime/minimax-bot-host、runtime/vendor/minimax-bot、runtime/native-*、tooling/mobile-runtime-bundle、android-node-probe 等；未运行 runtime/build-runtime.sh、runtime/test-host.sh、direct/run-tests.sh 或 bridge 测试。
- 影响：产品 APK 的默认 Bot 流程不依赖旧 DSH 引擎；但 MainActivity/Manifest/LaunchStart/RootGate 仍带旧代码，直接删除会出现编译错误或旧兜底失效。
- 判定：目标功能已废弃、代码待解耦；YELLOW。旧引擎涉及的第三方组件通知（Ubuntu/Node/CPython/pnpm/DSH 等）仍列在 THIRD_PARTY_NOTICES.md，清理时需单独审查，不自行改许可证。

### 2.3 DSH Bot（旧 ui/bots 与 dsbot_api）

- 位置：dsh-go/app/lib/ui/bots 29 文件 227,432 字节；dsh-go/app/lib/state/bots_state.dart 39,075 字节；dsh-go/packages/dsh_client/lib/src/dsbot_api.dart 及测试。
- 证据：bots_state.dart:1-3 注释说明它是活动主机上的 DS Bot 插件（ds-bot 包）状态；ui/bots 各页只经 old drawer/features/all_features/notify_state/phone_turn_end 等旧 DSH 入口引用；BotEntry 的 bot_app.dart 与新 bot/* 不包括 ui/bots。
- 与 mbot 官方 Bot 的区别：dsh-go/app/lib/bot 的 BotHome/BotEntry 是当前官方 MiniMax Bot 界面（19 文件 3,224 行）；旧 ui/bots 是 DSH Host 上 ds-bot 插件的群聊/机器人页面，不能混为同一模块。
- 影响：默认入口不加载旧 DSH Bot；但项目目标含“本机多 Bot”，旧群聊/机器人基础设施可能被后续复用。
- 判定：当前不接通，保留观察；YELLOW/GRAY，不删除。

### 2.4 DSH Remote

- 位置：dsh-go/packages/dsh_remote（55 文件 518,762 字节，MIT）；dsh-go/app/lib/remote（13 文件 103,609 字节：relay、ssh、link_status、network_watch、secret_store）；dsh-go/app/lib/ui/remote 9 文件 104,873 字节；dsh-go/app/lib/state/hosts_state.dart 22,040 字节。
- 引用证据：hosts_state.dart:9-23 导入 remote/link_status、relay/dsh_remote_backend、relay/relay_backend、webrtc_peer、secret_store、ssh；379 行创建 DshRemoteRelayBackend；root_gate.dart:15 导入 hosts_state，22 行导入 remote_screen。bunny_settings.dart 只直接导入 remote/secret_store.dart（凭据存储），不等于使用远程传输。
- CI/测试：dsh-go/app/test/remote 有 relay_backend_test、remote_network_route_test、traffic fake host 等；package dsh_remote 自身有测试，未在 bot-host.yml 中统一执行 dsh_remote 测试，但 app test/分析与现有 CI 并未删除该依赖。
- 影响：默认 BotEntry 不连接远程 Host；但 DSH Remote 是“远程控制”后续可能复用的既有基础设施，MIT 来源声明（THIRD_PARTY_NOTICES、third_party_licenses.dart）必须保留。
- 判定：当前未接通、保留复用；YELLOW + BLUE。

### 2.5 PiPilot 派生代码

- 来源证据：dsh-go/THIRD_PARTY_NOTICES.md:55-60 记载 PiPilot（MIT，Copyright (c) 2026 CikeSeven），dsh-go/app/lib/ui/common/third_party_licenses.dart:20/75-78 注册 PiPilot 许可并说明派生文件。
- 文件头证据：dsh-go/app/lib/ui/chat/chat_header.dart、chat_list.dart、chat_screen.dart、composer.dart、model_sheet.dart、render/ansi_text.dart、render/code_block.dart、render/diff_view.dart、render/markdown_body.dart、widgets/approval_card.dart、assistant_message.dart、question_card.dart、thinking_pill.dart、tool_row.dart、user_bubble.dart，以及 ui/common 下 app_sheet、glass_pill、overscroll_forwarder、sheet_navigator、status_dot、streaming_cursor、tool_glyph、typing_indicator 等文件头均注明 Portions derived from PiPilot。
- 当前使用：Bunny 的 bunny_files.dart 直接导入 ui/chat/render/code_block.dart，bunny_markdown.dart 导入 markdown_math/math_syntax/table_syntax，ui/common 的通用组件仍在编译；这些 PiPilot 派生文件不能因旧聊天界面看起来废弃而删除文件头或迁移丢失版权声明。
- 判定：保留版权/来源声明；代码按实际引用决定去留；BLUE。

### 2.6 PRoot、Ubuntu/rootfs 与旧 Shell 执行链

- runtime/build-runtime.sh:2-21：明确写的是 Ubuntu Base + Node.js + DeepSeek Harness，经 Termux proot 运行；输出 assets/runtime/rootfs-<abi>.tar.xz、jniLibs/<abi>/lib{proot,proot-loader,talloc,android-shmem}.so。
- runtime/locks：固定 Ubuntu、proot、talloc、android-shmem、DSH npm lock；runtime/patches：DSH 版本补丁与 pins.json；runtime/direct：direct launch；runtime/bridge/dsh-go-bridge：旧 DSH web 的 HTTP 桥 /dsh-go/v1/*；runtime/boot、media、session-deletion：旧引导、媒体、会话删除扩展；runtime/tests：旧 host 集成测试。
- Android 侧：RuntimeController.kt:158-168 读取 manifest.directEngine，189-353 解包、GuestSetup、DshProcess；RuntimeManifest.load 需要 assets/runtime/manifest.json；当前该目录缺失。旧运行时客户端还在 app/lib/runtime/runtime_bridge.dart、runtime_state.dart、state/engine_control.dart 等，只被 RootGate/旧页面调用。
- 判定：功能上产品已不走这条链；代码上仍被编译与声明，assets 未打入；YELLOW，必须先拆 Kotlin/Dart/Manifest 接线。旧第三方许可证声明保留到清理审查完成（BLUE）。

### 2.7 旧插件管理系统与插件市场/SDK

- 旧系统位置：dsh-go/app/lib/ui/plugins 49 文件 420,791 字节；state/plugins_state.dart 65,555 字节；state/plugin_config 5 文件 75,266 字节；state/plugin_reload.dart、plugin_load_status.dart；ui_config/ui_skill.dart；lib/plugins/native 9 文件 103,406 字节、lib/plugins/seams 11 文件 68,836 字节；links/plugin_links.dart、share_code/plugin_share.dart。
- 调用链：root_gate/旧 drawer/设置/分享码等旧页面使用 plugins_state 与插件页；default BotEntry 不直接进入旧 plugins 页面。新 Bot 侧 bot_plugins.dart 定义 BotPluginsPort extends MbotPluginPort，使用 McodePluginsApi 调 pinned WebUI protocol；当前 production composition 没有 descriptor，api 为空，install/setEnabled/uninstall/importGithub 全部抛 android_plugin_execution_not_ready，docs/handoff/NEXT-AGENT.md:96 明确记录“需可信插件端点及 Android 执行/包兼容策略，不要伪造 android deliveryTarget，不把 MiniApp 当插件”。
- SDK/市场/示例：dsh-go/sdk/plugin-kit 77 文件 642,293 字节（MIT，schema、脚本、tests、sync-skill）；dsh-go/examples 77 文件 174,820 字节（5 个示例插件，包含 LICENSE）；dsh-go/market 38 文件 610,432 字节（市场维护源码、插件 JSON、tarball 夹具、vendor/native-schema）。
- 引用证据：ui_config/ui_skill.dart:34-35 说明 assets/skills/dsh-go-plugin 由 sdk/plugin-kit/scripts/sync-skill.mjs 生成；app/test/plugins 下 sdk_parity_test、sdk_english_diagnostics_test、native_icons_test、view/* 引用 sdk/plugin-kit；market/README.md:3 说明本目录待拆出到公开仓库 ccch1mneyyy/dsh-go-market；CI 的 bot-host 未执行 sdk/market 测试，但文档/测试与插件页面仍引用。
- 判定：旧插件 UI 当前不接通、官方插件市场仍是独立未完成目标；BotPluginsPort/McodePluginsApi/UI、sdk/plugin-kit、market、examples 都有明确后续用途，不能删除；YELLOW/GRAY + BLUE（MIT/许可证）。

### 2.8 手机操控

- 位置：Android Kotlin phone/ 69 文件 752,332 字节（a11y、background、overlay、PhonePlugin 等）；dsh-go/app/lib/phone/phone_channel.dart 39,100 字节、phone_approval.dart；dsh-go/app/lib/ui/phone 13 文件 140,371 字节；res/values/phone_* 与 values-zh；28 个已注册插件中的 PhonePlugin。
- 现状：AndroidManifest.xml 通过 tools:node=remove 移除 WRITE_SECURE_SETTINGS、MANAGE_EXTERNAL_STORAGE、READ/WRITE_EXTERNAL_STORAGE、Shizuku API_V23、SYSTEM_ALERT_WINDOW、READ_PHONE_STATE、BLUETOOTH、MODIFY_AUDIO_SETTINGS、SET_ALARM，并移除 ShizukuProvider；dsh-go/app/test_scope/test_bot_manifest.py 明确断言清单不得注册 .phone. 组件或这些权限（tools:node=remove）。MainActivity.kt:49 仍注册 PhonePlugin，旧 RootGate/旧聊天/旧桥仍引用 phone_state/phone_turn_end。
- 当前产品入口不调用手机操控，README/AGENTS 明确目标不做手机操控；但旧代码、权限说明、授权来源（Phase、DSHA）和 PhonePlugin 仍编译。
- 判定：功能目标上废弃，代码为“禁用但未移除”；YELLOW；清理时必须同步处理 Phase/DSHA 通知与权限测试，不直接 GREEN。

### 2.9 原版主题与 UI 组件

- 位置：dsh-go/app/lib/ui/theme 19 文件 185,581 字节；dsh-go/app/lib/ui/common 42 文件 275,207 字节；ui/chat/dsh_ui 与 ui/bots 派生组件。
- 引用证据：app.dart:17 导入 DshUiAppAccent，21-22 导入 ui/theme/theme.dart、ui_config_state，84-94 构造旧主题；app.dart:139-143 在 botAppearance=true 时再套 mbotTheme/bunnyTheme（来自 bot/bot_theme.dart、bunny/bunny_theme.dart），所以新主题是在旧主题基础上包一层，不是完全独立；bunny_home.dart:20 直接导入 ui/theme/app_theme.dart 的 dshSystemOverlay；bunny_files.dart 导入 typography；bunny_art.dart 的兔子是自绘 CustomPainter。
- 原版聊天里的 PiPilot/DS Bot/DeepSeek Harness 派生组件（app_sheet、glass_pill、streaming_cursor、thinking_pill、tool_row 等）仍被共享使用或注册成许可见 third_party_licenses.dart。
- 判定：共享 UI/主题基础设施仍在用；原版主题的视觉与品牌需要 R4 重写/替换，但不能先把共享 theme/common 当历史残留删掉；YELLOW/RED + BLUE。

### 2.10 语音输入

- 位置：dsh-go/app/lib/ui/chat/voice/voice_bridge.dart（Bunny 直接导入）；dsh-go/app/lib/state/voice_state.dart、voice_settings.dart、voice_model_state.dart、voice_scribe_settings.dart；dsh-go/app/lib/voice/voice_model_assets.dart、voice_model_download.dart；Android voice/ 4 文件 30,650 字节，MainActivity 注册 VoicePlugin，AndroidManifest 请求 RECORD_AUDIO。
- 调用链：bunny_home.dart:1643 附近调用语音停止；bunny settings 有 MiniMax Speech-to-Text（/v1/speech_to_text，asr-1.0）与独立 ASR Key；新 MMX 的 mmxMic 也经 MethodChannel 走原生。
- 判定：语音输入/ASR 仍被 Bunny 使用；RED；但旧 DSH 语音模型页面和旧 web 录音部分可按共享/旧页拆分，不能整目录删。

### 2.11 通知服务

- 位置与证据：dsh-go/app/lib/notify/chat_alerts.dart 29,563 字节、notify_channel.dart 11,899 字节、live_activity.dart、answer_native_request.dart；Kotlin notify/ 6 文件 53,981 字节（NotifyPlugin、ChatNotifier、LiveActivity、BunnyNotifications、BunnyNoticePreferences 等）；Android 渠道包括 mbot_runtime、旧 dsh-chat-done-2、旧 dsh-runtime/alert/ready、dsh-pet 等。
- 调用链：Bunny 的 bunny_notifications.dart、bunny_schedules.dart、bunny_home.dart 导入 notify_channel.dart；BotRuntimeService 启动 BunnyNotifications 轮询 /bunny/notifications，按 SharedPreferences bunny_notice_categories 分类；docs/HANDOFF.md:39-41 说明分类开关、点击定位（POST /bunny/notifications locate）、系统通知权限；MainActivity 注册 NotifyPlugin 并创建 dsh/notify 渠道；旧 ChatNotifier 仍被旧通知状态使用。
- 判定：通知服务是核心功能，RED；旧 DSH 聊天通知/旧 live activity 与 Bunny 通知共享渠道和 Kotlin 文件，属于需要拆分的共享基础设施，不能整块删。

### 2.12 启动管理

- 位置：dsh-go/app/lib/launch 6 文件（launch_state.dart 17,230 字节、custom_launch.dart、launch_import.dart、launch_media.dart、launch_motion.dart、launch_video.dart）；Android launch/ 4 文件 39,042 字节；res 的 entry_strings/styles/colors。
- 调用链：main.dart:12 导入 launch_state.dart，25 行 await LaunchController.begin()；bot_app.dart 也导入 launch_state；bunny_home.dart 导入 launch_state；MainActivity 注册 LaunchPlugin 与 LaunchClipPlugin，onCreate 调 LaunchScreen.onActivityCreate、LaunchThemeSync.sync；旧 LaunchStart 位于 runtime 包，负责 DSH 自动启动而不是启动画面。
- 判定：通用启动画面/主题/导入是产品启动链，RED；旧 DSH 自动启动 LaunchStart 单独归入 2.2 YELLOW。

### 2.13 文件管理、分享与回收站

- 位置：dsh-go/app/lib/bunny/bunny_files.dart 73,133 字节、bunny_local_files.dart、bunny_file_actions.dart、bunny_attachments.dart、bunny_trash.dart、bunny_local_common.dart；Android bot/ 12 文件 93,998 字节（BunnyFileUploadPlugin、BunnyLocalFilesPlugin 等）与 nativefiles/nativemedia、isolation/BunnyLocalFileHost、BunnyLocalFileRegistry、RuntimeFileCommitHost。
- 证据：bunny_home.dart 使用 minimax/bunny-files 与 minimax/bunny-local-files；bunny_trash.dart:27 调 files/listTrash，43-61 调 restoreTrash/purgeTrash；docs/HANDOFF.md:45 记录多选分享、回收站、直接移入回收站；HANDOFF:66-68 记录回收站数据库表与版本校验。
- 判定：核心功能，RED；bunny_files 依赖 ui/chat/render/code_block.dart 与 ui/theme/typography，需连同其 PiPilot 许可提示一起保留。

### 2.14 网络客户端

- 位置：dsh-go/packages/dsh_client（146 文件 1,742,171 字节，约 1.66 MiB；lib/src 含 minimax_bot_api.dart、mcode_plugins_api.dart 与大量旧 DSH API：agents、dsbot、dsh_go、engine_settings、features、files、goals、media、plugins、providers、references、session、speech、subscriptions、terminal、workspace 等）；dsh-go/packages/dsh_remote；app 内 lib/remote/ssh、relay、network_watch、lib/runtime/background_net.dart、bunny_home 的 HttpClient。
- 证据：package:dsh_client 被 12 个 lib/bot 文件导入（bot_app、bot_attachments、bot_controller、bot_create_page、bot_home、bot_memory_page、bot_plugins、bot_profile、bot_runtime_endpoint、bot_schedules、bot_settings_hub、bot_usage），也被旧 ui/state/share_code/notify/pets 等大量导入；bot_home.dart:15 只 show MiniMaxBotApi；bot_plugins.dart 使用 McodePluginsApi；.github/workflows/bot-host.yml:88-95 专门 dart analyze/test dsh_client 的 minimax_bot_api、mcode_plugins_api 及其测试。
- 判定：dsh_client 是活跃依赖，RED；其中的旧 DSH 通用 API 可能不再被 BotEntry 使用，但仍被旧 RootGate/旧 UI/共享码/测试引用，拆分是 R4/R5 的 YELLOW 任务。dsh_remote 见 2.4。

### 2.15 国际化

- 位置与规模：dsh-go/app/lib/l10n 116 文件（含 parts 110 个 ARB、app_en.arb 328,154 字节、app_zh.arb 412,297 字节、gen 3 文件 2,010,458 字节、l10n.dart 2,343 字节）；pubspec.yaml 声明 generate: true 与 flutter_localizations/intl。
- 调用链：main.dart:25 加载 AppLanguageController.load()；app.dart:154 L10n.delegate；所有 bot、bunny、旧 UI 都使用 L10n/appL10n；tool/l10n_merge.py 生成 lib/l10n/app_zh.arb/app_en.arb → flutter gen-l10n → lib/l10n/gen；docs-links/CI bot-settings 检查生成结果与关键页面。
- 判定：国际化是核心基础设施，RED；品牌替换时大量 l10n 命中（DSH Go/DSH 等）属于 A 类文案，但不可直接手改 gen 产物，必须改 parts/ARB 后重跑 l10n_merge.py 并更新测试 golden。

### 2.16 设置系统

- 位置：packages/mbot_settings（21 个 lib 文件 150,026 字节 + 9 个测试文件 30,367 字节 + pubspec/README，总计约 198 KB）；dsh-go/app/lib/bot/bot_settings_hub.dart、bunny/bunny_settings.dart、bunny_preferences.dart；dsh-go/app/lib/ui_config 13 个 Dart 文件（其中 2 个 widget）与 ui/state/settings_state.dart。
- 证据：bot_app.dart / bot_controller / bot_settings_hub 使用 mbot_settings；pubspec.yaml:58-59 path: ../../packages/mbot_settings；bot_settings_hub.dart:11 导入 bot_plugins.dart，73-74 挂载 MbotPluginSettingsPage、MbotProviderSettingsPage；bunny_home.dart:1149 使用 MbotProviderSettingsPage；dsh-go/app/lib/ui_config/ui_config_state.dart 被 bunny_home.dart:19 直接导入；settings_state.dart 被 bunny_home.dart:17 导入；packages/mbot_settings 的 CI 在 bot-settings.yml 运行 flutter test/dart analyze 与 dsh-go/app 关键页面测试。
- 判定：mbot_settings 与 Bot/Bunny 设置页是核心，RED；旧 ui_config/ui_config_state 与 ui/settings 部分是 Bunny 当前直接依赖（ui_config_state、settings_state），不能删除；旧 DSH 设置布局可在 R4 拆分，YELLOW。

### 2.17 数据库与持久化

- 位置与证据：
  - Android：dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/isolation/RuntimeDatabaseLayout.kt:5-19 定义 PRIMARY("primary") 与 BUNNY("primary+bunny") 及 keys；RuntimeDatabaseFiles.kt:13-115 打开 v2/sqlite/runtime-state.sqlite 及 bunny/data/bunny.sqlite 的 db/wal/shm/journal 四个文件族，使用 0600、O_NOFOLLOW/CLOEXEC/NONBLOCK、inode/uid/link 检查，首 FD 调 NativeRuntimePublication.tryDatabaseLease；duplicateForTransfer 只复制前 4 个 FD，duplicateForStartup 复制全部；RuntimePrivateDirectory.kt:98 附近使用 noBackupFilesDir/minimax-bot-runtime；RuntimeDescriptor.kt 写 runtime-descriptor.json（0600、O_EXCL/O_NOFOLLOW）；BotRuntimeExecution.kt 组装 descriptor、8 个数据库 FD、model/file/snapshot/local binder，发 BotNodeWire.START；IsolatedBotService.kt:40-60 从 product-manifest 读 databaseLayout，preview 强制 BUNNY 与 x86_64；BotProviderStore.kt 使用 SharedPreferences minimax_bot_provider（providers_v2、加密键 provider_key_/provider_iv_、Keystore alias mbot_provider_v2_$id、AAD mbot-provider-v2:$id），并迁移旧 BotSettingsStore（minimax_bot_provider_v1）。
  - Node：mobile-runtime-entry.mjs:9-17 校验 dataFds 必须为 4 或 8、唯一、非 descriptor FD；addon.setFdVfs 绑定；runtimeRoot 必须为 /mbot-data/runtime，botFiles.dataDir 必须为 /work/.mbot；第 22-32 行用 nativeSqlite 打开 state.db 与可选 bunny.db，并接 runtime-snapshot-port/database、backup；tooling/mobile-runtime-bundle/prepare-product.py 校验 pin/ABI/manifest 并生成 product-manifest.json。
- 判定：SQLite 双库、FD 传递、快照、备份和凭据存储是核心不可回归契约，RED；任何目录迁移必须先保证 descriptor 与 FD 顺序不变。

### 2.18 权限控制与隔离

- Manifest 层：AndroidManifest.xml:4-36 显式声明 INTERNET、RECEIVE_BOOT_COMPLETED、ACCESS_NETWORK_STATE、FOREGROUND_SERVICE/SPECIAL_USE、POST_NOTIFICATIONS、POST_PROMOTED_NOTIFICATIONS、WAKE_LOCK、REQUEST_IGNORE_BATTERY_OPTIMIZATIONS、RECORD_AUDIO、REQUEST_INSTALL_PACKAGES；对 WRITE_SECURE_SETTINGS、SET_ALARM、外部存储、Shizuku API、SYSTEM_ALERT_WINDOW、READ_PHONE_STATE、BLUETOOTH、MODIFY_AUDIO_SETTINGS 用 tools:node=remove。test_bot_manifest.py 与 test_bot_storage_policy.py 锁定这些规则、targetSdk>=36、FileProvider 仅 files-path workspace、备份排除 minimax_bot_provider.xml。
- 进程/文件隔离：IsolatedBotService.kt:53-60 isolatedProcess=true、独立 :mbot_runtime；BotRuntimeService 主进程持有前台服务；NativeRuntimePublication 提供 lease/publish/snapshot 等 JNI；BunnyLocalFileHost/BunnyLocalFileRegistry 只提供有限只读文件租约；RuntimeDescriptor 限制 owner UID、路径、0600；proguard-rules.pro keep NativeRuntimePublication、NativeSqliteBackupBindings、EmbeddedBotNode 与 phone.background.**。
- 判定：独立 UID、原生凭据/模型通道、FD 数据库、文件授权与权限策略是 RED；手机操控的旧权限已 remove，但 PhonePlugin 仍在，见 2.8。

### 2.19 SDK、示例与市场基础设施

- sdk/plugin-kit 77 文件 642,293 字节（MIT；schema 5 个、lib/、bin/、scripts/sync-*、skill、测试）；examples/plugins 77 文件 174,820 字节（album/files/quick/readaloud/styles，每个有 LICENSE）；market 38 文件 610,432 字节（市场目录、scripts、test、vendor/native-schema、fixtures/liustack-modlens.tgz 239,567 字节、liustack-modsearch.tgz 170,839 字节）。
- 证据：dsh-go/app/lib/ui_config/ui_skill.dart:34-35 与 app/test/plugins/*_test.dart 引用 sdk/plugin-kit；assets/skills/dsh-go-plugin 是同步产物；market/README.md:3 说明待拆出到 dsh-go-market 公开仓库，不托管或执行插件代码；bot-host.yml 没有 sdk/market job，但 sdk 的 schema 副本被 app assets skill 与 market vendor/native-schema 共用（重复 43,750 字节 schema）。
- 判定：不是当前产品主链运行依赖，但明确是插件市场/插件 SDK/示例的后续复用基础设施；YELLOW/GRAY + BLUE，不删除。

### 2.20 其他历史残留与辅助模块

- 论坛：dsh-go/app/lib/forum 10 个文件 166,126 字节 + ui/forum 9 个文件 118,052 字节 + ui/community、state/community_state、assets/community；Discourse 相关（THIRD_PARTY_NOTICES 记载 discourse_docker/discourse-emojis）。仅旧 RootGate/社区页面使用；不属于核心保护清单；YELLOW 保留观察。
- 分享码/托管分享：lib/share_code 19 文件 243,593 字节（share_models、share_import、guest_fs、conversation_share 等），lib/share_hosted 5 文件 23,649 字节；MainActivity 的 LinksPlugin 处理 dshgo:// 与 .dshgo；旧 RootGate/分享页使用；核心保护清单未列入，但与现有 Deep Link/文件 MIME 兼容性绑定，C 类高风险；YELLOW/GRAY，不能在改 scheme 前删。
- 宠物与桌宠：lib/pets 10 文件 110,394 字节（pet_mood 25,853 字节、pet_signals 20,893 字节、overlay_channel、pet_state 等）+ ui/pets 8 文件 78,737 字节 + Android pet/ 17 文件 212,480 字节 + PetOverlayService；assets/pets、assets/star 是 DSH Go 品牌受限素材；与手机操控类似，属于旧 DSH Go 功能链路；不在核心保护清单；YELLOW + E（素材）+ BLUE（旧授权声明）。
- 更新：lib/update 8 文件（checker/delta/downloader/installer/release/update_config/update_http/version）+ Android update/ 2 文件 16,164 字节 + UpdatePlugin；旧 DSH 更新页和 app 更新可能共享；Manifest REQUEST_INSTALL_PACKAGES；不在核心保护清单；YELLOW 保留观察，不能直接删。
- 诊断：lib/diagnostics 8 文件 + Android diagnostics/ 7,412 字节 + DiagnosticsPlugin；main.dart:22 appErrorCapture.install() 使用；旧 UI 有诊断页；共享基础设施，YELLOW/RED 视具体页面。
- Dev probes：lib/dev 7 个文件（minimax_bot_main 被 CI 分析）；静态不可达不等于可删；GRAY。
- docs 与 site 漂移：ASSETS.md:17 提到 site/home/，仓库不存在 site/；dsh-go/app/assets/runtime 不存在；docs/UPSTREAM-RUNTIME.md 末尾仍有旧描述；属于文档/路径漂移，不是删除素材的依据，GRAY。

## 3. 构建脚本、生成器与 CI 的真实路径依赖

### 3.1 活跃 CI 工作流

| 工作流 | 职责与关键命令 | 目录/路径依赖 |
|---|---|---|
| bot-host.yml | Node host 单测、vendor minimax-bot 测试、mbot-workspace-guard npm test、dsh_client dart analyze/test、upstream pin 校验、runtime bundle/restricted service/host session/probe、mobile runtime bundle 测试；working-directory 多处为 dsh-go 或具体子目录 | dsh-go/packages/dsh_client、runtime/minimax-bot-host、runtime/native-*、runtime/vendor/minimax-bot、tooling/{android-node-probe,mobile-runtime-bundle,runtime-host-probe}、packages/mbot-workspace-guard、docs/UPSTREAM-RUNTIME.md；upstream-runtime job checkout mcode-webui/minimax-code |
| bot-scope.yml | python3 -m unittest discover -s app/test_scope -v | working-directory: dsh-go；测试引用 dsh-go/app/android 与 app/test_scope |
| bot-settings.yml | packages/mbot_settings 的 flutter test/dart analyze；dsh-go/app 的 flutter analyze/test（lib/bot、lib/dev/minimax_bot_main.dart、lib/ui/settings/settings_screen.dart、test/bots 子集） | packages/mbot_settings、dsh-go/app |
| docs-links.yml | python3 -m unittest discover -s tooling/docs-links；check_links.py --root . README.md docs tooling/docs-links | 根 docs、README、tooling/docs-links；新增 docs/refactor 会被检查 |
| android.yml | gradle --no-daemon :app:assembleDebug | 仅根 Java 原型；GREEN 清理对象 |
| native-model-broker.yml | model-sdk-probe npm test/prepare-pi、prepare-backup.py、gradle -p dsh-go/tooling/android-broker-probe testDebugUnitTest assembleDebug assembleDebugAndroidTest | dsh-go/tooling/{model-sdk-probe,android-node-probe,android-broker-probe} |
| android-node-probe.yml | prepare-probe/prepare-sqlite/prepare-backup、probe-bundle.test.mjs、unittest、test-fd-vfs、report-results | dsh-go/tooling/android-node-probe、native-node/native-sqlite、runtime/vendor/minimax-bot |
| android-node-source.yml / android-node-arm64-source.yml | 源码构建 Node 候选，verify arm64；python test_source_recipe/test_arm64_source；build-source.py/build-arm64-source.py | dsh-go/tooling/android-node-probe、runtime/native-*、pin JSON |
| android-broker-device.yml | Android broker emulator 验证；prepare-backup.py；gradle/dsh-go 路径 | dsh-go/tooling/android-node-probe、android-broker-probe |

### 3.2 构建脚本路径约束

- dsh-go/tooling/mobile-runtime-bundle/build.mjs:8-9 从 ../../runtime/minimax-bot-host 导入 upstream-runtime pin；18-28 校验 pin、partial bundle digest、resources；44 行 alias @mbot/compiled-host；55-63 行以 ../../runtime/minimax-bot-host/mobile-runtime-entry.mjs 与 mobile-filesystem.mjs 为入口；112 行收集 ../../LICENSE、../../runtime/vendor/minimax-bot/LICENSE 与上游 source LICENSE；124-133 写 mobile-manifest/resources/notices。当前目录深度为 dsh-go/tooling/mobile-runtime-bundle，迁到根 tooling 后这些 ../../ 需要改为 ../。
- dsh-go/tooling/mobile-runtime-bundle/prepare-product.py:25-37：HERE=脚本目录，DSH=HERE.parent.parent（当前即 dsh-go），PROBE=DSH/tooling/android-node-probe，REPOSITORY=DSH.parent（当前外层仓库根），PREVIEW_PIN/PIN_COMMIT 两套 pin，NODE_LIBRARY=libmbot_node_runtime.so，NATIVE=DSH/runtime/native-node；248/268-300 行输出 build/product 或 build/bunny-preview、读取 mobile bundle manifest 并按 ABI 组装 assets/jniLibs；311-330 行写 product-manifest 与摘要。迁移后若保留根 tooling 结构，DSH 应指向仓库根，REPOSITORY 相关 ARM64 记录路径也需调整。
- dsh-go/tooling/android-node-probe/prepare-probe.py:18-20 定义 ROOT=脚本目录、DSH=ROOT.parent.parent、PIN 读 node-runtime-pin.json；50/81 行用 DSH/runtime/minimax-bot-host 与 DSH/runtime/vendor/minimax-bot/miniapp；145-148 行复制 vendor LICENSE 与 DSH.parent/packages/mbot-workspace-guard/LICENSE。迁移后 packages 移到根后，148 行要改为 DSH/packages/...。
- dsh-go/tooling/android-node-probe/prepare-arm64-node.py:31-32 与 build-arm64-source.py:24-25 使用 REPOSITORY = ROOT.parents[2]；当前 ROOT 在 dsh-go/tooling/android-node-probe，parents[2] 是外层仓库根；迁到根 tooling/android-node-probe 后 parents[2] 会指到仓库外，需要改 parents[1]。两脚本还有硬编码 PROBE = dsh-go/tooling/android-node-probe（如 prepare-arm64-node.py:35）及注释中的 dsh-go 路径，需要同步。
- dsh-go/runtime/minimax-bot-host/upstream-runtime-pin-check.mjs:44-49 注释 repoRoot = dsh-go/runtime/minimax-bot-host -> dsh-go/runtime -> dsh-go -> root，并用 resolve(scriptDir, '..', '..', '..')；pinDocumentPath = repoRoot/docs/UPSTREAM-RUNTIME.md。迁到根 runtime/minimax-bot-host 后需要改为 resolve(scriptDir, '..', '..')，否则会读到仓库外。
- dsh-go/tooling/build-apk.sh:31-33 定义 ROOT=脚本目录/..（当前 dsh-go），APP=ROOT/app，OUT=APP/build/app/outputs/flutter-apk；75-118 读 APP/pubspec.yaml、调用 ROOT/tooling/build_number.py、在 APP 上执行 flutter build；131 行到 APP/android 停 gradle；157 行 cd APP 执行命令。迁移到根 tooling 后 ROOT 变为仓库根，APP=ROOT/app 仍然成立，但 tooling/build_number.py 与移动后的 app 路径要复查。
- dsh-go/app/tool/guide_sync.py:252 默认 repo=parents[2]（当前即 dsh-go），并期待 repo/app、repo/docs/guide；迁移成根 app/ 与根 docs/guide 后默认路径自然匹配，因此 guide 应迁到 docs/guide，而不是 docs/upstream。sync_mbot_artwork.py:13-14 使用 APP.parent/runtime/vendor/minimax-bot，迁移到根后同样自然匹配；l10n_merge.py、make_pet_pack.py、make_brand_mark.py、make_icon_font.py、make_feature_tiles.py 均以 APP=tool 上两级定位 app，移动 app 目录本身不会破坏这些脚本。
- dsh-go/app/pubspec.yaml 本地依赖：dsh_client: path: ../packages/dsh_client、mbot_settings: path: ../../packages/mbot_settings、dsh_remote: path: ../packages/dsh_remote；如果把根 packages 与 dsh-go/packages 合并到根 packages，则 app/pubspec.yaml 的三条 path 要分别改成 ../packages/dsh_client、../packages/mbot_settings、../packages/dsh_remote。
- Android Gradle：dsh-go/app/android/app/build.gradle.kts:19 mobileTooling = rootProject.file("../../tooling/mobile-runtime-bundle")（当前 app/android 深度下指向 dsh-go/tooling）；迁到根 app/android 后该相对路径深度需要重新核对（很可能需改为 ../tooling/mobile-runtime-bundle 或按仓库根定位）；23 行 mobileProducts、84-89 行 sourceSets 引入 assets/jniLibs，135-149 行 verifyX64BotProduct/verifyArm64BotProduct 调用 prepare-product.py --verify-only。CMake path 是 file("src/main/cpp/CMakeLists.txt")，不受目录迁移影响。

### 3.3 Node 与 Dart 依赖扫描补充

- dsh-go/runtime/minimax-bot-host 有 119 个 .mjs 文件；从 mobile-runtime-entry.mjs 的静态相对导入只看到 3 个文件（因为 @mbot/compiled-host 是构建时别名），真实产品宿主文件由 build.mjs 的 partial bundle + alias 进入；从 bunny-preview.mjs 静态可达额外 45 个 host/tooling 文件（含 bunny-access/assignments/code-executor/context-*/history/notes/schedules/store-session/task-events/reports/scheduler/text-executor/workbench/model-*/provider-broker/runtime-descriptor 等）。因此不得以“静态扫描不到”判某个 host 文件废弃。
- CI 与构建显式覆盖：bot-host.yml 的 node --test 列表覆盖 agent-port、service、bot-runtime-start、bot-fd-transport、bot-fd-ingress、bot-file-lease、bot-store-persistence、bot-memory-filesystem、runtime-descriptor、workspace、provider-broker、usage-quota、schedule、model-catalog-projection、native-model-binding、native-model-runtime；mobile-runtime-bundle/test-filesystem、test-uploads；android-node-probe/test-fd-vfs.py、test-sqlite-backup.py、test-snapshot-stages.py；runtime/vendor/minimax-bot/tests 7 个文件；还有 bunny host tests 与 product-bootstrap/runtime-startup-progress。
- 动态加载：runtime/services 通过 runtime-build-plugin.mjs 的 6 个 esbuild seam（runtime-miniapp-index、runtime-sqlite-module、runtime-sqlite-fs、runtime-sqlite-snapshot-fs、runtime-services 等）进入 bundle；build.mjs 还通过 @mbot/compiled-host 把上游 partial bundle 注入 mobile runtime。此类 alias 是动态打包关系，不是字符串 import。

## 4. 总结判定表

| 模块 | 当前默认 BotEntry 是否直接使用 | 是否有静态/构建/测试约束 | 建议分类 |
|---|---|---|---|
| DSH 原版聊天界面/旧工作台 | 否（RootGate 被 main 旁路，但仍为 app.dart 兜底） | 是：app.dart/root_gate/Bunny 共享组件/PiPilot 声明 | YELLOW |
| 旧 DeepSeek Harness 引擎（PRoot/Ubuntu/rootfs/bridge/patches/direct） | 否 | 是：MainActivity/LaunchStart/DshService/RuntimeController/RuntimePlugin | YELLOW（目标废弃，先断线） |
| 新 minimax-bot-host 与官方 MiniMax Code 运行时 | 是 | 是：pin、CI、Kotlin、JNI、bundle 构建 | RED + BLUE |
| DSH Bot（旧 ui/bots、ds-bot） | 否 | 是：旧门控、drawer、测试；未来多 Bot 可能复用 | YELLOW/GRAY |
| DSH Remote（dsh_remote + remote/） | 否 | 是：hosts_state、RootGate、测试；MIT 通知 | YELLOW/GRAY + BLUE |
| PiPilot 派生 UI | 部分共享 | 是：代码头、third_party_licenses、Bunny 代码块/通用组件 | BLUE（随代码保留声明） |
| 手机操控 | 否（Manifest 移除服务/权限） | 是：MainActivity 仍注册 PhonePlugin；旧 RootGate/strings/来源声明 | YELLOW + BLUE |
| 旧插件管理系统 | 否 | 是：旧 UI/state、BotPluginsPort、sdk/market、测试 | YELLOW/GRAY |
| 原版主题/UI 组件 | 部分（主题壳和共享 common） | 是：app.dart、bunny 直接导入、golden | YELLOW/RED |
| 语音输入/ASR | 是（Bunny） | 是：voice_bridge、VoicePlugin、RECORD_AUDIO | RED |
| 通知服务 | 是（Bunny 分类通知） | 是：notify_channel、NotifyPlugin、BunnyNotifications | RED |
| 启动管理 | 是（LaunchController/LaunchScreen） | 是：main.dart、bot_app、bunny_home、LaunchPlugin | RED（旧 LaunchStart 单列 YELLOW） |
| 文件管理/回收站 | 是 | 是：bunny_files、nativefiles、isolation hosts | RED |
| 网络客户端 | 是（dsh_client 的 MiniMaxBotApi/McodePluginsApi） | 是：12 个 bot 文件、CI、旧 API 与旧 UI | RED（旧 API 拆分 YELLOW） |
| 国际化 | 是 | 是：l10n/gen、ARB、生成器、CI | RED |
| 设置系统 | 是 | 是：mbot_settings、Bot/Bunny 设置、ui_config 共享 | RED（旧设置页 YELLOW） |
| 数据库/持久化 | 是 | 是：双库、FD、descriptor、Keystore、备份 | RED |
| 权限/隔离 | 是 | 是：Manifest/scope tests、JNI、ProGuard、isolation | RED |
| SDK/示例/市场 | 否（非产品主链） | 是：测试/文档/schema 同步；后续插件市场 | YELLOW/GRAY + BLUE |
| 根 Java 原型与 android.yml | 否（完全独立） | 否：仅根 README/根 Gradle/该 workflow | GREEN |

注：“静态/构建/测试约束”包含 Dart import、Manifest、Gradle/CMake、构建脚本、CI 与测试的任一真实引用。
