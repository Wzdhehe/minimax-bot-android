# V20-A · Skydive 原生访问策略

固定起点 fix/v19-combined @ daf249f767cf14c05bce812efe89f8b3be99f2a4。独立分支 feat/v20-skydive-policy。仅 Android Bunny Preview。没有改 Flutter、Node、DuplexLink、协议引擎或清单权限。

## 对照与边界

- V19 的 SkydiveBridge.openWindow:107 强制 BunnyPhoneHost.target，后者要求存储 app 和 permitted。Session.foreground:334 在离开后设永久 left、暂停、删除 app，SkyWindow.leftTarget 永久禁用。固定基线提取原 PhoneScope.matches，空允许列表对普通合成包的默认允许断言失败 1/1。旧 PhonePointerTest.whitelistIsExplicitAndBlockWins 仍是非悬浮 Phone Use 的正确契约，保留原断言。
- 现在 SkydiveBridge.openWindow:94 核实 Preview、安装和启用、无障碍连接、解锁、单用户资料及原有会话互斥，允许无目标待命。BunnyPhoneHost.skyEligible 仅对该原生窗口生效。支持的普通启动应用不需要 permitted 或 app，新装应用同样按当前 PackageManager 判断。系统保护包、设置、Bunny 自身、原有风险应用分类、无法验证的应用仍不开放。手机工具权限模式、视觉许可、动作确认和一次性凭据保持独立。未开 Skydive 的普通 Phone Use 仍按原设置。
- Android 既有 typeWindowStateChanged 和 typeWindowsChanged 触发 BunnyPhoneService.refreshForeground:76，以活动根节点的包名、窗口号为准。只用根身份识别阻断范围，不在黑名单窗口遍历内容。phoneBlock 在 SharedPreferences.apply 更新内存后立即重算。未新增轮询。SkydivePolicy 在应用、可操作性或窗口改变时使旧 Page 失效，先清原生批次、待审批和交接，再更新页面。A→B→A 不复用 targetId，同一应用换窗口保留应用身份，但更换 Page 和 pageId。相同窗口的内容变化延用 page 版本检查。
- 普通路径为 target/proof → checkGrant → PhoneGate.approve/handle → WindowSession.beginForeground → snapshot/step。切换使未消费授权和活跃 surface 失效，停止后清坐标缓存；PhoneGate.capture 只在最终会话校验成功后交付标注，失败清零返回的像素。锁屏沿用 ACTION_SCREEN_OFF 停机，服务断开或禁用沿用 shutdown。敏感页由 snapshot/guard 交还用户，不让模型决定。
- 全双工 DuplexPanel 与 DuplexRequest 持有相同会话的 SkydivePolicy。切换利用已有 pauseActions(true) 清待确认、凭据和手势，不自动恢复被用户暂停的操作。BunnyPhoneService.duplexWindow:120 绑定开窗会话，每次重新获取 Page，在截图、OCR 前和帧交付时校验。PhoneScreenshot 仍仅 Android 14+ 授权窗口，旧系统无全屏替代。duplexGesture:169 确认 DuplexLink 已取得唯一执行锁，避免 back 二次抢锁，迟到结果报告 unknown。已交给 Android 的在途手势没有可靠撤回保证，绝不自动重放。

## B/C 必接

1. Flutter 的 bunny_phone.dart:729 仍以 target != null 限制 Skydive 开窗，需仅在 Skydive 入口移除预选条件，保留 enabled、connected 和权限检查。phoneState.app 可为空，不要伪造包名。phoneRestrictions / phoneBlock 继续使用 app、blocked，permitted 与 phoneSelect 只服务旧 Phone Use。
2. bunny/skydive 新增原生到 Flutter 的可选单向方法 foregroundChanged，参数 {sessionId,runId,revision,targetId?,ready}。旧 handler 可忽略。ready 只表示找到可候选的前台应用，不能当授权；收到后先作废旧异步规划，再用原 target 方法和会话三元组重取 app、targetId、pageId。重新观察后再生成计划；submit 也带 targetId，应像 pressStarted 一样核验。黑名单下不请求内容、工具或视觉。不要把切换映射到关闭会话的 targetLost。
3. bunny-skydive.mjs:309 现有逻辑遇到不同 targetId/app 会 close()，需 B 在可信前台事件后切换执行上下文、清旧 offer/截图/未执行步骤，保留原会话和暂停状态。旧命令不能继承新页身份。原生单独合入无法解除这两处上层阻断。
4. DuplexLink.kt:98–111 在主线程取动态 screen，原 same(frame) 继续保护旧批次。:212 的 tool 回调异步 post 后才取 envelope，B 应在入队前记录来源 Page 并在消费时拒绝迟到工具，禁止给旧坐标贴新页身份。:170 仍过滤 switch_app，本组只跟随实际前台，不新增自动启动应用能力。OmniEngine.kt:249、275–278 遇到截图途中页面消失或授权失效会终止连接。需要引擎组区分可安全丢弃的合法换页和真正撤权，未确认时保持拒绝，不能用旧画面补帧或后台自动重连。

## 宿主复现

Linux OpenJDK 21、Kotlin 2.2.21、目标 JVM 17。CP 包含 API 35 android.jar、Flutter embedding、Kotlin stdlib、ZXing core、JUnit 4.13.2、Hamcrest、OkHttp 4.12.0、Okio 3.6.0、MockWebServer 4.12.0、org.json 20240303。让 org.json 在 android.jar 之前，移除旧应用 classes。用完整检出或归档的 Android src，合成包名、模拟窗口和空凭据，无设备。下面用 Bash 执行。

```bash
K=dsh-go/app/android/app/src
B=kotlin/io/github/ccch1mneyyy/dsh_app/bot
D=$K/main/$B
T=$K/test/$B
pkg=io.github.ccch1mneyyy.dsh_app.bot
out=$(mktemp -d)
kotlinc -J-Xmx1450m -no-stdlib -no-reflect -jvm-target 17 -cp "$CP" \
  $D/../isolation/{ModelRequestClient,BunnyLocalFileRegistry,BunnyLocalFileBounds,BunnyLocalFileClient}.kt \
  $D/{GuestProviderCatalog,BotProviderStore,BotSettingsStore,BunnyMmx,*Phone*,Sky*,Duplex*}.kt \
  $D/../accounts/{AccountBroker,DeviceSession,AccountPanel,Profiles}.kt \
  $D/../model/{BunnyModelMedia,NativeModelBroker,NativeProvider,NativeModelPayload,NativeJsonBudget,Mmx,BunnyWeb,ProviderStream}.kt \
  $D/duplex/engine/*.kt $D/../phone/a11y/{ScreenMask,ProtectedPages,UiTree}.kt \
  $D/../nativemedia/{SpeechGate,MicArbiter}.kt $D/../voice/WavRecorder.kt \
  $(find "$K" -path '*/noBunnyOcr/*/PhoneOcr.kt') $T/{Phone*,Sky*,Duplex*}.kt -d "$out"
java -cp "$out:$CP" org.junit.runner.JUnitCore \
  $pkg.{PhoneFlowTest,PhoneSafetyTest,PhoneOcrTest,PhonePointerTest,PhoneScreenshotTest,SkyStateTest,SkyParallelTest,SkydivePolicyTest,SkydiveVoiceTest,DuplexTest}
```

SkydivePolicyTest 调用产品策略、DuplexRequest、SkyFence、PhoneGate，模拟重复前台事件、500 次 A→B→A、换窗口、黑名单开关、锁屏和断开输入、重复关闭、切换时旧授权和迟到动作、截图返回时丢弃 OCR 与清零像素。锁屏、撤权是模拟策略输入，不能替代 Android 广播或 AppOps。测试编译选 noBunnyOcr，验证逻辑及交付门禁，不验证 ML Kit 识别质量。

## 结果

- 初次复用旧宿主 classes 出现符号缺失，补齐源文件后仍有 PhoneScreenshotTest 两例 NoSuchMethodError，原因是同名 preparePayload 旧默认参数签名。移除旧应用 classes，按上文用 V19 固定源文件干净编译，保留全部原断言。仅有既有 Android API 弃用警告。
- PASS 81/81，含新增 SkydivePolicyTest 7/7，JUnit 2.55 秒。另跑未改动的 duplex.engine.EngineTest 11/11。用同一干净产品输出加引擎测试类重新联合执行，PASS 92/92，FAIL 0，9.52 秒。复现联合套件时将 $T/duplex/engine/*.kt 一同编译并在 JUnitCore 末尾追加 $pkg.duplex.engine.EngineTest。没有将基线红测计入通过数。
- NOT_RUN 完整 Gradle、APK、设备无障碍、ML Kit、实际悬浮窗、付费模型、端到端连续切换。未对已发出的系统动作作撤回承诺。黑名单生效后不可发新请求，在途 OCR 只能丢弃结果。B/C 依赖未接通前不能宣称普通模式或全双工的整段任务已经可以无缝跨应用。
- 联调最短路径为安装两个合成测试应用且不设置允许列表，试普通与全双工分别开窗，A 等审批时切 B，再回 A 验证旧批准无效。B 截图中拉黑，检查没有像素及 OCR 交付；取消拉黑只允许新观察。再测密码页、锁屏、撤销无障碍和已下发手势的迟到回调，确认没有补发、旧坐标复用或自动重连。
