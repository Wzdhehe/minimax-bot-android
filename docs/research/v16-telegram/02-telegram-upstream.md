# 上游 Telegram Android 对照（固定提交，只读源码证据）

- 对照仓库：`TelegramMessenger/Telegram-Android`（旧名 `DrKLO/Telegram` 会重定向，GitHub repo id 13862381）。
- 固定提交：`4a0740dc2a41e53bbb563eee9dafdcf3999bb8d7`。
- 许可证证据：根 `LICENSE` 为 GNU GPL v2 全文（18092 字节，git blob `d159169d1050894d3ea3b98e1c965c4058208fe1`，本地 sha256 `8177f97513213526df2cf6184d8ff986c675afb514d4e68a404010521b880643`）；`ChatActivity.java` 文件头写明 “licensed under GNU GPL v. 2 or later” 并指向该 `LICENSE`。本报告只做只读对照与短引用，不把上游源码拷入本仓。
- 只读取得文件（不在仓库内，位于 `/workspace/.tmp/telegram-upstream`；任务结束前可清理）：
  - `TMessagesProj/src/main/java/org/telegram/ui/ChatActivity.java`，49229 行，sha256 `bdbc93766ab3590eb5c1affe2a8768987378ba988fce9cb270f497dce4fe00f8`，git blob `64cc01d7fd3b3c4ad82841bcdfaa45ba416179dd`（API 元数据）。
  - `TMessagesProj/src/main/java/org/telegram/messenger/MessagesController.java`，23970 行，sha256 `7fd611a045c116b95ea5800ca44f8301e269574859795c49da9caf3c97b8b43b`。
  - `TMessagesProj/src/main/java/org/telegram/ui/Components/ChatActivityEnterView.java`，20794 行，sha256 `3ce23c3da2d47c2d2d7b92b0ca29b79b3e52cc5246b62c3f3268a9bbf60af8b4`（已取得，未纳入本次消息时间线分析）。
- 明确的取证阻塞：
  1. `TMessagesProj/src/main/java/org/telegram/ui/Adapters/MessagesAdapter.java` 在该提交路径返回 404（14 字节响应），未取得；列表适配细节只能依据 `ChatActivity` 内部 `ChatActivityAdapter` 及 `MessagesController`。
  2. 直连 `git ls-remote`/`git clone` 与部分 raw URL 失败（GnuTLS/超时）；最终通过 `curl --http1.1` raw.githubusercontent.com 与 jsDelivr 取得上述文件。未使用内置浏览器。
  3. 上游是 Android/Gradle 工程，本离线沙箱没有完整 Android 工具链且不能联网拉依赖，**未编译、未运行上游测试**；以下全部是固定提交的源码证据与据此的静态推断，不是实测。

## 1. 消息到达（新消息）

- `MessagesController.java:20216` 发布 `didReceiveNewMessages(dialogId, messages, scheduled, mode)`；另有 `18024`、`19239` 等发布点。
- `ChatActivity.java:23334-23364` 接收 `NotificationCenter.didReceiveNewMessages`：按 `dialog_id` 过滤，不匹配直接返回；匹配后调用 `processNewMessages(arr)`。
- `processNewMessages`（`ChatActivity.java:26707-26710`）：
  - 首屏/前向历史尚未填满分支（`26984+`）：批量处理新消息，末尾 `updateVisibleRows()`（`27055` 附近）；scheduled 分支 `27127` 直接 `chatAdapter.notifyDataSetChanged(true)`。
  - 常规已填满尾部追加分支（`27070+`）：对每条新消息在已加载 `messages` 上查找插入点 `placeToPaste`（`messages.indexOf` 与按日期/ID 比较的循环，约 `27190-27215`）；插入后 `messages.add(placeToPaste, obj)`（`27385`），随后：
    - `chatAdapter.notifyItemChanged(chatAdapter.messagesStartRow + placeToPaste);`（`27396`）
    - `chatAdapter.notifyItemInserted(chatAdapter.messagesStartRow + placeToPaste);`（`27397`）
  - 即：**新消息正常尾部到达是逐条增量插入通知**，但定位插入点包含对已加载消息数组的线性扫描；批量到达时每条各发一对 item 通知，未合并为一次 range 通知。

## 2. 删除

- `MessagesController.java` 的删除路径发布 `NotificationCenter.messagesDeleted`：`7485`、`7660`、`15784`、`19260`、`19391`、`19440`、`21473` 等。
- `ChatActivity.java:23637-23706` 接收 `messagesDeleted`：按 `messagesDict[0]` 收集已加载对象后调用 `processDeletedMessages(...)`（`23671`）。
- `processDeletedMessages`（`ChatActivity.java:27779+`）：
  - 对每条被删消息在 `messages` 中 `indexOf`、`remove` 并维护 `messagesByDays`/索引，随后对每个被删位置 `chatAdapter.notifyItemRemoved(pos, thanos)`（`28079`）。
  - 删除结束后，若列表仍非空：
    ```java
    chatAdapter.notifyItemRangeChanged(chatAdapter.messagesStartRow, chatAdapter.getMessages().size());
    ```
    （`28104` 附近）——**对全部已加载消息范围发一次 range changed**；紧接着 `updateVisibleRows()`（`28107`）刷新当前已挂载子视图（只遍历 `chatListView.getChildCount()` 个 child，`36561-36565`）。
  - 结论：删除不是逐条全量重排，但收尾会把“全部已加载消息”作为一个 range 通知，并重新绑定所有可见行；已加载量很大时仍是 O(已加载量) 的适配通知。

## 3. 编辑 / 批量更新 / 媒体更新

- 收集编辑：`MessagesController.java:16643` 声明 `editingMessages`；`17642-17745` 解析 `TL_updateEditMessage` / `TL_updateEditChannelMessage` 并加入 `editingMessages`（`17738-17741`）；`18075-18087` 落库并调用通知控制器处理。
- 发布更新：`MessagesController.java:19189-19233` 对 `editingMessagesFinal` 更新旧对象后，`19233` 发布 `NotificationCenter.replaceMessagesObjects(dialogId, arrayList, false)`；其它发布点：`5956`、`10010`、`18039`、`18051`、`19142`、`19244`、`20213`。
- `ChatActivity.java:24703-24731` 接收 `replaceMessagesObjects`：`doOnIdle(() -> replaceMessageObjects(messageObjects, loadIndex, false))`（合并到空闲队列批量应用）。
- `replaceMessageObjects`（`ChatActivity.java:28142+`）：
  - 对每条新对象：`MessageObject old = messagesDict[loadIndex].get(id)`；`int index = messages.indexOf(old)` 线性定位（`28241`）；`messages.set(index, messageObject)`（`28296`）；未分组场景调用 `chatAdapter.updateRowAtPosition(chatAdapter.messagesStartRow + index)`（`28298`）。
  - 分组变化时对分组末尾发 `notifyItemRangeChanged(index + messagesStartRow, groupedMessages.messages.size())`（`28372+` 区域）。
  - 若走 `updateRowWithMessageObject(..., replace=true)`（`ChatActivity.java:40012-40045`），会 `notifyDataSetChanged(true)` 全量刷新。
- 批量全量刷新：
  - `NotificationCenter.updateAllMessages` → `ChatActivity.java:24543-24556` `doOnIdle` 中对已挂载消息标记 `forceUpdate`，再 `chatAdapter.notifyDataSetChanged(false)`（**全部行全量通知**）。
  - `updateMessageMedia`（`24572-24622`）：按消息存在性尝试 `updateRowWithMessageObject`（`24618`），否则 `updateVisibleRows()`（`24621`）——仅可见行。
  - `didUpdateReactions`（`24498-24520`）等存在 range 更新路径；`historyCleared` 等在清理/重载后多处直接 `notifyDataSetChanged(true)`。

## 4. 历史前插与锚点

- 历史页加载完成走 `ChatActivity.messagesDidLoad`（`ChatActivity.java:21815-23032+` 大分支）。
- 向较新方向（`load_type == 1`）插入：`22768-22773`
  ```java
  chatAdapter.notifyItemRangeInserted(1, newRowsCount);
  chatAdapter.updateRowsSafe();
  ... scrollToPositionWithOffset(chatAdapter.messagesStartRow + scrollToIndex, top);
  ```
  其中 `scrollToIndex = messages.indexOf(scrollToMessageObject)`，`top` 来自更新前遍历可见 child 记录的 `getScrollingOffsetForView(v)`。
- 向更早历史插入（`22880-22916`）：
  - 先记录当前顶部可见消息 `scrollToMessageObject` 与其 `top` 偏移；
  - `int insertStart = chatAdapter.messagesEndRow; chatAdapter.updateRowsInternal();` 重新计算行号；
  - 移除 loadingUpRow：`notifyItemRemoved(loadingUpRow)`；
  - 插入新行：
    ```java
    if (moveCurrentDateObject) {
      notifyItemRemoved(insertStart - 1);
      notifyItemRangeInserted(insertStart - 1, newRowsCount + 1);
    } else {
      notifyItemChanged(insertStart - 1);
      notifyItemRangeInserted(insertStart, newRowsCount);
    }
    ```
  - 锚点：`scrollToPositionWithOffset(chatAdapter.messagesStartRow + scrollToIndex, top)`；
  - 部分无法走增量通知的分支回退 `chatAdapter.notifyDataSetChanged(true)`（`22806`、`22919`、`23032`、`23137`；以及 frozen 场景 `1408/1418/1424`）。
- 结论：前插有“记录顶部可见锚点 + item range 插入 + scrollToPositionWithOffset 还原”的成熟机制；但不是所有分支都增量，存在多处 `notifyDataSetChanged(true)` 全量回退。

## 5. 列表通知与适配层（`ChatActivityAdapter`）

- 行偏移：`updateRowsInternal()`（`ChatActivity.java:38657+`）按头部/底部特殊行与消息数重算 `messagesStartRow/messagesEndRow/rowCount`；`updateRowsSafe()`（`38627-38653`）在行数或任意特殊行变化时退化为 `notifyDataSetChanged(false)`。
- 每个通知覆写（`notifyDataSetChanged` `40048`、`notifyItemChanged` `40088`、`notifyItemRangeChanged` `40106`、`notifyItemInserted` `40124`、`notifyItemRangeInserted` `40160`、`notifyItemRemoved` `40188/40205`、`notifyItemRangeRemoved` `40226`）都先调用 `updateRowsInternal()` 再 `super.notify*`——即每次通知都有 O(1) 行偏移重算；`notifyDataSetChanged` 还会遍历尾部取是否隐藏骨架屏。
- `updateVisibleRows()`（`36561-36565`）只遍历 `chatListView.getChildCount()` 的已挂载子视图并 `cell.setMessageObject(...)`；带条件版本在 `36666`。
- `updateRowWithMessageObject`（`40012-40045`）：`allowInPlace` 时找已挂载同对象 cell 直接 set；否则 `messages.indexOf(messageObject)` 线性定位；`replace=true` 直接 `notifyDataSetChanged(true)`，否则 `updateRowAtPosition`（`39971+`）。

## 6. 哪些操作仍全量 / 高成本（给 Codex A 的核对表）

| 操作 | 上游入口/关键行 | 通知方式 | 仍全量/线性点 |
| --- | --- | --- | --- |
| 新消息到达（常规尾部） | `ChatActivity:23334`, `26707-27397` | 每条 `notifyItemChanged` + `notifyItemInserted` | 每条在 `messages` 上线性找 `placeToPaste`；批量逐条通知 |
| 新消息（首屏/特殊/scheduled） | `26984+`、`27127` | `notifyDataSetChanged(true)` 或末尾 `updateVisibleRows` | 首屏重建/全量刷新 |
| 删除 | `23637`、`27779-28107` | 逐条 `notifyItemRemoved` + 收尾全范围 `notifyItemRangeChanged(messagesStartRow, size)` + `updateVisibleRows` | 收尾 range 覆盖全部已加载消息；`indexOf/remove` 线性 |
| 编辑/批量替换 | `MessagesController:17642-17745, 19189-19233`; `ChatActivity:24703-24731, 28142+, 28241/28296/28298` | `doOnIdle` 后逐条 `updateRowAtPosition`；分组 range changed | 每条 `messages.indexOf(old)` 线性；`replace=true`/部分分支 `notifyDataSetChanged(true)` |
| `updateAllMessages` | `ChatActivity:24543-24556` | `notifyDataSetChanged(false)` | 适配全量通知/重新绑定（视图仅已挂载） |
| `updateMessageMedia` | `ChatActivity:24572-24622` | `updateRowWithMessageObject` 或 `updateVisibleRows()` | `indexOf` 线性；`replace` 时全量 |
| 历史前插（`load_type==1` / 更早） | `ChatActivity:22768-22773`, `22880-22919` | `notifyItemRangeInserted`/`notifyItemChanged` + `scrollToPositionWithOffset` 锚点 | 记录锚点用 `messages.indexOf`；多分支回落 `notifyDataSetChanged(true)` |
| 适配行几何变化 | `ChatActivity:38627-38653` | `notifyDataSetChanged(false)` | 任一特殊行/行数变化即全量通知 |

## 7. 对 V16（Flutter 任务时间线）的静态启示（推断，不是实测）

1. 可借鉴的机制：
   - 增量尾部插入 + 单行/范围通知，而不是每次整表替换；
   - 插入/前插前记录可见锚点，更新后按锚点恢复（本仓已有 `_TaskRows.positions` + `findChildIndexCallback` + pivot，可扩展为显式锚点策略）；
   - 编辑/批量更新合并（`doOnIdle` 批处理）与可见行刷新 `updateVisibleRows` 只处理已挂载子视图；
   - `updateRowsSafe` 的“行几何变化才全量”的保守回退。
2. 不能照搬/License 注意：
   - 上游为 GPLv2-or-later，本仓为 AGPL-3.0-only；只借鉴机制与数据流，不复制源码，不做许可证兼容性判断之外的推断；
   - 上游自身仍有 `messages.indexOf` 线性定位、删除后全范围 `notifyItemRangeChanged`、多处 `notifyDataSetChanged(true)` 全量回退；这些是应避免的反例，不是目标实现；
   - 上游的 Adapter 依赖 Android `RecyclerView` 行号和已挂载 cell 模型，Flutter 侧对应的是不可变 item list + `_TaskRows`/`SliverList`/Key 复用，不能直接映射 API。
