# Bunny Android 插件兼容模块

## 当前 Android Preview 能力

独立技能需要有效的 YAML name 和 description。启用后模型须先单独调用 skill。读取成功的记录按会话隔离，参考文件和脚本均检查该记录。脚本须经 Ubuntu 执行审批。包内命令 Hooks 与 stdio 禁用。远程 MCP 支持 HTTPS 上的 HTTP 流和 SSE，拒绝插件自带静态请求头。插件启用后还需到连接器单独配置服务及所需的 OAuth。Android 主进程持有账号授权，工具调用另行审批。更改版本或停用后，旧绑定不能继续调用。显式空工具列表禁止全部工具。

下方旧版独立模块的接口及网络约束仅用于历史对照。

## 当前 Preview 构建入口

在生成 Preview 之前，按下方构建说明设置 OFFICIAL 和 WEBUI 两个固定版本的干净检出。若使用稀疏检出，OFFICIAL 还须包含 packages/local-runtime/assets/skills/code-review/SKILL.md 和 packages/shared/src/local-runtime-managed-skills.ts。运行以下命令。

```sh
cd dsh-go/tooling/bunny-plugins
npm ci --ignore-scripts
npm run build
node --test mobile.test.mjs
```

移动专项测试还需要 mobile-runtime-bundle 依赖。保留本地生成的 mobile.generated.mjs 与 mobile-notices.generated.txt，随后重建 Preview、产品 staging 和 APK。每次更改插件实现都要重新生成。隔离 Node 仅载入移动入口。账号令牌由 Android Main 管理，用于中国区单账号插件下载，不用于推理。不要再次应用旧模块补丁或 MMX 策略补丁。

## 旧版独立模块说明（以下为合并前记录）

目标为 Wzdhehe/minimax-bot-android 的 feat/t-plugins，开工基线为 `018e95946d3f4de83101becc50b0d8be2a009d09`。只新增独立文件。主线负责入口、跨进程通信、网络代理和审批界面。没有注册主聊或任务入口。

## 合并

解压后在包目录执行 `sha256sum -c SHA256SUMS`。设置 PATCH_DIR 为绝对解压路径，在干净的主线工作树中运行以下命令。

```sh
git merge-base --is-ancestor 018e95946d3f4de83101becc50b0d8be2a009d09 HEAD &&
git apply --check "$PATCH_DIR/bunny-plugins.patch" &&
git apply --index "$PATCH_DIR/bunny-plugins.patch" &&
git diff --cached --check
```

## 构建与上游

使用 Node 24，准备无修改的 MiniMax-AI/minimax-code Git 检出目录。上游 MIT 许可见 LICENSE-MiniMax，发布时随附该许可和依赖许可。官方源代码在构建机解析，运行时无需下载代码。不要将 OFFICIAL 指向用户插件。

```sh
cd dsh-go/tooling/bunny-plugins
export OFFICIAL=/absolute/path/to/minimax-code
export WEBUI=/absolute/path/to/mcode-webui/minimax-code
git -C "$OFFICIAL" rev-parse HEAD
# 83d6ef829e74471eef2ab0adfac9fad361c71967
npm ci --ignore-scripts
npm run build
npm test
TEST_BUNDLE=1 npm test
```

把生成的 bunny-plugins.generated.mjs 作为受信任的运行时资源随独立 UID Node 分发。只加载该固定资源。禁止从安装 ZIP import、require、执行命令或安装依赖。持有凭据的宿主只做受限代理。构建产物不进版本库。

直接复用的官方源码位于 packages 下。

- local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts 读取 .minimax-plugin/plugin.json，以 LOCAL_MINIMAX 身份校验 V1、语义版本、引用、能力、Host Binding 和诊断。由其调用 skill/reader.ts 和 mcp/config.ts。用户本地 ZIP 不享受官方来源权限。
- agent-modules/skills/src/registry.ts、agent-extension/src/skills.ts 和 shared/src/plugin-skill-name.ts 负责发现、目录渲染和 plugin:skill 名称。插件仅公开 manifest 声明的 skills/名称/SKILL.md。独立目录使用官方 SkillRegistry 优先级。初始化会解析并缓存文件，按需向模型注入正文。未实现独立技能资源目录挂载。
- agent-modules/mcp/src/runtime/name-registry.ts 负责持久分配 mcp__服务器__工具，按来源、插件、服务器和原始工具名路由。参考 local-runtime-v2/src/service/plugin-system/mcp/runtime.ts 的注册流程。配置有 tools 时额外取声明与发现的交集。
- agent-runtime/src/types.ts 和 agent-core/src/tools/define.ts 定义 AgentExtension、系统提示贡献和 RuntimeTool。插件提供的数据不获得 JS 执行权。

## 主线接线

```js
import {openPlugins, pluginExtension} from './bunny-plugins.generated.mjs';
const manager = await openPlugins(privateStore, {
  skillRoots: trustedSkillDirectories, configuredServers: reservedServerNames,
  approve: showNativeApproval, request: restrictedStreamingFetch
});
// 每轮创建一个新的组装作用域。按产品策略选择可见会话。
pluginExtension(manager).init(turnScope);
// 宿主退出时 await manager.close()
```

- 每个私有目录只能创建一个 manager。目录须隔离于模型工作区和插件内容。仅指定用户授权的独立 Skills 父目录，变更后 await manager.refreshSkills()。主线已有 skill 工具时合并名称路由，避免重复注册。插件启停后重建下一轮作用域，旧快照的执行权限被撤销。原有上下文中已读的文字无法撤回。
- 原生 Extension 接口由 turnScope.contributeSystemPrompt(fn) 与 registerTool({def,impl,source}) 接收。impl.execute(ctx,args,signal) 返回 ToolResult。若 Bunny 使用轻量适配器，改用 registerPlugins(manager,scope)，工具为 {name,description,parameters,execute(args,signal,{sessionId,turnId})}。两种方式只选一种。不允许模型访问管理接口。工具输出和技能内容按外部不可信数据处理。
- Flutter 页面位于 app/lib/bunny/plugin_compat/plugins_page.dart。主线实现 PluginAdmin 后用 MaterialPageRoute 打开 BunnyPluginsPage(admin: bridge)。list 返回 manager.list() 的 JSON 列表。pickAndInstall 用系统文件选择器取得 ZIP，取消直接返回，限制 8 MiB，通过可信通道把 Uint8Array 传给 manager.install。支持根目录和单层包装目录，最多 512 项，单文件 4 MiB，解压总量 16 MiB。不允许路径逃逸、链接和重名。安装后停用，同名安装拒绝。enable(name,bool)、uninstall(name)、connect(name,server) 调用同名方法。停用或卸载会断开连接，重启不会自动联网。可单独调用 disconnect(name,server)。
- approve(card,signal) 必须展示并绑定 id、plugin、version、server、endpoint、action。call 还须绑定 tool、arguments 和会话标识。每次返回 {id,allow:true} 才允许，原生侧须绑定真实会话、一次性消费和超时撤销。禁止依赖模型陈述授权。不得将审批内容写入日志。
- request(url,init) 返回 WHATWG Response，必须支持持续 SSE、AbortSignal、限流和响应字节上限。主线代理必须执行独立网络策略、域名与解析地址校验、阻止本地和私网访问、不跟随重定向、不附带宿主 Cookie、密钥或环境变量。不要直接传全局 fetch。未接代理则拒绝连接。支持 HTTPS 上的 streamable-http/http 和 SSE，仅允许同源 SSE 消息端点。暂不接受配置 URL 查询参数、内嵌认证和自定义 headers，不实现 OAuth。安全失败时直接拒绝。
- stdio、命令 Hooks、包内脚本、第三方 JS Extensions、Agents、Apps、MiniApp 和宿主绑定不执行。系统保护能力不因插件声明获得授权。独立执行环境完成前保持这些限制。暂不支持其他厂商的兼容 manifest 或在线商店。

## 市场和账号增量（待主线接入）

WEBUI 取 mcode-webui/minimax-code 的 78ff70e617f6a778b799f2759d4b362de9fa512f。与官方检出分别准备，根 MIT 许可相同。插件进程只接收 bunny-plugins.generated.mjs。账号入口 bunny-account.generated.mjs 必须运行在只加载受信代码的独立账号服务中，禁止导出任意函数调用、文件访问或执行用户代码。不要把生成物加入 Git。

- 设置页分别打开 ModelSourcesPage 和 AccountUsagePage。自定义厂商通过 customProviders 返回现有 MbotProviderSettingsPage，订阅模型通过 subscriptionModels 绑定官方模型目录。模型请求按发起时账号分流。禁止向自定义厂商转发登录令牌，不改变 MMX 或 ASR Key。
- 账号服务调用 openAccounts(root, optionsFor)。按随机 profile ID 注入独立的 Keystore 支持的 CredentialStore、受限 fetchImpl、region、appVersion、allowedOrigins 和 openVerification。后者用系统浏览器打开经过核验的 HTTPS 地址并显示用户码。OAuth 核心还在 dataDir 写状态与刷新日志，使用私有、禁止备份、与插件隔离的目录。接入前确认服务端对客户端的授权及实际支持范围。
- BunnyAccount 只桥接 login(alias?)、cancel、status、select(id)、logout、checkIn、usage。别名不表示服务端身份。切换只改变当前选择，退出只撤销当前账号。切换后清空缓存页面并按当前账号重新查询。签到仅在用户主动确认时执行。不得把账号对象或凭据暴露给插件。用量是 MiniMax 积分和订阅额度，不含第三方模型。
- BunnyMarketPage 用 MarketAdmin 对接 manager.market.catalog()、detail(name)、install(name,version) 和本地管理接口。openPlugins 的 host.market 由主线提供 listMarketplace、getMarketplace（WebUI PluginRegistryClient 的规范化响应）和 downloadAuthorized({name,version})。授权、账号校验和下载均在可信侧完成，仅返回 {bytes,expiresAtMs,package:{name,version,archiveSha256,contentDigest}}。授权必须绑定当前账号、用户确认的插件和版本，切换时作废。安装与更新在本机进行，不同步云端安装记录。已有同名本地包不会被覆盖。用户更新后需要重新启用。
- 当前覆盖发现、搜索、标签、详情、安装与更新。尚未覆盖 WebUI 的全部 51 项操作、跨仓库市场索引、连接器、桌面 MiniApp 和其他 Git 托管平台。新增 Flutter 页面文案为中文。

## 订阅模型自动切换

在可信账号服务内部使用 manager.runSubscription。只允许设置 UI 调用 configureRouting(enabled, order)。order 为含当前账号的已授权账号 ID 数组，保存到各自账号存储根的 profiles.json。默认关闭，新增账号不会自动加入已保存的名单。主线实现 BunnyAccount.configureRouting 后，ModelSourcesPage 会显示开关入口、备用账号勾选与拖动排序。选中的当前账号优先，手动选择名单外账号将暂停自动切换。

仅在用户允许上下文发送到所选备用账号、服务商允许且备选账号具备相同模型权限时使用。请勿将 runSubscription、attempt 或凭据桥暴露给插件、模型或 Flutter。示意接线如下。

```js
const answer = await manager.runSubscription({
  model: modelId, signal,
  eligible: (id, model, signal) => broker.canUseAccountModel(id, model, signal),
  attempt: async ({id, model, signal, commit}) => {
    // 一次模型请求。首个输出、工具调用或其他可见副作用发生前同步调用 commit。
    const reply = await broker.completeOne({id, model, signal, requestSnapshot, beforeOutput:commit});
    if (reply.rejectedBeforeGeneration)
      throw new SubscriptionRejected(reply.businessCode, reply.resetAtMs);
    return reply;
  }
});
```

broker 为主线注入的可信账号模型传输。只认服务端明确拒绝且未开始生成的数值业务码，按官方 llm-error-classifier.ts 处理 1400010161、50110、2056、2067、42212。鉴权错误、限流、超时及未知错误交还主线原有处理。流式传输须等到本次请求终止，禁止把整个工具循环放入 attempt。取消和改选账号后不得继续尝试备用账号。

每次请求每个账号最多一次。按账号和模型在内存记录不可用期限，优先使用服务端重置时间，未提供时等待 60 秒，下次请求再试，重启或切换配置后重置。成功返回 result、profileId 和 switched，主线据此标明实际计费账号。所有候选不可用时捕获 SUBSCRIPTION_PAUSED，保留任务检查点，显示 retryAtMs 和手动继续入口。不要定时重发。查询余额、签到及自定义厂商均不走自动切换。

## 侧栏插件市场与媒体凭据

主线在左侧抽屉挂 MarketDrawerEntry，回调先关闭抽屉再打开 BunnyMarketPage。设置不重复挂市场。Skills 默认展示已安装插件声明的技能，skills 与 connectors 可注入完整页面，连接器未接服务时给出不可用提示。Phone Use 仍由原生设置管理。

MMX CLI 和语音识别页共用 MediaSourceSelector，调用 setMediaSource('account' 或 'custom')。首次使用保留已有自定义 Key，否则默认账号。原生代理每次调用 mediaAccess('mmx' 或 'asr',broker)，只将 source、available、reason 投影至 Flutter。无权限时禁用对应按钮和工具。审批通过后在可信进程用同一对象 dispatch(payload)，不要把对象暴露给模型。broker 实现 hasCustomKey、supportsAccount(id,kind)、custom(kind,payload)、account(id,kind,payload)。账号模式必须使用服务允许的官方认证通道，未验证支持时返回 false，不将 OAuth 凭据当成开放平台 Key。账号切换后重新获取授权，不能自动改用其他凭据。MMX 的用户确认规则见下节。此模块未修改主线共享入口。

## MMX 会话权限接线

合入独立模块后，在仓库根目录检查并应用可选接线补丁。共享入口由主线维护者合并。此补丁不修改账号、密钥和 Phone Use 策略。

```sh
git apply --check dsh-go/tooling/bunny-plugins/wiring/mmx-policy.patch
git apply dsh-go/tooling/bunny-plugins/wiring/mmx-policy.patch
```

| 权限 | 生图、语音合成 | 视频生成 | 识图、语音转写 |
|---|---|---|---|
| 询问 | 确认 | 确认 | 确认后选文件 |
| 自动 | 直接调用 | 确认 | 确认后选文件 |
| 完全访问 | 直接调用 | 直接调用 | 直接选文件 |

用户取消选择即拒绝。媒体操作可能计费。Flutter 仅处理当前前台页面上可交互的结构化 MMX 请求，按卡片所在页面当前权限设置判断。宿主仍签发一次性请求，原生仍校验请求 ID 与内容，宿主仍校验过期时间及执行状态。不能直接删掉宿主的 MMX gate，直接执行路径会返回 invalid_request。缺少模式、未知命令或格式不符时回到已有人工审批流程。

页面未挂载、退至后台或列表尚未构建卡片时，自动处理可能等待前台显示。仍会生成底层审批记录，系统通知及历史记录沿用主线行为。跨页面重复请求按 ID 去重，选文件串行执行。自动处理失败后不自动重试。当前接线依赖主线 BunnyMmx.approve 和已有供应商可用性检查，登录账号代理的接入单独进行。

## 公开 Git 仓库导入

参考官方 [GitHub 来源解析](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/plugin-system/plugin/import/github-source.ts)。Flutter 设置页独立 HTTPS 客户端只读 api.github.com、codeload.github.com 和 gitlab.com 的仓库 API，不携带账号凭据，不跟随重定向。支持仓库首页、.git 和 /tree/单段分支或提交/子目录。GitLab 支持嵌套群组和 /-/tree/。默认 HEAD 先解析至完整提交号，预览和安装复用同一快照并比对所选内容摘要。

- 整库 ZIP 至多 8 MiB、512 项、解压总量 16 MiB、单文件 4 MiB。目录、文件类型、大小、CRC 沿用本地包检查。插件识别 .minimax-plugin/plugin.json 与根 plugin.json，分别交给官方 MiniMax 和 Agent Plugins 1.0 读取器。无版本的 Agent 包本地记为 0.0.0。独立技能只读不超过 128 KiB 的 SKILL.md。
- 市场优先读取 .minimax-plugin/marketplace.json，使用构建期预编译的官方 schemas/plugins/marketplace-v1.schema.json 验证。目录对应 plugins/<name>，清单名称须匹配，未列出的包不展示。保留分发平台提示，第三方不可强制安装或锁定卸载。无索引时扫描包目录。最多保存 32 个公开来源。移除来源保留已安装插件。
- 新导入的 Git 插件记录仓库、引用、目录与完整提交。点“从原仓库检查更新”，确认能力变化后按同一份 ZIP 安装，版本必须递增。确认绑定旧包修订与新提交，变更后默认停用。旧版缺来源的本地包仍手选 ZIP。独立技能仅导入普通 SKILL.md，无关符号链接不读取，链接型技能及含链接的插件包拒绝。
- Android 日历连接器位于连接器页，仅在 Bunny 变体声明 READ_CALENDAR。系统授权后用户仍须手动打开当前账号的开关。主聊和任务会话每次调用 android_calendar_list 都需审批。日期为当地自然日，起日包含、止日不含，限七天与 25 条。全天事件按 Android 的 UTC 日期处理。只向所选模型发送标题、时段及全天标记。关闭后旧审批失效，系统权限可在 Android 设置撤回。
- MCP 仍使用用户配置的公共客户端与端点，凭据保存在 Android Keystore 保护的本机独立保险库。服务端撤销失败时先清除本机授权，页面提示用户在服务端核查。没有刷新令牌且访问已过期时允许重新登录。

### 本机时钟与附近推荐

在插件市场的连接器页按账号启用。主聊和任务会话每次调用都需单独确认，完全访问也保留审批。时钟和位置都要求 Bunny 在前台且设备已解锁。

- android_clock_read 只返回本地时间、时区和下一次系统闹钟时间。android_alarm_set 接受本地日期时间 at（YYYY-MM-DDTHH:mm）和 label（可为空字符串）。确认后通过 ACTION_SET_ALARM 交给系统时钟。仅支持下一次出现的时分，拒绝过去时间、跳日和夏令时歧义。系统可能直接创建或展示编辑页，返回 opened_clock_not_verified 仅表示已发出请求，不自动重试。
- android_location_get 仅向开启连接器且有系统位置权限的主聊、任务根会话开放。mode 默认 area，只返回城市、区县与测量时间。系统地理编码使用两位小数坐标，最多等待约两秒，失败不返回坐标。approximate 返回两位小数坐标，precise 仅在系统授权精确位置时提供。坐标模式会将数据发给当前模型，后续联网工具仍受原有策略控制。未申请后台权限。每次调用后等待新测量，最多约 12 秒。系统可能限制大致位置更新频率，超时请提供地标。
- 每张本机卡由 Flutter 通过设置通道注册一次，原生侧比较问题原文、操作、版本、账号、连接器代次、时区、会话、供应商、模型和参数。版本采用各 UTF-8 字段以 NUL 分隔的 SHA-256。任务卡只额外公开 deviceVersion。失效、切后台或超时后请重新发起定位。进程重启不恢复原生授权。
- 同会话再次获准读时钟时，lastHandoffEvidence 可反映最近一次交接时间是否与下个闹钟吻合。即便匹配也无法确认新建或保存。已存在更早的闹钟会影响核对。系统时钟仍是最终依据。
