<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V12 B · 移动工作台与会话 Todo

基线 fix/v11-combined @ 685b0a634403a460a514de7533bb7d2e2426abcb。分支 fix/v12-workbench-ui。对照用户提供的桌面工作台截图、官方 83d6ef82 的 packages/tui/src/tui/shell/todo-panel.ts 状态处理和 A 组 ab9fc332 的 工作台协议 docs/qa/v12-workbench-runtime.md（该文档随 A 组合入）。

## 交互与数据边界

- 最新要求覆盖初版的列表进度环。只有进入任务会话才显示 Todo。标题下默认一行，整行切换，完成时自动收起。清单限高为扣除状态栏、键盘和工具栏后高度的 35%，保留 48 逻辑像素的触控行。列表内部独立滚动。高度不足时可先收起软键盘。
- 从 task.todos 读取 content、status、priority，维持服务端顺序。仅 running 且存在 in_progress 时按当前项展示。取消项在分母中，不算完成。没有执行项时显示真实待办数。停止、失败保留最后快照，明确返回零项时清空。旧版没有 Todo 时不占位。清单完成与任务验收分开。
- 既有前台 task 响应单独更新 BunnyTodoFeed。排除 Todo 和时间戳后比较聊天快照，未变时不调用整页 setState，保留原有待审批提示的处理机会。沿用原前后台、覆盖路由与资源释放机制。无新增轮询、持续动画和实时模糊。
- 现有项目列表和详情使用 spaces/list 的 tasks，按 spaceId 隔离，统计全部、运行中和最近有内容的 preview，无摘要时回退项目目标。详情按待处理、进行中、已结束排列，结束组默认折叠，按需构建任务行，点击文件调用 openFile(id)。侧栏 projects 目前仅提供 id/name/latest/waiting，显示最近活动和待处理状态，不将未归类分页当成项目全量，也不为补全计数发起额外查询。侧栏搜索支持折叠已结束任务，文件按 A 组 files 打开已有查看器。

## 主控接线

在 BunnyTaskSidebar、BunnySpacesPage、BunnyTaskDetailPage 构造时传入两个可选回调。B 组未改 bunny_home.dart、bunny_markdown.dart 或 Node。

- onQuoteTask(String sessionId, String title) 由主聊接收真实会话 ID 和展示标题，关闭相应路由或抽屉，保留草稿，把引用交给主聊已有的结构化 taskRefs 流程。不要自动发送、派发或授权。
- onLocateMessage(String messageId) 只接收 originMessageId。主控返回主聊并按该 ID 定位。未加载时参照 A 组历史读取约定，不能将消息 ID 直接当作 originHistoryId。旧任务、定时任务或已删来源没有 ID 时隐藏该操作。主控未传回调时不显示对应操作。
- 项目到详情再到文件页沿用已有导航。任务标题菜单中的引用/定位先关闭菜单，主控处理页面栈。侧栏和项目行点标题仍进入会话，菜单独立操作。接入后需手测窄屏抽屉和平板常驻侧栏，确认引用不丢草稿、定位准确并可返回。

## 验证

在 dsh-go/app 使用现有离线依赖，DSH_TEST_FONT_DIR 指向 Noto CJK 字体目录。磁盘空间有限，测试 build 使用临时内存盘。未改测试字体校验。首次未设置字体目录导致两份测试加载失败，配置后重跑。原有标题渐变断言发现样式回退，恢复原静态渐变。新增测试修正时间夹具和空组件父布局后重跑。

```bash
flutter --no-version-check test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{v12_workbench,tasks,spaces,v9_render_idle,v9_idle,scrolling,worker_scrolling,performance,redesign,phone,permission_panel}_test.dart
dart analyze lib/bunny/bunny_{task_detail,task_sidebar,tasks,spaces,task_todos,workbench}.dart test/bots/bunny_v12_workbench_test.dart
```

新增测试使用本地协议夹具。覆盖清单更新前后消息列表实例和滚动位置、展开时前后台切换、后台十分钟无新增请求、完成折叠、无数据、失败和停止、深浅色和大字体、横竖屏、项目隔离、文件 ID、主聊回调、千任务惰性构建与返回位置、侧栏无 Todo、审批等待和页面销毁。未构建 APK，未在 Android 真机或合并后的主聊上验证。

最终联合回归 133 通过、0 失败、0 跳过。上述 7 个 Dart 文件静态分析无问题。
