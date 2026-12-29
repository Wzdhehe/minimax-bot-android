# Bunny Android V14 传输层验收报告（V13 基线首轮）

- 分支：`qa/v14-transport`；本地 HEAD：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 固定基线：`origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 被测对象：V13 first-round; V14 integration SHA NOT_RECEIVED at run time
- 生成时间：2026-12-29T06:04:25.020Z；总运行墙钟：12577 ms；有效样本：预热后 `runs=5`（客户端镜像另有 seed 0 预热）
- 工具链：Node `22.19.0`、Python `Python 3.11.2`、Flutter `UNAVAILABLE`、Java `UNAVAILABLE`、Android sources-present; SDK/device NOT_PROVIDED

## 1. 结论摘要

- **首轮 V13 离线验收已完成，不等待 V14**；V14 集成 SHA 尚未收到，本报告只对固定基线负责。
- 源码锚点检查 **15/15** 通过；既有 Node 回归 **77/77** 通过、`test-bunny-permission.mjs` 为 PASS；跳过 0、失败 0。
- 隔离的 revision/long-poll 契约试验 **15/15** 语义检查通过；它是设计试验，不是产品现状。
- 真实 `bot-fd-transport.mjs` / `bot-fd-ingress.mjs` 并发 1/4/8/16/32/64 全部成功，峰值活动连接等于并发数；并发 65 时 64 成功、1 个 `ConnectionResetError`，入口返回 `bot_transport_unavailable`。
- 确认 3 个传输/轮询缺陷：逐 token 触发全量 `/state`+inbox 放大（P1）、sweep 瞬时 busy 消耗整小时槽（P2）、通知每次轮询全任务扫描（P2）。三个最小复现均在基线上按预期退出码 1。
- 另记录 1 个协议缺口：`/notifications` 每次返回完整 `events` 数组，无 `revision`/`unchanged` 字段；该缺口在隔离试验中可用小型无变化响应替代。
- **未测项**：Flutter/Dart 实际运行、Android ARM64 构建/APK、WebView/原生通知服务、真机锁屏/Doze/耗电/唤醒/FPS、真实模型与账号网络。主机 CPU、帧回调和定时器次数未当作手机耗电或真机 FPS。

## 2. 范围、证据分层与限制

四种证据严格区分，不互相替代：

1. **未改源码的真实模块执行**：直接导入产品 `bunny-history.mjs`、`bunny-task-events.mjs`、`bunny-task-scheduler.mjs`、`bot-fd-transport.mjs`、`bot-fd-ingress.mjs`，使用内存 SQLite 与主机 socketpair 合成夹具；只统计调用和结果，不改产品源码。
2. **未改源码的既有测试**：运行仓库既有 Node 回归（77 项）与权限脚本，结果见第 5 节。
3. **Dart 源码行为镜像**：`lib/sim.mjs` 按 `bunny_home.dart`、`bunny_task_detail.dart`、`bunny_poll_policy.dart` 和 `BunnyPolling.kt` 的分支与常量建模；时间使用模拟毫秒，RTT 为带种子的合成值，**不是 Flutter 执行或手机实测**。
4. **隔离设计试验**：`isolated/revision-longpoll.mjs` 只验证修订号/长轮询/取消/审批/游标契约及设计对比，不合并分支、不写入产品代码。

约束遵守：仅新增 `docs/research/v14-transport/` 与 `dsh-go/tooling/bunny-reliability/v14-transport/`；未改产品源码、既有测试、断言、pin、签名、CI、依赖锁；只使用合成数据、离线模块和本机 socketpair；未接真实账号、手机、付费模型。

**流程限制**：由于 NAS 挂载上 `git worktree add` 出现 `reset died of signal 7` / `Stale file handle`，本轮在 `/workspace/repo` 的独立分支 `qa/v14-transport` 上、固定基线 `20d96ca…` 作业，未建立真正独立 worktree；新增内容仅限允许的两个目录。此偏差已保留在风险项中，不以工具结果替代。

## 3. 基线、环境与夹具

| 项 | 值 |
|---|---|
| 固定基线 | `origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 本地分支 / HEAD | `qa/v14-transport` / `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 产品根目录 | `/workspace/repo` |
| Node / Python / Flutter / Java | `22.19.0` / `Python 3.11.2` / `UNAVAILABLE` / `UNAVAILABLE` |
| Android | sources-present; SDK/device NOT_PROVIDED |
| 入口核对 | `dsh-go/app/lib/main.dart:38` 使用 `BUNNY_PREVIEW ? BunnyHome() : BotEntry()`；Preview applicationId 见 `build.gradle.kts:70` |

合成夹具（确定性、无真实会话/文件/模型）：

- 消息长度 220 字符；state 初始 30 条消息；旧历史 30 条消息；任务初始 3 条事件。
- 端点载荷字节：progress=94 B，state=10796 B，history=9308 B，inbox 空闲/活跃=114/113 B，task 无变化/带事件=878/1855 B，notifications 空闲/活跃=86/85 B。
- 行为镜像场景事件：主聊 60s 无首字、逐字 120 token/60s、长思考 120s、1/4 个后台任务、阅读旧历史 12 页、覆盖默认/自动模式、后台本地文件授权（临近结束终止）、progress 断流 2 次、60s 内反复重连 6 次。

## 4. 复跑命令

主入口可指定任意产品根目录，只写 `--out` 目录：

```bash
node dsh-go/tooling/bunny-reliability/v14-transport/run.mjs \
  --product-root /path/to/minimax-bot-android \
  --out docs/research/v14-transport/evidence --runs 5
python3 dsh-go/tooling/bunny-reliability/v14-transport/report.py \
  --results docs/research/v14-transport/evidence/results.json \
  --out docs/research/v14-transport/REPORT.md
```

单独复跑（均在产品根目录执行）：

```bash
node --test --test-concurrency=1 \
  dsh-go/runtime/minimax-bot-host/bunny-history.test.mjs \
  dsh-go/runtime/minimax-bot-host/bunny-task-events.test.mjs \
  dsh-go/runtime/minimax-bot-host/bot-fd-transport.test.mjs \
  dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs \
  dsh-go/tooling/android-node-probe/test-bunny-permission-decisions.mjs \
  dsh-go/tooling/android-node-probe/test-bunny-authorized-files.mjs \
  dsh-go/tooling/android-node-probe/test-bunny-workbench-v12.mjs
(cd dsh-go/tooling/android-node-probe && node test-bunny-permission.mjs)
for f in dsh-go/tooling/bunny-reliability/v14-transport/repro/*.mjs; do
  node "$f" --product-root "$PWD"; done
```

说明：`test-bunny-permission.mjs` 依赖本地已有的 `re2js` 缓存；本轮未修改依赖锁，未将 `node_modules` 纳入提交或交付包。

## 5. 静态核对与既有回归

- 静态锚点：15/15，失败列表：`[]`。
- 覆盖锚点：Preview 入口、轮询/退避阈值、progress 变化触发 `_load`、`_load` 默认刷新 inbox、waiting 时 inbox 退避被阻断、sweep 小时门槛、通知完整 events 与 `hasWakeWork` 扫描、FD 上限 64、原生通知短轮询与 30s 上限、后台本地授权保留 350ms 轮询、任务详情覆盖态停轮询、成功轮询指标不写事件日志。
- 既有 Node 回归：`exit=0`，tests=77，pass=77，fail=0，skipped=0。
- 权限脚本：`exit=0`，PASS=True。

## 6. 逐端点场景统计（行为镜像）

口径：`progress`=GET `/bunny/progress`；`state`=全量状态读取；`inbox`=GET `/bunny/task/inbox`；`task`=POST `/bunny/task`；`notifications`=POST `/bunny/notifications`；`history`=旧历史分页。有效变化 = 本次成功响应与上次成功响应的归一化投影不同（首次成功响应计 1）。响应载荷字节为合成响应体 JSON 字节数，不含 HTTP 头；RTT 为镜像注入的合成延迟，不是实际网络延迟。每个场景先预热 1 次丢弃，再跑 5 个种子，报告 5 次中位与范围（样本 n=5）。

| 场景（模拟时长） | 端点 | 请求中位 [最小–最大] | 失败中位 | 有效变化中位 | 响应载荷字节中位 | 合成 RTT 中位 [最小–最大] ms | P95 中位 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| main_60s_no_first_token（60s） | progress | 87 [87–87] | 0 | 1 | 8,178 | 10.33 [9.93–11.09] | 13.01 |
| main_60s_no_first_token（60s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| main_60s_no_first_token（60s） | inbox | 15 [15–15] | 0 | 1 | 1,710 | 19.19 [18.29–20.34] | 25.49 |
| main_60s_no_first_token（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 18.8 [18.57–21.1] | 25.66 |
| token_by_token_60s（60s） | progress | 154 [153–154] | 0 | 120 | 14,476 | 10.11 [9.73–10.44] | 12.93 |
| token_by_token_60s（60s） | state | 121 [120–121] | 0 | 120 | 1,295,520 | 37.72 [36.45–38.67] | 48.2 |
| token_by_token_60s（60s） | inbox | 120 [120–121] | 0 | 1 | 13,680 | 20.25 [19.85–20.72] | 25.99 |
| token_by_token_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 21.93 [19.36–25.03] | 26.09 |
| long_thinking_120s（120s） | progress | 171 [171–171] | 0 | 1 | 16,074 | 10.24 [9.89–10.4] | 13.04 |
| long_thinking_120s（120s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| long_thinking_120s（120s） | inbox | 30 [30–30] | 0 | 1 | 3,420 | 20.39 [19.45–22.21] | 25.64 |
| long_thinking_120s（120s） | notifications | 24 [24–24] | 0 | 1 | 2,040 | 20.05 [19.75–21.58] | 25.2 |
| tasks_1_active_60s（60s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| tasks_1_active_60s（60s） | inbox | 15 [15–15] | 0 | 1 | 1,695 | 21.05 [17.1–21.14] | 25.99 |
| tasks_1_active_60s（60s） | task | 64 [64–64] | 0 | 4 | 60,100 | 22.21 [20.44–23.98] | 27.86 |
| tasks_1_active_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 19.79 [16.05–22.07] | 26.39 |
| tasks_4_active_60s（60s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| tasks_4_active_60s（60s） | inbox | 15 [15–15] | 0 | 1 | 1,695 | 21.05 [17.1–21.14] | 25.99 |
| tasks_4_active_60s（60s） | task | 64 [64–64] | 0 | 4 | 60,100 | 22.21 [20.44–23.98] | 27.86 |
| tasks_4_active_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 19.79 [16.05–22.07] | 26.39 |
| read_old_history_60s（60s） | progress | 149 [149–149] | 0 | 31 | 14,006 | 10.16 [10.1–10.48] | 12.98 |
| read_old_history_60s（60s） | state | 31 [31–31] | 0 | 31 | 334,676 | 39 [36.31–40.55] | 47.8 |
| read_old_history_60s（60s） | inbox | 31 [31–31] | 0 | 1 | 3,534 | 20.13 [19.04–20.36] | 26.09 |
| read_old_history_60s（60s） | notifications | 5 [5–5] | 0 | 1 | 430 | 18.97 [17.8–24.15] | 25.18 |
| read_old_history_60s（60s） | history | 12 [12–12] | 0 | 12 | 111,696 | 30.82 [28.47–33.26] | 41.38 |
| covered_default_60s（60s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| covered_default_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 19.59 [17.98–22.72] | 25.68 |
| covered_auto_60s（60s） | progress | 19 [19–19] | 0 | 1 | 1,786 | 10.1 [9.08–11.15] | 13.19 |
| covered_auto_60s（60s） | state | 1 [1–1] | 0 | 1 | 10,796 | 40.84 [32.27–48.62] | 40.84 |
| covered_auto_60s（60s） | inbox | 15 [15–15] | 0 | 1 | 1,710 | 19.49 [17.9–23.46] | 26.2 |
| covered_auto_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 20.84 [19.36–22.97] | 26.09 |
| locked_local_file_60s（60s） | progress | 163 [163–163] | 0 | 2 | 15,322 | 10.24 [10.03–10.49] | 12.95 |
| locked_local_file_60s（60s） | state | 2 [2–2] | 0 | 2 | 21,592 | 38.02 [35.7–46.51] | 40.84 |
| locked_local_file_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 19.15 [18.17–20.19] | 25.85 |
| progress_disconnect_60s（60s） | progress | 79 [79–80] | 2 | 1 | 7,238 | 10.46 [9.8–10.92] | 13 |
| progress_disconnect_60s（60s） | state | 3 [3–3] | 0 | 1 | 32,388 | 40.15 [35.89–40.84] | 47.74 |
| progress_disconnect_60s（60s） | inbox | 14 [14–14] | 0 | 1 | 1,596 | 20.05 [18.76–23.11] | 26.14 |
| progress_disconnect_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 20.12 [17.71–22.07] | 25.46 |
| repeated_reconnect_60s（60s） | progress | 138 [138–138] | 6 | 31 | 12,408 | 10.25 [10.14–10.43] | 13 |
| repeated_reconnect_60s（60s） | state | 31 [31–31] | 0 | 31 | 334,676 | 35.77 [33.7–40.19] | 47.91 |
| repeated_reconnect_60s（60s） | inbox | 31 [31–31] | 0 | 1 | 3,534 | 20.34 [18.88–22.69] | 26.09 |
| repeated_reconnect_60s（60s） | notifications | 12 [12–12] | 0 | 1 | 1,020 | 19.82 [18.82–21.54] | 26.39 |

场景总计：

| 场景 | 总请求中位 [范围] | 总失败 | 总响应字节中位 | 5 次请求序列 |
|---|---:|---:|---:|---|
| main_60s_no_first_token | 115 [115–115] | 0 | 21,704 | [115, 115, 115, 115, 115] |
| token_by_token_60s | 407 [405–408] | 0 | 1,324,696 | [405, 408, 407, 406, 408] |
| long_thinking_120s | 226 [226–226] | 0 | 32,330 | [226, 226, 226, 226, 226] |
| tasks_1_active_60s | 92 [92–92] | 0 | 73,611 | [92, 92, 92, 92, 92] |
| tasks_4_active_60s | 92 [92–92] | 0 | 73,611 | [92, 92, 92, 92, 92] |
| read_old_history_60s | 228 [228–228] | 0 | 464,342 | [228, 228, 228, 228, 228] |
| covered_default_60s | 13 [13–13] | 0 | 11,816 | [13, 13, 13, 13, 13] |
| covered_auto_60s | 47 [47–47] | 0 | 15,312 | [47, 47, 47, 47, 47] |
| locked_local_file_60s | 177 [177–177] | 0 | 37,934 | [177, 177, 177, 177, 177] |
| progress_disconnect_60s | 108 [108–109] | 2 | 42,242 | [108, 108, 108, 109, 108] |
| repeated_reconnect_60s | 212 [212–212] | 6 | 351,638 | [212, 212, 212, 212, 212] |

**读法**：

- `main_60s_no_first_token`：115 请求、21,704 B 响应载荷，progress 87 次只有首次算变化；说明长等待时主要是固定高频 progress 与短轮询。
- `token_by_token_60s`：120 个 token 把 `/state` 推到 121 次（每次 10,796 B，约 1.30 MB）、inbox 推到 120 次，而 inbox 有效变化只有 1；总量 407 请求、1,324,696 B，是缺陷 DEF-V14T-01 的行为镜像证据。
- `long_thinking_120s`：120s 无 token 时 progress 171、inbox 30、notifications 24，总计 226 请求；长思考不会触发全量 state 重载。
- `tasks_1_active_60s` 与 `tasks_4_active_60s` 走同一条已打开任务详情路径，均为 task 64 请求、4 次有效变化（首屏+3 个事件）；后台任务总数对“打开的任务详情”轮询不叠加，但 **通知端点** 的 `hasWakeWork` 随任务数线性增长，见第 7 节。
- `read_old_history_60s`：阅读旧历史触发 state 31 次、inbox 31 次（有效变化 1）、history 分页 12 次；说明加载旧页也会触发全量 state/inbox 刷新路径。
- `covered_default_60s`：仅初始 state 1 次 + notifications 12 次，progress/inbox/task 为 0；`covered_auto_60s` 因自动模式在覆盖态保留 progress 19 次与 inbox 15 次。
- `locked_local_file_60s`：后台已授权本地文件保留 350ms progress 轮询（163 次），state 2 次（初始+终止），inbox 为 0，notifications 12 次；这是保留授权语义下的明确成本，不是缺陷判定。
- `progress_disconnect_60s`：2 次 progress 断流均记录失败（failed=2），重连后 state 3 次，无无限重试风暴；`repeated_reconnect_60s` 6 次断流对应 failed=6、state 31 次、progress 138 次。

## 7. 查询成本、通知与历史 sweep

### 7.1 任务收件箱与任务详情（真实 `bunny-task-events.mjs`）

| 用例 | 等待任务数 | 每轮 DB 调用（读/写） | 每轮写 | 响应字节 | 20 次延迟中位 [最小–最大] ms | 脱敏泄漏 |
|---|---:|---:|---:|---:|---:|---|
| inbox0 | 0 | 0（0/0） | 0 | 114 | 0 [0–0.07] | False |
| inbox1 | 1 | 1（1/0） | 0 | 772 | 0.15 [0.12–1.41] | False |
| inbox4 | 4 | 4（4/0） | 0 | 2752 | 0.35 [0.17–2.04] | False |

- 任务详情无变化：响应 588 B、0 事件、游标 20、DB 2 次；5 条新事件页：响应 1370 B、游标 5、hasMore=True、DB 2 次。
- 重连游标：首次 [1, 2] → 重开 [3, 4] → 空响应保持游标 4 → 新事件 [5]；无重复、无丢失=True。

### 7.2 通知热轮询的 `hasWakeWork` 成本（真实调度器模块）

| 任务数 | 冷启动 DB 调用（写） | 热轮询 DB 调用中位 [范围] | 热轮询耗时中位 [范围] ms | 主要 SQL |
|---:|---:|---:|---:|---|
| 0 | 1（0） | 1 [1–1] | 0.01 [0.01–0.08] | bunny_task_requests ×1 |
| 1 | 5（1） | 2 [2–2] | 0.03 [0.02–0.05] | bunny_task_requests ×1；bunny_task_runtime ×1 |
| 4 | 17（4） | 5 [5–5] | 0.05 [0.05–0.06] | bunny_task_runtime ×4；bunny_task_requests ×1 |
| 64 | 257（64） | 65 [65–65] | 0.77 [0.67–1.32] | bunny_task_runtime ×64；bunny_task_requests ×1 |
| 256 | 1025（256） | 257 [257–257] | 2.43 [2.32–2.52] | bunny_task_runtime ×256；bunny_task_requests ×1 |

通知载荷（真实响应构造路径的合成输入）：

| events 条数 | pending 条数 | 响应字节 |
|---:|---:|---:|
| 0 | 4 | 424 |
| 16 | 4 | 1328 |
| 64 | 4 | 4088 |
| 256 | 4 | 15362 |

结论：`/notifications` 在 `online` 布尔值路径总会执行 `hasWakeWork()`；64 任务热轮询 65 次 DB 调用、256 任务 257 次（其中每任务 `SELECT state FROM bunny_task_runtime WHERE session_id = ?`），冷启动分别为 257/1025 次且每任务初始化写 1 次。热轮询本身很快（沙箱内 64 任务中位 0.77 ms、256 任务 2.43 ms），但在 5s 活跃节奏下产生线性扫描，且每次返回完整 `events` 数组，没有修订号/未变化短路。

### 7.3 历史 sweep（真实 `bunny-history.mjs`）

- 小时门槛：`3600000 ms` 存在；同一槽内提前 1ms 不再枚举任务，到整点才再次调用 `tasks()`（gated=True）。
- 策略重置：`historyPolicy` 后 `nextSweep=0`，立即获得新槽；`archiveDays=0` 禁用后不再调用 `tasks()`（resetWorks=True，disableSkipsTasks=True）。
- 单轮上限：10 个到期任务首轮清理 8 个、剩 2 个，同槽不重复清理（batchCapConfirmed=True）。
- **竞态缺陷**：在 `await tasks()` 期间进入 busy 时，`nextSweep` 已在等待前写入；本轮在第二次 busy 检查处返回，后续同槽被小时门槛拦住。控制组无竞态时同任务立即清理（controlCleared=True）；缺陷组任务过完整一小时仍存在（defect=True）。

## 8. 确认缺陷与最小复现

### DEF-V14T-01（P1）逐 token 触发全量 `/state` 与 inbox 刷新

- 文件/行号：`dsh-go/app/lib/bunny/bunny_home.dart:1400-1402`（progress 增加即调用 `_load(reconnect:false)`）；`:1114`（`_load` 默认 `refreshInbox=true`）；`:1305-1310`（立即刷新 inbox 并重置 `_confirmedIdle=0`、`_taskInboxSeconds=4`）；`:1481`（waiting 时无法累计空闲）。
- 复现：`node dsh-go/tooling/bunny-reliability/v14-transport/repro/progress-token-amplification.mjs --product-root <root>` → 基线退出码 1。
- 期望：progress 增量只更新当前进度或合并一次状态刷新；不因每个 token 重新拉取全量 `/state` 和 inbox，也不让 waiting 永久阻断 inbox 空闲退避。
- 实测（行为镜像，5 次中位）：120 token/60s 时 progress 154 次、state 121 次（每次 10,796 B，约 1.30 MB）、inbox 120 次但有效变化仅 1；总请求 407 [405–408]、总响应载荷 1,324,696 B。对照无 token 60s：总请求 115、载荷 21,704 B。隔离设计对比中 current 为 379 请求/1,332,740 B（该模型的当前策略计数与镜像略有口径差异，均显示同量级放大）。

### DEF-V14T-02（P2）sweep 等待期间 busy 会消耗整小时槽

- 文件/行号：`dsh-go/runtime/minimax-bot-host/bunny-history.mjs:425-432`，关键在 `:428` 先写 `nextSweep=now()+3600000`，`:430` 才 `await tasks()`，`:432` 复查 `busy()` 后直接 return。
- 复现：`node dsh-go/tooling/bunny-reliability/v14-transport/repro/sweep-busy-hour.mjs --product-root <root>` → 基线退出码 1。
- 期望：仅在确认本轮可执行（非 busy、策略有效、任务枚举完成）后占用小时槽；busy 或异常时释放/不提前写，下一轮可重试。
- 实测（真实模块）：竞态触发后任务在 `taskCalls` 推进后仍保留，`now += 3600000` 后再 sweep 仍存在；控制组无竞态时立即清理。

### DEF-V14T-03（P2）通知热轮询全量扫描任务运行态

- 文件/行号：`dsh-go/tooling/android-node-probe/bunny-preview.mjs:2166-2168`（每次带 `online` 布尔值的 `/notifications` 都 `await tasks.hasWakeWork()`）；`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1218-1226`（枚举可见任务并逐任务 `wakeState ?? ensureRuntime`）；原生调用节奏见 `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyPolling.kt:10-25`（初始 1000ms，活跃/变化 5000ms，空闲上限 30000ms）。
- 复现：`node dsh-go/tooling/bunny-reliability/v14-transport/repro/notification-full-scan.mjs --product-root <root>` → 基线退出码 1。
- 期望：无明确 wake/审批/到点变化时跳过全任务扫描；由服务端或维护的轻量 wake 摘要回答，不逐任务查询运行态；通知响应支持修订号未变化短路。
- 实测（真实调度器模块 + 合成 SQLite）：0/1/4/64/256 个任务时热轮询 DB 调用 1/2/5/65/257 次，冷启动 1/5/17/257/1025 次（冷启动写 0/1/4/64/256 次）；64 任务热轮询中位 0.77 ms、256 任务 2.43 ms（沙箱 Node 22.19，不代表手机）。

### OBS-V14T-01 通知协议无 revision/unchanged，始终返回完整 events

- 文件/行号：`bunny-preview.mjs:2144-2170`（返回 `{events:[...notices.values()], pending,wake}`）；`:1475` 清理 24 小时前记录、`:1484` 最多保留 256 条。
- 实测：events 0/16/64/256 对应响应 424/1,328/4,088/15,362 B；即使无变化也重复返回完整数组。
- 影响：与 DEF-V14T-03 叠加时，每 5s 活跃轮询都做任务扫描并发送当前通知快照；建议纳入主控修订号方案，但本条目单独列为协议缺口，未算作第三个最小失败脚本。

## 9. FD 通道并发（真实模块 + 主机 socketpair）

- 模块：`bot-fd-transport.mjs + bot-fd-ingress.mjs`；上限 64；5 次预热后样本。

| 并发连接 | 成功序列（5 次） | 失败序列 | 墙钟中位 [范围] ms | 子进程峰值活动连接 |
|---:|---|---|---:|---:|
| 1 | [1, 1, 1, 1, 1] | [0, 0, 0, 0, 0] | 21.6 [20.28–22.31] | 1 |
| 4 | [4, 4, 4, 4, 4] | [0, 0, 0, 0, 0] | 22.98 [22.74–23.62] | 4 |
| 8 | [8, 8, 8, 8, 8] | [0, 0, 0, 0, 0] | 26.22 [25.18–27.35] | 8 |
| 16 | [16, 16, 16, 16, 16] | [0, 0, 0, 0, 0] | 28.92 [28.11–30.56] | 16 |
| 32 | [32, 32, 32, 32, 32] | [0, 0, 0, 0, 0] | 32.92 [32.09–35.93] | 32 |
| 64 | [64, 64, 64, 64, 64] | [0, 0, 0, 0, 0] | 40.98 [39.23–58.06] | 64 |
边界：并发 65 → 成功 64/65，失败 1（ConnectionResetError）；子进程 `bot_transport_unavailable`，峰值活动连接 64。

说明：这是主机 Node 进程 socketpair 的离线并发结果，不是 Android 真机 FD 限制或耗电验证；边界行为符合入口在 accept 失败时返回 `bot_transport_unavailable`。

## 10. 隔离设计试验：修订号 / 长轮询 / 审批与游标

- 语义检查 **15/15** 通过：无变化小响应（31 B vs 274 B；通知 90 B vs 98 B）、长轮询唤醒、progress 不误唤醒 inbox、审批创建可唤醒且不丢失、unchanged 后保留快照、取消清 waiter、超时返回 unchanged 且清 waiter、权限降级保留 pending 但阻断自动授权、手动允许、取消移除、过期不授权、任务游标重连无重复无丢失、通知绝不做长轮询、通知修订号可唤醒。
- 以下对比是隔离试验的设计量化（60s，同场景同合成夹具，非产品实测）：

| 场景 | current | client_fix | revision_shortpoll | longpoll_delta |
|---|---:|---:|---:|---:|
| main_60s_no_first_token | 115 请求 / 21,689 B | 115 请求 / 21,485 B | 115 请求 / 20,570 B | 29 请求 / 12,780 B |
| token_by_token_60s | 379 请求 / 1,332,740 B | 274 请求 / 1,320,671 B | 274 请求 / 1,319,756 B | 262 请求 / 73,802 B |
| tasks_1_active_60s | 177 请求 / 76,125 B | 177 请求 / 75,921 B | 177 请求 / 75,006 B | 41 请求 / 21,748 B |
| tasks_4_active_60s | 177 请求 / 76,125 B | 177 请求 / 75,921 B | 177 请求 / 75,006 B | 41 请求 / 21,748 B |
| locked_local_file_60s | 180 请求 / 27,514 B | 180 请求 / 27,310 B | 180 请求 / 27,310 B | 180 请求 / 27,310 B |

试点结论：`longpoll_delta` 将 60s 主聊无首字请求从 115 降到 29、逐字输出从 379 降到 262 且载荷从约 1.33 MB 降到约 73.8 KB、1/4 任务从 177 降到 41；锁屏本地文件授权不因长轮询增加请求（180 左右，保持原 350ms 轮询）。

## 11. 给主控的最小可行方案与接线要求

1. **按通道维护递增 `revision`**：`progress`、`inbox`、`notifications`、`task` 分别独立；请求携带已知修订号或游标。无变化返回小型 `{revision, unchanged:true}`（通知可附轻量 `wake` 摘要），不重发完整数组。
2. **有限长轮询只用于可见主聊、收件箱与任务详情**：带 `waitMs` 与 AbortSignal/取消；超时返回 unchanged；取消、页面离开、覆盖/后台切换时清理 waiter；`/notifications` 保持原生短轮询，不做长轮询。
3. **主聊 progress 去放大**：progress 只应用增量；不得在每个 token 上调用全量 `_load` 和 inbox；状态刷新合并；inbox 空闲退避不应被 waiting 永久阻断。
4. **任务与通知**：任务请求保留 `afterSeq` 游标，空响应不丢游标；通知在无明确 wake/审批/到点变化时跳过 `hasWakeWork` 全任务扫描，或由维护的轻量摘要直接给出 wake。
5. **审批与安全不变量**：审批卡片始终由权威快照重建，不能因 `unchanged` 或重连丢失；权限降级后自动授权/执行前必须重新检查；取消与过期清空 waiter/pending 且绝不自动授权；原生授权、用户接管、后台限制、诊断脱敏与账号隔离保持不变。
6. **sweep 槽**：在确认非 busy、策略有效且任务枚举成功后再占用小时槽；busy/异常释放当前尝试，避免瞬时状态延迟整小时；保留每轮 8 个上限。
7. **接线边界**：本隔离试验未改产品代码；主控若采纳，需要同时修改 host 端点契约、Dart 客户端轮询/状态合并、原生通知调用参数（携带/解析 revision 或 wake 摘要），并由主控重新跑本报告命令与真机验证。

## 12. 剩余风险与未测项

- Flutter/Dart 未安装：无法运行 widget 测试或真实计时器路径；所有客户端轮询数字来自源码行为镜像，不能当作 Flutter 实测。
- 无 Android SDK/设备/模拟器：未构建 ARM64 APK，未验证 WebView、原生通知服务（OkHttp）、锁屏、Doze、系统唤醒、耗电、真机 FPS、后台限制。
- 行为镜像中的延迟为合成 RTT；只有真实模块的 DB 调用次数/耗时、sweep 行为和 FD socketpair 墙钟是主机实测。
- 未连接真实账号、模型、手机；所有载荷、事件、任务为合成数据；脱敏测试只确认夹具响应不含秘密字段。
- 未收到 V14 集成 SHA；收到后需在同一对话、同一工具链与夹具下复测并对比，不能把本报告外推为 V14 结论。
- 流程偏差：因 NAS 挂载 worktree 失败，本轮未建立独立 worktree；提交前将以允许目录的 staged 检查与远端 `ls-remote` 核对降低风险。

## 13. 证据与产物

- `docs/research/v14-transport/evidence/results.json`：完整脱敏结果（环境、文件摘要、逐场景/逐端点、真实模块、隔离试验、复现退出码）。
- `docs/research/v14-transport/evidence/SUMMARY.md`：自动生成的紧凑摘要。
- `docs/research/v14-transport/evidence/fd-concurrency.json`：FD 并发原始 JSON。
- `docs/research/v14-transport/README.md`：交付索引与复跑命令。
- `dsh-go/tooling/bunny-reliability/v14-transport/`：`run.mjs`、`report.py`、`lib/`、`tests/`、`isolated/`、`repro/`。
