# Bunny V7 A · 账号、模型和设置

以 feat/t-plugins 的 767cf15d10f5cc0d28dc2db4725f93945760574a 为基线。附件工作稿先检查再应用。没有改动 APK、CI、上游 pin、聊天路由或工具权限。

## 复现和行为

- 旧版在添加账号后退出，再打开时可从共享的 pending 状态恢复到授权码页面。工作稿的 returnToList 又会误取消别处的授权。现在 status 只读列表，网页授权单独持有请求标识，开始、轮询、打开网页、二维码和取消校验归属。系统返回先退出本次授权。页面销毁、迟到响应、重新使用相同短码、拒绝、过期和网络故障分别处理。离开前台暂停计时器，返回后继续。没有把等待中的授权码写入磁盘。
- 参照官方 packages/tui/src/account/matrix-account-client.ts 的 fetchAccountIdentity，读取 /v1/api/user/info，识别 realUserID 和 real_user_id。仅将本地编号、备注、安全显示名和重复状态发往 UI。密码、原始标识、令牌和原始响应不写日志。授权结果暂存内存，只有尚有效的请求可以发布到加密文件。网络在全局锁外执行，按记录串行刷新并比较快照。失效账号可单独移除。
- 同一身份复用原槽位，优先当前槽位。历史重复项保留本地绑定，在列表中可展开切换后手动移除。自动切换排除已识别的重复项。无法查询身份时保留独立记录，不猜测归属。旧记录失败重试有 10 分钟退避，手动刷新可重试。八条限制按实际保留的记录计算。
- 订阅目录为 MiniMax-M4、MiniMax-M3.1-Flash、DeepSeek-Flash。最后一项仅订阅界面显示别名，实际请求 ds1214，未声明图像能力、上下文上限或保证套餐可用。显示开关与实际登录可用性分开保存，未确认时不自动启用。自定义供应商保持独立。
- MMX CLI 是媒体和语音唯一设置入口。新用户跟随当前账号，需另行授权。有意关闭、原有关闭状态和自备 Key 优先。任务按来源分区，轮询、验证、审批携带来源快照，返回后重查。已有本地作品文件仍属于设备，切换账号不会删除。BunnyMmx.search(ctx, fallback) 保持原签名和策略，联网逻辑归 B。
- 聊天偏好、智能体、设备与环境、存储、诊断分组。设置读取消除串行等待和默认值重复刷新，按组隔离重绘，打开二级页面不先重建所有设置项。工具页跳过麦克风读取，紧凑 MMX 状态查询跳过作品目录与任务扫描。隐藏的连接器页不因系统恢复而重新加载。未修改主聊顶栏、输入框、动画或刷新率。

## 接线和复验

- C 负责的任务回复署名与任务模型标签仍可能显示 ds1214。已附 docs/qa/bunny-v7-a-c-wiring.patch，先检查 C 最新共享文件，按需 git apply。补丁也对 _refreshSettings 加入麦克风与 MMX 状态均未改变时的提前返回。已通过 git apply --check，未直接应用或编译。
- Kotlin/JVM 用 Kotlin 2.4、Android 13 android-all、OkHttp、JSON、ZXing 和模拟 Vault 编译账号、模型、供应商、MMX 与依赖，运行 DeviceSessionTestKt、AccountRoutingTestKt。测试用服务返回固定夹具，未使用真实凭据。
- 以官方 83d6ef829e74471eef2ab0adfac9fad361c71967 和 WebUI 78ff70e617f6a778b799f2759d4b362de9fa512f 生成插件模块。运行 bunny-plugins 中 node --test test.mjs mobile.test.mjs 和 android-node-probe 中 node --test test-bunny-subscription.mjs。
- 在 android-node-probe 中运行 python3 test-bunny-subscription-preview.py <移动运行时目录> <SQLite 插件> <wrapper.cjs>。使用本地 socket 夹具和临时数据库。复用的 Linux Preview 运行时固定在 787f87af8420e55fb7f3c51e254db696e6eb3ab2。重新生成插件后，99 项输入中仍有 bunny-briefs.mjs、bunny-task-scheduler.mjs、bunny-preview.mjs 与本基线不同。缺少重建所需的已验证 partial bundle，需集成方用新产物再跑一次。当前源代码的目录解析、两角色请求生成和原生桥封包另有独立测试。
- Flutter 在 app 中运行 flutter test --no-pub test/plugin_compat test/bots/bunny_home_test.dart test/bots/bunny_settings_test.dart test/bots/bunny_mmx_test.dart test/bots/bunny_diagnostics_test.dart。使用 Noto CJK 和离线依赖，test_api 0.7.12，未提交锁文件变更。供应商包离线缺 flutter_lints 5，使用 app 依赖图单独分析和运行其原测试。

## 小米 14 人工验收

1. 进入账号，双击添加，在网络返回前返回。重进应见列表。分别在扫码、浏览器跳转、拒绝、断网、过期、划回、进程重建和两次授权交错时观察，确认旧码和旧页无法影响新授权。
2. 同名不同账号与同账号重复授权，检查备注、媒体授权、项目和 MCP 绑定。关闭订阅模型后重进，切换有授权与无授权账号，检查作品轮询、麦克风、关闭及自备 Key。不要用真实计费请求测试。
3. 主聊和任务各选 DeepSeek-Flash，冷启动后检查选项和无图像能力，核对共享标签补丁。浅深色与 160% 字体检查卡片、焦点、读屏及返回手势。
4. 同设备、相同亮度、120 Hz 设置和相同会话下，分别对旧包和候选 Profile 包重复采样 60 秒。前 20 秒快速滚动，中间 20 秒进出设置及二级页，最后 20 秒切换账号页、市场和连接器。导出诊断，按场景比较实际刷新率、构建与光栅 P95/P99、超预算帧比例、CPU 和温度。主聊 didChangeDependencies 已根据 TickerMode 暂停被覆盖页面的普通轮询，保留已授权本地轮次。观察 120 Hz 时按 8.33 ms 帧预算区分构建和光栅耗时，变刷新率按实际值计算。没有真机数据，不据宿主测试推断帧率、功耗或温度收益。

## 本轮验证结果

- Flutter 定向 65/65，供应商原测试另跑 6/6。覆盖两种主题、360 dp 宽和 160% 字号下的发现页、本机与远程卡片 8 dp 间距。改动的 Dart 文件和供应商页面分别静态分析，无问题。
- 插件构建成功，Node 插件 57/57、当前原生桥 2/2。Kotlin/JVM 两组入口通过，包含同码取消竞态、账号上限、重复身份、过期授权、并发刷新以及请求体断言。
- 复用 Linux Preview 模拟重启场景通过，适用范围见上文。未在 Android 上复现或验收，未构建 APK、使用真实账号或请求付费模型。
