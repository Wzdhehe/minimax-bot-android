# T-Bunny-Context-V2 合并说明

最终基线为 feat/t-plugins 的 52c22bde1e5942c0a5bb24076ee56a4bd590cf34。主线已经合入 V1、子助手续问和输出、检查点备份、记忆建议、项目事件及用量统计。本分支只补增量。请勿重复合入旧版。

## 主线接线

先合并 feat/bunny-context-v2。在仓库根目录执行以下命令。共享文件由集成负责人处理，补丁包含两处生产入口及一份接线测试的增量。

```bash
git apply --check docs/qa/context-v2/wiring.patch
git apply --index docs/qa/context-v2/wiring.patch
git diff --cached --check
```

若其他组已改动相邻代码，按以下职责合并各段。不要整文件覆盖。

- bunny-actions.mjs 在原有私有子助手授权范围内注册 task_query，复用当前会话和项目。保留浏览器和 Chief 的工具过滤逻辑。
- bunny-preview.mjs 在 taskContext 传入 task 标识，长项目摘要传入项目 ID 与版本。
- bunny-child-sessions.test.mjs 在模拟模型的续问前先查询，并验证叶子助手无法调用。未接线时任务仍用旧格式，查询工具和长简报优先级也不会生效。

## 官方对照及取舍

参照 [MiniMax Code 的 packages 目录](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages)。

- harness/src/compaction/algorithm/checkpoint-protocol.ts 和 history-reduction.ts。工作任务使用八段英文标题，正文沿用对话语言，主聊保留 Bunny 五段摘要。移动端继续追加受校验的 ledger_delta。调用与结果 ID 不配对时，压缩截止位置停在该轮之前。保留未实际压缩的全部后缀。历史完整且找不到旧截止点时，禁止向整理模型提供失效账本，仅在新检查点原子提交成功时关闭旧条目。分页只读到后缀时继续沿用原有策略。
- agent-tools/src/desktop/builtin-defs.ts。task_query 只返回当前用户会话、项目和上下文代次下的私有助手标识、角色、状态、修订号。沿用主线最多 32 条保留记录。移动端同步执行，仅能列出已有结果和正在续问的助手，未实现桌面异步队列、运行中追加或后台完成唤醒。task_append 和 task_output 使用主线版本。不得允许子助手派生子助手。
- local-runtime-v2/src/service/bunny/memory/triggers.ts。保留主线的本地模式、模型整理开关和逐条采纳。批次满 12 条时，等当前请求返回才调度剩余批次。用户恢复聊天或关闭功能会中断调度。分类结果按来源顺序处理，模型返回顺序不决定纠正顺序。不会重发已领取但结果不确定的批次。
- local-runtime-v2/src/service/bunny/space-tidy.service.ts。长手工前缀可能挤掉最新事件，现按相同项目与版本的生成记录优先取最新完整行，保留原始文档。未启用项目内容额外外发或云端自动改写。

## 验证记录

在独立工作树应用 wiring.patch 后运行 Node v24.22.3 联测，406 项通过，失败和跳过均为零。早期基线并发 4 时有一次执行器定时器断言失败，单独复跑 18 项通过。最终联测使用并发 2，未放宽断言。

```bash
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=2 $m/test-bunny-{autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs
```

Linux Preview 重新打包并运行 test-bunny-preview.py，通过模拟模型、SQLite 和本地桥接验证强杀恢复、中断续跑、记忆确认、引用、审批、历史清理和重启。未构建 APK，未跑 Flutter 组件、Android 设备和真实付费模型。未验证后台系统杀进程后的真机续跑。

设备复验建议覆盖以下场景。

1. 长任务触发摘要，切至小窗口模型，重启后核对当前目标、阻塞事项和已完成工作。主聊仍使用原摘要格式。
2. 从项目 A 查询已完成助手，切到 B 不能读到 A 的句柄，返回 A 后允许续问。拒绝敏感动作后确认不会因摘要或续问而自动批准。
3. 自愿开启模型记忆建议，使用非敏感测试偏好。验证超过 12 条时慢请求后仍处理余项，关闭开关后不会采纳迟到响应。
4. 长简报保留手工内容并展示最新任务进度，编辑或删除生成段落后旧事件不能覆盖手工修订。
