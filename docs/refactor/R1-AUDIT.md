# mbot 工程独立化重构 R1 全仓审计报告

- 仓库：Wzdhehe/minimax-bot-android
- 分支：feat/t-plugins
- 审计基线：15b880fab32cb96b05762942f9824cf638f0e9cc（短 SHA 15b880f）
- 审计日期：2026-12-19
- 本轮性质：只读审计，不删除、不移动、不修改源码、构建逻辑、许可证、applicationId、namespace、JNI、依赖版本和上游钉点。

## 1. 结论摘要

1. 当前仓库是一个“外层仓库 + dsh-go 产品子工程”的双层结构。产品真实工程在 dsh-go/app、dsh-go/runtime、dsh-go/packages、dsh-go/tooling、dsh-go/sdk 与根 packages；根 app、根 tests、根 Gradle 文件和 .github/workflows/android.yml 只服务早期 Java 原型。
2. 产品默认入口已经是官方 Bot 界面，不再是 DSH Go 工作台。dsh-go/app/lib/main.dart:36-40 在普通构建中把 BotEntry 传给 DshApp，仅在 BUNNY_PREVIEW=true 时切到 BunnyHome。DshApp 在 dsh-go/app/lib/app.dart:170 仍保留 RootGate 兜底，且静态导入旧 shell、旧主题、旧 ui_config 和旧运行时状态，因此旧界面不能因“默认入口不用”而整块判为可删。
3. 真正被产品使用的运行链是 pin 为 97818b2890b4acae1c6bd1200a226ff506680628 的官方 MiniMax Code / minimax-bot-host 组合：dsh-go/runtime/minimax-bot-host + dsh-go/runtime/vendor/minimax-bot + native-node/native-sqlite + Android isolatedProcess。旧 DSH/PRoot/Ubuntu rootfs、runtime/bridge、runtime/patches、runtime/locks、runtime/direct、runtime/media、runtime/boot、runtime/session-deletion 不在当前产品启动链和 CI 中；但 Kotlin 仍有 DshService、RuntimeController、RuntimePlugin、LaunchStart 等接线，仓库也没有打包 assets/runtime，所以只能判为“产品路径已旁路、代码待解耦的 YELLOW”，不能判为 GREEN。
4. 唯一有充分证据可直接删除的是根目录早期 Java 原型及其专属 Gradle/测试/CI：18 个 Git 跟踪文件、100,131 字节（约 97.8 KiB）。其余模块均存在依赖、许可证、品牌或后续复用约束，本轮不把它们计入安全可清理体积。
5. 仓库体量几乎全部由测试快照主导。基线 5,289 个跟踪文件中，测试类占 2,598 个、338,240,574 字节，占跟踪字节的 87.99%；其中 dsh-go/app/test 有 2,008 个文件、333,036,954 字节（全仓 1,176 个 PNG，其中本测试目录有 1,007 个，含 1,005 张 golden 基准图）。源码只有 1,475 个文件、18,010,275 字节（4.69%）。
6. 重复资源经 SHA-256 精确分组为 76 组、177 个文件，重复浪费 1,751,321 字节（约 1.67 MiB）。重复主要来自 app/assets/mbot/skins 与 runtime/vendor/minimax-bot/miniapp/client/skins、SDK 与 market 的 schema 副本、测试 golden。它们是运行时或生成器各自的输入，不能在本轮直接删除。
7. 许可证与商标边界是本项目独立化最容易被低估的风险：dsh-go/LICENSE 是 AGPL-3.0，但 dsh-go/ASSETS.md 明确把 DSH Go 品牌图形、Deepy 小鲸鱼、鲸娘、鲸鱼尾巴及其生成物排除在 AGPL 之外，修改版发布前必须替换或取得授权；PiPilot、DeepSeek Harness、DS Bot、Phase、DSHA、ds-harness-remote、Phosphor、JetBrains Mono、WebRTC 等第三方代码/素材有各自的版权与通知义务，不能当历史残留删除。
8. 本轮已形成 7 份审计文档和 1 个只读盘点脚本；未运行 Flutter、Dart、Gradle、Kotlin、CMake、Node 测试或 APK 构建，所有“通过/未验证”判断均来自静态代码与仓库现有 CI 定义。

## 2. R1.1 全仓目录与体积

### 2.1 统计口径

- 跟踪文件：git ls-files -z，共 5,289 个；字节数为这些文件的 stat 大小之和，基线不含本轮新增的 docs/refactor/ 与 tooling/refactor-audit/inventory.py。
- 工作区：du -sb --exclude=.git .，共 386,916,096 字节；与跟踪文件字节差 2,519,040 字节，主要是目录元数据；git status --ignored --short 为空，当前没有未跟踪或被忽略的缓存/构建目录。
- Git 历史：du -sb .git，共 349,754,582 字节；git count-objects -vH 显示 1 个 pack、in-pack 12,653 objects、size-pack 332.84 MiB；git log --oneline --all 共 383 条提交。
- 代码行数：按扩展名统计物理行（含空行与注释），Dart 含生成文件与测试；不把行数当作有效代码量。
- 分类占比：脚本 tooling/refactor-audit/inventory.py 按“测试优先，其次文档/许可证，其次资源，再源码、配置、其他”的固定路径与扩展名规则统计为近似占比；测试目录优先归测试，docs 下的图片归文档附件。构建产物单列，不计入六类。
- APK 体积：本轮环境没有 Flutter/Android SDK/NDK 工具链，且明确禁止构建 APK，因此无法给出当前可信的 APK 打包体积；文档不引用历史 APK 数字冒充当前结果。

### 2.2 顶层结构

| 路径 | 角色 | 跟踪文件数 | 跟踪字节数 | 说明 |
|---|---|---:|---:|---|
| dsh-go/ | 当前产品主工程 | 5,136 | 381,887,795 | Flutter/Android、runtime、packages、tooling、sdk、market、examples、docs |
| docs/ | 仓库级交接与调研文档 | 78 | 2,105,698 | HANDOFF、DEVELOPMENT、UPSTREAM-RUNTIME、handoff、research、superpowers |
| packages/ | 根级独立包 | 40 | 198,180 | mbot_settings、mbot-workspace-guard |
| .github/ | CI 工作流 | 10 | 55,605 | 9 个产品相关 + 1 个根 Java 原型构建 |
| gradle/ | 根 Gradle wrapper | 2 | 43,843 | 仅根 Java 原型使用 |
| tooling/ | 仓库级链接检查工具 | 5 | 42,525 | docs-links |
| app/ | 早期 Java 原型 | 7 | 36,074 | README 明确标记废弃 |
| 根文件 | 文档与根构建脚本 | 8 | 20,043 | README、AGENTS、settings.gradle、build.gradle、gradlew 等 |
| tests/ | 根 Java 原型测试 | 3 | 7,293 | 仅测试 com.example.minimaxbot |

### 2.3 dsh-go 内部结构

| 路径 | 跟踪文件数 | 跟踪字节数 | 代码行数 | 角色 |
|---|---:|---:|---:|---|
| dsh-go/app | 3,959 | 359,214,864 | 581,146 | Flutter/Android 工程；含 app/test 333,036,954 字节 |
| dsh-go/app/lib | 925 | 12,480,335 | 318,066 | 813 个 Dart 文件及 l10n 输入/生成物、测试支撑 |
| dsh-go/app/test | 2,008 | 333,036,954 | 189,047 | Flutter/Android 测试、golden PNG；不是构建产物 |
| dsh-go/runtime | 444 | 6,254,766 | 80,023 | minimax-bot-host、vendor/minimax-bot、native-node/native-sqlite 与旧 DSH runtime |
| dsh-go/packages | 201 | 2,260,933 | 45,399 | dsh_client、dsh_remote 及测试 |
| dsh-go/tooling | 153 | 1,925,830 | 29,800 | mobile-runtime-bundle、android-node-probe、model-sdk-probe、构建脚本 |
| dsh-go/sdk | 77 | 642,293 | 6,123 | plugin-kit SDK、schema、脚本 |
| dsh-go/market | 38 | 610,432 | 1,242 | DSH Go 插件市场维护源与夹具，README 说明待拆出 |
| dsh-go/examples | 77 | 174,820 | 2,527 | 插件示例 |
| dsh-go/docs | 178 | 10,657,225 | 0（Markdown/图片） | 上游 DSH Go 文档、设计文档、guide 与展示素材 |

dsh-go/app/lib 内几个直接影响重构判断的模块规模：

| 模块 | 文件数 | 字节数 | Dart 行数 | 说明 |
|---|---:|---:|---:|---|
| lib/bunny | 28 | 594,248 | 15,730 | Bunny 主聊、任务、空间、通知、文件、设置、MMX、B4 |
| lib/bot | 19 | 121,950 | 3,224 | 官方 Bot 入口、设置、提供方、记忆、个人资料 |
| lib/ui | 513 | 5,633,679 | 154,133 | 旧 DSH UI 与共享 theme/common 混在一起 |
| lib/state | 99 | 1,180,517 | 31,976 | 含旧 DSH 状态与少量 Bunny 直接依赖 |
| lib/plugins | 20 | 172,242 | 4,868 | 原生插件协议与 UI seam |
| lib/bunny 对应测试 | 22 个 bunny 测试文件 | test/bots 共 98 文件 8,970,122 字节 | 18,099（test/bots） | 覆盖 Bunny 主聊、任务、空间、通知、文件等 |

（lib/state 与 lib/ui 的精确文件数按目录各自包含子目录；总额以 dsh-go/app/lib 925 文件 12,480,335 字节为准。此处不把估计值用于清理决策。）

### 2.4 语言与代码行数

| 扩展名 | 跟踪文件数 | 物理行数 | 说明 |
|---|---:|---:|---|
| .dart | 1,849 | 556,731 | 含生成 l10n、flutter 测试与 bunny/bot |
| .mjs | 334 | 77,033 | minimax-bot-host、vendor、测试、tooling |
| .kt | 417 | 63,255 | Android 主工程与探针/测试 |
| .js | 150 | 30,307 | vendor、market、sdk、examples |
| .py | 86 | 17,908 | 构建、校验、docs-links、探针脚本 |
| .cpp/.h/.inc | 20 | 3,099 | JNI runtime_publication、fd_vfs、node probe |
| .java | 9 | 712 | 根原型 5 个主源、测试与探针 Java 辅助 |
| .sh | 20 | 1,916 | 旧 runtime 构建/测试脚本与工具 |

### 2.5 源码/测试/文档/依赖/资源/构建产物占比

| 类别 | 文件数 | 文件占比 | 字节数 | 字节占比 | 备注 |
|---|---:|---:|---:|---:|---|
| 测试（含 golden/截图/测试夹具） | 2,598 | 49.12% | 338,240,574 | 87.99% | 主要来自 dsh-go/app/test 与各包 test |
| 源码（含 vendored JS/Dart/Android 源码） | 1,475 | 27.89% | 18,010,275 | 4.69% | 源码体量小，但依赖关系复杂 |
| 文档/许可证/图片附件 | 365 | 6.90% | 14,156,256 | 3.68% | 含 dsh-go/docs/assets 展示素材 |
| 资源（assets/res、字体、图片） | 579 | 10.95% | 10,887,952 | 2.83% | 不含 docs 下图片 |
| 其他（.arb、.gitignore、metadata 等） | 151 | 2.86% | 1,917,023 | 0.50% | l10n 输入 ARB 与杂项 |
| 配置/数据（yaml/json/xml/gradle 等） | 121 | 2.29% | 1,184,976 | 0.31% | CI、lock、schema、Manifest 等 |
| 构建产物 | 0 | 0% | 0 | 0% | 没有跟踪 build/、.dart_tool/、node_modules/、.gradle/ |

依赖情况不能简单按目录大小估算：仓库没有跟踪 node_modules 或 pub cache；第三方代码以 vendored 源码/快照存在，例如 dsh-go/runtime/vendor/minimax-bot 93 个文件、2,690,262 字节；dsh-go/runtime/native-node 3 个文件、16,224 字节；dsh-go/runtime/native-sqlite 6 个文件、39,005 字节；dsh-go/app/assets/mbot 13 个文件、1,034,135 字节（MIT 原 Bot 素材）；dsh-go/packages/dsh_remote 55 个文件、dsh-go/sdk 77 个文件。它们大部分被归入源码/资源/文档类别，不应再从统计中重复扣除。

### 2.6 大文件与重复资源

最大的 10 个跟踪文件全部是测试 golden 或生成物：

| 字节数 | 路径 |
|---:|---|
| 1,476,328 | dsh-go/app/test/shell/adaptive/goldens/wide_panel_dark.png |
| 1,275,234 | dsh-go/app/test/shell/adaptive/goldens/wide_sidebar_dark.png |
| 1,218,079 | dsh-go/app/test/shell/adaptive/goldens/wide_panel_light.png |
| 1,091,521 | dsh-go/app/test/landscape/goldens/w1280_search_light.png |
| 1,068,355 | dsh-go/app/test/shell/adaptive/goldens/wide_sidebar_light.png |
| 1,031,762 | dsh-go/app/lib/l10n/gen/app_localizations.dart |
| 980,874 | dsh-go/app/test/settings/goldens/appearance_dark.png |
| 949,173 | dsh-go/app/test/settings/goldens/appearance_custom_dark.png |
| 941,494 | dsh-go/app/test/engine_settings/goldens/plugin_inventory_dark.png |
| 919,798 | dsh-go/app/test/tiles/goldens/tiles_dark.png |

重复资源：

- 76 组、177 个文件、浪费 1,751,321 字节。
- 最大组：dsh-go/app/assets/mbot/skins 与 dsh-go/runtime/vendor/minimax-bot/miniapp/client/skins 的 fuzzy.png、moon.png、plush.png、toys.png、waffle.png、smiley.png、jade.png、gold.png、glass.png、bubble.png 等各 70–116 KB，成对相同；两侧分别用于 Flutter 打包素材和官方 Bot vendor 快照，不能直接删其中一侧。
- SDK/schema 重复：dsh-go/app/assets/skills/dsh-go-plugin/kit-schema-view.schema.json、dsh-go/sdk/plugin-kit/schema/view.schema.json、dsh-go/market/vendor/native-schema/view.schema.json 三份相同（各 43,750 字节），属于生成器/市场校验/skill 同步的副本。
- 测试 golden 重复：dsh-go/app/test/launch/goldens/launch_handover_light.png 与 launch_icon_mist_handover.png 相同（81,201 字节），不能在没有测试审查的情况下合并或删除。
- 其它重复还包括 dsh-go/app/assets/skills/dsh-go-plugin 与 sdk/plugin-kit 的 schema/资源副本、dsh-go/market/vendor/native-schema 与 runtime bridge native schema 副本。

### 2.7 工作区、Git、APK 体积边界

| 口径 | 数值 | 说明 |
|---|---:|---|
| Git 跟踪文件 | 5,289 个 / 384,397,056 字节 | 基线 15b880f，不含本轮新增审计文件 |
| 工作区（不含 .git） | 386,916,096 字节 | 无未跟踪/忽略文件 |
| Git 历史 | 349,754,582 字节 | .git 含 1 个 pack，332.84 MiB |
| APK 打包体积 | 未统计 | 本轮禁止构建，缺 Flutter/Android/NDK 环境；需在 R6 构建后测量并按 ABI 记录 |

### 2.8 废弃工程与理论可清理体积

1. 可直接安全清理：根 app/、tests/、gradle/、gradlew、gradlew.bat、build.gradle、settings.gradle、gradle.properties 与 .github/workflows/android.yml 共 18 个跟踪文件、100,131 字节。证据见 CLEANUP-CANDIDATES.md 的 GREEN-1。
2. 条件性候选（不承诺可清理）：
   - dsh-go/runtime 下非产品旧运行时区域共 222 个文件、2,107,846 字节（runtime 总量扣除 minimax-bot-host、vendor、native-node、native-sqlite）；受旧 Kotlin/Manifest/Dart 接线约束，必须先完成 R2/R3 解耦。
   - 精确重复资源理论去重 1,751,321 字节，但需同步修改 vendor 快照、SDK 同步脚本、market schema 或 golden 测试，不属于“可直接删”。
   - 旧 DSH UI/状态/手机操控/宠物等 YELLOW/GRAY 项与共享代码和许可证耦合，不纳入理论可清理数值，避免虚报。
3. 上述数值不包含 git 历史重写收益；本轮明确禁止重写历史，且保留完整 Git 历史是目标。

## 3. R1.2 依赖审计要点

完整逐项证据见 DEPENDENCY-MAP.md。核心结论如下：

- Flutter 静态导入：lib 下 813 个 Dart 文件，从 main.dart 静态可达 798 个，静态不可达 15 个。bot_app.dart 的闭包仅 26 个文件；bunny_home.dart 的闭包为 769 个文件，说明 Bunny 直接/间接带入了大量旧 DSH UI 与状态。
- Bunny 的直接旧依赖：dsh-go/app/lib/bunny/bunny_home.dart:14-24 直接导入 bot_providers、launch_state、notify_channel、settings_state、ui/chat/voice/voice_bridge、ui/theme/app_theme、ui_config/ui_config_state；bunny_files.dart 导入 ui/chat/render/code_block.dart 与 typography；bunny_markdown.dart 导入 markdown_math/math_syntax/table_syntax；bunny_settings.dart 导入 remote/secret_store.dart；bunny_notifications.dart/bunny_schedules.dart 导入 notify/notify_channel.dart。
- bot 直接依赖：package:dsh_client（12 个 bot 文件引用 MiniMaxBotApi 等）、package:mbot_settings（10 个文件）、launch/launch_state、l10n；BotEntry 不经 RootGate，但整个应用仍编译 dsh-go/app/lib/app.dart 的 RootGate 兜底与旧主题链。
- Android 原生：MainActivity.provideFlutterEngine 手动注册 28 个插件；MainActivity.onCreate 仍调用 LaunchStart.onActivityCreate（旧 DSH 自动启动）与 LaunchScreen；AndroidManifest 仍声明 DshService（旧 DSH specialUse FGS），同时声明 BotRuntimeService 与 isolatedProcess=true 的 IsolatedBotService。
- 产品运行链：BotRuntimePlugin / BotRuntimeService / IsolatedBotService → EmbeddedBotNode / libmbot_node_runtime.so → runtime/minimax-bot-host/mobile-runtime-entry.mjs → compiled host（由 tooling/mobile-runtime-bundle/build.mjs 以 @mbot/compiled-host 别名装配）→ 官方 MiniMax Code/minimax-bot runtime；不与旧 DSH/PRoot 启动链共享。
- 官方运行时的两个 pin 必须分开：产品 pin 97818b2890b4acae1c6bd1200a226ff506680628（IsolatedBotService 非 preview、prepare-product.py PIN_COMMIT、upstream-runtime-pin.mjs）与 Bunny Preview 素材 pin 787f87af8420e55fb7f3c51e254db696e6eb3ab2（PREVIEW_PIN、bunny-preview.mjs、preview 包名判断）。本轮不得统一、升级或修改摘要。
- 旧 DSH runtime（PRoot/Ubuntu/rootfs/旧 shell 执行链/旧 bridge/patches/locks/direct/media/boot/session-deletion）没有出现在当前产品入口与产品 CI 的实际命令中；dsh-go/runtime/build-runtime.sh:2-21 仍描述 Ubuntu Base + Node + DSH + Termux proot 的旧产物，并期望生成 assets/runtime/rootfs 与 libproot 等；当前仓库不存在 dsh-go/app/assets/runtime，也没有 rootfs 二进制。Kotlin RuntimeController.kt:51-53、189-353 仍保留 manifest/installer/DshProcess 路径，LaunchStart.kt:55-78 仍可能启动旧运行时，因此只能标记为 YELLOW。

## 4. R1.3 与 R1.4 摘要

- 核心功能保护：完整表格见 CORE-PROTECTION.md。Bunny 28 个文件 15,730 行、Bot 19 个文件 3,224 行、minimax-bot-host 119 个文件、Android 原生 isolated UID/双库/模型/凭据/备份链均为 RED；旧共享基础设施和尚未接通的插件/OAuth/Sub-Agent/远程控制为保留或后续复用，不按废弃处理。
- 品牌/许可证：完整 A–E 分类见 BRAND-LICENSE-AUDIT.md。当前 applicationId 已是 io.github.ccch1mneyyy.dsh_app.mbot（preview 为 .bunny.preview），但 namespace、Kotlin package、Dart package 仍是 dsh_app；namespace/JNI/旧数据迁移属于高风险 B/C。DSH Go 品牌、Deepy、鲸娘、鲸鱼尾巴、品牌图标和 docs 展示素材为 E 类受限素材；AGPL-3.0 与第三方许可证/版权声明为 D 类必须保留项。

## 5. R1.5 推荐目录与限制

推荐取消 dsh-go/ 历史层，让仓库根直接成为 mbot 工程根：app/（原 dsh-go/app）、runtime/（原 dsh-go/runtime）、packages/（合并根 packages 与 dsh-go/packages）、tooling/（合并根 tooling 与 dsh-go/tooling）、docs/（合并根 docs 与 dsh-go/docs，guide 按 guide_sync.py 期望放 docs/guide）、sdk/、market/、examples/、third_party/、.github/。不建议强行把所有 Flutter 打包资源搬到顶层 assets/：app/assets 被 pubspec.yaml、rootBundle.loadString 与生成器路径直接引用，迁移代价高且容易破坏许可证资源加载。完整映射与逐脚本路径调整见 DIRECTORY-MIGRATION.md。

## 6. 审计限制与复核方式

1. 本轮没有执行构建，也没有 Android 设备/模拟器；所有 Kotlin/Android/JNI/SQLite 结论来自源码、Manifest、Gradle、CMake、CI 和测试代码静态检查。
2. Flutter 静态闭包只解析相对导入和 package:dsh_app/，不解析条件编译、动态 MethodChannel 调用、反射、测试注入或生成代码；package:dsh_client、mbot_settings、dsh_remote 作为外部包叶子处理。不可达文件列表只表示静态 import 不可达，不等于可删除。
3. Node 依赖静态扫描不覆盖 esbuild 别名（例如 @mbot/compiled-host、runtime-minimax、runtime-sqlite 等）、动态 import、createRequire、运行时加载和生成文件；因此以构建脚本与 CI 测试清单为补充证据，不凭“静态未引用”判废弃。
4. docs/UPSTREAM-RUNTIME.md 结尾仍写“钉点树尚未打包进 APK；dsh-go 内当前仍是 DSH runtime”，与当前 Native/Node 产品链和 HANDOFF 不一致，属于文档漂移；本轮按用户要求不修改钉点及摘要，此漂移列入 R5 文档重建，不作为删除依据。
5. 复核盘点：python3 tooling/refactor-audit/inventory.py。脚本只读、只输出 JSON；它不会修改仓库或改变构建流程。

## 7. 本轮交付物

    docs/refactor/R1-AUDIT.md
    docs/refactor/DEPENDENCY-MAP.md
    docs/refactor/CLEANUP-CANDIDATES.md
    docs/refactor/CORE-PROTECTION.md
    docs/refactor/BRAND-LICENSE-AUDIT.md
    docs/refactor/DIRECTORY-MIGRATION.md
    docs/refactor/REFACTOR-ROADMAP.md
    tooling/refactor-audit/inventory.py

下一步等待 R2 指令，不在本轮开始删除、迁移、改包名或重构。
