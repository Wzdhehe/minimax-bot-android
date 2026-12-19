# mbot 工程独立化重构风险与分阶段路线图（R1.6）

- 基线：`feat/t-plugins` @ `15b880fab32cb96b05762942f9824cf638f0e9cc`（短 SHA `15b880f`）
- 审计性质：只读静态审计；本文件定义分类、风险、验证与回滚口径，不执行任何删除、迁移、改名或构建。
- 配套证据：`R1-AUDIT.md`、`DEPENDENCY-MAP.md`、`CLEANUP-CANDIDATES.md`、`CORE-PROTECTION.md`、`BRAND-LICENSE-AUDIT.md`、`DIRECTORY-MIGRATION.md`。
- 计数口径：文件数与字节数来自 `python3 tooling/refactor-audit/inventory.py` 的 Git 跟踪文件统计（R1 基线不含 `docs/refactor/` 与 `tooling/refactor-audit/`）；不同条目之间存在交叉/包含，**不得把各条目的字节数直接相加当作可释放空间**。
- 分类定义：**GREEN**＝有充分证据可直接删除；**YELLOW**＝存在依赖，需迁移、替代或断线后删除；**RED**＝当前产品核心/完整性契约，必须保留；**BLUE**＝许可证、版权或来源要求保留；**GRAY**＝证据不足，需进一步确认。

## 1. 结论摘要

- 当前唯一可安全清理项是 **GREEN-1：根 Java 原型 18 个跟踪文件、100,131 字节（约 97.8 KiB）**。除此之外本轮没有任何有充分证据可直接删除的模块；不得把 YELLOW/GRAY/BLUE 计入“可安全清理”。
- 仓库跟踪文件共 5,289 个、384,397,056 字节，测试类占 87.99%（338,240,574 字节），源码仅占 4.69%（18,010,275 字节）；测试体积（尤其 `dsh-go/app/test` 的 1,005 张 golden 基准图）是仓库体量的主体，不是可随意清理的“产物”。
- 产品真实运行链为 `BotEntry()` 默认入口 + `runtime/minimax-bot-host` + `runtime/vendor/minimax-bot` + `native-node`/`native-sqlite` + Android isolatedProcess；旧 DSH/PRoot/Ubuntu rootfs、旧 UI/state、手机操控等仍有 Kotlin/Manifest/Dart 接线或后续复用/许可义务，不能按“未接 BotEntry”直接判死。
- 重构须严格分轮：R2 只删 GREEN-1 并同步文档；R3 才做目录迁移与路径修复；R4 做品牌 A/B/E；R5 重建文档/许可说明/开发规范；R6 完整回归与仓库改名准备。`applicationId`、`namespace`、JNI 与旧数据迁移必须单独设计，不与目录迁移混合。
- 最高风险不在“文件删除”，而在**跨 `dsh-go` 边界相对导入、仓库根计算、ARM64 候选记录完整性、旧 runtime/手机操控接线、以及 Android 身份/数据升级兼容性与品牌许可合规**。

## 2. 分类处理清单

### 2.1 GREEN（有充分证据可直接删除）

#### GREEN-1 根目录早期独立 Java 原型及其专属 Gradle/测试/CI

- **路径**：根 `app/`（7 文件 36,074 B）、根 `tests/`（3 文件 7,293 B）、根 `gradle/`（2 文件 43,843 B）、根 `gradlew`（8,762 B）、`gradlew.bat`（2,966 B）、根 `build.gradle`（73 B）、`settings.gradle`（271 B）、`gradle.properties`（77 B）、`.github/workflows/android.yml`（772 B），共 18 个跟踪文件。
- **当前用途**：早期独立 Java 原型（`com.example.minimaxbot` 的 Agent/AcpClient/MainActivity/SecureKey）及其专属 wrapper、单元测试与 Android 调试构建工作流，不是当前 mbot 产品代码。
- **依赖证据**：`README.md:27-40` 明确标注根 `app`、根 Gradle 是“早期独立 Java 原型（废弃）”“不是目标实现”；根 `settings.gradle` 仅 `include ':app'`；`android.yml:4,6,20` 仅在根 `app/**`、`build.gradle` 等变化时运行 `gradle --no-daemon :app:assembleDebug`；其余 9 个产品/工具工作流均不依赖根原型（证据见 `CLEANUP-CANDIDATES.md` 的 18 文件明细表）。
- **建议处理**：R2 用单独提交 `git rm` 这 18 个文件，并同步更新根 `README.md`/`AGENTS.md` 中指向原型的过期构建/测试命令与链接；不移动 `dsh-go/`、不改产品构建；删除前执行 `git grep` 确认无产品脚本引用 `com.example.minimaxbot` 或 `:app:assembleDebug`。
- **风险等级**：低。风险仅是仍按旧 README 操作原型；文档同步即可消除。不得顺带删除其他 workflow 或根 `dsh-go` 文件。
- **预计释放空间**：18 个文件，**100,131 字节**（约 97.8 KiB）——本轮唯一可安全释放量。
- **验证**：`git status --short`；`git ls-files app tests gradle gradlew gradlew.bat build.gradle settings.gradle gradle.properties .github/workflows/android.yml` 为空；`python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；确认其余 9 个工作流仍在。
- **回滚**：R2 提交未推送前 `git checkout -- <paths>` 或 `git reset --hard <R1 基线>`；已推送则 `git revert <R2 提交>`；不改写历史、不 force push。

### 2.2 YELLOW（有依赖，需迁移/替代/断线后删除）

#### YELLOW-1 旧 DSH / PRoot / Ubuntu rootfs 运行时

- **路径**：`dsh-go/runtime/build-runtime.sh`（27,653 B）、`test-host.sh`（15,543 B）、`.gitignore`（122 B）、`lib/rtbuild.py`（70,343 B）、`locks/`（6 文件 410,266 B）、`patches/`（16 文件 108,582 B）、`boot/`（8,020 B）、`direct/`（6 文件 30,533 B）、`bridge/`（17 文件 211,761 B）、`media/`（51 文件 431,275 B）、`session-deletion/`（2 文件 24,178 B）、`tests/`（119 文件 769,570 B），共 222 文件。
- **当前用途**：原 DSH Go 的 Ubuntu Base + Node + DSH + Termux PRoot 构建、补丁、锁、bridge 与集成测试；生成旧 `assets/runtime/rootfs-<abi>.tar.xz` 与 proot 类库。
- **依赖证据**：产品链调用 `runtime/minimax-bot-host`、`vendor/minimax-bot`、`native-node`、`native-sqlite` 与 Android `IsolatedBotService`，不走 `RuntimeController/DshService` 旧启动链，`dsh-go/app/assets/runtime` 当前不存在；但 `RuntimeController.kt` 仍加载 `RuntimeManifest/RuntimeInstaller/DshProcess`，`RuntimePlugin.kt:41-42` 仍注册 `dsh/runtime` 与 `dsh/runtime/events`，`LaunchStart.kt:18-83` 在 `MainActivity.onCreate` 中可能调用 `RuntimeController.start`，`AndroidManifest.xml:224-230` 仍声明 `.runtime.DshService`；`runtime/tests` 被 `sdk/plugin-kit/scripts/wire-check.sh` 引用；`THIRD_PARTY_NOTICES.md` 记录了 proot/GPL-2.0、libtalloc/LGPL-3.0-or-later、libandroid-shmem/BSD-3、Ubuntu 包、Node、CPython、pnpm 与旧 DSH 依赖许可。
- **建议处理**：R2/R3 不删；R3 原样随 `runtime/` 迁移。先单独设计拆除 `MainActivity/LaunchStart/RuntimePlugin/DshService` 与旧 `RootGate` 的自动启动/旧 runtime 状态显示，确认 `wire-check.sh`、旧测试与许可义务边界后再整块删除；许可证声明仅在实际代码/资产删除后同步修订。
- **风险等级**：高（黄偏红）。误删导致 Kotlin 编译失败、旧 runtime 通道断开、安全模式/启动逻辑缺失、旧插件 wire-check 失效或第三方许可声明不准确。
- **预计释放空间**：当前 0；完整解耦后可评估 `2,107,846 字节`（约 2.01 MiB），但不属于 R2 安全清理。
- **验证**：引用扫描 `git grep -n 'dsh/runtime\|RuntimeController\|DshService\|wire-check.sh'`；在具备 Android 工具链环境编译 `:app:compileX64DebugKotlin`；`python3 -m unittest discover -s app/test_scope -v`；核对许可声明与实际代码/资产对应。
- **回滚**：保留 R1 基线；清理拆为小提交逐项 `git revert`；不得重写历史。

#### YELLOW-2 旧 DSH 聊天/工作台、主题与配置状态（`ui`/`state`/`ui_config`）

- **路径**：`dsh-go/app/lib/ui/`（513 文件 5,633,679 B）、`state/`（99 文件 1,180,517 B）、`ui_config/`（13 文件 139,547 B），共 625 文件。
- **当前用途**：旧 DSH 工作台/聊天/设置/引导/账号/远程/插件页面、Riverpod 旧状态与 `ui_config` 界面配置；其中主题、通用组件、状态、语音、通知桥接仍被 Bunny 与 `app.dart` 使用。
- **依赖证据**：`main.dart:36-40` 默认 `BotEntry()`（仅 `BUNNY_PREVIEW=true` 用 `BunnyHome()`），但 `app.dart:7-23` 静态导入 `ui/shell/root_gate.dart`、`ui/theme/theme.dart`、`ui_config/ui_config_state.dart`、`ui/chat/dsh_ui/dsh_ui_model.dart` 等，`app.dart:170` 仍以 `const RootGate()` 兜底；`bunny_home.dart:12-19` 直接导入 `bot/bot_providers.dart`、`launch/launch_state.dart`、`notify/notify_channel.dart`、`state/settings_state.dart`、`ui/chat/voice/voice_bridge.dart`、`ui/theme/app_theme.dart`、`ui_config/ui_config_state.dart`；`bunny_files.dart:14-15` 导入 `ui/chat/render/code_block.dart`、`ui/theme/typography.dart`；旧 `ui/chat` 等仍在旧 shell 静态闭包与测试/golden 中。
- **建议处理**：R2/R3 不删，随 `app/` 平移；R4 先拆出 Bunny/Bot 真正依赖的共享层（theme/common/code_block/typography/ui_config_state/voice_bridge 等），逐页迁移或重写，确认无调用且测试替换后再删旧页；不得因“默认入口不用”整块删除 `lib/ui`。
- **风险等级**：高。误删导致 `app.dart` 编译失败、Bunny 主题/代码块/语音/设置崩溃、golden 全量失败、PiPilot/DeepSeek/DS Bot 派生文件版权头丢失。
- **预计释放空间**：当前 0；完整拆分后理论上仅旧 DSH 页面/状态可能释放数 MB，其中共享组件/Bunny 依赖/BLUE 文件必须保留，R1 不虚报数字。
- **验证**：`flutter analyze`；受影响测试至少 `test/bots/bunny_*`、`test/chat/**`、`test/settings/**`、`test/plugins/**`、`test/ui_config/**`；对比 `main.dart`/`BotApp`/`BunnyHome`/`app.dart` 静态 import 闭包；检查第三方许可与派生文件头。
- **回滚**：拆分类提交保持小粒度，失败 `git revert` 对应提交；目录迁移失败回退整个 R3 迁移提交。

#### YELLOW-3 旧 DSH Bot（`ui/bots` 与 DS Bot 协议）

- **路径**：`dsh-go/app/lib/ui/bots/`（29 文件 227,432 B）、`state/bots_state.dart`、`ui/chat/dsh_ui/`、`packages/dsh_client/lib/src/dsbot_api.dart` 及相关旧测试/文档；具体状态文件以 `git grep -l 'dsbot_api\|bots_state'` 为准；归类统计口径为 57 文件 807,354 B。
- **当前用途**：DSH Go 旧版多 Bot 页面/群聊与 DS Bot 可交互回复视图（`dsh_ui`），与当前官方 MiniMax Bot 的 `lib/bot` 是两套实现。
- **依赖证据**：默认 `BotEntry()` 只走 `lib/bot/bot_app.dart`；旧 `ui/bots`、`dsh_ui` 仍在 `RootGate`/旧 shell 静态闭包；`THIRD_PARTY_NOTICES.md` 记录 `dsh_ui_model.dart`、`dsh_ui_reply.dart`、`dsh_ui_chart.dart`、`dsbot_api.dart`、`GuestSetup.kt`、`bot_mention.dart` 等派生自 DS Bot（Apache-2.0，已修改），必须保留版权头与 NOTICE；项目目标包含本机多 Bot，旧群聊基础设施后续可能复用。
- **建议处理**：YELLOW 保留，R2/R3 不删；确认复用则迁移到 mbot 的 Bot 模型/服务；确定不复用则先解除 `RootGate`/旧 UI/测试/文档引用，再按 BLUE 保留声明前提下删除派生实现。不得按“未接默认入口”判废弃。
- **风险等级**：中。删除会破坏旧 shell 编译、`dsh_ui` 测试、Apache-2.0 通知对应关系，或丢失多 Bot 复用资产。
- **预计释放空间**：当前 0；`ui/bots` 约 222 KiB、`ui/chat/dsh_ui` 与测试 golden 另计，不纳入安全清理。
- **验证**：`git grep -n 'dsbot_api\|bots_state\|dsh_ui'`；运行 `test/chat/dsh_ui/**` 与 `test/bots/**` 相关部分；核对 `THIRD_PARTY_NOTICES.md` 与文件对应。
- **回滚**：按小提交 `git revert`；许可证/版权文本不随代码删除误删。

#### YELLOW-4 DSH Remote 远程控制基础设施

- **路径**：`dsh-go/packages/dsh_remote/`（55 文件 518,762 B）、`dsh-go/app/lib/remote/`（13 文件 103,609 B）、`app/lib/ui/remote/`（9 文件 104,873 B），合计 77 文件；另含 `LICENSE-ds-harness-remote` 与 `test/remote`。
- **当前用途**：远程 Host 登录、设备身份、Host 列表、Noise IK 安全通道、Relay/WebRTC 传输、SSH/relay 配置与旧 UI；当前 `BotEntry` 未接通远程控制。
- **依赖证据**：`state/hosts_state.dart:9-23,376-379` 引用 `remote/*` 与 `dsh_remote`；`ui/shell/root_gate.dart:15,22` 仍把远程路径放入旧门控；`bunny_settings.dart:11` 直接导入 `remote/secret_store.dart`；`THIRD_PARTY_NOTICES.md` 与 `LICENSE-ds-harness-remote` 明确 ds-harness-remote 为 MIT；WebRTC/flutter_webrtc 及其通知仍在随包依赖；交接文档明确不要误删远程控制基础设施。
- **建议处理**：R2 不删；R3 将 `dsh_remote` 合并到根 `packages/dsh_remote` 并保留 `LICENSE-ds-harness-remote`；R4 前不要删 `remote/secret_store.dart`，待 mbot 自有密钥存储模块替代并测试后再评估旧远程 UI/包；未来远程控制优先复用协议与 WebRTC 传输。
- **风险等级**：中高。误删破坏 `hosts_state`/`RootGate` 编译、`bunny_settings` 导入、远程测试与 WebRTC 许可声明。
- **预计释放空间**：当前 0（保留待接）；即使未来完全不接也需先解除引用并保留 MIT 许可，测试 golden 不能直接删。
- **验证**：`git grep -n 'dsh_remote\|remote/secret_store\|hosts_state'`；运行 `dsh_remote` 包测试（工具链可用时）；核对 APK 依赖中 flutter_webrtc/WebRTC 与 `app/assets/licenses/webrtc-150.7871.04.md`。
- **回滚**：包迁移单独提交，失败 `git revert`；不改许可文件。

#### YELLOW-5 旧插件管理系统、SDK、市场与示例

- **路径**：`dsh-go/app/lib/plugins/`、`dsh-go/app/lib/ui/plugins/`、`state/plugins_state.dart`、`dsh-go/sdk/`（含 `plugin-kit/` 76 文件 641,913 B）、`dsh-go/market/`、`dsh-go/examples/`，合计 262 文件 2,086,133 B；插件测试 `app/test/plugins`（204 文件）与 `test/ui_config` 另计。
- **当前用途**：DSH Go 原生插件协议/设置 UI、`lib/plugins` UI seam、`sdk/plugin-kit` 插件作者工具与 schema、`market` 市场索引维护源、`examples` 示例与 e2e。
- **依赖证据**：`lib/bot/bot_plugins.dart` 的 `BotPluginsPort` 在 `api == null` 时抛 `plugin_runtime_unavailable`/`android_plugin_execution_not_ready`，`bot_settings_hub.dart` 仍挂载插件页；`packages/dsh_client` 的 `mcode_plugins_api.dart` 与 `ui/plugins` 已在库；`docs/handoff/NEXT-AGENT.md:92-97` 明确插件市场是未完成目标，缺可信端点与 Android 执行策略，不得按未跑通判废弃；`app/test/plugins/native/native_icons_test.dart:48`、`test/plugins/sdk_parity_test.dart:1-15` 直接读 `sdk/plugin-kit/schema` 与 `test/parity`；`sync-skill.mjs` 生成 `app/assets/skills/dsh-go-plugin/`；`wire-check.sh` 引用 `runtime/tests` 与 `examples/plugins/e2e`；`sdk/plugin-kit/LICENSE` 为 MIT，`market/README.md` 说明未来拆出 `ccch1mneyyy/dsh-go-market`。
- **建议处理**：YELLOW/GRAY + BLUE 保留；R3 将 `sdk`、`market`、`examples` 原样迁到根，不把 `sdk` 并入 `packages`（`sync-skill.mjs` 以 `../..` 定位根 `app`）；`market` 拆出独立仓库须单独评审并保留校验策略；R2 不删市场/SDK/示例。
- **风险等级**：中。误删破坏 skill 生成物、插件测试、市场索引与示例；改层级会打断 `sync-skill.mjs` 与 `app/test/plugins` 相对路径。
- **预计释放空间**：当前 0；若未来市场拆出独立仓库，仓库内 `market/` 610,432 B 可评估，但需迁移与引用校验，不计入当前安全清理。
- **验证**：`git grep -n 'sdk/plugin-kit\|plugin_runtime_unavailable\|android_plugin_execution_not_ready\|dsh-go-market'`；`node sdk/plugin-kit/scripts/sync-skill.mjs --check`；`flutter test app/test/plugins app/test/ui_config`；核对 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
- **回滚**：按迁移/拆出提交 `git revert`；许可与来源文件不误删。

#### YELLOW-6 手机操控功能

- **路径**：`dsh-go/app/lib/phone/`（2 文件 39,795 B）、`app/lib/ui/phone/`（13 文件 140,371 B）、Android `app/android/app/src/main/kotlin/.../phone/`（69 文件 752,332 B）、`app/test/phone/`（105 文件 40,418,131 B，多为 golden）、Android strings/overlay/资源（`i18n_strings.xml` 与 `ic_pet_*` 等），统计口径 189 文件 41,350,629 B（不含 strings 与少量资源）。
- **当前用途**：旧“手机操控”功能：无障碍读屏/操作、控制浮层、Shizuku/自连 ADB 不打扰模式、Phone UI 与测试。
- **依赖证据**：`README.md:3` 写明产品目标“不做手机操控或通用 MiniApp 容器”，`NEXT-AGENT.md` 同样不采用；`AndroidManifest.xml:14-36` 用 `tools:node="remove"` 移除写安全设置/存储/Shizuku/悬浮窗权限，`:265` 移除 `rikka.shizuku.ShizukuProvider`，`test_scope/test_bot_manifest.py` 锁定这些组件必须 remove；但 `MainActivity.kt` 的 `provideFlutterEngine` 仍 `engine.plugins.add(PhonePlugin())` 并导入 `phone.PhonePlugin`，`proguard-rules.pro` 保留 `phone.background.**`，`app/android/app/build.gradle.kts:175-182` 仍依赖 Shizuku/libadb-android/Conscrypt/BouncyCastle；`THIRD_PARTY_NOTICES.md` 记录了 Phase 作者许可、DSHA/MIT、Shizuku/MIT、libadb-android/Apache-2.0+LGPL 等。
- **建议处理**：R2/R3 不删，随 `app/` 平移；后续单独设计“移除手机操控”变更：先移除 `MainActivity` 的 `PhonePlugin` 注册/导入与旧 `RootGate`/UI 引用，再删 Kotlin `phone/`、Dart `lib/phone`/`ui/phone`、strings/overlay 资源、`test/phone`，更新 `test_scope`/ProGuard/`build.gradle.kts` 依赖，最后才同步修订 `THIRD_PARTY_NOTICES.md`；不得因 `test/phone` 体积大先删测试。
- **风险等级**：高。跨 Kotlin/Dart/Manifest/Gradle/ProGuard/测试/许可；误删导致编译失败、Manifest 契约测试失败、APK 依赖变更与法律声明不准确。
- **预计释放空间**：当前 0；完整移除后理论约 `41,350,629 字节`（约 39.44 MiB，主要 `test/phone` 40,418,131 B）加 strings/资源；APK 体积收益需 R6 实测，不猜测。
- **验证**：`python3 -m unittest discover -s app/test_scope -v`；Android/Flutter 工具链编译 `:app:compileX64DebugKotlin` 并跑受影响测试；检查合并 Manifest 权限/provider/组件与 `test_scope`；核对 Gradle 依赖树与 `THIRD_PARTY_NOTICES.md`/许可页测试。
- **回滚**：拆成“移除注册→删代码→删测试→清依赖/许可”多个小提交分别 `git revert`；许可修改需人工复核，不与代码清理混同一提交。

#### YELLOW-7 旧桌宠/社区/分享页面与受限品牌素材

- **路径**：页面 `app/lib/pets/`、`ui/pets/`、`lib/forum/`、`ui/forum/`、`ui/community/`、`share_code/`、`share_hosted/`、`ui/share/`、`ui/share_code/`、`ui/share_hosted/`，共 86 文件 1,050,781 B；受限品牌/美术素材合计 15,871,879 B（约 15.14 MiB）：`app/tool/pet_src/`（72 文件 4,520,006 B）、`app/tool/whale_src/`（4 文件 628,971 B）、`app/assets/pets/`（44 文件 490,559 B）、`assets/whale/`（5 文件 306,830 B）、`assets/star/`（1 文件 131,192 B）、`assets/brand/`（4 文件 12,187 B）、`res/mipmap-*`（68 文件 569,165 B）、`res/drawable/ic_launcher*`（5 文件 5,486 B）、`lib/ui/shell/brand_glyph.g.dart`（7,057 B）、`docs/assets/`（76 文件 9,200,426 B）。
- **当前用途**：旧 DSH Go 桌宠（Deepy 小鲸鱼、鲸娘）、宠物源素材、品牌图形/启动图标、求 Star 弹窗、社区/论坛内容、分享码/托管分享与展示图片。
- **依赖证据**：`dsh-go/ASSETS.md` 明确源码 AGPL-3.0，但 DSH Go 品牌图形、Deepy、鲸娘、鲸鱼尾巴（含 DeepSeek 官方图标）与 `docs/assets/` 展示素材不在 AGPL 授权内，修改版再发布必须替换/取得授权；`pubspec.yaml` 仍打包 `assets/pets/deepy-whale/`、`assets/pets/whale-girl/`、`assets/star/`、`assets/whale/`、`assets/tiles/glassy/`、`assets/islands/`、`assets/skills/...` 等；`bunny_art.dart` 与 `docs/assets/bunny/README.md` 表明 Bunny 白兔是自绘替代方向，但当前产品启动图标仍来自主 `mipmap-*`（DSH Go 品牌），仅 `BUNNY_PREVIEW` 的 debug sourceSet 覆盖 `src/bunny/res`；旧桌宠/论坛/分享页仍在 `RootGate`/旧 shell/测试/静态闭包中；`app/assets/mbot/` 是 MiniMax Bot MIT 素材，与受限素材不同，必须保留 `LICENSE.minimax-bot`。
- **建议处理**：R2/R3 不删；R4 以自有 Bunny 图形/图标替换 `assets/brand`、`brand_glyph.g.dart`、`mipmap-*` 启动图标、`assets/pets`、`assets/star`、`assets/whale` 及 `pubspec.yaml` 引用，验证通过后再删不再引用的 E 类素材并更新 `ASSETS.md`（保留 MiniMax MIT 素材及许可）；`docs/assets` 若留在仓库仅作文档需保留来源说明且不打包进 APK；旧桌宠/论坛页面作为独立功能在 R4 后另行决定。
- **风险等级**：高（发布合规风险）。误删 MiniMax MIT 素材/许可、误用 DSH Go 品牌/DeepSeek 鲸鱼商标、漏改启动图标或 pubspec 资源路径会造成法律风险或 Flutter 构建失败；先删素材会破坏 pubspec/测试/生成器。
- **预计释放空间**：当前 0；替换完成后受限素材 15,871,879 B 与旧页面 1,050,781 B 可再评估，但不属于 R2 安全清理，不得把 15.14 MiB 计入“可安全清理”。
- **验证**：按 `ASSETS.md` 列替换清单；`git grep` 每个素材路径在 `pubspec.yaml`/`lib`/`tool`/测试中的引用；R4 运行 Flutter 图标/启动/宠物/分享测试与真机/模拟器检查；发布前人工确认 APK 无 DSH Go/Deepy/鲸娘/DeepSeek 受限素材。
- **回滚**：按图标、宠物、分享、启动图拆分提交；旧素材保留到替换验证通过后再删；失败 `git revert` 对应提交并恢复素材。

#### YELLOW-8 SHA-256 精确重复资源与模块副本

- **路径/规模**：76 组、177 文件、理论浪费 1,751,321 B（约 1.67 MiB）：mbot skins 11 组 1,031,895 B；SDK/market/bridge schema+kit 25 组 479,162 B；测试 golden/fixture 3 组 103,012 B；其他 37 组 137,252 B。
- **当前用途**：重复副本分别服务于 Flutter 打包素材、上游 vendor 快照、SDK/market schema 同步与测试 golden；代表例子：`app/assets/mbot/skins/{bubble,fuzzy,glass,gold,jade,moon,pixel,plush,smiley,toys,waffle}.png` 与 `runtime/vendor/minimax-bot/miniapp/client/skins/` 同名同内容；`app/assets/skills/dsh-go-plugin/kit-schema-view.schema.json`、`sdk/plugin-kit/schema/view.schema.json`、`market/vendor/native-schema/view.schema.json` 三份相同（各 43,750 B）；测试 `test/launch/goldens/launch_handover_light.png` 与 `launch_icon_mist_handover.png` 相同（各 81,201 B）。
- **依赖证据**：`app/tool/sync_mbot_artwork.py` 以 `VENDOR = APP.parent / 'runtime/vendor/minimax-bot'` 为源生成/校验 `app/assets/mbot/skins`；`sync-skill.mjs` 从 SDK 生成 `app/assets/skills/dsh-go-plugin`；`market/vendor/native-schema` 与 schema 三份同步；测试直接引用 corresponding golden；vendor 快照是上游 pin 的一部分，不可单方面改。
- **建议处理**：R2 不删任何副本；R3/R4 为每组确定唯一真源：skins 以上游 vendor 为真源，通过 `sync_mbot_artwork.py` 生成/校验 `app/assets/mbot/skins`；SDK/skill 以 `sdk/plugin-kit` 为真源，`market/vendor/native-schema` 与 app skills 通过同步脚本生成并加 `--check`；golden 去重需改测试引用并解决命名语义；每次只处理一组，附哈希/测试证据。
- **风险等级**：中。误删 vendor 副本破坏上游 pin/完整性；误删 app 素材导致 APK 缺资源或生成器校验失败；误删 SDK schema 破坏插件测试与 skill 生成；误删 golden 破坏视觉回归。
- **预计释放空间**：理论 1,751,321 B，当前安全释放 0；生成式去重可能只减少仓库跟踪副本，不改变 APK 体积。
- **验证**：改动前后 `python3 tooling/refactor-audit/inventory.py` 比较 duplicates；`sync_mbot_artwork.py --check`（如支持）、`node sdk/plugin-kit/scripts/sync-skill.mjs --check`；相关 `flutter test test/plugins test/launch test/media`；核对 vendor 文件 SHA-256 与 `ARTWORK-SOURCES.json`。
- **回滚**：每组单独提交，失败 `git revert`；不得借去重升级/替换上游快照。

#### YELLOW-9 文档中的原型/旧 DSH 过时说明

- **路径**：根 `README.md`（原型章节）、根 `AGENTS.md`、`docs/DEVELOPMENT.md`、`docs/HANDOFF.md`、`docs/UPSTREAM-RUNTIME.md`（末尾仍写“钉点树尚未打包进 APK；dsh-go 内当前仍是 DSH runtime”）、`dsh-go/README*.md`、`dsh-go/AGENTS.md`、`dsh-go/docs/{architecture,changelog,official-parity,release,roadmap}.md` 与 `dsh-go/docs/{design,plugins,guide,testing}` 中旧路径/旧产品说明。
- **当前用途**：项目历史交接、开发命令、上游 pin 说明与旧 DSH Go 上游文档。
- **依赖证据**：`README.md:27-40` 把根 Java 原型列为废弃；`docs/DEVELOPMENT.md:24` 写“根目录 app 是废弃 Java 原型”；`docs/UPSTREAM-RUNTIME.md` 与 `upstream-runtime-pin.mjs`/`upstream-runtime-pin-check.mjs` 存在文档漂移；`docs-links.yml` 会检查 README/docs/tooling/docs-links 相对链接。
- **建议处理**：R2 删除 GREEN-1 时同步修正根 README/AGENTS 中指向已删原型文件的可执行命令/链接（底线是不破坏 `docs-links`）；完整文档体系/品牌文案/钉点说明/开发规范重建放 R5；**不得在 R1/R2/R3 为“修文档漂移”修改 `upstream-runtime-pin.mjs` 或 `docs/UPSTREAM-RUNTIME.md` 的 pin/摘要**，只能等 R5 按批准流程核对后同步。
- **风险等级**：低到中。删除原型后若 README 仍保留 `./gradlew :app:assembleDebug` 会误导并混淆根 `app/` 与迁移后新产品 `app/`；误改 pin 文档会造成校验失败。
- **预计释放空间**：0（文档更新不释放跟踪字节；R5 若删重复上游文档另行评审）。
- **验证**：`python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；人工核对 README/AGENTS 与实际文件；R5 前运行 `upstream-runtime-pin.test.mjs` 确认 pin 文档未被误改。
- **回滚**：文档提交单独 `git revert`；pin 文档不随意回退或重写。

### 2.3 GRAY（证据不足，需进一步确认）

#### GRAY-1 15 个 Dart 静态不可达文件

- **路径（15 文件、83,523 B，均在 `dsh-go/app/` 下）**：`lib/bot/bot_settings.dart`（4,378 B）、`lib/dev/minimax_bot_main.dart`（2,442 B）、`lib/dev/pet_actions_probe_main.dart`（15,612 B）、`lib/dev/pet_probe_support.dart`（12,876 B）、`lib/dev/remote_p2p_probe_main.dart`（5,071 B）、`lib/dev/runtime_probe_main.dart`（6,818 B）、`lib/dev/seams_e2e_main.dart`（2,422 B）、`lib/state/plugin_config/plugin_config_memory.dart`（9,407 B）、`lib/ui/bots/drawer_row.dart`（3,130 B）、`lib/ui/common/glass_pill.dart`（3,122 B）、`lib/ui/plugins/islands/islands.dart`（613 B）、`lib/ui_config/ui_config.dart`（514 B）、`lib/ui_config/ui_config_labels.dart`（3,611 B）、`lib/ui_config/widgets/from_ui_json_badge.dart`（3,827 B）、`lib/ui_config/widgets/ui_config_status.dart`（9,680 B）。
- **当前用途**：旧 Bot 设置页/旧 UI 辅助组件、开发探针入口、plugins islands、ui_config 组件与测试支撑。
- **依赖证据**：从 `main.dart` 的静态 Dart import 闭包不可达（`lib` 813 个 Dart 文件中 798 可达、15 不可达）；但 `.github/workflows/bot-settings.yml:4,27,36` 明确把 `app/lib/dev/minimax_bot_main.dart` 列入触发路径与 `flutter analyze` 目标；`bot_settings.dart` 可能被旧设置页/测试按字符串/条件入口引用；`plugin_config_memory.dart` 像测试内存实现；`glass_pill.dart` 为 PiPilot 派生文件；`ui_config/*` 与 `test/ui_config` 对应；`dev/*` 是人工探针入口；静态闭包不解析测试 import、`--target`、文档命令、反射/动态调用与 CI 路径过滤。
- **建议处理**：GRAY，**不得仅凭静态不可达列为 GREEN 或 R2 删除**；R3/R4 对 15 个文件逐个执行全仓引用审计（`lib`、`test`、`tool`、`.github`、`docs`、脚本/文档命令），确认无 CI/文档/测试入口后再合并到同主题清理批次；`lib/dev/minimax_bot_main.dart` 当前被 CI 使用，至少保留到 `bot-settings` 工作流迁移/重写完成。
- **风险等级**：中。误删导致 `bot-settings.yml` analyze 失败、测试无法导入、探针命令失效或 PiPilot 派生文件版权头丢失。
- **预计释放空间**：当前 0；逐项证明后合计最多 83,523 B（约 81.6 KiB）。
- **验证**：`git grep -n 'bot_settings.dart\|minimax_bot_main\|pet_actions_probe_main\|plugin_config_memory\|glass_pill\|from_ui_json_badge\|ui_config_status'`；检查 `.github/workflows` 与 `docs` 中 `--target`/`-t` 命令；Flutter 工具链可用时执行 `flutter analyze` 与相关 `flutter test`。
- **回滚**：逐个文件/小批次单独提交，失败 `git revert`。

#### GRAY-2 Node 动态打包与生成器引用无法静态排除的模块

- **路径**：`dsh-go/runtime/minimax-bot-host/`（119 文件 1,397,531 B）、`tooling/mobile-runtime-bundle/build.mjs`、`runtime-build-plugin.mjs`、`runtime/vendor/minimax-bot/`、`tooling/android-node-probe/bunny-preview.mjs` 等。
- **当前用途**：官方 runtime 宿主、esbuild seam、Bunny Preview 与上下文/SQLite/FD 等运行时模块。
- **依赖证据**：从 `mobile-runtime-entry.mjs` 静态相对导入仅见 3 个文件，但 `build.mjs` 通过 `@mbot/compiled-host` alias 与 `runtime-miniapp-index`/`runtime-sqlite-*` 等 esbuild seam，`bunny-preview.mjs` 可达额外 45 个 host/tooling 文件；产品 bundle 依赖 `package-lock.json`、`esbuild`、`photon-node`、`@mbot/compiled-host` 与官方 upstream partial bundle；产品 CI 用显式 `node --test`/Python 测试列表覆盖。
- **建议处理**：GRAY；禁止按“静态扫描不到”删除 host/tooling/vendor 文件；若需清理旧 DSH 插件/旧宿主代码，先建立构建级依赖清单（esbuild metafile + CI 测试映射 + upstream pin 树检查），再逐项确认；R3 迁移后运行 `build.mjs`/`prepare-probe.py` 与 CI 验证。
- **风险等级**：高。漏删一个动态/别名入口会造成运行时启动失败或安全校验失效，且可能改动上游 pin 内容。
- **预计释放空间**：当前 0（完成构建级依赖审计前不评估）。
- **验证**：以 `tooling/mobile-runtime-bundle/build.mjs` 产出的 `mobile-manifest.json` `inputs` 与 metafile 为准；运行 `bot-host.yml` 全部 Node/Python 测试与 `upstream-runtime-pin-check`；比对 `runtime/vendor/minimax-bot` 与 upstream pin tree。
- **回滚**：不做静态删除；任何动态依赖清理以独立提交 `git revert`。

### 2.4 RED（当前产品核心/完整性契约，必须保留）

#### RED-1 26 项核心功能及其测试、构建工具

- **路径**：`app/lib/bunny/`、`app/lib/bot/`、`runtime/minimax-bot-host/`、`runtime/vendor/minimax-bot/`、`runtime/native-node/`、`runtime/native-sqlite/`、Android `model/`/`isolation/`/`bot/`/`runtime/`、`app/test/bots`/`test/chat`/`test/phone` 之外的有效测试、`tooling/mobile-runtime-bundle`、`tooling/android-node-probe`、`tooling/build-apk.sh` 等工作区关键路径；完整清单见 `CORE-PROTECTION.md`。
- **当前用途**：Bunny 主聊、官方 MiniMax Code 运行时、四协议自定义供应商、Android 独立 UID isolatedProcess、原生凭据/模型通道、B4 长期记忆、MMX 工具、历史搜索/原文回溯、选择性历史清理、后台任务/多轮会话、思考与工具调用详情、消息排队/排序/插话/撤回、权限确认/用户问答、分类通知/点击定位、独立设置页、模型快选/自动归档、资料空间/文件管理、多选分享/回收站/恢复、Space、1–4 并行任务调度、独立复核、定时任务、SQLite 双库/压缩、上下文管理、附件/文件授权/安全隔离、以及全部有效测试和构建工具。
- **依赖证据**：`main.dart:25-40`（默认 `BotEntry()`，`BUNNY_PREVIEW` 仅用于 x64 debug 预览）；`app.dart`/`bunny_home.dart` 静态闭包；Android `MainActivity.kt`/`RuntimePlugin.kt`/`BotRuntimeService.kt`/`IsolatedBotService`/`RuntimeDatabaseFiles.kt`/`NativeRuntimePublication.kt`；`runtime/minimax-bot-host/mobile-runtime-entry.mjs` 的 FD/路径校验；`runtime/minimax-bot-host/runtime-sqlite-binding.mjs`；`CORE-PROTECTION.md` 的两张表（五类模块归档、26 项保护表）。
- **建议处理**：R2–R6 全程保留并回归；任何目录移动只改路径，不改这些功能的协议/存储/权限/隔离行为；性能优化或重写另立需求，不能以“独立化”为名删减。
- **风险等级**：极高。误删/误改会直接破坏产品启动、数据持久化、凭据安全或用户可见核心功能。
- **预计释放空间**：0（必须保留；不得计入可清理体积）。
- **验证**：R6 完整 Flutter/Kotlin/Android/Node/Python 测试与真机/模拟器回归；重点验证 `CORE-PROTECTION.md` 的 26 项及双 SQLite/FD/独立 UID/Keystore/通知点击定位/回收站恢复/后台任务调度。
- **回滚**：禁止主动删除；若重构提交误触，立即 `git revert` 并恢复测试基线；保留 R1 基线 `15b880f` 作为对照。

#### RED-2 上游 runtime 钉点、ARM64 候选记录与构建完整性链

- **路径**：`runtime/minimax-bot-host/upstream-runtime-pin.mjs`、`upstream-runtime-pin-check.mjs`、`docs/UPSTREAM-RUNTIME.md`、`runtime/vendor/minimax-bot/`、`runtime/vendor/UPSTREAM.md`、`tooling/android-node-probe/{node-runtime-pin.json,node-source-build.json,node-arm64-source-build.json,node-arm64-candidate.json,sqlite-runtime-pin.json,prepare-arm64-node.py,build-arm64-source.py,verify-source-run.py,verify-arm64-source-run.py}`、`tooling/mobile-runtime-bundle/{prepare-product.py,build.mjs,package-lock.json,license-overrides.json}`。
- **当前用途**：锁定官方 MiniMax Code runtime commit/tree/摘要、控制 x86_64/ARM64 产物信任链、校验用户态源码/候选归档/构建输入与许可证集合；产品 pin `97818b2890b4acae1c6bd1200a226ff506680628` 与 Bunny Preview 素材 pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 必须保持分离。
- **依赖证据**：`prepare-product.py:34-35,129-155,270-298` 校验 pin/摘要/候选；`prepare-arm64-node.py:34-42,111-130` 要求 `producer.inputs` 集合与 `PRODUCER_INPUTS` 完全一致、内容哈希匹配且 `producer.commit` 是 HEAD 祖先；`build.mjs:8-9,18-23,112` 导入 pin 并校验上游 checkout、收集许可；`android-node-arm64-source.yml`/`android-node-source.yml`/`bot-host.yml` 执行这些检查；`docs/UPSTREAM-RUNTIME.md` 与 `upstream-runtime-pin.mjs` 内容必须一致（当前文档末尾存在“钉点树尚未打包”漂移，属 R5 文档修正，不影响 pin 块）。
- **建议处理**：R2/R3 不改任何 pin 常量、摘要、vendor 快照、候选归档摘要/大小或 NDK 版本；R3 只改 `DIRECTORY-MIGRATION.md` 第 5.8–5.9 节列出的 `repoRoot`/`REPOSITORY`/`PROBE` 路径键，且 ARM64 候选记录变更须单独提交并经维护者批准；`docs/UPSTREAM-RUNTIME.md` 的 pin 块在 R5 也不得为了“修文档”而随意改动，必须先通过 `upstream-runtime-pin-check` 设计。
- **风险等级**：极高。路径键/根路径错误会让 ARM64 准入或 product 验证失败；误改 pin/摘要/快照会污染供应链证据并可能违反“不修改上游 pin”的约束。
- **预计释放空间**：0（RED；必须保留）。
- **验证**：`node --test runtime/minimax-bot-host/upstream-runtime-pin.test.mjs`；`node runtime/minimax-bot-host/upstream-runtime-pin-check.mjs --source <pinned-checkout>`；`test_product_inputs.py`/`test_product_arm64.py`/`test_arm64_node_consumer.py`；CI `bot-host`、`android-node-source`、`android-node-arm64-source`；`git diff` 确认 pin/vendor/摘要未变。
- **回滚**：任何改动以独立提交保存，失败 `git revert`；若候选记录审批失败，回滚记录提交并停止 R3 合并；不得 force push 或重写历史抹除证据。

#### RED-3 Android 身份、凭据与旧数据兼容契约（C 类，单独设计）

- **路径**：`app/android/app/build.gradle.kts`（`applicationId`/`namespace`）、Kotlin 包 `io.github.ccch1mneyyy.dsh_app`、`JNI_OnLoad` 查找的 `io/github/ccch1mneyyy/dsh_app/isolation/NativeRuntimePublication`、`ProGuard` keep 规则、双 SQLite 路径（`noBackupFilesDir/minimax-bot-runtime/v2/sqlite/runtime-state.sqlite`、`bunny/data/bunny.sqlite`）、`SharedPreferences`（`minimax_bot_provider`、`bunny_mmx`、`bunny_notice_categories`、`dsh_performance_device`、`phone-privileged-keep`、`FlutterSharedPreferences`）、Keystore alias/AAD（`mbot_provider_v2_$id`、`mbot-provider-v2:$id`、旧 `minimax_bot_provider_v1`）、通知渠道（`dsh-chat-done-2`、`dsh-chat-attention`、`dsh-live`、`mbot_runtime` 等）、FileProvider authority、`dshgo` scheme/MIME 与域名。
- **当前用途**：决定现有安装能否覆盖升级、旧数据/凭据能否解密读取、通知/深链/文件授权是否持续可用；`BRAND-LICENSE-AUDIT.md` 列为 C 类高风险标识。
- **依赖证据**：`build.gradle.kts` 中 `applicationId = "io.github.ccch1mneyyy.dsh_app.mbot"` 与 preview `.bunny.preview`；`MainActivity.kt`/`BotProviderStore.kt`/`BotSettingsStore.kt`/`BunnyMmx.kt`/`BunnyNoticePreferences.kt`/`notify/ChatNotifier.kt`/`notify/LiveActivity.kt`/`RuntimeDatabaseFiles.kt`/`RuntimePrivateDirectory.kt`/`NativeRuntimePublication.kt`；`app_links.dart`/`plugin_links.dart`/`page_links.dart`；完整证据与行号见 `BRAND-LICENSE-AUDIT.md`。
- **建议处理**：R2/R3 严格不动；R4 只处理 A/B/E 类展示/工程标识与素材，不把 C 类与普通改名混合；如未来确需修改 `applicationId`/`namespace`/JNI/数据库/SharedPreferences/Keystore/通知渠道/scheme，另立迁移设计：评估覆盖升级、数据导出/导入、Keystore 密钥迁移、通知/Deep Link 兼容与回滚，并做真机升级验证。
- **风险等级**：极高。轻率修改会导致现有用户无法覆盖安装或丢失聊天记录/模型密钥/通知设置，JNI/隔离/文件授权失效。
- **预计释放空间**：0（必须稳定保留；改名不带来可清理空间）。
- **验证**：`git diff` 确认 R3 不触碰这些标识；R4/R6 在真机/模拟器验证覆盖升级、旧库可读、Keystore 解密、通知渠道与 Deep Link/FileProvider；专项设计需独立测试。
- **回滚**：C 类迁移若启动，必须使用独立分支/设计文档、备份与可回滚安装方案；在未批准前保持原值，出错即回退到未改身份版本。

### 2.5 BLUE（许可证、版权、来源，必须保留）

#### BLUE-1 许可证、版权头、第三方通知与来源说明

- **路径**：`dsh-go/LICENSE`（AGPL-3.0，R3 迁到根 `LICENSE`）、`dsh-go/THIRD_PARTY_NOTICES.md`、`dsh-go/ASSETS.md`、`sdk/plugin-kit/LICENSE`（MIT，DSH-TUI/ccch1mneyyy）、`packages/mbot-workspace-guard/LICENSE`（MIT）、`packages/dsh_remote/LICENSE-ds-harness-remote`（MIT）、`examples/plugins/*/LICENSE`、`market/vendor/native-schema/LICENSE`、`runtime/media/dsh-media/LICENSE`、`app/assets/mbot/LICENSE.minimax-bot` 与 `runtime/vendor/minimax-bot/LICENSE`（MiniMax MIT）、`app/assets/licenses/webrtc-150.7871.04.md`（788,358 B）、`app/tool/icons/phosphor/LICENSE`、`app/assets/fonts/OFL.txt`、各源文件 `SPDX-License-Identifier` 与 `Portions derived from` 版权头、`app/lib/ui/common/third_party_licenses.dart`、`ui/settings/font_licenses.dart`。
- **当前用途**：满足 AGPL-3.0 与第三方 MIT/Apache-2.0/BSD-3/OFL/WebRTC/GPL/LGPL 等许可的分发通知、来源标注与修改声明；`ASSETS.md` 同时说明 E 类品牌素材不随 AGPL 授权。
- **依赖证据**：`THIRD_PARTY_NOTICES.md` 覆盖 PiPilot、DeepSeek Harness、DS Bot、ds-harness-remote、DSHA、Phase、discourse_docker、Phosphor、Material Icons、JetBrains Mono、WebRTC、PRoot、libtalloc、libandroid-shmem、Ubuntu/Node/CPython/pnpm 等；`build.mjs:112` 把 `LICENSE` 与 `runtime/vendor/minimax-bot/LICENSE` 写入随包通知；`prepare-backup.py:259-260`/`prepare-probe.py:145` 复制根 `LICENSE`、vendor 与 guard 许可；`third_party_licenses.dart`/`font_licenses.dart` 在应用许可页读取；`docs/refactor` 的审计也可能引用这些文件。
- **建议处理**：R2/R3/R4 均不改写许可证正文、不删通知文件、不删派生文件头；R3 仅把 `dsh-go/LICENSE` 原样迁到根 `LICENSE`、把 `ASSETS/THIRD_PARTY_NOTICES` 迁到根并保留全部条款；R4 品牌替换时保留原有限制说明并补充新素材来源；R5 才更新内部路径引用/说明文字，且变更需过 `docs-links` 与许可页测试；任何实际移除代码/依赖后才同步移除对应通知，不能提前删声明。
- **风险等级**：高（法律/合规）。误删或漏发通知会造成许可证违规；把 BLUE 当普通残留清理是明确禁止事项。
- **预计释放空间**：0（不可按清理计；许可文本与声明必须保留）。
- **验证**：`git diff` 确认许可证正文与版权头未改；`node --test runtime/minimax-bot-host/upstream-runtime-pin.test.mjs` 与 CI `bot-host`；检查 `THIRD-PARTY-NOTICES.txt` 仍含全部许可；Flutter 许可页测试/人工核对 `ASSETS.md`/`THIRD_PARTY_NOTICES.md` 与实际依赖对应。
- **回滚**：若误改/误删，从 R1 基线 `15b880f` 恢复原文件并 `git revert` 相关提交；不得以“精简许可”为由保留删除。

### 2.6 分类处理边界提醒

- 尚未接通 ≠ 废弃：官方插件市场/SDK、OAuth、Sub-Agent、DSH Remote 远程控制基础设施均按 YELLOW 保留，不得因当前 `BotEntry` 未接通而删除。
- 源码体积小、测试体积大：`app/test` 333,036,954 B（含 1,007 个 PNG，其中 1,005 张为 golden 基准图）属于 RED 测试资产，清理前必须先证明测试被替代且视觉回归覆盖不丢失；不得为了“减小仓库”直接删 golden 或 `test/phone`。
- 文档中的历史/pin 说明属于 YELLOW-9/BLUE 交叉项：修文档不得改 pin 值；R1 只审计，不修改。

## 3. 分阶段执行方案

> 以下阶段均以 R1 基线 `15b880f` 及 R1 审计提交为起点；每阶段单独分支/提交、单独验证、可独立回滚；不重写历史、不 force push。本轮（R1）只写审计文档，不执行 R2–R6。

### 3.1 R2：安全清理废弃模块与冗余资源

**范围**：只做 GREEN-1 与其必需的文档引用同步（YELLOW-9 的 R2 部分）。不做目录迁移、不删 YELLOW/GRAY、不改品牌/身份/依赖/pin、不构建 APK。

**可直接执行的任务**：

1. **开工检查**：确认当前在 `feat/t-plugins`、工作区干净、R1 审计提交已在 HEAD；用 `git ls-files` 确认 GREEN-1 的 18 个文件仍全部存在；先跑一次 `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links` 记录基线（预期通过）。
2. **删除 18 个原型文件**：用 `git rm` 删除根 `app/`（7 文件）、`tests/`（3 文件）、`gradle/`（2 文件）、`gradlew`、`gradlew.bat`、根 `build.gradle`、`settings.gradle`、`gradle.properties`、`.github/workflows/android.yml`；文件清单与逐文件字节见 `CLEANUP-CANDIDATES.md` `2` 明细表。提交信息建议明确 “remove legacy root Java prototype”（提交信息不改变本轮 R1 的固定提交要求）。
3. **同步根文档**：更新 `README.md` 中“原型构建/本地 Agent 测试”章节，删除或改写仍指向 `./gradlew :app:assembleDebug`、根 `app/`、`tests/` 的可执行命令和链接，保留“原型已移除”的历史说明；检查 `AGENTS.md`、`docs/DEVELOPMENT.md`、`docs/HANDOFF.md` 中“根 app 是废弃 Java 原型”等表述是否需要同步为“已于 R2 移除”；**不要修改 `docs/UPSTREAM-RUNTIME.md` 的 pin 块、`dsh-go/LICENSE`/`THIRD_PARTY_NOTICES.md`/`ASSETS.md` 正文、产品构建脚本**。
4. **验证**：`git status --short` 仅见 R2 删除/文档修改；`git ls-files` 确认 18 个路径消失且其余 9 个工作流仍在；`git grep -n 'com\.example\.minimaxbot\|:app:assembleDebug'` 无产品/文档中的可执行残留（历史说明若保留需明确“已移除”）；`python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links` 通过；若环境可用，额外运行 `python3 -m unittest discover -s tooling/docs-links -p 'test_*.py' -v`。
5. **验收标准**：提交仅包含 18 个删除文件与小型文档修订；不包含任何 `dsh-go/` 移动、不包含 YELLOW/GRAY 删除、不包含依赖/构建逻辑/许可证/身份修改；9 个产品工作流定义保持完整。
6. **回滚**：R2 提交独立且未与其他重构混合；未推送用 `git checkout -- <paths>` 或 `git reset --hard <R1 提交>`；已推送用 `git revert <R2 提交>`；不 force push。

**R2 明确不做**：删除 `runtime` 旧目录、删除 `ui/state`、手机操控、DSH Remote、插件/SDK/market、重复资源、15 个静态不可达 Dart 文件；移动 `dsh-go/`；修改品牌、applicationId/namespace/JNI、上游 pin、许可证；这些分别属于后续阶段或专项设计。

### 3.2 R3：工程目录迁移与构建链调整

**前置门禁**：R2 已合并、9 个工作流通过；记录 R2 后基线 SHA；确认 `DIRECTORY-MIGRATION.md` `5.9` 的 ARM64 候选记录路径迁移已获批准（否则暂停移除 `dsh-go/` 的合并）。

**步骤与任务**：

1. **纯移动提交**：按 `DIRECTORY-MIGRATION.md` 第 4 节用 `git mv` 把 `dsh-go/app`→`app`、`dsh-go/runtime`→`runtime`、`dsh-go/packages/*`→`packages/*`、`dsh-go/tooling/*`→`tooling/*`、`dsh-go/sdk`→`sdk`、`dsh-go/market`→`market`、`dsh-go/examples`→`examples`；按第 4.4 节分流 `dsh-go/docs`；把 `dsh-go/LICENSE`→根 `LICENSE`、`dsh-go/ASSETS.md`/`dsh-go/THIRD_PARTY_NOTICES.md`→根；上游 `README/AGENTS/CONTRIBUTING` 与冲突文档/素材移到 `docs/upstream/dsh-go/`；合并 `.gitignore` 并删除 `dsh-go/.gitignore`。不修改业务代码/构建逻辑（可为纯移动提交暂时接受测试失败，但不得合并）。
2. **路径修复提交**：逐项完成 `DIRECTORY-MIGRATION.md` 第 5.1–5.8 节的清单，**尤其**：`app/pubspec.yaml` 的 `mbot_settings` 路径；`workspace.mjs` 导入；`upstream-runtime-pin-check.mjs` `repoRoot`；`prepare-probe.py` guard 许可路径；`prepare-product.py` `REPOSITORY`；`bundle-bot-service.mjs` `repo`；`probe-bundle.test.mjs` 许可路径；`run-bunny-device.py` `REPO` 与 `app = REPO / 'app'`；`bunny-context-concurrency.test.mjs` 模块地址；`verify-source-run.py`/`verify-arm64-source-run.py` `ROOT`/`INPUTS`；9 个工作流的触发路径/工作目录/命令；`docs` 搬移后的相对链接。
3. **ARM64 候选记录专项提交**：按 `5.9` 更新 `prepare-arm64-node.py` `PROBE`/`PRODUCER_INPUTS`、`build-arm64-source.py` `REPOSITORY`、`test_arm64_node_consumer.py` `PROBE`、`node-arm64-candidate.json` 四个 `producer.inputs` 键、`verify-arm64-source-run.py` `INPUTS`；如四个 producer 输入文件字节未变则记录哈希不变，提交说明列出旧键→新键映射与校验证据；若任一内容变化，停止并重新评审/重跑产线；不得修改 pin 常量/上游 vendor。
4. **排除项**：不删除 YELLOW-1..9、不处理 15 个 GRAY Dart 文件、不改 A/B/C 类品牌/身份、不删除旧 `opt/dsh-go` 设备路径、不重建 `site/`、不创建空 `third_party/`、不改 `runtime/vendor/minimax-bot` 内容。
5. **验证与验收**：执行 `DIRECTORY-MIGRATION.md` `6.2` 全部门禁：`git grep` 路径残留、`docs-links`、Python/Node 测试、`upstream-runtime-pin` 检查、9 个工作流、`LICENSE` 字节比对、`applicationId`/`namespace`/JNI/数据路径未变、`test_arm64_node_consumer.py`/`test_product_arm64.py` 通过；确认 `git diff 15b880f -- runtime/minimax-bot-host/upstream-runtime-pin.mjs docs/UPSTREAM-RUNTIME.md runtime/vendor/minimax-bot` 为空（除 `upstream-runtime-pin-check.mjs` 的 `repoRoot` 修正外，pin 文件自身无 diff）。任何一项失败均不得合并。
6. **回滚**：按提交 1→2→3（逆序）`git revert`；保留 R2 后基线标签/分支；不 force push；若目录移动已合并但 ARM64 记录审批失败，先回滚专项提交并暂停后续阶段，不回滚证据。

### 3.3 R4：品牌独立化与工程命名调整

**范围**：仅处理 `BRAND-LICENSE-AUDIT.md` 的 A/B/E 类，以及为替换素材所需的资源引用与生成器更新；C 类（`applicationId`、`namespace`、Kotlin/JNI、双 SQLite、SharedPreferences、Keystore、通知渠道/scheme/MIME 等）不在本阶段普通改名范围。

1. **A 类展示文案**：替换 `AppInfo.name/wordmark`、`AppStrings.APP_NAME`、`pubspec.yaml description`、`ARB` 中的产品名/关于文案、README/关于页/通知展示名等可安全替换文案；保留 `THIRD_PARTY_NOTICES`/`ASSETS.md` 的来源说明，不删除“基于 DSH Go/MiniMax”许可来源；逐项核对 `BRAND-LICENSE-AUDIT.md` `3.1`。
2. **B 类工程标识**：将 Dart 包名 `dsh_app`（基线统计约 848 文件/4,383 处引用）、31 个 `dsh/*` MethodChannel/EventChannel、插件 skill 名/脚本路径/仓库 URL 等作为**同步原子变更**评估与迁移；每次只处理一组通道/命名并同步 Kotlin/Dart/测试/CI；先做引用清单，不可全局盲替换字符串常量/协议路径（`/dsh-go/v1/...` 等协议路由是否改名需单独兼容设计，不能与展示名混改）。R4 对 B 类的任何改名须保证旧数据/旧插件契约不被破坏，必要时保留兼容别名。
3. **E 类受限素材替换**：按 YELLOW-7 与 `BRAND-LICENSE-AUDIT.md` `3.5` 替换 DSH Go 品牌图形、Deepy/鲸娘/鲸鱼尾巴/DeepSeek 图标、启动图标 `mipmap-*`、`assets/pets`、`assets/star`、`assets/whale`、`brand_glyph.g.dart`、`docs/assets` 展示素材；以自有 Bunny 白兔图形/图标（`docs/assets/bunny`/`app/android/app/src/bunny/res`）或已获授权素材替代；保留 `app/assets/mbot` MiniMax MIT 素材与 `LICENSE.minimax-bot`；替换完成后才可清理不再引用的 E 类素材并更新 `ASSETS.md`。
4. **E 类合规验证**：按 `ASSETS.md` 清单逐项 `git grep` 资源引用；运行图标/启动/宠物/分享/外观相关 Flutter 测试与 golden；在模拟器/真机检查桌面图标、启动图、分享卡、通知图标；发布前人工确认 APK 不包含 DSH Go/Deepy/鲸娘/DeepSeek 受限素材；保留许可页与通知文本完整。
5. **排除项**：不改 `applicationId`/`namespace`/JNI、双 SQLite、SharedPreferences、Keystore、通知渠道 ID、`dshgo` scheme/MIME、FileProvider authority 等 C 类；若要改，另立专门设计文档、迁移/备份/回滚与真机升级验证，不与 R4 混做。
6. **回滚**：按“图标/启动图/宠物/分享/展示文案/单一通道”拆成小提交；旧素材和旧文案保留到替换验证通过再删；失败 `git revert` 对应提交；许可声明修改不得早于实际代码/素材删除。

### 3.4 R5：文档、许可证及开发规范重建

1. **主文档重建**：重写根 `README.md`（产品定位、当前真实入口 `BotEntry`、构建方式、模型/隐私边界、不再包含根原型说明）、`AGENTS.md`（保留保护红线、禁止误删清单、构建/测试约定）、`docs/DEVELOPMENT.md`、`docs/HANDOFF.md`、`docs/handoff/NEXT-AGENT.md` 中过时路径与状态；删除或归档“根 Java 原型”可执行指引；确保所有相对链接可解析。
2. **上游文档定位**：`docs/upstream/dsh-go/` 明确标注为 DSH Go 上游/历史来源说明，不冒充当前 mbot 开发文档；`docs/design/plugins/guide/testing/forum` 按 R3 分流后的结构更新交叉引用与 `docs-links`；`docs/guide` 继续作为 `guide_sync.py` 真源，任何改版本号/帮助内容需经 `guide_sync` 测试。
3. **上游 runtime pin 文档纠偏**：仅在完整核对 `upstream-runtime-pin.mjs`/`upstream-runtime-pin-check.mjs`/`upstream-runtime-pin.test.mjs` 与已批准 pin 后，修正 `docs/UPSTREAM-RUNTIME.md` 末尾“钉点树尚未打包进 APK；dsh-go 内当前仍是 DSH runtime”的漂移；**不得修改 pin 常量、commit/tree/摘要或通过放宽校验来让文档通过**；先让 `upstream-runtime-pin.test.mjs` 通过，再更新文档正文措辞，保持 pin 块逐字一致。
4. **许可证与来源说明**：更新 `ASSETS.md` 为实际新品牌素材来源/授权说明；更新 `THIRD_PARTY_NOTICES.md` 与实际仍在分发的组件/依赖/许可精确对应（仅当代码/素材实际移除后再删对应条目）；保留 `LICENSE`（AGPL-3.0）原文、各包/示例/资产 LICENSE、WebRTC 完整通知、字体 OFL、Phosphor 许可、派生文件版权头；核对 `third_party_licenses.dart`/`font_licenses.dart` 读取的资源仍存在。
5. **开发规范**：补充/更新测试、构建探针、上游 pin 更新流程、目录结构说明、提交规范与安全边界（不得泄漏凭据/不得把构建产物入库）；`tooling/docs-links` 检查范围包含 `README.md`、`docs`、`tooling/docs-links`；`docs/refactor` 审计文档保留为历史证据，不删除。
6. **验证**：`python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；`python3 -m unittest discover -s tooling/docs-links -p 'test_*.py' -v`；`node --test runtime/minimax-bot-host/upstream-runtime-pin.test.mjs`；人工核对 `README/AGENTS/HANDOFF` 不再指向已删除文件；检查 `ASSETS.md`/`THIRD_PARTY_NOTICES.md` 无失效路径引用。
7. **回滚**：文档/许可说明按主题拆分提交，逐项 `git revert`；pin 文档修正单独提交并保留原 pin 块对照；不得用文档改动覆盖/删除源码或许可文件。

### 3.5 R6：完整回归与仓库改名准备

1. **完整回归**：在具备 Flutter/Android SDK/NDK/JDK/Node 24 的环境运行：
   - Flutter `flutter pub get`、`flutter analyze`、`flutter test`（含 `app/test/bots`、`app/test/plugins`、`app/test/ui_config`、`app/test/chat`、`app/test/settings` 等受影响与核心测试）；
   - Android `:app:assembleDebug`/release 构建与 Kotlin/JVM/instrumentation 测试；真机/模拟器验证核心保护清单 26 项、双 SQLite/压缩、FD/独立 UID、Keystore、通知点击定位、回收站恢复、附件授权、1–4 并行任务、定时任务、独立复核、B4/MMX 等；
   - Node/Python：`bot-host.yml` 全量、`native-model-broker`、`android-node-probe`/`source`/`arm64-source`、`android-broker-device`（模拟器条件）、`app/test_scope`、`tooling/docs-links`；`upstream-runtime-pin-check` 必过；
   - 产物检查：APK 内容（assets 无受限 E 类素材、许可页/通知齐全、ABI/签名正确）、仓库无构建产物/凭据入库、`inventory.py` 统计与预期一致（除 R2 删除与 R3 移动外无意外文件流失）。
2. **仓库改名准备**（独立于代码逻辑）：
   - 先清理硬编码旧仓库名/分支名的可参数化位置：`tooling/android-node-probe/verify-arm64-source-run.py:32`（`Wzdhehe/minimax-bot-android` 与 `feat/t-plugins`）、`run-bunny-device.py:85`、`tooling/release_assets.py:42`（`ccch1mneyyy/dsh-go`）及 `test_release_assets.py` 期望值、README/文档/包 URL/CI badge 等；分支名检查在改名/切换主分支后同步更新或参数化，不能让 workflow 永久写死旧分支。
   - 核对 GitHub 仓库改名后的 remote、分支保护、Actions 触发、secrets/环境、发布资产下载 URL、更新检查与外部域名/服务配置；保留现有 Git 历史，不创建新仓库替代历史，不 force push。
   - 如未来决定改变 `applicationId`/`namespace`/JNI/旧数据路径，必须使用本路线图 RED-3 的专项设计、备份与真机升级验证，不得把仓库改名当作数据迁移替代。
3. **验收**：全部保留 CI 工作流通过；`git ls-remote` 与本地 HEAD 一致；APK/真机回归与许可合规检查通过；审计证据（`docs/refactor`）与代码现状对应。
4. **回滚**：R6 不改写历史；改名/发布准备变更按配置/文档/脚本拆分 `git revert`；仓库改名本身可按 GitHub 操作回退并同步 remote/链接；保留前一稳定发布 tag 与 APK 作为升级回退基线。

## 4. 重构风险最高的十个位置

| 排名 | 位置 | 风险与证据 | 必做缓解/验证 |
|---:|---|---|---|
| 1 | `runtime/minimax-bot-host/workspace.mjs:4` 的 `../../../packages/mbot-workspace-guard/src/index.js` | 迁到根 `runtime/` 后多跳一级，直接导入失败，宿主 workspace/路径隔离不可用 | 改为 `../../packages/...`；运行 `workspace.test.mjs`、`probe-bundle.test.mjs` 与 `bot-host` CI |
| 2 | `tooling/mobile-runtime-bundle/prepare-product.py:33` `REPOSITORY = DSH.parent` 与 ARM64 候选记录 `node-arm64-candidate.json` `producer.inputs` | `DSH` 迁移后变仓库根，`REPOSITORY` 变成仓库父目录；候选记录键集合/哈希/commit 与 `prepare-arm64-node.py` `PROBE` 强绑定，静默改会破坏供应链信任 | `REPOSITORY = DSH`；按 `DIRECTORY-MIGRATION.md` `5.9` 单独提交并批准路径键迁移；跑 `test_product_arm64.py`/`test_arm64_node_consumer.py`/`android-node-arm64-source` |
| 3 | `runtime/minimax-bot-host/upstream-runtime-pin-check.mjs:47` `repoRoot` + `docs/UPSTREAM-RUNTIME.md` pin 校验 | `repoRoot` 多跳一级找不到 pin 文档，连带 `build.mjs` 导入检查失败；文档末尾存在“钉点树未打包”漂移，误改 pin 块会违反约束 | 改为两级上跳；pin 常量/vendor/pin 块不动；跑 `upstream-runtime-pin.test.mjs` 与 `--source` 检查；漂移只在 R5 修正 |
| 4 | `tooling/android-node-probe/prepare-probe.py:148` 的 `DSH.parent / 'packages/...'` 与 `probe-bundle.test.mjs:286` 的 `join(root, '../../../packages/...')` | 迁移后指向仓库父目录，guard LICENSE 找不到；probe 打包/许可断言失败 | 改为 `DSH / 'packages/...'` 与 `join(root,'../../packages/...')`；跑 probe bundle 测试与 CI 许可检查 |
| 5 | `tooling/android-node-probe/bundle-bot-service.mjs:9-12` 与 `run-bunny-device.py:21,176` | `repo=resolve(dsh,'..')` 变成仓库父目录，probe 允许根目录少一个；`run-bunny-device` `REPO` 越界且 `app` 仍指 `dsh-go/app`，设备预览构建失败 | `bundle-bot-service` 令 `repo=dsh`；`run-bunny-device` `REPO=HERE.parents[1]`、`app=REPO/'app'`；按环境跑 bundle-only/设备脚本 |
| 6 | `app/pubspec.yaml:59` `mbot_settings: path: ../../packages/mbot_settings` | app 上移一级后解析到仓库父目录，`flutter pub get` 直接失败 | 改为 `../packages/mbot_settings`；重新生成锁文件；`flutter pub get/analyze/test` + `bot-settings` CI |
| 7 | `tooling/android-node-probe/verify-source-run.py:12-17`、`verify-arm64-source-run.py:17-32` 与 `runtime/minimax-bot-host/bunny-context-concurrency.test.mjs:462-463` + 9 个 workflow | `parents[3]` 越界、`INPUTS` 含 `dsh-go/`、`process.cwd()` 拼接旧路径、工作流路径/工作目录未同步会集体失效；硬编码仓库/分支影响 R6 | `parents[2]`、去前缀、改 `import.meta.url` 或 `runtime/...`；逐个 workflow 迁移；跑 CI 全量，R6 再参数化仓库/分支 |
| 8 | `RuntimeController.kt`/`LaunchStart.kt`/`RuntimePlugin.kt`/`DshService`/`AndroidManifest.xml` 与旧 `runtime/{bridge,tests,lib,locks,patches,...}` | 旧 DSH/PRoot 虽不在产品启动链，但 Kotlin/Manifest 仍接线，`wire-check.sh` 仍引用旧 runtime；误以为“旧引擎可删”会编译失败或丢失许可/兼容义务 | R2/R3 不删；先拆 Kotlin/Manifest/RootGate 接线与 `wire-check`，再按 YELLOW-1 单独评审；编译+`test_scope`+许可核对 |
| 9 | 手机操控 `MainActivity.kt` `PhonePlugin` 注册、`proguard-rules.pro`、`build.gradle.kts:175-182` 依赖、`test/phone` 40,418,131 B 与 `THIRD_PARTY_NOTICES.md` | 目标功能废弃且 Manifest 已移除权限，但插件仍注册、Gradle 依赖与许可声明仍在；直接删代码/测试会破坏编译、Manifest 契约测试或漏改依赖/许可，体积诱惑大 | 按 YELLOW-6 分步移除注册→代码→测试→依赖→许可；先跑 `test_scope`/Kotlin 编译/Flutter 测试；绝不先删 `test/phone` |
| 10 | `applicationId`/`namespace`/Kotlin/JNI/双 SQLite/SharedPreferences/Keystore/通知渠道/`dshgo` scheme（C 类）与 E 类受限品牌素材 | 误改会破坏覆盖升级/旧数据/密钥解密/通知与深链；E 类 DSH Go/Deepy/鲸娘/DeepSeek 素材受 `ASSETS.md` 限制，直接发布有商标/版权风险 | R3 完全不碰 C 类；C 类改名另立迁移设计与真机升级验证；R4 只按 A/B/E 清单替换素材并保留 MIT/许可声明；按 `BRAND-LICENSE-AUDIT.md` 与 `ASSETS.md` 验收 |

## 5. R2 开始前检查清单（给下一阶段）

- [ ] 确认 R1 审计提交固定在 `feat/t-plugins` 且 7 份文档/脚本齐全（`R1-AUDIT`、`DEPENDENCY-MAP`、`CLEANUP-CANDIDATES`、`CORE-PROTECTION`、`BRAND-LICENSE-AUDIT`、`DIRECTORY-MIGRATION`、`REFACTOR-ROADMAP` + `tooling/refactor-audit/inventory.py`）。
- [ ] 再次确认当前分支/HEAD/工作区干净；确认本次 R1 提交信息为 `docs: audit mbot standalone refactoring and legacy DSH dependencies` 且远端 `feat/t-plugins` 与本地一致。
- [ ] R2 只删除 GREEN-1 的 18 个文件并同步文档，不开始 R3 目录移动；不删除 YELLOW/GRAY/BLUE；不改 `dsh-go/`、不删许可证、不改 pin/依赖/身份。
- [ ] 若在 R2 发现任何未在审计中出现的引用或构建报错，立即停止并回报证据，不自行扩大清理范围。