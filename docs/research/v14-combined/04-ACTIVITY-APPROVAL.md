# 04 · 主聊与任务当前动作（activity）验收

**对象**：`fix/v14-activity` 改动 `4c57d653` 已在目标 `f411d72f` 中（`bunny_activity.dart`、`bunny_home.dart`、`bunny_task_detail.dart`、`bunny-actions.mjs`、`test-bunny-activity.mjs` 等）。产品源码未改。

## 1. 执行结果

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| `node dsh-go/tooling/android-node-probe/test-bunny-activity.mjs` | **4/4 通过** | Node 24.22.3 |
| `tests/activity-probe.mjs --root=/workspace/v14/combined` | **26/26 通过**（9 场景；`activity-v14.json`） | 直接 import 产品 `bunny-actions.mjs` 的 `coordinate()`，可控 promise 延迟 |
| 同探针在 V13 基线 | 26/26 通过，但 `hasActivityDart=false`、执行中 `activity:null` | 证明基线没有 activity 能力；26/26 是“基线符合无 activity”的断言，不是 V14 结果 |
| `bunny_activity_test.dart` | **未测（阻塞：无 Flutter/Dart）** | 不计通过 |

## 2. 可控延迟场景（真实 `coordinate()`）

| 场景 | 实测 | 期望对照 | 结论 |
| --- | --- | --- | --- |
| S1 普通工具延迟（`session_list`，延迟 20ms，参数含 `PRIVATE_ARG`） | 执行中 state 为 `{"tool":"session_list"}`；`hasPrivate=false`；下一步 `null`；回合后 `activity=null` | 只暴露工具码，不暴露参数/内部推理；完成后清除 | 通过 |
| S2 审批挂起（`assignment_stop`） | `duringInvoke.activity={"tool":"prepare_assignment_stop"}`；回合结果“请确认任务操作。”；`activity=null` | 挂起时不冒充“已执行”；无私有参数 | 通过 |
| S3 审批通过并成功执行 | 执行中 `{"tool":"assignment_stop","title":"检查资料"}`；完成后 `recentActivity={tool:"assignment_stop",title:"检查资料",done:true}` 持续约 1,998 ms；回合后清空；phases started/completed | 提示标题仅来自获批任务；done 回执只在实际执行成功后 | 通过 |
| S4 审批拒绝 | `chiefCalls=0`；phases started/finished(denied)；结果“已拒绝”；无 done；回合后清空 | 拒绝不得执行，不得写完成 | 通过 |
| S5 执行失败（`version_conflict`） | phases started/finished(failed,error=version_conflict)；无 done；回合后清空 | 失败不得写成已完成 | 通过 |
| S6 停止/取消（`aborted`） | `duringInvoke` 有动作；回合后 activity 清空；errorCode=aborted | 停止后无残留 | 通过 |
| S7 任务时间线镜像（64 条 tail；乱序结束、round/task/message 边界、描述清洗、失败结束、切换任务、重叠工具） | 仅显示最靠前未完成工具；B 先结束显示 A；全部结束/回合结束/任务结束/助手消息时清空；超长描述回退通用标签；描述清洗（“核对 第三章”）；参数不显示；切换任务显示新任务活动（读取附件/查看任务列表） | 无旧动作残留；不使用参数；失败清空 | 通过（镜像 `bunny_activity.dart:28-75`，非 Dart 运行） |
| S8 `send_to_user` 分段 vs SSE | 一次 `send_to_user` 两段→ `progress=2`、`publishCalls=1`（2 parts）、2 次 `progress:true` patch；重复分段不重发；终局只发布新段“结果 C”；纯 SSE 3 token → `progress=0`、`publishCalls=0` | progress 只按发布的分段数推进，不被 token 放大 | 通过（真实 `coordinate()` + 与 `bunny-preview.mjs:802-805` 等价的 publish 回调） |
| S9 轮询模型（源码派生） | 5s 挂起回合：本地授权 14 次、远程 10 次；8 次静默后间隔 700 ms；V13 基线同样 14/10/700 | 对照确认本组未新增常驻轮询 | 通过（模型，非 Flutter 运行） |

边界说明：S8 未启动完整 Preview HTTP 服务器；真实 `coordinate()` 调用 `publish(parts)`，回调逻辑逐行对应 `bunny-preview.mjs:802-805`（`progress` 增量 = parts 长度、逐个 patch），并在源码中核对 `progress` 仅在此处累加。SSE token 路径不经过 `publish`，故 progress 保持 0。若需端到端 HTTP 证据，需在具备运行环境时补跑 `test-bunny-chat-preview.py`。

## 3. 结论

- 追加检查要求覆盖的普通工具、审批前/后、拒绝、执行失败、并行乱序、切换任务、停止全部有可复算断言且通过；未发现旧动作残留、失败被写成完成、参数/内部推理充当状态。
- 进度请求次数与空闲帧对照：轮询模型与基线一致（14/10/700），空闲帧由高刷探针 R1/R4/R5/R8 验证（见 05）；Dart 测试与真机 UI 未测，不计通过。
