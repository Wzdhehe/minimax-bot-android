# V18 Skydive 并行开发接口

起点为 V17 联合版 b71b5b3f。订阅显示 DeepSeek V4.1 Flash 1214，模型 ID 为 DeepSeek-Flash。输入支持文字和图片。只在明确关闭思考时设置 effort=none，经 anthropic-messages 发送 thinking.type=disabled。平台实际响应待测。自定义供应商不改名。无旧 ID 迁移。Skydive 首次读取为开，仅影响可用的 browser 和 phone_flow 多步偏好，现有显式关闭、权限、PTC、工具可用性保持独立。

## 下一阶段并行接口

- A 负责 Node 与 Flutter 控制器、独立模型选择和任务归属。B 负责 Android 语音实现与 ASR 请求。C 负责 Android 悬浮窗、Flutter 左栏、设置入口及原生桥。各自按以下接口与替身测试，不重复实现对方文件。
- C 注册 Android MethodChannel bunny/skydive。Flutter 到 Android 为 open、render、close、listenStart、listenStop、listenCancel。open 只开窗，不开麦。render 包含 sessionId、runId、revision、phase、activity、modelLabel、listening、draft、models、selection。models 是显示所需的 providerId、modelId、label、efforts，selection 只含 providerId、modelId 和可选 effort。禁止令牌、音频与截图进入状态或日志。
- C 向 Flutter 调用 event，携带 sessionId、runId、revision、type。type 为 submit（text）、select（selection）、pause、resume、cancel、close、listenStart、listenStop、transcript（sequence、text、final）、voiceError（code）。A 在 lib/bunny/bunny_skydive.dart 导出 BunnySkydiveController，构造参数 required Future<Map<String,dynamic>> Function(String, [Map<String,dynamic>?]) call，由 C 在主 BunnyHomeState 持有，调用 open() 和 dispose()。A 独占 Flutter 侧通道 handler。单独用可替换适配器测试，最终由主控合入真实接线。通道掉线或旧代次指令不可执行动作。停止动作立即打断原生排队，必须等安全点确认才显示暂停。由 C 负责原生中止和失效，A 负责 Node 取消、保留目标、继续时重新观察和校验。不重放已完成动作。
- B 在 Android 的 bot 包交付 SkydiveVoice(context: Context, emit: (Map<String,Any>) -> Unit)，主线程调用 start(sessionId: String, runId: String, revision: Long)、stop()、cancel()、dispose()。emit 采用上面的 event 结构，主线程有序回调。C 持有 B 实例并把语音事件转发到 A。B 自己管理录音与必要的前台服务及麦克风相关清单。C 负责可见页面的系统授权入口。停止监听提交有效尾段，取消和关闭丢弃。语音结果进可编辑草稿，显式发送才执行。运行中的动作和麦克风各自独立。
- A/B/C 的独立提交须能在各自基线上编译。跨组引用采用独立接线补丁交主控，不在生产植入空实现。旧主聊与任务审批共用 V17 作用域，保持系统无障碍、目标应用、敏感页、截图与授权边界。手动停止/关闭、锁屏、切号、权限撤销优先于模型响应。悬浮窗收起仍须能看到监听状态和停止入口。
- DeftHand 参考 Joker-x-dev/DeftHand 5bbae921d80abd18920daee07737449fdeb84004 的 AiOverlayWindow、AgentRunOverlayBridge、AiSpeechRecognitionController。仅参考交互及分层，独立实现，不引入其源码、资源或依赖。

## 基线实测

Node v24.22.3 定向 72 项通过，覆盖 workbench、订阅请求、浏览器派发、Phone、V2-05。Flutter 定向 31 项通过，覆盖 v7_settings、bunny_home、bunny_v14_settings、bunny_v17_feel。Kotlin 提取实际 subscriptionRow 和 GuestProviderCatalog 执行账号目录断言通过，未运行完整账号套件。Python Preview 断言已同步，未跑完整 Preview。未测真实 MiniMax、Android APK、真机。独立操控模型、语音和浮窗均为下一阶段工作。
