# V20.1 黑名单与前台变更独立验收报告

固定提交：`f41959fea4b49da24f984f4b218720ab4ebe4d05`（`fix/v20.1-combined`）
验收分支：`qa/v20.1-policy`（独立工作树 `/workspace/v20/policy`）
上一轮 V20 基线：`4b134ef767213cacb4653da50a7cc73b0f93538f`（`fix/v20-combined`）
验收对象：SkydiveBridge、SkyNavigation.policy、BunnyPhoneHost、PhoneGate、无障碍窗口、截图与 OCR；以及 V20.1 的 `DuplexLink.envelope()/revoke()`、`Page` 入队/退休串行化、`OcrRead` 与手势完成 ack。

## 1. 结论

**验收结论：宿主独立验收通过；在固定提交的 V20.1 范围内未发现新的 P0/P1/P2 缺陷。**

- 上一轮 V20 的 5 项缺陷 D-01..D-05 在固定提交上逐项复核为已修复，详见第 6 节：
  - D-01 无障碍配置两套 XML 均补齐事件、交互窗口与手势能力；v34 保留截图能力。
  - D-02 手势完成通过 `DuplexAction` / `PhoneCompletion` / `SkydiveBridge` 确认暂停状态；原 `qa/v20-policy` 红测原样转绿。
  - D-03 真实 `envelope()` 携带 `SkyAccess.AVAILABLE.denial()` 的 `protected/blocked`；`revoke()` 只发最小撤销标志与 `session.closed/revoked`；Node 与 Dart 均按保护标志关闭。
  - D-04 OCR 改为 `OcrRead.Success/Failure`，失败/不可用拒绝整帧并清零像素；原红测转绿。
  - D-05 独立 Phone Use 已取消 `phoneSelect/phoneAllow` 与持久化白名单，目标由当前合规前台包与黑名单派生；仅在 `phoneUninstall` 保留旧键清理。
- 原 `qa/v20-policy`（`b0815698af9d6da470b671f566f0bfea6078327e`）测试按原样导出复跑：Node 行为 3/3、JVM 检查 7/7、JVM 红测 2/2；Node 契约 6/8，保留 2 项失败——前者是要求 `screen()` 直接输出保护字段的旧源码格式断言（V20.1 将该字段放入 `envelope()`），后者是已取消的独立 Phone Use 旧入口断言。两项均未修改旧断言，已分别由新的独立契约/行为测试覆盖。
- 本轮新增独立测试全部通过：JVM 12 + 2 项、Node 8 + 2 项、Dart 3 项断言；全部在允许目录内可独立执行。另有产品 Node 回归子集 89/89、产品 Dart 回归 1 项通过，仅作参考，不替代独立测试。
- 发现 5 项观察项（非阻塞，见第 8.1 节）：分屏未显式拒绝、遗留 `PhoneScope.matches` 辅助函数、全双工 target 跟随需产品确认、提前完成后定时回调空跑、非预览构建 `noBunnyOcr` 恒为 UNAVAILABLE 导致稀疏页读取 fail-closed。
- **未测边界**：未构建 APK、未连接手机、无 Android 运行时/真实无障碍事件/真实 ML Kit OCR/真实截图/手势/锁屏/系统撤权/真实应用启动；本轮未运行 Flutter widget 测试。宿主与替身通过不等于设备通过，详见第 9 节。

## 2. 固定基线与权限边界

- 仓库：`Wzdhehe/minimax-bot-android`；工作树 `/workspace/v20/policy`；分支 `qa/v20.1-policy`。
- 固定提交核对：`git rev-parse HEAD` = `f41959fea4b49da24f984f4b218720ab4ebe4d05`，提交标题 `Integrate V20.1 duplex safety and overlay acknowledgements [skip ci]`；已在固定提交上执行，不在旧版本上冒充复测。
- 仅新增以下两个目录，未修改产品源码、原测试、依赖锁、CI 或签名：
  - `docs/research/v20.1-policy/`
  - `dsh-go/tooling/bunny-reliability/v20.1-policy/`
- 工作树仅有两个允许目录的未跟踪文件；另有一个用于本地依赖的未跟踪软链 `dsh-go/tooling/mobile-runtime-bundle/node_modules`（指向 `/workspace/v20/node-deps/node_modules`），**未暂存、未提交**。仓库 `.gitignore` 规则为 `/dsh-go/tooling/mobile-runtime-bundle/node_modules/`（目录斜杠形式），因此 `git check-ignore` 对该软链不生效；本报告明确记录其不属于交付提交。
- 原 `qa/v20-policy`（`b0815698af9d6da470b671f566f0bfea6078327e`）只用于导出旧测试，未合并其产品代码；原 4 个测试文件 SHA256 与 `git show b0815698:path` 逐项一致（见 `evidence/baseline.txt`）。
- 黑名单制保持不变：未恢复 `phoneAllow`/`permitted` 白名单，产品不读取 `permitted`、也不写入白名单集合；仅 `BunnyPhoneHost.phoneUninstall` 清理旧键。`PhoneScope.matches` 仅作为旧契约/静态边界辅助保留（观察项 O-02）。
- 数据策略：全部应用名、标签、包名与令牌均为合成数据（`fixtures/synthetic-cases.json`）；仅使用本地 mock/替身与 `127.0.0.1` 回环；未使用真实账号、私人内容、付费服务、真实模型、手机或专用 `/workspace/repo`。

## 3. 环境与合成数据

环境证据：`docs/research/v20.1-policy/evidence/environment.txt`。

| 项目 | 值 |
| --- | --- |
| 宿主 | Debian GNU/Linux 12 (bookworm)，Linux cloud sandbox，无 Android 运行时/设备 |
| Node | v22.19.0 |
| JDK | OpenJDK 21.0.5 LTS（Zulu21.38+21-CA，`/workspace/.v18-tools/jdk/bin/java`） |
| Kotlin | kotlin-compiler-embeddable 2.1.21 + stdlib/reflect/script-runtime 2.1.21 |
| Dart | 3.14.4 stable（`/workspace/.tools/flutter/bin/cache/dart-sdk/bin/dart`） |
| Flutter | SDK 位于 `/workspace/.tools/flutter`；本轮未运行 Flutter widget 测试 |
| Android | 无 Android SDK/adb/gradle/emulator/设备；仅以 API 35 `android-all` stub jar 编译（不执行 Android 运行时） |
| JVM 依赖 | `json.jar`、`android-all.jar`、`junit.jar`、`hamcrest.jar`、`okhttp-4.12.0.jar`、`okio-jvm-3.6.0.jar`、`zxing-core-3.5.3.jar`、`flutter.jar`、`kotlin-stdlib-2.1.21.jar` |
| 网络 | 仅 V201FrameEngineTest 的本地 `127.0.0.1` RFC 6455 对端；其余无外部网络 |

合成数据文件：`dsh-go/tooling/bunny-reliability/v20.1-policy/fixtures/synthetic-cases.json`，仅包含：

- 应用：`demo.alpha`、`demo.beta`、`demo.gamma`（新装普通应用）、`demo.blocked`、`com.android.permissioncontroller`、`com.android.settings`、`io.github.ccch1mneyyy.dsh_app.bunny.preview`；
- 标签：普通标签（Search/Settings/Open/Continue）、敏感标签（`密码`、`123456`、`a@b.com`）、稀疏标签（仅 `Canvas`）、合成 OCR 行；
- 窗口：display 0，窗口 id 10 / 11 / 20；提交文本 `synthetic submit`、`SYNTHETIC-SECRET-PAYLOAD`。

Node 依赖说明：新 V20.1 Node 测试仅 import `bunny-duplex-bridge.mjs`、`bunny-duplex.mjs`、`bunny-navigation.mjs`、`bunny-phone.mjs`，不依赖 `re2js`；旧 `qa/v20-policy` 行为测试与产品 `test-bunny-skydive.mjs` 经 `bunny-skydive.mjs -> bunny-actions.mjs -> bunny-file-tools.mjs` 依赖 `re2js@2.11.0`。本环境在 `/workspace/v20/node-deps` 执行 `npm install --ignore-scripts --no-audit --no-fund re2js@2.11.0` 并以未跟踪软链暴露；未修改任何 `package.json`、锁文件或 `pubspec.lock`。干净克隆应先在 `dsh-go/tooling/mobile-runtime-bundle` 运行 `npm ci --ignore-scripts --no-audit --no-fund`（锁文件已固定 `re2js@2.11.0`）或提供同路径依赖。

## 4. 原 `qa/v20-policy` 测试原样复跑

### 4.1 导出与校验

- 原始提交：`b0815698af9d6da470b671f566f0bfea6078327e`。
- 导出命令：

```bash
mkdir -p /workspace/v20/old-qa
git archive b0815698af9d6da470b671f566f0bfea6078327e \
  dsh-go/tooling/bunny-reliability/v20-policy docs/research/v20-policy | tar -x -C /workspace/v20/old-qa
```

- 4 个测试文件 SHA256 与 `git show b0815698:path` 全部 MATCH（`evidence/baseline.txt`）：
  - `node/test-v20-behavior.mjs`：`f18cddc6b64fadf62c3e1de0db825e7d71ccde7f4d38b199956525c4931ebef6`
  - `node/test-v20-contracts.mjs`：`e7552374b03915aaf75b213ab76b52efe36bcff7ffaed20a9f705d2933649c79`
  - `jvm/V20PolicyChecksTest.kt`：`b6b3dd08b60528f536da136b18e5736eaf11f811b1dbc4b4716aa976ec19ce0c`
  - `jvm/V20PolicyRedTest.kt`：`12a2ca7a24876c051701eefb97488117a9f81c067a75996e9bf68fd71680a378`
- 复跑布局 `/workspace/v20/old-qa-run`：`dsh-go/app` 与 `dsh-go/tooling/android-node-probe` 软链到固定 V20.1 工作树对应目录；`dsh-go/tooling/bunny-reliability/v20-policy` 为未改动的旧测试；旧 JVM 测试以固定 V20.1 产品源（`noBunnyOcr`）编译到 `/workspace/v20/old-jvm-out`。所有旧断言零改动。

### 4.2 逐条结果

| 套件 | 旧文件 | 本次命令摘要 | 结果 | 处理 |
| --- | --- | --- | --- | --- |
| Node 行为 | `node/test-v20-behavior.mjs` | `node --test .../test-v20-behavior.mjs` | **3 tests / 3 pass / 0 fail**，exit 0 | 原样通过，证据 `evidence/old-qa-node-behavior.txt` |
| Node 契约 | `node/test-v20-contracts.mjs` | `node --test .../test-v20-contracts.mjs` | **8 tests / 6 pass / 2 fail**，exit 1 | 保留 2 个失败；旧断言不改；新独立测试替代覆盖，证据 `evidence/old-qa-node-contracts.txt` |
| JVM 检查 | `jvm/V20PolicyChecksTest.kt` | `JUnitCore ...V20PolicyChecksTest` | **OK (7 tests)**，exit 0 | 原样通过，证据 `evidence/old-qa-jvm-checks.txt` |
| JVM 红测 | `jvm/V20PolicyRedTest.kt` | `JUnitCore ...V20PolicyRedTest` | **OK (2 tests)**，exit 0 | 上一轮 V20 基线失败的两项（D-02、D-04）在 V20.1 原样转绿，证据 `evidence/old-qa-jvm-red.txt` |

精确复跑命令：

```bash
cd /workspace/v20/old-qa-run
node --test dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-behavior.mjs
node --test dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-contracts.mjs
source /workspace/v20/jvm_env.sh /workspace/v20/old-jvm-out
cd /workspace/v20/policy
$JAVA -Xmx2g -Dv20.repoRoot=/workspace/v20/old-qa-run -cp "$CP_RUN" org.junit.runner.JUnitCore io.github.ccch1mneyyy.dsh_app.bot.V20PolicyChecksTest
$JAVA -Xmx2g -Dv20.repoRoot=/workspace/v20/old-qa-run -cp "$CP_RUN" org.junit.runner.JUnitCore io.github.ccch1mneyyy.dsh_app.bot.V20PolicyRedTest
```

保留的 2 个旧 Node 失败（不是产品缺陷）：

1. `native Duplex screen envelope exposes protection fields consumed by Node`：旧测试要求 `DuplexLink.screen()` 源码直接包含 `protected`/`blocked`。V20.1 的设计是 `screen()` 保持 6 字段页面快照，保护字段由 `envelope()` 通过 `SkyAccess.AVAILABLE.denial()` 合并输出（`DuplexLink.kt:209-223`）。这是**旧源码格式断言失效**，不是真实协议缺失；新 `test-v201-contracts.mjs` 与 `test-v201-behavior.mjs` 已对真实 envelope 与 Node/Dart 消费者验证通过。
2. `legacy standalone Phone Use still has a reachable target configuration path`：旧测试要求 `BunnyPhoneHost` 仍有 `private fun permitted(...)` 等旧白名单实现，并断言生产 Dart 存在 `phoneSelect/phoneAllow` 调用。V20.1 已取消该独立入口（`BunnyPhoneHost.kt:37-76,196-208`；生产 Dart 无调用，设置页仅保留禁止列表）；这是**已取消产品行为**，保留旧失败并新增独立契约测试验证取消后的黑名单/前台派生语义。

## 5. 新增 V20.1 独立测试

所有新测试仅使用合成数据；JVM 测试加载真实产品策略/门禁/状态类与真实 `OmniEngine`，Android 服务/窗口/IO 用替身或 `Unsafe` 分配的空壳（不执行 Android 运行时）；随机/并发路径用 latch 强制交错，避免只复读既有通过数。

| 套件 | 文件 | 结果（固定提交） | 证据 |
| --- | --- | --- | --- |
| JVM 独立检查 | `jvm/V201PolicyChecksTest.kt` | **OK (12 tests)**，exit 0 | `evidence/independent-jvm.txt` |
| JVM 帧引擎 | `jvm/V201FrameEngineTest.kt` | **OK (2 tests)**，exit 0 | `evidence/independent-jvm.txt` |
| Node 独立行为 | `node/test-v201-behavior.mjs` | **8 tests / 8 pass**，exit 0 | `evidence/independent-node.txt` |
| Node 独立契约 | `node/test-v201-contracts.mjs` | **2 tests / 2 pass**，exit 0 | `evidence/independent-node.txt` |
| Dart 宿主测试 | `dart/test-v201-duplex-agent.dart` | **3 项边界断言通过**，exit 0 | `evidence/independent-dart.txt` |
| 产品 Node 回归子集 | `test-bunny-{duplex,skydive,phone}.mjs` | **89 tests / 89 pass**，exit 0 | `evidence/product-node.txt` |
| 产品 Dart 回归 | `test-bunny-duplex.dart` | 1 项打印通过，exit 0 | `evidence/product-dart.txt` |

精确命令（工作目录 `/workspace/v20/policy`）：

```bash
# 新 V20.1 独立测试（均 exit 0）
bash dsh-go/tooling/bunny-reliability/v20.1-policy/jvm/run-jvm.sh /workspace/v20/logs-jvm-check
bash dsh-go/tooling/bunny-reliability/v20.1-policy/node/run-node.sh
bash dsh-go/tooling/bunny-reliability/v20.1-policy/dart/run-dart.sh
node --test dsh-go/tooling/bunny-reliability/v20.1-policy/node/test-v201-behavior.mjs
node --test dsh-go/tooling/bunny-reliability/v20.1-policy/node/test-v201-contracts.mjs
/workspace/.tools/flutter/bin/cache/dart-sdk/bin/dart --enable-asserts dsh-go/tooling/bunny-reliability/v20.1-policy/dart/test-v201-duplex-agent.dart

# 产品回归子集（仅参考，不替代独立测试）
node --test dsh-go/tooling/android-node-probe/test-bunny-duplex.mjs dsh-go/tooling/android-node-probe/test-bunny-skydive.mjs dsh-go/tooling/android-node-probe/test-bunny-phone.mjs
/workspace/.tools/flutter/bin/cache/dart-sdk/bin/dart --enable-asserts dsh-go/tooling/android-node-probe/test-bunny-duplex.dart
```

`run-jvm.sh` 可通过环境变量覆盖 `V201_JAVA`、`V201_LIB`、`V201_FLUTTER_JAR`、`V201_ZXING_JAR`、`V201_KOTLINC_CP`、`V201_CP_COMPILE`；默认使用第 3 节列出的工具链与依赖。JVM 源集包含真实产品 `PhoneFlow.kt`、`SkydivePolicy.kt`、`NativePhonePolicy.kt`、`SkyNavigation.kt`、`SkydiveBridge.kt`、`DuplexLink.kt`、`DuplexState.kt`、`OmniEngine.kt`、`Duplex.kt`、`BunnyPhoneHost.kt`、`BunnyPhoneService.kt` 等，以及 `src/noBunnyOcr/.../PhoneOcr.kt`（不涉及真实 ML Kit）；测试另对 `bunnyOcr` 源做静态断言。

覆盖要点：

- `V201PolicyChecksTest` 12 项：
  - `blacklistAllowsFreshOrdinaryAppWithoutWhitelist`：黑名单制无预选；`PhoneScope.skydive` 空 blocked 接受新包、blocked/不支持/空包拒绝；`PackageClassification` 10,000 次同包只分类 1 次、失效后重分类、黑名单/禁用/空包先于缓存；`BunnyPhoneHost` 不读写 `permitted`，仅 1 处 `.remove("permitted")` 清理，无 `phoneAllow/phoneSelect/app` 旧偏好，`settings` 不暴露允许列表操作。
  - `foregroundCandidateIsShortAndNeverPersisted`：`PhoneForeground` 在 Bunny 内重复前台事件不续期，60,000 ms 到期清空；离开到不合规应用清空。
  - `pageIdentityRetireAndEnqueueAreFailClosed`：无预选/同包同窗幂等；同包换窗保留 targetId 但旧 window 证明失效；A→B→A 60 轮每次新 id、旧 page `accepts=false` 且 `enqueue` 不执行；运行时禁止/关闭立即 retire。
  - `pageEnqueueCompletionSerializesWithRetire`：用 latch 证明 `retire()` 等待进行中的 `enqueue` 回调，退休后 `enqueue` 恒 false。
  - `phoneGateExpiryHiddenChecksAndRevokeBeforeCapture`：审批重复/错误问题/错误会话/重放 index/前台变化均拒绝；30 s 审批过期与 60 s 会话过期为 0 步；`stop` 后旧 frame 单次有效且 capture 抛 `phone_stopped`、零 observe、labels 不投递；在 `observeFrame` 校验后中途 `stop` 时像素清零、迟到标签不投递；计划校验拒绝敏感/额外键。
  - `ocrRequiresSuccessfulRecognitionAndRejectsWholeFrame`：全部 `OcrRead.Failure`（BUSY/TIMEOUT/INTERRUPTED/UNAVAILABLE/FAILED）返回 null 拒绝整帧；只有 `OcrRead.Success` 可继续过滤；敏感 OCR 行拒绝整帧；旧无类型空列表在稀疏页也拒绝；对 `noBunnyOcr`、`bunnyOcr` 与 `BunnyPhoneService` 调用点做静态断言。
  - `skyNavigationPolicyChecksIdentityAndFailsClosed`：`SkyNavigation.permits` 检查 policy/session 身份、存活、包名格式与 `allowed`；`safe` 需要 `valid()` 与 `safeForResume`；未注册服务/空 policy fail-closed。
  - `skyDraftSubmitReceiptsAreGenerationAndCommandScoped`：`SkyDraft` 同编辑版本不可重复提交、迟到/旧 receipt 忽略、拒绝保留；静态核对 `SkydiveBridge/SkyWindow` 的 `commandId` 与 `accepted==true` 回执。
  - `envelopeDenialAndPauseAckStateBehaviour`：`SkyAccess.denial()` 字段与映射；旧 `screen()` 不含保护字段而真实 `envelope()` 合并 denial；`revoke()` 使用 denial、空 allowed、`session.closed/revoked` 且不含 labels/jpeg/bytes；`same()` 拒绝保护 stamp；`DuplexAction` 在手势完成时 ack 暂停、迟到回调不影响下一把 fence；`PhoneCompletion` 单次完成；`SkyPresentation` 未知/暂停不可恢复。
  - `nativeWindowIdentityAccessibilityAndIntegrationInvariants`：两套 XML 事件/flag/能力与 v34 截图差异；Manifest 服务组件/权限/默认禁用/exported/元数据；服务、宿主、桥、`DuplexLink`、`OmniEngine`、`Duplex`、`SkydivePolicy` 的关键守卫不变量；生产 Dart 无 `phoneSelect/phoneAllow`，UI 保留 `blockedTile`/`phoneBlock`。
  - `skyFenceHandoffActivationAndStaleCommands`：`SkyFence` handoff/activate 一次性、页面失效变 stale、busy 时返回 unknown 且不释放锁。
  - `sessionRestrictedRetiresPageAndNotifies`：`Session.restricted` 立即 retire 页面、拒绝入队、保留受限状态并通知 `onRevoked`；`AVAILABLE` 不会覆盖受限态。
- `V201FrameEngineTest` 2 项（真实 `OmniEngine` + 本地 `127.0.0.1` RFC 6455 对端）：
  - `revokeAfterValidationBeforeEnqueueDropsOldFrame`：帧已通过 `Frame.validate` 与 `claim()` 后，测试持页面监视器调用 `page.retire()`，使竞态在 `Page.enqueue` 入队前决出；断言引擎以 `scope_lost` 关闭、`units=0`、`sentJsonBytes` 不增加、对端只收到 `session.init`、没有 `input.append`、socket 关闭。
  - `freshFrameEnqueuesOnce`：未撤权新帧恰好入队 1 次并到达回环对端，`droppedFrames=0`。
- `test-v201-behavior.mjs` 8 项：导航`destination/arrived`拒绝自身/畸形/旧 targetId；敏感 `phoneQuestion` 拒绝；安全真实 envelope 转发 progress 并入队一次 `input.standalone_event`；`protected`/`blocked` 真实 envelope 回执（progress 与 answer 两条路径）关闭 bridge、busy=false 且旧 attempt 过期；duplex agent 在 `protected`/`blocked` stamp 下不审批/不执行/不发送；页面变化与 30 s 观察过期在审批前拒绝；目的地不在原生 `allowed` 列表时拒绝 `switch_app`。
- `test-v201-contracts.mjs` 2 项：真实 `SkyAccess.denial`/`envelope()`/`revoke()` 契约与 Node/Dart 消费保护标志；旧 `phoneSelect/phoneAllow` 入口消失但黑名单 `phoneBlock` 与 UI `blockedTile` 保留。
- `test-v201-duplex-agent.dart` 3 项：安全 envelope 只透传白名单字段且剥离音视频 raw 数据；`protected`/`blocked` 时立即 `emergencyStop` + `revoked`，不转发原载荷，迟到 poll 不再发 `answer`，后续 progress 直接 closed。

## 6. V20 上轮缺陷 D-01..D-05 复核（已修复）

| 上轮缺陷 | 严重度 | V20.1 修复位置 | 本轮独立验证 | 状态 |
| --- | --- | --- | --- | --- |
| D-01 无障碍 XML 缺少事件/能力 | P1 | `res/xml/bunny_phone.xml:3,5,6`；`res/xml-v34/bunny_phone.xml:3,5,6,7,8` | `V201PolicyChecksTest.nativeWindowIdentityAccessibilityAndIntegrationInvariants` 解析两套 XML 属性并核对 Manifest `30-37`；旧 `test-v20-contracts.mjs` 对应 4 项由红转绿 | **已修复（宿主/静态）** |
| D-02 手势完成未 ack 暂停 | P1 | `NativePhonePolicy.kt:47-55` `PhoneCompletion`；`DuplexLink.kt:565-606` `DuplexAction` 完成 ack；`SkydiveBridge.kt:317-327` | 旧 `V20PolicyRedTest.duplexGestureCompletionMustAcknowledgePendingPause` 原样通过；新 `envelopeDenialAndPauseAckStateBehaviour` 用真实 `SkyFence/SkyPresentation/DuplexAction/PhoneCompletion` 验证 pending 清除、迟到回调不误释放下一把 fence | **已修复（宿主，Android 手势未测）** |
| D-03 `screen()` 缺保护字段致 Node 撤销分支不可达 | P2 | `NativePhonePolicy.kt:57-60` `SkyAccess.denial()`；`DuplexLink.kt:218-223` `envelope()`、`:195-208` `revoke()`、`:228-232` `same()` | 新 `test-v201-contracts.mjs` 核对源码与真实保护载荷；`test-v201-behavior.mjs` 真实 envelope 的 `protected/blocked` 回执关闭 bridge 并过期 attempt；`test-v201-duplex-agent.dart` 验证 Dart 立即 emergencyStop/revoked | **已修复（宿主 Node/Dart + 静态）** |
| D-04 OCR 失败/不可用被视为无文本 | P2 | `PhoneOcrPolicy.kt:6-29` 的 `OcrRead`/`Failure -> null`；`BunnyPhoneService.kt:196-197,469-470,478-479`；`noBunnyOcr/PhoneOcr.kt:5`；`bunnyOcr/PhoneOcr.kt:18-46` | 旧 `V20PolicyRedTest.ocrTimeoutOrBusyMustNotBeAcceptedAsNoText` 原样通过；新 `ocrRequiresSuccessfulRecognitionAndRejectsWholeFrame` 遍历全部 Failure 并核对像素清零 | **已修复（宿主；真实 ML Kit 未测）** |
| D-05 独立 Phone Use 依赖已取消的允许列表入口 | P1/P2 | `BunnyPhoneHost.kt:35-49,67-76,196-208`；`NativePhonePolicy.kt:25-43` `PhoneForeground` | 新 `blacklistAllowsFreshOrdinaryAppWithoutWhitelist`、`foregroundCandidateIsShortAndNeverPersisted`、`test-v201-contracts.mjs`、`test-v201-behavior.mjs`（standalone event）与生产 Dart 静态检查 | **已修复（按 V20.1 取消旧入口的设计；产品确认见 O-03）** |

## 7. 场景核验矩阵

证据类别约定：
- **实测（宿主）**：在 Linux 宿主用固定提交的真实产品类/真实 Node/Dart 模块运行独立测试；Android 服务、窗口、IO 用替身/空壳，数据为合成数据。
- **替身**：使用 fake `PhoneSurface`、模拟窗口/页面/宿主或本地回环对端替代 Android 运行时。
- **静态**：仅源码/资源 XML/测试文本审读，未在 Android 运行时执行。
- **未测**：无 APK、无真机、无真实系统服务/ML Kit/截图/手势运行，不能据此宣称设备通过。

| 场景 | 结论 | 证据类别 | 核验内容与证据 |
| --- | --- | --- | --- |
| 无预选 | 策略与宿主通过；设置页无允许列表；设备未测 | 实测（宿主）+ 静态 + 未测 | `PhoneScope.skydive` 在空 blocked 下接受普通应用（`BunnyPhoneHost.kt:238-240`）；`blacklistAllowsFreshOrdinaryAppWithoutWhitelist` 通过；`BunnyPhoneHost` 不读写 `permitted`、无 `phoneAllow/phoneSelect`、`settings` 无允许列表操作；生产 Dart 无 `phoneSelect/phoneAllow`；UI 保留 `blockedTile/phoneBlock`（`bunny_phone.dart:220,290,357-368`）；真实安装/启动/窗口事件未测。 |
| 新装普通应用 | 宿主策略通过；设备未测 | 实测（宿主）+ 静态 + 未测 | 合成新包 `demo.gamma` 在空 blocked 下可成为目标（JVM `blacklistAllowsFreshOrdinaryAppWithoutWhitelist`）；Node `destination/arrived` 接受新包（`test-v201-behavior.mjs`）；`PackageClassification` 只缓存包分类，10,000 次调用实际分类 1 次，黑名单/禁用/空包先于缓存；真实 `supported()` 的 PackageManager/exported/启动意图（`BunnyPhoneHost.kt:79-88`）未执行。 |
| A→B→A | 策略/导航/旧证明失效宿主通过；设备未测 | 实测（宿主）+ 替身 + 未测 | JVM 60 轮 A→B→A 每次新 targetId，旧 page `accepts=false` 且 `enqueue` 不执行；Node `destination/arrived` 拒绝旧 targetId/错误 foreground，旧 observation 返回 stale；真实 Activity 切换未测。 |
| 同包换窗口 | 宿主通过；设备窗口事件未测 | 实测（宿主）+ 静态 + 未测 | `SkydivePolicy.kt:9-15,21-35`：同包只换 window 时保留 targetId、新 page、旧 window 证明 retire；`pageIdentityRetireAndEnqueueAreFailClosed` 验证旧证明 `accepts=false`/`enqueue` 拒绝；`DuplexLink.routedWindow`（`:328-345`）把帧绑定到页面与 generation；真实系统窗口 id 变化未测。 |
| 用户手动跳转 | 宿主策略/桥路径通过；设备未测 | 实测（宿主）+ 静态 + 未测 | `SkydiveBridge.foreground`（`:417-449`）按前台合规性映射 AVAILABLE/BLOCKED/PROTECTED 并切换 page；受限时 `Session.restricted`（`:345-350`）retire 页面、通知 `onRevoked`，`DuplexLink` 同步 `revoke()`（`:185-207`）；`sessionRestrictedRetiresPageAndNotifies` 与 Node 页面变化/过期观察测试通过；旧审批/旧 observation 在审批前拒绝；设备手动切换未测。 |
| 启动中间页 | 宿主规则通过；设备未测 | 实测（宿主）+ 静态 + 未测 | `SkydiveBridge.navigation.switchApp`（`:87-116`）检查目标组件/当前目标/来源 targetId/deadline，`finish` 要求 `target==destination && targetId!=sourceId`；`DuplexLink.navigate`（`:114-140`）要求 `permits/safe` 与未暂停；Node `destination/arrived` 与 `duplex agent refuses navigation destination absent from native allowed list` 通过；实际启动中间页/Activity 跳转未测。 |
| 应用运行时被禁止 | 策略/桥/Node/Dart 宿主通过；设备未测 | 实测（宿主）+ 静态 + 未测 | `BunnyPhoneHost.phoneBlock`（`:196-208`）更新 blocked、使分类失效、清 standalone、停当前批并刷新前台；`SkydiveBridge.foreground`（`:425`）映射 `SkyAccess.BLOCKED`；JVM 验证 `switch(..., false)` 立即清空 current/旧证明失效、`Session.restricted(BLOCKED)` 不再入队；Node 验证 `blocked` stamp 关闭 bridge 并阻止工具审批；Dart 验证立即 emergencyStop/revoked 并丢弃载荷；`revoke()` 仅发 `protected/blocked` 布尔、空 allowed 与 `session.closed/revoked`；设备端系统事件未测。 |
| 系统保护 | 策略与 OCR 敏感行宿主通过；设备未测 | 实测（宿主）+ 静态 + 未测 | `BunnyPhoneHost.supported`（`:79-88`）拒绝自身、`ProtectedPages.packages/settingsPackages`、非 exported、受保护组件及 `PhoneSafety.allowed`；`BunnyPhoneService.guard`（`:280-287`）拒绝受保护输入/viewId/hint/desc/text/paneTitle/WebView；`snapshot` 设置 `safeForImage`（静态）；JVM 遍历敏感 OCR 行拒绝整帧；真实系统受保护页面未测。 |
| 锁屏 | 仅静态；未测 | 静态 + 未测 | `BunnyPhoneService.unlocked`（`:276-279`）要求交互且非锁屏；`SkydiveBridge` 的 `valid()`（`:555-562`）与 `safeForResume`（服务 `:289-300`）检查 `isKeyguardLocked`；`ACTION_SCREEN_OFF` 广播停止（`BunnyPhoneService.kt:62-67`、`SkydiveBridge.kt:385-393,403`）；无宿主锁屏运行时测试，设备未测。 |
| 多窗口 | 策略轮换通过；分屏未显式拒绝（O-01）；设备未测 | 实测（宿主）+ 静态 + 未测 | 策略按 window 维护 page 身份（JVM 通过）；`DuplexLink.routedWindow` 绑定页面/版本；服务 `duplexGesture` 要求 `windows.single` 目标窗口并拒绝其他 display/空 bounds/上方重叠层/PiP（`BunnyPhoneService.kt:223-230,244-248`）；XML 声明 `typeWindowsChanged` 与 `flagRetrieveInteractiveWindows`；分屏可满足当前检查条件（O-01）；设备多窗口/分屏未测。 |
| 撤权 | 门禁/命令层宿主通过；系统级未测 | 实测（宿主）+ 静态 + 未测 | `PhoneGate` 30 s 审批过期、60 s 会话超时、错误问题/会话/index/重放、前台变化均零步骤拒绝（JVM）；`capture` 单次 frame token 与中途 stop 清像素/丢标签（JVM）；`DuplexLink.revoke` 最小载荷并 `fail(RESTRICTED)`；旧 attempt 过期（Node）；Dart 立即 emergencyStop/revoked 且迟到 poll 不发 answer；无障碍 XML 与 `setServiceInfo` 静态不变量通过；系统撤权/断连运行时未测。 |
| 悬浮窗内外权限边界 | 黑名单与前台派生通过；旧独立入口已取消；设备未测 | 实测（宿主）+ 静态 + 未测 | 悬浮窗：`BunnyPhoneHost.skyEligible`（`:37-38`）走 `PackageClassification.eligible` + blocked + supported，`target`（`:67-73`）从 `SkydiveBridge.page()?.app` 取目标并校验 `inScope`；独立模式：`PhoneForeground`（`:35,40-49`）只保留当前合规前台包，返回 Bunny 备忘最长 60 s 且不持久化，`target` 从 `standalone.app` 派生；两路径都要求 `inScope`（`:74-75`）与 `app !in blocked`；`phoneBlock` 同步清 standalone/停批/刷新前台；无 `phoneSelect/phoneAllow` 入口（契约/静态）；`PhoneScope.matches` 仅旧辅助（O-02）；真实悬浮窗切换/前台广播未测。 |
| 黑名单页面无读取、截图、OCR、动作、缓存复用 | 宿主策略/门禁/帧链与静态守卫通过；真实设备未测 | 实测（宿主）+ 替身 + 静态 + 未测 | **读取**：`SkydiveBridge.valid`（`:555-562`）校验 `inScope`/锁屏/root 包名+windowId，`DuplexLink.screen()` 先 `check(safe())` 且要求 root 包名匹配，`duplexWindow.capture` 先 `verify()` + `safeForImage`；**截图**：`duplexWindow.capture` 前后快照 labels/bounds 一致、失败 `bytes.fill(0)`（`:178-203`），`observeFrame` finally 清零（`:447-481`），JVM 在 `observeFrame` 内撤权验证像素清零且 labels 不投递，旧 JVM 检查 `ababSwitchDuringCaptureWipesPixelsAndDropsOcrLabels` 原样通过；**OCR**：`OcrRead.Failure -> null` 拒绝整帧，敏感行拒绝整帧（JVM 遍历），`noBunnyOcr`/`bunnyOcr` 映射静态核对；**动作**：`DuplexLink.gesture` 校验已保存 frame/命令/params/deadline/未暂停，`duplexGesture` 校验 `fresh()`、`snapshot.safeForImage`、窗口/PiP/遮挡层，`PhoneGate` step 校验 session/index/前台，计划拒绝敏感动作；**缓存复用**：`PackageClassification` 只缓存包分类、`PhoneForeground` 不持久化、`SkydivePolicy` A→B→A 新身份与 retirement、`Frame.claim()` 一次性/串行（`Duplex.kt:58-82`）、`OmniEngine` 验证后入队前撤权旧帧不入队（`V201FrameEngineTest`）、旧 observation/旧 frame 拒绝（Node/PhoneGate）；真实截图/OCR/手势/窗口未测。 |
| 过期动作及旧授权 | 宿主通过；设备定时/手势未测 | 实测（宿主）+ 静态 + 未测 | JVM：30 s 审批过期、60 s 会话过期、错误问题/会话/index/重放、前台变化均拒绝且 0 步；`SkyFence` handoff/activate 一次性、页面失效 stale、busy unknown；`SkyDraft` 迟到/旧回执忽略；`DuplexLink.gesture` 校验 `deadline`/`same(saved["frame"])`/`pendingUntil`；`DuplexLink.same()` 拒绝 `protected/blocked` stamp；Node 30 s 观察过期与页面变化在审批前拒绝；Dart 迟到 poll 不发 answer；设备真实定时器/手势完成未测。 |
| 无障碍配置与原生窗口身份（旧 `screen` 正则 / 旧 `phoneAllow` 断言） | 真实 envelope 与已取消入口验证通过；设备未测 | 实测（宿主）+ 静态 + 未测 | **(1) 旧 screen 正则**：旧 Node 契约失败保留（断言 `screen()` 直接含保护字段）；新 `V201PolicyChecksTest.envelopeDenialAndPauseAckStateBehaviour` 证明 `screen()` 不含该字段而真实 `envelope()` = `screen() + SkyAccess.AVAILABLE.denial()`，`same()` 拒绝保护 stamp，`revoke()` 最小载荷；新 Node/Dart 测试真实消费 `protected/blocked`；**(2) 旧 phoneAllow**：旧 Node 契约失败保留（要求旧 `permitted/phoneSelect/phoneAllow`）；新契约/行为/JVM 与生产 Dart 扫描证明旧入口已删除、黑名单 `phoneBlock` 与 `blockedTile` 保留、仅在卸载清理旧键；**无障碍**：两套 XML 事件（`typeWindowStateChanged|typeWindowsChanged|typeViewTextChanged|typeViewScrolled|typeWindowContentChanged`）、flags（`flagReportViewIds|flagRetrieveInteractiveWindows`）、`canPerformGestures=true`、`canRetrieveWindowContent=true`、`notificationTimeout=70`、`isAccessibilityTool=false`，v34 另含 `canTakeScreenshot=true`；Manifest `BunnyPhoneService` 默认 disabled、BIND 权限、元数据 `@xml/bunny_phone`（`AndroidManifest.xml:30-37`）；**窗口身份**：`SkydiveBridge.valid` 用 root 包名+windowId + `access.accepts`，服务 `snapshot`/`duplexWindow` 校验 window 身份与页面对象；真实系统无障碍广播/窗口身份未测。 |
| 强制校验后、发送前撤权（旧帧不入队） | 宿主回环实测通过 | 实测（宿主）+ 替身 + 静态 | `V201FrameEngineTest.revokeAfterValidationBeforeEnqueueDropsOldFrame` 使用真实 `OmniEngine`/`Frame`/`SkydivePolicy` 与本地 `127.0.0.1` RFC 6455 对端：帧通过 `Frame.validate` 与 `claim()` 后，测试持页面锁执行 `page.retire()` 让 retire 赢得 `Page.enqueue` 监视器，结果引擎 `scope_lost` 关闭、`units=0`、`sentJsonBytes` 不增、对端只收到 `session.init`、无 `input.append`；若未串行化该断言会看到入队字节而失败；`freshFrameEnqueuesOnce` 验证正常帧恰好入队一次；真实网络/Android 生命周期竞态未测。 |
| 黑名单制（不恢复白名单） | 通过 | 实测（宿主）+ 静态 | `BunnyPhoneHost` 无 `permitted` 读取/白名单写入（唯一 `.remove("permitted")` 在 `phoneUninstall` 清理旧键 `:176-179`）；无 `phoneAllow/phoneSelect` 调度；生产 Dart 无该调用；`phoneBlock` 仅维护 `blocked` 集合（`:196-208`）；旧白名单测试失败按预期保留。 |

## 8. 缺陷与观察项

### 8.1 缺陷

本轮在固定 V20.1 提交的独立测试中**未发现新的 P0/P1/P2 缺陷**；上轮 D-01..D-05 复核状态见第 6 节。以下为不阻塞验收的观察项与需产品确认事项。

### 8.2 观察项（非缺陷，需产品确认或设备复核）

- **O-01 分屏窗口未显式拒绝（注释与实现不一致）**
  - 位置：`BunnyPhoneService.kt:223-230,244-248`。
  - 现象：`:223` 注释写“Refuse split windows”，实际守卫仅检查 `target.displayId != 0`、bounds 非空、以及 `layer > target.layer` 的窗口是否与目标 bounds 相交；`windows.any` 另一处只额外拦截 PiP 与高于目标的相交层。并排分屏中的另一个应用窗口通常不满足“高于目标且与目标 bounds 相交”，因此不会被显式拒绝。坐标计算仅落在目标窗口 bounds 内，且窗口/PiP/遮挡检查仍生效，本次未发现直接越界读取或动作路径，但注释与实现不一致。
  - 严重度：观察项（非阻塞）；建议显式判断 split-screen（如 `ActivityManager.isInMultiWindowMode` 或窗口 bounds 特征）或修正注释，并补充设备分屏验证。
  - 复现：静态审读 `BunnyPhoneService.kt:223-230`；可在设备分屏下触发 `duplexGesture`（本轮未执行设备测试）。

- **O-02 遗留 `PhoneScope.matches` 辅助函数**
  - 位置：`BunnyPhoneHost.kt:238-245`（`matches` 在 `:243-244`）。
  - 现象：生产代码已无调用者，仅旧测试（`PhonePointerTest.kt:10-13`、`SkydivePolicyTest.kt:12`）与新检查引用；保留白名单语义的 helper 可能误导后续维护。
  - 严重度：观察项（非阻塞）；建议在后续清理或标注 deprecated，并更新旧测试引用。
  - 复现：`grep -rn "PhoneScope.matches" dsh-go --include='*.kt'`（产品仅定义处，无调用点）。

- **O-03 全双工允许页切换时 target 动态跟随**
  - 位置：`DuplexRuntime.kt:10-23`（`DuplexRequest.target/targetId` 动态读取 `access.current`）；`SkydivePolicyTest.kt:63-76` 明确断言此设计。
  - 现象：全双工会话在手动切到另一个允许普通应用时，`target` 跟随新页，旧审批由 `DuplexLink.pageChanged` 重置并重新走 frame 证明。这是文档化设计，非缺陷；但是否允许连续媒体流跨应用跟随需产品确认。
  - 严重度：观察项（需产品确认）；本次不判缺陷。
  - 复现：阅读 `DuplexRuntime.kt:21-23` 与 `SkydivePolicyTest.duplexRequestFollowsPageButNotOldCoordinates`。

- **O-04 提前完成后的定时回调空跑**
  - 位置：`SkydiveBridge.kt:106-113`（`switchApp` 提前完成后仍保留 `postDelayed` 到 deadline）；`BunnyPhoneService.kt:262-266`（手势完成后 duration+1500 ms 的 `postDelayed` 未移除，靠 `done` 守卫空跑）；`DuplexLink.kt:588-605`（5 s 兜底；完成路径由 `DuplexAction` 接收 `removeCallbacks`）。
  - 现象：回调具备幂等/已完成守卫，不会重放动作或错误释放锁，但会保留无意义定时任务直到触发；V20.1 文档已记录 `SkydiveBridge.kt:112` 与 `BunnyPhoneService.kt` 超时空跑。
  - 严重度：观察项（资源/整洁性，非阻塞）；建议后续在完成回调内显式 `removeCallbacks`。
  - 复现：静态阅读上述行；宿主测试未测量定时器占用。

- **O-05 非预览构建 `noBunnyOcr` 恒返回 UNAVAILABLE，稀疏页按失败关闭**
  - 位置：`dsh-go/app/android/app/build.gradle.kts:106-107,221`（非 `bunnyPreview` 使用 `src/noBunnyOcr/kotlin` 且不引入 ML Kit）；`src/noBunnyOcr/.../PhoneOcr.kt:5` 返回 `OcrRead.Failure.UNAVAILABLE`；`PhoneOcrPolicy.kt:15-18` 拒绝整帧。
  - 现象：这是 V20.1 的 fail-closed 安全行为（不再把 OCR 失败当无文本），但意味着非预览构建在少于 4 个有效标签的稀疏页面（画布/WebView 等）无法通过 OCR 补全并会拒绝截帧；节点标签 >=4 的普通页面不依赖 OCR，仍可走节点路径。
  - 严重度：观察项（安全上偏保守，产品能力限制）；建议产品确认非预览构建的可接受行为与用户提示。
  - 复现：静态核对上述路径；新 JVM `ocrRequiresSuccessfulRecognitionAndRejectsWholeFrame` 使用 `noBunnyOcr` 源验证失败映射与拒绝语义。

## 9. 未测范围与限制

- **未执行**：Gradle/APK 构建与安装、Android 真机/模拟器、系统无障碍服务绑定与真实窗口/事件派发、真实 ML Kit OCR、真实 `AccessibilityService.takeScreenshot`/`dispatchGesture`、真实锁屏/亮灭屏、真实系统多任务/分屏/PiP、真实应用安装/启动/中间页跳转、系统运行时撤权（关闭无障碍/杀进程/锁屏）、供应商模型/真实账号/付费服务。
- **替身边界**：JVM 测试中的 Android 服务/窗口/`PhoneSurface` 为 fake 或 `Unsafe` 分配空壳；`V201FrameEngineTest` 使用本地 `127.0.0.1` RFC 6455 对端；Node 测试的 host 为模拟宿主；Dart 测试为独立宿主脚本（不加载 Flutter engine）。Fake/宿主通过不能等同于设备通过。
- **未复跑全量**：仅运行第 4、5 节列出的原 QA 套件、新独立测试与 3 个产品 Node 文件 + 1 个产品 Dart 文件；未宣称 `docs/HANDOFF.md` 中的全仓/全量用例数字。Flutter widget 测试本轮未运行（`dsh-go/app/.dart_tool/package_config.json` 不存在；为避免改动 `pubspec.lock` 未执行 `pub get`）。
- **依赖与工作树副作用**：仅创建被忽略目录之外的未跟踪软链 `mobile-runtime-bundle/node_modules`（未提交）；临时日志/编译输出位于 `/workspace/v20/`（`logs/`、`old-qa/`、`old-qa-run/`、`old-jvm-out/`、`v201-jvm-out/`、`logs-jvm-check/`）。未修改任何产品文件、锁文件、CI 或签名。
- **环境记录**：见 `docs/research/v20.1-policy/evidence/environment.txt`；JVM 编译仅用于宿主测试，`noBunnyOcr` 之外的 `bunnyOcr` 仅做静态断言，未链接 ML Kit。

## 10. 新增文件、证据与复现入口

报告与证据（`docs/research/v20.1-policy/`）：

- `README.md`（本文件）
- `evidence/environment.txt`：宿主/工具链/依赖/数据策略
- `evidence/baseline.txt`：固定提交、旧 QA 提交/导出校验、复跑布局、结果摘要与写入范围
- `evidence/old-qa-node-behavior.txt`
- `evidence/old-qa-node-contracts.txt`（保留 2 个失败及原因；完整断言源码转储已省略）
- `evidence/old-qa-jvm-checks.txt`
- `evidence/old-qa-jvm-red.txt`
- `evidence/independent-jvm.txt`
- `evidence/independent-node.txt`
- `evidence/independent-dart.txt`
- `evidence/product-node.txt`
- `evidence/product-dart.txt`

独立测试资产（`dsh-go/tooling/bunny-reliability/v20.1-policy/`）：

- `fixtures/synthetic-cases.json`：合成应用/标签/窗口/令牌
- `jvm/run-jvm.sh`：编译真实产品源（`noBunnyOcr`）并运行两个 JUnit 类；可覆盖工具路径环境变量
- `jvm/V201PolicyChecksTest.kt`：12 项策略/门禁/OCR/状态/无障碍/入口检查
- `jvm/V201FrameEngineTest.kt`：2 项本地回环帧引擎撤权/单次入队测试
- `node/run-node.sh`：运行两个新 Node 测试文件（可传文件名覆盖）
- `node/test-v201-behavior.mjs`：8 项真实 Node 行为测试
- `node/test-v201-contracts.mjs`：2 项真实 envelope 与旧入口取消契约测试
- `dart/run-dart.sh`：运行 Dart 宿主边界测试
- `dart/test-v201-duplex-agent.dart`：3 项 Dart envelope/保护标志断言

提交范围：仅上述两个允许目录；提交信息带 `[skip ci]`；推送至个人分支 `qa/v20.1-policy`，不强推、不建 PR；推送后核对远端分支 SHA 与本地提交的 tree 一致性（如远端通过连接器写入导致提交 SHA 不同，以 tree 比对为准）。未暂存或提交 `mobile-runtime-bundle/node_modules` 软链。
