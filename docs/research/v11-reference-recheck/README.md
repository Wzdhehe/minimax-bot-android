# V11 集成基线独立复验报告

> **范围声明**：本轮只在独立工作树对 V11 集成基线做研究复验，不实现产品功能，不修改产品代码、原有测试、依赖、构建、上游 pin、CI 或签名。动态结果来自 Windows + Node 24 的独立探针；Flutter/Dart、Kotlin/JVM、Linux/POSIX 与 Android 真机未执行，均在文中单独标注。
>
> 本轮所有插件包、账号、传输与令牌均为合成夹具；未连接真实服务、真实账号、手机或付费模型。探针不记录真实凭据、私有会话或原始用户数据。

## 基线与交付物

| 项目 | 值 |
| --- | --- |
| 复验基线 | `fix/v11-combined` @ `685b0a634403a460a514de7533bb7d2e2426abcb` |
| 独立分支 / 工作树 | `qa/v11-reference-recheck` / `D:/mbotapp-v11-recheck` |
| 官方固定来源（生成物构建） | `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`；`mcode-webui/minimax-code` @ `78ff70e617f6a778b799f2759d4b362de9fa512f` |
| 运行环境 | Windows 10.0.26300 x64，Node `v24.14.0`，npm `11.9.0`，PowerShell 7.7.1；有 Java 17，无 `flutter`/`dart`/`kotlinc` |
| 本轮新增文件 | 本目录的 `README.md`、`evidence.md`；`dsh-go/tooling/bunny-reliability/v11-reference-recheck/` 下 7 个 `.mjs` 与 `README.md` |

可复现的最小脚本在 `dsh-go/tooling/bunny-reliability/v11-reference-recheck/`；执行命令、测试计数、原始日志位置和未执行项见 [evidence.md](evidence.md)。

**动态验证路径边界**：探针直接加载仓库生成的 `official.generated.mjs` / `mobile.generated.mjs` 与 V11 Preview/Node 模块（`mobilePlugins`、`bunny-composer.mjs`、`bunny-preview.mjs`、`bunny-mcp-android.mjs`）。产品正式入口 `dsh-go/runtime/minimax-bot-host/mobile-runtime-entry.mjs:4,22` 走 `@mbot/compiled-host` 打包链，不等于 Preview 的 `bunny-preview.mjs`；因此本报告证明的是 **V11 Node/Preview 装配与生成物逻辑**，不是正式产品 flavor、Flutter UI、Kotlin 原生或真机行为。Android 调试 Preview 通过 `dsh-go/tooling/android-node-probe/test-bunny-store.mjs:533-534` 与 `run-bunny-device.py:103-107` 使用 Preview 入口。

**Windows 结果边界**：Windows 上原始生成物测试因 POSIX 路径分隔符与 win32 `path.sep` 不兼容，出现 57 + 22 个 `INVALID_SKILL` 失败。5 个探针在 win32 上使用 `probe-lib.mjs` 的临时归一化副本（与兼容测试同源），只验证逻辑路径，**不冒充 POSIX 或 Android 原始结果**；原始测试与兼容实验分开见 evidence。

## 结论速览

| 编号 | 问题 | 本轮结论 | 证据强度 |
| --- | --- | --- | --- |
| 1 | 插件存储/备份缺 owner/profile 与账号切换竞态 | **确认**：两张 SQLite 表均无 owner/profile；两个合成账号可互读、互改、互删、互回退；未带 guard 的调用可在切换后提交，Preview 路由与 Dart 桥也未传 guard | 动态（存储，win32 兼容逻辑）+ 静态（路由/Flutter/Kotlin 凭据） |
| 2 | MCP 插件升级/回退后注册 stale | **确认**：升级、回退生成新 revision 后原生行仍是旧 revision；桥接 readiness 为 0、工具不可见；同 id add 返回 `duplicate_service`；`enable` 只改 enabled/generation，`rebind` 不支持；必须手动 forget/remove 后重加 | 动态（真实 JS + Kotlin 契约替身，`kotlinExecuted:false`）+ 静态 Kotlin |
| 3 | 本地与市场 ZIP/清单读取差异 | **部分确认**：本地用 yauzl 接受 deflate，市场先用官方 `parsePluginArchive` 拒绝 deflate；`repository()` 重新打包仍是 deflate 且被官方 archive 拒绝；两个入口的 manifest reader 都固定 `LOCAL_MINIMAX`，无效 App 在市场也被降级为诊断。V11 新增的端点过滤比官方读取器更严格，属于另一类差异 | 动态（24 个合成包，win32 兼容逻辑） |
| 4 | unsupported/diagnostics 等原始代码暴露 | **确认**：列表、更新确认、Git 导入直接把原始 code 拼接展示；后端同时返回 `blockers`。4 项修复原型可映射为中文并保留 raw code | 动态（后端/原型）+ 静态（Flutter） |
| 5 | OAuth 手动配置与失效恢复 | **行为确认，风险分级**：手动填写 clientId/authorize/token/revoke/scope；未登录插件不在 composer；401 后转 rejected、隐藏工具与 composer；重新 login 可恢复；已连接项删除前必须先 forget。缺少 401 元数据发现与一步式 stale 恢复，且 JS 的两个 OAuth 防御检查在当前 `catalog(false)` 形状下基本休眠 | 动态（Kotlin 契约替身）+ 静态 Kotlin/Flutter/JS |
| 6 | V11 加号/斜杠、`composerCatalog`、`selections`、账号代次、引用失效 | **总体正向**：启用后目录可见且已脱敏；选择白名单/32 上限/binding/16 上限/8 UI 上限分层成立；升级、回退、同字节重装、单项停用/重启均使旧引用失效；任务会话与服务 generation 隔离成立。发现 2 个集成缺口：`/plugins` 无 guard（同 1）；Preview 有 `toolRuntime` 时 `deviceMcp` 为 null 导致 composer `snapshot` 为 undefined | 动态（Node/Preview）+ 静态（Flutter/Kotlin，未执行） |

严重度建议：1、2 为高优先级（1 是多账号隐私/完整性问题，2 是升级回退后的可用性阻断）；3 为中（跨入口包策略不一致，可能导致导入/仓库更新失败）；5 为中（恢复路径生硬、手动配置成本高，但 401 门禁本身有效）；4 为中低（可理解性与支持成本，不绕过安全门禁）。

---

## 1. 插件存储与备份缺少 owner/profile

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-account-scope.mjs
```

脚本用同一 `:memory:` SQLite 句柄、两个合成账号 A/B 和三个合成正文标记（`V1_PRIVATE_BODY` / `V2_PRIVATE_BODY` / `B_ACCOUNT_BODY`）驱动 `mobilePlugins(db)`，不访问真实账号。

### 真实运行证据

`probe-account-scope.mjs` 12 项检查全部 ok、退出码 0（日志 `probe-account-scope.log`）：

- `schema-has-no-owner-or-profile`：`bunny_mobile_plugins_v1` 列为 `id, body, checksum`；`bunny_local_previous_v1` 列为 `id, target, body, checksum, size`，均无 owner/profile。
- `account-a-install-upgrade-backup-restart` → `account-b-sees-reads-disables-reenables-a-plugin`：A 安装 v1、启用、升级 v2 生成 backup；B 打开同一 DB 能看到 v2 且 enabled，读到 `V2_PRIVATE_BODY`，并成功 disable/enable。
- `account-b-consumes-a-backup-and-reads-restored-body`：B 直接用 A 留下的 backup 回退到 v1，读到 `V1_PRIVATE_BODY`。
- `account-b-uninstalls-a-plugin-and-backup` → `account-a-restart-after-b-uninstall-sees-nothing`：B 卸载后 plugin/backup 行均归零；A 重启看到 0 行、0 个 composer 项。
- `account-b-installs-own-plugin` → `account-a-sees-reads-disables-uninstalls-b-plugin`：B 安装 `b-only`，A 能读到 `B_ACCOUNT_BODY`、禁用并卸载。
- `store-composer-binding-works-only-when-host-supplies-it`：只有显式给 `composerCatalog/resolveSelections` 传入不同 binding 时才隔离；不传时两边一致。
- `unguarded-preview-call-shape-commits-after-account-switch`：切换账号时调用不带 options 的 `enable`（与 Preview 路由调用形状相同）返回 `error:null, enabled:true, accountAtCommit:B`。
- `store-guard-rejects-switch-when-host-passes-isCurrent`：显式传 `{isCurrent:()=>account==='A'}` 时返回 `ACCOUNT_CHANGED`，未提交。

凭据动态性：本轮没有编译运行 Kotlin，Vault 隔离仅静态确认：`AccountBroker.kt:103` 返回 `profile-<active>` / `local`；`McpRegistry.kt:30-49` 按 `owner==profile()` 读写独立 Vault；`BunnyMcp.kt:23` 使用 `bunny.mcp.v1`。因此探针证明的是 **插件包体/元数据/备份共享**，不是原生 OAuth token 共享。

### 源码位置

- `dsh-go/tooling/bunny-plugins/mobile.mjs:114-125`：建表 SQL 无 owner/profile。
- `mobile.mjs:166-173`：revision 仅由 install/restore id + 内容摘要构成，不含账号。
- `mobile.mjs:317-358`：`composerCatalog` / `resolveSelections` 的 binding 是可选参数，缺省空串。
- `mobile.mjs:541-567`：列表、回退标记、blockers/unsupported 直接从共享 records 计算，无账号过滤。
- `mobile.mjs:627-661`：安装/回退写入共享行；回退直接取 `bunny_local_previous_v1.id`。
- `mobile.mjs:664-678`：删除同时删除 backup 行。
- `mobile.mjs:735-744`：`request(a,{signal,isCurrent}={})` 只有调用方显式传 `isCurrent` 才检查 `ACCOUNT_CHANGED`，`signal` 同理。
- `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1873-1886`：`/plugins` 调用 `plugins.request(body)` 未传 `{signal,isCurrent}`；错误白名单也不含 `CANCELLED`/`ACCOUNT_CHANGED`。
- `dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:22-26,84-96`：`MobileAdmin.request` 只发送 JSON body，没有账号取消/代次选项；`enable/rollback/uninstall` 均走该路径。
- `McpRegistry.kt:30-49`、`BunnyMcp.kt:23`、`AccountBroker.kt:103`：原生凭据按 profile 隔离（静态）。

### 影响范围

1. **多账号隔离（高）**：同一 App 内切换账号是产品已有能力；账号 B 可读取 A 的本地插件技能正文、禁用/卸载/回退 A 的插件，反之亦然。即使原生 OAuth token 不泄露，插件内容本身可能包含私有提示词、组织资料或本地技能，应视为跨账号隐私与完整性边界。
2. **账号切换竞态（中高）**：请求在 A 发起、切换时提交，`request` 默认不检查 `isCurrent`，Preview 与 Dart 桥也未传 guard。当前动态证据是 store 级调用形态 + 路由/桥接静态核对，未跑完整 Flutter/MethodChannel 端到端竞态。
3. **若“设备共享插件”是有意设计**：需要明确记录并以 UI 明示“设备级共享”，同时仍应修复切换竞态；否则与原生凭据按 profile 隔离的语义不一致。探针没有验证同 UID 之外的应用能否读取数据库，不应夸大为跨应用泄露。

### 修复方案

- **存储作用域**：为两张表增加受信任的 `owner`（profile/account id）列，主键改为 `(owner,id)`，所有 list/read/enable/disable/install/rollback/delete/backup/blockers/composer 查询都带 owner；迁移旧行时显式落到设备默认 profile 或引导用户选择，禁止静默混用。`owner` 只能由宿主上下文传入，不能从 JSON body 信任。
- **提交前 guard**：所有修改操作在解析、写入前及提交前检查 `signal.aborted` 和 `isCurrent()`；失败不写入并回滚 backup。Preview `/plugins` 传入当前连接的 signal 与账号代次；Dart/MethodChannel 由原生侧绑定当前账号 epoch，或至少在桥接层传递 epoch 并让 store 校验。为 Preview 错误白名单补 `CANCELLED`、`ACCOUNT_CHANGED`，并在 UI 显示可重试提示。
- **语义选择**：推荐按 profile 隔离（与 Vault 一致）；如果坚持设备共享，则在文档/UI 明确标注，并禁用跨账号危险操作或二次确认。不要把“共享”伪装成按账号隔离。

### 建议回归测试

- 双 profile：A 安装/升级/禁用/卸载/回退后，B 的 list/skills/view/composer/backup 均不可见且不能操作；反向亦然。
- 迁移：旧库无 owner 行升级后可预期归属，重复迁移幂等。
- 竞态：在安装、enable、rollback、delete 的解析/提交之间切换账号或 abort，断言无行/无备份变化并返回 `ACCOUNT_CHANGED`/`CANCELLED`。
- Preview 路由：`/plugins` 传入 guard，切换后返回稳定错误而不是成功；Dart 桥不吞掉该错误。
- 原生凭据：Kotlin/JVM 测试确认 profile A/B 的 `McpRegistry` 行和 Vault token 互不可见（本轮未执行）。

---

## 2. MCP 插件升级/回退后的 stale 注册

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-mcp-rebind.mjs
```

脚本是合成 HTTPS 服务声明 + `androidMcp`（真实 JS）+ `createComposer`（真实 JS）+ `NativeMcpContractDouble`（Node 替身，按 Kotlin 契约实现，不是 Kotlin 执行），并输出 `kotlinExecuted:false`。

### 真实运行证据

9 项检查全部 ok、退出码 0（日志 `probe-mcp-rebind.log`）：

- `v1-registration-works`：v1 启用后 `androidMcp` 发现 `initialize/notifications/initialized/tools/list`，生成 `gen-1`。
- `v2-revision-invalidates-native-row-and-add-duplicate`：升级后旧 rev1=`f2cb...`、新 rev2=`b652...`；升级后 `enable` 返回的 native 行仍是 rev1，generation 变为 `gen-3`；`bridgeReadyCount:0`；`androidMcpToolsAfterUpgrade:"absent"`；同 id `add` 返回 `duplicate_service`；`rebind` op 返回 `unsupported`。
- `delete-then-add-restores-v2`：只有先删除旧行再加 rev2 才能恢复，发现 `mcp__rebind-demo.api__echo`。
- `rollback-creates-new-revision-and-needs-rebind-again`：回退生成 rev3=`c95b...`，恢复版本 1.0.0；不回退重绑则工具仍 absent；同样需 remove+add。
- OAuth 部分：`oauth-unconnected-hidden-from-js-and-composer`、`oauth-login-enables-runtime-and-composer`、`oauth-401-rejects-token-and-hides-service`、`oauth-relogin-recovers-runtime`、`oauth-connected-removal-requires-forget-first`；详见第 5 节。

**证据强度限制**：Kotlin 没有被编译或执行；替身逐条对照 `McpRegistry.kt`（add 拒绝重复 id、enable/disable 保持 revision、remove 需无 access 或 rejected、generation 规则）、`McpExchange.kt:108-110`（401 reject）与 `BunnyMcp.kt:60-86`（稳定错误码）。真实 JS 侧的 `androidMcp`、`mobilePlugins`、`createComposer` 行为是动态执行的；Kotlin 侧需要 JVM/Android 测试复核。

### 源码位置

- `dsh-go/tooling/bunny-plugins/mobile.mjs:166-173`：revision 绑定 installId/restoreId + 内容；升级与回退都会变。
- `mobile.mjs:627-640`：升级写新 `installId`、新 revision、`enabled:false`。
- `mobile.mjs:658-661`：回退写新 `restoreId`、`enabled:false`。
- `dsh-go/tooling/android-node-probe/bunny-mcp-android.mjs:20-24,38-68`：`sources()` 携带 revision；`turn()` 只接受 native service 与 source 的 `id/plugin/url/transport/revision` 全匹配的行；不匹配时工具不进入 runtime。
- `dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:30-50`：`ready` 要求 source 与 native service 的 `id/plugin/revision/url/transport` 全等；过期行得到 0 个 ready。
- `mobile_bridge.dart:104-108`：`connect` 只查找已有 native 行并调用 `mcp('enable')`，不 rebind、不 replace、不存在时直接 `mcp_registration_required`。
- `McpRegistry.kt:103-126`：`add` 要求 owner 下无同 id，并保存 plugin/revision。
- `McpRegistry.kt:128-170`：`enable/disable` 只切 enabled 并递增 generation，不更新 revision；`remove` 要求无 access 或 rejected；未知 op 落入 `error("unsupported")`。
- `McpRegistry.kt:151-164`：`revoke/forget` 清除授权并递增 generation。
- `dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:121-163`：stale 判定要求 source 的 id/plugin/revision/url/transport 全匹配；开关在 `stale && !enabled` 时禁用（stale 且 enabled 仍允许关闭）；stale 时隐藏登录按钮；connected 时只给 revoke/forget，未 connected 才给 remove。
- `mcp_page.dart:258-286`：service 目标页不显示“添加服务”按钮；stale 行存在时用户需要先删除/清除。
- `plugins_page.dart:258-269`：插件卡片“连接/重新连接”按钮只判断 enabled/remote/busy，不判断 stale；`servicePage` 跳转后刷新。
- `bunny-composer.mjs:63-86`：composer 的 `serverMatches` 同样要求 `server.revision === pkg.revision`，stale 服务不会绑定插件引用。
- `BunnyMcp.kt:60-86`：原生错误映射为 `auth_required/timeout/connection_failed/service_changed/...` 等稳定码。

### 影响范围

- **可用性阻断（高）**：本地插件每次升级或回退后，所有已配置的插件 MCP 服务都会 stale；用户看到“插件来源已变化”，工具探索/调用不可用，且“连接/重新连接”按钮不能修复，需要手动进入连接器，删除旧服务再重新添加。OAuth 已连接行还需先“清除本机授权”再删除，步骤更多。
- **安全语义正确但恢复生硬**：rev 改变后不复用旧授权本身是合理的，避免新 revision 继承旧 token；问题在于没有显式、可发现的 rebind/replace 流程，且原生层没有原子替换能力。
- **影响所有升级/回退插件 MCP**：包括普通远程 MCP 和 OAuth MCP；纯技能插件不涉及此路径。探针未执行 Android 真机，Kotlin 实际行为需补 JVM 测试。

### 修复方案

- **原生显式重绑能力**：在 `McpRegistry.control` 增加受控 `rebind`（或 `replace`）op：要求 owner/generation 匹配、旧行 plugin/id 与来源匹配、旧 revision 与当前不同；若旧行有 access 且未 rejected，拒绝并返回稳定码（如 `rebind_requires_forget`），**绝不静默把 token 带到新 revision**；若可替换，原子写入新 revision、新 generation，保留必要的非敏感配置或要求重新配置 OAuth 字段。
- **桥接/UI 编排**：让 `connect` 或一个明确的“重新配置”动作根据 `reconnectPlan` 执行：stale 无 token → remove+add；stale 有 token → 先 forget（用户确认）→ remove+add；非 stale 登录中 → login。UI 不要只给无法成功的 enable。
- **连接器页**：stale 行显示清晰原因和恢复按钮；connected stale 行在执行清除授权前明确提示“将撤销本机授权并重新配置”；删除后自动回到待配置列表，而不是让用户猜测。
- **测试契约**：更新 `mobile_bridge.dart` readiness 与 Kotlin 契约测试，确保 stale 行永远不会被 androidMcp/composer 选中。

### 建议回归测试

- v1→v2 升级：旧 native 行不会被选中；有 `rebind`（无 token）时原子替换为 rev2，工具恢复；有 token 时拒绝并提示 forget，forget 后 replace 为 rev2。
- rollback 到 v1 生成新 revision，同样需要显式重绑，不能复用旧行。
- 同 id add 返回 `duplicate_service` 仅在确实存在当前行时发生；replace 后无重复。
- OAuth stale 流程：stale connected 行必须 forget 才能 remove/rebind；stale non-connected 行可直接 remove+add。
- 并发：rebind/enable/remove 之间 generation 变化时返回 `service_changed` 而不是覆盖。
- Kotlin/JVM（本轮未执行）与 JS contract 双方对齐：`McpRegistry` 新增 op 的错误码与 `mobile_bridge.dart` 展示一致。

---

## 3. 本地与市场 ZIP 压缩格式、manifest reader 差异

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-package-parity.mjs
```

脚本用 24 个合成包，分别检查官方 `parsePluginArchive`、官方严格 reader（`source:"OFFICIAL"`）、官方宽松 reader（`source:"LOCAL_MINIMAX"`）以及 V11 `mobilePlugins`（本地/市场安装 + 启用后的 list/snapshot/composer）。另检查 `archive.mjs:repository()` 重新打包结果。

### 真实运行证据

24 个 case + repository 重打包断言全部通过、退出码 0（日志 `probe-package-parity.log`，共 24 个 case）：

| case | 官方 archive | reader（OFFICIAL / LOCAL_MINIMAX） | 本地/市场 Android 结果 |
| --- | --- | --- | --- |
| `valid-skill` | ok | ok / ok | 本地安装并启用；unsupported/diagnostics/blockers 空 |
| `mixed-all` | ok | ok / ok | 启用；过滤 1 个 HTTPS 无 header server；hooks=0；unsupported=`["hooks","apps","hostBindings","stdio","MCP_HEADERS","search → search v1 (review)"]` |
| `mcp-stdio` / `mcp-headers` / `mcp-http-url` | ok | ok / ok | 启用但过滤服务器（server=0），分别报 `stdio` / `MCP_HEADERS` / `MCP_ENDPOINT` |
| `mcp-auth-field` | ok | 双方均 `MCP_SCHEMA_INVALID` | Android 安装被拒 `MCP_SCHEMA_INVALID`（与官方一致） |
| `hostbinding-missing-skill` / `zero-capability` | ok | 双方报 `HOST_BINDING_SKILL_MISSING` / `MANIFEST_SCHEMA_INVALID` | 同样拒绝（与官方一致） |
| `invalid-app-local` | ok | 严格 `APP_SCHEMA_INVALID` / 宽松 ok | 本地安装并启用；`diagnostics:["APP_SCHEMA_INVALID"]` |
| `invalid-app-market` | ok | 严格 `APP_SCHEMA_INVALID` / 宽松 ok | 市场安装并启用；`diagnostics:["APP_SCHEMA_INVALID"]` |
| `deflate-local` | `UNSUPPORTED_COMPRESSION` | ok / ok（解压后的目录树） | **本地安装并启用** |
| `deflate-market` | `UNSUPPORTED_COMPRESSION` | ok / ok（解压后的目录树） | **市场安装被拒 `UNSUPPORTED_COMPRESSION`** |
| `app-only` | ok | ok | 安装但 disabled `UNSUPPORTED`；blockers `["apps","NO_MOBILE_CAPABILITY"]` |
| `tool-only-remote` | ok | ok | 启用，1 个 server，composer 有 plugin |
| `tool-only-no-remote` | ok | ok | 安装但 disabled `UNSUPPORTED`；blockers `["MCP_UNAVAILABLE"]` |
| `tool-empty-tools` | ok | ok | 启用但 blockers `["NO_DECLARED_TOOLS"]`，composer 空 |
| `skill-disabled-blockers` | ok | ok | 启用后停用唯一技能，blockers `["SKILLS_DISABLED"]` |
| `mcp-port` / `mcp-local-domain` / `mcp-ip-host` / `mcp-query` | ok | ok | 本地安装启用但 servers=0，unsupported `["MCP_ENDPOINT"]` |
| `mcp-uppercase-host` | ok | ok | WHATWG URL 归一化后通过，servers=1 |

重打包证据：`repository()` 返回 ZIP 的首个 local header method=**8 (deflate)**，`parsePluginArchive` 返回 `UNSUPPORTED_COMPRESSION`；候选修复 `fflate.zipSync(files,{level:0, fixed mtime})` 的 method=0，官方 archive 解析成功（digest `sha256-tree-v1:337d030e...`）。

### 源码位置

- `dsh-go/tooling/bunny-plugins/archive.mjs:20-78`：本地/统一提取使用 yauzl，接受 DEFLATE（未限制 method=0），做条目名、大小、CRC 校验；能安全解压 deflate。
- `archive.mjs:82-95`：`parsePackage` 不论 local/market 都调用 `readMiniMaxPluginPackage(root,{source:"LOCAL_MINIMAX"})`，所以严格 reader 的诊断被降级；仅 `kind==="market"` 时在 `mobile.mjs:82-93` 先调用 `parsePluginArchive` 校验摘要，该函数要求 STORE。
- `archive.mjs:147-168`：V11 新增的 endpoint 过滤（HTTPS、无 port/userinfo/search/hash、hostname 正则、拒绝 `.local/.internal/localhost/.home.arpa/.onion`），拒绝原因 `MCP_ENDPOINT` 等。
- `archive.mjs:169-195`：`unsupported` 拼接环境过滤 code 与 `hostRequirements` 字符串；`diagnostics` 取 `d.code`。
- `archive.mjs:258-259`：`repository()` 使用 `zipSync(tree,{level:1,mtime:...})`，仍生成 deflate。
- `mobile.mjs:579-595`：市场安装先校验 sha/expires/tree digest，再用 `parse(kind,...)`；本地不经官方 archive 校验。
- `mobile.mjs:627-661`：安装后统一禁用，回退时从 backup 重新解析。

### 影响范围

- **共享包契约**：仓库导入功能（`repository()`）产出的 ZIP 被官方 V1 archive 解析器拒绝，若未来交给市场/桌面端或走严格导入路径会失败；本仓库本地路径因 yauzl 接受 deflate 而掩盖了问题。
- **入口不一致**：同一 deflate 包，本地导入成功启用，市场下载被拒；用户无法从错误提示理解“为什么本地可以、市场不行”。
- **市场可信度**：市场路径虽校验官方 archive digest，但仍用宽松 `LOCAL_MINIMAX` reader，`invalid-app-market` 被安装并启用（仅带 `APP_SCHEMA_INVALID` 诊断）；这与官方严格读取结果不一致，可能让桌面端拒绝的市场包在设备上以“已启用”状态存在。
- **端点过滤**：V11 的限制是设备安全加固（比官方 reader 更严格），不是单纯 bug；但用户会看到 `MCP_ENDPOINT`，需要可读说明与一致的产品策略。PORT/query/localhost 等被过滤后仍可安装启用插件（只是 server 被丢弃且 unsupported 记录），是否应阻止启用取决于产品策略。

### 修复方案

- **统一 ZIP 容器策略**：把“必须是官方 V1 STORE”作为单一校验函数，在 preview/install 两入口一致执行；`repository()` 改用 `level:0`（修复原型已验证官方 archive 可接受）。如果产品决定本地兼容 deflate，则市场与本地都应明确支持并在存储前归一化为 STORE，或者至少把“仅本地支持 deflate”写进 UI/接口契约，不能让两条路径各自为政。
- **统一 reader 严格度**：Market 使用严格 `OFFICIAL` reader（或显式检查 `diagnostics` 中 schema 错误并拒绝），不要固定 `LOCAL_MINIMAX`。若保留本地兼容，可只对 local 使用宽松 reader 并在 UI 显示本地化警示；推荐两入口严格一致，避免市场包跨端行为不同。
- **端点策略显式化**：保留 V11 的 HTTPS 公网 host 限制（与 Android `PublicWeb.host` 一致），但把 `MCP_ENDPOINT` 映射为具体原因（port、普通域名、query、loopback、IP 等），并在 unsupported 中只显示可读文本/详情；给官方 reader 与 Android 过滤差异补契约测试，明确这是有意的安全边界而非偶然漂移。
- **诊断/升级**：安装前 preview 即校验压缩方式与 reader 诊断；备份/回退沿用同一校验，避免历史宽松包在回退时行为变化。

### 建议回归测试

- 压缩矩阵：STORE vs DEFLATE × local vs market × preview/install/repository 往返；断言一致接受/拒绝与错误码。
- 摘要篡改、CRC 错误、条目数/大小超限、路径穿越、重复大小写文件名。
- Reader 矩阵：无效 App、MCP auth 字段、缺失 Skill、零能力、有效 App 在 local/market 与官方 strict/local 下的结果表。
- 仓库重新打包后用官方 `parsePluginArchive` 校验 method=0 且 digest 稳定（固定 mtime）。
- V11 endpoint：port、query、.local、IP、大写 host、userinfo 各自的结果与可读错误。

---

## 4. unsupported / diagnostics 原始代码暴露

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-package-parity.mjs
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-fix-prototypes.mjs
```

### 真实运行证据

- `probe-package-parity` 输出 `mixed-all` 的 `unsupported` 为原始字符串数组：`["hooks","apps","hostBindings","stdio","MCP_HEADERS","search → search v1 (review)"]`；`invalid-app-local` 的 `diagnostics` 为 `["APP_SCHEMA_INVALID"]`；`tool-empty-tools` blockers 为 `["NO_DECLARED_TOOLS"]`，`app-only` 为 `["apps","NO_MOBILE_CAPABILITY"]`，`skill-disabled-blockers` 为 `["SKILLS_DISABLED"]`。
- `probe-fix-prototypes` 4 项检查全部 ok、退出码 0：`capability-code-labels-keep-raw-code` 把 12 个测试 code 映射为中文标签并保留 raw；未知 code `MCP_FUTURE_UNKNOWN` 原样回退；`search → search v1 (review)` 作为 host requirement 也能识别并保留原文。输出示例：`命令 Hooks（本机不执行）（hooks）；MCP 静态请求头（含凭据，本机拒绝）（MCP_HEADERS）`。

### 源码位置

- `dsh-go/tooling/bunny-plugins/mobile.mjs:541-564`：`list` 返回的 `unsupported` 混合原始 unsupported、`hostRequirements` 字符串与 `"MCP"`；`blockers` 由 `blockers()` 返回。
- `mobile.mjs:703-711`：`blockers` 返回 `MCP_UNAVAILABLE` / `NO_DECLARED_TOOLS` / `SKILLS_DISABLED` / `NO_MOBILE_CAPABILITY` 等原始 code。
- `archive.mjs:169-195`：原始 code 与拼接的 `logicalToolName + " → " + hostCapability.id + " v" + version + " (" + requiredSkills.join(",") + ")"` 直接写入 info。
- `dsh-go/app/lib/bunny/plugin_compat/plugins_page.dart:35-70`：更新/回退确认框直接 `join('、')` 输出 `added/removed/dependencies/unsupported` 原始能力字符串。
- `plugins_page.dart:202-206,272-277`：插件卡片读取 `unsupported` 与 `diagnostics`，作为 `blocked/issues` 直接 `join(', ')` 展示“未加载的能力或诊断”；`blockers` 在该卡片未单独展示（仍从 API 返回）。
- `dsh-go/app/lib/bunny/plugin_compat/git_import.dart:121`：检查更新确认弹窗直接显示原始 `unsupported` 列表。
- `plugins_page.dart:236-238`：`compatibility` 与 `added` 也直接展示原始能力列表。

### 影响范围

- 用户看到 `hooks`、`hostBindings`、`search → search v1 (review)`、`APP_SCHEMA_INVALID` 等开发者 code，难以知道“本机不支持”还是“包损坏/需要配置”，增加支持成本与误判。
- 不绕过安全门禁：这些 code 是展示层问题，后端仍过滤 hooks/apps/非 HTTPS MCP 等；但导出的 JSON 协议需要稳定 raw code，不能破坏兼容。修复应只在 UI/展示层加映射，保留 raw code 供日志/诊断/复制详情使用。
- `blockers` 在 API 中已返回，但当前插件卡片主要依赖 `supported/enabled`，用户可能看到禁用开关却看不到原因（例如 `SKILLS_DISABLED`）；应补可读原因。

### 修复方案

- 在 Flutter 层引入纯函数映射（如 `describeCapability(code, locale)`），对 `unsupported`、`diagnostics`、`blockers`、`added/removed/dependencies`、`hostRequirements` 统一格式化：中文优先、英文次之，未知 code 原样回退并保留 raw；日志/详情可显示 raw。修复原型 `fix-prototypes.mjs` 的 `describeCode/formatCapabilityText` 覆盖已实测 code 并保留 raw，可直接作为产品实现参考（未接线）。
- 列表卡片、更新/回退确认、Git 导入确认统一走同一映射，避免只修一处。
- 对 `blockers` 显示可读原因；解析 `hostRequirements` 的箭头/版本/技能部分，不要改变后端字符串契约。

### 建议回归测试

- 每个已定义 code 的中/英文标签快照；未知 code 回退原文；含中文/箭头/括号的 host requirement 不被误解析。
- Widget/字符串测试：plugins 卡片、confirmPluginUpdate、Git 导入弹窗不再直接出现已知 raw code 作为主文案；API JSON 仍保留 raw code。
- 空列表不渲染占位分隔符；长列表截断/展开不丢 raw。

---

## 5. OAuth 手动配置与失效恢复

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-mcp-rebind.mjs
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-fix-prototypes.mjs
```

### 真实运行证据

来自 `probe-mcp-rebind`（OAuth-only 插件、合成 token endpoint；`kotlinExecuted:false`）：

- `oauth-unconnected-hidden-from-js-and-composer`：`catalog(false)` 中 `enabled:false`（无 `requiresLogin/connected` 字段）；`catalog(true)` 显示 `enabled:true, requiresLogin:true, connected:false, canRefresh:false, canRevoke:true, pending:false, state:"login_required"`；`composerKinds:[]`、工具 absent。
- `oauth-login-enables-runtime-and-composer`：`login` 生成 PKCE 授权 URL；`complete` 换取 token（1 次 token POST），generation 变为 `gen-7`，`state:"authorized"`、`connected:true`，`initialize/notifications/initialized/tools/list` 恢复，composer 出现 `plugin:oauth-demo`。
- `oauth-401-rejects-token-and-hides-service`：调用时模拟 401，返回 `auth_required`，UI state `authorization_rejected`，`connected:false`，`catalog(false).enabled:false`，工具 absent，composer 隐藏。
- `oauth-relogin-recovers-runtime`：再次 login 成功（第 2 次 token POST），恢复工具与 composer。
- `oauth-connected-removal-requires-forget-first`：已连接行 `remove` 被拒 `token_present_remove_rejected`；先 `forget` 清 token 后才可 `remove`。
- 修复原型 `parseBearerChallenge`（4 项检查之一）：解析 `WWW-Authenticate: Bearer resource_metadata=...`，接受合法 HTTPS 公网 URL，拒绝 HTTP、loopback、userinfo、重复参数、非 Bearer。它只是安全解析器原型，不发起网络请求。

### 源码位置

- `dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:293-330`：手动添加服务表单包含 clientId、authorize、token、revoke（可选）、scope（可选），以及回调地址提示 `io.github.bunny.mobile://oauth/mcp`；URL 输入仅校验 HTTPS/无参数/host。没有“发现元数据”入口。
- `McpRegistry.kt:103-126`：add 校验 owner/id/url/transport/clientId 字段；`McpRegistry.kt:138-149` login 生成 state/PKCE，`172-197` complete 校验回调并兑换 token；`151-164` revoke/forget 清除凭据并 generation++。
- `McpRegistry.kt:50-79`：`catalog(ui=false)` 只在 auth 失效时把 `enabled` 折为 false，不输出 `requiresLogin/connected`；`catalog(ui=true)` 才输出 UI 状态字段。
- `McpExchange.kt:108-110`：HTTP 401 且带 access 时调用 `reject` 并抛 `McpAuthorizationRequired`。
- `BunnyMcp.kt:60-86`：异常映射 `auth_required` 等稳定错误码。
- `bunny-mcp-android.mjs:63-65`：JS 检查 fresh 服务的 `requiresLogin/connected`；`bunny-composer.mjs:71`：`serverMatches` 检查 `server.requiresLogin && !server.connected`。但 `catalog(false)` 不提供这些键，所以两处检查在 production 形状下基本恒真/休眠，实际门禁是 Kotlin 将 `enabled` 折叠为 false。
- `mcp_page.dart:121-163`：stale 时隐藏登录；connected 只显示 revoke/forget，非 connected 才显示 remove；已连接行无法直接删除。
- `mobile_bridge.dart:105-108`：`connect` 只 enable 已有行，不会重新 add；stale OAuth 需手动 forget → remove → 重新配置。
- `plugins_page.dart:258-269`：点击“连接/重新连接”仅跳转或调用 enable，不处理 stale 或 OAuth 发现。

### 影响范围

- **手动 OAuth 入门成本高（中）**：用户必须事先知道服务端 clientId、authorize/token/revoke 地址与 scope，且无 RFC 9728 / `WWW-Authenticate` 资源元数据发现；普通用户难以完成配置。现有字段校验只保证 HTTPS/无参数，不自动验证端点可达性或字段正确性。
- **失效恢复可用但不顺手（中）**：401 后门禁生效（工具与 composer 隐藏），用户可在连接器里点登录恢复；但已连接 OAuth 行删除需先 forget，结合 #2 的 stale，升级后要经历多步且没有单一“重新配置”引导。
- **JS/Kotlin 契约不一致（低-中，防御纵深）**：JS 对 `requiresLogin/connected` 的检查收不到字段，当前由 Kotlin `enabled=false` 兜底；若未来 Kotlin 形状变化或其他宿主复用 JS，休眠检查可能误导维护者。
- 未验证真实 OAuth 服务、真实浏览器回调、Android `McpCallbackActivity` 启动流程和网络；探针仅用契约替身模拟 token 交换与 401。

### 修复方案

- **安全元数据发现（产品增强）**：收到 401 时安全解析 `WWW-Authenticate` 的 `resource_metadata`（原型已验证拒绝 http、loopback、userinfo），仅允许 HTTPS 公网地址且限制重定向/大小/超时，再拉取受保护资源元数据预填 authorize/token/revoke 字段；不要自动绕过用户确认或自动发送客户端密钥（公共客户端无密钥）。网络发现逻辑需 Kotlin 侧实现与测试，原型不执行网络。
- **恢复编排**：把 `reconnectPlan` 的产品化版本接入 UI/桥接：stale 无 token → remove+add；stale 有 token → 提示并执行 forget→remove+add；login_required → login；manual → 保持手动配置；ready → 不操作。结合第 2 节原生 `rebind`，避免用户猜测步骤。
- **契约对齐**：让 `catalog(false)` 暴露 `requiresLogin/connected` 布尔或移除 JS 中依赖缺失字段的休眠检查，并加契约测试明确唯一门禁在 Kotlin；建议暴露布尔以保留纵深防御（不包含任何凭据）。
- **手动配置保留**：保留高级手动字段，但增加“从服务发现”按钮和错误提示；字段校验继续拒绝非 HTTPS/带参数/用户信息 URL。

### 建议回归测试

- 401 → rejected → 工具/composer 隐藏 → 重新 login 恢复；401 后旧 generation 的晚到响应/reject 不影响新 login。
- PKCE/state 校验、回调格式、重复参数、过期 pending、错误 token_type、超大响应、网络失败与 revoke 失败。
- forget/remove 前置条件；stale connected 的完整恢复序列；手动字段与发现字段合并的优先级。
- Bearer challenge 解析器：合法/非法 URL、多参数、重复参数、大小写、引号转义；发现请求不访问 loopback/私网（需原生网络测试）。
- JS/Kotlin 契约：`catalog(false)` 是否含布尔字段、androidMcp 对未连接/已拒绝服务的过滤。

---

## 6. V11 新增：加号/斜杠、composerCatalog、selections、账号代次与引用失效

### 最小复现

```powershell
node dsh-go/tooling/bunny-reliability/v11-reference-recheck/probe-composer-v11.mjs
```

### 真实运行证据

`probe-composer-v11.mjs` 12 项检查全部 ok、退出码 0（日志 `probe-composer-v11.log`）：

- `catalog-visible-only-after-enable-and-sanitized`：启用前目录空；启用后 skill + plugin 可见；plugin 目录字段白名单为 `description,id,kind,label,name,revision,source`；description 已去除 `Bearer`/`SECRET_TOKEN`/`/private/`/`<` 等内容；无正文/path/expand/epoch 泄漏。
- `selection-limits-binding-and-whitelist`：32 个输入去重/接受，33 个拒绝；字段严格白名单、拒绝原型污染、字段长度限制；binding 在传入不同 role/profile 时隔离；`composerCatalog` 拒绝 child role 和 >512 binding。
- `createComposer-catalog-bind-reminder`：owner/model/session 绑定；reminder 输出不含正文/凭据/尖括号；snapshot 调用 4 次。
- `binding-owner-model-session-service-generation`：账号 owner 改变、model 改变、service generation 变化均使旧引用 stale（service generation 只影响 plugin 引用，skill-only 引用仍有效）；task1/task2 会话隔离。
- `composer-oauth-gate-and-skill-restore`：未连接 OAuth 不可见，连接后可见，恢复后 skill/plugin 均恢复。
- `preview-send-controller-binds-and-revalidates`：发送控制器绑定 2 个 selections、legacy 无 selections 仍可发送；snapshot 调用 18 次证明重验。
- 引用失效矩阵：`upgrade-invalidates-old-references`、`rollback-invalidates-previous-references`、`delete-and-reinstall-invalidates-references`（同字节重装也失效）、`per-skill-disable-enable-invalidates-references`（停用和重启后旧引用都 stale，新引用有效）。
- `plugin-target-caps-16-skills-and-marks-moreSkills`：20 个技能时 plugin target 保留前 16 个并设 `moreSkills:true`；`references` 的 16 条上限对 20 条输入返回 `composer_reselect`。
- `quarantined-store-fails-closed`：store quarantine 后返回 `composer_unavailable`。

三层上限实测：Flutter UI 8（`composer_picker.dart:228`）、B `references` 16（`bunny-composer.mjs:13`）、A `store.resolveSelections` 32（`mobile.mjs:341`）；这是 V11 文档化的分层限制，未发现隐藏溢出。

### 源码位置

- `dsh-go/tooling/bunny-plugins/mobile.mjs:317-359`：`composerCatalog(role,binding)` / `resolveSelections`；revision token 含 role/binding/kind/id/name/content/changeId；32 条上限与字段白名单。
- `mobile.mjs:703-711`：blockers；`mobile.mjs:735-744`：request guard。
- `dsh-go/tooling/android-node-probe/bunny-composer.mjs:11-33`：`references` 16 条/8192 字节/字段白名单；`:35-187` `createComposer`；`:48` 调用 `plugins.composerCatalog(role)`（不传 store binding，owner/session/model/service 绑定在 `:112-124` 用 snapshot owner 与 services 计算）；`:63-86` `serverMatches` 校验 revision/url/transport/enabled，`:71` 检查 `server.requiresLogin && !server.connected`；`:148-153` 16 skills + `moreSkills`；`:170-187` reminder 转义 `< >`。
- `bunny-preview.mjs:1798-1799`：主发送绑定 selections；`:1871` `/composerCatalog` 走 `composer.catalog`；`:2123-2131` `/task/append` 用 session 绑定 selections；`:2318` 错误映射允许 `composer_reselect/composer_unavailable`（`:114-124` 白名单）。
- `bunny-actions.mjs:1180-1191`：每轮开始校验 selections，失败 `composer_reselect`；`:1353` 远程调用前再次校验。
- `composer_picker.dart:31-49`：Android 账号 `_scope` 读取 status 的 epoch/active/authenticated，在 catalog 前后比较并校验 session；`:83-100` slash token 正则；`:134-147` `validate` 比较 scope 与 revision；`:217-240` 选入、scope 变化拒绝、最多 8 项；`:243-267` 加号底部列表打开；`:281-350` 已选 chips 与 slash overlay；`:373-451` `_List` 读取/重试/重名提示。
- `bunny_home.dart:402-418`：读取 catalog 与 `_checkSelection`；`:1520-1536` 发送前校验并附 selections；`:1752-1765` 重试前重验。
- `bunny_task_detail.dart:703-713`：任务页传 sessionId 与 `composerCatalog` 调用。
- `bunny_preferences.dart:404-411`：插件入口仅在 Android 且 `BUNNY_PREVIEW` 构建时显示。

### 静态观察与缺口

- 加号/斜杠 UI、账号代次比较、重试重验、任务页 catalog 绑定均只做了源码核对：本机无 `flutter`/`dart`，**HANDOFF 记录的 V11 Flutter Preview（260/260）与全量（271/271）用例未在本轮执行**，不能声称动态通过。
- `/plugins` 未传 guard，是第 1 节账号作用域缺口的一部分；composer 自己的 owner/session/model/service binding 正确，但不能替代插件变更路由的账号切换保护。
- `bunny-preview.mjs:476-482` 若注入 `toolRuntime`（或 `toolHost`），`deviceMcp` 被设为 null，而 `:1731-1732` `createComposer({..., snapshot: deviceMcp?.snapshot})` 得到 undefined，`bunny-composer.mjs:37` 将抛 `composer_unavailable`。这是 Preview 装配路径的静态风险；本轮未动态启动该组合，也不代表正式 compiled-host 产品入口。建议为该路径补 snapshot 适配或显式禁用并测试。
- 账号代次在 Flutter 侧有 UI 防护，原生/Node 侧 store 的 binding 依赖宿主传参；不要在后续修改中移除 `createComposer` 的 owner/session/model/service 绑定来“简化”。
- 分层上限 8/16/32 是有意设计；若调整 UI 上限需同步协议预算（16 条与 8192 字节）。

### 修复/加固建议

- 给 Preview `/plugins` 补 signal/账号 guard（同第 1 节）；为 Preview+`toolRuntime` 组合补 composer snapshot 适配或明确不支持并返回可理解错误。
- 保持 `composerCatalog` 的字段白名单与 description 清洗；为新增字段（若未来添加）加显式白名单测试，避免把包正文或凭据带入目录。
- 将 Flutter 的 `_scope` 账号代次检查纳入真实 Flutter 测试与 Android 真机验收；当前仅静态确认。

### 建议回归测试

- 目录：未启用不可见；启用后字段白名单、脱敏、重名冲突排除；quarantine 后 fail-closed。
- selections：0/1/8/16/32/33 边界；重复项同 revision 去重、不同 revision 拒绝；字段注入、原型污染、超长字符串、非对象。
- 绑定：owner/model/session/service generation 变化分别使正确类型引用失效（skill vs plugin 区分）；task session 交叉不可用。
- 失效：升级（增删能力）、回退、同字节删除重装、单项 disable/re-enable、删除插件后旧引用全部 stale，新目录重新选择有效。
- 发送：带/不带 selections；发送中状态切换/目录重载/账号切换；重试时重新校验；reminder 不含正文/凭据/原样尖括号。
- UI（需 Flutter）：加号列表、slash token 边界（光标位置、连续斜杠、空格/换行、中文、超长 82 字符窗口）、底部弹层期间账号/目录变化、最多 8 项提示、保存后重开。

---

## 修复原型（仅研究，未改产品）

`dsh-go/tooling/bunny-reliability/v11-reference-recheck/fix-prototypes.mjs` + `probe-fix-prototypes.mjs` 已验证 4 项候选（退出码 0）：

1. `describeCode/formatCapabilityList/formatCapabilityText`：中文/英文标签映射 + raw 保留 + 未知 fallback。
2. `reconnectPlan`：按 Kotlin 前置条件区分 stale+connected（forget,remove,add）、stale 无 token（remove,add）、login_required（login）、manual、ready。
3. `parseBearerChallenge`：解析 Bearer resource_metadata/scope，拒绝 http、loopback、userinfo、重复参数、非 Bearer。
4. `repackPluginZip`：fflate level 0 固定 mtime，输出 STORE ZIP，通过官方 `parsePluginArchive`。

这些原型没有接入产品代码，也没有替代 Kotlin/Flutter 测试；其价值是验证修复方向可执行、可度量。

## 未执行与剩余风险

- **Flutter/Dart 未执行**：本机无工具链，HANDOFF 记录的 Flutter Preview 260/260 与全量 271/271（不同 wiring 配置）未复跑；加号/斜杠交互、`_scope` 账号代次、`composer_picker` 行为未动态确认。
- **Kotlin/JVM 未执行**：无 `kotlinc`/Gradle 测试环境；MCP stale/rebind、OAuth、Vault 凭据隔离均为 Node 契约替身 + 静态源码，不能作为 Android 原生通过证据。
- **POSIX/Linux/Android 真机未执行**：无 WSL/Docker/Linux SQLite、`test-bunny-store.mjs --preview` 三进程链、Linux npm 构建/测试；未连接手机，未构建 APK，正式产品 flavor 与 `mobile-runtime-entry.mjs` 未跑。
- **Windows 原始生成物测试失败**：57 + 22 个 `INVALID_SKILL` 是 POSIX 路径兼容问题，不能当成业务通过；兼容副本 85/85、56/56 只证明逻辑路径。探针本身也运行在 win32 归一化副本上。
- **Preview 与正式入口差异**：动态证据覆盖 Preview/Node 装配；正式 compiled-host 路径的插件/连接器/composer 接线未验证。
- **安全边界未做渗透**：未验证真实网络、TLS、DNS rebinding、Android PublicWeb.host 原生实现、OAuth 真实授权服务器、跨应用数据库访问；结论只覆盖上述合成夹具和源码。
- **未提交日志/缓存**：原始日志在本轮 D 盘临时目录，报告只摘录脱敏结果；未提交第三方源码、缓存或原始用户数据。

## 复现入口与下一步

1. 按 `dsh-go/tooling/bunny-reliability/v11-reference-recheck/README.md` 准备依赖与生成物（D 盘缓存/临时目录）。
2. 分别运行 5 个探针，核对输出 `ok -` 数量与 `kotlinExecuted:false`。
3. 需要把本报告的修复方向落产品时，优先处理：多账号存储隔离 + 请求 guard（#1）、原生显式 rebind 与 UI 恢复编排（#2）、ZIP/reader 统一策略与 repository STORE 输出（#3）、可读能力标签（#4）、OAuth 元数据发现与契约对齐（#5）。每项先补对应回归测试，再在 Flutter/Kotlin/Linux 环境执行交叉验证。
