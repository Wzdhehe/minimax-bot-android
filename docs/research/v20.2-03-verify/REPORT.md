# Bunny V20.2 03-verify 独立验收报告

- 仓库：`Wzdhehe/minimax-bot-android`
- 固定基线：`fix/v20.2-combined @ afdcdae6df7b872ad50b36b1ad792d799f83bef6`
- 独立工作树 / 分支：`qa/v20.2-03-verify`
- 审查对象：A/B 两组真实发布约定、C 组 `dsh-go/tooling/bunny-release/*` 签后验包工具与源码审计规则
- 验收性质：独立只读审查 + 独立门禁实现 + 合成正反例/差分实测 + 源码告警排查

> **重要边界：本报告不构成真实 Release APK 的通过结论。** 当前环境没有真实签名 APK、Android SDK/JDK、`flutter`、正式证书或签名私钥；真实签名验包、R8 后 DEX 标记、Ubuntu bridge 字节复核和真机验收均为 **BLOCKED（未执行）**。本报告中的正例、反例全部是临时目录中的**合成夹具**与假 Android 工具，仅用于验证门禁逻辑，不能冒充真实产物通过。

## 0. 结论摘要

| 项目 | 结果 | 证据性质 |
|---|---|---|
| 独立门禁 `post_sign_verify.py` 实现 | 已完成，只读、fail-closed，固定 A/B preview 约定 | 实测（合成夹具） |
| 独立门禁单元/差分测试 | `Ran 11 tests in 18.756s — OK` | 实测（合成） |
| C 工具自带测试 | `Ran 21 tests in 16.119s — OK` | 实测（合成） |
| B 工具自带测试 | 10 项：9 通过，1 跳过（缺 Android fixture tools） | 实测（合成） |
| C 源码审计 | 7 项检查全通过，0 failure，29 warnings（14 Dart + 15 Android） | 实测（静态规则） |
| 合成正例 | C 与独立门禁均退出 0 | 合成，**非真实 APK** |
| 8 个 C 缺口反例 | C 全部退出 0 / `passed=true`；独立门禁全部退出 1 并给出失败码 | 合成差分 |
| 真实 Release APK 签后验证 | **未执行 / BLOCKED**：无真实签名 APK、无 SDK/JDK/keystore、无 `flutter` | 阻塞 |

**核心结论：**

1. **C 的 `verify_release.py` 不能单独作为 V20.2 真实 Release 的签后放行门禁。** 它在 expectations 配置正确、合成产物上可工作，但对照 A/B 真实约定存在 **5 类直接放行缺口（V-01～V-05）**：不强制 v1 签名、不要求 B 的完整 OCR/phone-use 载荷、不核对 B 收据与固定 preview 包名/版本、权限按短名匹配可被冒充、Ubuntu `build_inputs` 不与仓库 pin 比对。合成差分中 8 个应拒用例被 C 全部放行。
2. **另有 4 项支持性缺陷/风险（V-06～V-09）**：依赖未在 R8 keepnames 中的精确 DEX 类名标记、README 宣称的 `requireNodeIcu` 无法通过白名单、未固定 build-tools 36.0.0 且缺 `zipalign -c -P 16 4`、模板 `minVersionCode` 与 B 版本公式不一致。其中 `requireNodeIcu` 与占位证书属于 fail-closed 行为，不会错误放行，但会造成配置/工具行为不一致。
3. **已新增独立只读门禁** `dsh-go/tooling/bunny-reliability/v20.2-03-verify/`，按 A/B 真实约定固定 preview 包名、从 `pubspec.yaml` 读取 versionName、校验 B 收据/文件名/SHA256SUMS、版本区间、v1+v2+v3、单签名者与正式证书、`zipalign` 16 KiB/4 字节对齐、完整 24 项 B 载荷及 preview 扩展资产、Ubuntu 三资产及 pin 文件、精确全名权限、清单隔离与无障碍配置、AOT/ELF/ZIP/凭据扫描。C 工具原样保留，仅作补充且必须理解其盲区。
4. **29 条警告排查**：未发现直接打印 API key/token/密码/完整用户输入/原始无障碍屏幕文本；有 **5 条 Dart `debugPrint` 直接输出原始异常文本**（#4、#5、#6、#10、#11，中低风险，建议改成稳定错误码或脱敏摘要）；其余为固定文案、内部枚举/计数/布尔或异常类名。审计规则是单行匹配，不能覆盖多行 `Log`、`Log.w/e`、WebView/JS/Node 日志或运行时重定向，静态/合成结果**不能证明运行时无敏感日志**。
5. **签后通过条件**：对真实产物运行独立门禁，必须得到退出码 0 且 JSON 中 `passed=true`、`failures=[]`，同时通过下列 `apksigner --min-sdk-version 23`、`zipalign -c -P 16 4` 复核与 A 侧 `verify_bundle.py` 原始字节复核；模板、合成夹具、本报告中的任何 `PASS` 均不得用于替代真实签后结论。

## 1. 范围、约束与交付物

### 1.1 固定基线与只读范围

- 从 `<workspace>/repo` 新建独立工作树 `<workspace>/v20.2-03-verify`，分支 `qa/v20.2-03-verify`，起点与 `origin/fix/v20.2-combined` 均为 `afdcdae6df7b872ad50b36b1ad792d799f83bef6`。
- 已先读 `AGENTS.md`、`dsh-go/AGENTS.md`、`docs/HANDOFF.md` 及全部 `docs/qa/v20.2-*.md`（release-verification、release-ci、release-acceptance、release-risks、apk-size）。
- 审查联合范围 `f41959fe..afdcdae6`（26 个文件，约 4054 行新增），涵盖 A 的 Gradle/资源/测试、B 的 `.github/bunny-release/*` 与工作流、C 的 `dsh-go/tooling/bunny-release/*`。
- 未修改产品源码、旧断言、CI、仓库配置、`bunny-release.pro` 或 C 的签后验包工具；未触发 GitHub Actions；未使用正式密钥、签名材料或任何付费服务。

### 1.2 新增交付物（仅两个允许目录，全部为文本/JSON）

| 路径 | 作用 |
|---|---|
| `dsh-go/tooling/bunny-reliability/v20.2-03-verify/post_sign_verify.py` | 独立只读、fail-closed 签后验包器；校验 B 签名产物目录（APK + `BUILD-INFO.json` + `SHA256SUMS.txt`） |
| `dsh-go/tooling/bunny-reliability/v20.2-03-verify/verify-post-sign.sh` | 单命令入口，透传参数；无参数退出 2 并输出用法 |
| `dsh-go/tooling/bunny-reliability/v20.2-03-verify/test_post_sign_verify.py` | 合成正反例、C 差分与常量一致性测试，共 11 项 |
| `dsh-go/tooling/bunny-reliability/v20.2-03-verify/README.md` | 门禁说明与真实签后命令 |
| `docs/research/v20.2-03-verify/REPORT.md` | 本验收报告 |
| `docs/research/v20.2-03-verify/evidence/c-tool-tests.txt` | C 自带 21 项测试输出 |
| `docs/research/v20.2-03-verify/evidence/b-tool-tests.txt` | B 自带测试输出（9 通过，1 跳过） |
| `docs/research/v20.2-03-verify/evidence/c-surface-audit.json` | C 源码审计实际输出（`root` 已脱敏为 `<repo>`） |
| `docs/research/v20.2-03-verify/evidence/independent-tests.txt` | 独立门禁 11 项测试输出 |
| `docs/research/v20.2-03-verify/evidence/differential-results.json` | C 与独立门禁的 9 组合成正例/反例差分结果 |
| `docs/research/v20.2-03-verify/evidence/environment-probe.txt` | 真实工具/产物缺失的环境阻塞快照 |

> 公开仓库合规：未包含 APK/AAB/SO/DEX/密钥/证书/keystore/二进制；证据中的仓库绝对路径已脱敏；未记录或回显任何 API key、token、cookie、密码或登录态。

## 2. A/B 真实约定与 C 工具审查

### 2.1 A/B 侧的固定事实（已核对源码）

**A 侧（产品/构建约定）**

- `dsh-go/app/android/app/build.gradle.kts:98`：`applicationId = if (bunnyPreview) "io.github.ccch1mneyyy.dsh_app.bunny.preview" else "io.github.ccch1mneyyy.dsh_app.mbot"`；B 的发布构建固定 preview。
- `build.gradle.kts:101/106`：`minSdk = 26`，`targetSdk = 36`；`dsh-go/app/pubspec.yaml:23`：`version: 1.0.9+1`，故 versionName 为 `1.0.9`。
- `build.gradle.kts:179-183`：Release 明确开启 `enableV1Signing / enableV2Signing / enableV3Signing = true`；注释说明虽然 minSdk 26 会让 AGP 默认丢弃 v1，但发布显式保留三方案。
- `build.gradle.kts:197-204`：Release 开启 `isMinifyEnabled=true`、`isDebuggable=false`；`:239-243` 拒绝 debug fallback。
- `dsh-go/app/android/app/bunny-release.pro` 仅对 7 个清单组件 `-keepnames`：`BunnyPhoneService`、`SkydiveMicService`、`DuplexService`、`BunnyWakeReceiver`、`BotRuntimeService`、`IsolatedBotService`、`McpCallbackActivity`。
- 主清单包含 `IsolatedBotService(:mbot_runtime)`、`SqliteBackupService(:sqlite_backup)`、`DuplexService`/`SkydiveMicService`（麦克风）、`BotRuntimeService`/`DshService`/`PetOverlayService`（specialUse + subtype）、`NewChatTileService`（`BIND_QUICK_SETTINGS_TILE`）、`allowBackup=false`、`extractNativeLibs=false`、`networkSecurityConfig`，并移除 `SYSTEM_ALERT_WINDOW`/`WRITE_SECURE_SETTINGS` 等。
- `src/bunny/AndroidManifest.xml` 包含 `bunny.ubuntu.WorkerService`（`:ubuntu_guest`、isolated、exported=false、`enabled="${ubuntuEnabled}"`）与 `BunnyPhoneService`（`enabled=false`、`exported=true`、`BIND_ACCESSIBILITY_SERVICE`、AccessibilityService intent-filter、`@xml/bunny_phone`）。

**B 侧（可信发布/签名约定）**

- `.github/bunny-release/build.sh:32-33` 固定 `--release --flavor arm64 --dart-define=BUNNY_PREVIEW=true`；`:14-18` 设置 `bunnySingleArm64/bunnyArm64Release/bunnyUnsignedRelease/bunnyUbuntuMode=required`。
- `.github/bunny-release/release.py` 的 `REQUIRED` 共 **24 项**：含 `lib/arm64-v8a/libmlkit_google_ocr_pipeline.so`、4 个 MLKit OCR 模型文件（`taser_...binarypb` 与 `line_recognition_legacy_mobile/Hani_ctc/optical/{conv_model.fb,lstm_model.fb,assets.extra/LabelMap.pb}`）、`assets/bunny-plugins/phone-use.json`、全部 Node/Flutter/Ubuntu/桥接与 SQLite 库、Ubuntu 三资产（`boot.json/root.dat/kernel.dat`）及清单/DEX。
- 固定摘要：`NODE = 86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af`；`ARCHIVE = 3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120`；`OLD_CERT = 1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc`。
- `release.py:60-66/170-178`：`versionCode = 1_000_000_000 + GITHUB_RUN_NUMBER`，要求 `1_000_000_001..2_100_000_000` 且不高于 Android 上限。
- `release.py:154-160/224-226`：产物为 `signed/Bunny-arm64-<versionCode>-<commit[:12]>.apk`、`signed/BUILD-INFO.json`（字段 `commit/controller/package/versionCode/run/variant/certificateSHA256/unsignedSHA256/sha256/nodeArchiveSHA256`）与 `signed/SHA256SUMS.txt`（两行：APK 与 BUILD-INFO.json）。
- `release.py:194-205`：`apksigner sign` 显式开启 v1/v2/v3、关闭 v4；随后用 `apksigner verify --min-sdk-version 23 --verbose --print-certs` 检查单 signer、证书摘要等于正式证书、`v1/v2/v3: true`，并执行 `zipalign -c -P 16 4`。
- `release.py:227` 与工作流固定 Android build-tools `36.0.0`（`build.sh:23`、`bunny-release.yml:92/115` 安装 `build-tools;36.0.0`）。
- A 侧 `prepare-product.py:34-35` 固定 `PREVIEW_PIN=787f87af8420e55fb7f3c51e254db696e6eb3ab2`、`PIN_COMMIT=97818b2890b4acae1c6bd1200a226ff506680628`；preview manifest 要求 `pinCommit=PREVIEW_PIN`、`databaseLayout=primary+bunny`、schema 1、5 个运行时文件、`libnode.so` 摘要 `86a5f246...17ab9af`。
- `dsh-go/runtime/bunny-ubuntu/verify_bundle.py` 比对 8 个 pin 文件摘要（`wheels.json/offline.json/build_image.py/guest/bunny_office.py/guest/bunny_skill.py/guest/node.py/catalog.json/catalog.py`）、`guest_sha256 == sha256(guest/init.py)`、`preinstalled == sorted(wheels.json 名称前两段用 == 拼接)`，并要求 `assets/ubuntu` 精确三文件与 bridge 符号/ELF ABI/对齐。

### 2.2 C 工具做对的部分（公平记录）

- expectations 解析有白名单，未知键拒绝；占位 `signerSha256` 会被 `normalize_fingerprint` 拒绝，实测 fail-closed（非错误放行）。
- `apksigner verify` 非零退出视为失败；解析 `Verifies`、signer 数、证书 SHA-256 与 DN，拒绝 `CN=Android Debug`，支持证书钉扎。
- 具备 ZIP CRC/重名/路径穿越、ELF/AOT 与凭据模式扫描、运行时资产 hash、Ubuntu boot 结构及 root zstd/kernel gzip 完整性检查等基础能力；21 项自带测试全部通过。
- 不修改 APK、exit code 语义清晰；因此保留为补充审计工具，而不是删除或修改它。

### 2.3 C 工具缺口清单（V-01～V-09）

| 编号 | 级别/性质 | C 工具现状（证据） | A/B 真实约定与影响 | 独立门禁处置 |
|---|---|---|---|---|
| **V-01** | 高 / 直接放行 | `verify_release.py:183` 默认 `requiredSigningSchemes=['v2','v3']`；`:681` 的 `apksigner verify` 未传 `--min-sdk-version 23`，minSdk 26 下默认行为会跳过 v1；模板也只列 v2/v3 | A `:179-183` 与 B `:200-204` 要求 v1+v2+v3；缺 v1 会安装兼容性回退且违反发布政策。差分 `c_gap_v1_signature_missing`：C exit 0，独立门禁 `missing_signing_scheme` | 固定要求 `v1/v2/v3`，且以 `--min-sdk-version 23` 调用 apksigner 交叉核验 |
| **V-02** | 高 / 直接放行 | C 的 `REQUIRED_RUNTIME_ASSETS`/`PRODUCT_JNI`/`OCR_MARKERS` 不包含 B 的 OCR pipeline 原生库、4 个 OCR 模型、`phone-use.json`；也不按 B 24 项完整清单强校验 | B `release.py:24-39` 将这些列为 REQUIRED；缺失会让 OCR/手机能力静默失效。差分三例（缺 pipeline、缺模型、缺 phone-use）C 均 exit 0，独立门禁分别报 `missing_preview_payload`/`missing_native_library` | 校验 24 项 B 载荷 + 7 项 preview 扩展资产；缺失即失败 |
| **V-03** | 高 / 直接放行 | C 不读取 `BUILD-INFO.json`/`SHA256SUMS.txt`；`load_expectations` 接受任意合法包名正则（`:167-169`），版本只要求 `versionCode` 或 `minVersionCode` 二选一（`:171-174`）；模板 `minVersionCode=12262101` 远低于 B 的 10 亿级公式；未拒绝 `split`/`versionCodeMajor` | 真实 preview 包名固定 `io.github.ccch1mneyyy.dsh_app.bunny.preview`，versionCode 必须是 B 公式合法区间并与收据/文件名一致。差分 `.mbot` 包名与旧 `12262101` 两例 C 均 exit 0，独立门禁报 `wrong_package`/`wrong_version_code` | 固定 preview 包名与 `pubspec.yaml` versionName；校验收据字段、文件名、APK SHA-256、SHA256SUMS、versionCode 区间、`versionCodeMajor=0`、无 `split` |
| **V-04** | 高 / 直接放行 | `verify_release.py:922-927` 用 `short_permission()` 只比较权限短名 | 任意包名前缀的 `INTERNET`（如 `com.example.fake.INTERNET`）都会冒充必需系统权限；真实权限缺失或伪造均可能通过。差分 `c_gap_permission_short_name_spoof` C exit 0，独立门禁 `missing_permission` | 用 `android.permission.*` 全名精确集合匹配必需/禁止权限 |
| **V-05** | 高 / 直接放行 | `verify_release.py:578-630` 校验 Ubuntu `boot.json` 结构、root zstd/哈希、kernel gzip/哈希，但只要求 `build_inputs`/`preinstalled` 非空（`:593-602`），不与当前 checkout 的 pin 比对 | A 的 `verify_bundle.py` 逐项比对 8 个 pin 文件摘要、`guest_sha256 == init.py`、`preinstalled` 推导值；陈旧镜像可被当成当前产物。差分 `c_gap_stale_ubuntu_build_inputs` C exit 0，独立门禁 `ubuntu_boot_pins_mismatch` | 读取 `--repo` 中 pin 文件重算 SHA-256、重算 guest/init.py 摘要与 wheels 列表并与 boot.json 精确比对 |
| **V-06** | 中 / R8 风险（当前阻塞验证） | `verify_release.py:88-94/640-664` 依赖 DEX 中精确字符串标记：`PhoneOcr`、`BunnyBrowser`、`BrowserPage`、`SkydiveBridge`、`UbuntuChannel` | 这 5 个类不在 `bunny-release.pro` 的 7 个 `-keepnames` 中；Release 开启 R8 `minifyEnabled`，类名可被重命名/内联，真实 APK 上标记检查可能误报或失去意义。无真实 R8 APK，无法确定实际结果 | 独立门禁不把精确类名当唯一能力证据，改为校验完整 payload/清单/服务/权限/签名；是否保留 DEX 标记作为补充需待真实 APK 验证 |
| **V-07** | 低 / 配置缺陷（fail-closed） | README 宣称 `requireNodeIcu` 可配置，但 `load_expectations` 的 runtime 白名单（`:194-199`）不接受该键，而执行处 `:543` 又读取它；实测报 `invalid_expectations: unexpected keys in runtime: requireNodeIcu` | 用户按文档设置会直接 exit 2，不会错误放行，但期望文件与实现不一致 | 独立门禁不依赖该键；完整校验 runtime manifest 与库文件/pin，不提供未实现开关 |
| **V-08** | 中 / 工具链与对齐 | `resolve_tool`（`:722-748`）取 `build-tools` 下最高数字版本或 PATH；全文未调用 `zipalign` | B 固定 36.0.0 并执行 `zipalign -c -P 16 4`；不同 build-tools 版本可能导致验签差异，16 KiB 页对齐/4 字节对齐缺失未被检查。差分未覆盖真实工具，仅静态确认 | 独立门禁用固定 `build-tools/36.0.0/{apksigner,zipalign}` 与 `cmdline-tools/latest/bin/apkanalyzer`，缺任一工具退出 2；执行 `zipalign -c -P 16 4` |
| **V-09** | 低 / 模板陈旧 | 模板 `signerSha256` 占位值实测被拒（正确）；但 `minVersionCode: 12262101` 与 B 的 `1_000_000_000 + run` 公式不一致，且模板方案仍为 v2/v3 | 若直接照抄模板，只形成宽松下限或与 V-01 叠加；不能证明产物来自 B 收据/当前 run | 不读取模板作为通过依据；真实运行必须显式传正式证书 SHA-256 并校验 B 收据、固定包名与版本区间 |

**小结：** V-01～V-05 是必须修复/绕开的**放行缺口**；V-06 是只能在真实 R8 APK 上确认的**静态风险**；V-07 是 fail-closed 的配置缺陷；V-08、V-09 是工具链/模板一致性缺陷。C 工具自身测试通过不能覆盖这些差异，因此真实签后验收应以独立门禁为主门禁，C 审计仅作补充。

## 3. 独立签后门禁实现

独立门禁位于 `dsh-go/tooling/bunny-reliability/v20.2-03-verify/`，文件 `post_sign_verify.py` 为纯 Python 标准库实现，只读打开输入文件，不写入签名目录、不调用 Gradle/Flutter、不触发任何网络或 Actions。入口 `verify-post-sign.sh` 无参数退出 2，并透传 `--signed-dir / --cert-sha256 / --sdk / --repo / --out`。

**输入布局：** `--signed-dir` 必须直接包含一个 `Bunny-arm64-*.apk`、`BUILD-INFO.json`、`SHA256SUMS.txt`，或其父目录下存在 `signed/` 子目录；拒绝额外条目、符号链接、路径穿越和重名 ZIP 项。`--repo` 指向固定产品 checkout（用于读取 `pubspec.yaml` 版本和 Ubuntu pin 文件），`--cert-sha256` 必须显式传入 64 位小写十六进制正式证书 DER SHA-256（不读取模板占位值）。

**校验层次：**

1. **B 收据与完整性**：校验 `BUILD-INFO.json` 字段格式（`commit/controller` 40 hex，`unsignedSHA256/sha256/certificateSHA256/nodeArchiveSHA256` 64 hex）、`package` 固定 preview、`variant=arm64Release`、`versionCode` 在 `1_000_000_001..2_100_000_000` 且为 `1000000000 + 正整数` 形式、`run` 为正整数、`nodeArchiveSHA256==ARCHIVE`；要求产物文件名精确为 `Bunny-arm64-<versionCode>-<commit[:12]>.apk`；重算 APK SHA-256 与收据一致；要求 `SHA256SUMS.txt` 恰好两行并逐项重算通过。拒绝 `OLD_CERT`（旧 debug 证书摘要）。
2. **包名、版本与清单**：从 `--repo` 的 `dsh-go/app/pubspec.yaml` 读取 versionName（当前 `1.0.9`），要求 APK 清单包名固定为 `io.github.ccch1mneyyy.dsh_app.bunny.preview` 且与 `BUILD-INFO.json` 一致；要求 versionName 匹配、versionCode 与收据一致、`versionCodeMajor` 缺省或为 0、无 `split`；minSdk=26、targetSdk=36；拒绝 debuggable/testOnly，要求 `extractNativeLibs=false`、`allowBackup=false`、不开 cleartext、存在 `networkSecurityConfig`。
3. **签名与对齐**：用固定 `$ANDROID_HOME/build-tools/36.0.0/apksigner` 执行 `verify --min-sdk-version 23 --verbose --print-certs`，要求 `v1/v2/v3` 全为 true、恰好 1 个 signer、证书摘要等于 `--cert-sha256` 且等于收据摘要、拒绝 Debug DN 与旧 debug 证书；用固定 `zipalign` 执行 `-c -P 16 4`。缺失任一 SDK 工具或 apksigner 不能执行时退出 2，不降级放行。
4. **完整发布载荷**：按 B `release.py` 的 24 项 `REQUIRED` 完整核对，包括 `libmlkit_google_ocr_pipeline.so`、4 个 OCR 模型、`phone-use.json`、全部 native/runtime/Ubuntu 资产；另核对 7 项 preview 扩展资产（`filesystem.mjs/resources.json/product-manifest.json/THIRD-PARTY-NOTICES.txt/bunny-browser.js/bunny_phone.xml/network_security_config.xml`）。同时校验 AOT/Flutter 库、ZIP 完整性/重名/压缩炸弹上限与凭据模式。
5. **运行时与品牌 pin**：校验 preview runtime pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、`databaseLayout=primary+bunny`、`libnode.so` 摘要 `86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af`、运行时资产与 `product-manifest.json` 一致性；读取仓库内 pin 文件重算 Ubuntu `build_inputs` 的每个 SHA-256、`guest_sha256 == sha256(guest/init.py)`、`preinstalled` 与 `wheels.json` 推导列表精确一致，并校验 `assets/ubuntu` 仅三文件及 boot/root/kernel 结构与摘要。
6. **清单组件、权限与隔离**：权限使用全名精确集合（必需与禁止项），检查隔离服务（`IsolatedBotService`、`SqliteBackupService`、`WorkerService` 的 isolated/exported/process 属性）、`BunnyPhoneService` 默认 disabled + `BIND_ACCESSIBILITY_SERVICE` + exported + intent-filter、FGS/麦克风/Duplex/Overlay 相关声明与 `usesCleartextTraffic` 等约束。
7. **输出与退出码**：JSON 报告记录 `passed`、`failures`、各阶段 step 与 metrics；退出 0=全部通过，1=验证失败（看 `failures`），2=参数/收据/工具/输入布局错误。只有 `passed=true` 且 `failures=[]` 才表示本静态签后门禁通过，且仍需第 6 节的外部复核与真机验收。

**独立测试覆盖（`test_post_sign_verify.py`，11 项）：** 常量与真实 A/B 约定一致；合成正例通过并确认传给假 apksigner 的参数包含 `--min-sdk-version 23` 与 v1/v2/v3；嵌套 `signed/` 目录接受；C 差分缺口拒绝；v1/apksigner 参数差分；权限全名 vs C 短名差分；陈旧 Ubuntu pins 差分；旧 versionCode/清单收据差分；非 preview 包名差分；收据/证书失败；载荷/清单/收据突变。全部夹具在临时目录生成合成 ZIP/ELF/JSON 与假工具，**未调用真实 Android 工具**。

## 4. 实测证据与差分结果

所有实际运行命令均在工作树 `<workspace>/v20.2-03-verify`（基线 `afdcdae6...`）中执行，并设置 `PYTHONDONTWRITEBYTECODE=1` 避免产生 `__pycache__`。

| 实测项 | 命令（工作树根目录） | 实际结果 | 证据文件 |
|---|---|---|---|
| C 自带测试 | `python3 -B -m unittest discover -s dsh-go/tooling/bunny-release -p 'test_*.py' -v` | `Ran 21 tests in 16.119s` / `OK` | `evidence/c-tool-tests.txt` |
| B 自带测试 | `cd .github/bunny-release && python3 -B -m unittest discover -p 'test_*.py' -v` | `Ran 10 tests in 0.116s` / `OK (skipped=1)`；`test_single_use_fixture` 因缺 Android fixture tools 跳过 | `evidence/b-tool-tests.txt` |
| C 源码审计 | `python3 -B dsh-go/tooling/bunny-release/audit_release_surfaces.py --repo "$PWD" --out docs/research/v20.2-03-verify/evidence/c-surface-audit.json` | `RELEASE SURFACE AUDIT PASS checks=7 failures=0 warnings=29`；7 项检查全 pass | `evidence/c-surface-audit.json` |
| 独立门禁测试 | `python3 -B -m unittest discover -s dsh-go/tooling/bunny-reliability/v20.2-03-verify -p 'test_*.py' -v` | `Ran 11 tests in 18.756s` / `OK` | `evidence/independent-tests.txt` |
| 入口脚本语法/用法 | `bash -n .../verify-post-sign.sh`；无参数执行 | 语法通过；无参数返回 2 并打印 Usage | 会话实测记录（脚本为纯文本交付物） |
| 环境阻塞探测 | 检查 `java/keytool/apksigner/zipalign/apkanalyzer/aapt2/flutter`、SDK 环境变量与 APK/密钥候选 | 全部缺失；`ANDROID_HOME/ANDROID_SDK_ROOT` 未设置；工作树中 0 个 APK/AAB/p12/jks/keystore 候选 | `evidence/environment-probe.txt` |

**C 审计 7 项检查（全部 pass）：** `runtime.probe_guards`、`webview.debug_disabled`、`debug.frame_probe_release_disabled`、`debug.env_guards`、`performance.default_off_manual_export`、`network.no_debug_ports`、`network.loopback_servers`。审计摘要：`androidFiles=308`、`dartFiles=864`、`debugPrintFindings=14`、`androidVerboseLogFindings=15`；证据 JSON 的 `root` 已替换为 `<repo>`。

**合成差分（`evidence/differential-results.json`，明确标注 `boundary: synthetic fixtures only; not a real APK result`）：**

| 用例 | C 结果 | 独立门禁结果 |
|---|---|---|
| `synthetic_positive` | exit 0 / passed=true | exit 0 / passed=true |
| `c_gap_missing_ocr_pipeline_lib` | exit 0 / passed=true（漏放） | exit 1；`missing_preview_payload`, `missing_native_library` |
| `c_gap_missing_ocr_model_asset` | exit 0 / passed=true（漏放） | exit 1；`missing_preview_payload` |
| `c_gap_missing_phone_use_asset` | exit 0 / passed=true（漏放） | exit 1；`missing_preview_payload` |
| `c_gap_v1_signature_missing` | exit 0 / passed=true（漏放） | exit 1；`missing_signing_scheme` |
| `c_gap_permission_short_name_spoof` | exit 0 / passed=true（漏放） | exit 1；`missing_permission` |
| `c_gap_stale_ubuntu_build_inputs` | exit 0 / passed=true（漏放） | exit 1；`ubuntu_boot_pins_mismatch` |
| `c_gap_legacy_version_code` | exit 0 / passed=true（漏放） | exit 1；`wrong_version_code` |
| `c_gap_unpinned_mbot_package` | exit 0 / passed=true（漏放） | exit 1；`wrong_package`（收据与清单两处均报） |

> 差分生成过程：在临时目录用 `test_post_sign_verify.Fixture` 构造合成 APK、收据、清单与假工具，对 C `verify_release.py` 与独立门禁分别运行；仅对夹具中 `libnode.so` 的合成摘要临时匹配 `post_sign_verify.EXPECTED_NODE_SHA256`。该差分证明的是**门禁判定差异**，不是任何真实包存在或通过。

## 5. 29 条源码审计警告逐项排查

C 的 `audit_release_surfaces.py` 在真实仓库上跑出 `checks=7 failures=0 warnings=29`（14 条 `dart_debug_print` + 15 条 `android_verbose_log_interpolation`）。下表编号按 `evidence/c-surface-audit.json` 中 `warnings` 数组顺序，逐条回到源码上下文判断：

| # | 规则与位置 | 输出内容/上下文 | 排查判定 |
|---|---|---|---|
| 1 | Dart `dsh-go/app/lib/links/app_links.dart:302` | 链接处理失败：scheme://host + error + stack | **低**：仅失败路径输出路由 scheme/host 与异常栈，可能含路径信息但未见直接凭据/完整用户输入；异常文本仍宜脱敏 |
| 2 | Dart `remote/relay/dsh_remote_backend.dart:40` | 固定文案 `automatic transport fallback` | **良性**：固定字符串，无变量数据 |
| 3 | Dart `remote/relay/dsh_remote_backend.dart:240` | 传输回退/度量信息 | **低**：内部传输诊断，未见 token/消息体；需防止未来加入端点凭据 |
| 4 | Dart `state/chat_error_text.dart:10` | `$action: $error` | **中低**：直接拼接原始 error，可能含服务端错误正文或用户可见内容；建议改为稳定错误码/脱敏摘要 |
| 5 | Dart `state/goal_dock_state.dart:283` | `goals/get: $e` | **中低**：直接输出原始异常，异常文本可能包含响应正文或本地细节；建议错误码化 |
| 6 | Dart `state/goal_dock_state.dart:367` | `$action: $error` | **中低**：同 #4，原始异常/服务文本；建议错误码/脱敏 |
| 7 | Dart `state/permission_default_repair.dart:35` | 固定文案：已清除 Auto 默认 | **良性**：固定字符串 |
| 8 | Dart `state/permission_default_repair.dart:40` | 清除失败：本地 IO error | **低**：本地设置清理异常，可能含本地路径/平台错误，未见凭据或聊天内容 |
| 9 | Dart `ui/engine/diagnostics_export_card.dart:88` | 诊断导出失败：error | **低**：仅导出失败异常，不输出导出文件内容；可能含路径 |
| 10 | Dart `ui/features/feature_format.dart:17` | `Feature request failed: $error` | **中低**：原始异常文本；建议稳定错误码/脱敏摘要 |
| 11 | Dart `ui/features/jobs_page.dart:142` | `Job output failed: $e` | **中低**：Job 输出/流异常原始文本；建议错误码化 |
| 12 | Dart `ui/features/permission_page.dart:52` | 权限默认值设置失败：e | **低**：平台/设置异常，未见直接凭据或屏幕文本 |
| 13 | Dart `wallpaper/wallpaper_render.dart:127` | 壁纸烘焙失败：error | **低**：图像烘焙异常，可能含路径；不输出像素/输入内容 |
| 14 | Dart `wallpaper/wallpaper_render.dart:214` | 壁纸不可读：error | **低**：本地文件读取异常，可能含路径 |
| 15 | Android `islands/IslandsPlugin.kt:62` | attach id + textZoom(default) | **良性**：WebView 实例标识与字号缩放等内部状态 |
| 16 | Android `launch/LaunchScreen.kt:215` | splash handed + rect | **良性**：启动画面布局矩形，无用户数据 |
| 17 | Android `nativemedia/NativeMediaPlugin.kt:269` | voice-communication source + echo canceller 状态 | **良性**：音频源与回声消除能力布尔 |
| 18 | Android `nativemedia/NativeMediaPlugin.kt:296` | clip released/no clip + 微秒耗时 | **良性**：片段释放布尔与耗时 |
| 19 | Android `nativemedia/NativeMediaPlugin.kt:352` | event kind (+ reason) | **低**：事件类型与内部 reason 字符串；未见业务载荷，但应约束 reason 为内部枚举 |
| 20 | Android `pet/PetOverlay.kt:336` | overlay visibility + why | **良性**：悬浮窗可见性枚举与内部原因 |
| 21 | Android `pet/PetOverlay.kt:422` | overlay permission probe failed + exception simpleName | **良性**：仅异常类名，无 message/栈 |
| 22 | Android `pet/PetOverlay.kt:677` | overlay add failed + enum + exception simpleName | **良性**：仅内部枚举与异常类名 |
| 23 | Android `pet/PetOverlay.kt:1174` | bubble answer kind + Dart result | **低**：answer 类型内部枚举；`result` 来自 Dart 回调 Map（当前仅用于 handled/gone 判断），建议约束为枚举，避免未来输出任意字符串 |
| 24 | Android `pet/PetOverlay.kt:1503` | new chat / same chat 布尔分支 | **良性**：仅布尔分支固定文案 |
| 25 | Android `pet/PetOverlay.kt:1583` | configs 数量 + silenced/dshService/petService 布尔 | **良性**：内部计数与布尔 |
| 26 | Android `phone/a11y/A11yKeeper.kt:62` | 固定 re-added / rebound | **良性**：固定文案 |
| 27 | Android `phone/a11y/ControlOverlay.kt:886` | guarded + GuardedButton text + 手势 flags/device/source/tool 判定 | **低**：已核实 `text` 是 `GuardedButton` 构造时传入的固定按钮标签，**不是**原始无障碍屏幕文本或用户输入；其余为手势守卫内部值 |
| 28 | Android `phone/a11y/ControlOverlay.kt:898` | guarded + GuardedButton text + 固定拒绝文案 | **低**：同上，按钮标签 + 固定文案，无屏幕内容 |
| 29 | Android `phone/a11y/PhoneA11yService.kt:131` | accessibility service gone + reason | **低**：服务 teardown 内部原因，未见用户屏幕文本 |

**总体判断：**

- 29 条中**没有发现直接打印 API key、token、密码、完整用户输入或原始无障碍屏幕文本**；大量条目为固定文案、内部枚举、布尔、计数或异常类名。
- **5 条 Dart 原始异常日志（#4/#5/#6/#10/#11）为中低风险**，因为 `error`/`$e` 可能包含服务端响应正文、解析错误或本地路径；#1/#8/#9/#12/#13/#14 为低风险异常/路径类；#19/#23/#27/#28 为需约束内部枚举/已确认按钮标签的低风险项。建议产品侧后续把原始异常替换为稳定错误码或脱敏摘要，并为 `reason`/`result` 增加枚举约束。
- **审计局限**：C 的规则按单行正则匹配 `debugPrint` 与 `Log.i/d/v` 插值；无法可靠覆盖多行 `Log`、`Log.w/e`、WebView/JS/Node 侧日志、运行时日志重定向、动态拼接后跨行调用等。当前没有真实设备/包可供 `logcat` 运行时审计，因此“29 条未发现直接敏感数据”是**静态 + 合成范围内的结论，不等于运行时绝无敏感日志**。按范围约束，本任务未修改任何产品源码或日志行为。

## 6. 真实签后验证命令与放行判据

以下命令只对 **B 真实签名机产出的签名目录** 使用，不得把模板、合成夹具、测试输出或本报告中的差分正例当作真实产物。

**前置条件：**

- `$SIGNED_DIR` 为真实签名产物解压目录，含且仅含一个 `Bunny-arm64-<versionCode>-<commit12>.apk`、`BUILD-INFO.json`、`SHA256SUMS.txt`（或其父目录下 `signed/`）。
- `$ANDROID_HOME` 为真实 Android SDK，含 `build-tools/36.0.0/{apksigner,zipalign}` 与 `cmdline-tools/latest/bin/apkanalyzer`；机器上有 JDK（`apkanalyzer` 依赖）与 `jq`。
- `$BUNNY_CERT_SHA256` 为发布证书 DER 的 64 位小写 SHA-256 **公开指纹**（不是私钥）；从受保护环境读取，不要写入提交或日志。
- `$UBUNTU_BOOT`、`$UBUNTU_ENGINE`、`$BRIDGE_SO` 来自可信构建保留的 Ubuntu boot 源目录、engine 目录与 bridge 动态库；`verify_bundle.py` 还会调用 `readelf` 检查 bridge 符号/ELF。

```bash
set -euo pipefail

export SIGNED_DIR=/secure/path/to/extracted/signed
export REPORT_DIR=/secure/path/to/post-sign-report
export ANDROID_HOME=/opt/android-sdk
export BUNNY_CERT_SHA256=<64-hex-release-cert-sha256>
export UBUNTU_BOOT=/secure/path/to/trusted-boot-source
export UBUNTU_ENGINE=/secure/path/to/trusted-engine
export BRIDGE_SO=/secure/path/to/trusted-build/libbunny_vm_bridge.so

mkdir -p "$REPORT_DIR"

# 1) 先校验 B 的 SHA256SUMS（在真实 signed 目录内）
(cd "$SIGNED_DIR" && sha256sum -c SHA256SUMS.txt)

# 2) 主门禁：独立只读签后验包（0=通过，1=验证失败，2=参数/收据/工具错误）
bash dsh-go/tooling/bunny-reliability/v20.2-03-verify/verify-post-sign.sh \
  --signed-dir "$SIGNED_DIR" \
  --cert-sha256 "$BUNNY_CERT_SHA256" \
  --sdk "$ANDROID_HOME" \
  --repo "$PWD" \
  --out "$REPORT_DIR/post-sign-verification.json"

# 仅当退出 0 且 passed=true、failures 为空才算主门禁通过
jq -e '.passed == true and (.failures | length) == 0' \
  "$REPORT_DIR/post-sign-verification.json"

# 3) 外部独立复核（参数与 B 签名步骤一致）
APK=$(find "$SIGNED_DIR" -maxdepth 1 -type f -name 'Bunny-arm64-*.apk' -print -quit)
test -n "$APK"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify \
  --min-sdk-version 23 --verbose --print-certs "$APK"
"$ANDROID_HOME/build-tools/36.0.0/zipalign" -c -P 16 4 "$APK"

# 4) A 侧 Ubuntu 原始 bundle/bridge 字节复核（需要可信构建的原始输入）
python3 -B dsh-go/runtime/bunny-ubuntu/verify_bundle.py \
  "$UBUNTU_BOOT" "$UBUNTU_ENGINE" \
  --apk "$APK" \
  --bridge "$BRIDGE_SO"
```

**放行判据：**

1. 第 1 步 `sha256sum -c` 全部 OK；第 2 步退出 0，且 `$REPORT_DIR/post-sign-verification.json` 中 `passed=true`、`failures=[]`。
2. 第 3 步 `apksigner` 输出 `Verifies`、`Number of signers: 1`、`v1/v2/v3 scheme ...: true`、证书 SHA-256 等于正式指纹且不是旧 debug 证书；`zipalign -c -P 16 4` 退出 0。
3. 第 4 步 `verify_bundle.py` 退出 0，且其 Ubuntu 资产/引脚/bridge 检查与真实 APK 内容一致。
4. 真机安装/启动、OTA/覆盖安装、性能与日志运行时验收不在本工具范围，必须另行执行；本工具不会运行这些测试。

**严禁事项：** 不得用 `release-expectations.template.json` 的占位证书、合成测试夹具、报告中的差分正例或任何静态文件替换真实 APK；不得在未运行第 1～4 步的情况下写“真实 Release 已通过”；如遇退出码 2（缺少 SDK/工具、收据格式或参数错误）应修复输入/环境后重跑，不得降级为通过。

## 7. 边界声明、未验证项与仓库合规

### 7.1 结果性质分类

| 类别 | 内容 | 结论边界 |
|---|---|---|
| **实测（真实仓库/合成输入）** | 基线核对；C 21 项、B 10 项（1 skip）、独立门禁 11 项测试；C 源码审计；9 组合成差分；脚本语法/无参数行为；环境探测 | 证明测试/门禁逻辑在合成夹具上的行为；不代表任何真实签名包或真机通过 |
| **静态审查** | A/B/C 源码约定逐项对照；V-01～V-09；29 条告警上下文分类；R8/ProGuard 分析；Ubuntu pin 规则核对 | 精确到源码行与配置，但无法替代真实 toolchain / logcat 运行结果 |
| **阻塞（未执行）** | 真实 APK 的 `apksigner/apkanalyzer/zipalign` 实测、真实 R8 后 DEX 标记验证、B 的真实签名流水线、A 侧 `verify_bundle.py --apk --bridge` 真实字节复核、真机安装/OTA/性能/logcat | 当前环境无真实签名产物、无 JDK/Android SDK/`flutter`/keystore；不得声称通过 |

### 7.2 尚未验证/不能证明的事项

- **真实签名与 R8**：未运行 Gradle/Flutter/R8，也无真实 Release APK；无法确认 `bunny-release.pro` 下 `PhoneOcr/BunnyBrowser/BrowserPage/SkydiveBridge/UbuntuChannel` 是否被重命名或内联（V-06），也无法确认真实 `apksigner` 输出格式解析在目标 build-tools 36.0.0 上的全部边界。
- **真实 A 侧 Ubuntu bundle/bridge**：未持有可信构建的 boot/engine/bridge 真实字节，未运行 `verify_bundle.py --apk --bridge` 的真实 APK 分支；目前仅核对了其 pin 推导逻辑并在独立门禁中复现静态/合成校验。
- **运行时日志/无障碍**：没有真实设备与真实 APK 可采 `logcat`；29 条告警的排查是静态源码级，无法覆盖 `Log.w/e`、多行日志、WebView/JS/Node 日志、运行时日志重定向等。
- **验收范围外**：OTA 覆盖安装、升级兼容性、真机性能/内存/启动、网络策略运行时行为均未执行。

### 7.3 仓库与公开仓库合规

- 工作树只新增 `docs/research/v20.2-03-verify/` 与 `dsh-go/tooling/bunny-reliability/v20.2-03-verify/` 两个目录；未改动产品源码、旧断言、CI、仓库配置或 C 工具。
- 所有交付物均为文本/JSON/Shell/Python 源码与测试，无 APK、AAB、SO、DEX、密钥、证书、keystore、二进制或压缩包；未写入任何私密内容。
- 证据 JSON 中的内部绝对路径已脱敏为 `<repo>`；环境探测不包含主机敏感路径或凭据。
- 未触发 GitHub Actions、未使用正式密钥或付费服务；提交信息包含 `[skip ci]`，仅推送 `qa/v20.2-03-verify` 分支；不创建 PR、不改写 `main` 或共享历史。
