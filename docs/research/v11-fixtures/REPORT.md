# V11 本地插件兼容实验报告（V10 基线对照）

> **状态：V10 基线动态对照完成；V11 集成版本尚未收到 SHA，未验证 V11。**  
> 本报告严格区分“动态复现”“静态观察”“未执行项”，不将官方解析器结果写成官方运行时结果，也不把宿主机测试写成 Android 真机验证。

## 1. 基线与交付元数据

| 项 | 值 |
|---|---|
| 基线分支 / SHA | `fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af` |
| 独立分支 | `qa/v11-fixtures` |
| 独立工作树 | `D:/mbotapp-qa-v11-fixtures`（未触碰主工作树 `D:/mbotapp` 及用户现有改动） |
| 官方公开源码 pin | MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`；mcode-webui/minimax-code `78ff70e617f6a778b799f2759d4b362de9fa512f`（沿用 `bunny-plugins/build.mjs`，未改 pin） |
| 运行环境 | Node `v24.14.0`，`win32 x64`（PowerShell），内置 `node:sqlite` experimental warning |
| 缓存根 | `D:/mbot-v11-fixtures-cache`（含固定源码、npm cache、`work-v11`；全部在 D 盘） |
| 动态证据 | `docs/research/v11-fixtures/fixture-results.json`、`baseline-results.json` |
| 文档 | `README.md`、`COMPATIBILITY_MATRIX.md`、`FAILURE_SAMPLES.md`、本文件 |
| 修改范围 | 仅新增 `docs/research/v11-fixtures/` 与 `dsh-go/tooling/bunny-reliability/v11-fixtures/`；不改产品、原有测试、依赖、构建、CI、上游 pin、签名 |
| 最终提交 SHA | 提交后以 `git rev-parse HEAD` 及任务交付消息为准（报告文件无法自包含自身提交后的 SHA） |

## 2. 实验方法与安全边界

- 所有账号、Skill、插件 manifest、MCP 服务器名、Git URL、模型与传输均为合成：`v11-demo-*`、`https://*.v11.test/mcp`、本地临时 Git 仓库；无真实凭据、私人配置、生产服务或市场第三方代码。
- 官方侧使用公开源码固定 pin 的解析器入口：`readMiniMaxPluginPackage`、`readAgentPluginPackage`、`SkillRegistry`（动态）；不运行官方安装/启用/调用运行时。
- Bunny 侧使用真实产品路径：`mobilePlugins(db, true)`（SQLite 内存库、`remote=true` 工具运行配置）、`repository/install/previewUpdate/rollback/enable/delete/runtimeSnapshot/turn`、`androidMcp` 与 `bunny-actions` 协调器。
- 自写 MCP 服务 `echo-mcp-server.mjs` 只绑定 `127.0.0.1` 随机端口，实现 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`（`echo`/`ping`/未声明探测 `undeclared_probe`），无外部副作用。
- 夹具声明合成 HTTPS 域名；仅在测试注入的原生 `client.stream` 边界把已批准的 open 映射到回环 echo 服务，并断言原生边界 `openUrls` 始终是合成域名、不暴露回环。产品对本地 HTTP 端点的拒绝仍单独测试（F3）。
- Windows 测试期使用 `posix-path-shim.mjs`/`register-posix-path.mjs`，仅拦截 `mobile.generated.mjs` 的 `node:path` 导入以匹配 memfs `/scratch`；Android/Linux 不需要该测试垫片，未修改产品代码。
- 不提交第三方完整源码、缓存或原始用户数据；报告中只引用公开源码路径、行号、短摘要与自写合成夹具。

## 3. 动态复现

### 3.1 一键复现入口与命令

从仓库根运行（本机 PowerShell 已验证）：

```powershell
node dsh-go/tooling/bunny-reliability/v11-fixtures/reproduce.mjs --results-dir docs/research/v11-fixtures
```

成功输出末尾：

```text
REPRODUCE PASS fixtureCases=13/13 baselineTests=98/98
```

实际执行步骤（`reproduce.mjs` 输出）：

1. 解析 `build.mjs` pin：official=`83d6ef...`、webui=`78ff70e...`，复用或拉取 D 盘缓存源码。
2. `bunny-plugins` 与 `mobile-runtime-bundle` 使用 D 盘 npm 缓存执行 `npm ci --ignore-scripts`（package-lock 未变时后续运行跳过重复安装）。
3. `OFFICIAL=... WEBUI=... node build.mjs` 成功生成 `account-core.generated.mjs`、`bunny-account.generated.mjs`、`bunny-plugins.generated.mjs`、`mobile.generated.mjs`、`official.generated.mjs` 及 `mobile-notices.generated.txt`。
4. `build-fixtures.mjs --json` 校验 12 个已提交 ZIP 与文字源逐字节一致。
5. 串行执行 V10 基线测试 4 组（每组通过 `register-posix-path.mjs`）。
6. 执行 `run-v11-fixtures.mjs --json` 13 个夹具用例并写入结果 JSON。

可复用的最小单用例命令（需先生成 bundle）：

```powershell
$fixtures = 'D:/mbotapp-qa-v11-fixtures/dsh-go/tooling/bunny-reliability/v11-fixtures'
$shim = 'file:///D:/mbotapp-qa-v11-fixtures/dsh-go/tooling/bunny-reliability/v11-fixtures/register-posix-path.mjs'
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case fixture:mcp-echo-cross-version `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/one-case.json'
```

**冷启动边界记录：** 首次在全新缓存目录 `V11_FIXTURE_CACHE=D:/mbot-v11-fixtures-cache-cold` 成功完成稀疏拉取、构建、98 项基线测试与 13 个夹具；之后用 `cleanup.mjs --all` 清空该缓存再尝试完全从零运行时，遇到外部 GitHub 连接重置/端口不可达（`Recv failure: Connection was reset`、`Failed to connect to github.com port 443`），脚本对 fetch 做了 3 次重试仍失败。这是网络环境阻塞，不是测试断言失败。正式缓存目录全流程通过；清理工作树 `node_modules` 后，正式缓存目录下的 `reproduce.mjs` 再次从 npm 安装 148/284 个包并完整通过，证明依赖安装分支可用。复跑只需网络可达后再次运行同一命令，脚本带重试并会自动复用已成功的固定 pin 源码缓存；空缓存拉取分支在首次冷启动中已实际执行成功。

### 3.2 基线测试结果（V10 基线）

| 运行 | 文件 / 环境 | 通过/总数 | 失败 | 跳过 | 退出码 |
|---|---|---:|---:|---:|---:|
| 1 | `mobile.test.mjs` | 31/31 | 0 | 0 | 0 |
| 2 | `test.mjs` | 26/26 | 0 | 0 | 0 |
| 3 | `store-v10.test.mjs` | 15/15 | 0 | 0 | 0 |
| 4 | `TEST_BUNDLE=1 test.mjs`（bundle 重复覆盖） | 26/26 | 0 | 0 | 0 |
| **合计** | **4 组** | **98/98**（唯一测试 72 + 重复 26） | **0** | **0** | **0** |

证据：`baseline-results.json`（`meta.node=v24.14.0`，`platform=win32 x64`，`shim` 字段说明 Windows 测试垫片）。未修改任何基线测试或断言；未削弱产品权限。

说明：Windows 原生跑移动 bundle 时，memfs `/scratch` 与 win32 `path` 语义不一致导致 `INVALID_SKILL`；本实验仅用测试期 POSIX 路径垫片（`mobile.mjs:35`、`:87`、`:109` 使用 `/scratch`）使基线能在当前 Windows 开发机执行。不得将此垫片或 Windows 结果当作 Android 设备验证。

### 3.3 夹具运行结果（13/13 通过）

`fixture-results.json` 汇总：`total=13`、`pass=13`、`fail=0`、`skip=0`。详细逐项对比见 `COMPATIBILITY_MATRIX.md`，这里列关键动态证据：

| 用例 | 状态 | 关键实测结果 |
|---|---|---|
| `fixtures:zip-integrity` | PASS | 12 个 ZIP 重建验证全部 consistent，SHA-256 与 `zips/SHA256SUMS.json` 一致 |
| `fixture:standalone-pure-skill` | PASS | 官方 entries `[v11-pure-standalone]` & diagnostics `[]`；Bunny browse/install `skill:v11-pure-standalone` → 默认禁用 → enable → load/read → disable `turn()=null` → delete 消失 |
| `fixture:pure-skill-plugin` | PASS | 官方 MINIMAX/1.0.0/pure-guide；Bunny `plugin:v11-demo-pure-skill`，未 load 读文件 `SKILL_REQUIRED`，load 后 2 文件可读，禁用 `SKILL_UNAVAILABLE`，删除清空 |
| `fixture:agent-skill-plugin` | PASS | 官方 `AGENT_PLUGINS_V1`/agent-guide；Bunny 可安装、启用、load、删除 |
| `fixture:mcp-echo-parse-and-visibility` | PASS | 官方 server `echo` http `https://echo.v11.test/mcp` declared `[echo]`；Bunny list/servers/runtimeSnapshot 一致，MCP-only `turn()=null`，`androidMcp.sources` 识别，可见 `tool_search`/`mcp_invoke`/资源与 prompt 工具 |
| `fixture:mixed-plugin` | PASS | 官方返回 skill+echo+app+hook+hostBinding；Bunny 安装启用成功，unsupported 明列 hooks/apps/hostBindings/hostRequirement，runtime hooks `[]`，技能可 load/listing/读 help，`mcp_invoke` enum 含 `v11-demo-mixed.echo`，删除后 `turn()=null` |
| `fixture:hooks-only` | PASS | 官方 hooks 1 条；Bunny install 成功但 unsupported `[hooks]`、enable `UNSUPPORTED`、runtime hooks `[]` |
| `fixture:app-only` | PASS | 官方 apps `[v11demoapp]`；Bunny install 成功但 unsupported `[apps]`、enable `UNSUPPORTED` |
| `fixture:local-endpoint-policy` | PASS | 官方接受 `http://127.0.0.1:47211/mcp`；Bunny install 成功但 server 过滤为 `[]`、unsupported `[MCP_ENDPOINT]`、enable `UNSUPPORTED`、`endpoint()` 默认 `invalid_url`、`sources()` `[]` |
| `fixture:missing-dependency-failures` | PASS | 3 个缺依赖 ZIP 双方以相同错误码拒绝且 list 为空；独立 invalid Skill 官方走正文描述回退接受（1 entry/0 diag），Bunny `INVALID_SKILL` |
| `fixture:mcp-echo-cross-version` | PASS | v1→v2 更新计划（skill+MCP echo2；`ping` 不在 added）、错误 expectedRevision `CONFLICT`、安装 v2 默认禁用/canRollback true/revision 变化、rollback 回 v1、删除清空；官方 v1/v2 解析如矩阵 |
| `dynamic:mcp-echo-approval-call` | PASS | 三种模式 `tool_search`/`mcp_invoke` 均 highRisk；审批卡 URL 仅合成域名；拒绝 0 网络；批准后顺序 initialize/notifications/initialized/tools/list，3 次 open 均为合成 URL，句柄归零；`echo:synthetic-hello` 返回且 `untrusted=true`，重复批准 `stale_approval` 不重放；禁用/删除清理 |
| `fixture:local-git` | PASS | 两次生成提交与 ZIP 哈希一致；官方解析 v1/v2；Bunny repository 浏览/确认安装/启用/更新 v2（disabled + canRollback true）/启用并 load/删除全部通过；本地 Git 用例未执行 rollback |

> 注：上表 `fixture:local-git` 的 Bunny 生命周期是“browse-confirm-install-enable-update(disabled)-enable-load-delete”，不含 rollback；跨版本 rollback 由 `fixture:mcp-echo-cross-version` 覆盖。

确定性本地 Git 夹具证据（两次 `prepareGitFixture()` 结果一致）：

- 提交 1（v1）：`88f0060bc819690f8f9b0a3f8fe1e4f1494bdebc`
- 提交 2（v2）：`fcb913fecba43113dfed3293f47883c0b6215c8f`
- `git archive --format=zip` SHA-256：v1 `0e03e3bd00e6e3a308ed741c17d665c6144759e1b6c95dae3c2fac40dd511cc7`；v2 `ca4352a895d92186f9a06d0cbeaf76fd696f49f9c9986b9eec88ecd23a5f5493`

## 4. 静态观察（源码行号对照）

> 本节为读码观察，不等于动态测试；凡动态也观察到的，以第 3 节 JSON 为准。行号基于上述基线 SHA 与固定官方 pin。

### S1. 独立 Skill 的 description 校验策略不同（对应 F2）

- 官方 `SkillRegistry`：`packages/agent-modules/skills/src/registry.ts:691` 用 `stringValue(frontmatter.description) ?? firstDescription(body)`，找不到才在 `:703-710` 产生 `missing_description` 警告，但仍返回 entry。
- Bunny 独立导入：`dsh-go/tooling/bunny-plugins/mobile.mjs:25-36` 的 `standalone()` 在 `:34` 强制要求 frontmatter description 文本，缺失直接 `INVALID_SKILL`。
- 官方插件内 Skill 读取器 `packages/local-runtime-v2/src/service/plugin-system/skill/reader.ts:23-27` 却要求 description；因此差异集中在独立用户 Skill 的兼容路径。
- 预期/实际：见 F2；影响为独立 Skill 生态兼容性，不是安全漏洞。建议对齐官方正文回退或在 UI 明确提示严格策略。

### S2. 本地 HTTP 回环 MCP 端点：官方解析允许，Bunny 有意拒绝（对应 F3）

- 官方解析：`packages/local-runtime-v2/src/service/plugin-system/mcp/config.ts:422` 使用 `isHttpUrl`，`:552-559` 仅判断 `http:`/`https:`，未拒绝 `127.0.0.1`。
- Bunny 两层拒绝：`archive.mjs:159` 在解析清单时对非 HTTPS/internal 信息记 `MCP_ENDPOINT` 并过滤；`android-node-probe/bunny-mcp-common.mjs:19-33` 的 `endpoint(raw, test=false)` 只允许 https，测试模式才允许回环 http；`android-node-probe/bunny-mcp-android.mjs:20-24` 的 `sources()` 再做一次 `endpoint()` 过滤。
- 结论：这是产品安全收紧，不应“修复”为放行；报告与回归测试保留拒绝断言。

### S3. Hooks / Apps / Host Bindings 的不支持与部分启用语义（对应 F4）

- 官方 `minimax-reader.ts:103-161` 读取并返回 `hostBindings`、`apps`、`hooks`、`agents` 等；固定 pin schema 支持这些能力。
- Bunny `archive.mjs:165-171` 把 `agents/hooks/apps/hostBindings/miniapp` 列入 unsupported（同时保留 hooks 的 event/order 元数据但不投影执行）；`:187-190` 将 hostBindings 转为仅诊断的 `hostRequirements` 字符串。
- `mobile.mjs:613` 允许启用的条件是“有 Skill 或（remote 且）有 server”；因此 mixed 包部分启用，hooks-only/app-only 启用抛 `UNSUPPORTED`。`mobile.mjs:620-623` 的 runtimeSnapshot 固定 `hooks: []`，注释明确 package commands 不在 Android 执行配置内。
- 影响：v11 若要求 hooks/apps 执行属于新功能缺口；在此之前应让用户看到 unsupported/部分支持，并确保不执行包命令。

### S4. 跨版本更新计划的粒度只到 server 名称（对应 F5）

- `skill-snapshot.mjs:26-32` 的 `capabilities()` 返回 Skill 名、技能文件、hostRequirements、`MCP <serverName>` 与 unsupported；不包含 `declaredTools`。
- `skill-snapshot.mjs:35-47` 的 `updatePlan()` 仅比较该集合；所以 v2 在已有 `echo` server 新增 `ping` 时不会出现在 `added`，但安装后的 `runtimeSnapshot` 正确带 `declared: [echo, ping]`（动态已见）。
- 影响：预览少列“已声明但新增”的工具面；单次审批与 revision 变化仍阻止旧授权复用，风险可控但 UI 信息不完整。建议把 declared tools 纳入能力集合或结构化差异。

### S5. 外部 MCP 审批与不可信结果标记（产品既有安全语义）

- `android-node-probe/bunny-actions.mjs:415-417` 对 remote 工具（`tool_search`/`mcp_invoke`）在模式分支前直接返回 `{highRisk:true}`，因此 `default`/`auto`/`bypassPermissions` 均要求批准；`:506` 的权限问题文本带工具名与参数。
- `bunny-mcp-android.mjs:20-24` 只投影启用且可被 `endpoint()` 接受的服务；`:38-66` 的 turn 目录匹配 plugin/revision/url/transport/generation，防止旧目录覆盖新修订；`:106-115` 对每次调用校验授权 action、requestId 前缀、targetVersion 并用 `claim()` 一次性消费；`:124-142` 执行后检查 `current===entry` 防止服务变更后继续调用。
- 动态证据：`dynamic:mcp-echo-approval-call` 已覆盖拒绝零网络、批准后三请求、重复授权 `stale_approval`、禁用后旧 runtime 失效、`untrusted=true`；断言见 `run-v11-fixtures.mjs:659-777`。

### S6. 缺依赖错误码由官方 reader 统一提供

- `archive.mjs:93` 直接调用官方 `readAgentPluginPackage`/`readMiniMaxPluginPackage`，因此缺文件/Host Binding 缺 Skill 的错误码与官方一致（`filesystem.ts:245`、`minimax-reader.ts:108-114`）。
- 动态验证：F1 三组错误码双方对齐，且 Bunny 安装失败后 list 为空。

### S7. Windows 测试环境的 POSIX 路径差异（非产品缺陷）

- `mobile.mjs:35/87/109` 对 memfs 使用 `/scratch` 绝对路径；Node 在 win32 上 `path.resolve` 语义与 memfs 的 POSIX 卷不一致，裸跑会导致合法 Skill 被判 `INVALID_SKILL`。
- 测试垫片只改变 `mobile.generated.mjs` 的 `node:path` 导入（`posix-path-shim.mjs`）；不影响产品 bundle 逻辑；Android/Linux 运行环境不需要。
- 风险：Windows 上的基线测试结论依赖该垫片；Android 真机/Linux Preview 结论单列在未执行项中，不能用本报告替代。

## 5. 最小失败样例摘要

完整夹具、命令、预期/实际与建议见 `FAILURE_SAMPLES.md`：

| 编号 | 样例 | 预期 vs 实际 | 影响与建议 |
|---|---|---|---|
| F1 | 缺 Skill/MCP/Host Binding 依赖 | 双方均以 `PLUGIN_PATH_NOT_FOUND` / `HOST_BINDING_SKILL_MISSING` 拒绝 | 无兼容差异；保留回归 |
| F2 | 独立 Skill 缺 frontmatter description | 官方正文回退接受；Bunny `INVALID_SKILL` | 兼容性偏差；建议对齐官方回退或明确提示 |
| F3 | HTTP 回环 MCP | 官方解析接受；Bunny `MCP_ENDPOINT`/`UNSUPPORTED` | 有意安全拒绝；保持，完善错误提示 |
| F4 | Hooks-only/App-only/Mixed | 官方解析接受；Bunny 报 unsupported，mixed 部分启用 | 已知范围差距；明确展示 unsupported，不执行 hooks/app |
| F5 | 已有 server 新增 declared tool | 更新预览 `ping` 缺失；runtime 已反映 | 低/中风险信息缺口；建议把 tool 纳入能力差异 |

## 6. 未执行项 / 未验证

1. **V11 集成版本复验未执行**：主控尚未提供 V11 集成 SHA；本报告仅代表基线 `42fed1c6...`。收到 SHA 后必须在独立工作树切换并复跑同一 `reproduce.mjs` 与本夹具库，不能沿用本报告结论冒充 V11 验证。
2. **官方运行时未执行**：只运行了官方公开源码的解析器（`readMiniMaxPluginPackage`、`readAgentPluginPackage`、`SkillRegistry`）。官方安装、启用、工具可见、审批、调用、更新、回滚、卸载均为 N/A，未做动态验证。
3. **Android / Linux / Preview 测试未执行**：本机无 WSL/AVD，未运行 Linux Preview 的 Python 测试（`test-store-preview`、`test-bunny-mcp-chain-preview.py`）或 JVM Kotlin 测试；未构建 APK、未连接手机、未在真实 Android 上验证锁屏/切后台/Keystore/原生 WebView。
4. **真实外部通信未执行**：未访问真实 MCP 服务、OAuth、真实账号/Key/付费模型、生产网络或第三方市场；回环 echo 服务仅本地自写。
5. **冷启动网络完全重跑记录**：见 3.1；在最开始全新缓存目录已成功完成源码拉取、构建与全部测试；清空缓存后的再次重跑因当时 GitHub 443 连接失败未完成（脚本已加 3 次 fetch 重试），属于网络可达性阻塞，需在网络恢复后重跑确认从空缓存端到端一次通过。
6. **Node 版本差异**：本机 `v24.14.0`，与仓库文档提到的 24.22.3 不同；使用 `node:sqlite` experimental warning，未因此跳过或削弱断言。

## 7. 剩余风险与建议

- **兼容差异优先级**：F2（独立 Skill description）可能直接影响官方生态导入，建议在 V11 前决定对齐或明确提示；F5（更新预览工具增量）建议补全能力差异；F3/F4 为已知安全边界/范围缺口，继续保持显式拒绝与 unsupported 展示，不应在兼容测试中放宽。
- **官方解析器 pin 升级风险**：本报告绑定了两个公开 pin；上游 schema/reader 变更可能引入新的字段或拒绝规则，升级 pin 后必须重跑同一夹具与更新矩阵。
- **平台未验证风险**：Windows POSIX 垫片、模拟原生 `client.stream` 与回环 echo 不能替代 Android 真机/原生桥/OAuth/真实网络；V11 接线后仍需设备侧验证。
- **网络与缓存风险**：首次复现需要访问 GitHub/npm；本次已见 GitHub 瞬时/持续不可达。脚本在 D 盘缓存固定源码与 npm cache，并带 fetch 重试；网络恢复后可从空缓存重试。`cleanup.mjs` 默认保留固定源码缓存以便 V11 复验，`--all` 可彻底清理。
- **数据与清理**：所有一次性工作目录、node_modules、生成 bundle 与缓存位于 D 盘，`cleanup.mjs` 仅操作工作树内生成物/缓存根；未触碰 `D:/mbotapp`、用户真实插件目录或凭据。

## 8. 交付文件

- 夹具与脚本：`dsh-go/tooling/bunny-reliability/v11-fixtures/`
  - `fixtures/`（文字源）、`zips/`（12 ZIP + `SHA256SUMS.json`）
  - `fixtures-lib.mjs`、`build-fixtures.mjs`、`echo-mcp-server.mjs`
  - `run-v11-fixtures.mjs`、`reproduce.mjs`、`cleanup.mjs`
  - `posix-path-shim.mjs`、`register-posix-path.mjs`
- 文档与证据：`docs/research/v11-fixtures/`
  - `README.md`、`REPORT.md`、`COMPATIBILITY_MATRIX.md`、`FAILURE_SAMPLES.md`
  - `fixture-results.json`、`baseline-results.json`
