# 后台提问折叠/展开最小 widget 测试

- 测试文件：`dsh-go/tooling/bunny-reliability/v16-flutter/flutter/v16_background_questions_test.dart`。
- 运行方式：由 `run.mjs` 复制产品 app 到一次性目录，只叠加测试文件，以
  `BUNNY_PREVIEW=true`、`V10_WIRING=true`、`--concurrency=1` 运行；不修改产品源码。
- 合成夹具：主聊存在活动浏览器预览（`task: bunny_main`, `phase: ready`）、一个运行中 turn（
  `active: {id: running, sessionId: main, canSteer: true}`）；收件箱同时到达 1 条其他任务权限请求 `pq` 与 1 条
  提问请求 `dq`（`task/inbox`），全部为本地假客户端响应。

## 断言（共 25 项，全部通过）

1. **到达后先折叠**：`BunnyBrowserCard` 存在；`Key('bunny.approvals.restore')` 可见；
   `bunny.task.request.pq` / `bunny.task.request.dq` 均不可见。
2. **折叠时草稿/焦点/停止入口保留**：在 `bunny.draft` 输入「草稿保留」后焦点在草稿、文本正确、
   `Key('bunny.stop')` 可见。
3. **手动展开一次**：点击 restore 后只出现 1 张权限卡 `bunny.task.request.pq`；不存在重复的
   `bunny.task.inbox.bubble.pq`；标题为 `任务待处理 · 2`；焦点没有移到审批卡内（
   `primaryFocus` 不在 `BunnyApprovalQueue` 子树）；确认展开分支按现有设计替换 composer 槽位
   （`bunny.draft` 此时不在树中，文档化为 `expandedComposerReplaced=true`）。
4. **切换下一项**：点击 `Icons.skip_next` 后只出现 1 张提问卡 `bunny.task.request.dq`，权限卡隐藏，
   「方案 A」只出现 1 次，焦点仍不在审批卡内。
5. **持续轮询不重复/不抢焦点**：泵 3 次 × 4 s（覆盖收件箱退避进度）后仍只有 1 张 `dq` 卡、`pq` 未复活，
   焦点未进入审批队列。
6. **最小化回折叠**：点击 `bunny.approvals.minimize` 后 restore 入口恰好 1 个、`dq` 卡隐藏、
   焦点未移到审批队列；草稿文本仍为「草稿保留」（证明展开/最小化期间草稿 controller 保留）；
   `bunny.stop` 恰好 1 个；草稿可重新点击聚焦。
7. **停止入口仍工作且只调用一次**：点击 `bunny.stop` 后假客户端只收到 1 次 `stop`，且 `id == running`。

实测日志：

```
V16FLUTTER|WIDGET|name=background_questions_collapse_expand|status=PASS|checks=25|focusRetained=true|duplicateCards=0|draftRetained=true|stopRetained=true|expandedComposerReplaced=true
```

## 与源码相符的行为说明（重要）

- **展开时 composer 被替换是现有实现**：`bunny_permission_panel.dart:239-252` 的 mini 分支渲染
  `TextButton(restore) + widget.composer`；如需展示审批卡，`254-299` 的展开分支返回 `Material` 卡片，
  不再渲染 `widget.composer`。因此展开状态下 `bunny.draft` 与 `bunny.stop` 不在 widget 树中，
  草稿文本由 `BunnyHome` 的 `draft` controller 保留，最小化后恢复输入框与停止入口。
- **无抢焦点**按“应用不得把焦点移到审批卡（到达、展开、skip_next、轮询、最小化都不移）”验证；
  用户主动点击 restore 按钮导致原 composer 被卸载而焦点清空，不是审批卡主动抢焦点。最小化后输入框不会自动重新聚焦，
  测试用一次用户点击 `bunny.draft` 验证可重新聚焦。
- **不覆盖**：真机键盘/IME、真实无障碍焦点、不同屏幕尺寸/横竖屏、任务详情页的审批队列、真实服务端审批回执；
  该测试仅证明折叠/展开一次、无重复卡、无程序化抢焦点、草稿文本保留、折叠态与恢复后的停止入口可用。
- 如果 Codex C 要把“展开时仍可见停止入口/输入框”作为硬性验收，最小改动方向是在展开分支渲染卡片后再渲染
  `widget.composer`（并确保高度约束），但这会改变既有审批面板布局，需要产品确认后再改；本测试未改产品逻辑。
