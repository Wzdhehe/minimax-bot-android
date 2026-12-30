# V18 A · Skydive 独立模型与动作控制

基线 fix/v18-ocr 02e10e65f129121edf0537a6e538e54ed358f463。ARM64 Preview main.dart → BunnyHomeState → BunnyClient.call → bunny-preview.mjs mutate → 独立 planner → bunny-actions.payload / native probe → 原 phoneTool、phoneQuestion、runPhone → Android PhoneGate → WindowSession。模型目录取 projectNativeCatalog，独立选择不修改 assistant、task、浏览器或 board.skydive()。V10_WIRING 为兼容开关。控制窗与 B 的 ASR 归 C 持有，A 不开麦。

## CHECKPOINT 1

基线 PhoneGate.status 在忙时只回 busy，不提供窗口身份。PhoneGate.approve 校验 perm_ 单次许可，30 秒有效，不能把服务端生成的请求 ID 当授权。原 runPhone 取消抛错导致已知回执丢失。合成第 1 步成功、第 2 步中断，红测 completed 为 undefined。新可选回调只发步骤号、操作类型及核验标记，不传节点。模型工具参数须完整并校验，复用四协议 payload 和 delta。

只读对照 a13n-go 2e0ee1bb03728e4c5266ccf9a420a24a7b86efff 的 app/src/main/assets/a13n_go/{session,live_mobile}.py 和 spec/live-mobile.md，借鉴批次局部标识与按需观察。DeftHand 5bbae921d80abd18920daee07737449fdeb84004 的 SkydiveCommandEvents、AiOverlayWindow、AgentRunOverlayBridge、AiSpeechRecognitionController 参考命令归属与本地停止。dsh-skydive 86c9c05f777438dacb00210996091431c24b98db src/voice/session.js 参考单执行器，允许并发只读规划。未移植外部代码、依赖或实时后端。
