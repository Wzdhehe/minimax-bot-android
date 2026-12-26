# Bunny Agent Harness V3

基线为 feat/t-plugins 的 b2c61280c808e120cbc7f83ca7f0ee5e84d0b261。对照 [MiniMax Code](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages) 中 agent-core/src/pi-turn-runner 的 llm-retry、llm-call-lifecycle 和 harness/src/agent-host/runner。移动端继续使用隔离运行时、现有审批和任务调度。

## 恢复边界

- 复用已有检查点。PTC 写入回执按实际代码摘要匹配，显示说明和耗时不作为写入身份。恢复时核对输出，无法证明已完成的写入不能当作成功。沿用原 run_code 执行器和权限。
- 在取得模型并发槽后计时，空闲 120 秒中止。仅在尚未收到有效事件且允许重试时，对可识别的瞬时错误最多重试两次，退避 400、800 毫秒，服务端要求等待超过 30 秒则退出本层重试。文件、视觉帧和审批续跑不走此路径。不会从半段流自动重放工具。Android 仅返回 provider_rejected 时不能推断 HTTP 429。
- 仅对单次流中的显式事件标识或序号去重。重复文本和共享响应 ID 不作为依据。同一调用 ID 对应不同工具或参数时终止执行。
- 只读助手在拒绝、取消和启动异常时释放资源。依赖复核缓存纳入证据变化，失败提示区分已通过和失败的上游。复用 Chief 原有复核、重规划和并发限制。

## 上下文与统计

- 窗口或输出预算变化会使旧预算依据失效。保留已有长会话语义压缩，轮内工具历史增量保留计数、失败线索、结果句柄及最近四对消息。
- read_tool_page 只读取本轮有界结果，单页 4096 个 UTF-16 单元，总上限 1 MiB。主聊对大型 PTC 结果分页，普通文件读取仍用行号。原始附件不入分页缓存。重启后句柄失效。
- 通过 page.task.harnessUsage 查看模型分组统计。缓存命中率缺失时保留空值。输入及固定开销估算与服务商报告值分开，清理任务时同步删除统计。未增加设置项。

## 复验

使用 Node 24，在 dsh-go/tooling/android-node-probe 运行 node --test test-bunny-harness.mjs test-bunny-autonomy.mjs test-bunny-run-code.mjs test-bunny-authorized-files.mjs。联合回归还覆盖模型代理、上下文、权限、记忆、插件、浏览器等。Linux Preview 使用本地 SQLite addon、预览 bundle 和模拟模型管道运行 test-bunny-preview.py、test-bunny-chief-preview.py，检查连续限流后同一任务追加恢复、项目依赖、调度和实时指令。

设备待验收。执行 PTC 写入后杀进程，重启核对输出没有重复落盘。切换窗口大小并查看统计。分别注入首帧限流、半流断开和后台取消，检查重试次数、审批和助手资源释放。本轮未运行 Android 原生代理套件、构建 APK 或调用真实付费模型。
