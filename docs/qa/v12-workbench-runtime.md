# Bunny V12 A 工作台运行时接口与验证

基线 `fix/v11-combined` 的 `685b0a634403a460a514de7533bb7d2e2426abcb`。交付分支 `fix/v12-workbench-runtime`。第一阶段 `ea61058812a2a44242953c2ddc14254a15bfe6dc`。

## B、C 与主控对接

沿用 Android Preview 的 Bunny 命令和身份检查。下面是 POST 的 JSON 示例。已存在的旧字段继续有效，旧客户端可以省略所有新增输入。未改 Flutter、工具权限、CI、上游版本或打包。

### 工作台与定位

`/bunny/task` 输入 `{"sessionId":"mvs_example"}`，从响应的 task 取值。示例仅展示相关字段。

```json
{
  "sessionId":"mvs_example","title":"对照报价","state":"running",
  "todos":[
    {"content":"收集报价","status":"completed","priority":"high"},
    {"content":"复核来源","status":"in_progress","priority":"medium"},
    {"content":"旧方案","status":"cancelled","priority":"low"},
    {"content":"交付表格","status":"pending","priority":"medium"}
  ],
  "todoCompleted":1,"todoTotal":4,"todoCurrent":"复核来源",
  "originMessageId":"user-message-id","originHistoryId":"18.0123456789abcdef01234567",
  "files":[]
}
```

- `/bunny/tasks` 普通、侧栏及搜索列表和 `/bunny/spaces` 的 `{"op":"list"}` 使用四个精简字段 todoCompleted、todoTotal、todoCurrent、originMessageId，省略 todos。spaces 保留 id 和 files，另给 sessionId。任务列表 files 含 id、name、mime、size、updatedAt，详情返回现有文件元数据。文件归属按当前 preview_files.source 判断，不返回正文或自动授权。
- `/bunny/recall` 的 `{"op":"directory"}` 保留历史目录的 id、归档和过期字段，并附带 sessionId、state 及精简进度。时间归档仅改变分组，仍保留可见历史。上游已隐藏的任务不会通过来源反查恢复。清空任务历史会移除 Todo 和来源关联，保留调度器原有的防重记录。
- 只认结构化 todowrite。todoTotal 含 cancelled，todoCompleted 只数 completed。todoCurrent 是最后一次清单中的 in_progress，停止或失败时表示上次执行到的位置。是否正在运行请看 state。无清单、旧任务或明确清空时返回 0、0、null，详情为 []。任务完成不推断清单完成，勿以勾选率代替验收。旧服务端缺字段时按未知处理。
- 主聊消息卡可用消息 id 与 originMessageId 关联多个任务，或请求 `/bunny/tasks` 的 `{"originMessageId":"user-message-id","offset":0}`，每页最多 100 条，返回 tasks、total、hasMore。不存在或已删来源返回空列表。用 sessionId 打开任务并重新查询详情。
- 反向定位先按 originMessageId 在已加载消息中定位。原文未加载时使用详情的 originHistoryId 请求 `/bunny/recall` 的 `{"op":"read","message_id":"18.0123456789abcdef01234567","around":3}`。历史读取会验证行内容和会话，失效后刷新详情。两种标识不可互换。旧任务、无用户来源的定时派工、来源已删除时均允许 null，不根据文本或时间补猜。
- 复用现有任务事件、状态刷新和游标，无新轮询。即便没有新增事件，也应读取详情响应中的最新 task。

### 主聊引用

```json
{"text":"比较两项工作的结果","dispatchProject":"project-id","taskRefs":[{"sessionId":"mvs_one"},{"sessionId":"mvs_two"}]}
```

使用 `/bunny/send`。默认主聊省略 dispatchProject。最多 8 项，按 sessionId 去重，禁止传标题、正文、路径或权限。ID 只接受 1–128 位 ASCII 字母、数字、下划线或连字符。引用不替代原文，仍需非空 text。重试传回用户消息元数据中的 taskRefs。Ask 或审批续跑不传 taskRefs，由宿主恢复，拒绝审批不继承引用。不要把 taskRefs 加到任务 append。

运行时从当前主聊的可见任务获取数据，按 Chief 的项目规则核验，默认聊天只允许未分组和内部空间。提交和模型回合前后重新验证。无效格式返回 task_ref_invalid，不可见、已移走、已删除或不可用返回 task_ref_unavailable，提示重新选择。确认后使用的是宿主生成的受限元数据。引用不提供文件授权、派发回执、工具执行、审批或隐式启动。输出复用 `[正式任务名](#bunny/task/真实ID)`，允许多个链接。模型输出仍须有查询、引用或创建回执，并重新核验作用域。

## 设计依据与保留策略

对照官方 MiniMax Code `83d6ef829e74471eef2ab0adfac9fad361c71967` 的 packages 下列实现。

- agent-tools/src/desktop/local-todowrite.ts、local-runtime/src/turns/todo-event.ts、tui/src/tui/controller/projection/turn-todo-projection.ts。按会话替换全量清单，空列表显式清空。沿用移动端 V4 对状态、优先级、长度、脱敏及单一执行项的检查。
- agent-tools/src/desktop/local-assignment-tools.ts、local-runtime-v2/assets/agents/bunny/system-prompt.md。复用真实任务链接及用户可见回复协议。
- local-runtime-v2/src/service/session-system 下 sessions/repo/drizzle.ts 的 getMany 和 files/library/service.ts 的 spaceLinks。按批读会话和归属，保留原始 assigner、purpose、隐藏分支及接手中任务过滤。

SQLite 的 bunny_todos_v12 随 V4 写入原子更新，只保存清单。启动先迁移尚存的 V4 清单，再执行原七天清理。七天后模型提醒和文件游标继续过期，展示快照随任务历史保留。显式空清单可以覆盖旧值，书签写入不会覆盖快照。终态关闭写入资格，旧执行器和同轮替换前的迟到写入被拒绝。保留中断后只读恢复条件。已在旧版物理清理的数据无法追回。

bunny_origins_v12 按主聊、派工组和创建请求绑定真实 user 消息，使用原创建日志的 complete 记录解析任务。审批标签不能成为原文。异步依赖释放沿用派工组，重试不能重写已登记来源。删除原消息触发关联清理。关联只在当前可见任务集合内投影。

## 复跑

Node 24.22.3。沿用 V11 已准备的锁定依赖、插件生成物、宿主 SQLite 扩展及 wrapper。Linux Preview 使用 test-bunny-store.mjs 验证的 787f87af8420e55fb7f3c51e254db696e6eb3ab2 源码。进入 dsh-go/tooling/android-node-probe 后运行以下命令。

```bash
h=../../runtime/minimax-bot-host
node --test --test-concurrency=2 test-bunny-{workbench-v12,local-files,v11-composer,mcp-android,tool-runtime-v2,tool-runtime-wiring,search-v8,autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{assignments,schedules,notes,workbench,brief-rank,context-*,task-reports,task-scheduler,task-events,text-executor,history}.test.mjs
node test-bunny-store.mjs --preview "$OUT" "$STORE_SRC"
for f in workbench chat dispatch-browser chief; do
  python3 "test-bunny-$f-preview.py" "$OUT" "$SO" "$WRAPPER" || exit 1
done
```

Node 联合 604 通过、0 失败、0 跳过。基线 harness 与 task-events 66 项通过。第一阶段 168 项通过。不同轮次有重叠，不累加。

千任务单次合成记录使用内存 SQLite 和合成会话，时间仅作宿主参考。

|部分|耗时 ms|读语句|写语句|
|---|---:|---:|---:|
|调度器首次初始化 1000 个缺失状态|10.12|3|1|
|再次读取 1000 个状态|4.60|2|0|
|事件序号、Todo、来源及文件元数据投影|18.80|4|0|

这些测试分别隔离调度器和投影，未计入官方仓库查询、HTTP、Flutter、磁盘同步。原事件序号在循环内每任务读取一次，现批量读。上游会话每批 400 个，缺少批量 API 的旧适配器仍有兼容回退。设备耗时、内存、功耗、真机跳转和真实模型行为 UNKNOWN。未构建 APK，未使用真实账号或用户数据。

Linux Preview 四份脚本全部通过。workbench 验证实际 Worker 写四态 Todo、停止、重启和工作台。chat 验证失败派工回执、冷启动来源、正反查、引用、越界拒绝及审批原文。dispatch-browser 验证虚构链接拦截与浏览器审批。chief 的两种 Steering、定时复用、受控恢复及项目依赖共五场景通过，新增依赖任务同源和两个链接同条回复断言。原 Chief 脚本在基线和本分支都因模拟模型只给草稿而超时，现补齐 send_to_user，未放宽原断言。上述各项使用本地模拟传输和模型。
