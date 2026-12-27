# Bunny V7 联网与内置浏览器

开发分支 `fix/v7-web-browser`，基线 `feat/t-plugins@767cf15d10f5cc0d28dc2db4725f93945760574a`。全部证据来自宿主和合成输入。Android 实机表现、服务覆盖及账号权益均为 UNKNOWN。

## 工具链和身份边界

1. `dsh-go/tooling/android-node-probe/bunny-actions.mjs` 注册 Web 工具，主聊与任务共用工具说明和权限检查。追加引导由任务轮的 steer 处理。普通调研优先搜索，已知地址优先抓取，交互才进浏览器。无自然语言路由。关闭浏览器只移除对应能力。子助手仍需父级 Web grant。
2. `bunny-web-tools.mjs` 校验参数，`dsh-go/runtime/minimax-bot-host/native-probe-client.mjs` 通过模型 FD 传 providerId、modelId、web。Android `runtime/BotRuntimeExecution.kt` 在 Preview 注入 BunnyWeb。`model/NativeModelBroker.kt` 的 online 分支先校验当前聊天配置，再仅为含 query 的请求执行 searchProvider。无可用聊天配置仍会失败。公开读取不需要 MiniMax 模型 ID、MMX、Ubuntu 或 WebView。
3. `bot/BunnyMmx.kt#search` 仅在选中普通 Key 配置时替换当前 provider。`model/NativeProvider.kt#search` 只向 api.minimax.io、api.minimaxi.com、api.minimax.cn 的 /v1/coding_plan/search POST q，Bearer 由宿主添加。没有凭据跨域转发。

| 配置 | 默认关键词搜索 | 公开 URL 与百科 |
|---|---|---|
| 官方 Key | 白名单主机可以生成请求，服务端仍可能拒绝、限流或无额度 | 匿名 GET |
| 订阅聊天 agent.minimax.cn | 该端点不在搜索白名单，另选有效 Key 才能走官方通道 | 匿名 GET |
| MMX OAuth | mmx- 选择回退当前聊天 provider，未使用媒体 OAuth 令牌作为搜索凭据 | 匿名 GET |
| 第三方聊天 | 不向第三方或官方转发第三方 Key，需另选官方 Key 或批准百科 | 匿名 GET |

`model/BunnyWeb.kt` 的网页读取仅接受公开 HTTPS，系统 DNS 所有答案均须合规，拒绝代理、私网、凭据和异常编码。只有无头匿名 GET 能跟随最多四次同主机 HTTPS 跳转，每跳重建请求并检查循环，返回最终来源。30 秒 OkHttp 总截止时间，外层取消可更早结束。正文上限 2 MiB，提取最多 32000 字符。官方 POST 和百科接口不自动跟随跳转。非 UTF-8 抓取、依赖脚本页面和跨站跳转仍有限制。

## 权限接线

共享入口保持原样。接口和联测见 [v7-web-c-wiring.patch](v7-web-c-wiring.patch)。在相同基线先执行 `git apply --check docs/qa/v7-web-c-wiring.patch`，由入口维护者单独合入。合入前旧目录仅发布 MiniMax，未经确认的百科请求返回 consent_required。补丁启用以下行为。

- web_search.provider 省略或 minimax 时走现有服务。wikipedia_zh / wikipedia_en 只搜索对应语种百科，不能用于声称覆盖全网、近期新闻或完整价格。没有验证可匿名商用且有全网覆盖的通用服务。无自动转发或失败切站。
- consentWebTools 公布固定枚举。webSearchQuestion 在审批前显示第三方域名、覆盖范围和原查询。所有模式都需确认，沿用 requestId、有效期、原始参数与 digest 绑定。只有审批续轮可传 webResult 第六参数，工具 JSON 无权赋予许可。嵌套工具没有该许可时拒绝。此授权依赖可信的运行时协调器，原生层另校验请求形状和固定目标，未独立签发百科审批令牌。
- 返回来源、文章链接和不可信摘要。用户拒绝不得转浏览器，直接搜索或读取失败时阻断本轮浏览器回退。保留超时、配额、限流、过载等分类。工具执行失败不代表网页无结果。
- 公开接口 [MediaWiki REST search/page](https://www.mediawiki.org/wiki/API:REST_API/Reference#Search_pages)，使用标识性 User-Agent，最多十条。遵循 [API 使用规范](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines)、[UA 政策](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy) 和[内容许可](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use)。注明 Wikipedia 及原文链接，再发布需核对条目署名与 CC BY-SA 等要求。上线前核对联系方式、网络可达性和最新条款。未请求真实服务。

## 浏览器与站点调查

参考 MiniMax Code `83d6ef829e74471eef2ab0adfac9fad361c71967` 的 `packages/browser-core/src/browser-core.ts`（navigate、close_tab、未提交导航）与 `packages/agent-tools/src/desktop/local-webfetch.ts`（正文截断）。未改移动端 pin。

- 聊天卡接管后全屏输入地址，裸域名补 HTTPS，键盘前往。browserNavigate / browserStopLoading 校验前台、设置、任务、实例和手动控制。跨域手动输入换页并重置同站历史。停止加载可重试。关闭只清理页面与租约，停止任务仍需单独确认。模型 close 归一到 close_tab。
- `BrowserPage.kt` 使用实际 WebView UA，启用宽视口与概览。百度旧版可能与移动 UA、无脚本或直连响应有关。B 站可能只返回脚本外壳，脚本、跨站资源、媒体、表单和 DOM storage 仍受限。JS 仅用于宿主 DOM 操作。政府站需分辨 DNS、直连、TLS、HTTP、重定向或资源限制。均未复现具体站点，不能归因为风控。
- 针对标题与正文错配，新导航清除上次提交地址并隔离文档，旧页面的渲染进程和加载回调不能改写新状态。提交、执行前、DOM 内和完成回调比对最终地址与代次。接管撤销票据，受保护页交人，交还必须重新 inspect。后台取消活动操作、暂停 WebView，沿用 120 秒超时回收。无新增轮询。
- 自建几何动画课在生产 CSP 下通过链接选章，遇密码框停止。测试驱动代替人点击模拟交还链接，模型重新读取，利用原生 disclosure 播放和暂停 CSS 动画，并检查真实动画状态和可见文字。没有输入凭据、记录进度或开放站点脚本。真实账号登录、验证码、付费和视频流未验证，当前匿名浏览器无法承诺完成这些流程。

## 验证矩阵与复现

| 范围 | 证据 |
|---|---|
| Kotlin / JVM | 扩展 test-native-model-broker.sh 的临时宿主编译，加入 Browser*.kt、BunnyBrowser.kt、PhoneSafety.kt、四个 Browser 测试类、API 35 及 Flutter embedding 89c39edf。JUnit 150 通过，配套 Node 64 通过。覆盖匿名逐跳、响应大小、账号主机、错误分类、超时、切任务、过期授权、100 次接管交还与释放。 |
| Node 24 | 在 android-node-probe 运行 node --test test-bunny-{browser*,dispatch-browser,permission*,web-v7,tools}.mjs，45 通过。依赖复用本机 re2js 和已生成的插件模块。 |
| C 补丁副本 | 应用补丁后 node test-bunny-tools.mjs 通过，主聊和任务三种权限模式的允许与拒绝，限流后模型尝试打开浏览器被阻断。 |
| Flutter | 在 app 下 dart analyze lib/bunny/bunny_browser.dart test/bots/bunny_browser_test.dart 无问题，flutter test --no-pub test/bots/bunny_browser_test.dart 14 通过，包括地址输入中换实例、停止加载不调用任务端点、迟到事件。 |
| Chromium | python3 test-bunny-browser-dom.py，16 组通过，含不可达资源、旧引用、受保护页、课程和错误 URL。 |
| Linux Preview | test-bunny-store.mjs --preview 构建宿主 fixture，复用本地 SQLite FD addon 与 wrapper，test-bunny-main-browser-preview.py、test-bunny-dispatch-browser-preview.py 两条通过。模型与浏览器均模拟。 |

真机待测步骤：在已配置的第三方聊天模型关闭浏览器后尝试公开 URL 和关键词；接线后拒绝或允许百科，检查第三方披露。用公开站点在卡片接管，连续切换域名、前进后退、断网、停止加载、重试、关闭再开，确认旧卡不复活。审批期间撤销权限、切任务、切后台超过两分钟后返回，确认无越权、无残留页面。百度、B 站和政府站逐项记录错误分类和页面代次，不采集私有 URL 或正文。功耗、真实 TLS/DNS、WebView 崩溃恢复、真实权益及可用性均待实测。

宿主环境差异：Flutter 离线依赖解析使用了缓存的 test_api 0.7.12（仓库锁定 0.7.14）。已还原自动生成的本地化文件及 lockfile，没有更换仓库依赖。锁定版本下的 Flutter 回归仍待 CI。
