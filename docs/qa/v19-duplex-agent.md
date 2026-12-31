<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V19 B 全双工控制器交接

基线为 fix/v18-combined 的 91fef8a8。B 的代码在 dsh-go/tooling/android-node-probe 下的 bunny-duplex*.mjs、bunny-preview.mjs 和独立 Dart 接线 dsh-go/app/lib/bunny/bunny_duplex.dart。V18 只增加设备占用查询。两个入口互斥。没有修改 Kotlin、Flutter 页面、悬浮窗或 vendor。

## A/C 联调约定

C 在用户主动开启时创建一次 BunnyDuplex(call: client.call, native: adapter)，调用 start()。adapter 是 A/C 实现的可信回调，签名见 DuplexNative。Node POST /bunny/duplex 复用 BunnyClient 的凭据和 FD 通道。start 的 key 仅在 Dart 内存中使用。poll 取走一条命令，answer 以唯一 id 应答，超时不重放。请求最多等 30 秒，停止轮询 45 秒清理。Main 需在进程失联时自行停止。用户结束、账号切换、授权撤销和锁屏直接调用 stop()，原生 kill switch 需先同步封锁设备、清理授权和媒体，不能依赖 JS 调度。

每项 adapter 应答返回 Map，结果放 value。open、observe、approve、grant、gesture、handoff 同时返回最新 screen 和 allowed（当前获准包名数组）。screen 为 {app,foreground,targetId,pageId,version,rotation}。前两项是包名，两个 Id 是非空字符串，version 是非负整数屏幕版本，rotation 是角度 0/90/180/270。页面、窗口、布局和旋转改变要更新相应标记。禁止用模型参数填充这些字段。原始音视频走 A 的直连通道。

| adapter 方法 | Main 行为和 value |
|---|---|
| open | 使用新的 sessionId、runId 和 init 在 mode=omni 建立 MiniCPM-o-5.5 连接。session 就绪才返回 true。恢复时在新观察完成前暂缓送模型输入。 |
| send | 原样按序发送 message 到对应连接，只发送一次，成功返回 true。过期连接丢弃。 |
| observe | 校验授权和前台后，向 A 更新画面，返回无障碍或 OCR 可见文本字符串，允许空字符串。 |
| approve | 绑定 commandId、作用域和精确 batch 或控制操作，检查授权，用户允许返回 true。审批本身不能取消正在执行的动作。 |
| grant | 再核对 commandId、index、frame、remainingMs 及 command。为指定 id 发一次授权，成功返回 true。phone 走 PhoneGate 前台模式，browser 使用 runId 作为页面 owner 并校验 lease 和完整 question。 |
| gesture | 使用原有受控手势执行器，核对一次授权并在执行边界复查页面、前台、授权和剩余时间。坐标是左上原点的 0..999，时间单位毫秒。切换应用须核对源和目标。返回 {ok:true}、确定未发出的 {error:'denied'} 或 {unknown:true}。 |
| revoke | 清除未消费的 id，已消费也可幂等调用。 |
| handoff | 旧步骤收尾后核对有效期，切到 nextRunId，完成才返回 stopped。 |
| stop | 恢复前立即冻结旧会话，撤销未消费授权，停止手势，关闭旧连接。确认停止才返回 stopped。 |
| emergencyStop | 本地急停，不依赖网络或其他在途回调。 |

调用 forward('event', envelope) 转交官方事件，envelope 带事件产生时的 sessionId、runId、event，以及 FC 所需的最新 screen、allowed。不要用新作用域重标旧回调。提交完整 response.tool_call.done，字段为 tool_call_id 与 call.{name,arguments}。解析错误由服务端处理。语音活动、录音、媒体包和普通回复都不会触发交接。后台任务仅在来源和账号已核实且绑定当前 run 时用 forward('progress', {sessionId,runId,text})，由 MiniCPM 决定播报。缺失目标、前台应用变化或回执不确定时模型需询问，用户在本地确认后调用 forward('confirm', {sessionId,runId,screen,allowed,observation})。observation 来自最新观察。任何工具、记忆和模型都没有本地确认权限。

## 执行和恢复边界

- 一次观察只接受一个批次，最多 8 步，有效期 30 秒，失败位置从 1 起。交接先封住后续步骤，再等已发出步骤结算。手势不能用未批准的替代路径。NativeModelBroker 在处理本地 phone/browser 前要求有效目录项，因此路由优先使用 MiniCPM 目录项，否则仅借用现有目录的本地 web 路由。适配器只传 web，不传 messages 或 request。手机限定 act，不进入 task 规划器。
- 每次通话只在内存保留最近 4 条语义要求、24 个动作类型、累计数、当前回执和有限文本。每个会话最多记 8192 个调用编号，到限停止。无转写、独立 ASR、原始媒体历史或额外压缩模型。进程退出后不恢复。
- kv_cache_length 仅作观测。仅 timeout、明确 context_exhausted 和可恢复 network_lost 允许换会话，整次通话至多两次。后两项是 A 的本地分类，不能把鉴权、余额、主动关闭或未知错误映射为网络丢失。恢复先等原生停止，重新注入 system.segments 中的非可信语义数据，再观察并发送 input.standalone_event。继续执行需要新的 FC 和新审批。
- 参考 [a13n-go](https://github.com/saurlax/a13n-go/tree/2e0ee1b) 的批量回执与历史、[DeftHand](https://github.com/Joker-x-dev/DeftHand/tree/5bbae92) 的画面和命令顺序校验、[托管协议及示例](https://platform.modelbest.cn/console/docs/api/o5_5) 的 FC 事件。[开源推理引擎](https://github.com/OpenBMB/llama.cpp-omni) 的 kv_surgery 不作为托管能力假设。

## 宿主机验证

在 dsh-go/tooling/android-node-probe 运行，Node v24.22.3，Dart 3.14.5。

```sh
npm ci --prefix ../mobile-runtime-bundle --ignore-scripts --no-audit --no-fund --cache /tmp/bunny-npm
node --test test-bunny-{duplex,skydive,phone,browser,browser-session,browser-v4,preview-ask}.mjs
dart analyze test-bunny-duplex.dart ../../app/lib/bunny/bunny_duplex.dart
dart --enable-asserts test-bunny-duplex.dart
```

101 项 Node 测试通过，其中 21 项为新增回放。Dart 单文件接线与回放分析通过，媒体过滤和急停断言通过。格式化时环境缺少 flutter_lints 配置包，未运行完整 Flutter 分析。没有使用收费模型。Android 的实时音画、原生授权与手势、页面、后台进度来源和端到端恢复仍需 A/C 连接并进行真机验证。
