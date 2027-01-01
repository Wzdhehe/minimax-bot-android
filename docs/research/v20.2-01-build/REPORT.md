# Bunny V20.2 01-build 未签名 ARM64 Release 构建独立验收报告

- 仓库：`Wzdhehe/minimax-bot-android`
- 固定基线：`fix/v20.2-combined @ afdcdae6df7b872ad50b36b1ad792d799f83bef6`
- 独立工作树 / 分支：`qa/v20.2-01-build`（`afdcdae6`）
- 验收性质：隔离工作树内真实构建未签名 ARM64 Release APK，核对输入、Gradle 双开关、Flutter 输出路径、版本号、R8、JNI、Ubuntu、OCR、Bunny 入口与运行时准入
- 约束：未修改产品源码、旧断言、CI、仓库配置；未触发 GitHub Actions；未使用正式密钥或付费服务；仅在 `docs/research/v20.2-01-build/` 与 `dsh-go/tooling/bunny-reliability/v20.2-01-build/` 新增文件
- 交付 APK（不提交进仓库，位于构建工作区）：
  - 路径：`dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk`
  - 大小：`387360811` 字节（Flutter 报告 387.4 MB）
  - SHA256：`7562bfff4f67b46f99c086a697c49f4f5931475ea59517d4a82d2884bfae24ad`
  - 签名状态：**未签名**（`apksigner verify` 退出 1；无 `META-INF` 签名条目；无 APK Signing Block）

> **范围边界：本报告只对未签名 ARM64 Release 构建产物及其打包/准入检查负责。未执行真实签名、真机安装运行、真实 OCR/模型/网络路径与 GitHub Actions 工作流；这些均为 BLOCKED / 未执行，不能由本报告替代。**

## 0. 结论摘要

| 检查项 | 结果 | 证据性质 |
|---|---|---|
| 固定提交与分支一致性 | `afdcdae6` / `qa/v20.2-01-build` = `origin/fix/v20.2-combined` | 实测 |
| Node 外层附件 17911705972 哈希 | `43375866 B`、SHA256 `3046c7d7…`、git blob `fdc0fc7f…` 全部吻合 | 实测 |
| `staging.py inputs`（全新 RUNNER_TEMP） | 退出 0；内层 zip、许可证 blob、`libnode.so` 哈希与 ELF/ICU 结论一致 | 实测 |
| `gate.py pins` / `gate.py verify --sdk` | 通过：`producer inputs OK 787f0873… HEAD afdcdae6…`；`ARM64 staging verified. APK and device outstanding.` | 实测 |
| Ubuntu 运行时 bundle | 组装通过；`verify-only`：`70 native binaries plus 3 assets, bytes 194705616` | 实测 |
| Flutter Release 构建 | **成功**：`assembleArm64Release` 1213.4s，退出码 0，APK 387.4 MB | 实测 |
| `verify_bundle.py --apk --bridge` | `PASS packaged inputs (not a launch or signature check)` | 实测 |
| `staging.py <apk>` | 退出 0（产品 gate 与 `release.inspect` 打包检查通过） | 实测 |
| 独立验包器 `verify_unsigned_build.py` | 21 项检查全部通过，`failures=[]`，`status=pass` | 实测 + 静态 |
| 未签名 / 清单 / 版本 | 包名、`versionName=1.0.9`、`versionCode=1000000001`、`debuggable=false`、`allowBackup=false`、未签名均通过 | 实测（合成 build number） |
| R8 / JNI / Ubuntu / OCR / 准入 | 全部通过；OCR 精确类名字面标记受 R8 重命名影响，见 §4.1 | 实测 |
| 真实签名 / 真机 / 真实 OCR 网络 | 未执行 | 阻塞（未执行） |

## 1. 交付物（仅两个允许目录）

| 路径 | 作用 |
|---|---|
| `dsh-go/tooling/bunny-reliability/v20.2-01-build/verify_unsigned_build.py` | 独立只读验包器：输入哈希、静态源码断言、APK 清单/未签名/ZIP/ELF/R8/OCR/运行时资产/Flutter 输出路径 |
| `docs/research/v20.2-01-build/REPORT.md` | 本报告 |
| `docs/research/v20.2-01-build/verification.json` | 独立验包器完整 JSON 结果（21 项检查，0 失败） |
| `docs/research/v20.2-01-build/evidence/00-environment.txt` | 提交、工具链版本、Node 外层附件哈希 |
| `docs/research/v20.2-01-build/evidence/01-staging-inputs.txt` | 全新 RUNNER_TEMP 下 `staging.py inputs` 输出 |
| `docs/research/v20.2-01-build/evidence/02-gate-pins-verify.txt` | `gate.py pins` 与 `gate.py verify --sdk` 输出 |
| `docs/research/v20.2-01-build/evidence/03-ubuntu-verify.txt` | `assemble.py --verify-only` 输出 |
| `docs/research/v20.2-01-build/evidence/04-build-attempt2.log` | 第二次构建日志（Gradle daemon 被外部终止，作为构建历史留档） |
| `docs/research/v20.2-01-build/evidence/05-build-result.txt` | 第二次构建退出码 1 / 无 APK 记录 |
| `docs/research/v20.2-01-build/evidence/06-ubuntu-mirrored-debs.txt` | 4 个上游 404 的 Termux deb 镜像文件大小与 lock 哈希比对 |
| `docs/research/v20.2-01-build/evidence/07-verify-bundle.txt` | `verify_bundle.py` 以 APK + bridge 复核输出 |
| `docs/research/v20.2-01-build/evidence/08-staging-packaged.txt` | `staging.py <apk>` 输出（退出 0） |
| `docs/research/v20.2-01-build/evidence/09-verify-unsigned-build.txt` | 独立验包器完整标准输出 |
| `docs/research/v20.2-01-build/evidence/10-build-attempt3.log` | 第三次（成功）构建完整日志 |
| `docs/research/v20.2-01-build/evidence/11-apk-sha256.txt` | APK 大小与 SHA256 独立复核 |

仓库内未提交任何 APK、二进制或私密信息。

## 2. 实测构建结果

### 2.1 构建入口（与 `.github/bunny-release/build.sh` 一致）

```bash
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
export ORG_GRADLE_PROJECT_bunnyArm64Release=true
export ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true
export ORG_GRADLE_PROJECT_bunnyUbuntuMode=required
export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
export GRADLE_OPTS='-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=640m -XX:ReservedCodeCacheSize=192m'
(cd dsh-go/app && flutter build apk --release --no-pub --target-platform android-arm64 \
  --flavor arm64 --build-number 1000000001 --dart-define=BUNNY_PREVIEW=true)
```

环境：JDK 17.0.21.1、Flutter 3.50.3（`493b58a7f990b9f69491a0116208c713946ece77`）、Node v24.22.2、Android SDK（platform 36、build-tools 36.0.0、NDK 27.3.13750724、CMake 3.22.1；构建期间 AGP 自动安装 platform 35 与 NDK 28.2.13676358）、Gradle 9.3.1-all、AGP 9.1.1、Kotlin 2.4.10。

### 2.2 构建历史（如实记载）

1. 第一次（后台任务）：完成依赖解析和 NDK 28.2 安装后被 30 分钟编排上限截断，非产品失败。
2. 第二次（脱离会话运行）：通过 Kotlin 编译、platform 35 安装与 Gradle 内 Ubuntu 校验后，Gradle daemon 在 `4334.3s` 被外部终止（`Gradle build daemon disappeared unexpectedly`），沙箱随后失联；未产出 APK。
3. 第三次（成功）：通过 `GRADLE_OPTS` 将 Gradle daemon 堆从项目默认 `2560m` 降至 `2048m` 后重跑，增量构建在 `1213.4s` 完成并打印 `✓ Built build/app/outputs/flutter-apk/app-arm64-release.apk (387.4MB)`（证据 `10-build-attempt3.log`）。

### 2.3 产物实测参数

| 项目 | 实测值 |
|---|---|
| APK 路径 | `dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk` |
| 大小 | `387360811` 字节 |
| SHA256 | `7562bfff4f67b46f99c086a697c49f4f5931475ea59517d4a82d2884bfae24ad` |
| 包名 | `io.github.ccch1mneyyy.dsh_app.bunny.preview` |
| versionName / versionCode | `1.0.9` / `1000000001`（本地合成 `CODE=1000000001`，等价 `run_number=1`） |
| 未签名 | `apksigner exit=1`；无 `META-INF` 签名/密钥条目；无 APK Sig Block |
| 清单 | `debuggable=false`、`testOnly=false`、`allowBackup=false`、`extractNativeLibs=false`、label `Bunny Preview`、minSdk 26 / targetSdk 36 |
| 启动入口 | enabled `activity-alias LauncherMist`（MAIN/LAUNCHER，target `MainActivity`） |
| 组件 | 隔离 `IsolatedBotService`、`WorkerService`（`:ubuntu_guest`，enabled=true）、`SqliteBackupService`；`BunnyPhoneService` enabled=false + BIND_ACCESSIBILITY_SERVICE；`BotRuntimeService`/`DshService`/`PetOverlayService` specialUse（0x40000000）；`DuplexService`/`SkydiveMicService` microphone（0x80）；`BunnyWakeReceiver` exported=false；`McpCallbackActivity` exported=true + `io.github.bunny.mobile://oauth/mcp` |
| 权限 | 必需 8 项全部存在；7 项禁止权限均不存在 |
| ZIP / 原生库 | 935 个条目、85 个 `.so`；全部 STORE 且 16 KiB 对齐；ELF64 AArch64 ET_DYN、PT_LOAD 16 KiB 对齐；`libnode.so` SHA256 `86a5f246…` |
| bridge | APK 内 `libbunny_vm_bridge.so` = 中间产物 `dsh-go/app/build/app/intermediates/cxx/RelWithDebInfo/1u5v2e4n/obj/arm64-v8a/libbunny_vm_bridge.so`，SHA256 `75d0f3f570b0db2aeb2d6e0d004f936f0b889358f4aec5625da28e18381e2659` |
| R8 | `dsh-go/app/build/app/outputs/mapping/arm64Release/mapping.txt` 43,684,353 字节；configuration/seeds 存在；keep 类与 `phone.background.**` 均出现在 mapping |
| 运行时准入 | `product-manifest.json` schema 1、ABI `arm64-v8a`、pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、layout `primary+bunny`、5 个文件长度与 SHA256 全部吻合；manifest SHA256 `37002b6065418cf936acaf36ce949296508f1433e89fd31311ea1cd61b4eeffd` 存在于 DEX；`BotCodeAssets` 经 R8 映射为 `fb` |
| Ubuntu 资产 | `root.dat` 116,058,464 B（Zstandard，哈希与 `boot.json` 一致）；`kernel.dat` 9,602,493 B（gzip 解压 34,734,080 B，哈希与 `boot.json.Image` 一致）；`verify_bundle.py` PASS |
| 功能保留 | DEX 保留 `DuplexService`、`SkydiveMicService`、`BunnyPhoneService`、`PetOverlayService`、`WorkerService` 等 manifest 类；browser 类 `BunnyBrowser`/`BrowserPage` 存在于 mapping；`assets/bunny-browser.js` 与 `assets/bunny-plugins/phone-use.json` 非空 |

## 3. 独立验包器结果（21/21 通过）

```
$ python3 -B dsh-go/tooling/bunny-reliability/v20.2-01-build/verify_unsigned_build.py \
    --apk dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk \
    --sdk "$ANDROID_HOME" --node-archive bunny-node-17911705972.zip \
    --out docs/research/v20.2-01-build/verification.json
status pass checks 21 failures []
```

分组结果：
- **measured（12 项）**：Node 外层附件/外层成员/内层包（3 项）、APK 清单、badging、未签名、ZIP/ELF/对齐/libnode、运行时准入资产、Ubuntu 资产、OCR/功能保留、R8 输出、Flutter 输出路径（9 项）。
- **static（8 项）**：Gradle 双开关、unsigned 无 key、release 变体与 sourceSet、R8 配置、JNI 打包、BotCodeAssets 准入断言、keep 规则、bunny manifest/assets。
- **synthetic（1 项）**：`version.local_dispatch`（本地 `CODE=1000000001`，未触发 Actions）。
- **blocked_not_run**：签名 Release APK、Android 真机安装/运行、真实 OCR/模型/网络、GitHub Actions `bunny-release` 工作流、受保护发布签名。

## 4. 实测观察与注意事项（供 B/C 与发布负责人）

### 4.1 OCR 类名字面标记受 R8 重命名/内联影响

- 本 APK 中 B 组 `verify_release.py` 期望的 5 个精确 DEX 描述符计数为 0/5：
  `TextRecognition`、`TextRecognizer`、`ChineseTextRecognizerOptions`、`com.google.android.gms.tasks.Tasks`、`PhoneOcr`。
- 实测 R8 映射证明它们被重命名或内联：
  - `io.github.ccch1mneyyy.dsh_app.bot.PhoneOcr -> ix0`
  - `com.google.mlkit.vision.text.TextRecognizer -> co1`
  - `com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions -> uk`
  - `com.google.mlkit.vision.text.TextRecognition.getClient(...)` 与 `com.google.android.gms.tasks.Tasks.await(...)` 出现在 mapping 方法表（类被内联/裁剪）
- OCR 功能载荷实测存在：25 个 `assets/mlkit-google-ocr-models/` 模型资产、`lib/arm64-v8a/libmlkit_google_ocr_pipeline.so`、DEX 中 `Lcom/google/mlkit/vision/text/internal/TextRegistrar;`、`Lcom/google/mlkit/vision/text/bundled/common/BundledTextRecognizerCreator;` 与 ML Kit 中文/通用 module descriptor。
- 结论：R8 Release 构建下 OCR 已编入，但**不能以未混淆类名 DEX 字符串作为 Release 放行依据**；B 组 `verify_release.py` 若直接对真实 Release APK 检查这 5 个字面标记会失败，建议改为映射/mapping + 实现类 + 资源组合校验（本轮未修改 B 工具）。

### 4.2 aapt2 badging 无 `launchable-activity` 行

- 发布启动入口是 enabled `activity-alias LauncherMist`（MAIN/LAUNCHER，target `MainActivity`）；`aapt2 dump badging` 将其列在 `other-activities`，不输出 `launchable-activity:` 行。
- 清单 XML 检查确认 `LauncherMist` enabled=true、exported=true、带 MAIN+LAUNCHER intent-filter；验包器已用清单检查代替 badging 行断言。

### 4.3 其他构建提示（非阻塞）

- Flutter 发出 Gradle 9.3.1 / AGP 9.1.1 / Kotlin 2.4.10 “未来将不再支持”警告；另提示 `flutter_webrtc` 仍应用 KGP。
- 项目配置 NDK `27.3.13750724`，12 个插件依赖 `28.2.13676358`；AGP 自动安装 28.2 并继续构建，属警告而非失败。
- `android:foregroundServiceType` 在 apkanalyzer 输出中为十六进制掩码（specialUse=0x40000000，microphone=0x80），验包器按位掩码解析。
- Gradle 输出副本 `build/app/outputs/apk/arm64/release/app-arm64-release.apk` 不存在；Flutter 正式交付路径为 `build/app/outputs/flutter-apk/app-arm64-release.apk`（已实测匹配）。

## 5. 复现命令

```bash
# 1) Node 外层附件校验（附件 17911705972，经 GitHub connector 下载）
sha256sum bunny-node-17911705972.zip   # 3046c7d7…582120
git hash-object bunny-node-17911705972.zip  # fdc0fc7f…e9571b

# 2) staging inputs（全新 RUNNER_TEMP 下；需 GITHUB_WORKSPACE/POLICY）
cd ci/product
GITHUB_WORKSPACE=ci POLICY=control/.github/bunny-release RUNNER_TEMP=<fresh> \
  python3 -B "$GITHUB_WORKSPACE/$POLICY/staging.py" inputs

# 3) gate
cd <worktree>
python3 -B dsh-go/tooling/bunny-arm64/gate.py pins
python3 -B dsh-go/tooling/bunny-arm64/gate.py prepare --source "$RUNNER_TEMP/runtime-source" \
  --sdk "$ANDROID_HOME" --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"
python3 -B dsh-go/tooling/bunny-arm64/gate.py verify --sdk "$ANDROID_HOME"

# 4) Ubuntu bundle
python3 -B dsh-go/runtime/bunny-ubuntu/assemble.py --cache "$RUNNER_TEMP/inputs" --fetch
python3 -B dsh-go/runtime/bunny-ubuntu/assemble.py --verify-only

# 5) Release 构建（本次用 GRADLE_OPTS 将 daemon 堆降至 2048m）
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
export ORG_GRADLE_PROJECT_bunnyArm64Release=true
export ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true
export ORG_GRADLE_PROJECT_bunnyUbuntuMode=required
export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
export GRADLE_OPTS='-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=640m -XX:ReservedCodeCacheSize=192m'
(cd dsh-go/app && flutter build apk --release --no-pub --target-platform android-arm64 \
  --flavor arm64 --build-number 1000000001 --dart-define=BUNNY_PREVIEW=true)

# 6) 构建后验包（build.sh 尾段 + 独立验包器）
apk=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk
bridge=$(find dsh-go/app/build/app/intermediates/cxx -type f -path '*/obj/arm64-v8a/libbunny_vm_bridge.so')
test "$(printf '%s\n' "$bridge" | wc -l)" -eq 1
python3 -B dsh-go/runtime/bunny-ubuntu/verify_bundle.py \
  dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a/boot \
  dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a/engine \
  --apk "$apk" --bridge "$bridge"
GITHUB_WORKSPACE=ci POLICY=control/.github/bunny-release RUNNER_TEMP="$RUNNER_TEMP" \
  ANDROID_HOME="$ANDROID_HOME" python3 -B "$GITHUB_WORKSPACE/$POLICY/staging.py" "$apk"
python3 -B dsh-go/tooling/bunny-reliability/v20.2-01-build/verify_unsigned_build.py \
  --apk "$apk" --sdk "$ANDROID_HOME" --node-archive bunny-node-17911705972.zip \
  --out docs/research/v20.2-01-build/verification.json
sha256sum "$apk"   # 7562bfff…e24ad
```

## 6. 复现环境差异（如实记载）

- 本地使用合成 `CODE=1000000001`（等价 `run_number=1` 的 versionCode）与 `ORG_GRADLE_PROJECT_*` 注入双开关，不触发 Actions。
- Gradle 9.3.1 发行包通过腾讯镜像下载并预置到 `GRADLE_USER_HOME` 缓存；zip SHA256 `17f277867f6914d61b1aa02efab1ba7bb439ad652ca485cd8ca6842fccec6e43` 与 `dependencies.sh` 的 `distributionSha256Sum` 完全一致。为不改动受版本控制的 `gradle-wrapper.properties`，未执行 `build.sh` 里的 `sed` 与追加校验行；`gradlew`/`gradle-wrapper.jar` 由 Flutter 3.50.3 自动注入（与 CI 相同，仓库 `.gitignore` 忽略它们）。
- 4 个 Termux deb pin 在 `packages.termux.dev` 返回 404，改从 `termux.librehat.com` 同路径镜像下载，sha256 与 `engine-lock.json` 逐一一致（证据 `06-ubuntu-mirrored-debs.txt`）。
- 沙箱为 2 vCPU / 5.0 GiB 无 swap 且工作区在 NAS；第二次构建因 Gradle daemon 被外部终止失败，第三次通过 `GRADLE_OPTS` 下调 Gradle 堆后成功。该差异只影响构建资源参数，不改变输入、源码、双开关或 APK 格式。
- `official` / `webui` 检出到固定提交；`bunny-plugins`、`model-sdk-probe`、`mobile-runtime-bundle` 完成 `npm ci` 与插件 build；`flutter pub get --enforce-lockfile` 完成。

## 7. 未执行项（BLOCKED）

- 真实签名 Release APK（未使用 `key.properties`、未申请受保护签名）。
- Android 真机/模拟器安装与运行、启动事件与性能采样。
- 真实 OCR/模型/网络调用路径（无设备与运行时环境）。
- GitHub Actions `bunny-release` workflow 触发（任务约束禁止触发）。
