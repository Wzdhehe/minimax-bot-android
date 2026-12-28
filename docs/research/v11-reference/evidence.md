# V11 Reference · 证据附录（V10 基线）

> 本附录记录本轮实际执行的命令、通过/失败/未执行计数、动态复现明细和静态观察索引。**仅覆盖 V10 基线 `42fed1c6...`；未收到 V11 集成 SHA，V11 未验证。** 证据中不含真实账号、凭据、私有会话、完整第三方源码或用户数据。

## 1. 环境与确定性来源

- 宿主：Windows 10.0.26300 x64，PowerShell 7.7.1，Node v24.14.0（`node:sqlite` 为 ExperimentalWarning，不影响力结果）。
- 基线工作树分支/HEAD：`qa/v11-reference` / `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`；原点远程 `https://github.com/Wzdhehe/minimax-bot-android.git`。
- 固定官方检出：`MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`（package version 0.8.5）。
- 固定 WebUI 检出：`mcode-webui/minimax-code` @ `78ff70e617f6a778b799f2759d4b362de9fa512f`。
- 后续公开版观测（仅观测、未对比）：2026-12-28T17:30:32+08:00 执行 `git ls-remote`：`MiniMax-AI/minimax-code` HEAD/main 仍为 `83d6ef829e74471eef2ab0adfac9fad361c71967`；`mcode-webui/minimax-code` HEAD/main 已为 `940b39322e863f9d22433410a97dd24adbe1d5e1`（本轮未拉取/未构建/未纳入验证）。
- 缓存与临时目录均在本轮独立目录（实际位于 D 盘；报告用 `<tmp>` 代称，不提交生成物/缓存/日志）。公开上游源码只作固定版本研究与生成物构建，仓库仅提交本报告、附录与最小探针脚本。
- 未运行环境：本机无 `flutter`/`dart`、无 WSL 发行版/Docker、无 `kotlinc` 与 Kotlin/JVM 测试依赖（仅有 Java 17.0.10）。

## 2. 基线核对与构建命令

### 2.1 仅用于确认基线的命令（实际执行）

```powershell
git -C <worktree> status --short
git -C <worktree> branch --show-current
git -C <worktree> rev-parse HEAD
# 输出：qa/v11-reference / 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af
```

独立工作树基于 `fix/v10-combined @ 42fed1c6...`；原工作区中用户已有改动未触碰。

### 2.2 固定依赖、生成物与测试（实际命令形式）

```powershell
# 仅安装锁定依赖；缓存指向 <tmp>/npm-cache
Set-Location <worktree>/dsh-go/tooling/bunny-plugins
$env:npm_config_cache = '<tmp>/npm-cache'
npm ci --ignore-scripts
$env:OFFICIAL = '<official-fixed-checkout>'
$env:WEBUI = '<webui-fixed-checkout>'
node build.mjs
# 生成物（均被仓库 .gitignore 忽略，不提交）：
# official.generated.mjs, mobile.generated.mjs, bunny-plugins.generated.mjs,
# account-core.generated.mjs, bunny-account.generated.mjs, mobile-notices.generated.txt

# 原样宿主机测试
node --test --test-reporter=tap mobile.test.mjs test.mjs store-v10.test.mjs > <logs>/baseline-node-tests-2.tap
$env:TEST_BUNDLE = '1'
node --test --test-reporter=tap test.mjs > <logs>/baseline-bundle-tests.tap
$env:TEST_BUNDLE = $null

Set-Location <worktree>/dsh-go/tooling/android-node-probe
npm ci --ignore-scripts
node --test --test-reporter=tap test-bunny-mcp-android.mjs test-bunny-tool-runtime-v2.mjs test-bunny-tool-runtime-wiring.mjs > <logs>/baseline-mcp-tool-tests.tap
```

Windows 宿主兼容复跑（**仅在 `<tmp>` 生成临时副本，不修改仓库/生成物源文件**）：

```powershell
# <tmp>/loader-any.mjs 将 mobile.generated.mjs 的导入重定向到 <tmp>/mobile.win3.mjs；
# <tmp>/mobile.win3.mjs 对生成物仅做三处路径归一化（isInsideRoot、isExternalUserHomeSource、skillRoot 比较）。
node --import file:///<tmp>/loader-any.mjs --test --test-reporter=tap mobile.test.mjs test.mjs store-v10.test.mjs > <logs>/baseline-node-tests-win3.tap
node --import file:///<tmp>/loader-any.mjs --test --test-reporter=tap test-bunny-mcp-android.mjs test-bunny-tool-runtime-v2.mjs test-bunny-tool-runtime-wiring.mjs > <logs>/baseline-mcp-tool-tests-win3.tap
```

本轮探针自身的 `loadMobile()` 也会在 win32 上读取原始 `mobile.generated.mjs` 并在 `V11_TMP` 下生成同类只供宿主的兼容副本（缺少三个替换 marker 时直接抛错），POSIX 宿主直接加载原始生成物。兼容副本结果只证明 Node 逻辑路径，不冒充 POSIX/Android 原始运行结果。

## 3. 基线测试计数（实际结果）

| 命令/对象 | tests | pass | fail | 说明与日志 |
| --- | ---: | ---: | ---: | --- |
| `mobile.test.mjs test.mjs store-v10.test.mjs`（原始字节，Windows 宿主） | 72 | 27 | 45 | 45 个 `not ok` 均含 `error: 'INVALID_SKILL'`；内置 `code-review` 在 memfs POSIX scratch 根与 win32 `path.sep` 下根路径比较失败（生成物 `mobile.generated.mjs` 内嵌技能路径，`standalone` 逻辑）。日志 `baseline-node-tests-2.tap` |
| 同上 + 临时宿主兼容副本 | 72 | 72 | 0 | 仅路径归一化后的逻辑复跑；日志 `baseline-node-tests-win3.tap` |
| `TEST_BUNDLE=1 node --test test.mjs` | 26 | 26 | 0 | 绑定测试；日志 `baseline-bundle-tests.tap` |
| `android-node-probe` 三文件（原始字节，Windows 宿主） | 34 | 33 | 1 | 失败项：`mobile package snapshot exposes safe declared tools and enabled skill transitions only`，`error: 'INVALID_SKILL'`（`test-bunny-tool-runtime-wiring.mjs:114`）；日志 `baseline-mcp-tool-tests.tap` |
| 同上 + 临时宿主兼容副本 | 34 | 34 | 0 | 仅路径归一化后的逻辑复跑；日志 `baseline-mcp-tool-tests-win3.tap` |

宿主兼容性结论：原始字节在 Windows 宿主未能全绿，原因与产品判断无关而是路径分隔约定；本轮不以兼容副本掩盖原始失败，不修改基线测试或产品代码。POSIX/Android 原始字节结果仍需在 Linux/Android CI 或设备环境复核。

## 4. 探针执行命令与实际结果

```powershell
Set-Location <worktree>
$env:V11_TMP = '<tmp>/probe-tmp'
node dsh-go/tooling/bunny-reliability/v11-reference/probe-package-parity.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-skill-lifecycle.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-snapshot-runtime.mjs
```

最终复跑（绝对脚本路径、不改 cwd）实际退出与摘要：

| 探针 | 退出码 | 结果 | 日志 |
| --- | ---: | --- | --- |
| `probe-package-parity.mjs` | 0 | 13 个 case，`CHECKS_FAILED=0` | `probe-recheck-parity.log`（与 `probe-package-parity.log` 同结果） |
| `probe-skill-lifecycle.mjs` | 0 | 10 个 `ok - `，`stepCount=10` | `probe-recheck-lifecycle.log` |
| `probe-snapshot-runtime.mjs` | 0 | 6 个 `ok - `，audit `tool_search:true` | `probe-recheck-runtime.log` |

合计动态检查：13 个包对照 case + 10 个生命周期步骤 + 6 个运行时步骤 = 29 个断言组，全部通过；没有把未执行项计入通过数。

## 5. 动态复现明细

### 5.1 包对照 13 case（`probe-package-parity.mjs`）

每个 case 的合成文件树分别交给官方 `readMiniMaxPluginPackage`（OFFICIAL/LOCAL_MINIMAX）和 ZIP 交给 `parsePluginArchive`；同一个 ZIP 交给 Android `mobilePlugins(db,true)` 做安装、启用、列表和快照。表中“官方”指 OFFICIAL reader，“本地 reader”指 LOCAL_MINIMAX reader；“Android 快照”仅统计启用插件的 server/hook 数量。

| case | parsePluginArchive | 官方 reader | 本地 reader | Android 安装/启用 | Android 快照 / 诊断 / unsupported | 预期 vs 实际要点 |
| --- | --- | --- | --- | --- | --- | --- |
| valid-skill | ok | ok | ok | 安装并启用 | servers=0, hooks=0；prompt 含 skill 元数据、不含正文；unsupported=[] | 符合预期 |
| mixed-all | ok | ok（hooks=1, apps=1, hostBindings=1, mcp=3：remote/local/authed） | ok | 启用 | servers=1（remote/http/declared=[search]），hooks=0；unsupported=[hooks, apps, hostBindings, stdio, MCP_HEADERS, search → search v1 (review)] | 官方可解析/运行面更广；Android 按安全边界只留远程无头 MCP，且原样列出 code |
| mcp-stdio | ok | ok（local:stdio） | ok | 启用 | servers=0, hooks=0；unsupported=[stdio] | 就地过滤，不启动 stdio |
| mcp-headers | ok | ok（authed:http，headers 被官方接受） | ok | 启用 | servers=0, hooks=0；unsupported=[MCP_HEADERS] | 两侧能力边界不同 |
| mcp-http-url | ok | ok（plain:http，URL 为 `http://mcp.example.org/rpc`） | ok | 启用 | servers=0, hooks=0；unsupported=[MCP_ENDPOINT] | 官方 reader 接受，Android 强制 HTTPS |
| mcp-clean | ok | ok（remote:http） | ok | 启用 | servers=1（remote/http/declared=[search]），hooks=0；unsupported=[] | 符合预期（https、无 headers、显式 tools） |
| mcp-auth-field | ok | MCP_SCHEMA_INVALID | MCP_SCHEMA_INVALID | 拒绝：MCP_SCHEMA_INVALID | 未安装 | 两侧一致拒绝 auth 字段 |
| invalid-app | ok | APP_SCHEMA_INVALID | ok（diagnostics=[APP_SCHEMA_INVALID]） | 安装并启用 | servers=0, hooks=0；list diagnostics=[APP_SCHEMA_INVALID]；unsupported=[] | **差异**：市场路径也使用 LOCAL reader 降级接受 |
| app-only | ok | ok（apps=[github]） | ok | 安装成功，启用失败：UNSUPPORTED | servers=0, hooks=0；unsupported=[apps] | 无技能/远程 MCP 时不可启用；符合 V10 边界 |
| hostbinding-missing-skill | ok | HOST_BINDING_SKILL_MISSING | HOST_BINDING_SKILL_MISSING | 拒绝：HOST_BINDING_SKILL_MISSING | 未安装 | 两侧一致拒绝 |
| zero-capability | ok | MANIFEST_SCHEMA_INVALID | MANIFEST_SCHEMA_INVALID | 拒绝：MANIFEST_SCHEMA_INVALID | 未安装 | 两侧一致拒绝 |
| deflate-local | UNSUPPORTED_COMPRESSION | ok（目录读取，不经过 ZIP 容器） | ok | **安装并启用** | servers=0, hooks=0；unsupported=[] | **差异**：本地路径漏掉 STORE-only 容器校验 |
| deflate-market | UNSUPPORTED_COMPRESSION | ok（目录读取，不经过 ZIP 容器） | ok | 拒绝：UNSUPPORTED_COMPRESSION | 未安装 | 市场路径先走官方 parsePluginArchive，所以拒绝 |

### 5.2 技能生命周期 10 step（`probe-skill-lifecycle.mjs`）

| # | 实际输出 step 名 | 关键断言/值 |
| ---: | --- | --- |
| 1 | `installed-default-disabled-then-enabled` | 安装后 `enabled=false`，turn 返回 null；enable 后出现 turn |
| 2 | `prompt-has-metadata-not-body` | prompt 含 `demo:review`/`demo:second` 与 untrusted 说明、正文不出现（promptChars=521）；`t1.read` 返回正文、`untrusted=true`；多余字段返回 `SKILL_UNAVAILABLE` |
| 3 | `load-receipt-gates-files` | 未加载 file 工具返回 `SKILL_REQUIRED`；错误 load 结果不 markLoaded；正确 load 后可列 `SKILL.md`、`references/guide.md`；分页 offset=1/limit=2 返回 `next_offset=3`；`../SKILL.md` 返回 `file_missing` |
| 4 | `receipts-per-session-role-and-clear` | sB/assistant 与 sA/task 不共享回执；`clearSession('sA')` 后 assistant 与新 turn 均重新要求加载 |
| 5 | `user-skill-scope-role` | `agent:assistant:scoped` 仅出现在 assistant prompt，task 不可见且读取 `SKILL_UNAVAILABLE` |
| 6 | `per-skill-disable-removes-from-catalog` | 禁用 single skill 后目录和读取结果都消失，其余技能保留；重新启用后恢复 |
| 7 | `revocation-invalidates-inflight-and-old-turn` | load 进行中禁用插件返回 `SKILL_UNAVAILABLE`、不 markLoaded；旧 turn 移除该插件但保留 `scoped`；新 turn 需重新加载（file 返回 `SKILL_REQUIRED`） |
| 8 | `local-update-resets-enabled-keeps-disabled-skill` | `previewUpdate` 校验 previous/revision；错 previous/expectedRevision 为 `CONFLICT`；同版本不同 bytes `CONFLICT`；成功更新为 1.1.0、`enabled=false`、保留已禁用技能、`added=['demo:added']`、`canRollback=true`；重新启用后正文为 V2 且仍缺已禁用技能 |
| 9 | `rollback-restores-v1-stays-disabled-for-write-and-disabled-skill` | 预览 1.1.0→1.0.0，错 revision `CONFLICT`；成功回退后 `version=1.0.0`、`enabled=false`、`canRollback` 消失、再次回退 `CONFLICT`；已禁用技能不复活；重新启用后正文为 V1 |
| 10 | `market-validation-and-no-rollback` | 错 sha/过期报 `ARCHIVE_MISMATCH`，错 digest 报 `TREE_MISMATCH`，错版本报 `PACKAGE_MISMATCH`；成功安装后 `source='market'`、无 `canRollback`、`previewRollback` 为 `CONFLICT`；市场 1.0.0→1.1.0 更新成功并停用；`versions` 输出 update/install/unavailable/installed |

### 5.3 快照→运行时 6 step（`probe-snapshot-runtime.mjs`）

| # | 实际输出 step 名 | 关键断言/值 |
| ---: | --- | --- |
| 1 | `official-package-has-command-hook-and-three-mcp-servers` | 官方 OFFICIAL reader 读取合成包：`{ok:true, hooks:1, apps:1, mcp:['remote:http','local:stdio','authed:http']}` |
| 2 | `runtime-snapshot-projects-only-https-no-headers-server-and-no-hooks` | Android 启用后快照 1 个插件：`hooks=[]`、`servers=[{name:'remote',url:'https://mcp.example.org/rpc',transport:'http',declared:['lookup']}]`、revision 为 64 位 hex |
| 3 | `android-mcp-sources-projected` | `device.sources()` 只输出 `{id:'demo.remote',plugin:'demo',revision:...,url:...,transport:'http',declared:['lookup']}` |
| 4 | `runtime-invokes-synthetic-mcp-after-explicit-grant` | 假 client 收到 `catalog`、`open`、`read`、`close`；显式 grant `{allow:true, action:'tool_search', requestId:'perm_synthetic01', targetVersion}` 调用成功，结果含 `mcp__demo.remote__lookup`；远端方法序列为 `initialize, notifications/initialized, tools/list`；无残留 handle；hook 事件 0；audit `tool_search:true` |
| 5 | `disable-plugin-publishes-close-and-revokes-running-runtime-list-prepare-invoke` | 禁用后 `enabled=false`、`sources=[]`、runtime `listTools()=[]`、`prepare` 抛 `service_changed`、旧版本授权 invoke 被拒 `service_changed|stale_approval`（默认 publish 回调为 `device.close()` 模拟） |
| 6 | `re-enable-resync-restores-runtime-with-hooks-still-empty` | 重新启用后新 turn runtime 恢复 `tool_search`，`hooks=[]` 仍不执行任何包内命令 |

说明：探针的 `scripts/notice.cjs` 与 Hook 配置只用于验证官方读取/Android 过滤，不提供执行入口；`hookEvents=0` 与 `snapshotHooks=0` 是实际观察结果。未网络访问：`model.stream` 与 MCP client 均为内存模拟。

## 6. 静态观察索引（未动态执行）

| 观察 | 官方侧文件/符号/行号 | Android 侧文件/符号/行号 | 严重度/去向 |
| --- | --- | --- | --- |
| 官方 OFFICIAL 插件按 scope 隔离安装状态 | `plugin-system.ts:364-446`（captureOfficialScope/applyOfficialMutation/listOfficialPluginInstallations）、`desktop-facade.ts:330-363` | `mobile.mjs:108-120` 表无 owner/profile；`mobile.mjs:96-120` 构造无 profile；`bunny-preview.mjs:468-469` 未传账号 | 高；第 1 项建议 |
| 原生 MCP 行 revision 变化后无重绑动作 | `mcp/runtime.ts:143-257,382`（变更后重算/断开旧服务） | `McpRegistry.kt:97-171`（add 拒绝已有 id；enable/disable 仅切布尔）；`mobile_bridge.dart:33-47,105-108`；`plugins_page.dart:257-261`；`mcp_page.dart:110-153,254-266` | 高；第 2 项建议 |
| 本地容器校验/重打包与官方 V1 不一致 | `archive-format.ts:71-160`；`docs/plugins/package-format-v1.md:175-193` | `archive.mjs:20-78,82-104,254`；`mobile.mjs:76-104`（对比 :82-86） | 中高；第 3 项建议（其中 deflate 已动态证实） |
| 市场路径也使用 LOCAL_MINIMAX 降级读取 | `minimax-reader.ts:189-223`（OFFICIAL 严格 vs LOCAL 诊断）；`package-storage.ts:265`（OFFICIAL 缓存读取） | `archive.mjs:91-95`；`mobile.mjs:76-104` | 中；并入第 3 项 |
| 移动资源上限比官方严格 | `docs/plugins/package-format-v1.md:175-193`（64MiB/2048/1024/16MiB/64MiB） | `archive.mjs:20-78`（8MiB/512/4MiB/16MiB） | 中低（取舍）；第 3 项边界文档 |
| 未支持/诊断原样展示 | 官方输出结构化诊断 `minimax-reader.ts:189-223,327-395`；格式约束 `docs/plugins/package-format-v1.md:53-96` | `plugins_page.dart:198-269`（:264-269 原样 join）；`git_import.dart:121`；`market_compatibility.dart:3-42` 另一套口径 | 中；第 4 项建议（data 由动态证实） |
| Hooks/Apps/Host Binding Android 不执行 | `local-turn-plugin-hooks.ts:291-374`；`coordinator.ts:96,222,535`；`runner.ts:51-176`；`command-executor.ts:55-64`；`app/runtime.ts:45,130,178-188`；`host-capability/registry.ts:93-113`；`local-turn-plugin-capabilities.ts:213-221` | `archive.mjs:165-191`；`mobile.mjs:620-632`（hooks 硬编码 []）；`bunny-mcp-android.mjs:65-99`；`bunny-hooks-lifecycle.mjs:3-94`（仅宿主 deny 规则） | 边界保持；第 4 项说明 |
| MCP OAuth 发现差异（仅通用 MCP；OFFICIAL 不走 OAuth） | `plugin-system/mcp/oauth.ts:27-36,99-168`（排除 OFFICIAL）；`agent-modules/mcp/src/runtime/auth.ts:11-24,51-62`；`mcp/oauth/discovery.ts:1-15,47-101,160-297`；`mcp/oauth/service.ts:446-453`；`mcp/config.ts:171-190` | `McpExchange.kt:108-110`；`bunny-mcp-transport.mjs:31-35`；`McpRegistry.kt:17,97-218`；`mcp_page.dart:272-309`（手动 OAuth 字段） | 中（用户自建 MCP，非 OFFICIAL 阻塞）；第 5 项建议 |
| 更新安装的 `expectedRevision` 可空 | 官方 mutation 以 registry authoritative response + scope 绑定（`desktop-facade.ts:330-363`） | `mobile.mjs:541-542` 仅在非空时校验 | 低；次要 |
| 依赖表达：官方结构化闭合 vs Android 更新计划 | `schemas/plugins/plugin-v1.schema.json:7-171`；`docs/plugins/package-format-v1.md:264-293`；`docs/plugins/host-bindings.md:10,43,53,122-135`；`minimax-reader.ts:98-109`；`host-capability/registry.ts:93-113` | `archive.mjs:186-190`（hostRequirements）；`skill-snapshot.mjs:26-47`（Ubuntu / MCP name dependencies、unsupported）；`plugins_page.dart:35-70`（确认框展示与提示） | 已说明；第 4.7 节，动态未断言 dependencies |

## 7. 未执行项与阻塞原因

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| V11 集成复验 | 未执行 | 尚未收到主控 V11 集成 SHA；本报告只验证 V10 基线 |
| Flutter/Dart/Preview Widget 测试（含 QA 文档记录的测试数） | 未执行/未复核 | 本机无 `flutter`/`dart`；不能独立复跑或复核 QA 文档中的通过数 |
| Linux 语义下三进程 Python 测试（`test-store-preview.py`、`test-bunny-mcp-chain-preview.py`） | 未执行 | 本机无 WSL 发行版/WSL 与 Docker，无法在 Linux 语义运行 Preview 构建/测试 |
| Kotlin/JVM 测试（McpMobileTest、CalendarWindowTest、DeviceConnectorTest 等） | 未执行 | 无 `kotlinc` 及测试依赖（仅 Java 17.0.10） |
| Android APK 构建/安装、真机/模拟器 UI | 未执行 | 按要求不连手机、不打 APK；无设备侧证据 |
| 官方桌面/Tauri/Electron 运行时、官方 Hooks/Apps 执行 | 未执行 | 仅只读固定源码与 Node reader/archive 生成物；无官方桌面环境 |
| 真实 MiniMax 账号/市场 CDN/OAuth/外部 MCP/付费模型 | 未执行 | 按要求只用合成账号、本地临时目录、本地模拟传输和假模型，不访问生产服务、不发外部消息 |
| 原始生成物在 Windows 宿主全绿 | 未达成 | memfs POSIX 路径 vs win32 `path.sep` 导致内置技能路径检查失败；以临时兼容副本验证逻辑并明确标注，不能替代 POSIX/Android 原始结果 |

## 8. 复现注意事项与脱敏

- 合成包只在临时目录读取/解包后删除；SQLite 使用 `:memory:`（生命周期探针）或临时 DB；探针不读取本机 MCode 配置或私人会话。
- 探针/报告不含 API Key、OAuth token、账号 cookie、真实模型/手机数据；下载测试不触网，MCP 用内存 `model.stream` mock。
- 原始日志、生成物、上游检出、兼容副本与缓存均留在 `<tmp>`，不进入提交；仓库只含可审查的脚本与文档。
- 缓存核对：本轮 npm 日志位于 D 盘独立目录 `<tmp>/npm-cache/_logs`（依赖安装缓存同样设在 D 盘）；`%LOCALAPPDATA%\Temp` 近 8 小时无新增临时项。C 盘 `%LOCALAPPDATA%\npm-cache\_logs` 中同时段日志的 cwd 属于其他工作目录/任务，非本轮命令产生，按“只清理自己文件、保留他人数据”原则未删除。下一次复验 V11 时应重新生成对应 SHA 的生成物并复跑所有 29 项断言组，再更新报告。
