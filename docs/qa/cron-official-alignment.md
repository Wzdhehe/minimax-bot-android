<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 定时任务与官方实现对照

当前移动构建锁定 [MiniMax-AI/minimax-code 83d6ef82](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967)。更换锁定版本时应复核下列入口。Android 的账号、权限、SQLite 文件描述符和宿主通知仍由本机接管。

| 路径 | 官方入口 | 移动实现与差异 |
| --- | --- | --- |
| 单次时间 | `packages/agent-tools/src/shared/cron-schedule-input.ts` | Preview 直接调用 `parseOnceRunAtMs`，支持组合时长和指定时区的本地时间。额外拒绝无效日历日期和超出安全范围的时间。未注入官方模块的独立宿主测试仅支持基础格式。 |
| 列表和详情 | `packages/agent-tools/src/desktop/local-mavis-cron-adapter.ts` | 调用官方 listCrons 和 getCron。列表按创建时间和 ID 倒序翻页，详情才包含任务正文。兼容旧记录没有创建时刻的情况，保持稳定排序。当前只接入 Bunny。 |
| 创建时暂停 | `packages/agent-tools/src/desktop/local-cron-tools.ts` | 周期计划接受 enabled=false，审批标明新建并暂停。兼容布尔值及精确的字符串 true 和 false。单次计划在创建后单独暂停。 |
| 审批后回执 | `packages/agent-tools/src/desktop/local-mavis-cron-adapter.ts` 和 `packages/agent-tools/src/cron/tool-defs.ts` | 创建和更新按已提交快照复用官方 getCron 生成 response.task。单次计划返回冻结的 runAtMs，删除返回 response.success。保留移动端 cron_id 和 status。格式转换失败仅返回原回执，不重试写入。 |
| 执行记录 | `packages/agent-tools/src/desktop/local-mavis-cron-adapter.ts` 和 `local-mavis.ts` | 复用 `createLocalMavisCronAdapter().listCronSessions`，输出 `cron sessions` 和 `response.sessions`。仅向适配器提供查询权限。主聊变更仍要求审批。 |
| 分页 | `packages/local-runtime-v2/src/service/cron/orchestration/cron.service.ts` 和 `adapters/run.repository.ts` | 本机按创建时间、运行 ID 倒序读取。游标携带版本、任务范围与两个排序键。新记录保存实际创建、派发或失败时间。旧记录缺失创建时间时使用计划时刻，不补造派发时间。 |
| 暂停 | `packages/local-runtime-v2/src/service/cron/orchestration/lifecycle.ts` | 编辑没有显式启用时保持暂停。恢复跳过不确定的旧时段。 |
| 派发状态 | `packages/agent-tools/src/desktop/local-mavis-cron-adapter.ts` | delivered 表示已派发。工作结果需要查询对应任务或报告。手机端记录 missed 和 unknown，分别映射到 failed 和 pending，后者带 needs_review，不自动重试。 |

本机 Flutter 页面仍读取最近 50 条原生记录。对话支持单次、每天、单一周几和单一月日，不支持任意 Cron 表达式。仅通知的提醒没有工作会话。主聊列表保留当前时间和精简信息，避免一次注入所有任务全文。定时唤醒依赖宿主运行。

## 唤醒目标

官方 `packages/local-runtime-v2/assets/agents/bunny/agent.md` 设定 `scheduleTarget: main-conversation`。`local-cron-tools.ts` 在创建时绑定协调者。其 `system-prompt.md` 要求把 CronTask 当作系统事件，简单读取由主聊处理，有交付物或长时间执行才派工。定时事件不构成新的用户授权。

当前移动端工作计划仍按原产品要求启动独立任务或复用明确选择的工作会话，结果交回主聊。上述列表、详情与记录适配没有切换已保存的调度目标。

移动端依据仍在等待报告的运行记录注入官方 cron 唤醒提示。Linux Preview 连续三次调度都收到系统提示，报告交回后，同会话用户追加相同前缀也不会触发该提示。提示只说明事件来源，审批和权限仍由宿主原有机制处理。

## 复验

先按[插件构建说明](../../dsh-go/tooling/bunny-plugins/README.md)生成移动模块，再在仓库根目录运行以下命令。

```sh
node --test dsh-go/runtime/minimax-bot-host/bunny-schedules.test.mjs
node --test dsh-go/tooling/bunny-plugins/mobile.test.mjs
node dsh-go/tooling/android-node-probe/test-bunny-tools.mjs
```

专项核对跨时区输入、组合时长、同毫秒触发、跨计划游标拒绝、历史数据迁移、暂停改期和中断恢复。Linux Preview 使用本地模型套接字。Android 系统休眠、设备关机和真实服务仍需独立验证。
