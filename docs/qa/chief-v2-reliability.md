# Bunny Chief V2 接线与可靠性

独立分支 feat/chief-v2-reliability，基线 8ceaff13b62a3478d4a8ef70c9e1cb50f47e6439。已将旧 Chief V2 重新合入新版 Cron、事件摘要和恢复路径，合并本分支后不要再次应用旧包。产品运行时 pin 未变。

## 集成差异

以下为独立分支历史记录。合入 feat/t-plugins 时保留原有联网审批，主聊子助手仅在已允许的模式下使用公共网页。保留 directOnly 的工具过滤及调用前检查。合入版本以统一报告回执、动态并发名额与主聊助手取消为准。Linux Preview 下述记录来自原分支。

## 行为与边界

- 参考 MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967 的 packages/local-runtime-v2/assets/agents/bunny/system-prompt.md、service/assignment/orchestration/assignment.service.ts、packages/agent-tools/src/desktop/local-assignment-tools.ts 和 local-mavis-namespaced-tools.ts。
- 模型决定是否派单。directOnly 仅保留旧元数据和项目路由用途。以实际返回的 sessionId 和任务状态为准。模型自由文本仍可能失实。重复创建返回 existing，等待计划、已取消和已触发计划分开处理。
- 失败或停止的会话可申请 takes_over。先保留继任者并检查原任务版本、模型和归属，再关闭旧任务后放行。不复制原权限。session_send 通过审批后放入同项目的参考资料收件箱，可在用户同意后唤醒已完成但未验收的空闲任务。忙时仍待下一轮读取。任务报告和 peer 均不提供授权。
- 依赖放行要求有效复核通过。仅高风险模式跳过的前置项需手动复核，通过后重新检查。排序不改变计划，停止或取消成功后才取消计划。保留自动审查开关、跨页检查、重启恢复和 Cron 独立汇报。
- 主聊相邻 task 调用共享单轮助手预算与全局四路流池，按输入顺序回填。GET /bunny/progress 暴露临时 helpers 和 sessionId，POST /bunny/task/child/stop 传 sessionId、id 可单独取消。usage.helpers 记录当天分角色用量，不再叠加到 total。暂未增加 Flutter 入口。
- 普通 web_search 与公开 HTTPS web_fetch 在三档权限下免弹窗，仍走原生 broker。常见凭据字段在提交前拒绝，不能保证识别所有隐私文本。搜索可能消耗供应商额度。自动复核仍无工具，带文件证据的任务子助手离线。未更改 PTC、浏览器、MMX、Phone Use、Ubuntu、定时回访审批。不自动扩展主聊附件授权。

## 验证

使用 Node 24.22.3、模拟流与临时 SQLite。独立执行以下命令。集成环境需要已生成的插件包、Linux SQLite FD 插件和测试源码 787f87af。

```sh
node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-{harness,autonomy,chief*,coordinator,permission*,continuity,tools,preview-ask,context-safety,context-usage,model-media}.mjs dsh-go/runtime/minimax-bot-host/bunny-*.test.mjs
cd dsh-go/tooling/android-node-probe
node test-bunny-store.mjs --preview "$OUT" "$PIN"
python3 test-bunny-preview.py "$OUT" "$N/libmbot_sqlite_probe.so" "$N/sqlite-probe/wrapper.cjs"
```

本轮联合测试 338 通过，Linux 双库 Assignment 与 Preview 通过。初次集成的裸域名无法满足新版来源校验，改为同轮模拟抓取、明确引用并独立分配模拟连接。未运行 APK、Flutter、真机、真实推理或真实联网搜索。

真机验收请在同项目派两个任务，插话、重排、停止并尝试接手。拒绝审批后旧会话应保留，批准后仅新会话可继续。在另一项目尝试读取或发送 peer 应被拒绝。检查普通搜索不弹窗、敏感操作仍要求原有审批、仅高风险模式手动复核后下游只启动一次。

## 报告与验收可靠性增量

- 手动和自动复核都校验本轮来源。需要来源但缺乏证据时，模型的通过判定降为待核实，明确返工仍保留。旧版本复核失效，必要时请手动复核。
- 验收绑定任务、事件、文件版本和复核记录，调度锁内再次校验。多前置任务在开启交叉核验时按实际依赖集合比较，不受旁支进度影响。文件或复核变化会阻止按旧结果派发。
- SQLite 回执只记标识和阶段。未进入执行的批次可恢复。可能已调用模型或派单时仅显示本地中断提示，避免重复计费和副作用。旧版缺少回执的历史批次不会自动重放。
- peer 在普通续轮或经单独确认的即时核对轮读取，沿用原有项目限制、审批和 24 小时有效期。正常回复落库后确认，异常重启用同会话同轮第一条已保存的助手消息（包括进度消息）核对。这只证明接收，不保证任务完成。
- 沿用上方命令，Node 联合测试 345 项通过。模拟故障覆盖两阶段重启、迟到回执、已落库回复恢复、文件替换及无关任务阻塞。未使用真实模型。

真机复验时，在验收弹卡后替换交付物，原卡应失效。让 A、B 价格冲突且 C 仍执行，依赖 A、B 的任务不应放行。在 peer 读取前后和报告综合期间分别杀进程，检查重启后无重复派单，核验中断时保留原报告。未验证 Android 真机进程回收和后台调度。
Linux Preview 重新打包后通过，含关闭自动唤醒时的手动复核缺来源拦截，以及两次返工后正常通过。

## Peer 即时核对

启用自动唤醒后，向同项目已完成且未结案的任务发送参考消息，审批卡会说明本次唤醒可能产生模型费用。审批绑定任务版本和本次唤醒选择。调度器在入队和执行时复查目标、收件箱和开关。用户新输入优先。核对轮不提供工具，不继承授权，不生成用户偏好候选。被拒绝、已消费或过期的审批不可重用。

Linux Preview 的项目依赖场景在汇总完成后向子任务发送参考消息。审批前任务模型调用数为 2，审批后为 3，并验证原会话收到新回复。尚无忙时双向实时对话。若进程在参考消息落库与唤醒入队之间中断，参考消息留待下一次正常续轮。

## 当前轮次的独立复核与验收

主聊可用 `assignment_create` 的 `review_of` 指定当前项目里已完成且未结案的任务，使用 `prompt` 给出核对重点。`report_key` 缺省时解析最近任务结束事件，显式提供时必须一致。审批绑定报告、复核版本、模型和核对重点。移动端复用独立无工具复核请求，不新建可见核验会话。复核不授予文件、浏览器或账号权限。

`session_get` 返回当前回执状态。主聊用 `assignment_claim_verdict` 的 `session_id` 读取结果和理由。通过、修订、证据不足均可读取。只有通过且已读的有效复核才能进入受复核约束的 `assignment_summary` 审批。领取回执不执行结案。文件变化、重新复核、清理历史后不能复用旧回执。未要求独立复核的任务继续沿用原有用户验收。

Linux Preview 用模拟模型依次测试汇报、未读拦截、领取、拒绝结案、主动复核以及 Peer 核对。仍未验证付费模型质量、真机后台恢复或官方独立核验会话的全流程。

## 83eb462 后的报告、插话及派发兼容修正

基线 83eb46279b936a9039f1e476524480a47d9cbf55。按顺序合入 8a1a9ac、20e6861、aac4eae。共享入口及其测试单独在 aac4eae，可用 `git diff --binary aac4eae^ aac4eae > wiring.patch` 导出，已合并分支时勿重复应用。

- 综合汇报重新检查各份复核及交付物版本，含跨页依赖。过期时保留原始报告，不提交综合结论或已读回执，提示重新核验。不会自动重放可能产生副作用的工作。
- 官方 MiniMax-AI/minimax-code 83d6ef82 的 packages/agent-tools/src/desktop/local-assignment-tools.ts 为参数参考。assignment_send 支持 session_id、content、reason、next_turn，保留旧移动端调用和既有审批。允许后在安全边界插话，无法插话、带文件、旧卡或指定 next_turn 时排队。版本不符拒绝。不会抢断工具或代答权限。
- assignment_create 接受 title、content、done_when、user_words、space 和本轮 request_id。用户原话必须来自真实输入，存储保留原始请求。重复请求沿用现有按轮次、项目、内容及条件去重。同轮同一请求 ID 换目标拒绝。复核或接手继承原验收依据。移动端仍限制八项条件，不授予桌面文件路径、worktree 或任意代理权限。保留原移动端别名。
- WebUI 78ff70e6 的 packages/webui/src/client/application/identity-epochs.ts 和 features/account/application/account-workflows.ts 以不透明代次淘汰旧查询。未在对应后台任务类型或存储中确认跨回访账号锁。Android Profiles.modelRoute 已检查单次路由的 epoch，但 helperHost 尚无跨轮凭据代次。此轮仅核对，不调整账号路由或 App 总 token 统计。

验证使用 Node 24.22.3，重建插件和 Preview 后联合测试 540/540。初次使用旧插件产物时缺 cron adapter，重建后恢复。Linux SQLite Preview 六组脚本通过，含主聊批准后的真实调度器插话场景，断言只启动一轮且仅新回答入库。R6 CSV 常规及编辑中断两组通过。模拟推理，未构建 APK，未测真机或付费模型。设备复测应分别验证允许、拒绝、审批前停止任务、指定下一轮、文件变更后重新核验。
