# V18 独立验收：按住说话与资源释放

- 验收对象：`Wzdhehe/minimax-bot-android`，分支 `fix/v18-combined` 固定提交 `91fef8a8e35021db9bb08387a194e138ce28e85d`（`Finish visible voice preparation and guard Skydive input and grant transitions [skip ci]`，2026-12-31T02:14:45+00:00）。
- 验收分支：`qa/v18-audio`，从上述提交新建独立工作树；原工作树 `/workspace/repo` 保持 `qa/v14-transport @ c52adb00`，未切换、未改动；其他组 `qa/v18-models` 等工作树未触碰。
- 新增范围：仅 `docs/research/v18-audio/` 与 `dsh-go/tooling/bunny-reliability/v18-audio/`。未改产品源码、原测试断言、依赖锁、签名或 CI；未构建 APK。
- 数据边界：只用合成 PCM16 帧、本地进程内假传输/假平台/假通道；未访问真实账号、付费接口、个人数据或真实网络。

## 1. 结论摘要

| 验收面 | 实际执行结果 | 日志 |
|---|---|---|
| Kotlin/JVM 宿主夹具（真实产品状态机/语音/ASR 模块 + 假平台/合成音频） | **PASS 334，FAIL 0，DEFECT 1** | `logs/kotlin-harness.log`、`logs/compile.log` |
| Flutter/Dart 夹具（真实 `BunnySkydiveController` + 假通道） | **16/16 通过；DEFECT 输出 2 条（同根因 1 项）** | `logs/dart-controller.log` |
| Android 真机 / Android 运行时 / 真实 AudioRecord、FGS、通知、锁屏、来电、多指触摸 | **阻塞 / 未运行**（无设备与 Android 运行时；`android-all-15.jar` 仅作编译类路径） | 见第 5、8 节 |

确认 2 项缺陷：

1. **DEF-V18AUDIO-01（P2 中）**：识别中（`RECOGNIZING`，以及 `RELEASED`）`SkyInput.toggle()` 仍可切回键盘模式；随后文字提交与迟到语音转写会各自发送一条独立指令。Dart 端有 FIFO/去重/旧目标校验，不会重复同一条命令，但不会抑制第二条独立指令。日志：`sky_toggle_allowed_while_recognizing`。
2. **DEF-V18AUDIO-02（P3 低）**：原生 ASR 接受并透传最长 12000 字符 transcript，Dart `_submit` 对超过 4096 字符的文本静默丢弃（`event` 返回 true，无错误提示）。日志：`dart_transcript_len_4097_silently_dropped`、`dart_transcript_len_5000_silently_dropped`。

未发现重复提交、旧目标重放、静音/短按/取消/锁屏/撤权/关闭上传、超长录音误上传或线程残留；这些结论的**执行范围仅限宿主模拟**，不能替代 Android 真机验证。宿主结果只记录事件计数、合成帧数/字节数和逻辑状态，**不换算手机帧率、耗电或麦克风时延**。

## 2. 基线、环境与执行方式

### 2.1 基线核对

- `git fetch origin fix/v18-combined` 后核对固定提交为 `91fef8a8e35021db9bb08387a194e138ce28e85d`；独立工作树 `qa/v18-audio` 起始 HEAD 与之一致，工作区初始干净。
- 报告与夹具提交后仅新增两个约定目录；产品树与 `91fef8a8` 无差异。

### 2.2 宿主工具链（不是 Android 运行时）

- JDK：Temurin `17.0.21.1+2`；Kotlin compiler embeddable `2.4.0`。
- 编译类路径：`android-all-15.jar`（API 35，仅编译，不运行）、Flutter embedding `android-x64/flutter.jar`、ZXing `3.5.3`、OkHttp `4.12.0`、Okio `3.6.0`、org.json `20240303`、JUnit `4.13.2`、Hamcrest `1.3`。
- Flutter `3.50.4`（stable，Dart `3.14.4`）。依赖锁未改；先前以 `PUB_CACHE=/workspace/.tools/pub-cache flutter pub get --offline --enforce-lockfile` 生成现有 package_config，测试用 `--no-pub`。
- 真实执行的产品模块：`SkyInput`、`SkySlide`、`SkydiveVoice`、`VoiceClip`、`VoiceTurn`、`MmxApi`、`MmxTransport` 接口、`SpeechGate`、`pcm16Wav`，以及 Dart 的 `BunnySkydiveController`。
- 仅静态核对、未执行的 Android 类：`SkyWindow`（View/触摸/WindowManager/AppOps）、`SkydiveBridge`（MethodChannel/Activity/Receiver）、`SkydiveMic`（AudioRecord/AudioManager）、`SkydiveMicService`（Service/通知/前台服务）。夹具中的 `Chain` 是按 `SkyWindow.voiceEvent`/`SkydiveBridge.voiceFactory` 做的测试侧同构映射，不是 Android 类实例。

### 2.3 复验入口

```bash
OUT_DIR=/path/to/out bash dsh-go/tooling/bunny-reliability/v18-audio/verify-v18-audio.sh
```

脚本编译并运行 Kotlin 夹具（写 `compile.log`、`kotlin-harness.log`），再在 `dsh-go/app` 运行 Flutter 测试（写 `dart-controller.log`）。脚本支持 `JDK_BIN`、`LIBS`、`ANDROID_ALL`、`ZXING`、`FLUTTER_BIN`、`FLUTTER_JAR`、`PUB_CACHE` 覆盖路径；当前环境默认值见脚本头部。

## 3. 真实链路与阈值核对

### 3.1 链路证据

| 环节 | 真实源码位置 | 关键行为 | 本轮执行深度 |
|---|---|---|---|
| 悬浮窗触摸与清理 | `SkyWindow.kt:78-88`、`:620-683`、`:986-997` | `ACTION_POINTER_DOWN`/多指/系统 `ACTION_CANCEL`/越界均 `interrupt()`；长按计时 `ViewConfiguration.getLongPressTimeout()`（`654`）；`up(outside\|expired\|!authorized\|dead)`（`669-671`）；关闭移除回调/视图并停止 AppOps 监听、`input.dispose()` | 静态；宿主仅验证 `SkySlide` 与 `SkyInput` 状态机 |
| 输入状态机 | `SkyState.kt:82-163` | `IDLE/STARTING/RECORDING/RELEASED/RECOGNIZING/CLOSED`；`begin` 仅允许 `voiceMode && allowed && IDLE`（`112-119`）；`up` 启动未完成或取消则 `abort()`（`121-131`）；`receive` 校验相位、`transcript` 需 `!held && non-blank`（`141-155`）；`dispose` 先 `abort` 再 `CLOSED`（`157-162`） | JVM 真模块执行通过（识别中 toggle 缺陷除外） |
| 语音控制器 | `SkydiveVoice.kt:128-270` | 主线程校验；`seen` 最多 256（`152-153`）；最多 3 个 pending（`159`）；`acquire` 失败 `foreground_required`（`166`）；松手前检查 `finish`（`202-210`）；录音线程结束后先 `release(t)` 再 `send`（`184-196`）；单次 `claim`（`213`）；`fail/cancel/dispose` 清 pending、取消 ProviderCall、释放平台、清 watch、停线程池（`236-269`） | JVM 真模块执行（平台调用为假实现） |
| 录音采集 | `SkydiveMic.kt:17-87` | `VOICE_RECOGNITION`/16 kHz/单声道/PCM16；非阻塞读；100 ms 自检 `recordingState` 与 API 29+ `isClientSilenced`（`28-34`、`49-75`）；60 秒上限（`57`、`68`）；`finally` 停止/注销回调/释放/清零（`79-86`） | 静态；宿主以假平台模拟读完、静音回调、锁屏、安全状态变化 |
| 前台服务与租约 | `SkydiveMicService.kt:16-109`；`AndroidManifest.xml:7-8,18,216-217` | `Lease` 单 owner、4 秒 acquire 超时（`33`）、15 秒未用过期（`42-44`）、`startForegroundService` 异常失败（`34-39`）、`close` 移除回调+停止前台+停止服务（`55-64`）；通知频道 `skydive.hold`，API 30+ 指定 `FOREGROUND_SERVICE_TYPE_MICROPHONE`（`90-96`）；`START_NOT_STICKY`（`103`）；`onDestroy→destroyed→fail`（`106-109`）；清单已声明 `FOREGROUND_SERVICE_MICROPHONE` 与 `RECORD_AUDIO` | 静态；真实 Service/通知/系统限制未运行 |
| ASR 与 WAV | `SkydiveAsr.kt:12-83`；`Mmx.kt:79-85` | 20 ms 帧（320 samples）；`valid` 至少 4800 samples（300 ms）且曾触发 `SpeechGate.START`（`18`、`24`）；60 秒满额 `full` 后拒绝（`17`、`40`）；`VoiceTurn` 相位 CAS；单次 POST 包装 `isOneShot()=true`（`69-77`）；`transcribe(strictText=true)`（`79-82`）；严格字符串且 `length <= 12000`（`Mmx.kt:82-84`） | JVM 真模块执行（网络为假 `MmxTransport` 计数） |
| Android 桥接 | `SkydiveBridge.kt:41-53`、`:67-83`、`:133-141`、`:193-205`、`:256-452` | voiceFactory 包装；权限申请及后台返回延迟 30 秒（`67-83`）；`prepareVoice` 要求可见 Activity 有焦点、session 匹配、有权限、未 dead（`133-141`）；`shutdown` 标记 dead、暂停 fence、清目标并关闭；`Session.emit` 对同 run/revision 的拒绝回调执行 `notImplemented()` 关窗（`334-382`）；离开目标即撤目标并暂停（`310-322`） | 静态（`Chain` 镜像事件门控） |
| Dart 控制器 | `bunny_skydive.dart:149-191`、`:249-353` | session/run/revision 校验；旧 target 变化拒绝提交（`177-182`）；`_submit` 拒绝空白或长度 >4096（`166-167`）；`_seen` 4096、`_presses` 8（`285`）；`released/recognizing/transcript` 相位；FIFO 刷新（`316-320`）；`close` 清 state/press/seen/commands 并调用原生+Node 关闭（`329-344`）；`dispose` 摘除 handler（`346-353`） | Flutter 真模块执行（fake call/native/settings） |

### 3.2 源码实际阈值与超限行为

| 项目 | 实际值/行为 | 位置 |
|---|---|---|
| 长按成立 | `ViewConfiguration.getLongPressTimeout()`；AOSP API 35 默认 `DEFAULT_LONG_PRESS_TIMEOUT = 400` ms，真机可被系统配置 | `SkyWindow.kt:654` |
| 上滑取消 | 距离按下点 64 dp；取消后使用 `scaledTouchSlop` 滞回，滑回阈值降低一个 slop；错 pointerId 返回 null | `SkyWindow.kt:35-39`、`SkyState.kt:43-59`、`SkyWindow.kt:667` |
| 音频帧 | 20 ms/帧 = 320 samples @16 kHz 单声道 PCM16 | `SkydiveAsr.kt:40-42`、`SkydiveMic.kt:23-24` |
| 最短有效 | 300 ms（15 帧，4800 samples）且此前有语音门限 START；280 ms（14 帧）无效，全静音无效 | `SkydiveAsr.kt:18`、`24` |
| 最长录音 | 60 秒（3000 帧，1,920,000 B PCM）；满额后 `duration_limit`，不编码 WAV、不上传 | `SkydiveAsr.kt:14`、`17`、`40`；`SkydiveMic.kt:57`、`68` |
| 15 秒整段 | 750 帧（240,000 samples）→ WAV 480,044 B（44 B 头 + 480,000 B），RIFF size 字段 480,036；整段单次上传，不在 10 秒切片 | `SkydiveAsr.kt:33-35`；日志 `voice_15s_*` |
| 文本上限 | 原生严格 ASR 允许 `<=12000` 字符；Dart `_submit` 仅允许 `<=4096`，超过静默丢弃 | `Mmx.kt:82-85`；`bunny_skydive.dart:167` |
| 并发上限 | 原生同窗最多 3 个 pending（第 4 个 `voice_busy`）；`seen` 256 个 pressId；Dart 同窗 `_presses` 8、`_seen` 4096 | `SkydiveVoice.kt:152-153`、`:159`；`bunny_skydive.dart:285` |
| 预备与前台服务 | `prepareVoice` 成功后租约 15 秒未用自动失效；`Lease` acquire 超时 4 秒；权限后台回调窗口 30 秒；API 30+ 通知类型 microphone | `SkydiveMicService.kt:33`、`:42-44`；`SkydiveBridge.kt:77`；`SkydiveMicService.kt:94-96` |
| 关闭行为 | 关窗清空 handler 回调/视图/AppOps/字幕/录音 dispose；服务 `stopForeground(STOP_FOREGROUND_REMOVE)+stopSelf`；`START_NOT_STICKY` | `SkyWindow.kt:986-997`；`SkydiveMicService.kt:55-64`、`:103` |

## 4. 场景验收矩阵

状态图例：**通过** = 在标注的宿主模拟范围内实际执行通过；**失败** = 实际执行失败（本轮无）；**静态** = 仅源码/常量核对；**阻塞** = 缺 Android 设备/运行时/完整构建环境；**未运行** = 未执行的真实系统或网络路径（按约束或范围跳过）。

### 4.1 待机、模式、录音窗口与手势

| 场景 | 宿主模拟结果与证据 | 真机/Android 路径 | 结论要点 |
|---|---|---|---|
| 待机 / 开窗 / 切模式不开麦不上传 | **通过**：`sky_standby_toggle_100x_no_voice_calls`、`sky_idle_no_recorder_start`、`chain_standby_no_acquire/no_capture/no_upload/no_events`、`chain_mode_switch_no_capture/no_upload` | **阻塞**（`SkyWindow` 触摸与 Android 生命周期未执行） | 100 次切换不触发 voice.start/capture/upload |
| 连接/权限/账号/配置拒绝 | **通过**：`voice_reject_permission_required`、`audio_unavailable`、`invalid_scope`（空 session/负 revision）、`account_changed`、`asr_unconfigured`；均 0 acquire/watch/capture/upload | **静态**（`AndroidVoice.safe()`/`permitted()`，`AccountBroker` 绑定） | 未满足前置条件前不 acquire、不录音 |
| 15 秒长按单次完整提交 | **通过**：750 帧含 301 帧静音（6.02 秒）→ WAV 480,044 B / RIFF 480,036 / 1 次 POST / `isOneShot=true`；松手前及第 10 秒 0 上传；`releasedBeforeRequest=true`；Dart 15 秒模拟 `dart_15s_single_input` 仅 1 个 input | **阻塞**（无真麦克风/真实时钟/真实网络） | 不按 10 秒切片；一次按住只产生一次上传/终稿 |
| 静音 | **通过**：`voice_silent_750_code_no_speech`、0 上传、watch 清理、release 调用；`clip_15_frames_silent_invalid_no_speech` | **未运行**（真实环境噪底/外放误判未测） | 仅证明合成静音帧不提交；不能证明声源归属 |
| 短按 / 启动未完成松手 | **通过**：8 帧 160 ms、14 帧 280 ms 均 `no_speech` 0 上传；`voice_early_release_no_capture/late_ready_no_capture/zero_upload/no_recordingStarted`；`sky_cancel_starting_*`（启动未完成取消只发一次 `voiceCancelled`） | **静态**：`SkyWindow.kt:654` 400 ms 计时前松手，`interrupt` 移除 `begin` 并置 pointer=-1；未注入真实 MotionEvent | 音频短于 300 ms 不提交；真实 400 ms 以下短触未执行 |
| 60 秒超时 | **通过**：3000 帧触发 `duration_limit`、0 上传、watch 清理、release 调用；`clip_3000_frames_full`/`invalid`；`VoiceLimit` 上限一致 | **静态**：`SkyWindow.tick`（`558-577`）按 `limitSeconds` 显示并在到限 `interrupt`；未挂钟实时运行 60 秒 | 60 秒硬上限丢弃，不提交；不是上游最大时长证明 |
| 上滑取消 | **通过**：`sky_slide_63dp_not_cancelled`、`64dp_cancelled_exact`、滞回 `59dp/56dp` 保持取消、`55dp_slides_back`、错 pointer 返回 null；`chain_swipe_cancel_*` 0 上传、单次 `voiceCancelled` | **阻塞**（真实 `MotionEvent`/rawY 触摸未注入） | 阈值与滑回状态机通过；真实手势待真机 |
| 系统 CANCEL | **通过（输入层）**：`sky_cancel_recording_*` 单次取消不 finish；`voice_cancel_recording_*` 0 上传、watch/release 清理 | **静态**：`SkyWindow.touch` `ACTION_CANCEL`→`interrupt()`→`input.up(true)`（`630-633`） | 系统事件注入未运行 |
| 多指 | 与输入取消同一路径通过 | **静态**：`SkyWindow.dispatchTouchEvent` `ACTION_POINTER_DOWN`→`interrupt()`（`83-86`）；`touch` `pointerCount != 1`→`interrupt()`（`630-633`） | 真实多指触摸未运行 |

### 4.2 系统事件、权限、前后台与生命周期

| 场景 | 宿主模拟结果与证据 | 真机/Android 路径 | 结论要点 |
|---|---|---|---|
| 来电 / 音频被抢占 / 系统静音 | **通过（模拟）**：录制中 `safeFlag=false`→`audio_interrupted`、0 上传、release/watch 清理（`voice_midcapture_unsafe_*`）；模拟 `isClientSilenced` 回调（`voice_client_silenced_callback_*`）→`audio_interrupted`、0 上传 | **静态**：`AndroidVoice.safe()` 检查权限/交互/锁屏/`isMicrophoneMute`/`MODE_NORMAL`（`49-50`）；`SkydiveMic` API29+ `isClientSilenced` 回调与 100 ms 轮询（`28-34`、`53`） | 真实来电无新增通话权限，行为待真机；未验证系统通话状态 |
| 锁屏 | **通过（模拟）**：录制中触发 `lock()`→`voiceCancelled` 0 上传；上传中触发 `lock()`→ProviderCall 取消、无 transcript（`voice_lock_recording_*`、`voice_lock_upload_*`） | **静态**：`SkydiveBridge.Session` 注册 `ACTION_SCREEN_OFF` 收到即 shutdown（`284-297`）；`AndroidVoice.watch` 注册 receiver（`52-57`） | 真实 Keyguard/锁屏广播未运行 |
| 撤权 | **通过（模拟）**：`chain_revoked_*` 录制中 permission/safe 置 false 并 `SkyInput.abort()`→0 上传、watch 清理、release、input 空闲 | **静态**：`SkyWindow.micMode` AppOps 监听触发 `input.abort()`/`interrupt()`（`583-593`、`:983`）；`SkydiveVoice.current()` 复查 `host.safe()` | 模拟走 UI abort 路径；真实撤权 AppOps 回调未执行 |
| 后台启动受限 | **通过（模拟）**：acquire 同步/异步失败→`foreground_required`、0 capture/upload、watch 清理、release（`voice_background_restricted_fail_sync/async_*`）；acquire 丢失/超时→`foreground_required`（`voice_acquire_timeout_lost_*`） | **阻塞**：真实 `startForegroundService` 与 Android 14/15 后台麦克风 FGS 限制未执行；源码注释与 `docs/qa/v18-voice.md:25` 已说明 API 31+/34+/35+ 差异且不能假定悬浮窗豁免 | 受限时保留文字并提示回 Bunny 预备；真机行为待测 |
| 预备过期 | **通过（模拟）**：`android14_sim_expired_*` 建模预备不可用后按压→`pressStarted, voiceError(foreground_required)`、0 capture/upload、watch 清理、input 空闲 | **静态**：`Lease.expireUnused` 15 秒（`42-44`）→`fail→close→lost`；`AndroidVoice.prepareFromVisible` 回调清 `lease/prepared` 并 `idle()`（`73-79`）；**未执行真实计时器** | 模拟不是 `Lease` 实跑；15 秒过期未在设备计时 |
| 切应用 / 离开目标 | **通过（模拟）**：`chain_appswitch_inflight_asr_cancelled`、`no_late_transcript`、单次 `voiceCancelled`、input 空闲；`chain_old_press_relay_rejected` | **静态**：`SkydiveBridge.Session.foreground` 离开目标即 `active=false, left=true, pause(), clearTarget`（`310-322`）；`SkydiveBridge.emit` 旧 run/revision 拒绝回调不关新窗（`360-369`） | 真实切换应用/无障碍前台事件未运行 |
| 关闭 / 收窗 / 销毁 | **通过**：`chain_close_recording_*` 0 上传/watch 清理/单次 `voiceCancelled`；`chain_close_upload_*` ProviderCall 取消、无 transcript；`resource_dispose_*` 0 capture/acquire/upload；100 轮开合后无 `skydive-mic`/`skydive-asr` 线程，合计 50 次上传符合预期 | **静态**：`SkyWindow.close` 停 AppOps、`main.removeCallbacksAndMessages(null)`、`root.removeCallbacks(settle)`、`input.dispose()`、移除字幕/根视图（`986-997`）；`SkydiveBridge.Session.close` 注销 receiver、关窗、发 close（`447-451`）；服务 `stopForeground(STOP_FOREGROUND_REMOVE)+stopSelf`（`55-64`） | 宿主线程/回调/状态清理通过；真实通知栏、服务销毁、View 移除未运行 |

### 4.3 ASR、迟到结果、重复回调与交错

| 场景 | 宿主模拟结果与证据 | 真机/Android 路径 | 结论要点 |
|---|---|---|---|
| ASR 失败矩阵 | **通过**：HTTP 503、`text/html`、非法 JSON、`text` 为 null/object/number、空白、12001 字、IO 异常、传输异常均单次尝试（无重试）→`voiceError`；空白为 `empty_transcript`，其余 `asr_failed`；均无 transcript、watch 清理 | **未运行**（真实 ASR 服务/网络按约束禁用） | 单次 one-shot；失败后下一轮可恢复（`voice_asr_recovery_*` 2 次请求、单 transcript） |
| 迟到 transcript | **通过**：取消后迟到结果丢弃且只取消一次（`voice_late_transcript_*`）；`chain_appswitch_no_late_transcript`；Dart cancel/close/old run/old revision/old target 均拒绝（`dart_cancel_close_late_transcript_dropped`、`dart_old_revision_run_transcript_rejected`、`dart_old_target_no_input`） | **未运行**（真实网络迟到与通道调度） | 旧代次/旧目标不提交、不重放 |
| 重复回调 / 重复 pressId | **通过**：重复 `recordingStarted` 只产生一次 recordingStarted/一次上传；重复 `finish`/未知 pressId 不重复上传；重复/空白 pressId 不再采集；Dart 重复回调单 input（`dart_duplicate_callbacks_single_input`），重复 `recognizing` 幂等返回 true 不重复 input | **静态**：`SkyInput.receive` 相位校验（`141-155`）；Dart `_seen`/`_presses` 去重（`284-303`） | 未发现重复指令 |
| 按压交错 / 并发 | **通过**：A 识别中 B `begin` 被拒（`sky_interleave_B_begin_rejected_while_recognizing`）；3 个 pending 保序 FIFO（`voice_three_pending_fifo_transcripts=[dup-id,B,C]`），第 4 个 `voice_busy`；`chain_press_interleave_*` 仅 1 请求；Dart 并发按压 FIFO、typed/voice 交错产生 2 个唯一命令（无重复 commandId），前序 `voiceError` 后后续 transcript 仍可刷新 | **静态**：原生 pending 上限 3；Dart `_arrival` 串行接纳与 `_order` 递增（`170-190`、`316-320`） | **发现 DEF-V18AUDIO-01**：识别中可切键盘导致两条独立指令；不存在同一命令重复提交 |
| 超长 transcript / 边界 | 原生 **通过**：4096/4097/5000/12000 字符均接受并保留（`voice_native_text_len_*_accepted/preserved`）；12001 字符→`asr_failed` 无 transcript；Dart **失败（DEFECT）**：4096 提交，4097/5000 事件返回 true 但 input 静默为 0 | **未运行**（真实 ASR 超长文本） | **DEF-V18AUDIO-02**：跨端长度契约不一致且静默丢弃 |
| 去重/状态上限 | Dart 通过：`dart_press_seen_limits_bounded`，第 9 个并发 press 被拒；同会话 `_seen` 上限 4096（测试先占用 8 个 ID，故在 4088 触发，日志 `dart_seen_cap_reached_at=4088`）；`close/open` 后状态重置（`dart_close_state_cleared_and_reopen`） | **静态** | 属于有界设计上限，非缺陷；超过上限 pressStarted 返回 false 会触发桥关窗 |

### 4.4 资源释放证据汇总

| 资源 | 宿主实际证据 | 静态产品路径 | 未验证边界 |
|---|---|---|---|
| 录音器 / 音频会话 | `voice_15s_recorder_released_before_request=true`；`voice_15s_platform_release_called`；静音/短按/取消/60 秒/锁屏/撤权/关闭各场景 `releaseCalls >= 1`；100 轮后无 `skydive-mic`/`skydive-asr` 线程（`resource_100_cycles_no_voice_threads_left=[]`） | `AndroidVoice.release`（`SkydiveVoice.kt:111-116`）清 lease/prepared/onLost；`SkydiveMic.finally`（`SkydiveMic.kt:79-86`）`record.stop()`、注销 `AudioRecordingCallback`、`record.release()`、清零帧与不完整 clip | 真实 `AudioRecord` 停止/释放、真实线程调度、麦克风隐私指示未运行 |
| 音频文件 / 数据残留 | 夹具全部在内存生成合成 WAV（15 秒 480,044 B；300 ms 9,644 B；3000 帧不编码）；无音频落盘与提交产物；`clip.clear()` 与 `wav.fill(0)` 在代码路径 | `SkydiveVoice.transcribe` 的 `finally { wav.fill(0) }`（`SkydiveVoice.kt:118-124`）；各失败/取消/发送分支 `clip.clear()`（`:186,192,193,213,221,233`） | 未做 Android 文件系统/内存取证；仅确认语音链路不写音频文件 |
| 计时器 / 回调 / 线程 | 各终态 `watchActive=false`；100 轮 4 种终态无残留线程；`resource_dispose_*` 0 capture/acquire/upload；Dart `close` 清空 presses/seen/commands 并关闭一次（`dart_close_state_cleared_and_reopen`） | `SkyWindow.close` `main.removeCallbacksAndMessages(null)` 与 `root.removeCallbacks(settle)`（`986-997`）；`SkydiveVoice.dispose` 关闭两条单线程队列（`263-269`）；`Lease.close` `removeCallbacks(timeout)`（`55-64`）；`onDetachedFromWindow`/`onWindowVisibilityChanged` 触发 shutdown（`72-76`、`90-94`） | 真实 `Handler` 定时器、屏幕广播 receiver 注销、Service 生命周期回调未在设备观察 |
| 前台服务 / 通知 | 宿主只用 fake 平台计数，不能执行或验证通知；日志证明受限 acquire 失败时 0 capture/upload 且 release/watch 清理 | `SkydiveMicService` 通知频道 `skydive.hold`、通知 id 18073（`90-96`）；`Lease.close` `stopForeground(STOP_FOREGROUND_REMOVE)` + `stopSelf()`（`55-64`）；`START_NOT_STICKY`（`103`）；`onDestroy` 触发 `destroyed→fail`（`106-109`）；清单声明 microphone FGS 类型与权限（`AndroidManifest.xml:7-8,216-217`） | **阻塞/未运行**：真实前台服务启动、通知出现/移除、Android 14+ 限制、服务被杀后清理 |
| 网络/ProviderCall | 取消/锁屏/关闭场景取消 `ProviderCall`（`voice_lock_upload_cancel_called=1`、`voice_late_transcript_cancel_call=1`、`chain_close_upload_cancelled=1`）；所有失败单次尝试无重试；无迟到 transcript | `VoiceTurn.recognize` 单次 `isOneShot` POST，`ProviderCall.cancel` 中止（`SkydiveAsr.kt:67-82`）；`BunnyWeb().use` 关闭与 `wav.fill(0)` | 真实网络、服务端取消与计费不可验证；不访问真实接口 |

## 5. 专项：Android 14+ 可见页面预备后第一次与第二次录音（单列）

> 本节严格区分：**真实代码路径（静态）**、**宿主模拟（已执行通过）**、**真机验证（阻塞/未运行）**。宿主模拟不执行 Android OS 的 `prepareFromVisible`、`SkydiveMicService.Lease`、`startForegroundService`、`startForeground`、`AudioRecord` 或 Android 14+ 后台启动策略。

### 5.1 代码路径（静态证据）

1. **可见页面入口**：启动页按钮 `sky.launch.prepareVoice` 调用 MethodChannel `bunny/skydive.prepareVoice`（`bunny_phone.dart:751-762`），提示“请在 15 秒内切入目标应用并按住说话”。按钮只在 `opened` 时显示，用户显式点击才触发。
2. **原生门控**：`SkydiveBridge.kt:133-141` 要求 `activity != null && activity.hasWindowFocus() && s != null && s.id == sessionId && !s.dead && permission(a)`，否则返回 false；有权限则调用 `s.window.prepare(a)`。
3. **语音预备**：`SkyWindow.kt:242-244` 只调用 `recorder.prepare`；`SkydiveVoice.kt:140-144` 要求 disposed=false、无 pending、`host is AndroidVoice`；`AndroidVoice.prepareFromVisible`（`SkydiveVoice.kt:68-87`）要求主线程、`lease == null`、`activity.hasWindowFocus()`、`safe()`（权限 + 亮屏解锁 + 非静音 + `MODE_NORMAL`，`49-50`），然后注册 `ACTION_SCREEN_OFF` 监听并创建 `Lease`，调用 `ticket.acquire(app)`；4 秒内服务就绪后设 `prepared=true`、`answered=true`、安排 15 秒过期，再回调 `ready(true)`。**整条预备路径没有 `capture()`、`transcribe()`、HTTP 或文件写入**；若 acquire 失败/超时/服务销毁，`lease=null, prepared=false`，未回答时回调 `ready(false)`，`idle()` 在无 pending 时注销锁屏 receiver。
4. **第一次录音**：切入目标后长按成立 → `SkyInput.begin` → `SkydiveVoice.start` → `host.acquire`（`SkydiveVoice.kt:95-105`）看到 `lease != null && prepared`，复用已 attach 的 `Lease`（`Lease.acquire` 在 `service != null` 时直接移除超时并 `onReady()`，`SkydiveMicService.kt:25-29`），随后才创建 `AudioRecord` 采集。松手后 `finish` → 采集线程退出 → 主线程 `release(t)`（`SkydiveVoice.kt:184-196`）→ `AndroidVoice.release` 调用 `lease.close()`，即 `stopForeground(STOP_FOREGROUND_REMOVE)+stopSelf()`，`lease=null, prepared=false`（`111-116`、`SkydiveMicService.kt:55-64`）；之后才进入 ASR 上传。
5. **第二次录音（未重新预备）**：第一次松手已关闭并释放租约。再次长按 → `host.acquire` 见 `lease == null`，创建新 `Lease` 并调用 `ctx.startForegroundService(...)`（`SkydiveVoice.kt:98-104`、`SkydiveMicService.kt:34-39`）。此时 Bunny 不在前台（目标应用在前台，控制窗是 accessibility overlay）。**Android 14+（API 34/35+）对 microphone 型前台服务启动和后台启动有系统限制**；仓库设计文档 `docs/qa/v18-voice.md:25` 也明确写明 API 31+ 后台启动限制、34+ 使用中权限/类型限制、35+ 不能只凭悬浮许可假定豁免。若系统抛出 `RuntimeException` 或服务未 attach，`Lease.fail→lost` → `SkydiveVoice.fail(t, "foreground_required")`，0 采集、0 上传、清 watch/release，`SkyWindow` 提示“回 Bunny 准备录音”（`SkyWindow.kt:548`）：用户须回可见页面重新点击预备后再切换目标。若系统实际允许，则走 `Service.onStartCommand` 创建频道与通知（API 30+ 带 `FOREGROUND_SERVICE_TYPE_MICROPHONE`），随后 attach 并采集。**因此第二次录音在 Android 14+ 不是“预备一次永久复用”**，而是依赖系统是否允许后台启动，或需要再次从可见页面预备。
6. **15 秒过期**：`Lease.expireUnused()` 15 秒后执行 `timeout→fail→close→lost`（`SkydiveMicService.kt:42-44,66-70`）；`prepareFromVisible` 的 lost 回调清 `lease/prepared`、`idle()` 注销锁屏监听（`SkydiveVoice.kt:73-79`）。已回调过 `ready(true)` 时（`answered=true`）过期不会再回调 false，UI 无二次提示；下一次长按将以 `foreground_required` 提示回 Bunny 预备。这是静态行为观察，未改产品。

### 5.2 宿主模拟结果（已执行，仅模拟）

| 用例 | 执行内容 | 结果 |
|---|---|---|
| Kotlin `android14_sim_*`（真实 `SkydiveVoice`+`SkyInput`+假平台，acquire 脚本模拟“预备后首次成功、第二次失败”） | 按压前无 capture/upload/acquire；首次 750 帧（15 秒合成）完整单次上传 480,044 B WAV、事件序列 `pressStarted→recordingStarted→pressReleased→recognizing→transcript`、input 空闲、watch 清理；第二次按压 acquire 第 2 次被拒→`voiceError(foreground_required)`、capture 仍 1 次、request 仍 1 次、release 调用、watch 清理、input 空闲 | **通过**（模拟） |
| Kotlin `android14_sim_expired_*`（模拟预备过期/未预备，acquire 同步失败） | 按压→`pressStarted, voiceError(foreground_required)`，0 capture、0 upload、watch 清理、input 空闲 | **通过**（模拟） |
| Dart `dart_android14_sim_first_second_recording`（真实 controller + 假通道） | 首次 press+transcript→1 个 input；第二次 press 收到 `voiceError(foreground_required)`→无 input；随后迟到的 `recordingStarted`/`transcript` 返回 false；未误关窗（native close=0） | **通过**（模拟） |

上述模拟只验证真实产品状态机/控制器对“首次成功、第二次 foreground_required、预备过期后失败”的**事件序列**处理，不验证系统是否真的允许首次或拒绝第二次；不执行 `AndroidVoice`、`Lease`、Service、通知与权限。

### 5.3 真机验证（阻塞 / 未运行）

当前无 Android 设备、模拟器、完整 Gradle/APK 构建与真实 Android 运行时，以下全部 **阻塞（未运行）**，需在 API 34、35、36 真机（至少一台 OEM 受限机型）执行：

1. **预备不开麦**：进入可见 Bunny 页面（有窗口焦点、已授权 RECORD_AUDIO），打开悬浮窗但未按住；点击“准备跨应用录音（不开麦）”，确认返回 true/提示 15 秒；在按下前确认无语音事件、无 capture/上传（以原生日志/事件计数），并观察通知与系统麦克风隐私指示的真实状态。
2. **第一次录音**：15 秒内切到已授权目标，长按 15 秒后松手；期望 1 次 `recordingStarted`、整段 15 秒音频单次上传/单次 transcript/单次 input；记录真实通知、隐私指示与释放后通知是否移除。
3. **第二次录音（不重新预备）**：紧接着再次长按；记录实际结果是成功采集，还是收到 `foreground_required` 且 0 采集/0 上传、提示回 Bunny；分别记录 API 34/35/36 与 OEM 机型差异。若失败，验证返回可见页面再次点击预备后是否恢复为“第一次可录”。
4. **15 秒过期**：点击预备后等待超过 15 秒再切目标长按；期望租约已失效→`foreground_required`、0 采集/0 上传、无残留通知；再验证重新预备可恢复。
5. **生命周期**：在第一次/第二次录音中分别触发锁屏、来电/音频抢占、撤权、切应用、系统 CANCEL、多指、后台受限、关闭；核对 0 上传（或已取消在途请求）、通知移除、服务停止、重新开窗正常；100 次开合检查无通知/线程/接收器/音频会话残留。

## 6. 缺陷、最小复现与建议

### DEF-V18AUDIO-01：识别中可切回键盘，文字与迟到语音各提交一条指令

- **严重程度**：P2（中）。触发需要用户在识别窗口内切模式并发送文字；后果是两条独立指令而非同一条重复，但可能执行用户未预期的语音指令。
- **位置**：`SkyState.kt:102-103`（`held` 只含 STARTING/RECORDING）、`:108-110`（`toggle` 只检查 `!held`）；`SkyWindow.kt:300-308`（`switch` 只拦截 holding/dragging，切回键盘后 `focus(true)`）、`:280-298`（`submit` 只拦截当前 `voiceMode`）、`:507-556`（迟到 transcript 仍按 active press 处理）；Dart `bunny_skydive.dart:249-327`（两事件分别进入 `_submit`，FIFO 保序但不合并）。
- **实测**：`logs/kotlin-harness.log:47`：`DEFECT sky_toggle_allowed_while_recognizing ... voiceMode changed true->false ... typed submit + late transcript can both dispatch`。Dart `dart_typed_voice_interleave_unique_commands` 实测两事件产生 2 个唯一 input、无重复 commandId，说明下游不会把“两条不同指令”去重。
- **最小复现**（真实 `SkyInput`，JVM 同包夹具即可）：
  ```kotlin
  val v = object : SkyVoice {
      override fun start(id: SkyStamp) {}
      override fun finish(id: String) {}
      override fun cancel(id: String) {}
      override fun dispose() {}
  }
  val input = SkyInput(v) { _, _, _ -> }
  input.toggle() // voiceMode = true
  val st = SkyStamp("s", "r", 1, "A")
  input.begin(st, true)
  input.receive(st, "recordingStarted", "")
  input.up(false)                    // RELEASED
  input.receive(st, "recognizing", "") // RECOGNIZING, held=false
  input.toggle()                     // 实际切换：voiceMode 变 false（回到键盘模式）
  check(!input.voiceMode)            // 复现成功；此时 SkyWindow.submit 可发文字
  ```
  或直接运行 `verify-v18-audio.sh` 查看 `sky_toggle_allowed_while_recognizing`。窗口侧复现步骤：识别中“识别中”提示出现时点左侧键盘/语音切换按钮，切回键盘后输入文字并发送，再等语音终稿返回。
- **影响边界**：只有识别中用户主动切回键盘**并**发送文字才会出现两条独立指令；Dart 仍校验当前 target/page/revision/run，旧目标无法重放；不构成同一命令重复提交。若只切换不发文字，语音 transcript 仍按原 press 正常提交。
- **建议**：`SkyInput.toggle()` 仅在 `state == IDLE`（或至少 `!held && active == null`）允许切换；`SkyWindow.switch()` 同时检查 `input?.active == null`；补充 RELEASED/RECOGNIZING 切换被阻与 UI 不打开键盘的测试。若不希望阻塞切换，则切换时必须保留 active press 的归属并在文字提交前明确询问/丢弃其一，不能两路同时自动提交。

### DEF-V18AUDIO-02：Dart 静默丢弃原生允许的 4097–12000 字符 transcript

- **严重程度**：P3（低）。触发需 ASR 返回超过 4096 字符，现实概率低；但属于静默数据丢失且无用户提示。
- **位置**：`bunny_skydive.dart:166-167`（`if (!resume && (text.trim().isEmpty || text.length > 4096)) return;`）；原生 `SkydiveAsr.kt:79-82` 调用 `MmxApi.transcribe(..., strictText = true)`，`Mmx.kt:82-85` 严格返回 `<=12000` 字符（12001 抛错→`asr_failed`）。
- **实测**：`logs/kotlin-harness.log`：原生 4096/4097/5000/12000 字符均 `transcript` 且保留长度；12001→`asr_failed`。`logs/dart-controller.log:30-31`：`DEFECT dart_transcript_len_4097_silently_dropped inputs=0`、`dart_transcript_len_5000_silently_dropped inputs=0`；4096 正常 1 个 input；事件函数返回 true，press 已被移除，无错误提示。
- **最小复现**（Dart 夹具，真实 `BunnySkydiveController`）：
  ```dart
  final h = SkyHarness();
  await h.controller.open();
  await h.press('p');
  final ok = await h.send('transcript', 'p', 'a' * 4097);
  // ok == true, 但 h.inputs.isEmpty == true；无 voiceError/UI 提示
  ```
  或运行 `flutter test --no-pub --concurrency=1 -r expanded ../tooling/bunny-reliability/v18-audio/bunny_skydive_acceptance_test.dart`，查看对应 DEFECT 行。
- **影响**：长 ASR 结果被原生成功产出、通过通道送达 Dart 后无声消失，用户以为已发送/无反馈；与原生 12000 上限契约不一致。4096 以下正常；4096 恰好提交，4097 起丢失。
- **建议**：统一契约并显式失败：要么将原生 `MmxApi.transcribe(strictText=true)` 或 `VoiceTurn.recognize` 收紧到同一 4096 并在超限时发 `voiceError(text_too_long)` 供 UI 提示；要么允许 Dart `_submit` 接受至原生上限 12000，并确认 Node/phone input 侧长度限制兼容。至少 `event` 不应在丢弃时返回 true；补 4096/4097/12000 边界测试。

### 其他观察（非缺陷）

- **Dart `_seen` 有界上限**：同会话最多记录 4096 个 pressId（`bunny_skydive.dart:285`）；超过后新 `pressStarted` 返回 false，原生 `SkydiveBridge.Session.emit` 的拒绝回调会触发 `notImplemented()` 关窗，`close/重新 open` 后清空恢复。测试先在同一个会话占用 8 个 ID，故日志记录在 4088 达到上限，总上限仍是 4096。属于有界设计/可观察行为，不列缺陷。
- **原生与 Dart 上限**：原生 `SkydiveVoice` 的 `seen` 上限 256、pending 上限 3；Dart `_presses` 上限 8；均按源码执行通过。
- **预备过期无主动 UI 回调**：15 秒过期发生在 `ready(true)` 之后时，原生只静默释放租约，下一次按压才以 `foreground_required` 提示；用户可回 Bunny 重新预备。是否需要在过期时主动通知 UI 可作为交互改进评估，本轮仅记录静态行为。

## 7. 未运行、阻塞与范围外清单

- **阻塞**（缺环境）：Android 真机/模拟器、Android 运行时、完整 Gradle/APK 构建；真实 `AudioRecord`/`AudioManager`、权限对话框、前台服务启动与通知、锁屏 Keyguard、来电/音频焦点、系统 `MotionEvent`（CANCEL/多指/手势）、AppOps 撤权、无障碍悬浮窗/窗口焦点/Insets、服务被杀与重启。`android-all-15.jar` 只是编译类路径，直接运行 Android 框架方法会因 stub 失败，不能代替设备。
- **未运行**（约束/范围）：真实 ASR 与模型网络、真实账号/密钥/付费接口、个人数据、音频设备、APK 构建与发布；Android 14+ 可见页面预备的真实 FGS 成功/失败率与 OEM 差异；真实设备上的通知隐私指示与锁屏/通话交互。
- **不换算声明**：本轮所有 15 秒/60 秒均为合成帧数与逻辑状态（750/3000 帧），非墙钟实时采集；测试时长、线程/队列耗时、设备帧率、耗电、麦克风时延均不可由本报告数值换算或证明。

## 8. 产物清单

- 验收报告：`docs/research/v18-audio/README.md`（本文件）。
- 复验脚本：`dsh-go/tooling/bunny-reliability/v18-audio/verify-v18-audio.sh`。
- Kotlin 夹具：`dsh-go/tooling/bunny-reliability/v18-audio/V18AudioHarness.kt`（真实产品模块 + 合成音频/假平台；含 `android14PrepareSimulation`）。
- Dart 夹具：`dsh-go/tooling/bunny-reliability/v18-audio/bunny_skydive_acceptance_test.dart`（真实 `BunnySkydiveController`；16 项）。
- 脱敏日志：`docs/research/v18-audio/logs/{compile.log,kotlin-harness.log,dart-controller.log}`（仅合成名称/计数，已去除绝对路径；不含凭据、账号或音频）。
