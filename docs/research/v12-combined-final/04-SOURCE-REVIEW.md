# 源码审查与静态确认

基线：`fix/v12-combined @ 59452f2481edf754c36920c1c72fb983bb91eed5`。本轮未修改任何产品文件；以下行号均基于该基线，完整机器可读索引见 `dsh-go/tooling/bunny-reliability/v12-combined-final/evidence/source-refs.json`。

## 1. 范围与源码位置

| 范围 | 源码文件:行 | 审查/确认内容 |
| --- | --- | --- |
| 账号隔离/迁移/损坏 | `dsh-go/tooling/bunny-plugins/owner-store.mjs:8`、`:18`、`:56`；`mobile.mjs:123`、`:220-293`、`:318-343`、`:793-795` | identity 仅接受宿主 binding，owner/generation 字符集 `[A-Za-z0-9_-]{1,160}`；key/ticket 用 SHA-256 派生；`scopedRows` 以 owner 隔离 plugin 行与 rollback 备份，内置插件走 device 命名空间；legacy V1 只迁移校验和正确的 builtin 布尔开关；`ownedPlugins` 串行队列每次取新 identity，delayed request 不能跨登录；broken 行进 quarantine 且可删除；`quarantine()` 置 desynced 并阻止发布 |
| 插件安装/更新/回退/技能切换 | `mobile.mjs:188-294`、`:362-428`、`:541-784` | `commit` 用 SAVEPOINT/currentRow 校验并发写，单技能切换只更新该技能 `skillEpoch`，其余保留；更新要求版本递增、`previous` 匹配、备份仅一份`bunny_local_previous_v12`；回退合并 previous 与 current disabled、`restoreId` 生成新 revision、默认 `enabled:false`；市场/打包校验 digest/sha/expires；snapshot 过滤 headers 空值的 server |
| 插件发布 fence | `dsh-go/tooling/android-node-probe/bunny-plugin-publication.mjs:4`、`:22` | 6 个运行时方法在 available=false 时抛 `PLUGIN_BUSY`（SessionEnd 例外）；`publish` 在 active>0 时拒绝并带 `beforePublish`，先/后检查 `ctx.check()` 与 `ACCOUNT_CHANGED`；与 `mobile.mjs:220-244` 的候选发布/失败回滚配合 |
| 主聊/任务引用/历史 | `bunny-workbench-v12.mjs:6`、`:49`、`:61`、`:78`；`dsh-go/runtime/minimax-bot-host/bunny-history.mjs:65`、`:88`、`:114`、`:171`、`:212`、`:223` | taskOrigins 用触发器在用户消息删除时清理，request 绑定依赖官方 `bunny_assignment_creates`(state=complete)；`taskRefIds` 只允许 `{sessionId}` 且长度/字符集受限，`resolveTaskRefs` 检查项目/内部空间/archived；history search 1536 扫描上限与游标、read around<=3、工具 3000 字/近邻 350 字切片；`sources` 摘要 cutoff 与 raw/unknown 状态 |
| Composer/选择绑定 | `bunny-composer.mjs:11`、`:35`、`:36`、`:162`、`:174`、`:181` | references 最多 16 项、仅四键白名单、去重且 revision 变化拒绝、序列化 <=8192；read 捕获 ticket、refresh 后再次比对、ownerMatches 与 ticket 必须一致；binding 绑定 owner/session/role/model/kind/source/name/revision/servers generation；plugin revision 追加可见技能集合；reminder 对 < > 转义 |
| 权限矩阵/审批 | `bunny-actions.mjs:416`、`:1177`、`:1214`、`:1336`、`:1673`；`bunny-permissions.mjs:16`、`:52`、`:145`、`:199`、`:244`；`bunny-preview.mjs:133`、`:213`、`:246`、`:262`、`:538`、`:591`、`:1862-1921`、`:2300-2328` | permissionRequired 按 mode/动作/isRemote/isUbuntu/browserQuestion/approval actions 分级，bypass 不产生询问；权限卡校验 schema/digest/risk/targetVersion/TTL 与 overwrite 高 risk；claim 条件 UPDATE（pending/未过期/message/schema/digest/targetVersion）一次性；finish 只允许 claimed+allow；projection 保留 answered/skipped/expired/unavailable 与 receipt 最小字段；审批队列 FIFO、过期跳过/cancel、onFinish/stop 时 cancel；错误白名单只暴露封闭 preview 码 |
| 多任务调度审批 | `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1606`、`:1680`、`:1762` | resolvePermission 在 withControl 内 expire、核对 requestId/session/version/kind/status/runtime.state=waitingApproval，通过 `claimPermission` 一次认领后插入 permission input 并转 queued；重复/过期/错会话/错版本分别返回封闭错误码；cancelTask 取消 pending/skipped 请求并阻止迟到审批；recover 不重放已认领审批 |
| 搜索/抓取/浏览器 | `bunny-web-tools.mjs:26`、`:43`、`:54`、`:84`；`bunny-browser.mjs:29`、`:60`、`:69`、`:127`、`:164`、`:195`、`:204` | 默认工具无 provider；consent schema 才暴露 provider 枚举；webInput 限制键白名单、长度、控制/格式字符、两次 URL 解码后的凭据模式、非 HTTPS/私网/端口/用户名密码拒绝；webResult 校验 approved provider/query/count 与 source host，错误闭集；browserArgs 仅规范化单一明确目标；browserQuestion 对敏感字段/URL 拒绝并决定是否需批准；browserResult 校验 question 与 approval 一一对应、vision 仅 locate 且匹配模型；browserPolicy sticky |
| MCP / 工具运行时 | `bunny-mcp-android.mjs:7`、`:12`、`:38`、`:59`、`:164-178`、`:182`、`:189`；`bunny-tool-runtime-v2.mjs:11`、`:143`、`:243`、`:255`、`:393` | catalog owner 与 services 校验；rows 仅允许 enabled 且与 plugins.runtimeSnapshot 的 id/plugin/url/transport/revision 匹配；verifyBinding 重新拉 catalog 并比对 generation/connected/available；invokeTool 要求 grant.allow/动作/requestId/targetVersion 精确匹配，claim 去重并限 4096；本地设备工具校验参数枚举/日期/告警时区；tool runtime plan 版本含 session/params，prepare/invoke 一致 |
| Ubuntu | `bunny-ubuntu-runtime.mjs:15`、`:28`、`:80`、`:86`、`:113`、`:120`、`:149`、`:213`、`:219`；`bunny-ubuntu-inputs.mjs:7`、`:56`、`:74`、`:84`、`:116` | recovery 仅固定文案；ubuntuQuestion 去格式控制字符并截断；connect 检查 status/available，lost 删除旧 handle 并提示重新选择 picked 文件；plan 校验 choices/selected 同一、opening/busy、lease 类型、digest；execute 需 permission.allow/lease/requestId==state.approval；denied 仅在 state 匹配时释放；staging timer `unref`、池上限 32 文件/64MB、TTL 10 分钟；admission 队列上限 8、500ms 轮询仅在调用内；upload 300s 截止/分块 48KiB、version compare |
| 诊断 | `bunny-runtime-diagnostics.mjs:5`、`:38`、`:58`、`:72`、`:82`、`:135`、`:140`、`:141`；`bunny-actions.mjs:1178`、`:1200-1203`、`:1673`、`:1705`、`:1797`、`:1807`；`bunny-preview.mjs:590`、`:2401`；`bunny_diagnostics.dart:426`、`:468`、`:620`；`bunny_home.dart:148` | 65 个闭集码 + 别名映射；free text/未知对象→unknown；环形 events 96/failures 24/samples 32；15s 节流采样且 snapshot 强制采样；approval 以进程随机盐 HMAC-SHA256 取 32-bit，不保存 raw requestId；model retry 与 finish 继承最后错误码；Dart `_trace` 只保留数字/角色/阶段/模式/工具/码白名单，`report` 含 runtimeTrace 且 export 前 do `_safe`；GET `/bunny/diagnostics` 受 host/origin/token 校验保护 |
| Flutter 审批/未读/Todo（仅静态） | `bunny_permission_panel.dart:17`、`:58`、`:142`、`:289`、`:410`；`bunny_chat_interactions.dart:6`、`:85`；`bunny_task_todos.dart:8`；`bunny_home.dart:3952` | ApprovalLedger 共享 latch（inflight/closed/unknown 上限 512）与 receipt 对账；Queue 最小化/恢复、过期过滤、页面生命周期 recovered 后重算 deadline、dispose 取消 timer；审批按钮 sending 防重；未读 reconcile 排除流式/pending/ask/失败行；Todo 仅在任务会话；以上均因无 Flutter SDK 未执行，只做静态确认 |
| Android MCP（仅静态） | `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts/McpRegistry.kt:57,102-173,202-255`、同目录 `BunnyMcp.kt` | rebind 对 owner/generation/stale 拒绝，grant/撤销时更新 generation；无 Kotlin/JVM，未执行测试 |

## 2. 静态校验（verify.mjs）

```
diagnostics vocabulary: server codes accepted by Dart (server=65, dart=129)
diagnostics vocabulary: server tools accepted by Dart (server=49, dart=50)
roles/stages/modes: server 值均为 Dart `_roles/_stages/_modes` 子集
```

校验脚本：`dsh-go/tooling/bunny-reliability/v12-combined-final/verify.mjs`，结果写入 `evidence/verification.json`。该检查只证明客户端导出白名单不会把服务端合法诊断码/工具名误映射为 `unknown`；不替代真机导出实测。

## 3. 审查方法与限制

- 采用“源码只读审查 + 独立 Node 夹具测试 + 既有测试复跑 + 真实墙钟 soak + 静态词表对比”的组合；禁止修改产品源码/生成物/依赖。
- 所有行号由基线源码直接定位并保存 `source-refs.json`；引用前用脚本再次匹配。
- 没有运行 Kotlin/Flutter/Android 构建或真机，因此任何 UI、WebView、原生 MCP、原生 Ubuntu Guest、系统生命周期结论均只标记为静态/阻塞/未验证。
