# V18 B · Skydive 按住说话

固定基线 fix/v18-ocr 02e10e65f129121edf0537a6e538e54ed358f463。分支 fix/v18-voice。以本轮 pressId 契约取代 v18-skydive 的 listenStart 和草稿策略。仅交原生语音，控制窗和授权 Activity 属 C，模型、动作与字幕内容属 A。

## 调用链和复用

- ARM64 预览目标 BUNNY_PREVIEW=true、V10_WIRING=true。app/lib/main.dart:38 选择 BunnyHome，android/app/build.gradle.kts:24–28 解析 Preview。V10 插件开关不参与麦克风授权。旧 bunny_home.dart:2851 → bunny_mmx.dart:25 → BotSettingsPlugin.kt:83 → BunnyMmx.handle 的 mmxMic 保留，VoicePlugin.kt:125–149 是普通聊天点按授权，不调用它自动续录。
- VoiceCapture.kt 只送边沿并丢帧，WavRecorder 原生命周期会按上限自行停止。复用 16 kHz 单声道 PCM16、SpeechGate.levelOf/consume 和从 WavRecorder.kt 提出的同一 WAV 编码。SkydiveMic.kt:17 使用 VOICE_RECOGNITION、非阻塞读取和可唤醒独立线程，不请求音频焦点。只在按住期间检查录音状态，不依赖动作、OCR、Flutter 或网络。音量门限只能排除静音，不能证明声源属于本人。播放外放时可能误识别。
- SkydiveAsr.kt:12、52、67 按单次触点管理。20 ms 帧，只标记曾有有效声音，不按 END 切段。至少 300 ms 并通过门限。60 秒是本地保守上限，满额报 duration_limit 丢弃，不代表上游最大时长。单份 PCM 上限 1,920,000 B，上传时另有 WAV 头和副本，远低于 Mmx.kt:51 的 10 MiB。最多三个在途触点，含一条录音，识别 FIFO，队满明确拒绝。最近 256 个已见 ID 去重，C 必须生成全局唯一 ID。无音频落盘或进通道。
- BunnyMmx.selected 与 voiceProvider 复用显式禁用、当前账号媒体授权或自定义供应商，不用模型密钥兜底。AccountBroker.pluginBinding 含身份和代次，开始、录制、提交及回调复查。网络在独立队列走 BunnyWeb.media、MmxApi.transcribe，复用请求、域名、响应预算和敏感响应检查。只对本路径严格检查字符串和长度，空白、异常及超长不触发执行。单次 POST 标记 one-shot，ProviderCall.cancel 中止在途调用，不重试。已送达服务端的请求不能保证撤销收费，账号刷新可能先于 ASR，取消后仍复检。
- 固定外部对照，仅看设计，未引源码。howtomakeaname/dsh-skydive 86c9c05f src/voice/session.js:34 忙时拒绝不适用于本次并行输入。Joker-x-dev/DeftHand 5bbae921 的 AiOverlayWindow:494、AgentRunOverlayBridge:86、AiSpeechRecognitionController:233、SkydiveCommandEvents:30–37 区分停止入口、录音和批次。saurlax/a13n-go 2e0ee1bb 的 session.py:66、live_mobile.py:75、spec/live-mobile.md:14–31 对照中断、进展和按需观察。没有移植实时后端或自动观察。

## 主控接线

在 C 每个开窗生命周期的主线程只创建一个 bot.SkydiveVoice(context, emit)。重复展开复用，不绑定单批 PhoneOverlay。SkydiveVoice.kt:150、202、252、263 为 start、finish、cancel、dispose。C 若已完成触点判断，直接调用以上接口即可。否则以下独立补丁只新增原生接触适配器和一项测试，不会自行注册 UI。

~~~sh
git apply --check docs/qa/v18-voice-wiring.patch
git apply docs/qa/v18-voice-wiring.patch
~~~

1. C 专用按键长按成立后，用按下时 rawY、pointerId、density、scaledTouchSlop 和成立时 sessionId、runId（无时空串）、revision、唯一 pressId 构造 SkydiveVoiceContact 并 begin。MOVE 与 UP 传原触点 id、总数和实时 rawY，丢点、多指、ACTION_CANCEL、收起时 discard。与拖窗分区，忽略短触。补丁阈值 max(52dp,3×slop)，返回用一个 slop 滞回，UP 重算。调用者应在松手后解除引用。不得再并行调用第二条录音链。
2. 先发 pressStarted。recordingStarted 后才轻触反馈、展示时长与松手发送/上滑取消；取消区显示松手取消。按事件 limitSeconds 提前至少 5 秒警示。正常松手先 pressReleased 再 finish；取消先 voiceCancelled 再 cancel。按 pressId 去重 C 本地取消与 B 同名事件，voiceError 或 voiceCancelled 调用对应 contact.terminal。识别中显示 recognizing，错误按 code 提示重录。不要把事件或原文写日志。
3. B 全部事件携带 sessionId、runId、revision、pressId、type。transcript.text 只交 A 的有效已释放触点，一次、保序，不生成字幕或覆盖文字。目标、用户资料、账号变化，撤权、锁屏、敏感页、失去桥或关窗立即 dispose 并清除旧代次。收起时对持有或待回传触点逐个 cancel。手动暂停不动录音，紧急结束同时清动作和录音。旧任务持续到 A 校验新动作后才交接。B 不持执行锁。
4. permission_required 时由 C 可见 Activity 申请 RECORD_AUDIO，授权回调不能调用 start。API 26–28 使用普通前台服务，29 使用清单声明，30+ 显式 microphone 类型，31+ 有后台启动限制，34+ 有使用中权限和类型权限限制，35+ 不能只凭悬浮许可假定有启动豁免。跨应用失败 foreground_required 或系统静音时提示返回 Bunny。用户在有焦点 Activity 明确点击准备后可调用 voice.prepareFromVisible(activity) { ready -> ... }。只短时准备前台服务，不开麦，成功后切回已允许目标再长按，15 秒未用失效。不能在开窗、授权返回或后台自动调用。受限机型仍可能失败，此时保留文字。API 29+ 检查系统 silenced，低版本依赖模式、静音、读取失败等信号，短暂抢占检测需实机验证。未新增通话权限。

## 复验方式

本轮用 JDK 21.0.13、Kotlin compiler embeddable 2.4.0、Android 13 android-all 9030017 仅作 API 编译类路径、JUnit 4.13.2、Hamcrest 1.3、JSON 20240303、OkHttp 4.12.0、Okio 3.6.0、ZXing core。J 指向已有离线编译器及依赖目录，ZX 指向 ZXing core jar。从根目录用 Bash 执行。接线复验在独立副本应用补丁后运行同样命令。

~~~bash
set -e
out=$(mktemp -d)
G=dsh-go/app/android/app/src
D=$G/main/kotlin/io/github/ccch1mneyyy/dsh_app
T=$G/test/kotlin/io/github/ccch1mneyyy/dsh_app
CP=$ZX:$(echo $J/{json,junit,hamcrest,kotlin-stdlib,android-all,okhttp,okio}*.jar | tr ' ' :)
shopt -s nullglob
java -Xmx1400m -cp "$J/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$CP" -d $out/voice.jar $D/{accounts/{Profiles,AccountPanel,AccountBroker,DeviceSession},model/*,bot/{GuestProviderCatalog,BotSettingsStore,BotProviderStore,BunnyMmx,Skydive*},nativemedia/{VoiceCapture,SpeechGate},voice/{VoicePolicy,WavRecorder},isolation/{BunnyLocalFileClient,BunnyLocalFileBounds,BunnyLocalFileRegistry,ModelRequestClient}}.kt $T/{bot/SkydiveVoiceTest,model/BunnyWeb*Test,nativemedia/SpeechGateTest,voice/VoicePolicyTest}.kt
java -cp "$out/voice.jar:$CP" org.junit.runner.JUnitCore io.github.ccch1mneyyy.dsh_app.{bot.SkydiveVoiceTest,model.BunnyWebTest,model.BunnyWebSearchTest,nativemedia.SpeechGateTest,voice.VoicePolicyTest}
~~~

首次先补测试，基线没有 VoiceTurn 和 VoiceClip，未编译通过，同时补齐本机夹具的 ZXing、BotSettingsStore 与文件边界类路径。此为缺实现证据，不计行为通过。中途严格解析改动遗漏原表达式尾行造成编译失败，修复后重跑。独立 JVM 覆盖真实控制器、SpeechGate、WAV、MmxApi、ProviderCall 绑定与取消；VoicePlatform 替代系统、传输替身解析真实 multipart，未调用网络。保留 SpeechGateTest、VoicePolicyTest、BunnyWebTest 和 BunnyWebSearchTest。

- 合成 750 × 20 ms，含连续 251 帧静音。松手前 0 请求，重复松手总共 1 次请求，480044 字节 WAV，非空 transcript 1 次。静音、160 ms 短片、取消、录制中锁屏/切号/撤权/销毁均 0 上传。满 60 秒的缓存拒绝编码。短尾帧保留。100 次控制器创建、模拟缺权限、启动未完成松手、迟到启动、销毁，没有录音启动事件。额外 100 轮状态机重复取消。
- 识别中取消触发 ProviderCall.cancel，切号或关闭丢弃旧回调。空、非字符串和 503 不提交、不重试。第一条网络受阻时第二条能独立录音，释放后串行识别并按序返回两份终稿。跨任务模型和动作是替身，取消、询问和换目标共 9 个模拟旧动作步，直到完整新指令才模拟交接一次，无 B 暂停事件。未以此证明真实 A 的执行、目标校验、字幕或手势安全。
- 计时使用 System.nanoTime，每组预热 1 次，后 5 次，单位微秒，中位数及最小至最大。idle 为空闲图像线程，loaded 为独立线程反复校验 640×480 合成字节，模拟单忙线程，未运行 ML Kit。释放为替身采集线程退出读循环打点，发起为内存请求 execute，返回为本地响应解析完毕。最后一段为人为设定 30 ms 延迟的模拟动作到达，不是模型时延。宿主调度有波动，不能由此推算手机、网络或功耗。

|组别|松手至释放|释放至请求|请求至解析完|解析完至回调消费|模拟动作延迟|
|---|---|---|---|---|---|
|idle|32 (18–39)|1640 (1441–2629)|132 (90–180)|161 (124–2693)|30272 (30184–30312)|
|loaded|58 (16–130)|2937 (1436–4177)|151 (95–881)|191 (152–365)|30247 (30223–30335)|

负载组前两段中位数上升，未等待图像任务完成，不能声称零延后。开发中同时有另一编译进程时还观察过单次替身释放约 37 ms，不能保证硬实时。

## 设备联验清单（本轮 NOT_RUN）

未构建 APK、未跑 Android 系统或真实 Flutter 联调。API 26/29/30/31/34/35+ 分别检查通知、后台启动和隐私指示灯。仅用合成音源和本地 ASR/模型替身，检查无麦克风授权的长按仅触发可见 Activity，返回后闲置无指示灯，重新长按才启动。切换合成目标前不读屏，检查短触和拖窗、上滑回落、来电、另一录音器抢占、关闭权限、锁屏及服务被杀。录音中并行合法窗口 OCR，分别记原生 UP、release 返回、请求、响应、模型动作收齐的单调时间，核对取消 0 次及正常 1 次，检查提示和紧急停止不依赖网络。100 次开合检查无遗留线程、通知、接收器和音频会话。仅记录计数及耗时。

## 结果

- PASS。产品与测试提交 e620a9ea3a966a53888d3864f9f89d9fb3d56863，独立编译后 JUnit 42/42（原有 29，新增 13），测试运行 1.129 s，不含编译。
- PASS。git apply --check 通过，隔离副本应用接线适配器并单独重编，JUnit 43/43（含上述 42），1.258 s。额外一项覆盖上滑阈值、滑回、UP 最终位置、丢触点、多指、取消和重复 UP。未验证 Android 真触摸分发。
- NOT_RUN。真实 A/C 接线、API 36 Gradle 全量构建、设备和外部服务。没有修改 Activity、浮窗、OCR、模型控制器或普通聊天入口。
