# V15 CodexA · 主聊插话、调度与独立汇报

固定 Android 基线 f411d72ff246aa0153a8c7fa5c9ff3a6771451bf，独立工作树。只读对照 MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967。官方路径以下默认在 packages/local-runtime-v2/src。

- application/session/bunny-steer-timing.ts:21–38,74–83 区分用户输入的接纳、等待与移交。packages/harness/src/agent-host/execution/user-steering-preemption.ts:19–20,59–83 只抢占模型请求，工具与机器消息不被打断，失败保留输入。
- service/assignment/initialize.ts:93–106 以终态、问答和子助手权限事件定位父任务。orchestration/assignment.service.ts:451–463 等待让位、回复后直接恢复。Android 等待已经在 finishRound 归还名额；Android 的任务并发可选 2、3 或不限，bunny-workbench.mjs:285 起模型流池另限 4。保留既有配置，在 3 槽下优先续跑，不突破配置。子助手没有独立审批通道，ask_user 仅主聊与任务可用，宿主必须以父会话的真实权限请求投影阻塞，不能靠模型声明解锁。
- service/assignment/orchestration/report.service.ts:105–119,848–866 以接收者分批，最少 2 秒，60 秒最多 3 批。移动端复用 bunny_chief_queue、deliveryJournal 及 wakeRuntime，按接收主会话计额，批内继续隔离项目、派工组与 cron。停止也独立汇报是本次产品要求，旧无 requestWake 的独立消费者维持原策略。
