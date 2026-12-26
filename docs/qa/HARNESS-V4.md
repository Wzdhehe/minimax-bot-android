# Bunny Agent Harness V4

起点为 b9ae001b002035d133cc0db90de065aa05d81d82，已同步后台唤醒和 Reliability V2 至 f3fd42f7f74de4d0ce1dbc1ef36e6dfbc943056c。集成保留调用者取消统一映射 broker_cancelled。

## 实现依据

- [MiniMax Code 执行循环](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/agent-core/src/pi-turn-runner/llm-retry.ts) 的瞬时故障分类、撤销未提交的流和取消传播。WebUI 的 runtime/harness/execution.ts 和 result-conversion.ts 用于对照继续会话及确定性失败处理。
- [官方任务清单工具](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/agent-tools/src/desktop/local-todowrite.ts) 与 harness/src/compaction/algorithm/todo-cadence.ts。沿用 todowrite 全量替换、四种状态、三档优先级和 15 轮提醒间隔。移动端仅在普通任务中提供，最多 32 项、4096 字符，每项 320 字符，最多一项执行中。工具事件报告数量，暂未提供独立列表 UI。

## 行为与限制

- Android 把限流、额度、超时、过载和连接异常映射为固定错误码。原生账号切换仍需原有明确额度判定。HTTP Retry-After 的整数秒最多等待 30 秒，超过范围或无法解析时停止本层重试。不会传递原始头、错误正文或账号信息。
- 同一模型步骤最多重试两次。部分输出仅在可回滚消费端和明确的网络中断、超时下重置。清空本步文字、思考、参数和调用索引，保留已完成工具结果。通用代理错误在已有事件后不重试。附件、手机或浏览器画面、审批续跑不进入重试。模型切换沿用 V3 的预算重算及检查点匹配。
- 重复观察两次后提示改换方法，持续停滞仍请求用户决定。任务写过清单且还有活动项时，首次收尾先提示核对，连续提前结束转为待答。新指令可覆盖旧清单。清单属于模型陈述，不能单独证明任务完成或替代独立复核。无清单的纯文本回答仍依赖原有验收机制。
- 复用只读恢复条件与写入回执。按任务保存脱敏清单和最多四个 read_deliverable 书签，七天过期，随任务删除。按需重读并校验整个切片摘要，版本变化即拒绝。PTC、网页、附件等结果仍限当轮使用。没有持久化一份文件内容。
- 稳定工具规则前置，设备状态、记忆和子任务提醒后置。预算重新规划不会消费掉子任务完成通知。任务统计新增 usageCoverage、estimatedFixedShare 和 estimatedMessageTokens。阶段统计仍使用原有计量表。没有测量真实供应商缓存收益。

## 复验

在仓库根目录使用 Node 24 运行以下命令。评测入口只使用脚本化模型，测试有重叠，不能把通过数直接相加。

```sh
node dsh-go/tooling/android-node-probe/benchmark-bunny-agent.mjs
node --test dsh-go/tooling/bunny-reliability/v2/scenarios/v2-01-model-faults.test.mjs
```

离线评测包含并发四个任务，每个任务通过现有 PTC 读取十份模拟报价并生成排序 CSV。在其中一个任务交付后注入网络中断，检查四份文件内容、任务隔离和单次重试。模拟的 Token 数与缓存比例仅用于计量断言。Linux SIGKILL 用例复查 SQLite 重启后的清单、书签及模型身份。

设备验收需在 Android 验证真实网络中断、系统回收、切换账号与相机或浏览器授权。复查同一交付不会重复写入，切换模型后旧检查点不再自动恢复，停止后不会继续发起请求。未构建 APK，未使用真实付费模型。

### 本轮实测

- Node 联合 635/635，通过 Kotlin 代理的 9 项包含在内。JVM 模型代理、请求体和 Web 定向 21/21。使用本地 MockWebServer，真实网络账号未参与。
- Agent Benchmark 21/21，含清单与分页 SIGKILL 后恢复。四个任务共 17 次模拟请求、12 次顶层工具调用、40 次 PTC 读取、1 次重试。四份 CSV 均比对全部内容。
- Linux Preview、Chief 和后台唤醒集成通过。包括只读进程恢复、限流后追加原任务、项目依赖、离线重启和重复唤醒。
- 首次合并 Reliability V2 后，V2-01 发现通用代理中断不应重放。调整后原有 26 项故障测试全部通过。V2-02 调度矩阵跑完 1/2/4/8 并发各 250 个任务，含预设失败和取消。V2-03 覆盖 100 到 100000 条历史消息、压缩取消和窗口缩小。
- Reliability V2 首轮 V2-01 至 V2-05 合计 38/39，唯一失败为上述通用断流问题。保留原断言，修正后单独复跑 V2-01 为 26/26。V2-04 的 8 阶段 208 次 Linux SIGKILL 均通过，V2-05 权限与工具一致性 7/7。
