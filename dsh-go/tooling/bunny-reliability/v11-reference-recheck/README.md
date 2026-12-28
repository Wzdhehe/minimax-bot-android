# V11 Reference Recheck · 最小探针与修复原型

> 独立研究工具，不属于产品运行时。仅用于 V11 `fix/v11-combined` @ `685b0a63...` 的复验；合成账号/包/传输，不访问真实服务、真实账号、手机或付费模型。动态结果只在 Windows Node 兼容逻辑路径上验证，不替代 Flutter/Kotlin/POSIX/Android 真机测试。

## 文件

| 文件 | 作用 |
| --- | --- |
| `probe-lib.mjs` | 共享加载器：定位仓库与生成物；win32 上生成临时的 `mobile.win32-compat.mjs`（不改仓库文件）；提供 `buildPackage`（fflate STORE 包）、`installRequest`、临时目录等 |
| `probe-account-scope.mjs` | 动态复验：插件/备份表无 owner/profile、双合成账号互读互改互删互回退、账号切换 guard |
| `probe-package-parity.mjs` | 动态复验：24 个合成包的官方/本地/市场读取与安装启用差异，V11 endpoint 过滤，`repository()` 重打包 STORE/deflate |
| `probe-mcp-rebind.mjs` | 动态复验：升级/回退后 revision/stale、native 行、add/rebind、OAuth 生命周期。**`kotlinExecuted:false`**：原生行为由 `NativeMcpContractDouble` 按 Kotlin 契约模拟，不是 Kotlin 执行 |
| `probe-composer-v11.mjs` | 动态复验：composerCatalog 脱敏/字段白名单、selections 限制与 binding、发送重验、升级/回退/重装/启停引用失效、16/32 上限、quarantine |
| `fix-prototypes.mjs` | 研究用修复原型：能力 code 中英映射、`reconnectPlan`、安全 Bearer challenge 解析、STORE ZIP 重打包 |
| `probe-fix-prototypes.mjs` | 验证上述 4 个修复原型；不接入产品 |

## 前置条件

需要 Node 24（含 `node:sqlite`）、仓库依赖与生成的 `official.generated.mjs`/`mobile.generated.mjs`。按仓库 `docs/DEVELOPMENT.md` 或本轮证据附录准备：

```powershell
# 在 V11 基线工作树中，依赖/缓存放 D 盘
$wt = 'D:/mbotapp-v11-recheck'
$tmp = 'D:/tmp/v11-reference-recheck/tmp'
$env:npm_config_cache = 'D:/tmp/v11-reference/npm-cache'
$env:TMP = $tmp; $env:TEMP = $tmp; $env:TMPDIR = $tmp

npm ci --prefix "$wt/dsh-go/tooling/bunny-plugins" --ignore-scripts --offline
npm ci --prefix "$wt/dsh-go/tooling/mobile-runtime-bundle" --ignore-scripts --offline
$env:OFFICIAL = 'D:/tmp/v11-reference/official'   # 官方固定检出 83d6ef82...
$env:WEBUI = 'D:/tmp/v11-reference/webui'         # WebUI 固定检出 78ff70e6...
npm --prefix "$wt/dsh-go/tooling/bunny-plugins" run build
```

生成物被仓库忽略，不提交。

## 运行

在仓库根目录或任意目录用绝对路径执行均可；建议把临时目录固定到 D 盘：

```powershell
$r = "$wt/dsh-go/tooling/bunny-reliability/v11-reference-recheck"
$logs = 'D:/tmp/v11-reference-recheck/logs'
$env:TMP = $tmp; $env:TEMP = $tmp; $env:TMPDIR = $tmp
$env:V11_RECHECK_TMP = $tmp

node "$r/probe-account-scope.mjs"   *> "$logs/probe-account-scope.log"
node "$r/probe-package-parity.mjs"  *> "$logs/probe-package-parity.log"
node "$r/probe-mcp-rebind.mjs"      *> "$logs/probe-mcp-rebind.log"
node "$r/probe-composer-v11.mjs"    *> "$logs/probe-composer-v11.log"
node "$r/probe-fix-prototypes.mjs"  *> "$logs/probe-fix-prototypes.log"
```

预期（本轮实测）：5 个退出码均为 `0`；检查数依次为 **12 / 24 个包 case（另加 repack 断言）/ 9 / 12 / 4**。探针失败会抛错并非零退出；日志中的 `ok -` 行可与报告逐项对照。

## 重要限制

- `probe-lib.mjs:loadMobile()` 在 `win32` 上复制并归一化 `mobile.generated.mjs` 到 `V11_RECHECK_TMP`（默认 `os.tmpdir()/v11-reference-recheck`），只替换 3 处 POSIX/win32 路径比较；这使逻辑验证可在 Windows 进行，但**不是原始生成物/POSIX/Android 通过证据**。在 POSIX 主机上直接加载原生成物，不生成兼容副本。
- `probe-mcp-rebind.mjs` 的 `NativeMcpContractDouble` 不是 Kotlin 实现；OAuth/401/forget/remove 限制与 MCP stale 行为必须以原生 Kotlin/JVM 测试复核。
- 所有包、账号、正文标记、token 交换均为合成数据；不读取真实配置/凭据，不发外部消息。
- 不修改仓库产品文件、原有测试、依赖、构建、CI、签名或上游 pin；不要把这些脚本接入产品构建。
- 本轮无 Flutter/Dart、kotlinc、WSL/Docker/Linux 环境；未执行正式 APK/真机验证。
