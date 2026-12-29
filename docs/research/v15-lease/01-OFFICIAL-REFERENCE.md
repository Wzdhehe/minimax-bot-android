# 官方参考与 Android 适配对照（只读）

官方仓库：`MiniMax-AI/minimax-code`，固定 SHA `83d6ef829e74471eef2ab0adfac9fad361c71967`，本地只读源位于 `/workspace/v14/official-src`；本轮未修改该目录。

官方没有 Bunny Android 的移动端内置浏览器与 `BrowserLease` 实现。以下仅引用可核对的官方 Browser Use 生命周期事实，作为 Android 适配与产品要求的对照，**不得借官方名义放宽 Android 原生权限或移动端限制**。

## 官方实证（SHA 83d6ef82）

1. **能力开关**：`packages/local-runtime-v2/src/service/browser-use/policy.ts:7-17` 的 `isBrowserUseToolingAvailable` 要求 `browserUseToolingEnabled === true`，并对 provider 做归一化判断；这不是移动端开关。
2. **回合结束释放标签页租约**：`policy.ts:50-57` 注释明确 Agent Browser control 生命周期为 turn end（completed、failed 或 stopped）释放 tab lease 并清理 Agent 页面；`ask_user` 不改变 Browser control，模型通过 `release_tab` 将页面交还用户。`policy.ts:75-79` 在 `turn_end` 调用 `clearTurn` 并派发生命周期通知。
3. **回合结束清理会话**：`browser-use.service.ts:82` 在 `turn_end` 删除 ephemeral browser session；`:738` 显示回合内 Browser control 权限被关闭时返回 `BROWSER_CONTROL_DISABLED`。
4. **独占技能步骤**：`policy.ts:63` 创建 `createBrowserSkillExclusiveStepHook`，要求加载 Browser Skill 的助手步骤只含该 skill 调用，不得与其他工具同回合混用（`policy.ts:75` 注册 `after_llm_call`）。这是桌面 Browser Use 的技能编排约束，不是 Android 嵌入式 WebView 租约规则。

## 三层对照（官方实证 / Android 适配 / 产品要求）

| 议题 | 官方实证（83d6ef82） | Android 基线适配（f411d72） | 产品要求与判断 |
| --- | --- | --- | --- |
| 结束即释放 | `turn_end` 清会话并通知释放 tab lease（`policy.ts:50-57,75-79`；`browser-use.service.ts:82`） | 任务结束 `bunny-preview.mjs:1441` 调 `releaseBrowser`；主聊失败 `:1913`、清空主聊 `:2039`、关闭预览枚举所有 owner `:2464` | 方向一致；但 Android 授权已发出而命令尚未 `claim`/未登记 `browserLeases` 时，释放会落空（DEF-V15L-02） |
| 单一控制者 / 互斥 | 官方使用 tab lease 并在回合结束释放 | `BrowserLease.kt:105-114` 用单一 `owner` + 30 秒一次性 `grant`；`occupied` 同时检查 owner 与 grant；`BunnyBrowser.kt:214-238` 的 `browserApprove` 管理授权 | 保持单一浏览器实例与跨主聊/任务互斥；授权不得被模型文本替代 |
| 人工接管与交还 | `ask_user` 不改变控制；通过 `release_tab` 显式交还（`policy.ts:50-57`） | `BunnyBrowser.kt:239-264` 的 `browserTake` / `browserReturn`；`BrowserLease.kt:142-147` `handoff` 增加 `needsInspect`；页面命令期间返回 `user_control` | Android 保留人工接管、交还后必须先 `inspect`、禁止自动续跑；与官方显式交还原则一致 |
| 权限与能力门控 | 需开启 `browserUseTooling`（`policy.ts:7-17`），权限关闭即阻断（`browser-use.service.ts:738`） | `BunnyBrowser.kt:190-238` 检查 enabled/vision/`automatic` 与 native 权限；`bunny-browser.mjs:204-216` 的 `browserPolicy` 一旦 block 即关闭能力；节点 `browserQuestion`/`browserResult` 绑定真实授权 | 不得用官方文档放宽 Android 原生权限、敏感信息保护、用户禁用与撤销；保持官方与 Android 权限双边界 |
| 队列与公平性 | 官方未定义 Android 主聊/多任务共享同一嵌入式实例的队列规则 | 节点 `bunny-preview.mjs:246-260` 的 `createApprovalQueue` FIFO；Flutter `bunny_foreground.dart:19-100` 先主聊审批后任务请求，`:180` 串行 `_webQueue` | 产品要求主聊与三个任务公平竞争同一实例；发现主聊优先可能造成任务饥饿（OBS-V15L-03） |
| 视觉/截图能力 | 官方由模型输入能力与 Browser 工具策略决定，非移动端 WebView | `BunnyBrowser.kt:190-198` 关闭 `enabled` 或 `vision` 都调用 `close()`；`browserApprove` 对图标定位要求 `vision` + `canShareIcons`（`BrowserPage.kt:39`） | 保留视觉截图需显式授权与原生检查；关闭 vision 会结束当前会话，需 UI 明示（行为确认） |

## 结论

- 可用官方事实支持的原则只有：回合/任务结束时释放租约、单一控制者、显式人工交还、能力门控与权限关闭即失效。
- Android 的嵌入式 WebView 单实例、`createApprovalQueue`、`BunnyBrowser` 槽位与 Flutter `PlatformView` 路线限制属于 Android 适配与产品要求，官方没有对应实现；不能把官方当成 Android 行为正确的豁免依据。
- 本次首轮发现的两个缺陷都在 Android 适配层（预览槽可见性与取消释放/撤销），不是官方 Browser Use 规则的放宽。
