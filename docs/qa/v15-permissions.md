# V15 CodexB · 权限与审批回执

## 改动前核对及目标矩阵

固定基线 f411d72ff246aa0153a8c7fa5c9ff3a6771451bf。开工时本地与远端无同名分支，origin/fix/v14-combined 对应此提交。Android ARM64 BUNNY_PREVIEW 走 BunnyHome / bunny_foreground → Bunny HTTP → bunny-preview.mjs → bunny-actions.mjs 与 runtime/minimax-bot-host/bunny-task-scheduler.mjs。旧 DSH 桥不参与。

|可信来源及工具|默认|自动|完全访问|
|---|---|---|---|
|主聊、所属任务的一般读操作|允许|允许|允许|
|主聊、所属任务普通可审批写入|询问|低风险允许|允许|
|主聊、所属任务覆盖与破坏操作|询问|询问|普通 ask 放行，仍校验目标|
|主聊已解析项目普通 assignment_create、无附件 assignment_send|允许|允许|允许|
|主聊 stop / cancel|询问|询问|普通策略允许，仍检查任务版本|
|接手、复核、文件交接、peer、记忆写入、定时|独立审批|独立审批|独立审批|
|任务、只读子助手无权使用的主控工具|拒绝|拒绝|拒绝|
|各层子助手|继承并受工具目录限制|同左|同左，不得递归|
|未知归属、失效账号、项目解析失败|不授予派工特例|同左|同左|
|手机、插件、MCP、敏感原生操作|独立门禁|独立门禁|独立门禁|
|内置浏览器、MMX、Guest|原策略|原前台及原生策略|同左|

官方只读对照 MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967。packages/local-runtime-v2/src/service/assignment/permission/decisions.ts:60–109,132–170 按宿主归属追溯，follow 读全局，未知 owner 或无法解析项目不授予派工特例。packages/agent-tools/src/desktop/assignment-project-approval.ts:32–46 仅 create/send。service/permission/decision/facade.ts:248–278 和 ask-gate.ts:34 起保留 deny，完全访问转换普通 ask。service/permission/approval.service.ts:45–105,180–241,354 按请求登记与结算。Android 按产品要求保留明确禁止及敏感操作独立审批，不照搬官方派工覆盖用户规则的例外。官方无本应用 WebView 门禁。

基线 bunny-permissions.mjs:46–50 同一 kind/sessionId 将不同 accountScope 或 runId 都判为匹配，实测 true/true，期望 false/false。bunny-preview.mjs:1413–19 使用卡片自身作为 task claim 来源。bunny-chief.mjs:196 无条件询问发送和停止。task/permission 位于主聊 busy 前，原有分路保留。60 秒 TTL 保留为开始执行的最后期限，已领取但未开始的超时明确记 queue_expired，不延长授权。

## 产品接线和主控契约

被测提交 874f3604ee3ac51fda74f96b7e4407cf52155c88。核心 3f83af2，接线 dfe1029，旧宿主回执兼容 874f360。以下行号相对此提交。路径简称 probe 为 dsh-go/tooling/android-node-probe，host 为 dsh-go/runtime/minimax-bot-host。

- probe/bunny-approval-policy.mjs:7,25,36 和 bunny-actions.mjs:419,1359,2185,2676。全局只存三档，follow 作为继承关系，不能直接写成第四档。启动快照和实时权限取严。普通文件新建仍按原策略，表中普通写入指原来可审批的变更。插件、手机、浏览器等继续由原生和专用授权链决定。浏览器 publicAuto 仍依赖前台偏好与原生范围校验，B 不扩大授权。未新增搜索、唤醒或模型分类。
- probe/bunny-preview.mjs:813,841，host/bunny-assignments.mjs:655–670，probe/bunny-chief.mjs:192–211。宿主解析空间后再核对 ID，已有默认内部空间按宿主 ID 绑定。文件、接手、复核不套用普通发送例外。发送绑定任务版本，旧宿主无 authorize 时 Chief 保留询问。授权回调不是模型参数。主聊及任务派生见 preview:778–790,1197,1362 与 host/bunny-subagents.mjs:52。只读能力仍由父级授予，未开放递归。
- probe/bunny-permissions.mjs:46,84,171,270，bunny-approval-ports.mjs:9,50。宿主用现有 bunnyPluginBinding 的账号和代次生成内部摘要。Android 绑定不可用时拒绝，Linux 无 broker 夹具才用离线标识。卡片原始 runId 与审批恢复的 runId 分离。旧无归属卡不可在新账号下继续授权，应重新申请。无 scope 的旧宿主保留原回执形状。
- 主控可按需 POST /bunny/permission，op=pending，返回 requests 数组。仅当前绑定的未到期 pending，字段 requestId、messageId、kind、sessionId、runId、action、digest、targetVersion、expiresAt（毫秒）、status，主聊另有 askId，任务另有 turnId、version。无原始参数，显示内容复用原卡。空列表不代表其他请求已执行。不要因刷新自动抢焦点或清空其他任务。旧服务不支持时使用原 messages / pendingRequest。
- 主聊沿用 /bunny/send 的 askId、text、acknowledge=true 和结构化 permission。任务沿用 /bunny/task/permission，传 requestId、sessionId、version、decision，新增可选 turnId、digest、targetVersion，建议原样回传。自动审批仍附 automaticMode。服务端从持久化请求校验，不能用标题、摘要或页面文本同意。host/bunny-task-scheduler.mjs:1633–1718 先独立读取归属，锁内复读请求和运行态，同一事务写入决策和对应续跑。2034 仅投影仍在等待的版本。
- 断线后使用 /bunny/permission 的 op=receipt 和 requestId，主聊带 askId，任务带 sessionId。accepted 仅表示裁决已记录，拒绝也可为 true。主聊 id 是恢复轮次，originRunId 是原轮次。任务提交的 answered 仅表示答复，最终读 outcome。pending/claimed 不表示完成，executed/failed/denied/expired/queue_expired/queue_cancelled/needs_review 分别处理。禁止因超时重新执行。切号后不可从新身份查询旧回执。
- preview:249–269,382–399,456–471,560,1912–1972,2346–2380。主聊模型轮次互斥，独立任务无需等待主聊结束。队列只在内存，决定持久化，进程重启将未确定的 claimed 标为 needs_review。已开始操作不因卡过期重试。host scheduler:638,753,864 处理取消和迟到，原生已开始的副作用无法保证回滚。与 A 合并注意保留 interrupt/cancel 中的 closeApprovals 和版本检查，与 C 合并保留浏览器租约及每步校验。

## 复现与验收

Linux x86_64，Node v24.22.3，Python 3.12.14，esbuild 0.28.2，RE2JS 2.11.0。仅本地模拟时钟、SQLite、socketpair 和缓存 Linux FD addon。实际宿主墙钟为单次观测，无功耗或真机推断。

1. PASS。test-bunny-v15-permissions.mjs:11 起，三档 × 1/2/5 层逻辑继承，真实 Chief 各档发送和 stop/cancel，未知归属、假项目、敏感交接和收紧。多层用权限函数验证，不运行递归 Agent。模拟 t0 创建三卡，B 拒绝，A 领取，重建 store 后仅 C 待批，A 进入 needs_review，第二次恢复零变更。独立模拟时钟推进 60000 ms，过期领取不得执行。
2. PASS。host/bunny-task-scheduler.test.mjs:1599 起，两个真实调度请求，Promise 栅栏阻塞 A 归属读取，B 错轮次/摘要/版本拒绝，双击仅一条续跑，A 保持等待，取消 A 后释放栅栏，无迟到执行。主聊队列切号用 test-bunny-permission-decisions.mjs 末段，两条旧卡取消，仅新卡启动。
3. PASS。新增 test-bunny-permissions-preview.py 两条真实 HTTP 路径，墙钟 2.456 s。主聊确认记忆后模拟丢回包、重复提交、重启查询，仅一条写入，换号再切回不同代次不可读取。另一路任务覆盖夹具文件申请审批，主聊流保持打开，错误轮次拒绝，正确批准后任务完成，回执 executed，主聊 ID 未变。
4. PASS。Node 462/462，零跳过，墙钟 11.540 s。包含 V4 丢回包严格形状回归，首次发现多出 status 和 expiresAt，已限制为新版作用域。Linux Preview 独立脚本 permissions、chat、workbench、phone-chain、dispatch-browser、main-browser、mcp-chain、chief 及插件 owner 全部通过。Chief 5 场景 19.218 s，普通发送旧弹卡断言改为无卡、仅一条指令、同轮次生效。带参数的 assignment 和 chat 跨进程测试另跑，不计入 462。
5. FAIL。test-bunny-preview.py:908,262 单独综合入口给首条 Hi 送纯文本响应，期望 completed，20 × 50 ms 等待后 terminal 仍为空。V14 与被测版本同机同夹具均复现。未更改等待或删断言，后续用例 NOT_RUN。独立脚本不能替代整套综合验收。
6. BLOCKED。无 Android ARM64 真机证据，本轮按约定仅合成夹具。NOT_RUN。Flutter 主控跨组合并、真设备系统终止与原生权限切换、APK 构建。历史清理独立风险为旧卡和历史结果持续占库，跨版本旧卡可能需重发，本轮不迁移删除或后台扫描。旧自动审批客户端仍需原生安全门禁，不能把 automaticMode 当能力凭证。

## 复跑

在 dsh-go/tooling/android-node-probe 使用 Bash。先准备仓库锁定的本地依赖和 Linux FD 夹具。OFFICIAL、WEBUI 分别指插件构建校验的 83d6ef8 和 78ff70e，SRC 指 test-bunny-store 输入校验使用的 787f87af 源码快照，与本轮官方权限对照版本分开。LIB 和 WRAPPER 为 test-fd-vfs.py 的 libmbot_sqlite_probe.so 和 sqlite-probe/wrapper.cjs。

```bash
(cd ../bunny-plugins && OFFICIAL="$OFFICIAL" WEBUI="$WEBUI" node build.mjs)
node --test --test-concurrency=3 test-bunny-{activity,authorized-files,autonomy,chief*,continuity,coordinator,dispatch-browser,mcp-android,overwrite,permission*,phone,preview-ask,runtime-diagnostics,subscription,tools,v15-permissions,v7-delivery,workbench-v12}.mjs ../../runtime/minimax-bot-host/bunny-{access,assignments,background-turns,child-journal,child-sessions,helper-host,notes,schedules,subagents,task-*,text-executor,workbench}.test.mjs ../bunny-plugins/store-owner.test.mjs ../bunny-reliability/{v4/tests/r02-approval,v6/tests/s4-approval,scenarios/r3-permission-consistency,v2/scenarios/v2-05-permission-tool-consistency}.test.mjs
OUT=$(mktemp -d)
node test-bunny-assignment.mjs "$LIB" "$WRAPPER" "$SRC"
node test-bunny-store.mjs --bundle-chat "$OUT/chat.cjs" "$SRC"
node test-bunny-chat.mjs "$LIB" "$WRAPPER" "$OUT/chat.cjs"
node test-bunny-store.mjs --preview "$OUT/runtime" "$SRC"
for s in permissions chat workbench phone-chain dispatch-browser main-browser mcp-chain chief; do
  BUNNY_V11_COMPOSER=1 python3 -B "test-bunny-${s}-preview.py" "$OUT/runtime" "$LIB" "$WRAPPER"
done
python3 -B ../bunny-plugins/test-owner-preview.py "$OUT/runtime" "$LIB" "$WRAPPER"
python3 -B test-bunny-preview.py "$OUT/runtime" "$LIB" "$WRAPPER"
```
