# 00 执行摘要（V13 基线首轮独立验收）

## 结论

- **被测**：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；独立分支
  `qa/v14-soak`，只新增 `docs/research/v14-soak/` 与 `dsh-go/tooling/bunny-reliability/v14-soak/`。
- **92 分钟真实墙钟三臂 soak 完成**：bounded / no-cleanup / empty 实际 5520.45–5521.01 秒
  （墙钟 span 5524.81–5526.17 秒），7 段独立 Node 进程共用 SQLite，0 错误、0 合成敏感串泄漏；
  GC 后 heap/external/arrayBuffers 稳定，fd 恒为 24、活动资源恒为 0，**未发现产品内存/fd 泄漏**。
- **审批历史**：全状态/幂等/重启恢复 t01 2/2 通过；保留期/限量清理/幂等/重启 t02 **4/4 预期红**
  失败（`retention_api_missing`），确认 V13 仍无保留期清理 API（V12 OBS-01 遗留，P3，
  `DEF-V14SOAK-001`）；未计为通过。no-cleanup 对照 92 分钟后 82,816 行、DB 30.9 MiB；
  bounded 依赖夹具侧清理（81,778 行删除、产品清理 0）保留 needs_review 842 行。
- **诊断脱敏**：t03 4/4 通过；诊断快照、任务事件 payload、receipt 与子进程 stdout/stderr 对 8 类
  合成敏感串 0 泄漏（soak 内 835 次快照检查同样 0 泄漏）。
- **V12 external/arrayBuffers 增长已定位**：V12 66 分钟增长来自“每 25 轮切 owner → 重开插件 store”：
  Node 22 每次重开 external/AB +12,835 B，1,429 次切换理论 +18.3 MB、吻合实测 +17.45 MiB；
  Node 24 每次 +37,138 B，10 分钟探针 +7.66 MiB（斜率 0.771 MiB/min、R² 0.9999），末次双 GC 不回落；
  WeakRef 显示旧包装器 29/30 已 GC，RSS 同步增长（DEF-V14SOAK-002，P2，真机未验证）。
  V13 92 分钟审批/SQLite 三臂强制 GC 后 external 3.948 / arrayBuffers 0.206 MiB 全程 0 增长，
  证明增长**不是审批行/SQLite**、也**不是被夹具清理掩盖**。
- **回归**：Node v24.22.3 下 V13 文档宿主 51 文件 606/606 通过（Node 22 对照 600 通过、6 cancelled
  未计通过）；既有专项 9 套件 81/81 通过；5 次短基准三臂稳定。
- **环境阻塞**：无 Flutter/Dart、JDK/Kotlin、Gradle、Android SDK/adb/真机，Flutter/Kotlin/
  WebView/ARM64 Preview APK/原生 Guest 均 BLOCKED/未测，不折算为通过；无真实账号/模型/外网。

## 关键数字

| 项 | 结果 |
| --- | --- |
| Soak 真实墙钟 | 实际运行 5521.014 / 5520.751 / 5520.451 s；墙钟 5525.040 / 5526.166 / 5524.812 s |
| Soak 迭代/样本 | 41,321 / 41,408 / 0 轮；382 / 381 / 382 样本，平均间隔 14.5 s |
| Soak 错误/泄漏 | 0 错误；合成敏感串检查 418 / 417 / 0 次，0 泄漏 |
| GC 后 external / arrayBuffers | 三臂全程 3.948 / 0.206 MiB（首末差 0.000） |
| GC 后 heapUsed | 9.409→9.794 / 9.405→9.775 / 9.403→9.504 MiB（Q1→Q4 +0.17%/+0.18%/+0.06%） |
| RSS | bounded 88.28→90.59（Q1→Q4 +0.37%）；no-cleanup 88.01→92.05（+3.56%）；empty 87.95→87.65 |
| fd / 活动资源 | 三臂全程 24 / 0 |
| SQLite | bounded DB 0.402 MiB、WAL 峰 3.980；no-cleanup DB 30.926 MiB、WAL 峰 3.953；empty 0.012 |
| 审批最终行数 | bounded 864（needs_review 842、pending 14、claimed 2、completed 6）；no-cleanup 82,816；empty 0 |
| 夹具有界性 | bounded fixturePruned 81,778 / productPruned 0；no-cleanup 无删除且 capReached=false |
| 独立用例 | t01 2/2 通过；t02 0/4（缺口，不计通过）；t03 4/4 通过 |
| 宿主回归 | 606/606（Node 24）；既有专项 81/81 |
| 短基准（5 次） | bounded RSS 85.332、no-cleanup 87.223、empty 86.180 MiB；external/arrayBuffers 稳定 |

## 缺陷与风险

- **DEF-V14SOAK-001（P3，已确认，V13 基线缺口）**：`bunny-permissions.mjs:53-92,196` 无保留期/
  限量清理 API；`bunny-preview.mjs:541-542` 启动只 `recoverInterrupted`；维护模块不触碰审批表。
  过期 pending 也不会被恢复处理（soak 每段遗留 2 行 pending，总计 14 行）。复现/期望/实测见 07。
- **DEF-V14SOAK-002（P2，已确认于 Node 宿主；真机未验证）**：owner 切换重开插件 store 每次新增
  37.1 KiB（Node24）/12.8 KiB（Node22）external/arrayBuffers，GC 不回落、RSS 同步增长；源码位于
  `owner-store.mjs:61-64,74-87` 与 `mobile.mjs:124-151,185,300,323-340`；详见 06/07。
- **观察**：本地审批表保存原始 `params_json/result_json`（非脱敏边界）；脱敏是模式+敏感键而非 DLP；
  Node 22 6 项并发测试 cancelled；独立插件构建省略 webui 账号段（TLS 失败）。
- **剩余风险**：Android/Flutter/Kotlin/WebView/真机性能与耗电未测；V14 集成 SHA 未提供；
  DEF-V14SOAK-002 的 Android 影响与修复需 V14 真机验证。

## 主控接线要求（摘要）

1. 提供 V14 集成完整 SHA 与干净工作树；用同一套 `--root` 工具复测，不复用 V13 soak 时长。
2. `bunny-permissions.mjs` 导出名字含 `prune|cleanup|sweep|trim|retain|purge|compact` 的清理函数，
   支持 `{nowMs, retentionMs, limit}`，仅删超保留期 completed 行、保留 needs_review/进行中行、
   处理过期 pending、单次限量、返回计数、幂等；启动恢复后/空闲维护调用，日志只记计数/闭集错误码。
3. V14 后必须：t01 2/2、t02 4/4 转绿、t03 4/4、宿主 606/606、既有 81/81 通过；重新跑 90+ 分钟
   真实墙钟 soak，bounded 应 `productPruned>0`、`fixturePruned=0`。
4. 保留完整离线双环境、默认节能、不加电量档位、不限制正常滚动帧率、不靠延长全部间隔掩盖问题、
   模型选择工具、不做自然语言关键词路由，以及原生授权/用户接管/后台限制/取消/到点提醒/
   诊断脱敏/账号隔离。详见 09。
