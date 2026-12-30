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

## CHECKPOINT 4 · 控制器与主控接线

8516158840840af35b9b1b41973377cd6a40307d 为 Node 初接入，bcd1db3045591a720735e400fee37ebf07e82a7f 为 Flutter 初接入。后续复审补两项红测，现已通过。第一项在旧手势挂起时提出新目标，修前无可提交计划，修后旧序列只执行 1，新批执行 1、2，峰值 1。结果未知则交接失败，不启动新批。第二项模拟审批时 pageId 改变，旧计划作废，再观察需要新的独立许可。新计划没有继承旧批准。预检与提交都核验当前 offer，过期或未知状态不重试。实时批次使用原 runPhone 的逐步核验。主任务与控制字幕分开，只有 control.wait 明确保留提问，不用标点猜测。

### 主控命令（在集成工作树执行）
```bash
git fetch origin fix/v18-control
# 主控集成本分支产品提交后，按 C 的同名实现去重
git apply --check docs/qa/v18-control-home.patch docs/qa/v18-control-foreground.patch
git apply docs/qa/v18-control-home.patch docs/qa/v18-control-foreground.patch
```

- home 补丁提供主聊天状态的惰性 skydive getter，换号关闭、dispose 注销。C 左栏使用 await skydive.open()，模型设置使用 await showBunnySkydiveModel(context, skydive)，从 bunny_skydive_model.dart 导入。不在任务子页创建 handler。
- foreground 补丁是启用动作的前置条件，或由 C 保留等价保护。V18 基线 BunnyPhoneService.kt:164–166 会 startActivity。新增 perm_sky- 路径经 PhoneGate 校验原始许可后只用前台窗口，不启动应用，不走旧启动等待。未改变普通 Phone Use。保留临时 PhoneOverlay 停止机制。C 须协调常驻窗和临时指针、保持安全停止，不能把动作批次结束当成关闭控制窗。只应用补丁仍缺 C 窗口与 B 服务。
- C 实现 bunny/skydive 的 open、render、close、handoff 及以下安全对接。target 是只读的前台就绪证明，传入 sessionId、runId、revision，返回相同三项和 ready、app、targetId、pageId。targetId 是本次选择的不透明标识，绑定实际用户、包、授权代次和账号。pageId 为不透明页面版本，不能用帧序号或字幕序号。均限 160 个 ASCII 字母数字、点、冒号、短横或下划线。须由原生侧确认编辑已收键盘且焦点回到目标，系统遮挡、敏感、未选、锁屏和离开目标均拒绝。target 不读取或返回屏幕内容。目标变化发 targetLost，锁屏 locked，撤权 revoked，切号 accountChanged，同时在原生端立即封住动作和采集。不能只靠 Flutter 快照。桥不可用时不批准。
- C 按 sessionId、runId、revision 发送 event。空 runId 用空串。pressStarted 还需唯一 pressId 和 targetId，录音成功后 forwarding recordingStarted，正常松手 pressReleased 在 finish 之前，随后 recognizing 和唯一 transcript。取消、空结果、未成功启动、voiceError 均无输入。只序列化短提交，不阻塞原任务或等待模型。录音 UI 本地拥有，draft=null 不改编辑区。submit 建议携带唯一 commandId。字幕只取协议可见文本，最多 512 码点，按 replyId/seq 更新，null 清空。C 负责旧定时器、排版、停留、频率、触摸和失效清理。
- render.approval 是待用户确认的原 Phone Use 问题，必须完整展示 question，按 commandId 回 approve 或 deny。不能将字幕或模型文本作为同意。Flutter 经原 minimax/bot-settings.phoneApprove 发起一次许可，失败时尝试 phoneRevoke。C 收到 handoff(sessionId,runId,revision,nextRunId,commandId) 先确认当前目标及页面与该命令一致，幂等封旧并等安全点，回 commandId 和 stopped/stale/unknown。只读 observe/watch 不交接。模型控制使用 halt（同一归属加 op=pause/cancel），手动 pause/cancel 在 C 立即阻断后附 status。unknown 交还用户，不能假报暂停。端侧仍须实现独立停止和失联保护。status 不能代替一次性授权。
- 运行状态来自设备回执。issue=select_model / model_changed 请重新选择，vision_unavailable 使用节点或手选图片模型，target_required 回到已选前台，phone_busy 等待，unreadable / phone_outcome_unknown 交还用户。没有厂商实际接口时不能检测平台是否真正接受 effort。会话内 pressId 去重上限 4096、未完成录音 8、未压缩记录保护阈值 512。模型输入超过预算拒绝盲动。保存正文仅限运行中必要的内存上下文，未给控制窗另建持久历史。当前未接主聊历史回看控制窗回复。
