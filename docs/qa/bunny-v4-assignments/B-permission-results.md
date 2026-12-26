# V4 B 主聊和任务审批验收

## 基线与复现

小米 14 的 678a2f631fc3 到起点 e0703ca59f6ea711b016137ff623645ef81c9481，审批相关 Flutter、preview、actions、permissions 路径没有源码差异。同步到 a8b92618 后保留 A 的前后台调度和 C 的浏览器租约释放。以下结果来自 Linux、内存 SQLite、Flutter 组件和模拟通道，未触及手机、真实模型或账号。

- 旧主聊先选答案再提交，生成时共用发送禁用位。确认进入普通聊天发送、重试逻辑。新测试最初找不到审批面板。模拟正在生成、长文和键盘后，连续点两次只发一条结构化决定。服务端确认后切换下一项，普通 ask_user 仍在消息流。
- 旧控制器在 submitText 返回前无法确认。用未完成的 Promise 阻塞提交，旧测试得到 blocked。现在提交回执先返回。单独延迟 completion，模拟时钟推进 60 秒再拒绝模型 Promise，已落库的 executed 保持不变。这是顺序断言，不是手机延迟测量。
- 旧任务入口未比对调用端传入的会话和版本。现在错误会话、旧版本在事务之前失败。A 同意且只执行一次，B 拒绝且执行零次。旧页重放被拒绝。任务端另有加载下一页被阻塞的组件用例，审批按钮无需等详情加载就消失。

## 官方参照与移动端契约

对照 MiniMax-AI/minimax-code 的 83d6ef829e74471eef2ab0adfac9fad361c71967。

- packages/agent-modules/permission/src/permission-request-store.ts 以 requestId 查询及删除，记录会话与工具身份。
- packages/local-runtime-v2/src/service/permission/approval/permission-request-helpers.ts 按会话、请求方、工具、Agent、父调用和规则指纹匹配待办。移动端在展示和消费时去重同一请求，不因标题、文字或工具名相同而合并不同请求。没有移植上游规则缓存或修改 pin。
- 主聊使用 send + askId + acknowledge。宿主重读卡片，核验 schemaVersion、请求 ID、来源、digest、targetVersion 和有效期，SQLite 条件更新 pending 完成唯一消费。Android 注入的 timezone 可保留。新决定不能夹带文件。主聊忙于生成时，已认领的续跑在内存串行等待。停止会取消排队，出队复验 TTL。若宿主正处于其他写入临界区会拒绝并查回执，不覆盖写入。
- 任务用 task/permission + sessionId + requestId + version。调度器在原事务中消费并入队。旧版缺少 version 的投影兼容原两字段调用，不能提供新客户端版本保护。宿主仍校验当前请求。版本化任务和主聊丢失响应后通过 permission 的 receipt 操作只查状态，未知时只提供刷新，不再次提交。重启恢复遵循持久化记录，未确定的执行标为 needs_review，不自动重放。
- 权限期限由卡片给出，通常 60 秒。允许的 claimed 表示决定受理，executed、failed 和 needs_review 表示执行结果，后续生成另有状态。拒绝立即记录 denied。历史保留结果，隐藏程序写入的确认语，用户自己输入的同名文字仍正常显示。

## 模式与分工

| 动作 | default | auto | bypassPermissions |
| --- | --- | --- | --- |
| 普通 web_search、web_fetch 的工具门 | 询问 | 询问 | 免此询问 |
| 合规公开网页导航 | 手动，显式开启公开网页自动授权时可自动 | 自动申请一次原生许可 | 自动申请一次原生许可 |
| 项目创建、修改、简报写入 | 单击确认 | 单击确认 | 单击确认 |
| 普通交付文件移入非回收站目录 | 询问 | 免此询问 | 免此询问 |
| 删除交付文件 | 询问 | 询问 | 免此询问 |
| 敏感网页、视觉外发、Phone Use、Ubuntu、远程工具 | 各自保护 | 各自保护 | 各自保护 |

表格描述直接工具门，工具可用性、网络、原生策略和目标版本检查仍生效。C 维护 browserQuestion、页面、租约和原生授权。B 只在共用面板挂载现有 BunnyBrowserDispatch。前台、模式和公开网页条件满足后，由其调用 browserApprove 并回传同一决定，不追加第二次手动确认。接管中、敏感动作、过期或授权失败不得由面板补批。任务收件箱和详情共用请求锁，普通问答不会进入权限面板。保留 Phone Use 专用系统授权。

## 可重复验证

从仓库根目录运行，Flutter 使用已有依赖、测试字体和可写缓存。

```bash
p=dsh-go/tooling/android-node-probe
t=dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs
node --test $p/test-bunny-permission*.mjs $p/test-bunny-preview-ask.mjs ${t%.mjs}.test.mjs $p/test-bunny-{browser,coordinator}.mjs ${t%/*}/bunny-task-events.test.mjs $p/test-bunny-{browser-v4,dispatch-browser}.mjs
cd dsh-go/app
flutter test --no-pub -r expanded test/bots/bunny_permission_panel_test.dart test/bots/bunny_tasks_test.dart test/bots/bunny_ask_card_test.dart test/bots/bunny_home_test.dart test/bots/bunny_browser_test.dart test/bots/bunny_performance_test.dart
```

## 同步后结果

代码阶段为 02ed2955、1e0a6c63、bae9e011。Node 94 通过，0 失败，0 跳过。Flutter 100 通过，0 失败，0 跳过。模拟 1、2、4 个活动任务在 60 秒内各读取收件箱 15 次，均收到审批。模拟空闲 600 秒读取 23 次。没有实测设备功耗或端到端延迟。

从仓库根运行以下静态检查，0 个错误，0 个警告，26 条信息级提示，涉及 Material 导入、控制流大括号和字符串插值。

```bash
d=dsh-go/app/lib/bunny
dart analyze --no-fatal-warnings "$d/bunny_permission_panel.dart" dsh-go/app/test/bots/bunny_permission_panel_test.dart "$d/bunny_home.dart" "$d/bunny_task_detail.dart" "$d/bunny_tasks.dart" "$d/bunny_task_controls.dart" "$d/bunny_ask_card.dart"
```

## 真机待验

1. 三档模式分别打开公开 HTTPS 页面，确认浏览器已启用。记录原生许可次数及是否出现重复确认。再测试接管和拒绝，不能继续执行旧动作。
2. 主聊创建“公考上岸”、更新长简报。核对中文预览、键盘遮挡、安全区、提交中、侧栏结果和历史。切后台超过期限再返回，旧卡不可执行。
3. 主聊与任务同时待批，往返两页，允许 A、拒绝 B。断开连接后仅查询回执。核对没有重复执行或“允许”重发。强制结束后重开，核对未决结果没有自动重跑。
