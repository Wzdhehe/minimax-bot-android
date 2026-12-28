# V10 插件独立验收测试（bunny-reliability/v10）

本目录仅包含独立验收测试与辅助夹具，不修改产品代码、旧断言、依赖锁、构建或上游 pin。针对分支 qa/v11-review（基线 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af，对照 791224f5）编写，使用合成数据、内存 SQLite、假 MethodChannel 与本地模拟传输，不访问真实账号或外部服务。

## 文件

|文件|用途|预期结果|
|---|---|---|
|posix-path-shim.mjs|Windows 宿主上为 mobile.generated.mjs 提供 POSIX 路径/URL 垫片|运行 Node 测试时通过 --import 加载；Android 目标无需此垫片|
|_helpers.mjs|合成 ZIP、Git 仓库、manifest 与插件请求助手|仅测试辅助|
|mobile_backend.dart|Flutter 侧 MobileBackend：真实 MobileAdmin + minimax/bot-settings 与 bunny/ubuntu 通道 mock|仅测试辅助|
|t01_store_lifecycle.test.mjs|本地 ZIP/Git 安装、升级、回退、卸载、重启、故障注入与限额|5/5 通过|
|t01b_defect_git_update_revision.test.mjs|Git 更新预览 revision 与列表 revision 不一致的缺陷复现|预期 1 失败（P1）|
|t02_skills_concurrency.test.mjs|主聊/任务并发读取、禁用/卸载/切版本/清会话、旧回执隔离、Ubuntu 未审批不执行|4/4 通过|
|t02_defect_skill_toggle.test.mjs|切换单个技能误伤同插件其他技能回执与在途读取|预期 1 失败（P2）|
|t03_market_ui_test.dart|市场/设置入口、状态文案、分页/返回/离线/迟到响应、1000 项与 60 秒静置、窄屏与 MCP 文案|8/8 通过|
|t04_rollback_ui_test.dart|回退确认/取消/冲突、市场升级二次确认、市场插件无回退入口|4/4 通过|
|t04_defect_git_update_test.dart|真实 MobileAdmin.updateRepository 在 Git 更新时必抛 CONFLICT（含正常对照用例）|1 预期失败（P1）+ 1 对照通过|
|t05_mcp_runtime.test.mjs|OAuth 取消/拒绝/过期/PKCE/单次回调、401 刷新边界、并发 refresh、invalid_grant、撤销、并发/超时/取消/账号切换、旧批准拒绝、脱敏|3/3 通过|
|t05_mcp_bridge.test.mjs|真实 androidMcp + 权限库：单次审批、参数/会话绑定、断开/换账号/域名/插件 URL 或 revision、401/超时安全码、句柄回收、并发会话、审计脱敏|4/4 通过|
|t06_v9_plugin_idle_test.dart|市场/已装/MCP 120 秒静置与销毁、搜索防抖取消/触发、账号轮询覆盖/销毁清理|3/3 通过|

预期红测与通过套件分开运行；红测失败是缺陷证据，不代表整个套件通过。

## 复跑命令（Windows / pwsh）

Node 测试必须从工作树根目录运行，并加载 POSIX 垫片：

~~~powershell
Set-Location D:\mbotapp-qa-v11-review
node --import file:///D:/mbotapp-qa-v11-review/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec dsh-go/tooling/bunny-reliability/v10/t01_store_lifecycle.test.mjs dsh-go/tooling/bunny-reliability/v10/t02_skills_concurrency.test.mjs dsh-go/tooling/bunny-reliability/v10/t05_mcp_runtime.test.mjs dsh-go/tooling/bunny-reliability/v10/t05_mcp_bridge.test.mjs
~~~

预期红测：

~~~powershell
node --import file:///D:/mbotapp-qa-v11-review/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec dsh-go/tooling/bunny-reliability/v10/t01b_defect_git_update_revision.test.mjs dsh-go/tooling/bunny-reliability/v10/t02_defect_skill_toggle.test.mjs
~~~

Flutter 测试需要已配置的 Flutter 3.x 环境（本机 D:\toolchains\flutter）与字体目录：

~~~powershell
$env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'
$env:FLUTTER_ROOT='D:\toolchains\flutter'
Set-Location D:\mbotapp-qa-v11-review\dsh-go\app
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ..\tooling\bunny-reliability\v10\t03_market_ui_test.dart ..\tooling\bunny-reliability\v10\t04_rollback_ui_test.dart ..\tooling\bunny-reliability\v10\t06_v9_plugin_idle_test.dart
~~~

预期失败（P1 Flutter 复现；同文件对照用例通过）：

~~~powershell
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ..\tooling\bunny-reliability\v10\t04_defect_git_update_test.dart
~~~

V9 既有回归：

~~~powershell
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_v9_idle_test.dart test/bots/bunny_v9_render_idle_test.dart
~~~

## 环境与限制

- Windows 宿主没有 WSL/Linux；Node 侧 mobile.generated.mjs 的 POSIX 路径通过 posix-path-shim.mjs 适配，不改变被测代码，Android 目标仍为 POSIX。
- Flutter 使用 --no-pub 离线依赖；生成物从固定上游快照重建且被 gitignore，不提交。
- Kotlin/JVM 独立复跑 BLOCKED：PATH 无 kotlinc，D:\android-setup\deps 缺 okhttp/okio/zxing 等依赖；现有 McpMobileTest.kt 未独立复跑，本目录仅覆盖 JS 运行时与桥接层，不把 Kotlin 测试标为已验。
- 未构建 APK、未连接 Android 设备或小米 14、未使用真实账号/OAuth 服务/付费模型；所有传输均为合成或 mock。
- 宿主帧计数、请求计数和 Widget 计时器检查不等于手机功耗；真机续航/常驻进程需按报告中小米 14 验收单人工确认。
