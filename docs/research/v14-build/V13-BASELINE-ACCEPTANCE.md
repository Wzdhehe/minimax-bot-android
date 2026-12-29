# V14 Build · V13 基线与 ARM64 Bunny Preview 验收报告

- **验收角色**：云 MCode 独立验收员
- **仓库 / 分支**：`Wzdhehe/minimax-bot-android` / `qa/v14-build`（本地分支；基于远端 `fix/v13-combined`）
- **基线 SHA**：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- **本轮被测 SHA**：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（V13 基线自检；尚非 V14 集成 SHA）
- **参考分支**：`qa/v12-combined-final @ e0d2a038d575e0e8ae8d1344b3553fdc27fc0918`，仅提取到独立目录运行，未合入产品
- **报告日期**：2026-12-29
- **结论**：`passed_with_gaps`——已实际执行的主机套件 0 失败；但有 1 项因缺 `zstd` 跳过、`gate.py pins` 因浅克隆未通过，且 Flutter/Kotlin/Android SDK/真机全部未测。不得把本报告解读为 Android 构建、真机性能或功耗验收通过。

## 1. 首要结论

1. **V13 主机可复跑面通过**：Python 发布链 12/13 通过（1 跳过）、Node 24 V13 联合回归 606/606、插件测试 68/68 + 26/26 + 26/26、独立 V12 参考工具 5 次重复全部通过（独立 25/25、回归 170/170）。
2. **Preview 当前是 Debug 是整条链的显式契约**，不是单个 Flutter 参数：`assemble.py` 传 `--debug`，Gradle 只启用 `arm64Debug`，`release.sh` 只取 debug APK，`release.py` 记录 `arm64Debug/ephemeral debug`，设备验包要求 `application-debuggable`，`BotCodeAssets` 在 `debuggable=false` 时拒绝 Preview 启动。
3. **额外生成独立内部 Profile 基准包技术上可行，但不能只把 `--debug` 改成 `--profile`**。至少需要显式构建开关、Profile source set/Bunny overlay、包名与签名隔离、非 debuggable 的收窄校验、独立验包/设备检查路径，以及防止误发布/误用生产签名的门禁。本轮不实施、不修改构建、不触发 CI。
4. **V13 没有可读 APK**：本轮未找到、也未构建任何 APK；478,404,645 B 与 352 MB 用户数据只是历史/待验证记录，不外推到 V13。离线四层归因脚本及合成夹具自检已提供。
5. **阻塞继续推进其他独立项**：缺少 Java/Javac/Gradle/Flutter/Dart/Android SDK/NDK/adb 与小米 14 真机，因此 APK 构建、Flutter Widget Test、Kotlin/JVM、16 KiB 原生实测、真机帧率/耗电/唤醒/WebView/Ubuntu Guest 均未测。

## 2. 基线、工作树与新增文件边界

- 远端基线核对：`fix/v13-combined` = `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，与指定基线一致。
- 远端 `qa/v14-build` 首次核对时不存在；本分支从基线提交新建，未合并其他联合分支。
- 工作树为 `--depth=1` 浅克隆（`git rev-list --count HEAD` = 1）；这是沙箱为规避 NAS checkout 故障采用的独立工作树方案，不是产品状态。
- 本轮只新增以下两个允许目录：
  - `docs/research/v14-build/`（本报告、最小反例、脱敏证据）
  - `dsh-go/tooling/bunny-reliability/v14-build/`（可复跑脚本）
- 产品 tracked 文件未改动；验收前后 `git status --untracked-files=no` 为空。未改产品、老测试、断言、上游 pin、签名、生产 CI、依赖锁或发布 APK；未创建 PR、未合并联合分支、未触发 CI。

## 3. 工具链与测试环境

| 项 | 值 |
|---|---|
| 主机 | Linux x86_64，Debian 12 沙箱 |
| Python | `Python 3.11.2` |
| Git | `git version 2.39.5` |
| Node（验收主运行器） | `/workspace/tools/node-v24.22.3-linux-x64/bin/node`，`v24.22.3` |
| Node（PATH / fixture 记录） | `v22.19.0`（仅 PATH 探测；V13 套件必须用 Node 24） |
| GCC | `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` |
| 缺失 | Java/Javac、Gradle、Flutter、Dart、Android SDK/NDK、adb/sdkmanager、`zstd` |
| 设备 | 无物理小米 14 / HyperOS；无模拟器 |
| APK | 工作区内无可读 APK |

**Node 版本差异**：默认 Node 22.19.0 运行 V13 联合套件时，`bunny-context-concurrency.test.mjs` 有 6 项 `cancelledByParent`；切换 Node 24.22.3 后 606/606 全过。CI `.github/workflows/bunny-arm64-preview.yml:79` 固定 Node 24.22.2，故按工具链版本差异记录，不计产品失败，也不把 Node 22 的取消当作通过；验收脚本在 Node <24 时记为 `blocked`。

## 4. 可复跑命令

### 4.1 总控（支持任意产品根目录与 V14 复测）

```bash
# 从本验收分支运行脚本；--product-root 指向被测工作树（首轮两者相同）。
cd <qa-v14-build-worktree>
python3 -B dsh-go/tooling/bunny-reliability/v14-build/run_acceptance.py \
  --product-root <product-root> \
  --out <absolute-evidence-dir> \
  --label v13-baseline \
  --node /path/to/node24/bin/node \
  --reference-v12 <separate-v12-tools>/dsh-go/tooling/bunny-reliability/v12-combined-final \
  --v12-repeat 5
```

收到 V14 集成 SHA 后，同一对话使用同一脚本，只换成 V14 产品根目录并传入 V13 夹具摘要：

```bash
cd <qa-v14-build-worktree>
python3 -B dsh-go/tooling/bunny-reliability/v14-build/run_acceptance.py \
  --product-root <v14-product-root> \
  --out <v14-absolute-evidence-dir> \
  --label v14-<sha-prefix> \
  --baseline-sha 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff \
  --baseline-fixtures <v13-evidence-dir>/fixture-summary.json \
  --node /path/to/node24/bin/node \
  --reference-v12 <separate-v12-tools>/dsh-go/tooling/bunny-reliability/v12-combined-final \
  --v12-repeat 5
```

### 4.2 依赖准备（只在测试工作树/独立目录执行，不提交生成物）

```bash
cd <product-root>/dsh-go/tooling/mobile-runtime-bundle
npm ci --ignore-scripts --no-audit --no-fund
cd <product-root>/dsh-go/tooling/bunny-plugins
npm ci --ignore-scripts --no-audit --no-fund
# 固定上游 checkout 由验收方单独准备，未合入产品：
OFFICIAL=<pinned-official-83d6ef82> WEBUI=<pinned-webui-78ff70e6> node build.mjs
```

### 4.3 单项命令

```bash
# 夹具 SHA256 摘要及与 V13 对比
python3 -B dsh-go/tooling/bunny-reliability/v14-build/fixture_summary.py \
  --product-root <product-root> --out <fixture-summary.json> \
  --compare docs/research/v14-build/evidence/fixture-summary.json

# Preview 构建/发布链静态核对（94 项）
python3 -B dsh-go/tooling/bunny-reliability/v14-build/verify_preview_chain.py \
  --product-root <product-root> --out <chain-check.json>

# 共同边界静态核对（31 项；不是设备证据）
python3 -B dsh-go/tooling/bunny-reliability/v14-build/guardrail_check.py \
  --product-root <product-root> --out <guardrail-check.json>

# 发布链 Python 单元测试
python3 -B -m unittest discover -s dsh-go/tooling/bunny-arm64 -p 'test_release*.py' -v

# 离线 APK 四层归因（无 APK 时先跑合成夹具自检）
python3 -B dsh-go/tooling/bunny-reliability/v14-build/apk_attribution.py --self-test --repeat 5 \
  --work-dir <work-dir> --out <apk-attribution-selftest.json>
python3 -B dsh-go/tooling/bunny-reliability/v14-build/apk_attribution.py <apk> \
  --expect-preview --out <apk-attribution.json>

# V12 独立参考工具（独立 overlay，不把旧 QA 分支合入产品）
node dsh-go/tooling/bunny-reliability/v14-build/run_v12_reference.mjs \
  --product-root <product-root> --reference <separate-v12-tools> \
  --out <v12-evidence-dir> --node /path/to/node24/bin/node --repeat 5
```

## 5. V13 验收结果（主机可执行面）

原始数据：`docs/research/v14-build/evidence/summary.json`、`SUMMARY.md` 与 `logs/`。

| 套件 | 样本规模 | 结果 | 墙钟/耗时 | 边界 |
|---|---|---:|---:|---|
| 夹具摘要 | 关键 pin/锁/构建链文件 | pass；摘要已记录 | 276.6 ms | 仅文件/工具版本哈希；不代表构建产物 |
| Preview 构建链静态检查 | 94 项 | 94/94 | 109.6 ms | 源码/工作流静态核对；不是 CI 运行 |
| 共同边界静态检查 | 31 项 | 31/31 | 1687.8 ms | 存在性/文本检查；**不是设备证据** |
| Python 发布链单测 | 13 项 | 12 通过，0 失败，1 跳过 | 0.010 s（进程墙钟 159.0 ms） | 跳过项：`test_release_guest.Guest.test_production_frame`，原因 `requires image builder zstd` |
| V13 Node 联合回归（Node 24.22.3） | 38 probe 文件 + 11 runtime 文件，606 项 | 606/606，0 失败/取消/跳过 | 21539.7 ms | 合成/模拟 host 测试；非 Android |
| 插件测试（Node 24.22.3） | `bullets 68` + `test.mjs 26` + `TEST_BUNDLE=1 26` | 68/68、26/26、26/26 | 3900.2 / 1888.8 / 704.7 ms | 同套测试不累加；不含 Flutter 插件测试 |
| 独立权限脚本 | `test-bunny-permission.mjs` | PASS marker | 254.6 ms | 单项冒烟，不是完整权限矩阵 |
| V12 独立参考工具（Node 24.22.3，repeat=5） | 独立 9 文件 25 项；回归 13 文件 170 项 | 5 轮全通过（全部重复均通过） | 独立中位 11895 ms（11723–11985）；回归中位 7571 ms（7446–7775）；总墙钟 99665 ms | 独立 overlay；只作参考回归，不并入产品 |
| APK 归因脚本合成自检 | 合成 ZIP 夹具，5 次预热后 5 次 | PASS | 中位 20.752 ms（20.51–23.139） | **主机 Python 脚本耗时，不是手机耗电/唤醒/FPS** |
| 产品 tracked 文件未变 | 工作树检查 | pass | — | 验收前后 `--untracked-files=no` 均无改动 |

### 5.1 与 V13 三份 QA 记录的对应关系

- **V13 A 权限与浏览器执行**：本轮覆盖 Node 24 联合回归中的权限/浏览器/任务调度相关用例与独立 `test-bunny-permission.mjs`；V13 A 记录的 Flutter 12 文件 157 项、Kotlin/JVM 26 项、Linux Preview 7 项因缺 Flutter/Dart/JVM/Android 工具链**未测**，不能记作 V13 全量验收通过。
- **V13 B 插件性能与资源复测**：本轮覆盖插件 68/68、`test.mjs` 26/26、`TEST_BUNDLE=1` 26/26，以及 V12 独立工具的 5 次重复参考；V13 B 记录的 Flutter 多档性能/GC/空闲窗口回归因缺 Flutter **未测**。
- **V13 C 聊天、工作台与渲染**：Node 的历史/任务事件/工作台等套件在 606 项联合回归内；V13 C 的 Flutter widget 渲染计数、滑动/构建/绘制及真机帧率测试因缺 Flutter/设备**未测**。

### 5.2 阻塞与未通过项

- 本轮执行的主机测试均为真实墙钟；没有运行虚拟时钟或模拟设备时间，未把 V13 文档中的 Widget Test 虚拟秒数当作本次实测时间。
- `test_production_frame`：依赖系统 `zstd`，本沙箱缺失，跳过；不计通过。需在安装 `zstd` 的构建机/CI 复跑。
- `gate.py pins`：本轮尝试**未完成/未通过**。浅克隆缺少 producer 提交 `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 的祖先历史，`git fetch --deepen` 多次遇到 `GnuTLS recv error (-110)`；该失败不是产品结论，但也不能算通过，需完整历史或 CI 复核。
- 无 Java/Javac/Gradle/Flutter/Dart/Android SDK/NDK/adb：无法执行构建、`flutter test`、Kotlin/JVM、aapt2/apksigner/zipalign 与真机安装。
- 无小米 14 真机：无法测帧率、Perfetto/FrameTiming、耗电、系统唤醒、后台限制、WebView、Ubuntu Guest 解包/运行、HyperOS 行为。
- 无 APK：无法做 V13 体积四层归因；历史 478 MB/352 MB 不外推。

## 6. ARM64 Preview 当前构建与发布链（源码事实）

1. **触发面**：`.github/workflows/bunny-arm64-preview.yml:21,46` 只在 `feat/t-plugins` 且 `repository_id == 1442982636` 下运行；`workflow_dispatch` 可指定完整 SHA（要求为当前分支祖先）、`source_run`（默认 `51928171802`，`:55`）；`publish` 默认 `false`（`:16`），发布 job 仅在手动打开时创建 draft prerelease（`:118-143`）。
2. **pin 与验证**：workflow 在 `:69-70` 运行 `gate.py pins` 与 `test_release*.py`；Node 固定 `24.22.2`（`:79`），Java 固定 `17.0.17+10`（`:83`），SDK/NDK/CMake 包固定 `platforms;android-36`、`build-tools;36.0.0`、`ndk;27.3.13750724`、`cmake;3.22.1`（`:92`）。`dependencies.sh` 固定 MiniMax runtime `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、OFFICIAL `83d6ef829e74471eef2ab0adfac9fad361c71967`、WEBUI `78ff70e617f6a778b799f2759d4b362de9fa512f`、Flutter 3.50.3 @ `493b58a7f990b9f69491a0116208c713946ece77`、Gradle `9.3.1-all.zip`，并断言 `! -e dsh-go/app/android/key.properties`。
3. **构建入口**：`release.sh:6-15` 设置 `ORG_GRADLE_PROJECT_bunnySingleArm64=true`，执行 `gate.py prepare/verify`，调用 `assemble.py --build-apk`，只取 `dsh-go/app/build/app/outputs/flutter-apk/app-arm64-debug.apk`（`:10`），再用 `verify_bundle.py --apk --bridge`（`:14`）与 `release.py apk`（`:15`）。
4. **Flutter/Ubuntu**：`dsh-go/runtime/bunny-ubuntu/assemble.py:56-57` 明确调用
   `flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true`。
   `assemble.py` 默认离线（不传 `--fetch` 时 `predownload`/`fetch_inputs.py` 只允许离线缓存），并设置 `bunnyUbuntuMode=required`（`:54-55`）。
5. **Gradle 变体与隔离**：`build.gradle.kts:70` Preview `applicationId` 为 `io.github.ccch1mneyyy.dsh_app.bunny.preview`；`:96` arm64 flavor `abiFilters += "arm64-v8a"`；`:110-113` 只在 `debug` source set 叠加 `src/bunny` 的 res/manifest/assets；`:172-176` 在 `bunnySingleArm64=true` 时只启用 `arm64Debug` 且要求 Ubuntu bundle；`:202-203` 的 Preview pre-build 只允许 `preX64DebugBuild`/`preArm64DebugBuild`；`:162` release 无 `key.properties` 时退回 debug 签名；`:133-140` `useLegacyPackaging=false`、`keepDebugSymbols`、`noCompress += gz/xz/zst/tar`。
6. **发布/验包**：`dsh-go/tooling/bunny-arm64/release.py:21` 固定 `PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'`；`:96-112` 检查 package/权限/隔离服务/Phone Use 必须 opt-in；`:137-149` 检查单一 ARM64、危险后缀、凭据模式、必须存在 `libnode.so`/`kernel.dat`/`root.dat`；`:180-181` 将 `variant='arm64Debug', signing='ephemeral debug'` 写入 `BUILD-INFO.json`。设备验包 `run-bunny-arm64-device.py:125-126` 要求精确 Preview 包名和 `application-debuggable`，并校验单一 ARM64、native STORE、16 KiB 对齐（`:95-121`）。

### 6.1 实际入口与旧 DSH / 非 Preview 路径的区分

- **本轮唯一针对的实际入口是 ARM64 Bunny Preview**：workflow `bunny-arm64-preview.yml` → `release.sh` → `assemble.py --build-apk` → `flutter build apk --debug --flavor arm64 --dart-define=BUNNY_PREVIEW=true`。Gradle 的 `bunnyPreview` 因此为真（`build.gradle.kts:28`），选择 `applicationId ...bunny.preview`（`:70`）、Preview 资产目录 `build/bunny-preview`（`:29`）、`src/bunny` 覆盖层（`:110-113`）以及 `bunnyUbuntuMode=required`（`assemble.py:54-55`）。
- **Bunny 运行路径**：`BotCodeAssets.kt:48-53` 以 Preview 包名进入 Preview 分支，要求专用 pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、`RuntimeDatabaseLayout.BUNNY` 和 `schemaVersion=1`；`MainActivity.kt:133,173,180,187` 只有在包名以 `.bunny.preview` 结尾时才挂接 `BunnyBrowser`/Ubuntu channel。隔离运行服务为 `IsolatedBotService`，Ubuntu 为 `WorkerService`；`release.py:99-112` 对它们做独立进程、非导出和 Phone Use 默认禁用检查。
- **旧 DSH / 非 Preview 路径不是本轮构建入口**：没有 `BUNNY_PREVIEW=true` 时，`applicationId` 为 `...mbot`，资产目录是 `build/product`，`BotCodeAssets` 使用旧 pin `97818b2890b4acae1c6bd1200a226ff506680628`，并接受 `RuntimeDatabaseLayout.PRIMARY`（`BotCodeAssetsTest.kt:64-67`）；该路径不受 `bunnySingleArm64` Preview 单变体与 `release.py` Preview 包名门控保护，不能把它的行为外推到 Preview，也不能用 Preview 的 Debug 结论代表旧 DSH/PRoot 路径。Preview 主 Manifest 虽仍合并部分遗留组件，但 `release.py:96-112` 和 `gate.py verify_staging` 才是 Preview 发布准入边界。

## 7. 为什么当前 Preview 是 Debug

不是单纯因为 Flutter 默认值，而是多层显式契约叠加：

1. `assemble.py:56` 传 `--debug`，产物名自然是 `app-arm64-debug.apk`。
2. `release.sh:6,10` 设置单 variant 且只读 debug APK；`release.py:181` 把 `arm64Debug` 和 `ephemeral debug` 写死到发布元数据。
3. `build.gradle.kts:172-176` 把其他 variant 禁用；`:202-203` 对其他 build type 的 pre-task 直接报错 `Bunny Preview requires x64 or arm64 debug`。
4. `build.gradle.kts:110-113` 的 Bunny Manifest/res/assets 覆盖层只挂在 `debug`；`src/profile/AndroidManifest.xml` 仅有 `INTERNET` 权限、没有 Bunny 组件。
5. 运行期 `BotCodeAssets.kt:48,53` 以 Preview 包名识别 Preview，并在 `!debuggable`（或 layout 不是 `BUNNY`、schemaVersion 不是 1）时抛 `bot_assets_invalid`；`BotCodeAssetsTest.kt:47-52` 的 `previewRequiresDebugDualLayoutAndDedicatedPin` 把 `debug=false` 明确断言为必须失败。
6. 设备检查 `run-bunny-arm64-device.py:126` 要求 `application-debuggable`，否则 `not_debuggable`。

因此，**只改 `--debug` 为 `--profile` 不是可用的 Profile 包**：会先在 Gradle 单 variant/预构建门控失败；即使临时绕过，启动资产校验也会拒绝非 debuggable 的 Preview。`minimal-failure-cases.md` 第 1 节保留了最小静态反例。

## 8. 能否额外生成独立内部 Profile 基准包

**结论：可以，作为独立的内部基准包，不替换公开 Preview、不改生产 CI、不复用生产签名。** 推荐通过显式 opt-in 开关（例如 `bunnyProfileBaseline=true`）生成；默认 Preview 路径保持现有行为。以下是最小改动清单，本轮均**未实施**。

### 8.1 最小改动清单

| 位置 | 当前状态 | 最小改动 |
|---|---|---|
| `dsh-go/runtime/bunny-ubuntu/assemble.py:54-57` | 固定 `--debug`，输出 debug APK | 新增显式 `--build-profile-apk`（或等价模式）；默认 `--build-apk` 仍为 Debug；Profile 输出单独文件名/目录，不覆盖 Preview 产物 |
| `dsh-go/app/android/app/build.gradle.kts:110-113` | Bunny overlay 只应用 `debug` source set | 在显式 Profile 开关下把 `src/bunny` 的 res/manifest/assets 同样应用到 `profile` source set；Debug 行为不变 |
| `dsh-go/app/android/app/build.gradle.kts:172-176` | `bunnySingleArm64=true` 只允许 `arm64Debug` | 显式 Profile 开关下允许 `arm64Profile`，拒绝其他变体；默认路径仍只 `arm64Debug` |
| `dsh-go/app/android/app/build.gradle.kts:202-203` | 非 x64/arm64 debug 的 pre-task 报错 | 显式 Profile 开关下额外放行 `preArm64ProfileBuild`；**不要在未设开关时放行** |
| `dsh-go/app/android/app/build.gradle.kts:70-71` | Preview applicationId 与 label 固定 | Profile 基准包使用独立 applicationId（建议 `io.github.ccch1mneyyy.dsh_app.bunny.profile`）与独立 label（如 “Bunny Profile Baseline”）；**namespace 保持 `io.github.ccch1mneyyy.dsh_app` 不变**，避免破坏 JNI 类名 |
| Kotlin 中多处 Preview 包名判断 | 至少 11 个文件共 15 行直接依赖 `...bunny.preview`（如 `MainActivity.kt:133,173,180,187`、`BotRuntimeService.kt:20`、`BotSettingsPlugin.kt:14,127`、`BunnyMmx.kt:69`、`BunnyPhoneHost.kt:18`、`BunnyBackground.kt:14`、`BotProviderStore.kt:178`、`ChatNotifier.kt:45`、`LaunchScreen.kt:120`、`BotRuntimeExecution.kt:132`、`BotCodeAssets.kt:48`） | 抽一个集中判定（或构建期 flag）；明确区分 `isPreview` / `isProfileBaseline`，不要用宽泛 wildcard；所有 Preview 分支逐一覆盖单测/静态检查 |
| `BotCodeAssets.kt:48-54` | Preview 强制 `debuggable` | 仅为显式内部 Profile 基准包增加非 debuggable 分支；继续强制 `pinCommit=787f87af8420e55fb7f3c51e254db696e6eb3ab2`、`RuntimeDatabaseLayout.BUNNY`、`schemaVersion=1`、ARM64 进程匹配；不得放宽普通 Preview 的 `previewRequiresDebugDualLayoutAndDedicatedPin` 断言 |
| `dsh-go/app/android/app/src/profile/AndroidManifest.xml` | 只有 `INTERNET` | 通过 source set 套用 Bunny overlay，保持隔离服务/Worker/Phone Use opt-in、禁止权限与导出属性；不能靠弱化 `release.py` 检查绕过 |
| `dsh-go/tooling/bunny-arm64/release.py:21,96,180-181` | PACKAGE 固定 Preview；BUILD-INFO 固定 Debug | 使用独立 Profile 输出目录/文件名与元数据（`variant=arm64Profile`、内部签名标识）；独立校验包名/权限/ABI/对齐/必需文件，禁止发布到公开 Preview |
| `dsh-go/tooling/android-node-probe/run-bunny-arm64-device.py:35,125-126` | 固定 Preview 包名并要求 debuggable | 增加独立 `--profile-baseline` 验证分支：核验 Profile 包名、**无** `application-debuggable`、AOT 产物、与 Preview 相同的隔离服务/权限/16 KiB/单一 ABI；原有 Preview 检查不得放宽 |

**不纳入最小改动的项**：不改 `dependencies.sh` 的上游 pin、不改 `bunny-arm64-preview.yml`、不改 `release.sh` 的公开 Preview 流程、不改依赖锁、不改 Flutter/Gradle 版本、不增产品权限/后台/无障碍。

### 8.2 签名、包名与数据隔离

- **签名**：Profile 基准包必须使用独立的内部签名密钥（受保护环境变量或本地 `key.properties`，例如专用内部 keystore 变量），不得复用 production 签名、不得复用 Preview 的临时 debug 证书、不得在缺失密钥时静默退回 debug 签名。签名证书 SHA-256 写入独立 BUILD-INFO，并用 `apksigner verify --print-certs` 校验。现有 `dependencies.sh` 会断言 Preview 构建没有 `key.properties`，该断言必须保持，Profile 在独立构建入口/工作树运行。
- **包名**：建议 `io.github.ccch1mneyyy.dsh_app.bunny.profile`；满足同机并装、独立 UID、独立数据目录，避免同包名不同证书必须卸载导致清数据。不要改 `namespace`；否则现有 JNI 符号（`Java_io_github_ccch1mneyyy_dsh_app_*`）会失配。
- **数据隔离**：不同 applicationId 自动隔离 app-private 数据；`FileProvider` authority 已使用 `${applicationId}.files`（`AndroidManifest.xml` 的 provider 定义）可自动区分。需要额外检查 `src/bunny/AndroidManifest.xml` 的 MCP 回调 scheme `io.github.bunny.mobile`：两个包同时安装会共享同一 deep-link scheme，内部 Profile 可改独立 scheme 或至少限定测试时只有一个处理者。保留 `android:allowBackup="false"`；基准数据必须从确定性合成夹具初始化，禁止从 Preview 导入用户数据；两个包不共享数据库、workspace 或凭据。
- **安装影响**：独立包名可并装同机，Profile 卸载不影响 Preview 数据；同包名方案不满足隔离要求，不推荐。

### 8.3 原生包名与构建产物检查

1. **Manifest 包名**：`aapt2 dump badging` 的 `package: name='io.github.ccch1mneyyy.dsh_app.bunny.profile'`；`apkanalyzer manifest print` / `release.py` 的 XML `package` 必须等于 Profile 包名；构建元数据、`applicationId`、`BUILD-INFO.json` 和测试脚本常量一致；不得残留旧 Preview 包名。
2. **JNI/namespace**：`namespace` 仍为 `io.github.ccch1mneyyy.dsh_app`；运行 Profile 包时确认 `IsolatedBotService`、`bunny.ubuntu.WorkerService`、`SqliteBackupService` 等按完整组件名解析，`exported=false`、`isolatedProcess=true`、Phone Use `enabled=false` 且受 `BIND_ACCESSIBILITY_SERVICE` 权限保护。
3. **ABI/16 KiB**：仍只含 `lib/arm64-v8a`；原生库 STORE（未压缩）、ZIP 数据起点 16 KiB 对齐、ELF `PT_LOAD` 16 KiB 对齐；`useLegacyPackaging=false`、`extractNativeLibs=false`；`zipalign -c -P 16 4`、`apksigner verify` 通过；`verify_bundle.py --apk --bridge` 通过。
4. **必需运行时资产**：`libnode.so`、`kernel.dat`、`root.dat` 各恰好一个；`assets/mbot/product-manifest.json` 的 pin 仍为 `787f87af...`，profile 构建不得更换 pin 或依赖锁；不得出现危险后缀/凭据。
5. **非 debuggable 验证**：Profile 的 `aapt2 dump badging` 应**没有** `application-debuggable`；现有 `run-bunny-arm64-device.py:126` 会拒绝，需独立 profile 验包分支，而不是删除原检查。

### 8.4 调试接口差异

- Android 原生探针按 `FLAG_DEBUGGABLE` 注册：`LauncherIconProbe.kt:129`、`NativeMediaPlugin.kt:72` / `NativeMediaProbe`、`PetOverlay.kt:206` / `PetOverlayProbe`、`PhoneA11yService.kt:73` / `A11yProbe` 在 Profile 中**不会激活**；依赖这些探针的调试路径不能用于 Profile 验收。
- Flutter 侧：Debug 为 JIT、断言开启、`debuggable=true`、可连接调试服务；Profile 为 AOT（生成 `libapp.so`，无 `kernel_blob.bin`）、断言关闭、`debuggable=false`，仍保留部分 tracing/VM Service 能力。`dsh-go/app/lib/bunny/bunny_diagnostics.dart:9,29-31,661-663` 明确区分 `kDebugMode/kProfileMode/kReleaseMode`；`usage_net.dart:38` 只在 release 启用相关使用统计路径。基准测试应只统计稳定的用户路径，不把 debug-only 探针/日志计数当作 Profile 指标。
- Profile 非 debuggable 带来客观限制：`adb shell run-as` 不可用，无法直接读取 app-private 数据做用户数据归因；需要用 Settings 存储/系统报表或专门的只读取样方案，且不能为了基准把 Profile 改成 debuggable。

### 8.5 回退与误用风险

| 风险 | 影响 | 控制/回退 |
|---|---|---|
| 把 `debuggable` 门控普遍放宽 | 普通 Preview 的启动安全边界失效，可能运行未验证资产 | 只在显式内部 flag 下允许 Profile；保留 `BotCodeAssetsTest` 的 Preview debug 断言；新增 profile 专测 |
| 漏改某处包名判断 | BunnyBrowser/Ubuntu/Phone Use/通知/运行时分支按错误身份走；启动可能 `bot_assets_invalid` | 集中 package helper + 静态检查 + Profile 安装启动“四事件”检查；逐个列改点并审阅 |
| 同包名换签名 | 安装冲突，必须卸载，丢失 Preview 数据 | 使用独立包名和独立密钥；临时签名单独标识；基准只使用合成数据 |
| 误用生产签名/发布 | 合规与发布风险 | Profile 仅内部构建；禁止读取生产密钥；BUILD-INFO 签名类型独立；不接入公开 Preview workflow |
| Profile 变体被 `release.sh` 或 CI 误取 | 公开 Preview 混入非 debug 包 | 独立构建命令与输出名；`release.sh`/`workflow` 不动；单独验包并人工复核 |
| AOT 与 JIT 差异被误读 | 把 Profile 的改善/回退误归因于业务改动 | 同 SHA、同 pin、同夹具、同机交替 A/B；记录 variant、温度、电量；Debug/Profile 分开报告 |
| 体积误推 | 历史 478 MB 被当作 V13/Profile 结果 | 实际构建后用 `apk_attribution.py` 归因；Profile 主要改变 Dart/调试载荷，Ubuntu/Node 等大项不变，不能先验推断 |
| 回退 | 需要撤回 Profile 支持时 | 关闭显式 flag 即回到现有 Debug Preview；独立文件/独立包/独立分支，无需改动现有 pin、签名或发布链 |

## 9. APK 体积归因（离线脚本）

- 本轮工作区没有任何可读 APK（`find /workspace -iname '*.apk' -o -iname '*.aab'` 为空），未构建 APK，因此**没有 V13 实测体积**，也不能把 `docs/V5-APK-SIZE.md` 的 478,404,645 B（commit `678a2f63`，SHA `fbe5f00f...`，`kernel_blob.bin` 168,667,472 B）或 `docs/HANDOFF.md` 的 352 MB 用户数据外推到 V13。
- 离线脚本 `apk_attribution.py` 已交付，只读解析 APK，分四层输出：
  1. **压缩**：ZIP 载荷按类别（Flutter Engine / Dart / Android Node / SQLite / QEMU/桥 / Ubuntu Kernel / rootfs / Bunny Runtime / 其他原生 / UI 静态 / 其他）及 ZIP 头/对齐/签名开销；
  2. **解压**：各条目逻辑字节数、首次解包估计及 guest 缓存（仅由 `boot.json` 计算，不含文件系统开销）；
  3. **安装**：APK 字节、原生库 direct-map 与 legacy 路径差异，**ART odex/vdex 明确标 UNKNOWN**；
  4. **用户数据**：仅 `boot.json` 可推导项；运行时数据库、workspace、设备上报存储标 UNKNOWN，绝不从主机数据估算 352 MB。
- 脚本支持 `--expect-preview`（只对明确指定 Preview APK）、`--baseline` 对比、`--crc`、`--self-test`；合成夹具 5 次预热 + 5 次计时中位 **20.752 ms**（范围 20.51–23.139 ms），仅主机 Python 脚本耗时。
- 后续若有真实 Preview/Profile APK，用同一脚本分别输出 JSON，按压缩/解压/安装/用户数据逐项对比，并在小米 14 上用 Settings/系统存储核对安装占用；不要把 ZIP 载荷、解压大小和安装占用互相重复相加。

## 10. 小米 14 同 SHA Debug/Profile 验收方案

目标：在同一台小米 14、同一刷新率/亮度/网络/温度起点，用同一完整 SHA 和同一夹具，对比现有 Debug Preview 与内部 Profile 基准包；所有耗时/功耗/帧率必须来自设备测量，不用主机 CPU、帧回调次数或定时器次数替代。

### 10.1 构建与产物准入

1. 两包必须来自**同一完整 SHA**，且 pin 相同：runtime `787f87af8420e55fb7f3c51e254db696e6eb3ab2`、OFFICIAL `83d6ef82...`、WEBUI `78ff70e6...`、Flutter 3.50.3 @ `493b58a7...`、NDK `27.3.13750724`、Node 24.22.2（或同版本 24.22.3 仅在记录中注明）。
2. Debug 包使用现有 `release.sh`/Preview 流程（不发布，只取经过 `release.py` 检查的本地/CI 产物）；Profile 包使用第 8 节独立内部流程：独立包名、独立内部签名、独立输出。分别记录 APK SHA-256、bytes、签名证书 SHA-256、package、versionCode/Name、BUILD-INFO 的 `variant`。
3. 两个 APK 均用 `run-bunny-arm64-device.py` 对应模式与 `verify_bundle.py` 做静态检查：单 ARM64、16 KiB 对齐、native STORE、必需文件、服务隔离。Profile 期望**无** `application-debuggable`、存在 `libapp.so`、无 `kernel_blob.bin`；Debug 保持 `application-debuggable`。
4. 不触发公开 CI/发布；不启用无障碍/Phone Use/无限后台；只使用合成数据、离线或本地模拟服务，禁止真实账号、付费模型和真实用户数据。

### 10.2 设备与夹具

- 同一台小米 14，记录 HyperOS 版本/构建号、Android API、屏幕刷新率模式（不要人为限制正常滚动帧率；记录系统实际刷新率，例如 120 Hz）、亮度固定、电池 >50% 且不充电、关闭自动亮度、关闭无障碍、关闭省电例外/不受限制开关（按系统默认一致），温度起点一致。
- 两包可同机并装（不同包名/签名/UID），但每轮测试只前台操作一个，另一个 force-stop；数据互不共享。合成夹具（例如 V13 C 的万条混合历史、长代码/表格/公式/缩略图/审批样本，以及固定本地 mock 模型输出）在两包上由同一确定性种子生成并核对摘要；若无法在不改产品的前提下注入同一夹具，则将该对比项记为 blocked，不伪造结果。
- 每包先预热一次完整脚本（冷启动、滚动、设置往返），丢弃结果并等待回到同一温度/电量起点；之后交替顺序做至少 **5 轮**测量（A/B、B/A 交替以抵消热与调度漂移），每轮记录顺序、时间、温度、电量。报告中位数与 min–max。

### 10.3 每轮采集

| 指标 | 方法 | 记录与边界 |
|---|---|---|
| 冷启动 | `adb shell am force-stop <pkg>` 后 `adb shell am start -W -n <pkg>/...MainActivity`，每包每轮一次 | 记录 TotalTime/WaitTime；中位/范围；系统缓存状态一致 |
| 帧时间/卡顿 | 每轮 reset `dumpsys gfxinfo <pkg>`；按固定节奏执行 30 s 滚动/长代码展开；取 `framestats` 的 UI/raster P50/P90/P99、超刷新预算帧比例、jank 计数；至少 1 轮追加 Perfetto 15 s trace | 使用实际显示刷新周期（由 `dumpsys display` 核对）；不外推帧回调次数为 FPS |
| 内存 | `dumpsys meminfo <pkg>`：启动稳定后、30 次滚动后、切后台 10 分钟后、杀进程重启后 | 报 PSS/swap 实际值；同机同时间点对比 |
| 耗电/唤醒/温升 | 测试前 `dumpsys batterystats --reset`；固定 10 min 亮屏滚动 + 10 min 息屏后台；读取 `dumpsys batterystats`（Uid 电量、partial wakelocks、alarms、wakeups）与 `dumpsys thermalservice`/电池温度 | 记录设备 mAh/百分比/唤醒计数/温度；不能用主机 CPU 或定时器次数替代；Debug 与 Profile 的调试服务差异要单独注明 |
| 存储 | 手机 Settings → 应用 → 存储：总占用/应用大小/用户数据；同时用 PC 对 APK 跑 `apk_attribution.py` | Profile 非 debuggable 不能用 `run-as` 读 app-private；明确标注该层为 Settings/系统口径 |
| 功能正确性 | 启动、主聊、设置、任务/通知、Ubuntu 状态（若启用）、前后台切换、杀进程恢复 | 检查 logcat 启动事件 `bot_assets_manifest_verified → bot_isolated_peer_verified → bot_grants_sent → bot_ready`；无崩溃、无 `bot_assets_invalid`；无障碍/Phone Use 默认关闭；诊断导出核对脱敏 |
| 隔离性 | 确认两个包名/证书不同、同机并装、各自数据独立；卸载 Profile 不影响 Debug | 记录 `pm list packages`、签名指纹、Settings 数据页 |

### 10.4 判定与退出条件

- **准入通过**：同 SHA、pin 一致、静态检查通过、两包可安装；Profile 非 debuggable 且 AOT；Debug 为 debuggable；启动四事件完成；无崩溃/资产拒绝。
- **性能结论**：分别列出 Debug/Profile 的 5 轮中位与范围；同时报告温度、电量、顺序。Profile 与 Debug 是不同构建类型，差异用于建立内部基准，不作为单一业务改动的因果归因。
- **异常处理**：任何失败附完整文件、行号、复现步骤、期望/实测和日志；无法在真机运行的项记 blocked/未测。若 Profile 因缺隔离密钥/包名未正确改完而启动失败，按第 8 节回退，不修改 Preview。
- **清理**：只卸载内部 Profile 基准包；保留 Debug Preview（或按数据清理策略处理），卸载前确认不含需要保留的数据。

### 10.5 现有脚本与 Profile 的差异

`run-bunny-arm64-device.py` 当前固定 Preview 包名（`:35`）且强制 `application-debuggable`（`:126`）；不能原样用于 Profile。需要独立的 Profile 验包分支/脚本（见 8.1），复用 16 KiB、native STORE、单 ABI、隔离服务、权限/凭据检查逻辑，但期待 `arm64Profile`、非 debuggable 与独立包名。

## 11. 无电脑时可做的项目

仅用小米 14 手机（不接电脑/ADB）可做：

1. **安装与包信息目检**：从可信内部链接/Release 下载两包，分别在 Settings → 应用核对名称、版本、存储占用；记录包名不可见时以应用标签/版本辅助；不要绕过系统安全警告，遇到警告先停止核实来源。
2. **离线功能冒烟**：飞行模式下首次启动、开屏、主聊/设置/Ubuntu 状态页、权限弹窗文案、前后台切换、完全关闭后重开；用系统屏幕录制和截图记录。不要启用无障碍、手机操控或无限后台；不接真实账号/付费模型；若没有合成夹具，不把“空白页可打开”当作聊天/任务验收通过。
3. **粗粒度体感与热/电观察**：固定亮度与刷新率设置，息屏 10 分钟后记录电量与温度，再亮屏固定滚动/设置往返 10 分钟记录耗电、发热和明显卡顿；比较 Debug/Profile 时保持同一顺序或交替。可用开发者选项的“GPU 渲染模式分析/刷新率显示”和系统屏幕录制观察掉帧；这不是 `gfxinfo`/Perfetto 的精确定量结论。
4. **存储口径**：Settings → 应用 → 存储读取安装/应用大小、用户数据、缓存；记录截图，作为后续与 `apk_attribution.py` 对照的设备口径。Profile 非 debuggable，手机侧也无法读私有目录。
5. **日志与诊断**：使用系统“错误报告/反馈”功能（若 HyperOS 提供）生成并分享给有电脑的验收方；在应用内导出诊断时人工检查账号、路径、URL、凭据是否脱敏；保留截图/录屏时间点与 SHA。
6. **云端/无本机终端**：若有云 MCode/远端构建环境，仍可跑本目录的静态链检查、夹具摘要、边界静态检查和离线脚本自检（不需要手机）；但无法替代真机帧率/功耗。

无电脑时**不能**可靠完成：`aapt2/apksigner/zipalign` 与 16 KiB 检查、APK/Profile 构建、确定性夹具注入、`dumpsys gfxinfo`/Perfetto/电池统计精确提取、`run-as`/私有数据检查、两包同夹具 5 轮交替测量、APK 四层字节归因、签名指纹核验。以上需电脑 + ADB/构建环境或受控内部构建机。

## 12. 最小失败/反例与证据清单

- 最小反例（静态、未执行真实构建）：见 `docs/research/v14-build/minimal-failure-cases.md`：
  1. Preview 仅切换 `--profile`：Gradle 单变体/pre-task 门控 → `BotCodeAssets` 的 `bot_assets_invalid` → 设备验包 `not_debuggable`；
  2. Node 22.19.0 的 V13 联合取消（Node 24 下 606/606 通过）；
  3. 浅克隆导致 `gate.py pins` 未通过；
  4. `test_production_frame` 因缺 `zstd` 跳过。
- 脱敏证据目录：`docs/research/v14-build/evidence/`
  - `summary.json` / `SUMMARY.md`
  - `fixture-summary.json`、`chain-check.json`、`guardrail-check.json`、`apk-attribution-selftest.json`
  - `logs/`、`v12-reference/`、`README.md`、`SHA256SUMS`
- 说明：证据中的主机路径已由 NAS 挂载前缀脱敏为 `/workspace/`；无账号、密钥、用户数据、APK；fixture 摘要记录 PATH Node 22.19.0，实际 V13 套件使用显式 Node 24.22.3（见 `summary.json`）。

## 13. 主控接线要求

1. **当前基线保持不动**：`fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` 是 V13 基线；`qa/v14-build` 只新增本组目录。V14 集成 SHA 到达后由同一对话在同一脚本上复测，先核对远端基线是否前进，记录差异但不自动改基线。
2. **Preview 构建链不变**：V14 验收不得修改 `.github/workflows/bunny-arm64-preview.yml`、`dsh-go/tooling/bunny-arm64/release.sh`、`release.py`、Gradle 单 variant 门控、签名或上游 pin。Profile 基准包是独立后续工作，需走显式内部开关、独立包名/密钥/输出/验包与回退方案，不混入公开 Preview。
3. **主控调用方式**：
   - 用 Node 24（与 CI 24.22.2 同主版本）执行 `run_acceptance.py`；传入 `--baseline-fixtures` 对比 V13 夹具摘要；
   - V12 参考工具只从独立目录读取（`--reference-v12`），不把旧 QA 分支合入产品；
   - 对真实构建产物补跑 Python 发布测试（安装 `zstd` 后）、`gate.py pins`（完整历史 clone/CI）、Android/Flutter/Kotlin 套件、`apk_attribution.py <apk> --expect-preview` 和真机验收；
   - 缺工具、跳过、blocked 必须保留在摘要中，不得计为通过；所有结论带基线/被测 SHA、工具版本、命令、样本规模、墙钟时间与未测项；
   - 仍需完整离线双环境、默认节能、不限制正常滚动帧率、模型选择工具、原生授权/接管/后台/取消/定时/诊断脱敏/账号隔离；不接真实账号、付费模型或真实用户数据。
4. **V14 复测最低产物**：新 `summary.json`（含 `baselineSha/testedSha/overall/blocked/partial/untested`）、`fixture-summary.json` 与基线差异、`chain-check.json`、`guardrail-check.json`、测试日志；若有 APK，附 `apk-attribution.json`、SHA256、签名指纹与设备/模拟器记录。

## 14. 待 V14 集成 SHA 后复测的项目

收到 V14 集成 SHA 后，在本对话中使用本报告第 4 节命令重跑，并重点补测：

- 夹具摘要与 V13 对比（pin/锁/构建链是否漂移）；
- 构建链 94 项与边界 31 项静态检查；
- Python 发布链测试（含本机未装 `zstd` 的补跑）、`gate.py pins`（完整历史环境）；
- Node 24 V13 联合回归和插件测试；
- V12 独立参考 5 次重复；
- 条件具备时：Flutter/Dart、Kotlin/JVM、Android SDK/NDK 构建、真实 APK 归因与小米 14 同 SHA 方案执行；
- 更新 `docs/research/v14-build/` 证据与摘要；不修改产品，不合并联合分支。
