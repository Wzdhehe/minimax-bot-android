# Bunny Deep Audit V3

T-MCode-Bunny-Deep-Audit-V3 的交付目录：以官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967` 为对照，深入审计移动端 `Wzdhehe/minimax-bot-android`（分支 `feat/t-plugins`，基线 `bf0c346062fe278a0be7203ca86ef613ccc5e0c8`）的 **Chief 主助手 / Memory 长期记忆 / Context 上下文压缩** 三个系统，并给出可执行行为测试、差异报告与开发任务清单。

- 审计日期：2026-12-27
- 本轮只新增：`docs/research/bunny-deep-audit-v3/`、`dsh-go/tooling/bunny-reliability/v3/`
- 未修改产品源码、Flutter/Kotlin/JNI/Gradle、既有测试及 V1/V2 测试、GitHub Actions、上游 pin、权限策略、`docs/HANDOFF.md`、总 Roadmap；未推送分支；未调用真实收费模型；未读取真实用户数据/凭据。

## 固定版本（五类来源不得混淆）

| 来源 | 标识 | 说明 |
|---|---|---|
| 官方 main | `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（2026-12-18T09:00:05Z） | 全部差异报告的官方对照基线 |
| 官方最新 release | `v0.8.5`（2026-12-07 发布） | commit 因 GitHub API 限流未解析，标 UNKNOWN |
| 移动端产品 fork pin | `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`（2026-10-31） | `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs`；无 Bunny 文件 |
| Preview 打包所钉官方快照 | `MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2`（2026-12-12） | Preview 使用自研宿主；9 处上下文核心目录/文件与官方 main 相同 |
| 移动端自研宿主 | `dsh-go/runtime/minimax-bot-host/bunny-*.mjs`、`dsh-go/tooling/android-node-probe/bunny-*.mjs` | 实际运行的产品代码；Stage 4 测试执行对象 |

## 阅读顺序

1. [15-EXECUTIVE-SUMMARY.md](./15-EXECUTIVE-SUMMARY.md) — 先看结论、差异统计、Top P0。
2. [16-ARCHITECTURE.md](./16-ARCHITECTURE.md) — Mermaid 架构/时序/状态/ER 图，理解官方与移动端两套系统。
3. [13-BEHAVIOR-TESTS.md](./13-BEHAVIOR-TESTS.md) — Stage 4 的 18 个测试项记录（逐项：执行模块、替身、真实产品函数、预期依据、实际结果、能/不能证明）。
4. [14-DEVELOPMENT-BACKLOG.md](./14-DEVELOPMENT-BACKLOG.md) — 给开发 Agent 的 P0/P1/P2 任务卡、官方模块复用评估、依赖/许可证/Node/原生依赖/隔离边界。
5. 分阶段报告与契约：
   - Chief：`01-CHIEF-ARCHITECTURE.md`、`02-CHIEF-PROMPT-ASSEMBLY.md`、`03-ASSIGNMENT-LIFECYCLE.md`、`04-CHIEF-GAP.md`、`chief-tools.json`、`chief-contracts.json`
   - Memory：`05-MEMORY-ARCHITECTURE.md`、`06-WORK-LEDGER.md`、`07-MEMORY-DATABASE.md`、`08-MEMORY-GAP.md`、`memory-schema.json`、`memory-contracts.json`
   - Context：`09-CONTEXT-ASSEMBLY.md`、`10-COMPACTION-ALGORITHM.md`、`11-MODEL-SWITCH.md`、`12-CONTEXT-GAP.md`、`context-budget.json`、`compaction-contracts.json`
6. [TESTS.md](./TESTS.md) — 如何运行/复跑 Stage 4 测试；[CHECKPOINT.json](./CHECKPOINT.json) — 进度与证据索引。

## 核心数字

- 差异报告：**47 项**（Chief 19、Memory 11、Context 17），状态分布：DIFFERENT 26 / PARTIAL 12 / MISSING 9，证据等级全部为 `STATIC`（官方 TypeScript 不可独立运行，详见 `13-BEHAVIOR-TESTS.md` §1）。
- 状态枚举仅使用 `ALIGNED | PARTIAL | DIFFERENT | MISSING | MOBILE_ADAPTED | UNKNOWN`；证据等级仅使用 `EXECUTED_BOTH | EXECUTED_MOBILE | STATIC | INFERRED | BLOCKED`。不输出主观完成百分比。
- Stage 4 行为测试：**18 个文件、33 个用例、33 pass / 0 fail**，全部 `EXECUTED_MOBILE`（移动端真实模块 + 本地替身 + `node:sqlite`）。
- 官方侧全部保持 `STATIC/BLOCKED`：官方 TS workspace 需要 `pnpm` 安装与构建，快照内无 `node_modules`/构建产物；且禁止自行重实现官方算法冒充官方证据。

## 目录结构

```text
docs/research/bunny-deep-audit-v3/
  01..16-*.md            研究文档与最终交付
  chief-tools.json       官方 39 工具 vs 移动端工具名册对照
  chief-contracts.json   Chief 关键契约
  memory-schema.json     记忆/账本表结构
  memory-contracts.json  记忆契约
  context-budget.json    上下文预算参数与来源
  compaction-contracts.json 压缩协议/状态/恢复契约
  CHECKPOINT.json        审计检查点（阶段、SHA、差异、测试结果、下一步）
  README.md / TESTS.md

dsh-go/tooling/bunny-reliability/v3/
  tools/                 parse_snapshot.py、build_chief_tools.py、update_checkpoint_stage2/3/4.py
  tests/                 _lib.mjs、_scheduler-world.mjs、t01..t18
```

## 运行测试

见 `TESTS.md`。最短命令：

```bash
cd <repo root>
for f in dsh-go/tooling/bunny-reliability/v3/tests/t*.mjs; do
  node --test --test-concurrency=1 "$f" || echo "FAIL $f"
done
```

要求 Node ≥ 22.19 且 `node:sqlite` 可用（沙箱实测 v22.19.0；FTS5 可用）。不联网、不调用真实模型、不需要凭据。

## 使用边界与已知限制

- 官方 `v0.8.5` commit 为 UNKNOWN；官方 `compact-context.ts` 内部、`conversation-search/precheck.ts`、计费归集与 UI 压缩提示、`space-tidy.service.ts` 内部、移动端全部删除入口是否调用 `invalidateHistory` 等保持 UNKNOWN（见 `12-CONTEXT-GAP.md` 附表与 `15-EXECUTIVE-SUMMARY.md` §5）。
- 移动端 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 缺 `re2js`，`bunny-actions.mjs`、`bunny-preview.mjs`、`bunny-file-tools.mjs`、`bunny-permissions.mjs` 不能直接导入；Stage 4 测试未依赖这些模块。
- 所有测试数据与模型窗口参数均为合成（1M/512K/128K/32K 等不假设对应真实在售模型）。
- 本目录只读不写产品代码；`14-DEVELOPMENT-BACKLOG.md` 的“建议修改文件”是后续开发任务的范围，不在本审计分支执行。

## 阶段压缩包（环境内路径）

`/workspace/qa-runs/deliverables/v3/`：`stage-1-chief.zip`、`stage-2-memory.zip`、`stage-3-context.zip`、`stage-4-tests.zip`；最终完整 ZIP 与 `SHA256SUMS` 位于同一目录。
