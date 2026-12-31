<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V18 悬浮窗与应用边界 · 独立验收报告

- 验收角色：MCode 03 独立验收（不改产品，只新增下列两个允许目录）
- 被测固定提交：`fix/v18-combined @ 91fef8a8e35021db9bb08387a194e138ce28e85d`
- 独立工作树：`/workspace/v18/overlay`，分支 `qa/v18-overlay`（未切原目录、未混入其他组提交）
- 交付范围：仅新增 `docs/research/v18-overlay/` 与 `dsh-go/tooling/bunny-reliability/v18-overlay/`
- 未修改产品源码、原测试断言、`pubspec.lock`、签名、CI；未发布 APK
- 全部夹具为合成数据/本地 mock，未访问真实账号、录音、付费接口或个人数据；未使用图像/视频/音乐生成模型

## 结论摘要

**原测试在当前固定 pin 全部通过**：Flutter 34 项（核心 20 + 旧感觉/设置 14）、Node 49 项、主机 JVM Kotlin 57 项；`SkydiveVoiceTest.kt` 因缺失 `nativemedia/voice/accounts` 源集阻塞未运行。

**新增独立测试共 29 项：27 通过、2 失败**：Flutter 14 项（13 通过、1 失败）、Kotlin 10 项（10 通过）、Node 5 项（4 通过、1 失败）。发现两个低严重度可用性问题，未发现授权绕过、越界读取、自动动作扩大或截图/OCR 绕过：

| 编号 | 严重程度 | 发现 | 影响 |
|---|---|---|---|
| F1 | 低 | 空模型目录打开悬浮窗时，`open` 快照用 `undefined` 覆盖了 catalog 的 `issue: 'select_model'` | 原生窗口首开不显示“请选择模型”，退回“待命”；发送输入仍安全阻断为 `model_changed`，无模型/手机调用 |
| F2 | 低 | “禁止使用的应用”页在 300×240dp、字体 1.8×、顶部安全区 36dp、输入法 80dp 时固定搜索栏+列表底部溢出 27px | 极端短横屏+大字体+键盘下出现溢出条，列表区域被压到 0 高；正常竖屏不受影响 |

**未在真机运行**：Android 悬浮窗实际布局/IME/无障碍/锁屏/双开与工作资料/API 34 窗口截图/ML Kit OCR/真实录音 ASR 均为设备阻塞或未运行项，不能由主机结果替代；详见验收矩阵与小米 14 纯界面复验步骤。主机结果不换算手机帧率、耗电或麦克风延迟。

## 1. 基线与边界核对

`run.mjs` 在任何测试前核对并写入 `logs/pin-check.log`：

- 固定提交对象存在，且是当前 `HEAD` 的祖先；
- `git diff --name-only 91fef8a8... HEAD` 与工作树跟踪改动只允许出现在 `docs/research/v18-overlay/`、`dsh-go/tooling/bunny-reliability/v18-overlay/`；
- `git status --porcelain` 的未跟踪/修改路径同样只允许上述两目录；
- 不满足时直接拒绝运行，不用旧版或其他提交替代（除非显式传入仅调试用的 `--no-pin-check`，仍会在日志中标记 FAIL）。

实测边界：`pin_check=PASS`，产品源码、依赖锁、原测试断言与 CI 均无改动；未构建/安装 APK。

## 2. 发现与最小复现

### F1（低）空模型目录打开时丢失 `select_model` 提示

**证据**：新增 Node 测试 `empty catalog open keeps select_model issue visible to the native window` 失败（`logs/node-v18-overlay.log`）：

```
Expected values to be strictly equal:
+ actual: undefined
- expected: 'select_model'
```

**根因与行号**：

- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:35`：`catalog()` 在无可用模型时返回 `issue: 'select_model'`；
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:255-258`：`open` 新建会话对象未初始化 `issue`（也没有初始化 `activity`），随后 `return {...info, ...snap(s)}`；
- `dsh-go/tooling/android-node-probe/bunny-skydive.mjs:37-44`：`snap(s)` 总会带出 `issue` 键，其值为 `undefined`，覆盖了 `info.issue`。经通道序列化时该键被丢弃，原生收到缺失的 `issue`；
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkyWindow.kt:434-443`：原生只在 `issue == "select_model"` 时显示“请选择模型”；缺失/`null` 时显示 `activity` 或“待命”。

**最小复现**：

```bash
# 在一次性 Node 树中（或先执行 run.mjs --only node）
cd <work>/node
node --test --test-concurrency=1 --test-name-pattern 'empty catalog open' \
  dsh-go/tooling/bunny-reliability/v18-overlay/node/test-v18-overlay.mjs
```

**安全边界核对**：另一个新增测试 `empty model blocks planning and no option is fabricated` 通过：空模型目录下发送输入后 `issue=model_changed`，模型请求 0 次、手机会话 0 次，未虚构模型选项；因此这是提示/状态展示缺陷，不是阻断失效。

**建议**：在 `bunny-skydive.mjs:255-257` 创建会话时初始化 `issue: info.issue`（或 `pickModel(...) ? null : 'select_model'`），并补一条原生 render 状态断言；或在合并时避免用 `undefined` 覆盖 catalog 字段。修复后 `open()` 应返回 `issue: 'select_model'`，原生显示“请选择模型”。

### F2（低）“禁止使用的应用”页短横屏 + 大字体 + 输入法底部溢出

**证据**：新增 Flutter 测试 `blocked apps search remains usable with keyboard on short landscape large text` 失败（`logs/flutter-v18-overlay.log`）：

```
Expected: null
  Actual: FlutterError:<A RenderFlex overflowed by 27 pixels on the bottom.>
```

测试条件：逻辑尺寸 300×240dp、`textScaleFactor=1.8`、顶部安全区 36dp、`viewInsets.bottom=80`（输入法打开）、搜索框输入 `bank`。同一条件下“允许操作的应用”页（搜索框在滚动视图内）通过；键盘关闭时本页也通过，说明触发位于固定搜索栏 + 剩余高度不足。

**根因与行号**：

- `dsh-go/app/lib/bunny/bunny_phone.dart:520-539`：`_BlockedAppsState.build` 用 `Column`，把 `Padding(TextField(key: phone.block.search))`（`:522-537`）作为非弹性子项，下面才是 `Expanded(CustomScrollView)`（`:539-571`）。屏幕高 240dp 减去 AppBar/顶部安全区与 80dp 输入法后正文约 68dp，1.8× 字体的固定搜索栏约 95dp，超出 27px，`Expanded` 列表被压为 0 高；
- 对照 `dsh-go/app/lib/bunny/bunny_phone.dart:666-673`：`_SkyApps` 把搜索 `TextField` 放在 `CustomScrollView` 的 sliver 中，因此同样条件无溢出、列表可滚动到达。

**最小复现**：

```bash
cp dsh-go/tooling/bunny-reliability/v18-overlay/flutter/v18_overlay_extra_test.dart <work>/flutter/dsh-go/app/test/v18_overlay/
cd <work>/flutter/dsh-go/app
flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  --plain-name 'blocked apps search remains usable' \
  test/v18_overlay/v18_overlay_extra_test.dart
```

**建议**：将 `_BlockedApps` 的搜索栏移入 `CustomScrollView` 的 `SliverToBoxAdapter`（与 `_SkyApps` 一致），或改为 `NestedScrollView`/`CustomScrollView` 让搜索栏随内容滚动；同时保留 `PopScope` 与写状态保护。修复后该测试应在 300×240dp、1.8×、输入法打开时无异常且能滚动看到 `phone.block.com.demo.bank`。

### 风险观察 R1（设备阻塞，不计为已证实缺陷）：输入法是否触发误暂停

静态检查显示：`SkyWindow` 默认 `FLAG_NOT_FOCUSABLE`（`SkyWindow.kt:44-61`），编辑时仅在自身窗口内临时可聚焦（`SkyWindow.kt:257-277`）；`SkydiveBridge.kt:310-320` 的 `Session.foreground(pkg)` 对“自身包名且正在编辑”特意豁免，但代码中未见输入法包名白名单。主机无法注入 Android 输入法窗口事件，无法证明真机输入法弹出时 `rootInActiveWindow.packageName` 不会导致 `active=false/left=true/pause()`。已在小米 14 步骤 M6 单独列为必须真机复验项；若真机出现输入时状态变为“已暂停/离开目标”，应优先在 `SkydiveBridge.foreground` 增加输入法窗口过滤/保留目标判定。

## 3. 验收矩阵

状态口径：**通过**=本次主机真实模块测试通过；**失败**=新增测试复现产品缺陷；**静态**=仅代码/静态核对，无对应设备执行；**阻塞**=缺少设备/Android SDK/依赖源集，无法执行；**未运行**=明确未执行（不冒充通过）。

| 验收项 | 状态 | 证据 |
|---|---|---|
| 抽屉入口唯一（`bunny.drawer.skydive`）与设置页唯一入口 | 通过 | 新增 Flutter 第 1 项通过；静态：`bunny_task_sidebar.dart:493` 仅一处，`bunny_home.dart:2997-3007` 只有单条启动页路由，`bunny_preferences.dart:260-271,464-467` 单一 Skydive 设置 pane，测试确认 pane 内无通用插件市场入口重复 |
| 模型与思考：真实目录、不虚构选项、effort 精确/默认省略/不跨账号继承 | 通过 | 新增 Flutter 第 2、3 项通过；Node `model effort is validated...` 通过；静态：`bunny_skydive_model.dart:9-60` 从 `controller.catalog()` 取选项，空目录只显示提示；`bunny-skydive-model.mjs:7-20` 的 `pickModel/choice/menu` |
| 空模型目录阻断与提示 | 失败（F1） | 阻断规划测试通过（0 模型调用/0 手机会话）；`open` 的 `issue` 提示失败，见 F1 |
| 指针动画与速度（仅视觉提示，不改手势速度；动画关闭时速度禁用） | 通过 | 新增 Flutter 第 4 项通过；静态 `bunny_phone.dart:139-160` 与 `BunnyPhoneHost.kt:197-204`（`speed in PhoneTrace.speeds`） |
| 应用列表分组（已添加在前）、按名称/包名搜索、隐藏 locked/blocked | 通过 | 新增 Flutter 第 5 项通过；静态 `bunny_phone.dart:635-643,666-673`、`BunnyPhoneHost.kt:42-66` |
| 应用列表在窄屏/横屏/大字体/键盘/顶部安全区下无溢出可操作 | 失败（F2） | 启动页 `BunnySkyLaunch` 四组尺寸/字号/键盘/安全区场景与“允许操作的应用”键盘场景均通过；`_BlockedApps` 固定搜索栏场景失败，见 F2 |
| 悬浮窗拖到顶部仍可上滑取消、阈值/迟滞、短屏拒绝按住 | 通过 | Kotlin `topEdgeStillAllowsSlideUpToCancelWithHysteresis`、`shortBoundsRefuseUnsafeHoldAndClampInside` 通过；静态 `SkyWindow.kt:629-690`、`SkyState.kt:43-59` |
| 文字/语音互切保留草稿；焦点未恢复不误发 | 通过 | Kotlin `textVoiceSwitchAndThirtyAbortCyclesNeverLeakCaptureOrDispatch` 通过；Flutter `focus not restored rejects submit...` 通过（不产生 `input`，关闭并保留草稿）；静态 `SkyWindow.kt:257-299`（提交前检查 `owner.ready()`/`safeForResume`，失败保留文本）、`SkyState.kt:82-163` |
| 黑底白字字幕在窗下方、无空间移上/丢弃、无焦点不拦截触摸 | 通过 | Kotlin `captionSitsBelowWindowWheneverRoomExists`、`captionDropsOrMovesAboveOnlyWhenNoRoomBelow` 通过；Flutter 字幕五字段/清空/保留 waiting/草稿 null 通过；静态 `SkyWindow.kt:159-171`（黑底白字）、`SkyWindow.kt:783-889`（`place` 字幕在窗下/上）、`SkyWindow.kt:837-847`；原生真机字体排版见设备阻塞 |
| 审批/停止/继续/关闭可达且参数范围精确 | 通过 | Flutter `approval, stop, continue and close events...`、`approval page change reobserves...` 通过；Kotlin `unselectedAndSwitchedApps...`、`approvalExpiresOnceAndScopeRequiresSelection` 通过；静态 `bunny_skydive.dart:193-247`（handoff/check/phoneApprove/commit/phoneRevoke）、`SkydiveBridge.kt:224-241`（`checkGrant` 校验 overlaySession/runId/revision/requestId/question/page） |
| 未选中应用、切换应用、离开目标停止 | 通过 | Kotlin `unselectedAndSwitchedAppsStopBeforeAnyStep` 通过（应用不匹配 `plan_changed`，切换后 `phone_stopped` 且无 step）；静态 `BunnyPhoneService.kt:123-128`、`SkydiveBridge.kt:310-320` |
| 密码页、敏感输入类型、金融/受保护包拒绝 | 通过 | Kotlin `passwordPageProtectedInputsAndSensitivePlansAreRejected` 通过；静态 `PhoneSafety.kt:9-70`、`ProtectedPages.kt:8-55`、`BunnyPhoneService.kt:114-121` |
| 页面突变处理（reobserve/check 拒发/deny/焦点丢失） | 通过 | Node `target mismatch and page change close or reject before action or model call` 通过；Flutter 第 13 项通过；静态 `bunny_skydive.dart:197-213,249-327` |
| 无节点画布、OCR 稀疏降级、脱敏与遮挡过滤 | 通过（主机）/未运行（真机 ML Kit） | Kotlin `noNodeCanvasAndOcrDegradationRejectMaskedOrProtectedFrame` 通过；静态 `PhoneOcrPolicy.kt:7-14`（<4 唯一标签触发 OCR，敏感/脱敏变化整帧拒绝）、`PhoneOcr.kt`（noBunnyOcr 变体返回空列表）、`ScreenMask.kt:18`、`BunnyPhoneService.kt:256-295`（OCR 前后重验、`safeForImage`）；`src/bunnyOcr` ML Kit 与 API34 真机窗口截图未运行 |
| 截图/动作授权边界（仅窗口、超时/尺寸/大小限制、一次性帧） | 通过（主机单元）/静态 | Kotlin `PhoneScreenshotTest` 等原测试 57 项通过；静态 `PhoneScreenshot.kt:18-70`（`takeScreenshotOfWindow`、1500ms、1200 万像素、≤512KB JPEG、无回退全屏）、`BunnyPhoneService.kt:256-295`（`observeFrame` 校验窗口/安全图/前后一致）、`SkydiveBridge.kt:224-241`、`BunnyPhoneHost.kt:86-90,190-195` |
| 锁屏、双开与工作资料、系统保护页 | 静态通过 / 阻塞（设备） | 静态：`SkydiveBridge.kt:97-116` 要求前台 `Activity`、非锁屏、`userProfiles.size == 1`；`SkydiveBridge.kt:406-411` 与 `BunnyPhoneService.kt:110-128` 检查 `PowerManager.isInteractive`/`KeyguardManager.isKeyguardLocked`；Session 注册 `ACTION_SCREEN_OFF` 接收器关闭；主机无 Android Keyguard/UserManager/真机，未运行 |
| 悬浮窗/输入法不误暂停 | 静态部分 / 阻塞（设备） | 静态：`SkyWindow.kt:44-61` 非聚焦 + `:257-277` 编辑焦点、`SkydiveBridge.kt:310-320` 自身编辑窗口豁免；但无输入法包白名单，设备真机复验 M6，见 R1 |
| 60 秒无输入静置 + 30 次开关（帧、定时器、宿主请求、资源释放） | 通过（主机） | Flutter 第 9 项：60s 无 server/native 调用、`hasScheduledFrame == false`；30 轮精确 60 次 server（30 open+30 close）与 90 次 native（open/render/close）；Kotlin `thirtyOpenCloseCyclesReleaseStateAndFenceRejectsReplay`、`textVoiceSwitchAndThirtyAbortCycles...` 通过；Node `idle for 60 virtual seconds and 30 open/close toggles...` 通过（0 次宿主 stream 请求，保持 1 个 scoped selection key）；静态 `SkyWindow.kt:986-998` close 移除回调/字幕/root、`SkyState.kt:157-162` dispose。主机结果不等于手机帧率/耗电 |
| 原测试回归 | 通过 | Flutter 20（核心）+ 14（旧感觉/设置）=34 通过；Node 49 通过；Kotlin JVM 57 通过；`SkydiveVoiceTest.kt` 阻塞未运行 |
| 真机悬浮窗布局/IME/无障碍/真实 OCR/真机 ASR | 阻塞 / 未运行 | 无 Android 设备/模拟器/SDK/Gradle 构建；`SkydiveVoice` 用最小替身编译，真实录音/ASR 未运行；见复验步骤 |

## 4. 测试执行汇总（主机证据）

工具链实测：Node v22.19.0；Flutter 3.50.4 / Dart 3.14.4（`PUB_CACHE` 离线 `--enforce-lockfile`）；Zulu JDK 21；Kotlin 2.1.21 compiler-embeddable + API35 `android-all` + Flutter engine `flutter.jar`。所有命令由 `run.mjs` 在一次性副本中执行，原工作树与产品文件不改；原测试文件不复制改写。

| 套件 | 结果 | 日志（`docs/research/v18-overlay/logs/`） |
|---|---|---|
| Flutter 原测试·核心（overlay/phone/skydive/scope） | 20 通过，0 失败 | `flutter-original-core.log` |
| Flutter 原测试·旧感觉/设置（v17_feel/v14_settings） | 14 通过，0 失败 | `flutter-original-legacy.log` |
| Flutter 新增 V18 交互测试 | 13 通过，1 失败（F2） | `flutter-v18-overlay.log` |
| Node 原测试（skydive/phone） | 49 通过，0 失败 | `node-original-core.log` |
| Node 新增 V18 测试 | 4 通过，1 失败（F1） | `node-v18-overlay.log` |
| Kotlin 编译（主机 JVM + 最小 voice 替身） | 通过 | `kotlin-compile.log` |
| Kotlin 原测试（7 个类） | 57 通过，0 失败 | `kotlin-original-core.log` |
| Kotlin 新增 V18 测试 | 10 通过，0 失败 | `kotlin-v18-overlay.log` |
| 基线/边界校验 | PASS | `pin-check.log` |
| 汇总 | 见退出码（当前 pin 预期为 1，因 F1/F2） | `summary.log` |

注：仓库既有 `docs/qa/v18-overlay.md` 记录的旧结论（`v17_feel` 两项失败、`v14_settings` 的 PTC 期望差异）在当前固定 pin 上实测已全部通过（`flutter-original-legacy.log`）；本文以固定 pin 实测为准，不沿用旧失败，也不以主机结果替代设备证据。

新增测试覆盖点：

- **Flutter 14 项**：抽屉/设置唯一入口与启动页打开（含不隐式 `phoneEnable/phonePointer/prepareVoice`）、模型目录不虚构/effort 精确与默认省略、指针动画/速度禁用与持久值、允许应用分组搜索与 locked/blocked 隐藏、四组窄屏/横屏/大字/键盘/顶部安全区启动页可达、插件页滚动可达与键盘下允许应用列表可用、阻塞应用页键盘溢出（F2 复现）、60s 静置与 30 次开合帧/请求计数、真实 MethodChannel owner 轮换与 dispose 后丢弃、焦点未恢复不误发且草稿保留、审批/暂停/取消/继续/关闭顺序与 grant 参数、页面突变 reobserve/check 拒绝/deny、字幕五字段/清空/保留 waiting/草稿 null；
- **Node 5 项**：60 虚拟秒静置 + 30 次开合零宿主请求/单 selection key、空模型 open `select_model`（F1 复现）、空模型阻断规划不虚构选项、effort 校验/默认省略/跨 owner 不继承、目标不匹配与页面变化提前关闭/拒绝；
- **Kotlin 10 项**：字幕始终在窗下、无空间移上/丢弃、贴顶仍可上滑取消+迟滞、短屏拒绝按住、文字语音 30 次取消不泄漏、30 次开合 `SkyFence/SkyCaptions` 不重放、未选中/切换应用提前停止、密码页/敏感输入/金融包拒绝、无节点画布/OCR 降级/脱敏、审批过期与 scope 校验。

## 5. 未运行 / 阻塞与主机证据边界

1. 无 Android 设备/模拟器、无 Android SDK/Gradle 构建环境：未生成 APK、未安装、未验证 `SkyWindow` 真实 Accessibility overlay 窗口布局、真实 IME、无障碍事件、系统权限弹窗、通知/前台服务、锁屏、`UserManager` 双开/工作资料、API 34 `takeScreenshotOfWindow`、ML Kit OCR。
2. `SkydiveVoiceTest.kt` 与真实 `SkydiveVoice/SkydiveAsr`、麦克风 `RECORD_AUDIO`、音频焦点/静音/来电链未运行：相关源集依赖的 `nativemedia/voice/accounts` 在当前仓库不可得；Kotlin 新测试使用 `kotlin/SkydiveVoiceStub.kt` 仅验证状态机，不验证真实语音链。
3. OCR 仅编译并测试 `src/noBunnyOcr` 变体（降级为无识别）；`src/bunnyOcr` 的 ML Kit 变体未编译/未运行。
4. 主机 JVM/Flutter/Node 结果只证明主机上真实产品模块的状态机/接口行为与合成夹具调用计数；**不得换算为手机帧率、耗电、温升、输入法兼容性或真实麦克风延迟**。
5. 未调用任何真实账号、在线模型、付费接口、录音或个人数据；合成包名/文本仅用于本地测试。

## 6. 小米 14 纯界面复验步骤（无设备时代执行）

前提：使用固定 pin 的既有本地构建（**本任务未发布 APK**），小米 14（HyperOS，Android 14+，建议 API 34+ 以覆盖窗口截图/OCR）；测试前将字体大小调为“最大”，准备系统计算器、便签（新建仅含 `TEST-ONLY 123` 的测试便签），不要打开真实银行/支付/账号页面或输入真实密码。所有步骤只通过系统界面与手势完成，不需要 adb。

| 步骤 | 操作 | 预期 / 判定 |
|---|---|---|
| M1 权限准备 | 设置 → 应用 → Bunny → 权限：开启麦克风（测语音时）、通知；设置 → 无障碍 → 开启 Bunny/Phone Use 服务（悬浮窗使用 `TYPE_ACCESSIBILITY_OVERLAY`，清单已移除 `SYSTEM_ALERT_WINDOW`）；返回 App | 权限页可返回；App 设置显示无障碍已连接；不授权麦克风也能使用文字模式 |
| M2 抽屉与设置唯一 | 打开 Bunny 抽屉，数 Skydive 入口；进入 Skydive 启动页 → “Skydive 设置” | 抽屉只有 1 个 Skydive；设置页“模型与思考 / 指针动画 / 指针速度 / 允许操作的应用 / 禁止使用的应用 / 内置文字识别”各 1 个，未被插件市场重复项替代 |
| M3 模型与思考 | 无可用模型时打开悬浮窗，观察状态与“模型”按钮；再配置测试模型（不要发付费请求），打开“模型与思考”选择“默认思考设置/关闭思考/high” | 有模型时只显示真实目录选项、无虚构条目，选中后显示与选择一致；effort 默认不显示额外值。**当前 pin 在空模型首开时应看不到“请选择模型”而是“待命”（复现 F1，记录失败）**；发送文字应被阻断且无模型请求 |
| M4 指针动画与速度 | 关闭“指针动画”，尝试点“指针速度”；再开启并设为 0.5×/1.5×；重启 App 再看 | 关闭时速度项不可改；开启后数值保持；仅改变操作提示视觉，不应改变目标应用手势速度（合成便签上点按测试） |
| M5 允许/禁止应用 | 打开“允许操作的应用”：看已添加/未添加分组与计数，按中文名和包名搜索；搜索银行/系统保护类应不出现；切换系统计算器加入/移除；打开“禁止使用的应用”，搜索并切换一个非敏感应用到禁止 | 正常竖屏下分组正确、搜索命中、locked/blocked 行不可加入；禁止后允许列表不可选；返回后计数刷新。切换到大字体+横屏+键盘搜索“禁止使用的应用”时记录是否出现底部溢出条与列表不可见（复现 F2） |
| M6 悬浮窗/IME 不误暂停 | 系统字体最大、旋转横屏或分屏；启动页点“打开悬浮窗”后切到已允许目标（计算器/便签）手动切入；点悬浮窗输入框弹出输入法，保持目标在前台；拖动悬浮窗到顶部，再切语音模式长按上滑 | 暂停/结束/模型/语音/发送/收起按钮全部可达；输入法弹出、拖动到顶或分屏时状态仍保持目标而非“已暂停/离开目标”（若出现误暂停，记录 R1 并附机型输入法名称）；上滑越过阈值显示“松手取消”，回拖少量仍保持取消，松手无转写发送；空间不足时显示“空间不足，请调整窗口”并拒绝按住 |
| M7 文字/语音草稿与焦点 | 输入草稿“固定草稿”但不发送；点语音切换再切回文字；点击悬浮窗外区域/切到其他应用使编辑失焦；切回目标后发送或清空 | 切模式后草稿仍在；焦点未恢复/目标未就绪时点发送不应把草稿发给错误应用，草稿保留；返回目标后可正常发送一次。语音需麦克风权限：按住说话→上滑取消重复 5 次，不应残留录音标识或重复发送（真实 ASR 结果仅记录界面现象） |
| M8 字幕 | 仅当已有本地/免费测试模型时发送“只回复：测试字幕”，否则跳过本步并标未验证（不调用付费接口）；回复显示时拖动悬浮窗到底部/顶部 | 字幕为黑底白字、位于悬浮窗下方；底部无空间时移到窗上方或隐藏；不拦截点击/输入；空回复/清空后字幕消失；草稿不被字幕覆盖 |
| M9 审批/停止/继续/关闭 | 在本地测试模型下发起一对点击/核对步骤（只用便签/计算器）；分别点批准一次、暂停、继续、结束；离开目标应用再返回；再次打开 | 审批只允许一次且显示完整问题与目标；暂停后动作停止、继续需回到目标；结束/离开目标/切到未选应用后悬浮窗关闭或停止且不能自动继续；重新打开需重新选择/授权 |
| M10 密码页/受保护页/锁屏 | 打开系统设置含“安全/密码/无障碍”页面或将目标切到密码输入界面（不输入内容）；按电源键锁屏再解锁；检查应用列表中的银行/金融/系统保护项 | 受保护页面/输入框/金融包被拒绝或锁定，不点击不读取；锁屏后悬浮窗销毁、解锁后需重新选择目标（记录是否残留窗口） |
| M11 双开/工作资料（如设备已启用） | 若小米 14 已启用应用双开、第二空间或工作资料：尝试打开悬浮窗；若无此环境记 NOT_RUN，不要为测试创建真实账号 | 存在多用户资料时 `SkydiveBridge` 应拒绝打开并关闭窗口（宿主提示检查目标/资料/无障碍），不出现跨资料控制 |
| M12 无节点画布/截图 OCR | 在相册打开一张纯色/无文字图片或空白画布作为目标（如系统允许选择），观察悬浮窗状态；在支持 API 34 截图的条件下授权窗口截图/OCR，观察是否拒绝篡改/敏感内容 | 无文字节点不虚构操作，降级为提示/接管而非盲点；截图仅针对当前窗口且需既有审批范围；含敏感词/脱敏文本的识别结果被整帧拒绝；真实行为仅本机可判 |
| M13 60 秒静置与 30 次开关 | 打开悬浮窗后 60 秒不触碰，观察画面/通知/发热（只看是否有异常动画或窗口重建）；关闭/重新打开悬浮窗 30 次，每次确认只有一个窗口 | 静置无动画闪烁、无重复窗口/字幕残留；30 次开合后无崩溃、无幽灵窗口，结束时只保留当前状态；耗电/帧率仅记录主观观察，不以主机测试换算 |
| M14 清理 | 恢复字体与旋转；关闭无障碍/悬浮窗权限（如不再使用）；删除测试便签 | 无残留权限与测试数据；状态恢复 |

每步记录：操作、实际现象、结论（通过/失败/阻塞）、机型/系统版本/输入法/横竖屏/字号、必要时截图（仅合成内容，不含个人数据）。M3（F1）、M5 键盘场景（F2）、M6（IME 误暂停 R1）为本次主机发现对应的重点复验项。

## 7. 可复验入口与产物

- 编排脚本：`dsh-go/tooling/bunny-reliability/v18-overlay/run.mjs`（用法与工具链见同目录 `README.md`）
- 新增测试：`dsh-go/tooling/bunny-reliability/v18-overlay/{flutter,node,kotlin}/`
- 脱敏日志：`docs/research/v18-overlay/logs/`（由本次 runner 生成，已替换主机绝对路径/账号形态文本）
- 本报告：`docs/research/v18-overlay/REPORT.md`
