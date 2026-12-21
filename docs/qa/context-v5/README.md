# Bunny V5 主聊助手跨轮执行

基线 9b56ffe205d833685830815298d1de3d626006c3，入口随第二个提交接入。对照 MiniMax-AI/minimax-code 的 83d6ef829e74471eef2ab0adfac9fad361c71967，在 packages/agent-tools/src/desktop/builtin-defs.ts 和 local-task-append.ts 定义的接收后独立执行行为。WebUI 的运行层没有独立 task_append 实现。

## 行为

- 开启自动唤醒后，普通主聊轮次中的离线 explore 和 verifier 可以在主聊先行答复后继续。父轮中断不会自动停止已接收的助手，但会取消本轮主动回访。可单独停止助手。正常关闭运行时会终止并等待在途助手。
- 使用独立模型客户端，计入现有主聊用量、助手统计和共享并发池。启动时不继承文件、网页权限或主聊工具。相同会话、项目与历史代次可以追问运行中的助手。关闭自动唤醒时保留本轮等待。审批恢复和任务会话仍本轮等待，避免任务提前报完和触发复核。
- 一批助手只在仍有未通知的成功或失败结果时触发回访。使用主聊模型对限定长度的助手问答做一次无工具综合，可能计费。全部失败时由本地提示，单纯取消不发消息。新输入使旧自动回访失效，明确追问可将助手纳入新轮。模型提供方或模型编号改变、历史已清理、自动唤醒关闭时不再发送。未绑定具体订阅账号。
- 沿用 V4 SQLite 记录。进程重启不重放工作或自动调用收费模型。未确认结果由后续合格轮次读取。此处回访只发送文字，没有恢复完整父模型工具循环。

## 验证

Node 联合 522 项通过，含 14 项助手生命周期测试。另有两条模拟模型流程和 Linux Preview 集成通过。新增 Linux 场景在主聊返回后再注入助手证据，检查只出现一条后续助手消息。未调用付费模型，未构建 APK，未验证 Android 后台保活或真机。

从仓库根目录执行。联合测试需预先构建 bunny-plugins。最后一条使用已准备的 Linux Preview 资源。

```bash
node --test dsh-go/runtime/minimax-bot-host/bunny-helper-host.test.mjs
node dsh-go/tooling/android-node-probe/check-context-v3.mjs
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=2 $m/test-bunny-{chief-runtime,chief-v2,dispatch-browser,tool-runtime-v2,tool-runtime-wiring,autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs
BUNNY_HELPER_ONLY=1 python3 "$m/test-bunny-preview.py" "$bundle" "$addon" "$wrapper"
```

真机上确认主聊先返回、助手仍可停止、并行结果只回访一次。另测关闭自动唤醒、切换项目、删除历史、新用户输入以及进程被杀后没有旧消息串入。
