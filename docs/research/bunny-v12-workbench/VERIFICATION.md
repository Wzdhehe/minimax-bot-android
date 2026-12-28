# 验证记录（VERIFICATION）

> 本文件记录 **实际执行过** 的检查、命令输出摘要与未验证项。原型验证的是研究模型，不是移动端产品、Flutter UI 或真机行为。

## 基线与环境

| 项 | 值 | 核对方式 |
|---|---|---|
| 移动端 worktree | `D:/mbotapp-qa-v12-workbench`，分支 `qa/v12-workbench-research` | `git -C ... status --short --branch`、`git -C ... rev-parse HEAD` |
| 移动端基线 SHA | `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`（`fix/v10-combined`） | `git rev-parse HEAD` 实测 |
| 官方对照 SHA | `83d6ef829e74471eef2ab0adfac9fad361c71967`（`MiniMax-AI/minimax-code`，sparse checkout `packages` + `schemas`，docs 用 git show 读取） | `git rev-parse HEAD` 实测 |
| 移动端 pin 差异 | 移动端 `dsh-go/tooling/android-node-probe/bunny-preview.mjs:80` 注释的官方 pin 更早，非本次 83d6ef8 | 源码注释 |
| 运行时 | Node.js `v24.14.0`；Windows PowerShell 5.1 兼容命令；无 npm 依赖 | `node --version` 实测 |
| 网络/设备/凭据 | 未访问网络、真实模型、Android 设备、私聊记录或凭据 | 原型仅使用合成数据与标准库 |

## 已执行的检查与结果

### 1. 统一测试入口

```powershell
Set-Location dsh-go/tooling/bunny-reliability/v12-workbench
node run.mjs
```

最终一次实际结果（exit code 0）：

```text
ℹ tests 69
ℹ suites 0
ℹ pass 69
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 541.0216
```

按文件统计（逐文件重跑，均 exit code 0）：

| 测试文件 | tests | pass | fail | 覆盖模型 |
|---|---:|---:|---:|---|
| `tests/associations.test.mjs` | 8 | 8 | 0 | 任务/主聊显式关联、requestId 幂等、不猜测来源、报告/mention 双向定位 |
| `tests/experience.test.mjs` | 12 | 12 | 0 | 活动折叠、TUI 显示模式、长消息折叠、插件 mention、任务未读、官方读状态冲突 |
| `tests/integration.test.mjs` | 2 | 2 | 0 | 主聊→任务→steer→报告→未读串联；重启不重放 |
| `tests/queue.test.mjs` | 18 | 18 | 0 | 容量/槽位、FIFO、等待释放槽位、append/steer/interrupt/cancel/recover |
| `tests/quotes.test.mjs` | 9 | 9 | 0 | quote 归一化/清理、session-reference、#bunny 链接与代码段保护 |
| `tests/todos.test.mjs` | 10 | 10 | 0 | Todo 投影/提醒/校验/事件/面板选择 |
| `tests/usage.test.mjs` | 10 | 10 | 0 | 四类 provider 用量抽取、口径对比、压缩修复/展示 |
| **合计** | **69** | **69** | **0** | |

### 2. 报告引用校验（路径与行号存在性/范围）

```powershell
Set-Location dsh-go/tooling/bunny-reliability/v12-workbench
$env:OFFICIAL_REF = '<官方 83d6ef8 仓库路径>'
node run.mjs --verify-citations
```

等价单独运行 `tools/check-citations.mjs --root=<worktree 根>` 的实际结果（exit code 0）：

```json
{
  "docs": 7,
  "citationsChecked": 455,
  "worktreeFiles": 243,
  "officialFiles": 212,
  "failures": []
}
```

说明：校验器扫描本目录所有 Markdown 中反引号包裹的 `path:line` / `path:start-end` 引用，先在移动端 worktree 查找文件，再在官方对照树磁盘或 `git show HEAD:<path>` 中查找（覆盖 sparse checkout 的 docs），检查起止行均在文件行数范围内。它**不**校验引用内容与源码语义是否一致；语义由编写时逐条阅读核对，原型测试另行验证行为模型。

### 3. 工作树边界

- 仅新增：`docs/research/bunny-v12-workbench/` 与 `dsh-go/tooling/bunny-reliability/v12-workbench/`；未修改产品源码、原有测试、依赖、构建、CI、上游 pin 或签名。
- 未创建 `node_modules`、`results/`、`tmp/` 等临时产物；测试全部内存执行，不产生 C 盘缓存依赖。
- 提交/推送后由 git 状态与远端 SHA 复核（见下节/提交记录）。

## 验证过程中发现并修复的问题

1. **原型测试首轮 68/69**：等待态恢复的 `failLost` 路径漏记 `summary.failed`，且测试最初把“ask 仍待答复但已有 pending 输入”的恢复预期写错。核对 `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1818-1850` 的实际分支顺序（ask pending 先计入 waiting 并保持等待）后，修正实现计数与测试预期，重跑 69/69。
2. **引用校验首轮 19 处失败**：
   - 13 处为行号上界比文件总行数多 1（官方 session-reference.ts、task-panel.ts 与移动端 bunny_queue.dart 等引用），已改为实际总行数；
   - `bunny-chief-links.mjs` 实际位于 `dsh-go/tooling/android-node-probe/bunny-chief-links.mjs`，已纠正；
   - `session_attention_state.dart` 补齐 `dsh-go/app/lib/state/` 前缀；
   - 裸 services.ts 引用补齐官方完整路径。
   重跑后 `failures: []`。
3. **占槽语义复核修正**：复核 `packages/local-runtime-v2/src/service/assignment/contracts.ts:40-64` 与 `packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts:100-148` 后确认官方 `EXECUTING_ASSIGNMENT_STATES={queued,running}` 占槽、`WAITING_ASSIGNMENT_STATES={waiting_approval,waiting_answer}` 不占槽；复核 `dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1030-1162` 后确认移动端 `finishRound` 在进入等待态时同样 `releaseSlot` 并 `pumpLocked`，等待态不占槽，但未建立 round 的 `queued` 任务不占槽（官方非 `pendingStart` 的 `queued` 计槽）。据此修正原型 `mobileRoundHoldsSlot`/`setWaiting`/`resolveWaiting`、测试断言及报告 02/05 与 README 表述，重跑 69/69 与引用校验 0 failures。
4. **未改动任何产品代码**。

## 明确未验证项

| 范围 | 状态 | 说明 |
|---|---|---|
| Flutter `flutter analyze` / `flutter test` / APK 构建 | 未执行 | 研究任务不修改产品、不打 APK；原型不覆盖 Dart 代码 |
| Flutter Bunny UI 实际渲染/交互/性能 | 未验证 | Todo 面板、引用跳转、未读分割线、长消息折叠均为建议/原型模型 |
| Node 产品运行时（`bunny-preview.mjs`、`bunny-task-scheduler.mjs` 等） | 未运行 | 只读源码核对；原型是独立模型，不导入产品模块 |
| SQLite 迁移/事务竞争/崩溃点 | 未验证 | 原型使用内存 Map；真实 CAS、WAL、并发锁、进程 SIGKILL 未测 |
| 真实模型/网关/SSE/计费 token 与缓存字段 | 未验证 | 仅用合成事件测试抽取/合并口径 |
| Android 设备、独立 UID Node、adbd、权限策略 | 未验证 | 未连接设备、未读取凭据或私聊 |
| 官方 TUI/运行时执行 | 未验证 | 只读源码与 docs；Desktop 闭源 UI 未观察 |
| 现有 V4/V6/V11 可靠性套件、宿主集成脚本 | 未重跑 | 不属于本次研究范围；不能把历史结果当作本轮通过 |
| 文档/本地化同步检查 | 不适用 | 未改产品 l10n/guide/README 等 |
