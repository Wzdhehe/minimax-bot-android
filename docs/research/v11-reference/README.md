# 电脑 MCode 1 · 官方插件实现对照研究（Android V10 基线）

> **状态：仅完成固定官方实现 × Android V10 基线的独立研究与最小动态探针；尚未收到主控提供的 V11 集成 SHA，未验证 V11。** 本轮不实现产品功能，不修改产品、原有测试、依赖、构建、CI、签名或上游 pin。

## 基线与固定来源

| 对象 | 固定值 |
| --- | --- |
| Android 基线 | `fix/v10-combined` @ `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af` |
| 研究分支 / 工作树 | `qa/v11-reference`（独立工作树；仅新增 `docs/research/v11-reference/` 与 `dsh-go/tooling/bunny-reliability/v11-reference/`） |
| 官方源码 | `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`（0.8.5） |
| WebUI 源码 | `mcode-webui/minimax-code` @ `78ff70e617f6a778b799f2759d4b362de9fa512f` |
| 后续公开版观测（未对比） | 2026-12-28T17:30:32+08:00 `git ls-remote`：官方 HEAD/main 仍为 `83d6ef8...`；WebUI HEAD/main 已到 `940b39322e863f9d22433410a97dd24adbe1d5e1`，未拉取/对比，固定构建仍使用 `78ff70e...` |

报告中的引用约定：`official/...` 指官方固定检出；`dsh-go/...` 指 V10 基线工作树中的相对路径；`<tmp>` 指独立临时目录。探针脚本与报告不记录真实账号、凭据、私有会话、完整第三方源码或原始用户数据。

## 交付物

- 本文件：索引、速览与复现入口。
- [official-vs-v10.md](official-vs-v10.md)：主报告，含安装→模型调用的调用图、分主题对照、四类整理、五项建议（收益/风险/模块/可验证用例）和剩余风险。
- [evidence.md](evidence.md)：动态复现、静态观察、未执行项、基线测试与精确命令、逐 case 证据。
- `dsh-go/tooling/bunny-reliability/v11-reference/`：最小探针与说明
  - `README.md`
  - `probe-lib.mjs`
  - `probe-package-parity.mjs`（13 个合成包）
  - `probe-skill-lifecycle.mjs`（10 个步骤）
  - `probe-snapshot-runtime.mjs`（6 个步骤）

## 结论速览

| 范围 | 结论 | 证据强度 |
| --- | --- | --- |
| 包格式 / 清单基础门禁 | 零能力、MCP auth 字段、Host Binding 缺少 Skill 等主要门禁与官方一致 | 动态（13 case） |
| 本地 ZIP 容器 | **不一致**：V10 本地导入接受 deflate 等非 STORE ZIP；市场下载路径会拒绝 | 动态（13 case） |
| 市场/本地包读取严格度 | **不一致**：市场路径也固定使用 `LOCAL_MINIMAX` 读取器，无效 App 被降级为诊断而非拒绝；官方 OFFICIAL 严格拒绝 | 动态（13 case） |
| 市场包完整性 | sha / expires / tree digest / name+version 校验通过；市场包无回退备份 | 动态（10 step 第 10 步） |
| 账号作用域 | **不一致（静态）**：官方按 identity/scope 隔离官方插件；V10 SQLite 插件表无 owner/profile 列，设备共享 | 静态 |
| Skills | 目录只注入元数据、按需加载正文、加载回执、会话/角色隔离、更新/回退/撤销均通过 | 动态（10 step） |
| MCP 运行与撤销 | 仅投影启用插件的 HTTPS/无 headers 远程服务；授权调用、禁用即撤销通过 | 动态（6 step） |
| MCP 修订重绑 | **缺口（静态）**：更新/回退后原生行 revision 过期，UI/桥接的“连接”不会重绑，只尝试启用旧行 | 静态 |
| Hooks / Apps / Host Bindings | 官方可作为能力解析/执行；V10 解析后标记为不支持，`runtimeSnapshot` 永远不输出 hooks，不执行包内命令 | 动态（读取/快照）+ 静态（执行边界） |
| 诊断文案 | **缺口（静态）**：未支持原因/诊断以原始 code 列表直接展示 | 静态 |
| MCP OAuth / 401 发现 | **缺口范围需澄清**：官方 OFFICIAL 插件 MCP 不走 OAuth；官方通用 MCP OAuth 有严格 401/元数据发现；V10 用户自建 MCP 仅手动 OAuth，401 只转 `auth_required` | 静态 |
| V11 集成 | **未验证**：尚未收到 V11 集成 SHA | 未执行 |

## 最小复现入口

在独立工作树中执行（依赖与生成物准备见 `docs/DEVELOPMENT.md`、探针目录 README）：

```powershell
$env:OFFICIAL = '<官方固定检出>'
$env:WEBUI = '<WebUI 固定检出>'
Set-Location dsh-go/tooling/bunny-plugins
npm ci --ignore-scripts
node build.mjs
Set-Location ../../..
$env:V11_TMP = '<D 盘独立临时目录>/v11-reference/probe-tmp'
node dsh-go/tooling/bunny-reliability/v11-reference/probe-package-parity.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-skill-lifecycle.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-snapshot-runtime.mjs
```

结果：`probe-package-parity` 13 case、`CHECKS_FAILED=0`；`probe-skill-lifecycle` 10 ok、退出码 0；`probe-snapshot-runtime` 6 ok、退出码 0。原样运行宿主基线测试的计数与 Windows 路径兼容说明见 [evidence.md](evidence.md)。

## 必须保留的边界

- **未验证 V11**：收到主控 V11 集成 SHA 后需在相同探针上复验并更新本报告。
- 官方动态证据只来自固定版生成物 `official.generated.mjs` 的 reader/archive 导出；官方桌面运行时、Hooks 执行、Apps 连接器、OAuth UI 与真机行为是静态观察。
- Android 动态证据来自 Node 侧 `mobilePlugins` / `bunny-tool-runtime-v2` 与合成传输；不是 Android APK/真机、Flutter Widget 或 Kotlin JVM 测试结果。
- Windows 宿主上原始生成物存在 memfs POSIX 路径与 win32 `path.sep` 的已知测试环境问题；探针只在 `<tmp>` 生成宿主兼容副本做逻辑对照，不修改仓库源码/测试，不把兼容副本结果冒充原始字节结果。
