<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20-C · Skydive 设置、启动与悬浮窗

固定基线 fix/v19-combined `daf249f767cf14c05bce812efe89f8b3be99f2a4`，远端同 SHA。分支 feat/v20-skydive-ui，产品和测试提交 `08d96db530e7a48134b455b3845c5beabe939677`。后续提交只含交接文档。

## 可复现结果

源路径相对 dsh-go/app，Kotlin 文件位于 android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot。

- 修复前，去掉 phoneState.app、保留 enabled + connected 和现有窗口，找不到 Return to overlay。安装和禁用流程仍出现 Allowed app、Choose one app。首次宿主回归 20 通过、3 失败。修复后 lib/bunny/bunny_phone.dart:220、290、571 共用禁止列表，开窗只依赖开启与连接。BunnyHome 原有 open 回调保留，未增加授权、启动或录音通道。普通 Phone Use 的自动审批仍保守核对原始 app 与请求。
- 设置入口沿用 lib/bunny/bunny_preferences.dart:260–274。两种模式共享控制组件。bunny_phone.dart:343–503 按包名读图标，页面级最多 48 项，受保护项用盾牌和锁。搜索按名称或包名，打开开关写 blocked=true，按宿主返回集合更新。保留 MiniCPM 配置和官方外链，去掉赠送、签到文案。
- SkyWindow.kt:396–458 分开前台可用性与执行器暂停确认。连续 100 次 AVAILABLE 在展示状态层产生 0 次变更，过期序号不回滚。受限清掉待展示内容、收回输入焦点并取消当前按压，保留草稿。暂停未确认仅显示正在暂停，确认后才可显示动作已暂停。恢复到普通页面不会自动继续。DuplexPanel.kt:91、199 和 DuplexState.kt:255 丢弃受限轮次与迟到整句，保留麦克风、播放与会话结束的独立控制。
- SkyWindow.kt:54、163–168、799、952、989 沿用不截触摸字幕及安全区，双模式黑底直角白字，字幕位置和宽度没变就不重复调用窗口更新。固定紧急行在 API 26+ 限制标签尺寸。无新增计时器或轮询。54 组纯几何输入覆盖左右边界、窄屏、横屏、键盘压缩、模拟刘海和手势留边、不同控件和字幕高度。不是 Android 实际测量或帧率数据。

## A / B 接线与验收边界

**BLOCKED** 独立基线的原生端仍检查预选目标。SkydiveBridge.kt:108 无 target 会拒绝开窗，334–345 普通切换也会设置 left、暂停、清目标，426 仍有旧恢复提示。BunnyPhoneHost.kt:220 仍要求 permitted。未改这些策略或在 UI 自动添加应用。仅合 C 无法实现跨应用执行，禁止把界面就绪当授权成功。

1. A 保持 phoneRestrictions 的 package/name/locked/blocked 和 phoneBlock 的 app/blocked 回执。由 A 在开窗时分离会话与前台应用，不再依赖预选。受限时先在原生阻断读取、截图、排队动作和旧审批。每个会话主线程调用 `window.foreground(epoch, SkyAccess.BLOCKED)` 或 PROTECTED / UNAVAILABLE，epoch 为会话内严格递增非负 Long。随后沿用 Session.pause()、window.paused(safe) 和安全点回调。不可拿 UI 状态做授权。
2. 普通切换经原生复核后调用 `window.foreground(epoch, SkyAccess.AVAILABLE)`，保留现有 targetReady() 通知。不要调用不可恢复的 leftTarget() 或发 targetLost，后者仍会让 bunny_skydive.dart:252 关闭旧会话。用户继续时仍需原生复核，成功后才调 resumed()。旧宿主失效仍走关闭或禁用。
3. B 复核 DuplexLink.kt:103 的目标绑定及 Agent 计划、旧事件和授权失效。普通切换保留会话，禁止把原页面坐标与旧授权带往新页面。受限页面无画面进入流须由 A/B 在采集前保证，隐藏字幕无法保证此项。

## 验证

Linux x86_64，Flutter 3.47.7、Dart 3.13.5，复用宿主缓存，SDK test_api 0.7.12 与锁定 0.7.14 有差异。JDK 21、Kotlin 2.1.21、JUnit 4.13.2、API 35 android-all、Flutter embedding、AndroidX core、org.json，编译 noBunnyOcr 源集。仅合成数据和 127.0.0.1 回环。复现命令从仓库根执行，JVM 夹具的 CP 含上述 jar 和 Kotlin 编译器依赖。

```bash
(cd dsh-go/app && flutter test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{overlay,phone,duplex,skydive,skydive_scope}_test.dart)
(cd dsh-go/app && dart analyze lib/bunny/bunny_{phone,duplex}.dart test/bots/bunny_{duplex,overlay,phone,skydive_scope}_test.dart)
CP="$CP" bash "$DIR/evidence/jvm.sh"
```

**NOT_RUN** 严格锁依赖、ARM64 真机和真实无障碍服务、收费连接、实体录音、系统合成层绘制及功耗。未打 APK。集成后用两个普通测试应用和一个手动禁止应用，从无预选开窗，切到第二个普通应用检查会话与草稿，进入禁止应用核对零读取、零帧、零新动作和安全点回执。返回后手动继续，再检查大字、旋转、键盘、两侧拖动、上滑取消、收起停止、单独静音和结束释放。

**PASS** Flutter 5 文件 25 项（最终运行器约 49 秒，含两种模式按需授权、恢复、黑名单、搜索、图标缓存、手势事件与配置），Dart 6 文件分析无问题。JVM 78 项（1.690 秒），含 SkyPresentation、SkyState、Phone、语音、DuplexControls 与字幕。另跑 EngineTest 本地回环 11 项（6.744 秒），含 120 个加速合成单元、静音、独立播放、断开及撤权。JVM 时间不含编译。Flutter 的 10 分钟空闲推进为模拟时间，列表图标仅请求两个普通包各一次。静止重绘仅审查代码，未做真机计数。

**FAIL** 最终上述套件无失败。首次 Flutter 红测、引入 SkyPresentation 前缺符号的编译失败以及首次分析警告均已修复，不计为通过项。JVM 编译仍有三个 Android 弃用警告。
