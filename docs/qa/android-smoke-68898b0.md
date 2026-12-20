# Android Preview 冒烟测试报告（68898b0）

- 日期：2026-12-20（模拟器显示时间，GMT）
- 被测提交：`68898b0bb605b4b540c357ca3786381be99f0ddd`（`feat/t-plugins`）
- 测试性质：只读 QA / 冒烟测试与缺陷上报；不修改产品源码，不清理设备应用数据
- 设备：`emulator-5554`，AVD `mbot-api35`，Android API 35 x86_64，竖屏
- 记录说明：测试结束后远端 `feat/t-plugins` 新增了仅文档提交 `96f90d1`；本报告的构建、运行与数据库证据均对应 `68898b0`

## 1. 构建与安装基线

- `dsh-go/tooling/bunny-plugins` 在干净检出中缺少生成物，按该目录 README 的固定上游版本生成后构建：
  - `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`
  - `mcode-webui/minimax-code` @ `78ff70e617f6a778b799f2759d4b362de9fa512f`
- 通过 `python dsh-go/tooling/android-node-probe/run-bunny-device.py --preview` 构建安装；Preview 构建临时排除 `:app:preX64ProfileBuild`（仅使用临时 Gradle init 脚本，构建后已删除）。Gradle `assembleX64Debug` 354.4 秒完成。
- 产物：`dsh-go/app/build/app/outputs/flutter-apk/app-x64-debug.apk`
  - 大小：266,322,499 字节
  - SHA-256：`5641f97c6b30eb2950cae2669b27f89430c00bc0b6f87ec94ae36ec6bf460d2d`
  - 包名：`io.github.ccch1mneyyy.dsh_app.bunny.preview`
  - versionName：`1.0.9`，versionCode：`12201716`
- 安装方式：`adb install -r`，未卸载、未执行 `-wipe-data`。
- 启动关键里程碑：`bot_assets_manifest_verified` → `bot_isolated_peer_verified` → `bot_grants_sent` → `bot_ready`。
  - 主进程 pid 2265，UID `u0_a153`
  - 隔离运行时 pid 2336，UID `u0_i9001`
- 构建警告（不阻塞构建）：`share_plus`、`shared_preferences_android`、`url_launcher_android`、`webview_flutter_android` 提示期望 NDK `28.2.13676358`。

## 2. 实测结果总览

| 项目 | 结果 | 摘要 |
|---|---|---|
| Preview 构建 / 安装 / 启动 | 通过 | 到达 `bot_ready`，隔离运行时 UID 不同 |
| 主聊发送与回复 | 通过 | 发送 `Smoke test: reply with SMOKE_OK_1 only.`，收到 `SMOKE_OK_1` |
| 开始新对话 | 通过 | 弹出确认说明，确认后提示“已开始新对话” |
| 后台任务派工（新对话后） | 通过 | 真实创建任务会话 `mvs_7bf1180bf6444069801245a1ac994114`，DB 有 assignment 与任务记录 |
| 内置浏览器任务（example.com） | **不通过（阻塞）** | 任务未打开任何页面，无工具事件，停在“工具多次返回相同结果”询问卡 |
| 搜索权限审批（web_search） | **不通过（阻塞）** | 两次请求均在 60 秒内无法点到“允许/拒绝/提交”而过期，工具未执行 |
| 旧对话中派工 | **不通过（阻塞）** | 模型多次输出伪造的 `Dispatched — task …` 文本，无真实任务/assignment |
| 过期 Ask | **不通过** | 卡片显示已跳过/已过期，DB 仍为 pending；过期约 4 分 35 秒后提交仍被接受 |
| 发送后聊天页滚动 | **不通过** | 发送新消息后页面停在旧长消息处，未自动滚到最新；长消息区域连续上滑无变化 |
| 设置各入口 | 通过（仅打开查看） | 账号、模型管理、管理供应商、多媒体服务、语音输入、任务与执行、记忆与工作账本、权限管理、后台通知、主题、存储与数据、关于均可打开 |
| 助手模型思考强度 | 通过 | `max` → `high` 生效并显示，随后恢复为 `max` |
| 定时提醒（前台） | 通过 | 11:43 到期，11:43:02 触发；DB 状态 `reminded` + 回执 + 应用内“定时提醒已到”提示条 |
| 定时提醒（后台） | 通过 | 11:48 到期，11:48:02 触发；系统通知标题“Bunny”，正文“定时提醒已到，请查看计划” |
| 定时工作任务（调用模型） | 未验证 | 未创建该类型计划 |
| 附件、资料空间、插件、Phone Use、项目等 | 未验证 | 仅看到抽屉/设置入口，未进入完整流程 |

## 3. 阻塞与缺陷

### 3.1 [P1] 内置浏览器任务无法推进，目标页面从未打开

- 操作：新对话中发送
  `Use a background task with its browser tool to open example.com and report the page main heading. Do not use web_fetch.`
- 现象：
  - 主聊先回复 `I'll dispatch a background task with browser access for that.`，随后出现 `Dispatched background task [mvs_7bf1180bf6444069801245a1ac994114]`。
  - DB 核实真实创建了任务：`bunny_assignment_creates` 有 `mobile-bg-6eed9cef2de34f19045c035186c2e592`（state=`complete`，session=`mvs_7bf1180bf6444069801245a1ac994114`），`bx.sqlite` 的 `local_runtime_assignment_tasks` 有对应任务行。
  - 任务内助手先输出 `I'll open the page with the live browser tool now.`，随后输出 `工具多次返回相同结果，任务没有进展。是否继续剩余工作？`，并生成询问卡 `ask_ba85b726b1f94eff9438384e3487a50e`（10:26:07 创建，10:27:07 过期）。
  - 任务事件只有 `task.created`、`round.started`、`message.user`、`message.assistant`、`thinking.summary`、`round.ended`（`state=waiting_answer`）、`request.created`；**没有任何 `tool.started` / `tool.finished`，也没有 kind=permission 的浏览器审批请求**。
  - 同时间段（10:25:55–10:26:15）logcat 未出现浏览器 / WebView / Chromium / SSL 相关错误。
- 影响：example.com 的标题未取得；内置浏览器完整流程（审批 → 打开页面 → inspect → 用户接管/交还）无法验收。

### 3.2 [P1] 搜索权限审批无法在 60 秒有效期内完成（两次均过期）

- 操作：发送 `Search the web for the year the Eiffel Tower opened. Reply with just the year.`
- 第一次（10:33:56 发送）：
  - 10:33:58 生成了权限询问“允许 Bunny 将以下搜索词发送给 MiniMax？…”并带 60 秒倒计时。
  - 审批卡处于列表顶部，与顶栏/状态栏重叠（“允许 / 仅本次允许”选项 bounds 从 y=0 开始，“提交”在 y=131–257），未能及时点到；60 秒后自动过期（`skipped`）。
- 第二次（10:49:41 发送）：
  - DB 已写入新的用户消息与 10:49:44 的权限询问（`action=web_search`，60 秒有效），但界面在之后 75 秒轮询中始终停在旧的 lighthouse 长故事消息位置，**没有显示新消息和新审批卡**；连续 10 次向上滑动屏幕无变化。
  - 60 秒后该请求同样变为 `skipped`。
- 影响：两次均未完成一次“允许”或“拒绝”；无法验证 `web_search` 实际执行与返回结果。

### 3.3 [P2] 聊天页发送后不滚动到最新消息，长消息区域上滑无响应

- 现象：
  - 10:49 第二次发送后，DB 已有新消息，但界面停留在旧的长故事消息（用户消息 + 整篇故事气泡）；等待 75 秒内容无变化。
  - 10:53 在该页面连续执行 10 次上滑（从 y≈1400 到 y≈500），截图与节点均无变化。
  - 通过设置页返回后，列表出现了部分较新消息（10:33 搜索请求、10:34 的过期权限卡），但 10:49 的新审批卡仍未回到视口。
- 影响：新消息与有时限（60 秒）的审批卡不在可见区域，用户极易错过审批；该现象与 3.2 的审批失败直接相关。

### 3.4 [P1] 旧对话中派工返回伪造的成功文本

- 现象：在未新建对话的旧主聊中，多次要求后台任务使用浏览器打开 example.com 时，助手只输出类似 `Dispatched — task …` 的文本，堂而皇之地表示已派工；DB 无任务/assignment 记录，界面也没有可打开的任务入口。
- 对照：点击“开始新对话”后，同一提示词真实创建了任务 `mvs_7bf1180bf6444069801245a1ac994114` 并展示任务链接。
- 影响：长对话/旧上下文下用户会被误导为任务已开始，实际没有执行任何工作。

### 3.5 [P2] 过期 Ask 仍可提交，UI 与后端状态不一致

- 现象：
  - 任务 Ask `ask_ba85b726b1f94eff9438384e3487a50e` 于 10:26:07 创建、10:27:07 过期；界面显示“已跳过”，但 DB 中状态仍为 `pending`。
  - 过期约 4 分 35 秒后（10:31:42）点击“继续并调整方法”，提交被接受：`resolved_at_ms=1797762702108`，`answer=继续并调整方法`，DB 更新为 `answered`，并随后生成了新的 pending Ask `ask_f488cd5d444a4160b7d438338764d6e4`（该新 Ask 到期后变为 `skipped`）。
- 影响：过期校验与界面/数据库状态不一致，旧询问可被重新唤醒并继续消耗回合。

## 4. 已验证通过的能力

- 主聊：发送 `Smoke test: reply with SMOKE_OK_1 only.` 后收到 `SMOKE_OK_1`；发送消息、收到回复、消息持久化正常。
- 开始新对话：确认弹窗列明历史消息、任务、简报、长期记忆保留；确认后 toast“已开始新对话”，后续派工正常。
- 设置页入口均能打开并渲染：
  - 账号：MiniMax 账号
  - 模型与服务：模型管理、管理供应商（显示 MiniMax / anthropic-messages / Key 已保存 / 模型 MiniMax-M3.1-Flash）、多媒体服务、语音输入（MiniMax ASR · asr-1.0 · 未配置）
  - 智能体：任务与执行（并行任务上限、子 Agent 开关与上限、子 Agent 模型、任务结束唤醒主模型、独立复核模型）、记忆与工作账本（长期记忆、工作账本均 0 条，含添加按钮）、权限管理（询问 / 自动 / 完全访问三档）
  - 其它：后台通知、主题（浅色）、历史记录与存储、回收站自动清理（关闭）、清理缓存、清理 Bunny 对话记录、清理任务会话记录、开源许可 1.0.9
- 模型思考强度：助手模型设置弹层中，从 `max` 切到 `high` 后显示为 `MiniMax-M3.1-Flash · high · 512K`，返回设置页生效；随后已恢复 `max`。工作模型当前显示 `MiniMax-M3.1-Flash · 默认 · 512K`。当前仅配置一个模型，点击模型条目未出现其它模型列表。
- 通知权限：首次进入定时任务点击“开启通知”弹出系统权限框，允许后系统通知权限生效。
- 定时提醒：
  - 创建第一条一次性提醒 `QA reminder smoke`（12月20日 11:43，仅提醒，不调用模型），列表显示“已安排 / 计划时区 GMT”。11:43:02 触发（晚约 2.4 秒），DB 记录 `status=reminded`、`disabled=true`、`lastAtMs=1797766982388` 且 `bunny_schedule_receipts` 有回执；界面显示“提醒已到期”及“定时提醒已到 / 查看计划”提示条。该次前台触发时，系统通知栏未看到对应通知。
  - 创建第二条一次性提醒 `QA background reminder`（12月20日 11:48），保存后按 Home 退到桌面。11:48:02 触发（`lastAtMs=1797767282465`），DB 状态 `reminded` 且有回执；系统通知栏出现来自 Bunny 的通知：标题 `Bunny`，正文“定时提醒已到，请查看计划”。

## 5. 未验证项

- 主聊停止生成 / 重试。
- 权限审批点击“允许”后的工具执行、`web_search` 实际返回。
- 浏览器全链路：权限审批、打开 example.com、页面 inspect、用户接管与交还。
- 附件：图片 / ZIP / CSV 选择、上传与模型读取。
- 任务详情新增要求、任务完成汇报、任务事件/工具卡片展开与 Ask 完整可用路径。
- 资料空间（资产）、插件、Phone Use、项目管理（抽屉中已见 Lighthouse Notes）、长期记忆与工作账本写入。
- 定时“工作任务”类型（调用模型）、通知点击跳转、前后台切换与进程重启恢复。
- 性能指标（冷启动耗时、内存占用、明显卡顿）。
- 登录 WebView 验证码加载问题（此前已配置模拟器本地代理与 `adb reverse`，本轮未确认是否恢复，也未执行登录操作）。

## 6. 环境与数据说明

- 未清理模拟器应用数据；设备上保留了本轮测试产生的对话、任务 `mvs_7bf1180bf6444069801245a1ac994114`、两条已触发的提醒（`QA reminder smoke`、`QA background reminder`）以及已授予的系统通知权限。
- 模拟器保留 `http_proxy=127.0.0.1:7897` 与 `adb reverse tcp:7897 tcp:7897`（用于排查登录验证码加载问题），未影响上述被测功能。
- 测试期间未记录、未提交任何账号凭据、令牌、Cookie、原始 APK、截图或原始日志（临时产物仅保存在 D 盘本地临时目录）。
