<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20-B 跨应用执行和全双工连续性

基线 fix/v19-combined @ daf249f767cf14c05bce812efe89f8b3be99f2a4。B 只交付控制器、桥接、工具协议和替身测试。本分支没有 A 的 Android 黑名单实现。未安装策略时两种 Skydive 均不向模型提供 switch_app，跨应用请求拒绝，原有单窗口操作保留 V19 检查。不要将宿主回放视为手机跨应用实测。

## 联合接线

- 普通模式经 BunnySkydiveController、/bunny/skydive、bunny-skydive-model.mjs 和 bunny-skydive.mjs 执行。先取当前 target 及 skyCapabilities。switch_app 只收精确包名 target，回到上个应用时使用 previousApp。候选需过 Node check、用户审批、原生来源页面和策略复核、SkyFence 交接。新 targetId 生效后只生成一次新的 observe 审批。沿用原 run、历史和目标，旧页面凭据不能执行。
- 全双工经 DuplexHost、bunny_duplex_agent.dart、/bunny/duplex、duplexBridge 和 DuplexLink 分发。begin.navigation 来自原生，Node 和 Kotlin 分别裁剪能力。mobile_batch 中 switch_app 必须独占一批。allowed 只包含当前包和经策略校验的候选包，不向模型导出已安装应用列表。approve、grant 和实际调度分别核验。成功后要求 observe 和新授权，返回旧包也不得复用旧 targetId。
- 保留会话、语音与输入协议。窗口截图按采集时的包名和 targetId 绑定，排队帧发送前仍执行原引擎的 current 和 valid 检查。无法证明安全、尺寸变化或取帧失败时沿用引擎终止行为，不填旧图、不自动按网络失联重连。仅明确 timeout、context_exhausted、network_lost 可在通话内换会话，最多两次。恢复摘要含最近应用、动作、目标、约束、未完成事项与未知回执，恢复后重新观察。未确认的切换不记成功，未知结果需本地确认。
- 人声活动、音频和一般回复不能取消动作。明确控制请求审批与活动批次分别保存期限和凭据。控制审批拒绝或超时不撤销活动批次。已发出步骤等待回执，不启动下一步。停止和权限撤销优先。迟到的 revoke 只清理匹配的授权。

## A 组接口

在 bot 包为 SkyNavigation.policy 安装 SkyAppPolicy 实现，生命周期覆盖整个窗口，账号或权限撤销时主动终止原生采集、手势、待批项和会话。安装或撤下策略后不得沿用旧租约。

| 方法 | 行为 |
|---|---|
| session(id) | 只返回与本机账号、配置和当前窗口绑定的 SkydiveBridge.Session。已撤销、死亡或错误作用域返回 null。 |
| allowed(id, app) | 以统一黑名单、系统保护规则和权限状态判定。对当前包还需验证前台窗口和受保护页面。该方法和 session 会在媒体线程调用，需线程安全，不能等待 UI。 |
| switchApp(id, sourceId, destination, deadline, current, complete) | 在主线程检查 current()、原目标、单调时钟期限和目标权限，废弃旧动作授权，再通过受控 Android 路径打开目标。只在前台稳定、安全且凭据已更新后于主线程调用 complete(true)。失败或不确定调用 complete(false)。不得在迟到回调里重新发起操作。 |

A 还需将 SkydiveBridge.Session 的固定 target、targetId、foreground 离开即关闭逻辑与 BunnyPhoneHost.target/inScope 接到相同的授权状态。合法交接保持 Session 对象、账号绑定、SkyFence 和原生录音会话，原子发布新包、新 targetId 及页面版本。每次返回同一包也要生成新标识。意外跳转、锁屏、黑名单或受保护页面必须就地停止。不得为了维持连接放宽 streamAllowed、safeForResume、截图 OCR 或执行前检查。动作回执未明确前禁止重复启动。

## C 组接口

普通审批沿用 SkyWindow 识别的 phone_flow 卡，带 destination、commandId、nextRunId 和来源页面。切换卡与后续观察卡分别审批。普通模式用现有 bunny/duplex 的 dispatch 转发 skyCapabilities 与 skySwitch，不启动音视频。全双工继续按 attempt 转发 begin、event、confirm 和 end。设置、界面和悬浮窗代码归 C，B 仅在 DuplexHost 的 begin 转发原生能力位。

## 浏览器边界

| 入口 | 实际能力 |
|---|---|
| 普通 Skydive | control、当前窗口 phone_flow 和有策略时的 switch_app。没有独立 browser 函数。 |
| Android 全双工 | mobile_batch、观察、任务状态、控制和记忆。Node 默认不注册 browser，执行层也拒绝伪造调用，DuplexLink 继续过滤。 |
| Bunny 主聊天及任务 | 现有内置浏览器经 browserStatus、bindBrowserSession、reserveBrowser、browserResult 和 Android BrowserLease 管理。页面租约、审批和手动接管独立。测试替身可明确启用浏览器端口。 |

打开普通浏览器包仅代表前台应用切换，不获得 DOM、脚本或内置浏览器租约。原生 WebView 和敏感页面限制仍有效。没有新增无头浏览器、额外意图模型或 ASR。

## 宿主验证

在 dsh-go/tooling/android-node-probe 执行。Node 24.22.3 共 111 项通过，其中 Skydive 23 项、全双工 28 项。Dart 3.14.5 的全双工桥及其测试分析通过，媒体过滤与急停断言通过。普通 Dart 桥用临时 Flutter MethodChannel 替身分析和回放，覆盖成功、拒绝、重复和迟到回执。Kotlin 2.1.21、JVM 17 目标、Android 35 stubs 与 org.json 20240303 编译实际 DuplexLink、SkyNavigation、SkyFence 等，策略、时钟、Flutter、设备和引擎使用 fixtures/navigation 替身。JVM 回放覆盖未安装策略、等待授权、拒绝、成功轮换、重复回调与过期来源。

```sh
node --test test-bunny-{skydive,duplex,phone,browser,browser-session,browser-v4,preview-ask}.mjs
dart analyze test-bunny-duplex.dart ../../app/lib/bunny/bunny_duplex_agent.dart
dart --enable-asserts test-bunny-duplex.dart
dart --packages=../../app/.dart_tool/package_config.json --enable-asserts test-bunny-navigation.dart
ANDROID_JAR=/path/to/android.jar JSON_JAR=/path/to/json.jar bash test-bunny-navigation-jvm.sh
```

普通 Dart 命令列出 Flutter 依赖齐备时的入口。此次本机没有完整 Flutter SDK。未做 Flutter 整体分析、Gradle、APK、付费模型或真机验证。联合验收需覆盖两种模式在不同包间往返、启动过渡帧、旋转及分辨率改变、锁屏和保护页面阻断、黑名单实时撤销、审批并发、同一连接连续输入和断线后未知结果确认。
