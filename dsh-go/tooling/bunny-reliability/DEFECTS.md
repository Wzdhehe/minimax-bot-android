<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 可靠性缺陷清单（基线 68898b0）

审查基线：`Wzdhehe/minimax-bot-android@68898b0bb605b4b540c357ca3786381be99f0ddd`（`feat/t-plugins`）
发现环境：Linux 宿主 Node.js v22.19.0；真实产品模块 + 本地回环假 Provider + 真实 SQLite 状态机。
范围限制：以下缺陷仅由宿主模拟测试发现与复现；未在 Android 真机、Flutter、Kotlin/JNI、Gradle 或真实模型供应商环境验证。未修改任何产品源码或其他 Agent 负责的模块。

## 分级汇总

| 级别 | 数量 | 编号 | 说明 |
| --- | ---: | --- | --- |
| P0（阻断/安全绕过/数据丢失/凭据泄露） | 0 | — | 未发现 |
| P1（严重） | 1 | DEF-R1-01 | 重复完整 SSE function_call 事件导致同一工具启动两次 |
| P2（一般） | 1 | DEF-R4-01 | 主聊超过 10,000 条消息后历史状态全部降级 unknown，近期原始消息无法选择性删除 |
| P3（轻微） | 0 | — | 未发现 |

未发现 P0 与 P3 缺陷；未编造缺陷数目。两个缺陷均由正式的 `todo` 回归测试跟踪，不与通过用例混淆。

---

## DEF-R1-01 重复的完整 SSE function_call 事件会让同一工具启动两次

- **级别**：P1
- **状态**：已确认，待产品模块所有者修复；测试目录只提供最小复现，不修改产品源码。
- **产品源码位置**：
  - `dsh-go/tooling/android-node-probe/bunny-actions.mjs:1412-1414`：`openai-responses` 解析分支收到 `response.output_item.done` 且 `e.item?.type === 'function_call'` 时，每次都调用 `newAction(...)`。
  - `dsh-go/tooling/android-node-probe/bunny-actions.mjs:1302-1304`：`newAction` 直接 `actions.push(entry)`，没有按 `call_id` / `item.id` 去重。
  - `dsh-go/tooling/android-node-probe/bunny-actions.mjs:1542`、`:1579`：随后按 `actions` 列表逐个执行动作。
- **最小复现步骤**：
  1. 进入基线仓库根目录 `68898b0`。
  2. 执行：`node --test --test-name-pattern="duplicate complete SSE" dsh-go/tooling/bunny-reliability/scenarios/r1-model-faults.test.mjs`
  3. 测试中本地假 broker 在第一轮 SSE 中连续发送两条内容相同的完整事件：`{ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_dup', name: 'list_deliverables', arguments: '{}' } }`。
  4. 断言同一 `call_id` 只应出现一次 `started` 事件。
- **实际行为**：`started` 事件出现 **2 次**（断言失败信息：`2 !== 1`），同一工具调用被启动并执行两次。示例工具为只读的 `list_deliverables`；同一解析路径适用于所有模型工具，因此对写文件、外部写或需要审批的工具存在重复副作用/重复权限消费的风险。
- **预期行为**：同一 `call_id`（或同一 `item.id`）的重复完整 `function_call` 事件必须去重，只生成一个动作、只启动一次工具；若重复帧参数不一致，应显式拒绝或记录协议错误，而不是新增第二个动作。
- **触发条件与影响**：需要上游或代理重复发送完整事件（例如重连/重放/错误代理）；正常单帧场景不受影响。但它直接破坏工具至多执行一次的安全性，因此定为 P1。
- **修复建议**：
  - 在 `openai-responses` 分支维护已见 `call_id` 集合，或在 `newAction` 中按调用 ID 去重；优先保留首次到达的参数与事件序列。
  - 对重复 ID 且参数不同、或同一 ID 已在执行的动作，返回明确的协议错误/事件并阻止二次执行。
  - 增加正式回归测试覆盖重复 `output_item.done`、重复 `function_call_arguments.delta` 以及断线重连后重放；本目录现有 `todo` 用例可在修复后去掉 `todo` 转为正式用例。
- **备注**：测试为 `todo` 时已实际执行函数，因此该失败是真实失败，不是未执行占位。

---

## DEF-R4-01 主聊超过 10,000 条消息时所有历史条目变为 unknown，近期原始消息无法选择性删除

- **级别**：P2
- **状态**：已确认，待产品模块所有者处理；当前实现是主动 fail-closed。
- **产品源码位置**：
  - `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:110-142`：`sources(session, model)` 计算每条消息的历史状态。
  - `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:119`：`if (messages.length>=10000 || bytes>8*1024*1024) return new Map();`，在主聊消息数达到 10,000 或字节超过 8 MiB 时直接返回空 Map。
  - `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:153-159`：`reason(...)` 遇到 `unknown` 状态时返回锁定原因 `unknown`。
  - `dsh-go/runtime/minimax-bot-host/bunny-history.mjs:250-263`：`plan(...)` 在 `:260` 检查 `!reason(item,row,state)`，不满足时抛出 `version_conflict`，导致预览/选择性删除失败。
- **最小复现步骤**：
  1. 进入基线仓库根目录 `68898b0`。
  2. 执行：`node --test --test-name-pattern="DEF-R4-01" dsh-go/tooling/bunny-reliability/scenarios/r4-long-session-memory.test.mjs`
  3. 测试向主聊写入 10,002 条合成消息（5,001 个用户/助手回合），其中包含近期原始标记消息。
  4. 搜索近期标记得到条目，然后对它调用 `preview` / 选择性删除。
- **实际行为**：
  - 主聊所有搜索结果状态变为 `state: "unknown"`、`lock: "unknown"`；
  - `preview([recent.message_id])` 抛出 `version_conflict`（栈定位 `bunny-history.mjs:260` 的 `plan` 检查），因此无法仅删除这条近期原始消息；
  - 同一场景下 `clearPreview/`clearHistory` 清空整个主聊历史仍可执行（10,002 条全部清除），即只能整体清空，失去按条删除能力；
  - 主聊摘要覆盖状态/派生记忆的锁定信息也不可用。
- **预期行为**：主聊达到或超过 10,000 条消息后，近期的原始消息（未被摘要覆盖、仍属于可删除范围）应保持 `raw` / `outside` 状态，可以预览并选择性删除；至少应保留最近窗口的状态计算或提供明确的降级路径，而不是将所有条目降级为 `unknown`。
- **触发条件与影响**：主聊消息数超过 10,000 条或总字节超过 8 MiB。由于实现 fail-closed，不会误删已整理记忆（curated notes），但长会话用户的按条删除/摘要状态锁定能力退化，属于可用性与功能缺陷，不定为 P1。
- **修复建议**：
  - 不要因总条数超限直接返回空 Map；可只针对需要保护的范围（摘要覆盖的回合、近期窗口、受保护卡片）计算状态，或从最新的 N 条消息反向增量构建；
  - 若性能要求必须限制扫描量，应在 UI/接口层明确提示“超出范围不可按条删除”，并至少允许删除最近窗口内确定属于 `raw` 的消息；
  - 为 `bunny-history.mjs` 的 `sources()` 大历史路径补充 10k/50k 回归测试；本目录 `todo` 用例可在修复后转正。
- **备注**：`R4 >10,000 message main history loses summary state and selective deletion fails closed` 作为通过用例固化了当前 fail-closed 行为；`DEF-R4-01` 的 `todo` 用例描述期望行为。

---

## 非缺陷但需跟踪的事项

- **R6 BLOCKED**：Harness V2、Tool Runtime、Chief V2 在基线 `68898b0` 中不存在，按需求不臆造接口，标记为 `BLOCKED` 并记录 12 步接线需求与验收条件（见 `fixtures/r6-v2-acceptance.json`）。这不是产品缺陷，但三大 V2 合入后必须补跑联合验收。
- **R5 结束后的 `broker.openSockets`**：40 任务基准结束后假 broker 仍记录 1–4 个 keep-alive 空闲 socket，属 Node `undici` 有界连接复用；同进程活跃文件描述符始终为 23（增长 0），且 R1 原生 FD 子进程测试验证了超时/取消时真实 socket 关闭。因此不计为资源泄漏。
- **R4 `stats.messages`**：按产品语义统计的是 `data_json` 字节总和而非消息条数，测试按字节断言。
