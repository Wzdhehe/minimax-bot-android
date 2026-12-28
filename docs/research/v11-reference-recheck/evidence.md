# V11 Reference Recheck · 证据附录

> 本附录记录本轮实际执行的命令、计数、日志位置、已测断言与未执行项。**所有动态结果均为 Windows 10.0.26300 x64 / Node v24.14.0 上的独立探针；探针在 win32 使用临时归一化 `mobile.generated.mjs` 副本，不冒充 POSIX/Android 结果。** 证据中仅含合成账号/包/正文标记与公开固定来源，不含真实凭据、私有会话或原始用户数据。

## 1. 基线与环境

- 基线：`fix/v11-combined` @ `685b0a634403a460a514de7533bb7d2e2426abcb`（提交时间 2026-12-28T09:43:21Z，标题 `Verify V11 composer integration and complete simulated chief delivery [skip ci]`）。
- 独立分支/工作树：`qa/v11-reference-recheck` / `D:/mbotapp-v11-recheck`；remote `https://github.com/Wzdhehe/minimax-bot-android.git`。原工作区 `D:/mbotapp` 的未提交改动未触碰。
- 固定官方检出（只读构建生成物）：
  - `D:/tmp/v11-reference/official` = `83d6ef829e74471eef2ab0adfac9fad361c71967`
  - `D:/tmp/v11-reference/webui` = `78ff70e617f6a778b799f2759d4b362de9fa512f`
- 工具：`node --version` → `v24.14.0`；`npm --version` → `11.9.0`；Java 17 存在；`flutter`、`dart`、`kotlinc` 不存在。
- 本轮所有缓存/临时目录放 D 盘：`D:/tmp/v11-reference-recheck/{tmp,logs,compat}`，npm cache `D:/tmp/v11-reference/npm-cache`；未向 C 盘写项目缓存，未提交生成物。

## 2. 构建与原始测试命令

以下为实际命令形式（PowerShell；`$wt`/`$tmp` 为本轮固定 D 盘路径）：

```powershell
$wt = 'D:/mbotapp-v11-recheck'
$tmp = 'D:/tmp/v11-reference-recheck/tmp'
$logs = 'D:/tmp/v11-reference-recheck/logs'
$env:npm_config_cache = 'D:/tmp/v11-reference/npm-cache'
$env:TMP = $tmp; $env:TEMP = $tmp; $env:TMPDIR = $tmp

npm ci --prefix "$wt/dsh-go/tooling/bunny-plugins" --ignore-scripts --offline
npm ci --prefix "$wt/dsh-go/tooling/mobile-runtime-bundle" --ignore-scripts --offline
$env:OFFICIAL = 'D:/tmp/v11-reference/official'
$env:WEBUI = 'D:/tmp/v11-reference/webui'
npm --prefix "$wt/dsh-go/tooling/bunny-plugins" run build

$p = "$wt/dsh-go/tooling/bunny-plugins"
$n = "$wt/dsh-go/tooling/android-node-probe"
node --test --test-reporter=tap "$p/mobile.test.mjs" "$p/test.mjs" "$p/store-v10.test.mjs" "$p/store-v11.test.mjs" *> "$logs/baseline-plugins.tap"
node --test --test-reporter=tap "$n/test-bunny-mcp-android.mjs" "$n/test-bunny-tool-runtime-v2.mjs" "$n/test-bunny-tool-runtime-wiring.mjs" "$n/test-bunny-v11-composer.mjs" *> "$logs/baseline-mcp-composer.tap"
$env:TEST_BUNDLE = '1'
node --test --test-reporter=tap "$p/test.mjs" *> "$logs/baseline-bundle.tap"
```

依赖安装：`bunny-plugins` 148 packages（`--ignore-scripts --offline`），`mobile-runtime-bundle` 284 packages；构建输出含 `official.generated.mjs`、`mobile.generated.mjs`、`bunny-plugins.generated.mjs` 等被 `.gitignore` 忽略的生成物，不提交。

### 2.1 Windows 原始测试（未加兼容 loader）

日志位于 `D:/tmp/v11-reference-recheck/logs/`：

| 日志 | 测试文件 | 结果（TAP `ok` / `not ok`） | 失败性质 |
| --- | --- | --- | --- |
| `baseline-plugins.tap` | `mobile.test.mjs`、`test.mjs`、`store-v10.test.mjs`、`store-v11.test.mjs` | **28 pass / 57 fail / 0 skip**（共 85） | 57 个失败块全部含 `INVALID_SKILL` |
| `baseline-mcp-composer.tap` | `test-bunny-mcp-android.mjs`、`test-bunny-tool-runtime-v2.mjs`、`test-bunny-tool-runtime-wiring.mjs`、`test-bunny-v11-composer.mjs` | **34 pass / 22 fail / 0 skip**（共 56） | 22 个失败块全部含 `INVALID_SKILL` |
| `baseline-bundle.tap` | `TEST_BUNDLE=1` 下的 `bunny-plugins/test.mjs` | **26 pass / 0 fail** | — |

说明：`baseline-plugins.tap` 是本轮依赖生成物就绪后的刷新结果；57 个 `INVALID_SKILL` 计数用正则核对，22 个同样核对。没有把 `re2js` 缺模块的最初瞬时失败计入最终结果。

### 2.2 Windows 临时兼容实验（仅逻辑路径）

临时文件 `D:/tmp/v11-reference-recheck/compat/loader.mjs`、`register.mjs` 通过 `node --import` 把任何以 `mobile.generated.mjs` 结尾的 import 重定向到临时归一化副本 `D:/tmp/v11-reference-recheck/tmp/mobile.win32-compat.mjs`（由 `loadMobile()` 生成，未改仓库文件）：

```powershell
$env:V11_COMPAT_MOBILE = "$tmp/mobile.win32-compat.mjs"
node --import 'file:///D:/tmp/v11-reference-recheck/compat/register.mjs' --test --test-reporter=tap "$p/mobile.test.mjs" "$p/test.mjs" "$p/store-v10.test.mjs" "$p/store-v11.test.mjs" *> "$logs/compat-plugins.tap"
node --import 'file:///D:/tmp/v11-reference-recheck/compat/register.mjs' --test --test-reporter=tap "$n/test-bunny-mcp-android.mjs" "$n/test-bunny-tool-runtime-v2.mjs" "$n/test-bunny-tool-runtime-wiring.mjs" "$n/test-bunny-v11-composer.mjs" *> "$logs/compat-mcp-composer.tap"
```

| 日志 | 结果（TAP `ok` / `not ok`） | 说明 |
| --- | --- | --- |
| `compat-plugins.tap` | **85 pass / 0 fail** | 仅证明归一化后逻辑路径通过 |
| `compat-mcp-composer.tap` | **56 pass / 0 fail** | 仅证明归一化后逻辑路径通过 |

归一化补丁只替换 3 处 POSIX/win32 路径比较：skill root containment、workspace root check、skill registry entry match；不是产品修复，也不能作为 POSIX 原始测试结果。5 个探针通过 `probe-lib.mjs:loadMobile()` 使用同一归一化副本。

## 3. 探针执行与结果

统一环境（每个探针）：

```powershell
$r = "$wt/dsh-go/tooling/bunny-reliability/v11-reference-recheck"
$env:TMP = $tmp; $env:TEMP = $tmp; $env:TMPDIR = $tmp
$env:V11_RECHECK_TMP = $tmp
node "$r/probe-account-scope.mjs"   *> "$logs/probe-account-scope.log"
node "$r/probe-package-parity.mjs"  *> "$logs/probe-package-parity.log"
node "$r/probe-mcp-rebind.mjs"      *> "$logs/probe-mcp-rebind.log"
node "$r/probe-composer-v11.mjs"    *> "$logs/probe-composer-v11.log"
node "$r/probe-fix-prototypes.mjs"  *> "$logs/probe-fix-prototypes.log"
```

最终复跑退出码全部为 **0**：

| 探针 | 脚本 | 输出检查数 | 日志 | 关键结果 |
| --- | --- | --- | --- | --- |
| account-scope | `probe-account-scope.mjs` | 12 项 `ok` | `probe-account-scope.log` | 无 owner 列；A/B 互读/改/删/回退；无 guard 提交、有 guard 拒绝 |
| package-parity | `probe-package-parity.mjs` | 24 个 package case + repository repack 断言 | `probe-package-parity.log` | deflate 本地/市场不一致；`invalid-app` 诊断降级；V11 endpoint 过滤；repack method=8 被拒 |
| mcp-rebind | `probe-mcp-rebind.mjs` | 9 项 `ok`（`kotlinExecuted:false`） | `probe-mcp-rebind.log` | 升级/回退 rev 变化；native 行旧 rev；duplicate_service；rebind unsupported；OAuth 401/恢复/forget 前置 |
| composer-v11 | `probe-composer-v11.mjs` | 12 项 `ok` | `probe-composer-v11.log` | 目录脱敏、32/16/8 上限、binding/失效矩阵、quarantine fail-closed |
| fix-prototypes | `probe-fix-prototypes.mjs` | 4 项 `ok` | `probe-fix-prototypes.log` | 标签映射、reconnectPlan、Bearer challenge 解析、STORE 重打包 |

### 3.1 动态证据摘录（脱敏）

- **账号**：`pluginCols ["id","body","checksum"]`；`backupCols ["id","target","body","checksum","size"]`；A/B 共享 v2 enabled/body/backup；无 guard `{error:null, enabled:true, accountAtCommit:"B"}`；有 `isCurrent` `{error:"ACCOUNT_CHANGED", enabled:false}`。该脚本没有 Kotlin 执行；Vault 凭据隔离仅静态核对。
- **MCP**：rev1 `f2cbdaf5...` → rev2 `b652e937...`；升级后 native 行 `generation:"gen-3", revision:"f2cb..."`；`bridgeReadyCount:0`；`duplicate_service`；`rebindOpError:"unsupported"`；回退 rev3 `c95b0733...` 仍需 remove+add；OAuth `catalogFalse.enabled:false`、`catalogTrue.state:"login_required"`、401 后 `authorization_rejected`、重新 login 恢复、`removeError:"token_present_remove_rejected"`。
- **包**：`deflate-local` archive=`UNSUPPORTED_COMPRESSION` / Android enabled；`deflate-market` 拒绝；`invalid-app-market` 安装启用且 diagnostics=`["APP_SCHEMA_INVALID"]`；`mixed-all` unsupported 6 个原始值；4 个 endpoint case `MCP_ENDPOINT` + servers=0；repository repack `method=8`、archive `UNSUPPORTED_COMPRESSION`、STORE candidate digest `sha256-tree-v1:337d030e...`。
- **Composer**：目录字段白名单 7 项；32/33 边界；binding isolation；20 技能保留 16 + `moreSkills:true`；升级/回退/同字节重装/单项启停后 `oldRefsStale:true,newRefsValid:true`；quarantine `composer_unavailable`。
- **修复原型**：`reconnectPlan` staleConnected `["forget","remove","add"]`、staleNoToken `["remove","add"]`、loginRequired `["login"]`；Bearer 解析拒绝 http/loopback/userinfo；STORE 重打包 `method:0`。

## 4. 静态观察索引（按主题）

以下文件均指 V11 基线工作树 `D:/mbotapp-v11-recheck/` 相对路径；行号已按当前 HEAD 核对。

- 存储/账号：
  - `dsh-go/tooling/bunny-plugins/mobile.mjs:114-125`（表结构）、`:166-173`（revision）、`:317-359`（composerCatalog/resolveSelections）、`:541-567`（list）、`:579-641`（install）、`:645-662`（rollback）、`:664-678`（delete）、`:703-711`（blockers）、`:735-744`（request guard）。
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1873-1886`（/plugins 无 guard 且错误白名单缺 CANCELLED/ACCOUNT_CHANGED）。
  - `dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:22-26,84-96`（桥接无账号/取消选项）。
- 原生 MCP/Kotlin（本轮未编译执行）：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts/McpRegistry.kt:30-49,50-79,97-171,172-197,199-218`
  - 同目录 `McpExchange.kt:108-110`、`BunnyMcp.kt:23,60-86`。
  - `AccountBroker.kt:103`（profile 取值）。
- MCP JS/桥接/UI：
  - `dsh-go/tooling/android-node-probe/bunny-mcp-android.mjs:20-24,38-68,119-137,182-185`；`:63-65` 检查 fresh 服务的 `requiresLogin/connected`。
  - `dsh-go/tooling/android-node-probe/bunny-composer.mjs:11-33,35-187,48,63-86,112-124,148-153,170-187`；`:71` 检查 `server.requiresLogin && !server.connected`；两处 JS 检查在 production `catalog(false)` 缺字段时均休眠，实际门禁为 Kotlin `enabled=false`。
  - `mobile_bridge.dart:30-50,104-108`；`mcp_page.dart:121-163,196-201,258-286,293-330`；`plugins_page.dart:35-70,202-206,258-277`；`git_import.dart:121`；`bunny_preferences.dart:404-411`。
- 包与 reader：
  - `dsh-go/tooling/bunny-plugins/archive.mjs:20-78,82-95,147-195,258`
  - `mobile.mjs:82-98,579-595`
  - `dsh-go/tooling/bunny-plugins/skill-snapshot.mjs:26-49`
- V11 composer/picker：
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:114-124,476-482,1731-1732,1798-1799,1871,1873-1886,2123-2131,2318`
  - `dsh-go/tooling/android-node-probe/bunny-actions.mjs:1180-1191,1353`
  - `composer_picker.dart:31-49,83-100,134-147,217-240,243-267,281-350,373-451`
  - `bunny_home.dart:402-418,1520-1536,1752-1765`；`bunny_task_detail.dart:703-713`。
- 入口范围：
  - `dsh-go/runtime/minimax-bot-host/mobile-runtime-entry.mjs:4,22`（`@mbot/compiled-host`）
  - `dsh-go/tooling/mobile-runtime-bundle/runtime-bundle-entry.mjs:4,33-34`（`createWebuiRuntimeHost`）
  - `dsh-go/tooling/mobile-runtime-bundle/build.mjs:54-55`
  - `dsh-go/tooling/android-node-probe/test-bunny-store.mjs:533-534`、`dsh-go/tooling/run-bunny-device.py:103-107`（Preview 入口）
  - `bunny-preview.mjs:476-482,1731-1732`（有 toolRuntime 时 deviceMcp=null 与 composer snapshot undefined 的静态风险，未动态启动该组合）。

## 5. 未执行项与限制

| 项目 | 原因 | 影响 |
| --- | --- | --- |
| Flutter/Dart Widget/单元测试（HANDOFF 记录 Flutter Preview 260/260、全量 271/271） | 本机无 `flutter`/`dart` | 加号/斜杠选择器、`_scope` 账号代次、UI 错误提示、`composer_picker` 无动态证据 |
| Kotlin/JVM 测试、McpRegistry/McpExchange/BunnyMcp 编译 | 无 `kotlinc`/JVM 测试依赖（仅 Java 17） | MCP stale/rebind、OAuth、Vault 隔离仅 Node 契约替身 + 静态核对 |
| `test-bunny-store.mjs --preview` 三进程链、Linux npm 构建/测试 | 无 WSL/Docker/Linux SQLite 环境 | POSIX 原始结果未验证 |
| Android 真机/MethodChannel/OAuth 浏览器回调 | 任务禁止连接手机/构建 APK | 原生端到端与 UI 行为未验证 |
| 正式 compiled-host 产品入口 | 探针仅驱动 Preview/Node 装配与生成物 | 结论不能直接等同于正式 flavor |
| 真实网络/TLS/DNS/OAuth issuer | 任务禁止连接真实服务与付费模型 | 仅合成 transport/契约替身 |
| 跨应用/设备级安全 | 未做渗透，无其他进程访问测试 | 只报告 App 内多账号与同一 SQLite 作用域；不声称跨应用泄露 |

## 6. 交付与提交约定

- 仅新增两个交付目录下的文件，不改产品、原有测试、依赖、构建、上游 pin、CI 或签名。
- 原始日志、生成物、临时兼容副本保留在 D 盘临时目录，不提交；探针可复现报告中的断言与输出。
- 提交前核对 `git status --short` 仅包含交付目录；提交后核对远端分支 SHA 与本地一致（见最终交付说明）。
