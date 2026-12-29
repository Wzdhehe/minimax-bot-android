# 缺陷与最短复现（V14 基线 f411d72）

本轮确认 P0/P1 为 0；P2 缺陷 2 项。以下“实测”来自 `evidence/results.json` 的 S04/S19 场景；模型为源码派生状态机，配 59/59 源码锚点，真机/Flutter/Kotlin 运行仍为 `BLOCKED`（见 02 矩阵）。

## DEF-V15L-01（P2）无预览槽/路由覆盖时命令 12 秒超时并保留隐藏租约

- **关联场景**：S04-covered-route-no-slot（FAIL，2 项预期不符断言）。
- **源码位置**：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt:100-107`：`mount()` 查找 `slots.lastOrNull { it.task == lease.owner }?.box`；仅匹配 owner 的槽位才 `addView`，无槽位时只 `pauseMedia()` 而不挂载/释放。
  - `BunnyBrowser.kt:337-350`：先 `lease.claim(cmd,id,token)`，`navigate` 立即 `navigate(host,url)` 创建隐藏页面，再 `Operation(...).start()`。
  - `BunnyBrowser.kt:360-366`：命令 `result.get(12,TimeUnit.SECONDS)` 超时返回 `browser_timeout`。
  - `BunnyBrowser.kt:387-390`：`eval` 要求 `view.isAttachedToWindow && view.isShown && view.ready`；`:429-434`：`whenReady` 在 `!ready || !isAttachedToWindow || width<=0 || height<=0` 时每 100ms 重试。
  - `dsh-go/app/lib/bunny/bunny_browser.dart:339-352`：仅 `active = ModalRoute.isCurrentOf(context) != false` 且 Android 时渲染 `AndroidView(viewType:'minimax/browser')`；路由被设置/其他任务覆盖时不注册/挂载 PlatformView 槽位。
  - 交付/回退：`dsh-go` Node 预览把设置/工作台/其他任务页视为前台（`docs/qa/v13-permission-runtime.md:15`），因此这些路由下自动授权仍可发生。
- **最短复现（本地可复制）**：

```bash
cd /workspace/v15/lease
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs \
  --root /workspace/v15/lease --out /workspace/v15/lease/docs/research/v15-lease/evidence \
  --label v14-baseline --expect baseline
# 查看 results.json 中 S04-covered-route-no-slot 的 details/checks
```

模型步骤：

1. 主聊 acquire 后在 `slot` 上挂载并完成 navigate（`ready=true`）；`detachSlot(slot)` 模拟推入设置页/路由覆盖；
2. 主聊发送 `inspect`；`runCommand` 推进虚时钟，实测在 12,000ms 返回 `{browser:true,ok:false,error:"browser_timeout"}`；此时 `owner="bunny_main"`、页面 `ready=true`、`attached=false` 仍保留；
3. 另一环境无任何槽位：t2 通过自动 `browserApprove` 后 navigate；12,000ms 超时，但 `owner="t2"`、`page.ready=true`、`pagesCreated=1`；对主聊自动授权返回 `occupied`。
- **事件时间线（S04 第一环境）**：`t=0 rev1 task=null` → `t=0 rev2 task=bunny_main phase=loading action=navigate` → `t=60 rev4 phase=ready` → `t=130 rev6 action=inspect`；因槽位被 detach，`whenReady` 持续等待 attached/宽高，到 12,000ms 后才以 `browser_timeout` 结束，期间 owner 与隐藏页未被清理。
- **期望**：无可见预览槽时不应阻塞前台命令 12 秒，也不应在失败后保留不可见的独占租约与已加载页面阻塞其他任务。
- **实际**：返回 `browser_timeout`；owner 保留；隐藏页 `ready=true`；后续其他任务自动授权返回 `occupied`。
- **修复方向（建议，不在本轮修改产品）**：
  - 在 `BunnyBrowser`/`Operation`：无槽位或 `eval` 不可见时明确区分“暂停等待可见”与“命令失败”，超时/关闭时释放 owner 并销毁隐藏页或保留可恢复但不阻塞其他 owner 的状态；
  - 在 Flutter 主控：路由切换（设置、任务详情、底部面板等）时同步告知浏览器 `PlatformView` 是否可用，或保证 owner 对应卡片在当前导航栈可见；
  - 保留权限与交还规则（`user_control`、`needsInspect`、用户撤销），不要把不可见页面降级为静默后台授权。
- **协作归属**：C（WebView/`BunnyBrowser` 生命周期与槽位）、主控（Flutter 路由/卡片/底部布局）；A/B 配合验证调度与自动授权取消。

## DEF-V15L-02（P2）取消后未消费授权仍占用 30 秒

- **关联场景**：S19-cancel-grant-leak（FAIL，1 项预期不符断言）。
- **源码位置**：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt:105-106`：`occupied(task)` 只要 `grant.until > clock()` 就返回占用（对所有任务）；`:108-114`：`approve` 生成 `grant = Grant(..., clock()+30000)`；`:115`：`revoke(id)` 只按 id 清 grant；`:117-122`：`release(task,lease,terminal)` 仅在 `owner==task && token==lease` 时 `clear()`，否则返回 false，不会撤销未消费 grant；`:149`：`clear()` 不处理任何额外 grant 撤销逻辑（`invalidate()` 清 grant，但 release 未走到 clear）。
  - `BunnyBrowser.kt:318-320`：`if (web.optString("browser") == "release") { require(web.length()==3); if (lease.release(..., terminal=true)) close(); result.complete(...ok(true)) }`：释放失败也回 `ok:true`。
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:1185-1203`：`bindBrowser` 的 `onBrowserClosed` 清理映射；`releaseBrowser(session)` 若 `browserLeases.get(session)` 不存在直接 return，不发任何 web 命令；`onBrowserCommand` 仅在 `bunny-browser.mjs:127-162` 的 `browserResult` 发出 `client.stream` 前登记（`bunny-preview.mjs:1277-1279`、`:702-704` 设置 `browserLease`/登记）。
  - `bunny-preview.mjs:1441`（任务结束释放）、`:1913`（主聊非完成释放）、`:2039`（清空主聊释放）、`:2464`（关闭预览枚举所有登记 owner）。
  - `bunny_browser.dart:122-143`：`approve` 在 `submit()` 抛错时调用 `browserRevoke`，但任务在自动 approve 成功之后、命令发出之前的取消/结束窗口不在该 catch 覆盖范围。
- **最短复现（本地可复制）**：同上运行 `run.mjs`，查看 `S19-cancel-grant-leak`：
  1. `browserApprove({task:'t1',id:'perm_t1-cancel0001',question:...,automatic:true})` 返回 `true`，grant 生成，`owner=null`；
  2. 发送 `{browser:'release',session:'t1',lease:UUIDS.t1}`；返回 `{browser:true,ok:true}`，但 grant 仍存在、`owner=null`；
  3. 对 t2 自动 `browserApprove` 返回 `occupied`；29,999ms 仍占用；30,000ms TTL 到期后才释放。
- **事件时间线（S19）**：`t=0` 初始状态 `task=null rev1`；自动授权不触发 state 发布（仅 grant 写入）；`release` 后 `owner=null`、grant `until=30000` 仍在；`t=29999` occupied=true；`t=30000` occupied=false。
- **期望**：任务取消/结束（含主聊完成/失败）应立即撤销该任务尚未消费的授权，不占用其他任务 30 秒；release 无匹配时不应伪装成功或应明确返回状态。
- **实际**：未消费 grant 持续占用全局互斥 30 秒；若命令因取消未到 `_handleCommand` 的 `claim`（`BunnyBrowser.kt:333-335` 的 `cancelled()` 分支），或在 Node 侧未登记 `browserLeases`，释放路径无法清掉 grant；native 仍返回 `ok:true`。
- **修复方向（建议）**：
  - Native `BrowserLease`：`release` 在无 owner 或匹配失败时检查 `grant?.task == session` 并撤销该 grant（或提供显式 `revoke(task/id)` 路径）；`BunnyBrowser` 的 release 返回值区分实际释放/无匹配，同时保持旧宿主兼容（`ok` 语义变更需评估旧调用方）；
  - Node `bunny-preview.mjs`：任务结束/取消即使没有 `browserLeases` 登记，也撤销量化中的未消费授权（可复用 `browserRevoke` 或兼容的可选 release 字段）；保持现有事件协议和旧宿主回退；
  - Flutter：在自动 `approve` 成功后、`submit` 未完成/任务停止时，确保撤销路径覆盖该窗口；取消回执与 B 的审批决策一致，拒绝过期串线。
- **协作归属**：B（审批决策、回执/撤销语义）、C（原生租约与 release/revoke）、A（任务取消调度）；主控确保 Flutter 前台派发在取消时调用撤销。

## 观察项与行为确认

| 编号 | 级别 | 内容与证据 | 行号/场景 | 建议 |
| --- | --- | --- | --- | --- |
| OBS-V15L-01 | P3 观察 | `used` 集合只增不减；500 次 claim 后 500 条，`clear()` 后仍 500 | `BrowserLease.kt:95,131,149`；S21 | 评估按 TTL/上限裁剪或在切号/退役时重建；需保持防重放 |
| OBS-V15L-02 | P3 观察 | 加载中 close 先发布旧 owner 的 `interrupted`，再发布空 owner | `BunnyBrowser.kt:137-148`；S13：`t=100 rev4 task=bunny_main phase=interrupted` → `rev5 task=null phase=interrupted` | 调整 `close()` 顺序或在 `interrupt` 时抑制中间发布，避免 UI 短暂看到旧 owner |
| OBS-V15L-03 | P3 观察（公平性） | 前台自动授权先遍历主聊审批后任务请求；主聊每轮有新请求时任务未获尝试 | `bunny_foreground.dart:19-100,150-153,180`；S18 模型 `claims=[bunny_main×4]` | 改为按 owner 公平轮转；真实 Flutter 行为仍为 BLOCKED，需 Widget 测试验证 |
| OBS-V15L-04 | P3 观察 | 旧 `BunnyBrowserDispatch` 调用 `approve` 未传 `automatic:true`，占用时抛平台异常置 failed，不走 `occupied` 重试 | `bunny_browser.dart:556,628,134`；源码锚点 | 统一旧自动派发到前台队列，或补 `automatic` 标志并覆盖占用重试 |
| 行为确认 | 设计确认 | 关闭 `vision` 也会调用 `close()` 销毁当前页面并清 owner | `BunnyBrowser.kt:190-198`；S07 实测 `owner=null, page=null, destroyed=1` | 如产品意图只是停截图，应拆开开关；否则 UI 文案需明示会结束会话 |
