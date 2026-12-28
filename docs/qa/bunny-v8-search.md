# Bunny V8 C 独立联网搜索

分支 `fix/v8-search`，共同基线 `feat/t-plugins@5b689a6d33822f68937e7d362a96e9d36371954e`。**仅宿主协议和组件验证**。未使用真实搜索服务、账号、计费模型或设备，未构建 APK。

## 主控合并

先纳入本分支，再在仓库根目录执行以下命令。共享文件的唯一交付形式是这个补丁，V7 接线已经在基线中。

```sh
git apply --check docs/qa/v8-search-wiring.patch
git apply docs/qa/v8-search-wiring.patch
```

未应用时不要发布。此时模块已存在，但缺少逐次批准续轮、配置读取及设置入口。若其他组改了同一文件，按下表保留各自逻辑，特别注意批准后只执行一次。V8 专项联测需先完成接线。

| 位置 | 责任 |
|---|---|
| tooling/android-node-probe/bunny-web-tools.mjs | 扩展同一个 web_search，按枚举和参数校验，保留 web_fetch。模型决定工具和来源，未指定仍走 MiniMax。没有关键词路由和自动后备 |
| Android model/BunnyWeb.kt、BunnySearchSettings.kt | 构造匿名请求，限制目标，清洗、去重、截断，保存本机应用级实例域名和随机版本。配置跨聊天可用，批准不可复用 |
| 接线中的 bunny-actions.mjs | 主聊、任务和任务追加进入 coordinate。接入权限卡、批准再检查、失败后屏蔽改道、事件脱敏。主聊保留 send_to_user |
| 接线中的 NativeModelBroker.kt、runtime/BotRuntimeExecution.kt | 当前有效聊天模型仍需解析。searchStatus 只读本机配置。独立请求用 backend、term 和可选 version，经 native-probe-client 和模型 FD 交给 BunnyWeb。模型不能传版本、域名、凭据或批准标记 |
| app/lib/bunny/bunny_search_settings.dart 与接线中的 bunny_home.dart、bunny_preferences.dart、MainActivity.kt | Preview 设置通过 dsh/app 的 bunnySearchHost 读取、保存、清除。AtomicFile 存在不备份目录，每次保存更新版本，无探测查询 |

## 根因与覆盖

V7 将普通关键词映射成 query。原生桥只为 query 调用 BunnyMmx.search，再由 NativeProvider.search 校验三种官方主机并 POST q。第三方聊天网关无法直接通过校验。订阅聊天、MMX 媒体 OAuth、官方搜索凭据各自独立。保留 NativeProvider.kt 原有白名单和授权逻辑，无须改变聊天凭据策略。已有百科与已知 URL 读取均不能解决一般关键词检索。

对照 [MiniMax 官方工具定义 83d6ef8](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef8/packages/agent-tools/src/shared/web-search.ts)，沿用普通调研优先搜索、引用返回链接、区分片段与已读页面。移动端未移植全部垂类、分页与时效筛选。独立来源为移动端扩展。

| 来源 | 实际覆盖及边界 |
|---|---|
| [SearXNG](https://docs.searxng.org/dev/search_api.html) | 自备或获准使用的公网 HTTPS 域名，固定 GET /search，参数 q、categories=general、format=json。未内置第三方实例。许多实例禁用 JSON 返回 403，条款、速率、可达性和上游覆盖由运营方决定。用户需确认自动查询许可，运营方可见 IP 和查询，可能再发往多个引擎。无登录、定制路径、端口、代理或 Cookie 支持 |
| [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | 公共匿名 REST，api.crossref.org/works，query.bibliographic、rows=10、select 限定书目字段。跨出版方 DOI 文献，摘要栏为期刊和出版方，链接到 doi.org，日期按可得精度。无全文或通用新闻覆盖。公共池按服务当期限流和并发策略执行，不保证可用性，保留归属链接，不批量搬运摘要 |
| 维基、MiniMax、web_fetch | 中英文维基仅百科。MiniMax 仍需有效官方搜索凭据及额度。web_fetch 只读指定公开 HTTPS 页面，最多四跳同域重定向，不打开 WebView |

没有核实到可供应用默认长期使用、无需 Key 且具备明确自动化许可与可用性保障的公共全网实例。未配置后端时可主动选择 Crossref 或百科。模型若未指定来源且官方不可用，该轮报告失败，用户可在新请求中明确选择其他来源。未测实际模型选源准确率。

## 边界与故障

- 第三方来源在默认、自动、完全允许三种模式均逐次确认。问题包含服务、真实域名、范围和原查询。拒绝会被任务卡 500 字符上限截断或被预览格式化隐藏的请求。最长查询 450 个 UTF-16 单元，含长域名时可用长度更低。
- 权限存储绑定 requestId、消息、来源会话、动作、参数摘要、到期时间、targetVersion。固定服务按域名和协议版本计算摘要。实例配置保存时换版，批准前后及原生构造、网络发送前再次检查。历史授权不能跨版继续，已发出的请求不能撤回。
- 仅公开 DNS 地址，OkHttp 对连接时的全部解析结果检查，拒绝回环、私网、混合地址。独立请求无聊天密钥、Cookie 或认证头。搜索禁重定向、自动重连和 503 Retry-After 重发，限制 HTTP/1.1 避免跨主机连接合并重试。网络不支持该协议或仅内网实例会失败。原生调用上限 30 秒，宿主更短期限可先取消。响应最多 2 MiB，最多查看 50 条并返回 10 条，标题 300、摘要 800、日期 64。结果标记 untrusted，链接不自动打开。
- search_unconfigured、search_config_changed、search_preview_invalid、permission_denied、permission_expired、queue_expired、provider_rejected、provider_rate_limit、provider_timeout、provider_network 和 no_results 分开处理。未知服务错误只返回封闭错误码。拒绝或失败后同轮不允许再发外部工具，不代表远端必然未计费。用户手动新一轮可重新选择。未修改浏览器和调度器。
- 工具事件及持久批准回执去掉搜索参数和结果正文。原始查询为审批展示和校验保存在本地业务记录中，引用会随结果回到当前聊天模型。诊断不添加查询、URL、密钥或错误原文。第三方自身的日志不由应用控制。

## 证据与矩阵

下表每行适用主聊、任务与追加引导。登录状态用模拟 provider 标识区分，Node 不读取真实账号。Key 列表示模拟宿主能否提供有效官方搜索凭据，包含模型自身可用的官方 Key。订阅本身不算搜索凭据。

| 聊天和登录情景 | 官方搜索凭据 | Crossref 或已配置 SearXNG 批准 / 拒绝 | MiniMax 默认模式批准 / 拒绝 |
|---|---|---|---|
| 第三方，未登录 | 无 / 有 | 1 / 0 | 无时 0，有时 1 / 拒绝 0 |
| 第三方，模拟已登录 | 无 / 有 | 1 / 0 | 同上 |
| 订阅聊天，模拟已登录 | 无 / 有 | 1 / 0 | 同上 |
| 官方聊天配置 | 无 / 有 | 1 / 0 | 同上 |

- Node 独立来源按 3 条路径 × 3 种模式 × 2 来源 × 4 聊天标识 × 2 凭据状态 × 2 决定，共 288 组。MiniMax 单独测主聊和任务默认模式 32 组，未单测官方追加。均为本地模拟，计数不含模型回合及本地状态读取。批准前 0，拒绝或版本变化 0，成功 1。超时、断网、限流、拒绝服务后尝试改道仍只有 1 次，无浏览器命令。SQLite 内存库验证过期、跨会话、摘要、版本及重放。另测主聊 send_to_user 正常收尾。
- JVM 使用真实本地回环 NativeModelBroker 和模拟 ProviderCall。三类模拟聊天配置各搭配两种搜索配置，实际构造 api.crossref.org 与 search.example.org 各 6 次，均无 Authorization 和 Cookie，未选择官方搜索凭据。第三方无官方配置尝试默认搜索被拦截，配置后 api.minimax.io 1 次。未向这些域名实际发包。Node 和 JVM 为分层验证，未贯通 Android 隔离进程。
- 先写测试时 Node 新增 18 项全部失败。接线后在临时副本应用补丁，初次遗漏 bunny-ubuntu 工具模块，补齐基线依赖后最终 Node 72/72，含 V8 专项 24 项。JVM 13/13。Flutter 在拆分接线前 18/18，模拟 MethodChannel。Dart analyze 无错误或警告，3 条 material.dart 弃用提示。未编译完整 MainActivity、BotRuntimeExecution，未验证 Android 持久化、真实 DNS、弱网和 TLS。

### 复跑

需现有运行时依赖及生成的插件目录。Node 24.22.3，Flutter 3.50.3。JVM 使用 Kotlin 2.2.21 的 K2JVMCompiler 编译 model 及依赖的 isolation 源码与两个测试，Java 21、Android-all 15、OkHttp 4.12、JUnit 4.13.2，未跑完整 Gradle。交付包包含对应编译命令。

```bash
(cd dsh-go/tooling/android-node-probe &&
 node --test --test-concurrency=2 test-bunny-{search-v8,web-v7,tools,permission,permission-decisions,dispatch-browser,browser,browser-v4}.mjs ../../runtime/minimax-bot-host/native-probe-client.test.mjs)
(cd dsh-go/app &&
 flutter test --no-pub -r expanded --concurrency=2 test/bots/bunny_{search_settings,settings,permission_panel}_test.dart &&
 dart analyze lib/bunny/bunny_{home,preferences,search_settings}.dart test/bots/bunny_search_settings_test.dart)
```

## 小米 14 纯界面待验

1. 使用主控合入补丁后的 Preview。选可用第三方聊天配置，退出 MiniMax，不配置 MMX。先关闭内置浏览器。
2. 设置进入联网搜索，尝试路径、IP、localhost，应拒绝。保存有权使用且已开启 JSON 的公网域名，重开页面核对。保存不应发出测试查询。
3. 主聊明确指定 SearXNG 查公开资料，核对域名、范围和原词。拒绝后确认无浏览器和其他服务弹卡。新请求批准，检查标题、可点击出处、摘要和可得日期。分别在三种模式复验。
4. 在已有任务追加 Crossref 学术检索，检查书目信息与 DOI。待批准时改存实例后批准旧的 SearXNG 卡，应停止。另测卡片过期、手动停止和断网后恢复，不应自动换站。
5. 清除设置，SearXNG 应明确未配置。指定已知公开 HTTPS 地址用 web_fetch，检查与配置无关。重开浏览器开关，复验失败不会拉起浏览器。用无敏感内容的独特测试词检查导出的诊断无原词、完整地址或密钥。界面不能证明实际外发次数，仍需获授权的服务端记录核对。
