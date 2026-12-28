# V10 C · Bunny Android Preview 连接器与 MCP

基线 fix/v9-combined @ 791224f554525fff338b983773f8dfc81bd44954。独立分支 fix/v10-plugin-connectors，第一阶段 7a3106ba77bcc23d717a2108def901be16cf7de4。无 B 组产品改动依赖。C 的 test-bunny-mcp-chain-preview.py 已包含 B 提供的三处模拟回复修正，集成时不用再应用 B 的测试补丁。

## 从用户入口到断开

1. 插件页通过 mobile_bridge.dart 安装，包校验成功后仍要手动启用。bunny-preview.mjs 的 /plugins 请求在本机使用 mobile.generated.mjs。mcpSources 只投影启用插件声明的服务，不导入 OAuth、包内请求头、命令或 stdio。
2. mcp_page.dart 调用 BunnyMcp.settings。McpRegistry 在 Android 独立保险库按当前账号保存用户选择的端点、传输、绑定修订、代次和授权。服务登记与登录不等于操作批准。Android 路径使用原生公开客户端 PKCE，不用宿主测试的 JS 保险库。
3. 主聊或任务进入 androidMcp.turn，经本机 FD 获取目录，按账号、服务代次、插件名、服务 ID、修订、端点、传输及声明工具过滤。未用时不轮询外部服务。新旧目录响应乱序时仅允许相同快照复用，失败关闭旧工具视图。运行中的设置变化在下一次目录读取更新模型视图，不能撤回已发送给模型的描述。
4. bunny-actions 和权限库先验证用户批准，tool_search 与 mcp_invoke 各有独立目标和一次授权。bunny-tool-runtime-v2 校验会话、引用和有效期。Android 桥接另做请求 ID 防重，最多保留 4096 个有效确认，超界拒绝，过期按需清除。任务不能借主聊工具视图。设备敏感动作仍经过 DeviceApproval、权限、前台及各执行器适用的约束。MCP 原生层校验服务、账号、代次与方法，单次 MCP 授权的持久认领在 JS 权限库。
5. McpExchange 使用已登记的 HTTPS 目标，HTTP 流或 SSE，关闭自动重定向及 OkHttp 失败重试。只读发现允许原有一次受限重连，写入结果不明时不重放。取消和读取后核对句柄，关闭时移除 35 秒截止任务，结束短周期取消检测，空闲线程可退出。服务变更、账号目录切换和插件发布使旧会话失效。服务端已接收的操作无法保证撤回。
6. 匹配的 OAuth 拒绝或过期回调消耗待办，重启不恢复已拒绝状态。401 对应的令牌及代次仍相同时才标记拒绝，轮换代次并隐藏工具，避免误伤后来登录。重新授权不继承旧刷新令牌。远端撤销失败保留原有本机先清除和服务端未确认提示。

## A 组字段映射

从设置 list 取 owner 与 services，变更沿用 owner、id、generation；不要缓存 OAuth 回调或凭据。state 为新增字段，旧客户端仍可使用 enabled、requiresLogin、connected、pending、canRefresh、canRevoke。connected 表示已有有效或可刷新的登录，不代表网络探活。无登录要求的服务看 enabled。先与 mcpSources 比对插件、修订、地址、传输和 ID，不匹配优先显示“插件已变化”，提示重新绑定。sample 中标识均为合成值。

```json
{"owner":"local","services":[{"id":"demo.api","generation":"example-v2","plugin":"demo","revision":"example-r2","url":"https://example.org/mcp","transport":"streamable-http","enabled":true,"requiresLogin":true,"connected":false,"pending":false,"canRefresh":false,"canRevoke":true,"state":"authorization_rejected"}]}
```

|state|建议显示和动作|
|---|---|
|disabled|已停用，核对绑定后启用|
|configured|已配置，无需登录，等待批准发现|
|authorizing|等待浏览器回调，返回后刷新，可重新发起|
|authorization_expired、login_required、expired|待登录，重新授权|
|authorized|已授权，支持清除本机授权或按 canRevoke 撤销|
|refresh_required|需刷新，按 canRefresh 手动刷新|
|authorization_rejected|服务拒绝旧凭据，重新登录，勿自动重发操作|

原生命令失败示例 `{"mcp":{"ok":false,"error":"timeout"}}`。仅命令通道返回固定码，Flutter 设置异常仍走原有通用失败提示。未修改 UI。

|错误或标志|恢复动作|
|---|---|
|cancelled|已取消，不重放|
|connection_failed、timeout、service_unavailable|检查网络与地址，核对上次结果后再手动操作|
|auth_required|刷新登录状态，必要时重新授权|
|service_changed、stale_approval、approval_required|刷新目录，重新发起并批准|
|search_required、service_busy|重新发现，或等待本会话操作结束|
|revocationIncomplete=true|本机已清除，提示用户在服务端确认撤销|

## 验证

共同基线 Node 28 项、MCP JVM 5 项通过。先复现晚到目录覆盖、重复派发、异常响应未及时关闭、拒绝后仍有 OAuth 待办、取消读取返回正文。复查补测相同目录并发及异常正文外泄。修复后 Node 34/34，含 HTTP 流、SSE、超时、并发发现、权限撤销、同会话发现后调用、跨会话拒绝、迟到结果、模拟 OAuth 和错误脱敏。任务插件夹具核对 tools/list 和 tools/call 各一次，断开后句柄为零。

原 MCP Preview 在基线旧模拟回复处等待失败。保留原断言，换为当前 send_to_user，扩展为同一合成 Git 插件安装、升级、绑定模拟原生目录、主聊发现审批、重复提交拒绝、停用与卸载，保留日历、时钟、闹钟、位置验证。Linux Preview 通过。使用真实 JS 入口、SQLite 和模拟原生 FD，未连接真实服务。

JVM 19/19，覆盖 McpMobileTest、CalendarWindowTest、DeviceConnectorTest。真实 accounts 源码、OkHttp 拦截器、内存 Vault、虚拟时钟。MainActivity 仅替代前台字段，PublicWeb 与 publicWebClient 从同基线源码取出。验证了重启读取、账号隔离、过期、拒绝、撤销、401、取消、截止计时清理及敏感动作单次消费。无真实登录、Android 生命周期、平台 Keystore、实体传感器、网络、后台杀进程或 APK 验收。关闭浏览器但无拒绝回调时，待授权按原五分钟到期。系统级资源回收时间和真实功耗 UNKNOWN。

### 复跑

仓库根运行。准备原有模块依赖，OFFICIAL 指向 83d6ef829e74471eef2ab0adfac9fad361c71967，WEBUI 指向 78ff70e617f6a778b799f2759d4b362de9fa512f。PIN_SOURCE、SQLITE_SO、WRAPPER_CJS 为固定运行时源码、Linux SQLite 探针和 wrapper 的绝对路径。使用 Node 24、JDK 17、Kotlin、API 35。DEPS 放置原生测试脚本所用 JSON、OkHttp、Okio、JUnit、Hamcrest 及 ZXing core 3.5.3。

```bash
set -e
export OFFICIAL WEBUI
N=dsh-go/tooling/android-node-probe
(cd dsh-go/tooling/bunny-plugins && node build.mjs)
node --test "$N"/test-bunny-{mcp-android,tool-runtime-v2,tool-runtime-wiring}.mjs
tmp=$(mktemp -d)
(cd "$N" && node test-bunny-store.mjs --preview "$tmp/preview" "$PIN_SOURCE")
python3 "$N/test-bunny-mcp-chain-preview.py" "$tmp/preview" "$SQLITE_SO" "$WRAPPER_CJS"
k=dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts
t=${k/main/test}
sed '/^internal fun interface MmxTransport/d; /^internal class SearchEndpoint/,$d' "$k/../model/BunnyWeb.kt" >"$tmp/PublicWeb.kt"
printf 'package io.github.ccch1mneyyy.dsh_app\nobject MainActivity {var inForeground=true;var foregroundEpoch=0L}\n' >"$tmp/McpActivity.kt"
cp="$(dirname "$KOTLINC")/../lib/kotlin-stdlib.jar:$(echo "$DEPS"/*.jar | tr ' ' ':'):$MBOT_ANDROID_JAR"
"$KOTLINC" -J-Xmx512m -jvm-target 17 -cp "$cp" "$k"/*.kt "$tmp"/*.kt "$t"/*.kt -d "$tmp/tests.jar"
java -cp "$tmp/tests.jar:$cp" org.junit.runner.JUnitCore io.github.ccch1mneyyy.dsh_app.accounts.{McpMobileTest,CalendarWindowTest,DeviceConnectorTest}
```

### 小米 14 纯界面待测

1. 使用测试环境和合成插件，进入插件市场，安装后先检查默认关闭，再启用。连接器页应只出现支持的声明，未绑定前不能调用。
2. 选择测试服务，取消登录、返回刷新、重新授权。切换测试账号，旧服务不应继续显示或执行。无隔离测试服务时跳过网络步骤。
3. 主聊与任务分别发现和调用，检查两次批准分离。在等待审批时关闭服务、更新插件或卸载，返回旧卡不能继续。重新配置后应重新发现。
4. 测试锁屏、切后台和恢复，检查旧位置请求不能继续，日历与定位数据不进错误提示。撤销后刷新、重启确认旧授权失效。断网撤销时检查本机清除与远端未确认提示。
