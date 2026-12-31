# V19 A · MiniCPM-o-5.5 原生全双工

基线 fix/v18-combined 91fef8a8e35021db9bb08387a194e138ce28e85d，独立分支 feat/v19-duplex-engine。仅 Bunny Preview。没有合入 B 的控制逻辑或 C 的页面。所有新类在 app Android 源集 io.github.ccch1mneyyy.dsh_app.bot.duplex.engine。

## 主控接线

在完整工作树分支根目录执行

```sh
git apply --check docs/qa/v19-engine-wiring.patch
git apply docs/qa/v19-engine-wiring.patch
```

补丁仅注册 non-exported microphone FGS，向 BunnyPhoneService 增加 duplexWindow，给 PhoneScreenshot 增加可选分辨率与质量重载。保留原单次动作截图的坐标系和原审批。尚未接线时没有自动启动入口。

1. C 在可见 Activity 里说明持续上传麦克风和所选窗口、服务计费、退出方式。需用户主动开启，录音和视觉授权各自有效，缺权限时申请后要求重新启动。不得和 V18 按住说话并用。主线程 DuplexService.userStart(activity, ready, lost) 返回 Ticket。ready 仅代表前台通知已建立，不开麦、不连接。30 秒内未 begin 自动失效。通知提供结束。进程不自动重启。
2. B/C 持有本次账号、登录代次、目标用户和包名、授权会话的不可复活租约，切换/撤销/离开立即使其无效并在主线程 ticket.cancel()。目标已在前台后，取 BunnyPhoneHost.service?.duplexWindow(app) { leaseStillValid() }，闭包必须检查持续外发同意和当前作用域，不能传常量、模型结果或沿用一次性审批。无持续授权入口禁止启用。仅 API 34+ takeScreenshotOfWindow，未提供全屏或无画面回退。每秒新采集，复查 V18 snapshot、布局和低信息 OCR，尺寸改变终止。长边上限 448/640/1280，质量 68/74/78，切片 1/2/4。默认 640 是可调的初始折中，非设备最优结论。
3. 主线程 ticket.begin(grant, Setup(segments, tools, generateAudio, profile), key, events) 返回已 connect 的 Duplex。密钥只在原生内存传递，禁止放 Intent、Flutter 状态或日志。每个实例绑定唯一接收者，异步投递到业务队列时再检查归属，禁止跨会话复用 tool_call_id。回调同步，应快速投递后返回，不能等待 UI 或工具。Duplex.kt 是类型契约，测试源集 MockDuplex.kt 可替换。
4. B 的 events.tool 仅为待校验请求，校验每种函数的参数 Schema、权限、目标和用户确认后才可操作。result(id,content) 只接受已投递的 ID 一次，external(eventId,content) 发送外部事件，返回 true 仅表示本地入队，started 提供消费回执。不可重放。subtitle 仅增量，spokenEnd 只在 turn_eos 能用 replacement 替换整轮。listen、slot_end、slot_eos、committed 不是整轮结束。metric 接收 KV 长度。终态在 state.phase=CLOSED，只显示脱敏 terminal。C 通过 state 与 stats() 取状态，mute(true) 只清播放，close() 用户结束，其他失效优先 cancel。失败后需用户重新开始。
5. 不写入音视频、工具载荷、字幕、凭据或异常原文。Stats 的字节为应用层 UTF-8 JSON，非 TLS 或无线流量。首响应从首包入队至首段有效语音、文字或工具完成。captureEncodeMs 包括截图与守卫。编码最多一个在途，输入过时、权限变化、队列堵塞时结束，不补播积压画面。播放最多 64 块或 2 秒，过载丢旧块。每会话最多 4096 个调用编号，达到上限终止而不淘汰重放保护。

## 依据

- [专用 O5.5](https://platform.modelbest.cn/console/docs/api/o5_5) 的 session.init、fc_duplex、system.segments/tools、input.append 和工具模式事件优先于[通用 realtime](https://platform.modelbest.cn/console/docs/api/realtime)。不等待 queue_done，不用基础模式 audio 或 response.output.delta。
- OpenBMB/MiniCPM-o-Demo 2293216260cafcba205cec8f81e31bf2eea6a86b 的 app/shared/core/realtime-client.js、realtime-session.js 对照输入、回执和 response.metrics。OpenBMB/llama.cpp-omni de250a94fbeb31711891e702b12963002bf676a7 的 app/ios/LComni/Duplex/AudioIO.swift 对照采放音。Joker-x-dev/DeftHand 5bbae921 的 AiSpeechRecognitionController.kt 和 saurlax/a13n-go 2e0ee1bb 的 live_mobile.py 只对照停止和观察边界。未引入外部源码或专属后端。
- V18 SkydiveMic/SkydiveMicService 为按住录制后 ASR，不能直接用来常态全双工。新服务只接受一次性显式启动票据。使用现有 OkHttp 4.12，静音按 PCM16 每 20ms 能量检测，保留 100ms 预录、至少 200ms 尾音，不做身份或意图区分。噪声、外放、轻声可能误判。使用 VOICE_COMMUNICATION 和设备可用的 AEC/NS，不改变现有权限。

## 初测

JDK 21、API 35 stubs、Kotlin JVM 17、OkHttp 4.12、org.json 20240303、JUnit 4.13.2。独立编译 engine 与单测，EngineTest 8 通过。基线归档应用接线补丁后，使用隔离的 SkydiveBridge 拒绝型替身、noBunnyOcr 及宿主既有依赖，PhoneFlowTest 25 通过。未运行 Flutter/Gradle 全构建、设备、付费服务。

## 复核与复现

JVM 代理条件为 Linux，JDK 21.0.13，kotlinc-jvm 2.2.21，jvm-target 17。配置 CP 指向 android.jar (API 35)、OkHttp 4.12.0、Okio JVM 3.6.0、Kotlin stdlib、org.json 20240303、JUnit 4.13.2 和 Hamcrest，org.json 放在 android.jar 前面。无需联网和凭据。

```sh
src=dsh-go/app/android/app/src
bot=kotlin/io/github/ccch1mneyyy/dsh_app/bot
pkg=io.github.ccch1mneyyy.dsh_app.bot
out=$(mktemp -d)
kotlinc -jvm-target 17 -cp "$CP" "$src/main/$bot/duplex/engine/"*.kt \
    "$src/test/$bot/duplex/engine/"*.kt -d "$out"
java -cp "$out:$CP" org.junit.runner.JUnitCore "$pkg.duplex.engine.EngineTest"
java -Xmx256m -Dduplex.units=3600 -cp "$out:$CP" org.junit.runner.JUnitCore "$pkg.duplex.engine.EngineTest"
```

- Loopback.kt 使用本地 127.0.0.1 随机端口和合成身份。真实 OkHttp 握手，校验 Bearer 和扩展提议，服务端回送 permessage-deflate 与双向 no_context_takeover。逐帧校验 mask、RSV1、独立 inflate，核验完整 64000 字节静音与唯一一张合成 JPEG。首包对照 JPEG 13182 字节，未压缩帧 103022 字节、协商后 2249 字节，含客户端 mask 与帧头，不含握手、TLS/TCP 或回复。真实生产协商以 Stats 为准，未协商时保持原协议。不代表真实语音、动态图像或设备成本。
- 收到 error 的调用或结构解析失败的 ID 不执行也不回传。结构有效但未声明的函数仅回一次 Tool unavailable。已声明函数的业务参数校验和授权交给 B；B 应通过 result 回传失败原因。
- 0cf2e31 上增加 endCannotWaitBehindWindowTraversal 后，10 个用例中 1 个失败。用栅栏阻塞末次窗口复核时 500ms 内无法关闭。现把该遍历及序列化移到状态锁外，提交时重新检查 live 和授权。500ms 是主机回归断言，不承诺 Android 时延。
- 加速测试曾出现 EOF。对端已读到包时，本地 writer 与编码器可能还未释放，下一单元会触发背压。现由发送提交点释放编码标记，加速夹具只等待本地队列排空并响应 ping。独立 4 秒墙钟测试不给 committed，阻塞编码栅栏仍要求终止且零补发。
- PhoneFlowTest 为单独的宿主接线回归，非真实 Skydive 控制验证。用 git archive 导出固定基线 Android src，git apply --check 再 apply 接线，编译 BunnyPhoneHost/BunnyPhoneService/PhoneFlow/PhoneOverlay/PhoneSafety/PhoneScreenshot/PhoneOcrPolicy、ScreenMask/ProtectedPages/UiTree、noBunnyOcr 的 PhoneOcr、PhoneFlowTest 与引擎。宿主另提供既有 model classpath 和仅作符号解析的拒绝型 SkydiveBridge 替身。完整 Android 工程可在接线后从 app/android 运行 ./gradlew :app:testDebugUnitTest --tests '*EngineTest' --tests '*PhoneFlowTest'，该 Gradle 命令本轮未实测。

## 最终宿主结果

| 条件 | 结果 | 墙钟与计数 |
|---|---|---|
| EngineTest 默认 | PASS 11/11 | 6.849s，含 120 个加速单元 1188ms、269518 帧字节 |
| 同一套件 -Xmx256m，3600 单元 | PASS 11/11 | 34.426s，其中加速发包 27657ms、8089957 帧字节、0 丢帧 |
| 接线 PhoneFlowTest | PASS 25/25 | 2.445s，最终引擎类优先，替身边界同上 |
| 归档应用补丁 | PASS | git apply --check、apply、逆向 check |

以上两次 11 项为同组用例。加速输入代表 3600 秒合成数据量，不是连续运行一小时；另有 4 个实际秒无 committed 的发送检查。最终 FAIL 0。真机麦克风与扬声器并发、焦点/来电、AEC/NS 效果、Android 前台限制、撤权及锁屏时延、真实窗口截图/OCR 时延与保护、真实平台事件及压缩、付费使用量、网络和电池均 NOT_RUN / UNKNOWN。特别注意全尺寸窗口读回仍有瞬时内存成本，低信息页面的 OCR 或慢网可能触发保守终止。OkHttp 应用层检查解码后的消息长度，不能替代服务端帧大小限制。

设备验收建议使用专用合成窗口与测试通道，依次验证显式启动、首帧、播报中插话、本地静音、转入密码输入页、锁屏/切号/撤销、通知结束、杀进程，核对终态后没有后续发送、重连或录放音。未完成持续视觉授权、B/C 归属与原生事件接线前不得开放入口。
