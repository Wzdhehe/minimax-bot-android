# Bunny Context V3 合并说明

基线 4c39126d641655576dc6993f078b36484fbb9ec9。此分支已把 Context V2 的八段任务摘要、账本检查、记忆批次修复、助手查询和长简报摘录适配到新主线。请只合并 V3，勿重复应用 V2 或其接线。

## 接线与验证

先合并 feat/bunny-context-v3，再从仓库根目录应用以下补丁。未接线时模型不会看到新增工具，后台助手和项目筛选也不会启用。

```bash
git apply --check docs/qa/context-v3/wiring.patch
git apply --index docs/qa/context-v3/wiring.patch
git diff --cached --check
node dsh-go/tooling/android-node-probe/check-context-v3.mjs
```

补丁仅修改 bunny-actions.mjs 和 bunny-preview.mjs。保留主线浏览器、Phone Use、Skydive 偏好及审批逻辑。已在独立索引叠加 4f6c3008 的两个入口差异后检查补丁可应用。下面的运行测试使用 4c39126d 加本分支及接线，不代表后续主线已联合验收。

## 官方对照

参考 [MiniMax Code 83d6ef82](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages) 的 agent-tools/src/desktop/builtin-defs.ts、local-task-append.ts、background-task-runtime.ts 和 harness 的 history/background、compaction/algorithm。简报参考 local-runtime-v2/src/service/bunny/space-tidy.service.ts。

- 主聊及任务可用 task(agent_name, prompt, description, run_in_background=true) 启动离线 explore 或 verifier。沿用每个父级的并发准入。无文件、附件、网页、账号与递归派工权限。既有同步 task、subagents 保留。
- 运行期间 task_append(task_id, content) 在子助手模型步骤边界合并指令，旧响应和未执行动作丢弃。正在运行时返回 steered。已完成的句柄可显式加 run_in_background=true 激活新编号，旧输出保留。同一父轮内相同调用 ID 与参数返回 duplicate。请读回返回的 task_id。
- task_query 按父会话、项目与历史代次过滤。task_output 复用主线 UTF-8 字节游标，执行中可以等待，最多 30 秒。task_stop 只停止当前父轮启动的指定助手。完成通知只包含宿主生成的编号和状态，结果作为非可信数据另行读取。
- 父级可以继续推理和调用工具，尝试给出最终答复时如有未完成助手，会等待并在下一次模型请求注入完成通知。父轮关闭或中断时终止未完成工作，不复用失效客户端。桌面端允许子任务在父轮结束后独立存活，本版没有跨父轮后台运行、进程重启自动重放或系统级唤醒。重启后可读已提交结果。同步调用仍采用移动端旧语义。
- 主聊保留五段式摘要，任务使用八段格式及移动端账本。旧摘要失效后，若原始历史完整，仅在新摘要成功提交时关闭失效账本。未配对的工具交互阻止压缩截止点继续推进。
- 在记忆页启用长期记忆后可另行开启模型精简项目进展，默认关闭。开启后空闲时将跨项目自动生成的标题和进展片段逐项目发送到主聊模型，可能计费。手工正文、工具结果和附件不作为直接输入，自动摘录仍可能含私人信息。每次最多选择一个超过 3200 字符且有足够来源条目的简报。已认领的同一版本不重复请求，修订后至少间隔 20 小时。模型只返回原文索引，仅影响长简报注入顺序与取舍，不改写项目原文。拒绝非法索引、迟到或撤权结果。

## 实测

Node 24.22.3，以下联合测试 485 项通过，零失败零跳过。另有 check-context-v3.mjs 的主聊与任务两条模拟链路，验证并行启动、运行时更正、旧动作丢弃、父级收到通知再回读输出。Linux Preview 重打包并通过 test-bunny-preview.py，使用模拟模型。中英文资源已重新生成，Dart 格式化提示当前稀疏工作树缺少 flutter_lints 包解析。未运行 Flutter 组件测试、Android APK、设备或付费模型。

```bash
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=2 $m/test-bunny-{chief-v2,dispatch-browser,tool-runtime-v2,tool-runtime-wiring,autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs
```

设备验收建议先用非敏感项目。同时发起两个只读助手，给其中一个追加更正、停止另一个，检查父级不采信旧答复。重启后确认跨项目拒绝读取。简报整理先关后开，检查授权、用量、长文摘录和原文保持，关闭后不得继续提交模型筛选结果。
