# 06 V12 66 分钟 external/arrayBuffers 增长复核与夹具影响

## 1. V12 原始 soak 复核（独立归档，只读）

来源：`qa/v12-combined-final @ e0d2a038d575e0e8ae8d1344b3553fdc27fc0918` 的
`evidence/soak-samples.jsonl` 等，抽到 `/workspace/v14/v12-ref/evidence`，未建分支、未合入
V13 工作树。

| 项 | V12 记录（2026-12-28，Node v22.19.0） |
| --- | --- |
| 墙钟 / 迭代 | 3960.03 s（66.0 min）/ 35,736 轮（约 9.02 轮/s），0 错误，263 样本 |
| 夹具 | 合成 ZIP + SQLite 插件/权限/诊断负载；每 50 轮 `DELETE FROM preview_permission_requests WHERE status='completed'`（715 次）；只保留 480 条内存采样；未强制 GC |
| 行数 | 最终 permissions=37、plugins=2；DB 73,728 B，行数并未随 35,736 轮增长 |
| RSS MiB | 87.5 → 159.5（峰值 159.5），首四分位 121.1、末四分位 145.8 |
| heapUsed MiB | 17.9 → 35.7（峰值 44.5），首四分位 25.7、末四分位 33.5 |
| external MiB | 3.87 → 21.32（+17.45，+451%）；线性回归斜率 **0.2537 MiB/min**，R² **0.9957** |
| arrayBuffers MiB | 0.57 → 18.03（+17.46）；斜率 **0.2538 MiB/min**，R² **0.9957** |
| 每 15 s 变化 | 262 个间隔：均值 +68.2 KiB、中位 +148.5 KiB、最大 +184.6 KiB；25 次回落（最小约 -1,094 KiB） |

**复核判断**：V12 外部内存增长几乎完全发生在 `arrayBuffers`，且与迭代次数/时间高度线性
（R²≈0.996），每约 1,000 轮约 +0.47 MiB；周期性约 1 MiB 回落后继续上升。它**不是**审批表行数增长
导致（行数保持 37），也不能仅凭 V12 的无 GC 采样断定是产品泄漏：V12 只记录
`process.memoryUsage()`，没有强制 GC 前后对照，无法区分 V8 延迟回收的可回收 Buffer 与真实保留。
因此需要 V14 的强制 GC 前后采样与长时探针复核。

V12 OBS-01 同时确认：夹具每 50 轮主动删 completed 审批行是**夹具为有界而做的清理**，不是产品
保留策略；V13 产品仍无任何自动清理 API（见 04、07 的 DEF-V14SOAK-001）。

## 2. 插件负载短探针（同机同夹具，预热 + 重复）

探针 `soak/probe-plugin.mjs` 复刻 V12 的插件 store 块（每 25 轮切 owner、install/enable、
turn receipt、composerCatalog、runtimeSnapshot、单技能 off/on），使用独立构建的
`mobile.generated.mjs`（sha256 `0ac4b51e...de5ffca`）；每种环境 5 次 8 s 强制 GC 重复 +
3 次 15 s 无主动 GC（结束时强制 GC），每次独立进程/独立临时 SQLite。

| 指标（中位 [范围]） | Node v24.22.3 | Node v22.19.0 |
| --- | ---: | ---: |
| GC 重复：RSS MiB | 88.012 [86.035–88.297] | 82.844 [82.707–83.199] |
| GC 重复：heapUsed MiB | 9.902 [9.902–9.902] | 12.491 [12.490–12.491] |
| GC 重复：external MiB | 6.356 [6.356–6.356] | 2.652 [2.652–2.652] |
| GC 重复：arrayBuffers MiB | 0.708 [0.708–0.708] | 0.532 [0.532–0.532] |
| GC 重复：迭代数 | 72 [72–72] | 72 [72–72] |
| 15 s 无 GC：external 首→末 MiB | 6.232–6.318 → 6.419 | 2.617 → 2.773 |
| 15 s 无 GC：arrayBuffers 首→末 MiB | 0.584–0.670 → 0.771 | 0.497 → 0.653 |
| 15 s 末强制 GC 后 external / arrayBuffers MiB | 6.419 / 0.770 | 2.687 / 0.567 |
| 末次 GC 回收 external / arrayBuffers MiB | 0.000 / 0.001 | 0.086 / 0.078 |

短探针结论：15 s 内 Node 24 的 external/arrayBuffers 上升约 0.10–0.19 MiB，Node 22 约 0.16 MiB，
但强制 GC 在 Node 22 只回收部分、在 Node 24 基本不改变 `external` 读数；样本时长太短且 Node 24
基线 external（6.36 MiB）显著高于 Node 22（2.65 MiB），不能据此外推 66 分钟，需长时探针与 soak。

## 3. 长时插件探针（10 分钟无主动 GC，结束时强制 GC）

| 指标 | Node v24.22.3 | Node v22.19.0 |
| --- | ---: | ---: |
| 时长 / 迭代 / 错误 | 600.103 s / 5,396 / 0 | 600.088 s / 5,396 / 0 |
| 样本数 / 间隔 | 602 / 1 s | 602 / 1 s |
| external 首→末 / 峰 (MiB) | 6.318 → 13.982 / 13.982 | 2.617 → 6.132 / 6.140 |
| arrayBuffers 首→末 / 峰 (MiB) | 0.670 → 8.333 / 8.333 | 0.497 → 4.013 / 4.013 |
| 线性斜率 external (MiB/min) / R² | 0.7707 / 0.9999 | 0.2918 / 0.8826 |
| 线性斜率 arrayBuffers (MiB/min) / R² | 0.7707 / 0.9999 | 0.2907 / 0.8815 |
| 负向回落次数（< -1 KiB） | 1（最小 -25.1 KiB） | 120（最小 -1,188 KiB） |
| 末次双 GC 后 external / arrayBuffers (MiB) | 13.981 / 8.333（回收 0.000） | 5.148 / 3.028（回收 0.984） |
| 末次 GC 后 heapUsed / RSS (MiB) | 13.121 / 112.434 | 15.686 / 100.797 |
| WAL 首 / 峰 / 末 (MiB) | 0.086 / 3.929 / 3.929 | 0.086 / 3.929 / 3.929 |

**长探针结论**：10 分钟真实墙钟、0 错误；external/arrayBuffers 呈高度线性增长（Node 24 斜率
0.7707 MiB/min、R² 0.9999），每 25 轮切 owner；结束时两次 `global.gc()` 在 Node 24 **完全不回落**，
在 Node 22 仅回收 0.984 MiB、仍保留 +2.53 MiB。该结果直接复现并放大了 V12 66 分钟的增长模式。

### 进一步拆分：增长来自“owner 切换/插件 store 重开”，不是审批行或普通操作

用 `soak/probe-store-open.mjs`（每次在共享 SQLite 上新建 `mobilePlugins` store、`list()`、
丢弃包装器、强制两次 GC，共 30 次）与临时拆分探针得到：

| 测试（30 次打开/关闭，强制 GC 后） | Node v24.22.3 | Node v22.19.0 |
| --- | ---: | ---: |
| 空库 store：external / arrayBuffers 增量 (B) | +393,256 / +393,216（+13,109 B/次） | +131,112 / +131,072（+4,370 B/次） |
| 空库 store：heapUsed / RSS 增量 (MiB) | +1.20 / +3.66 | +1.17 / +3.36 |
| 有插件 store：external / arrayBuffers 增量 (B) | +1,114,152 / +1,114,112（+37,138 B/次） | +385,064 / +385,024（+12,835 B/次） |
| 有插件 store：heapUsed / RSS 增量 (MiB) | +1.86 / +5.91 | +1.73 / +4.90 |
| 存活包装器 WeakRef | 1 / 30 | 1 / 30 |
| 仅静态 owner 的 20 s 操作（list/turn/enable/catalog/snapshot/纯 SHA 哈希） | external 6.135→6.135 MiB（0 增长） | — |
| 60 s 仅切 owner + `list`（每 25 轮） | +0.500 MiB external/AB，GC 后不回落 | — |
| 60 s 原始探针 | +0.726 MiB（斜率 0.7704 MiB/min） | — |

- **V12 数值对账**：V12 每 25 轮切 owner，共 35,736 轮 → 1,429 次切 owner；实测 external 增长
  +17.45 MiB（18.30 MB），折合 **12.8 KiB/次**，与 Node 22 插件 store 重开 **12,835 B/次** 吻合；
  Node 24 同路径 37,138 B/次，10 分钟探针 216 次切 owner 理论约 8.0 MB、实测 +7.66 MiB。
- **机制**：`owner-store.mjs:61-64,74-87` 在 owner ticket 变化时丢弃 active store 并调用
  `openStore` 重新打开；`mobile.mjs:124-151,185,300,323-340` 每次打开都重新
  `Buffer.from(BUNNY_CODE_REVIEW)`、解析内置技能、重新读取并解析该 owner 的插件行。
  WeakRef 显示 30 个旧包装器中 29 个已被 GC（仅 1 个存活），因此不是旧 store JS 闭包被引用；
  但每次重开分配的 Buffer/ArrayBuffer external 内存在 GC 后不归还（Node 24 更明显，RSS 同步增长
  5.9 MiB/30 次）。这属于“插件 store 重开路径 + Node/V8 外部内存回收行为”的叠加，不是审批表行数、
  不是 V12 夹具清理、也不是 simple JS 引用泄漏。
- **结论**：V12 66 分钟 external/arrayBuffers 增长已定位为 owner 切换导致的插件 store 重开累积，
  不是审批历史表增长；由于每次切换约 +12.8–37 KiB 且 GC 不回落，属于需要 V14/真机复核的
  内存保留风险（DEF-V14SOAK-002，P2，见 07）。

## 4. 92 分钟三臂 soak 的 external/arrayBuffers 对照

### 92 分钟三臂 soak（V13，Node 24.22.3，每 15 s 强制 GC 两次）

| 指标 | bounded（夹具清理） | no-cleanup（不删审批行） | empty（空表） |
| --- | ---: | ---: | ---: |
| 实际运行 s / 迭代 | 5521.014 / 41,321 | 5520.751 / 41,408 | 5520.451 / 0 |
| external GC 后 首→末 / 峰 (MiB) | 3.948 → 3.948 / 3.948 | 3.948 → 3.948 / 3.948 | 3.948 → 3.948 / 3.948 |
| arrayBuffers GC 后 首→末 / 峰 (MiB) | 0.206 → 0.206 / 0.206 | 0.206 → 0.206 / 0.206 | 0.206 → 0.206 / 0.206 |
| external GC 前 峰 (MiB) | 3.951 | 4.010 | 3.948 |
| arrayBuffers GC 前 峰 (MiB) | 0.209 | 0.268 | 0.206 |
| 单次 GC 回收 external / arrayBuffers 最大 (MiB) | 0.004 / 0.004 | 0.062 / 0.063 | 0 / 0 |
| heapUsed GC 后 首→末 (MiB) | 9.409 → 9.794 | 9.405 → 9.775 | 9.403 → 9.504 |
| heapUsed GC 后 Q1→Q4 变化 | +0.17% | +0.18% | +0.06% |
| RSS Q1→Q4 变化 | +0.37% | +3.56% | -0.28% |
| SQLite DB 最大 / WAL 最大 (MiB) | 0.402 / 3.980 | 30.926 / 3.953 | 0.012 / 0.012 |
| 最终审批行数 | 864（needs_review 842） | 82,816 | 0 |
| 单次 GC 回收 heap 最大 / 均值 (MiB) | 3.218 / 0.479 | 3.239 / 0.494 | 1.163 / 0.057 |

结论（与 V12 对照）：

- 在 92 分钟真实墙钟、审批行从 0 增至 **82,816**、SQLite 主库增至 **30.9 MiB** 的 no-cleanup 臂中，
  external 与 arrayBuffers 在强制 GC 后全程保持 **3.948 / 0.206 MiB**（首末差 0.000），
  并未随行数/SQLite 大小增长；bounded 与 empty 同样稳定。因此 V12 的外部内存增长**不能归因于
  审批历史行数或 SQLite 文件增长**（V12 行数也仅有界 37）。
- V13 诊断/审批/SQLite 负载本身也不足以复现 V12 的线性增长；差异指向 V12 特有的插件 store 负载
  或“无主动 GC”采样方式。长时插件探针见下节。
- RSS 在 no-cleanup 臂 Q1→Q4 +3.56%（峰 98.5 MiB）但 heapUsed GC 后仅 +0.37 MiB（Q1→Q4 +0.18%），
  fd 恒为 24、活动资源恒为 0；这是 30.9 MiB SQLite 文件页缓存/运行时保留的代价量级，不是 JS 堆泄漏。
- `needs_review` 842 行在 bounded 臂按契约保留（未自动删除），使 bounded 最终仍有 864 行；
  这是设计要求的“人工复核保留”，不是清理失效。

## 5. 夹具影响如何与产品泄漏区分

1. **审批行数**：`bounded` 臂每 50 轮做限额清理（V13 无产品 API，明确计为 `fixturePruned`），
   `no-cleanup` 臂绝不删产品审批行，`empty` 臂 0 行；三臂同机同夹具、同采样周期。
2. **GC 前后**：每个 15 s 样本调用两次 `global.gc()`，同时记录 before/after；只有
   **GC 后仍持续增长** 的 external/arrayBuffers/heap 才可能指向真实保留或泄漏，GC 回收部分归类为
   延迟回收垃圾。
3. **内存夹具**：采样数组不驻留内存（逐行落盘，仅保留最后一个样本）；receipt 环、pending/claimed
   环有固定上限（32/2/2）；needs_review 按设计保留。
4. **SQLite 文件**：记录 db/wal/shm 字节，WAL 峰值与审批行数一起看；不能把 SQLite 页缓存或 WAL
   文件大小直接当作 JS 堆内存。
5. **边界**：以上都是 Node 宿主数字，不代表 Android WebView/Flutter/原生内存、耗电或 FPS。
