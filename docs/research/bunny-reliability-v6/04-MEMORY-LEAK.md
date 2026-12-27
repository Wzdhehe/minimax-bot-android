# 04 · Stage 3 内存泄漏判别（夹具 / 缓存 / GC / DB 页缓存分离）

- 工具：`soak/soak.mjs`（轨道 A/B）、`soak/track-c.mjs`（轨道 C）、`tools/analyze-soak.mjs`、`tools/fixture-footprint.mjs`。
- 证据等级：`EXECUTED_MOBILE`（真实 Node 产品模块 + 合成数据；无网络/模型/账号/设备）。
- 相关：`06-SOAK.md`（三轨原始结果）、`03-DATABASE-SCALE.md`（DB 规模与页缓存）、`results/soak-analysis-track{A,B,C}.json`、`results/fixture-footprint*.json`。

## 1. 结论摘要

1. **未发现产品侧内存泄漏证据**。三轨（120 min 连续 / 24×5 min 新进程 / 10,000 轮完整生命周期）中，所有随运行时间上升的内存都能被同一环境下的合成夹具 Map、V8 堆扩容或 SQLite 页缓存/WAL 定量解释。
2. **轨道 A**：139,192 轮，RSS 80.86 → 313.04 MiB、GC 后堆 10.15 → 190.30 MiB；按夹具实测 1,271.4 B/条，夹具 Map 预期占 GC 堆增长（180.14 MiB）的 **93.7%**（168.77 MiB），RSS 增长（232.18 MiB）的 **96.1%**（223.06 MiB）；残差 11.37 MiB（GC 堆，≈66 B/轮）与 9.11 MiB（RSS）为堆元数据/页缓存量级，同时 FD 恒 23、`activeResources` 恒 0、事件循环均值稳定、CPU 稳态。
3. **轨道 B**：24 段独立新进程（累计 120 min、139,597 轮、0 错误）；终态 RSS 均值 124.17 MiB（分段斜率 +22,731 B/段，24 段累计 +0.50 MiB）、终态 GC 堆均值 19.50 MiB（+7,328 B/段），**无跨进程累积**；每段水平 = 冷基线 10.15 MiB + 该段约 5,816 轮的夹具增量（≈7.05 MiB）+ 预热余量。
4. **轨道 C**：10,000 轮、64 槽位复用、19 次重启；预热（约 2,600 轮）后 GC 堆稳定在 12.21–12.47 MiB（均值 12.31）、RSS 117.72–120.60 MiB，FD 23、`activeResources` 0、`heapTotal` 48.6 MiB 封顶；**无随轮次累积**。
5. 因此不登记内存类缺陷（P0–P3 缺陷表中无内存项）；未验证面为 Flutter/设备端堆与 2 h 以上更长周期（`BLOCKED`/`UNKNOWN`，见 §8）。

## 2. 方法：如何区分“泄漏”与“看起来像泄漏”

1. **不以 RSS 首末差下结论**。三轨均按 30 s 采样，先 30 s 冷启动样本，再跳过前 15% 作预热期（`analyze-soak.mjs --warmupFrac=0.15`），对稳态窗口报告：首/末、最小值/最大值、四分段均值（quartiles）、按小时与每千轮的线性最小二乘斜率。
2. **GC 后保留量**：每 30 s 采样在记录普通内存指标后显式调用 `global.gc()`（`--expose-gc`）并记录 `gcRss` / `gcHeapUsed`；判断泄漏看 GC 后保留量是否持续抬升，而不是未回收的瞬时 `heapUsed`。
3. **夹具与产品分离**：`helpers/world.mjs` 是合成生命周期夹具，其中 `askStrings` Map 模拟 ask 字符串存储；轨道 A 每轮生成唯一 `askId='m-ask-'+r`（Map 无界增长），轨道 C 使用 `'m-ask-'+(r%64)` 复用 64 个槽位（有界，与产品"每个请求唯一一行、行随请求关闭而失效"的真实形态一致），轨道 B 每 5 min 起新进程。
   - 夹具自身的历史数组（`submissions/started/finished/events`）在每次采样前由 `world.trim(8)` 裁剪；采样在裁剪后做 GC，因此不会把这些数组算进保留堆。
   - 产品侧不存在等价的无限 Map（`bunny-permissions` 走 SQLite；`bunny-preview` 的 `inflightAsks` 在请求结束时删除；诊断/回执/笔记/简报/定时任务均为有界环或 DB 行）。
4. **夹具单位成本实测**：`tools/fixture-footprint.mjs` 用与轨道 A 相同的 `makePermissionAsk` 载荷构造 `Map<string,string>`，强制 GC 后测量 `heapUsed` 差值，并保留 `liveProbe` 防止 Map 被优化掉/提前回收。
5. **同环境对照**：三轨在同一沙箱（2 核、NAS 挂载、Node v22.19.0）先后/并行运行；DB 页缓存、WAL、NAS fsync 的常量在同一环境下比较，并用轨道 C 作为"无夹具增长"对照。
6. **SQLite 页缓存与 WAL** 单独看：`dbBytes/walBytes/dbTotalBytes`、`PRAGMA wal_checkpoint(PASSIVE)` 每 30 s 一次、结束时 `TRUNCATE`；RSS 中的 native 部分 ≠ V8 堆泄漏。

## 3. 夹具单位成本实测（`results/fixture-footprint*.json`）

| 运行 | 条目数 | 载荷 | sampleJsonChars | 强制 GC 后保留堆增量 | 每条约 | RSS 增量 |
|---|---:|---|---:|---:|---:|---:|
| `fixture-footprint.json`（默认） | 20,000 | `perm_fixture-i`（14 字符 id，轨道 A 最初测量口径） | 559 | 24,552,224 B（23.41 MiB） | **1,227.6 B** | +50,528,256 B（48.2 MiB） |
| `fixture-footprint-80k.json`（`--entries=80000 --payload=uuid --name=fixture-footprint-80k.json`） | 80,000 | `perm_<uuid>`（41 字符 id，与轨道 A 实际相同形态） | 586 | 101,710,152 B（97.0 MiB） | **1,271.4 B** | +134,434,816 B（128.2 MiB） |

- 两条实测一致：每条合成 ask 字符串（含 JSON 包装、Map 槽位、UTF-16 字符串开销）约 **1.23–1.27 KB**；轨道 A 使用的 `perm_<uuid>` 形态取 **1,271.4 B/条**作为归因口径（较保守的 1,227.6 B/条仅差 3.4%）。
- 80k 实测的 RSS 增量（128.2 MiB）明显大于堆增量（97.0 MiB），是 V8 为新堆页向 OS 保留映射的典型行为，也说明 **RSS 比 GC 堆更容易被夹具放大**。

## 4. 轨道 A（连续 120 min，夹具 Map 无界增长）

证据：`soak/trackA-120m/`（241 样本）、`results/soak-analysis-trackA.json`、`06-SOAK.md` §2。

| 指标（MiB，除注明外） | 首个样本 | 末样本 | 稳态四分段均值（15% 预热后） | 斜率（每千轮） |
|---|---:|---:|---|---:|
| `rss` | 80.86 | 313.04 | 157.90 / 200.96 / 243.62 / 287.80 | +1.44 MiB（+1,505,892 B） |
| `gcRss`（GC 后 RSS） | 81.70 | 313.04 | 157.99 / 200.92 / 243.73 / 287.90 | +1.44 MiB |
| `gcHeapUsed`（GC 后堆） | 10.15 | 190.30 | 56.03 / 93.83 / 131.58 / 170.38 | +1.28 MiB（**+1,337,946 B**） |
| `heapUsed` | 12.42 | 194.54 | 61.61 / 99.21 / 137.57 / 176.72 | +1.28 MiB |
| `heapTotal` | 17.87 | 236.12 | 85.86 / 127.71 / 168.96 / 212.13 | +1.39 MiB |
| `dbTotalBytes` | 0.26 | 120.72 | 33.66 / 58.40 / 83.33 / 108.88 | +0.84 MiB（约 909 B/轮） |

**与夹具预测对照（139,192 轮）**：

| 口径 | 夹具预测 | 实际观测增长 | 夹具占比 | 残差 |
|---|---:|---:|---:|---:|
| GC 后堆 `gcHeapUsed` | 139,192 × 1,271.4 B = **168.77 MiB** | 190.30 − 10.15 = **180.14 MiB** | **93.7%** | 11.37 MiB（≈66 B/轮） |
| `rss` | 139,192 × 1,680.4 B = **223.06 MiB** | 313.04 − 80.86 = **232.18 MiB** | **96.1%** | 9.11 MiB |
| 斜率（每千轮） | 1,271,400 B | 1,337,946 B | **95.0%** | 66,546 B/千轮 |

- 夹具预测用的单位成本来自同环境实测：80k 条 `perm_<uuid>` 载荷 = 1,271.4 B/条的 GC 堆保留量、1,680.4 B/条的 RSS 增量（`fixture-footprint-80k.json`）。
- 残差 11.37 MiB 与 V8 堆扩容/语句元数据同量级，**不构成泄漏证据**：若存在产品线性泄漏，残差应显著大于夹具预测并随 `rounds` 线性放大；此处夹具解释了 93.7% 的堆增长与 96.1% 的 RSS 增长，且残余斜率仅 ~66 B/轮（夹具预测的 5%）。
- 轨道 A 期间也**没有**其他资源恶化：`fds` 恒 23（min=max）、`activeResources` 恒 0、`loopDelayMeanMs` 32.7–37.1 ms（稳态均值 33.5 ms，斜率 −0.38 ms/h）、CPU 稳态 3.1% 单核、DB 线性（主库 116.74 MiB + 任务事件/权限各 139,192 行，≈909 B/轮）、收尾 `TRUNCATE` 后 WAL=0。
- 该轨的堆/RSS 增长由**夹具**决定（`helpers/world.mjs` 的 `askStrings` 每轮新增 `m-ask-<r>`）；产品侧真实形态由轨道 C 的 64 槽位复用对照验证。

## 5. 轨道 B（24 × 5 min 独立新进程）

证据：`soak/trackB-seg-01..24/`（每段 11 个样本、共 264 个）、`results/soak-analysis-trackB.json`、`06-SOAK.md` §3。

| 指标 | 24 段统计 | 分段回归斜率 |
|---|---|---:|
| 终态 RSS `finalRss` | 均值 **124.17 MiB**；最小 123.33 / 中位 124.04 / 最大 125.00 | **+22,731 B/段**（24 段累计 ≈+0.50 MiB，0.4%） |
| 终态 GC 堆 `finalGcHeap` | 均值 **19.50 MiB**；最小 19.26 / 中位 19.53 / 最大 19.62 | **+7,328 B/段**（24 段累计 ≈+0.17 MiB） |
| 终态 GC RSS `finalGcRss` | 均值 124.28 MiB；最小 123.33 / 最大 125.26 | +19,819 B/段 |
| 终态 `heapUsed` | 均值 24.15 MiB；最小 22.60 / 最大 25.90 | +49,608 B/段 |
| 峰值 RSS | 均值 124.80 MiB；最大 128.83 MiB | — |
| FD / `activeResources` | 264 个采样全部 **23 / 0** | — |

- **无跨进程累积**：首段与末段终态几乎相同（RSS 123.8 → 124.0 MiB；GC 堆 19.44 → 19.62 MiB），斜率仅为噪声量级；每段 0 错误、每段 DB 主库 4.83–5.05 MiB。
- **水平解释**：每段 5 min 约 5,816 轮，夹具 Map 新增 5,816 × 1,271.4 B ≈ **7.05 MiB**；冷启动基线 10.15 MiB + 夹具 7.05 MiB + 预热/堆余量 ≈ 观测终态 19.5 MiB（GC 堆）。轨道 A 在同等轮数（约 5,800 轮）时 GC 堆约 19–20 MiB，二者一致。
- 因此轨道 B 证明：反复起停进程不会留下逐次抬高的基线；每段终态水平由该进程自己 5 分钟的夹具增量决定（产品状态在进程退出时随进程结束）。

## 6. 轨道 C（10,000 轮，bounded 64 槽位 + 19 次重启；无夹具增长的对照）

证据：`soak/trackC-10k/`、`results/soak-analysis-trackC.json`、`06-SOAK.md` §4。

| 指标（MiB，除注明外） | 冷启动 | 预热后平台（轮次 ≥ 2,600 的 13 个样本） | 终值 | 判断 |
|---|---:|---|---:|---|
| `rss` | 80.20 | 117.72–120.60（均值 119.34） | 119.68 | 一次抬升后持平 |
| `gcRss`（GC 后 RSS） | 81.24 | 117.69–120.60（均值 119.31） | 119.23 | 与 RSS 同步，无隐性保留 |
| `gcHeapUsed`（GC 后堆） | 10.16 | 12.21–12.47（均值 12.31） | 12.21 | 平台内 ±0.26 MiB 波动，无单调增长 |
| `heapTotal` | 17.87 | 48.11–48.61（均值 48.47） | 48.61 | V8 一次扩容后封顶 |
| `fds` | 23 | 23（min=max） | 23 | 无 FD 增长 |
| `activeResources` | 0 | 0（min=max） | 0 | 无定时器/句柄滞留 |
| `dbTotalBytes`（MB 十进制见 06） | 0.24 MiB | — | 12.41 MiB | ≈1,277 B/轮，业务行一一对应；TRUNCATE 后主库 8.51 MiB、WAL 0 |

- 分析脚本口径（预热跳过 15%）：`gcHeapUsed` 稳态四分段均值 12.02 / 12.25 / 12.32 / 12.40 MiB，每千轮线性斜率 +45,784 B——平台段最大-最小仅 0.26 MiB，末值（12.21）还低于稳态均值（12.31）；与轨道 A 的每轮新增字符串形态形成直接对照。
- 19 次关闭并重开 SQLite + 所有 store 未产生新的保留堆台阶（采样曲线中无重启后的阶梯上升）。
- 结论：**轨道 C 未发现产品侧泄漏证据**；预热后保留堆与 RSS 均进入平台。

## 7. 哪些不是泄漏（已排除的常见误报）

| 现象 | 解释 | 证据 |
|---|---|---|
| 轨道 A RSS 从约 80 MiB 增长到二百余 MiB | 夹具 `askStrings` 每轮新增一条（约 1.27 KB/条），无界增长；轨道 C 同负载但 64 槽位复用无此增长 | §3、§4、§6；`fixture-footprint*.json` |
| 轨道 A `heapUsed`/`gcHeapUsed` 上升 | 同上（GC 后仍被 Map 引用）+ V8 为更大堆扩容的 heapTotal 余量（约 1.4×） | §4；`samples.jsonl` |
| 轨道 C 预热期 RSS 80→118 MiB | 冷启动后的 V8 堆扩容、SQLite 页缓存与语句元数据一次性建立；平台期（≥2600 轮）不再抬升 | §6；`samples.jsonl` 时间线 |
| `loopDelayMaxMs` 达到约 2.4 s | 30 s 采样点的显式 `global.gc()` 同步全回收 + 每 500 轮数据库关闭/重开/WAL checkpoint；不是业务路径常态延迟（mean 约 47 ms 来自每轮事务在 NAS 上的 fsync） | `06-SOAK.md` §6 |
| DB 文件增长 | 任务事件/权限/消息行按业务各写入一次（轨道 C：10,000 轮 → 各 10,000 行，约 1,277 B/轮）；WAL 每 30 s PASSIVE checkpoint，结束 TRUNCATE 归零 | §6、`03-DATABASE-SCALE.md` §2 |
| 基准中 50 ms 级 autocommit 延迟 | NAS 挂载盘 fsync 常量，与产品算法无关；同环境事务内追加 0.02 ms | `03-DATABASE-SCALE.md` §4、`17-ENVIRONMENT.md` |

## 8. 残余不确定性与建议

1. **未覆盖设备端/Flutter 堆**：无 Flutter/Dart 运行时，无真机；Flutter 的 ImageCache/ScrollController/页面缓存等只能在设备上验证（`15-DEVICE-ACCEPTANCE.md` B4/B5/B6、`02-RESOURCE-LIFECYCLE.md` §3）。
2. **轨道 A 仅 120 min**：更长时间（6 h/24 h）的缓慢增长需要 CI 夜间任务（`14-DEVELOPMENT-TASKS.md` DEV-V6-09）；本轮 120 min 已足以观察到平台或线性趋势（轨道 C 在 2,600 轮后进入平台）。
3. **夹具卫生**：`createLifecycleWorld` 的 `askStrings` 为无限 Map（刻意用于验证夹具归因）；后续长跑夹具若复用本 harness，应默认用有界池（如轨道 C 的 64 槽位）或在 `trim()` 中裁剪，避免把夹具内存误读为产品泄漏（`16-ARCHITECTURE.md` 改进项 6）。
4. **绝对内存不含 native 分配明细**：Node `process.memoryUsage()` 无法细分 SQLite 页缓存与 V8 堆外内存；本轮以 `gcHeapUsed` 判定 JS 泄漏、以 `rss - gcHeapUsed` 与 DB 大小交叉判断 native，未做 malloc 级剖析（无工具链，`BLOCKED`）。
5. **未发现需要申报的产品内存缺陷**（P0–P3 均无内存类缺陷）。

## 9. 复现

```bash
cd dsh-go/tooling/bunny-reliability/v6
export V6_RUNS=/workspace/review/v6-runs
node --expose-gc tools/fixture-footprint.mjs
node --expose-gc tools/fixture-footprint.mjs --entries=80000 --payload=uuid --name=fixture-footprint-80k.json
# 三轨运行命令见 06-SOAK.md §8；随后：
node tools/analyze-soak.mjs --label=trackA-120m --out="$V6_RUNS/results/soak-analysis-trackA.json"
node tools/analyze-soak.mjs --label=trackB --track=B --out="$V6_RUNS/results/soak-analysis-trackB.json"
node tools/analyze-soak.mjs --label=trackC-10k --out="$V6_RUNS/results/soak-analysis-trackC.json"
```
