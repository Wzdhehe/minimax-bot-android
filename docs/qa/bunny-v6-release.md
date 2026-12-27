<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V6 ARM64 构建与验收 · T-V6-B-Release-AOT

分支 `fix/v6-release-aot`，开工基线 `feat/t-plugins@15f2708683c080cff544ff6a35fa3529ba694e35`。**完整 APK 构建 BLOCKED**。本机无 Android SDK、NDK、完整双环境暂存，磁盘余量不足以安装工具链。未触发远端构建、上传 APK、发布或操作设备。以下区分工具链实测与待验产品。

## 模式矩阵

| 项目 | arm64Debug | arm64Profile | arm64Release |
|---|---|---|---|
| 手动选择 | debug，默认 | profile | release |
| 用途 | 开发、热重载、现有探针 | 专用测试机 DevTools、帧采样 | 用户日常验证候选 |
| Dart | JIT，kernel_blob.bin | AOT，libapp.so | AOT，libapp.so |
| Android debuggable | true | true | false |
| 引擎配套 | Vulkan 验证层 | libvmservice_snapshot.so | 二者均禁止 |
| 调试面 | 保留调试桥 | 可调试，禁止使用用户发行私钥 | 禁用调试标志，禁用 VM Service，探针不注册 |
| 签名 | 既有 AGP debug | AGP debug | Gradle 无签名，受保护步骤签名 |
| R8、混淆、资源裁剪 | 关 | 关 | 正式流程均关，实验分阶段 |
| V6 APK 字节数、耗电及帧表现 | BLOCKED | BLOCKED | BLOCKED |
| 设备、16 KiB 系统、实际升级 | 未验 | 未验 | 未验 |

三者为同一包名的互斥安装。Profile 会开放调试能力，不能拿发行证书签 Profile 来解决换装问题。debug、profile 应使用独立测试设备。非 Bunny 的 Bot 及老 x64 Debug 路径保持原用途。

## 主控手动构建

先把工作流与同版代码合入 feat/t-plugins。GitHub 要求手动工作流存在于默认分支。在 Actions 选 **Bunny Mobile ARM64 Preview**，Run workflow 选择 feat/t-plugins。设 mode 为上述单个值，source_run 默认为已审查的 51928171802。compare_run 留空，publish 保持 false。保留原有专用 push 条件与单独比较模式，普通独立分支不会启动构建。commit 留空取触发时 HEAD。debug 支持旧祖先 SHA，profile 要求含 V6，release 只签本次触发的完整 HEAD。每次只有一个 variant，不用矩阵。三次比较应确定 HEAD 没变。

下载该次 run 的 `bunny-preview-<run_id>-<attempt>`，保留期 7 天。Debug 文件名继续用 `Bunny-Mobile-ARM64-Preview-<sha12>.apk`，另外两种在 sha12 前加入 `Profile-` 或 `Release-`。解压到独立目录，运行 `sha256sum --strict -c SHA256SUMS.txt`，核对 BUILD-INFO.json 的 commit、mode、code、bytes、sha256、certificateSHA256 和 nodeArchiveSHA256。另有 TEST-REPORT.md、APK-SIZE-REPORT.md 和逐条 APK-INVENTORY.json。历史 publish 功能仍须显式选择，本轮不要选择。

```bash
A=dsh-go/tooling/bunny-arm64
python3 -B "$A/compare_modes.py" debug-dir release-dir
python3 -B "$A/compare_modes.py" profile-dir release-dir
```

比较器要求同提交、包名、权限、导出组件及 Node pin 一致，计算各组净差和 ZIP 开销，列出需复查的 runtime 文件差异。两份报告先独立核验摘要。签名不同只允许离线比较。已有 apk_inventory.py --baseline 用于同模式回归，不能拿 Debug Vulkan 层消失当作同模式回归豁免。

## 旧安装与证书

[旧发布](https://github.com/Wzdhehe/minimax-bot-android/releases/tag/bunny-preview-20261226-678a2f631fc3-51950515210-1) 的 BUILD-INFO.json SHA256 为 `0edc19228940c2b9f38ae720fb555a8a12f6379fb5a81d25c7a64e02de46f655`，已对上同次 SHA256SUMS.txt。run 51950515210、arm64Debug 1.0.9 (12262100)、478,404,645 B，APK SHA256 为 `fbe5f00f4329d00f1d9c0ce8bf3e69675c6ce21c03dbe65f009785e60af3fb5e`。签名记录为 ephemeral debug，证书 SHA256 为

```
1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc
```

回查 678a2f631fc3 的 workflow、dependencies.sh（要求无 key.properties）、Gradle 和 release.py，临时 runner 使用默认 debug 身份，未见稳定签名接线或私钥持久化。未检查私有 Secrets 或外部备份，不能据此认定私钥仍在。指纹和公钥都无法代替签名私钥。**若无对应私钥，不能直接覆盖旧 Preview。保留原安装，禁止卸载、清数据或强降级**。即便找到旧调试私钥也不要把它当长期发行凭据。独立 ID 过渡与用户授权的迁移须主控另决，当前没有切换路径或迁移资料。

- 包名保持 `io.github.ccch1mneyyy.dsh_app.bunny.preview`，无 applicationIdSuffix。namespace、JNI 名、文件提供器及数据库布局不变。沿用 UTC+8 分钟编码 versionCode，pubspec +1 回退到该编码。并发重跑或同分钟可能重号，发放前必须严格递增。
- 新建专用长期 Preview 签名身份并按组织密钥制度受控备份。在 GitHub Environment `bunny-preview-signing` 限定 feat/t-plugins、可信审批者与审核后的 workflow。四个 Environment Secrets 为 BUNNY_STORE_B64（单行 Base64 keystore）、BUNNY_STORE_PASS、BUNNY_KEY_ALIAS、BUNNY_KEY_PASS。另设环境变量 BUNNY_CERT_SHA256，64 位十六进制无冒号，由可信证书独立取得。debug 环境 bunny-debug 不放签名材料。此轮未创建或配置实际凭据。
- 只在签名步骤注入 Secrets，临时私有目录、关闭命令回显、口令用 env 引用、退出清理。缺证书或凭据、签名失败、v2/v3 不通过、证书不符均停。启用 v1/v2/v3，不发布 v4 旁文件。最终签名包再次通过整套校验。构建与签名步骤仍在同一临时 runner，步骤级隔离不能抵御恶意构建脚本。只审批审查过的 HEAD，不对不可信 PR 开放。生产分发前宜进一步独立签名 runner 或远程密钥服务。
- 有可信的已安装 base APK 副本和新包时，在含 apkanalyzer 和 apksigner 的主机执行 `python3 -B "$A/update_check.py" old-base.apk new.apk`。校验双方签名、单签名者、包名与递增版本。它不接触设备，也不替代系统安装检查。新身份首次仅在空白测试机验证，以后用同一身份证书做有数据的正常升级测试。

## 构建链与保护项

- 固定 Flutter 3.50.3，源码 [FlutterPlugin.kt](https://github.com/flutter/flutter/blob/493b58a7f990b9f69491a0116208c713946ece77/packages/flutter_tools/gradle/src/main/kotlin/FlutterPlugin.kt) 和 [FlutterPluginUtils.kt](https://github.com/flutter/flutter/blob/493b58a7f990b9f69491a0116208c713946ece77/packages/flutter_tools/gradle/src/main/kotlin/FlutterPluginUtils.kt)。插件从 debug 初始化 profile，优先按 profile 名再按 debuggable 选引擎，release 默认可能启用代码及资源裁剪。AGP 9.1.1、Gradle 9.3.1、Kotlin 2.4.0、Java 17、NDK 27.3.13750724、API 26 至 target 36 均未升级。
- release.sh → gate.py prepare/verify → runtime/bunny-ubuntu/assemble.py --build-apk --mode → flutter build apk --所选模式 --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true。Gradle 以 bunnyBuildMode、bunnySingleArm64、required Ubuntu 收敛 variant，复用 src/bunny 的 Manifest、res、assets 与构建前双校验。main.dart 入口、插件注册、MethodChannel 和权限代码未改。Preview Release 通过编译常量 BUNNY_RELEASE 和实际非调试、精确包名、ARM64、运行架构、schema、双库、固定 pin 和五项资源摘要联合准入。
- 旧 gate 的 aapt2 检查改为按模式匹配，默认仍严格 Debug。release.py 对合并清单再查 allowBackup=false、extractNativeLibs=false、testOnly、旧版权限下限、危险权限拒绝、三项隔离服务、前台服务、唤醒广播、Phone Use 默认关闭及绑定权限。保留原生文件直接映射、单 ABI、zipalign -P 16 4、ELF PT_LOAD 和 DT_NEEDED、JNI_OnLoad、SQLite 导出、Node/ICU、Guest kernel/root、QEMU 引擎及 bridge 逐项比对。共享库不压缩，旧的受校验 keepDebugSymbols 列表不动，库存列出调试段和静态符号。不要手工 strip 已固定摘要的库。未开启 Dart 混淆，未上传私有符号包。
- Flutter 引擎固定 `95122026668d749d712dbdb069255e7385e5029f`。取 Google Flutter Maven 的 io.flutter:arm64_v8a_{debug,profile,release}:1.0.0-该版本，按 ELF 第 64 字节至最后 PT_LOAD 文件末尾的 SHA256 识别实际引擎，避开 strip 改写的 section 表。此检查不代替整包签名。严查 libapp.so 动态符号、快照版本和 Android ARM64 特征，AOT 禁止残留 kernel_blob、Debug snapshots 或 Vulkan 验证层。检查 DshIcons、JetBrainsMono，中文依赖系统字体回退及原 l10n，仍需真机检查。
- Node 24.22.2 full ICU 固定生产提交 `787f087326c9bb4fad2f1fb25cb319e9e89342d5`，artifact 17911705972。GitHub API 查询时成功且未过期，过期时间 2027-01-02T12:19:32Z。先核对仓库 ID、分支、工作流、任务成功、生产源码与环境 pin，再验外层、内层、库、headers、metadata、许可与 ELF。首次仅保存已核对的外层 ZIP，精确命中仍复核生产任务与全部摘要。缓存未填充或被驱逐且源归档过期时停止，须重新独立审查来源，绝不自动重编。Ubuntu 仅复用固定输入缓存，重新验摘要、组装并校验，沿用 V5 zstd 19。未新增 Gradle、Flutter SDK、pub、签名、用户数据或本地执行目录缓存。保持既有 pin、锁文件和离线首启。
- AOT 走 Dart 编译器可达性与默认图标裁剪。正式流程固定 bunnyShrinkStage=off。仅在干净本地实验目录以 ORG_GRADLE_PROJECT_bunnyShrinkStage 指定 code（只裁未引用代码）、obfuscate（再缩短名称）或 resources（再裁 Android 资源）。三档暂禁额外优化，GitHub Actions 拒绝实验档。逐档比较 DEX、res、冷启，逐档通过设备验收后再决定开放。风险包括反射、Worker 重启、Launcher 别名、动态资源、WebView 桥和 JNI。保留原 ProGuard 文件、Ubuntu consumer 规则、GeneratedPluginRegistrant、工作类、原生方法与 JavascriptInterface，禁止靠大范围忽略缺类警告通过。当前应用核心用 org.json、Bundle、MethodChannel，未发现需新接入的 kotlinx.serialization 生成器。R8 规则与实际节省均待验。

## 本地证据与剩余风险

历史分类见 [V5 明细](../V5-APK-SIZE.md)。旧 Dart Debug 63,924,514 B、引擎 38,076,776 B、验证层 15,684,360 B。此次分段读取旧包的中央目录及引擎，Debug 载荷和加载区摘要通过。官方 Profile 和 Release 引擎用 Debian LLVM 19.1.7 --strip-unneeded 后分别为 12,141,192 和 11,346,624 B，加载区摘要与各自原件一致。仅为独立引擎实验。整包净差、首次安装占用及用户数据 352 MB 的变化均未知，未清理任何用户数据。

在固定引擎的 Linux 工具上使用 dartaotruntime、frontend_server_aot.dart.snapshot、flutter_patched_sdk（Release 用 product）和 android-arm64-{profile,release}/linux-x64.zip 内各自的 gen_snapshot。以只打印一行的 main.dart 运行 --target=flutter --aot --tfa、对应 dart.vm.product / dart.vm.profile，再执行 gen_snapshot --deterministic --snapshot_kind=app-aot-elf --strip。两个真实 ARM64 小样通过 check_loads、库存解析与模式识别，LOAD 对齐 65,536 B。该版本导出 _kDartSnapshotData 和 _kDartSnapshotText，快照标记分别为 release（Profile）与 product（Release）。未编译完整 Bunny Dart 业务，未在 Android 执行。

| 本地主机验证 | 结果 |
|---|---|
| bunny-arm64 全部 test*.py | 53 通过，含模式互换、模拟签名、缓存损坏、只读观察、库存差额 |
| android-node-probe/test_arm64*.py | 72 通过 |
| test_bunny_arm64_device.py | 6 通过 |
| runtime/bunny-ubuntu/test/test*.py | 11 通过 |
| BotCodeAssetsTest | 6 通过，Kotlin 2.4 JVM、Android 桩及模拟 BuildConfig，非 Gradle |
| gate.py pins、actionlint 1.7.9、bash -n | 通过 |
| AGP 编译、真实签名、签名轮换、Actions 缓存、完整 Guest 实机 | BLOCKED |

首次稀疏检出缺 vendor、workspace guard 与 runtime/lib，补齐原仓库路径后复跑。签名测试只用模拟签名器，验证缺凭据、错误模式、失败清理、错误指纹与口令不出现在参数或输出。Manifest 源覆盖测试不能替代真实 AGP 合并。保留风险还包括镜像可用性、Flutter 复制 unsigned 产物、ROM 日志权限、系统后台节流。Release 会激活旧 UsageBuild.active 分支，usage_stats.dart 仍受 enabled 与 noticed 控制，首启需核实未同意时无意外外发。未改统计策略。

## 非侵入式设备验收

保留原 Debug 设备与调试桥脚本，不用 run-as 或调试广播验 Release。对已核准安装、尚未冷启动的专用 ARM64 真机，在 Linux 构建主机提供可信 CI 的完整包摘要与预先核实的证书摘要。观察脚本先离线验签、对齐、清单和模式，再比对设备已装单 APK 字节摘要。看到提示后手动启动，最多观察 210 秒。脚本仅用只读 adb 查询与按 PID 过滤的日志，检查主进程与独立 UID、授权顺序和 bot_ready。它不安装、不停止应用、不模拟输入、不写设备，不代替 CI 暂存来源与依赖校验。若 ROM 拒绝读取，记录 BLOCKED，不能关闭保护或改用 root。

```bash
python3 -B "$A/observe_aot.py" --mode release --sdk "$ANDROID_HOME" \
  --apk "$APK" --serial "$SERIAL" --sha256 "$APK_SHA256" --certificate-sha256 "$CERT_SHA256"
```

1. 先在 4 KiB 与 16 KiB 测试机离线首启，验证中文、图标、主聊、任务、双库、日志导出、Node Intl 和 Guest Python 离线 wheel。检查 QEMU 只在授权后运行、独立 UID、重启恢复。保留原有拒绝与超时测试。
2. 验 WebView 与桥、浏览器、插件/MCP、PTC、Skydive、Widgets、相机、Phone Use 默认关闭与逐次审批。Release 确认无 VM Service 监听和调试探针。用测试数据检查权限拒绝、定时唤醒、重启、时区、MY_PACKAGE_REPLACED、后台恢复和通知。
3. 同稳定证书严格递增版本，在测试数据上核对聊天、配置、插件、记忆与 Keystore 可用性。签名不一致立即停止。旧用户机不做迁移实验。
4. 小米 14 核实实际 120 Hz、固定亮度、温度与数据集，用 Profile DevTools 和 Release 系统帧时间/诊断导出分别采样。8.33 ms 是 120 Hz 帧周期，不能靠 Debug 跑分推断日常掉帧、发热或续航。将样本交 A/C，未达标保留上个可用测试包和资料，禁止通过降级安装回退。
