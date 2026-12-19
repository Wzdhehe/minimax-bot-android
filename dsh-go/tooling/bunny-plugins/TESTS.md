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
