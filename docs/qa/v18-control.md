# V18 A · Skydive 独立模型与动作控制

基线 fix/v18-ocr 02e10e65f129121edf0537a6e538e54ed358f463。ARM64 Preview main.dart → BunnyHomeState → BunnyClient.call → bunny-preview.mjs mutate → 独立 planner → bunny-actions.payload / native probe → 原 phoneTool、phoneQuestion、runPhone → Android PhoneGate → WindowSession。模型目录取 projectNativeCatalog，独立选择不修改 assistant、task、浏览器或 board.skydive()。V10_WIRING 为兼容开关。控制窗与 B 的 ASR 归 C 持有，A 不开麦。

## CHECKPOINT 1

基线 PhoneGate.status 在忙时只回 busy，不提供窗口身份。PhoneGate.approve 校验 perm_ 单次许可，30 秒有效，不能把服务端生成的请求 ID 当授权。原 runPhone 取消抛错导致已知回执丢失。合成第 1 步成功、第 2 步中断，红测 completed 为 undefined。新可选回调只发步骤号、操作类型及核验标记，不传节点。模型工具参数须完整并校验，复用四协议 payload 和 delta。

只读对照 a13n-go 2e0ee1bb03728e4c5266ccf9a420a24a7b86efff 的 app/src/main/assets/a13n_go/{session,live_mobile}.py 和 spec/live-mobile.md，借鉴批次局部标识与按需观察。DeftHand 5bbae921d80abd18920daee07737449fdeb84004 的 SkydiveCommandEvents、AiOverlayWindow、AgentRunOverlayBridge、AiSpeechRecognitionController 参考命令归属与本地停止。dsh-skydive 86c9c05f777438dacb00210996091431c24b98db src/voice/session.js 参考单执行器，允许并发只读规划。未移植外部代码、依赖或实时后端。

## CHECKPOINT 2

d72b194 首阶段 Node 手机、订阅、专项 34/34。接入 POST /bunny/skydive，登录代次来自 historyIdentity，稳定 owner 分隔选择，失效目录不回退付费来源。状态仅活动时单个 watch 挂起，闲置无轮询。新输入取消旧只读规划，保留手机批次。工具端只接受完整单个调用。control.wait 保留提问，暂停、取消和新动作分开。占用设备时不以 status 的 busy 代替目标权限。先验证前台，再由用户核对原始问题，Android phoneApprove 后 PhoneGate 复核。串行提交等设备安全点，未知步骤交还用户。已授权视觉只传 mbot_phone_frame 一次性引用，使用原生 OCR，不取原图。

以真实 createContextStore 和 createContextCompactor 做 85 轮 SQLite 内存夹具。第一次合成摘要错误用了主聊五段，task 解析按预期拒绝。修正替身按 TASK_HEADINGS 八段输出，断言保留最新修正、目标、隔离另一任务及拒绝超预算。12 项专项通过。复用 preview 的 context.prepareTurn / abort 和预算，临时命名空间仅开放给当前窗口，切换任务与关闭时撤销，收据只含步骤类型与结果，不记节点和视觉。异常杀进程无恢复执行，孤立摘要清理仍需主控覆盖。后台预压缩与硬预算走已有服务。

## CHECKPOINT 3

Flutter 3.47.9、Dart 3.13.7，使用合成通道替身。独立回归 48/48，包含 7 项新增测试，100 次开合、15 秒虚拟按住、乱序转写、重复提交、stopped / unknown / stale、撤权及设置选择。初跑缺 package_graph、临时空间不足和字体路径缺失均未算通过，改在独立内存文件系统复用已安装的同项目依赖，指定 DSH_TEST_FONT_DIR 后重跑。未改原断言。独立设置入口 showBunnySkydiveModel(context, controller) 复用现有排序，模型选择不要求打开窗。未接真实录音或原生窗。

Linux Preview 使用 test-bunny-store --preview 及 test-bunny-skydive-preview.py。真实 socketpair、SQLite、startPreview，模型和手机 FD 是合成替身。运行三次进程，验证助手和独立配置、观察待授权、不污染主聊、保存选择、重启不恢复窗口和旧会话失败。原 phone-chain 也通过。
