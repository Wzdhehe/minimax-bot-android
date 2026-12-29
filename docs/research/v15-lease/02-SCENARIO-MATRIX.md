# 场景矩阵与断言汇总（V14 基线 f411d72）

执行命令：

```bash
cd /workspace/v15/lease
node dsh-go/tooling/bunny-reliability/v15-lease/run.mjs --root /workspace/v15/lease --out docs/research/v15-lease/evidence --label v14-baseline --expect baseline
```

证据：`evidence/results.json`（含每个场景的断言明细、事件时间线、细节）；场景源码：`dsh-go/tooling/bunny-reliability/v15-lease/lib/scenarios.mjs`；本地模型：`lib/android-model.mjs`（由 `BunnyBrowser.kt`、`BrowserLease.kt`、`BrowserPage.kt`、`bunny_browser.dart` 等派生）；真实模块：`bunny-browser.mjs` 与从 `bunny-preview.mjs` 抽取执行的 `createApprovalQueue`。

## 状态统计

- 可执行场景 21 个：`PASS=19`，`FAIL=2`（S04、S19，均为缺陷复现的预期失败）
- 阻塞 `BLOCKED=4`（B01–B04）；待复测 `NOT_RUN=1`（N01）
- 断言 200 项：197 项满足，3 项失败（S04 两项、S19 一项），非预期失败 0
- 源码锚点 `59/59 OK`

## 场景表

| 场景 | 覆盖内容 | 套件 | 状态 | 断言/失败 | 结论或关联 |
| --- | --- | --- | --- | --- | --- |
| S01-acquire-main | 主聊获取唯一实例、事件 revision 单调、loading 先于 ready、inspect 填充 refs | android-model | PASS | 9 / 0 | 单实例 1 页 1 WebView；loading 事件已带 `action=navigate`（与 `BunnyBrowser.kt:290-358` 顺序一致） |
| S02-contention-four-owners | 主聊与 t1/t2/t3 竞争同一实例；自动/手动审批、越权命令、释放后继任 | android-model | PASS | 13 / 0 | 非 owner 自动授权返回 `occupied`；未授权拒绝；释放后 t1 继任并 instance→2 |
| S03-fold-expand-task-switch | 折叠/全屏/任务切换、无 owner 槽位时 media pause、恢复单实例 | android-model | PASS | 17 / 0 | 始终 1 页 1 WebView；owner 不变；任务切换仅 detach 不销毁 |
| S04-covered-route-no-slot | 路由覆盖/设置页无预览槽时 inspect / navigate 行为与隐藏租约 | android-model | FAIL | 9 / 2 | **DEF-V15L-01**：无槽位命令 12,000ms 超时 `browser_timeout`；owner 保留、隐藏 ready 页保留；后续主聊自动授权 `occupied` |
| S05-foreground-background-idle | 前后台 pause/network cancel、120 秒空闲释放、重进取消计时、无重复发布 | android-model | PASS | 13 / 0 | 119,999ms 仍存活；120,000ms 释放并销毁一次；attach 取消过期计时 |
| S06-lock-screen | 锁屏当作 activity 缺失：命令拒绝、审批需 activity、短锁恢复、长锁 120s 释放 | android-model | PASS | 7 / 0 | 期间命令 `browser_unavailable`；120s 后 owner/page 清空 |
| S07-settings | 设置 vision/enabled 开关、清空、禁用中命令中断、二次获取 | android-model | PASS | 13 / 0 | 产品规则：vision 关闭也会 `close()`（`BunnyBrowser.kt:190-198`）；启用后可重取；禁用中断在途命令返回 `browser_stopped` |
| S08-activity-recreate | Activity 重建立即 close、旧回调隔离、新 Activity 可重新导航 | android-model | PASS | 9 / 0 | `isChangingConfigurations` 触发立即关闭；旧命令 `browser_stopped`；新页新 WebView |
| S09-renderer-lost | 渲染进程丢失关闭 owner/page、旧 eval 不复活、下个 owner 可接管 | android-model | PASS | 6 / 0 | `BrowserPage.kt:370-376` 的 gone 路径；后续 t2 新页成功 |
| S10-load-timeout-retry | 页面加载 10 秒超时 `page_timeout`、失败页保留 owner、retry 重开 | android-model | PASS | 8 / 0 | 10,000ms 超时（`BrowserPage.kt:131-132`）；重试 instance→2；迟到首个加载不覆盖重试 |
| S11-command-timeout | 命令 12 秒超时 `browser_timeout`、owner 保留、迟到回调忽略、下一命令成功 | android-model | PASS | 7 / 0 | 12,000ms 超时（`BunnyBrowser.kt:360-366`）；在途状态清空；generation 递增 |
| S12-grant-expiry | 一次性授权 30 秒占用与过期、过期后不可 claim、可重新 approve | android-model | PASS | 7 / 0 | 29,999ms 仍 occupied；30,000ms 释放；未消费 ID 过期后可再批 |
| S13-close-release-manual | 错误 owner/instance 关闭拒绝、非 owner release 无效、手动接管/交还、交还需 inspect、加载中关闭事件 | android-model | PASS | 13 / 0 | 手动期间命令 `user_control`；交还后需 inspect；加载中关闭发布 rev4 旧 owner `interrupted` → rev5 task=null（观察 OBS-V15L-02） |
| S14-old-owner-stale | 旧 owner 迟到 release/close/inspect 与过期票据隔离 | android-model | PASS | 8 / 0 | 旧 release 为 no-op；旧 close `not_owner`；t2 页面不受影响 |
| S15-node-result-binding | 真实 `bunny-browser.mjs` `browserResult` → 本地原生模型绑定；缺失 lease 前置拒绝；close_tab | product-node | PASS | 7 / 0 | 真实模块发送 `{browser:'navigate',session:'t1',lease,approval,...}`；结果 `untrusted:true`；close 清除 owner/page |
| S16-node-owner-question-policy | 真实模块的 owner 规则、参数归一化、approval 文案、拒绝危险 URL/项、policy latch、status 重试 | product-node | PASS | 24 / 0 | 主聊/任务/recovery/worker owner 规则一致；`http:`/敏感 query/畸形 ref 被拒绝；block 后 status 关闭 |
| S17-approval-queue-fairness | 真实 `createApprovalQueue` 抽取执行：busy 延迟、FIFO、过期跳过、cancel、四竞争者顺序 | product-node | PASS | 9 / 0 | 四竞争者按到达顺序 m→t1→t2→t3；过期队首 `queue_expired` 后继续；cancel 清空且可复用 |
| S18-flutter-auto-queue | 源码派生 Flutter 前台自动授权队列：占用重试、取消、主聊优先公平性 | android-model | PASS | 5 / 0 | 串行队列一次一主；`occupied` 移除后重试；取消请求不 approve/claim；主聊每轮新请求会使任务未获尝试（观察 OBS-V15L-03） |
| S19-cancel-grant-leak | 原生自动授权已发但任务未发命令即取消/结束 | android-model | FAIL | 8 / 1 | **DEF-V15L-02**：release 返回 `ok:true` 但 owner=null、grant 仍在；其他任务仍 `occupied` 直到 30,000ms TTL |
| S20-profile-retire | 切号/退役使票据失效、命令拒绝、重复 retire 只关闭一次、退役完成后可重新授权 | android-model | PASS | 6 / 0 | retirement 立即禁用并 close；重复 retire 不重复销毁；新 owner 可工作 |
| S21-used-set-growth | 授权 ID `used` 集合清理行为 | android-model | PASS | 2 / 0 | 500 个已用 ID 在 500 次 claim 后全保留，`clear()` 后仍 500（观察 OBS-V15L-01） |

## 阻塞与待复测

| 项 | 内容 | 状态 | 原因 |
| --- | --- | --- | --- |
| B01-kotlin-compile | Kotlin/JVM 编译并运行 `BrowserLeaseTest`/`BunnyBrowser` 宿主测试 | BLOCKED | 沙箱无 `java`/`javac`/`kotlinc`/Android 依赖，未编译 Kotlin；仅有源码锚点 + 本地状态机 |
| B02-flutter-tests | Flutter `bunny_browser`/`foreground` 等 Widget 测试 | BLOCKED | 沙箱无 `flutter`/`dart`，无法运行 Dart Widget 测试或验证真实路由重建 |
| B03-android-webview | Android ARM64 `BUNNY_PREVIEW=true` 真机 WebView/Activity/锁屏/渲染进程/权限 | BLOCKED | 无 Android SDK、Gradle、adb、设备；模拟不能证明 WebView 真机可持续运行 |
| B04-existing-browser-node-tests | 既有 `test-bunny-browser*.mjs` / `dispatch-browser` 套件 | BLOCKED | 干净工作树缺少 `dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js`，导入失败；未创建依赖软链 |
| N01-v15-retest | V15 集成 SHA 同夹具复测 | NOT_RUN | V15 集成 SHA 尚未提供；首轮固定 V14 基线，结果分目录留存 |

## 测试口径说明

- 本地模型是**源码派生的确定性状态机**，用来在无 Kotlin/JVM/Flutter 工具链时验证 Android 调用路径的可运行逻辑；`product.mjs` 用 59 条源码锚点检查被测工作树是否漂移。它不是真机证据，也不是行为镜像替代真实产品模块：能直接导入的 `bunny-browser.mjs` 与 `createApprovalQueue` 已真实执行。
- 不使用外部账号、付费模型、真实手机或外部消息；全部为合成 URL、合成审批 ID 与本地夹具。
- 预期红测不计为通过：S04/S19 的 FAIL 是缺陷的实测证据，修复后应转 PASS（V15 复测使用 `--expect fixed`）。
