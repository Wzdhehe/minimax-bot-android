# bunny-reliability/v12-workbench · 独立研究原型与测试

> 独立研究产物，**不是产品代码**：不导入产品模块、不修改产品源码/权限策略/依赖/CI，不访问网络、真实模型、设备或凭据。
> 基线：移动端 `fix/v10-combined` @ `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`；官方对照 `MiniMax-AI/minimax-code` @ `83d6ef829e74471eef2ab0adfac9fad361c71967`。
> 报告见 [docs/research/bunny-v12-workbench](../../../../docs/research/bunny-v12-workbench/README.md)。

## 目录

```text
model/associations.mjs   任务 ↔ 主聊消息关联：显式 sourceMessageId、report/mention 双向定位、不猜测
model/quotes.mjs         引用 quote 归一化/删除清理、session-reference、#bunny 链接与代码段保护
model/todos.mjs          官方 Todo 投影/提醒口径、TUI 面板选择、移动端 checklist 校验与事件投递
model/queue.mjs          槽位/状态优先级、追加幂等、steer 边界、interrupt/cancel、重启恢复
model/usage.mjs          四类 provider usage 抽取、官方/移动口径、pi usage、压缩三态与过期修复
model/experience.mjs     活动折叠、TUI 显示模式、长消息折叠、插件 mention、任务未读与读状态版本
tests/*.test.mjs         node:test 用例（69 项）
tools/check-citations.mjs 校验报告中所有 `path:line` 引用存在且行号在文件范围内
run.mjs                  统一入口
```

## 运行

```powershell
Set-Location dsh-go/tooling/bunny-reliability/v12-workbench
node run.mjs
```

可选校验报告引用（需要官方对照树；sparse checkout 的 docs 会回退到 `git show HEAD:<path>`）：

```powershell
$env:OFFICIAL_REF = '<本地 minimax-code pin 83d6ef8 仓库路径>'
node run.mjs --verify-citations
```

无 npm 依赖；仅使用 Node.js 标准库与 `node:test`。测试只使用合成数据与内存对象，不访问真实账号或私聊内容。

## 与产品的边界

原型验证的是**建模后的契约**（状态转换、边界拒绝、口径公式、引用解析、恢复不重放），不能替代产品级测试或真机验证：
- 不运行 Flutter、Node 产品运行时、Android、adbd、SQLite 或真实模型网关。
- 不覆盖 UI 布局、滚动性能、真实 SSE 断流、数据库事务竞争、文件系统与权限。
- 每个模块头部注释给出其镜像的产品/官方源码位置；产品细节以报告中的 `path:line` 证据为准。
