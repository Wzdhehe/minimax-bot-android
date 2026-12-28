# Bunny V11 插件缺陷修复报告

基线：`fix/v11-combined @ 685b0a634403a460a514de7533bb7d2e2426abcb`；分支：`fix/v11-plugin-regressions`（独立工作树 `D:/mbotapp-v11-fix`，保留此前 `qa/v11-review` 的独立测试与报告，提交 `5b667709`）。

本次修改范围仅包含：

- `dsh-go/tooling/bunny-plugins/mobile.mjs`（P2 精确失效）
- `dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart`（P3 状态文案）
- `dsh-go/tooling/bunny-reliability/v11/` 新增独立 V11 回归测试
- 本报告

未修改聊天主页面、任务页面、工作台、V12、CI、签名、上游 pin、依赖锁；未打 APK，未连接设备，未使用真实账号、真实服务或付费模型。

## 一、P1：Git 更新 revision 契约

### 修复前核对与结论

V11 服务端已修复 P1（V11 提交 `7ddfee12`），客户端现有比较无需重复实现。完整契约如下：

| 契约项 | V11 实现 | 证据 |
|---|---|---|
| 状态 revision（列表/安装态） | `revision(state)`：`sha(installId/restoreId + content digest/bytes)`，列表、运行时快照、预览对外 `revision` 均使用它 | `dsh-go/tooling/bunny-plugins/mobile.mjs:178-186`、`:592` |
| baseRevision | V11 无名为 `baseRevision` 字段；Git 预览通过顶层 `revision` 返回已安装状态 revision（无已安装时省略） | `mobile.mjs:551`、`:553-554` |
| 私有 review revision | `sha([key, kind, revision(prev.state), prev.state.changeId, sha(bytes), origin])`；直接 `previewUpdate` 将其作为 `revision` 返回，Git 预览将其藏在 `digest` 中 | `mobile.mjs:657`、`:661`、`:552` |
| Git 预览 digest | `sha(JSON.stringify([git, sha(candidateBytes), plan.revision]))`，绑定 origin、候选字节与 review | `mobile.mjs:552` |
| Git 确认 expectedRevision | 必须等于已安装状态 revision；服务端再以私有 review 调用 `install` 做二次校验 | `mobile.mjs:555-556`、`:658` |
| 直接本地/市场更新 | `previewUpdate` 返回 review 作为 `revision`；`install` 的 `expectedRevision` 必须等于该 review | `mobile.mjs:657-661`、`:658` |
| 回退 | `previewRollback` 返回包含 `changeId` 的 review；`rollback` 必须精确匹配且只能消费一次备份 | `mobile.mjs:690-698` |

客户端接线核对：

- `dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:263-277`：`updateRepository` 比较 `plan['revision']` 与列表 `item['revision']`（V11 两者均为已安装状态 revision）；确认发送 `confirm: plan['digest']` 与 `expectedRevision: plan['revision']`，与服务端 `:555` 一致。
- `dsh-go/app/lib/bunny/plugin_compat/git_import.dart:133-136`：Git 导入更新确认发送 `confirm: info['digest']`、`expectedRevision: info['revision']`，同样匹配 V11。
- `mobile_bridge.dart:280-292`：本地/市场更新走 `previewUpdate` → `install(expectedRevision: plan['revision'])`，匹配 review 契约。

结论：P1 客户端/服务端接线当前无缺陷，未修改产品实现，仅新增 V11 契约回归。

### 回归覆盖与结果

新增 `dsh-go/tooling/bunny-reliability/v11/p1_git_update_contract.test.mjs`（2 项）与 `p1_git_update_contract_test.dart`（2 项）：

- 正常 Git 升级：preview revision == list revision；digest 绑定私有 review/字节；确认成功后新版本停用、revision 轮换、仅保留一个备份。
- 取消：preview 后不发送 confirm，无写入、无备份。
- 预览后修改：单技能切换不改列表 revision 但轮换 `changeId`/review；旧 digest 确认被 `CONFLICT` 拒绝；重新预览后可升级。
- 并发/过期：两个不同版本预览并发存在，先确认版本落地后，另一版本旧预览（旧 digest 与旧 expectedRevision）被拒。
- 错误字段：把 revision 当 confirm、把 digest 当 expectedRevision、换字节、换来源/提交均 `CONFLICT`，不写入。
- 重复确认：同一确认重放 `CONFLICT`，不重复安装/不覆盖状态。
- 回退：预览只读；错误 expectedRevision 拒绝；正确确认回退并停用、轮换 revision、备份只消费一次；回退后重放旧回退/旧升级确认均拒绝。
- Flutter `MobileAdmin.updateRepository`：V11 形状 preview/list revision 相等时正常到确认并发送正确字段；预览后状态变更导致服务端拒绝时抛出 `CONFLICT`；预览 revision 与列表不一致时在确认前 fail closed；取消不发 confirm。`GitImportPage` 更新路径发送 preview digest 与已安装 revision。

旧测试复跑：

- `v10/t01b_defect_git_update_revision.test.mjs`：V11 修复后 **1/1 通过**。
- 保留未改的 `v10/t01_store_lifecycle.test.mjs:178-235` 中 `:208` 仍断言“review hash 必须不同于 list revision”（V10 缺陷契约），在 V11 **4/5 通过、1 项失败**，失败仅因该旧断言与已修复的 V11 契约冲突。
- 保留未改的 `v10/t04_defect_git_update_test.dart`：**1 通过（对照）/ 1 失败**；首项 mock 仍把 preview revision 写成 `review-hash` 并断言 `expectedRevision == 'review-hash'`，与 V11 服务端契约冲突，不是当前产品缺陷。按“不删除或弱化旧断言”保留原文件与失败证据。

## 二、P2：单技能切换精确失效

### 修复前证据与根因

V11 基线重新执行 `v10/t02_defect_skill_toggle.test.mjs` 仍失败：

```text
late={"ok":false,"error":"SKILL_UNAVAILABLE"} loaded=[]
```

根因（基线代码）：

- `mobile.mjs:151-160 forgetPackage` 对整包所有技能清 receipts 并删除持久 pending 令牌。
- `mobile.mjs:210-244 commit` 每次变更都调用 `forgetPackage` 并 `catalogs.clear()`，且所有技能用同一个 state 对象/全局 `changeId` 派生 epoch 与 composer token。
- 技能级 `enable` 分支（`mobile.mjs:680-700` 附近）只改 `state.disabled` 中一个名字，却走完整失效。

### 修复内容

仅修改 `dsh-go/tooling/bunny-plugins/mobile.mjs`：

- 新增 `forgetSkill(id, name)`（`:162-173`）：只清匹配技能的回执与 pending；保留 `forgetPackage` 供整包失效使用。
- 新增 `skillStamp(state, name)`（`:187-191`）与 `skillEpoch(state, name)`（`:192-196`）：优先读取持久化的 `state.skillEpoch[name]`，旧状态缺失时回退 `state.changeId`；不新增对外字段。
- `commit(..., singleSkill)`（`:232-282`）：
  - 仍每次轮换 `state.changeId`，保证旧 `previewUpdate`/`rollback` review 与插件级选择失效；
  - 单技能路径为被切换技能生成新随机 stamp，其余技能保留已有 stamp（首次建立 map 时使用切换前的 `changeId` 或 `null`，使旧 epoch/token 保持一致）；
  - 单技能路径只调用 `forgetSkill(id, singleSkill)`；其他所有路径删除 `state.skillEpoch` 并调用 `forgetPackage(id)`；
  - 仍执行 `catalogs.clear()` 让旧回合重新按每技能 epoch 过滤。
- `skills()`（`:335`）改用 `skillEpoch(state, s.name)`。
- `composerCatalog`（`:353-376`，关键 `:364-365`）技能行 token 的 change 维度改用 `skillStamp(state, name)`；插件行仍用全局 `state.changeId`（绑定可见技能集合变化），保持 V11 `composer-v1` 公式与旧状态一致。
- 技能级 `enable`（`:737-738`）仅在 `name != null && id.startsWith("plugin:")` 时传 `singleSkill`；整包启用/停用、安装/升级、回退、删除仍走完整失效。

V11 兼容性（已核对与回归）：

- `bunny-composer.mjs` 绑定 A 返回的 revision token；单技能切换后兄弟技能 token 不变，选择仍可解析；被切换技能与插件行 token 轮换，旧选择 `SELECTION_STALE`。
- 旧回合 `turn()`：兄弟技能回执、待完成读取与 `prompt` 保留；被切换技能立即回执清除、pending 返回 `SKILL_UNAVAILABLE`、旧回合不接纳重新启用技能。新回合只显示当前启用技能。
- 持久化：`skillEpoch` 存在 state body 内（checksum 覆盖）；`revision(state)` 不含它，列表/运行时快照不暴露；整包操作、更新、回退、删除均清除该字段（测试读取 SQLite row 断言）。
- 安全隔离未削弱：整包停用/升级/回退/卸载、会话重置、账号 guard、quarantine 仍完整失效（测试覆盖）。

### 回归覆盖与结果

新增 `dsh-go/tooling/bunny-reliability/v11/p2_skill_toggle_regression.test.mjs`（4 项）：

1. 单技能切换：被禁用技能立即失效（回执/pending/读取/选择）；兄弟技能 pending、回执、文件读取、旧回合 prompt、新回合目录与 V11 `composerCatalog`/selection token 保持；重新启用不复活旧回执/旧 token。
2. 整包停用/重新启用：所有技能 token/回执/选择失效；持久化 `skillEpoch` 被清除。
3. 更新/回退/卸载：即使先制造了 `skillEpoch`，升级与回退仍清除全部回执与选择、回退后旧备份不复活；卸载及同内容重装生成新代次；持久化 `skillEpoch` 被清除。
4. 账号 guard 拒绝写入且不改状态；`clearSession` 清除回执；composer binding 换 owner 拒绝；quarantine 后目录/选择/读取全部关闭。

旧红测 `v10/t02_defect_skill_toggle.test.mjs` 由失败转 **1/1 通过**；V11 `store-v11.test.mjs` 中 composer lifecycle/per-skill revocation/stale confirmations 等 12 项通过（余 1 项为下述 Windows 临时路径环境问题）；V11 选择器 `test-bunny-v11-composer.mjs` **22/22 通过**。

## 三、P3：MCP 状态展示

### 修复前证据

`McpRegistry.kt:50-78`（Android 原生 `catalog(ui=true)`）已返回 `state`：`disabled/configured/authorizing/authorization_rejected/authorization_expired/login_required/authorized/refresh_required/expired`。`mcp_page.dart` 原 `:128-132` 只用 `enabled/requiresLogin/connected` 合成三态，未读取 `row['state']`；`docs/qa/bunny-v10-plugin-connectors.md:22-30` 已有建议文案表。

### 修复内容

修改 `dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:128-149`：

| state | 显示文案 |
|---|---|
| disabled | 已停用 |
| configured | 已启用 · 无需登录，调用时仍需审批 |
| authorizing | 已启用 · 等待浏览器回调，返回后刷新 |
| authorization_rejected | 已启用 · 授权被拒绝，请重新登录 |
| authorization_expired | 已启用 · 授权已过期，请重新登录 |
| login_required | 已启用 · 未连接，请登录授权 |
| authorized | 已启用 · 已授权，调用时仍需审批 |
| refresh_required | 已启用 · 登录已过期，请刷新授权 |
| expired | 已启用 · 授权已过期，请重新授权 |
| 缺失或未知 state | 原三态 fallback：已停用 / 已启用 · 等待登录授权 / 已启用 · 调用时仍需审批 |

动作逻辑未改（`:146-170`）：仍按 `enabled/requiresLogin/connected/pending/canRefresh/canRevoke/stale` 提供登录授权/重新授权/刷新授权/撤销授权/清除本机授权/删除，不重构 OAuth、账号存储或 MCP 注册协议。

### 回归结果

新增 `dsh-go/tooling/bunny-reliability/v11/p3_mcp_state_test.dart`：构造 9 个 state 行、3 个无 state 旧宿主行、1 个未知未来 state 行，断言全部文案、所有恢复按钮数量与旧宿主 fallback；点击 `authorization_rejected` 行的“登录授权”，核对仍发送 `{'op':'login','owner':'test','generation':'g1','id':'rejected'}`。**1/1 通过**。

## 四、验证结果与环境说明

工具链：Node v24.x（Windows，内存 SQLite）、Flutter 3.47.9 / Dart 3.13.7（仓库 V11 记录环境为 3.50.3）、`PUB_CACHE=D:\android-setup\pub-cache`，未联网装依赖。Node 在 Windows 上必须使用 `--import file:///D:/mbotapp-v11-fix/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs` 模拟 POSIX `/scratch`；垫片结果与无垫片原始结果分开列出。

### 垫片运行结果

| 范围 | 结果 | 说明 |
|---|---|---|
| 旧红测 `v10/t01b_defect_git_update_revision.test.mjs`、`v10/t02_defect_skill_toggle.test.mjs` | 2/2 通过 | P1 已由 V11 服务端修复；P2 本轮修复后转绿 |
| 新 V11 独立 Node（`v11/p1_*`、`v11/p2_*`） | 6/6 通过 | 2 P1 + 4 P2 |
| 旧 V10 Node 通过套件（`t01_store_lifecycle`、`t02_skills_concurrency`、`t05_mcp_runtime`、`t05_mcp_bridge`） | 16 项：15 通过 / 1 失败 | 唯一失败为 `t01:208` 旧契约断言（见 P1） |
| V11 选择器 `test-bunny-v11-composer.mjs` | 22/22 通过 | 含选择、审批、停用/卸载/换号/取消/换代矩阵 |
| Node 插件测试 `mobile.test.mjs` | 31/31 通过 | 需先链接 `mobile-runtime-bundle/node_modules`（re2js 等未跟踪依赖） |
| Node 插件测试 `store-v10.test.mjs` | 15/15 通过 |  |
| Node 插件测试 `store-v11.test.mjs` | 12/13 通过 | 唯一失败 `archive scratch is retired...`：Windows 临时根路径与官方 SkillRegistry 路径比较不兼容（`INVALID_SKILL`），不涉及 `mobile.mjs` 改动 |
| Node 插件测试 `test.mjs` | 18/26 通过 | 8 项失败（7 项 `INVALID_SKILL` + 1 项 standalone prompt null）均为 Windows POSIX/临时路径环境问题，目标 Android/Linux 不受影响；失败文件不调用本次修改路径 |
| Flutter 插件测试（`test/plugin_compat` + `bunny_skill_market_test.dart` + `bunny_v8_wiring_test.dart`） | 75/75 通过 | `--dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true` |
| 新 V11 独立 Flutter（`v11/p1_git_update_contract_test.dart`、`v11/p3_mcp_state_test.dart`） | 3/3 通过 | 2 P1 + 1 P3 |
| 旧 V10 Flutter 通过套件（`t03_market_ui_test`、`t04_rollback_ui_test`、`t06_v9_plugin_idle_test`） | 15 项：14 通过 / 1 失败 | `t03` 首项期望侧栏打开即 `catalogReads=1`；V11 C 已把 `mobileMarket` 改为 `localFirst:true` 默认只读缓存（V11 UI 契约变更），旧断言过期；其余 7+4+3 项通过 |
| 旧 V10 Flutter `t04_defect_git_update_test.dart` | 1 通过 / 1 失败 | 对照项通过；缺陷复现项 mock 仍为 V10 契约（见 P1） |
| `dart analyze lib/bunny/plugin_compat/mcp_page.dart` | 无问题 | 新增外部路径测试由 `flutter test` 编译验证 |

### 无垫片原始运行结果（Windows PowerShell 直接运行）

| 范围 | 结果 | 原因 |
|---|---|---|
| reliability v10/v11 Node 全部 24 项 | 7 通过 / 17 失败 | `/scratch` POSIX 路径在 Windows 无法解析 |
| V11 选择器 22 项 | 1 通过 / 21 失败 | 同上 |
| bunny-plugins 全部 85 项 | 28 通过 / 57 失败 | 同上及 Windows 临时路径 |

原始失败是 Windows 宿主语义差异，不是本次改动回归；Android 目标为 POSIX。

### 复跑命令（Windows / pwsh，垫片）

```powershell
# 产品与新增 Node 测试（工作树根）
Set-Location D:/mbotapp-v11-fix
node --import file:///D:/mbotapp-v11-fix/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec `
  dsh-go/tooling/bunny-reliability/v11/p1_git_update_contract.test.mjs `
  dsh-go/tooling/bunny-reliability/v11/p2_skill_toggle_regression.test.mjs `
  dsh-go/tooling/bunny-reliability/v10/t01b_defect_git_update_revision.test.mjs `
  dsh-go/tooling/bunny-reliability/v10/t02_defect_skill_toggle.test.mjs
node --import file:///D:/mbotapp-v11-fix/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec dsh-go/tooling/android-node-probe/test-bunny-v11-composer.mjs

# 插件模块测试（先确保 node_modules 链接存在）
Set-Location D:/mbotapp-v11-fix/dsh-go/tooling/bunny-plugins
node --import file:///D:/mbotapp-v11-fix/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec mobile.test.mjs store-v10.test.mjs store-v11.test.mjs

# Flutter 插件与新增 V11 测试（app 目录）
$env:PUB_CACHE='D:\android-setup\pub-cache'; $env:DSH_TEST_FONT_DIR='D:\toolchains\test-fonts'; $env:FLUTTER_ROOT='D:\toolchains\flutter'
Set-Location D:/mbotapp-v11-fix/dsh-go/app
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat test/bots/bunny_skill_market_test.dart test/bots/bunny_v8_wiring_test.dart
& 'D:\toolchains\flutter\bin\flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ..\tooling\bunny-reliability\v11\p1_git_update_contract_test.dart ..\tooling\bunny-reliability\v11\p3_mcp_state_test.dart
```

## 五、剩余风险与未验证项

1. **Kotlin/JVM 独立测试 BLOCKED**：宿主 PATH 无 `kotlinc`，`D:\android-setup\deps` 缺 OkHttp/Okio/ZXing 等依赖；未复跑 `McpMobileTest`/`CalendarWindowTest`/`DeviceConnectorTest`。本报告对 P3 的结论来自 Dart 页面层与 Kotlin 静态状态定义，不声称 JVM 测试已通过。
2. **未做真机/Android 构建**：无 APK、无真机、无真实账号/付费模型/外部服务；Flutter 测试使用 MethodChannel mock，不能证明 Android 原生 OAuth/文件系统/真实布局或网络行为。P3 新文案未在 320dp/大字体真机视觉复核（宿主测试未出现异常，原窄屏测试夹具未包含 state 行）。
3. **旧独立测试的过期契约失败保留未改**：`v10/t01:208`、`v10/t04_defect` 首项、`v10/t03` 首项分别对应 V10 的 review-hash 契约、V10 缺陷复现和 V11 C 之前的侧栏联网读取预期；按“保留旧测试、不删除/弱化旧断言”未修改，新 V11 回归测试覆盖修正后契约。后续若清理，应单列迁移，不与本轮修复混改。
4. **Windows 环境限制**：`test.mjs` 8 项、`store-v11` 1 项、原始无垫片运行失败均源自 Windows 路径/SkillRegistry 语义；未在 Linux/macOS/CI 实际复跑，结论仅限于当前 Windows 主机。
5. **持久化新增字段**：`state.skillEpoch` 会随插件 state 持久化并在校验和覆盖内（每技能约 36 字节），整包操作删除；旧状态无此字段按 `changeId` 回退，降级到旧版代码时旧代码忽略该字段且仍按旧逻辑全量失效。未做跨版本数据迁移测试。
6. **账号切换/权限撤销边界**：插件存储层通过 `isCurrent` 守卫拒绝写入（`ACCOUNT_CHANGED`），会话由宿主 `clearSession` 清理，V11 选择器绑定 owner；本轮未改宿主账号/权限链路，也未做真机换号测试。真实 Android 运行时的账号切换与插件回执联动仍需主控/真机复验。
