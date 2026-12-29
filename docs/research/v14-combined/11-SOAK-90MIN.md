# 11 · V14 90+ 分钟真实墙钟长稳（三臂）

**对象**：本轮在 V14 工作树（`qa/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`）上用 `qa/v14-soak @ 8233f3d71e38adc4afaa6dfb31cdf786cef037dd` 的 `v14-soak` 工具（`--root` 指向 V14，QA 工具不进入产品树）完成的三臂真实墙钟长稳。**V13 的 92 分钟数据仅属于 V13，未用于任何 V14 结论**；本节全部数据来自本轮 V14 运行，汇总文件为 `evidence/soak-analysis.json`（该目录与原始 `v14-combined-out/soak/*-samples.jsonl`/`*-seg*.json` 同源，原始文件未入提交）。

## 1. 运行配置与时间

- 运行器：Node `v24.22.3`（`node --expose-gc`）；每臂由 launcher 以 900 s 分段启动**独立 Node 进程**，同一 SQLite 文件连续（分段重启时执行 `recoverInterrupted` 并计入 `recoveredAtStart`）。
- 命令（三臂并行，完全相同参数仅换 `--mode`）：

```bash
OUT=/workspace/v14/v14-combined-out/soak
L=/workspace/v14/soak/dsh-go/tooling/bunny-reliability/v14-soak/soak/launcher.mjs
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 \
  node "$L" --root=/workspace/v14/combined --out="$OUT" --tag=<bounded|no-cleanup|empty> \
  --mode=<bounded|no-cleanup|empty> --total=5520 --segment=900 --interval=15 --max-rate=9
```

- 三臂模式：
  - **bounded**：每 50 轮调用一次审批历史清理（设计上优先产品 retention API；V14 仍缺该 API → `cleanupApi=null`，退化为**夹具侧**删除已完成且非 `needs_review` 的旧行，每次上限 400，全部计入 `fixturePruned`；`productPruned=0`）。
  - **no-cleanup**：对照臂，**从不删除产品审批行**（夹具也不删），用于观察不清理时的 SQLite/审批保留量。
  - **empty**：空夹具对照，只打开 schema 并每 15 s 采样，不产生任何审批/诊断/迭代。
- 固定采样间隔 **15 s**：同时记录 RSS（GC 前/后）、`heapUsed`（GC 前/后）、external、arrayBuffers、fd 数、activeResources、SQLite db/WAL/shm、审批状态分布与夹具保留量。每臂样本数 381 / 381 / 382（含每段首尾样本）。

| 臂 | 开始（UTC） | 结束（UTC） | 累计采样实际时长 | 墙钟跨度（首样本→末样本） | 分段数 |
| --- | --- | --- | ---: | ---: | ---: |
| bounded | 2026-12-29T12:04:02.239Z | 2026-12-29T13:39:07.190Z | 5,520.149 s（92.00 min） | 5,704.951 s（95.08 min） | 7（6×≈900 s + 1×≈120 s） |
| no-cleanup | 2026-12-29T12:04:02.222Z | 2026-12-29T13:39:07.799Z | 5,520.206 s（92.00 min） | 5,705.577 s（95.09 min） | 7 |
| empty | 2026-12-29T12:04:02.238Z | 2026-12-29T13:39:07.994Z | 5,520.435 s（92.01 min） | 5,705.756 s（95.10 min） | 7 |

**诚实披露（运行中断与恢复）**：三臂从 12:04:02Z 起连续完成第 0–3 段（累计 3,600.65 / 3,600.27 / 3,601.33 s，均 0 错误）。QA 在 13:04 后清理产品树临时符号链接时，误删了分段进程仍需要的 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 链接，导致第 4 段启动以 `ERR_MODULE_NOT_FOUND`（`re2js/build/index.js`）exit 1，3 次尝试均失败并退出（launcher 记 `segment_failed_exit_1`）；**该失败是 QA 侧环境操作，不是产品错误，无任何产品异常或样本丢失**。恢复临时链接后于 13:07:06Z 从累计 3,600 s 处续跑（第 4、5 段 900 s + 第 6 段 120 s），至 13:39:07Z 达到每臂 5,520 s 累计采样（中断约 181 s 计入墙钟跨度，不计入采样时长）。续跑段共享同一 SQLite 文件并正确恢复跨段审批（`recoveredAtStart=2`/段）。该中断与最终清理均在同一日报表中说明；提交前已再次删除临时链接。

## 2. 三臂总结果

| 指标 | bounded | no-cleanup | empty |
| --- | ---: | ---: | ---: |
| 迭代总数 | 44,277 | 44,225 | 0 |
| 错误数（迭代/清理/密钥等） | **0** | **0** | **0** |
| 合成密钥检查 / 泄漏 | 446 / **0** | 444 / **0** | 0 / 0 |
| 跨段恢复审批（总） | 12 | 12 | 0 |
| 最终审批行数 | 950 | **88,450** | 0 |
| 最终夹具保留行数 | 950 | 88,450 | 0 |
| 最终 SQLite db 大小 | 454,656 B（0.43 MiB） | 34,639,872 B（33.04 MiB） | 12,288 B |
| WAL 最大采样值 | 4,177,712 B（3.98 MiB） | 4,136,512 B（3.95 MiB） | 12,392 B |
| 关闭后 WAL | 0 | 0 | 0 |
| 进程 fd 范围（全程） | 24（恒定） | 24（恒定） | 24（恒定） |
| activeResources 范围（全程） | 0（恒定） | 0（恒定） | 0（恒定） |

各臂功能计数（跨段合计）：bounded `iteration=44277`、`diagnostics=22141`、`diagnostic_snapshot=446`、`executed=16821`、`denied=8856`、`expired=8852`、`failed=8858`、`fixture_prune_calls=890`、`needs_review=890`；no-cleanup `iteration=44225`、`diagnostics=22113`、`diagnostic_snapshot=444`、`executed=16803`、`denied=8845`、`expired=8843`、`failed=8847`、`needs_review=887`；empty 无迭代。所有臂 `fatal=null`，每段 `errors=0`、`secretLeaks=0`。

## 3. 内存与资源（固定 15 s 采样，GC 后值，单位 MiB）

| 指标 | bounded 首 → 末（范围/中位） | no-cleanup 首 → 末（范围/中位） | empty 首 → 末（范围/中位） |
| --- | --- | --- | --- |
| RSS（GC 后） | 82.13 → 90.42（82.13–92.88 / 中位 91.75） | 83.28 → 92.64（83.28–98.61 / 中位 94.10） | 82.49 → 87.79（76.75–88.15 / 中位 87.71） |
| heapUsed（GC 后） | 9.42 → 9.80（9.42–9.90 / 中位 9.87） | 9.41 → 9.79（9.41–9.90 / 中位 9.86） | 9.41 → 9.51（9.41–9.54 / 中位 9.52） |
| heapUsed（GC 前） | 10.60 → 10.54（9.88–13.08 / 中位 10.58） | 10.63 → 10.26（9.85–13.08 / 中位 10.54） | 10.51 → 9.52（9.49–10.61 / 中位 9.56） |
| external（GC 后） | 3.948 → 3.948（恒定） | 3.948 → 3.948（恒定） | 3.948 → 3.948（恒定） |
| arrayBuffers（GC 后） | 0.206 → 0.206（恒定） | 0.206 → 0.206（恒定） | 0.206 → 0.206（恒定） |

- GC 后 external（4,139,445 B）与 arrayBuffers（215,747 B）三臂全程**完全恒定**；GC 前瞬时峰值仅 external 4,204,977 B、arrayBuffers 281,319 B（每次采样随 GC/临时分配回落）。
- GC 后 heapUsed 三臂均在 9.4–9.9 MiB 平台；GC 前 heap 中位约 10.5 MiB、峰值 13.1 MiB（采样时临时对象，GC 后回落）。
- RSS（GC 后）从启动约 82–83 MiB 上升并在 90–93 MiB 附近平台；三臂差异与保留的审批行数（bounded 950 vs no-cleanup 88,450）不成比例，no-cleanup 末值仅比 bounded 高 2.2 MiB、heap 反而低 0.01 MiB。**未观察到 JS heap / external / arrayBuffers / fd / activeResources 的持续泄漏**；RSS 增长与进程启动/JIT/分配器暖机及分段重启（每段新进程）一致。
- 全部数据来自主机 Node 24 进程；**不是 Android 手机内存、耗电、唤醒或 FPS 数据**。

## 4. 审批状态、夹具保留量与 SQLite（对照口径）

**bounded（夹具侧清理；产品清理 API 缺失）**：
- 最终审批 950 行：`pending=14`、`claimed=2`、`completed_needs_review=902`、`completed_executed=14`、`completed_denied=11`、`completed_expired=3`、`completed_failed=4`、`pendingExpired=0`。
- 夹具每段清理约 14,059–14,465 行（7 段合计清理 87,604 行；`fixturePruned`），产品清理（`productPruned`）始终为 **0**，因为 V14 仍无 retention API（DEF-V14SOAK-001）；因此 bounded 臂不能当作“产品保留期清理已验证”，只能说明夹具上限控制下内存/文件稳定。
- 夹具保留量采样 0 → 950（中位 500，范围 0–983）；前 6 段各新建约 14.2–14.6k 行（末段 120 s 新建 1,934 行），清理后稳态约 0.4 MiB 文件（最终 454,656 B）。
- 跨段恢复累计 12（每段重启恢复 2 条挂起/已领取审批），`pendingExpired=0`。

**no-cleanup（不主动删产品审批的对照）**：
- 审批行从 0 单调增长到 **88,450**（`pending=14`、`claimed=2`、`completed_needs_review=899`、`completed_executed=38,901`、`completed_denied=30,944`、`completed_expired=8,843`、`completed_failed=8,847`），完全来自合成迭代（44,225 轮），无产品清理；`fixturePruned=0`、`productPruned=0`。
- 对应 SQLite 文件从 5.6 MiB 线性增至 **33.04 MiB**（WAL 峰值 3.95 MiB，关库后 WAL=0），但 Node heap/external/RSS 未随行数线性增长（见第 3 节）。**这是审批历史写入 SQLite 的预期落盘，不计为内存泄漏**；同时暴露缺失保留期 API 的长期后果（需 DEF-V14SOAK-001 修复）。

**empty（空夹具对照）**：全程 0 审批、0 夹具行、SQLite 12,288 B 恒定；RSS 82.5 → 87.8 MiB、heap 9.41 → 9.51 MiB 为进程空转基线。bounded/no-cleanup 相对 empty 的增量在启动/JIT 范围内，且不随 92 分钟时长持续扩大。

## 5. 结论与残余风险

- **结论**：V14 在 92.00 分钟真实墙钟、三臂合计 88,502 次迭代/采样 1,144 个样本中 **0 错误、0 密钥泄漏**；GC 后 heap/external/arrayBuffers/fd/activeResources 稳定，RSS 平台化，未发现 V14 新内存泄漏。bounded 与 no-cleanup 的差异定位在 SQLite 审批行落盘（bounded 依赖夹具清理，no-cleanup 保留 88,450 行、33 MiB 文件），未把夹具开销误判为产品泄漏；empty 对照提供空载基线。V14 无 retention API 的缺口（DEF-V14SOAK-001）与 memfs `rm/rmdir` 外部内存问题（DEF-V14C-001，本长稳未走 store 重开路径）是不同问题，均已单列。
- **残余风险**：
  1. 每段为独立 Node 进程（v14-soak 设计，与 V13 相同），观察的是分段内 RSS/heap 曲线与跨段累计，不是单一进程连续 92 分钟的 V8 堆曲线；跨段由 SQLite 承载状态。
  2. 13:04–13:07Z 的约 181 s 中断由 QA 清理误删临时依赖链接造成（已恢复续跑）；采样累计 5,520 s 达标，墙钟跨度 95.1 min 含该间隔。
  3. 三臂在约 1.3 核主机上并行、限速 9 次/秒；主机 CPU/定时器/RSS 不可换算为手机耗电、Doze 唤醒或真机 FPS。
  4. 长稳场景只驱动权限/动作/诊断/任务事件模块，不覆盖 Android WebView/通知渠道/memfs 插件 store 重开；不能替代真机与专项探针。
  5. bounded 臂的产品清理走夹具侧回退（`cleanupApi=null`），不能作为产品 retention API 的通过证据（DEF-V14SOAK-001 仍开放）。
