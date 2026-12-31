<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V20.2 02-ci 独立验收：正式签名工作流与控制脚本

- 仓库：`Wzdhehe/minimax-bot-android`（实测为 public）
- 固定基线：`fix/v20.2-combined @ afdcdae6df7b872ad50b36b1ad792d799f83bef6`（本地与 `git ls-remote` 一致）
- QA 分支：`qa/v20.2-02-ci`，独立工作树，未修改产品、旧断言、CI、签名脚本或仓库配置
- 快照时间：2027-01-01 03:02 CST（2026-12-31 19:02 UTC）
- 执行边界：未触发 Actions、未使用任何正式密钥或付费服务、未修改 GitHub 仓库设置/Secrets/Variables、未上传二进制或私密内容。测试临时密钥为 1 天有效的 RSA-2048 合成密钥，仅在临时目录生成并在退出时删除。
- 证据标签：**[实测]** 工具或公开 API 实际返回；**[合成]** 合成 APK/夹具/模拟；**[静态]** 源码或文档审查；**[阻塞]** 外部配置/环境缺失导致无法完成。

## 1. 结论摘要

**控制脚本本身未发现可绕过签名边界、证书校验或版本单调性检查的 P0 缺陷。** 但截至快照时间，正式出包所需的仓库保护、候选分支、默认分支工作流、审批环境、签名变量/密钥和 Node 归档保留全部未就绪，首次出包被阻塞；其中 Node artifact 将在约 17.3 小时后到期。

| 验收面 | 结论 | 证据等级 | 要点 |
|---|---|---|---|
| 受保护分支 | **阻塞** | 实测 + 静态 | `main` `protected=false`，`release/bunny` 404，rulesets=[]、main rules=[]；脚本要求两分支 `protected is true` 且 HEAD 精确匹配，但只检查布尔值，不检查保护规则强度 |
| 签名隔离 | **通过（静态 + 合成实测）** | 静态 + 合成 | build/verify 无 secrets；sign 仅检出 main 的 `.github/bunny-release`、不检出产品、`python3 -I`、清理环境、`/dev/shm`、umask 077、禁止 debug 日志、异常脱敏；真实工具合成签名 17/17 项通过 |
| 审批 | **阻塞（配置缺失）** | 实测 + 静态 | sign job 引用 `environment: bunny-production`，但仓库 Environments 总数为 0；脚本不验证 reviewer 配置，环境若被自动创建可无审批；`current()` 会在审批后复核分支 HEAD 与最新 run |
| 附件保留 | **策略符合设计；Node 归档保留阻塞** | 实测 + 静态 | unsigned 1 天、signed 30 天，缺失文件即失败；Node artifact 17911705972 未过期但 2027-01-02T12:19:32Z 到期，固定 Git blob 404 |
| 包名 | **受控但决策/配置阻塞** | 实测 + 静态 | verify 强制 APK 清单包名 == 仓库变量 `BUNNY_APPLICATION_ID`；当前固定提交在 `BUNNY_PREVIEW=true` 下硬编码 `.bunny.preview`；变量未设置或设成其他包名会 fail-closed |
| 递增版本 | **算法正确；floor 缺失阻塞** | 合成 + 静态 | `1_000_000_000 + run_number`，必须严格大于 `BUNNY_VERSION_FLOOR` 且 ≤ 2_100_000_000；重跑/重放被 `run_attempt == 1` 与并发组限制；floor 缺失会拒绝签名；`versionName` 未被脚本校验 |
| 证书策略 | **实现通过；正式证书配置阻塞** | 合成 + 实测 + 静态 | 拒绝旧 debug 指纹与 `CN=Android Debug`，p12 证书指纹必须等于环境变量，使用别名 `bunny-release`，启用 v1+v2+v3、禁用 v4，验证单 signer；环境/变量/Secrets 均未配置 |
| 本地测试/夹具 | **通过（合成范围）** | 实测 + 合成 | 控制脚本单测有无 Android 工具分别 9+1 skip / 10 全过；独立验包 21/21 过；本目录 harness 离线 34 PASS + 1 INFO、在线 34 PASS + 2 INFO + 1 BLOCKED；真实工具合成签名夹具 17/17 过 |
| 真实 Release 构建/签名/安装 | **未验证（阻塞）** | 阻塞 | 本环境无 Gradle/Flutter/R8、无真实产品 APK、无正式密钥；未触发远端工作流 |

## 2. 审查对象与基线

固定基线提交：`afdcdae6df7b872ad50b36b1ad792d799f83bef6`（`fix/v20.2-combined`）。

审查文件：

- `.github/workflows/bunny-release.yml`（135 行，workflow_dispatch 手动 ARM64 Release）
- `.github/bunny-release/release.py`（248 行，主控策略 `admit/current/verify/sign`）
- `.github/bunny-release/build.sh`、`staging.py`、`init-key.py`
- `.github/bunny-release/test_release.py`、`test_signing.py`
- `dsh-go/app/android/app/build.gradle.kts`（Release/unsigned/key.properties 接线）
- `dsh-go/app/android/app/src/main/kotlin/.../runtime/BotCodeAssets.kt`（Release asset 哈希门）
- `dsh-go/tooling/bunny-release/`（C 组独立验包器，作为对照与后续签后门）
- `docs/HANDOFF.md`、`docs/qa/v20.2-*.md`、`docs/bunny-v202-unsigned.patch`

## 3. 工作流与签名控制静态审查

### 3.1 触发、身份与权限

- **[静态] 触发**：仅 `workflow_dispatch`，输入 `commit` 必填字符串。`release.py` 在 admission 阶段先执行 `identity()` 校验：事件必须为 `workflow_dispatch`、attempt 必须为 1、仓库 id 必须为 `1442982636`、仓库名 `Wzdhehe/minimax-bot-android`、`GITHUB_REF=refs/heads/main`、`GITHUB_REF_PROTECTED=true`、`GITHUB_WORKFLOW_REF` 必须是该仓库 main 上的 `bunny-release.yml`；`GITHUB_SHA` 与 `TARGET` 必须是 40 位小写十六进制；包名必须匹配多段标识符正则。`.github/workflows/bunny-release.yml:23,96`、`.github/bunny-release/release.py:58-68`。
- **[静态] 权限**：workflow 级仅 `contents: read`、`actions: read`，无写权限、无 `gh release`/tag/发布步骤；所有 6 个 `uses:` 均钉死 40 位提交 SHA（`.github/workflows/bunny-release.yml:11-13,29,41,47,50,54,63,77,83,101,107,126`）。实测 6 个 action SHA 在上游仓库均可解析（HTTP 200），未逐一审计 action 源码。
- **[静态] 构建条件**：build job 额外限制 `github.repository_id == '1442982636' && github.ref == 'refs/heads/main' && github.ref_protected && github.run_attempt == 1`；sign job 的 job-level `if` 少了 `repository_id`，但 `release.py identity()` 仍强制校验仓库 id/仓库名/workflow_ref，单独运行 fork 无法通过。verify 依赖 build，sign 依赖 verify。

### 3.2 签名隔离（build / verify / sign 三阶段）

- **[静态] 构建机无签名密钥**：只有 sign job 引用 `secrets.*`，且只在 sign 步骤 env 中引用 `BUNNY_RELEASE_P12_BASE64`、`BUNNY_RELEASE_PASSWORD`；build/verify 无 `environment`、无 secrets 引用（`.github/workflows/bunny-release.yml:118-125`）。build 机 `build.sh` 强制 `key.properties` 不存在、传 `bunnyUnsignedRelease=true`、Gradle 在 unsigned 模式下要求 `bunnyPreview && bunnyRelease` 且拒绝 `key.properties`（包括 symlink 检查 `NOFOLLOW_LINKS`），并把 release `signingConfig` 设为 null（`build.gradle.kts:47-54,190-199`）。
- **[静态] 签名机只信任 main 控制面**：sign job 只 `actions/checkout` main 的 `github.sha`，`sparse-checkout: .github/bunny-release`，`persist-credentials: false`，不检出产品提交、不执行 Gradle/Flutter/cache（`.github/workflows/bunny-release.yml:101-106`）；策略以 `python3 -I "$POLICY/release.py"` 启动（隔离模式），`release.py` 仅导入标准库（AST 检查通过），不导入产品模块（`.github/bunny-release/release.py:1-13,218-237`）。
- **[静态/合成] 密钥最小暴露**：`sign()` 拒绝 `RUNNER_DEBUG=1`；只从 `needs.verify.outputs.digest` 接收并校验 incoming APK 摘要；p12 写入 `/dev/shm` 的 `TemporaryDirectory`，进程 umask 077；子进程 `keytool`/`openssl`/`apksigner`/`zipalign` 使用仅含 `PATH/HOME/JAVA_HOME` 的 clean env，密码只通过子进程环境变量 `BUNNY_PASS` 传递，不作为命令行参数或文件内容；stderr/stdout 捕获或丢弃，异常统一输出固定文案，不打印工具错误（`.github/bunny-release/release.py:175-210,240-248`）。
- **[合成实测] 真实工具夹具**：见第 5 节；生成物目录权限 0700、文件 0600，密码/p12 base64 不出现在 stdout/stderr/BUILD-INFO/SHA256SUMS，`/dev/shm` 无残留 `release.p12`，真实 `apksigner verify` 单 signer 且 v1/v2/v3 均为 true，`zipalign -c -P 16 4` 通过。
- **[静态] 残余硬化点**：verify/sign job 没有 `actions/setup-java` 与 `android-actions/setup-android`，依赖 runner 预装 JDK/SDK，并在 job 运行时用 `sdkmanager` 下载 `build-tools;36.0.0`（build job 则固定了 `17.0.17+10` 和 `24.22.2`）；签名工具链版本会随 runner 镜像或 Google 仓库漂移，属于供应链硬化项而非已证实缺陷（`.github/workflows/bunny-release.yml:50-57,92,115`）。
- **[静态] 验证深度**：工作流内置 `verify` 检查 required 文件非空、无 debug Dart/错误 ABI/签名或密钥条目、APK 摘要、`libnode.so` 固定哈希、`zipalign -c -P 16 4`、清单包名/versionCode/debuggable/testOnly/allowBackup、三个隔离服务和 BunnyPhoneService 默认禁用。它**不检查** `versionName`、`extractNativeLibs=false`、权限集合、`resources.arsc`/STORE 特性、ELF 16 KiB 对齐、Ubuntu 资产哈希、runtime manifest 哈希、OCR 资产哈希和 DEX 功能标记；这些由 `dsh-go/tooling/bunny-release/verify_release.py` 负责，但该工具未接入本工作流，模板占位符仍未替换（`HANDOFF.md` 明确要求签后另行执行）。

### 3.3 审批、并发与重放

- **[静态/实测] 审批门**：sign job 设置 `environment: bunny-production`（`.github/workflows/bunny-release.yml:94-98`），审批发生在 sign job 任何步骤执行之前；审批后第一个业务步骤重新执行 `release.py current`，校验 main 与 release/bunny 两个分支的 `protected` 与 HEAD、以及该 workflow 在 main 上最新一次 `workflow_dispatch` run 的 id/run_number 必须是本次运行（`.github/bunny-release/release.py:76-84`）。
- **[静态] 并发/重放**：`concurrency.group=bunny-production-signing`、`cancel-in-progress=false` 串行化工作流；`run_attempt==1` 拒绝 Re-run；`identity()` 校验 run attempt；若等待审批期间有新派发，本 run 不再是最新 run，`current()` 拒绝。
- **[实测/阻塞] 审批配置完全缺失**：公开 API `GET /repos/.../environments` 返回 `total_count: 0`，没有 `bunny-production`，也就没有 Required reviewers、Deployment branches、环境变量或环境 Secrets。文档要求指定分支仅允许 main、无标签、Required reviewers、禁止自审和管理员绕过（`docs/qa/v20.2-release-ci.md:11`）。**脚本不会检查环境是否存在 reviewer/分支规则**；GitHub 在引用不存在的环境时可能自动创建无保护环境，因此必须先完成环境配置再接入 Secrets 或启用工作流。
- **[静态] TOCTOU 残余**：`current()` 在 sign 步骤之前执行；若在签署步骤进行中仓库分支前移或有新派发入队，签署步骤不会再次复核。由于签署内容已绑定 verify 输出的内容摘要，产物本身仍是已核验提交的 APK，但严格满足“任一分支前移或另有派发须重新派发”存在秒级窗口。另 `PACKAGE_ID` 仅在 verify 时与清单比对，sign 写入 `BUILD-INFO.json` 的 package 取自 sign 时 env；若管理员在 verify 与 sign 之间改仓库变量，回执包名可能与 APK 清单不一致（需要管理员权限，概率低）。

### 3.4 附件保留

- **[静态] 工作流设计**：unsigned artifact 名称 `unsigned-<run_id>-<run_attempt>`，文件 `${{ runner.temp }}/unsigned.apk`，`compression-level: 0`、`if-no-files-found: error`、`retention-days: 1`；signed artifact 名称 `Bunny-ARM64-Release-<run_number>-<commit>`，包含 `signed/*.apk`、`BUILD-INFO.json`、`SHA256SUMS.txt`，`retention-days: 30`（`.github/workflows/bunny-release.yml:63-69,126-135`）。无 tag/GitHub Release 步骤。
- **[静态] 审批窗口与过期**：unsigned 附件只保留 1 天；如果审批等待超过 1 天，sign job 的 `download-artifact` 会失败并要求重新派发（run_number 会递增，不破坏版本单调性）。文档要求审批前完成，属于已设计的 fail-closed 行为。
- **[实测] 公开仓库可见性**：仓库 `private=false, visibility=public`；`docs/qa/v20.2-release-ci.md:75` 明确公开仓库有读取权限的登录用户可能下载 Actions 附件，若需保密必须改用私有仓库或私有制品系统。本轮未上传任何附件。
- **[实测/阻塞] Node 归档保留**：`GET /actions/artifacts/17911705972` 显示名称 `node-full-icu-arm64-candidate`、大小 `43375866`、`expired=false`、创建 `2026-12-26T12:19:33Z`、到期 `2027-01-02T12:19:32Z`（约 17.3 小时后；北京时间 2027-01-02 20:19:32）。`GET /git/blobs/fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b` 返回 404，说明固定 blob 尚未保留到本仓库。workflow 的 `fetch_node` 只接受该 artifact id 或固定 blob id `fdc0fc...`，无任意 URL/生产 run 输入（`.github/bunny-release/release.py:87-97`）。artifact 过期且未配置 blob/其他后端时 admission 必然失败。
- **[实测] 当前无正式附件/Release**：`GET /actions/workflows/bunny-release.yml/runs` 404（main 无该工作流），`GET /releases` 仅历史预发布 `bunny-preview-20261226-678a2f631fc3-51950515210-1`。

### 3.5 包名与递增版本

- **[实测/静态] 包名**：`release.py verify` 用 `apkanalyzer manifest print` 取合并清单，要求 `package == BUNNY_APPLICATION_ID` 且无 split（`.github/bunny-release/release.py:100-105,145-151`）。固定提交的 `build.gradle.kts:98` 在 `BUNNY_PREVIEW=true`（`build.sh:33` 固定传入）时硬编码 `io.github.ccch1mneyyy.dsh_app.bunny.preview`。因此：
  - 不配置 `BUNNY_APPLICATION_ID`：`identity()` 直接拒绝，admission 失败；
  - 配置成其他包名（例如 `.mbot`）：build 仍产出 `.bunny.preview`，verify 包名不匹配拒绝，fail-closed；
  - 配置成 `.bunny.preview`：可通过校验，但这是历史 Debug Preview 使用的包名，历史签名私钥不可恢复（文档已确认），正式新证书无法覆盖安装，首次迁移必须卸载旧包并可能丢失未导出数据（`docs/qa/v20.2-release-ci.md:79-83`）。
- **[实测/静态] 递增版本**：`version()` 接受 `run_number` 为无前导零正整数（≤10 位），计算 `code = 1_000_000_000 + run_number`，要求 `floor < code <= 2_100_000_000`；floor 必须为 `0` 或正整数（`.github/bunny-release/release.py:50-55`）。sign 再次计算并必须等于 identity 返回的 code（line 177）。首跑 run_number=1 → `versionCode=1000000001`；按文档 `.bunny.preview` 有历史已发放版本 12262100，可设 floor 为 `12262100`；若新包名无安装史可设 `0`；两者均小于 1000000001。floor 缺失（空串）或等于/大于当前 code 都会拒绝签名。
- **[静态] 版本策略边界**：`run_attempt==1` 禁用 Re-run、concurrency 不取消、失败允许跳号，均保证同一 workflow 内 run_number 单调；但删除/重建/改名 workflow 会重置 run_number。文档写“迁移工作流时若计数重置，先审查并提高基数”，而 `release.py` 的基数 `1_000_000_000` 是硬编码，没有“基数”变量；届时必须改控制脚本并重新审查，不能只改设置。每次发放后必须手动提高 `BUNNY_VERSION_FLOOR`，否则重置后可能回滚。
- **[静态] versionName 未受控**：`manifest()` 只校验 `versionCode`/`versionCodeMajor`，不校验 `versionName`；`BUILD-INFO.json` 也不含 versionName；`pubspec.yaml:23` 仍为 `version=1.0.9+1`，`build.sh:32-33` 传 `--build-number` 但不传 `--build-name`，所以首包 versionName 仍为 `1.0.9`，与历史 Debug Preview 同名（versionCode/签名不同）。独立 C 验包模板期望 `versionName=1.0.9`；如需新的正式版本名，必须在候选产品提交中修改并重新验包（不在本 QA 范围）。

### 3.6 证书策略

- **[静态/合成实测]**：
  - `credentials()` 要求 `CERT_SHA256` 为 64 位小写十六进制且不等于历史 Debug 证书指纹 `1cfa9bf0...`；密码 ≥24 个可打印 ASCII 且首尾无空白；`STORE_B64` 长度 1..49151 且严格 Base64 解码（`.github/bunny-release/release.py:154-165`）。
  - `sign()` 用 `keytool -exportcert` 从 p12 导出 der，要求其 SHA-256 等于 `CERT_SHA256`（不匹配即 `store certificate mismatch`）；`openssl x509 -subject` 小写后包含 `android debug` 即拒绝；签名固定别名 `bunny-release`、PKCS12，启用 v1/v2/v3、关闭 v4（`.github/bunny-release/release.py:183-199`）。
  - 签名后 `apksigner verify --min-sdk-version 23 --verbose --print-certs` 必须成功、仅一个 signer 且指纹等于 `CERT_SHA256`、v1/v2/v3 均 true；随后 `zipalign -c -P 16 4` 复核（line 200-204,168-172）。合成夹具验证了错误指纹、debug subject、旧指纹、缺失/回滚 floor、debug 调试、坏 Base64 脱敏、缺 store 全部被拒绝（17/17）。
  - `init-key.py` 要求本地 TTY、非 CI/cloud 环境变量、绝对新目录且不在任何 git checkout 内、密码交互输入 ≥24、umask 077、RSA-4096、SHA256withRSA、15000 天、别名 `bunny-release`；只输出公开证书 DER 指纹，不打印/上传 p12（`.github/bunny-release/init-key.py:1-40`）。非 TTY 调用实测被拒绝且不创建目录。
- **[静态] 边界**：sign 时未额外强制证书 RSA 位数/有效期，完全依赖 `init-key.py` 默认值与环境维护者；轮换证书需要同时更新 `bunny-production` 的 `BUNNY_CERT_SHA256` 与 p12 secret，属于受环境管理员权限控制的可信操作。未发现绕过指纹匹配或方案检查的路径。

### 3.7 build.sh / staging.py 接线

- **[静态] 无签名构建**：`build.sh` 从 `product` 目录执行，先核对 `git rev-parse HEAD == TARGET`、无 `key.properties`、Gradle 存在 `bunnyUnsignedRelease`；注入 `ORG_GRADLE_PROJECT_bunnySingleArm64=true`、`bunnyArm64Release=true`、`bunnyUnsignedRelease=true`、`bunnyUbuntuMode=required`、`bunnyUbuntuBundle=.../mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a`；跑 `gate.py pins`、`staging.py inputs`（校验 Node 外层/内层归档与 SQLite 摘要）、装 Android/NDK/Flutter 依赖、`assemble.py`、`gate.py prepare/verify`、`flutter build apk --release --no-pub --target-platform android-arm64 --flavor arm64 --build-number "$CODE" --dart-define=BUNNY_PREVIEW=true`，最后 `verify_bundle.py` 与 `staging.py <apk>`，复核 HEAD 后写到 `$RUNNER_TEMP/unsigned.apk` 并输出 digest。Gradle 侧在 `bunnyRelease` 时仅启用 `arm64Release`、开启 R8、关闭 debuggable/JNI debuggable、保持资源收缩关闭（`build.gradle.kts:47-65,214-217,190-207`）。
- **[静态] 变更一致性**：`BotCodeAssets.kt` 已把 preview Release 的准入从“必须 debuggable”改为“BuildConfig 必须为 release/arm64 且 product-manifest 哈希匹配”，解决了旧报告 R-04 阻断；sourceSet 清单/资源/assets 已挂到 `release`（`build.gradle.kts:139`），解决 R-01/R-02。旧风险文档 R-01..R-05 描述针对旧基线，`HANDOFF.md` 已说明联合候选完成接线，不应直接当成本轮现状。
- **[静态] 文档漂移**：`docs/qa/v20.2-release-ci.md:95` 仍建议 `git apply --check docs/bunny-v202-unsigned.patch`；在联合分支上补丁已按等价/更强逻辑合入，正向与反向 `--check` 都不适用（实测 exit 1），`HANDOFF.md` 也写了“无需再次应用”。这是文档陈旧，不是产品缺陷。
- **[阻塞/未验证]**：上述 Gradle/Flutter/staging 全链路未实际执行：本环境无 Flutter 3.50.3、无完整 Android SDK/NDK、无产品暂存输入，且禁止触发远端 Actions。

## 4. 远端仓库实际状态（公开 API 实测）

快照写入 `docs/research/v20.2-02-ci/evidence/ci-controls-check.json`，关键结果：

| 项目 | 实测值 | 判定 |
|---|---|---|
| repo visibility | `public`，default_branch `main` | 注意附件可被公开读者下载，禁止上传敏感内容/二进制 |
| main | HEAD `e32fbd7383cd9bdc268aa7df2ec9150e8bc4e48e`，`protected=false` | **阻塞**：`github.ref_protected` 为 false；`current()` 拒绝 |
| rulesets / main rules | `[]` / `[]` | **阻塞**：无任何真实分支规则 |
| release/bunny | HTTP 404 | **阻塞**：候选分支不存在，无法作为受保护构建源 |
| environments | `total_count=0` | **阻塞**：`bunny-production` 及 reviewer/secrets/vars 不存在 |
| main 上的 bunny-release.yml | HTTP 404；workflows 列表 11 个无该工作流 | **阻塞**：手动 dispatch 按钮不可用，控制脚本不在默认分支 |
| main 上的 .github/bunny-release | HTTP 404 | **阻塞**：控制脚本尚未进入受审查的 main |
| Node artifact 17911705972 | 大小 43375866，未过期，创建 2026-12-26T12:19:33Z，到期 2027-01-02T12:19:32Z | **紧迫**：约 17.3 小时后过期 |
| 固定 Node blob fdc0fc... | HTTP 404 | **阻塞**：未保留，过期后将无法 admission |
| bunny-release workflow runs | HTTP 404（无运行记录） | 从未触发过正式工作流 |

未使用认证凭据，因此无法通过 API 读取仓库/环境级 Variables 与 Secrets 的名称或值；环境总数为 0 已足以说明环境级配置不可能存在。按 `docs/qa/v20.2-release-ci.md` 的配置清单，首次出包前必须在主控侧确认并补齐这些设置（见第 6 节）。

## 5. 本地测试与临时签名夹具

所有测试均在当前工作树执行，未写产品文件；原始输出见 `evidence/local-tests.txt`。

| 命令/对象 | 结果 | 说明 |
|---|---|---|
| `.github/bunny-release` unittest（无 Android 工具） | **9 通过，1 跳过** | `test_signing.py` 因缺 `FIXTURE_BUILD_TOOLS` 跳过；总耗时 0.115s |
| `.github/bunny-release` unittest（带真实 Android build-tools 36 + platform 36 + JDK17） | **10/10 通过（合成）** | 包含 `test_single_use_fixture`：生成临时 RSA-2048/1 天 p12 与 manifest-only 合成 APK，真实 `keytool/aapt2/zipalign/apksigner` 完成签前后校验，`sha256sum -c` OK，耗时约 10.3s |
| `dsh-go/tooling/bunny-release` unittest | **21/21 通过** | 独立 Release 验包器与源码审计测试，均基于合成 APK/夹具；耗时约 14s |
| `bash -n .github/bunny-release/build.sh` | **通过** | 无语法错误 |
| 旧补丁 `docs/bunny-v202-unsigned.patch` | 正向/反向 `git apply --check` 均 exit 1 | 联合分支已按等价方式实现，符合 HANDOFF“无需再次应用”；文档命令陈旧 |
| 本目录 `check_ci_controls.py` 离线 | **34 PASS + 1 INFO** | 静态工作流/隔离/证书/身份/版本/清单/载荷/init-key 断言；INFO 记录 versionName 未被校验 |
| 本目录 `check_ci_controls.py --live` | **34 PASS + 2 INFO + 1 BLOCKED** | 公开 API 快照；7 项 first-release blockers |
| 本目录 `signing_fixture_probe.py`（真实工具） | **17/17 PASS** | 直接调用 `release.py sign` CLI：正例生成 3 个产物、BUILD-INFO 字段/摘要正确、目录 0700/文件 0600、无密码/p12 base64 泄露、`/dev/shm` 无残留、真实 `apksigner verify --min-sdk-version 23` 单 signer 且 v1/v2/v3 true、`zipalign` 通过；8 个负例（错证书指纹、Android Debug 主题、旧 debug 指纹、缺失 floor、相等 floor、RUNNER_DEBUG=1、坏 base64 + 标记密码、缺 store）全部拒绝且无 traceback/机密回显 |

夹具工具来源与校验（仅下载到临时目录，未提交二进制）：Google 官方 `build-tools_r36_linux.zip`（SHA-256 `5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b`）与 `platform-36_r02.zip`（SHA-256 `37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e`）；JDK 为环境已有 Temurin `17.0.21.1`，OpenSSL `3.0.22`。合成夹具仅证明控制脚本与真实 Android 工具交互逻辑，不代表真实产品 APK 通过。

未验证：真实 Gradle/Flutter Release 构建、R8/ProGuard、产品暂存/OCR/Ubuntu 资产、真实 Release APK 验包、签名环境审批实际执行、设备安装/覆盖升级/启动/性能、GitHub Actions 实际调度与 Node artifact 下载。

## 6. 首次出包缺失设置清单

| 序号 | 位置 | 缺失/当前状态（实测或文档） | 首次出包要求 | 缺失后果 |
|---|---|---|---|---|
| 1 | main 分支保护/规则 | 实测 `protected=false`，rulesets=[] | 限制直接推送、禁止强推/删除、要求可信人员审查（至少覆盖 `.github/workflows`、`.github/bunny-release`、构建脚本/Gradle/锁文件），尽量禁止管理员绕过 | `github.ref_protected=false`，build/sign job 被跳过；`current()` 因 `protected is True` 失败 |
| 2 | release/bunny | 实测 404 不存在 | 创建受保护分支（指向已审查候选提交，如 `afdcdae6` 或后续修复提交），应用真实保护规则 | `current()` 请求分支 404；无候选构建源 |
| 3 | main 上的 workflow 与 `.github/bunny-release` | 实测均 404，workflows 无该工作流 | 通过审查合入 `bunny-release.yml` 与 `.github/bunny-release/` 到默认分支 main | main 上没有 workflow_dispatch 入口，无法手动触发；sign 只信任 main 控制面 |
| 4 | 环境 `bunny-production` | 实测 environments total_count=0 | 创建 Environment；Deployment branches and tags 选 main（不含标签）；Required reviewers；若套餐支持则禁止自审和管理员绕过；先配置环境再加密钥 | 无审批门（环境可被自动创建为无保护）；无法存放环境级 vars/secrets |
| 5 | Repository variable `BUNNY_APPLICATION_ID` | 未认证 API 不可读；文档交接未记录已设置；公开状态未见配置 | 设为固定提交实际输出的包名 `io.github.ccch1mneyyy.dsh_app.bunny.preview`（若不接受此 Preview 包名，需先走产品改动确定新永久包名，本 QA 不改产品） | admission `identity()` 拒绝“missing or invalid BUNNY_APPLICATION_ID”；设成其他包名会在 verify 包名比对失败 |
| 6 | Repository variable `BUNNY_NODE_BLOB_ID` + Node 归档保留 | 固定 blob 404；artifact 17911705972 将于 2027-01-02T12:19:32Z 过期（约 17.3h） | 在过期前下载原始外层 ZIP（长度 43375866、SHA-256 `3046c7d7...`、`git hash-object` 应为 `fdc0fc...`），按批准方式长期保留；若允许在公开仓库保留非私密二进制，将其作为普通 Git blob 存入独立长期保留分支并设置该变量；若不允许，现有 workflow 没有私有制品库后端，必须先完成受控后端接入（不能仅靠本地副本） | 未设置且 artifact 过期后 `fetch_node` 失败，admission 拒绝；当前 blob 不存在 |
| 7 | bunny-production variable `BUNNY_CERT_SHA256` | 环境不存在，必然未配置 | 填写正式证书 DER 的 64 位小写 SHA-256（无冒号），不得使用历史 Debug 指纹 `1cfa9bf0...` | `credentials()` 拒绝“missing or invalid release fingerprint” |
| 8 | bunny-production variable `BUNNY_VERSION_FLOOR` | 环境不存在，必然未配置 | 填写已发放最大 versionCode；沿用 `.bunny.preview` 且仅有历史 12262100 时填 `12262100`；全新包名无安装史填 `0`。以后每次发放后必须提高 | `version()` 拒绝“invalid version counter or floor”；首跑通过后 code=1000000001 |
| 9 | bunny-production secret `BUNNY_RELEASE_P12_BASE64` | 环境不存在，必然未配置 | 持有人离线用 `init-key.py` 生成 RSA-4096/15000 天 PKCS#12 并至少两份离线备份，将完整 p12 无换行 Base64 写入环境 secret（<49152 字符） | `credentials()` 拒绝“missing or oversized signing store” |
| 10 | bunny-production secret `BUNNY_RELEASE_PASSWORD` | 环境不存在，必然未配置 | 与环境 9 同密码，≥24 个可打印 ASCII，首尾无空白；只放环境 secret，不建同名仓库/组织 secret | `credentials()` 拒绝“missing or invalid password” |
| 11 | 首次出包后的独立验包（建议阻断发布） | C 组模板仍含 `REPLACE_WITH_64_HEX_RELEASE_CERT_SHA256`、`sha256=null`、`maxBytes=null`，且工作流未调用 `verify-release-ci.sh` | 用真实证书指纹/包名/版本/预算填写独立 expectations，并在签名后对最终 APK 执行独立验包与真机验收（文档与 HANDOFF 明确要求另行执行） | 不阻塞工作流签名，但不满足完整 Release 验包契约，不应直接分发 |

> 说明：仓库级 Variables 与环境级 Variables/Secrets 的读取需要认证；本验收按约束未使用或请求任何凭据，因此未直接读取其值。上表除 5/6 标注不可读外，其余均由公开 API（分支/规则/环境/内容 404）或文档配置清单与当前基线推导；首次出包前请主控在设置页逐项复核。

## 7. 最短安全路径（建议执行顺序）

0. **立刻处理 Node 归档（时间最紧）**：在 2027-01-02 12:19:32 UTC 前从 Actions 下载 artifact 17911705972 原 ZIP，核对大小/SHA-256/blob id；留存离线副本并按批准策略完成长期保留。若不允许在公开仓库保存该非私密二进制，则当前 `release.py` 只支持同仓库 Git blob 或原 artifact，必须暂停出包并先完成受控只读制品后端接入与审查。
1. **先确定包名与版本决策**：最短路径是沿用固定提交实际输出的 `io.github.ccch1mneyyy.dsh_app.bunny.preview`、接受 Preview 命名与首次需卸载旧 Debug 包（先导出可迁移数据）；若必须使用新永久 applicationId，需先在候选产品分支改 `build.gradle.kts`/相关包名门控并重新验证，不能只改仓库变量。同时确认首包 versionName（当前 1.0.9）是否满足发布命名；如需变更走产品提交。
2. **合并控制面并建立保护**：通过受审查 PR 把 `.github/workflows/bunny-release.yml` 与 `.github/bunny-release/` 合入 main；从核准候选提交创建 `release/bunny`；为 main 与 release/bunny 配置真实保护规则（禁止直接推送/强推/删除、要求审查、限制绕过），确认 API 不再只是 `protected` 布尔而是实际规则生效。
3. **先配置审批环境，再放密钥**：创建 `bunny-production`，部署分支仅 main（无标签）、配置 Required reviewers、禁止自审与管理员绕过（若套餐不支持则按文档暂停接入密钥）。确认环境在 Actions 使用前已有保护规则，避免自动创建无保护环境。
4. **离线初始化正式密钥并配置变量/Secrets**：持有人在受信任离线 Linux/macOS 运行 `.github/bunny-release/init-key.py`，记录公开证书 SHA-256，完成至少两份异地离线加密备份与密码托管；在 `bunny-production` 设置 `BUNNY_CERT_SHA256`、`BUNNY_VERSION_FLOOR`、`BUNNY_RELEASE_P12_BASE64`、`BUNNY_RELEASE_PASSWORD`；在仓库设置 `BUNNY_APPLICATION_ID` 与 `BUNNY_NODE_BLOB_ID`（如采用 blob）。不要把私钥/密码/base64 贴进聊天、Issue、代码或日志。
5. **准备签后独立验包期望**：复制并替换 `dsh-go/tooling/bunny-release/release-expectations.template.json` 中的占位符（真实 `signerSha256`、包名、versionCode/versionName、`maxBytes`；首次真实构建后可固定 signed APK `sha256` 或通过 `--expected-sha256` 传入），作为分发前独立门。
6. **手动派发与审批**：Actions → Bunny ARM64 Release → Run workflow（main 分支，commit 填 release/bunny 当前 HEAD 完整 40 位 SHA）。等待 build/verify 成功；审批人检查 run summary 中的 candidate SHA、包名、versionCode、APK digest 与受保护 main 控制提交，再批准 `bunny-production`。审批后 sign 会再次校验双 HEAD 与最新 run。
7. **下载、复核、发放与演练**：收到 signed artifact 后执行 `sha256sum -c SHA256SUMS.txt`、`apksigner verify --min-sdk-version 23 --verbose --print-certs`、核对 BUILD-INFO 的 commit/controller/package/versionCode/证书指纹；再运行独立 `verify-release-ci.sh` 与真实设备验收。首次用两个不同提交的正式构建验证同包名、同证书、递增 versionCode 与数据保留覆盖安装（签名不同不能覆盖旧 Debug 包，必须先处理旧安装迁移）。每次发放后归档回执并立即提高 `BUNNY_VERSION_FLOOR`；不要删除/重建 workflow 来“重置”。

## 8. 发现与改进建议

- **P0（阻塞，实测）**：第 4/6 节全部缺失配置与 Node 归档到期风险。控制脚本 fail-closed，因此不会带缺失密钥/错误包名出包，但当前也无法出包；需主控按第 7 节完成。
- **P1（审批/保护依赖外部配置，静态）**：`release.py current()` 只检查分支 `protected is True`，不检查 require reviews、禁止强推/删除、管理员绕过；审批仅靠 environment 配置。建议配置后由主控复核环境 reviewers/分支规则截图或 API，并将环境创建纳入受控变更；不要在未保护环境前添加 secrets。
- **P1（验包覆盖差异，静态）**：内置 `release.py verify` 覆盖签名前基础不变量，但不等价于 C 组完整 Release 验包（versionName、权限、`extractNativeLibs`、原生库 STORE/ELF 16KiB、Ubuntu/runtime/OCR 哈希、功能标记均未在 workflow 内）。在签后独立验包接入前，不能把 workflow 绿色等同于完整 Release 验收通过。建议后续把 `verify-release-ci.sh` 作为签后单独受控步骤，或补充工作流验证项（需变更控制脚本并重新审查）。
- **P2（工具链固定，静态）**：verify/sign 未固定 JDK/Android cmdline-tools，并在签名 job 运行时下载 build-tools；建议像 build job 一样在 verify/sign 使用 `actions/setup-java` 固定版本，并考虑对 Android build-tools 版本/来源做校验或预装固定，减少签名工具漂移面。
- **P2（版本命名与基数，静态）**：`versionName` 不被控制脚本校验且当前与历史 Debug 同名 `1.0.9`，建议发布决策后固定到期望文件/工作流检查；`1_000_000_000` 基数硬编码，文档中“提高基数”无配置入口，若未来迁移 workflow 名称需改脚本并重新审查。
- **P3（残余 TOCTOU/回执字段，静态）**：审批后 `current()` 与 sign 步骤之间仍有短暂窗口；建议在签名完成后/上传前再核对双 HEAD 与最新 run，并把 verify 阶段确定的包名/版本号通过输出传给 sign 生成回执，避免管理员中途改 variable 造成回执与 APK 清单不一致。
- **P3（文档漂移，静态）**：`docs/qa/v20.2-release-ci.md` 仍包含已合入补丁的 `git apply --check` 命令和旧基线风险描述；`docs/qa/v20.2-release-risks.md` 中部分 P0 已由联合候选修复。建议后续更新文档命令指向 HANDOFF 现状，避免执行者误以为需要重新打补丁。

## 9. 复现证据与命令

证据文件：

- `docs/research/v20.2-02-ci/evidence/ci-controls-check.json`：静态/合成检查 34 PASS+1 INFO 与公开 API 快照、7 项首次出包阻塞。
- `docs/research/v20.2-02-ci/evidence/signing-fixture-probe.json`：真实 Android 工具合成签名夹具 17/17 PASS 明细。
- `docs/research/v20.2-02-ci/evidence/local-tests.txt`：现有测试、bash 语法、补丁检查实际输出。

复现命令（在仓库根目录）：

```bash
# 1) 静态 + 合成策略检查；--live 只做公开 GitHub GET 快照
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/check_ci_controls.py
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/check_ci_controls.py --live \
  --out docs/research/v20.2-02-ci/evidence/ci-controls-check.json

# 2) 现有控制脚本单测（无 Android 工具时会跳过签名夹具）
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover -s .github/bunny-release -p 'test_*.py' -v

# 3) 如需真实工具合成签名夹具（使用可信来源的 Android build-tools 与 android.jar）
PATH=/path/to/jdk/bin:$PATH \
FIXTURE_BUILD_TOOLS=/path/to/android-sdk/build-tools/36.0.0 \
FIXTURE_ANDROID_JAR=/path/to/android-sdk/platforms/android-36/android.jar \
TMPDIR=/path/to/empty-temp \
python3 -B -m unittest discover -s .github/bunny-release -p 'test_*.py' -v

PATH=/path/to/jdk/bin:$PATH \
FIXTURE_BUILD_TOOLS=/path/to/android-sdk/build-tools/36.0.0 \
FIXTURE_ANDROID_JAR=/path/to/android-sdk/platforms/android-36/android.jar \
TMPDIR=/path/to/empty-temp \
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/signing_fixture_probe.py \
  --out docs/research/v20.2-02-ci/evidence/signing-fixture-probe.json

# 4) 独立 Release 验包器测试
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover \
  -s dsh-go/tooling/bunny-release -p 'test_*.py' -v
```

边界声明：以上所有 PASS 仅代表固定基线上的静态检查、合成策略测试与合成签名夹具；真实 Release APK 构建、正式签名、GitHub Actions 实际运行、小米 14 安装/升级/性能均未验证，且当前被首次出包缺失设置阻塞。
