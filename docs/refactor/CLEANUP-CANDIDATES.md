# 清理候选与分类清单（R1.4 / R1.6 输入）

- 基线：`feat/t-plugins` @ `15b880fab32cb96b05762942f9824cf638f0e9cc`
- 审计性质：只读静态审计；本文只提出候选、证据与验证方式，不执行删除、移动或改名。
- 分类定义：GREEN＝有充分证据可直接删除；YELLOW＝存在依赖，需迁移/替代/断线后删除；RED＝当前产品核心必须保留；BLUE＝许可证、版权或来源要求保留；GRAY＝证据不足，需进一步确认。
- 计数口径：文件数与字节数来自 `python3 tooling/refactor-audit/inventory.py` 的 Git 跟踪文件统计（基线不含 `docs/refactor/` 与 `tooling/refactor-audit/`）。不同条目的路径可能存在包含/交叉关系，**不得把汇总表字节直接相加当作可释放空间**。

## 1. 汇总表

| 编号 | 分类 | 路径（主） | 跟踪文件数 | 跟踪字节数 | 当前可安全释放 | 结论 |
|---|---|---|---:|---:|---:|---|
| GREEN-1 | GREEN | 根 `app/`、`tests/`、`gradle/`、`gradlew`、`gradlew.bat`、根 `build.gradle`、`settings.gradle`、`gradle.properties`、`.github/workflows/android.yml` | 18 | 100,131 B（约 97.8 KiB） | **100,131 B** | 早期独立 Java 原型，可直接删除 |
| YELLOW-1 | YELLOW | `dsh-go/runtime/{build-runtime.sh,test-host.sh,lib,locks,patches,boot,direct,bridge,media,session-deletion,tests}` | 222 | 2,107,846 B（约 2.01 MiB） | 0 | 旧 DSH/PRoot/Ubuntu rootfs 引擎，产品路径已旁路但 Kotlin/Manifest 仍接线 |
| YELLOW-2 | YELLOW | `dsh-go/app/lib/{ui,state,ui_config}` | 625 | 6,953,743 B（约 6.63 MiB） | 0 | 旧 DSH 界面/状态与共享主题、Bunny 直接依赖混在一起 |
| YELLOW-3 | YELLOW | `dsh-go/app/lib/ui/bots/`、`state/bots_state.dart`、`ui/chat/dsh_ui/`、`dsh_client/lib/src/dsbot_api.dart` | 57 | 807,354 B（约 0.77 MiB） | 0 | 旧 DSH Bot 群聊/DS Bot，未接 BotEntry，但后续多 Bot 可能复用 |
| YELLOW-4 | YELLOW | `dsh-go/packages/dsh_remote/`、`dsh-go/app/lib/remote/`、`dsh-go/app/lib/ui/remote/` | 77 | 727,244 B（约 0.69 MiB） | 0 | DSH Remote 远程控制基础设施，未接 BotEntry 但保留待接，含 MIT 许可 |
| YELLOW-5 | YELLOW | `dsh-go/app/lib/plugins/`、`ui/plugins/`、`state/plugins_state.dart`、`sdk/`、`market/`、`examples/` | 262 | 2,086,133 B（约 1.99 MiB） | 0 | 旧插件管理系统/市场 SDK/示例；插件市场是未完成目标，不得删 |
| YELLOW-6 | YELLOW | `dsh-go/app/lib/phone/`、`ui/phone/`、Android `phone/`、`app/test/phone/`、相关 strings/Manifest 声明 | 189 | 41,350,629 B（约 39.44 MiB；其中 test/phone 40,418,131 B） | 0 | 手机操控目标废弃且 Manifest 已移除权限，但 PhonePlugin 仍注册、已编译 |
| YELLOW-7 | YELLOW | `dsh-go/app/lib/{pets,forum}/`、`ui/{pets,forum,community,share}/` 等页面；另含受限品牌/宠物/展示素材 | 86（仅页面） | 页面 1,050,781 B；受限素材合计 15,871,879 B（约 15.14 MiB） | 0 | 旧桌宠/社区/分享页与 E 类受限素材；替换前不得删除 |
| YELLOW-8 | YELLOW | SHA-256 精确重复组（跨 `assets/mbot/skins`、`runtime/vendor`、SDK/market、测试 golden） | 177（76 组） | 重复浪费 1,751,321 B（约 1.67 MiB） | 0 | 去重需单源化并同步生成器/测试/vendor 快照，不能直接删副本 |
| YELLOW-9 | YELLOW | `README.md`、`AGENTS.md`、`dsh-go/docs/` 中过时原型/DSH Go 说明 | — | 0（仅文档） | 0 | GREEN-1 删除后文档需同步；文档漂移属 R5 |
| GRAY-1 | GRAY | 15 个 Dart 静态不可达文件（`lib/bot/bot_settings.dart`、`lib/dev/*`、`lib/ui_config/*` 等） | 15 | 83,523 B（约 81.6 KiB） | 0 | 静态 import 不可达，但可能被测试、CI 参数、生成器或人工调试入口引用 |
| RED-1 | RED | 26 项核心功能对应代码/资源（见 `CORE-PROTECTION.md`） | — | — | 0 | 必须保留并回归 |
| BLUE-1 | BLUE | `dsh-go/LICENSE`、`dsh-go/THIRD_PARTY_NOTICES.md`、`dsh-go/ASSETS.md`、各源文件版权头、MIT/Apache/OFL/WebRTC 通知 | 400+ 源文件及多份许可文件 | 不可按清理计 | 0 | 许可证、版权与来源声明必须保留 |

**安全清理结论：当前唯一可安全清理的是 GREEN-1，共 18 个跟踪文件、100,131 字节。其他条目一律不得计入“可直接清理”。**

## 2. GREEN 条目

### GREEN-1 根目录早期独立 Java 原型

- **路径**：根 `app/`、根 `tests/`、`gradle/`、`gradlew`、`gradlew.bat`、根 `build.gradle`、`settings.gradle`、`gradle.properties`、`.github/workflows/android.yml`。
- **当前用途**：早期独立 Java 原型及其专属 Gradle wrapper、单元测试和 GitHub Actions 调试构建，不是当前 mbot/DSH Go 产品代码。
- **实际依赖证据**：
  - `README.md:27-40` 明确写明根 `app/`、根 `build.gradle`/`gradlew` 是“早期独立 Java 原型（废弃）”，“不是目标实现”；原型仅含 `com.example.minimaxbot` 的 `Agent`/`AcpClient`/`MainActivity`/`SecureKey`。
  - 根 `settings.gradle` 仅有 `rootProject.name='MiniMaxBot'` 与 `include ':app'`；根 `build.gradle` 使用 Android application plugin `8.7.3`；根 `tests/` 只测 `com.example.minimaxbot`。
  - `.github/workflows/android.yml:4,6,20` 仅在根 `app/**`、`build.gradle` 等路径变化时运行 `gradle --no-daemon :app:assembleDebug`；其余 9 个产品/工具链工作流（bot-host、bot-scope、bot-settings、docs-links、native-model-broker、android-node-*、android-broker-device）均不依赖它。
  - 根 `README.md` 的“原型构建与本地 Agent 测试”仅供该原型使用；产品构建命令与 `dsh-go/` 工程无关。
- **建议处理方式**：在 R2 以单独提交删除上述 18 个文件，并同步调整根 `README.md`、`AGENTS.md` 中指向原型的过期说明（保留历史链接即可）；不移动其他目录、不改产品构建。删除前用 `git grep` 核对没有产品 workflow 或脚本引用 `com.example.minimaxbot`、`:app:assembleDebug`、根 `gradlew`。
- **风险等级**：低。唯一风险是仍有人按根 README 的原型指引操作；文档同步后可消除。不要同时删除 `.github/workflows/android.yml` 之外的 workflow。
- **预计释放空间**：18 个文件，100,131 字节（约 97.8 KiB）。
- **验证方法**：删除后运行 `git status --short`；确认 9 个产品 workflow 文件仍在；运行 `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；用 `git grep -n 'com\.example\.minimaxbot\|:app:assembleDebug'` 检查无残留构建/测试引用（历史文档说明若保留需改写为“已移除”）。
- **回滚方式**：R2 删除提交尚未推送前，`git checkout -- <paths>` 或 `git reset --hard <R1 基线>`；已推送则 `git revert <R2 提交>`。不得 force push。

18 个文件明细（字节数）：

| 路径 | 字节数 |
|---|---:|
| `app/build.gradle` | 402 |
| `app/src/main/AndroidManifest.xml` | 738 |
| `app/src/main/java/com/example/minimaxbot/AcpClient.java` | 7,160 |
| `app/src/main/java/com/example/minimaxbot/Agent.java` | 8,860 |
| `app/src/main/java/com/example/minimaxbot/MainActivity.java` | 15,979 |
| `app/src/main/java/com/example/minimaxbot/SecureKey.java` | 2,390 |
| `app/src/main/res/values/styles.xml` | 545 |
| `gradle/wrapper/gradle-wrapper.jar` | 43,504 |
| `gradle/wrapper/gradle-wrapper.properties` | 339 |
| `tests/acp_fake.py` | 1,299 |
| `tests/com/example/minimaxbot/AcpClientTest.java` | 2,230 |
| `tests/com/example/minimaxbot/AgentTest.java` | 3,764 |
| `gradlew` | 8,762 |
| `gradlew.bat` | 2,966 |
| `build.gradle` | 73 |
| `settings.gradle` | 271 |
| `gradle.properties` | 77 |
| `.github/workflows/android.yml` | 772 |
| **合计** | **100,131** |

## 3. YELLOW 条目

### YELLOW-1 旧 DSH / PRoot / Ubuntu rootfs 运行时

- **路径**：`dsh-go/runtime/build-runtime.sh`（27,653 B）、`test-host.sh`（15,543 B）、`.gitignore`（122 B）、`lib/rtbuild.py`（70,343 B）、`locks/`（6 文件 410,266 B）、`patches/`（16 文件 108,582 B）、`boot/`（8,020 B）、`direct/`（6 文件 30,533 B）、`bridge/`（17 文件 211,761 B）、`media/`（51 文件 431,275 B）、`session-deletion/`（2 文件 24,178 B）、`tests/`（119 文件 769,570 B），共 222 文件、2,107,846 字节。
- **当前用途**：原 DSH Go 的 Ubuntu Base + Node.js + DSH + Termux PRoot 构建、补丁、锁文件、bridge 与集成测试；`build-runtime.sh` 试图生成 `assets/runtime/rootfs-<abi>.tar.xz` 与 `libproot/proot-loader/talloc/android-shmem`。
- **实际依赖证据**：
  - 当前产品链调用的是 `dsh-go/runtime/minimax-bot-host`、`vendor/minimax-bot`、`native-node`、`native-sqlite` 与 Android `IsolatedBotService`，不走 `RuntimeController/DshService` 的旧启动链；`dsh-go/app/assets/runtime` 目录当前不存在，没有旧 rootfs 产物。
  - 但 `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/RuntimeController.kt` 仍加载 `RuntimeManifest/RuntimeInstaller/DshProcess` 与 LKG/safe mode；`RuntimePlugin.kt:41-42` 仍注册 `dsh/runtime` 与 `dsh/runtime/events`；`LaunchStart.kt:18-83` 在 `MainActivity.onCreate` 中读取 `flutter.phone_storage`/`flutter.visual_replies` 并可能调用 `RuntimeController.start`；`AndroidManifest.xml:224-230` 仍声明 `.runtime.DshService`（specialUse）。
  - `dsh-go/THIRD_PARTY_NOTICES.md` 的“Linux 运行时组件”记录了 proot(GPL-2.0)、libtalloc(LGPL-3.0-or-later)、libandroid-shmem(BSD-3)、Ubuntu 软件包、Node、CPython、pnpm 与旧 DSH 依赖的许可义务；只要相关代码/资产仍保留，声明就不能删。
  - 9 个产品 CI 工作流不执行 `build-runtime.sh`、`test-host.sh`、`runtime/bridge` 或 `runtime/tests`；`runtime/tests` 仍被 `sdk/plugin-kit/scripts/wire-check.sh` 与旧插件 bridge 文档点名。
- **建议处理方式**：R2 不删。先做单独设计：从 `MainActivity`/`LaunchStart`/`RuntimePlugin`/`AndroidManifest`/旧 `RootGate` 中拆除旧 DSH 自动启动与旧 runtime 状态显示（保持旧 UI 可编译或同步删除对应页面），再决定是否整块删除 `runtime` 旧目录与 `DshService`；删除前核对 `wire-check.sh`、`sdk/plugin-kit` 测试、许可证声明中仍在使用的部分。与目录迁移分开评审。
- **风险等级**：高（黄偏红）。误删会立即造成 Kotlin 编译失败、`dsh/runtime` 通道断开、`LaunchStart` 崩溃或安全模式逻辑缺失；过早删除 `runtime/tests` 还可能导致 plugin-kit 的 wire-check 与旧测试失效；同时可能触发许可证声明不准确。
- **预计释放空间**：2,107,846 字节（约 2.01 MiB），当前不可安全释放；另有 `runtime/media/dsh-media` 等第三方许可文本需先确认是否保留。
- **验证方法**：断线后运行 `./gradlew :app:compileX64DebugKotlin -x verifyX64BotProduct`（需本机工具链）或至少 `git grep` 确认 `dsh/runtime` 两端调用已处理；运行 `python3 -m unittest discover -s dsh-go/app/test_scope -v`、`bot-scope` 对应测试；若删除 `runtime/tests`，同步静态检查 `sdk/plugin-kit/scripts/wire-check.sh` 与相关文档是否更新；检查 `THIRD_PARTY_NOTICES.md`/`assets/runtime/licenses` 义务范围。
- **回滚方式**：保留 R1 基线 `15b880f`；若有独立 R2 提交，使用 `git revert`；不要重写历史。

### YELLOW-2 旧 DSH 聊天/工作台、主题与配置状态

- **路径**：`dsh-go/app/lib/ui/`（513 文件，5,633,679 B）、`dsh-go/app/lib/state/`（99 文件，1,180,517 B）、`dsh-go/app/lib/ui_config/`（13 文件，139,547 B），合计 625 文件、6,953,743 字节（约 6.63 MiB）。
- **当前用途**：旧 DSH 工作台/聊天/设置/引导/账号/远程/插件等页面，Riverpod 旧状态，以及 `ui_config` 的界面配置状态与 JSON 映射；其中部分通用组件、主题、状态和服务桥接仍被 Bunny 与 `app.dart` 使用。
- **实际依赖证据**：
  - `dsh-go/app/lib/main.dart:36-40` 默认 `BotEntry()`（仅 `BUNNY_PREVIEW=true` 时 `BunnyHome()`），但 `app.dart:7-23` 静态导入 `ui/shell/root_gate.dart`、`ui/theme/theme.dart`、`ui_config/ui_config_state.dart`、`ui/chat/dsh_ui/dsh_ui_model.dart` 等；`app.dart:170` 仍以 `const RootGate()` 作为 `home` 兜底。
  - `bunny_home.dart:12-19` 直接导入 `bot/bot_providers.dart`、`launch/launch_state.dart`、`notify/notify_channel.dart`、`state/settings_state.dart`、`ui/chat/voice/voice_bridge.dart`、`ui/theme/app_theme.dart`、`ui_config/ui_config_state.dart`；`bunny_files.dart:14-15` 导入 `ui/chat/render/code_block.dart` 与 `ui/theme/typography.dart`。
  - 旧 `ui/chat`（114 文件 1,751,607 B）、`ui/settings`（33 文件 335,696 B）、`ui/plugins`（49 文件 420,791 B）、`ui/features`、`ui/engine_settings`、`ui/onboarding`、`ui/phone`、`ui/remote` 等仍参与测试与 `RootGate` 静态闭包；PiPilot/DeepSeek Harness/DS Bot 的派生声明分布在 `ui/chat`、`ui/common`、`ui/shell`、`ui/theme` 等目录，属于 BLUE 版权保留。
- **建议处理方式**：R2 不删除，也不整目录移动；R3 目录迁移时原样随 `app/` 移动。R4 先在保留新入口的前提下，把 Bunny/Bot 依赖的共享组件（theme、common、code_block、typography、ui_config_state、voice_bridge 等）拆成明确基础层，再逐页迁移/重写；旧 DSH 页面在无调用且测试已替换后才可删除。不得因“默认入口不用”把 `ui` 整块判为可删。
- **风险等级**：高。误删会导致 `app.dart` 编译失败、Bunny 主题/代码块/语音/设置崩溃、golden 全量失败，以及 PiPilot/DeepSeek/DS Bot 派生代码头丢失。
- **预计释放空间**：当前 0；完整拆分后理论上仅旧 DSH 页面/状态可能释放数 MB，但其中共享组件、Bunny 依赖与 BLUE 文件必须保留，需在 R4 逐项核算，本轮不虚报。
- **验证方法**：任何拆分前运行 `flutter analyze` 与受影响测试（至少 `test/bots/bunny_*`、`test/chat/**`、`test/settings/**`、`test/plugins/**`、`test/ui_config/**`）；用静态 import 闭包对比 `main.dart`、`bot_app.dart`、`bunny_home.dart` 与 `app.dart`；检查派生文件头与 `third_party_licenses` 测试。
- **回滚方式**：拆分类提交保持小粒度，失败时 `git revert` 对应提交；目录迁移提交失败时回退整个 R3 迁移提交。

### YELLOW-3 旧 DSH Bot（旧 ui/bots 与 DS Bot 协议）

- **路径**：`dsh-go/app/lib/ui/bots/`（29 文件，227,432 B）、`dsh-go/app/lib/state/bots_state.dart`、`dsh-go/app/lib/ui/chat/dsh_ui/`、`dsh-go/packages/dsh_client/lib/src/dsbot_api.dart` 及相关旧测试/文档；具体旧 Bot 状态文件以 `git grep -l 'dsbot_api\|bots_state'` 为准。
- **当前用途**：DSH Go 旧版多 Bot 页面、群聊与 DS Bot 的可交互回复视图（`dsh_ui`），与当前官方 MiniMax Bot 的 `lib/bot` 是两套不同实现。
- **实际依赖证据**：
  - 默认 `BotEntry()` 只走 `lib/bot/bot_app.dart`；旧 `ui/bots` 与 `dsh_ui` 仍在 `RootGate`/旧 shell 的静态闭包里，未被 `main.dart` 默认入口调用。
  - `dsh-go/THIRD_PARTY_NOTICES.md` 记录 `dsh_ui_model.dart`、`dsh_ui_reply.dart`、`dsh_ui_chart.dart`、`dsbot_api.dart`、`GuestSetup.kt`、`bot_mention.dart` 等来自 DS Bot（Apache-2.0，已修改），必须保留版权头与 NOTICE；`dsh-go/docs/design/` 中存在 native plugin/DS Bot 设计说明。
  - 项目目标包含“本机多 Bot”，旧 Bot/群聊基础设施可能在后续复用，不能按当前未接入口判废弃。
- **建议处理方式**：YELLOW 保留；R2/R3 不删。后续若确定复用则迁移到 mbot 的 Bot 模型/服务；若确定不再复用，先解除 `RootGate`/old UI/测试/文档引用，再按 BLUE 保留版权声明与 NOTICE 前提下删除派生实现（或保留声明到仅剩必要文件）。
- **风险等级**：中。删除会破坏旧 shell 编译、`dsh_ui` 测试与 DS Bot 相关的 Apache-2.0 通知；也可能丢失多 Bot 复用资产。
- **预计释放空间**：0（当前不可安全删）；`ui/bots` 本身约 222 KiB、`ui/chat/dsh_ui` 需另统计，测试 golden 另计；不纳入安全清理。
- **验证方法**：引用扫描 `git grep -n 'dsbot_api\|bots_state\|dsh_ui'`；运行 `test/chat/dsh_ui/**` 与 `test/bots/**`（旧 Bot 相关部分）；检查 `THIRD_PARTY_NOTICES.md` 中 DS Bot 条目与实际文件对应。
- **回滚方式**：同 YELLOW-2，按提交 `git revert`；保留许可证与版权文本，不随代码删除而误删。

### YELLOW-4 DSH Remote 远程控制

- **路径**：`dsh-go/packages/dsh_remote/`（55 文件，518,762 B）、`dsh-go/app/lib/remote/`（13 文件，103,609 B）、`dsh-go/app/lib/ui/remote/`（9 文件，104,873 B），合计 77 文件、727,244 字节；另含 `packages/dsh_remote/LICENSE-ds-harness-remote` 与测试 `test/remote`。
- **当前用途**：远程 Host 登录、设备身份、Host 列表、Noise IK 安全通道、Relay/WebRTC 传输、SSH/relay 配置与旧 UI；当前 BotEntry 未接通远程控制。
- **实际依赖证据**：
  - `dsh-go/app/lib/state/hosts_state.dart:9-23,376-379` 引用 `remote/*` 与 `dsh_remote`；`ui/shell/root_gate.dart:15,22` 仍把远程路径放入旧门控；`bunny_settings.dart:11` 仅直接导入 `remote/secret_store.dart`，说明至少密钥存储工具仍被 Bunny 设置使用。
  - `ssh_config.dart/secret_store.dart` 等旧 `remote` 文件在 `git grep` 中仍被 RootGate/设置/测试引用；`dsh_client` 的 `MiniMaxBotApi` 也被 `bot` 与旧 API 共用，不能整包删除。
  - `dsh-go/THIRD_PARTY_NOTICES.md` 与 `packages/dsh_remote/LICENSE-ds-harness-remote` 明确 ds-harness-remote 为 MIT，协议/加密/传输代码派生其中；WebRTC（BSD-3）、flutter_webrtc（MIT）等原生库也仍随 APK 依赖。
  - AGENTS/NEXT-AGENT 明确“不要误删远程控制基础设施”；尚未接通不等于废弃。
- **建议处理方式**：R2 不删；R3 将 `dsh-go/packages/dsh_remote` 合并到根 `packages/dsh_remote`，原样保留 `LICENSE-ds-harness-remote`；旧 `remote/secret_store.dart` 在 R4 拆成 mbot 自己的密钥存储模块前不得删。后续远程控制若启动，优先复用现有协议与 WebRTC 传输，不重造。
- **风险等级**：中高。误删会破坏 `hosts_state`/`RootGate` 编译、`bunny_settings` 的 secret_store 导入、远程测试与 WebRTC 原生依赖许可声明。
- **预计释放空间**：0（保留待接）；即使未来完全不接，也需保留 MIT 许可并先解除引用，测试 golden 不能直接删除。
- **验证方法**：`git grep` 检查 `dsh_remote\|remote/secret_store\|hosts_state`；运行 `dsh-go/packages/dsh_remote` 的包测试（若工具链可用）；核对 APK 依赖中 flutter_webrtc/WebRTC 与许可资产 `assets/licenses/webrtc-150.7871.04.md`。
- **回滚方式**：包迁移以单独提交进行，失败 `git revert`；不修改 `LICENSE-ds-harness-remote` 与 WebRTC 通知。

### YELLOW-5 旧插件管理系统、SDK、市场与示例

- **路径**：`dsh-go/app/lib/plugins/`、`dsh-go/app/lib/ui/plugins/`、`dsh-go/app/lib/state/plugins_state.dart`、`dsh-go/sdk/`（含 `plugin-kit/` 76 文件 641,913 B 与 `sdk/README.md`）、`dsh-go/market/`、`dsh-go/examples/`；合计 262 文件、2,086,133 字节（约 1.99 MiB）。另含插件测试（`dsh-go/app/test/plugins` 204 文件、`test/ui_config` 等，不并入上面的模块数字）。
- **当前用途**：DSH Go 原生插件协议/设置 UI、插件市场注册表维护源、插件 SDK 与示例插件；`lib/plugins` 是原生插件协议与 UI seam，`sdk/plugin-kit` 是插件作者工具包，`market` 是待拆出的市场索引维护目录。
- **实际依赖证据**：
  - `dsh-go/app/lib/bot/bot_plugins.dart` 的 `BotPluginsPort` 在 `api == null` 时抛 `plugin_runtime_unavailable`，`canMutate=false`，安装/启用/卸载等变更抛 `android_plugin_execution_not_ready`；`bot/bot_settings_hub.dart` 仍挂载插件设置页；`packages/dsh_client` 的 `McodePluginsApi` 与 `ui/plugins` 已在库。
  - `docs/handoff/NEXT-AGENT.md:92-97` 明确：插件缺可信插件端点及 Android 执行/包兼容策略，官方 `deliveryTargets` 只有 desktop/cloud，不得伪造 android；插件市场是未完成目标，不能按当前未跑通判废弃。
  - `dsh-go/app/test/plugins/native/native_icons_test.dart:48`、`test/plugins/sdk_parity_test.dart:1-15`、`test/plugins/view/*` 直接读取 `../sdk/plugin-kit/schema` 与 `../sdk/plugin-kit/test/parity`；`sdk/plugin-kit/scripts/sync-skill.mjs` 生成 `app/assets/skills/dsh-go-plugin/`；`sdk/plugin-kit/scripts/wire-check.sh` 引用 `runtime/tests` 与 `examples/plugins/e2e`。
  - `sdk/plugin-kit/LICENSE` 是 MIT（Copyright (c) 2026 DSH-TUI (ccch1mneyyy)）；`market/README.md` 说明该目录计划拆出到 `ccch1mneyyy/dsh-go-market`；`examples/plugins/*` 各带 LICENSE。三处 schema/kit 文件精确重复（25 组、浪费 479,162 B）说明当前是多份副本同步。
- **建议处理方式**：YELLOW/GRAY + BLUE 保留。R3 将 `sdk/`、`market/`、`examples/` 原样迁到仓库根同名目录，`sdk` 不并入 `packages`（`sync-skill.mjs` 以 `sdk/plugin-kit/../..` 定位 `app/`，停在根 `sdk` 时相对路径最稳定）；`market` 后续如按 README 拆出独立仓库，需单独评审并保留本仓库引用/schema 校验策略，不在 R2 直接删。
- **风险等级**：中。误删会破坏 SDK 同步生成物 `assets/skills/dsh-go-plugin`、插件测试、市场索引维护与示例；删 `sdk` 或改目录层级会打断 `sync-skill.mjs` 与 `app/test/plugins` 的相对路径；删 `market` 违反“后续可能复用”的边界。
- **预计释放空间**：0（当前不可安全删）；若未来市场拆出独立仓库，仓库内 `market/` 为 610,432 字节，但需要迁移与引用校验，不计入当前安全清理。
- **验证方法**：`git grep -n 'sdk/plugin-kit\|plugin_runtime_unavailable\|android_plugin_execution_not_ready\|dsh-go-market'`；运行 `node sdk/plugin-kit/scripts/sync-skill.mjs --check`（需 Node 依赖）与 `flutter test test/plugins test/ui_config`（需 Flutter 工具链）；核对 `sdk/plugin-kit/LICENSE`、`examples/plugins/LICENSE` 与 `THIRD_PARTY_NOTICES`。
- **回滚方式**：按迁移/拆出提交粒度 `git revert`；许可证与来源文件不随代码删除而误删。

### YELLOW-6 手机操控功能

- **路径**：`dsh-go/app/lib/phone/`（2 文件，39,795 B）、`dsh-go/app/lib/ui/phone/`（13 文件，140,371 B）、`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/`（69 文件，752,332 B）、`dsh-go/app/test/phone/`（105 文件，40,418,131 B，多为 golden PNG）、Android `strings`（`i18n_strings.xml` 中 phone/overlay/background 文案）及 `src/main/res/drawable/ic_pet_*` 等；合计 189 文件、41,350,629 字节（约 39.44 MiB，不含 strings 与少量资源）。
- **当前用途**：DSH Go 的旧“手机操控”功能：无障碍读屏/操作、控制浮层、Shizuku/自连 ADB 的不打扰模式、Phone UI 与相关测试。
- **实际依赖证据**：
  - `README.md:3` 写明产品目标“不做手机操控或通用 MiniApp 容器”；`docs/handoff/NEXT-AGENT.md` 也把手机操控列为不采用方向。
  - `AndroidManifest.xml:14-36` 使用 `tools:node="remove"` 移除 `WRITE_SECURE_SETTINGS`、存储、Shizuku API、悬浮窗等权限，`AndroidManifest.xml:265` 移除 `rikka.shizuku.ShizukuProvider`；`dsh-go/app/test_scope/test_bot_manifest.py` 锁定 `.phone.` 组件与 ShizukuProvider 必须被 remove。
  - 但 `MainActivity.kt` 的 `provideFlutterEngine` 仍 `engine.plugins.add(PhonePlugin())`；`MainActivity.kt` 导入 `phone.PhonePlugin`；`dsh-go/app/android/app/proguard-rules.pro` 保留 `phone.background.**` 按类名加载；`build.gradle.kts:175-182` 仍依赖 `dev.rikka.shizuku:api/provider`、`libadb-android`、`conscrypt-android`、`bcpkix-jdk15to18`；旧 `ui/phone`、`lib/phone`、旧 `RootGate`、strings 与 `test/phone` 仍在仓库。
  - `THIRD_PARTY_NOTICES.md` 记录 `phone/` 派生自 Phase（作者许可）、DSHA（MIT）、Shizuku（MIT）、libadb-android（Apache-2.0/LGPL 双许可）、Conscrypt、Bouncy Castle；`docs/handoff/NEXT-AGENT.md` 与验收文档仍有手机操控相关历史说明。
- **建议处理方式**：YELLOW；R2 不删。后续单独设计“移除手机操控”变更：先确认产品不再需要旧 `ui/phone` 与 `RootGate` 路径，再移除 `MainActivity` 的 `PhonePlugin` 注册与导入、删除 Kotlin `phone/`、Dart `lib/phone`/`ui/phone`、strings/overlay 资源、`test/phone`（105 个文件）、更新 `test_scope`/ProGuard/`build.gradle.kts` 依赖，并同步修订 `THIRD_PARTY_NOTICES`（仅当相应代码和 Gradle 依赖都已移除时才移除对应声明）；不得在未删代码前先删许可说明。
- **风险等级**：高。该功能跨 Kotlin/Dart/Manifest/Gradle/ProGuard/测试/许可证，且 `MainActivity` 与旧 shell 仍引用；误删会导致编译失败、Manifest 契约测试失败、APK 依赖变更、第三方法律声明不准确。虽然 `test/phone` 很大，但**不能**因为体积大就直接删测试。
- **预计释放空间**：若完成完整移除，仓库理论释放约 41,350,629 字节（约 39.44 MiB，主要是 `test/phone` 的 40,418,131 B）加 strings/资源；当前安全释放 0，不计入 R2 清理结果。APK 体积收益需等 R6 实际构建测量，不猜测。
- **验证方法**：执行 `python3 -m unittest discover -s dsh-go/app/test_scope -v`；用 Android/Flutter 工具链编译 `:app:compileX64DebugKotlin`（或真实构建环境）并跑 `test/phone` 以外受影响测试；检查合并后 Manifest `uses-permission`/provider/组件与 `test_scope`；核对 Gradle 依赖树与 `THIRD_PARTY_NOTICES`、许可页测试。
- **回滚方式**：拆成“移除注册→删代码→删测试→清依赖/许可”多个小提交，单独 `git revert`；许可证修改需人工复核，不与代码清理混在同一提交。

### YELLOW-7 旧桌宠/社区/分享页面与受限品牌素材

- **路径**：
  - 页面：`dsh-go/app/lib/pets/`、`lib/ui/pets/`、`lib/forum/`、`lib/ui/forum/`、`lib/ui/community/`、`lib/share_code/`、`lib/share_hosted/`、`lib/ui/share/`、`lib/ui/share_code/`、`lib/ui/share_hosted/`；合计 86 文件、1,050,781 字节。
  - 受限品牌/美术素材（合计 15,871,879 B，约 15.14 MiB）：`dsh-go/app/tool/pet_src/`（72 文件 4,520,006 B）、`dsh-go/app/tool/whale_src/`（4 文件 628,971 B）、`dsh-go/app/assets/pets/`（44 文件 490,559 B）、`dsh-go/app/assets/whale/`（5 文件 306,830 B）、`dsh-go/app/assets/star/`（1 文件 131,192 B）、`dsh-go/app/assets/brand/`（4 文件 12,187 B）、`dsh-go/app/android/app/src/main/res/mipmap-*`（68 文件 569,165 B）、`dsh-go/app/android/app/src/main/res/drawable/ic_launcher*`（5 文件 5,486 B）、`dsh-go/app/lib/ui/shell/brand_glyph.g.dart`（7,057 B）、`dsh-go/docs/assets/`（76 文件 9,200,426 B）。另有 `dsh-go/app/assets/skills/dsh-go-guide` 等旧指南文案不是素材限制，但同属旧产品内容。
- **当前用途**：旧 DSH Go 的桌宠（Deepy 小鲸鱼、鲸娘）、宠物源素材、品牌图形/启动图标、求 Star 弹窗、社区/论坛内容、分享码/托管分享与展示用图片。
- **实际依赖证据**：
  - `dsh-go/ASSETS.md` 明确：源码为 AGPL-3.0，但 DSH Go 品牌图形、Deepy、鲸娘、鲸鱼尾巴（含 DeepSeek 官方图标）及 `docs/assets/` 展示素材不在 AGPL 授权内；修改版再发布“请换成自己的名称和素材”。`app/assets/mbot/` 则是 MiniMax Bot 原始素材（MIT，`LICENSE.minimax-bot`），与上述受限素材不同，必须保留许可。
  - `pubspec.yaml` 仍声明打包 `assets/pets/deepy-whale/`、`assets/pets/whale-girl/`、`assets/star/`、`assets/whale/`、`assets/tiles/glassy/`、`assets/islands/`、`assets/skills/...` 等；`bunny_art.dart` 与 `docs/assets/bunny/README.md` 表明 Bunny 白兔图标是 mbot 自绘的替代方向，但当前 product 启动图标仍来自主 `mipmap-*`（DSH Go 品牌图形），仅 `BUNNY_PREVIEW` 的 debug sourceSet 覆盖 `src/bunny/res`。
  - `lib/pets`、`ui/pets`、`lib/forum`、`ui/community`、`share_code/share_hosted` 仍在旧 `RootGate`/旧 shell/测试/静态闭包中；删除会破坏旧 UI 和测试，且 `ASSETS.md` 说明这些素材可用于构建/测试/运行本仓库，但不能用于修改版发布。
- **建议处理方式**：YELLOW + E/BLUE；R2/R3 不删除。R4 做品牌独立化时，以自有 Bunny 图形/图标素材替换 `assets/brand/`、`brand_glyph.g.dart`、`mipmap-*` 启动图标、`assets/pets`、`assets/star`、`assets/whale` 与相应 pubspec 引用；替换并验证通过后，再删除不再引用的 E 类素材（保留 `ASSETS.md` 说明或更新为实际新素材来源，保留 MiniMax MIT 素材及 `LICENSE.minimax-bot`）。`docs/assets/` 展示图若保留在仓库仅作文档查看，需保留来源说明且不打包进 APK；如要发布，按 ASSETS 要求处理。旧桌宠/论坛页面作为独立功能在 R4 后再决定保留或删除，不与素材替换混为一轮。
- **风险等级**：高（发布合规风险）。误删 MiniMax MIT 素材/许可、误用 DSH Go 品牌与 DeepSeek 鲸鱼商标、漏改启动图标或 pubspec 资源路径会造成法律风险或 Flutter 构建失败；先删素材后改代码会破坏 pubspec/测试/生成器。
- **预计释放空间**：当前 0；替换完成后受限素材 15,871,879 B 与旧页面 1,050,781 B 可再评估，但不属于 R2 安全清理。不得把 15.14 MiB 计入“可安全清理”。
- **验证方法**：按 `ASSETS.md` 列出替换清单；`git grep` 检查每个素材路径在 `pubspec.yaml`、`lib/`、`tool/`、测试中的引用；在 R4 运行 `flutter test`（含图标/启动/宠物/分享 golden）与真机/模拟器检查桌面图标、启动图、分享卡、通知图标；发布前由人工确认无 DSH Go/Deepy/鲸娘/DeepSeek 受限素材进入 APK。
- **回滚方式**：品牌替换按主题拆分提交（图标、宠物、分享、启动图），保留旧素材直到替换验证通过再删；失败 `git revert` 对应提交并恢复素材。

### YELLOW-8 SHA-256 精确重复资源与模块副本

- **路径/规模**：`python3 tooling/refactor-audit/inventory.py` 检测 76 组、177 个文件、理论浪费 1,751,321 字节（约 1.67 MiB）。构成：mbot skins 11 组、浪费 1,031,895 B；SDK/market/bridge schema+kit 25 组、浪费 479,162 B；测试 golden/fixtures 3 组、浪费 103,012 B；其他 37 组、浪费 137,252 B。
- **当前用途/示例**：
  - `dsh-go/app/assets/mbot/skins/{bubble,fuzzy,glass,gold,jade,moon,pixel,plush,smiley,toys,waffle}.png` 与 `dsh-go/runtime/vendor/minimax-bot/miniapp/client/skins/` 同名同内容（如 `fuzzy.png` 115,884 B、`moon.png` 114,938 B、`plush.png` 105,891 B），由 `app/tool/sync_mbot_artwork.py:65-66` 从 vendor 复制并校验 SHA。
  - `dsh-go/app/assets/skills/dsh-go-plugin/kit-schema-view.schema.json`、`dsh-go/sdk/plugin-kit/schema/view.schema.json`、`dsh-go/market/vendor/native-schema/view.schema.json` 三份相同（各 43,750 B）；`kit-lib-*` 与 `sdk/plugin-kit/lib/`、`runtime/bridge/...` 多份同步（`sync-skill.mjs`、`wire-check.sh` 相关）。
  - 测试 golden：`app/test/launch/goldens/launch_handover_light.png` 与 `launch_icon_mist_handover.png` 相同（各 81,201 B）；其他 test golden/fixture 副本 3 组。
- **实际依赖证据**：`app/tool/sync_mbot_artwork.py` 以 `VENDOR = APP.parent / 'runtime/vendor/minimax-bot'` 为源并输出 `app/assets/mbot/skins`，保证 App 打包与 vendor 快照一致；`sdk/plugin-kit/scripts/sync-skill.mjs` 从 SDK 生成 `app/assets/skills/dsh-go-plugin`；`market/vendor/native-schema` 与 schema 三份相同；`test/launch` 测试直接引用对应 golden；vendor 快照是上游 pin 的一部分，不能 unilateral 修改。
- **建议处理方式**：YELLOW；R2 不删除任何副本。R3/R4 为每组确定唯一真源：skins 继续以 `runtime/vendor/minimax-bot` 为上游真源，在构建/CI 生成或校验 `app/assets/mbot/skins`（保留 `sync_mbot_artwork.py` 的生成/校验职责）；SDK/skill 以 `sdk/plugin-kit` 为真源，`market/vendor/native-schema` 与 app skills 通过同步脚本生成并加 `--check`；golden 去重需改测试引用并解决测试基线命名语义；每次只处理一组，附带哈希/测试证据。
- **风险等级**：中。误删 vendor 副本会破坏上游 pin/完整性校验；误删 app 素材会导致 APK 资源缺失或 `sync_mbot_artwork.py` 校验失败；误删 SDK schema 会破坏插件测试与 skill 生成；误删 golden 会导致测试失败或视觉回归覆盖丢失。
- **预计释放空间**：理论 1,751,321 字节（约 1.67 MiB），当前安全释放 0；且任何生成式去重可能只减少仓库跟踪副本，不改变 APK 体积。
- **验证方法**：改动前后运行 `python3 tooling/refactor-audit/inventory.py` 比较 duplicates；运行 `python3 dsh-go/app/tool/sync_mbot_artwork.py --check`（若支持 check）、`node sdk/plugin-kit/scripts/sync-skill.mjs --check`、相关 `flutter test test/plugins test/launch test/media`；核对 vendor 文件 SHA-256 与 `ARTWORK-SOURCES.json`。
- **回滚方式**：每组单独提交，失败 `git revert`；不要通过升级/替换上游快照来“顺手”消重。

### YELLOW-9 文档中的原型/旧 DSH 过时说明

- **路径**：根 `README.md`（原型章节）、根 `AGENTS.md`、`docs/DEVELOPMENT.md`、`docs/HANDOFF.md`、`docs/UPSTREAM-RUNTIME.md`（末尾仍写“钉点树尚未打包进 APK；dsh-go 内当前仍是 DSH runtime”）、`dsh-go/README*.md`、`dsh-go/AGENTS.md`、`dsh-go/docs/{architecture,changelog,official-parity,release,roadmap}.md` 与 `dsh-go/docs/design|plugins|guide|testing` 中旧路径/旧产品说明。
- **当前用途**：项目历史交接、开发命令、上游钉点说明与旧 DSH Go 上游文档。
- **实际依赖证据**：`README.md:27-40` 把根 Java 原型列为废弃；`docs/DEVELOPMENT.md:24` 写“根目录 app 是废弃 Java 原型”；`docs/UPSTREAM-RUNTIME.md` 与 `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs`/`upstream-runtime-pin-check.mjs` 的机器校验存在文档漂移；`docs-links.yml` 会检查 README/docs/tooling/docs-links 相对链接。
- **建议处理方式**：YELLOW；R2 删除 GREEN-1 时同步修正根 README/AGENTS 中指向已删原型文件的可执行命令与链接（保持不破坏 `docs-links` 为底线）；完整的文档体系、品牌文案、钉点说明与开发规范重建放 R5。**不得在 R1/R2 修改 `upstream-runtime-pin.mjs` 或 `docs/UPSTREAM-RUNTIME.md` 的 pin/摘要来“修文档漂移”**，只能等 R5 按已批准流程核对后同步。
- **风险等级**：低到中。删除原型后若 README 仍保留 `./gradlew :app:assembleDebug`，会误导开发者并可能混淆根 `app/` 与新产品 `app/`（迁移后尤其明显）；修改钉点文档若误动 pin 块会造成校验失败或违反约束。
- **预计释放空间**：0（文档更新不释放仓库跟踪字节，除非 R5 删除重复上游文档，另行评审）。
- **验证方法**：运行 `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；人工核对 `README.md`/`AGENTS.md` 与根目录实际文件；R5 前运行 `upstream-runtime-pin-check` 相关测试确认 pin 文档未被误改。
- **回滚方式**：文档提交单独 `git revert`；pin 文档不随意回退或重写。

## 4. GRAY 条目

### GRAY-1 15 个 Dart 静态不可达文件

- **路径（15 文件、83,523 B）**：`lib/bot/bot_settings.dart`（4,378）、`lib/dev/minimax_bot_main.dart`（2,442）、`lib/dev/pet_actions_probe_main.dart`（15,612）、`lib/dev/pet_probe_support.dart`（12,876）、`lib/dev/remote_p2p_probe_main.dart`（5,071）、`lib/dev/runtime_probe_main.dart`（6,818）、`lib/dev/seams_e2e_main.dart`（2,422）、`lib/state/plugin_config/plugin_config_memory.dart`（9,407）、`lib/ui/bots/drawer_row.dart`（3,130）、`lib/ui/common/glass_pill.dart`（3,122）、`lib/ui/plugins/islands/islands.dart`（613）、`lib/ui_config/ui_config.dart`（514）、`lib/ui_config/ui_config_labels.dart`（3,611）、`lib/ui_config/widgets/from_ui_json_badge.dart`（3,827）、`lib/ui_config/widgets/ui_config_status.dart`（9,680），均在 `dsh-go/app/` 下。
- **当前用途**：旧 Bot 设置页/旧 UI 辅助组件、开发探针入口、plugins islands、ui_config 组件与测试支撑。
- **实际依赖证据**：它们从 `main.dart` 的静态 Dart import 闭包中不可达（`lib` 813 个 Dart 文件中 798 可达、15 不可达）；但：
  - `.github/workflows/bot-settings.yml:4,27,36` 明确把 `dsh-go/app/lib/dev/minimax_bot_main.dart` 列入触发路径与 `flutter analyze` 目标；
  - `lib/bot/bot_settings.dart` 可能被旧设置页/测试按字符串或条件入口引用；`state/plugin_config/plugin_config_memory.dart` 像测试/内存实现；`ui/common/glass_pill.dart` 为 PiPilot 派生文件；`ui_config/*` 与 `test/ui_config`（77 文件）对应；`dev/*` 是人工探针入口。
  - 静态闭包不解析测试 import、`--target` 参数、文档命令、反射/动态调用与 CI 路径过滤。
- **建议处理方式**：GRAY；**不得仅凭静态不可达列为 GREEN 或 R2 删除**。在 R3/R4 对这 15 个文件逐个执行全仓引用审计（`lib`、`test`、`tool`、`.github`、`docs`、Windows/脚本命令），确认无 CI/文档/测试入口后再合并到同主题清理批次；`lib/dev/minimax_bot_main.dart` 当前明确被 CI 使用，至少应保留到 bot-settings 工作流迁移/重写完成。
- **风险等级**：中。误删可能让 `bot-settings.yml` analyze 失败、测试无法导入、探针命令失效或 PiPilot 派生文件版权头丢失。
- **预计释放空间**：0（仅在逐项证明后合计最多 83,523 字节，约 81.6 KiB）。
- **验证方法**：`git grep -n 'bot_settings.dart\|minimax_bot_main\|pet_actions_probe_main\|plugin_config_memory\|glass_pill\|from_ui_json_badge\|ui_config_status'`；检查 `.github/workflows` 与 `docs/` 中的 `--target`/`-t` 命令；在 Flutter 工具链可用时执行 `flutter analyze` 与相关 `flutter test`。
- **回滚方式**：逐个文件单独提交或小批次提交，失败 `git revert`。

### GRAY-2 Node 动态打包与生成器引用无法静态排除的模块

- **路径**：`dsh-go/runtime/minimax-bot-host/`（119 文件 1,397,531 B）、`mobile-runtime-bundle/build.mjs`、`runtime-build-plugin.mjs`、`runtime/vendor/minimax-bot/` 与 `tooling/android-node-probe/bunny-preview.mjs` 等。
- **当前用途**：官方 runtime 宿主、esbuild seam、bunny preview 与电池/上下文/SQLite/FD 等运行时模块。
- **实际依赖证据**：从 `mobile-runtime-entry.mjs` 的静态相对导入只看到 3 个文件，但 `build.mjs` 通过 `@mbot/compiled-host` alias、`runtime-miniapp-index`/`runtime-sqlite-*` 等 6 个 esbuild seam、`bunny-preview.mjs` 可达额外 45 个 host/tooling 文件；产品 bundle 实际依赖 `package-lock.json`、`esbuild`、`photon-node`、`@mbot/compiled-host` 与官方 upstream partial bundle；产品 CI（bot-host.yml 等）用显式 `node --test`/python 测试列表覆盖。
- **建议处理方式**：GRAY；禁止按“静态扫描不到”删除 host/tooling/vendor 文件。若需清理旧 DSH 插件/旧宿主代码，先建立构建级依赖清单（esbuild metafile + CI 测试映射 + upstream pin 树检查），再逐项确认。
- **风险等级**：高。漏删一个动态/别名入口就会造成运行时启动失败或安全校验失效，且可能改动上游 pin 内容。
- **预计释放空间**：0（未完成构建级依赖审计前不评估）。
- **验证方法**：以 `tooling/mobile-runtime-bundle/build.mjs` 产出 `mobile-manifest.json` 的 `inputs` 与 metafile 为准；运行 `bot-host.yml` 全部 Node/Python 测试与 upstream pin check；比对 `runtime/vendor/minimax-bot` 与 upstream pin tree。
- **回滚方式**：不进行静态删除；任何动态依赖清理以独立提交 `git revert`。

## 5. RED / BLUE 边界与结论

### 5.1 RED（当前核心，禁止作为清理对象）

按 `CORE-PROTECTION.md` 的 26 项功能保护清单执行，包括：Bunny 主聊、官方 MiniMax Code 运行时、四协议供应商、独立 UID isolatedProcess、原生凭据/模型通道、B4 记忆、MMX、历史搜索/原文回溯、选择性历史清理、后台任务/多轮会话、思考/工具详情、消息排队/排序/插话/撤回、权限问答、分类通知/点击定位、独立设置、模型快选/自动归档、资料空间/文件、多选分享/回收站、Space、1–4 并行调度、独立复核、定时任务、SQLite 双库/压缩、上下文管理、附件/授权/隔离、全部有效测试与构建工具。对应代码、测试、golden、CI 与构建输入均为 RED，不得因为“体积大”或“旧目录名”删除。

### 5.2 BLUE（许可证、版权、来源，必须保留）

- `dsh-go/LICENSE`（AGPL-3.0；**根目录当前没有 LICENSE**，R3 迁移 `dsh-go/LICENSE` 到根 `LICENSE` 时不得丢失，且 `build.mjs` 当前读取 `../../LICENSE` 指向它）。
- `dsh-go/THIRD_PARTY_NOTICES.md`（包含 PiPilot MIT、DeepSeek Harness MIT、DS Bot Apache-2.0、ds-harness-remote MIT、DSHA MIT、Phase 作者许可、discourse_docker MIT、Phosphor MIT、Material Icons Apache-2.0、JetBrains Mono OFL、WebRTC 等完整声明）。
- `dsh-go/ASSETS.md`（品牌/吉祥物限制说明；不是可删残留，R4/R5 需要保留并更新为实际新素材/来源）。
- `dsh-go/sdk/plugin-kit/LICENSE`（MIT，DSH-TUI/ccch1mneyyy）、`packages/mbot-workspace-guard/LICENSE`（MIT，MiniMax Bot Android contributors）、`dsh-go/examples/plugins/*/LICENSE`、`dsh-go/market/vendor/native-schema/LICENSE`、`dsh-go/runtime/media/dsh-media/LICENSE`、`dsh-go/packages/dsh_remote/LICENSE-ds-harness-remote`、`dsh-go/app/assets/mbot/LICENSE.minimax-bot` / `runtime/vendor/minimax-bot/LICENSE`（MiniMax MIT）、`dsh-go/app/assets/licenses/webrtc-150.7871.04.md`（788,358 B，完整 WebRTC 通知，`third_party_licenses.dart` 加载）、`dsh-go/app/tool/icons/phosphor/LICENSE`、`dsh-go/app/assets/fonts/OFL.txt`（如存在，OFL 1.1；见 `THIRD_PARTY_NOTICES` 与 `font_licenses.dart`）、`dsh-go/app/lib/ui/common/third_party_licenses.dart` / `ui/settings/font_licenses.dart`。
- 各源文件头部的 `SPDX-License-Identifier`（AGPL-3.0-only、MIT、Apache-2.0 等）与 `Portions derived from ...` 版权说明、`Copyright (C) 2026 Wzdhehe`（如 `docs/UPSTREAM-RUNTIME.md`）等：迁移/重排时随文件保留，不得因改名或重写而删除。

### 5.3 清理结论

- **R2 可直接执行且唯一计入安全清理的**：GREEN-1（18 文件、100,131 B）与随之必需的文档引用同步（YELLOW-9 的 R2 部分）。
- **其余所有条目**：YELLOW 条目必须完成对应解耦/替换/迁移并验证后再删除；GRAY 条目必须逐项补证；RED/BLUE 条目必须保留。本轮不把任何 YELLOW/GRAY/BLUE 计入可安全清理体积。

