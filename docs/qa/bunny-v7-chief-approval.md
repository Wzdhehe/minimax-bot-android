# Bunny V7 C 主聊投递与双会话审批

独立分支 `fix/v7-chief-approval`，基线 `767cf15d10f5cc0d28dc2db4725f93945760574a`。未改账号、浏览器实现、联网策略、Ubuntu、构建或签名。

## 参考与实现

- MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967` 的 `packages/local-runtime-v2/assets/agents/bunny/system-prompt.md` 规定简单回答一次投递，多步先回应，任务内用户发起的工作默认不重复播报，自我提醒只做约定的一次检查。
- `packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts` 第 120–146、418–504 行和同一 runner 下的 `preparation/turn-wake-reasons.ts` 区分展示、工具记录和唤醒来源。用户输入及 Ask 回答需要交付，纯文本收尾有一次补发机会。首次工具前带文字且没有投递时先纠正一次，纯工具调用保留官方兼容行为。
- 移动端主聊入口显式启用投递守卫。补发步只提供 send_to_user，防止重放写操作。普通草稿不进入气泡，主聊图表在正式投递后展示，任务保留独立流预览。每轮重新计数。确认进度通过既有 text executor 稳定消息 ID 即时落库，同轮按去首尾空白后的气泡文本去重。再次纯文本且无投递显示未送达，已有投递则不重复。系统报告仍走独立队列。
- 任务页追加在调度器插入事务内标记输入 ID，按报告时点查询最近已结算追加。用户追问保留任务历史、导航卡、文件及通知，跳过重复主聊总结和再次注入，定时投递除外。旧数据没有来源标记时沿用旧策略。模拟 SQLite 测试覆盖跨任务、不同时间和重建查询对象。
- 原有 `bunny-dispatch-receipts.mjs` 的派工声明和链接检查保留。主聊遇到疑似不实回执先给模型一次只读改写机会，仍不通过则显示宿主事实。未按用户消息关键词选工具。自然语言声明规则有误判可能，无法保证模型每句话真实。self_reminder 仍是经审批的公开 HTTPS 单次检查，未扩展能力或新增意图识别器。
- 本轮沿用 B 的浏览器租约、close_tab、接管、交还、跨域和视觉审批接口。主聊、任务、追加通过原有 gate 复查，拒绝后主聊仅可投递。浏览器单次审批提示核对站点和范围。未接入尚未合并的 B 分支。

## 故障与修正

| 入口 | 复现与行为 |
| --- | --- |
| 主聊 | 模拟发送后无回包，10 秒后只查回执，断网后可最小化、还原和手动核对。晚到 ack 不重复提交。合成审批输入在提交时标记，避免上下文准备失败显示伪用户消息。审批成功与后续模型回复失败分开标注。项目创建信号和回合结束刷新已挂载侧栏。 |
| 任务 | 详情与主聊收件箱共用版本账本。模拟审批成功后刷新挂起，保留上次快照和输入，12 秒超时后允许继续核对。追加不等待刷新，失败沿用相同请求 ID。停止和队列编辑加等待边界。 |
| 两者 | 账本提交 10 秒、只读回执 5 秒。无法确认时保留查询入口，不自动重提。主聊 FIFO 与任务调度器在执行前复查持久授权状态、摘要、版本、原期限。超期未执行需要重新申请，取消不改变已完成的回执。旧版无版本任务卡只有提交超时，不能查询不存在的历史回执。 |
| 日志 | 复用 runtimeTrace 和 BunnyLog。approval 为进程内随机密钥产生的 32 位关联值，仅用于诊断。queueMs 是从批准到协调器开始的耗时，包含上下文准备。工具、模型重试、终态按同一值串联。approvalFrame 为回执关闭后到下一次 Flutter 帧回调的时间，不等同屏幕呈现。无正文、原始 ID、令牌或账号。 |

## 复验

使用 Node 24.22.3 和本地依赖缓存，复用先前生成的 mobile.generated.mjs，未重新构建插件。Flutter 3.50.3 离线依赖，使用共享内存作为编译缓存。测试只涉及本地模拟服务、SQLite 和 Flutter 测试框架。

```bash
cd dsh-go/tooling/android-node-probe
node --test --test-concurrency=2 test-bunny-{v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs ../../runtime/minimax-bot-host/bunny-{task-reports,task-scheduler,text-executor}.test.mjs
cd ../../app
flutter test --no-pub --concurrency=2 -r expanded test/bots/bunny_{permission_panel,ask_card,home_state,home,tasks,diagnostics,browser,scrolling}_test.dart test/bots/widgets/visual_test.dart
dart analyze lib/bunny/{bunny_permission_panel,bunny_home,bunny_task_detail,bunny_chat_recovery,bunny_diagnostics}.dart test/bots/bunny_permission_panel_test.dart
```

## 待 MCode 和真机验收

1. 主聊发简单问题和多步任务，进度后切页、断流、重启，核对每条正式进度、引用、文件、图表及侧栏项目。再次发问须有新回复。
2. 创建多个审批，最小化和还原，分别拒绝或允许。模拟本地宿主失联，核对状态未明时只有查回执入口。停止和排队过期后核对实际副作用次数为零。
3. 在任务详情与主聊收件箱竞争处理同一请求，核对只执行一次。任务追加后断线、改稿、停止、切页，核对输入和历史。用户追问不再生成额外总结。
4. 关闭浏览器后在三种输入路径尝试操作，再测试开启、接管、交还、跨域、关闭。核对授权范围和单次提醒记录。导出脱敏诊断，按 approval 关联时序。

超时只结束客户端等待，不代表宿主已经取消。进程重启后关联值会改变，执行结果以持久账本为准。未验证真实提供商、Android 进程死亡、实际触摸和厂商系统行为。没有运行设备脚本、收费调用或 APK 构建。

## 实测结果

- Node 联合回归 201/201，包括 12 个新增 V7 用例。按 Node 测试运行器计数，部分旧脚本包含多个断言。8 个变动的 mjs 文件均通过 node --check。
- Flutter 基线审批面板 11/11。首轮新增超时用例有两个断言与测试时钟冲突，修正为同步断言后九文件回归 141/141。最后增加主聊挂起后断网再查回执组件测试并完善停止、任务超期展示，复跑 bunny_permission_panel、bunny_tasks、bunny_home_state 三个测试文件 78/78。两批有重叠，不累加。
- Dart 定向分析 0 error、0 warning、24 info。提示主要是导入顺序、插值、花括号等。Git diff --check 通过。
- 主聊从界面点击到模拟宿主故障、回执查询及晚到响应有组件证据。任务详情覆盖已受理后刷新挂起，竞争测试使用共享账本和版本化请求。未在两台真实设备同时操作，也未验证 Android 网络栈或真实模型的指令遵循率。
