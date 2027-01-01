# Bunny V20.2 01-build 未签名 ARM64 Release 构建独立验收（进度报告）

- 仓库：`Wzdhehe/minimax-bot-android`
- 固定基线：`fix/v20.2-combined @ afdcdae6df7b872ad50b36b1ad792d799f83bef6`
- 独立工作树 / 分支：`qa/v20.2-01-build`（`afdcdae6`）
- 验收性质：隔离工作树内真实构建未签名 ARM64 Release APK，核对输入、Gradle 双开关、Flutter 输出路径、版本号、R8、JNI、Ubuntu、OCR、Bunny 入口与运行时准入
- 约束：未修改产品源码、旧断言、CI、仓库配置；未触发 GitHub Actions；未使用正式密钥或付费服务；仅在 `docs/research/v20.2-01-build/` 与 `dsh-go/tooling/bunny-reliability/v20.2-01-build/` 新增文件

> **重要边界：本报告是进度报告，不是通过报告。构建在 Gradle 打包阶段被环境中止，尚未产出 APK；未签名 APK、APK SHA256、R8 mapping、DEX/OCR 标记、JNI 与 Flutter 输出路径检查均为 BLOCKED（未执行）。** 已实测通过的只是前置输入、staging/gate 与 Ubuntu 运行时校验。

## 0. 状态摘要

| 检查项 | 结果 | 证据性质 |
|---|---|---|
| 固定提交与分支一致性 | `afdcdae6` / `qa/v20.2-01-build` = `origin/fix/v20.2-combined` | 实测 |
| Node 外层附件 17911705972 哈希 | 长度 43375866；SHA256 `3046c7d7…`；git blob `fdc0fc7f…` 全部吻合 | 实测 |
| `staging.py inputs`（全新 RUNNER_TEMP） | 退出 0；内层 zip、许可证 blob、`libnode.so` 哈希与 ELF/ICU 结论一致 | 实测 |
| `gate.py pins` / `gate.py verify --sdk` | 通过：`producer inputs OK 787f0873… HEAD afdcdae6…`；`ARM64 staging verified. APK and device outstanding.` | 实测 |
| Ubuntu 运行时 bundle 组装与复核 | `70 verified ELF files, bytes 69043232`；`70 native binaries plus 3 assets, bytes 194705616`；verify-only 通过 | 实测 |
| 工具链与依赖预热 | JDK 17.0.21.1、Node v24.22.2、Flutter 3.50.3、Android SDK/NDK、npm ci、pub get 完成 | 实测（环境准备） |
| `flutter build apk --release` | **未完成**：Gradle daemon 意外消失（assembleArm64Release 4334.3s），退出码 1 | 实测（构建日志）→ 阻塞 |
| APK 产出与 SHA256 | **未产出**；`dsh-go/app/build/app/outputs/flutter-apk` 不存在 | 阻塞 |
| APK 验包（未签名/清单/版本/R8/JNI/OCR/准入/输出路径） | **未执行**（无 APK） | 阻塞（未执行） |
| 真实签名、真机安装、OCR/模型/网络 | 未执行（本轮范围外或依赖 APK） | 阻塞（未执行） |

## 1. 交付物（仅两个允许目录）

| 路径 | 作用 |
|---|---|
| `dsh-go/tooling/bunny-reliability/v20.2-01-build/verify_unsigned_build.py` | 独立未签名 APK 验包器（输入哈希、静态断言、清单/未签名/ZIP/ELF/R8/OCR/运行时资产/Flutter 输出路径）；等待真实 APK，当前仅通过 `py_compile` 与 `--help` |
| `docs/research/v20.2-01-build/REPORT.md` | 本进度报告 |
| `docs/research/v20.2-01-build/evidence/00-environment.txt` | 提交、工具链版本、Node 外层附件哈希 |
| `docs/research/v20.2-01-build/evidence/01-staging-inputs.txt` | 全新 RUNNER_TEMP 下 `staging.py inputs` 输出 |
| `docs/research/v20.2-01-build/evidence/02-gate-pins-verify.txt` | `gate.py pins` 与 `gate.py verify --sdk` 输出 |
| `docs/research/v20.2-01-build/evidence/03-ubuntu-verify.txt` | `assemble.py --verify-only` 输出 |
| `docs/research/v20.2-01-build/evidence/04-build-attempt2.log` | 第二次 Flutter release 构建完整日志（8782 字节） |
| `docs/research/v20.2-01-build/evidence/05-build-result.txt` | build.exit=1 与 APK 目录缺失记录 |
| `docs/research/v20.2-01-build/evidence/06-ubuntu-mirrored-debs.txt` | 上游 404 的 4 个 Termux deb 镜像文件大小与 lock 哈希比对 |

仓库内未提交任何 APK、二进制或私密信息。

## 2. 已实测通过部分

### 2.1 Node 外层附件 17911705972（实测）

通过 GitHub connector `actions_get download_workflow_run_artifact` 获取临时下载地址后下载并校验：

- 文件长度：`43375866` 字节
- SHA256：`3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120`
- `git hash-object`：`fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b`
- 以上均与仓库固定值一致（证据 `00-environment.txt`）

在**全新** `RUNNER_TEMP` 执行 `staging.py inputs`（证据 `01-staging-inputs.txt`）：

```
Archive bytes 43375706 sha256 896cc19d86b134799edfd2ee804b7be45eb2015ea5e57d30e0f082e738ce073f
Source run 51928171802 787f087326c9bb4fad2f1fb25cb319e9e89342d5 3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120
LICENSE 9cc3315dd388a004c225620b30c5806bba3151d5
LICENSE-nodejs-mobile 1449f766be059b2b5509d188c7a95d0f8cc223d1
Library 86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af config 0632491c8d4500f00f5cde7b6a2a48d94628d6fcad6910d568712c30d8bd6f2d
ELF {'needed': ['libm.so', 'libdl.so', 'liblog.so', 'libc++_shared.so', 'libc.so'], 'api': 26, 'loadAlign': 16384}
Unchanged library, ICU configuration, versions, licenses and producer inputs
```

### 2.2 staging / gate（实测）

`gate.py pins` 与 `gate.py verify --sdk`（证据 `02-gate-pins-verify.txt`）：

```
producer inputs OK 787f087326c9bb4fad2f1fb25cb319e9e89342d5 HEAD afdcdae6df7b872ad50b36b1ad792d799f83bef6
Metadata only. No binary admitted.
...
ARM64 staging verified. APK and device outstanding.
```

说明：此前已在同一工作树完成 `gate.py prepare --source "$RUNNER_TEMP/runtime-source" --sdk "$ANDROID_HOME" --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"`（125 个官方输入校验通过），本轮复核输出确认为 “APK and device outstanding”。

### 2.3 Ubuntu 运行时 bundle（实测）

- `dsh-go/runtime/bunny-ubuntu/engine-lock.json` 共 59 个 Termux deb pin。
- 其中 4 个在 `packages.termux.dev` 对固定版本返回 404，改从 `https://termux.librehat.com/apt/termux-main/` 同路径下载，逐一核对 sha256 与 lock 一致（证据 `06-ubuntu-mirrored-debs.txt`）：
  - `libflac.deb` 202828 B，`d1d6fcac…`
  - `libngtcp2.deb` 179444 B，`30a30e1a…`
  - `libssh2.deb` 219300 B，`7116d89d…`
  - `ncurses.deb` 557792 B，`f44bbfdc…`
- `assemble.py --cache "$RUNNER_TEMP/inputs" --fetch` 输出：`PASS ARM64 Ubuntu, CPython, Node.js, kernel, 13 wheel pins`、`Bundled Ubuntu assets: 125662384 bytes`、`70 verified ELF files, bytes 69043232`、`Verified Bunny Ubuntu root …/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a`。
- 事后复核 `assemble.py --verify-only`（证据 `03-ubuntu-verify.txt`）：`70 native binaries plus 3 assets, bytes 194705616`、`Verified Bunny Ubuntu root …`。

## 3. 构建执行记录与首个阻塞

### 3.1 按 `.github/bunny-release/build.sh` 执行的构建命令

```bash
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
export ORG_GRADLE_PROJECT_bunnyArm64Release=true
export ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true
export ORG_GRADLE_PROJECT_bunnyUbuntuMode=required
export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
(cd dsh-go/app && flutter build apk --release --no-pub --target-platform android-arm64 \
  --flavor arm64 --build-number 1000000001 --dart-define=BUNNY_PREVIEW=true)
```

环境：JDK 17.0.21.1、Flutter 3.50.3（`493b58a7f990b9f69491a0116208c713946ece77`）、Node v24.22.2、Android SDK（platform 36、build-tools 36.0.0、NDK 27.3.13750724、CMake 3.22.1，构建期间 AGP 自动安装 platform 35 与 NDK 28.2.13676358）、Gradle 9.3.1-all。

### 3.2 两次运行记录

1. **第一次（后台任务 480023907447841）**：已完成依赖解析、NDK 28.2.13676358 自动安装，但触发后台命令 30 分钟上限被截断；属于编排限制，不是产品失败。
2. **第二次（脱离会话运行，日志 `04-build-attempt2.log`）**：
   - Flutter/Gradle 给出 Gradle 9.3.1、AGP 9.1.1、Kotlin 2.4.10 的“未来将不再支持”警告（非致命）；
   - Kotlin 编译输出 deprecated/unchecked API 提示；
   - NDK 版本提示：项目配置 27.3.13750724，但 12 个插件依赖 28.2.13676358，AGP 已自动安装 28.2（提示为非致命警告）；
   - Gradle 内 `verifyUbuntuBundle` 通过：`Verified exact product source inputs, assets and Android native libraries`、`70 native binaries plus 3 assets, bytes 194705616`；
   - 字体树摇成功（DshIcons 52936→48548 B、CupertinoIcons 257628→844 B、MaterialIcons 1645184→30892 B）；
   - 随后 Gradle daemon（pid 8493）消失：

```
The message received from the daemon indicates that the daemon has disappeared.
...
FAILURE: Build failed with an exception.
* What went wrong:
Gradle build daemon disappeared unexpectedly (it may have been killed or may have crashed)
...
Gradle task assembleArm64Release failed with exit code 1
```

   - 日志记录 Gradle 任务耗时 `4334.3s`；随后沙箱实例进入不健康状态（`409 Conflict: sandbox … is not healthy (state provisioning, reason RunningResourceClaimedButNotReady)`），持续数小时才恢复。
   - 结果：`build.exit=1`，`dsh-go/app/build/app/outputs/flutter-apk` 不存在（证据 `05-build-result.txt`）。

### 3.3 首个阻塞判定

- **首个阻塞 B-01**：Gradle daemon 在 release 打包阶段被外部终止（日志归因 “may have been killed or may have crashed”），沙箱同时失联；尚无证据指向产品代码、Gradle 配置或断言失败。
- **疑似原因（未证实）**：沙箱仅 2 vCPU / 5.0 GiB 内存且无 swap；项目 `gradle.properties` 配置 `org.gradle.jvmargs=-Xmx2560m` 与 `kotlin.daemon.jvmargs=-Xmx1g`，叠加 Dart AOT/资源打包时内存紧张，可能被 OOM 终止。沙箱内无可读内核日志，无法确认。
- 因为 APK 从未生成，**不能**对未签名、版本号、R8、JNI、OCR、Bunny 入口或运行时准入给出任何通过结论。

## 4. 未执行项（等待真实 APK）

`verify_unsigned_build.py` 已预置以下检查，拿到 APK 后执行；当前均为 **阻塞（未执行）**：

- 未签名：`apksigner verify` 应失败、无 `META-INF` 签名条目、无 APK Signing Block；
- 清单：包名 `io.github.ccch1mneyyy.dsh_app.bunny.preview`（以产品清单为准）、versionName 1.0.9、versionCode 1000000001（本地合成）、`debuggable=false`、`testOnly=false`、`allowBackup=false`、`extractNativeLibs=false`、隔离服务/前台服务类型/权限/无障碍默认禁用等；
- 版本号与 Flutter 输出路径：`dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk`、唯一 `libbunny_vm_bridge.so` 中间产物；
- R8：mapping 输出与 keep 规则（`bunny-release.pro` / `proguard-rules.pro`）；
- JNI：ZIP 16 KiB 对齐、ELF64 AArch64、`libnode.so` SHA256 `86a5f246…`、apt 库与 bridge；
- 运行时准入资产：`product-manifest.json` 与 5 个产品文件哈希、pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、`databaseLayout=BUNNY`、`schemaVersion=1`；
- Ubuntu：`root.dat` Zstandard、`kernel.dat` gzip 解压后与 `boot.json` 一致；
- OCR/功能 DEX 标记：`TextRecognition`/`TextRecognizer`/`ChineseTextRecognizerOptions`/`PhoneOcr`、`assets/bunny-browser.js`；
- Bunny 入口与 `BotCodeAssets` 运行时准入（preview 非 debuggable：`variant.buildType=release`、`flavor=arm64`、manifestHash/abi/pin/layout/schema）；
- 构建后三件套：`verify_bundle.py --apk --bridge`、`staging.py "$apk"`、`verify_unsigned_build.py --apk … --out …`。

## 5. 复现环境差异（如实记载）

- 本地使用合成 `CODE=1000000001`（等价 `run_number=1` 的 versionCode）与 `ORG_GRADLE_PROJECT_*` 环境变量注入双开关，不触发 Actions。
- Gradle 9.3.1 发行包通过腾讯镜像下载并预置到 `GRADLE_USER_HOME` 缓存；zip SHA256 `17f277867f6914d61b1aa02efab1ba7bb439ad652ca485cd8ca6842fccec6e43` 与 `dependencies.sh` 的 `distributionSha256Sum` 完全一致。为不改动受版本控制的 `gradle-wrapper.properties`，未执行 `build.sh` 里的 `sed` 与追加校验行；`gradlew`/`gradle-wrapper.jar` 由 Flutter 3.50.3 自动注入（与 CI 相同，仓库 `.gitignore` 忽略它们）。
- 4 个 Termux deb 改用 `termux.librehat.com` 同路径镜像，sha256 与 `engine-lock.json` 一致。
- Node 源码 tarball 从 codeload 提取 125 个官方输入（通过 `--input-digests` 校验）；`official` / `webui` 检出到固定提交；`bunny-plugins`、`model-sdk-probe`、`mobile-runtime-bundle` 完成 `npm ci` 与插件 build。

## 6. 关联固定输入（实测值汇总）

- 外层附件 17911705972：`43375866 B`，SHA256 `3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120`，git blob `fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b`
- 内层 `node-full-icu-arm64.zip`：`43375706 B`，SHA256 `896cc19d86b134799edfd2ee804b7be45eb2015ea5e57d30e0f082e738ce073f`
- `libnode.so`：SHA256 `86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af`
- producer：`787f087326c9bb4fad2f1fb25cb319e9e89342d5`（source run 51928171802）
- Ubuntu bundle 复核：70 个原生二进制 + 3 个资产，194,705,616 字节
