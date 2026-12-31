# V20 黑名单与前台变更独立验收报告

固定提交：`4b134ef767213cacb4653da50a7cc73b0f93538f`（`fix/v20-combined`）
验收分支：`qa/v20-policy`（独立工作树 `D:/mbotapp-qa-v20-policy`）
验收对象：SkydiveBridge、SkyNavigation.policy、BunnyPhoneHost、PhoneGate、无障碍窗口、截图与 OCR，以及 V20 黑名单、前台变更、权限边界与过期授权行为。

## 1. 结论

**验收结论：不通过。**

- 核心纯策略与门禁在宿主测试中表现符合预期：无预选策略、A→B→A 新身份、同包换窗口、运行时禁止后失效、PhoneGate 30s/60s 过期、敏感 OCR 行拒绝整帧、截图中途 A→B→A 擦除像素并丢弃 OCR 标签均通过独立测试。
- 仍存在 **2 项 P1 阻塞缺陷**：
  - **D-01 [P1]** 无障碍服务 XML 缺少代码实际依赖的事件与能力（`typeWindowsChanged`、`typeViewTextChanged`、`flagRetrieveInteractiveWindows`、`canPerformGestures="true"`），导致窗口变更刷新、窗口守卫和全双工手势能力存在缺口。
  - **D-02 [P1]** `DuplexLink` 手势完成时只 `fence.end()` 并 reject，未像 `SkydiveBridge.execute/switchApp` 那样 ack `window.paused(...)`；手势执行中切到受限/其他应用后，暂停状态可能永久停在“正在暂停动作”，返回允许应用也无法恢复。
- 另有 **D-03 [P2]**（原生全双工 screen 载荷缺 `protected`/`blocked`，Node 侧撤销分支在真实载荷下不可达）、**D-04 [P2]**（OCR 忙碌/超时或 `noBunnyOcr` 变体返回空列表被当作“无额外文本”放行）、**D-05 [P1/P2]**（V20 移除设置页预选与允许列表后，非悬浮窗独立 Phone Use 仍要求旧的 `app`/`permitted` 配置，但产品内已无写入入口）。
- 未构建 APK、未连接手机、未使用真实账号/私人内容/付费服务。设备侧窗口、锁屏、真实 OCR（ML Kit）与真实应用切换均未执行，详见第 5、8 节。

## 2. 固定基线与权限边界

- 仓库：`Wzdhehe/minimax-bot-android`；固定提交 `4b134ef767213cacb4653da50a7cc73b0f93538f`。
- 独立工作树：`D:/mbotapp-qa-v20-policy`；分支：`qa/v20-policy`，从固定提交创建。
- 本次仅新增以下两个目录，未修改产品源码、原测试、依赖锁、CI 或签名：
  - `docs/research/v20-policy/`
  - `dsh-go/tooling/bunny-reliability/v20-policy/`
- 主工作区 `D:/mbotapp` 的既有开发者状态未被触碰。
- 所有测试数据均为合成数据；未连接手机、未登录账号、未调用真实模型或付费服务。
- 证据分类约定：
  - **实测（宿主）**：在 Windows 宿主上用固定提交的真实产品类/真实 Node 模块运行独立测试；Android 服务/窗口/IO 使用替身或模拟 host，数据为合成数据。
  - **替身**：用 fake `PhoneSurface`、模拟窗口/页面状态、模拟 Node host 替代 Android 运行时。
  - **静态**：仅源码、资源 XML、测试文本审读，未在 Android 运行时执行。
  - **未测**：无 APK、无真机、无 Android 系统服务/ML Kit 实际运行，不能据此宣称设备已通过。

## 3. 环境与合成数据

环境记录见 `docs/research/v20-policy/evidence/environment.txt`：

| 项目 | 值 |
| --- | --- |
| 宿主 | win32 10.0.26300 x64 |
| Node | v24.14.0 |
| JDK | OpenJDK 17.0.10 LTS |
| kotlinc | kotlinc-jvm 2.1.21 |
| Flutter / Dart | 3.47.9 / 3.13.7 |
| Android stub | `D:/android-sdk/platforms/android-35/android.jar` |
| JSON / JUnit / ZXing | json-20240303 / junit-4.13.2 + hamcrest-core-1.3 / zxing-core-3.5.3 |
| 字体 | `D:/toolchains/test-fonts`（`DSH_TEST_FONT_DIR`） |
| 临时目录 | `D:/android-setup/tmp`；`PUB_CACHE=D:/android-setup/pub-cache` |
| 网络 | 仅 Git fetch/push/ls-remote 使用显式代理 `127.0.0.1:7897` |

合成数据文件：`dsh-go/tooling/bunny-reliability/v20-policy/fixtures/synthetic-cases.json`，仅包含：

- 应用：`demo.alpha`、`demo.beta`、`demo.gamma`、`demo.blocked`、`com.android.permissioncontroller`、`io.github.ccch1mneyyy.dsh_app.bunny.preview`；
- 标签：普通标签、敏感标签（`密码`、`123456`、`a@b.com`）、稀疏标签（仅 `Canvas`）；
- 窗口：display 0，窗口 id 10 / 11 / 20。

未使用真实应用、真实账号、真实文本或真实截图。

## 4. 基线复核与独立测试执行

### 4.1 固定提交基线复跑

以下均为本次在固定提交上的独立复跑结果，未复制 `docs/HANDOFF.md` 的更大总数；基线只证明既有测试子集可运行，不替代 V20 验收：

| 基线 | 命令摘要 | 本次结果 |
| --- | --- | --- |
| Node 基线 | `node --test test-bunny-skydive.mjs test-bunny-duplex.mjs test-bunny-phone.mjs` | **83 tests / 83 pass / 0 fail** |
| Kotlin/JVM 基线 | `run-jvm.ps1 -Suite baseline`（10 个既有测试类） | **OK (89 tests)** |
| Flutter 基线 | `flutter test --no-pub ...`（5 个 V20 相关测试文件） | **+18 All tests passed!** |

说明：`docs/HANDOFF.md` 记录 Node 150 项、duplex 28 项、JUnit 116 项、Flutter 8 文件 40 项；本次仅复跑了 3 个 Node 文件、10 个 JVM 测试类和 5 个 Flutter 文件，得到 83 / 89 / 18，属于**独立子集复跑**，不宣称覆盖文档全部断言，也未在旧版上冒充复测。

基线证据：`docs/research/v20-policy/evidence/baseline.txt`。

### 4.2 独立测试与红测

| 套件 | 命令 | 本次结果（固定提交） |
| --- | --- | --- |
| 独立 Node 行为测试 | `node --test dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-behavior.mjs` | **3 tests / 3 pass / 0 fail** |
| 独立 Node 契约测试 | `node --test dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-contracts.mjs` | **8 tests / 2 pass / 6 fail（预期红）** |
| 独立 JVM 检查 | `run-jvm.ps1 -Suite checks` | **OK (7 tests)** |
| 独立 JVM 红测 | `run-jvm.ps1 -Suite red` | **2 tests / 2 failures（预期红）** |

精确命令（PowerShell，工作树根路径按实际绝对路径传入）：

```powershell
# Node 基线
node --test D:/mbotapp-qa-v20-policy/dsh-go/tooling/android-node-probe/test-bunny-skydive.mjs D:/mbotapp-qa-v20-policy/dsh-go/tooling/android-node-probe/test-bunny-duplex.mjs D:/mbotapp-qa-v20-policy/dsh-go/tooling/android-node-probe/test-bunny-phone.mjs

# 独立 Node（行为绿 / 契约红）
node --test D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-behavior.mjs
node --test D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-contracts.mjs

# 独立 JVM（检查绿 / 红测红）
& 'D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/jvm/run-jvm.ps1' -Suite checks -OutDir 'D:/android-setup/tmp/v20-policy-jvm-checks'
& 'D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/jvm/run-jvm.ps1' -Suite red -OutDir 'D:/android-setup/tmp/v20-policy-jvm-red'

# 基线复跑
& 'D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/jvm/run-jvm.ps1' -Suite baseline -OutDir 'D:/android-setup/tmp/v20-policy-jvm-baseline'

# Flutter 基线（5 个 V20 相关文件）
$env:PATH='D:/toolchains/flutter/bin;'+$env:PATH
$env:PUB_CACHE='D:/android-setup/pub-cache'; $env:TEMP='D:/android-setup/tmp'; $env:TMP='D:/android-setup/tmp'; $env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'
Push-Location D:/mbotapp-qa-v20-policy/dsh-go/app
flutter test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true `
  test/bots/bunny_v20_navigation_test.dart test/bots/bunny_skydive_scope_test.dart `
  test/bots/bunny_overlay_test.dart test/bots/bunny_phone_test.dart test/bots/bunny_duplex_test.dart
Pop-Location
```

独立测试证据：`docs/research/v20-policy/evidence/independent-node.txt`、`docs/research/v20-policy/evidence/independent-jvm.txt`。

Flutter 环境注意：首次运行因默认 Linux 字体路径失败，改用 `DSH_TEST_FONT_DIR=D:/toolchains/test-fonts` 后通过；`flutter pub get --offline` 曾临时生成 `.dart_tool/package_config.json`（test_api 0.7.12 与 lock 的 0.7.14 不同）并改动 `pubspec.lock` 与 `lib/l10n/gen/app_localizations.dart`，已用 `git checkout --` 恢复，两文件未进入本次变更。

## 5. 场景核验矩阵

关键结论按“实测（宿主）/ 替身 / 静态 / 未测”分别标注。JVM 测试的真实对象为 `SkydivePolicy`、`PhoneGate`、`PhoneOcrPolicy`、`SkyFence`、`SkyPresentation` 等产品代码，Android 服务/窗口为替身；Node 测试使用真实 `bunny-skydive.mjs`、`bunny-duplex.mjs`、`bunny-duplex-bridge.mjs`、`bunny-navigation.mjs` 模块与模拟 host。

| 场景 | 结论 | 证据类别 | 核验内容与证据 |
| --- | --- | --- | --- |
| 无预选 | 宿主策略通过；设置页无预选入口；设备未测 | 实测（宿主）+ 静态 + 未测 | `PhoneScope.skydive` 接受未预选普通应用（`BunnyPhoneHost.kt:36-37,230-231`）；`V20PolicyChecksTest.noPreselectionAndLegacyPhoneBoundary` 通过；设置页仅保留禁止列表入口（`bunny_phone.dart:220-230,290`），`bunny_phone_test.dart:299-300` 断言无 Allowed app / phoneSelect，Flutter 基线通过；真实安装、启动与窗口事件未执行。 |
| 新装普通应用 | 宿主策略通过；设备未测 | 实测（宿主）+ 静态 + 未测 | 合成新包 `demo.gamma` 在空 blocked/permitted 下 `skydive=true`（JVM checks）；Node `destination`/`arrived` 接受新包（behavior）；真实 `supported()` 的 PackageManager 解析、exported 与启动意图未执行（静态 `BunnyPhoneHost.kt:52-60`）。 |
| A→B→A | 宿主策略与导航证明通过；设备未测 | 实测（宿主）+ 静态 + 未测 | JVM 循环 60 轮 A→B→A：每次返回 A 都生成新 `targetId`，旧 `page` 证明全部被 `accepts` 拒绝；Node behavior 验证 `destination/arrived` 及全双工控制器保持单会话、旧 observation 返回 `observe_first`；真实 Activity 切换未测。 |
| 同包换窗口 | 宿主策略通过；设备窗口事件受 D-01/D-02 影响 | 实测（宿主）+ 静态 + 未测 | JVM：同包窗口 10→11 保留 `targetId` 但更换 `window`，旧证明失效；Node：同包换窗口清除旧 approval，重试必须使用新 `pageId`（`test-v20-behavior.mjs`）；`SkydivePolicy.kt:15-28`；设备端窗口刷新与无障碍事件未测。 |
| 用户手动跳转 | 部分符合；受 D-01/D-02 影响；设备未测 | 静态 + 宿主 + 未测 | 前台变化经 `SkydiveBridge.kt:384-415` 更新页面并按需 `pause()`（`:403`）；旧页通过 `SkydivePolicy`/approval reset 失效；全双工允许页内 `DuplexRequest.target` 跟随新页属现有设计（见观察项 O-01）；D-01 使窗口/文本事件不完整；D-02 使执行中跳转后的暂停 ack 可能缺失；设备手动跳转未测。 |
| 启动中间页 | 宿主导航证明通过；设备未测 | 实测（宿主）+ 静态 + 未测 | `SkydiveBridge.switchApp`（`:92-116`）等待系统到达，完成后校验 `target == destination` 且 `targetId != sourceId`，超时 `finish(false)`；Node 行为测试验证目标精确匹配/错误 foreground 或旧 targetId 被拒绝；全双工 switch 后必须重新 observe；真实启动中间页未测。 |
| 运行时禁止 | 核心策略通过；Node 撤销缺口见 D-03 | 实测（宿主）+ 静态 + 未测 | JVM：`policy.switch(newly,30,false)` 立即清空 current，旧证明失效；解除禁止后生成新 id；`phoneBlock` 更新 blocked、移除 permitted、按需停目标并 `refreshForeground()`（`BunnyPhoneHost.kt:178-192`）；`SkydiveBridge.kt:392` 映射为 `SkyAccess.BLOCKED`；但 Node 依赖的 `protected/blocked` 屏载荷不由原生 `screen()` 输出（D-03）；设备未测。 |
| 系统保护 | 策略与 OCR 敏感行宿主通过；设备未测 | 实测（宿主）+ 静态 + 未测 | 系统包、设置页、受保护组件与 `PhoneSafety.allowed` 拒绝（`BunnyPhoneHost.kt:52-60`）；节点 guard 拒绝受保护输入/资源/WebView（`BunnyPhoneService.kt:239-247`）；snapshot 对被编辑/敏感文本设置 `safeForImage=false`（`:275-286`）；JVM 验证敏感 OCR 行拒绝整帧；真实系统受保护页面未测。 |
| 锁屏 | 仅静态；未测 | 静态 + 未测 | `unlocked()` 检查 `PowerManager.isInteractive && !KeyguardManager.isKeyguardLocked`（`BunnyPhoneService.kt:235-238`），用于 snapshot/前台刷新；`openWindow` 拒绝锁屏（`SkydiveBridge.kt:130-136`）；`Session.valid()` 检查锁屏（`:503-510`）；`SkydiveVoice.safe()` 含锁屏/亮屏（`SkydiveVoice.kt:49`）；无宿主运行时锁屏测试，设备未测。 |
| 多窗口 | 策略轮换通过；窗口守卫受 D-01 影响；分屏未明确拒绝；设备未测 | 实测（宿主）+ 静态 + 未测 | 策略按 window id 维护页面身份；`duplexGesture` 拒绝非 display 0、窗口上方遮挡层与 PiP（`BunnyPhoneService.kt:182-207`），但源码注释称拒绝 split windows，实际未见显式分屏判定（O-02）；D-01 缺 `typeWindowsChanged` 与 `flagRetrieveInteractiveWindows` 影响窗口刷新和 `windows.single/any` 守卫；设备分屏未测。 |
| 撤权 | 门禁/命令层通过；系统级未测 | 实测（宿主）+ 静态 + 未测 | JVM：30s 审批过期返回 `approval_required` 且零次 begin；前台变化返回 `phone_stopped` 且零步骤；60s 会话超时停止；`phoneRevoke` 只撤销待批授权（`BunnyPhoneHost.kt:209`，`PhoneFlow.kt:139-147`）；无障碍 `onInterrupt/onUnbind/onDestroy` 触发 stop/disconnected（`BunnyPhoneService.kt:58-68`）；`DuplexLink.kt:516-526` revoke 清 grant/gesture；系统撤权或断连运行时未测。 |
| 悬浮窗内外权限边界 | 策略区分明确；非悬浮窗独立路径缺配置（D-05）；设备未测 | 实测（宿主）+ 静态 + 未测 | 悬浮窗开启走 `skyEligible`/page 与 blocked（`BunnyPhoneHost.kt:36-37,45-47`）；非悬浮窗仍要求 prefs `app` 且包含于 `permitted`（`:39-44,61`）；`phoneBlock` 联动移除 permitted/selected（`:178-192`）；JVM 验证 `skydive` 与 `matches` 语义差异；UI 已无 `phoneSelect/phoneAllow` 生产调用，导致新装独立 Phone Use 目标为 null（D-05）；真实悬浮窗切换未测。 |
| 黑名单页面无读取/截图/OCR/动作/缓存复用 | 策略、截图中止与缓存清理宿主通过；OCR 失败 fail-open（D-04）；Node 撤销缺口（D-03）；设备未测 | 实测（宿主）+ 静态 + 未测 | **读取/动作**：`inScope/blocked`、`safe()/safeForResume()/snapshot()` 先验（静态）；**截图**：`duplexWindow.capture` 先验证 `safeForImage/window` 再 `PhoneScreenshot.take`，finally 清零（`BunnyPhoneService.kt:132-156`；普通模式 `:390-424`）；JVM `ababSwitchDuringCaptureWipesPixelsAndDropsOcrLabels` 通过（A→B→A 中途切换后像素清零、OCR 标签不投递、抛 `PhoneStop`、surface 关闭）；**OCR**：敏感行拒绝整帧（JVM），但超时/忙碌或 `noBunnyOcr` 返回空被当作无文本放行（D-04）；**缓存复用**：同包换窗清旧批准、旧 observation 被拒、frame 单次消费（`PhoneFlow.kt:168-203`）；真实黑名单页面截图/OCR 未在设备执行。 |
| 过期动作与旧授权 | 宿主通过；手势执行中跳转见 D-02；设备未测 | 实测（宿主）+ 静态 + 未测 | JVM：30s 过期授权被拒、60s 会话超时停止、前台变化零步骤（`PhoneGate`，`PhoneFlow.kt:136,226`）；Node：同包换窗清旧 approval、旧 observation 被拒；`DuplexLink` 校验 deadline、`same(frame)`、commandId、index（`:461-489`）；`SkydiveBridge.halt/handoff` 对过期/不匹配命令返回 stale（`:189-196` 附近）；设备真实定时与手势未测。 |

## 6. 缺陷清单

### D-01 [P1] 无障碍服务 XML 缺少代码实际消费的事件与能力

- **位置**：
  - `dsh-go/app/android/app/src/bunny/res/xml/bunny_phone.xml:3,5`
  - `dsh-go/app/android/app/src/bunny/res/xml-v34/bunny_phone.xml:3,5`
  - 消费点：`BunnyPhoneService.kt:84`（`TYPE_WINDOWS_CHANGED`）、`:87`（`TYPE_VIEW_TEXT_CHANGED`）、`:184,186,203`（`windows.single/any`）、`:221`（`dispatchGesture`）
- **现象**：两个 XML 的 `accessibilityEventTypes` 只有 `typeWindowStateChanged|typeViewScrolled|typeWindowContentChanged`，`accessibilityFlags` 只有 `flagReportViewIds`，且没有 `canPerformGestures="true"`。全仓源码无运行时 `setServiceInfo` 动态补充。`xml-v34` 已有 `canTakeScreenshot="true"`（该单项契约测试通过）。
- **影响**：
  - 缺少 `typeWindowsChanged`：`BunnyPhoneService.onAccessibilityEvent` 不会收到 `TYPE_WINDOWS_CHANGED`，依赖它的 `refreshForeground()` 路径失效；多窗口/窗口层级变化可能无法及时刷新前台状态。
  - 缺少 `typeViewTextChanged`：`SkydiveBridge.changed(...)` 的文本变化页面失效路径不触发。
  - 缺少 `flagRetrieveInteractiveWindows`：`getWindows()` 无法获得完整交互窗口列表，`:184` 的 `windows.single { ... }` 与 `:186/:203` 的遮挡/PiP 守卫可能抛异常或漏判（设备行为未测）。
  - 缺少 `canPerformGestures`：按 Android `AccessibilityService` 能力契约，`dispatchGesture`（`:221`）在未声明该能力时不可用；全双工 tap/long_press/swipe/drag 会在设备上失败或降级（设备行为未测）。
- **复现**：
  ```powershell
  node --test D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-contracts.mjs
  ```
  实际：8 项中 6 失败，其中 4 项直接对应：
  `accessibility XML declares typeWindowsChanged consumed by refreshForeground`、
  `accessibility XML declares flagRetrieveInteractiveWindows for windows.single/any guards`、
  `accessibility XML declares canPerformGestures for dispatchGesture`、
  `accessibility XML declares typeViewTextChanged consumed by BunnyPhoneService`。
  期望：两套 XML 均声明上述事件/能力（`v34` 另保留 `canTakeScreenshot=true`）。
- **证据类别**：静态（XML/服务源码）+ 宿主契约红测；真实 Android 事件派发与手势结果未测。
- **备注**：`bunny_phone.xml`、`xml-v34/bunny_phone.xml`、`BunnyPhoneService.kt` 均不在固定提交 `4b134ef` 的改动文件列表内，属既有配置缺口，但直接阻塞 V20 的窗口、黑名单与全双工手势验收。

### D-02 [P1] DuplexLink 手势完成未 ack 暂停，全双工界面可能永久停留在“正在暂停动作”

- **位置**：`DuplexLink.kt:502-514`（手势分支 `owner.fence.end()` 于 `:507`，异常路径 `:512`）；对照 `SkydiveBridge.kt:312-313`（execute）与 `:109`（switchApp finish）均调用 `window.paused(...)`。
- **现象**：手势执行期间前台变化触发 `SkydiveBridge.foreground()` 的 `pause()`（`SkydiveBridge.kt:403`）。`Session.pause()`（`:481-485`）调用 `fence.pause()`，因手势 fence 处于 busy 返回 false，于是 `window.paused(false)`，`SkyPresentation.safe=false` 进入 pending。手势回调随后只执行 `owner.fence.end()` 并 reject/answer，没有补发 `window.paused(true)`。
- **影响**：`SkyPresentation.canResume` 要求 `!restricted && safe == true`（`SkyPresentation.kt:19-23`）；即使随后返回允许应用并收到 `AVAILABLE`，`safe` 仍为 false，标题为“正在暂停动作”，`SkyWindow.kt:411` 的暂停按钮被禁用（`!owner.paused || canResume` 为 false），无法继续。全双工会话只能在关闭/重建后恢复。
- **复现**：
  ```powershell
  & 'D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/jvm/run-jvm.ps1' -Suite red -OutDir 'D:/android-setup/tmp/v20-policy-jvm-red'
  ```
  实际（2 项红测之一）：`duplexGestureCompletionMustAcknowledgePendingPause` 失败：
  `DuplexLink gesture completion must acknowledge a pending pause via window.paused(...) like SkydiveBridge.execute/switchApp`。
  独立 checks 中 `pauseWithoutSafeAckLeavesPresentationPending` 用真实 `SkyFence`/`SkyPresentation` 再现了缺少 ack 时 `pending=true, canResume=false`，回到 AVAILABLE 仍无法恢复；只有显式 `paused(true)` 才清除 pending。
  期望：手势完成回调（含异常路径）在 `fence.end()` 后按 `SkydiveBridge` 模式确认暂停状态，例如在会话仍有效且处于 paused 时调用 `window.paused(true)`/等价安全点确认。
- **证据类别**：静态 + 宿主 JVM 红测（真实状态类）；Android UI 实际交互未测。
- **备注**：`DuplexLink.kt` 在固定提交中有改动（fence begin/end 调整为无条件），但未单独对父提交复跑该行为，不宣称由本提交首次引入。

### D-03 [P2] 原生全双工 screen 载荷不输出 protected/blocked，Node 侧撤销分支在真实协议下不可达

- **位置**：
  - 原生：`DuplexLink.kt:162-169`（`screen()` 只返回 `targetId/app/foreground/version/pageId/rotation`）
  - Node 消费：`dsh-go/tooling/android-node-probe/bunny-duplex.mjs:36`、`bunny-duplex-bridge.mjs:49,168`
  - 既有测试：`test-bunny-duplex.mjs:416-432` 通过直接给 `frame[field]=true` 注入合成字段覆盖
- **现象**：`DuplexLink.screen()` 永不输出 `protected`/`blocked`；Node 控制器与桥只在这两个字段为 `true` 时执行 `stop('revoked')` / `close()`。独立 Node 契约测试确认：真实形状的 `nativeScreen`（6 字段）下 `progress` 返回 `{sent:true}`，只有额外注入 `protected:true` 或 `blocked:true` 才返回 `{closed:true}`（特征化测试通过）。
- **影响**：Node 侧针对 `protected/blocked` 的主动撤销路径在真实原生载荷下不可达，保护退化为原生侧自身的 `safe()`/`stopIfUnsafe()`/关闭通道时 `end` 的 fail-closed。若原生事件延迟或漏发（与 D-01 叠加），Node 层没有第二道撤销保障。
- **复现**：
  运行上述 `test-v20-contracts.mjs`；实际失败项 `native Duplex screen envelope exposes protection fields consumed by Node`（期望 `screen()` 输出保护字段或消费契约一致；实际缺失）。同文件的 `duplex bridge revokes only when caller supplies protected/blocked screen flag` 特征化通过，证明仅人为注入才触发关闭。
  期望：统一协议——要么原生 `screen()` 输出可信 `protected`/`blocked`，要么 Node 消费与原生协议一起调整（并同步既有测试与文档）。
- **证据类别**：静态 + Node 契约红测/特征化；设备级撤销未测。

### D-04 [P2] OCR 失败/关闭变体返回空列表被当作“无文本”放行，稀疏页面丢失去敏校验

- **位置**：
  - `PhoneOcrPolicy.kt:11-15`：`filter(nodes, lines)` 对空 `lines` 返回非 null 空列表；
  - `src/bunnyOcr/.../PhoneOcr.kt:18,22,38-45`：busy、解码失败、300ms 超时、中断、执行异常均返回 `emptyList()`；
  - `src/noBunnyOcr/.../PhoneOcr.kt:5`：恒返回 `emptyList()`；
  - 调用点：`BunnyPhoneService.kt:155-156`（全双工 `duplexWindow.capture`）与 `:410-412`（普通模式 `observeFrame`）。
- **现象**：当页面节点标签少于 4 个（`PhoneOcrPolicy.needed` 为 true）时，调用 `PhoneOcr.read(bytes)`。若 OCR 忙碌/超时/异常，或构建使用 `noBunnyOcr` 变体，返回 `[]`；`filter` 将其视为“没有额外敏感文本”并返回空列表（非 `null`），帧继续被接受并送入模型。`build.gradle.kts:107` 在非 `BUNNY_PREVIEW=true` 构建选择 `noBunnyOcr`，`:221` 仅预览构建引入 ML Kit；因此非预览构建的 OCR 筛查实际上恒为空。
- **影响**：稀疏页面（如 WebView/画布、仅少量可访问节点的界面）在全双工或普通截图路径中，OCR 安全过滤可被忙碌、300ms 超时或构建变体绕过；敏感文本可能随未验证像素送达模型。注意：前台/黑名单的窗口守卫仍由其他路径负责，本缺陷针对 OCR 内容去敏，不等于直接绕过黑名单前台检查。
- **复现**：
  ```powershell
  & 'D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/jvm/run-jvm.ps1' -Suite red -OutDir 'D:/android-setup/tmp/v20-policy-jvm-red'
  ```
  实际（2 项红测之一）：`ocrTimeoutOrBusyMustNotBeAcceptedAsNoText` 失败：
  `OCR failure on a sparse screen must reject the frame expected null, but was:<[]>`（`V20PolicyRedTest.kt:24`）。
  期望：区分“OCR 成功且无额外文本”与“OCR 不可用/失败”；对需要 OCR 的页面，失败时必须返回 `null` 拒绝整帧（不转发未校验像素）。
- **证据类别**：静态 + 宿主 JVM 红测；真实 ML Kit 识别未执行。
- **备注**：`PhoneOcr.kt`、`PhoneOcrPolicy.kt`、`BunnyPhoneService.kt` 不在固定提交改动列表内，属既有实现缺口；但 V20 验收要求证明黑名单/受保护内容不被 OCR 外送，因此计入。

### D-05 [P1/P2] 设置页移除预选与允许列表后，非悬浮窗独立 Phone Use 仍依赖旧配置且无产品内入口

- **位置**：
  - `BunnyPhoneHost.kt:39-48`（`target()` 非悬浮窗要求 `prefs("app")`；`:44` `permitted`；`:47` `PhoneScope.matches`）
  - `BunnyPhoneHost.kt:151-163`（仅 native `phoneAllow` 更新 `permitted`）、`:194-199`（仅 native `phoneSelect` 写入 `app`）
  - UI：`bunny_phone.dart:220-230,290` 仅保留 `blockedTile()`，无允许列表/选择应用入口；`bunny_phone_test.dart:299-300` 明确断言无 `Allowed app` 与无 `phoneSelect` 调用
  - 文档：`docs/HANDOFF.md:10` 仍称“非悬浮窗的独立任务 Phone Use 仍走原授权逻辑”
- **现象**：全仓 `dsh-go/app/lib/**/*.dart` 中已无 `phoneSelect`/`phoneAllow` 生产调用（grep 无匹配）。`BunnyPhoneHost.target()` 在未打开 Skydive 悬浮窗时返回 `prefs("app")?.takeIf { allowed(...) }`；`allowed` 要求应用同时命中 `permitted` 与 `supported`。新安装或卸载清理后 `app`/`permitted` 为空，独立 Phone Use 没有可达的配置路径，`target()` 恒为 null。
- **影响**：若独立（非悬浮窗）Phone Use 仍属于 V20 支持范围（HANDOFF 如此声明），则该功能在新装设备上不可用，属于 P1 回归/集成缺口；若产品已决定弃用独立 Phone Use，则应移除或明确降级 native 旧路径并修正 HANDOFF，此时按 P2 文档/死代码清理项处理。无论采用哪种口径，HANDOFF 的声明与当前产品代码不一致。
- **复现**：
  ```powershell
  node --test D:/mbotapp-qa-v20-policy/dsh-go/tooling/bunny-reliability/v20-policy/node/test-v20-contracts.mjs
  ```
  实际失败项：`legacy standalone Phone Use still has a reachable target configuration path`（检查生产 Dart 中 `phoneSelect`/`phoneAllow` 无匹配，以及 native 仍依赖它们）。
  同时 JVM `noPreselectionAndLegacyPhoneBoundary` 通过，证明 `PhoneScope.matches` 在空 permitted 下确实拒绝目标。
  期望：二选一并保持一致——保留独立 Phone Use 则恢复可发现的产品内选择/授权路径；否则删除旧路径并更正文档与测试预期。
- **证据类别**：静态 + Node 契约红测 + Flutter 基线断言；设备端未测。

## 7. 观察项（非缺陷，需产品确认或设备复核）

- **O-01 全双工允许页切换的 target 跟随**：`DuplexRequest.target` 在手动切到另一允许普通应用时动态跟随新页，`SkydivePolicyTest.duplexRequestFollowsPageButNotOldCoordinates` 明确这是设计；旧审批由 `resetApproval` 清空，动作仍受本地审批与 frame 校验。连续媒体流是否应继续跟随需产品确认，本次不判缺陷。
- **O-02 分屏窗口未显式拒绝**：`BunnyPhoneService.kt:182` 注释称“Refuse split windows”，但 `:184-189` 实际检查 `displayId != 0`、bounds 非空和上方重叠层；并排分屏应用可满足这些条件（`:378` 注释也提到 split screen 坐标）。本次仅静态观察，未在设备分屏验证，建议补充显式判定或修正注释/契约。
- **O-03 概率性 OCR 竞态**：`PhoneOcr.read` 300ms 超时后后台 worker 仍持有并处理复制的 JPEG，本次不讨论其资源占用；与 D-04 的 fail-open 叠加时风险更高。

## 8. 未测范围与限制

- **未执行**：Gradle/APK 构建、安装到设备、Android 无障碍服务真实绑定、真实窗口/事件派发、ML Kit OCR、真实截图 API、锁屏、系统多任务/分屏/PiP、真实应用安装/启动/中间页跳转、系统运行时撤权（关闭无障碍/杀进程/锁屏）、真机手势 `dispatchGesture`。
- **替身边界**：JVM 测试的 Android 服务/窗口/`PhoneSurface` 为 fake；Node 测试的 `host` 为模拟宿主。Fake 通过不能等同于设备通过；D-01 中的能力缺失在真机上的具体失败形态（异常、返回 false 或事件不达）仍需设备验证。
- **未复跑**：文档声称的 Node 150 项全量、duplex 28 项、JUnit 116 项全量、Flutter 8 文件 40 项；本次是明确子集复跑。
- **环境副作用**：Flutter 离线 `pub get` 临时改动的两个受跟踪文件已恢复；未产生需提交的依赖锁/生成物变更。临时 JVM 编译输出在 `D:/android-setup/tmp/v20-policy-jvm*`，均在 D 盘。

## 9. 新增文件与复现入口

- 报告与证据：
  - `docs/research/v20-policy/README.md`（本文件）
  - `docs/research/v20-policy/evidence/environment.txt`
  - `docs/research/v20-policy/evidence/baseline.txt`
  - `docs/research/v20-policy/evidence/independent-node.txt`
  - `docs/research/v20-policy/evidence/independent-jvm.txt`
- 独立测试资产（`dsh-go/tooling/bunny-reliability/v20-policy/`）：
  - `fixtures/synthetic-cases.json`：合成应用/标签/窗口数据
  - `jvm/V20PolicyChecksTest.kt`：7 项宿主检查（策略、门禁隐藏校验、OCR 敏感行、截图中断、暂停 ack 特征化、既有路径静态检查）
  - `jvm/V20PolicyRedTest.kt`：2 项固定提交预期红测（D-04、D-02）
  - `jvm/run-jvm.ps1`：支持 `-Suite checks|red|baseline|all` 与 `-OutDir`；默认输出 `D:/android-setup/tmp/v20-policy-jvm`
  - `node/test-v20-behavior.mjs`：3 项行为测试（绿）
  - `node/test-v20-contracts.mjs`：8 项契约测试（2 绿 / 6 红）
  - `node/run-node.ps1`：无参数运行两个 Node 文件，或传入文件名仅运行指定文件

提交仅包含上述新增路径，提交信息带 `[skip ci]`，推送至 `qa/v20-policy` 并核对远端 SHA；不强推、不建 PR。
