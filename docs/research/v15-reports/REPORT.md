# V15 异步汇报、限频与投递可靠性 — V14 基线验收报告

## 0. 元信息

| 项目 | 值 |
|---|---|
| 任务 | Bunny Android V15 · MCode02 · 异步汇报、限频与投递可靠性（独立 QA） |
| 仓库 | `Wzdhehe/minimax-bot-android` |
| 本组分支 / 工作树 | `qa/v15-reports` / `/workspace/v15/reports` |
| 固定 V14 基线 | `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（`origin/fix/v14-combined`） |
| 基线树 | `c85bf86b74d37ea5595a85c67500aeea2f1d77e2`（`git rev-parse HEAD^{tree}`） |
| V15 被测 SHA | **未收到**；本轮只完成 V14 基线，收到 SHA 后在独立目录复测 |
| 官方只读参考 | `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967` |
| 官方 `report.service.ts` | 1112 行，sha256 `08625da974e5122f6395f66704b60529f92cf0f42b77be7774653707b3602049` |
| 证据生成时间 | `2026-12-29T12:42:33.982Z` |
| 工具版本 | `v15-reports/1.0.0` |
| 基线签名 | `baselineSignatureMatches=true`；`fixedSignature=RED`（基线预期红） |
| 证据 | `docs/research/v15-reports/evidence/baseline-v14/results.json`（sha256 `9ec2fc4238a6fffced45fba1e72b0b7b241431858addca16fca54d0696d7e673`）<br>`docs/research/v15-reports/evidence/baseline-v14/SUMMARY.md`（sha256 `dac44130cb15e3078c8c1ce0966ba2734c9eebc7dd95334bdb80255206ff6e8f`） |

## 1. 结论摘要

**验收计数（V14 基线，`--expect baseline` 退出码 0）：**

| 状态 | 数量 | 场景 |
|---|---:|---|
| PASS | 9 | 静态锚点、2 秒聚合、忙时 1/5/20 注入、分批与可查、隔离、claim 崩溃、模型返回/写回崩溃、确认前崩溃、关闭自动唤醒护栏 |
| FAIL | 5 | 滚动分钟三批、stopped 报告、未分组过时写入、同组过时 claimed 饥饿、auto_wake 关闭崩溃饥饿 |
| BLOCKED | 1 | 官方 `report.service.ts` 运行时执行（缺官方 TS 构建产物/node_modules，仅静态源码对照） |
| NOT_RUN | 1 | Android ARM64 `BUNNY_PREVIEW=true` 真机/打包/WebView/通知/Doze/功耗 |

**确认的产品侧缺陷（未发现 P0/P1；本报告无 P0/P1 最短复现）：

| ID | 等级 | 结论 | 基线场景 | 最短复现（基线 exit 1） |
|---|---:|---|---|---|
| DEF-V15R-01 | P2 | Preview 实际路径无滚动 60 秒最多 3 批限频；旧的 3 批逻辑在未接线辅助函数里 | `rolling-minute-three-batches` FAIL 1/3 | `repro/01-rolling-minute-no-cap.mjs` |
| DEF-V15R-02 | P2 | `stopped` 报告卡可写可查，但不进 `bunny_chief_queue`、不进模型批次、无综合回复 | `stopped-report-parity` FAIL 2/5 | `repro/02-stopped-not-reported.mjs` |
| DEF-V15R-03 | P2 | 未分组批次在模型返回前遇到同任务新轮报告，仍把旧结论写回旧报告行 | `stale-during-assess-ungrouped` FAIL 2/3 | `repro/03-stale-ungrouped-old-reply.mjs` |
| DEF-V15R-04 | P2 | 同派工组模型返回前证据变化后，旧批次 `claimed` 行永久无结论、无兜底、重启不恢复 | `stale-race-claimed-orphan` FAIL 1/4 | `repro/04-stale-group-claimed-orphan.mjs` |
| DEF-V15R-05 | P3 | 模型执行中关闭 `auto_wake` 并崩溃：重启 fallback 被 `auto_wake=1` 拦截，重新开启后旧报告永久饥饿 | `autowake-off-crash-orphan` FAIL 1/3 | `repro/05-autowake-off-crash-orphan.mjs` |

已确认可行的行为：真实 `wakeRuntime` 2 秒入口 1999ms 无模型调用、2000ms 聚合为一批；主聊 `current=true` 忙时 30 秒内 0 次模型调用且主聊回合未被打断，报告卡忙时仍可查，空闲后约 500ms 内独立投递；同派工组 1/5/20 条各成 `[1]/[5]/[20]` 一批，未分组 20 条按 `[5,5,5,5]`；跨主聊、跨项目、定时来源和独立数据库（账号隔离代理）隔离成立；claim、模型返回、写回、确认前四种终止路径的去重/恢复符合预期；用户关闭自动唤醒时不调用模型、清退未领取队列、重新开启不追溯旧报告。

## 2. 基线与范围

- 固定 V14 基线：`origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`。未更换基线；远端如有前进只记录，不合并、不变基。
- 本组只新增两个目录：`docs/research/v15-reports/` 与 `dsh-go/tooling/bunny-reliability/v15-reports/`。未修改产品源码、既有测试、其他组产物、共享 `bunny-preview.mjs`/`bunny-actions.mjs`、上游 pin、签名、构建配置、CI 或锁文件。
- 未新增常驻轮询、独立 Chromium、无关 Guest 唤醒；未使用真实账号、凭据、付费模型、手机或外部服务；未发送外部消息、未构建发布 APK。全部任务、模型回复、SQLite 与报告内容均为合成数据。
- 官方参考为本地只读固定 SHA 快照 `/workspace/v14/official-src`，未改官方树；官方结论均为固定 SHA 静态源码证据。官方运行时测试因缺少 TypeScript 构建产物/node_modules 未执行，明确记为 BLOCKED。
- 测试运行器、场景、夹具与最短复现均支持 `--root` 指向独立被测工作树；V15 收到的 SHA 将用同一夹具、不同 `--out` 目录复测，不覆盖本基线证据。

## 3. 环境与测量口径

| 项 | 值 |
|---|---|
| Node | `v22.19.0`（`node:sqlite` 为实验 API，运行时有 ExperimentalWarning，非产品失败） |
| Python | `Python 3.11.2`（仅用于结果整理/校验） |
| Git | `2.39.5` |
| OS | Linux `5.10.134-18.0.15.lifsea8.x86_64`，AMD64 沙箱，约 1 核 CPU |
| Android 工具链 | 无 Android SDK / Gradle / ARM64 设备 / 模拟器 |
| 真实账号与模型 | 无；未使用任何账号、凭据或付费模型 |
| 官方运行时 | 只有只读源码快照；无官方 `node_modules`/构建产物 |

**口径说明：**

- 场景内时间均来自本组虚拟时钟（基准 `1700000000000`，替换 `setTimeout/clearTimeout`）与虚拟定时器；报告中的 `1700000002000` 等均为**模拟时间**，不是 Android 真机时间或真实墙钟。
- 本次完整采集墙钟 `82702ms` 仅为 Node 宿主执行耗时；各场景 `wallMs` 不用于推断设备性能。
- 崩溃通过夹具在 SQLite 调用边界抛出模拟死亡异常或 `abandon()` 断开数据库实现，不是原生 `SIGKILL`/进程冻结；不测真实 fsync、Doze、省电或后台限制。
- 加载的是被测工作树的真实产品模块（`bunny-chief-wake.mjs`、`bunny-wake-runtime.mjs`、`bunny-chief-delivery.mjs`、`bunny-chief-evidence.mjs`、`bunny-chief-policy.mjs`、`bunny-task-reports.mjs`、`bunny-workbench.mjs`、`bunny-schedules.mjs`）；`bunny-preview.mjs` 因整包导入依赖沙箱缺失的 `re2js` 构建产物，改用静态锚点核对其实际接线（`Preview 不启动 createReportWake`、`wakes.request('reports',2000)` 等）。这是沙箱加载限制，不记为产品缺陷。
- 官方运行时为 BLOCKED，Android 真机为 NOT_RUN；两者均不计入 PASS。

## 4. 可复制命令

在本基线工作树 `/workspace/v15/reports`（或换成 V15 被测工作树）执行：

```bash
# 1) 冒烟（可选，验证产品模块与夹具可加载）
node dsh-go/tooling/bunny-reliability/v15-reports/tests/smoke.mjs --root /workspace/v15/reports

# 2) 基线完整采集（本次已执行；期望签名退出码 0）
node dsh-go/tooling/bunny-reliability/v15-reports/run.mjs \
  --root /workspace/v15/reports \
  --label baseline-v14 \
  --expect baseline

# 3) 单独跑最短复现（基线每个都应 exit 1）
for f in dsh-go/tooling/bunny-reliability/v15-reports/repro/*.mjs; do
  node "$f" --root /workspace/v15/reports
  echo "$f exit=$?"
done

# 4) V15 收到被测 SHA 后，同一夹具、不同证据目录复测
node dsh-go/tooling/bunny-reliability/v15-reports/run.mjs \
  --root /path/to/v15-worktree \
  --label v15-<short-sha> \
  --out docs/research/v15-reports/evidence/v15-<short-sha> \
  --expect fixed

# 5) 静态/官方默认路径可用 --official 指定只读官方快照（缺省 /workspace/v14/official-src）
# node .../run.mjs --root ... --official /path/to/official-src ...
```

默认 `--official` 为 `/workspace/v14/official-src`；换机器时可显式传 `--official <固定 SHA 的只读官方树>`。运行器只读取 `--root` 工作树与本地官方快照，不访问付费模型或外部服务。

## 5. 官方对照与 Preview 实际接线

**性质区分：** 下表“官方”列是固定 SHA 的静态源码证据；“本仓实际”是 V14 Android Preview 路径或真实产品模块的实测/静态锚点；“判定”按本任务验收要求，不把官方证据当作给移动端放宽权限的依据。

| 检查点 | 官方固定 SHA 证据 | 本仓 V14 实际 | 判定 / 性质 |
|---|---|---|---|
| 报告状态集合 | `report.service.ts:110-114`：`REPORTED_ROUND_STATES` 含 `completed`、`failed`、`stopped` | 报告投递支持 `stopped`（`bunny-task-reports.mjs:21-27,334`），Flutter 状态标签/图标含 `stopped`（`bunny_tasks.dart:635-670`）；但 `bunny-chief-wake.mjs:15-17` 队列表触发器只含 `completed`、`failed` | **FAIL DEF-V15R-02**；官方实证 + Android 适配不一致 |
| 2 秒聚合 | `report.service.ts:848-862` `schedule()` 最小延迟 2000ms | `bunny-preview.mjs:1726` `requestWake:()=>wakes.request('reports',2000)`；`bunny-wake-runtime.mjs:18-22,36-51`；真实模块实测 1999ms 无调用、2000ms 仅 1 批 | **PASS**（2 秒聚合成立） |
| 滚动 60 秒最多 3 批 | `report.service.ts:851-855` 清理 60 秒前 deliveries，`deliveries.length>=3` 时延迟 `Math.max(2000,nextAvailable)` | `bunny-preview.mjs:1726` 每次固定请求 2 秒；旧辅助 `createReportWake` 的 `starts.length>=3`（`bunny-task-reports.mjs:511-532`）未被 Preview 调用，`bunny-preview.mjs` 中 `createReportWake` 引用数为 0，`docs/HANDOFF.md:506` 亦说明不启动 | **FAIL DEF-V15R-01**；官方实证 + 本仓实际入口缺失 |
| 主聊忙时不抢占 | `report.service.ts:896`：`targetSession.status==='started'` 时 return，保持批次 | `bunny-preview.mjs:1023` busy 表达式与 `:1028` handler；`bunny-wake-runtime.mjs:41-42` 忙时延后 500ms；`:1770` ready 门控。实测 30s 忙时 0 次模型调用、57 次既有延迟重试、主聊标志仍为忙 | **PASS**（不抢占、空闲后独立投递） |
| 过时报告丢弃/审计 | `report.service.ts:949-960` 调 `supersededByNewerTurn` 丢弃；`:970-987` 记录 `task.report_dropped` | `bunny-chief-wake.mjs:134` 的 `valid()` 对未分组跳过 `unchanged()`；同组 invalid 返回后 `:253-256` 未置 `stale`/未兜底，claim 已提交（`:87-91`） | **FAIL DEF-V15R-03 / 04**；官方实证 + 本仓实际缺失 |
| 崩溃/重启恢复 | `report.service.ts:225` `ready()`；官方代码仅静态只读 | `bunny-chief-wake.mjs:58-64` prepared 复位、executing 写中断兜底；`bunny-chief-delivery.mjs` 日志；实测 claim/模型/写回/确认前终止均通过 | **PASS**（本仓实现通过；官方运行时未执行，不能称官方实测） |
| 停止事件 UI 适配 | 官方状态集合含 stopped | Flutter `bunnyTaskStateLabel/Icon` 已支持 `stopped`，报告卡可按 reportKey 展示；但运行时队列不触发 | Android UI 适配存在，**运行时缺口 DEF-V15R-02** |
| 官方运行时执行 | 仅本地只读快照 | 缺官方 TypeScript 构建产物与 `node_modules`，未启动 | **BLOCKED**；所有官方结论为静态源码证据 |

## 6. 场景结果与关键证据

**结果表（最终 `--expect baseline` 运行）：**

| 场景 | 状态 | 检查通过/总数 | wallMs（宿主） | 关键结论 |
|---|---|---:|---:|---|
| `static-entry-official` | PASS | 17/17 | 24 | Preview 锚点 11 项齐全，`createReportWake` 0 引用，官方锚点匹配固定 SHA |
| `aggregate-2s-real-entry` | PASS | 8/8 | 1841 | 1999ms 0 调用，2000ms 单批含 t1/t2，卡片/回复可查已确认 |
| `rolling-minute-three-batches` | FAIL | 1/3 | 2936 | 60 秒窗口 5 批；第 4 批 +6003ms 未等待 |
| `busy-main-injection-1-5-20` | PASS | 24/24 | 10959 | 1/5/20 忙时 0 调用、卡片可查；空闲后 500ms 首批；1/4/15 条分批；stopped 未综合（DEF-02） |
| `batch-sizes-and-queryable` | PASS | 20/20 | 22618 | 分组 [1]/[5]/[20]；未分组 20 → [5,5,5,5]；结果可查 |
| `stopped-report-parity` | FAIL | 2/5 | 1793 | stopped 卡片已投递/已注释、无队列行、不在模型批次、无回复 |
| `isolation-main-project-cron-account` | PASS | 8/8 | 10779 | 同库双主聊、独立库账号代理、项目、定时来源均隔离 |
| `crash-at-claim` | PASS | 2/2 | 1916 | prepared 复位，重启仅 1 次模型调用，去重完成 |
| `crash-at-model-return-and-writeback` | PASS | 5/5 | 3881 | executing 恢复不重放付费调用，写中断兜底，不持久化未提交回复 |
| `crash-before-ack` | PASS | 2/2 | 2175 | 同一 messageId 补发一次，第三次重启无重复 |
| `stale-during-assess-ungrouped` | FAIL | 2/3 | 1994 | 旧批次写入 STALE-OLD-REPLY；新轮后处理为 FRESH-NEW-REPLY |
| `stale-race-claimed-orphan` | FAIL | 1/4 | 2849 | 旧两行 claimed 永久无回复、无兜底、重启不恢复 |
| `autowake-off-crash-orphan` | FAIL | 1/3 | 1920 | 关闭自动唤醒重启后 claimed 行永久饥饿，重新开启仍 0 调用 |
| `auto-wake-disabled-guard` | PASS | 2/2 | 2279 | 关闭时不调用、清退未领取队列；重新开启不追溯，仅处理新报告 |
| `official-runtime-execution` | BLOCKED | 0/0 | 0 | 官方运行时未执行 |
| `android-arm64-device` | NOT_RUN | 0/0 | 0 | 无 SDK/Gradle/设备，未构建未真机 |

### 6.1 2 秒聚合真实入口（PASS）

证据文件：`evidence/baseline-v14/results.json` → `aggregate-2s-real-entry`。

- 模拟时间线：`t=1700000000000` 投递 t1（completed）；`t=1700000001200` 投递 t2（failed）；推进到 `t=1700000001999` 时模型调用数 0、待触发定时器 1；推进 1ms 到 `t=1700000002000` 产生 1 次模型调用，批次含 `t1`、`t2` 两个 id，结果在 `t=1700000002000` 写入。
- 两张报告卡在批次前/后均可查：`deliveredAtMs=1700000000000`、`messageRows=1`、`annotated=true`；两行共享同一 `batchReply`；两行 `modelDelivered=true`。
- 对应实现：`bunny-preview.mjs:1726`、`bunny-wake-runtime.mjs:18-22,36-51`、`bunny-chief-wake.mjs:31-34,67-71,84-85,244-249`。晚 1200ms 到达的 t2 未被窗口延长到 2400ms。

### 6.2 主聊忙时注入 1/5/20（PASS；stopped 观察见 DEF-02）

每个子例均在 `current=true` 下注入事件并保持忙 30000ms（模拟时间），随后置空闲并推进 8000ms。

| n | 注入状态序列 | 忙时模型调用 | 忙时定时器 fire | 空闲首批延迟 | 模型批次大小 | 卡片可查 | 合格事件各覆盖一次 | stopped 被综合 |
|---:|---|---:|---:|---:|---|---:|---|---|
| 1 | completed | 0 | 57 | 500ms | `[1]` | 是 | 是（1/1） | 无 stopped |
| 5 | completed, failed, stopped, completed, failed | 0 | 57 | 500ms | `[4]` | 是 | 是（4/4） | 否（1 条被跳过） |
| 20 | 8 completed + 7 failed + 5 stopped | 0 | 57 | 500ms | `[5,5,5]` | 是 | 是（15/15） | 否（5 条被跳过） |

- 忙时主聊标志保持 true，30 秒内模型调用为 0，未被抢占；报告卡在忙时已写入消息行并注释，可查。
- 空闲后首个模型调用延迟 500ms，与 `bunny-wake-runtime.mjs:41-42` 的忙时延后 500ms 后到点重试一致；57 次 fire 是既有 wakeRuntime 在 30 秒内的重试节奏，不是本组新增轮询。
- 合格事件（completed/failed）在空闲后各覆盖一次，无重复；未分组单批最多 5 条。stopped 报告卡存在但不进模型批次，是 DEF-V15R-02 的同一根因，在基线签名中按现状记为失败而非通过。

### 6.3 分批边界与结果可查（PASS）

| 子例 | 派工分组 | 预期批次数 | 实测批次大小 | 卡片/消息/注释 | 批次回复可查 | modelDelivered | 回复仅在批次最后 key |
|---|---:|---:|---|---|---|---|---|
| grouped 1 | 是 | 1 | `[1]` | 全部通过 | 是 | 是 | 是（该 key 即最后 key） |
| grouped 5 | 是 | 1 | `[5]` | 全部通过 | 是 | 是 | 是（最后 key 有，其余成员无自有 reply） |
| grouped 20 | 是 | 1 | `[20]` | 全部通过 | 是 | 是 | 是（同上） |
| ungrouped 20 | 否 | 4 | `[5,5,5,5]` | 全部通过 | 是 | 是 | 是（每批最后 key） |

- 产品语义：`bunny-chief-wake.mjs:86` 用批次最后成员 key 作为 `batch` 键，`:246` 仅对 `key=? AND batch=?`（即最后 key 行）保存 reply；所有成员行通过 `queue.batch` 指向该批，`reportView().batchReply` 可取到同一批次结论。
- 同组派工 1 条时也经过 `track` = 单独批次；未分组 20 条受 `slice(0,group?20:5)` 限制（`bunny-chief-wake.mjs:84-85`），形成 4 个 5 条批次。
- 报告卡消息均含合成任务文本且去重后每卡 1 条消息行、1 条 preview_messages 注释；`model_delivered` 完成标记为 true。

### 6.4 stopped 报告（FAIL DEF-V15R-02）

- 实测：`stop-1` 报告卡 `deliveredAtMs=1700000000000`、`textLength=90`、`messageRows=1`、`annotated=true`；`bunny_chief_queue` 中该 reportKey 无行（`queue=null`），模型批次只包含 `done-1`，`batchReply=null`、`chiefReply=null`、`modelDelivered=false`。
- 本仓自身已把 `stopped` 列入可投递终态（`bunny-task-reports.mjs:21-27,334`），Flutter 也已支持 `stopped` 标签/图标（`bunny_tasks.dart:635-670`）；缺口在队列表触发器和后续批次，不在报告卡生成。

### 6.5 隔离（PASS）

- **同库双主聊**：`main-A`/与 `main-B` 共用同一 SQLite 文件。A 投递 `same-session` 后推进 2000ms：A 仅处理自己的 `reportKey` 一次；B 的模型调用 0，B 归属队列行为空；B 投递 `same-session-b` 后只处理自己的 key；A 不处理 B 的报告；两行各自保存本主聊回复。证据：`sameDbTwoMains`（`callsA1=[["tr_1aa2..."]]`、`callsB1=[]`、`bOwnedBefore=[]`、`aOwned/bOwned` 各 1 行）。
- **账号隔离代理**：两个独立 DB 文件使用相同 session 名与 dedupeKey，生成相同算法形式的 reportKey，但各自回复仅来自本库主聊（`reply-main-account-1:shared-name` / `reply-main-account-2:shared-name`），各 1 条消息行，无跨库串写。注意：这是 SQLite 独立库级别的代理验证；真实 MiniMax 账号切换、原生 Keystore/存储隔离未在沙箱验证。
- **项目隔离**：`proj-1` 与 `proj-2` 报告不混批；第一批仅 `p1a`；共享 `dispatch='shared-dispatch'` 跨项目不合并（`callAfterGroup1[0].length===1`）；所有事件最终覆盖且批次内项目单一。
- **定时来源隔离**：真实 `createSchedules` 的 `bindSession/completeSession/runForReport`；两 cron run 与普通任务形成 3 个单独批次（大小全为 1），普通任务 `scheduledFor` 缺失，cron 任务分别带 `1700000015000`/`1700000016000`；`runForReport` 分别映射到 `cron-run-1`/`cron-run-2`，普通任务为 null；回复分别为 `regular-summary`/`cron-summary-cron-task-1`/`cron-summary-cron-task-2`。对应 `bunny-schedules.mjs:577-591`。

### 6.6 崩溃、去重与过时结果

**（a）claim 提交后终止（PASS，`crash-at-claim`）**

- 终止时快照：queue 1 行 `claimed=1700000002000, reply=null`；journal 1 条 `proof=prepared`；模型调用 0。
- 重启恢复：queue `claimed=null, batch=null, reply=null`，journal 清空；推进 2000ms 后恰有 1 次模型调用（`t=1700000004000`），报告 `batchReply="综合结论：claim-task:completed"`、`modelDelivered=true`、`messageRows=1`。无付费重放。

**（b）模型返回/写回前终止（PASS，`crash-at-model-return-and-writeback`）**

- 模型执行中终止：journal `proof=executing`，两行 claimed、reply null，模型调用 1；重启后 `secondCalls=0`（不重放），写回兜底 `"已收到 2 份任务报告，完成 1 项，失败 1 项。综合核验中断，尚无最终结论。请查看原报告或重新核验。"`，`modelDelivered=false`，消息行 2。
- 写回 UPDATE 前终止：journal `executing`，queue reply null；重启后 0 次模型调用，写回中断兜底文本，临时回复 `WRITEBACK-REPLY-MUST-NOT-PERSIST` 未进入队列回复或报告视图，消息行 1。

**（c）报告消息写入后、确认前终止（PASS，`crash-before-ack`）**

- 终止时：`deliver` 抛 `bunny_task_unavailable`；`bunny_task_reports.delivered_at_ms=null`、queue 0 行、消息行 1（同一 messageId 已落消息表）、preview_messages 注释 0。
- 重启：`flushPending` 重发同一 messageId（`postAttempts=1`），补注释与 `delivered_at_ms>0`；队列 1 行；推进 2000ms 后恰 1 次模型调用、1 次投递、`modelDelivered=true`。
- 第三次重启：`thirdCalls=0`、消息行仍 1、回复与第二次一致，无重复消息/重复付费调用。

**（d）过时结果与饥饿（FAIL DEF-03/04/05）**

- **未分组**（DEF-03）：`t=1700000002000` 首批 assess 开始（含 `t1` round-1）；同刻 `t2`（`t1` round-2）投递；放行栅栏后 `t=1700000002001` 首批结果写入旧行 `STALE-OLD-REPLY`；后续 `t=1700000004001` 新轮写入 `FRESH-NEW-REPLY`。期望旧批次被过时判定丢弃/审计，不写旧结论；实测旧结论已持久化。
- **同组**（DEF-04）：`g1`、`g2` 同 dispatch 进入首批；`g2` 新轮 `r3` 到达后放行；旧两行 `r1/r2` `claimed=1700000002000, reply=null`、`batchReply=null`、journal 空；重启并推进 4000ms 后两行仍为 claimed/无回复（重启模型调用 0）；新 `r3` 正常 `claimed=1700000004001, reply=FRESH-GROUP-REPLY`。期望旧批次清理/重排或明确兜底；实测永久无结论。
- **auto_wake 关闭 + 崩溃**（DEF-05）：首个模型调用进行中（1 次）模拟终止，并在重启前将 DB `auto_wake=0`；重启恢复后队列 1 行 `claimed=1700000002000, reply=null`、journal 空、`autoWake=false`；调用 `setAutoWake(true)` 并推进 5000ms 后仍 `calls=0`、queue claimed 无回复、`batchReply=null`。期望恢复时写中断兜底/显式丢弃或重开自动唤醒后可重排；实测永久饥饿。

### 6.7 自动唤醒关闭护栏（PASS）

- 投递 3 条旧报告后 `setAutoWake(false)`：推进 5 秒，模型调用 0、队列清空（`bunny-chief-wake.mjs:21-22` 的 disable 触发器删除未领取行），3 张报告卡仍可查。
- 再 `setAutoWake(true)` 并推进 5 秒：旧报告无追溯模型调用（0）；投递新报告 `new-1` 后 2000ms 恰 1 次调用、批次仅 `new-1`、回复 `综合结论：new-1:completed`。
- 结论：关闭时不付费、不追溯旧报告符合用户明确禁用要求；但已 `claimed` 的在途行在 auto_wake=0 恢复时不兜底，是 DEF-V15R-05 的边界场景。

## 7. 缺陷详情与最短复现

> 下面 5 个复现脚本均在基线树 exit 1；V15 修复后同一脚本应 exit 0（`--expect fixed` 会校验）。脚本只使用合成数据与本地库，不访问外部服务。

### DEF-V15R-01（P2）滚动 60 秒最多 3 批未在 Preview 实际入口生效

- **文件行号**：官方 `report.service.ts:848-862`；本仓 `bunny-preview.mjs:1726`、`bunny-wake-runtime.mjs:18-22,36-51,41-42`、`bunny-chief-wake.mjs:67-71`；旧辅助 `bunny-task-reports.mjs:511-532`、`docs/HANDOFF.md:506`。
- **期望**：任一滚动 60 秒窗口内模型批次 ≤3；第 4 批至少等待首个批次满 60 秒（或官方等价延迟策略）。
- **实测**：5 次投递每次间隔 2 秒，调用时刻 `[1700000002000, 1700000004001, 1700000006002, 1700000008003, 1700000010004]`，60 秒窗口内 5 批；第 4 批距首批仅 6003ms。
- **复现**：
  ```bash
  node dsh-go/tooling/bunny-reliability/v15-reports/repro/01-rolling-minute-no-cap.mjs --root /workspace/v15/reports
  ```
  基线诊断：`REPRO rolling-minute: batchesWithin60s=5 totalBatches=5 ... expectedMax=3 DEFECT_REPRODUCED`（exit 1）。
- **影响**：空闲时连续报告可每 2 秒触发一次付费模型综合，偏离官方限频与 V15 验收要求，增加费用/电量/主聊插入频率；不抢占正在生成的主聊回合（忙时门控通过）。未发现数据丢失或权限绕过，定级 P2。

### DEF-V15R-02（P2）stopped 报告不进入 chief 队列与综合

- **文件行号**：官方 `report.service.ts:110-114`；本仓 `bunny-chief-wake.mjs:15-17,31-34`；`bunny-task-reports.mjs:21-27,334`；`bunny_tasks.dart:635-670`。
- **期望**：`stopped` 终态报告与 completed/failed 一样进入异步汇报批次，结果/中断兜底可查；报告卡继续可查。
- **实测**：卡片 `deliveredAtMs=1700000000000`、`messageRows=1`、`annotated=true`；队列无行、模型调用不含 `stop-1`、无 `batchReply`、`modelDelivered=false`；同场景 completed 报告正常入队并获回复。
- **复现**：
  ```bash
  node dsh-go/tooling/bunny-reliability/v15-reports/repro/02-stopped-not-reported.mjs --root /workspace/v15/reports
  ```
  基线诊断：`REPRO stopped-report: cardQueryable=true queueRow=false inModelBatch=false batchReply=null completedReply=true DEFECT_REPRODUCED`（exit 1）。
- **影响**：用户主动停止任务后，主聊只出现报告卡，Bunny 不会收到/综合停止原因与结果，与官方状态集合和本仓已支持的 stopped 报告类型不一致；定级 P2。

### DEF-V15R-03（P2）未分组批次在模型返回前过时仍写入旧结论

- **文件行号**：官方 `report.service.ts:949-960,970-987`；本仓 `bunny-chief-wake.mjs:134,244-249`（`valid()` 中 `!group || unchanged()`，未分组跳过快照是否变化检查；无 `supersededByNewerTurn` 等价逻辑）。
- **期望**：同任务在新轮报告到达后，旧批次不得把旧结论写入可查询/可展示状态；应丢弃并留下审计或明确状态。
- **实测**：首批 `t=1700000002000` 开始；新轮报告同刻投递；放行后 `t=1700000002001` 旧行 `reply=STALE-OLD-REPLY`；新轮 `t=1700000004001` `reply=FRESH-NEW-REPLY`。旧结论已持久化且会经消息 hydrate 显示。
- **复现**：
  ```bash
  node dsh-go/tooling/bunny-reliability/v15-reports/repro/03-stale-ungrouped-old-reply.mjs --root /workspace/v15/reports
  ```
  基线诊断：`REPRO stale-ungrouped: firstBatchStarted=true oldReply="STALE-OLD-REPLY" newReply="FRESH-NEW-REPLY" DEFECT_REPRODUCED`（exit 1）。
- **影响**：同一任务旧轮结论可能被当成最新结果展示/引用；新轮仍能处理，故不是完全阻断，定级 P2。

### DEF-V15R-04（P2）同派工组过时后 claimed 永久孤儿

- **文件行号**：`bunny-chief-wake.mjs:87-91`（claim 先提交）、`:133-151`（`valid()` 因 `unchanged()` 失败直接 return）、`:253-256`（finally 仅在 `signal.aborted || stale` 时 `interrupted()`，未置 stale 且 `journal.finish` 删除 executing 证据）；`bunny-chief-delivery.mjs:1-30`。
- **期望**：证据变化使批次失效后，旧批次不应留下 claimed 无结论行；至少应兜底中断/释放领取或明确丢弃，重启不能永久遗留。
- **实测**：`r1`、`r2` 两行 `claimed=1700000002000, reply=null`，`batchReply=null`，journal 空；关闭并重启推进 4000ms 后仍完全相同；新轮 `r3` 单独获得 `FRESH-GROUP-REPLY`（`claimed=1700000004001`）。
- **复现**：
  ```bash
  node dsh-go/tooling/bunny-reliability/v15-reports/repro/04-stale-group-claimed-orphan.mjs --root /workspace/v15/reports
  ```
  基线诊断：`REPRO stale-group-orphan: orphanBeforeRestart=true orphanAfterRestart=true ... DEFECT_REPRODUCED`（exit 1）。
- **影响**：同组报告的旧批结论永久缺失且无法通过重启恢复，属于投递饥饿/不可查；需要新证据变化才能掩盖旧行，定级 P2。

### DEF-V15R-05（P3）auto_wake 关闭期间崩溃恢复永久饥饿

- **文件行号**：`bunny-chief-wake.mjs:46-54`（fallback UPDATE 带 `auto_wake=1` 条件）、`:58-64`（executing 走 `interrupted()` 后仍 `journal.finish`）、`:21-22`（关闭时只删未领取行）、`:39-41`（queued 只查 claimed IS NULL）。
- **期望**：恢复时若 auto_wake=0 可选择不写兜底，但重新开启后应释放/重排该行或显式标记丢弃，不能留在 claimed 永久无结论；关闭期间仍应尊重不调用模型。
- **实测**：崩溃前模型调用 1 次；重启时 DB `auto_wake=0`，恢复后队列仍 1 行 `claimed=1700000002000, reply=null`、journal 空；`setAutoWake(true)` 后推进 5000ms 仍 `calls=0`、`batchReply=null`、queue claimed。
- **复现**：
  ```bash
  node dsh-go/tooling/bunny-reliability/v15-reports/repro/05-autowake-off-crash-orphan.mjs --root /workspace/v15/reports
  ```
  基线诊断：`REPRO autowake-off-crash: modelStartedBeforeCrash=true recoveryQueue=[{"claimed":1700000002000,"reply":null}] recoveryJournal=0 afterReenable={"queue":{"claimed":1700000002000,"reply":null},"batchReply":null,"calls":0} DEFECT_REPRODUCED`（exit 1）。
- **影响**：需用户在模型执行中关闭自动唤醒并发生进程终止的组合边界；一旦发生，报告永久无综合结论且重新开启不恢复，定级 P3。

## 8. 风险、限制与主控接线点

### 8.1 主控（Flutter 主聊/任务详情/底部布局/未读/跨组整合）接线点

1. **批次结论与报告卡显示（需主控确认语义）**
   - 后端：`bunny-chief-wake.mjs:86,246` 只把综合回复保存到批次最后成员 key 的行；其他成员行的 `chiefWake.reply(reportKey)` 为 null，但可通过 `batch` 指针查询批次回复（本组 `reportView().batchReply` 已验证所有成员可查到同一结论）。
   - 主聊 hydrate：`bunny-preview.mjs:1086-1092` 目前只写 `chiefReply: chiefWake.reply(reportKey) ?? undefined`；Flutter `bunny_home.dart:3089-3124` 仅当 `row['chiefReply']` 非空才展示综合 Markdown。因此在多成员批次（如分组 5/20、未分组 5 条批）中，**同一批只有最后一张报告卡会显示综合结论**。这是静态接线风险，未在 Flutter/真机执行；主控需决定：要么由后端在 hydrate 提供可选的批次键/批次回复供所有卡片共享，要么明确以末卡为批次代表并调整未读/通知计数；若新增字段必须可选且旧宿主可回退。
   - 不要把“非末卡无 chiefReply”当成一直待综合：`bunny_task_reports.model_delivered=1` 与队列 `batch` 已表明该批已完成。

2. **未读/收件箱刷新**
   - 后端 `bunny-preview.mjs:1943-1947` 的 `taskInbox()` 返回 `reports: {...taskReports.stats(), replies: chiefWake.revision()}`；Flutter `bunny_home.dart:1477-1506` 用 `total:latestAtMs:replies` 签名变化触发 `_load`。
   - V15 若修复 stopped 入队或 stale/中断显式状态，需保证 `stats()/revision()` 或新增可选字段仍能触发一次刷新；主控侧不要只监听 `replies`，因为停止/丢弃/中断可能没有模型 reply。现有 `task_inbox` 4 秒轮询与退避（`bunny_home.dart:1449-1515`）足够复用，**不要新增常驻轮询**。
   - Flutter 已支持 `stopped` 状态标签与图标（`bunny_tasks.dart:635-670`），报告卡 `BunnyTaskReportCard`（`bunny_task_controls.dart:629-685`）按 `reportKey` 键控；若 V15 增加“已丢弃/中断”等可选展示态，请为旧宿主保留回退文案/颜色，避免未知状态崩溃。

3. **任务详情与报告卡跳转**
   - 报告消息行 `local_runtime_message_rows` + `preview_messages` 的 `reportKey` 仍是稳定锚点；任务详情跳转使用 `taskReport.taskId` 与 `#bunny/task/<id>`。V15 不应改变既有 reportKey 生成规则或 required 字段，仅可追加可选字段（例如批次键、丢弃状态、中断原因），旧宿主忽略即可。
   - 用户明确禁用/人工接管：继续保留 `auto_wake` 开关、关闭时不调用模型和原生权限/敏感信息保护；模型文本、报告文本、网页或关键词都不能作为授权，报告卡文本仍按不可信数据处理（与现有 `docs/HANDOFF.md:764-765` 声明一致）。

4. **共享层改动边界（供 V15/A/B/C 组参考，本组未修改任何产品文件）**
   - 建议限频/过时状态优先放在独立调度模块或 `bunny-chief-wake.mjs` 的唤醒决策内，`bunny-preview.mjs` 只保留必要的最小接线：`createChiefWake({requestWake, ready, markDelivered, onResult, ...})` 与 `wakes.request('reports', delay)`；若需要从 chiefWake 返回下次延迟，建议可选回调，缺省回退 2000ms，旧宿主不受影响。
   - 依赖符号：`bunny-chief-wake.mjs` 的 `bunny_chief_queue/key,batch,claimed,reply`、`reportGroups`（`bunny-chief-evidence.mjs`）、`deliveryJournal`（`bunny-chief-delivery.mjs`）、`bunny-schedules.mjs` 的 `runForReport`（`:577-591`）、`bunny-task-reports.mjs` 的 `markModelDelivered/flushPending`。
   - 不改变上游 pin、签名、构建配置、生产 CI 或锁文件；不新增独立 Chromium、无关 Guest 唤醒或常驻轮询。
   - 跨会话事件必须保留账号/主聊/会话/轮次/reportKey 归属；本组同库双主聊和定时来源测试已证明现有 `main_session_id` 与 cron reportKey 关联有效，V15 修复不得引入跨主聊或跨 cron 串线。

### 8.2 验收缺口与剩余风险

- **官方运行时 BLOCKED**：沙箱仅有官方只读源码快照，缺官方 TypeScript 构建产物/`node_modules`，未能运行官方 `report.service.ts` 测试或服务；所有“官方”结论均为固定 SHA 静态源码证据。不能把本报告表述为官方运行时实测。
- **Android 真机/打包 NOT_RUN**：无 Android SDK、Gradle、ARM64 设备/模拟器；未验证 APK 构建、Flutter UI、WebView、Android 原生通知、后台唤醒、Doze/省电、锁屏、功耗、FPS、真实 HTTP/Keystore/账号切换。Node 宿主与虚拟时钟结果不得当作 Android 真机结果。
- **模型与账号**：仅脚本模型与合成任务；没有真实账号、付费模型、真实外部服务、真实权限弹窗或真实用户消息；本组不发送外部消息、不构建发布 APK。
- **夹具边界**：进程终止由 SQLite 边界异常/断开模拟，不等同原生进程击杀；`node:sqlite` 为实验 API；未测真实磁盘 fsync/长时间 soak/内存/FD 曲线；报告中的时间为模拟时间与宿主墙钟，不用于声称设备性能。
- **Flutter 侧未执行测试**：主控相关显示/未读/批次卡片共享结论仅做源码静态定位，未在本沙箱运行 Flutter 测试，需主控接入 V15 后在 Flutter/真机验证。
- **基线未收到 V15 SHA**：本报告不包含 V15 修复后结果；收到后使用同一夹具与同一 `--root` 方式在独立证据目录复测。

## 9. 交付文件与 V15 复测标准

**新增文件（仅两个允许目录）：**

- `docs/research/v15-reports/REPORT.md`（本报告）、`README.md`
- `docs/research/v15-reports/evidence/baseline-v14/results.json`、`SUMMARY.md`
- `dsh-go/tooling/bunny-reliability/v15-reports/run.mjs`
- `dsh-go/tooling/bunny-reliability/v15-reports/lib/{source,virtual-clock,checks,fixture}.mjs`
- `dsh-go/tooling/bunny-reliability/v15-reports/scenarios/{static,aggregation,busy-batch,isolation,crash,stale,environment,index}.mjs`
- `dsh-go/tooling/bunny-reliability/v15-reports/repro/01…05-*.mjs`（5 个最短复现）
- `dsh-go/tooling/bunny-reliability/v15-reports/tests/smoke.mjs`

**V15 复测通过条件（`--expect fixed` 退出码 0）：**

1. `rolling-minute-three-batches` 变为 PASS：滚动 60 秒窗口内 ≤3 批，第 4 批等待窗口，且延迟批次最终都有结论；`01-rolling-minute-no-cap.mjs` exit 0。
2. `stopped-report-parity` 变为 PASS：stopped 卡片可查且入队、进入模型批次、有综合/中断兜底；`02-stopped-not-reported.mjs` exit 0。
3. `stale-during-assess-ungrouped` 变为 PASS：旧批次不写旧结论，新轮正常处理；`03-stale-ungrouped-old-reply.mjs` exit 0。
4. `stale-race-claimed-orphan` 变为 PASS：旧组无 claimed 孤儿、重启仍无孤儿、新轮有回复；`04-stale-group-claimed-orphan.mjs` exit 0。
5. `autowake-off-crash-orphan` 变为 PASS：关闭自动唤醒期间不调用模型，恢复/重新开启后不再永久遗留 claimed 无回复行（明确丢弃或可查询兜底均可）；`05-autowake-off-crash-orphan.mjs` exit 0。
6. 所有既有 PASS 护栏回退（2 秒聚合、忙时 1/5/20、分批边界、隔离、三类崩溃去重、自动唤醒禁用护栏）保持 PASS。
7. 官方运行时与 Android 真机如环境仍未提供，继续如实记为 BLOCKED / NOT_RUN，不计入 PASS；证据写入独立 `--out` 目录，并在报告中记录 V15 被测 SHA、提交/树哈希与差异。
