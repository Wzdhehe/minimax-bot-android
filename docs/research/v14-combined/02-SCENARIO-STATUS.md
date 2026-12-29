# 02 · 场景状态总表（通过 / 失败 / 未测 / 阻塞）

> 规则：缺工具、跳过、预期红测、仅虚拟模型均不计为“通过”；每行明确边界。总线结果见各分节。

## A. 重点验收场景

| # | 场景 | 状态 | 证据（命令/文件） | 说明 |
| --- | --- | --- | --- | --- |
| A1 | 主聊/任务当前动作：普通工具延迟 | 通过（宿主） | `activity-probe.mjs` S1；`activity-v14.json` | 真实 `coordinate()`；执行中 `{"tool":"session_list"}`，下一步为空，无私有参数 |
| A2 | 审批前（prepare/挂起）与审批后 | 通过（宿主） | S2/S3；`test-bunny-activity.mjs` 4/4 | pending 仅显示“申请”动作；批准执行后显示获批标题，done 回执约 2s，回合后清空 |
| A3 | 拒绝 / 执行失败 / 停止 | 通过（宿主） | S4/S5/S6 | 拒绝不执行且无 done；失败 `version_conflict` 不写 done；停止 `aborted` 清空 |
| A4 | 并行工具乱序结束、切换任务 | 通过（宿主） | S7 Dart 镜像；`activity-probe.mjs` | 仅显示最靠前未完成工具；结束/回合/任务/消息边界清空；切换任务无残留 |
| A5 | 任务时间线动效镜像 | 通过（源码镜像） | S7；`bunny_activity.dart:57-75` 镜像 | 非 Dart 运行；描述清洗与 240 长度限制验证 |
| A6 | `send_to_user` 分段发布 vs SSE token | 通过（真实 coordinate + 等价 publish 回调） | S8；`bunny-preview.mjs:802-805` | 两段 progress 0→2、一次 publish 2 段、2 次 patch；SSE 3 token 不 publish、progress 0；未启动完整 Preview HTTP 服务 |
| A7 | 普通工具/空闲进度请求次数与空闲帧 | 通过（源码模型） | S9；`activity-v14.json` | 本地授权 5s 14 次/远程 5s 10 次/静默 8 次后 700ms；基线同样为 14/10/700（未改轮询）；空闲帧见高刷 R1–R8 |
| A8 | `bunny_activity_test.dart` | 未测（阻塞） | 无 Flutter/Dart | 不得以宿主探针替代 |
| A9 | 设置覆盖时交还 | 部分通过（Node 宿主） / Flutter 未测 | host 608 中 “main browser: skill required, direct approval, no worker, same lease on handback” ok 386；V13 settings 相关 Flutter 测试未跑 | 真实设置页/浏览器覆盖交还 UI 未验证 |
| A10 | 后台锁屏 / 到点提醒 | 合成夹具通过（除 A15）/ 真机阻塞 | notify Node 6/6；Android 夹具 18 pass + A15 红；Kotlin 24/24 | 真实锁屏、Doze、系统唤醒、电池未测 |
| A11 | Ubuntu 禁用后旧审批 | 通过（Node + Gate） | Guest Node 27/27 含 “disabled status removes tools and invalidates a retained approval…”；`test/gate/run.sh` | 禁用后旧审批不执行/不发 run/release RPC；原默认口径见 OBS-V14C-01 |
| A12 | Phone 禁用 | 通过（适配静态+模型+JVM） | `phone-adapted` V14 ALL_GREEN；`PhoneTickerTest` 4/4 | 真机 Android 未测 |
| A13 | 快速滚动 | 通过（虚拟时钟模型）/ 真机未测 | 高刷 R2/R9；`refresh-v14.json` | 惯性长滚窗口 [1000,5700]ms；真实刷新率/FPS 未测 |
| A14 | 连接断开与恢复 | 部分通过 | FD 64 并发全过/65 边界；notify A17 网络切换；Node 既有调度回归；host 608 | 真实网络/锁屏断连恢复未测 |
| A15 | 90+ 分钟真实墙钟长稳（V14） | 通过（主机长稳） | `v14-soak` 三臂；`evidence/soak-analysis.json` | 每臂 92.00 min 真实墙钟、7 段（独立进程）、0 错误/0 泄漏；合计 88,502 迭代；GC 后 heap/external/AB/fd/active 稳定；bounded 为夹具侧清理（产品 retention API 缺失）；约 181 s QA 侧中断已恢复并披露；V13 92 分钟数据不用于 V14 |

## B. 专项与既有测试

| # | 场景 | 状态 | 结果 |
| --- | --- | --- | --- |
| B1 | `test-bunny-activity.mjs` | 通过 | 4/4 |
| B2 | 专项既有 10 套件 `run-existing.mjs` | 通过 | 86/86，0 失败/跳过 |
| B3 | V13 宿主 51 文件 `run-v13-host.mjs` | 通过 | 608/608，0 失败/跳过/取消，21,588 ms |
| B4 | MCode 8 `run-tests.mjs` | 部分失败（预期红） | t01 2/2；t02 0/4（`retention_api_missing`，不计通过）；t03 4/4 |
| B5 | 高刷虚拟探针 | 通过（模型） | V14 11/11；V13 对照 6/6（复现旧缺陷） |
| B6 | 通知唤醒探针 | 通过 | V14 23/23；V13 对照 18/23（5 失败） |
| B7 | 活动探针 | 通过（宿主） | V14 26/26；V13 26/26 但无 activity 字段（基线无该能力） |
| B8 | Transport QA 原始 V14 运行 | 部分通过 | 9 sections ok；静态审计 14/15（过期字面量）；3 旧复现中 2 个 exit 1（T-01 遗留、旧 busy 夹具假阳性）；见 07 |
| B9 | Transport 适配 busy 探针 | 通过 | V13 基线 2/5（预期红）；V14 5/5 |
| B10 | 通知 QA Node / Android / Kotlin | 失败 1（已知） | Node 6/6；Android 18 pass + A15 fail；Kotlin 24/24 |
| B11 | Ubuntu Guest Node / Gate / probes | 通过（已跑范围） | Node 27/27；Gate exit 0（late release created=false、start 0/boots 0/asset reads 0、restart passed）；probes 输出见 08 |
| B12 | Phone 原版/适配 QA | 通过（适配） | 原版 V13 EXPECTED_RED_GREEN；适配 V13 EXPECTED_RED_GREEN；适配 V14 ALL_GREEN；原版 V14 因旧 guard 形态 exit 2（非回归） |
| B13 | display 原版/适配 QA | 通过（适配） | 原版 V14 behavior 12/12、repro 3/5；适配 V13 12/12+0/5（预期红）；适配 V14 12/12+5/5 |
| B14 | V12 `run-all` 9 文件 / `run-regression` 13 套件 | 通过 | 25/25、172/172（详见 12 语义说明） |
| B15 | 插件构建 SHA | 通过 | 6 个生成物 SHA256 记录见 01/10 |
| B16 | 原 `probe-store-open.mjs` | 通过（复现增长） | 空库 30 次 +393,256 external；带插件 +1,114,152（与主控对照一致）；根因见 10 |
| B17 | Store 归因 + memfs witness | 通过（完成归因） | 新增 `DEF-V14C-001`，P2 建议；空库路径精确匹配；插件路径未单独 witness |
| B18 | 90+ 分钟 soak | 通过（主机） | 三臂各 92.00 min，44,277/44,225/0 迭代，0 错误；见 11 |

## C. 已知开放缺陷/观察（详见 13）

| 编号 | 级别 | 状态 | 摘要 |
| --- | --- | --- | --- |
| DEF-V14C-001 | P2（建议） | 开放（非 V14 回归，根因本轮定位） | memfs 4.51.1 `rm`/`rmdir` 不释放 inode/buffer；每次 plugin store 重建线性增长 external/arrayBuffers |
| DEF-V14-01 | P2 | 开放（V14 仍未修复） | 通知落盘前 kill 重复投递；A15 仍红（expected=1 actual=2） |
| DEF-V14T-01 | P1 | 开放（V14 仍未修复） | Dart 逐 token 全量 `/state`+inbox 放大；旧复现 V14 exit 1 |
| DEF-V14SOAK-001 | P3 | 开放（V14 仍未修复） | 审批历史保留期 API 缺失；t02 0/4 预期红 |
| OBS-V14C-01 | 观察（契约差异） | 待主控确认 | Ubuntu 开关 V14 默认允许（opt-out），与 V13 QA 预置 D0“默认禁用”不一致 |
| OBS-V14C-02 | 观察（工具过期） | 已解释 | 旧 transport 静态/夹具、旧 display 形态断言、旧 phone guard 形态误报，均非 V14 回归 |
