# V20 普通模式与全双工连续性独立验收（MCode 02）

- 仓库：`Wzdhehe/minimax-bot-android`（私有）
- 固定提交：`4b134ef767213cacb4653da50a7cc73b0f93538f`（`fix/v20-combined`）
- 验收分支：`qa/v20-continuity`，独立工作树 `D:\mbotapp-qa-v20-continuity`
- 采集环境：Windows 10.0.26300 x64 / pwsh 7.7.1 / Node v24.14.0 / OpenJDK 17.0.10 / kotlinc 2.1.21 / Flutter 3.47.9 / Dart 3.13.7
- 约束：未修改产品、原测试、依赖锁、CI、签名；未连接手机、未用真实账号/私人内容/付费服务；仅新增 `docs/research/v20-continuity/` 与 `dsh-go/tooling/bunny-reliability/v20-continuity/`。

## 1. 结论摘要

| 项目 | 结果 | 证据性质 |
| --- | --- | --- |
| 基线重跑（固定提交 4b134ef） | Node 54/54；Dart 5 文件 18 项全过；原 Kotlin navigation replay 通过 | 宿主机实测（原测试，仅作基线） |
| 独立 Node 连续性测试 | 11/11 通过（`t01` 6 项 + `t02` 5 项） | 宿主机实测：真实 `bunny-skydive.mjs` / `bunny-duplex.mjs` + 独立合成 host |
| 独立 Kotlin 连续性测试 | 21/21 通过 | 宿主机 JVM 实测：真实 `DuplexLink/SkyFence/SkydivePolicy/SkyPresentation/SkyNavigation/OmniEngine` + 独立替身 |
| 独立 Dart 控制器测试 | 4/4 通过 | `flutter test` 实测：真实 `BunnySkydiveController` / `BunnyDuplex` + 假 call/native |
| 红测（窄竞态） | 失败（预期），复现 `sent=1` | 宿主机 JVM 实测 + 强制交错替身；非真机复现 |
| 截图遇切换 | 会终止连接（`capture_failed` / `capture_denied` / `scope_lost` → `DuplexPhase.ERROR`） | 引擎/监听器动态实测 + 真实服务静态追踪；真实 `BunnyPhoneService` 未在宿主机执行 |
| 真机 / ART / 功耗 | 未测 | 无设备，无真机功耗数据 |

未发现“有效任务丢失、返回复用旧 targetId、未确认结果被重放、审批/切换重复执行”等主路径缺陷；发现 1 个窄竞态缺陷（DEF-01，P2）、2 个性能/行为观察（OBS-01、OBS-02）和 1 个轻微资源观察（OBS-03）。

## 2. 验收方法与证据分层

1. 基线：从固定提交建独立工作树 `qa/v20-continuity`，先重跑原测试确认环境可用；基线只用于对照，不作为新增独立验收结论。
2. 独立测试：不修改产品，独立编写合成数据与替身，直接导入/编译产品模块，断言安全与连续性属性。失败场景也作为可执行红测保留。
3. 证据分层（本报告每项结论均标注）：
   - **宿主机实测（真实产品模块 + 替身 I/O）**：Node / Dart / Kotlin 独立测试、JVM 微基准。
   - **本地模拟/强制交错**：红测通过回调强制安排“切换发生在 frame.current() 之后、入队之前”，不代表真机调度时序。
   - **静态追踪**：真实 `BunnyPhoneService`、`SkydiveBridge.Session`、`DuplexPanel` 等未整体编译到宿主机测试；行号级追踪用于说明真实 Android 路径。
   - **未测**：真机无障碍事件流、`PhoneScreenshot`、`PackageManager`、真实 WebSocket/断网、ART 性能、实际功耗。
4. 替身边界：
   - Kotlin 侧 `SkydiveBridge.Session` / `FakePhoneService` / `TestPolicy` / `DuplexService.Ticket` / `FakeSocket` / `EngineMedia` 是独立替身镜像，不是真实 Android 类；但 `SkyFence`、`SkydivePolicy`、`SkyPresentation`、`SkyNavigation`、`DuplexLink`、`OmniEngine`、`AudioUnits` 是真实产品源码。
   - 红测中的 `IllegalStateException("window_changed")` 仅用于替代真实 `PhoneStop`，验证 `OmniEngine.sample` 的 `catch (Exception)` 分支；`PhoneStop` 定义见 `PhoneFlow.kt:8-11`。
   - Node 使用真实 `createSkydive` / `createDuplex`，不建真实网络；Dart 使用真实控制器，注入假 `call/native/settings/navigation`。

## 3. 固定基线与独立测试命令

环境变量（本机 D 盘工具链；日志中的个人目录已脱敏）：`JAVA_HOME` 指向 JDK 17；`PUB_CACHE=D:\android-setup\pub-cache`；`DSH_TEST_FONT_DIR=D:\toolchains\test-fonts`；临时产物在 `D:\android-setup\tmp`。

### 3.1 基线（4b134ef，原测试）

```powershell
# Node 基线：54/54
Set-Location D:\mbotapp-qa-v20-continuity\dsh-go\tooling\android-node-probe
node --test --test-force-exit --test-timeout=15000 test-bunny-skydive.mjs test-bunny-duplex.mjs

# Dart 基线：5 文件 18 项通过（在 dsh-go\app 下，加 --no-pub 避免改动 pubspec.lock）
Set-Location D:\mbotapp-qa-v20-continuity\dsh-go\app
flutter.bat test --no-pub -r compact --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_v20_navigation_test.dart test/bots/bunny_duplex_test.dart test/bots/bunny_skydive_scope_test.dart test/bots/bunny_phone_test.dart test/bots/bunny_overlay_test.dart

# Kotlin 基线：原 test-bunny-navigation-jvm.sh 在 Windows 的 ':' classpath 参数下不可直接用；
# 用等价 Windows 安全脚本重跑同一组原夹具与产品文件
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\kotlin\run-baseline-navigation.ps1
```

证据：`evidence/baseline-node.log`（54 pass）、`evidence/baseline-dart.log`（+18 All tests passed）、`evidence/baseline-kotlin.log`（Kotlin replay passed）。

### 3.2 独立测试（新增，不依赖原测试通过数）

```powershell
$env:JAVA_HOME = '<jdk-17>'   # 仅宿主机命令环境，不写入脚本/日志

# Node：真实 bunny-skydive.mjs / bunny-duplex.mjs + 独立合成 host（11 项）
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\node\run-tests.ps1

# Kotlin：真实 SkyFence/SkydivePolicy/SkyPresentation/SkyNavigation/DuplexLink/DuplexState/OmniEngine/AudioUnits（21 项）
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\kotlin\run-tests.ps1 -Mode tests
# 红测（预期 exit 1）
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\kotlin\run-tests.ps1 -Mode red
# JVM 微基准
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\kotlin\run-tests.ps1 -Mode perf

# Dart：真实 BunnySkydiveController + BunnyDuplex（4 项）
& D:\mbotapp-qa-v20-continuity\dsh-go\tooling\bunny-reliability\v20-continuity\dart\run-tests.ps1
```

等价直接命令：Node 为 `cd dsh-go\tooling\android-node-probe; node --test --test-force-exit --test-timeout=15000 ..\bunny-reliability\v20-continuity\node\t01-skydive-continuity.test.mjs ..\bunny-reliability\v20-continuity\node\t02-duplex-continuity.test.mjs`；Dart 为在 `dsh-go\app` 执行 `flutter test --no-pub -r expanded ..\tooling\bunny-reliability\v20-continuity\dart\v20_continuity_test.dart`；Kotlin 脚本内部用 `java -cp kotlin-compiler.jar org.jetbrains.kotlin.cli.jvm.K2JVMCompiler` 编译（避开 `kotlinc.bat` 对 classpath 分号的拆分），并把独立假 `android.os` 时钟放在 jar 最前。

证据：`evidence/node-independent.log`、`evidence/kotlin-tests.log`、`evidence/kotlin-red.log`、`evidence/kotlin-perf.log`、`evidence/dart-continuity.log`、`evidence/environment.txt`。

## 4. 独立测试覆盖矩阵（9 类场景）

| 场景 | Node（真实控制器） | Kotlin（真实链接/引擎/策略） | Dart（真实控制器） |
| --- | --- | --- | --- |
| 首次执行锁 | t01 首切：未观察/未批准/设备忙/重复命令不执行；t02 switch_app 独占并消耗观察 | execution lock、approval、host gate；第一执行中第二命令 stale/重复失败 | —（Dart 侧重前台同步；见连续切换） |
| 连续切换 | t01 连续手动 foreground；t01 切回旧应用新 targetId | 连续 A→B→C→A targetId 轮换、旧快照拒绝；SkydivePolicy 同包换窗保 id / 返回换新 id | foregroundChanged 新鲜目标同步、旧 targetId 事件丢弃 |
| 拒绝 | t01 拒绝/无能力/非法目标；t02 denied | 无批准/nextRun 不符/host busy/非法包/同包/越界时长全部 stale 且无副作用；launch 异常 unknown | 旧审批在目标变化后 target_changed 关闭且不执行 skySwitch |
| 同名包错误 | t01 同包请求 invalid_action + 非法规格无副作用 | 同包/非法包/错误落地包 evil.app → unknown、无 arrival、暂停、无重试；同包换窗身份规则 | — |
| 超时 | t01 超时与晚回执 | navigate 到期 unknown、单回复；迟到 foreground 不产生第二回复、不重放 | — |
| 回执迟到 | t01 晚回执；t02 stale/unknown/重复 receipt | 超时后迟到完成忽略；重复 handoff 惰性；页面/目标变化后 tool 结果为 “Screen changed. Observe again.” | — |
| 切换中暂停 | t01 pause 挂起切换；t02 pause 等回执、unknown/pause_resume 门 | pause 忙时 unknown、fence pause 返回 false；resume 需新 render/观察；skyCapabilities 暂停拒绝 | resume 必须先 fresh target + foreground sync；观察失败关闭且不提交 resume |
| 未知结果 | t02 未知结果需本地确认、stop_unknown 锁确认 | 忙 fence handoff unknown 并暂停、late activate 拒绝；异常/错误到达包 unknown | — |
| 断流重连 | t02 可恢复断流最多重连 2 次、unknown 映射、恢复重观察、不重放；不可恢复/无目标/暂停无目标直接关闭 | OmniEngine 终态：disconnected/timeout/context_exhausted → listener RECOVERING；scope_lost/capture_failed/capture_denied → ERROR | Duplex agent 轮询失败只关闭一次，answer 不重复、emergencyStop 一次 |

补充行为属性：
- **有效任务保留**：Node t01/t02 验证切换/拒绝/暂停/重连后 goal/instruction/constraints/pending/unknown 保留；Kotlin 验证切换流程不重置 session/fence 身份；Dart 验证 resume 使用同一 run 并只提交新目标观察。
- **返回需重新观察**：Node t01/t02 验证返回旧应用必须新 targetId 且 mustObserve；Kotlin 验证同包换窗保留 targetId、离开再返回新 UUID、resume 前需新 render；Dart 验证 resume 先取新 target 并 foreground sync，失败不提交。
- **未确认不重放**：Node t01/t02、Kotlin timeout/unknown/duplicate/stale tool、Dart stale approval 均验证无第二次 navigation/execute、无重复回复。
- **不用旧帧填充**：主路径下真实 `duplexWindow` 的 `Frame.current` 绑定 page 对象；Kotlin 引擎测试验证 proof=false→scope_lost、proof 抛异常→capture_failed、capture=null→capture_denied，均不发送旧帧并关闭 socket/media；**但存在 DEF-01 窄竞态**，见下。

## 5. 追踪链路与关键实现证据

1. **Android 前台事件**：`BunnyPhoneService.onAccessibilityEvent`（`BunnyPhoneService.kt:82-89`）对 `TYPE_WINDOW_STATE_CHANGED` / `TYPE_WINDOWS_CHANGED` 调 `refreshForeground`（76-80）→ `SkydiveBridge.foreground`（`SkydiveBridge.kt:271-273`）→ `Session.foreground`（384-415）。`Session.foreground` 第 387 行每次先调 `BunnyPhoneHost.skyEligible`（`BunnyPhoneHost.kt:36-37`），再做 `SkydivePolicy.switch`（`SkydivePolicy.kt:15-25`，第 19 行才做同 app/window 去重）；切换成功才 `page++`、失效旧页/动作、暂停或通知 `arrival`，普通模式再发 `foregroundChanged`（`SkydiveBridge.kt:407-409`）。`SkydiveGate`（`SkyState.kt:166-271`）用 `render/activate/handoff/pause/resume` 锁定单次执行。
2. **Dart foregroundChanged**：`bunny_skydive.dart:26-32` 注册通道；`event` 的 `foregroundChanged`（295-302）先 `_serial++`、清 presses；`ready!=true` 直接忽略（原生暂停负责撤销）；`_target()`（156-177）校验 ready/session/run/revision/targetId/pageId/app，并要求 `skyCapabilities` 可用；若返回 targetId 与事件不一致则忽略；否则 `_request('foreground', snapshot)` 同步观察。捕获异常时 `foregroundChanged` 返回 false、不关闭也不重放（367-369）。独立 Dart 测试覆盖 ready=false、过期 targetId、新鲜同步、瞬时失败保留会话、旧审批 target_changed 关闭。
3. **普通 skySwitch / navigate**：Dart `_commit`（210-283）先取 fresh target，targetId 不一致抛 `target_changed`；pageId 变化走 `reobserve`；`check` 仅 admitted 一次；`skySwitch` 结果非匹配一律按 `unknown` 提交（242-243）。Node `bunny-skydive.mjs` 的 `check`（334-353）在 destination offer 上等待 device 并只允许一次 checked；`commit`（197-251）在 `stopped` 后校验 destination 到达、旧 target 未 retired、目标/页面匹配，成功后 retiredTargets.add 旧 targetId、进入 observing/mustObserve；`foreground`（295-314）在真实切应用时退休旧 targetId、切换目标/页面并清计划，同 targetId+page 为 no-op。Android `DuplexLink.ordinary`（`DuplexLink.kt:64-90`）复核 policy/session/profile/matches/ready/samePage/safe、时长 1..30000、dest≠当前、offered destination、permits、host busy；`handoff` 后 `activate`，`navigate`（106-125）检查 targetId≠source、目标/页面/截止时间/safe，超时定时器 121 行，`finish` 幂等，迟到回调被忽略；`arrival` 用 proof 再验证。Kotlin 独立测试覆盖首次锁、第二命令、连续切换、拒绝、错误包、异常、超时/迟到、暂停与未知 handoff。
4. **全双工**：Node `bunny-duplex.mjs` 的 `dispatch`（230-247）在 `paused/confirmation/job/control/reading` 门控后消耗一次性 `view`；`execute`（186-229）对 batch 逐项复核 frame/expiry/authorization，switch_app 成功必须 `arrived` 且新 targetId，随后退休旧 targetId；`disconnect`（107-123）只对 `timeout/context_exhausted/network_lost` 进入 frozen 并最多重连 2 次，设置 `unknown` 与 `confirmation` 锁；`connect`（81-106）恢复时先 fresh observe，不一致则置 confirmation；`confirm`（125-131）只能本地在新观察后解除。Android `DuplexLink.OmniPort`：`open` 226-262 移除 browser、无导航 policy 时移除 mobile_batch 的 switch_app；`routedWindow` 271-283；`listener.state` 291-303 仅对 timeout/context_exhausted/disconnected 走 RECOVERING 并发 `session.closed`，其余终态 `fail()`→ERROR；`tool` 304-317 若 targetId/page 变化返回 “Screen changed. Observe again.”；`OmniEngine` 采样 235-257、入队 259-296、关闭 312-333。Dart `BunnyDuplex`（`bunny_duplex_agent.dart`）轮询失败即关闭会话、answer 仅提交一次、事件类型白名单；独立 Dart 测试验证断开只关闭一次且 answer 不重复。
5. **截图遇切换（核实结论：会终止连接）**：
   - 真实服务 `BunnyPhoneService.duplexWindow`（120-165）的 `capture` 在截图前后均调用 `verify()`（135、143、154），`verify` 检查 `SkydiveBridge.page() === epoch && valid()`；窗口/应用切换会让 page 对象变化，`ensurePhone`（`PhoneFlow.kt:8-11`）抛 `PhoneStop`（`Exception` 子类）。`snapshot` 内部也会校验 page/window/app（271、289）。
   - 在 `OmniEngine.sample`（235-257）：`media.capture` 返回 null → `stop("capture_denied")`；捕获抛出（`PhoneStop` 等）→ `catch (Exception)` → `stop("capture_failed")`；`append` 第 275 行 `frame.current()` 返回 false → `stop("scope_lost")`（同页但标签/布局变化走此路径）；若 `current()` 抛异常 → 外层 `sample` catch → `capture_failed`；第 278 行 `media.valid()` false → `scope_lost`。`stop` 置 CLOSED、取消 socket、关闭 media。
   - `DuplexLink.listener.state`（291-303）把 `capture_failed/capture_denied/scope_lost` 归为终止错误：`fail()` → `req.phase(DuplexPhase.ERROR)`；`DuplexControls.state`（`DuplexState.kt:166-172`）遇 ERROR 立即 `close()` 关闭 port，`DuplexPanel.onPhase`（`DuplexPanel.kt:187-196`）关闭面板并 `owner.pause()`。只有 `disconnected/timeout/context_exhausted` 才发 `session.closed` 并进入 RECOVERING。
   - 宿主机证据：Kotlin 测试 “capture path sends frame then switch proof stops next frame”（第二帧 proof=false → scope_lost、socket cancel、无第二帧发送）、“proof exception during capture stops with capture_failed”、“null capture stops with capture_denied”、“listener maps capture_failed/capture_denied/scope_lost to ERROR”。真实 `BunnyPhoneService` 未编译执行，仅静态追踪。
   - 撤回初判：验收早期曾静态怀疑“同包换窗口后旧帧仍可被接受”；核对真实 `duplexWindow` 中 `Frame.current/verify` 绑定 `SkydiveBridge.page() === epoch` 后撤回该判断——同包换窗会产生新 Page 对象，旧帧 proof 会抛 `PhoneStop` 并终止连接。现仅保留 DEF-01 的 275→288 窄竞态。
6. **高频窗口事件与空闲功耗**：见第 7 节。

## 6. 缺陷与观察

### DEF-01（P2，中；窄竞态）`OmniEngine.append` 最终入队复检未绑定帧范围，旧帧可在切换后入队

- 位置：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/duplex/engine/OmniEngine.kt:259-296`（第 275 行 `frame.current()`、第 278 行 `media.valid()`、第 288 行 `send(packet)`）；关联 `DuplexLink.kt:264-283`（`routedWindow.valid` / `safe`）、`DuplexLink.kt:156-160`。
- 问题：`append` 在进入 `synchronized(this)` 之前（第 275 行）读取一次 `frame.current()`，随后在锁内仅检查 `media.valid()` 后入队。真实 `media.valid()` 即 `routedWindow.valid()`，只检查 token/当前会话安全（`req.stillCurrent` + `SkyNavigation.safe`）与截图能力，**不绑定该帧采集时的 page/targetId**；在有导航 policy 时 `safe()` 也不比较 `owner.target == req.target`（`DuplexLink.kt:158-160`），允许切换后的新目标继续通过。若合法切换（或同包换窗）恰好发生在第 275 行 `current()` 返回 true 之后、第 288 行 `send` 之前，旧帧会被编码进 `input.append` 发送，违反“不用旧帧填充/最终入队检查保留 revocable target proof”的注释承诺（`DuplexLink.kt:264-265`）。主路径下真实 `duplexWindow` 的 `Frame.current` 会在切换时抛 `PhoneStop`，但该检查只发生在 275 行，不覆盖 275→288 窗口。
- 复现：`kotlin/Red.kt`（独立可执行红测）。用真实 `OmniEngine`，替身 socket/media 与强制交错：`frame.current()` 第一次（第 275 行）返回 true 并同时置 `switched=true`，之后的调用模拟真实切换抛 `IllegalStateException`；`media.valid()` 返回 true（对应独立测试 “duplex port: routed window valid stays true across allowed switch” 观测到的真实 `routedWindow.valid` 行为）。运行 `run-tests.ps1 -Mode red` 输出：`RED old frame was enqueued after proof scope changed: sent=1 switched=true proofCalls=1`，exit 1。正常测试 `kotlin-tests.log` 21/21。
- 严重度与边界：**P2（中低）**。需要主线程前台切换与编码线程的 275→288 窗口交错，窗口很窄；未在真机/真实服务复现，属于宿主机强制交错动态复现 + 静态依据。影响是切换后至多一帧旧应用/旧窗口画面被发送，不跨越允许应用列表（被禁止应用会使会话暂停并走 ERROR）。
- 建议：把该帧采集时的范围证明（page 对象/目标快照或单调 token）传入 `media.valid(frameScope)` 并在锁内入队前复核；或在 `send` 前再次调用 `frame.current()` 并捕获异常转 `capture_failed/scope_lost`；切换处理同步递增 token，使旧帧 token 立即失效。

### OBS-01（P2，性能隐患，未真机量化）每个窗口事件先做完整 skyEligible 重校验，再去重

- 位置：`BunnyPhoneService.kt:76-89`（`TYPE_WINDOW_STATE_CHANGED/TYPE_WINDOWS_CHANGED` → `refreshForeground` → `SkydiveBridge.foreground`）；`SkydiveBridge.kt:384-402`（第 387 行先 `BunnyPhoneHost.skyEligible`，第 388-395 行 `access.switch` 才去重）；`BunnyPhoneHost.kt:36-37, 50-60`；`PhoneSafety.kt:43-60`。
- 静态调用链：每次符合条件的无障碍窗口事件，即使前台应用/窗口完全未变，`Session.foreground` 仍先调用 `skyEligible`：`canOpen` 检查包名与 SharedPreferences → `blocked` 读偏好 → `supported(c, app)` 执行 `getLaunchIntentForPackage`、`getActivityInfo`、`info.exported` 校验、`applicationInfo.loadLabel(pm)` 与 `info.loadLabel(pm)` 两次标签加载、`PhoneSafety.protected(info.name)`、`PhoneSafety.allowed(app,label,label)`。`PhoneSafety.allowed` 每次构造新 `Regex`（第 59 行）并对其余 3 个字段做 `Normalizer.normalize(NFKC)+lowercase+replace+` 正则匹配；`protected` 再次 NFKC + 大正则。`refreshForeground` 还先取 `rootInActiveWindow` 并调 `unlocked()`。
- 宿主机 JVM 微基准（热身后，单次，仅代表纯 JVM 相对成本，**不等于 ART/真机**；多次运行因 JIT 有波动）：`PhoneSafety.allowed` 约 16.0 µs/op（另一次约 35.7 µs）；`PhoneSafety.protected` 约 6.8 µs/op（另一次约 20.6 µs）；`secretText` 约 1.5 µs；`SkyPresentation.foreground` 约 2 ns；`SkydivePolicy` 同包换窗约 0.5 µs、跨应用约 1.6 µs；`SkyFence.render` 约 45 ns。即每次窗口事件仅纯 JVM 正则/NFKC 部分就约 23 µs 量级（另一次约 56 µs），尚未计 PackageManager/loadLabel Binder 与主线程阻塞。设备窗口事件频率取决于系统与使用（未测），高频时可能造成主线程卡顿与额外耗电。
- 严重度：**P2（性能隐患；无真机卡顿/功耗证据，不夸大）**。建议先比较 `(pkg, windowId)` 与当前 `access.current` 再执行 `skyEligible`；缓存 `supported(pkg,label)` 并在包变化/安装卸载广播或 `phoneBlock/phoneAllow` 变更时失效；把 `Regex` 提升为常量。

### OBS-02（P3，行为观察，静态）内容/滚动事件递增 page，可能使进行中的 duplex tool 回执被判 “Screen changed. Observe again.”

- 位置：`BunnyPhoneService.kt:85-89`（`TYPE_WINDOW_CONTENT_CHANGED/VIEW_SCROLLED/WINDOW_STATE_CHANGED/VIEW_TEXT_CHANGED` → `SkydiveBridge.changed`）；`SkydiveBridge.kt:265-267`（`page++`）；`DuplexLink.kt:304-317`（`listener.tool` 捕获 `owner.page` 后在主线程复核，不等则 `connection.result(id, "Screen changed. Observe again.")`）。
- 说明：滚动/输入引发内容事件时 page 递增，若恰在模型 tool 调用收件与主线程派发之间，合法回执会被替换为提示重新观察。这是失败关闭（不重放、不误执行），是否符合“每次内容变化都需重新观察”的设计目标需产品确认；本次仅静态追踪 + Kotlin 测试证实旧 page 会被拒绝，未在真机统计该替换发生频率。
- 建议：确认意图；若只想对结构/窗口变化失效，区分 pageId 与 contentVersion，避免高频内容事件影响进行中回执。

### OBS-03（P3，轻微资源观察）一次性超时回调未在早完成后移除

- `DuplexLink.navigate` 第 121 行与 `SkydiveBridge.navigation.switchApp` 第 112 行各投递一个截止时间 `postDelayed`；提前完成后回调通过 `finished` / `arrival === finish` 变为 no-op，但消息仍留主队列至截止（≤30s）。仅一个 delayed message，不是轮询或常驻 timer，对空闲功耗影响小；可改为保存 Runnable 并在 finish 时 `removeCallbacks`。

## 7. 高频窗口事件、重复校验耗时与空闲功耗

- **高频窗口事件**：`BunnyPhoneService.onAccessibilityEvent` 对 `TYPE_WINDOW_STATE_CHANGED` 与 `TYPE_WINDOWS_CHANGED` 无条件调用 `refreshForeground`（只要 overlay 打开且服务匹配），每次都经过 `Session.foreground` 的 `skyEligible` 重校验（OBS-01）。事件由系统驱动，代码内无节流/去抖/同窗短路（去重在重校验之后）。真机事件频率与耗电未测。
- **重复校验**：OBS-01 的耗时实测只覆盖纯 Kotlin `PhoneSafety.allowed/protected/secretText`（宿主机 JVM，单次运行数字见 `evidence/kotlin-perf.log`）；`getLaunchIntentForPackage/getActivityInfo/loadLabel` 等 Android Binder 调用无法在宿主机测量，需真机 systrace/macrobenchmark。
- **空闲功耗**：静态检索 V20 相关路径（`BunnyPhoneService/SkydiveBridge/DuplexLink/OmniEngine/SkyWindow/bunny-skydive.mjs/bunny-duplex.mjs/bunny-duplex-bridge.mjs/bunny_skydive.dart`）的定时器/轮询：
  - 普通 Sky 模式未发现周期轮询或 `setInterval`；`SkydiveBridge` / `DuplexLink` 只有切换/审批相关一次性延迟消息；`SkyWindow` 的延迟消息由字幕、语音录制等用户/会话活动触发；Node `bunny-skydive.mjs:287` 与 `bunny-duplex-bridge.mjs` 为单次请求超时/watchdog。
  - 全双工连接期间存在持续工作：`OmniEngine` 以 20ms 音频块采集编码（`AudioUnits` 100ms lookahead）、每 1s 检查 media stalled（`OmniEngine.kt:124`）、WebSocket 10s ping（`OmniEngine.kt:22`）、20s ready 超时（73 行）；`stop` 关闭 timer/encoder/socket/client（312-333），非会话期不启动这些线程。真机空闲耗电、唤醒锁、CPU/网络占用**未测**；本报告不把宿主机微基准外推为耗电结论。
- **无障碍/窗口事件重复校验**与 **SkyWindow 文案动画** 均需真机 perfetto 才能给出功耗；本次只能给静态路径与 JVM 相对成本。

## 8. 限制与未测清单

- 未连接任何手机/模拟器/Android 运行时；未验证真实 `AccessibilityService` 事件流、`PhoneScreenshot` 硬件缓冲区、真实 `WindowManager`、包管理器、锁屏/切窗时序、ART/R8 行为。
- 未连接真实 MiniMax 服务/WebSocket；Node 全双工重连用合成 host + 假时钟，未验证真实断网重连时序与服务器 `session.closed` 语义。
- Kotlin 未编译真实 `SkydiveBridge.kt`、`BunnyPhoneService.kt`、`BunnyPhoneHost.kt`、`DuplexPanel.kt`、`SkyWindow.kt`、`PhoneFlow.kt`；相关结论为真实 `DuplexLink/SkyFence/SkydivePolicy/SkyPresentation/SkyNavigation/OmniEngine` 动态测试 + 这些文件静态追踪；`Session` / `Service` / `navigation` 使用独立镜像替身。
- `OmniEngine` 测试通过反射注入 fake socket/state 并直接调用 private `append` 或 fake media 来驱动；没有真实网络/音频设备；红测为强制交错。
- JVM 微基准不是 ART 性能，也不是功耗测量；“高频窗口事件导致卡顿/耗电”为静态+相对成本推断，真机未验证。
- 未做 UI 渲染/真机交互测试；Dart 测试只覆盖控制器/agent 逻辑，不覆盖 Widget 布局。

## 9. 交付物与证据

- 报告：`docs/research/v20-continuity/README.md`（本文件）
- 证据：`docs/research/v20-continuity/evidence/`：`environment.txt`、`baseline-node.log`、`baseline-dart.log`、`baseline-kotlin.log`、`node-independent.log`、`kotlin-tests.log`、`kotlin-red.log`、`kotlin-perf.log`、`dart-continuity.log`（日志已脱敏，无用户名路径、无凭据/画面内容）
- 独立测试与脚本：`dsh-go/tooling/bunny-reliability/v20-continuity/`
  - `node/`：`fixtures.mjs`、`duplex-fixtures.mjs`、`t01-skydive-continuity.test.mjs`、`t02-duplex-continuity.test.mjs`、`run-tests.ps1`
  - `kotlin/`：`Tests.kt`、`Red.kt`、`Perf.kt`、`run-tests.ps1`、`run-baseline-navigation.ps1`、`fixtures/*.kt`
  - `dart/`：`v20_continuity_test.dart`、`run-tests.ps1`
- 本提交只新增上述两个目录；未改动产品源码、原测试、依赖锁、CI、签名。
