<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# CHECKPOINT 02 · Phase 2 双环境与浏览器

- 分支 `qa/v17-runtime`，基线 `cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`。
- 新增/更新（未提交）：`dsh-go/tooling/bunny-reliability/v17-runtime/lib/lifecycle-scenarios.mjs`、`run.mjs`（lifecycle 分支）；`docs/research/v17-runtime/{PHASE2.md,raw/v17-lifecycle.json}`。
- 实跑命令：`node .../run.mjs --root D:/Bunny-V17/MCode03/src --phase lifecycle --seed 20261107 --repeats 5 --warmup 1 --out .../raw --tmp D:/Bunny-V17/MCode03/tmp/p2`，exit 0；16 场景 ×(1 预热 + 5 重复) 全部 `deterministic=true`、expectations OK。
- **第一个可复现反例**：`BROWSER_MANUAL_TERMINAL_RELEASE`（`browser_end_during_manual`）：手动接管 `handoff(true)` 后 `close` 返回 `user_control`，但任务结束 `releaseBrowser` → terminal release 绕过 manual 守卫 → `BunnyBrowser.close()` 销毁页面（`pageAlive=false`）。源码锚点：`BunnyBrowser.kt:424/430-435`、`BrowserLease.kt:136-146`、`bunny-preview.mjs:1275/1505/1989`。最小修复：release 分支/Kotlin lease 对 manual 不销毁并返回 ok；回归断言 manual 页面在 release 后仍存活。
- Ubuntu：status/capability 不建 dirs/broker（0 文件、0 worker）；首次 run 才建 cache/jobs/guest；两任务 admission 500ms 重试、取消等待者清 staging 不影响 holder；release 清 staging/output/job/guest 保留 cache；45s/30s/120s/60s 窗口 status 不续期；shutdown 后 status 不重建、下次 open 重建；进程死亡清 UUID transfer、首次 run 恢复 stale job/unpack；33 文件与 >64MB staging 拒绝、10 分钟过期。
- 边界：Node 状态机 + 合成磁盘，无 Android/JVM 原生执行；`JobDirectory.recover` 额外文件风险与 transfer 非 UUID 残留已标为静态待核。
- 下一步：Phase 3 真实墙钟 30 分钟混合负载 + 短空对照、`preview_permission_requests` 与缓存增长、每千次成本。
