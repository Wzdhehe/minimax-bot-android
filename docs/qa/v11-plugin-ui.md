# V11 C · 聊天选择与设备连接器

基线为 Wzdhehe/minimax-bot-android 的 `fix/v10-combined`，核对为 `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。使用独立工作树 `fix/v11-plugin-ui`。最终 SHA、逐文件清单与校验值随包提供。沿用 V10 已合并入口，不重放 V10 补丁。

## 发送端与集成契约

- 主聊 `BunnyHome._attachMenu` 保留项目和附件入口。任务详情通过 `BunnyTaskChat` 传入真实 sessionId 和原有 call，两个输入框复用 `plugin_compat/composer_picker.dart`。加号使用可搜索底部列表，词首斜杠使用同一列表的锚定浮层。选项展示来源、包 ID 与规范名。无技能插件可直接选择。只删除光标前的触发片段，保留后文、引用和附件。普通路径可用关闭或返回键保留原文。沿用现有发送时首尾 trim、非空正文及附件规则。
- 主聊向现有本地命令桥 POST `composerCatalog`，请求为 `{}`。任务请求为 `{"sessionId":"task-1"}`。响应示例为 `{"items":[{"kind":"skill","id":"v11-demo","name":"outline","label":"大纲","description":"整理章节","source":"演示插件","revision":"r1"}]}`。仅聚焦编辑时观察输入，忽略未提交组合文本。打开时读取，目录内搜索不逐键读桥，滚动列表按需构建。目录请求 8 秒超时可重试。失焦、关闭和换会话丢弃过期结果。
- `send` 和 `task/append` 新增可选字段，例如 `{"text":"整理章节","selections":[{"kind":"skill","id":"v11-demo","name":"outline","revision":"r1"},{"kind":"plugin","id":"echo-only","revision":"r1"}]}`。未指定时整个字段省略。按 kind、id、技能名去重，每条最多 8 项。目录上限 10000 行，ID 和规范名最长 256，revision 最长 512 个 Dart 代码单元。重复键不参与解析。选择不发送、不授权、不启动 Guest。没有关键词派工具。
- 发送和重试按原会话重新查目录，比较版本、来源和技能名。Android 本地账号 status 的 active、epoch 和认证态在读取前后核对，只在内存比较。账号变更后旧标签无法提交，需移除重选。主聊 fresh 和已知主会话 ID 变化、任务会话替换清空选择。主聊确定离线失败才允许走原有安全重试，结果未知继续核对历史。任务追加保留原请求 ID。保留现有审批和文件授权边界。
- A 组负责本地来源、发布代次和权限过滤。B 组从真实会话确定角色，须在执行端重新核验每一项，按账号绑定版本，在模型上下文中单独表达选择，不能自动调用。C 组未改 Node。建议 B 在提交被明确拒绝时返回 HTTP 409 和 `selection_*` 或 `composer_*` 错误，客户端显示重选提示。其他未知错误从严沿用原恢复流程。仅客户端无法消除校验至提交之间的状态变化。旧运行时缺少目录时可关闭选择器继续普通聊天。

## 插件和连接器

- 侧栏与设置共用 `mobileMarket`。打开默认只读本机缓存，缓存缺失显示联网加载按钮。显式选择发现、刷新、详情或下载才进入对应联网路径。未登录详情可跳转既有账号页，取消或返回不自动安装。已安装页展示启停、兼容性和授权提示，按来源插件和服务 ID 进入对应 MCP 配置，返回刷新已安装状态。同标识异来源阻止误连。保留通用连接器管理页和 8dp 间距。
- 复核 `BunnyMcp.settings` 的 list、`DeviceConnectors.status` 和 `ReadCalendar.status`。既有桥返回 owner、generation、系统授权和服务状态，本轮无需改 Kotlin。日历、定位的系统权限和开关分离，定位被拒有系统设置指引。时钟沿用逐次确认。MCP 登录成功仍需调用审批，过期来源禁止重新打开开关。恢复时清空旧状态，在途刷新合并，丢弃旧账号结果。平台等待 30 秒、来源读取 8 秒后可重试。超时不代表原生操作已取消，先刷新，不自动重发写请求。
- 没有新增轮询。V10 基线的合成市场夹具读取 1 次，600 × 100ms 空闲新增 0 次，偏移 1200 保持不变。移动端真实入口的模拟通道在显式选择发现之前公开目录请求 0 次，选择后 1 次。服务页三次进出，每次停留模拟 60 秒无额外平台读取或已安装列表读取，每次返回重新读取 1 次。UI 未收集正文、凭据或完整路径。
- `v11-demo` 合成夹具含只读 outline 和模拟 echo。初始停用、手动启用、模拟登录与批准后回显、停用、复用模拟存储重挂页面，未批准或停用均不回显。echo 是夹具函数，重挂仅验证界面重新读状态。真实工具、存储持久性和进程重启需主控跨组验证。

## 只读调查

主聊在 `bunny_home.dart` 按 role 分流。`_assistantBubble` 有 ask 时走 `BunnyAskCard`，普通富文本走 `BunnyMarkdown` 等组件。`bunny_ask_card.dart` 的 `_header` 取首个问题，`_manual` 对已回答的普通问题显示 ask.answer，权限卡单独显示决策。用户的 `_userBubble` 才处理 quote、quoteDeleted 和作者，输入前的引用预览是 `_quoteBar`。仅凭灰色问题与下一行答案无法判定为助手引用。

任务的 `bunny_tasks.dart` 解析消息时保留 quote，`bunny_task_detail.dart` 的 message 分支复用主聊 bubble。request 分支转 `_requestCard` 和 `bunny_task_controls.dart` 的 `BunnyTaskRequestCard`，依据 request.status 与 request.answer 显示答案。主聊任务收件箱也可展示这个组件。可复用现有气泡和两类提问卡各自的只读分支。已有 ask_card、delivery、home_state、tasks 测试覆盖状态和引用操作，仍缺相同问答、同文用户引用、助手正文并排的明暗主题视觉对照及跨页历史复原测试。本轮未改这些消息渲染分支。

## 验证

Flutter 3.50.3 宿主测试。基线与最终回归采用临时独立源码副本、预置依赖缓存和测试字体，工作区空间不足，构建文件放在共享内存。对最终 9 个 Dart 文件逐个 cmp 校对。复跑从 dsh-go/app 开始，先按仓库文档准备依赖和 DSH_TEST_FONT_DIR。

```bash
flutter test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat test/bots/bunny_{skill_market,v8_wiring}_test.dart
flutter test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat test/bots/bunny_{ask_card,skill_market,v8_wiring,home,home_state,tasks,attachments,local_files,model_budget,delivery,v9_render_idle,v9_idle,v8_performance,redesign,permission_panel}_test.dart
dart analyze lib/bunny/{bunny_home,bunny_task_detail}.dart lib/bunny/plugin_compat/{composer_picker,mcp_page,market_page,mobile_pages,plugins_page}.dart test/plugin_compat/v11*
```

基线 61 通过、0 失败、0 跳过。最终 260 通过、0 失败、0 跳过，用时 1 分 58 秒。最终批次包含基线，不累加。新增 14 项，包括 1000 项列表惰性构建、过滤次数、组合输入、引用和图片、真实任务页追加、离线重试与相同请求 ID、换号与会话替换、320 宽深色窗口及 1.6 倍文本、280 高键盘、拒绝/恢复/撤权、超时、登录返回与来源冲突。静态分析 0 error、0 warning，9 条 Flutter Material 弃用 info。既有应用仍用相同 Material 导入，本轮不迁移依赖。

中间版本曾在切换会话时于构建阶段关闭浮层触发断言，改为立即使回调失效、帧后关闭。重命名遗漏导致一次编译中断，已修正。另一次任务重试复测发现已有键盘焦点时打开加号的失焦事件可能把弹窗结果作废，改为失焦只关闭已展开的斜杠层，增加首发、失败后和重试三处断言。仅最终批次用于验收。

## 未验证和联调顺序

1. 主控合并 A/B 后，在两个入口分别选择不含技能的插件、内置技能、独立技能和插件技能。比对服务器接收的选择和原文，确认角色来自真实会话。显示选择后停用插件、换账号或更新插件，发送必须拒绝过期标识。
2. 在 Android 上检查真实输入法、返回手势、大字体、长中文和多附件。检查系统拒绝与不再询问、撤销授权后恢复、时钟设置、OAuth 外跳返回、远端授权撤销和进程重启。确认账号切换后原账号不可调用。
3. 未访问生产服务、付费模型、私人账号或手机，未构建 APK。无原生代码修改，未跑 JVM。模拟桥无法证明服务端已按角色过滤目录、模型拿到选择、真实 MCP 可用或设备权限已通过。不要把宿主模拟时间等同真机功耗。
