# Bunny Android 浏览器租约、排队与生命周期 QA 报告（首轮 V14 基线）

## 1. 结论摘要

首轮在固定 V14 对照 `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf` 上完成独立 QA 工具、场景执行与证据留存；本组分支 `qa/v15-lease` 的独立工作树为 `/workspace/v15/lease`，未修改产品源码、旧断言或其他组产物。

- 可执行场景 21 个：**PASS 19 / FAIL 2**；另有 **BLOCKED 4**、**NOT_RUN 1**（V15 集成 SHA 尚未提供）。
- 断言 200 项，197 项满足；3 项失败断言全部是已确认缺陷的预期不符项（S04 两项、S19 一项）；非预期失败 0。
- 源码锚点 **59/59 OK**；证据 `evidence/SHA256SUMS` 本地校验通过。
- 确认缺陷 2 项，均为 P2：**DEF-V15L-01**（路由覆盖/无预览槽时命令 12 秒超时并保留隐藏租约）、**DEF-V15L-02**（取消后未消费授权占用 30 秒）；无 P0/P1。
- 观察 4 项（OBS-V15L-01..04）与 1 项产品行为确认（vision 关闭会关闭当前页面）。
- 本环境为 Linux Debian 12 amd64 云沙箱（Node v22.19.0），无 Kotlin/JVM、Flutter/Dart、Android SDK 或真机；这些项目列为 `BLOCKED`。本地模型由源码派生，**不能证明 WebView 真机可持续运行**。

## 2. 基线与 SHA

| 项目 | 值 |
| --- | --- |
| 仓库 | `Wzdhehe/minimax-bot-android` |
| 本组分支 / 工作树 | `qa/v15-lease` / `/workspace/v15/lease` |
| 固定 V14 对照 | `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf` |
| 首轮被测 SHA | `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（`git rev-parse HEAD`，未换基线） |
| 官方只读参考 | `MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967` |
| V15 集成 SHA | 尚未提供，同夹具复测为 `NOT_RUN`（N01） |
| 工具目录 | `dsh-go/tooling/bunny-reliability/v15-lease/` |
| 研究与证据目录 | `docs/research/v15-lease/`、`docs/research/v15-lease/evidence/` |

远端 `git ls-remote` 在本轮末因 TLS 握手失败不可用；推送/归属核对方式与结果见交付说明与 `05-V15-RETEST-PLAN.md`。若推送受阻，按增量 ZIP（含 base/head/tree、bundle/patch、测试摘要、SHA256SUMS）交付并做干净工作树校验。

## 3. 环境与可复制命令

- 环境：Linux Debian 12 amd64 云沙箱，Node `v22.19.0`，`process.platform=linux`、`process.arch=x64`；无 `java`/`javac`/`kotlinc`/`flutter`/`dart`/`gradle`/`adb`/Android SDK/设备。
- 干净工作树缺少 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js`，既有浏览器 Node 套件导入失败（记录为 B04，未创建依赖软链、未改锁文件/依赖配置）。
- 基线复跑：

```bash
cd /workspace/v15/lease
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs \
  --root /workspace/v15/lease \
  --out docs/research/v15-lease/evidence \
  --label v14-baseline --expect baseline
cd docs/research/v15-lease/evidence && sha256sum -c SHA256SUMS
```

`run.mjs` 会记录被测工作树 HEAD/分支、Node/平台环境、工具与产品文件哈希、59 条源码锚点明细、全部场景断言与事件时间线，并输出 `results.json`、`SUMMARY.md`、`SHA256SUMS`。首轮运行结果：`expect=baseline => OK`。

## 4. 验收结果（PASS / FAIL / BLOCKED / NOT_RUN）

| 状态 | 数量 | 明细 |
| --- | --- | --- |
| PASS | 19 | S01–S03、S05–S18、S20–S21（详见 `02-SCENARIO-MATRIX.md`） |
| FAIL | 2 | S04-covered-route-no-slot（DEF-V15L-01，2 项预期失败断言）、S19-cancel-grant-leak（DEF-V15L-02，1 项预期失败断言） |
| BLOCKED | 4 | B01 Kotlin/JVM 编译测试；B02 Flutter Widget 测试；B03 Android ARM64 真机 WebView/Activity/锁屏/渲染进程；B04 既有浏览器 Node 套件（缺 re2js） |
| NOT_RUN | 1 | N01 V15 集成 SHA 同夹具复测 |

覆盖核对：主聊与三个任务竞争同一实例（S02）、折叠/全屏/任务切换（S03）、设置（S07）、前后台/空闲释放（S05）、锁屏（S06）、Activity 重建（S08）、渲染进程丢失（S09）、加载/命令超时（S10/S11）、授权过期（S12）、关闭/释放/手动接管交还（S13）、旧 owner 迟到回调（S14）、真实 Node 模块绑定（S15/S16）、真实 FIFO 审批队列（S17）、Flutter 前台自动授权队列（S18）、取消授权泄漏（S19）、切号退役（S20）、`used` 集合增长（S21）。

## 5. 确认缺陷与最短复现

### DEF-V15L-01（P2）路由覆盖/无预览槽时命令 12 秒超时并保留隐藏租约

- 位置：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt:100-107`（`mount` 只挂到 `slot.task == lease.owner`，无槽位则不挂载）、`:337-350`（先 `claim`，navigate 先开页再进入 Operation）、`:360-366`（12 秒超时）、`:387-390`（`eval` 要求 `isAttachedToWindow && isShown && ready`）、`:429-434`（`whenReady` 等 attached 与宽高）；`dsh-go/app/lib/bunny/bunny_browser.dart:339-352`（仅当前路由 `ModalRoute.isCurrentOf(context) != false` 才渲染 `AndroidView(minimax/browser)`）。
- 最短复现（模型场景 S04）：
  1. 主聊取得租约并挂载槽位，然后 detach 槽位（模拟推入设置页/路由覆盖）；
  2. 在主聊发 `inspect`，实测 12,000ms 后返回 `{browser:true,ok:false,error:'browser_timeout'}`；owner 仍为 `bunny_main`，隐藏页面 `ready:true, attached:false` 保留。
  3. 另起环境：无任何槽位时对 t2 批准 navigate 并执行；实测 12,000ms 后 `browser_timeout`，但 `owner=t2`、`page.ready=true`、`pagesCreated=1`；随后主聊自动授权返回 `occupied`。
- 事件时间线：S04 第一个环境 `t=0` 初始 `task=null rev=1`，`t=0` navigate 后 `rev=2`（owner=`bunny_main`，page loading），`t=60` `rev=4` phase=ready，`t=130` `rev=6` action=inspect；随后等待 12,000ms 超时，期间无槽位使页面始终未 attached，最终返回 `browser_timeout`。第二个环境同样在 12,000ms 超时后保留 `owner=t2` 与 ready 隐藏页。
- 期望：前台命令不应因暂时无预览槽位挂 12 秒；失败时不应保留不可见的独占 owner/已加载页面阻塞其他任务。
- 实际：命令超时但仍占住唯一租约与隐藏页面；用户停留在设置/其他任务页时，后续主聊或其他任务自动授权被 `occupied` 阻塞。
- 修复方向（供 C/主控评估，不在本轮改产品）：在无槽位/路由覆盖时暂停或延后执行命令；或在超时/无可见视图时释放 owner 并销毁隐藏页；或在 Flutter 层保证 owner 变化时对应卡片/槽位可见。需同步评估现有 12 秒超时语义与依赖它的测试。

### DEF-V15L-02（P2）取消后未消费授权占用 30 秒

- 位置：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt:105-114`（`occupied` 把有效 grant 视为占用；`approve` 生成 30 秒 TTL）、`:115`（存在按 id 的 `revoke`）、`:117-122`（`release` 只匹配 `owner` 与 `token`，不清理未消费 grant）；`BunnyBrowser.kt:318-320`（release 命令无论 `lease.release` 结果都返回 `ok:true`）；`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1185-1203`（`releaseBrowser` 仅在 `browserLeases` 有登记时发送 release；`onBrowserCommand` 在发出命令前登记）、`:1441`（任务结束释放）、`:1913`（主聊失败释放）。
- 最短复现（模型场景 S19）：
  1. 空闲状态下对 t1 执行自动 `browserApprove`（合法 `perm_...` 与浏览器问题文案），得到 grant（30 秒 TTL），此时 owner 仍为 null；
  2. 在 t1 尚未发送浏览器命令前取消/结束任务，发送 `{browser:'release',session:'t1',lease:<t1 token>}`；实测返回 `{browser:true,ok:true}`，但 `lease.release` 因不匹配 owner/token 返回 false，grant 仍保留；
  3. 对 t2 自动 `browserApprove` 返回 `occupied`；29,999ms 时仍 `occupied:true`；30,000ms TTL 到期后才释放。
- 期望：任务取消/结束时对应未消费授权应立即撤销，其他任务无需等待完整 30 秒 TTL，且 release 不应在未清理任何状态时假装成功。
- 实际：未消费 grant 持续占用全局互斥 30 秒；Node 侧若尚未登记 `browserLeases` 甚至不会发 release；即便发出，native 也只按 owner/token 判断。主聊完成/失败路径同样存在“已批准但命令未发出”窗口。
- 修复方向：在 `BrowserLease` 增加按任务/按 grant 的撤销路径（或让 release 在无 owner 时撤销同任务未消费 grant）；Node 任务结束/取消应在无 `browserLeases` 登记时也能撤销未消费授权（可复用 `browserRevoke` 或可选字段，保持旧宿主回退）；`release` 返回值应区分“确实释放/撤销”与“无匹配”。

## 6. 观察项（非缺陷定级，需主控/相关组评估）

| 编号 | 内容 | 证据/行号 | 建议 |
| --- | --- | --- | --- |
| OBS-V15L-01 | `BrowserLease.used` 只增不减 | `BrowserLease.kt:95,131,149`；S21：500 次 claim 后 500 条，`clear()` 后仍 500 | 长时运行内存缓慢增长且旧 ID 永久占位；评估按时间/上限清理或随会话重建 |
| OBS-V15L-02 | 加载中关闭先发布带旧 owner 的 `interrupted` 再发布空状态 | `BunnyBrowser.kt:137-148`；S13：`t=100 rev4 task=bunny_main phase=interrupted` → `rev5 task=null` | Flutter 监听器可能短暂看到旧 owner；建议清 lease 前抑制中间发布或调整顺序 |
| OBS-V15L-03 | 前台自动授权先遍历主聊审批、再遍历任务请求，主聊持续有新请求时任务可能饥饿 | `bunny_foreground.dart:19-100,150-153,180`；S18 模型 4 轮均 `bunny_main`、任务未被尝试 | 在 `_dispatchPending` 增加按 owner 的公平轮转或饥饿保护 |
| OBS-V15L-04 | 旧 `BunnyBrowserDispatch` 自动派发未传 `automatic:true` | `bunny_browser.dart:556,628`；`approve` 仅 `automatic` 时抛 `BunnyBrowserOccupied`（`:134`） | 旧卡片路径遇占用直接失败而非重试；评估统一到前台队列或补齐自动标志 |

行为确认：`vision` 开关关闭同样调用 `close()`（`BunnyBrowser.kt:190-198`），S07 验证会销毁页面并清空 owner；如非预期需产品确认并提示用户，而非 QA 断言错误。

## 7. 风险

- **R-01（P2，DEF-V15L-01）**：无可见槽位时浏览器命令 12 秒超时并保留隐藏租约，影响多任务自动授权可用性；路由切换/设置场景易触发。
- **R-02（P2，DEF-V15L-02）**：取消/结束与命令 claim 之间的窗口造成 30 秒全局阻塞，Node 释放还可能静默 no-op 返回成功。
- **R-03（P3，OBS-V15L-01）**：`used` 集合无界增长与旧授权 ID 永久不可复用。
- **R-04（P3，OBS-V15L-03）**：主聊优先的自动授权队列在持续主聊请求下可能饿死任务。
- **R-05（P3，OBS-V15L-04）**：旧 `BunnyBrowserDispatch` 自动路径与前台队列行为不一致，占用时直接失败。
- **R-06（验证覆盖，BLOCKED）**：无 Kotlin/JVM、Flutter/Dart、Android SDK/设备，真机 WebView 可持续性、Activity 重建、锁屏/Doze、渲染进程丢失、Binder/权限未实测；模型结果不能替代真机。
- **R-07（工具链，BLOCKED）**：干净工作树缺 `re2js`，既有 Node 浏览器套件未复跑；未通过改依赖或锁文件绕过。
- **R-08（行为确认）**：关闭 vision 会结束当前浏览会话，UI 需明确告知；否则用户可能误以为仅关闭截图能力。

## 8. 主控接线点（符号与依赖）

| 接线点 | 文件:行号 | 依赖/说明 | 负责方 |
| --- | --- | --- | --- |
| 主聊浏览器卡片 owner 选择与监听 | `bunny_home.dart:4037-4038,4283,968-980` | 依赖 `BunnyBrowser.state` 的 `task`、`ModalRoute.isCurrentOf`、`_browserCall`；owner 不是当前路由时卡片/PlatformView 不活跃，与 DEF-V15L-01 直接相关 | 主控 |
| 主聊生命周期与唤醒 | `bunny_home.dart:933-965` | `resumed` 调 `_dispatchPending`，非 resumed 递增 `_grantEpoch`；依赖 `_backgrounded`、`_covered` | 主控 |
| 任务详情浏览器卡片与停止任务 | `bunny_task_detail.dart:246-249,1215-1216,457` | 详情卡仅在 owner 或 summary 存在时构建；停止任务调用 `BunnyBrowser.closeTask`（依赖 `bunny_browser.dart:116-120`）；需与 A/B 的取消路径协调撤销未消费 grant | 主控 / A |
| 前台自动授权派发与串行队列 | `bunny_foreground.dart:16-100,102-188`；关键 `19,75,150-153,180` | `browserApprove(... automatic:true)`、`BunnyBrowserOccupied` 重试、`_webQueue` 串行；主聊先于任务（OBS-03），取消撤销需在此/Node 协调 | 主控 / B |
| Flutter 浏览器 API 与旧自动派发 | `bunny_browser.dart:116-143,339-352,556,628` | `approve` 中 `occupied` 抛异常、`submit` 异常时 `browserRevoke`；`BrowserDispatch` 缺 `automatic` 标志；PlatformView 仅当前路由渲染 | 主控 / C |
| 原生浏览器生命周期与释放 | `BunnyBrowser.kt:100-148,186-285,290-367,387-434` | `mount`/槽位、12s 超时、`whenReady`/`eval` 可见性要求、`release` 只委托 `lease.release` 且总回 `ok`；修复 DEF-01/02 的主要落点 | C |
| 租约状态机 | `BrowserLease.kt:95-149` | `owner/token/grant/used`；`occupied` 与 `approve` 30s TTL；`release` 不清理未消费 grant；`revoke` 已存在但取消路径未统一调用 | C / B |
| Node 浏览器绑定与释放 | `bunny-browser.mjs:69-162,190-216`；`bunny-preview.mjs:246-260,1185-1203,1441,1913,2039,2464` | `browserOwner`/`browserQuestion`/`browserResult`/`browserPolicy`、`createApprovalQueue`、任务结束/主聊失败/清空/关闭释放；`browserLeases` 仅在 `onBrowserCommand` 登记；修复取消释放需保持旧宿主可选字段回退 | A / B / C |
| 原生 Broker 路由 | `NativeModelBroker.kt:141,147-148,186`；`BotRuntimeExecution.kt:141` | `release` 绕过模型解析、browser web 命令路由、preview 绑定；新增字段必须可选并校验跨会话/账号/轮次/租约归属 | C / 主控 |
| 审批队列与回执 | `bunny-preview.mjs:246-260`；`bunny-browser.mjs:127-162` | 真实 FIFO 队列与结果绑定已跑通（S15–S17）；取消状态需与 B 的回执/撤销一致，不把模型文本/网页/关键词当授权 | B |

接线协作约定：A 负责调度与引导；B 负责审批决策与回执；C 负责 WebView 与浏览器会话；主控负责 Flutter 主聊、任务详情、底部布局、未读及跨组整合。共享 `bunny-preview.mjs`、`bunny-actions.mjs` 等只动本组必要位置；新增逻辑优先独立模块；接线单独提交并列出符号和依赖；新增跨会话字段必须可选并明确账号、会话、轮次、请求或租约归属；拒绝过期串线；不得改变上游 pin、签名、构建配置、生产 CI 或锁文件，不新增常驻轮询/独立 Chromium/无关 Guest 唤醒。

## 9. 官方参考结论

官方 `83d6ef82` 的 Browser Use 生命周期原则（`policy.ts:50-57,75-79` 回合结束清理会话并释放 tab lease；`policy.ts:7-17` 能力开关；`browser-use.service.ts:82,738` 会话清理与权限关闭即阻断）可作为 Android 生命周期/权限边界的对照；但官方没有移动端内置 WebView、`BrowserLease`、预览槽位或主聊/任务队列实现，不能作为放宽 Android 原生权限或豁免上述缺陷的依据。详见 `01-OFFICIAL-REFERENCE.md`。

## 10. 交付与后续

- 本轮交付：`docs/research/v15-lease/`（报告、矩阵、缺陷、风险接线、复测计划、证据）、`dsh-go/tooling/bunny-reliability/v15-lease/`（运行器、模型、真实模块抽取、场景与锚点）；仅新增这两处目录。
- 提交：只暂存本组目录，`git diff --cached --stat` 与 `git diff --cached --check` 后提交带 `[skip ci]`；非强推 `qa/v15-lease`，不合并联合分支、不建 PR。若网络/TLS 阻碍推送，交付增量 ZIP（含 base/head/tree、bundle/patch、测试摘要、SHA256SUMS）并做干净工作树校验。
- 后续：收到 V15 集成 SHA 后，用同一夹具 `--root <V15_WORKTREE>` 复测，输出到 `docs/research/v15-lease/v15/evidence/`，使用 `--expect fixed` 验证 DEF-V15L-01/02 均转 PASS；不得覆盖首轮 V14 目录。详见 `05-V15-RETEST-PLAN.md`。
