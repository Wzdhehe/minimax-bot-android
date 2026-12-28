# 官方插件实现对照报告（固定官方 × Android V10）

> **本轮只完成 V10 基线（`fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`）与固定官方实现的对照。尚未收到主控 V11 集成 SHA，未验证 V11，不得把本报告当作 V11 验收。** 只研究，不实现产品功能。

## 1. 范围与证据口径

- 官方固定版：`MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`（0.8.5）；WebUI 固定版：`mcode-webui/minimax-code @ 78ff70e617f6a778b799f2759d4b362de9fa512f`。2026-12-28T17:30:32+08:00 仅用 `git ls-remote` 观测到官方 HEAD/main 未变、WebUI HEAD/main 已到 `940b39322e863f9d22433410a97dd24adbe1d5e1`；未拉取/对比最新版，固定构建仍用上述 SHA。
- 引用约定：`official/...` 为固定官方检出内路径；`dsh-go/...` 为 Android 基线工作树内路径；`<tmp>` 为独立临时目录。
- **动态**：运行合成账号/本地模拟传输/临时目录/假模型得到的证据（三个探针共 29 个检查阶段/用例；不含真实设备、真实账号、网络或生产服务）。
- **静态**：阅读固定源码与基线源码得到的结论，未在官方桌面运行时或 Android APK 上执行。
- 探针与原始日志未提交；日志位于本轮独立临时目录，关键输出和复现命令汇总在 [evidence.md](evidence.md)。Windows 宿主上的原始生成物测试受 memfs POSIX 路径与 win32 `path.sep` 影响；宿主兼容副本只用于逻辑复跑并已明确标注，不替代 POSIX/Android 原始字节验证。

## 2. Android V10：从用户安装到模型收到结果

### 2.1 安装 → 运行时 → 模型的调用图

```text
[用户界面]
  bunny_preferences.dart:403-411（设置入口）
  bunny_home.dart:2193-2195（插件页入口）、2149-2150（任务调用上下文）
        │  admin.request(op,...)
        ▼
  mobile_bridge.dart:22-26 ──► bunny-preview.mjs:1854-1871 (/plugins)
        │                           │
        │ 市场下载（可选）            │ install / enable / rollback / mcpSources / mcp / repository
        │ AccountBroker.kt:177-196    │
        │  ──► {bytes,expires,sha,   │
        │       digest}              │
        │ 本地 ZIP / Git             │
        │  plugins_page.dart /       │
        │  git_import.dart           │
        │  archive.mjs:198-257        │
        ▼                            ▼
  mobile.mjs:408-619 request ──► archive.mjs:82-196 parsePackage
        │                           │
        │                           ├─ official.generated.mjs:
        │                           │   readMiniMaxPluginPackage(..., 'LOCAL_MINIMAX')
        │                           │   SkillRegistry / buildPluginSkillRuntimeName
        │                           └─ 能力过滤与 skills 快照（archive.mjs:104-191）
        ├─ commit/mobile.mjs:189-219 ──► SQLite bunny_mobile_plugins_v1
        │                                （本地更新另存 bunny_local_previous_v1）
        └─ runtimeSnapshot/mobile.mjs:620-632
              │ enabled 插件的 {name,revision,hooks:[],skills,servers}
              ▼
  bunny-preview.mjs:445-478 装配
    ├─ mobilePlugins(db, remote, publish) （467-469）
    ├─ toolRuntime 存在 → pluginPublication(toolRuntime,...)（bunny-plugin-publication.mjs:4-26）
    └─ 无 toolRuntime → androidMcp(createNativeProbeClient(...), plugins, audit)（471-478）
              │
              ▼ 每回合
  bunny-preview.mjs:741（主聊）/ :1226（任务）
    ├─ mobileSkills = plugins.turn(sessionId, role)  （mobile.mjs:297-407）
    └─ toolRuntime = available 插件的 androidMcp.turn / runtime（bunny-mcp-android.mjs:38-100）
          ├─ catalog（native 服务）→ 过滤/校验 revision/url/transport → stamp 比较
          ├─ channel: 模型流 web.mcp → BunnyMcp.command → McpExchange.command
          └─ syncPlugins(plugins.runtimeSnapshot(), ctx)（bunny-tool-runtime-v2.mjs:421-488）
              │
              ▼ 模型输入
  bunny-actions.mjs:1551 拼入 mobileSkills.prompt（只有目录元数据，无技能正文）
  bunny-actions.mjs:2773-2774 注入 skill / skill_list_files / skill_read_file；
     toolRuntime 动态提供 tool_search / mcp_invoke（动态探针验证）
  bunny-actions.mjs:2511-2520 / 2689-2695 执行 skill 与 skill_* 工具
              │
              ▼
  模型调用 skill → mobile.mjs load 必须经真实 invoke 回调读到正文才 markLoaded
  模型调用 skill_list_files / skill_read_file → 先检查已加载回执，再按行分页读文件
  模型调用 tool_search / mcp_invoke → 逐次权限/版本审批 → 本地模拟传输或原生 MCP
  回合结束 / 任务结束：bunny-preview.mjs:1367-1371 清 receipts + lifecycle('SessionEnd')
  进程关闭：bunny-preview.mjs:2304-2309 关闭 deviceMcp / toolRuntime
```

关键分段与证据：

- 入口：`bunny_preferences.dart:403-411` 仅在 Preview 且 Android 显示插件设置项并打开插件页；`bunny_home.dart:2193-2195` 构建 `mobileMarket(MobileAdmin(_taskCall))`；`mobile_bridge.dart:22-26` 将请求经 `bunnyBackground` 转发到 `/plugins`（`bunny-preview.mjs:1854-1871`）。
- 市场下载：`mobile_bridge.dart:295-308` 调 `accountCall('download')`；Kotlin `AccountBroker.kt:177-196` 请求 `download-authorization`，校验 ref name/version、过期时间、HTTPS 443 无 user/pass、host 白名单 `cdn.hailuoai.com/agent.minimax.cn/cdn.minimax.cn`、8 MiB 上限、epoch 后返回 bytes/expires/sha/digest。下载授权/对象存储不携带账号头到对象存储，符合本地校验边界。
- 包解析：`mobile.mjs:76-104` 的 `parse()` 对 `market` 先调官方 `parsePluginArchive(bytes)` 校验 digest（:82-86），对 `local` 直接走 `parsePackage`；`archive.mjs:82-196` 固定以 `source:'LOCAL_MINIMAX'` 调 `readMiniMaxPluginPackage`（:91-95），再收窄为移动可用技能/HTTPS 无 headers MCP，并记录 `unsupported` 与 `diagnostics`（:104-191）。`validName`/`semver` 检查在 `mobile.mjs:89-90`。
- 持久化与更新：`mobile.mjs:108-120` 的 SQLite 表 `bunny_mobile_plugins_v1(id,body,checksum)` / `bunny_local_previous_v1(id,target,body,checksum,size)` **没有 owner/profile 列**；`change/commit` 在 :169-219 负责 publish/回滚/恢复；`request` 在 :408-619 串行化操作。
- 启用与快照：`mobile.mjs:597-618` 启用前要求存在 Skill 或（remote 且存在 server），否则 `UNSUPPORTED`；:620-632 `snapshot()` 只投影 enabled 插件，**`hooks:[]` 硬编码（:623）**，过滤 disabled skill，剔除 headers server，只对显式声明 `tools` 的 server 附 `declared`。
- 运行时装配：`bunny-preview.mjs:467-478` 决定 publication 或 deviceMcp；`bunny-plugin-publication.mjs:4-26` 在插件不可用时让 `listTools/prepare/invokeTool/skill/lifecycle/manage` 抛 failure（SessionEnd 例外），publish 前活跃时抛 `PLUGIN_BUSY`。
- 回合注入：`bunny-preview.mjs:741` 与 :1226 分别传入 `mobileSkills` 和 `toolRuntime`；`bunny-actions.mjs:1551` 仅在有技能时拼 prompt；`bunny-actions.mjs:2773-2774` 注入技能工具；:2511-2520 走 `toolRuntime.skill` 包装或直接 `mobileSkills.load/file`。
- MCP 运行时：`bunny-mcp-android.mjs:20-24` `sources()` 只投影 enabled 插件中 transport 属于 `sse/http/streamable-http` 且 endpoint 校验通过的 server；:26-37 `channel()` 走模型 `stream` 的 `web.mcp`；:38-100 `turn()` 做 role 检查、catalog、native 行匹配（enabled/plugin/revision/url/transport）、stamp 乱序保护、建 `createToolRuntime`、`syncPlugins`；:117-153 做审批/调用包装。
- 技能按需读取：`mobile.mjs:297-407` 的 `turn` 维护 `[role, sessionId]` 回执；`load` 只在真实 `invoke` 回调返回正文且结果符合预期时标记 loaded（:370-390）；`file` 要求 active 且已 loaded，否则 `SKILL_REQUIRED`（:352-358）；`skill-files.mjs:11-79` 只提供 `skill_list_files`/`skill_read_file`，1-based 分页、行宽上限 12000 字符、UTF-8/二进制检查、`../` 不匹配返回 `file_missing`。
- 动态验证的端到端证据见 `probe-snapshot-runtime.mjs` 与 `probe-skill-lifecycle.mjs`：合成 App/Hook/Host Binding/3 个 MCP 的包能通过官方读取（hooks=1、apps=1、mcp=3），Android 快照仅保留一个 HTTPS 无 headers 的 remote server，hooks=0；授权后 `tool_search` 返回 `mcp__demo.remote__lookup`，远端方法严格为 `initialize, notifications/initialized, tools/list`；禁用后 `sources=[]`、`listTools=[]`、`prepare` 抛 `service_changed`、`invokeTool` 拒 `service_changed|stale_approval`；重新启用后的新 turn 恢复工具且 hooks 仍为空。

### 2.2 动态验证的实际边界

- `probe-snapshot-runtime` 只使用合成 `model.stream`，不会触网，也不执行包内 Hook 脚本；它验证的是 `mobilePlugins → runtimeSnapshot → androidMcp → bunny-tool-runtime-v2` 的真实同步、授权与撤销路径。
- `probe-skill-lifecycle` 验证更新/回退/市场校验与技能回执；未启动 Flutter UI，也未调用真实 Kotlin `McpRegistry`。

## 3. 官方桌面路径（静态对照，供理解边界）

官方固定实现的插件主路径为：

1. **市场列表/详情**：`desktop-facade.ts:97-157` 的 `listMarketplacePlugins` / `detail` 经 `registry-client.ts:56-62` 取市场数据，并叠加当前已安装/禁用状态。
2. **变更入口**：`desktop-facade.ts:232-246` 的 install/uninstall/enable/disable → `mutate` :287-305 → `mutateOfficial` :330-365：等待/检查账号授权（:333-340），`captureOfficialScope`（:341），`registryClient.mutate`（:345），校验响应（:346, 416），调用 `applyOfficialMutation`（:347-356）；请求已在途时失败会触发 `requestOfficialRecovery`（:358-363）。本地安装走 `mutateLocal`（:367-383）并明确拒绝 `LOCAL_PLUGIN_INSTALL_UNSUPPORTED`。
3. **作用域与快照提交**：`plugin-system.ts:364-383` 捕获 scope；:384-439 `applyOfficialMutation` 在 scope 变化时抛 `SCOPE_CHANGED`（:393-402），调用 `prepareOfficialMutation`（`official-operations.ts:256-275`）、重建快照（`snapshot-builder.ts:99-216`）、处理 Mini App publication，并在移除/禁用时通知 `onPluginDeactivated`。:441-446 `listOfficialPluginInstallations` 也按当前 scope 读取。
4. **包下载/物化**：`official-reconciler.ts:128-199` 准备变更状态，:201-215 认领缓存，:246-286 `preparePackage` 经 `authorizeDownload` → `assertSamePackage` → `downloadToFile` → `materializeOfficialPluginArchive`；`archive-cache.ts:29-72` 校验 archive SHA、`parsePluginArchive`、content digest、暂存目录物化；`package-storage.ts:265` 读取缓存时使用 `readMiniMaxPlugin(..., {source:'OFFICIAL'})`。
5. **回合能力构建**：`snapshot-builder.ts:263-361` 分别合并 official/local 包并生成 `turnCapabilities`（skills/hooks/agents/appProviders 等）；`414-447` 处理能力接收与冲突；`490-525` Host Binding 要求所需 Skill 已存在；`543-595` 处理技能/服务命名与 enabled 投影。`local-turn-plugin-capabilities.ts:213-221` 只信任 official/builtin 等可信来源的 Host Capability；`265+` 合并回合能力；:503-560 处理 App providers；:603 透传 bindings；:624 过滤 runtimeTools。
6. **Skills**：`packages/agent-extension/src/skills.ts:96-133` 每回合通过 `contributeSystemPrompt` 注入 `renderAvailableSkillsCatalog`（`agent-modules/skills/src/registry.ts:363`）；`local-agent-config-builder.ts:807-843` 把 standalone 与 `desktopCapabilities.skills` 合并；`local-native-tools.ts:139-193` 的 `LocalSkillTool` 读取单个技能并在选中时返回正文/location；`local-skill.ts:17-62` 成功时记入 `loadedSkills`；`local-turn-tool-managed-skills.ts:118-203` 对受管工具在无回执时返回 `SKILL_REQUIRED`，:205-251 在技能成功加载后解锁命名空间工具。
7. **MCP**：`mcp/config.ts:133-190` 仅官方允许 stdio/streamable-http/sse，拒绝 `type:"http"` alias、`auth`/OAuth 字段（:171-190 注释写 401 discovery，但 OFFICIAL 插件实际是否走 OAuth 见第 4.4 节）；`mcp/runtime.ts:143-257` 的 `PluginMcpRuntime.reconcile` 负责全部服务 inventory、诊断与工具注册，:382 断开 stale server，:593 默认 `auth_required`。
8. **Hooks**：`local-turn-plugin-hooks.ts:291-309,328-374` 接宿主配置与回合准入；`agent-modules/plugin-hooks/src/coordinator.ts:96,222,535` 过滤/调度 handlers；`runner.ts:51-176` 合并决定与 fail-open；`command-executor.ts:55-64` 真正 `spawn` 命令（Windows 清理见 :206）。
9. **Apps / Host 能力**：`app/runtime.ts:45,130,178-188` 的 `DesktopConnectorRuntime` 列出已连接工具并调用；`host-capability/registry.ts:93-113` 只接纳 adapter 存在、requiredSkill 已就绪且 surface 匹配的 binding；`host-capability/skill-disclosure.ts:6-70` 在技能读取成功时附加 host tool contract（不是技能文件原文）。

> 官方桌面运行时、Tauri/Electron 进程、真实 Connector/OAuth UI 与命令 Hook 执行本轮未启动；以上均为静态源码观察。

## 4. 分主题对照与发现

### 4.1 清单、包容器、能力过滤

**（动态，13 case）** 同一组合成包同时交给 `official/readMiniMaxPluginPackage`（OFFICIAL 与 LOCAL_MINIMAX）、`official/parsePluginArchive` 和 Android `mobilePlugins`。逐项输出见 [evidence.md](evidence.md)。

- **已对齐的门禁**：零能力包在两侧都失败为 `MANIFEST_SCHEMA_INVALID`；MCP 声明 `auth` 字段在官方 OFFICIAL/LOCAL 与 Android 均失败为 `MCP_SCHEMA_INVALID`；Host Binding 引用不存在的 Skill 在两侧均失败为 `HOST_BINDING_SKILL_MISSING`。
  - 官方：`minimax-reader.ts:71-170`（能力计数与 Host Binding 校验，:98-109 缺 Skill 检查）、`mcp/config.ts:171-190`。
  - Android：`archive.mjs:82-104` 透传官方 reader 异常，`mobile.mjs:89-90` 检查名称/SemVer；动态日志 `probe-package-parity.log` 中对应三行 `CHECKS_FAILED=0`。
- **容器校验不一致（需修复）**：官方文档规定 V1 ZIP 只允许 STORE、无 comment/extra/ZIP64/multi-disk（`docs/plugins/package-format-v1.md:175-193`），`parsePluginArchive` 在 `archive-format.ts:71-160` 强制校验（压缩方式检查在 :145-153）。**实际**：`deflate-local` 被 `parsePluginArchive` 拒绝为 `UNSUPPORTED_COMPRESSION`，官方/本地 reader 都能读解包目录，Android **本地安装并启用成功**；`deflate-market` 因市场路径先调用 `parsePluginArchive`（`mobile.mjs:82-86`）而同样被 Android 拒绝为 `UNSUPPORTED_COMPRESSION`。
  - 原因：Android 本地路径的 `archive.mjs:20-78 extract` 只用 yauzl 校验 CRC/路径/大小/类型，不检查压缩方法与 ZIP 容器约束；`mobile.mjs:503-517` 仅对 `kind==='market'` 额外做 digest/parsePluginArchive；更直接的是 `archive.mjs:254 repository()` 自己用 `zipSync(tree,{level:1,...})` 生成 **deflate** ZIP，导出物会天然偏离官方 V1 合同。
  - 影响：移动端本地导入会接受官方市场/校验器永远不会接受的包；Git 导出的 ZIP 与官方 STORE-only 约定不一致；未来若把本地包同步到官方 validator 或桌面端，会产生互通问题。**预期**：所有包路径统一执行 V1 容器校验；**实际**：仅市场路径执行。
- **移动资源上限比官方更严格（静态差异，保留需明确）**：Android `archive.mjs:20-78` 限制 8 MiB ZIP、≤512 entries、单文件≤4 MiB、总计≤16 MiB；官方 V1 限制为 64 MiB、≤2,048 entries、≤1,024 regular files、单文件≤16 MiB、总计≤64 MiB（`docs/plugins/package-format-v1.md:175-193`）。此外 Android 直接拒绝 >512 项和 >8 MiB，而官方先做 64 MiB/2048 检查。**影响**：官方市场合法的大包（尤其含多技能/资源）在 Android 会报 `LIMIT`/`SIZE`；这是移动内存保护取舍，不应无脑放宽，但应写入兼容性说明并给出明确错误。
- **App 严格度不一致（动态，需决定）**：`invalid-app` 仅在 OFFICIAL 模式被官方拒绝为 `APP_SCHEMA_INVALID`；`LOCAL_MINIMAX` 模式跳过坏 App 并记录诊断（`minimax-reader.ts:189-223`）；Android **市场包**也走 `LOCAL_MINIMAX`（`archive.mjs:91-95` 固定 source），结果安装并启用成功，仅 `list.diagnostics=['APP_SCHEMA_INVALID']`。**预期**：官方市场包按 OFFICIAL 严格读取；**实际**：市场容忍坏 App。因 Android 目前不执行 App，用户功能影响有限，但会掩盖“包已损坏”的事实；可在调用 `parsePackage` 时按 `kind==='market'` 传入 `source:'OFFICIAL'`（或至少由产品明确“市场也允许降级”的政策）。
- **不支持能力的可解释性**：`mixed-all` 在官方读取为 `hooks:1, apps:['github'], hostBindings:1, mcp:['remote:http','local:stdio','authed:http']`；Android 启用后可运行一个 `remote/http` 服务，`snapshotHooks=0`，`unsupported` 为 `hooks`、`apps`、`hostBindings`、`stdio`、`MCP_HEADERS` 及 host requirement 文本（`mobile.mjs:463-489` 把 `info.hostRequirements` 也加入 `unsupported`）。`mcp-stdio`、`mcp-headers`、`mcp-http-url` 均安装/启用但零 server，分别记录 `stdio`、`MCP_HEADERS`、`MCP_ENDPOINT`；`mcp-clean` 保留 `remote/http/declared:['search']`。这些 token 目前直接显示为原始字符串（见 4.6）。
  - 官方：`mcp/config.ts:23-54,326-439` 允许 stdio/streamable-http/sse、静态 headers、http/https URL，官方 reader 接受；Android：`archive.mjs:147-164` 只保留 https 无 userinfo/query/hash 且无 headers 的远程 server，其余进 `unsupported`（`archive.mjs:165-172`），`mobile.mjs:620-632` 再过滤一次 headers。两边不是 bug 对错，而是移动端明确收窄能力面。
- **链接/清单闭合**：官方 `package-format-v1.md:23-43` 要求包根 manifest 与 marketplace/name 闭合；Android `archive.mjs:198-257 repository` 对目录目录/单技能选择、`marketplace.json` 目标、原型污染 key 有校验，但重打包输出为 deflate（见上）。本轮动态只覆盖单包，不覆盖完整 marketplace 仓库；属静态观察。

### 4.2 市场安装、升级、回退与账号作用域

- **市场包完整性（动态，已对齐）**：`probe-skill-lifecycle` 第 10 步验证 Android 市场安装要求 `sha(data) === a.sha`、`expires` 为未来毫秒、digest 满足 `sha256-tree-v1:[a-f0-9]{64}`（`mobile.mjs:504-511`）、`pkg.info.name/version` 等于请求（对 `PACKAGE_MISMATCH`，:524-528），并先由 `parsePluginArchive` 验证 archive digest（`mobile.mjs:82-86`）；错 sha/过期错报 `ARCHIVE_MISMATCH`、错 digest 报 `TREE_MISMATCH`、版本错报 `PACKAGE_MISMATCH`。官方对应：`archive-cache.ts:29-72` 校验 archive SHA + `parsePluginArchive` + content digest；`official-reconciler.ts:256-278` 在下载前 `authorizeDownload`、`assertSamePackage`、下载后 `materializeOfficialPluginArchive`。Kotlin 下载侧校验见 `AccountBroker.kt:177-196`。两侧在“先验完整性、再落盘”上方向一致。
- **市场无本地回退备份（动态，已对齐/有意差异）**：第 10 步证实验证失败不会留下回退备份；成功安装市场包后 `source='market'`、`canRollback` 不存在、`previewRollback` 报 `CONFLICT`；市场 1.0.0→1.1.0 成功但强制停用，仍无回退。Android 的 `bunny_local_previous_v1` 只给本地包用（`mobile.mjs:108-120,546-553` 的备份条件 `kind==='local' && prev`），`previewRollback/rollback` 只允许 `r.state.kind==='local'`（:564-582）。官方桌面本地安装被拒绝（`desktop-facade.ts:367-373`），因此本地更新/回退是 Android 独有增强，不要求与官方桌面逐字段等价。
- **本地更新预览绑定（动态，良好）**：第 8 步验证 `previewUpdate` 返回 `previous/version/added/removed/revision`；带错 `expectedRevision` 的 `install` 报 `CONFLICT`；同版本不同 bytes 被拒；更新后 `enabled:false`、保留仍存在技能的 disabled 状态、`added` 包含新技能 `demo:added`，`canRollback:true`。更新后重新启用并加载，正文切换到 v2。实现见 `mobile.mjs:541-560`、`skill-snapshot.mjs:35-47`。
  - **小缺口（静态）**：`mobile.mjs:542` 仅在 `a.expectedRevision != null` 时校验，调用方若省略该字段便可绕过预览绑定（当前 UI 总是携带），建议更新类请求必须显式带 `expectedRevision` 或拒绝旧调用。
- **本地回退（动态，良好）**：第 9 步验证回退要求匹配 `row.target===revision(r.state)` 与 checksum（`mobile.mjs:565-569`），只允许更低版本（`semver.lt`, :570），错 revision 报 `CONFLICT`；回退后恢复 v1、`enabled:false`、`canRollback` 消失、再次回退 `CONFLICT`，disabled 技能不会复活，备份被消耗。与官方桌面无直接对照功能，但安全语义完整。
- **账号作用域缺口（静态，需改造）**：官方以 identity/scope 作为官方插件状态的第一等边界：`plugin-system.ts:364-383` 通过 `readScope()` 比较 `desiredScopeKey`，scope 变化即激活边界恢复（`activateScopeBoundary`），`applyOfficialMutation` 在 scope 不匹配时抛 `SCOPE_CHANGED`（:393-402），`listOfficialPluginInstallations` 无 scope 返回空（:441-446）；`desktop-facade.ts:330-363` 在 mutating 前 `captureOfficialScope` 并把 scope 传给应用步骤。反观 Android：`mobile.mjs:108-120` 的 SQLite 表只有 `id/body/checksum`（以及本地备份表），`mobilePlugins(db, remote, publish)`（`mobile.mjs:96-120`）没有 profile/owner 参数，`bunny-preview.mjs:468-469` 也未传账号；而 Kotlin MCP 侧已经有按账号的 `AccountBroker.mcpProfile(ctx)`（`AccountBroker.kt:103`：已登录为 `profile-<active>`，否则 `local`），`BunnyMcp.kt:23` 把它注入 `McpRegistry`。**预期**：账号 A 安装/启用/回退的官方市场插件状态与账号 B 隔离；**实际**：V10 同一设备数据库共享所有插件安装/启用/disabled 状态与本地备份；切换账号后 MCP 行按新 profile 读不到，但插件仍显示启用，可能引发“已启用但服务待配置”的错位，也会把 A 的本地包与回退内容暴露给 B。这是本轮风险最高的静态发现，建议列为第一优先级。
  - 说明：官方设备级本地插件语义为 per-device（`official/.../plugin-system/mcp/oauth.ts:21` 注释说明 local Plugin credentials are device-wide），但官方 **OFFICIAL** 安装状态按 scope 隔离；Android 的“market”属于官方市场来源，应与官方 OFFICIAL 语义对齐；本地 ZIP/Git 是否按设备共享需产品单独决定，但至少市场包和回退备份不能跨账号泄露。
- **市场 UI 兼容性描述（静态）**：`market_compatibility.dart:3-42` 根据公开标签 `Skills/MCP`、remote、signedIn、ubuntu 生成“部分兼容/未开放/需登录”等提示；这是 UI 预判，不替代真实下载后的 `unsupported`/`diagnostics`。若市场包在下载后暴露坏 App/多余能力，用户仍会看到两套口径，建议统一由同一映射模块产出信息。

### 4.3 Skills 注入与按需读取

**（动态，V10 通过；官方为静态对照）**

- **官方语义**：`agent-extension/src/skills.ts:96-133` 每回合只注入目录（`renderAvailableSkillsCatalog`，配置 budget 等见 `agent-modules/skills/src/registry.ts:363`），不把全文塞进 system prompt；模型调用 `LocalSkillTool` 时才查 registry/desktopCapabilities（`local-native-tools.ts:139-193`），成功读取才加入 `loadedSkills`（`local-skill.ts:17-62`）；受管工具未获技能回执前返回 `SKILL_REQUIRED`（`local-turn-tool-managed-skills.ts:118-203`），成功后解锁命名空间工具（:205-251）。Host Capability 技能的额外 tool contract 只在读取成功后追加（`host-capability/skill-disclosure.ts:6-70`）。
- **Android 对齐实现**：`mobile.mjs:287-296 renderCatalog` 复用官方 `renderAvailableSkillsCatalog`；`mobile.mjs:297-407 turn` 返回受 role 限制的 prompt、loaded list、`read/load/file` 接口；prompt 明确 untrusted 标记且仅元数据；`load` 只有在真实 `invoke` 返回正文后记录回执；`skill-files.mjs:11-79` 限定两种文件工具并按行分页；`bunny-actions.mjs:1551,2511-2520,2689-2695,2773-2774` 完成提示拼接与工具分发。
- **动态实证（10 step，全部通过）**：安装默认 disabled → 启用后才出现在目录；prompt 含 `demo:review/demo:second` 且不含正文（521 字符）；未加载时 `skill_list_files` 报 `SKILL_REQUIRED`，错误内容不会 markLoaded；正确加载后可列文件并读取 `references/guide.md`（offset 1、limit 2，`next_offset:3`），`../SKILL.md` 返回 `file_missing`；不同 session 与不同 role（assistant/task）回执隔离，`clearSession` 清空；`user` 技能 `scope:'assistant'` 仅对 assistant 可见（`mobile.mjs:221-257` 的 id 规则 `agent:assistant:...`）；单技能禁用后目录与读取都消失；禁用发生在进行中的 load 时返回 `SKILL_UNAVAILABLE`，旧 turn 只保留仍有效的 `scoped` 技能；重新启用后新 turn 不继承旧回执，需重新加载。
- **更新/回退/市场与技能**：见 4.2 动态结果。`skill-snapshot.mjs:13-47` 对技能正文/脚本/资源做压缩快照和能力 diff；`archive.mjs:108-145` 把包内 Skill 注册为 `<plugin>:<skill>`，只保留有界脚本文本（不执行），`locationUri` 为 `skill://...`。
- **结论**：这项在 V10 已实质落地且动态行为强于“仅协议假说”；未发现必须修复的功能缺陷。唯一待对齐的是官方 Host Capability 的 skill contract 披露（Android 不执行 Host Binding，见 4.5，故当前不适用）。

### 4.4 MCP 注册、授权与撤销

- **已对齐的运行时边界（动态 + 静态）**：官方 `mcp/runtime.ts:143-257` 对每个启用 server 做 inventory 与诊断，:382 断开 stale server；Android `bunny-tool-runtime-v2.mjs:95-111 live()` 校验 enabled、插件 enabled、revision、server 的 id/url/transport/declared 一致以及 `pluginEnabled`；:66-90 `normalize` 拒绝 headers/command/env、只接受 http/sse/streamable-http 且 URL 通过 `endpoint`；:180-241 `ioFor` 每次调用核对权限 targetVersion/action 和 `perm_` requestId；:255-301 `invokeTool` 处理 PreToolUse/PermissionRequest、OAuth refresh、tool_search/mcp_invoke、PostToolUse/Failure，返回值截 128 KiB 且标 `untrusted`；:421-488 `syncPlugins` 按 stamp 同步、退休旧服务、绑定 hooks 配置、仅保留远程服务、对非 OAuth 旧服务覆盖前重置 enabled 默认 false，移除时清空/退休。动态 `probe-snapshot-runtime` 的 6 个 ok 与 audit `tool_search:true` 验证了这条路径。
- **已对齐的撤销（动态）**：禁用插件后 `runtimeSnapshot().enabled=false`、`androidMcp.sources()=[]`、正在运行 runtime 的 `listTools()=[]`、旧 `prepare` 抛 `service_changed`、持有旧 `targetVersion` 的授权调用被 `service_changed|stale_approval` 拒绝；重新启用后新 turn 恢复 `tool_search`。Kotlin 侧 `McpRegistry.kt:199-218` 的 `reject` 只接受仍匹配的 generation/access；`McpExchange.kt:51-68` close/read 校验 owner/id/generation 与取消信号；401 带 access 时 `McpExchange.kt:108-110` 标 rejected 并抛 `McpAuthorizationRequired`。JS 传输层 `bunny-mcp-transport.mjs:31-35` 把 401 映射为 `auth_required`，:137-159 仅对 safe reads 在 session_lost/disconnected/TypeError 重试一次，不重放写操作。与官方“移除/更新即重算 inventory、撤销旧能力”方向一致。
- **缺口 A：插件更新/回退后缺少 MCP 重绑闭环（静态，需修复）**：
  - 预期：插件 revision 变化后，用户看到明确“需重新绑定”并能在新 revision 下重新关联服务器、重新授权与启用；旧行不得被误当作可用。
  - 实际：`mobile.mjs:620-632` 的 snapshot revision 随提交变化；原生 `McpRegistry` 行保存的是绑定时旧的 `plugin/revision/url/transport`（`McpRegistry.kt:103-112` 的 add 分支）。`mobile_bridge.dart:33-47` 用 id/plugin/revision/url/transport 判定 `connected`，所以 revision 变化后 `connected=false`；`mcp_page.dart:110-121` 正确识别 stale 并显示提示，但 **stale 行仍然保留一个可切换的 enable 开关**（:127-132），并且只提供 remove/forget，不提供重绑；`mcp_page.dart:254-266` 的“配置”入口只在 `rows` 中不存在同 id 时出现，而 `McpRegistry.kt:104-105` 的 add 又拒绝已存在的 owner+id，因此用户必须先删除旧行才能重新配置。`plugins_page.dart:257-261` 的“连接/重新连接”按钮只判断 `!enabled || !remote || busy`，**未判断 stale**：若提供 `openConnectors` 只是跳转，否则调 `admin.connect`；`mobile_bridge.dart:105-108 connect` 只按 plugin+id 找到旧行后调用 `mcp('enable')`，没有更新 revision/url/transport，也未重新走 add，结果 stale 行依旧 stale。运行时虽会拒绝旧行（`live()` 严格校验 revision），但 UI 可能让用户以为“已连接”，且旧 OAuth token 仍留在 Vault 中直到用户撤销/忘记，形成困惑与凭据滞留。
  - 影响：更新/回退后远程 MCP 静默不可用，用户需要猜“删除再添加”，且误触开关无效；若包更新改变了 URL/transport，旧授权可能继续绑定旧地址。修复方向：在 `McpRegistry.control` 增加显式的受控 rebind（校验 owner/id/generation，更新 plugin/revision/url/transport，清空或按策略保留授权、递增 generation），UI 在 stale 行提供“重新绑定/删除并配置”，插件页在 stale 时显示需重绑并跳转，`mobile_bridge.connect` 不再只 enable；升级后可选自动将旧授权标为待重新授权。
- **缺口 B：MCP OAuth 401/元数据发现（静态，范围需精确）**：
  - 官方 **OFFICIAL 插件** manifest 不接受 OAuth/auth/refresh 字段（`mcp/config.ts:171-190`；`docs/plugins/package-format-v1.md:133-142`），而且 `plugin-system/mcp/oauth.ts:27-36` 明确 `pluginMcpOAuthBinding` 对 `source==='OFFICIAL'`、stdio、托管服务返回 `undefined`：**OFFICIAL 插件服务器不走 OAuth，401 只是普通 listing failure**。因此不要误以为官方市场包能通过 manifest 自动 OAuth。
  - 官方通用 MCP OAuth 服务为本机/兼容来源等实现了结构化挑战与元数据发现：`agent-modules/mcp/src/runtime/auth.ts:11-24,51-62` 定义 `McpAuthChallenge.resourceMetadataUrl/scope` 与 `McpRequestAuthorizer`；`mcp/oauth/discovery.ts:1-15,47-101` 通过 PRM 发现授权服务器，并在 :160-297 对每个端点/重定向 hop 强制 HTTPS（仅显式允许的 loopback）、阻止 private/link-local/loopback 用于 deny 来源、设超时与最大重定向；`mcp/oauth/service.ts:446-453` 每次开始授权都重新 discovery。官方插件 OAuth 绑定见 `plugin-system/mcp/oauth.ts:99-168`（弱化到非 OFFICIAL 源使用）。
  - Android 的 MCP 授权是**用户手动配置**：`mcp_page.dart:300-305` 需手填 clientId/authorize/token/revoke/scope，回调固定 `io.github.bunny.mobile://oauth/mcp`；`McpRegistry.kt:17,97-171` 做 PKCE 生成、5 分钟 state/verifier、授权/刷新/撤销、不保存明文日志；`McpExchange.kt:108-110` 与 `bunny-mcp-transport.mjs:31-35` 在 401 时只返回 `auth_required`，没有解析 `WWW-Authenticate` 的 `resource_metadata`、未自动获取 PRM/authorization server metadata，也不能从 401 自动补齐授权端点/客户端注册。
  - 影响：用户配置第三方远程 MCP 时需手工找齐 4~5 个字段并注册公共客户端，容易配错；这主要影响用户自建连接器/未来兼容来源，不是当前 OFFICIAL 市场包兼容性阻塞。修复建议分阶段：先只做 401 挑战/资源元数据解析与“可复制/可预填”的引导，再在明确用户确认与主机白名单下实现严格元数据发现（禁止/校验私网、拒绝跳转到未知 host、只允许 HTTPS 443、限制响应大小和重定向、保留现有 Vault/PKCE/账号隔离、失败清理 pending）。
- **其他静态/动态差异**：静态 headers 在官方 OFFICIAL 被接受并可合并进 transport，Android 直接不支持并记录 `MCP_HEADERS`；`http://` endpoint 官方 reader 可接受，Android 强制 HTTPS；这两项属于 Android 安全收窄而非缺陷，但应与 UI 诊断说明。MCP 名称/工具名合法性两侧均做校验（`archive.mjs:154-158`；官方 `mcp/config.ts:479-507`）。

### 4.5 Hooks、Apps、Host Bindings 的执行边界

- **官方**：包格式允许声明 Hooks（同步 command handler，限制见 `docs/plugins/package-format-v1.md:64-96`）、Apps（provider 引用，`app-v1.schema.json` 约束，official reader 在 `minimax-reader.ts:89,189-223` 读取）、Host Bindings（`minimax-reader.ts:98-109,234-327`）。运行时中，Hooks 由 `local-turn-plugin-hooks.ts:291-309,328-374` 接入 coordinator，`agent-modules/plugin-hooks/src/coordinator.ts:96,222,535` 调度，`runner.ts:51-176` 执行决策，`command-executor.ts:55-64` spawn command；Apps 由 `app/runtime.ts:45,130,178-188` 的 `DesktopConnectorRuntime` 连接并调用；Host Bindings 只有 `isTrustedHostCapabilityPlugin`（`local-turn-plugin-capabilities.ts:213-221`）与 `host-capability/registry.ts:93-113` 准入后才会暴露给模型。
- **Android V10**：`archive.mjs:165-172,176` 将 `hooks/apps/hostBindings`（以及 agents/miniapp）记入 `unsupported`，仅保留 Hook 的 `{event,order}` 元数据；`mobile.mjs:620-632` 的 runtimeSnapshot **无条件 `hooks:[]`**，不投影 Apps/Host Bindings；`bunny-mcp-android.mjs:65-99` 只向 `createToolRuntime` 同步 MCP 与插件开关；`bunny-hooks-lifecycle.mjs:3-24` 明确只供可信宿主适配层使用，`createHooks` 只接受 `PreToolUse/PermissionRequest` 的 `{name,event,action:'deny'}` 规则（:25-57），`emit` 超时/失败 fail closed（:58-94）；没有包内 command 执行入口。
- **动态证据**：`mixed-all` 与 `probe-snapshot-runtime` 中，官方阅读结果 `hooks=1, apps=1`；Android 启用后 `snapshotHooks=0`、无 hook 事件（探针 `hookEvents=0`，脚本未执行），仅保留符合条件的 remote MCP。**预期**：V10 不执行包内命令/Apps/Host 能力；**实际**：确实不执行，行为符合安全边界，但 UI 将 `hooks`/`apps`/`hostBindings` 与 MCP 原因混在一串生 code 中显示，用户难以理解“已安装但只启用了哪些能力”。修复优先做展示分层与明确边界，不应为追平官方而临时加入命令执行。
- **Android 不适用的原因**：V10 目标是 Android 本机多 Bot、无桌面 Connector/Host Capability 执行器与通用 Agent 工作台；官方 Desktop 的 App 连接器与宿主 command Hook 依赖桌面进程/宿主能力授权模型，直接搬入会扩大移动攻击面，且与“不执行包内任意代码/不恢复同 UID 任意代码执行”的既有约束冲突。保持当前不执行边界；Host Binding 仅作为元数据诊断（`archive.mjs:186-189`）。

### 4.6 UI 与诊断（静态）

- `plugins_page.dart:198-269` 的卡片将 `unsupported` 与 `diagnostics` 直接 `join(', ')`（:264-269），英文协议 token（`MCP_HEADERS`、`MCP_ENDPOINT`、`stdio`、`apps`、`hooks`、`hostBindings`、`APP_SCHEMA_INVALID`）原样显示；启用规则仅在无技能且无远程 server 时禁开关（`supported`，:203-205），混合包允许开启但只显示一行生 code 列表。
- `git_import.dart:121` 的导入确认对 `unsupported` 同样原样输出 `未支持：${...}`。
- `market_compatibility.dart:3-42` 已有面向用户的中文兼容性摘要（“当前设备无法运行/部分兼容/未开放/脚本需要 Ubuntu”等），但下载后的实际 `unsupported`/`diagnostics` 未复用同一映射；两套文案并存。
- `mcp_page.dart:110-153` 对 stale 行显示“插件来源已变化或不可用，请核对插件后重新配置”，但状态文案仍显示“已启用”开关，且缺少重绑入口（见 4.4 缺口 A）；`plugins_page.dart:257-261` 也不判 stale。
- `mobile_bridge.dart:140-196,201-239,242-253` 对公共市场摘要只取 catalogue/detail 字段缓存；`market_page.dart` 等市场页展示依赖这些公开字段；未发现真实网络调用。
- **建议**：把 unsupported/diagnostic code 映射成中文解释（保留原始 code 可复制展开），按“未执行/未加载/需要操作/诊断错误”分组；混合包显示“已安装，仅启用 N 项能力”；为 stale MCP 显示独立操作按钮。不要隐藏未知 code（保留 fallback 便于支持定位）。

### 4.7 依赖表达与更新前提示

- **官方语义（静态）**：官方 V1 manifest 没有自由形式的 `dependencies` 字段（`official/schemas/plugins/plugin-v1.schema.json:7-171` 的必需字段、引用数组与 `anyOf` 能力门禁；`official/docs/plugins/package-format-v1.md:264-293` 的跨文件闭合要求）。官方依赖是**结构化引用**：所有 manifest 引用的能力文件必须存在且形态一致，`hostBindings.requiredSkills` 必须精确引用同包已声明的 Skill（`official/docs/plugins/host-bindings.md:10,43,53`），缺 Skill 时读取器直接 `HOST_BINDING_SKILL_MISSING`（`official/.../minimax-reader.ts:98-109`）；运行时 Host Capability 还需要可信插件来源、adapter 存在、requiredSkills 已就绪且 surface 匹配（`official/docs/plugins/host-bindings.md:122-135`；`official/.../host-capability/registry.ts:93-113`；`local-turn-plugin-capabilities.ts:213-221`）。未发现官方有更新前“安装依赖清单”的统一展示字段，版本/宿主能力适配由 Host Capability 版本与客户端支持决定（`host-bindings.md:53,122-135`）。
- **Android 实际（静态 + 部分动态）**：`archive.mjs:186-190` 从官方 reader 保留 `hostRequirements` 文本与诊断 code；`skill-snapshot.mjs:26-33` 的 `capabilities()` 把技能名、脚本文件、hostRequirements、`MCP <name>` 与 unsupported 合并成能力集合用于 diff；`skill-snapshot.mjs:35-47` 的 `updatePlan()` 额外生成 `dependencies`：存在可运行脚本文件时加入 `Ubuntu`，每个 MCP 服务加入 `MCP <name>`；`plugins_page.dart:35-70` 更新/回退确认框展示 `added`、`removed`、`dependencies`（文案“使用相关能力时需要”）和 `unsupported`（文案“当前不支持”），并明确提示“仅比较声明和脚本名称，内容可能变化。更新后插件停用，保留已有技能的禁用设置”；回退时额外提示会消耗唯一备份且不会恢复旧授权。`mobile_bridge.dart:256-293` 将下载字段交给 `previewUpdate` 返回该计划后再让 UI 确认。
- **预期 / 实际 / 影响**：预期是更新前让用户知道新版本新增/移除的能力及运行所需外部条件；实际 Android 已给出 `Ubuntu` 与 `MCP <server>` 提示并保留 unsupported，但没有校验 Ubuntu 环境是否可用、MCP 是否已配置，也没有通用包依赖解析/版本求解。官方本身也没有通用依赖字段或依赖求解器，因此这不是功能缺口；风险在于 `dependencies` 仅列出脚本/MCP 的**静态需求**，用户可能把“已列出”误认为“已就绪”，且 `hostRequirements` 被同时放进 capabilities 与 `unsupported`（`skill-snapshot.mjs:30,46`）而不是 `dependencies`。建议保持当前轻量声明提示，文案区分“需要（未校验）”与“已就绪”，未来若支持 Host Capability 再把 `hostCapability.id@version + requiredSkills` 纳入结构化依赖。本轮生命周期探针的更新/回退包不含脚本或 MCP，所以只动态验证了 `added/removed`（第 8/9 步），`dependencies` 字段本身为静态观察。

## 5. 四类整理

### 5.1 已对齐

- 基础清单门禁：零能力 `MANIFEST_SCHEMA_INVALID`、MCP OAuth/auth 字段 `MCP_SCHEMA_INVALID`、Host Binding 引用缺失技能 `HOST_BINDING_SKILL_MISSING`（动态 13 case；官方 `minimax-reader.ts:98-121,142-168` + `mcp/config.ts:171-190`；Android `archive.mjs:82-104` + `mobile.mjs:76-104,88-91`）。
- 市场包完整性：archive sha、过期时间、tree digest、name/version 四重校验与市场禁止回退备份（动态 10 step；官方 `archive-cache.ts:29-72`、`official-reconciler.ts:256-278`；Android `mobile.mjs:504-528,564-582` + `AccountBroker.kt:177-196`）。
- Skill 元数据目录/按需加载/回执门禁/会话与角色隔离/逐技能禁用/撤销进行中加载/更新回退（动态 10 step；官方 `skills.ts:96-133`、`local-native-tools.ts:139-193`、`local-skill.ts:17-62`、`local-turn-tool-managed-skills.ts:118-251`；Android `mobile.mjs:287-407`、`skill-files.mjs:11-79`、`bunny-actions.mjs:1551,2511-2520,2773-2774`）。
- MCP 运行时 live 校验、逐次审批绑定 targetVersion、禁用/移除撤销旧运行时、返回值标记 untrusted/截断（动态 6 step；官方 `mcp/runtime.ts:143-257,382`；Android `bunny-tool-runtime-v2.mjs:66-111,180-301,421-488`、`bunny-mcp-android.mjs:20-100,117-153`）。
- 更新预览确认：`previewUpdate` 返回 revision，成功提交重置 enabled、保留已禁用技能、正确计算 added/removed（动态；Android `mobile.mjs:541-560`、`skill-snapshot.mjs:35-47`；官方对应 `official-reconciler.ts:128-199` 的全量状态准备思路一致）。

### 5.2 可直接复用

- 固定官方 bundle 导出（`dsh-go/tooling/bunny-plugins/build.mjs:21-54`）：`parsePluginArchive`、`computePluginDirectoryDigest`、`readMiniMaxPluginPackage`、`readAgentPluginPackage`、`SkillRegistry`、`renderAvailableSkillsCatalog`、`ManagedSkillReceipts` 等。当前已复用：`archive.mjs` 使用 reader/SkillRegistry；`mobile.mjs` 使用 `renderAvailableSkillsCatalog`（:287）与 `parsePluginArchive`（市场 digest，:82-86）。下一步可直接用于：本地 ZIP 容器校验、市场 OFFICIAL 严格读取、错误码映射/兼容性预检。
- 官方格式与边界文档：`official/docs/plugins/package-format-v1.md`、`schemas/plugins/*.json`（V1 限制、路径闭合、能力形态），以及 `official/docs/hooks.md` 可作为诊断文案与未来合同测试的单一依据；不需要引入桌面执行器。
- 官方 `ManagedSkillReceipts`（`packages/shared/src/local-runtime-managed-skills.ts:61-124`）和 `renderAvailableSkillsCatalog` 的语义已被 Android 本地回执实现吸收；若后续需要收敛实现，可复用的只是算法/目录渲染，不是 Android 的 SQLite 持久层。

### 5.3 需改造

- 账号作用域隔离（4.2，静态）。
- MCP revision 重绑闭环（4.4 缺口 A，静态；运行时侧已有严格拒绝，需补 UI/桥接/Kotlin 原子重绑）。
- 本地/ZIP/Git 容器 V1 校验统一 + `repository()` 输出 STORE + 市场 OFFICIAL 严格读取（4.1，动态证实）。
- Unsupported/diagnostic 人类可读映射与混合包状态展示（4.6，静态；数据来源动态已证实）。
- MCP 401/元数据发现（4.4 缺口 B，静态，范围限用户自建/非 OFFICIAL 来源，分阶段）。
- 次要：install 更新强制 `expectedRevision`（4.2）、共享资源上限文档化（4.1）、UI stale 按钮防误操作（与上列 MCP 重绑同一项）。

### 5.4 Android 不适用 / 保持不做

- Desktop `DesktopConnectorRuntime` App 连接器执行与 `appProviders` 归并（`app/runtime.ts:45-188`、`local-turn-plugin-capabilities.ts:503-560`）：Android V10 无桌面 Connector 宿主，Apps 仅诊断/不支持。
- Desktop command Hook 执行：`local-turn-plugin-hooks.ts:291-374`、`coordinator.ts:96,222,535`、`command-executor.ts:55-64`；Android 不执行包内命令，保留 `snapshot.hooks=[]` 与 `bunny-hooks-lifecycle.mjs` 的宿主 deny 规则。
- `Host Capability` 执行与 skills-disclosure 工具合同（`local-turn-plugin-capabilities.ts:213-221`、`host-capability/registry.ts:93-113`、`skill-disclosure.ts:6-70`）：V10 仅保存 `hostRequirements` 元数据用于诊断，不绑定真实宿主能力。
- Desktop Mini App 贡献与发布（`plugin-system.ts:421-428` `miniAppPublication`；官方包 `miniapp`）：当前 Android 产品范围不含 Mini App 宿主；`archive.mjs:165-172` 已记录 `miniapp` 不支持。
- 官方 Desktop 的 Tauri/Electron 壳、桌面全量 Registry 恢复与桌面审批 UI：不作为 Android 客户端验收范围；Android 市场网络边界由 Kotlin `AccountBroker.kt:128-201` 自己实现。
- `stdio` MCP 的包内进程启动与官方 helper 本地进程桥（`mcp/config.ts:364-439` 的 stdio 规范）：V10 远程-only 安全边界下不接入，保持 `stdio` unsupported 诊断；是否未来开放属产品决策。

## 6. 最值得做的五项（按用户风险与落地成本排序）

### 1) 为官方市场插件建立账号作用域隔离

- **用户收益**：同一设备切换 MiniMax 账号时，A 的市场插件安装/启用/禁用/回退状态不会泄漏给 B；避免隐私和凭据错配，符合官方 OFFICIAL 安装的 scope 语义。
- **风险/边界**：DB 迁移要兼容已有行（可把现有行归到当前 profile 或 local，需产品决定）；本地 ZIP/Git 若保持设备级，要明确标记；切换账号后 UI 必须刷新并丢弃旧账号的插件快照/选中状态；备份表不能跨账号恢复；与 Kotlin `AccountBroker.mcpProfile` 的 profile 命名保持一致（`AccountBroker.kt:103`）。绕过 scope 的并发 mutation 必须 fail closed（参考官方 `SCOPE_CHANGED`，`plugin-system.ts:393-402`）。
- **需修改模块**：`dsh-go/tooling/bunny-plugins/mobile.mjs:108-120`（表结构/owner 或 profile 列与 id/读写）、`mobile.mjs:408-619`（request/list/enable/rollback/delete/snapshot 作用域）、`bunny-preview.mjs:468-469`（传当前 profile 并订阅账号切换）、`dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart`（列表/操作带 profile 或失效重拉）、账号切换/启动刷新代码（`bunny_home.dart` / `bunny_preferences.dart` 与账号管理页）、可选复用 Kotlin `AccountBroker.kt:103` 语义。官方参考：`plugin-system.ts:364-446`、`desktop-facade.ts:330-363`。
- **可验证用例**：合成 profile A 安装并启用市场测试包（本地模拟 download）→ 切 B：`list` 不含 A 的插件、不能启用/回退，且 A 的本地备份不可见 → 切回 A：版本/启用/disabled 技能恢复 → 重启 DB 持久化仍隔离 → 并发切换期间 mutation 被拒 → 本地 ZIP 按选定策略（设备级或账号级）单独断言。已有探针可直接扩为双 profile 用例。

### 2) 补齐 MCP revision 变化后的重绑闭环

- **用户收益**：插件更新/回退后，用户能一键重新绑定远程 MCP 并重新授权；不再“已启用但工具消失”，旧授权/旧地址不会误用。
- **风险**：保留旧凭据的条件必须严格（URL/transport/客户端配置变化则重授权）；需要处理 stale 行的开关、添加同 id 被拒、插件页跳转和并发 generation；不能弱化 `live()` 的严格校验，不能用“自动沿用旧 token”绕过用户同意。测试要证明旧 generation/旧审批调用仍被 `service_changed|stale_approval` 拒绝。
- **需修改模块**：`dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:110-153,254-266`（stale 行提供“重新绑定/删除并配置”、禁用 stale 开关）、`plugins_page.dart:244-263`（连接按钮判 stale 并显示重绑）、`mobile_bridge.dart:105-108`（connect 先校验 revision/重绑而非仅 enable）、Kotlin `McpRegistry.kt:97-171`（新增受控 rebind op，清理/迁移授权和 generation）、`BunnyMcp.kt:37-58`（暴露 op/错误码）、必要时 `bunny-mcp-android.mjs`/`bunny-tool-runtime-v2.mjs` 仅补事件/诊断，不改 live 门禁。官方参考：`mcp/runtime.ts:143-257,382`（reconcile 后旧服务断开）、`plugin-system.ts:384-439`（变更后快照/停用回调）。
- **可验证用例**：合成包 v1 安装并绑定模拟 MCP + 授权 → 本地更新到 v2（新 revision）→ 断言旧行 `connected=false`、runtime `listTools=[]`、旧 targetVersion 调用被拒；UI/桥接 rebind 后新 revision 行可用、需重新登录时不出工具、授权后新 turn `tool_search` 成功；更新改 URL 必须重授权且旧 token 不发送给新 host；禁用/卸载清理行与 pending；导出两个账号仍隔离。

### 3) 统一 V1 容器校验，并修正 `repository()` 的重打包格式

- **用户收益**：本地 ZIP/Git 导入不再静默接受官方不接受的 deflate/扩展 ZIP；Android 的 Git 导出能与官方 STORE-only 合同互通；市场与本地错误一致，便于定位。
- **风险**：已有 deflate 本地包会开始被拒绝（需清晰错误与迁移提示）；不要把官方 64 MiB 上限直接套到移动端（保留 8 MiB/512 项等内存保护并注释差异）；不要对单技能 `user` 原始文本误用 `parsePluginArchive`；`zipSync(level:0)` 需验证输出无 extra/comment 且通过官方 parser，`repository` 的目录/单技能/选择路径不能回归。市场包还应决定启用 OFFICIAL 严格 reader（修复 invalid-app 差异）。
- **需修改模块**：`dsh-go/tooling/bunny-plugins/archive.mjs:20-78`（extract 前增加官方 `parsePluginArchive` 或等价校验，映射 `UNSUPPORTED_COMPRESSION` 等错误）、`:82-99`（按 kind 选择 `OFFICIAL` / `LOCAL_MINIMAX`，或把 strict 参数从上层传入）、`:198-257`（`repository` 改 `level:0` 并验证无 extra/comment）、`mobile.mjs:76-104,500-562`（`parse` 传 kind/source，错误映射，更新/回退同样校验）；测试入口 `dsh-go/tooling/bunny-plugins/{test,mobile.test,store-v10.test}.mjs` 与探针扩展。官方参考：`docs/plugins/package-format-v1.md:175-193`、`archive-format.ts:71-160`、`archive-cache.ts:29-72`。
- **可验证用例**：STORE 有效包通过；deflate 6 的 local install 报 `UNSUPPORTED_COMPRESSION` 且不落库；market deflate 同样拒绝；带 archive/entry comment、ZIP64、multi-disk、extra field、CRC 错误的 ZIP 拒绝；`repository()` 列表/选择后输出可被 `parsePluginArchive` 接受；单技能 `user`/既有 Agent 插件导入回归；8 MiB 边界与 512 项上限仍生效并给出明确错误；市场 invalid-app 按选定策略断言。

### 4) 把 unsupported/diagnostic 变成人类可读说明并固化 Hooks/Apps 边界

- **用户收益**：用户一眼知道“哪些能力已启用、哪些永远不会在 Android 执行、还需要什么操作”，不再面对 `MCP_HEADERS`、`hostBindings` 原始列表；降低误装/误以为失效的支持成本。
- **风险**：文案映射不能吞掉原始 code（未知 code 保留 fallback 和可复制文本）；要与市场页 `market_compatibility.dart` 合并避免两套口径；不要把“不支持”误写成“安装失败”（混合包允许启用部分能力）；保持 Hooks/Apps/Host Binding 不执行的安全边界，不能为了消除 unsupported 而接入命令执行。
- **需修改模块**：`dsh-go/app/lib/bunny/plugin_compat/plugins_page.dart:198-269`（尤其 :264-269 与卡片状态分层）、`git_import.dart:121`、`market_compatibility.dart:3-42`（或同目录新增共享映射/扩展方法，保持现有公开 API）、`mobile_bridge.dart:59-78`（列表投影保留原始 code 与可读原因两组字段）；可选在 `mobile.mjs:463-489` 补充结构化原因（不改变现有 `unsupported` 数组兼容）。参考：`archive.mjs:147-191`、`mobile.mjs:620-632`、`official/docs/plugins/package-format-v1.md:53-96`。
- **可验证用例**：合成 mixed-all 包 UI 显示分组中文原因（Hooks 未执行、Apps 不支持、Host Binding 不支持、stdio/静态 headers 未加载）且保留原 code 可展开；未知 code 显示 fallback；app-only 包显示“当前设备不支持”且开关禁用；纯技能包无虚假警告；所有既有 `unsupported` JSON 字段保持兼容；回归探针证明 Hook 命令从未执行、snapshot.hooks 恒为 `[]`。

### 5) 为 Android 用户自建 MCP 提供 401 挑战/元数据发现引导（分阶段，非 OFFICIAL 插件兼容阻塞项）

- **用户收益**：远程 MCP 返回 401 时能提示资源元数据/授权范围并预填或引导配置，减少手填 clientId/authorize/token/revoke/scope 的错误；未来兼容非 OFFICIAL 插件来源时具备安全基础。
- **风险**：SSRF/开放重定向/私网探测是核心风险，必须沿用官方思路：逐跳校验 HTTPS（仅显式本地调试可放宽 loopback）、限制重定向次数与超时、禁止解析到 private/link-local/未知 host、限制元数据响应大小；OAuth 客户端注册/客户端密钥不能落明文日志；state/PKCE/verifier/pending 需与现有 `McpRegistry`/Vault/账号 profile 隔离，取消/拒绝/超时后清理 pending 与无效 token；首期不要自动绕过用户确认或静默替换手动字段。官方 OFFICIAL 插件本身不使用 OAuth，避免把此需求误做成插件市场依赖。
- **需修改模块**：`dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:272-309`（展示挑战/预填建议与确认）、Kotlin `McpRegistry.kt:97-218`（pending/discovery 状态、受控更新、generation）、`McpExchange.kt:69-116`（401 响应头解析并回传 challenge，注意只读取安全头/大小限制）、`BunnyMcp.kt:37-86`（新 op/稳定错误码/no exception text）、`dsh-go/tooling/bunny-plugins/bunny-mcp-android.mjs` 或 `bunny-mcp-transport.mjs:31-35`（将 challenge 安全传给 UI，不泄 token）。官方参考：`agent-modules/mcp/src/runtime/auth.ts:11-24,51-62`、`local-runtime-v2/src/service/mcp/oauth/discovery.ts:1-15,47-101,160-297`、`plugin-system/mcp/oauth.ts:27-36,99-168`；Android 现状：`McpExchange.kt:108-110`、`McpRegistry.kt:97-218`。
- **可验证用例**：本地假 HTTP 服务返回 401 + `WWW-Authenticate: Bearer resource_metadata="https://.../metadata"` → 仅解析/提示，不自动发请求；开启阶段 2 后只允许白名单 HTTPS 端点、拒绝 http/重定向到未知 host/私网 DNS；authorize 端返回 code → state 匹配后换 token；拒绝/取消/超时后 pending 与 verifier 清空；无 refresh token 时过期转 auth_required；账号 A/B 授权隔离；日志不含 token/client secret。由于该路径未实现，本轮没有动态证据，建议独立小 PR 分阶段验证。

## 7. 动态复现、静态观察与未执行项（汇总）

### 动态复现

- `probe-package-parity.mjs`：13 个合成包，`CHECKS_FAILED=0`；详见 [evidence.md](evidence.md)。
- `probe-skill-lifecycle.mjs`：10 个 ok，退出码 0；覆盖安装启停、目录/正文分离、回执门禁、分页与越界、会话/角色、scope、逐技能禁用、加载中撤销、更新预览/冲突/回退、市场四重校验与无回退。
- `probe-snapshot-runtime.mjs`：6 个 ok，退出码 0；覆盖官方读取 hooks/apps/MCP、Android 快照过滤、`androidMcp` 标记、显式授权调用、禁用撤销、重新启用恢复，hooks 仍为零执行。
- 基线测试动态计数（原样与宿主兼容副本分别记录）：`bunny-plugins` 原样 72/27 pass/45 fail（Windows 路径问题，均 INVALID_SKILL 级联），临时兼容副本 72/72；`bunny-plugins` `TEST_BUNDLE=1 test.mjs` 26/26；`android-node-probe` 三文件原样 34/33 pass/1 fail（`test-bunny-tool-runtime-wiring.mjs:114` INVALID_SKILL），临时兼容副本 34/34。详见 [evidence.md](evidence.md)。

### 静态观察

- 账号作用域隔离缺口（4.2）；MCP revision 重绑缺口（4.4-A）；401/元数据发现缺口（4.4-B）；Hooks/Apps/Host Binding 执行边界（4.5）；unsupported 原样展示（4.6）；本地/市场严格度与移动上限差异（4.1）；Stale MCP 开关未禁用（4.4-A）；`expectedRevision` 仅在非空时校验（4.2）。
- 官方桌面运行时路径、官方 Hooks/Apps 执行器、Host Capability 准入、官方通用 OAuth discovery 的源码行为均来自固定源码阅读，未启动官方运行时验证。

### 未执行项及阻塞原因

| 项目 | 状态/原因 |
| --- | --- |
| V11 集成复验 | **未执行**：尚未收到主控 V11 集成 SHA；本报告不能声称验证 V11 |
| 原样 POSIX 语义测试 | 未执行：本机无 WSL 发行版/Docker，无法在 Linux 语义下复跑 Preview 构建/三进程 Python 测试（`test-store-preview.py`、`test-bunny-mcp-chain-preview.py`） |
| Flutter/Dart 测试（含 QA 记录的 Preview 测试） | 未执行：本机无 `flutter`/`dart`，无法独立复核 `docs/qa/bunny-v10-plugin-ui.md` 等记录的计数 |
| Kotlin JVM 测试（McpMobileTest / CalendarWindowTest / DeviceConnectorTest 等） | 未执行：无 `kotlinc` 及 Kotlin/JVM 测试依赖（仅有 Java 17.0.10） |
| Android APK 构建/安装/真机 | 未执行：本轮按要求不连手机、不打 APK；无设备侧/Flutter 行为证据 |
| 官方桌面/Tauri/Electron 运行时 | 未执行：只读固定源码与 reader/archive 生成物，未安装/启动官方桌面，未执行包内 Hooks/Apps/Connector |
| 真实账号、市场 CDN、OAuth、外部 MCP、付费模型 | 未执行：按要求只用合成账号、临时目录、本地模拟传输、假模型，不访问生产服务、不发送外部消息 |
| Windows 原始生成物 72/34 测试全绿 | 未能以原样生成物达到：Windows 宿主 memfs POSIX 路径 vs `path.sep` 问题；兼容副本证明逻辑通过但不等同原样/POSIX/Android 结果 |

## 8. 剩余风险与 V11 复验

- **样本范围**：13 个合成包覆盖主要门禁/差异，但不是全部 schema 属性、全部压缩异常或所有 marketplace 仓库形态；生命周期/运行时探针也是最小关键路径，不替代完整回归套件。
- **Windows 兼容副本**：`probe-lib.mjs` 在 win32 生成的 `mobile.win32-compat.mjs` 只做三处路径归一化，未写回仓库；可能掩盖其他平台路径差异。最终应在 Linux/Android CI 或真机环境复核原始生成物和 Preview/原生链路。
- **静态结论需代码评审确认**：账号作用域、MCP 重绑、OAuth 发现、UI 映射均未动态执行 Kotlin/Flutter；修复时要补原生/Kotlin 与 Flutter 测试，不能仅依赖 Node 探针。
- **安全边界不可回退**：Android 不应为追平官方 Desktop 而允许包内命令 Hook、Apps/Host 任意能力、stdio/自定义 headers 或明文凭据；OAuth 发现实现要按官方 guarded fetch 思路重新设计与安全评审。
- **V11 待复验**：收到主控 V11 集成 SHA 后，应在同一独立探针集上重新构建生成物、重跑 13+10+6 项并核对 V11 新代码行号/迁移影响；届时另开报告更新，不改写本 V10 基线结论。
