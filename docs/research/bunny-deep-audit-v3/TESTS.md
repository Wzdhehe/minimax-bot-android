# TESTS.md — Stage 4 行为测试运行说明

对应任务：T-MCode-Bunny-Deep-Audit-V3 / Stage 4（T01–T18）。详细逐项记录见 `13-BEHAVIOR-TESTS.md`。

## 环境

- Node.js ≥ 22.19（本审计实测 v22.19.0），需要内置 `node:sqlite`（实验特性，运行时会打印 `ExperimentalWarning: SQLite is an experimental feature`，无害）。
- 无第三方 npm 依赖、无网络、无真实模型、无凭据；全部使用合成数据与 `node:sqlite` 内存库/临时文件库。
- 测试串行运行（`--test-concurrency=1`）；沙箱约 1.3 核，总耗时约 2.4 s。
- 本机 `node:sqlite` 的 FTS5 可用（T 系列当前未使用 FTS5；`BL-P1-05` 验收可用）。

## 运行

在仓库根执行：

```bash
# 单个文件
node --test --test-concurrency=1 \
  dsh-go/tooling/bunny-reliability/v3/tests/t01-task-completion-report.mjs

# 全部 T 文件串行
base=dsh-go/tooling/bunny-reliability/v3/tests
for f in "$base"/t*.mjs; do
  node --test --test-concurrency=1 "$f" || echo "FAIL $f"
done
```

期望结果：18 个文件、33 个用例全部通过（33 pass / 0 fail）。

## 测试清单

| 文件 | 用例 | 主题 | 证据等级 | 依赖的移动端真实模块 |
|---|---|---|---|---|
| `t01-task-completion-report.mjs` | 2 | 任务完成报告与主动汇报 | EXECUTED_MOBILE | `bunny-task-reports.mjs` |
| `t02-two-reports-summary.mjs` | 2 | 两报告合并汇总 / 模型不可用降级 | EXECUTED_MOBILE | `bunny-task-reports.mjs`、`bunny-chief-wake.mjs` |
| `t03-auto-review-rework.mjs` | 3 | 自动复核、返工、证据去重 | EXECUTED_MOBILE | `bunny-workbench.mjs`、`bunny-chief-evidence.mjs` |
| `t04-task-append-continue.mjs` | 2 | 追加幂等/排队/重开 | EXECUTED_MOBILE | `bunny-task-scheduler.mjs`（经 `_scheduler-world.mjs`） |
| `t05-task-failure-recovery.mjs` | 2 | 中断不重放、瞬时故障恢复 | EXECUTED_MOBILE | `bunny-task-scheduler.mjs`、`bunny-chief-autonomy.mjs` |
| `t06-preference-update-conflict.mjs` | 2 | 偏好分类、冲突替换、抑制 | EXECUTED_MOBILE | `bunny-preferences.mjs`、`bunny-notes.mjs`、`bunny-maintenance.mjs` |
| `t07-delete-history-consistency.mjs` | 2 | 删除历史清派生、保留 curated、候选消失 | EXECUTED_MOBILE | `bunny-context-store.mjs`、`bunny-child-sessions.mjs`、`bunny-notes.mjs`、`bunny-maintenance.mjs` |
| `t08-work-ledger-incremental.mjs` | 1 | ledger_delta add/update/close | EXECUTED_MOBILE | `bunny-context-compaction.mjs`、`bunny-context-store.mjs` |
| `t09-repeated-compaction-facts.mjs` | 1 | 三轮压缩事实/账本保留 | EXECUTED_MOBILE | `bunny-context-compaction.mjs`、`bunny-context-store.mjs` |
| `t10-model-window-switch.mjs` | 2 | 合成窗口 1M/512K/128K/32K 预算与锚点 | EXECUTED_MOBILE | `bunny-context-budget.mjs` |
| `t11-thinking-effort-switch.mjs` | 2 | effort 排位、reserve、锚点切换 | EXECUTED_MOBILE | `bunny-context-budget.mjs` |
| `t12-context-budget-insufficient.mjs` | 2 | 超窗报错、压缩不可行不调用模型 | EXECUTED_MOBILE | `bunny-context-budget.mjs`、`bunny-context-compaction.mjs`、`bunny-context-store.mjs` |
| `t13-tool-boundary-compaction.mjs` | 2 | 不完整/错配工具轮阻止 cutoff | EXECUTED_MOBILE | `bunny-context-compaction.mjs` |
| `t14-compaction-cancel.mjs` | 1 | 取消丢弃迟到输出、不重试 | EXECUTED_MOBILE | `bunny-context-compaction.mjs`、`bunny-context-store.mjs` |
| `t15-compaction-process-kill.mjs` | 1 | 真实子进程 SIGKILL、重启复用、投影自愈 | EXECUTED_MOBILE | `bunny-context-store.mjs`、`bunny-context-compaction.mjs`（子进程） |
| `t16-tool-catalog-budget.mjs` | 2 | 工具目录增减重算、锚点失效 | EXECUTED_MOBILE | `bunny-context-budget.mjs` |
| `t17-large-tool-result-offload.mjs` | 2 | 卸载可重取大结果、成对压缩 | EXECUTED_MOBILE | `bunny-context-budget.mjs`、`bunny-harness.mjs` |
| `t18-child-context-isolation.mjs` | 2 | 子上下文 owner/project/epoch 隔离、限制 | EXECUTED_MOBILE | `bunny-child-sessions.mjs`、`bunny-subagents.mjs` |

辅助文件：

- `_lib.mjs`：路径常量（`RUNTIME`、`TOOLING`）、`makeTurn/makeTurns/budget/model/summaryOutput` 等合成数据工具。
- `_scheduler-world.mjs`：从既有 `bunny-task-scheduler.test.mjs` 前 269 行提取的本地 fake world（fake repo/ingress/executor/permission ports）；**测试夹具**，不代表官方运行时，也不代表真实 Android ingress。

## 证据等级与官方 BLOCKED 说明

- 全部测试为 `EXECUTED_MOBILE`：执行移动端产品模块，依赖替身与合成数据。
- 官方 `MiniMax-AI/minimax-code@83d6ef82…` 侧为 `STATIC`：官方 TypeScript workspace 缺少 `node_modules`/构建产物，无法独立运行；本审计不安装 SDK、不下载依赖全量、不调用真实收费模型；且**禁止**重实现官方算法冒充官方测试证据。因此官方行为只引用 Stage 1–3 文档中的源码路径/行号。
- 每个测试文件头部注释（第 1–10 行）写明：执行对象、替身、真实产品函数、预期依据、证据等级、能证明/不能证明。新增测试请沿用该格式。

## 复跑记录（2026-12-27）

```text
t01 pass=2   t02 pass=2   t03 pass=3   t04 pass=2   t05 pass=2   t06 pass=2
t07 pass=2   t08 pass=1   t09 pass=1   t10 pass=2   t11 pass=2   t12 pass=2
t13 pass=2   t14 pass=1   t15 pass=1   t16 pass=2   t17 pass=2   t18 pass=2
TOTAL pass=33 fail=0
```

## 常见问题与边界

- `node:sqlite` 缺失/低版本 Node：测试直接导入失败（不是断言失败）；请升级 Node 至 ≥22.19。
- `ExperimentalWarning` 无需处理；不影响退出码。
- T15 会 `spawn` 真实子进程并在摘要请求在飞时 `SIGKILL`，使用系统临时目录；约 0.6 s；在极慢磁盘上可适当增大超时，但不要改成内存库（否则失去崩溃恢复意义）。
- `bunny-actions.mjs`、`bunny-preview.mjs`、`bunny-file-tools.mjs`、`bunny-permissions.mjs` 因 `mobile-runtime-bundle/node_modules` 缺 `re2js` 无法导入；v3 测试不导入这些模块。后续若要测它们，先解决依赖（属于开发任务，不是本审计范围）。
- 测试不读取真实用户数据、不访问网络、不产生凭据；临时文件只在系统临时目录与 `node:sqlite` 内存库中。
- 测试目前未纳入仓库既有 CI/回归清单（本审计禁止修改现有测试与 Actions）；接入建议见 `14-DEVELOPMENT-BACKLOG.md` 的 BL-P2-04，并遵循 `docs/qa/reliability-v2/TESTS.md` 的既有约定。
