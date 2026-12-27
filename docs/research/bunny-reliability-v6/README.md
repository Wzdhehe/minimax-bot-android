# Bunny Reliability V6 · 审查报告与证据索引

- 任务：T-MCode-Bunny-Reliability-V6（独立深度可靠性 / 资源泄漏 / 长时间运行 / 官方实现对照）
- 基线：`Wzdhehe/minimax-bot-android` 分支 `feat/t-plugins` 的 `3eb06818ad3389ccb59612d82917d8f9d478d97d`（2026-12-27T02:45:00Z）
- 证据等级：Node 侧真实执行 `EXECUTED_MOBILE`；官方 TS `STATIC_CONFIRMED`；Flutter/Kotlin/Java/APK/真机 `BLOCKED` / `UNKNOWN`（沙箱无工具链、禁止连手机）
- 结论速览：**唯一确认缺陷 DEF-V6-001（P3）**；30 个故障场景 5,752 次试验全过；三轨真实墙钟 Soak（120 min 连续 139,192 轮 / 24×5 min 新进程 139,597 轮 / 10,000 轮完整生命周期，合计 288,789 轮 0 错误）与 10 万条 DB 规模基准完成；官方对照 13 主题全部静态核实并给出四类结论。

## 文档目录

| 文件 | 内容 |
|---|---|
| [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md) | 执行摘要：结论、关键数字、缺陷、阻塞与下一步 |
| [01-BASELINE.md](01-BASELINE.md) | 基线、修改边界、官方源码版本、证据等级规则 |
| [02-RESOURCE-LIFECYCLE.md](02-RESOURCE-LIFECYCLE.md) | Stage 1：全项目资源生命周期审计（Node/Flutter/Android/Ubuntu） |
| [03-DATABASE-SCALE.md](03-DATABASE-SCALE.md) | Stage 2：100–100000 消息数据库规模测试 |
| [04-MEMORY-LEAK.md](04-MEMORY-LEAK.md) | Stage 3：内存泄漏判别（夹具/缓存/GC/DB 页缓存分离） |
| [05-BENCHMARKS.md](05-BENCHMARKS.md) | 基准汇总（DB 规模、Soak 吞吐与事件循环延迟、夹具单位成本） |
| [06-SOAK.md](06-SOAK.md) | Stage 3：三轨真实时长 Soak 原始结果与分析 |
| [07-FAULT-INJECTION.md](07-FAULT-INJECTION.md) | Stage 4：30 个故障注入场景与不变量 |
| [08-RECOVERY.md](08-RECOVERY.md) | 崩溃一致性与恢复语义、观察项 |
| [09-V5-REGRESSION.md](09-V5-REGRESSION.md) | Stage 5：V5/V6 专项回归（14 新用例 + 既有 255 项复跑） |
| [10-V6-SCROLLING.md](10-V6-SCROLLING.md) | V6-A 滚动/索引/渲染复用静态核对（Flutter 动态 BLOCKED） |
| [11-OFFICIAL-GAP.md](11-OFFICIAL-GAP.md) | Stage 6：官方实现对照（13 主题、四类结论） |
| [12-DIAGNOSTICS-GAP.md](12-DIAGNOSTICS-GAP.md) | Stage 7：诊断日志对 12 类故障的覆盖与隐私红线 |
| [13-DEFECTS.md](13-DEFECTS.md) | 缺陷清单（DEF-V6-001 + 观察项 + 已排除项） |
| [14-DEVELOPMENT-TASKS.md](14-DEVELOPMENT-TASKS.md) | 开发任务清单（P1–P3，含验收标准） |
| [15-DEVICE-ACCEPTANCE.md](15-DEVICE-ACCEPTANCE.md) | 真机/构建验收清单（本轮未执行，UNKNOWN/BLOCKED） |
| [16-ARCHITECTURE.md](16-ARCHITECTURE.md) | 架构审查与改进建议 |
| [17-ENVIRONMENT.md](17-ENVIRONMENT.md) | 环境、资源约束、限制与脱敏 |

## 机器可读文件

| 文件 | 内容 |
|---|---|
| `defects.json` | 缺陷（1）× 观察项（3）× 已排除项 |
| `benchmarks.json` | Stage 2/3/4 全部基准与 Soak 统计（由 `tools/build-benchmarks.mjs` 从原始结果生成） |
| `resource-inventory.json` | 18 类资源：创建点、释放点、恢复、风险、验证用例 |
| `official-gap.json` | 13 个官方对照主题、分类、证据与建议 |
| `CHECKPOINT.json` | 最终检查点（阶段状态、证据路径、resume 命令） |
| `PLAN.md` | 执行计划书（本地保存版拷贝） |

## 工具与复现

- 工具目录：`dsh-go/tooling/bunny-reliability/v6/`（`run.mjs`、`tests/`、`bench/`、`soak/`、`helpers/`、`fixtures/`、`faults/`、`tools/`、README）
- 一条命令：`node dsh-go/tooling/bunny-reliability/v6/run.mjs --resume`（重跑未完成的非 Soak 阶段）
- 校验：`node dsh-go/tooling/bunny-reliability/v6/tools/check-refs.mjs`（205 条 file:line 引用全部可解析）；`tools/sanitize-check.mjs`（0 命中）

## 交付物（`/workspace/output/bunny-reliability-v6/`）

- `bunny-reliability-v6-final.zip`：本目录 + 工具目录 + 证据摘要
- `stage1.zip` … `stage7.zip`：各阶段独立包
- `full.patch`：仅新增 V6 两目录的二进制安全补丁（可在干净基线 `git apply --check`）
- `SHA256SUMS`、`VERIFY.txt`：校验和与验证记录
- 独立副本：`00-EXECUTIVE-SUMMARY.md`、`13-DEFECTS.md`、`14-DEVELOPMENT-TASKS.md`、`15-DEVICE-ACCEPTANCE.md`、`defects.json`、`benchmarks.json`
