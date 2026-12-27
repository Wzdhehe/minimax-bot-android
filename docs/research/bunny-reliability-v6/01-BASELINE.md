# 01 · 基线、范围与证据等级

- 任务：T-MCode-Bunny-Reliability-V6（独立深度可靠性 / 资源泄漏 / 长时间运行 / 官方实现对照）
- 仓库：`Wzdhehe/minimax-bot-android`（私有/公开以远端为准），分支 `feat/t-plugins`
- 冻结基线：`3eb06818ad3389ccb59612d82917d8f9d478d97d`（2026-12-27T02:45:00Z，`docs(bunny): record V6 scrolling benchmarks and device checks [skip ci]`）
- 干净工作树：`/workspace/review/repo-v6`（detached HEAD = 基线；未修改任何受版本控制文件）
- 运行根：`/workspace/review/v6-runs/`（结果、日志、原始证据、Soak 样本）
- 审查日期：2026-12-27 UTC
- 交付：`docs/research/bunny-reliability-v6/` 与 `dsh-go/tooling/bunny-reliability/v6/`，输出目录 `/workspace/output/bunny-reliability-v6/`

## 1. 基线状态

```text
$ git -C /workspace/review/repo-v6 log -1 --format='%H %cI %s'
3eb06818ad3389ccb59612d82917d8f9d478d97d 2026-12-27T10:45:00+08:00 docs(bunny): record V6 scrolling benchmarks and device checks [skip ci]
$ git -C /workspace/review/repo-v6 status --short
?? docs/research/bunny-reliability-v6/
?? dsh-go/tooling/bunny-reliability/v6/
```

- 该分支在冻结之后又出现后续提交（3d07257dd，仅 Flutter 顶栏配色与测试，`[skip ci]`）。冻结时该提交尚未到达，**不纳入基线**；本报告所有文件行号均基于 `3eb06818a`。
- 基线中与本轮审查直接相关的提交（均为基线祖先，已核对）：

| 提交 | 时间 (UTC) | 主题 |
|---|---|---|
| `dfb85987` | 2026-12-27T02:32:05Z | perf(bunny): index chat history and localize scroll updates [skip ci] |
| `c6d08d84` | 2026-12-27T02:36:02Z | perf(bunny): build worker timeline rows on demand and reuse event indexes [skip ci] |
| `870c6881` | 2026-12-27T02:41:41Z | perf(bunny): isolate streaming drafts and reuse mounted Markdown and thumbnails [skip ci] |
| `00b92664` | 2026-12-27T02:01:44Z | Keep project excerpts separate from decisions and avoid phantom brief revisions [skip ci] |
| `ba558377` | 2026-12-27T01:39:58Z | Let models select browser tools, preserve approvals and address V4 lifecycle findings [skip ci] |
| `15f27086` | 2026-12-27T02:21:04Z | Report on-demand Guest storage from actual APK manifest after V5 integration [skip ci] |

## 2. 修改边界（已核验）

本轮**只新增**以下两个目录中的文件，未改动产品源码、既有测试、CI、权限策略、上游 pin、既有审计报告、HANDOFF 与 Roadmap：

```text
docs/research/bunny-reliability-v6/
dsh-go/tooling/bunny-reliability/v6/
```

`git status --short` 在交付前只显示上述两个未跟踪目录；`full.patch` 由 `git add -N <两个目录> && git diff --binary` 生成，可在干净基线上 `git apply --check` 通过（见 `16-ARCHITECTURE.md` 之外的交付校验记录 `/workspace/output/bunny-reliability-v6/SHA256SUMS` 与 `VERIFY.txt`）。

## 3. 官方对照源码

| 来源 | 标识 | 本地位置 | 用途 |
|---|---|---|---|
| 项目固定上游 pin（fork 侧记录） | `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628` | `/workspace/review/v6-runs/official/fork-src`（tarball 选择解包） | 作为“项目所固定上游”的通用参照；该版本 `local-runtime-v2/src/service` 下**没有 bunny 目录** |
| 官方当前 main | `minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967` | `/workspace/review/v6-runs/official/official-src` | Stage 6 对照的官方主参照 |
| 移动端 Preview 运行时 pin | `787f87af8420e55fb7f3c51e254db696e6eb3ab2`（`dsh-go/tooling/android-node-probe/bunny-preview.mjs:80`） | 未单独拉取 | 记录在案；与 83d6ef82 的差异未核验，标 `UNKNOWN` |

官方 TypeScript 仓库在沙箱中缺少 `node_modules` 与构建产物，**不可运行**，因此官方侧结论最高为 `STATIC_CONFIRMED`；移动端 Node 运行时模块用真实代码执行，记 `EXECUTED_MOBILE`。

## 4. 证据等级与判定规则

只使用以下词表：

| 等级 | 含义 | 本轮适用对象 |
|---|---|---|
| `EXECUTED_MOBILE` | 在沙箱中真实执行移动端产品代码（Node 22.19 `node:sqlite` + 真实 `dsh-go` 运行时/探针模块），合成数据与本地替身只替换模型/网络/入口边界 | Stage 1、2、3、4、5 的 Node 侧测试与基准 |
| `EXECUTED_OFFICIAL` | 真实执行官方实现 | 本轮无（官方 TS 不可运行） |
| `EXECUTED_BOTH` | 两侧都真实执行 | 本轮无 |
| `STATIC_CONFIRMED` | 静态阅读源码 + 精确行号 + 调用链可复核，未运行 | 官方对照（Stage 6）、Flutter/Dart/Kotlin/Java/APK 代码、Stage 7 诊断白名单 |
| `SUSPECTED` | 有迹象但未确认，不作为缺陷 | 仅在需要时出现，本报告未使用 |
| `BLOCKED` | 环境缺工具链/设备，无法执行 | Flutter 测试、Kotlin/Gradle 构建、APK、真机 |
| `UNKNOWN` | 无法确认 | 真机耗时/功耗/温升；runtime pin 787f87af 与 83d6ef82 的差异 |

补充规则：
- 不把静态阅读写成“已运行”；不重写 Dart/Kotlin 算法冒充通过。
- 所有 Soak 使用真实墙钟；不以 RSS 首末差直接宣布泄漏（见 `04-MEMORY-LEAK.md`）。
- 缺陷必须给出文件 + 准确行号 + 关键函数 + 触发条件 + 实际/预期 + 复现次数 + 证据文件 + 修复建议 + 回归测试建议。

## 5. 阶段与交付物映射

| Stage | 内容 | 证据 | 主要文档 |
|---|---|---|---|
| 1 | 全项目资源生命周期审计 | 10/10 动态测试（`logs/s1.log`）+ 静态锚点 | `02-RESOURCE-LIFECYCLE.md`、`resource-inventory.json` |
| 2 | 会话数据库规模 100–100000 | `results/db-scale.json`（0 错误） | `03-DATABASE-SCALE.md`、`05-BENCHMARKS.md` |
| 3 | 三轨真实时长 Soak | `soak/trackA-120m/`、`soak/trackB-seg-01..24/`、`soak/trackC-10k/` | `04-MEMORY-LEAK.md`、`06-SOAK.md` |
| 4 | 30 个故障注入场景 | `results/s4-faults.jsonl`（30 场景、5752 次试验全部通过） | `07-FAULT-INJECTION.md`、`08-RECOVERY.md` |
| 5 | V5/V6 专项回归 | `tests/s5-v5-regression.test.mjs` 14/14；既有 255 项复跑通过（`logs/s5-existing-*.log`） | `09-V5-REGRESSION.md`、`10-V6-SCROLLING.md` |
| 6 | 官方实现对照（13 主题） | 全部官方侧 `STATIC_CONFIRMED` | `11-OFFICIAL-GAP.md`、`official-gap.json` |
| 7 | 诊断日志 12 类故障覆盖审查 | 静态 + 现有导出结构核对 | `12-DIAGNOSTICS-GAP.md` |
| — | 缺陷、任务、验收、架构、环境 | — | `13-DEFECTS.md`、`14-DEVELOPMENT-TASKS.md`、`15-DEVICE-ACCEPTANCE.md`、`16-ARCHITECTURE.md`、`17-ENVIRONMENT.md` |
| — | 汇总与索引 | — | `00-EXECUTIVE-SUMMARY.md`、`README.md`、`PLAN.md`、`CHECKPOINT.json`、`defects.json`、`benchmarks.json` |

## 6. 可复现性

所有新增测试/基准/Soak 均可从仓库根目录复现，统一入口：

```bash
node dsh-go/tooling/bunny-reliability/v6/run.mjs --resume
```

运行根由环境变量 `V6_RUNS` 指定（默认 `os.tmpdir()/bunny-reliability-v6`）。每条命令、参数、耗时与日志路径记录在 `dsh-go/tooling/bunny-reliability/v6/README.md` 与 `CHECKPOINT.json` 中。原始证据中的临时数据库位于运行根 `tmp/`，交付包只保留结果 JSON/JSONL 与日志，不含真实用户数据（全部为合成文本）。
