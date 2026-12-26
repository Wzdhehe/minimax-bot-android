# 模块验证记录

基线为 018e95946d3f4de83101becc50b0d8be2a009d09。Git 直连返回 HTTP 403，按 GitHub codeload 的 feat/t-plugins 归档 PAX comment 记录完整提交，再按 SHA 下载归档核对 5,309 个文件路径。独立分支 bunny/plugin-compat 的本地起点为稀疏归档快照，交付新增文件的 git diff 补丁。没有推送仓库。

上游 MiniMax-AI/minimax-code 采用本机官方 Git 检出 83d6ef829e74471eef2ab0adfac9fad361c71967，版本 0.8.5。构建检查 SHA 与 packages 工作区。兼容测试用本地构造的 V1 ZIP 驱动真实上游读取器和注册表，未运行官方全量测试或市场插件全集。

| 检查 | 结果 |
| --- | --- |
| Node 24.22.3，npm ci --ignore-scripts，npm run build | 通过 |
| npm test | 16/16 |
| TEST_BUNDLE=1 npm test | 同组 16/16 |
| dart analyze lib/bunny/plugin_compat test/plugin_compat | 无问题 |
| flutter test --no-pub -r expanded test/plugin_compat | 1/1 |

Node 测试包含安装、重复安装、持久化、启停、卸载、目录与正文分离、越权技能、单独技能刷新、Extension 注册、错误版本与路径、禁用 stdio、拒绝直接声明宿主权限、MCP 两种传输、权限拒绝、异步参数固定、旧审批及卸载后撤销。MCP 使用真实 SDK 与内存模拟服务，无公网请求。

Flutter 命令位于 dsh-go/app。使用工作区已有的依赖解析和本地 DSH 资源目录。稀疏归档未包含字体，首次构建资源失败，跳过资源又缺少水波纹着色器。临时挂载已有 assets 后复跑通过。组件测试用 Fake 管理接口验证安装、启用、连接、取消与确认卸载。没有打包测试环境资源。

未做 Android 构建、真机、主线 IPC、真实网络代理、线上 MCP 或付费模型验收。主线接线后还需验证系统选择器取消、离线重启、审批与会话绑定、网络隔离、SSE 长连接断开、任务停止和多会话切换。

## 市场及账号增量验证

同一套 Node 测试在源码与生成的模块各通过 21/21。新增官方 ZIP 和内容树摘要、失败更新保留旧版、签到合并、积分零值与部分错误、登录提示过滤、账号切换后旧读请求失效。账号测试使用模拟授权和服务端结果，未进行真实登录、真实签到或积分操作。

Flutter 独立组件 3/3 通过。覆盖切换计划、零余额、额度、市场详情确认和本地管理。修复详情打开时后台进度条一直运行导致的动画超时。dart analyze lib/bunny/plugin_compat test/plugin_compat 无问题。没有修改设置入口、认证桥或原生运行时。尚未完成线上账户、Android 安全存储或真实插件云端联调。

## 自动切换增量

源码及生成模块同一组 25/25，Flutter 组件 4/4，Dart 模块分析无问题。新增覆盖默认关闭、顺序持久化、耗尽切换与冷却、已执行请求禁止重放、限流和认证不切换、取消与手动改选、暂停信号、开关与账号勾选。模拟账号和传输，未对实际账号扣费、跨账号模型调用和主线任务暂停恢复做联调。

媒体与侧栏增量。Node 源码与生成模块各 26/26，Flutter 6/6。覆盖来源选择、未登录禁用、服务不支持、账号变化、Skills 与连接器切换。使用模拟代理，未验证真实 MMX 账号授权。

## MMX 权限增量

独立模块 `dart analyze lib/bunny/plugin_compat test/plugin_compat` 无问题，`flutter test --no-pub --concurrency=1 test/plugin_compat` 9/9。涵盖五种命令、未知格式、Phone Use 隔离、重复卡片、串行选文件、取消、过期页面及异常不重试。

基线 018e95946d3f4de83101becc50b0d8be2a009d09 的独立临时副本应用 wiring/mmx-policy.patch 后，运行 `flutter test --no-pub --concurrency=1 test/bots/{mmx_mode,bunny_ask_card,bunny_mmx,bunny_tasks}_test.dart` 51/51。主聊模拟原生通道验证完全访问下生图仅授权一次并传回相同请求 ID 和摘要。使用本地已有 Flutter 依赖及辅助包，国际化生成文件取自基线。未进行真机、付费请求、后台执行或登录代理联调。未构建 APK。

## Codex D 插件与连接器

基线 12fc47ee893a50bad7b8d2d49e935d56d11b819b，独立分支 feat/d-plugin-connectors。依次合并 a44a245、bebd152、d91c505。共享接线可单独导出 `git diff --binary d91c505^ d91c505 > wiring.patch`。合入整个分支后请勿重复应用。按 README 重新生成移动插件包和 Preview。

对照 MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967 的 docs/plugins/package-format-v1.md、marketplace-v1.schema.json、github-source.ts、github-plugin-importer.ts 与 MCP oauth/discovery.ts。WebUI 保持 78ff70e617f6a778b799f2759d4b362de9fa512f。未调整产品 runtime pin。

- Node 24 构建后，test.mjs、mobile.test.mjs 与四组 probe 测试（mcp-android、tool-runtime-v2、tool-runtime-wiring、tools）共 83 项通过。TEST_BUNDLE=1 另复跑 26 项通过，有重叠。覆盖本地 HTTP/SSE 测试服务、Resources、Prompts、OAuth、工具审批及变更失效。
- 使用 Dart 匿名下载 vercel-labs/agent-skills@18e8440f8e9eebe072fe1617bf19af957e942a97。初次因根目录 CLAUDE.md 符号链接拒绝，限定普通技能文本后 9 项均在内存数据库完成导入、核对默认关闭、删除。未执行脚本。GitLab gitlab-org/project-templates/express@aa488509eb87aaf3f3516332511853df0b382c86 仅验证按 SHA 下载。
- Flutter test/plugin_compat 26 项通过。Dart analyze 有 28 条 info，无 error 或 warning。首次稀疏检出缺少测试支持与本地依赖，补齐后复跑。
- JVM McpMobileTest 和 CalendarWindowTest 共 7 项通过。用 Android 13 Robolectric 类库、ZXing 3.5.3、OkHttp 和 BunnyWeb.kt 提取的 PublicWeb 与 publicWebClient 编译 accounts 包。覆盖日历跨夏令时与全天边界、过期、刷新、撤销故障和传输约束。
- Linux test-bunny-mcp-chain-preview.py 通过。模拟模型和 Native 流，真实 SQLite、目录安装更新停用删除及审批消费。基于 c59bab12a459534ea211ef05ccc9771f78f7c6f9 的临时 Git 合并树无冲突，另跑 26 项 probe 及同一 Preview 脚本通过。
- 未构建 APK、未调用付费模型。设备验收需检查系统拒绝与授权、开启后才出现日历工具、审批前切号或关闭后拒绝、重复/跨时区日程，确认无写入。另用测试账号验证系统浏览器 OAuth 回调、Keystore 重启持久化、实际服务的刷新与撤销、SSE 断线及工具权限。动态客户端注册、任意 Git 主机、MiniApp、命令 Hooks 和 stdio 均未开放。

### 时钟、闹钟和附近推荐增量

- Node 24 定向测试 27/27。运行 node --test test-bunny-{mcp-android,tool-runtime-v2,tool-runtime-wiring,tools}.mjs，包含完全访问下审批、改时间或标签、跨会话、越界参数和未授权访问。
- Flutter test/plugin_compat/mcp_page_test.dart 3/3。模拟 MethodChannel 验证授权与开关独立。
- Kotlin/JVM McpMobileTest、CalendarWindowTest、DeviceConnectorTest 合计 11/11。使用 Android 13 android-all 编译 accounts 包，测试夹具提取 BunnyWeb 的公网访问工具代码并替代 MainActivity 前台标记。覆盖时分与日期、夏令时跳变、位置取整和过期、区域字段过滤。没有运行 Android 系统服务。
- Linux Preview test-bunny-mcp-chain-preview.py 通过。真实 SQLite 与审批流程，模拟模型和 Android FD，四种本机操作均验证审批后调用、重复提交 409 和工具结果不进入公开事件。
- 真机待验。在 Bunny 变体分别授权并启用，测试关开、切换账号、拒绝、锁屏和后台取消。设两分钟后的闹钟，核对系统时钟中时间和标签，重复确认不得创建第二次。测试无闹钟应用的设备。拒绝定位后改报地标，授权后分别验证 Android 12 和 13+，检查关闭定位、缺少地理编码、超时和有结果时的搜索词与商家来源。未构建 APK，未调用付费模型。

### 实时定位与本机审批增量

- Node 24 上述四个定向文件加 runtime/minimax-bot-host/bunny-task-events.test.mjs 合计 37/37，覆盖关开、旧版本、精度、子助手与 PTC 隔离、任务卡投影。Linux Preview MCP 模拟原生 FD 集成通过。
- Flutter mcp_page_test.dart 5/5，覆盖授权发放、失效撤回及任务收件箱版本字段。定向 Dart 分析未报错误，存在样式及异步上下文提示。
- Kotlin/JVM 同上夹具共 14/14，新增前台代次桩。另将 Node 生成的 6 组问题和版本交由 Kotlin DeviceApproval 消费，日历、时钟、闹钟与三种位置模式均通过。未编译完整 Android 应用，未验证真实系统服务、原生 broker 与 Flutter 的设备端联动。
- 真机补验：大致授权时不出现 precise，授予精确权限后检查三种卡片。冷启动、撤权、切后台再回来、定位服务关闭、无地理编码服务、同卡重放、任务收件箱和过期卡均需检查。区域模式不得回传经纬度，坐标模式核对测量时间和误差。检查闹钟取消和已有更早闹钟时不声称创建成功。
