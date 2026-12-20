# Bunny Chief V2 接线与可靠性

独立分支 feat/chief-v2-reliability，基线 8ceaff13b62a3478d4a8ef70c9e1cb50f47e6439。已将旧 Chief V2 重新合入新版 Cron、事件摘要和恢复路径，合并本分支后不要再次应用旧包。产品运行时 pin 未变。

## 行为与边界

- 参考 MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967 的 packages/local-runtime-v2/assets/agents/bunny/system-prompt.md、service/assignment/orchestration/assignment.service.ts、packages/agent-tools/src/desktop/local-assignment-tools.ts 和 local-mavis-namespaced-tools.ts。
- 模型决定是否派单。directOnly 仅保留旧元数据和项目路由用途。以实际返回的 sessionId 和任务状态为准。模型自由文本仍可能失实。重复创建返回 existing，等待计划、已取消和已触发计划分开处理。
- 失败或停止的会话可申请 takes_over。先保留继任者并检查原任务版本、模型和归属，再关闭旧任务后放行。不复制原权限。session_send 通过审批后放入同项目的参考资料收件箱，下轮消费，尚未实现官方空闲即时唤醒与忙时双向消息。任务报告和 peer 均不提供授权。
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
