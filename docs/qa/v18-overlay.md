# V18 CodexC · Skydive 控制窗交接

固定基线 origin/fix/v18-ocr 02e10e65f129121edf0537a6e538e54ed358f463，独立工作树 fix/v18-overlay。被测产品 72f1a6d06669eddf20c3760ce245c12535dfa6da。仅移动 Bunny Preview。ARM64 是目标平台，本次主机为 Linux x86_64。没有生成 APK、使用账号、录音、采集画面或调用在线模型。

## 路径与决策

- 基线的左栏缺少 bunny.drawer.skydive。打开抽屉点击该 key 的红测找到 0 项。原 bunny_preferences.dart:271 的共用偏好在执行页，:446 的授权在另一路由。现在 bunny_task_sidebar.dart:493、bunny_home.dart:2988、bunny_phone.dart:678 进入启动页，bunny_preferences.dart:259 统一偏好、原指针速度/动画、按包名的允许和禁用、显式目标、安装卸载、无障碍和按需 OCR 披露。保留通用插件市场。允许应用后仍需明确选择目标。模型与思考选项取自 A 的活跃 render，在收到 models 前不展示虚构选项。启动页不隐式开服务或要求录音。
- 基线 PhoneOverlay.kt:60,86 随单次 WindowSession 挂载和移除，BunnyPhoneService.kt:164 会启动应用。PetOverlayService 的悬浮球属于另一服务和权限生命周期，旧 phone/a11y 也不能新增为执行入口。复用 BunnyPhoneService 和 TYPE_ACCESSIBILITY_OVERLAY，保留 ProtectedPages、ScreenMask、PhoneSafety、PhoneGate、PhoneTrace 和原窗口截图/OCR 路径。BotSettingsPlugin.kt:18 仅 Preview 注册，MainActivity.kt:134,175 提供可见授权宿主。控制窗期间 WindowSession 只添加原指针，不启动应用或叠加临时停止条。独立窗口退出后普通批次沿用旧显示。
- SkyWindow.kt:252,292,556 附近的焦点与手势使用同一 EditText、同一选择区和一行互斥控件。仅新按下且布局稳定才安排长按。手指越界用 rawY 和原 pointerId，迟滞使用 scaledTouchSlop。系统中断、切换布局及多指取消。开窗、收起和切换模式不启动语音。主线程只在录音中刷新秒数，识别期间不覆盖文字。暂停与结束均可见。SkyState.kt:7 和 SkyWindow.kt:676,732 根据窗口可用区域、实测偏移、64 dp 阈值和 16 dp 余量在拖动中实时限位。API 30 起合并 Insets，26–29 降级可见区域及可用手势边距。空间不足先收选择区或键盘，再拒绝不安全的按压。
- SkyWindow.kt:158,397 的纯黑字幕随控制窗共用生命周期，使用无焦点、触摸穿透的附属绘制层。70 ms 合并快照，至多两行，按排版分页，最短 3 秒。按住期间只能调整字幕，不能挪动控制窗。SkyCaptions 退休旧回复，null 清空，省略字段保留。waitingForUser 由 A 显式结束或用户回答清除。文本必须由 A 过滤为本会话可见输出，禁止提供转写、工具参数、诊断或推理。
- SkydiveBridge.kt:189,208,252,319,354 结合 BunnyPhoneHost.kt:190、BunnyPhoneService.kt:72,118,126,329 在真实动作处拦截。启动待命，目标激活前不得下发计划。编辑时阻止观察和动作，执行前重核根窗口。离开目标立即撤批、清目标、废弃原会话执行资格，需要重选。暂停先封原生入口并清批再通知，系统调用在途返回 unknown，不能当成功。安全点指 Android 同步 performAction 返回，外部实际效果仍须重新观察。桥解绑、服务断开、锁屏、撤权或运行时退出销毁。账号隔离依赖原有 runtime 退出 BunnyPhoneHost.stop 和 A 在账号变更时 close，原生 stamp 只含进程 UID、目标、会话、轮次和 pressId，不能据 UID 推断业务账号。
- 对照 howtomakeaname/dsh-skydive 86c9c05f 的 src/voice/session.js、DeftHand 5bbae921 的 AiOverlayWindow、AgentRunOverlayBridge、AiSpeechRecognitionController、SkydiveCommandEvents 和 a13n-go 2e0ee1bb 的 session.py、live_mobile.py、spec/live-mobile.md。只参考单执行器、按需观察、失效和展开收起，未移入代码或资源。B 持有 VoiceCapture/SpeechGate/Mmx 的音频和 ASR，C 不实现第二条上传或模型链。

## 主控接线

在本分支上合入 A/B 实现后，分别 git apply --check 和 git apply 增量包 integration/A-controller.patch、integration/B-voice.patch。两者互不依赖。只应用本组产品时可以打开本地窗口和切换模式，未连接时拒绝提交或开麦。不要用测试替身替代真实端口。

1. A 导出 BunnySkydiveController(call: _taskCall)，持有唯一 Flutter event handler，open() 异步，dispose() 负责关闭。open 返回 {sessionId}，重复打开沿用返回值。render 需 sessionId、runId（空串表示待命）、非降 revision，提供 activity、modelLabel、models、selection 和可空 caption。新任务经 handoff 传旧 sessionId/runId/revision、nextRunId、commandId，只有 stopped 后才 render 新 run 并取得新计划授权。unknown 需核验，无法确认则关窗重选。不得重放。close 和 collapse 带 sessionId。event 处理异常或返回 false 会关窗。
2. **授权接点**。沿用 minimax/bot-settings 的 phoneApprove(id,question)，开窗期间由 A 在真实审批完成后额外传 overlaySession（即本次 sessionId）、runId、revision。缺失或过期拒绝。旧客户端无窗路径保留。不要给无关主聊或任务自动补当前窗口身份。任务卡仍保留，BunnyPhonePrompts 对已知活动窗抑制自动弹框。主控须联调独立任务的审批归属、显式暂停后的重新授权、敏感页面接管和切号。
3. B 在同一 bot 包提供 SkydiveVoice(context,emit)，主线程 start(sessionId,runId,revision,pressId)、finish(pressId)、cancel(pressId)、dispose()。C 先发 pressStarted，正常释放先发 pressReleased，再 finish。取消只产生一次 voiceCancelled。B 的事件必须含 type 及全部四个身份字段。recordingStarted 可附实际 maxDurationMs，C 提前 5 秒提示并在到限时丢弃，B 仍负责硬上限、静音、来电、音频焦点、前台服务和资源释放。B 未给上限时无法预警。A 只提交有效释放的唯一 transcript，不能用 draft 反写编辑框。Android 限制后台开麦，授权从可见 Activity 发起，授权后必须重新按住。首版没有持续监听。

## 验证

JDK 21、Kotlin 2.1.21、JUnit 4.13.2、API 35 android-all、Flutter embedding、Flutter 3.47.7 / Dart 3.13.5。Flutter 本地 SDK 固定 test_api 0.7.12，锁定 0.7.14，离线 enforce-lockfile 失败。用已缓存的兼容 package_config 执行 --no-pub，未改锁。主机复现命令如下。Kotlin 的 CP 需放入 kotlin-stdlib、JUnit、Hamcrest、org.json、OkHttp、Okio、android-all 和 Flutter embedding，JVM 运行时 org.json 优先。

```bash
cd dsh-go/app
flutter test --no-pub --concurrency=1 -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{overlay,phone,skydive_scope,v17_feel,v14_settings}_test.dart
P=io.github.ccch1mneyyy.dsh_app
S=android/app/src
K=$S/main/kotlin/${P//.//}
T=$S/test/kotlin/${P//.//}/bot
B=$K/bot
O=$(mktemp -d)
kotlinc -jvm-target 17 -cp "$CP" -d "$O" "$B"/{Phone*,BunnyPhone*,Sky*,GuestProviderCatalog}.kt "$K"/phone/a11y/{ProtectedPages,ScreenMask,UiTree}.kt "$K"/model/*.kt "$K"/isolation/{BunnyLocalFileBounds,BunnyLocalFileClient,BunnyLocalFileRegistry,ModelRequestClient}.kt "$S"/noBunnyOcr/kotlin/${P//.//}/bot/PhoneOcr.kt "$T"/{Phone*,Sky*}Test.kt
java -cp "$O:$CP" org.junit.runner.JUnitCore "$P".bot.{PhoneFlowTest,PhoneSafetyTest,PhoneScreenshotTest,PhonePointerTest,PhoneOcrTest,SkyStateTest,SkyParallelTest}
```

- PASS。原生宿主子集编译并运行 55 项，JUnit 墙钟 1.46 s。含 PhoneFlow、Safety、Pointer、Screenshot 和 OCR 协议。使用仓库 noBunnyOcr 源集作为编译端口，未执行 ML Kit。基线无 SkyState 接口，初始编译失败仅表示缺入口。几何 648 组加极小窗口 1 组，覆盖 4 档密度、左右越界、不同有效高度、偏移和字幕。100 次模式往返零启动，原触点越界、滑回、启动未完成释放、重复事件、关闭和迟到被测。没有把这组测试当成 Android 手势注入。
- PASS。SkyParallelTest 循环 100 次，每次新建并销毁输入状态，合成 15 秒中间 5 秒停顿。模拟 B 在取消与静音时 ASR/提交均 0，有效按住期间 ASR 0，释放后 1，终稿提交事件 1。假麦克风释放及发起请求均在释放当步，模拟时间分别 +0 ms、+0 ms，转写 +240 ms，新动作 +740 ms，前 15 步及等待中的 5 步仍可执行，交接后仅新轮次可进入。上述为指定时钟和替身计数，未测网络、音频判静音算法或设备延迟。真实 ASR 和模型请求总数 0。
- PASS。Flutter 新增 3 项及原 phone、skydive_scope 9 项通过。组合套件约 89 秒，合计 22 通过、4 失败。A 接线用签名替身运行 dart analyze，0 error、0 warning、7 info（括号及异步上下文提示）。B 接线用隔离的函数签名替身编译，A/B 补丁 git apply --check 通过。
- FAIL。bunny_v17_feel_test.dart:127 两项仍期望在旧执行页读 Skydive 20 次，实测未读。:299 在旧页找不到已迁移的开关。bunny_v14_settings_test.dart 的 PTC retry 仍期望 (1,2)，实测 (0,2)。保持原测试不变，需由维护者把偏好读写、窄屏回退测试迁至新路由。新页已测入口，旧竞态覆盖仍有缺口。
- BLOCKED。锁定 SDK、真实 A/B、整包 Android 构建及原生设备未验证。多用户资料无法仅凭根包名安全区分，开窗保守拒绝；需补受信的窗口用户身份。上限依赖 B 提供。能量检测无法区分外放和本人。
- NOT_RUN。最短真机步骤为先装组件并授权，选合成目标，开窗前后确认未读屏。输入带选区草稿、切换两次、拒绝再授权、等待键盘动画结束后重新长按。左右贴顶从热区上缘上滑过阈值释放，再滑回释放；核验取消零请求、仅有效音频提交一次、原选区保留。反复开合 100 次，旋转、分屏、大字、极窄、贴底、键盘、深浅背景下检查字幕尺寸、触摸穿透、折叠停止和无内容空闲帧。操作中撤权、锁屏、来电、切号、换应用和系统遮挡，核对无晚到提交或自动恢复。并发问进度、审批、模型延迟和在途动作结果未知需三组联测。主机数据不可换算为真机 FPS、功耗或麦克风时延。
