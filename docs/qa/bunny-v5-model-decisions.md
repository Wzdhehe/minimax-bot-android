<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V5 自然语言决策审计 · Codex C

基线 [ba558377e78967cdeadd91233ba9d0acaf4c3b1c](https://github.com/Wzdhehe/minimax-bot-android/tree/ba558377e78967cdeadd91233ba9d0acaf4c3b1c)，独立分支 `fix/v5-model-decisions`。下表「旧」按基线，其余按代码提交 `00b9266`。主控已删除的浏览器意图路由及 Flutter 交还拦截没有重写。

## 范围与判据

扫描基线 Git 树中的 Dart、Kotlin、Java、JS、TS、Python 与构建脚本，排除 vendor、third_party、gen、build、node_modules、tests、fixtures、example、dist、l10n 和常见测试/生成文件名。共 1,616 个文件，其中 app/lib 839、app/android 282、runtime 143、tooling 166、其他 186。以正则、includes、startsWith、contains、match、endsWith、关键词数组、score、intent、greeting 等定位到 5,783 行候选。数字包括大量路径、协议、文案和构建代码。按用户输入、模型输出、工具参数和状态落库的实际链路人工追踪，以下按功能合并同类调用。静态检索不保证发现所有间接语义判断。

- A 表示本地语义推断。删除、改为模型结构化结果，或只展示来源。
- B 表示协议、状态、检索或显示规则。只接受已确定的字段或明确调用。
- C 表示安全、授权、隐私、资源边界。模型无权覆盖。
- D 表示对执行声明的核验。没有可信回执时拒绝确认，不由文本推导新的操作。

## 官方对照索引

产品 runtime 固定在 [787f87af8420e55fb7f3c51e254db696e6eb3ab2](https://github.com/MiniMax-AI/minimax-code/tree/787f87af8420e55fb7f3c51e254db696e6eb3ab2/packages)，见 bunny-preview.mjs:80。另核对 [83d6ef829e74471eef2ab0adfac9fad361c71967](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages) 的 Bunny 提示、记忆、派工和浏览器契约。未升级 pin。下列路径相对官方 packages/。

|编号|文件与实际作用|
|---|---|
|O1|local-runtime-v2/assets/agents/bunny/system-prompt.md:6–37、55–59、151–158、191–203、352。由模型结合唤醒来源、用户原话和后续要求判断，区分资料、授权、派工与直接调查。|
|O2|local-runtime-v2/assets/agents/bunny/memory-policy.md:9、memory-capture.md:2、19 和 local-runtime-v2/src/service/bunny/memory/memory.service.ts:73、213。批处理调用模型，区分本任务要求与长期纠正。移动端额外要求用户确认。|
|O3|local-runtime-v2/src/service/bunny/space-tidy.service.ts:114、171 和 system-prompt.md:89、96。独立模型整理事项。移动端复用已有分栏写入及可选排序，不增加每条消息的推理。|
|O4|local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts:470–486、service/bunny/first-lookup-dispatch-check.ts:62、94（同属 local-runtime-v2/src）。按工具名和调用参数处理派工、首次查询的约束，不以用户短语启动工具。|
|O5|harness/src/agent-host/execution/user-steering-preemption.ts:51、68，处理运行中用户引导。Android 使用本地队列、检查点和失效机制。|
|O6|agent-tools/src/shared/web-search.ts:4、desktop/builtin-browser-defs.ts:1096 以及 local-runtime-v2/assets/agents/mavis/skills/control-in-app-browser/SKILL.md:2–12。数据接口优先，模型按场景选择页面交互。|
|O7|agent-tools/src/desktop/assignment-project-approval.ts:31、41 与 O1 第 58 条附近。审批属于宿主和用户，不能用模型回复代签。|
|O8|agent-tools/src/mcp-disclosure/tool-search.ts:59–63、shared/ptc-child-call.ts:21。目录查询和调用层级是显式协议。|
|O9|agent-tools/src/cron/tool-defs.ts:122、284 和 O1 第 157–158 行。定时触发不提供新授权，单次检查不递归。|
|O10|O1 第 37、55、352 行要求独立核验。review_risk、followup、Android 租约、Skydive 批次和移动沙箱均为移动端适配，不声称有完全相同的官方字段。|

## 调用链与审计表

N = dsh-go/tooling/android-node-probe/，H = dsh-go/runtime/minimax-bot-host/，F = dsh-go/app/lib/bunny/，K = dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/。下表 N、H 中省略 bunny- 前缀和 .mjs 后缀。

|类|位置、函数|输入和实际效果|误判或破坏后果|官方对照和处理|
|---|---|---|---|---|
|A|H/preferences 旧 4–21 eligible、memoryStatement、preference|人称、时态、语言开头直接产生候选或排除文本|“以后不要记这条”、引语成为候选，其他语言遗漏|O2，删除语义匹配；现 2–8 仅大小、敏感值、控制符和链接边界。|
|A|H/preferences 旧 23–70 meaning、topic、matches、normalized|短答同义词、职业、语言、格式等主题推导合并目标|读英文报纸被误作回复语言，否定或例外丢失|O2，删除主题表和句首剥离。仅模型指定旧记录索引，保留用户原话。|
|C|H/preferences 14 legacyDeletionKey，H/notes 43–58 wasForgotten|兼容 V4 删除指纹，旧前缀处理只用于抑制已忘内容|删掉可能重新建议用户已删除的记忆|O2，保留兼容读取，不参与候选选择或合并。旧哈希耗尽后再退役。|
|A/C|H/maintenance 21–64 extract、taskText、capture、stage|主聊记录、用户追加及来源元数据|短语可绕过项目排除，任务或普通聊天污染记忆|O2，删除项目例外。仅开启两项开关的用户来源进入批次，排除带引用、文件、审批、项目等记录。|
|A/B|N/preview 904 classify → H/maintenance 75–157 review、candidates|原有空闲调用返回 index 和 replace；每批最多 12 条|伪造文字、重复目标或迟到输出覆盖旧值|O2，模型只选原话。校验索引、摘要、版本和冲突。无判断就无提议，失败批次不重复计费。|
|C|H/notes 59–151 change、propose、commit；H/maintenance 205 handle|版本、用户采用或审批决定|旧批准跨版本写入、账本被误合并|O2/O7，保留 CAS 和来源。旧选项需重新确认更宽的模型发送范围。手工保存不依赖模型。|
|B|H/notes 158–180 prepareMemory、context|已批准条目、字节与 token 预算|删数据或把历史当本轮授权|O2，按预算裁剪注入，不做用户意图评分。|
|A|H/event-digest 旧 39–81 summarize|报告中的决定、阻塞、下一步、数字和证据词打分|把讨论当决策，误选含数字的内容|O3，现 42–66 取至多五段按原顺序的报告摘录，不触发操作。|
|A|H/event-digest 旧 100–133 digestEvents|助手和用户自由文本的标题前缀改变栏目、关闭问题|解释“已解决”可能掩盖待办或覆盖目标|O3，现 67–98 仅用任务和请求事件判状态；用户只留原事件指针。|
|B/C|H/briefs 120–179 read、write；H/brief-rank 24–55 rank|同项目版本、手改锁、可选模型排序|跨项目混入或读后多增版本|O3，保留来源、锁与版本检查，修正空栏首次写入后重复增版。|
|B/C|N/coordinator 13–33、54–94 coordinatorTools|模型选择项目、分栏、revision 和修改项|将报告引语当约定，覆盖手改|O3/O7，明确区分报告摘录与决定；更新仍需原有审批。|
|A/B|N/chief-policy 旧 92–100 needsReview|目标、验收文字、追加消息中出现发布、法律、代码等即触发风险复核|否定、反问、引用增加成本，未命中语言漏查|O1/O10，改用模型 review_risk=consequential。文件、失败、权限、截断等强制条件优先。|
|B|N/chief 35–37、62 creationArgs → N/actions 2244–2289 work → N/preview 1715 createTaskForRun|模型原生 assignment_create 和可选风险枚举|无效枚举、伪造 user_words 造成错误派发|O4，拒绝未知风险枚举并保留原话核对、回执和依赖限制。|
|B|H/assignments 135–182、614 normalizeCreateInput/buildAssignment；H/task-events 662 createBunnyTaskQuery；N/chief-autonomy 238–255 defer|保存和读取风险元数据、延后计划|持久化丢标记，重启后错误跳过|O4/O10，透传合法标记，不把风险标记当权限。|
|A/D|N/chief-evidence 旧 95 needsSources → 现 28 checkEvidence、182 review；H/workbench 187–267 start|原先由复核理由中的“来源”和“缺少”等字眼触发返工|“不缺少来源”也可触发|O10，删除理由分类。仅合法 revise 或 uncertain 加 request_sources 可经过已有开关和版本校验。|
|D|N/chief-evidence 5–26 sourceGap、230 observedSources|遗留价格、引用声明检查；同回合完成且非重放的 web_fetch 与金额证据|无证据通过、纯讨论被保守降级|O10，暂留否决保护。仅能降级 pass，不能由此单独发起补查。|
|D|N/dispatch-receipts 4–56 record、observed、claims、finish；59 checkedWakeSummary|宿主 accepted、延后、历史 ID 和模型输出声明|伪造任务、将已有任务说成新派发；引用可能被挡|O4/O10，保留 ID 与文本兜底。只检查输出，不据此执行派工。|
|B/D|N/chief-wake 73–201 processBatch；N/chief-knowledge 50 crossCheck；N/chief-autonomy 13–49 readWake、failureKind|报告键、作用域、代次、复核枚举、机器错误码|旧报告重放，伪指令触发工作|O1/O10，保留批次与会话验证、受控恢复和结构化 recheck。|
|B|N/actions 1144 coordinate、1376 streamOnce、1469 turnState|主聊和 Worker 的原始消息、上下文、可见工具|讨论被执行或引导被当授权|O1，固定提示前缀不变，在已有动态区提醒模型结合原话、否定和上下文，不额外请求分类。|
|B/C|N/preview 1144 takeSteering、1770–1789 onStart；H/task-scheduler 469 takeSteering；N/actions 1781 steer|追加队列和审批恢复的原消息 ID|把批准标签或最后一条引导当原始目标|O5，逐条插入消息，保留原请求，失效旧计划；审批恢复重取来源。|
|C|N/actions 旧 493 permissionAnswerAllows；N/preview 224 readPermissionDecision；N/permissions 16、52|旧导出接受 allow 开头短语；无生产调用|未来误接会把讨论当同意|O7，删除旧导出，保留宿主卡、摘要、显式决定和时效检查。|
|B/C|N/evidence 30 grantEvidence、155 mainHelpers；N/actions 1195 subagent；H/subagents 8 createSubagents|助手角色、深度、只读证据和预算|子 Agent 再派生或拿到父权限|O1 第 203 行，继续隔离，禁止递归。|
|B/C|H/context-compaction 254 parseCompactionOutput、534 createContextCompactor；N/harness 36 taskCheckpoints|结构摘要、消息窗、检查点|压缩正文伪造授权、重放副作用|O1/O7，协议和权限独立，保留预算、缓存和恢复校验。|
|B|H/history 31 terms、169 search；N/chief-knowledge 6 mediaLookup|显式查询的词组、OR、来源与媒体许可|把搜索条件误作用户意图会改变动作|O1，保留检索语法和项目、授权过滤。|
|B|H/history-directory 7 shortTitle|从模型任务说明裁短显示标题，去礼貌前缀|标题可能损失原语气|O4，纯显示，无工具调用权；优先模型标题，原话另存。|
|B|N/actions 221 toolsForRequest、240 toolCatalog；N/deferred-tools 25 disclose|角色配置、工具名和模型显式检索词|目录检索若直接执行将越权|O8，仅加载下轮 schema，not-greeting 是旧目录元数据。|
|B/C|N/web-tools 19 webInput、46 webResult；K/model/NativeProvider.kt:112 search|显式查询词或 URL|误传私密内容、私网访问|O6，保留域名、输入和网络限制。web_search 使用 MMX 搜索接口，媒体工具不参与分类。|
|B/C|N/browser 68 browserQuestion、124 browserResult、201 browserPolicy；K/bot/BrowserLease.kt:113 claim|动作枚举、结构拒绝、代次与会话|手动接管仍被点击或越权复用|O6/O7，保持主控实现，未添加用户语句路由。|
|C|K/bot/BrowserUrls.kt:22、app/src/bunny/assets/bunny-browser.js:22（Android app 目录下）|页面、URL 和操作标签的危险词|删掉可能误点支付、删除或提交|O7，只阻断不放行，保留。|
|C|N/phone 8–26 sensitiveValue、phoneQuestion、111 selectSteps；K/bot/BunnyPhoneService.kt:28 protectedAction|页面节点、敏感值和模型步骤|泄露密码或控制敏感应用|O7，保留禁用表、每次接管审批、租约与停止机制。|
|B/C|N/ubuntu-runtime 15 recovery、28 ubuntuQuestion、80 createUbuntuSessions；runtime/bunny-ubuntu/tools.mjs:70|stderr 异常类型、工具参数和路径|异常文本变成命令、目录逃逸|O7，固定异常提示不执行命令，保留原沙箱和审批。|
|B/C|N/mcp-catalog 48 validate、97 operation、123–172 search；N/mcp-android 7 androidMcp|显式 select:、query、工具引用、已启用连接器|跨服务调用或未授权位置获取|O8，目录筛选不是意图判定，保留加载状态和权限。|
|B/C|N/ptc 21 localCatalog、55 configurePtc、77 prepareSources|工具白名单和参数|绕过审批、递归执行|O8，保留子调用边界。|
|B/C|N/actions 1456、1478–1482 streamOnce；N/browser 29 browserArgs；N/phone 111 selectSteps|Skydive 开关、模型步骤与引用|批次越界或重复执行|O6/O7，模型选操作，宿主检查步骤及所有权。|
|B/C|N/cron-tools 158 prepareCron、248 commitCron；H/schedules 73 createSchedules|模型时间、动作、版本及确认|提及日期即预约或重复执行|O9，保留协议时间解析和一次性审批。|
|B/C/D|N/followup 35 plan、66 valid、78 inspect|原始消息 URL、结构化预约、成功标记和引用证据|轮询错误 URL、循环、伪进展|O9，校验源消息和原文存在，保持一次性和静默规则。|
|B/C|F/bunny_home.dart:1374 _sendComposer、1416 _sendPayload；F/bunny_task_detail.dart:343 _sendAppend|输入原文、引用、附件及排队开关|正文被短语拦截或切换模式|O5，保持显式 UI 操作。未恢复已删除的文字交还控制权。|
|B/C|F/bunny_browser.dart:418–465、F/bunny_phone.dart:16–17、F/bunny_permission_panel.dart:306|宿主审批描述、引用、安全值和展示文案|将权限卡解析当用户同意，或放开危险动作|O7，保留现有校验，长期宜改为带签名的结构字段。|
|B|dsh-go/app/lib/ui/chat/dsh_ui/dsh_ui_reply.dart:138–154 parseDshUiReply|旧 DSH 指定消息头之后的选择、确认、取消标签|普通文字若被用来批准操作会有风险|O7，属于旧消息协议展示，未接到 Bunny 权限决定。|

## 验收和待办

- 删除规则的代码提交依次为 [d066606](https://github.com/Wzdhehe/minimax-bot-android/commit/d066606)、[8ab521d](https://github.com/Wzdhehe/minimax-bot-android/commit/8ab521d)、[00b9266](https://github.com/Wzdhehe/minimax-bot-android/commit/00b9266)。首项含记忆与旧文本许可，第二项含风险标记、复核和引导，第三项含项目简报与版本修复。
- 旧代码在六条引语、否定、反问、双重否定和中英混合句上直接提出五条候选，未自动入库。新版关闭模型整理时零条；开启后一次批量模拟调用返回空选择，候选仍为零。另测错误索引、冲突替换、旧同意范围、取消、删除、来源和重启。旧版自动候选测试改为显式模拟模型选择，原有确认、原话来源和版本断言仍有效。
- 五条工具讨论分别只收到一次脚本模型请求，零次派工和联网。相同派工输入配两种风险枚举均向下传递，未知枚举没有创建任务。测试的是执行边界，不能证明真实模型理解所有措辞。插话期间丢弃旧动作，续轮同时保留原请求和两条追加。
- 复核原因举例“引用‘缺少证据’，不用补查”，只含文字不会发起返工。错误 followup 或额外字段不能触发动作。三手机场景改为模拟复核模型明确要求补来源，旧轮去重、撤销和跨项目隔离照常验证。
- 首次 Linux Preview 联测发现空栏目写入后多出一个修订号，临时数据库独立复现应为 2 实为 3。统一空栏目追踪状态后为 2，原整合断言未改，重新生成 bundle 后四个脚本全部通过。

|验证组|通过|失败|跳过|
|---|---:|---:|---:|
|Node 24 综合，包含宿主与工具、模型协议、缓存、权限、调度、记忆、项目、恢复|625|0|0|
|Flutter notes、permission panel、tasks、browser|70|0|0|
|Linux Preview socketpair 脚本，含主流程、Chief、主聊与派发浏览器|4|0|0|

双语资源合并与生成 61 个分片、5944 键通过。未将不同 SDK 的无关委托生成差异纳入补丁。以下为复测命令，H 为仓库 dsh-go/runtime/minimax-bot-host 的绝对路径，W 为临时工作区，baseline 为固定版官方源码，N 指已有宿主 SQLite probe 构建目录。需要已安装的仓库依赖及生成的移动插件模块。五个带参数的 Node 入口未当作独立单测计入。没有运行付费模型、真机、APK 或发布流程。

```bash
# dsh-go/tooling/android-node-probe
node --test --test-concurrency=2 $(ls test-bunny-*.mjs |grep -Ev '^test-bunny-(assignment|chat|context|fd-node|store)\.mjs$') $H/bunny-*.test.mjs
out=$W/v5bundle2  # 使用不存在的新路径
node test-bunny-store.mjs --preview "$out" "$W/baseline"
for f in bunny bunny-chief bunny-main-browser bunny-dispatch-browser; do
  python3 test-$f-preview.py "$out" "$N/libmbot_sqlite_probe.so" "$N/sqlite-probe/wrapper.cjs" || exit 1
done
# dsh-go/app
python3 tool/l10n_merge.py
flutter test --no-pub --concurrency=1 -r expanded test/bots/bunny_{notes,permission_panel,tasks,browser}_test.dart
```

### 尚待整改

1. D 类仍有两处保守的文本否决。对“已派发”的引语可能误挡，对“不要比较价格”可能要求来源。先为每条可见执行声明绑定结构化操作 ID、派发回执、当前轮号、实际文件版本和来源摘录，再以无回执、旧轮和伪 URL 的反例验证替代。当前未删除兜底。报告复核返回的文字不能自动授权补查。
2. 风险标记为移动端可选扩展。旧任务和未返回标记的模型在仅风险模式下只靠结构化事件触发，可能漏掉纯文字的高风险建议。建议在已有后续工作回合补充重新评估，并与当前 turnId 绑定。风险标记不代表用户同意。
3. 记忆模型仅收到经过隐私筛选的短原话和既有偏好，不包含完整会话。跨批次指代和更正可能不清楚。维持不确定即省略的提示和用户确认。重新开启模型整理后，合格短文本可能包括普通聊天；设置已明确发送范围和计费可能。未来可在用户授权下提供最少量的同源上下文。
4. 项目摘要自动区仅存进展和来源，结构化栏目依赖用户编辑或模型提议后审批。旧标题裁短仍可能损失语气，不作为原话或授权。宿主未复现真实第三方模型的误选率，未测 Android 后台杀进程或设备上的模型调用费用。
