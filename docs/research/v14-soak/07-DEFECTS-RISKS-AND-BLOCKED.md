# 07 缺陷、风险、未测项与真机清单

被测：`fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`qa/v14-soak` 独立验收）。
本轮结果只代表 V13 基线的 Node 宿主/合成 SQLite 行为；V14 集成 SHA 尚未提供，收到后用同一套工具复测。

## 缺陷与基线缺口

### DEF-V14SOAK-001（P3，已确认，V13 基线缺口 / V12 OBS-01 遗留）：审批历史表没有保留期或限量清理 API

- **最小复现**：
  ```bash
  cd /path/to/product
  PATH=/path/to/node24/bin:$PATH NODE_NO_WARNINGS=1 \
    node dsh-go/tooling/bunny-reliability/v14-soak/tests/t02-approval-retention.mjs
  ```
  也可在内存 SQLite 上调用 `createPermissionStore({db})` 循环 `create()/claim()/finish()` N 次后
  直接查询 `SELECT COUNT(*) FROM preview_permission_requests`，行数为 N（无自动删除）。
- **期望（V14 审批历史契约）**：按保留期（默认 30 天量级）删除过期终态行；单次删除限量并返回计数；
  重复调用幂等；`needs_review` 与进行中行保留；过期 pending 不得长期以活动 pending 堆积；
  重启时先 `recoverInterrupted` 再清理，重开后状态一致。t02 的四组断言即按此编写。
- **实测（V13）**：t02 4/4 以 `retention_api_missing` 失败（预期红测，不计为通过）；
  V13 无任何 `prune/cleanup/sweep/trim/retain/purge/compact` 导出或 SQL DELETE 语句。
- **源码位置**：
  - `dsh-go/tooling/android-node-probe/bunny-permissions.mjs:53-92`：建表与 prepared statements
    仅含 insert/select/claim/expire/finish/uncertain/recover，没有 DELETE；
  - `dsh-go/tooling/android-node-probe/bunny-permissions.mjs:196`：导出仅为
    `{ get, create, claim, revoke, finish, markUncertain, recoverInterrupted }`；
  - `dsh-go/tooling/android-node-probe/bunny-preview.mjs:541-542`：Preview 启动仅创建存储并
    `recoverInterrupted(now())`；
  - `dsh-go/runtime/minimax-bot-host/bunny-maintenance.mjs:140-149` 等清理语句只处理记忆候选/复核，
    不触碰审批表。
- **影响**：审批行随使用线性增长（V4 记录约 365 B/行；V12 估算每天 100 次约 36 KB/天）。
  不造成越权或正确性错误，属于 V12 已记录、V13 仍在的 P3 级遗留观察；因此本轮把它列为
  **V13 基线缺口/预期红测**，不计为通过，也不把它误报为 V13 新增回归。
- **修复建议**：增加 `prunePermissionHistory({ retentionMs, limit, nowMs })`（或等价 API），
  在启动恢复后/空闲维护时调用；保留 `needs_review` 与近期行，分批限量删终态行并返回计数；
  补齐重启恢复、幂等、限量与保留期测试。

### DEF-V14SOAK-002（P2，已确认于 Node 宿主；真机影响未验证）：owner 切换重开插件 store 导致 external/arrayBuffers 线性保留

- **最小复现**：
  ```bash
  cd /path/to/product
  PATH=/path/to/node24/bin:$PATH NODE_NO_WARNINGS=1 \
    node dsh-go/tooling/bunny-reliability/v14-soak/soak/probe-store-open.mjs \
    --root=/path/to/product --out=/tmp/store-open --generated=/path/to/mobile.generated.mjs
  # 或完整 V12 负载（每 25 轮切 owner）：
  PATH=/path/to/node24/bin:$PATH NODE_NO_WARNINGS=1 \
    node dsh-go/tooling/bunny-reliability/v14-soak/soak/probe-plugin.mjs \
    --root=/path/to/product --generated=/path/to/mobile.generated.mjs \
    --out=/tmp/probe --long-duration=60 --long-only
  ```
  每次在共享 SQLite 上新建 `mobilePlugins` store、`list()`、丢弃包装器并强制两次 GC，共 30 次。
- **期望**：关闭/重开 store 后旧 store 及其解析产生的 Buffer 可被 GC 回收；GC 后 external、
  arrayBuffers、RSS 不随打开次数线性增长。
- **实测（Node v24.22.3 / v22.19.0）**：
  - 30 次空库 store：external +393,256 B（+13,109 B/次）/ +131,112 B（+4,370 B/次）；
  - 30 次带插件 store：external +1,114,152 B（**+37,138 B/次**）/ +385,064 B（**+12,835 B/次**），
    arrayBuffers 增量几乎相同；heapUsed +1.86 / +1.73 MiB，RSS +5.91 / +4.90 MiB；
  - 60 s 原始探针（每 25 轮切 owner）：+0.726 MiB，斜率 0.7704 MiB/min；10 min 探针：
    Node 24 +7.66 MiB（斜率 0.7707、R² 0.9999，末次双 GC 回收 0）；Node 22 +3.52 MiB
    （末次 GC 仅回收 0.984 MiB，仍保留 +2.53 MiB）；
  - WeakRef 显示 30 个旧包装器只有 1 个存活（29 个已被 GC），因此不是旧 store JS 闭包被引用；
    GC 后 external/arrayBuffers 不回落，RSS 同步增长。
- **源码位置**：
  - `dsh-go/tooling/bunny-plugins/owner-store.mjs:61-64,74-87`：ticket/owner 变化时清空 active 并重新
    `open()` store，没有复用或显式释放；
  - `dsh-go/tooling/bunny-plugins/mobile.mjs:124-151,185,300,323-340`：每次 `openStore` 重新
    `Buffer.from(BUNNY_CODE_REVIEW)`、解析内置技能并重新读取/解析该 owner 的插件行。
- **影响与 V12 对账**：V12 66 分钟 soak 每 25 轮切 owner（35,736 轮 → 1,429 次），external 增长
  +17.45 MiB（≈18.3 MB）折合 **12.8 KiB/次**，与 Node 22 store 重开 12,835 B/次精确吻合；
  Node 24 同路径 37,138 B/次。该增长不是审批历史行数、不是 V12 夹具每 50 轮清理导致，也不是
  简单 JS 引用泄漏；属于插件 store 重开路径与 Node/V8 外部内存回收叠加的保留风险。
- **修复建议**：在保持账号隔离（不同 owner 不共享状态/回执）的前提下，评估缓存不可变的内置核心
  解析结果、避免每次 owner 切换都重新解析全部记录/Buffer，或在切换时显式释放旧 store 引用；
  并在 V14 真机上用重复账号切换/重启场景验证 RSS/external 是否回落（Android 设备内存未测）。

## 观察（非缺陷，不作为待修项）

### OBS-V14SOAK-01 本地审批行保存原始 `params_json/result_json`

- 执行/审计需要，`bunny-permissions.mjs:53-73` 原样保存参数与结果；`permissionReceipt` 只返回
  `requestId/accepted/decision/outcome`（main 可附 claimedBy 的 `id`）。诊断、任务事件、receipt
  与子进程日志均未发现合成敏感串泄漏，但说明**本地数据库文件不是脱敏边界**，报告、日志或导出
  不得直接打包原始审批表。t03 已对“DB 原文存在 + 日志面 0 泄漏”分别断言。

### OBS-V14SOAK-02 诊断/日志脱敏是规则匹配，不是通用 DLP

- `bunny-runtime-diagnostics.mjs:5-56,79-81` 用闭集错误码与进程盐 HMAC；`bunny-task-events.mjs:67-145`
  用敏感键 + 私钥/Bearer/`sk-`/URL 凭据/绝对路径等模式。未带标签、无固定格式的高熵串、手机号、
  身份证号、地址等不在规则内；产品应避免把这类数据放进事件/诊断自由文本。此为已知边界，不列为缺陷。

### OBS-V14SOAK-03 Node 22 与 Node 24 的宿主并发测试差异

- 主环境 Node v24.22.3 下 V13 宿主 51 文件 606/606 通过；Node v22.19.0 对照为 600 通过、
  `bunny-context-concurrency.test.mjs` 6 项 cancelled。按规范未把 cancelled 计为通过，
  也不据此判定产品缺陷；仓库目标记录为 Node 24.22.3。

### OBS-V14SOAK-04 插件账号构建段未在本轮构建

- 固定官方源码 `MiniMax-AI/minimax-code@83d6ef82` 已可用于独立插件构建；因
  `mcode-webui@78ff70e6` 拉取连续 TLS 失败，独立构建副本省略账号段，只生成 mobile/official/
  bunny-plugins bundle。mobile bundle 不包含账号入口，本轮插件用例与探针只用 mobile bundle；
  依赖 webui 的账号 bundle/账号 UI 未构建、未测试，不列为通过。

## 主要剩余风险

1. **真机/Android 行为未验证**：本环境无 Flutter/Dart、JDK、Kotlin、Gradle、Android SDK、adb、
   真机或模拟器。Flutter widget/滚动/FPS、Kotlin/JVM 授权与 WebView、ARM64 Bunny Preview APK、
   WebView/无障碍/系统授权、原生 Ubuntu Guest 均 BLOCKED，不能用 Node 结果替代。
2. **耗电/唤醒/FPS 不作结论**：主机 Node 的 CPU、定时器次数、帧回调不是手机耗电、系统唤醒或
   真机 FPS。Soak 证明的是 Node 宿主 92 分钟真实墙钟内的堆/外部内存/SQLite/fd/审批行行为。
3. **V14 集成未验收**：V13 缺保留期/清理 API；V14 合并后需用同一套 `--root` 工具复跑
   t01–t03、V13 宿主、既有专项与短基准，并把 t02 从预期红测转绿；Soak 若重跑需新的真实墙钟
   90+ 分钟，不复用 V13 时长。
4. **脱敏边界**：见 OBS-V14SOAK-02；本地 DB 原文见 OBS-V14SOAK-01。
5. **测试环境版本**：主测试使用 Node 24.22.3，但沙箱内 `node:sqlite` 标注 Experimental；与
   手机端 SQLite 包装器/文件系统行为可能不同。
6. **External/arrayBuffers 归因（已定位）**：V12 66 分钟增长来自每 25 轮 owner 切换重开插件 store；
   每次 12.8 KiB(Node22)/37.1 KiB(Node24)，GC 后不回落（DEF-V14SOAK-002，见 06/07）。
   审批所以外的主三臂 soak 未增长；真机影响与修复仍需 V14 验证。

## 未测项 / 阻塞清单（不得计为通过）

| 平台/项 | 状态 | 原因 |
| --- | --- | --- |
| Flutter/Dart analyze、widget/滚动/性能测试 | BLOCKED | 无 Flutter/Dart SDK |
| Kotlin/JVM 编译、BrowserLeaseTest/BunnyWebTest | BLOCKED | 无 JDK/kotlinc/JVM |
| ARM64 Bunny Preview APK 构建/安装/启动 | BLOCKED | 无 Android SDK/Gradle/签名/设备 |
| WebView/无障碍/系统授权/原生 broker | BLOCKED | 无设备与模拟器 |
| 原生 Ubuntu Guest 45s/30s 空闲回收 | BLOCKED | 无 Android/原生 Guest 环境 |
| 真机 FPS/耗电/系统唤醒/低内存杀进程 | 未测 | 按约束不做主机推断，且无真机 |
| 真实账号/真实模型/外网服务 | 按约束禁止 | 全程合成数据、离线/模拟服务 |
| 依赖 webui 的账号 bundle/账号 UI | 未构建未测 | 上游 webui 检出 TLS 失败（见 OBS-04） |
| 完整 Preview HTTP/socketpair 进程脚本 | BLOCKED | 缺 Preview 打包产物/原生 SQLite wrapper |

## 真机验收建议清单（V14 合并后）

- [ ] 用 V14 集成 SHA 重新构建 ARM64 Preview 包，核对 `BUNNY_PREVIEW=true` 与包名。
- [ ] 审批历史：完成/拒绝/失败/过期/needs_review/进行中可见；保留期清理后旧行消失、needs_review 保留；
      重复清理幂等；杀进程重启后 claimed 转 needs_review。
- [ ] 诊断：真机触发模型失败/工具失败/搜索失败，检查诊断卡与导出不出现 token、路径、参数原文。
- [ ] 后台/取消/到点提醒：切后台、撤销授权、任务取消、定时提醒到点；核对无多余唤醒。
- [ ] 长时静置/连续使用：记录设备内存、WebView 进程、SQLite 文件大小、电量与 FPS（与原版本同机对比）。
- [ ] 保留原生授权、用户接管、后台限制；不增加电量档位、不延长全部间隔、不限制正常滚动帧率。
