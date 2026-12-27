# V8 主聊上下文复核

## 复跑

使用 Node 24.22.3、仓库配套的移动运行时依赖和已生成的插件资源。从仓库根目录用 Bash 执行。

```bash
cd dsh-go/tooling/android-node-probe
h=../../runtime/minimax-bot-host
node --test --test-concurrency=2 test-bunny-{autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{notes,workbench,brief-rank,context-*,task-reports,task-scheduler,text-executor,history}.test.mjs
```

宿主结果为 463 项通过，失败、跳过各 0。使用模拟传输和本地 SQLite，未连接真实模型或设备。

## 独立验收

1. 同一调用 ID 跨轮重复使用，在历史首部和有效配对之后插入孤立结果。比对 OpenAI 两种协议、Anthropic 和 Google 的请求与预算。无效结果应被排除，有效结果和可见正文应保留。Google 旧记录缺少工具名时使用配对调用的名称。
2. 保持模型、供应商、上下文窗口和项目不变，只切换 API 格式。首个请求应携带完整状态。
3. 占满四个流槽，主聊排队后关闭记忆。释放队列后检查模型实际收到的内容。再在重试退避期间删除记忆，验证重建未重置重试预算。若版本再次变化，应返回 version_conflict。
4. 在后台整理等待放行时删除来源，或修改排序所依据的简报。旧输入应在发给模型前被拦截。已传输的数据无法撤回。

移动端按相邻调用与结果存储工具历史。若将来改用一条消息包含多个并行调用的格式，应同步调整配对算法及测试。清理只影响模型请求，不迁移已存聊天记录。
