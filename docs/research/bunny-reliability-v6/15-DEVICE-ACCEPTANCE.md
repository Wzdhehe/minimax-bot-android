# 15 · 真机 / 构建 / 设备验收清单（本轮未执行，UNKNOWN / BLOCKED）

- 本轮环境缺 Flutter/Dart/JDK/Kotlin/Gradle/adb，且任务约束**禁止连接手机**。因此本文件是**下一阶段（有设备/工具链时）必须执行的手动+脚本化验收清单**，不声称任何一项已通过。
- 证据采集建议：每一步保留 `adb logcat`、`dumpsys`、DevTools/Profiler 截图、诊断导出 JSON（脱敏）。
- 通过标准默认写“预期”；执行者在清单中记录实际结果与证据路径。

## A. 构建与启动

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| A1 | Debug 构建 | `flutter build apk --debug`（Bunny Debug Preview 渠道） | 成功；记录 APK 大小 | BLOCKED（无 Flutter/JDK） |
| A2 | 前台服务启动 | 冷启动应用 → 打开 Bunny | `BotRuntimeService` 进入前台（API 34+ 使用 `SPECIAL_USE` 类型），通知渠道存在 | UNKNOWN |
| A3 | 运行时进程 | 观察 `ps -A` / `dumpsys activity services` | 主 Node 运行时与 `IsolatedBotService`（独立 UID）存在；无多余僵尸进程 | UNKNOWN |
| A4 | WakeLock 释放 | 停止运行时 → `dumpsys power` | 无 `dsh-app:runtime` WakeLock 残留 | UNKNOWN |
| A5 | 通知通道 | `dumpsys notification` | 固定通道 ID，无旧通道累积；无重复 unknown 通知 | UNKNOWN |

## B. 聊天、滚动与内存（V6-A 动态验证）

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| B1 | 长历史首屏 | 导入/生成 1 万–10 万条历史后打开会话 | 首屏渲染 < 1 s（设备基线按现有 QA 报告），无 ANR | BLOCKED / UNKNOWN |
| B2 | 快速滚动掉帧 | DevTools frame chart 记录 30 s 连续快速滚动 | 掉帧率满足 `docs/qa/bunny-v6-scrolling.md` 既有阈值；`frames` 诊断字段可读 | UNKNOWN |
| B3 | 流式草稿隔离 | 流式回复期间滚动与切页 | 仅草稿区域重建，已挂载 Markdown/缩略图复用；无整页抖动 | UNKNOWN |
| B4 | 离屏回收 | 长列表上下滚动 5 分钟 | 内存平台期（不持续上升）；离屏项释放 | UNKNOWN |
| B5 | 页面退出无泄漏 | 进入/退出 `bunny_home`、`bunny_task_detail`、`bunny_schedules`、`bunny_ask_card` 各 20 次 | 定时器/订阅/控制器全部 dispose（对应源码锚点见 `02-RESOURCE-LIFECYCLE.md` §3） | UNKNOWN |
| B6 | 30 分钟长聊 | 连续聊天/任务 30 分钟，采样 RSS/heap/帧率 | RSS 进入平台期；event loop/主线程无持续累积 | UNKNOWN |

## C. 审批与权限

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| C1 | 允许后中断 | 允许工具 → 立即杀进程 → 重启 | 审批为 `needs_review`，不自动重放工具；界面提示需复核 | UNKNOWN（Node 侧 S4-07 已过） |
| C2 | 排队过期 | 主聊占用时提交 2 个审批，等待超过 TTL | 到点排队项以 `queue_expired` 取消；未过期项正常开始 | UNKNOWN（S4-08 已过） |
| C3 | 重复提交 | 同一审批快速双击/重试 | 只接受一次；第二次得到明确失败（不执行两次） | UNKNOWN（S4-09 已过） |
| C4 | 模式切换 | `bypassPermissions` → `default` 切换后发审批 | 每轮捕获模式，旧 epoch 提交被拒且不落 claim | UNKNOWN（S4-28 已过） |
| C5 | 迟到审批 | 超过 TTL 后提交 | 拒绝并标 `expired`，无执行 | UNKNOWN（S4-10 已过） |

## D. 任务调度 / Worker / 报告

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| D1 | 派工→引导→中断→恢复→完成 | 主聊创建任务 → 追加引导 → 停止 → 从历史恢复 → 完成 | 不重复派工；状态与版本推进正确 | UNKNOWN（Node 侧 S1/soak track C 已过） |
| D2 | 进程死亡后任务恢复 | 任务执行中强杀应用 → 重启 | 未完成轮标记失败/停止，不重放；恢复只生效一次 | BLOCKED（需真机） |
| D3 | 主聊忙时报告返回 | 主聊处理中完成任务 | 报告等待空闲后摘要，只投递一次，不打断当前轮 | UNKNOWN（S4-23 已过） |
| D4 | 取消后迟到 Worker 结果 | 取消任务后等待 Worker 返回 | 迟到结果丢弃、槽位释放 | UNKNOWN（S4-22 已过） |
| D5 | 子 Agent 递归上限 | 构造递归派工 | 同步预留预算截断，重启清理旧槽位 | UNKNOWN（S4-29 已过） |

## E. 定时任务 / 后台唤醒

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| E1 | 创建/执行/取消 | 创建 1 分钟后一次任务；取消另一任务 | 到点派发一次；取消项不执行 | UNKNOWN |
| E2 | 派发时杀进程 | 任务到点进入 dispatching 时强杀 → 重启 | 变 `unknown`+禁用，不重放；同 id 通知，不重复打扰 | UNKNOWN（Node S4-20/S1-03 已过） |
| E3 | WorkManager 15 min 周期 | 息屏/Doze 下等待 ≥2 周期 | 周期唤醒按预期执行；无 Alarm 泄漏 | UNKNOWN |
| E4 | 确认复核 | 对 unknown 项执行确认 | 变 reviewed；删除被拒（`schedule_uncertain`） | UNKNOWN |

## F. 浏览器与 Ubuntu

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| F1 | 浏览器手动关闭 | 工具运行中用户关闭浏览器 → 继续 | 干净失败，不执行后续命令 | UNKNOWN（S4-11 已过） |
| F2 | 接管后取消 | 用户接管页面 → 取消 | `user_control` 不关闭租约；abort 明确拒绝不重试 | UNKNOWN（S4-12 已过） |
| F3 | Ubuntu 启停 | open→plan→execute→释放 | 租约释放、Guest 退出、无残留进程/临时盘增长 | BLOCKED（ARM64 设备 + Ubuntu 引擎） |
| F4 | Ubuntu 执行中断 | 运行中取消/超时/强杀 Guest | 返回明确错误码（`workspace_lost`/`cancelled`/`timeout`），必要时释放租约 | UNKNOWN（Node 侧 S4-13/14 已过） |
| F5 | 临时盘上限 | 上传接近 32 槽/64 MiB | 超限拒绝；discard 后可复用；10 min 过期 | UNKNOWN（S1-09/S4-15 已过） |

## G. 存储与 APK 体积

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| G1 | 长用后 DB 大小 | 使用 1 周/10 万消息后导出 DB 大小 | 与 `03-DATABASE-SCALE.md` 线性模型一致（约 1.27 KB/消息）；无 WAL 膨胀 | BLOCKED |
| G2 | 删除与清理 | 删除任务/清理历史 | 行数下降，无孤儿表增长 | UNKNOWN |
| G3 | APK 体积/Zstd | 对照 `docs/V5-APK-SIZE.md` 与 `build_image.py` | 统计口径一致；Guest 存储按真实 APK manifest 上报 | BLOCKED（无构建） |

## H. 诊断导出与隐私

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| H1 | 12 类故障可见性 | 按 `12-DIAGNOSTICS-GAP.md` 的 12 类各触发一次并导出 | 每类在导出 JSON 中有对应字段可定位（当前 12 类均只有部分字段可见，缺口见 `12-DIAGNOSTICS-GAP.md` 矩阵） | BLOCKED（需设备+代码修复 DEV-V6-01/07） |
| H2 | 隐私红线 | 检查导出 JSON | 无聊天正文、完整路径、密钥、完整 URL、Cookie、Token、思维链、截图、用户文件 | UNKNOWN |
| H3 | 导出快照一致性 | 任务变化期间导出 | 快照有界且与后续事件隔离 | UNKNOWN（Node S4-25 已过） |

## I. 长时运行

| # | 检查 | 步骤 | 预期 | 本轮状态 |
|---:|---|---|---|---|
| I1 | 2 小时连续运行 | 前台+后台混合任务 2 h，每 30 s 记录 RSS/FD/电池温度 | RSS 平台期；无 FD 增长；温度在设备阈值内 | UNKNOWN |
| I2 | 反复重启 | 杀进程重启 ×20 | 每次恢复后状态一致（无 unknown 累积、无重复通知/任务） | UNKNOWN |
| I3 | 电量/功耗 | `dumpsys batterystats` 对比基线 | 空闲功耗无异常唤醒；wake 定时器 unref 生效 | UNKNOWN |

## 执行记录模板

```text
设备型号 / Android API / 构建号 / 日期：
A1..I3：逐项填 PASS / FAIL / SKIP + 证据路径（logcat、截图、导出 JSON）
发现的问题：按 DEF-V6-xxx 格式登记（文件+行号+复现次数+证据）
```
