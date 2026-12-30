<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Phase 2 · 双环境资源归属：Ubuntu 与浏览器

基线 `cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，worktree `D:\Bunny-V17\MCode03\src`，分支 `qa/v17-runtime`。
运行命令：
```powershell
node dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs --root D:/Bunny-V17/MCode03/src --phase lifecycle --seed 20261107 --repeats 5 --warmup 1 --out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p2
```
证据：`raw/v17-lifecycle.json`（16 个场景，预热 1 + 5 次重复，`deterministic=true`，除刻意反例断言外全部 `expectations=OK`；浏览器反例 `BROWSER_MANUAL_TERMINAL_RELEASE` 记录在 `findings`）。

## 时间与证据口径

| 口径 | 说明 |
| --- | --- |
| 虚拟状态机 | 本阶段全部场景为 Node 状态机 + 虚拟时钟（epoch `1_800_000_000_000` ms）+ 真实 D 盘临时目录上的合成磁盘文件；非 Android 原生执行。 |
| 静态源码 | 浏览器与 Ubuntu 状态机逐条对照 Kotlin/Java/Node 源（下列行号）；未编译 Kotlin/Java，未调用 JVM。 |
| 真实时间 | 仅宿主机跑状态机的耗时（n=5；各场景中位数 0.003–7.3 ms，冷跑 0.0–9.2 ms），不代表真机。 |
| 推断/限制 | 所有 Java/Kotlin 内存对象、进程 PID、目录内容均为状态机模型 + 合成文件；不是 Android 实测。`notifications` 计数为 0 表示该路径没有直接通知写入，不等于整机无通知。 |

## 浏览器（BunnyBrowser / BrowserLease / BrowserQueue）

源码锚点：`BunnyBrowser.kt:154` detach、`:166` retire、`:181` close、`:413-428` close 命令（`:424` manual→`user_control`）、`:429-438` release 命令（`:435` `lease.release(task,token,terminal=true)` 后 `close()`）；`BrowserLease.kt:119` occupied、`:136-146` release（`:144` `(manual && !terminal)` 才拒绝）、`:180` handoff；Node `bunny-preview.mjs:1275` `releaseBrowser`（fire-and-forget `web:{browser:'release'}`）、`:1505-1507` `onTaskEnded` 无条件 `releaseBrowser`、`:1989` 非 completed 主轮 `releaseBrowser(MAIN_BROWSER)`；`bunny-browser-sessions.mjs` 手动时 `refreshBrowser` 返回 `{browser:false,browserVision:false}` 但保留 record，`releaseBrowser` 不看 manual。

| 场景 | 结果（模型） |
| --- | --- |
| 自动流程（`browser_auto`） | 任务取得 lease/页面；任务结束 Node release → terminal release 成功 → 页面销毁、lease/queue/node record 清零。 |
| 手动接管 + 关闭命令（`browser_manual_handoff_close`） | `handoff(true)` 后 `manual=true`；`refreshBrowser` 返回 browser=false 但保留 record；`close` 命令返回 `user_control` 且页面仍存活；`handoff(false)` 后退回可关闭，close 成功销毁。 |
| 隐藏 / detach / 120s（`browser_hide_detach_expiry`） | `mount` 找不到该任务 slot → 仅 `hidePreview` + 清 frame/approvedPage，**页面与 lease 保留**（隐藏≠销毁）；正常 detach：lease.invalidate + page.pause + 安排 120s `expireBackground`；60s 后 attach 取消该定时器并恢复；再次 detach 满 120s 才触发销毁。 |
| 切任务（`browser_task_switch`） | task-b 尝试 claim 被拒 `not_owner`，只能进 queue 且不占页面；slot 切到 task-b 仅隐藏 task-a 页面；task-a 结束后自身页面销毁，task-b 的排队请求不会自动开页。 |
| **反例：手动接管中任务结束（`browser_end_during_manual`）** | 先 `handoff(true)` 进入用户控制；`close` 命令正确返回 `user_control`；但任务结束触发 Node `releaseBrowser(task-a)` → Kotlin `release` 命令带 `terminal=true` → `BrowserLease.release` 绕过 `manual` 保护 → `BunnyBrowser.close()` 销毁页面。状态：`pageAlive=false, leaseOwner=null, nodeRecords=[]`。 |
| 进程销毁（`browser_process_destroy`） | 清空 page/lease/queue/Node 记录，realm 递增；重启后旧 Node record 不存在，不残留可见页面。 |
| Activity finishing（`browser_detach_finishing`） | finishing/configChange 走 `reset()` 立即销毁页面（与普通 detach 保留 120s 不同）。 |

### 首个可复现反例：`BROWSER_MANUAL_TERMINAL_RELEASE`（高）

- **预期**：用户已手动接管（登录/输入验证码）时，页面属于用户；普通 close 已明确返回 `user_control`，任务结束的 terminal release 不应销毁它。
- **实际**：`release` 命令调用 `lease.release(task,token,terminal=true)`；`BrowserLease.release` 仅在 `manual && !terminal` 时拒绝，于是 terminal 直接 `clear()`，随后 `close()` 销毁页面，登录会话丢失。
- **触发链**：`bindBrowserSession` 记录 lease → 用户在页面手动接管 `handoff(true)` → 任务完成/失败/取消或主轮非 completed → `onTaskEnded`/`onFinish` 调 `releaseBrowser` → Node 发 `{browser:'release',session,lease}` → BunnyBrowser:430-435 → close。
- **最小修复建议（Codex C）**：在 `BunnyBrowser.command` 的 `release` 分支（或 `BrowserLease.release`）对 `lease.manual` 一律不销毁：
  ```kotlin
  if (web.optString("browser")=="release") {
      require(web.length()==3)
      val task=web.getString("session"); val token=web.getString("lease")
      queue.remove(task,token)?.let { lease.revoke(it.id) }
      if (lease.manual) {
          // 用户接管期间任务结束只清队列引用，不关闭用户页面
          prune(); publish(); result.complete(JSONObject().put("browser",true).put("ok",true))
          return@post
      }
      if (lease.release(task,token,terminal=true)) close() else { prune(); publish() }
      result.complete(JSONObject().put("browser",true).put("ok",true))
      return@post
  }
  ```
  或在 `BrowserLease.release` 把 `(manual && !terminal)` 改为 `manual`（保留 pending grant 取消语义但在 manual 时返回 false），并在 Node `bindBrowserSession` 记录手动状态、`releaseBrowser` 对手动页面跳过/延迟释放。回归反例：`handoff(true)` → 发出 release → 断言页面存活、`manual=true`；另一条：`handoff(false)` 后 close 仍能销毁。

## Ubuntu（UbuntuHost / TaskBroker / WorkerClient / Node admission）

源码锚点：`UbuntuHost.java:68-70` `broker(c, probe)` 仅在 `!probe` 创建 TaskBroker；`UbuntuHost.java:123` 部分 control 需 current；`WorkerClient.java:32-38` 构造时创建 cache/jobs 目录并 `JobDirectory.recover`，`:61` 首次 begin 才 `recoverBeforeInstall`；`TaskBroker.java:21` 常量 `IDLE=45000, PRESSURE=30000, TRANSFER=120000, APPROVAL=60000`；`:106-114` 构造清 transfer 下 UUID `.in/.out`；`:313` open（`:319` `require(s==null,"busy")`）；`:324` release→`retire(s,"cancelled")`；`:213-223` retire 关 guest、删 parts/output、active=null；`:228-232` `clearIdleCache` 只删 cache 下 64 hex 与 `unpack-*.part`；`bunny-ubuntu-inputs.mjs:17` 10 分钟 staging 过期、`:25-26` 32 文件/64MB、`:85` upload 300s、`:117-137` `admission({waitMs:60000,pollMs:500})` 队列上限 8，仅对 busy/memory_pressure 重试；`bunny-ubuntu-runtime.mjs:118-123` release 清 choices/picked 并调用 state.release()，`:181-186` admission abort 后若已拿到 lease 立即 release。

| 场景 | 关键观测 |
| --- | --- |
| 普通聊天/只搜索/设置/插件（`ubuntu_chat_search_settings_status`） | 3 次 status/capability 探测：`brokerCreated=0, workerClients=0, guestsSpawned=0, diskFiles=0`，未创建 `transfer/cache/jobs` 目录；`bundleChecks=1` 且后续缓存（`checkBundle` 只验 APK 条目）。状态读取不触发安装/启动。 |
| 首次 Ubuntu（`ubuntu_first_run`） | 时序：status/open 后 `brokerCreated=1`、磁盘 0 文件（仅 transfer 目录）；append 写入 `transfer/<uuid>.in` 12B；`run` 才创建 `cache`/`jobs`、`WorkerClient`、Guest pid=1，生成 rootfs cache 文件（1024B 合成）、job 目录 `.lease/initrd` 与 128B `.out`，并删掉已安装输入 `.in`；take 输出后删除 `.out`，保留 guest 到空闲窗口。 |
| 两任务共用 + 取消等待者（`ubuntu_two_tasks_cancel_waiting`） | task-b 首轮 admission `open` 遇 busy；每 500ms 重试（2s 内 retries≥3、openAttempts≥4），期间只有 1 个 slot/1 个 guest pid；task-b 的 Node staging 条目保留；取消 task-b 清空其 staging、无 lease、holder 不受影响；holder release 后 slot/guest/job/transfer 清空，broker 与 cache 保留。 |
| 两任务共用 + 顺序交接（`ubuntu_two_tasks_handoff`） | task-a release 后下一次 500ms 重试 task-b 才被准入；`maxConcurrentGuests=1`、`maxActiveSlots=1`、pid 顺序 1→2；两次 release 后 broker 仍存活、active=null、无 guest、cache 保留、transfer 为空。 |
| 空闲后重启（`ubuntu_idle_expiry_restart`） | run+take 后 slot 计时从 take 起；40s 时 status 读取不续期（still active）；45s 后 slot 过期退休，guest 关闭、job 目录与 staging 清理、cache 保留；下一任务重新创建 WorkerClient（第 2 次）和新 pid（≠第一个）。 |
| 内存压力与审批（`ubuntu_pressure_and_approval`） | 压力标志下 29s 仍存活，30s（PRESSURE）时退休；审批等待使用 60s（APPROVAL）窗口，状态读取不续期，到点退休。 |
| broker 关闭后状态读取（`ubuntu_broker_shutdown_status`） | `UbuntuHost.shutdown` 关闭 guest/清 slot，broker=null；随后 status 只探测不重建 broker（`brokerCreated=1`），cache 保留；下一次 open 才重建（`brokerCreated=2`）。 |
| 进程死亡恢复（`ubuntu_process_death_recovery`） | killProcess 清空内存 broker/slot/sessions；遗留 36 字符 UUID `.in/.out` 与 `unpack-*.part`、stale job 目录：新 broker 构造清 UUID transfer，但在首次 `run` 的 WorkerClient 构造/begin 才清 stale job 与 `unpack-*.part`；cache rootfs 保留；新 guest pid 递增。非 UUID 命名的 `old-part.out` 不被 TaskBroker 清理规则匹配，仍留在 transfer（如实记录）。 |
| staging 限制（`ubuntu_staging_limits`） | 第 33 个文件拒绝 `too_many_files`；超过 64MB 拒绝 `staging_too_large`；10 分钟后 staging 条目过期清理（`stagingExpired=1`）。 |

### 静态风险（未作为已证缺陷）

- `JobDirectory.recover` 摘要称只捕获 `OverlappingFileLockException | NoSuchFileException`；若 stale job 目录残留未知额外文件，`Files.delete`/目录删除可能抛 `DirectoryNotEmptyException`。本阶段未运行 JVM，模型只覆盖正常 `.lease/initrd` 目录；建议在真机/ JVM 单测加“stale job 目录含额外文件”边界。
- 进程死亡后 `transfer` 中非 UUID 命名的旧文件（`old-part.out`）不会被 `TaskBroker` 构造清理，长期可能残留；但真实产品是否产生此类命名需看 Guest/导出实现，标记为待核。

## 边界与未测

- 无 Android 环境：浏览器 WebView、Activity 生命周期、Ubuntu QEMU/Guest 进程均未真机执行；以上为 Node 状态机与静态源码对照。
- 未编译 Kotlin/Java；`org.json`/Android 类依赖未在 JVM 验证。
- Ubuntu 模型以合成文件大小近似 cache rootfs/输出，未模拟真实 64MB+ rootfs 解包、磁盘空间检查与 Guest 安装耗时。
- 未验证真机切换任务、登录接管 UI 事件顺序、厂商杀后台；最短真机复核见 REPORT.md 的未测项表。
