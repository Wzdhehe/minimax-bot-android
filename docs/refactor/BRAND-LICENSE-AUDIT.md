# 品牌、命名与许可证审计（R1.4）

- 基线：`feat/t-plugins` @ `15b880fab32cb96b05762942f9824cf638f0e9cc`
- 审计范围：全仓 Git 跟踪文件（不展开依赖缓存/构建产物），同时检查 Android Manifest/Gradle/Kotlin/CMake/ProGuard、Dart/Flutter、Node/Python 构建脚本、CI、文档、资源与许可文件。
- 分类口径：A＝可安全替换的品牌/展示文案；B＝需要同步修改依赖的工程标识；C＝涉及数据迁移/升级兼容性的高风险标识；D＝必须保留的版权、许可证及来源声明；E＝修改版发布前需替换或取得授权的素材。
- 说明：本审计不执行任何改名、替换、删除；applicationId、namespace、JNI 与旧数据迁移按用户要求单独设计，不纳入 R2/R3 普通清理或目录迁移。

## 1. 全仓检索结果总览

以下为排除本轮 `docs/refactor/` 后的内容检索文件数（区分大小写；含源码、测试、构建配置、文档与锁文件，因此“命中文件数”只表示分布广，不表示可替换范围）：

| 关键词/标识 | 命中文件数 | 主要分布 | 审计判断 |
|---|---:|---|---|
| `DSH Go` | 188 | `README.md`、`docs/`、`dsh-go/README*.md`、`dsh-go/AGENTS.md`、`ASSETS.md`、`THIRD_PARTY_NOTICES.md`、Android strings、Dart l10n/关于页/分享页、`AppInfo`/`AppStrings` | A 类展示文案与 E/B 类来源说明并存，需区分 |
| `dsh-go` | 616 | 工作流、`AGENTS/README/docs`、脚本中的路径字符串、`dsh-go/` 历史目录、`prepare-arm64-node.py` 的 `PROBE`、pin 记录 | B 类路径/工程标识；迁移时逐项更新，不能盲替换许可证文本 |
| `dsh_app` | 1,314 | `build.gradle.kts` 的 namespace/applicationId、Kotlin/Java 包路径与 import、Dart 包名 `package:dsh_app`、测试、`ProGuard`、文档 | B/C 类工程标识（Dart 包名与 JNI/namespace 风险不同，分开处理） |
| `ccch1mneyyy` | 566 | `applicationId`/namespace、Kotlin 包路径、`THIRD_PARTY_NOTICES`、`ASSETS.md`、文档中的原作者仓库/署名、生产/测试路径 | 部分为 B/C 标识，部分为 D 类版权/来源署名（不得当残留删） |
| `DeepSeek Harness` | 50 | `README/AGENTS/THIRD_PARTY_NOTICES`、Manifest `uses-permission` 注释、Android i18n strings、Dart ARB/l10n、`dsh_client`/`dsh_remote` 描述 | 部分为 D 类派生来源声明，部分为 A 类文案（如“基于 DeepSeek Harness 构建”） |
| `Deepy` | 38 | `ASSETS.md`、README、Android `pet`、`assets/pets/deepy-whale`、`assets/skills/dsh-go-guide`、l10n | E 类受限吉祥物及说明；不得随普通文案抹除，发布前替换素材 |
| `whale-girl` / `Whale girl` | 21 / 11 | `ASSETS.md`、`pet/PetPack.kt`、`assets/pets/whale-girl`、`assets/star/star_whale.webp`、`lib/pets`/`ui/pets`、文档 | E 类受限吉祥物；对应代码/素材路径见 `ASSETS.md` |
| `dshtui` / `DSH-TUI` | 58 / 55 | `ASSETS.md`、`THIRD_PARTY_NOTICES`、`README/README.en`、`forum_config.dart`、`app_links.dart`、`plugin_links.dart`、`share_hosted`、文档 | 外部域名 `go.dshtui.com`/`dl.dshtui.com` 与来源署名；域名/链接属 C/B 类，署名属 D 类 |
| `MiniMax Bot` | 28 | `build.gradle.kts` 的 label、`assets/mbot`、`bot_avatar_art.dart`、`THIRD_PARTY_NOTICES`、文档、Android strings | 新品牌/上游素材名称；`assets/mbot` 为 MiniMax MIT 素材（D/E 边界中保留许可） |
| `mbot` | 286 | Kotlin 文件/包内类名、`mbot_settings`/`mbot-workspace-guard`、`minimax/bot-*` 通道、`mbot_*` 通知/Keystore/库、文档 | 独立化已有命名；与 `dsh_app` 命名并存 |

补充检索：未发现根目录 `LICENSE`/`COPYING`/`NOTICE`（根 `LICENSE` 缺失，只有 `dsh-go/LICENSE`）；`ASSETS.md` 提到的 `site/home/` 在当前 Git 树中不存在（`git ls-files site` 为空）。

## 2. 标识与兼容性清单

### 2.1 应用身份、包名与展示名

| 项目 | 当前值/位置 | 现状证据 | 分类与说明 |
|---|---|---|---|
| Android `applicationId`（产品） | `io.github.ccch1mneyyy.dsh_app.mbot` | `dsh-go/app/android/app/build.gradle.kts:45-49`；注释写明“Install the Bot product alongside upstream DSH without overwriting its app data” | **C**：安装身份与升级/数据边界；已与上游 DSH Go 分开，当前不应随意改 |
| Android `applicationId`（Bunny Preview） | `io.github.ccch1mneyyy.dsh_app.bunny.preview` | 同上 :48；预览与产品并存安装 | **C**：调试身份，与产品数据隔离；不要与产品混用 |
| Android `namespace` | `io.github.ccch1mneyyy.dsh_app` | 同上 :36；注释“namespace stays stable for existing JNI bindings” | **C**：决定 R 类、Manifest 相对类名解析、Kotlin/Java 包路径与 JNI 类查找；改动需单独设计 |
| Kotlin/Java package 路径 | `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/**`（main 248 个 Kotlin 文件；含 test/androidTest 共 472 个文件含该包名） | `MainActivity.kt:1`、`BotProviderStore.kt:2` 等；全仓 `git grep -l 'io.github.ccch1mneyyy.dsh_app'` 472 文件 | **C**：与 namespace/JNI/ProGuard/Manifest 组件名联动；不能与普通目录迁移一起改 |
| Dart package 名 | `dsh_app` | `dsh-go/app/pubspec.yaml:1`；`package:dsh_app/` 出现在 848 个文件、4,383 处 | **B**：需同步修改全仓 Dart import、测试、路径与生成脚本；不改数据目录，但改动面极大 |
| Dart package 描述 | `DSH — DeepSeek Harness on your phone` | `pubspec.yaml:2` | **A/D**：展示描述可替换；对 DSH/DeepSeek 的派生来源声明需保留准确，不可虚假去除 |
| Android 桌面 label | 产品 `MiniMax Bot`；预览 `Bunny Preview` | `build.gradle.kts:49` `manifestPlaceholders["runtimeAppLabel"]`；`AndroidManifest.xml:43` `android:label="${runtimeAppLabel}"` | **A**（已独立于 DSH Go）；但 `AppStrings.APP_NAME`（见下）仍为 `DSH Go`，通知/前台服务/权限弹窗等仍显示旧名 |
| 原生通知/前台服务/悬浮窗应用名 | `AppStrings.APP_NAME = "DSH Go"` | `dsh-go/app/android/app/src/main/kotlin/.../i18n/AppStrings.kt:22`；被 `ChatNotifier.kt:45`、`LiveActivity.kt:235`、`NotifyPlugin.kt:155`、`pet/PetOverlay.kt:1687`、`PetOverlayService.kt:102`、`DshService.kt:236/320` 使用 | **A**；但改名会影响通知、权限提示、测试 `LauncherManifestTest.kt:63` 与部分设备行为，需同步测试/截图 |
| Flutter 应用信息名/字标 | `AppInfo.name = 'DSH Go'`、`AppInfo.wordmark = 'DSH'` | `dsh-go/app/lib/state/app_info.dart:19,22`；被 about/community/onboarding/share card/launch overlay/settings/phone guide 等引用 | **A**；分享卡、启动图、关于页、golden 与 `LauncherManifestTest` 可能连带失败；发布前与 E 类品牌图形一并替换 |
| MaterialApp `title` | 普通 `AppInfo.name`；`botAppearance=true` 时 `Bunny` 或 `mbot` | `dsh-go/app/lib/app.dart:140` | **A**（产品入口已多用 mbot/Bunny，但非 botAppearance 路径仍 DSH Go） |
| 启动画面/桌面图标 | 产品主资源 `res/mipmap-*/ic_launcher*.png`、`drawable/ic_launcher_*`、`lib/ui/shell/brand_glyph.g.dart`；Bunny Preview debug 覆盖 `src/bunny/res` | `ASSETS.md` 将 `assets/brand` 生成的图标/启动图标列为 DSH Go 品牌素材；`build.gradle.kts:80-82` 仅 preview debug 覆盖 `src/bunny/res`；`pubspec/资源` 见 `res` 110 文件 654,927 B | **E**：产品默认启动图标仍是 DSH Go 品牌图形，修改版发布前必须替换；`docs/assets/bunny` 与 `src/bunny/res` 是 mbot 自绘 Bunny 方向 |
| 版本/更新标识 | `version: 1.0.9+1`（pubspec），versionCode 使用构建分钟编码；`build.gradle.kts:25-33,57-58` | `build-apk.sh` 也按 `tooling/build_number.py` 生成并校验 | **B/C**：与升级兼容相关；不得在目录迁移时顺手改 versionCode 或签名配置 |
| 仓库/文档署名 | `README.md` 基于 `github.com/ccch1mneyyy/dsh-Go`；`docs/UPSTREAM-RUNTIME.md:2` `Copyright (C) 2026 Wzdhehe`；`ASSETS.md` 版权归 `ccch1mneyyy（DSH-TUI）` | `README.md:3`、`docs/research.md`、`ASSETS.md`、`THIRD_PARTY_NOTICES` 各派生表 | **D**：版权、许可证与来源必须保留；不能用改名删除 AGPL/第三方署名，仓库改名不改变这些义务 |

### 2.2 JNI、原生库与 MethodChannel/EventChannel

| 项目 | 当前值/位置 | 证据 | 分类与说明 |
|---|---|---|---|
| CMake/原生库名 | `mbot_runtime_files`、`mbot_node_runtime`、`mbot_sqlite_backup` | `android/app/src/main/cpp/CMakeLists.txt:5` `add_library(mbot_runtime_files SHARED runtime_publication.cpp)`；`NativeRuntimePublication.kt:9` `System.loadLibrary("mbot_runtime_files")`；`NativeSqliteBackupBindings.kt:10` `mbot_sqlite_backup`；`EmbeddedBotNode.kt:162` `mbot_node_runtime` | **B**：已是 mbot 命名；改名需同步 CMake、Gradle 打包/校验、Kotlin 与 native 构建输入（`prepare-product.py` 对源码哈希有记录），建议暂不改 |
| JNI 类查找 | `io/github/ccch1mneyyy/dsh_app/isolation/NativeRuntimePublication` | `runtime_publication.cpp:147-150` `JNI_OnLoad` 中 `FindClass`；`NativeRuntimePublication.kt` 包名 `io.github.ccch1mneyyy.dsh_app.isolation` | **C**：改 Kotlin 包名/JNI 类路径必须同步改 C++ 字符串与 `proguard-rules.pro`；否则 `JNI_OnLoad` 失败。R4 单独设计，禁止与目录迁移同批 |
| ProGuard/R8 保持规则 | `NativeRuntimePublication`、`NativeSqliteBackupBindings`、`EmbeddedBotNode`、`phone.background.**` 等 | `dsh-go/app/android/app/proguard-rules.pro:4-6,16`；注释说明按固定类名/类名加载 | **C/B**：与 JNI/反射/phone 特权进程绑定；改包名/删 phone 必须同步，release 才暴露问题 |
| 旧 DSH 引擎通道 | `dsh/runtime`、`dsh/runtime/events`；另见全部 `dsh/*` 通道 | `RuntimePlugin.kt:41-42` `MethodChannel("dsh/runtime")`、`EventChannel("dsh/runtime/events")`；`MainActivity.kt:176` `dsh/app` | **B/YELLOW**：通道名属进程内协议，无数据持久化；改需 Flutter/Kotlin 双端+测试同步，旧 `dsh/runtime` 将随旧运行时拆除 |
| 当前产品通道 | `minimax/bot-runtime`、`minimax/bot-settings`、`minimax/bunny-files`、`minimax/bunny-local-files`、`mbot/system-settings` | `BotRuntimePlugin.kt:44`、`BotSettingsPlugin` 等；`MbotSystemSettingsPlugin.kt` | **B**：已是 mbot/MiniMax 命名；保留稳定，改名需双端与测试同步 |
| 全量通道字面量 | 静态扫描到 31 个 `dsh/*` 通道（含 `/events`、`/actions`、`/taps`）与上述 5 个新通道 | 扫描 `MethodChannel(`/`EventChannel(` 于 main Kotlin/Dart；代表：`dsh/app`、`dsh/diagnostics`、`dsh/dynamic_color`、`dsh/files`、`dsh/islands`、`dsh/launch`、`dsh/launch_clip`、`dsh/launcher_icon`、`dsh/links`、`dsh/media`、`dsh/native-files`、`dsh/native-media`、`dsh/notify`、`dsh/performance`、`dsh/pet_overlay`、`dsh/phone`、`dsh/picture_shortcut`、`dsh/share`、`dsh/shortcuts`、`dsh/update`、`dsh/usage`、`dsh/voice`、`dsh/web-files` 等 | **B**：属工程内部协议，可与其他改动分离；但 `dsh/*` 中很多挂在当前仍使用的插件上（通知、语音、文件、分享、启动等），不可按前缀批量删除 |

### 2.3 Manifest 组件、Provider authority、Intent 与 Deep Link

| 项目 | 当前值/位置 | 证据 | 分类与说明 |
|---|---|---|---|
| 应用 `allowBackup`/备份规则 | `allowBackup=false`、`fullBackupContent=@xml/bot_backup_rules`、`dataExtractionRules=@xml/bot_data_extraction_rules` | `AndroidManifest.xml:38-45`；注释明确排除云端备份与设备迁移中的凭据 | **C**：改变备份/数据迁移策略会触及安全与升级兼容；保持现状 |
| FileProvider authority | `${applicationId}.files` | `AndroidManifest.xml:269-277`；`android:name="androidx.core.content.FileProvider"`，`exported=false`，`grantUriPermissions=true`，路径配置 `@xml/dsh_file_paths` | **C**：authority 随 `applicationId` 变化；已发出的 URI 授权/旧通知可能失效；保持 appId 不变时无需改 |
| 组件相对类名 | `.MainActivity`、`.LauncherMist`、`.LauncherMistAlt`、`.LauncherNight`、`.LauncherFrost`、`.LauncherInk`、`.links.LinkTrampolineActivity`、`.share.ShareActivity`、`.shortcuts.EntryActivity`、`.tile.NewChatTileService`、`.runtime.BotRuntimeService`、`.runtime.IsolatedBotService`、`.runtime.DshService`、`.isolation.AgentIsolationService`、`.isolation.SqliteBackupService`、`.isolation.AgentBrokerService`、`.pet.PetOverlayService`、`.notify.NotifyActionReceiver` | `AndroidManifest.xml:50-277`；相对类名由 namespace 解析，且 `Launcher*` 是桌面图标别名，注释要求保留名字 | **C**：改 namespace 必须同步所有 `.xxx` 组件名/alias/启动图标选择逻辑；改前必须验证桌面快捷方式/通知 PendingIntent/深链入口 |
| 启动图标别名 | `LauncherMist`（enable=true 默认）、`LauncherMistAlt`、`LauncherNight`、`LauncherFrost`、`LauncherInk` | `AndroidManifest.xml:75-143`；`LauncherIconPlugin`/`icons` 控制切换；`manifest` 注释说明“Keep names” | **C**：影响已安装用户的桌面图标与快捷方式；品牌图标替换（E）不应顺手改别名/组件名 |
| Deep Link / 文件关联 | scheme `dshgo`；MIME `application/vnd.dshgo+json`；`dshgo://open/<page>`；`dshgo://go.dshtui.com/p/<name>`；`dshgo://forum/auth`；宿主 `go.dshtui.com` | `AndroidManifest.xml:149-170`（`LinkTrampolineActivity`，`android:scheme="dshgo"`、`mimeType="application/vnd.dshgo+json"`）；`lib/links/app_links.dart:1-27,59`（`appLinkScheme = 'dshgo'`、`unreadableScheme = 'x-dshgo-unreadable'`）；`lib/links/plugin_links.dart:1-30`；`lib/links/page_links.dart:1-37` | **C**：已分享的对话链接、`.dshgo` 文件与外部网页“用应用打开”依赖 scheme/MIME/域名；建议新增新 scheme 时双读旧 scheme，不能直接删旧路由；域名变更需保留 301/旧链接兼容 |
| 分享入口 Intent | `android.intent.action.SEND`、`SEND_MULTIPLE`；`ShareActivity`；mime `*/*` | `AndroidManifest.xml:172-190`；`share/SharePlugin.kt`、`links/share_intake.dart` | **B/C**：系统分享目标与分享内容格式；MIME `application/vnd.dshgo+json` 属外部分享格式（C），其它 text/image 分享为 B |
| 其它 Intent/系统入口 | `android.service.quicksettings.action.QS_TILE`（`NewChatTileService`）；`android.speech.RecognitionService` 查询；`PROCESS_TEXT` 查询 | `AndroidManifest.xml:202-213,289-298` | **B**：系统集成点名称可保留；改类名/namespace 需同步 |
| 旧远程控制台 URL | `AppInfo.remoteConsole = https://dsh.r2049.cn/app` | `lib/state/app_info.dart:35-38`；`remoteProject = liguobao/ds-harness-remote` | **B/D**：旧 DSH Remote 项目署名与链接属来源信息；未接通旧远程功能，不要误删署名，也不要对外宣称当前产品已支持远程 |
| 市场/分享服务域名 | `go.dshtui.com`、`dl.dshtui.com`、`api.dshfind.com` | `lib/state/plugins_state.dart:35,226-230`；`share_hosted`、`plugin_links.dart`；`market/README.md` | **C/B**：旧 DSH Go 插件市场/分享托管域名，属于外部服务依赖与已发布链接兼容；在自有服务就绪前不能直接改/删，且受品牌/来源说明约束 |

### 2.4 通知渠道与通知身份

| 项目 | 当前值/位置 | 证据 | 分类与说明 |
|---|---|---|---|
| 聊天结束/需确认渠道 | `dsh-chat-done-2`、旧 `dsh-chat-done`、`dsh-chat-attention`；group `dsh-chat`；tag prefix `dsh-chat|` | `notify/ChatNotifier.kt:378-382`；`ChatNotifier.kt:227-240` 创建/迁移渠道并删除旧 `dsh-chat-done`；`ChatNotifier.kt:31` 说明 tag/ID 由 host/session 生成 | **C**：Android 通知渠道 ID 被系统持久化保存用户开关与重要性；改名会重置用户通知偏好并留下旧渠道；`BunnyNotifications.kt` 复用 `ChatNotifier` 的 `done`/`attention` 渠道。必须保留现有 ID 或设计迁移说明 |
| Live Activity 渠道 | `dsh-live` | `notify/LiveActivity.kt:48` `const val CHANNEL = "dsh-live"`；`LiveActivity.kt:263-267` 创建 | **C**：同上；且 Android 16 QPR1+ Live Update 关联；不要随改名直接换 ID |
| 旧 DSH 前台服务渠道 | `dsh-runtime`、`dsh-runtime-alert`、`dsh-runtime-ready` | `runtime/DshService.kt:177-182` | **C**：旧 DSH 服务渠道；随旧 DshService 拆除时需核对用户可见通知与遗留渠道 |
| 当前 Bot 前台服务渠道 | `mbot_runtime` | `runtime/BotRuntimeService.kt:66` | **C**：已是 mbot，保留；改名会重置用户对前台服务通知的设置 |
| 桌宠/手机操控渠道 | `dsh-pet`、`dsh-pet-open`、`dsh-phone-confirm`、`dsh-phone-result`、`dsh-phone-fix`、`dsh-phone-notify`、`dsh-phone-open`、`dsh_phone_pairing` | `pet/PetOverlayService.kt:56`、`pet/PetOverlay.kt:100`、`phone/NotificationGate.kt:258-259`、`phone/PhoneControl.kt:628`、`phone/SystemActions.kt:400-401`、`phone/background/AdbPairingNotification.kt:24` | **C**（属 YELLOW-6/7 功能）：若这些功能不发布，未来随代码移除；当前仍注册且可能遗留渠道，不能只改字符串 |
| 分类通知偏好存储 | SharedPreferences `bunny_notice_categories` | `runtime/BunnyNoticePreferences.kt:8`；`BunnyNotifications.kt` 中的 `labels` 含 reminder/missed/scheduleUnknown/scheduleFailed/completed/failed/ask/permission/mainAsk/mainPermission/chat，按 `pending`/`events` 轮询展示 | **C**：偏好文件与渠道 ID 绑定；品牌改名不应改这个 storage key，否则用户分类开关丢失；通知点击定位 payload 校验 ID 仍是 RED 保护项 |
| 通知标题/应用名 | `ChatNotifier.kt:45` 预览用 `Bunny`，否则 `AppStrings.APP_NAME`（DSH Go）；`LiveActivity.kt:235`、`NotifyPlugin.kt:155` 等使用 `AppStrings.APP_NAME`；Bunny 通知由 `BunnyNotifications.kt` 传 `"Bunny"` | 见上 | **A**：展示名可随品牌替换；但会改变通知截图/golden 与设备视觉验收 |

### 2.5 数据目录、数据库、SharedPreferences 与 Keystore

| 项目 | 当前值/位置 | 证据 | 分类与说明 |
|---|---|---|---|
| 当前产品双 SQLite 数据库 | `noBackupFilesDir/minimax-bot-runtime/v2/sqlite/runtime-state.sqlite`（主库/state）与 `noBackupFilesDir/minimax-bot-runtime/bunny/data/bunny.sqlite`；各含 `-wal/-shm/-journal` 文件族 | `isolation/RuntimeDatabaseFiles.kt:88-115`（`PRIMARY("primary")`/`BUNNY("primary+bunny")` 与 `family(listOf("v2","sqlite"),"runtime-state.sqlite")`、`family(listOf("bunny","data"),"bunny.sqlite")`）；`isolation/RuntimePrivateDirectory.kt:96-98`（`minimax-bot-runtime`）；`runtime-sqlite-binding.mjs:13,32,38`；`mobile-runtime-entry.mjs:9-17` 校验 FD 4/8 与根路径 `/mbot-data/runtime` | **C**：已用 mbot 命名，但数据库位置/FD 契约/隔离 UID 路径是核心数据；改名或迁移文件会导致用户历史/任务/设置丢失或启动失败。必须保持路径不变，除非单独做迁移与双读设计 |
| RuntimeDescriptor | `noBackupFilesDir/minimax-bot-descriptor/runtime-descriptor.json`（0600/O_EXCL/O_NOFOLLOW） | `runtime/BotRuntimeExecution.kt:148`；`RuntimeDescriptor.kt`；`mobile-runtime-entry.mjs` 校验 descriptor 档位与唯一性 | **C**：保存 broker URL/token 等敏感信息；路径/协议变化会导致运行时无法连接；属于 RED 保护项 |
| 工作区/附件/本地文件 | `filesDir/workspace`、`filesDir/workspace/.mbot/uploads`、`filesDir/.mbot`（运行时视角 `/work/.mbot`） | `isolation/AgentBrokerService.kt:33`、`WorkspaceBroker.kt`、`mobile-filesystem.mjs:29,46,417`、`mobile-runtime-entry.mjs:17` | **C**：用户资料空间/工作区与附件核心数据；路径变更需迁移，且被 isolated UID 与 broker 权限约束 |
| 旧 DSH 运行时目录 | `filesDir/runtime/`（`rootfs`、`lkg/lkg.json`、`logs`）、`filesDir/runtime-keep`、`filesDir/runtime.reset` | `runtime/RuntimeInstaller.kt:35-40`；`RuntimeController.kt:38,48`；`files/GuestFiles.kt:22`；`runtime/LastKnownGood.kt` | **C/YELLOW**：旧 DSH 功能数据；若后续拆除旧 runtime，需处理旧根目录/导入导出与用户可用空间，不在普通清理中直接删 |
| 其它数据目录 | `noBackupFilesDir/minimax-bot-runtime/mmx`（`BunnyMmx.kt:15`）、`filesDir/mmx`?、`filesDir/pets/$id`（`pet/PetSprites.kt:224`）、`filesDir/phone-adb`（`phone/background/AdbKeyStore.kt:24`）、`filesDir/a11y-probe`（`phone/a11y/A11yProbe.kt:41`） | `bot/BunnyMmx.kt:14-15`（prefs `bunny_mmx` 与 `noBackupFilesDir/mmx`）、`pet/PetSprites.kt:224`、`phone/background/AdbKeyStore.kt:24`、`phone/a11y/A11yProbe.kt:41` | **C**：部分已被 Bunny 使用；改名会丢失媒体缓存/桌宠包/旧手机操控授权与调试凭据；与许可证/安全相关 |
| SharedPreferences 名称/键 | `minimax_bot_provider`（`BotProviderStore.kt:24`、`BotSettingsStore.kt:16`）；`bunny_mmx`（`BunnyMmx.kt:14`）；`bunny_notice_categories`（`BunnyNoticePreferences.kt:8`）；`dsh_performance_device`（`performance/DevicePerformance.kt:16`）；`phone-privileged-keep`（`phone/background/BackgroundControl.kt:38`）；`FlutterSharedPreferences` 中的 `flutter.phone_storage`/`flutter.visual_replies`/`flutter.app_language`/`flutter.launch_custom`/`flutter.performance.mode`/`flutter.auto_start_local` 等 | 上述位置；`runtime/LaunchStart.kt:21-22,57`；`i18n/AppStrings.kt:25`；`launch/LaunchThemes.kt:101,112`；`performance/PerformancePolicy.kt:10-11`；`theme/DynamicColorPlugin.kt:61`；`launch/LaunchThemes.kt` 等 | **C**：旧/新设置与语言/主题/启动开关存储；重命名会静默丢失用户设置与密钥；若必须改，需双读迁移+回滚测试 |
| Keystore alias 与 AAD | 新：`mbot_provider_v2_$id`（AAD `mbot-provider-v2:$id`）；旧：`minimax_bot_provider_v1`（AAD `minimax-bot-provider-v1`）；偏好文件 `minimax_bot_provider` | `bot/BotProviderStore.kt:24-27,29-32,164`；`bot/BotSettingsStore.kt:16-18,27-29`；旧 `BotSettingsStore` 迁移到 `BotProviderStore` 的 v2 alias | **C**：模型 API Key 加密存于 Android Keystore；改 alias/AAD 或偏好名会导致旧密钥无法解密，用户需重新输入 Key；必须保留旧 alias 读取/迁移路径，除非单独设计密钥迁移 |
| 文件授权/共享路径配置 | `@xml/dsh_file_paths`、`@xml/bot_backup_rules`、`@xml/bot_data_extraction_rules`、`network_security_config.xml` | `AndroidManifest.xml:38-45,269-277`；`res/xml/` | **C**：FileProvider 配置与备份排除规则保护附件授权/凭据；改文件名需同步 Manifest/测试（`test_scope/test_bot_storage_policy.py` 等） |

### 2.6 应用升级兼容性结论

1. **安装身份已独立**：产品 `applicationId` 是 `io.github.ccch1mneyyy.dsh_app.mbot`，预览是 `.bunny.preview`，与上游 DSH Go 的包名不同；`build.gradle.kts:46-47` 明确这是为了与上游 DSH 并存且不覆盖其数据。后续如果改 `applicationId`，Android 会把它当作全新应用，旧安装不会自动升级，内部数据/权限/通知渠道/桌面图标都不会继承；由于 `allowBackup=false` 且备份规则排除凭据，不能假设系统备份可迁移。**建议：仓库改名阶段保持 `applicationId` 不变；如最终必须改，另立数据导出/导入与迁移方案，不放在 R3/R4 普通提交。**
2. **Namespace/Kotlin 包/JNI 是高风险工程标识**：`namespace`、Kotlin package、`JNI_OnLoad` 的 `FindClass` 字符串、`proguard-rules.pro` 固定类名、`AndroidManifest` 相对组件名/图标别名相互绑定；改动不影响 Android 安装身份（不会直接丢数据），但出错会导致启动崩溃/Release 被 R8 裁剪/JNI 加载失败。**建议：此项单独设计、单独回归，至少覆盖 R6 真机/模拟器安装与 `bot_ready` 路径；不与 R3 目录迁移混合。**
3. **数据兼容项**：数据库/数据目录、SharedPreferences、Keystore alias/AAD、通知渠道 ID、FileProvider authority、`dshgo` scheme/MIME/域名属于 C 类；当前都应保持稳定。若为了品牌统一必须改名，必须提供“旧键/旧路径读取→新键/新路径写入→旧数据保留一段时间”的兼容迁移与回滚验证，尤其是 `minimax_bot_provider`/Keystore alias（丢失模型 Key）和双 SQLite/FD（丢失历史与会话）。
4. **展示层品牌可替换但需联动验证**：`AppInfo.name`/`wordmark`、`AppStrings.APP_NAME`、`MaterialApp.title`、`pubspec.description`、ARB/strings 文案、启动图标/品牌图等替换本身不改变存储格式；但会牵连 l10n 生成、golden/截图测试、通知标题、关于/许可页、启动画面、分享卡与桌面图标测试。其中启动图标和吉祥物属于 E 类素材，需要先替换图形再替换引用。
5. **仓库改名/远程地址变更**：GitHub 仓库名、remote URL、文档链接、CI 中的 `GITHUB_REPOSITORY` 与仓库内脚本路径属于 B/R5 清理项；不会影响已安装 APK 的 `applicationId`，但会改变文档/徽章/克隆地址与部分 CI 环境变量；按 R6“仓库改名准备”统一处理，不与 Android 身份变更混同。

## 3. A–E 分类清单

### 3.1 A 类：可安全替换的品牌与展示文案

> “可安全替换”指不触及安装身份、数据格式、JNI、权限或第三方许可证文本；替换后仍必须跑 l10n、Flutter 测试与 golden 更新。

| 路径 | 当前内容 | 建议处理 | 验证注意 |
|---|---|---|---|
| `dsh-go/app/lib/state/app_info.dart:19,23` | `AppInfo.name = 'DSH Go'`、`wordmark = 'DSH'` | 替换为最终产品名/字标；同步 `app.dart:140` 的非 botAppearance 标题、`launch_overlay.dart`、`about_page.dart`、`share_card.dart`、`brand_mark.dart` 等引用 | golden/截图、分享卡、启动画面、`LauncherManifestTest.kt:63`、`test/bots/**` 可能需更新；注意当前 `AppInfo.name` 与 Android label `MiniMax Bot` 已不一致，应统一 |
| `dsh-go/app/lib/state/app_info.dart:27,30` | `disclaimer` 指向 `stateAppDisclaimer`（“基于 DeepSeek Harness 构建 · 非 DeepSeek 官方应用”）；`slogan` 指向 `appSlogan`（“随时随刻，想go就Go！”） | `appSlogan` 属品牌文案可直接替换；`stateAppDisclaimer` 涉及上游来源/非官方声明，若代码仍派生自 DSH/DeepSeek MIT 项目则必须保留真实来源与免责声明，只可改为准确的新表述，不可虚假写“完全独立自研” | 同步 ARB `lib/l10n/parts/state_zh.arb`/`state_en.arb` 与生成 `l10n/gen/app_localizations*.dart`，运行 `l10n_merge.py` 与许可页测试 |
| `dsh-go/app/android/app/src/main/kotlin/.../i18n/AppStrings.kt:22` | `APP_NAME = "DSH Go"` | 替换为最终产品名；同步 `i18n_strings.xml`/`values-zh/i18n_strings.xml` 中的 DSH 文案（`overlay_*`、`live_channel_description` 等）与 `ChatNotifier.kt:45`/`LiveActivity.kt:235`/`NotifyPlugin.kt:155`/`PetOverlay*.kt`/`DshService.kt` | 通知标题/权限弹窗/前台服务文本、Android 截图与 `LauncherManifestTest`；不要改通知渠道 ID（C） |
| `dsh-go/app/pubspec.yaml:2` | `description: "DSH — DeepSeek Harness on your phone"` | 替换为 mbot 描述；`name: dsh_app` 属 B 类不在此列 | 不影响运行；更新文档/打包元数据检查 |
| `dsh-go/app/lib/l10n/parts/*.arb` 与生成物 | 多处 `DSH Go`/`DSH`/`dsh-go` 文案（如 `state_zh.arb`、`phone_*.arb`、`settings/about` 等） | 通过 ARB 输入 + `l10n_merge.py` 批量替换展示文案；保留涉及版权/来源/非官方声明的准确表述 | 运行 l10n 校验与受影响 Flutter/golden 测试；不要手改生成文件而不改 ARB |
| 根 `README.md`、`AGENTS.md`、`docs/*.md`、`dsh-go/README*.md` | 产品介绍、仓库标题、基于 DSH Go 的来源说明、原型说明 | 展示标题/介绍可替换为新品牌；`基于 DSH Go/AGPL ` 的来源说明属 D 类须保留；原型章节随 GREEN-1 在 R2 清理 | `docs-links` 检查；不删除许可证/来源段落 |
| `dsh-go/app/android/app/src/main/kotlin/.../notify/ChatNotifier.kt:45` 等通知标题 | 预览包显示 `Bunny`，其它显示 `AppStrings.APP_NAME`；Bunny 通知传 `"Bunny"` | 随 `APP_NAME` 统一改为最终产品名；预览专用 `Bunny` 可保留 | 通知行为与点击定位契约不变；不要改 channel ID |

### 3.2 B 类：需同步修改依赖的工程标识

| 标识/路径 | 当前值/分布 | 依赖与同步范围 | 建议阶段与验证 |
|---|---|---|---|
| Dart package 名 | `pubspec.yaml:1` `name: dsh_app`；`package:dsh_app/` 出现在 848 个文件、4,383 处 | `lib/`、`test/`、`tool/`、`analysis_options`、文档与脚本；修改后所有 import 与 `pubspec.lock`/包解析需重建 | 建议 R4 单独 codemod 提交（不是 R3 目录迁移）；用 `dart analyze`、`flutter test`（可用环境）与 `git grep 'package:dsh_app'` 验证；无用户数据迁移风险 |
| MethodChannel/EventChannel 名称 | 31 个 `dsh/*` 字面量 + 5 个新通道（`minimax/*`、`mbot/system-settings`），见 `2.2` | Kotlin 插件与 Dart 调用点、事件流、测试；`dsh/runtime` 随旧运行时拆除另计 | 建议 R4 分批把旧 `dsh/*` 改为 mbot 名称（每批同步双端与测试）；不改通知渠道 ID/SharedPreferences；单批可 `git revert`；验证 `flutter test test/**` 与 Kotlin 单测/设备冒烟 |
| SDK/技能/资源名 | `dsh-go-plugin`、`dsh-go-ui`、`dsh-go-guide`、`dsh-go-support`；`assets/skills/dsh-go-*`；`sdk/plugin-kit/scripts/sync-skill.mjs` 的 `SKILL_DIR` 与 `manifest.json` | `guide_sync.py`、`sync-skill.mjs`、`ui_config/ui_skill.dart`、测试与技能内容；重命名会改安装到设备引擎的 skill 目录/工具名 | R4/R5 评估：若改需同步生成器、manifest、引导文档与测试；当前先保留，属 YELLOW/B 类 |
| 构建/CI/脚本路径中的 `dsh-go` | `git grep` 616 个文件；工作流 `working-directory: dsh-go`、`dsh-go/tooling/...`、`dsh-go/runtime/...`；Python `PROBE = 'dsh-go/tooling/android-node-probe'`；`prepare-arm64-node.py` 记录 `PROBE`；`prepare-probe.py` `DSH.parent/packages/...`；`docs/UPSTREAM-RUNTIME.md` 路径 | 与 `DIRECTORY-MIGRATION.md` 的完整映射联动；不要与 C 类 Android 身份混改 | R3 按映射批量更新并逐脚本验证；`prepare-arm64-node.py`/`node-arm64-candidate.json` 的路径键需保留哈希重录；CI 路径过滤与 `working-directory` 同步；详见迁移文档 |
| Gradle/Flutter/Node 内部相对路径 | `pubspec.yaml` 的 `../packages/...`（仅在 app 上移后 `mbot_settings` 的 `../../packages/...` 需改）；`build.gradle.kts:19` `mobileTooling`；`build.mjs` `../../LICENSE`/`../../runtime/...`；`upstream-runtime-pin-check.mjs` `resolve(scriptDir,'..','..','..')` 等 | 部分路径在“dsh-go 即工程根”迁到“仓库根即工程根”后自然保持；少数越出 `dsh-go` 的路径需改；详见迁移表 | R3 逐项按 `DIRECTORY-MIGRATION.md` 偏移量修改，运行对应脚本/CI 静态检查与测试 |
| 仓库地址/CI 仓库名 | `README.md:3`、`docs/DEVELOPMENT.md:118`、`docs/research.md`、`dsh-go/README*.md` 的 `github.com/ccch1mneyyy/dsh-Go` 与 `Wzdhehe/minimax-bot-android` | GitHub 仓库改名、remote URL、徽章/克隆地址、CI `GITHUB_REPOSITORY`、旧链接；来源署名到原作者的链接属 D 类不可删除 | R5/R6 统一准备；改仓库名不改 APK `applicationId`；保留上游署名与本仓库历史来源说明；验证 CI/链接检查 |

### 3.3 C 类：涉及数据迁移及兼容性的高风险标识

| 标识 | 当前值 | 兼容风险 | 建议 |
|---|---|---|---|
| Android `applicationId` | 产品 `io.github.ccch1mneyyy.dsh_app.mbot`；预览 `.bunny.preview` | 改变会变成新应用：不能覆盖升级，旧数据/权限/通知/桌面图标不继承；`allowBackup=false` 且备份规则排除凭据 | R3/R4 保持产品 `applicationId` 不变；如最终必改，另立迁移与双包过渡方案，不在普通重构轮次执行 |
| `namespace`/Kotlin package/JNI 类路径 | `io.github.ccch1mneyyy.dsh_app`；`JNI_OnLoad` 查找 `io/github/ccch1mneyyy/dsh_app/isolation/NativeRuntimePublication`；ProGuard keep `io.github.ccch1mneyyy.dsh_app.*` | 改 namespace/包路径会联动 Manifest 相对组件名、R 类、JNI `FindClass`、R8 规则、Kotlin/Java import、测试路径；漏改可致启动/Release 崩溃 | 单独立项设计（R4 之外单独 PR），不改数据格式；必须覆盖 release 构建/JNI_OnLoad/`bot_ready`/instrumentation 测试；优先考虑保留 namespace 或分阶段兼容 |
| `FileProvider` authority | `${applicationId}.files` | 跟随 `applicationId`；旧 URI 授权/通知可能失效 | 保持 appId 时不变；若 appId 改需按新 authority 重新授权并处理旧通知 |
| 双 SQLite 路径与 FD 契约 | `noBackupFilesDir/minimax-bot-runtime/v2/sqlite/runtime-state.sqlite`、`bunny/data/bunny.sqlite`（各 4 文件族）、FD 4/8、`/mbot-data/runtime`、`/work/.mbot` | 改名/改路径会丢失历史/任务/上下文，且 FD 顺序/lease/隔离进程校验会失败 | 保持路径与协议不变；若要迁移需写双读/迁移事务、验证 `RuntimeDatabaseFiles`/`runtime-sqlite-binding`/设备重启；属 RED/C |
| RuntimeDescriptor 与授权令牌 | `noBackupFilesDir/minimax-bot-descriptor/runtime-descriptor.json`（0600/O_EXCL/O_NOFOLLOW） | 路径/字段变化导致主进程无法连接 isolated service 或泄露凭据 | 保持；变更需安全评审与设备验证 |
| SharedPreferences | `minimax_bot_provider`、`bunny_mmx`、`bunny_notice_categories`、`dsh_performance_device`、`phone-privileged-keep`、`FlutterSharedPreferences` 的 `flutter.*` 键 | 改文件名/键名会静默丢设置（语言/主题/启动/性能/通知分类/供应商）、密钥密文引用 | 保持；若改名采用双读+迁移+保留旧键；每项加回滚验证 |
| Keystore alias/AAD | `mbot_provider_v2_$id` / `mbot-provider-v2:$id`；旧 `minimax_bot_provider_v1` / `minimax-bot-provider-v1` | 改 alias/AAD 会使既有 Provider API Key 无法解密，用户必须重输，产品体验/数据受损 | 保持并保留旧 alias 兼容读取/迁移；安全设计评审后单独变更 |
| 通知渠道 ID | `dsh-chat-done-2`、`dsh-chat-attention`、`dsh-live`、`mbot_runtime`、`dsh-runtime*`、`dsh-pet*`、`dsh-phone*` 等 | 系统持久化用户的渠道开关/重要性；改名会重置偏好并留下旧渠道 | 保持现有产品渠道 ID；品牌改名只改标题文案；如必须新建渠道，提供设置引导与旧渠道清理策略 |
| Deep Link/MIME/域名 | `dshgo` scheme、`application/vnd.dshgo+json`、`go.dshtui.com`/`dl.dshtui.com`/`api.dshfind.com`、`dshgo://open`/`/p/`/`/forum/auth` | 已分享链接/.dshgo 文件/外部网页入口失效；旧插件市场/分享托管仍指向旧域名；External service change requires backend/domain migration | 新增 scheme/域名时双读旧值并保留过渡期；不直接删旧路由；域名与托管服务迁移需独立发布计划 |
| 签名/versionCode/备份策略 | 签名配置读取 `android/key.properties`（不入库）；versionCode 构建分钟编码；`allowBackup=false`、`bot_backup_rules`、`bot_data_extraction_rules` | 换签名无法覆盖安装；versionCode 回退导致安装失败；放宽备份会泄露凭据 | 保持签名/versionCode 规则与备份排除；R3/R4 不动；R6 验证升级安装 |
| 旧 DSH 运行时数据 | `filesDir/runtime`（rootfs/lkg/logs）、`runtime-keep`、`runtime.reset` | 旧运行时的用户数据/rootfs 与新 isolated runtime 并存；未来清理需避免误删或留下大体积垃圾 | 归入 YELLOW-1 单独设计；新数据路径不复用旧目录；迁移/清理前做导出或明确告知 |

### 3.4 D 类：必须保留的版权、许可证及来源声明

| 文件/位置 | 内容/义务 | 证据与处理要求 |
|---|---|---|
| `dsh-go/LICENSE` | AGPL-3.0 完整文本 | `dsh-go/LICENSE` 存在；根目录无 `LICENSE`。R3 迁移到根 `LICENSE`（`build.mjs` `resolve(here,'../../LICENSE')` 当前指向它），不得丢失或替换为其他许可证；分发 APK 按 AGPL 提供对应源码 |
| `dsh-go/THIRD_PARTY_NOTICES.md` | Phase（经作者许可）、go.dshtui.com 首页（作者交付、未附许可证，不在 AGPL 内）、PiPilot(MIT)、DeepSeek Harness(MIT)、DS Bot(Apache-2.0，已修改，NOTICE 附文末)、ds-harness-remote(MIT)、DSHA(MIT)、discourse_docker(MIT)、Phosphor(MIT)、Material Icons(Apache-2.0)、discourse-emojis(MIT)、JetBrains Mono(OFL 1.1)、Shizuku(MIT)、libadb-android(Apache-2.0 选项/LGPL 依赖)、spake2(LGPL-3.0)、Conscrypt(Apache-2.0)、Bouncy Castle(MIT 条款)、XZ(0BSD)、OkHttp(Apache-2.0)、AndroidX WebKit(Apache-2.0)、flutter_webrtc(MIT及其 NOTICE)、WebRTC SDK(BSD-3 + PATENTS)、AudioSwitch(Apache-2.0) 及 Linux 运行时组件（proot GPL-2.0、libtalloc LGPL-3.0-or-later、libandroid-shmem BSD-3、Ubuntu、Node、CPython、pnpm、DSH 主包及 MPL-2.0 传递依赖等） | 保留在根/`docs/legal` 并随 R5 更新路径引用；不得因为目录改名或代码清理删掉仍分发组件对应的声明；`third_party_licenses.dart` 与许可页测试需继续通过 |
| `dsh-go/app/assets/licenses/webrtc-150.7871.04.md` | WebRTC Android SDK v150.7871.04 完整上游许可汇编（30 章节）；788,358 B；SHA-256 已在 `THIRD_PARTY_NOTICES` 记录为 `d1f9382c...` | 通过 `pubspec.yaml` 打包并由 `third_party_licenses.dart` 加载；即使禁用远程 P2P，`flutter_webrtc` 依赖仍随 APK，不可删；任何升级需重新核对二进制与通知 |
| `dsh-go/app/assets/mbot/LICENSE.minimax-bot`、`dsh-go/runtime/vendor/minimax-bot/LICENSE` | MiniMax Bot 原始素材 MIT（Copyright (c) 2026 MiniMax）；`bot_avatar_art.dart` 头注明 original MiniMax Bot artwork MIT | 保留两处 LICENSE 与生成文件版权头；APK 打包 `assets/mbot/` 与许可页需保留；不得与 DSH Go 品牌素材混为一谈 |
| `packages/mbot-workspace-guard/LICENSE` | MIT，Copyright (c) 2026 MiniMax Bot Android contributors | 根包保留，迁移到根 `packages` 后不丢许可 |
| `dsh-go/sdk/plugin-kit/LICENSE` | MIT，Copyright (c) 2026 DSH-TUI (ccch1mneyyy) | 随 `sdk/plugin-kit` 迁到根 `sdk` 时保留；插件作者文档与 `sync-skill` 继续引用 |
| `dsh-go/packages/dsh_remote/LICENSE-ds-harness-remote` | ds-harness-remote MIT（Copyright (c) 2026 DSH Remote contributors） | 随 `packages/dsh_remote` 合并保留；即使远程未接通也不得删 |
| `dsh-go/examples/plugins/*/LICENSE`、`dsh-go/market/vendor/native-schema/LICENSE`、`dsh-go/runtime/media/dsh-media/LICENSE` | 示例插件/市场 schema/旧 media 组件的各自许可证与 NOTICE | 保留在各目录；若未来移除目录，先确认对应代码/素材不再分发，再按 R5 更新声明 |
| `dsh-go/app/tool/icons/phosphor/LICENSE`、`dsh-go/app/assets/fonts/OFL.txt`、`dsh-go/app/lib/ui/settings/font_licenses.dart` | Phosphor Icons MIT（生成 `DshIcons.ttf` 与 `dsh_glyphs.dart`）；JetBrains Mono OFL 1.1（4 个 TTF 随 App 分发，`font_licenses.dart` 注册） | 保留源 LICENSE、OFL 与字体许可注册；移动 app 时随 `app/` 移动；不得删除 TTF 对应的许可文本 |
| 源文件头部 SPDX/版权 | `SPDX-License-Identifier` 在 Kotlin/Dart/JS/Python/XML 中大量存在（412 个 `//`、84 个 `<!-- -->`、51 个 `#` 及 JSON/文档元数据）；PiPilot/DeepSeek Harness/DS Bot/DSHA/Phase 派生文件头带 `Portions derived from ...`；`docs/UPSTREAM-RUNTIME.md:2` `Copyright (C) 2026 Wzdhehe` | 改包名/移动文件/重写代码时保留相应声明；若重写导致派生关系变化，需法务审查后更新 NOTICE，不能静默删头 |
| `dsh-go/ASSETS.md` | 明确 DSH Go 源码 AGPL 与品牌/吉祥物素材不属 AGPL 的边界 | 保留并随 R4/R5 更新素材替换记录；它是 D 类权利说明，不是可删历史残留 |

### 3.5 E 类：发布修改版前需替换或取得授权的素材

| 路径 | 文件数/字节 | 限制依据（`dsh-go/ASSETS.md` 与文件） | 处理建议 |
|---|---:|---|---|
| `dsh-go/app/assets/brand/`（`glyph-dark.svg`、`glyph-light.svg`、`glyph-mono.svg`、`tile.svg`） | 4 / 12,187 B | DSH Go 品牌标识，版权归 ccch1mneyyy（DSH-TUI）保留所有权利，非 AGPL | 用自有 Bunny/新品牌矢量替换并重新生成 `brand_glyph.g.dart` |
| `dsh-go/app/lib/ui/shell/brand_glyph.g.dart` | 1 / 7,057 B | 由 `assets/brand` 生成（见文件头 `GENERATED by tool/make_brand_mark.py`） | 随品牌母版重新生成，不能手改或保留旧图形 |
| `dsh-go/app/android/app/src/main/res/mipmap-*`（`ic_launcher*` 各密度） | 68 / 569,165 B | 启动图标由 DSH Go 品牌图形生成，`ASSETS.md` 明确列入 | 替换为 `src/bunny/res`/新图标；验证桌面图标/启动图/自适应图标/单色图标；注意 `android:*` XML 与别名 |
| `dsh-go/app/android/app/src/main/res/drawable/ic_launcher*`（5 个背景/单色 drawable） | 5 / 5,486 B | 同上 | 随图标替换；保留 Material Icons 派生图标的版权头（`ic_shortcut_*` 等不是启动品牌图） |
| `dsh-go/app/assets/pets/`（Deepy `deepy-whale` 与 `whale-girl` 宠物包） | 44 / 490,559 B | Deepy 小鲸鱼、鲸娘为 DSH-TUI 吉祥物，不在 AGPL；来源见 `ASSETS.md` 与 `make_pet_pack.py` | 决定是否在 mbot 保留桌宠；若不保留或不再使用，R4 替换/移除并同步 `pubspec.yaml`、`PetSprites`、golden 测试 |
| `dsh-go/app/tool/pet_src/`（宠物源 APNG/HTML 等） | 72 / 4,520,006 B | 同上，源素材与 `make_pet_pack.py` 生成链 | 保留至替换方案确定；不得作为自有素材发布；替换后连同生成源头清理 |
| `dsh-go/app/tool/whale_src/`、`dsh-go/app/assets/whale/` | 4 / 628,971 B；5 / 306,830 B | 鲸鱼尾巴图形；`ASSETS.md` 说明其中一个为 DeepSeek 官方图标，版权商标归 DeepSeek，其余为二创，均不在 AGPL | 发布修改版前替换或取得授权（尤其 DeepSeek 官方图标）；同步 `ui/chat/widgets/whale_tail.dart` 与生成脚本 `make_whale_sprites.py`（如存在/相关） |
| `dsh-go/app/assets/star/star_whale.webp` | 1 / 131,192 B | 求 Star 弹窗鲸娘贴纸，`ASSETS.md` 明确列入 | 替换为自有吉祥物/移除弹窗素材；同步 `ui/star/star_prompt_dialog.dart` |
| `dsh-go/docs/assets/`（README 首图、社交预览、桌宠动图、社群二维码等） | 76 / 9,200,426 B | `ASSETS.md`：可随仓库查看/转载介绍，但不要用于自己发布的产品；`site/home/` 展示图同条件（当前仓库未跟踪 `site/`） | 不打包进 APK；仓库改名后如需继续展示，保留来源与限制说明；发布产品时不可复用 |
| `dsh-go/app/android/app/src/main/res/drawable/ic_stat_dsh.xml`（需人工核查） | 1 / 1,667 B | 旧 DSH 状态栏通知图标，疑似品牌标识；`ASSETS.md` 未逐文件列出但风险与启动图标同类 | 与品牌图标一并人工核查并替换为自有通知图标，避免 DSH 品牌残留 |
| 参考：`docs/assets/bunny/` 与 `dsh-go/app/android/app/src/bunny/res/` | 15 / 1,105,409 B（docs/assets/bunny）；13 文件（src/bunny/res） | 根 `docs/assets/bunny/README.md` 说明按 `BunnyArt` 自绘，SPDX AGPL-3.0-only，未使用官方桌面原图 | 可作为替换素材方向（非 DSH Go 受限素材）；但需完成 UI/图标落地、测试与产品设计确认 |
| 参考：`dsh-go/app/assets/mbot/` | 13 / 1,034,135 B | MiniMax Bot 原始素材 MIT，`LICENSE.minimax-bot`；`ARTWORK-SOURCES.json` 记录 SHA 与来源 | 属于第三方 MIT 素材，保留许可与通知；不属于 DSH Go 受限素材，但也不应误称自有原创 |

受限素材合计（不含 `ic_stat_dsh.xml` 与参考项）：**15,871,879 B（约 15.14 MiB）**；与 D 类许可文本不同，E 类素材应在修改版发布前替换或取得权利人授权，而不是简单删除后继续使用。

## 4. 结论与给 R4/R5 的输入

1. **品牌独立化的主矛盾不是文案，而是三类身份并存**：Android label 已为 `MiniMax Bot`/`Bunny Preview`、MaterialApp `title` 在 Bot 入口用 `mbot`/`Bunny`，但 `AppInfo.name`、`AppStrings.APP_NAME`、`pubspec` 描述、l10n/旧页面仍在大量使用 `DSH Go`/`DSH`；Dart 包名仍为 `dsh_app`，Android namespace/Kotlin/JNI 仍为 `io.github.ccch1mneyyy.dsh_app`。R4 应拆分“展示文案替换、Dart 包名同步、Android 身份/JNI 单独设计、受限素材替换”四条线，避免一次提交混合高风险改动。
2. **升级兼容优先**：保持 `io.github.ccch1mneyyy.dsh_app.mbot` 和 `.bunny.preview`、双 SQLite/descriptor/workspace 路径、SharedPreferences 名称与键、Keystore alias/AAD、通知渠道 ID、`dshgo` scheme 与 `${applicationId}.files` authority 不变；如确需改名，必须提供双读/迁移/回滚与真机验证，不在 R2/R3 做。
3. **许可证与来源是硬约束**：AGPL-3.0 与全部第三方声明、派生文件头、WebRTC 完整通知、字体/图标许可、MiniMax MIT 素材许可都必须随代码与 APK 保留；根目录当前缺 `LICENSE`，应在 R3 迁移 `dsh-go/LICENSE` 到根 `LICENSE` 并验证 `build.mjs` 的 `../../LICENSE` 读取，R5 重建文档与许可索引时逐一核对。
4. **素材替换与授权边界**：E 类 15,871,879 B 受限素材（品牌图、Deepy、鲸娘、鲸鱼尾巴、DeepSeek 图标、docs 展示素材）在修改版发布前必须替换或取得授权；`assets/mbot`（MiniMax MIT）与 `docs/assets/bunny`/`src/bunny/res`（自绘 Bunny）不在 E 类受限清单中，可作为独立化后的替代基础，但需完成产品落地与测试。
5. **审计限制**：本文结论来自静态文件/源码/清单检查，未运行 Flutter/Kotlin/Android 构建或设备替换验证；发布前需在 R6 构建 APK 后复核合并后的 Manifest、JNI `FindClass`/R8、通知渠道、Deep Link、许可证资产与受限素材是否 truly 移除。
