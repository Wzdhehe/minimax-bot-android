# V11 本地插件兼容实验夹具（V10 基线对照）

基线：`fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。独立分支：`qa/v11-fixtures`。  
状态：**V10 基线动态对照已完成；V11 集成版本尚未提供 SHA，未验证 V11。**

本目录及 `dsh-go/tooling/bunny-reliability/v11-fixtures/` 只新增研究夹具与测试脚本，不修改产品、原有测试、依赖、构建、CI、上游 pin 或签名。所有账号、插件、服务地址、Git 历史、模型与回环 MCP 服务均为合成；不读取真实插件目录、凭据或生产服务，不连接手机，不打 APK。

## 快速复现

环境：Node 24（本机实测 `v24.14.0`，使用内置 `node:sqlite`）、npm、git。首次运行需要访问公开的 `github.com` 固定 pin 源码与 npm 依赖；缓存与临时目录默认放在工作树旁边的 `D:/mbot-v11-fixtures-cache`（可用 `V11_FIXTURE_CACHE` 覆盖），不写入 C 盘用户插件目录。

从仓库根运行：

```powershell
node dsh-go/tooling/bunny-reliability/v11-fixtures/reproduce.mjs
```

刷新提交的证据 JSON：

```powershell
node dsh-go/tooling/bunny-reliability/v11-fixtures/reproduce.mjs --results-dir docs/research/v11-fixtures
```

成功时最后一行应为：

```text
REPRODUCE PASS fixtureCases=13/13 baselineTests=98/98
```

说明：

- 首次运行会从 `bunny-plugins/build.mjs` 解析公开 pin：MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`，mcode-webui/minimax-code `78ff70e617f6a778b799f2759d4b362de9fa512f`，在缓存目录做浅层稀疏检出；如已设置 `OFFICIAL` / `WEBUI` 则复用指定检出并校验 pin。
- `reproduce.mjs` 只做公开源码读取、依赖安装、构建 bundle、V10 基线测试和本实验夹具；不启动真实应用。
- Windows 上 `mobile.generated.mjs` 的 memfs 以 POSIX 路径访问 `/scratch`，测试用 `posix-path-shim.mjs` + `register-posix-path.mjs` 仅对 `mobile.generated.mjs` 的 `node:path` 导入做测试期垫片；Android/Linux 不需要。该垫片不属于产品修复。
- 所有 MCP 动态测试都使用 `androidMcp(..., remote=true)` 的真实产品解析/工具运行时路径；夹具声明合成 HTTPS 域名（如 `https://echo.v11.test/mcp`），仅在测试注入的原生 `client.stream` 边界映射到自写回环 echo 服务 `127.0.0.1` 随机端口。产品自身的本地 HTTP 拒绝断言仍然执行并保留（见失败样例 F3）。
- `--no-baseline` 可跳过 V10 基线测试，只跑夹具与 ZIP 校验。

## 内容布局

`dsh-go/tooling/bunny-reliability/v11-fixtures/`：

| 路径 | 作用 |
|---|---|
| `fixtures/standalone/` | 合法与缺 frontmatter description 的独立 `SKILL.md` |
| `fixtures/plugins/` | `v11-demo-*` 合成 MiniMax V1 / Agent Plugins 1.0 插件及最小失败插件 |
| `fixtures/git-template/` | 本地 Git 夹具 v1/v2 模板 |
| `zips/` | 12 个确定性 ZIP 与 `SHA256SUMS.json` |
| `fixtures-lib.mjs` | ZIP 生成/校验、解压、确定性本地 Git 归档、工作目录隔离 |
| `build-fixtures.mjs` | 校验已提交 ZIP；`--write` 重建，`--json` 输出纯 JSON 清单 |
| `echo-mcp-server.mjs` | 自写无副作用 MCP echo 服务，仅绑定 `127.0.0.1` 随机端口 |
| `run-v11-fixtures.mjs` | 13 个官方解析器 vs Bunny 加载器夹具用例；支持 `--case <id>`、`--json <path>` |
| `reproduce.mjs` | 一键缓存、构建、基线测试与夹具入口 |
| `cleanup.mjs` | 清理本实验生成物与 D 盘缓存；支持 `--dry-run`、`--all` |
| `posix-path-shim.mjs`、`register-posix-path.mjs` | Windows 测试期 POSIX 路径垫片 |

文档与证据位于 `docs/research/v11-fixtures/`：

- `REPORT.md`：动态复现、静态观察、未执行项、风险与建议。
- `COMPATIBILITY_MATRIX.md`：按阶段与逐夹具兼容矩阵。
- `FAILURE_SAMPLES.md`：最小失败样例、命令、预期/实际、影响与修复建议。
- `fixture-results.json`：本次 13 个夹具用例完整结果（含 ZIP 哈希、Git 夹具、审批/调用/审计摘要）。
- `baseline-results.json`：4 组 V10 基线测试与构建/环境元数据。

## 12 个确定性 ZIP

`zips/SHA256SUMS.json` 记录完整值；`build-fixtures.mjs` 会从文字源重建并逐字节校验：

| ZIP | 字节 | SHA-256 |
|---|---:|---|
| `v11-demo-pure-skill.zip` | 1222 | `6eb0d0653beb89ace0c5208264de7539e626470d631d4f59408cf0c298e159e2` |
| `v11-demo-mcp-echo-1.0.0.zip` | 1371 | `d4006fc0104a15bf789134c00418558500a6b7f4d32161defa4fde3cd397fdc2` |
| `v11-demo-mcp-echo-2.0.0.zip` | 2543 | `e9fef7dba4d0ee530cfae6f6dc86804b24d67adb50918fc294c7dd8fb5fc70d0` |
| `v11-demo-mixed.zip` | 3400 | `68a2b355e1a8a87d2ab850a6925786be74d96a190776dd7628e07e6d6b210351` |
| `v11-demo-hooks-only.zip` | 966 | `f35f45b8ca526368c63af55e5d51f40e3c04f51a42fd47f6873c89c4d9f6d08e` |
| `v11-demo-app-only.zip` | 737 | `7f4a4d334c78c2a8dfe5e1cc0ad4c1fc18d4bd9bfee3d0042ad99e928df56c74` |
| `v11-demo-agent-skill.zip` | 690 | `925f98bc64148a9bb4c53e9dca34d75c744c2a104a4f8ea5452ed9b348690ff0` |
| `v11-demo-local-endpoint.zip` | 1315 | `4330bf1d0255a8dfef60c52761951daa2e5f646ca5a8ae1696809e3a24872551` |
| `v11-demo-missing-skill.zip` | 594 | `ee67ab54e378851efb3069833e5e412768549806ce32ee1f7dfa44786d003aae` |
| `v11-demo-missing-mcp.zip` | 589 | `e89413a40e7c5c1e5da9c191dfabed87af1fbc6daa0541999f20e2f7895dadd3` |
| `v11-demo-host-binding-missing.zip` | 1347 | `227a19e21857ba695e7338855fb3b892ab3edbf52d07ab4bcc05a119c0fef53b` |
| `v11-pure-standalone-repo.zip` | 520 | `2ddc78dc245bf0c820f1c353bcf1d00f97d44fd4f0b8ab8565b8d13c7398c753` |

## 单用例与最小失败样例

前置：先跑过一次 `reproduce.mjs` 生成 `dsh-go/tooling/bunny-plugins/*.generated.mjs`。

```powershell
$fixtures = 'D:/mbotapp-qa-v11-fixtures/dsh-go/tooling/bunny-reliability/v11-fixtures'
$shim = 'file:///D:/mbotapp-qa-v11-fixtures/dsh-go/tooling/bunny-reliability/v11-fixtures/register-posix-path.mjs'
node --import $shim "$fixtures/run-v11-fixtures.mjs" `
  --case fixture:missing-dependency-failures `
  --json 'D:/mbot-v11-fixtures-cache/work-v11/min-failure.json'
```

可用 `--case` 值见 `run-v11-fixtures.mjs` 与 `COMPATIBILITY_MATRIX.md`：`fixture:standalone-pure-skill`、`fixture:pure-skill-plugin`、`fixture:agent-skill-plugin`、`fixture:mcp-echo-parse-and-visibility`、`fixture:mixed-plugin`、`fixture:hooks-only`、`fixture:app-only`、`fixture:local-endpoint-policy`、`fixture:missing-dependency-failures`、`fixture:mcp-echo-cross-version`、`dynamic:mcp-echo-approval-call`、`fixture:local-git`、`fixtures:zip-integrity`。

最小失败样例的夹具、预期/实际、基线行号与修复建议见 `FAILURE_SAMPLES.md`。

## 重建与清理

```powershell
# 校验已提交 ZIP 与文字源逐字节一致
node dsh-go/tooling/bunny-reliability/v11-fixtures/build-fixtures.mjs

# 从文字源重建确定性 ZIP（会得到相同 SHA）
node dsh-go/tooling/bunny-reliability/v11-fixtures/build-fixtures.mjs --write

# 预演与清理：仅限本独立工作树生成物、node_modules、work-v11、tmp 与 D 盘缓存
node dsh-go/tooling/bunny-reliability/v11-fixtures/cleanup.mjs --dry-run
node dsh-go/tooling/bunny-reliability/v11-fixtures/cleanup.mjs
node dsh-go/tooling/bunny-reliability/v11-fixtures/cleanup.mjs --all
```

`cleanup.mjs` 的每个目标必须先位于当前工作树或 `V11_FIXTURE_CACHE` 根内，并拒绝宽泛删除；不会触碰 `D:/mbotapp` 或任何用户真实插件目录。默认清理工作树生成物、`node_modules`、`work-v11` 与 `tmp`，保留 D 盘 `official/`、`webui/`、`npm-cache/` 以便后续 V11 复验；`--all` 才会连同缓存根一起清理。

## 当前结论边界

- V10 基线：4 组测试 98/98 通过（唯一测试 72 个 + `TEST_BUNDLE=1` 重复 26 个），0 失败，0 跳过。
- 夹具：13 个用例 13/13 通过，0 失败，0 跳过；12 个 ZIP 校验通过。
- 官方公开源码只运行了解析器（含独立 Skill 的 `SkillRegistry` 读取），**未运行官方运行时**的安装、启用、批准、调用或卸载；矩阵中这些官方格子为 N/A。
- **尚未验证 V11 集成版本**。主控提供 V11 集成 SHA 前，本目录只代表 V10 基线对照；V11 SHA 到达后需在独立工作树切换到该 SHA 复验同一夹具库。
