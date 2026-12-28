# V11 本地插件兼容矩阵（V10 基线对照）

基线：`fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`，分支 `qa/v11-fixtures`。  
官方公开源码 pin：MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`；WebUI pin `78ff70e617f6a778b799f2759d4b362de9fa512f`。  
**V11 集成 SHA 尚未提供，本矩阵只验证 V10 基线，不代表已验证 V11。**

## 阶段覆盖边界

| 阶段 | 官方公开源码（动态） | Bunny V10（动态） | 说明 |
|---|---|---|---|
| 解析 | 已运行：`readMiniMaxPluginPackage`、`readAgentPluginPackage`、`SkillRegistry` 对同一批 ZIP/目录/独立 Skill 解析 | 已运行：`mobilePlugins(db, true)` 的 `repository`/`install` 解析路径 | 官方解析结果与 Bunny 解析结果逐项比较 |
| 安装 | N/A（未执行官方运行时安装） | 已运行：ZIP/本地 Git 仓库浏览、确认、安装、默认关闭、列表 | 不把官方解析等同于官方安装 |
| 启用/禁用 | N/A | 已运行：`enable` 开关、插件级与技能级禁用隔离、重启/新 turn 视图 | 检查 `runtimeSnapshot` 与 `turn()` |
| 工具可见 | 仅解析阶段看到 `declaredTools`；官方运行时工具目录未执行 | 已运行：MCP-only `turn()=null`、`androidMcp.sources`、`tool_search` 只返回声明工具、`mcp_invoke.service.enum` | 官方工具运行可见性不做推断 |
| 批准 | N/A | 已运行：协调器审批卡、拒绝不联网、批准后执行、重复授权拒绝 | 对 `tool_search`/`mcp_invoke` 检查权限模式 |
| 调用 | N/A | 已运行：模拟原生传输边界 → 自写回环 echo MCP → `echo:synthetic-hello` | 夹具声明 HTTPS 合成域名，边界内映射到回环；原生层只见合成域名 |
| 更新/回滚 | 已运行 v1/v2 两版本解析；运行时更新/回滚 N/A | 已运行：`previewUpdate`、冲突检测、更新后默认禁用、`canRollback`、`previewRollback`、回滚后默认禁用 | 含跨版本技能/服务器/声明工具变化 |
| 卸载 | N/A | 已运行：`delete` 后 runtime、skills、list 清理；旧 turn/runtime 失效 | hooks-only/app-only 也可安装后删除 |

## 逐夹具结果

| 夹具 / 用例 | 官方解析器（动态） | Bunny 加载/生命周期（动态） | 差异与边界 |
|---|---|---|---|
| `fixtures:zip-integrity`（12 ZIP） | 不适用 | 12/12 从文字源重建后与提交 ZIP 逐字节一致，与 `SHA256SUMS.json` 一致 | 无差异；确定性 ZIP 可供两套解析器重复读取 |
| `fixture:standalone-pure-skill`（`v11-pure-standalone-repo.zip`） | `SkillRegistry` entries=`[v11-pure-standalone]`，diagnostics=`[]` | `repository kind=user` 浏览 `[v11-pure-standalone]`；plan name/skills 正确；安装 `skill:v11-pure-standalone`，插件列表为空；技能默认禁用；启用后 prompt 可见、load/read 成功；禁用后 `turn()=null`；删除后技能消失 | 合法独立 Skill 的名称/内容一致；独立技能不产生 plugin 行是产品既有设计 |
| `fixture:pure-skill-plugin`（`v11-demo-pure-skill.zip`） | MiniMax V1，`name=v11-demo-pure-skill`，`version=1.0.0`，`skills=[pure-guide]`，`servers=[]`，diagnostics=`[]` | 安装 `plugin:v11-demo-pure-skill` 默认禁用；启用后 runtime 技能 `v11-demo-pure-skill:pure-guide`；未 load 读参考文件返回 `SKILL_REQUIRED`；load 后 `skill_list_files=[SKILL.md, references/notes.md]` 且引用可读；禁用后 `SKILL_UNAVAILABLE` 且 `turn()=null`；删除后列表为空 | Bunny 对插件技能加 `<plugin>:` 命名空间；核心技能行为一致 |
| `fixture:agent-skill-plugin`（`v11-demo-agent-skill.zip`） | `source=LOCAL_AGENT_PLUGIN`，`manifestKind=AGENT_PLUGINS_V1`，`skills=[agent-guide]`，diagnostics=`[]` | 安装 `plugin:v11-demo-agent-skill`，启用后 prompt 含 `v11-demo-agent-skill:agent-guide`，load 内容成功；删除后 `turn()=null` | Bunny 能处理 Agent Plugins 1.0 纯 Skill；未执行官方 Agent 运行时 |
| `fixture:mcp-echo-parse-and-visibility`（`v11-demo-mcp-echo-1.0.0.zip`） | `manifestKind=MINIMAX`，server `echo`：`type=http`、`url=https://echo.v11.test/mcp`、`declaredTools=[echo]`、`configKeys=[type,url,description,tools]`，diagnostics=`[]` | 安装 `plugin:v11-demo-mcp-echo`，列表 servers=`[echo]`、unsupported=`[]`；runtimeSnapshot=`[{name:echo,url:https://echo.v11.test/mcp,transport:http,declared:[echo]}]`；MCP-only `turn()=null`；`androidMcp.sources` 识别 `v11-demo-mcp-echo.echo`；可见工具含 `tool_search`、`mcp_invoke`、5 个资源/prompt 列表/读取工具 | 声明 MCP 字段与服务器投影一致；MCP-only 不属于 Skill turn |
| `fixture:mixed-plugin`（`v11-demo-mixed.zip`） | skills=`[echo-guide]`、server `echo`、apps=`[v11demo]`、hooks=1 条 `PreToolUse`、hostBinding `v11-demo.mixed` → `v11-demo.host v1`，`requiredSkills=[echo-guide]`，diagnostics=`[]` | 安装并启用成功；列表 skills=`[v11-demo-mixed:echo-guide]`、servers=`[echo]`、unsupported=`[hooks, apps, hostBindings, "v11_demo_mixed → v11-demo.host v1 (echo-guide)"]`；runtime hooks=`[]`、server echo declared=`[echo]`；app provider 不投影；技能 load 后 `ubuntu_scripts=[echo_helper.py]`、`references/help.md` 与脚本文件可见、help 可读；`mcp_invoke.service.enum` 含 `v11-demo-mixed.echo`；删除后 `turn()=null` | 部分支持：保留支持的 Skill+MCP，明确列出不支持的 hooks/apps/hostBindings；不执行 hook 或 app |
| `fixture:hooks-only`（`v11-demo-hooks-only.zip`） | hooks=1 条 `PreToolUse`（`echo v11-demo hooks-only must never execute`），diagnostics=`[]` | 安装成功；列表 unsupported=`[hooks]`；`enable` 抛 `UNSUPPORTED`；`turn()=null`；runtime hooks=`[]`；删除成功 | 官方解析接受纯 hooks 包；Bunny 明确拒绝启用，不执行命令 |
| `fixture:app-only`（`v11-demo-app-only.zip`） | apps=`[v11demoapp]`，diagnostics=`[]` | 安装成功；列表 unsupported=`[apps]`；`enable` 抛 `UNSUPPORTED`；删除成功 | App-only 不在当前 Android 执行范围 |
| `fixture:local-endpoint-policy`（`v11-demo-local-endpoint.zip`） | 接受 server `echo` `type=http` `url=http://127.0.0.1:47211/mcp`、`declaredTools=[echo]`、diagnostics=`[]` | 安装成功，但 servers=`[]`、unsupported=`[MCP_ENDPOINT]`、runtime servers=`[]`、`enable` 抛 `UNSUPPORTED`；`endpoint(url)` 抛 `invalid_url`；`endpoint(url, true)` 返回该回环 URL；`androidMcp.sources()` 对强制快照返回 `[]` | 有意的安全收紧：Bunny 仅允许 HTTPS 远端 MCP；官方解析器接受 HTTP 回环。不是绕过，测试保留拒绝行为 |
| `fixture:missing-dependency-failures` — `v11-demo-missing-skill.zip` | `PLUGIN_PATH_NOT_FOUND: skills/ghost/SKILL.md does not exist` | 拒绝，错误码 `PLUGIN_PATH_NOT_FOUND`；list 为空 | 行为对齐（双方均失败关闭） |
| 同上 — `v11-demo-missing-mcp.zip` | `PLUGIN_PATH_NOT_FOUND: mcp/missing.mcp.json does not exist` | 拒绝，错误码 `PLUGIN_PATH_NOT_FOUND`；list 为空 | 行为对齐 |
| 同上 — `v11-demo-host-binding-missing.zip` | `HOST_BINDING_SKILL_MISSING: Host Binding v11-demo.missing references an undeclared Skill` | 拒绝，错误码 `HOST_BINDING_SKILL_MISSING`；list 为空 | 行为对齐 |
| 同上 — `v11-invalid-standalone/SKILL.md` | `SkillRegistry` 返回 1 个 entry、0 diagnostics（frontmatter 无 description，但正文描述被官方用作 `firstDescription` 回退） | 安装抛 `INVALID_SKILL`（`standalone()` 要求 frontmatter 存在空串外 description） | 兼容差异（见 F2）；Bunny 更严格 |
| `fixture:mcp-echo-cross-version`（v1 → v2 → rollback） | v1：无 skills、server echo declared=`[echo]`；v2：skills=`[echo-guide]`、server echo declared=`[echo,ping]`、server echo2 URL `https://echo2.v11.test/mcp` declared=`[echo]`，diagnostics=`[]` | v1 安装/启用；`previewUpdate` v2：previous 1.0.0 → version 2.0.0，added=`[v11-demo-mcp-echo:echo-guide, MCP echo2]`，removed=`[]`，dependencies=`[MCP echo, MCP echo2]`，unsupported=`[]`，**`ping` 不在 added**；错误 expectedRevision 抛 `CONFLICT` 且旧版保持；确认安装 v2 后默认禁用、`canRollback=true`、`row.added=plan.added`、revision 变化；启用后技能可见/可读；`previewRollback` version 1.0.0；回滚后默认禁用、`canRollback` 消失、`turn()=null`、revision 再变化；重新启用回到 v1 `declared=[echo]`；删除清空 | 生命周期对齐；更新计划缺少“同一 server 的 declared tool 增量”条目（见 F5），revision/runtime 本身已反映变化 |
| `dynamic:mcp-echo-approval-call`（v1 ZIP + 回环 echo） | N/A（官方运行时未执行） | 三种模式下 `tool_search`/`mcp_invoke` 均 `highRisk=true`；审批卡 action=`tool_search`、risk=`high`，问题文本含合成 `https://echo.v11.test/mcp`、不含 `127.0.0.1`；批准前服务器请求 0、拒绝后仍 0；批准后请求依序 `initialize`、`notifications/initialized`、`tools/list`，原生边界 3 次 open 均为合成域名，句柄归零，audit `tool_search ok`；直接 `tool_search` 只返回声明的 `echo`（未声明查询返回 `[]`）；`mcp_invoke` 返回 `echo:synthetic-hello`，`untrusted=true`，服务器实际 `tools/call` 1 次；重复授权被 `stale_approval` 拒绝且不重放；禁用后 `turn()=undefined`、旧 runtime `listTools=[]`、invoke 被拒；删除后清空 | 产品 V10 权限/外部不可信标记/一次性授权行为通过；官方运行时 N/A |
| `fixture:local-git`（本地 Git 两提交） | 确定性提交 `88f0060bc819690f8f9b0a3f8fe1e4f1494bdebc`（v1）、`fcb913fecba43113dfed3293f47883c0b6215c8f`（v2）；`git archive` ZIP SHA-256 `0e03e3bd…`、`ca4352a8…`；官方解析 v1：git-guide + echo declared echo；v2：git-guide/git-extra + echo declared echo,ping | `repository` 浏览 `[plugins/v11-demo-git]`；plan 1.0.0；确认安装 `plugin:v11-demo-git` 默认禁用，记录 git 元数据 `{host:github.com,repo:v11-fixture/v11-demo-git,commit:<v1>,ref:main,selected:plugins/v11-demo-git,subdir:"",path:plugins/v11-demo-git}`；启用；repository 更新 v2：version 2.0.0，added=`[v11-demo-git:git-extra]`，确认后默认禁用、`canRollback=true`、`git.commit=<v2>`；启用后 prompt 含两技能，load `git-extra` 成功；删除清空 | 本地 Git 夹具无需网络即可复现；v1/v2 解析与 Bunny 更新/卸载一致 |

## 结论

- V10 基线下，Bunny 对**纯 Skill（独立 / MiniMax V1 / Agent Plugins 1.0）**、**声明 HTTPS MCP echo**、**混合插件中的 Skill+MCP 子集**、**跨版本更新/回滚**、**审批后调用与卸载**均有可复现通过证据。
- 明确的兼容差异/差距：缺 frontmatter description 的独立 Skill（F2）、本地 HTTP MCP 端点安全拒绝（F3，有意）、Hooks/App/Host Binding 仅报告不支持（F4，部分支持策略）、更新计划不列 declared tool 增量（F5）。
- 官方运行时、V11 集成版本与移动设备验收均未执行，详见 `REPORT.md` 的“未执行项”。
