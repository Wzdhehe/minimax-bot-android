# V12 运行时独立验收报告

基线：`Wzdhehe/minimax-bot-android` 的 `fix/v12-combined @ 165bf1b2aa9be35ca5f83339a570745ded50fc7a`  
独立分支 / 工作树：`qa/v12-runtime-review`，`D:/mbotapp-qa-v12-runtime-review`  
契约：`docs/qa/v12-workbench-runtime.md`；参考旧研究 `qa/v12-workbench-research@374cb69b`（其基线是 V10，仅作参照）  
范围：只验 V12 运行时。未修改产品源码、权限策略、CI、签名、上游 pin；未打 APK；只用合成账号/合成数据/内存或工作树临时 SQLite；未用付费模型、手机或真实凭据。B/C 合并后须收新 SHA 复验 UI，本报告不预报 UI/真机通过。

## 实测状态表

| # | 验收项 | 独立测试 | 原始 Windows（无垫片） | Windows 临时兼容环境（POSIX 垫片） | 动态结果摘要 |
|---:|---|---|---|---|---|
| 1 | todowrite 四态 | `todo-lifecycle.test.mjs` T1 | 通过 | 通过 | 4 项（completed/cancelled/in_progress/pending）→ `todoTotal=4, todoCompleted=1, todoCurrent='复核来源'`；列表无 `todos`，详情返回全量；非法写入保持旧快照；书签写入不覆盖快照 |
| 2 | 清空（`[]`）与整表替换 | `todo-lifecycle.test.mjs` T2 | 通过 | 通过 | `[]` → `0/0/null` 且详情 `[]`；替换后旧条目消失 |
| 3 | 停止后重启 | `todo-lifecycle.test.mjs` T3 | 通过 | 通过 | 终态运行状态触发关闭写入资格；`progress.close()` 后迟写拒绝；重开连接快照仍在，新 turn 可写新清单 |
| 4 | 七天后 | `todo-lifecycle.test.mjs` T4 | 通过 | 通过 | 6d23h59m59.999 时计划/书签仍在；7d+1ms 时 `bunny_plan_v4` 清空、提醒/书签失效，`bunny_todos_v12` 展示快照仍为 4 项；旧 V4 清单先迁移再清理 |
| 5 | 取消与替换 | `todo-lifecycle.test.mjs` T2/T3/T5、`task-append-steering.test.mjs` A2 | 通过 | 通过 | 同 turn 替换旧 writer 被拒；真实调度器 `cancelTask` 触发关闭 phase；拒绝审批不继承引用 |
| 6 | 旧 turn 迟到 | `todo-lifecycle.test.mjs` T3/T5 | 通过 | 通过 | 新 turn 占位后旧 continuity 写入抛 `stale_task_turn`，快照无变化；终态关闭后同样拒绝 |
| 7 | 归档 | `origin-history.test.mjs` O2 | 通过 | 通过 | 默认 7 天归档、可改 30 天仅改变分组；`archived` 变化不影响历史可读与搜索；`expiry` 元数据正确；非法策略拒绝 |
| 8 | 删除 | `origin-history.test.mjs` O1/O3/O4 | 通过 | 通过 | 历史 `delete` 删除原消息触发来源清理；清任务历史删 `bunny_todos_v12`/`bunny_plan_v4`/`bunny_progress_v2`/事件/请求来源，保留并清空 `bunny_task_inputs` 去重行；sweep 按 expiry 清理过期任务且不碰运行中任务 |
| 9 | 同名任务 | `origin-history.test.mjs` O3 | 通过 | 通过 | 两个 `同名任务` 以 sessionId 区分来源与历史引用；清 `same-a` 不影响 `same-b`；上游隐藏任务不通过来源反查恢复 |
| 10 | 跨项目 | `taskrefs-retry.test.mjs` R2/R3 | 通过 | 通过 | 默认聊天只允许未分组/内部空间；项目聊天只允许该项目；归档/缺失/移走后复验失败关闭；项目目标显式传宿主校验 |
| 11 | 审批续跑来源定位 | `origin-history.test.mjs` O1；`taskrefs-retry.test.mjs` R4 | 通过（模块级）；Preview HTTP 闭环未运行 | 同左 | 延迟派工需创建日志 `complete`；审批续跑沿用原 user 消息而非审批标签；无 `dispatchOrigin` 的审批不猜来源；重试不改写已绑定请求来源；删原消息后历史引用 `history_missing` |
| 12 | taskRefs 伪造与越权 | `taskrefs-retry.test.mjs` R1–R5 | 通过 | 通过 | 额外字段/超长/9 项/非法字符拒为 `task_ref_invalid`；结果仅宿主元数据，无 grant/files/permission；提醒转义 `<`/`>`；引用不授予权限、文件、工具或派发回执；含链接输出需已观测任务 |
| 13 | 引用后重试和追加引导 | `taskrefs-retry.test.mjs` R3/R4；`task-append-steering.test.mjs` A1/A2 | 通过 | 通过 | 每次重试重新校验 refs（失效即拒，文本不变）；审批 allow 恢复宿主 refs、deny 丢弃、续跑自带 taskRefs 拒绝；实时引导仅同轮生效、幂等、可取消、历史恢复不重放；审批等待期追加只排队 |
| 14 | 千任务查询次数 | `scale-query-count.test.mjs` Q1–Q3 | 通过 | 通过 | 1000 任务投影+文件元数据：4 读/0 写；详情：4 读/0 写；来源反查分页：5 读/0 写；调度器冷启动：3 读/1 写，热读：2 读/0 写（均为内存 SQLite 主机参考，见下表） |
| 15 | P2 单技能切换不影响同包其他技能 | `p2-skill-toggle.test.mjs` P2-1 | 失败（环境：`INVALID_SKILL`） | 通过 | 单关 `suite:alpha` 只撤销 alpha（收据/挂起读取/文件/选择器）；beta/gamma 挂起读取、文件、token 与选择保持有效；重开后 alpha 新 token，旧 turn 不复活 |
| 16 | P2 整包撤销仍生效 | `p2-skill-toggle.test.mjs` P2-2/P2-3 | 失败（环境：`INVALID_SKILL`） | 通过 | 整包关闭清空所有 skill 收据/挂起读取/文件/选择并删除 `skillEpoch`；整包重开全部 token 轮换；update/rollback/uninstall 同样清理并撤销全部同包技能 |

### 计数汇总

| 套件 | 文件 | 通过 | 失败 | 跳过 | 阻塞 |
|---|---:|---:|---:|---:|---:|
| 独立 V12 运行时套件（原始 Windows） | 6 | 19 | 3 | 0 | 0 |
| 独立 V12 运行时套件（Windows 临时兼容环境：POSIX 垫片） | 6 | 22 | 0 | 0 | 0 |
| 基线产品测试 `test-bunny-workbench-v12.mjs` | 1 | 6 | 0 | 0 | 0 |
| 现有 V11 P2 回归（POSIX 垫片，兼容环境） | 1 | 4 | 0 | 0 | 0 |
| 现有 V11 P2 回归（原始 Windows，无垫片） | 1 | 0 | 4 | 0 | 0 |

原始 Windows 的 3 个失败全部是 `p2-skill-toggle.test.mjs` 的 `INVALID_SKILL`（产品 `standalone` 使用 POSIX `/scratch/import-` 路径，在 Windows 路径语义下失败），不是本分支 P2 断言失败；兼容环境结果单列，未混入原始 Windows。当前运行时范围无硬阻塞；“未运行/未验证”项见文末。

## 改动文件（只在允许目录新增）

独立测试与辅助（`dsh-go/tooling/bunny-reliability/v12-runtime-review/`）：

- `_scheduler-world.mjs`：独立合成的调度器 world（任务视图、repo、ingress、executor、权限口），仅用于本目录测试。
- `todo-lifecycle.test.mjs`：T1–T5（四态、清空、替换/停止/重启/旧写入、七天 TTL 与迁移、调度器取消关闭 Todo writer）。
- `origin-history.test.mjs`：O1–O4（审批续跑来源/延迟派工/删除、归档目录、同名任务与选择性清历史、历史删除/清任务历史/去重保留/sweep）。
- `taskrefs-retry.test.mjs`：R1–R5（伪造与脱敏、跨项目、引用后重试、审批/Ask 续跑引用规则、链接回执）。
- `task-append-steering.test.mjs`：A1–A2（实时引导/幂等/取消/历史恢复/完成后追加；审批等待期追加排队与拒绝续跑）。
- `scale-query-count.test.mjs`：Q1–Q3（千任务投影、详情、来源反查分页、调度器冷/热查询计数）。
- `p2-skill-toggle.test.mjs`：P2-1–P2-3（三技能同包单技能切换、整包撤销、更新/回滚/卸载）。
- `.gitignore`：忽略测试临时目录 `.tmp-*/` 与 `.debug-*`。

证据与报告（`docs/research/v12-runtime-review/`）：

- `V12-runtime-acceptance.md`（本报告）
- `evidence/windows-raw.log`、`evidence/windows-posix-shim.log`、`evidence/baseline-regression.log`、`evidence/summary.json`

未修改：产品源码、现有测试断言、权限策略、CI、签名、上游 pin；未提交依赖 junction、`node_modules` 或生成物。

## 复现命令

前置（均为已忽略的本地准备，不提交）：

1. 主工作树与新工作树 `package-lock.json` 一致前提下，在 `dsh-go/tooling/{mobile-runtime-bundle,model-sdk-probe,bunny-plugins}/node_modules` 复用锁定依赖（本机用目录联接，避免占用 C 盘）。
2. 用固定对照缓存重建插件生成物（已忽略）：
   - 官方源码缓存 `D:/mbot-v11-fixtures-cache/official @ 83d6ef829e74471eef2ab0adfac9fad361c71967`
   - WebUI 缓存 `D:/mbot-v11-fixtures-cache/webui @ 78ff70e617f6a778b799f2759d4b362de9fa512f`
   ```powershell
   $env:OFFICIAL='D:\mbot-v11-fixtures-cache\official'
   $env:WEBUI='D:\mbot-v11-fixtures-cache\webui'
   Set-Location 'D:\mbotapp-qa-v12-runtime-review\dsh-go\tooling\bunny-plugins'
   node build.mjs
   ```

独立套件（原始 Windows）：

```powershell
Set-Location 'D:\mbotapp-qa-v12-runtime-review\dsh-go\tooling\bunny-reliability\v12-runtime-review'
node --test --test-concurrency=1 todo-lifecycle.test.mjs origin-history.test.mjs taskrefs-retry.test.mjs task-append-steering.test.mjs scale-query-count.test.mjs p2-skill-toggle.test.mjs
```

Windows 临时兼容环境（单列；使用现有只读测试垫片，不改产品）：

```powershell
Set-Location 'D:\mbotapp-qa-v12-runtime-review\dsh-go\tooling\bunny-reliability\v12-runtime-review'
node --import 'file:///D:/mbotapp-qa-v12-runtime-review/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs' --test --test-concurrency=1 todo-lifecycle.test.mjs origin-history.test.mjs taskrefs-retry.test.mjs task-append-steering.test.mjs scale-query-count.test.mjs p2-skill-toggle.test.mjs
```

基线对照：

```powershell
Set-Location 'D:\mbotapp-qa-v12-runtime-review\dsh-go\tooling\android-node-probe'
node --test --test-concurrency=1 test-bunny-workbench-v12.mjs

Set-Location 'D:\mbotapp-qa-v12-runtime-review'
node --import 'file:///D:/mbotapp-qa-v12-runtime-review/dsh-go/tooling/bunny-reliability/v10/posix-path-shim.mjs' --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v11/p2_skill_toggle_regression.test.mjs
```

实际输出与退出码保存在 `evidence/`。原始运行退出码为 1（仅 P2 环境失败），兼容运行退出码为 0；基线两命令退出码为 0（原始 V11 P2 命令退出码为 1，4 项均为 `INVALID_SKILL`）。

## 逐项动态证据与静态观察

### 1. todowrite 四态

**动态证据（T1，通过）：** `taskPlan.write` 写入 4 项（completed/cancelled/in_progress/pending）返回 `total=4, active=2, completed=1, cancelled=1`；列表投影给出 `todoTotal=4, todoCompleted=1, todoCurrent='复核来源'` 且无 `todos` 字段；详情投影返回完整 `todos`；`bunny_todos_v12` 原始行同步为 4 项。非法状态 `failed`、两个 `in_progress`、33 项、总字符超 4096、空白内容、额外键均返回 `invalid_todos`，且旧快照保持 4 项。书签写入只改变 `bunny_plan_v4` 的 pages 且 `written=false`，不覆盖展示快照。

**静态观察：** `bunny-plan-v4.mjs:7-15` 定义四态、优先级、精确字段/长度/总字符/单一执行项校验；`:17-35` 暴露 `todowrite` schema 与“[] clears”；`:99-102` 计算 `todoTotal` 含 cancelled、`todoCompleted` 只数 completed、`todoCurrent` 取最后清单中的 `in_progress`，详情才附加 `todos`；`bunny-actions.mjs:1302-1303,2169-2178` 只在 task 且非 recovery 时绑定 checklist，todowrite 直接走 `checklist.write(action.params)` 并回传 JSON；`:2764` 将 `todoTool` 注入请求工具集。未见产品网络/UI 端到端执行。

### 2. 清空

**动态证据（T2，通过）：** 写入后调用 `write({todos: []})` 返回成功；列表投影变为 `{todos: [], todoTotal: 0, todoCompleted: 0, todoCurrent: null}`；随后替换为新清单时旧内容不再存在。T1 中空列表边界也由校验层接受，其余非法输入不能清空快照。

**静态观察：** `bunny-plan-v4.mjs:42-49` 的触发器仅在 `written=1` 时把 `$.todos` 镜像进 `bunny_todos_v12`，显式 `[]` 也写入原子快照；`:53-56` 的保存条件是 `bunny_progress_v2` 对应 session/turn 且 `phase!='closed'`；`bunny-preview.mjs:1543-1545` 在运行状态转终态时把进度行置为 `closed`。历史清空另见第 8 项。

### 3. 停止后重启

**动态证据（T3，通过；T5，通过）：** 文件 SQLite 上打开 turn-1 写清单，再打开 turn-2 替换写入者，turn-1 写入抛 `stale_task_turn`；插入与 Preview 完全相同的 `bunny_close_todo_writer` 触发器并把运行状态改为 `stopped` 后，`bunny_progress_v2.phase='closed', safe=0`，晚写被拒且快照保留；显式 `p4.close()` 后同样拒绝。关闭连接并重开模拟重启进程：`bunny_plan_v4` 行仍在，展示详情仍为最后清单，新 turn 可读取并写入新清单（新清单替换展示快照）。T5 用真实调度器 `cancelTask` 更新运行态触发同一触发器，结果一致。

**静态观察：** `bunny-preview.mjs:1543-1545` 创建终态关闭触发器；`bunny-actions.mjs:1208` 在 finally 调 `options.progress?.close()`；`bunny-plan-v4.mjs:53-56,63-67` 条件保存并校验写入 token，`:71` 释放写入者。注意：动态测试中的触发器 SQL 是从 `bunny-preview.mjs:1543-1545` 复制的同句，但未启动完整 `startPreview` 进程验证真实关闭调用链（见未运行项）。

### 4. 七天后

**动态证据（T4，通过）：** 假时钟推进至 `ttl-1ms` 时，`bunny_plan_v4` 仍存 1 行，新打开 continuity 能读到原 4 项和书签；推进至 `ttl+1ms` 后，`bunny_plan_v4` 清空，展示详情仍为 4 项（`todoTotal=4, completed=1, todoCurrent='复核来源'`），新打开 continuity 得到空清单/空书签，`restore` 返回空、`reminder` 为空。旧格式（无 `written`）行 `legacy-old` 即使过期也先迁移到 `bunny_todos_v12` 展示，再从 `bunny_plan_v4` 清理；未过期旧行可被新 turn 继续读取。

**静态观察：** `bunny-plan-v4.mjs:48-51` 先 `INSERT OR IGNORE` 迁移旧 V4 清单再 `DELETE ... updated<=now-ttl`（7 天）；`:50` `ttl=7*86400000`；`:90-103` 投影只读 `bunny_todos_v12`，不随计划行删除而丢失；书签仅在 `:75-79` 写入 plan 的 pages，过期随 plan 行一起清理。未验证真实设备时钟变化、系统休眠或旧版本物理清理数据。

### 5. 取消与替换

**动态证据（T2/T3/T5/A2，通过）：** 同一 turn 的旧 writer 被替换后拒绝写入；`progress.close()` 与真实调度器 `cancelTask` 均让旧 writer 失效且保留被取消任务展示快照；A2 中等待审批期间追加消息仅入队，拒绝审批后本轮仍按宿主拒绝原话继续，随后才消费追加引导。T1 的“旧方案 cancelled”清单写入后计数含 cancelled 而不计 completed/current。

**静态观察：** `bunny-plan-v4.mjs:63-67` 保存成功条件同时校验 session writer token 与进度行条件；`bunny-task-scheduler.mjs:1680-1756` 的 `cancelTask` 原子取消输入/请求、写 `cancelled` 运行态并 abort；`bunny-actions.mjs:2118-2129` 的 task finish 只返回 verify/pending 提示和澄清卡片，不把清单勾选当验收。

### 6. 旧 turn 迟到

**动态证据（T3/T5，通过）：** 新 turn 打开后旧 continuity 的 `write` 抛 `stale_task_turn`，数据库列表/计划行不变；终态关闭后的旧 plan 写入同样抛错且不改变快照；重启后旧 turn 的 progress 行已被替换/关闭，save 的 `WHERE session=? AND turn=? AND phase!='closed'` 无匹配行，迟到写入无法复活。T5 中调度器取消后旧 writer 立即失效。

**静态观察：** `bunny-plan-v4.mjs:53-56,63-67` 的 `save` 绑定 `session`、`turn` 且排除 `closed`；`:71` 释放 token；`bunny-preview.mjs:1543-1545` 在运行态转终态时关闭 session 的全部 progress 行。未模拟进程在 SQLite 事务提交中途崩溃的脏页恢复（现有其他宿主测试覆盖，本报告不混用）。

### 7. 归档

**动态证据（O2，通过）：** 目录默认策略 `{archive:7,expiry:0,changed:0}`；30 天前完成的任务 `ended=true, archived=true, expires=0`，但仍在 `directory.tasks` 中且 `state/todoTotal/todoCompleted/todoCurrent/originMessageId` 齐全；改 `archiveDays=30` 只把 `archived` 改为 false，历史仍可搜索/读取；改回 7 天恢复归档。设置 `historyPolicy{archive:7,expiry:7}` 后 `expires=now+7d`，未到期时 `sweep` 保留消息；非法 `archive:8` 或 `archive:0,expiry:7` 被拒。等待回答的非终态旧任务不归档。

**静态观察：** `bunny-history-directory.mjs:41-48` 的 `describe` 只对 terminal 状态计算 `archived`，`expires` 仅对 completed/cancelled/archived 且启用 expiry 计算；`:25-33` 校验天数白名单 `[0,1,3,7,14,30,60,90]` 与 `archive=0 => expiry=0`；`bunny-history.mjs:447-456` 的 `directory` 通过 `projectDirectory` 注入进度与来源，随后附加 `sessionId/state/todo*/originMessageId`；`bunny-preview.mjs:2134-2159` 的侧栏按 `archiveDays` 过滤未归档未分组任务为静态观察（本机未启动 HTTP 路由验证侧栏）。

### 8. 删除

**动态证据（O1/O3/O4，通过）：** O1 删除原 user 消息行触发清理后，`originMessageId/originHistoryId` 均为 null，旧历史引用读取报 `history_missing`，之后重新 `bind` 也无法恢复来源；O4 先经真实 history `preview`/`delete` 票据删除原消息，来源清理且任务 Todo 快照仍在，再执行 `clearPreview/clearHistory scope=task`：删除该任务消息、`bunny_task_events`、`bunny_todos_v12`、`bunny_plan_v4`、`bunny_progress_v2` 和请求来源；`bunny_task_inputs` 保留行但 `content=''`、`permission_json=NULL`；`bunny_task_input_extras` 删除；`bunny_task_requests` 置 `{}`/null；报告标为已投递；无关队列行、其他任务快照/消息/事件/来源均保留。设置 `archive:7,expiry:1` 后 `sweep` 在未到期时保留，推进 1 天后清理过期任务消息/事件，运行中任务不动。

**静态观察：** `bunny-workbench-v12.mjs:11-14` 的 `bunny_origin_forget` 在 `local_runtime_message_rows` 删除 user 行时按 `owner/message` 删除来源；`bunny-history.mjs:343-400` 的 `clearHistory` 事务清理任务相关表、请求来源、输入去重行（`:386-387` 清空正文/权限但保留行）、报告投递标记与队列；`:423-442` 按 expiry sweep（每批最多 8 个）；`:492-520` 的 delete 票据删除消息并更新引用 quoteDeleted；`:404-421` 的 `outsideIds` 保护当前回合/卡片。注意：`cleanupPlan`（`:311-319`）要求目标任务无排队报告，本测试未构造与该守卫冲突的待处理报告队列。

### 9. 同名任务

**动态证据（O3，通过）：** `same-a` 与 `same-b` 标题同为“同名任务”，分别绑定 `ua/ub` 来源；目录两项均可见且 `originMessageId` 各自不同，按来源过滤只命中对应 sessionId；两条历史引用分别读出各自原文；清理 `same-a` 后仅其快照/事件/请求来源消失，`same-b` 快照、消息、事件、来源与历史读取全部保留；未加入 views 的 `hidden` 任务即使数据库有来源行也不出现在目录/来源过滤中。

**静态观察：** `bunny-workbench-v12.mjs:37-47` 的投影以 `bunny_assignment_creates.session_id` 关联任务，再按 `owner/message` 回连来源消息；历史引用 `bunny-history.mjs:55-57`（`reference`）由行 id 和内容哈希生成，不依赖标题；`bunny-history-directory.mjs:50-54` 的标题批量查询按 sessionId，重命名只写指定 session；`bunny-preview.mjs:2121-2131` 的 `originMessageId` 过滤只看投影后的可见任务。结论：标题同名不产生身份合并，任务身份始终是 sessionId。

### 10. 跨项目

**动态证据（R2，通过；R3 部分）：** 视图 a(内部)、b(未分组)、c/d(其他项目)、z(archived)。默认聊天允许 a、b；c/d/z/missing 全部抛 `task_ref_unavailable`。项目 `other` 只允许 c，拒绝 a/b/d(属 project-2) 和 `internal` 作为项目名；任务从 other 移至 internal 后下一次同一请求立即拒绝。R3 中带 `dispatchProject {id:'p2'}` 时传给 `bindTasks` 的 project 为 `p2`，而 run 不含伪造权限/文件。

**静态观察：** `bunny-workbench-v12.mjs:61-76` 的 `resolveTaskRefs` 先取可见任务列表，archived/缺失直接 unavailable，再以 `scope(sessionId)` 按项目判定：有 project 时要求等于 project，无 project 时要求无 space 或等于内部空间；`bunny-preview.mjs:1831-1834` 注入 `worklines.sessionSpace` 与“内部空间”查找；`bunny-preview.mjs:2331-2340` 静态观察：`/send` 把字符串 `dispatchProject` 解析为项目对象后传入 controller，且 askId 续跑禁止再传 `dispatchProject`；动态测试未启动 HTTP 服务器，仅验证 controller 与 resolver 接线参数。

### 11. 审批续跑来源定位

**动态证据（O1、R4，通过模块级，Preview 闭环未运行）：** O1 中创建日志为 `creating` 时来源为 null；审批卡片元数据 `dispatchOrigin='u1'` 的续跑 run（`fromAsk=true, userId='approval'`）写入 group 来源为 u1，创建转 `complete` 后任务投影 `originMessageId='u1'`、`originHistoryId=1.<24hex>` 并能读出原话；审批标签本身从未进入来源表；后续重试 request 已绑定不可改写；无 `dispatchOrigin` 的 fromAsk run 回退为 null（不会使用审批标签）；cron/autonomous 不记录来源。R4 中权限卡 allow 续跑恢复 `meta(askId).taskRefs`，deny 续跑不继承 taskRefs，ask/审批续跑携带 body.taskRefs 被 controller 拒为 `task_ref_invalid`；普通 Ask 续跑可恢复宿主 refs。

**静态观察：** `bunny-preview.mjs:1850-1864` 的 `onStart` 设置 `fromAsk`、从 `meta(askId).dispatchOrigin` 取续跑来源，权限允许时优先用该来源或 `permission.source.userMessageId` 查原 user 消息，失败不猜；`:890-897` 的 `onReply` 仅在非 fromAsk 时把 `current.userId` 记为 `dispatchOrigin`；`bunny-workbench-v12.mjs:29-36` 的 `remember/bind` 在 fromAsk 且无 dispatchOrigin 时不写 group 且不覆盖已存在 request 来源；`:37-47` 仅 join `state='complete'` 的创建日志。**边界：** `startPreview` 内部闭包（onStart/onReply/HTTP）未在 Windows 启动；R4 用真实 `createPreviewSendController`/`createPreviewAskStore`/`createPermissionStore` 验证，来源定位用真实 `taskOrigins` 与真实 history 读取验证，中间接线以行号静态核对，待 Linux Preview/Android 端到端复验。

### 12. taskRefs 伪造与越权

**动态证据（R1–R5，通过）：** `taskRefIds` 接受 1–128 位 `[\w-]` 的 sessionId、最多 8 项并去重；拒绝非数组、null、空/含斜杠/超长 sessionId、非对象、额外 `grant/title/files/permission` 字段。malformed refs 在加载任务前拒绝；`resolveTaskRefs` 输出只有 `sessionId/title/state` 及宿主进度字段，不带原视图的 grant/files/permission；`taskRefReminder` 转义标题 `<`/`>`，且不泄露任务敏感字段。R3 中首次绑定失败不启动 run；成功后 run 仅有 `taskRefs` 元数据，`permission/file/quote` 均未注入；伪造字段与失效引用于提交前被拒。R5 中未观测前声明任务链接被判为不可信声明，观测后允许已有任务链接，但仍拦截“已派发任务”的虚假回执与不存在的任务链接，超过 64 个去重链接拒绝。

**静态观察：** `bunny-workbench-v12.mjs:49-59` 对 refs 做精确单键对象、字符集、长度与条数校验；`:61-76` 只返回宿主生成字段；`:78-82` 输出固定警示前缀并替换 `<`/`>`；`bunny-preview.mjs:325-330` 禁止续跑自带 refs、allow 才恢复 meta refs、deny 不继承，并统一归一化为单个 `{sessionId}`；`bunny-actions.mjs:1225-1232,1979,1985` 在模型前/后刷新并校验任务引用，写 `receipts.observed` 与 `frames.tasks`；`bunny-dispatch-receipts.mjs:4-10,39-55` 对输出链接和派发措辞做回执/已知任务校验；`bunny-preview.mjs:692-707,896` 仅保存 `taskRefs` 元数据。未发现 taskRefs 进入工具权限、文件授权或自动派工的路径。

### 13. 引用后重试和追加引导

**动态证据（R3/R4/A1/A2，通过）：** R3 同一带 `taskRefs` 请求连续三次：第 1 次 `bindTasks` 抛 `task_ref_unavailable`，无 run/提交；第 2 次成功，`taskRefs` 去重为 2 项且文本保持原样；任务不可用后的重试再次失败且不提交；每次重试均重新调用绑定校验（未复用首次结果）。R4 覆盖审批 allow/deny 与普通 Ask 续跑的引用恢复/丢弃/拒收规则。A1：运行中追加引导在当前轮返回 `steering:'pending'`，不启动第二轮；相同 requestId+文本幂等返回 `reused:true`，同 requestId 改文本报 `bunny_task_invalid`；队列取消后 `takeSteering` 只取未被取消的引导、错误 runId 返回空、重复取返回空；只产生 1 条 `message.user` steering 事件；完成后 `restoreSteering` 把引导追加为 `[用户在本轮补充]` 写回历史且不重放输入；完成后追加会开启同一任务的新轮。A2：等待审批期间追加只排队，拒绝审批轮先按宿主拒绝文案运行，之后才执行追加引导。

**静态观察：** `bunny-task-scheduler.mjs:1461-1553` 的 append 在锁内校验状态/幂等（`:1489-1494` 复用同 queueRequestId 且同文本/扩展的输入），支持 `interruptVersion` 与 `preferSteering`，`:482-505` 的 `takeSteering` 仅消费本轮摘要标记的输入，`:464-476` 恢复历史；`:1056` 在轮次结束时结算 steering；`bunny-preview.mjs:2185-2189` 的 `/task/append` 白名单不含 `taskRefs`（静态观察，未走 HTTP）；`bunny-actions.mjs:1979,1985` 在模型前后刷新引用任务。**边界：** `/task/append` HTTP 路由与 action 层的模型回合未在本机启动，动态测试在真实 scheduler 运行时完成；追加引导不携带 taskRefs 的路由拒绝仅静态核对。

### 14. 千任务查询次数

**动态证据（Q1–Q3，通过）：** 以下均为 Node v24.14.0、内存 SQLite、合成 1000 任务、非 Android 计时：

| 部分 | 测试 | 原始 Windows 诊断 | 兼容环境诊断 | 读/写语句数 |
|---|---|---|---:|---|
| 1000 任务列表投影（事件序号+Todo+来源+文件元数据） | Q1 | 12.39 ms | 11.68 ms | 4 读 / 0 写 |
| 单任务详情（events.latestSeq + Todo/来源详情） | Q1 | — | 4 读 / 0 写 | 4 读 / 0 写 |
| 1000 任务按来源反查 100 条分页 | Q2 | 11.90 ms | 10.56 ms | 5 读 / 0 写 |
| 调度器 1000 缺失状态冷初始化 | Q3 | 5.34 ms | 5.67 ms | 3 读 / 1 写 |
| 调度器 1000 状态热读取 | Q3 | 3.34 ms | 2.60 ms | 2 读 / 0 写 |

Q1 断言每条任务均有 `originMessageId`（交替 u/v）、`todoTotal=4`、`todoCompleted=1`、`todoCurrent`、`latestSeq=1`，列表无 `todos`，文件仅 s0 有 1 个元数据对象（`id/mime/name/size/updatedAt`）且 JSON 不含 `SECRET` 内容；Q1 详情含完整 `todos` 与 `originHistoryId`；Q2 来源 u 命中 500、首 100 条 `hasMore=true`、offset=400 末页 `hasMore=false`、不存在的来源返回空且读次数保持常数、不泄露原文；Q3 冷启动只写 1 次，热读 0 写，状态映射符合预期（completed/cancelled/cancelled/queued...stopped）。标题批量读取另验 100 行 1 条 SQL。

**静态观察：** `bunny-plan-v4.mjs:90-103` 用一条 `json_each(?) IN` 查询批量取 Todo；`bunny-workbench-v12.mjs:22-44` 的来源查询一次 join 当前可见任务集合；`bunny-task-events.mjs:325-331` 的 `latestMany` 一条 SQL 取所有最新序号（旧 `latestSeq` 兼容保留在 `:320`）；`:615-640,647-670` 的 `createBunnyTaskQuery` 批量投影列表/详情；`bunny-files.mjs:669-675` 用一条 `IN (json_each(?))` 批量取文件元数据、不读正文；`bunny-task-scheduler.mjs:1230-1261` 用 `store.runtimes(ids)` 批量读、缺失时一次 `store.seed`，热读不再写；`bunny-preview.mjs:2121-2131` 来源反查先经 `listTasks` 投影再在内存切片 100 条；`bunny-history-directory.mjs:50-54` 批量查标题。以上计数不含官方仓库查询/HTTP/Flutter/磁盘同步/设备耗时；不能据此推断真机性能。

### 15. P2 单技能切换与整包撤销

**动态证据（P2-1–P2-3，Windows 临时兼容环境通过；原始 Windows 3 项均因路径语义 `INVALID_SKILL` 失败）：** 三技能同包 `suite`（alpha/beta/gamma）安装启用后，catalog 同时暴露 4 个选择项；加载三技能并读取各自 reference 文件成功。P2-1 单关 alpha：alpha 与挂起 alpha 读取失败为 `SKILL_UNAVAILABLE`，beta 挂起读取仍返回 `BETA-BODY-V1`，beta/gamma 的 loaded skill、文件读取和选择器 revision 均不变，alpha 与 plugin 选择项失效；`skillEpoch` 含三键；重开 alpha 仅 alpha token 变化且旧 turn 不复活，新 turn 可再加载。P2-2 整包关闭：所有技能挂起读取/收据/文件访问失效，catalog 为空，全部旧选择项 `SELECTION_STALE`，`skillEpoch` 被删除；整包重开后三技能与 plugin token 全部轮换，旧选择项仍失效，新 turn 需要重新 load。P2-3 先单关 alpha 制造 `skillEpoch`，执行版本更新、回滚、卸载后，均清空收据/选择/文件访问且不再保留 `skillEpoch`，v2/v1 新内容与文件可读。

**静态观察：** `bunny-plugins/mobile.mjs:151-161` 的 `forgetPackage` 遍历该包全部技能清收据/挂起；`:162-177` 的 `forgetSkill` 只匹配指定技能名；`:187-197` 的 `skillStamp` 对没有单技能戳的技能回退到 `changeId`，`skillEpoch` 组合包 revision 与戳；`:232-247` 的 `commit(singleSkill)` 仅给目标技能新随机戳、保留同包其他技能既有戳或旧 `changeId`，而整包/更新/回滚/卸载不传 `singleSkill` 时删除 `skillEpoch`；`:278` 选择性 `forgetSkill` 或 `forgetPackage`；`:364` 的 composer token 对技能使用 `skillStamp`；`:722-738` 的 enable 分支区分单技能禁用名单与整包 enabled，且只有指定 `name` 才传 singleSkill。**边界：** 产品运行时目标 POSIX 路径，本机原始 Windows 因 `/scratch/import-` 路径语义触 `INVALID_SKILL`；兼容环境借助现有 v10 只读测试垫片（未改产品）通过，Android/Linux 行为仍需设备/原生环境复验。

## Windows 临时兼容环境结果（单列）

- 工具链：Node v24.14.0，Windows 10.0.26300 x64，PowerShell 7.7.1；未安装 Flutter/Dart/Linux wrapper。
- 原始 Windows（无垫片）：独立套件 22 项中 19 通过、3 失败（全是 P2 的 `INVALID_SKILL` 环境失败，失败栈在 `mobile.generated.mjs` 的 `standalone`）；其余 19 项通过；0 跳过；0 阻塞。
- Windows 临时兼容环境（`node --import .../v10/posix-path-shim.mjs`）：独立套件 22 通过、0 失败、0 跳过；其中 P2 3 项通过。垫片仅测试进程内把 POSIX 路径/文件 URL 语义映射到 Windows 宿主，不代表 Android 或 Linux 原生运行。
- 现有 V11 P2 回归同样在两类环境复跑：原始 Windows 0/4 通过（全 `INVALID_SKILL`），兼容环境 4/4 通过；基线 V12 产品测试 `test-bunny-workbench-v12.mjs` 6/6 通过（原始 Windows）。完整日志见 `evidence/baseline-regression.log`。

## 风险、边界与接线

### 风险与未验证边界

1. **未启动完整 Preview/HTTP 服务器**：`startPreview` 需要 Linux FD/原生 wrapper/8 个数据 FD 与本地 SQLite 扩展，本机 Windows 未运行。因此 `/bunny/tasks`、`/bunny/task`、`/bunny/send`、`/bunny/recall`、`/bunny/spaces`、`/bunny/task/append` 等 HTTP 路由的分派、参数白名单与错误码映射是静态观察；动态覆盖的是其调用到的真实导出运行时模块（send controller、resolveTaskRefs、history、scheduler、events、files、mobilePlugins）。审批 `onStart/onReply` 闭包和 `bunny_close_todo_writer` 的真实注册属于 Preview 启动路径，未端到端启动。
2. **Windows 原始环境不满足 P2 运行时路径前提**：P2 动态证据来自兼容垫片环境，单列如上；不能用它声称 Android/Linux 原生已通过。
3. **合成数据与伪造 transport**：测试用内存 SQLite、文件迁移测试的临时 SQLite（位于工作树测试目录并在测试结束清理）、合成 scheduler world；未连接真实 MiniMax 模型、真实凭据、手机、Android 系统、Flutter UI 或 APK。没有设备耗时、内存、功耗或 UI 布局结论。
4. **时间与并发**：七天 TTL、归档、审批有效期使用假时钟；未覆盖真实时钟跳变/时区边界/多进程并发 SQLite 写锁竞争；四态与 1000 任务数据均为合成。
5. **保留策略观察**：任务历史清理保留 `bunny_task_inputs` 去重行（清空正文/权限）已动态验证；清理守卫会拒绝仍有排队报告的清理计划（`bunny-history.mjs:311-319` 静态），本测试仅确认未冲突场景，未测试与报告队列竞争。`expiry` 仅对 completed/cancelled/archived 生效（`bunny-history-directory.mjs:47` 静态），stopped/failed 是否应过期属于产品策略而非本次独立验收可判定缺陷。
6. **旧版本物理清理**：旧版已物理删除的数据无法追回（契约说明），测试仅验证尚存旧 V4 行迁移。
7. **未复跑 Linux Python Preview 四脚本**：本机不具备其 Linux wrapper/源码目录前提；仓库既有交接记录称其通过，但本报告不将其计为本分支实测证据。

### 接线（供 B/C 与主控）

- **主聊发送**：`/bunny/send` 默认主聊省略 `dispatchProject`，项目聊天传项目 id；`taskRefs` 最多 8 项、仅 `{sessionId}`、按 sessionId 去重；重试必须再次传回并重新经过宿主校验；Ask/权限续跑不得带 `taskRefs`（宿主从 `meta(askId)` 恢复，拒绝审批不继承）；引用仅是受限元数据，不授予文件/工具/审批/派发权限。输出任务链接仍须满足回执/已知任务校验，格式复用 `[正式任务名](#bunny/task/真实ID)`。
- **任务工作台**：详情 `/bunny/task` 提供 `todos/todoTotal/todoCompleted/todoCurrent/originMessageId/originHistoryId/files`；列表 `/bunny/tasks`、`/bunny/spaces {op:list}`、`/bunny/recall {op:directory}` 使用精简字段和文件元数据（无正文/无自动授权）；来源反查 `/bunny/tasks {originMessageId,offset}` 每页 100；原文反查用 `originHistoryId` 调 `/bunny/recall {op:read,message_id,around}`，两个标识不可互换。
- **任务引导**：`/bunny/task/append` 白名单不接受 `taskRefs`（静态确认），追加引导经 scheduler 的 live steering/队列幂等逻辑；审批/Ask 等待期间追加只排队，拒绝审批不继承引用。
- **P2 技能**：单技能开关只轮换目标技能戳并只清目标技能收据/挂起，同包其他技能 token 与收据保持；整包关闭/更新/回滚/卸载仍清全部技能戳与收据；catalog `resolveSelections` 由 B/C 以真实会话与绑定再次过滤。
- **下一步**：本分支只覆盖运行时；等 B/C 合并产生新的 combined SHA 后，在新的独立工作树中按 `docs/qa/v12-workbench-runtime.md` 与实际 UI 代码复验工作台/主聊跳转/审批续跑/任务引导/P2 选择器；不得用本次运行时通过预报 UI、真机或 APK 通过。

## 未完成项、待决项与阻塞

- **阻塞（当前运行时测试范围）：0**（原始 Windows 的 3 个 P2 失败为已归因环境边界，兼容环境已单列通过）。
- **未运行/未验证**：完整 Preview HTTP 与 `startPreview` 原生启动链；Linux Python Preview workbench/chat/dispatch-browser/chief 脚本（本机未复跑）；Flutter UI、Android 真机/模拟器、APK 构建、ARM64、真实 MiniMax 模型与凭据；B/C 合并后的 UI 复验（需待新 SHA）。
- **待决/后续**：B/C 合并后收新 combined SHA 再进行一次独立 UI 复验；如产品需要将 stopped/failed 纳入历史过期清理或调整清理队列守卫，应另开产品变更并通过既有测试，不属本次独立测试改动。
