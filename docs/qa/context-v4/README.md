# Bunny 子助手上下文 V4

移动端基线 `cbc99b40ef5c297fdd5ca339fd92df439a33d915` 已包含 V3。V4 共享入口随独立接线提交一并合入，勿再应用旧补丁。

## 官方对照

以 MiniMax-AI/minimax-code 的 `83d6ef829e74471eef2ab0adfac9fad361c71967` 为准。对照 packages/agent-tools/src/desktop 下的 builtin-defs.ts、local-task-append.ts 和 local-task-control.ts。次查 mcode-webui/minimax-code 的 `78ff70e6`，其 WebUI runtime 没有独立 task_append 实现。

- 主聊和任务调用 task 时，纯文本 explore、verifier 默认在本轮并行执行。主聊显式传 false 可同步调用，任务同步批次使用 subagents。后台路径没有文件、联网或递归派生权限。文件与附件仍使用原同步授权路径。任务助手收到完成条件。
- task_append 按原助手最近可用的轮次继续。运行中追问并入当前轮，空闲时返回新编号，原编号的输出保持不变。使用返回编号调用 task_output，重复无进展读取会提示用游标等待。单次最多等 30 秒。
- SQLite 按所有者、项目和历史代次记录状态。提交输出和标记成功在同一条插入事务内完成。启动时没有提交结果的运行记录标记 lost。下一轮有资格使用助手时提示未确认通知，模型请求成功返回后仅确认该批编号。清理历史会删除关联记录。新增表只存标识、角色和状态。结果、提示和游标仍由原有私有上下文表管理。
- 官方允许已接收的子轮脱离父轮运行。移动端客户端和用量统计仍绑定父轮，正常收尾会等待，父轮中断会取消。没有新增后台模型唤醒或重启重放。相同工具调用的去重仍限本轮。未确认通知在异常退出后可能再次出现。没有改变自动复核、长期记忆开关或浏览器权限。

## 验收

从仓库根目录运行以下命令。联合套件需要先构建 bunny-plugins。

```bash
node --test dsh-go/runtime/minimax-bot-host/bunny-{background-turns,child-journal,child-sessions}.test.mjs
node dsh-go/tooling/android-node-probe/check-context-v3.mjs
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=2 $m/test-bunny-{chief-runtime,chief-v2,dispatch-browser,tool-runtime-v2,tool-runtime-wiring,autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs
```

定向 13 项通过，包含 SQLite 文件重开测试。联合 503 项通过，已包含定向测试。另有主聊与任务两条模拟流及 Linux Preview 集成通过。没有付费模型、Flutter、APK 或真机结果。

设备验收时，在项目内分别启动两次独立核实，追问早期编号，核实新一轮返回独立编号且能继承最近结论。切换项目后旧编号应不可读。模拟强杀后检查合格父轮收到 lost 或成功通知，确认没有重复自动发起工作。最后清理历史，旧结果和通知应全部不可见。
