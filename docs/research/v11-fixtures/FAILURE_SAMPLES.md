# 最小失败样例与兼容差异（V10 基线）

基线：`fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`，分支 `qa/v11-fixtures`。  
以下均为本实验自写合成夹具；**V11 集成 SHA 未到，未验证 V11**。

## 复跑前置

以下命令在 PowerShell 中从仓库根运行。先执行过一次 `reproduce.mjs` 生成 bundle：

```powershell
$repo = 'D:/mbotapp-qa-v11-fixtures'
$fixtures = "$repo/dsh-go/tooling/bunny-reliability/v11-fixtures"
$shim = "file:///$repo/dsh-go/tooling/bunny-reliability/v11-fixtures/register-posix-path.mjs"
npm_config_cache='D:/mbot-v11-fixtures-cache/npm-cache' node "$fixtures/reproduce.mjs" --no-baseline
```

单用例输出到独立 JSON 文件，不触碰真实插件目录：

```powershell
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case <case-id> `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/min-case.json'
```

每个 `--case` 只执行该用例；临时文件都在 `D:/mbot-v11-fixtures-cache/work-v11/`。

---

## F1. 缺依赖文件（双方都拒绝，行为对齐）

夹具源：

- `dsh-go/tooling/bunny-reliability/v11-fixtures/fixtures/plugins/failures/v11-demo-missing-skill/.minimax-plugin/plugin.json`：声明 `skills/ghost/SKILL.md`，文件不存在。
- 同目录 `v11-demo-missing-mcp/.minimax-plugin/plugin.json`：声明 `mcp/missing.mcp.json`，文件不存在。
- 同目录 `v11-demo-host-binding-missing/`：`bindings/missing-skill.binding.json` 引用未声明的 `ghost-guide`。
- 对应 ZIP：`v11-demo-missing-skill.zip`、`v11-demo-missing-mcp.zip`、`v11-demo-host-binding-missing.zip`。

精确命令：

```powershell
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case fixture:missing-dependency-failures `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/f1.json'
```

| 样例 | 预期（官方解析器） | 实际（Bunny 加载器） | 结果 |
|---|---|---|---|
| 缺 Skill 文件 | `PLUGIN_PATH_NOT_FOUND: skills/ghost/SKILL.md does not exist` | 抛 `PLUGIN_PATH_NOT_FOUND`，list 为空 | 对齐 |
| 缺 MCP 文件 | `PLUGIN_PATH_NOT_FOUND: mcp/missing.mcp.json does not exist` | 抛 `PLUGIN_PATH_NOT_FOUND`，list 为空 | 对齐 |
| Host Binding 缺 Skill | `HOST_BINDING_SKILL_MISSING: Host Binding v11-demo.missing references an undeclared Skill` | 抛 `HOST_BINDING_SKILL_MISSING`，list 为空 | 对齐 |

基线行号与机制：

- 官方缺失路径错误：`packages/local-runtime-v2/src/service/plugin-system/plugin/package/filesystem.ts:245`。
- 官方 Host Binding 校验：`packages/local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts:103-114`。
- Bunny 直接调用官方 reader：`dsh-go/tooling/bunny-plugins/archive.mjs:93`。
- 断言：`dsh-go/tooling/bunny-reliability/v11-fixtures/run-v11-fixtures.mjs:538-553`。

影响：无差异；三方缺依赖均在安装阶段失败关闭，不会留下半安装记录。  
修复建议：无需修复；保留该失败样例作为回归基线。

---

## F2. 独立 Skill 缺 frontmatter `description`（严格度差异）

最小夹具（`dsh-go/tooling/bunny-reliability/v11-fixtures/fixtures/standalone/v11-invalid-standalone/SKILL.md`，全文）：

```markdown
---
name: v11-invalid-standalone
---
# Invalid Standalone Skill

Synthetic failure fixture: the required description field is intentionally absent.
```

精确命令：同上 F1 的 `--case fixture:missing-dependency-failures`，结果 JSON 中键 `standalone-v11-invalid-standalone`。

- 预期（官方 `SkillRegistry`）：1 个 entry、0 diagnostics。官方在 `packages/agent-modules/skills/src/registry.ts:691` 使用 `stringValue(frontmatter.description) ?? firstDescription(body)`；因此正文中的 `Synthetic failure fixture: ...` 成为描述回退，`:703-710` 的 `missing_description` 警告仅在 frontmatter 与正文都没有描述时触发。
- 实际（Bunny）：安装抛 `INVALID_SKILL`。`dsh-go/tooling/bunny-plugins/mobile.mjs:34` 在 `standalone()` 中要求 `typeof fields.description === "string" && fields.description.trim()`，否则直接拒绝；拒绝发生在后续 `SkillRegistry` 之前。
- 相关基线：插件内 Skill 的官方读取器 `packages/local-runtime-v2/src/service/plugin-system/skill/reader.ts:23-27` 同样要求 `description`；差异只出现在独立用户 Skill 的 `SkillRegistry` 回退路径。
- 断言：`run-v11-fixtures.mjs:559-573`。

影响：官方生态中依赖正文描述、未写 frontmatter `description` 的独立 Skill 在官方 `SkillRegistry` 可读取，但 Bunny 独立导入直接拒绝；这是兼容性偏差，不是安全问题。  
修复建议：二选一并写测试固定语义——(a) 为与官方对齐，独立 Skill 允许从正文取回退描述并在无描述时给出明确诊断；(b) 若产品坚持严格 frontmatter，应在 UI/错误里返回可理解的兼容性提示并记录此差异。建议优先 (a)，因为 `name` 仍被校验，且插件内 Skill 仍可保持严格读取。

---

## F3. 本地 HTTP 回环 MCP 端点（产品有意拒绝）

最小夹具：`v11-demo-local-endpoint.zip` 的 `mcp/local.mcp.json` 声明 `type: "http"`、`url: "http://127.0.0.1:47211/mcp"`、声明工具 `echo`。

精确命令：

```powershell
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case fixture:local-endpoint-policy `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/f3.json'
```

（若缓存根不同，把输出路径改成对应 `V11_FIXTURE_CACHE` 下的 `work-v11/f3.json`。）

- 预期（官方解析器）：接受该服务器，`type=http`、`url=http://127.0.0.1:47211/mcp`、`declaredTools=[echo]`、diagnostics=`[]`。基线：`packages/local-runtime-v2/src/service/plugin-system/mcp/config.ts:422` 调用 `isHttpUrl`，而 `:552-559` 的 `isHttpUrl` 同时允许 `http:` 与 `https:`，不拒绝回环。
- 实际（Bunny）：ZIP 可安装，但解析时过滤该服务器并标记 `unsupported=["MCP_ENDPOINT"]`，`servers=[]`、`runtimeSnapshot[0].servers=[]`，启用抛 `UNSUPPORTED`；`endpoint(url)` 抛 `invalid_url`，仅 `endpoint(url, true)` 测试模式允许回环 HTTP；`androidMcp.sources()` 对强制快照也返回 `[]`。
- Bunny 基线：`dsh-go/tooling/bunny-plugins/archive.mjs:159` 仅允许 `https:` 且拒绝 userinfo/query/hash；`dsh-go/tooling/android-node-probe/bunny-mcp-common.mjs:19-33` 的 `endpoint(raw, test=false)`；`dsh-go/tooling/android-node-probe/bunny-mcp-android.mjs:20-24` 的 `sources()` 再次过滤。
- 断言：`run-v11-fixtures.mjs:510-532`。

影响：这是有意的安全边界（防止 MCP 指向本机/局域网明文端点），不是实现错误；与官方解析器存在预期兼容差异。测试通过模拟原生传输边界把合成 HTTPS URL 映射到回环 echo 服务，不削弱产品拒绝行为。  
修复建议：不要放开生产 `https:` 限制；若需要在 UI 展示原因，可把 `MCP_ENDPOINT` 映射为“仅支持 HTTPS 远端 MCP 地址”的明确文案；测试继续保留默认拒绝和 `test=true` 边界断言。

---

## F4. Hooks / App / Host Binding 不支持（范围差异与部分支持）

夹具：`v11-demo-hooks-only.zip`、`v11-demo-app-only.zip`、`v11-demo-mixed.zip`。

精确命令：

```powershell
node --import $shim "$fixtures/run-v11-fixtures.mjs" --case fixture:hooks-only --json 'D:/mbot-v11-fixtures-cache/work-v11/f4-hooks.json'
node --import $shim "$fixtures/run-v11-fixtures.mjs" --case fixture:app-only --json 'D:/mbot-v11-fixtures-cache/work-v11/f4-app.json'
node --import $shim "$fixtures/run-v11-fixtures.mjs" --case fixture:mixed-plugin --json 'D:/mbot-v11-fixtures-cache/work-v11/f4-mixed.json'
```

- 预期（官方解析器）：三个包均解析成功；hooks-only 返回 1 条 `PreToolUse`（命令不执行）；app-only 返回 `apps=[v11demoapp]`；mixed 返回 skill `echo-guide`、server `echo`、app `v11demo`、1 条 hook、hostBinding `v11-demo.mixed → v11-demo.host v1` 且 `requiredSkills=[echo-guide]`，diagnostics=`[]`。基线：`packages/local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts:103-161` 解析并返回 `apps`、`hostBindings`、`hooks` 等。
- 实际（Bunny）：hooks-only 安装成功但 unsupported=`[hooks]`、enable 抛 `UNSUPPORTED`；app-only 安装成功但 unsupported=`[apps]`、enable 抛 `UNSUPPORTED`；mixed 安装并启用成功，保留 Skill+MCP，unsupported 列出 `hooks`、`apps`、`hostBindings` 及 hostRequirement 字符串，runtime `hooks=[]`，app provider 不投影，技能里 `scripts/echo_helper.py` 在本测试中仅验证声明与文件列表/读取，未执行脚本；hook 命令从不执行。
- Bunny 基线：`archive.mjs:165-171` 列出不支持的包能力，`:187-190` 生成 hostRequirements 字符串；`mobile.mjs:613` 仅在存在 Skill 或远端 MCP 时允许启用；`mobile.mjs:620-623` 固定 `hooks:[]`（Android 执行配置不执行包命令）。
- 断言：`run-v11-fixtures.mjs:429-507`。

影响：当前 V10/V11 目标若要求 Hooks 或 App 运行，这是显式缺口；混合包会出现“核心技能/MCP 可用但部分声明未生效”的部分支持语义，若 UI 未明确展示 unsupported 可能引起误解。  
修复建议：继续保持“不执行 hooks、不投影 app”的安全边界；在插件详情与启用确认中展示 unsupported/部分支持；只有收到明确产品需求后再设计 hooks/app 执行器与独立权限模型，不在兼容实验里偷偷执行。

---

## F5. 跨版本声明工具增量未出现在更新计划（低/中风险）

夹具：`v11-demo-mcp-echo-1.0.0.zip` 与 `v11-demo-mcp-echo-2.0.0.zip`；v2 在已有 `echo` server 上新增声明工具 `ping`，并新增 `echo-guide` skill 与 `echo2` server。

精确命令：

```powershell
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case fixture:mcp-echo-cross-version `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/f5.json'
```

- 预期（按能力预览理解）：`previewUpdate` 应提示 v2 新增了技能、server 与已声明工具能力变化；至少不遗漏可能被模型发现的工具面扩展。
- 实际：`plan.added=["v11-demo-mcp-echo:echo-guide", "MCP echo2"]`，`removed=[]`，`dependencies=["MCP echo","MCP echo2"]`，`ping` 不在 `added`（`run-v11-fixtures.mjs:611` 明示断言 `plan.added.includes("ping") === false`）。安装 v2 并启用后，`runtimeSnapshot` 正确出现 `echo` declared=`[echo,ping]` 与 `echo2` declared=`[echo]`。
- 原因基线：`dsh-go/tooling/bunny-plugins/skill-snapshot.mjs:26-32` 的 `capabilities()` 只列 Skill 名、技能文件、hostRequirements、`MCP <serverName>` 与 unsupported；`:35-47` 的 `updatePlan()` 仅对这两个集合做差集，不展开 `declaredTools`。
- 相关生命周期：`mobile.mjs:543-562` 的 `previewUpdate` 返回 `updatePlan` 与 revision；revision 与安装后的 runtimeSnapshot 已包含新声明，比较值会变化（断言 `run-v11-fixtures.mjs:622-627`）。

影响：更新确认页可能低估“已有 server 新增工具”的权限/数据外发面；由于每次远程调用仍需单独审批，且 revision 变化会阻止旧审批复用，实际安全风险可控，但预览信息不完整。  
修复建议：在 `capabilities()` / `updatePlan()` 纳入 declared tool 维度（例如 `MCP <server>:tool <name>` 或结构化 `serverTools` 字段），同步更新 V10 测试与兼容矩阵；若产品决定保持“server 粒度”预览，应在 UI/文档明确说明工具增量不单列，并保留现有单独审批。

---

## 汇总

| 编号 | 样例 | 分类 | 预期/实际 | 处理建议 |
|---|---|---|---|---|
| F1 | 缺 Skill/MCP/Host Binding 依赖 | 对齐失败 | 双方均按固定错误码拒绝 | 保留回归样例 |
| F2 | 独立 Skill 缺 frontmatter description | 兼容差异 | 官方正文回退接受；Bunny `INVALID_SKILL` | 建议对齐官方回退或明确提示 |
| F3 | HTTP 回环 MCP 端点 | 有意安全拒绝 | 官方解析接受；Bunny `MCP_ENDPOINT`/`UNSUPPORTED` | 保持拒绝，完善文案 |
| F4 | Hooks/App/Host Binding | 已知范围差距 | 官方解析接受；Bunny 报告 unsupported（mixed 部分启用） | 明确展示部分支持，不执行 hooks/app |
| F5 | 已有 server 新增 declared tool | 预览信息缺口 | `ping` 不进 `plan.added`；runtime 正确反映 | 建议加入工具级能力差异 |
