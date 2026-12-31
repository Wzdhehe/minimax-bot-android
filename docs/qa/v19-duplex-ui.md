# V19 C · Skydive 全双工设置与控制窗

基线 fix/v18-combined 91fef8a8e35021db9bb08387a194e138ce28e85d。独立分支 feat/v19-duplex-ui。产品和测试提交 84001c1ab2b8e47e6e2ecd13c0c6e4211738cb8e。仅限 Android Bunny Preview。未上传音视频、使用真实账号、建立收费连接或构建发布 APK。

## 产品路径与边界

- 左栏仍进 BunnySkyLaunch。bunny_home.dart:3001 先询问原生 openIfSelected，普通模式沿用 BunnySkydiveController。bunny_preferences.dart:264 在原 Skydive 页选择模式。默认通用，保留原模型/思考、共用偏好、禁用优先、应用选择、指针和无障碍设置。开窗期间拒绝切换模式、替换或删除密钥，先结束会话。只调整生成语音时保留当前引擎，下次启动取新值。
- bunny_duplex.dart:210–280 单页配置。输入框只接收新值，已有密钥留空表示保留，显示按钮仅显示本次输入。后台自动遮蔽。官方 /console/keys 和 /console/login 使用 url_launcher 的 externalApplication。页底商务关系、0.45 积分/分钟和注册签到说明按用户给定文案。没有邀请码、推广或充值。查看了面壁智能 o5_5、MiniCPM-o-5.5 页面及公开前端文档入口，页面动态加载，未独立验证当前赠送规则、价格和协议实包。参考已有 DeftHand 5bbae921 的 AiOverlayWindow 和 a13n-go 2e0ee1bb 的 live_mobile.py，未引入代码。
- DuplexPlugin.kt:17–56、DuplexState.kt:31–86 复用 accounts/AccountBroker.kt 的 AndroidVault、pluginBinding。使用每资料独立别名，Android Keystore AES-GCM、noBackupFilesDir 下 AtomicFile，密钥和偏好一次写入。绑定代次和记录版本防迟到写入，删除调用 vault.write(null)。本地未登录使用 local 空间。Flutter 只收到状态和不透明版本，配置期间开启 FLAG_SECURE。禁止记录 method arguments、导出密钥或把 credential 返回给 Dart、Node。
- SkydiveBridge.kt:93 与 SkyWindow.kt:242–261 共用原生窗口。全双工不实例化 V18 按住录音器。DuplexPanel.kt:127 需主动点击、麦克风权限、前台目标和可读根节点。启动页可先检查麦克风权限，不会因此开始采集。复用原有拖动、贴边、收起、字幕限位及本地停止。主控条留在滚动区域外。收起仍保留会话、状态和字幕，退出/锁屏/切号/离开目标走清理。
- DuplexState.kt:203 的字幕接口只接收 response.spoken.delta 和 turn_eos 的可见文本。按单调轮号和轮内从零起的连续口语分片编号组装，32 片乱序窗口，4096 字符上限。最终 full_text 替换，重复、旧轮次和关闭后分片丢弃。为防协议泄漏，疑似 JSON 或标签的结构字符会令本轮后续字幕被拒，可能误挡含方括号的正常句子。SkyWindow 复用 70 ms 合并和两行分页，无常驻轮询或模糊。

## A/B 及主控接入

安装完整提交或应用整包 patch。若只按责任区接线，固定基线按顺序 git apply integration/modules.patch 和 git apply integration/wiring.patch。前者为新增文件，后者为共享文件差异，合用才完整。不要在整包上重复应用。

1. A 在同一 Kotlin 模块给 DuplexRuntime.create 注册工厂，输入 DuplexRequest，返回 DuplexPort。只允许 MiniCPM-o 5.5 Omni。构造器不接网。用户点击才调用 start(generateAudio)，映射 generate_audio。当前分支没有 A 实现，未注册时显示引擎不可用。不得把模型、动作或状态模拟成已连接。
2. UI 命令在主线程，A 负责非阻塞传输、系统前台采集条件、监听音频抢占和硬件释放。credential() 仅原生工作线程按需读。关闭与权限失效立即停止源、清缓存、断网并丢弃回调。microphone(false) 停真实麦克风采集，由 A 补协议静音。playback(false) 同步停止本地输出并清队列，不改单麦状态、连接、模型生成和动作。收包时取 audioTicket()，null 直接丢弃，异步解码入队及播放前复核 acceptsAudio(ticket)，禁止重播旧片段。
3. A 在主线程推送真实 phase 和 spoken。按口语片段单独编号，不把工具、思考和协议事件计入索引。turn_eos 只传 full_text。A 要在解析层排除非可显示内容，禁止转交原始 JSON。重连换代、关闭及切换账号均应使旧回调失效。
4. B 只将本次 sessionId 匹配的结构化动作审批放入 review。沿用 V18 target/proof、handoff、PhoneGate 授权、页面复核、敏感页接管和窗口级采集限制。answer 和 pauseActions 传递本地用户决定。stillCurrent 仅给出当前范围是否仍有效，不是屏幕采集或动作许可。A/B 必须在采集及发送前各自校验授权、当前窗口及敏感状态，不能从 UI 的可见状态推断授权。C 未增加截图接口。

## 宿主验收

Linux x86_64，JDK 21、Kotlin 2.1.21、JUnit 4.13.2、API 35 android-all、Flutter 3.47.7、Dart 3.13.5。Flutter SDK test_api 0.7.12 与仓库锁定 0.7.14 不同，复用宿主缓存 package_config 和 --no-pub，未改锁。未验证严格锁定环境。

- PASS。Flutter 23/23，测试器报告 32 秒。320×620 与 700×320、1.45 倍字号、暗色、键盘、配置中旋转、首次取消、失败写入、保存、删除、模式恢复、两条外链目标和保护开关。退出后模拟 600 秒，新增配置宿主请求 0，未排定帧。原 overlay/phone/skydive/skydive_scope 共 20 项通过。曾发现配置读取期间隐藏通用控件导致旧入口断言失败，已恢复通用默认显示，原断言未改。
- PASS。Kotlin/JVM 74/74，JUnit 1.294 秒。实编原生控制窗、桥、账号、凭据、Phone、V18 录音和新增模块。用仓库 noBunnyOcr 源集编译，未运行 ML Kit。新测试覆盖 Vault 替身、错代、修改后快照、100 次双击和音频控制、旧票据失效、暂停、乱序/终稿与迟到事件。红测曾复现连接首个回调前第二次 start 成功，现以已持有 port 阻止重复。静音及队列清除是替身调用与代次检查，未实测扬声器或网络。
- PASS。dart analyze 新增配置页及测试无问题。真实 ASR、收费连接及模型请求均为 0。
- NOT_RUN。完整 Gradle/设备、Android Keystore 真机、系统浏览器跳出、锁屏与权限弹窗、跨应用拖动、横屏大字/键盘遮挡、后台帧和 A/B 联调。宿主状态和几何断言不能证明真机绘制、硬件停麦、播放时延、计费或功耗。设备复验使用本地替身和合成目标，先检查授权再开窗，横竖屏贴边并收起，切麦和扬声器，插入迟到音频，暂停/继续，切目标、锁屏和结束。验证动作和采集关闭、无后续帧或重连，通用模式再走一次按住、上滑、滑回和草稿恢复。

从仓库根目录运行以下命令。增量包 evidence/jvm.sh 需要 CP 包含 Kotlin 编译器及运行库、JUnit、Hamcrest、org.json、OkHttp、Okio、ZXing core 3.5.3、Flutter embedding 和 android-all API 35，org.json 优先。

```bash
bash "$DIR/evidence/jvm.sh"
cd dsh-go/app
dart analyze lib/bunny/bunny_duplex.dart test/bots/bunny_duplex_test.dart
flutter test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{duplex,overlay,phone,skydive,skydive_scope}_test.dart
```
