# 上游 `flyerhq/flutter_chat_ui` 独立项目对照

## 核实对象与边界

- 只读检出：`https://github.com/flyerhq/flutter_chat_ui.git`，固定提交
  `ba7b2ebc886fb6b3ec6345ab7e0c6dd470035e65`（`git rev-parse HEAD` 已核对）。
- 许可证：仓库根 `LICENSE` 为 Apache License 2.0。
- **它是独立 Flutter 项目**：根 `pubspec.yaml` 为 workspace；包含 `packages/flutter_chat_core`
  （2.9.1）与 `packages/flutter_chat_ui`（2.12.0）。`flutter_chat_ui` 依赖
  `flutter_chat_core`、`provider`、`diffutil_dart`、`scrollview_observer`、`cross_cache`；
  `flutter_chat_core` 依赖 `dio`、`freezed_annotation`、`intl`、`path_provider` 等。
- 本仓未复制其源码、未引入其依赖、未改产品代码与锁文件。以下只读源码对照用于提炼可复用机制与反例，
  并区分“源码事实”和“对本仓的建议”。

## 逐项对照

| 主题 | 上游源码事实（文件:行号） | 本仓现状（文件:行号） | 结论/差异 |
|---|---|---|---|
| controller 更新通知 | `ChatController` 暴露 `operationsStream` 与 `dispose()`（`packages/flutter_chat_core/lib/src/chat_controller/chat_controller.dart:67-77`）；`InMemoryChatController` 用 `StreamController<ChatOperation>.broadcast()`（`.../chat_controller/in_memory_chat_controller.dart:13-23`），insert/insertAll/remove/update/set 发出对应操作（52-176），update 使用存储中的当前旧实例，无变化不发；set 发全量列表；`dispose` 关流、释放上传进度与 scroll 方法 | `BunnyHome` 直接持有 `messages` 列表与多个 `ValueNotifier`（`_activity`、`_widgetDraft`、`_steer`、`_highlight`、`_showJumpToBottom`），`setState` + 局部 `ValueListenableBuilder`；没有统一 controller 接口 | 上游把“消息列表变化”抽象成流式操作；本仓已有局部 notifier 和 `BunnyChatList` 的 `findChildIndexCallback`，不必为了照搬引入 provider/controller 层。可借鉴的是“只发增量操作、无变化不发”的纪律 |
| 操作类型与列表 diff | `ChatOperationType { insert, insertAll, update, remove, set }`（`.../chat_controller/chat_operation.dart:4-98`，含 `animated`）；`set` 走 `diffutil.calculateDiff(MessageListDiff(...), detectMoves: true)`（`chat_animated_list.dart:1304-1362`）；`MessageListDiff.areItemsTheSame` 比 id、`areContentsTheSame` 用 `equalityChecker` 深比较（`.../flutter_chat_ui/lib/src/utils/message_list_diff.dart:8-22`） | `BunnyHome` 合并 `_load` / `_fetchOlder` 结果并按 `id` 生成行；`BunnyChatList` 用稳定 key 和 `findChildIndexCallback` 复用 element；没有全局 diff，也无需引入 `diffutil_dart` | 上游适合“全量 set 也要动画/最小变更”的场景；本仓列表由服务端分页与本地 merge 驱动，已有 key + `mergeBunnyOlder`。若未来要动画化任意列表替换，可参考 `set` + diff；当前引入新依赖不符合 V16 约束 |
| 单行订阅 | `ChatMessageInternal` 在 `initState` 对 `operationsStream.listen`，每次 `update` 只要 `event.oldMessage.id == _updatedMessage.id` 就 `setState`，`dispose` 取消订阅（`.../flutter_chat_ui/lib/src/chat_message/chat_message_internal.dart:52-93`）；插入/删除由外层列表处理；分组 `_resolveGroupStatus` 每次 build 读 `chatController.messages` 相邻项和 `DateTime.now()`（131-185） | 主聊按行包 `KeyedSubtree(ValueKey(id))`；streaming 行和 thinking 行用 `ValueListenableBuilder`（`bunny_home.dart:4284-4300`），行内不订阅全局事件；列表重建来自父级 `setState` 与 `BunnyChatList` itemBuilder | 上游是“每行都收到广播再按 id 过滤”，挂载行多时是 O(挂载行) 监听回调；本仓的 streaming/thinking 局部 notifier 已避免整表 rebuild。可借鉴并保留：不要给每行注册全局 list 更新监听；同时注意本仓 `_guideButton`/expand/send 是各自监听 `draft`，输入时仍会重复触发多个 builder（见 04） |
| 稳定键 | `Chat._buildItem` 给每条 `ChatMessageInternal(key: ValueKey(message.id))`（`.../flutter_chat_ui/lib/src/chat.dart:179-193`）；`InMemoryChatController` 初始化/插入/insertAll 断言 id 唯一 | `KeyedSubtree(ValueKey(id))`（`bunny_home.dart:4330`）；`findChildIndexCallback` 由 `locate` 回调提供；pivot 时 `CustomScrollView`/双 sliver 的 key 对应 pivot（`bunny_chat_interactions.dart:168-213`）；`_mountedRows` 供 `_ChatAnchor` 定位 | 双方都用消息 id 稳定键；本仓还处理了服务端历史合并和远端跳转。反例：上游 `SliverAnimatedList.findChildIndexCallback` 对每次查找线性 `_oldList.indexWhere`（`chat_animated_list.dart:394-402`），本仓 `locate` 若也为 O(n) 需在大历史时关注；扩展夹具的 600 行分页场景验证了渲染量与加载量分离，未测超大列表查找耗时 |
| 反向列表 | `ChatAnimatedListReversed` 包装 `ChatAnimatedList(reversed: true)`（`.../chat_animated_list/chat_animated_list_reversed.dart:12,140-144`）；reversed 的 sliver 顺序从视觉底部到顶部（`chat_animated_list.dart:423-447`）；键盘高度变化对 reversed 直接 return（约 289-296）；默认 `ChatAnimatedList` 本身 `reversed=false` | `BunnyChatList` 默认 `reverse=true`（`bunny_chat_interactions.dart:152-161`），无 pivot 时直接 `ListView.builder(reverse: true)`；pivot 时自定义 `CustomScrollView(reverse:true, anchor:.38)` | 两边都利用反向列表让新消息在底部生长、历史前插不跳视口；本仓未改默认 reverse，不需要额外 `ChatAnimatedListReversed` 包装 |
| 历史前插定位 | 上游非 reverse 列表在 `onEndReached`（更早消息）用 `scrollview_observer.dispatchOnceObserve` 记录顶部可见 id，加载后 `_scrollToIndex(newIndex, alignment:0)` 锚定（`chat_animated_list.dart:812-900`）；reversed 的 `onStartReached`（更新消息）才做观察+锚定（925-1000），reversed 加载更早（`onEndReached`）不做显式锚定；观察与锚定依赖 `scrollview_observer` | 本仓 `_onScroll` 检测 maxScrollExtent 附近 → `_loadOlder`/`_fetchOlder` 以 `mergeBunnyOlder` 前插；`BunnyChatList` 的 pivot 双 sliver 为远跳转避免布局整段；`_captureScrollAnchor` / `_ChatAnchor` 协助定位 | 上游显式滚动锚定是为“非 reversed 上拉加载更早”服务；本仓主路径是反向列表，更早消息加到视觉顶部，浏览器/键盘不重排视口。若本仓将来引入非反向历史视图或中间跳转，需参照其“先取锚点 id 再恢复”的纪律；当前不必增加 `scrollview_observer` |
| 动态行高 | 上游 `ChatAnimatedList.cacheExtent` 文档说明扩大缓存可保留离屏高行测量，避免滚动条拇指跳动（`chat_animated_list.dart:122-133`）；依赖 `SliverAnimatedList` 惰性布局和 `findChildIndexCallback` 线性查找；分组状态每次 build 读取相邻消息与 `DateTime.now()`（`chat_message_internal.dart:131-185`） | 本仓 `ListView.builder`/`SliverList` 惰性布局；`_ChatRowCache` 有界缓存缩略图与折叠测量（`bunny_chat_rows.dart:118-186`）；`_mountedRows` 与 `_captureScrollAnchor`；pivot 双 sliver 只为跳转点布局；`_ChatVisibility` 让覆盖页不更新 | 两边都依赖 Flutter sliver 惰性布局处理变高行。本仓额外的页面级有界缓存、内存压力清理、暂存行锚点更适合本产品；不要照搬上游的 `DateTime.now()` 分组（会随时间/重建变化），也不要引入上游 provider/diffutil |
| 退出清理 | 上游 `Chat` 注册/移除 `WidgetsBindingObserver`（`chat.dart:106,129`），只释放自建的 `CrossCache`；`ChatAnimatedList.dispose` 取消 `_operationsSubscription`、释放自建 `ScrollController`、释放两个 `AnimationController`、`detachScrollMethods`（`chat_animated_list.dart:323-342`）；`ChatMessageInternal.dispose` 取消行订阅（90-93）；`Composer` 移除文本监听、仅释放自建的 controller/focus node（`composer.dart:241-252`）；`InMemoryChatController.dispose` 关流并释放 mixin（`in_memory_chat_controller.dart:171-177`） | 本仓 `BunnyHome.dispose`（`bunny_home.dart:996-1029`）移除浏览器 listener、observer、timer、noticeTaps、scroll listener，释放 draft/focus/notifier/行缓存；`_QueueState.dispose` 取消审批到期 timer；`BunnyThinkingDots.dispose` 取消 1320 ms timer 并释放 controller | 双方均遵循“谁创建谁释放；外部传入的 controller 不代释放”。**反例**：上游 `Chat` 不自动 dispose 外部传入的 `ChatController`，调用方忘记 dispose 会留下 broadcast stream；本仓 `BunnyApprovalQueue`/`BunnyHome` 的定时器与监听都在 dispose 显式清理，扩展夹具的销毁场景实测 30 s 后 0 待定 timer / 0 唤醒 / 0 帧 / 0 读 |

## 明确结论

1. **不是同一架构层级**：上游 `flutter_chat_ui` 是可插拔聊天 UI SDK（独立 workspace、Apache-2.0、强依赖 provider/diffutil/scrollview_observer），本仓 `BunnyHome`/`BunnyChatList` 是面向 Bunny Preview 协议的业务页面（
   state 自管、已有局部 notifier、服务端分页/审批/浏览器预览集成）。不能整体替换，也不应引入其依赖来复刻。
2. **可复用的机制**：稳定的消息 id key（双方已有）；“增量操作、无变化不发”的通知纪律（上游 `operationsStream`）；
   历史前插前记录锚点消息 id 的纪律（上游用 `scrollview_observer`，本仓可用 `_ChatAnchor`/`_captureScrollAnchor` 实现）；
   明确的 dispose 责任划分（自建资源自行释放）。
3. **应保留的现有实现**：本仓反向列表 + pivot 双 sliver + `findChildIndexCallback`；`ValueListenableBuilder` 对
   streaming/thinking 的局部刷新；`_ChatRowCache` 有界缓存与内存压力清理；`_ChatVisibility`/生命周期取消轮询；
   `BunnyApprovalQueue` 的折叠/`ApprovalLedger` 共享闩锁。
4. **上游反例（不要照搬）**：每行订阅全局广播并在回调里比 id（挂载行多时 O(行)）；
   `findChildIndexCallback` 线性 `indexWhere`（大列表每次查找 O(n)）；行 build 中读 `DateTime.now()` 计算分组（会随时间变化）；
   `set` 全量 diff 依赖额外包（本仓当前没有该依赖约束）。
