# Bunny V10 插件独立验收报告

## 0. 结论摘要

- 验收对象：Wzdhehe/minimax-bot-android，fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af，对照基线 791224f5。独立工作树 D:/mbotapp-qa-v11-review，独立分支 qa/v11-review，仅新增 dsh-go/tooling/bunny-reliability/v10/ 与 docs/research/bunny-v10-review/；未改产品、旧断言、依赖锁、构建或上游 pin，未重复应用 wiring。
- 方法：静态核对三组与主控真实调用链后，独立编写 Node 与 Flutter 测试；使用合成 ZIP/Git/manifest、内存 SQLite、假 MethodChannel、本地模拟传输；未启动子代理，未构建 APK，未连接手机，未用真实账号、真实服务或付费模型。
- 结果：
  - 独立通过套件：Node 16/16（T01 5、T02 4、T05 runtime 3、T05 bridge 4）；Flutter 15/15（T03 8、T04 4、T06 3）。
  - 既有 V9 回归复跑：bunny_v9_idle_test.dart 16 项 + bunny_v9_render_idle_test.dart 10 项，共 26/26 通过。
  - 独立缺陷红测：P1 的 Node 红测 1 失败 + Flutter 红测 1 失败（同文件对照 1 通过）；P2 的 Node 红测 1 失败。失败信息与修复建议见第 3 节。
  - 另记录 P3 低优先级 UI 文案观察项（MCP state 字段未被页面使用），不影响已测动作可用性，未作为阻断缺陷。
- 未验证范围：Kotlin/JVM 单元测试因缺少 kotlinc 与 okhttp/okio/zxing 等依赖标为 BLOCKED，未独立复跑；无 Android 设备/模拟器，无 APK；真机功耗与常驻进程无法在宿主声明。

## 1. 验收范围与环境

### 1.1 环境

- 宿主：Windows win32 10.0.26300 x64，pwsh 7.7.1。
- Node：v24.14.0（node:sqlite 实验警告属预期）。
- Flutter：D:/toolchains/flutter（离线 --no-pub，测试字体 D:/toolchains/test-fonts），测试命令带 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true。
- 上游生成物从固定缓存重建，未提交：D:/android-setup/tmp/qa-upstream/official（83d6ef82…）与 .../webui（78ff70e6…）；bunny-plugins 的 node_modules 通过目录 junction 复用 D:/mbotapp，不修改依赖锁。
- Windows 无 WSL/Linux；mobile.generated.mjs 需要 POSIX 路径语义，Node 测试统一通过 v10/posix-path-shim.mjs 加载垫片。垫片只改变宿主路径/URL 适配，不改变被测逻辑；Android 目标为 POSIX，不声称验证了 Android 文件系统调用。

### 1.2 只新增文件

- dsh-go/tooling/bunny-reliability/v10/：README.md、posix-path-shim.mjs、_helpers.mjs、mobile_backend.dart、t01、t01b（红）、t02、t02_defect（红）、t03、t04_rollback、t04_defect（红+对照）、t05_mcp_runtime、t05_mcp_bridge、t06_v9_plugin_idle。
- docs/research/bunny-v10-review/REPORT.md（本报告）。

## 2. 缺陷清单与优先级

### P1（高，阻断功能）：Git 插件更新在客户端必抛 CONFLICT，UI 永远到不了确认框

- 复现脚本：
  - Node：dsh-go/tooling/bunny-reliability/v10/t01b_defect_git_update_revision.test.mjs
  - Flutter：dsh-go/tooling/bunny-reliability/v10/t04_defect_git_update_test.dart（同文件第二个对照用例通过）
- 输入：
  - Node：mobilePlugins(:memory:)，先用合成 Git/ZIP 仓库安装 demo 1.0.0 并启用，再用 2.0.0 的仓库预览更新，对比 preview.revision 与 list.items[0].revision；随后直接用 preview.revision 作为 expectedRevision 调用 confirm。
  - Flutter：真实 MobileAdmin.updateRepository(item, decide)，item 来自真实 list()，item.revision = "state-revision-hash"；Mock 通道的 repository 预览返回 revision = "review-hash"；GitAdmin.fetchGit 返回合成 RepoSnapshot。
- 界面/请求：
  - updateRepository 请求 plugins repository（无 confirm）→ 预览返回 name/previous/version/revision/digest。
  - Dart 在 mobile_bridge.dart:272 比较 plan["revision"] != item["revision"]，命中即抛 StateError("CONFLICT")，decide 不调用、confirm 不发送。
- 预期：有效的 Git 更新应进入二次确认；取消不写；确认时发送 confirm=digest 与 expectedRevision=预览 revision；服务端接受并安装（停用）。
- 实际：
  - Node 红测：preview.revision = cc0e33af578b04f7d1190537db2c052770dde1bf2d21fb35c91d18002e25c4fd，list revision = 6f7695a22936273f7d55c7c57582719b7bec282b53417bbea125af303f939ddc，两者必然不同；断言 Dart 判定相等失败；但直接以 preview.revision + preview.digest confirm 成功，demo 变为 2.0.0 且 enabled=false。
  - Flutter 红测：真实 updateRepository 抛 Bad state: CONFLICT；preview=1、confirm=0、decide=0。同文件对照用例（preview revision 故意等于 list revision）通过，证明 MobileAdmin 代码路径本身可达确认并发送 confirm + expectedRevision。
- 根因文件行号：
  - 客户端比较：dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:263-277（关键在 272；confirm 在 276）。
  - 服务端预览/确认：dsh-go/tooling/bunny-plugins/mobile.mjs:415-441（repository() 返回 digest + plan；441 行 check(a.confirm===digest && a.expectedRevision===plan?.revision,"CONFLICT")）。
  - 服务端列表 revision：mobile.mjs:463-488（477 行 revision: revision(r.state)）。
  - 服务端 preview/install 计算 review：mobile.mjs:500-545（541 行 review = sha([key, kind, revision(prev.state), sha(bytes), origin])；543-545 行 previewUpdate 返回 revision: review；install confirm 绑定该 review）。
- 根因：服务端把“内容/来源/旧修订绑定的 preview review 哈希”放进 preview.revision，而列表返回“当前 state 摘要 revision(state)”；客户端把两个语义不同的字段直接比较，必然冲突。服务端本身确认校验用的是 preview.revision，所以是客户端比较对象错误。
- 修复建议：服务端 repository() 预览结果增加显式字段 baseRevision（有 prev 时为 revision(prev.state)，无 prev 时为 null），并保留 revision 作为 expectedRevision 的 review 哈希；客户端 updateRepository 比较 plan["baseRevision"] 与 item["revision"]（或改服务端契约并同步所有调用方），确认仍发送 expectedRevision: plan["revision"]。补两端回归：正常 Git 更新可到确认并成功、确认前更换版本/来源时被拒、无预览旧兼容调用保持版本/来源校验。

### P2（中，体验/一致性缺陷）：切换单个技能会清空同插件其他技能的回执并中断其正在进行的读取

- 复现脚本：dsh-go/tooling/bunny-reliability/v10/t02_defect_skill_toggle.test.mjs
- 输入：合成 ZIP 插件 demo 1.0.0，含 review 与 notes 两个技能；启用插件并启用 review；主聊/任务读取 review 时挂起 (async read 等待 gate)；期间请求 enable 关闭 notes（review 保持启用、未修改）。
- 界面/请求：
  - enable 请求：op="enable", id="plugin:demo", name="demo:notes", enabled=false。
  - 挂起读取：turn("one").load({name:"demo:review"}, read)。
- 预期：仅 notes 被禁用；review 的待完成读取正常返回正文，loadedSkills 保留 review，后续 skill_read_file 可读 review 参考文件，回执不清。
- 实际：enable 返回后 release gate，迟到读取返回 {ok:false,error:"SKILL_UNAVAILABLE"}，loadedSkills=[]；review 的 pending 与回执均被清除。红测断言失败：sibling toggle revoked pending review read。
- 根因文件行号：
  - mobile.mjs:145-157 forgetPackage(id) 对整包所有 skill 清 receipts（clearSkill）并删 pending token。
  - mobile.mjs:189-219 commit(id,...) 每次变更都调用 forgetPackage(id) 且 catalogs.clear()（216、218 行），并更新状态。
  - mobile.mjs:600-618 技能级 enable 分支只改 state.disabled 中单个 name，却仍走 commit(...)（616 行附近），触发整包失效与 state revision/epoch 变化。
  - mobile.mjs:246、272 附近使用 revision(state)/epoch 生成技能 epoch；mobile.mjs:297-340 读取与加载校验依赖 epoch，导致同包其他技能的迟到读取失败。
- 修复建议：为技能级 enable 增加定向失效路径：只清被切换技能的回执/pending/目录项并只推进该技能的 epoch，保留其他技能回执、pending 与 epoch；整包升级、卸载、停用插件维持整包失效。补 Node 回归：切换 A 不影响 B 的 pending/回执/文件读取，整包操作仍全部失效。

### P3（低，文案/一致性观察项，非阻断）：MCP state 字段未被 Flutter 页面使用

- 证据：McpRegistry.kt:55-74 在 catalog(ui=true) 返回 state（disabled/configured/authorizing/authorization_rejected/authorization_expired/login_required/authorized/refresh_required/expired）；mcp_page.dart:111-121 只用 enabled/requiresLogin/connected 合成三态文案，mcp_page.dart:140-143 按 requiresLogin/connected/canRefresh 给动作，未读取 row["state"]。
- 复核结论：未形成无法操作的死路。authorization_rejected 显示“已启用 · 等待登录授权”并有“登录授权”；authorization_expired/login_required/expired 同样有待登录文案与登录按钮；refresh_required 显示“已启用 · 调用时仍需审批”并提供“刷新授权”；expired 无刷新令牌时 Kotlin McpRegistry.kt:130-134 会在 login/remove 时清理过期 access，动作可执行；disabled/configured/authorized 动作与文案可用。
- 与实际文档差异：docs/qa/bunny-v10-plugin-connectors.md 的 state 表建议区分“服务拒绝旧凭据”“需刷新令牌”“授权已过期”；当前页面统一为等待登录或需审批，信息粒度较粗，但 canRefresh/canRevoke/pending 按钮逻辑一致。
- 建议：在不破坏旧宿主回退的前提下用 state 细化状态文案（如“授权被拒绝，请重新登录”“登录已过期，请重新登录”“需刷新授权”）；若作为跟随项处理，优先级低，不阻断本分支。

## 3. 分项验收记录

### 3.1 项目 1：侧栏/设置进入市场 UI、状态文案、分页/离线/迟到响应、1000 项与 60 秒静置

- 复现脚本：v10/t03_market_ui_test.dart（8/8 通过）。
- 输入：MobileBackend（真实 MobileAdmin + mock minimax/bot-settings / bunny/ubuntu 通道）；合成 catalog 页、1000 项列表、320dp 宽 + 1.8 字号长中文、离线缓存页、受限/不支持插件、MCP 状态行与插件来源。
- 界面/请求与预期/实际：
  1) 侧栏 bunny.drawer.plugins 与设置 bunny.models.pluginMarket 分别打开 BunnyMarketPage；每次打开读 1 页 catalog；静置 30s 无额外读取。实际通过；对应入口 bunny_home.dart:2193-2195、bunny_preferences.dart:403-421。
  2) 未登录/已登录、部分兼容（“部分兼容 · 未开放：App”）、不支持（“当前设备无法运行此插件”）、下载授权文案与安装按钮禁用/启用。实际通过。
  3) 已安装行：已停用/已启用、部分支持、不支持开关禁用、启用写请求。实际通过。
  4) 分页、切页返回偏移与读计数；1000 项懒构建并静置 60 秒：日志 V10-review T03 idle60s frames=0 reads=0、T03 1000items idle60s frames=0 reads=0。实际通过。
  5) 离线缓存、重试、切页迟到响应、销毁后迟到响应无异常/不写安装。实际：通过；边界说明——销毁后迟到响应仍由 MobileAdmin 桥层写 1 次 marketPage 缓存（插件 marketPage 接口行为），UI 不写安装；测试按实际断言并在报告中说明，不当作 UI 缺陷。
  6) 320dp + 1.8 字体长中文双主题无溢出/截断。实际通过。
  7) MCP 状态文案与停用/等待登录/重新授权/已授权/待配置来源/确认弹窗。实际通过；页面引用 mcp_page.dart 与 mobile_backend mock；MCP 真实 JS 调用在项目 4 覆盖。
  8) 远程不支持时已安装页部分兼容与连接按钮禁用。实际通过。
- 根因/参考：UI 文件 plugin_compat/{market_page,plugins_page,mcp_page,mobile_pages,mobile_bridge,market_compatibility}.dart；非缺陷，无需修复。

### 3.2 项目 2：本地 ZIP/Git 安装、升级、回退、卸载、重启与故障注入

- 复现脚本：
  - v10/t01_store_lifecycle.test.mjs（5/5 通过）
  - v10/t04_rollback_ui_test.dart（4/4 通过）
  - 缺陷红测见第 2 节 P1。
- 输入（Node）：真实 mobilePlugins(in-memory SQLite) + 合成 fflate ZIP、Git 仓库/索引、preview/confirm 包、磁盘配额与故障注入（写入失败、备份缺失/损坏、备份大小上限、单备份保留）。
- 输入（Flutter）：MobileBackend mock 通道，合成已安装行（本地/Git/市场）、回退预览计划、冲突标志。
- 请求/界面与预期/实际：
  1) 本地 ZIP 初次安装默认停用 → enable → 读取回执 → 升级预览/确认绑定 → 回退消耗唯一备份 → 卸载 → 重启复读。Node 全部通过。
  2) 故障注入：升级写入失败时回滚备份写入；备份缺失/损坏阻止回退；备份限额生效。Node 通过。
  3) 同一插件仅保留一个备份；连续升级后回退恢复到上一版本。Node 通过。
  4) Git 来源安装/更新绑定 repo/host/ref/path/commit；拒绝来源覆盖；回退保持 Git 来源并轮换 revision 仅消费一次。Node 通过。注意：真实 UI Git 更新因 P1 被客户端阻断，不能把 Node 服务端通过说成 UI 更新通过。
  5) Flutter 回退 UI：唯一备份警告“回退将替换当前版本并用掉唯一备份。插件将停用，旧授权不会恢复。”；取消不写；确认发送 expectedRevision 并消费备份、回退后停用、第二次拒绝。实际通过。
  6) 确认前状态变化（rollbackConflict）：显示恢复文案“未找到同源更高版本，或插件已变更，请刷新后核对。”且状态不变，刷新后可重试。实际通过。
  7) 市场升级二次确认：取消不写，确认安装并停用。实际通过。
  8) 市场安装插件无虚假回退入口（已安装页与市场详情均无回退入口）。实际通过。
- 修复建议：见第 2 节 P1；P1 修复前 Git 更新 UI 为缺陷状态。

### 3.3 项目 3：Skill 并发读取、撤销、卸载、切版本、清会话

- 复现脚本：
  - v10/t02_skills_concurrency.test.mjs（4/4 通过）
  - v10/t02_defect_skill_toggle.test.mjs（预期失败，P2）
- 输入：真实 mobilePlugins + 合成插件/技能；main 与 task 两种 role、两个 session、多插件；在读取挂起时执行 disable、uninstall、切版本、clearSession；Ubuntu 与协调器 hook 用合成审批/撤销输入。
- 预期/实际：
  1) 主聊与任务并发读取不同 Skill：禁用某插件只撤销该插件回执与在途读取，保留未受影响技能的回执与正文；跨角色不可复用旧回执。实际通过。
  2) 卸载与版本切换：迟到正文被拒绝，其他插件仍有效。实际通过。
  3) 清空会话：仅取消该 session 的主聊与任务 pending 读取，其他 session 回执保留。实际通过。
  4) 新安装技能不注入旧回合，旧回合保持原已加载技能集合。实际通过。
  5) 按需启动 Ubuntu 与未批准脚本不执行、协调器 hook 撤销不建回执。实际通过（合成审批/宿主 Node 层）。
  6) 单技能切换：见 P2 红测失败，未通过浏览关闭单个技能不影响同包兄弟技能项。
- 根因/参考：mobile.mjs:145-157、189-219、297-340、600-618；修复建议见 P2。

### 3.4 项目 4：MCP 发现、审批、重放、OAuth、401、并发与超时

- 复现脚本：
  - v10/t05_mcp_runtime.test.mjs（3/3 通过）
  - v10/t05_mcp_bridge.test.mjs（4/4 通过）
- 输入：
  - runtime：真实 createToolRuntime + 注入 request/vault/audit/now/timeoutMs；模拟 OAuth 授权/令牌/撤销端点、MCP JSON-RPC initialize/notifications/tools.list/tools.call、401、invalid_grant、并发冻结。
  - bridge：真实 androidMcp + 真实 createPermissionStore(:memory:) + validatePermissionCard/permissionDigest + permission store; 模拟 native stream catalog/open/read/close（含挂起读取、401、timeout、未知错误详情、恶意结果文本）。
- 请求/界面与预期/实际：
  1) 发现与调用均需审批；审批卡绑定动作/参数/会话/版本；单次认领：permission store 第二次 claim 报 closed，bridge 二次重放报 stale_approval 且不增加 native open；篡改 arguments 或换 session 被 approval_required/service_changed 拒绝；deny 不触达 native。实际通过。
  2) OAuth：取消/拒绝回调终端化；过期回调被拒；code+state+PKCE S256 校验；成功回调单次使用；管理列表仅暴露 capability 标志，不返回 clientId/redirect/tokens；audit 不含 token/code/verifier/描述/结果。实际通过。
  3) 401 刷新：仅 tools/list 失败触发一次强制刷新并重试；tools/call 401 返回 auth_required 且不刷新、不重放；并发 oauthRefresh 第二个返回 oauth_busy；invalid_grant 删除 vault 并阻断后续；远端 revoke 失败仍清本地并报 remote_revoke_unconfirmed。实际通过。
  4) 运行时会话并发：同 session 重叠 service_busy、跨 session 独立、超时/取消清理 active 与 session、账号切换丢弃在途结果 account_changed、service 停用/重启用使旧 targetVersion 审批 stale_approval。实际通过。
  5) 桥接：断开后旧批准 service_changed；重连后旧批准 approval_required；换账号后旧 runtime 失效且新 runtime 版本拒绝；域名变化与再次变化均使旧批准失效；插件 manifest URL/revision 变化或禁用后服务被过滤、旧批准不可达，native open 计数不增加；仅在 plugin/manifest 与 native 一致时新批准可用且请求带正确 owner/url/revision。
  6) native 401→auth_required；读超时→timeout 并关闭句柄；未知错误详情→service_unavailable；stream 抛错→service_unavailable 且无详情回传；被挂起读取在取消后返回 cancelled、句柄关闭；并发另一 session 可在 s1 被挂起时完成，同 session 第二次 service_busy；审计仅含固定字段 operation/service/ok/error/at。
  7) MCP 页 state 文案观察见 P3。
- 根因/参考：bunny-mcp-android.mjs:12-25、38-155、159-187；bunny-tool-runtime-v2.mjs:143-179、180-242、255-301、302-495；bunny-mcp-transport.mjs:137-159；bunny-mcp-oauth.mjs:125-180；McpRegistry.kt:55-74、130-134、199-220。
- 限制：Kotlin native MCP 的 JVM 测试未独立复跑（BLOCKED，见第 5 节）；上述桥接测试在 JS 侧使用真实 androidMcp 与权限库，native stream 为合成通道。

### 3.5 项目 5：V9 回归与空闲/退出残留

- 复现脚本：
  - 既有 V9：test/bots/bunny_v9_idle_test.dart、test/bots/bunny_v9_render_idle_test.dart（26/26 通过）
  - 独立：v10/t06_v9_plugin_idle_test.dart（3/3 通过）
- 输入：合成 MobileBackend 目录/已安装/MCP 状态；账号 pending 通道返回固定未完成状态；虚拟时钟 pump。
- 预期/实际：
  1) 市场页 120 秒静置：frames=0、catalogReads 增量 0、pluginCalls 增量 0；销毁后再静置仍 0 帧/0 请求（日志 V10-review T06 market idle120s frames=0 reads=0 pluginCalls=0）。通过。
  2) 已安装插件页 120 秒静置：frames=0、pluginCalls 增量 0；销毁后无残留（日志 T06 plugins idle120s frames=0 pluginCalls=0）。通过。
  3) MCP 页 120 秒静置：frames=0、mcpCalls/sources 增量 0；前台 pause/resume 精确触发 1 次重载；被覆盖时 resume 不重载；返回不隐藏重载；销毁后生命周期变化无调用（日志 T06 mcp idle120s frames=0 mcpCalls=0 sources=0）。通过。
  4) 市场搜索防抖：销毁时挂起的 300ms Timer 取消，5 秒后 catalogReads 仍 1、0 帧；切到 Skills 页隐藏期间无加载；返回后按当前关键字只加载一次；可见时 300ms 防抖精确触发一次下一页读取，之后空闲 0 帧（日志 T06 debounce dispose reads=1 frames=0、T06 debounce visible reads=2 frames=0）。通过。
  5) 账号页 pending 轮询：覆盖后 2 秒内不再 poll；返回后恢复一次；销毁时 Timer 取消、仅发送 1 次 cancel、owner=null，随后暂停/恢复与 10 秒 pump 无新增调用、0 帧（日志 T06 account covered polls=0 calls=status,poll；T06 account dispose calls=status,poll,poll,cancel polls=2 frames=0）。通过。
  6) 既有 V9：启动 descriptor 共享与关闭取消、任务分页覆盖限制、审批队列绝对期限、600s 空闲/覆盖/30 次恢复、空 inbox 不空转、慢进度无重试定时器、迟到状态隔离、侧栏合并、MMX 可见性、任务终态停止轮询、渲染空闲与无数值异常等全部通过；日志含 V9 idle inboxTimers=1、covered inboxTimers=0、resume inboxTimers=1、V9 effort0/effort1 pumps=600 requests=0 builds=0 paints=0、main/cached/covered 600 pumps 0 帧请求等。
- 宿主计数与手机功耗的区分：以上 frames/reads/poll/timer 计数是 Flutter 测试宿主（虚拟时钟、mock 通道）与 Node 宿主的调度/请求计数，只证明代码层没有隐藏刷新、未被销毁的定时器或新的宿主请求；不能等价于小米 14 的电池功耗、网络流量或 Android 常驻进程。真机常驻进程/功耗需按第 6 节人工观察（本环境无设备，未测）。

## 4. 可复跑证据汇总

以下结果为本轮实际运行输出（工作树 D:/mbotapp-qa-v11-review；均未提交产品改动）：

|套件|命令要点|结果|
|---|---|---|
|Node 通过套件|node --import .../posix-path-shim.mjs --test --test-concurrency=1 --test-reporter=spec v10/t01_store_lifecycle.test.mjs v10/t02_skills_concurrency.test.mjs v10/t05_mcp_runtime.test.mjs v10/t05_mcp_bridge.test.mjs|16 tests, 16 pass, 0 fail|
|Node P1 红测|同上命令，仅 t01b_defect_git_update_revision.test.mjs|1 fail（预期；preview revision != list revision，直接 confirm 可接受）|
|Node P2 红测|同上命令，仅 t02_defect_skill_toggle.test.mjs|1 fail（预期；late ok=false SKILL_UNAVAILABLE）|
|Flutter 通过套件|flutter test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true v10/t03_market_ui_test.dart v10/t04_rollback_ui_test.dart v10/t06_v9_plugin_idle_test.dart|15 tests, 15 pass|
|Flutter P1 红测|同上，仅 v10/t04_defect_git_update_test.dart|1 fail（预期：Bad state: CONFLICT, preview=1 confirm=0）+ 1 pass（对照）|
|V9 回归|flutter test ... test/bots/bunny_v9_idle_test.dart test/bots/bunny_v9_render_idle_test.dart|26 tests, 26 pass|
|既有基线（本轮前段复跑）|仓库既有 V10 Flutter 套件 93/93；既有 Node MCP/工具测试 34/34；store-v10.test.mjs 15/15|通过（保留为基线参考，本报告不重复粘贴日志）|

关键日志摘录：
- V10-review T03 idle60s frames=0 reads=0
- V10-review T03 1000items idle60s frames=0 reads=0
- V10-review T06 market idle120s frames=0 reads=0 pluginCalls=0
- V10-review T06 plugins idle120s frames=0 pluginCalls=0
- V10-review T06 mcp idle120s frames=0 mcpCalls=0 sources=0
- V10-review T06 debounce dispose reads=1 frames=0；debounce visible reads=2 frames=0
- V10-review T06 account covered polls=0 calls=status,poll；account dispose calls=status,poll,poll,cancel polls=2 frames=0
- V9 idle inboxTimers=1；covered inboxTimers=0；resume inboxTimers=1
- V9 effort0/effort1 pumps=600 requests=0 builds=0 paints=0 cards=0 tasks=0 callbacks=0

完整的复跑命令与路径环境要求见 dsh-go/tooling/bunny-reliability/v10/README.md。

## 5. 未测项与 BLOCKED

1) BLOCKED：Kotlin/JVM 独立测试未复跑。原因：宿主 PATH 无 kotlinc；D:/android-setup/deps 仅有 guest-catalog-tests.jar、hamcrest-core-1.3.jar、json-20240303.jar、junit-4.13.2.jar、kotlin-args.txt，缺 okhttp/okio/zxing 等；~/.gradle 未找到 okhttp jar。现有 McpMobileTest.kt 的 OAuth denied/expiry/PKCE/401/owner switch 等覆盖只能引用为既有仓库测试，未在本轮独立执行；本报告对 Android 原生 MCP 的结论仅来自静态走读与 JS 桥接/运行时独立测试，不标为 Kotlin 已验。
2) BLOCKED：未构建 APK、未连接 Android 设备/模拟器（含小米 14），未验证真实 Android 进程、系统 WebView/OAuth 回调、Keystore/保险库、真实网络 TLS/重定向行为。
3) 未用真实账号、真实 MiniMax 市场/模型、OAuth 授权服务器、Git 托管或付费模型；市场目录、下载、Git 快照、MCP 服务全部为合成数据/本地 mock；真实服务端分页/缓存/限流与真实证书链未测。
4) 未模拟物理闪存损坏、进程被杀的具体时序、Android 低内存回收、系统字体/多语言全覆盖；Node 使用 SQLite ABORT 模拟写入失败，仅为逻辑层故障注入。
5) 未独立运行旧 bunny-plugins/test.mjs 的 POSIX /scratch 源码模式（非本轮所需 Android 加载物路径）；真实 POSIX 文件系统语义只在 Android 目标成立，Windows 宿主通过垫片验证。
6) 未测手机功耗、网络耗电、后台常驻进程、通知栏常驻；宿主帧计数与 mock 请求计数不能替代真机测量。

## 6. 小米 14 纯 UI 验收单（人工，不做 adb/日志命令）

说明：以下为纯界面可观察项，安装构建后按顺序在固定竖屏手机执行；如某项需要特殊目录/状态，使用测试夹具或测试构建，不用真实付费模型与真实生产数据。宿主已证的 0 帧/0 请求只作回归参考，本单不要求在手机上得出结论。

### A. 入口、布局与返回

- [ ] 主界面竖屏，系统字体调到 1.8 倍或大号字体，打开侧栏“插件/插件市场”，页面无文字溢出、按钮不被截断、长中文换行完整。
- [ ] 从侧栏进入市场（发现页），按返回键回到主界面；再从设置进入市场，按返回键回到设置页原位置，不出现重复页面或空白页。
- [ ] 在 320dp 左右窄屏/分屏不可用环境下（手机正常宽度）检查卡片间距与底部安全区，无横向滚动条。
- [ ] 深色/浅色主题各看一遍市场、Skills、连接器、已安装四页，无低对比度导致不可读。

### B. 市场发现页（未登录/已登录/部分支持/不支持）

- [ ] 未登录状态显示需要 MiniMax 账号授权/登录提示；打开任一兼容插件详情，安装按钮禁用并显示不可用原因；不会出现下载弹窗或下载进度。
- [ ] 已登录后重新打开详情，显示“下载需账号授权”类提示，确认后能正常返回；取消下载不安装。
- [ ] 目录中“部分兼容”插件显示“部分兼容 · 未开放：…”；完全不支持插件显示“当前设备无法运行此插件”，不可安装。
- [ ] 已安装插件详情显示“管理已安装插件”入口；未安装插件显示安装确认。
- [ ] 有足够目录数据时：滚到底部加载下一页；进入详情再返回或切到 Skills/连接器/已安装再切回“发现”，列表滚动位置保持，不重新闪白或重复加载已读页。
- [ ] 关闭网络后重开市场：若之前缓存过页面，能显示缓存内容并提示离线；若无缓存显示失败并可点“重试”；恢复网络后重试成功。
- [ ] 在请求返回前快速切页/返回，页面不崩溃、不弹出旧请求的错误提示、不误跳详情。
- [ ] 未登录/离线时市场长时间停留，不出现反复转圈或列表自动刷新。

### C. Skills 与已安装页

- [ ] 已安装页每项显示来源、版本、启用开关；停用/启用切换一次后状态更新，失败时有明确失败提示且可刷新重试。
- [ ] 不支持能力的开关置灰不可点；混合插件可打开 Skills 但连接按钮禁用并说明原因。
- [ ] 删除前弹出确认；取消不删除，确认后条目消失；被删插件不会在市场或连接器变成可用。
- [ ] 市场安装的插件在已安装页与详情里都没有“回退到上一版本”入口。
- [ ] 本地 ZIP 安装插件后：默认停用；手动启用；有备份时出现“回退到上一版本”；点击先展示唯一备份警告“回退将替换当前版本并用掉唯一备份。插件将停用，旧授权不会恢复。”；取消不改变版本与启用状态；确认后版本回到上一版、插件变为停用、回退入口消失；再次尝试回退不可用。
- [ ] 回退确认框弹出后若后台状态已变（如插件版本/备份变化），确认时显示冲突恢复文案“未找到同源更高版本，或插件已变更，请刷新后核对。”，刷新后可重新判断，不显示已回退成功。
- [ ] 市场插件升级：先展示变更确认；取消不写入；确认后新版本安装为停用状态，不会自动启用。

### D. 本地 ZIP / Git 来源与已知缺陷复测

- [ ] 本地文件/目录 ZIP 安装初次成功；卸载后重启 App 不再出现；重启前已启用的本地/市场插件状态保持。
- [ ] Git 仓库导入可浏览/选择路径并安装；更新前弹出计划确认；取消保持旧版本与原状态。
- [ ] 修复 P1 后的复测点：对已安装 Git 插件执行更新，应能进入确认框（当前已知缺陷下会直接失败/停在冲突提示，不能作为通过）；确认前若替换本地版本或来源应提示冲突/不可覆盖；确认后更新并停用，旧备份仅可消费一次。
- [ ] Git 回退后仍显示 Git 来源，插件停用，旧授权不恢复。
- [ ] P2 修复后的复测点：在任务/主聊读取某技能时，到插件页关闭同插件的另一个技能；返回对话应仍可继续读取原技能，不被要求重新加载；被关闭技能则不可用。

### E. 主聊与任务 Skills 并发

- [ ] 主聊和任务同时读取两个不同技能/插件，两边都成功显示各自正文，不串内容。
- [ ] 读取中途到插件页停用其中一个插件并返回：该插件的迟到正文不显示、引用/回执失效；另一个插件已加载内容与后续读取仍正常。
- [ ] 读取中途卸载插件或切换版本：旧正文不回流，页面不崩溃；其他插件不受影响。
- [ ] 清空当前会话（或开始新会话）：只取消当前会话中挂起的读取；另一会话/任务的已加载技能仍可用。
- [ ] 在旧回合结束后新安装插件：旧回合不自动获得新技能，新回合才可使用。
- [ ] 任务/主聊需要本机 Ubuntu 脚本时：未点批准前无脚本执行迹象/结果；拒绝后不执行；批准后仅执行被批准项；撤销或关闭后不继续产生引用。

### F. 连接器与 MCP（含审批与 OAuth）

- [ ] 启用声明了 MCP 服务的插件后，连接器页出现服务或“待配置”来源；记录中待配置项显示“配置”按钮，点开表单只读预填插件信息。
- [ ] 未登录/未授权服务显示“已启用 · 等待登录授权”与“登录授权/重新授权”；已授权显示刷新/撤销/清除入口；停用显示“已停用”。
- [ ] 对照 C 文档与页面观察状态：授权被拒绝、授权过期、需刷新令牌时文案是否足够明确（当前为 P3 文案观察，不阻断；如已修复则应显示区分文案）。
- [ ] 手动添加 MCP 服务：非 HTTPS/带参数/带 fragment/带用户名的地址被拒并有字段提示；OAuth 表单显示固定回调地址；保存后刷新出现。
- [ ] 发起 MCP 工具发现/调用时出现二次确认；取消或拒绝后无工具结果、无网络请求痕迹；确认后结果作为不可信外部数据插入对话，附带提示；无法通过连续点击旧确认卡重复执行同一次调用。
- [ ] OAuth 登录：跳转浏览器；取消/拒绝/等待超时后返回 App，显示未授权/过期，需重新登录；成功后只出现一次授权完成，不重复发令牌请求；重启 App 不恢复被拒或过期中的待办授权。
- [ ] 运行中服务返回 401：页面提示需要重新授权/授权已失效，不自动重放上一次工具操作（无重复副作用）。
- [ ] 同一会话快速触发第二次 MCP 操作时提示忙碌/等待，不并发破坏会话；另一个聊天/任务会话仍能独立完成。
- [ ] 停用插件、修改插件 URL/版本，或删除/更换账号后：旧连接器绑定显示来源已变化或不再可用，不提供登录/刷新；旧审批卡不可用；重新配置/重新登录后需重新审批。
- [ ] 错误提示只显示通用安全文案（如超时、连接失败、需要授权、已变化、已取消），不显示令牌、回调 code、请求头、服务端原始响应正文或内部地址参数。
- [ ] 撤销授权远端失败时提示“本机授权已清除，服务端撤销未确认…”；本机入口进入未授权/可重新登录状态，不展示旧令牌。

### G. 空闲、退出与残留（纯 UI 观察）

- [ ] 停留在市场发现页（列表已加载）60 秒以上不触摸：不出现转圈、不闪动、不弹重试、不自动跳页。
- [ ] 停留在已安装页与连接器页各 60 秒：无自动刷新、无闪烁、无进度条重复出现。
- [ ] 在搜索框输入关键字后 300ms 内切换离开市场或返回上一页，再等待 10 秒：不出现页面自行加载下一页/错误提示；重新进入市场后不重复提交旧搜索。
- [ ] 打开账户授权等待页（显示 userCode）后覆盖到其他页面，等待超过 2 个轮询周期不产生额外提示；返回后仍正常轮询一次；销毁/退出该页后不再发起请求。
- [ ] 在已加载页面按 Home 切到桌面再切回：前台页面只按预期恢复一次，不持续刷新；被另一个页面覆盖时切回不应触发隐藏页刷新。
- [ ] 退出所有插件/连接器页面并返回主界面或锁屏 60 秒：通知栏无新增常驻通知，状态栏无持续网络/定位/同步图标，手机无异常耗电发热（与不开插件页的同等空闲时段对比）。
- [ ] 杀进程重启 App：没有残留的旧审批弹窗、旧 OAuth 回跳、旧搜索结果或重复定时刷新。

## 7. 提交与边界声明

- 改动仅限允许目录 dsh-go/tooling/bunny-reliability/v10/ 与 docs/research/bunny-v10-review/；独立分支 qa/v11-review 提交，提交信息带 [skip ci]；未推送联合分支，未建 PR，未改产品代码、旧断言、依赖锁、构建或上游 pin。
- 本报告中的“通过”均指对应合成/mock 宿主测试通过；P1/P2 红测失败为已确认缺陷证据；Kotlin/JVM、真机、真实服务与手机功耗未验，已在第 5 节列明。
