<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Context Engineering V3

## P0-1 请求审计

产品基线 aee8e22c1。对照 [MiniMax Code 83d6ef829e74471eef2ab0adfac9fad361c71967](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967)，仅查源码，正式 pin 未改。阅读[工程笔记索引](https://code.minimax.cn/docs/techblog)及 01 子助手隔离、02 搜索后披露定义与 PTC、03 原文和摘要分离、04 后台结果按需读取、05 把时间从系统字段移到当前轮。官方路径相对 packages。

- agent-modules/system-reminder/src/blocks.ts 的 buildSlimAgentContextBlock 按角色装配 date，providers.ts 管理提醒。该 SHA 未找到同名 environment-prompt-composer，按 local-runtime-v2/src/service/turn-system/agent-host/preparation/environment-prompt-facts.ts 与 harness/src/agent-host/assembly-context.ts 区分环境、工具和轮次事实。
- agent-modules/context-manager/src/provider-budget.ts 将输出预留与输入上限分开。harness/src/compaction/algorithm 下的 background-cadence.ts、compact-context.ts 管理后台节奏与检查点。agent-tools/src/mcp-disclosure/tool-search.ts 负责工具发现。

下列路径以 dsh-go 为根，H 表示 runtime/minimax-bot-host，P 表示 tooling/android-node-probe。

| 路径 | 现有行为与风险 | 处理阶段 |
|---|---|---|
| app/lib/bunny/bunny_home.dart chat.send → P/bunny-preview.mjs /send → H/bunny-text-executor.mjs | extractTurns 读取配对消息。Space 名称与目标插在历史头部，编辑项目会改变旧前缀。消息 ID 用于查找，不应变成随机提示词 | P0-2 |
| 同一 executor 的主聊与 taskExecutor，含定时派生任务 | 先 prepareTurn 后 coordinate，角色、模型与 Cron 授权边界各自保留。重启只从已提交消息恢复，不能伪造缺失时间 | P0-2、4 |
| P/bunny-preview.mjs executeLeaf 与 P/bunny-actions.mjs work | 子助手沿用独立 history 和 grant，worker 单独提示。工具调用 ID 必须与返回匹配，不能重排或重新编号 | P0-3 |
| P/bunny-actions.mjs coordinateTurn | Ask、审批及恢复读入续轮数据，工具返回后重新进入 work。snapshot、报告、项目、助手句柄、记忆和行为偏好会改变当前 user，撤销后不能重放。旧轮临时提醒消失也是缓存断点 | P0-2、3 |
| P/bunny-rounds.mjs → P/bunny-actions.mjs planRequest/payload | 身份和指导跟随目录。PTC 改写 run_code，外部目录顺序和权限会改变 schema。四种协议分别序列化，消息前缀与 HTTP 字节顺序不同 | P1-1 |
| H/bunny-context-compaction.mjs → H/bunny-context-budget.mjs | 预估目录早于实际工具、媒体和提醒。最终请求超限与摘要模型失效需要单独处理，不能以删除原文兜底 | P0-4、P1-2 |
| P/bunny-actions.mjs streamedUsage → P/bunny-chief-policy.mjs | 供应商 usage、锚点与本地内容估算是不同量，缺字段不能当零命中 | P1-3 |

基线 Node 上下文与工具脚本 43/43。P/benchmark-context-v3.mjs 通过四协议 100、1000 轮模拟序列化。common 是相邻 [系统、工具、消息] JSON 的首个差异字节，previous 是上一份该序列长度。wire 是完整请求字节。heapDelta 为进程堆采样差，受 GC 影响。只测本地规划，真实 TTFT、缓存命中率和费用 UNKNOWN。

### 基线样本

~~~jsonl
{"apiFormat":"anthropic-messages","i":100,"common":31988,"previous":32061,"wire":32219,"toolBytes":22740,"meanBytes":28011,"heapDelta":2651376,"elapsedMs":183}
{"apiFormat":"anthropic-messages","i":1000,"common":110286,"previous":110360,"wire":110520,"toolBytes":22740,"meanBytes":67072,"heapDelta":13351720,"elapsedMs":2960}
{"apiFormat":"openai-completions","i":100,"common":33442,"previous":33515,"wire":33710,"toolBytes":24161,"meanBytes":29502,"heapDelta":-12784624,"elapsedMs":173}
{"apiFormat":"openai-completions","i":1000,"common":111740,"previous":111814,"wire":112011,"toolBytes":24161,"meanBytes":68563,"heapDelta":-10002392,"elapsedMs":2927}
{"apiFormat":"openai-responses","i":100,"common":32772,"previous":32845,"wire":33013,"toolBytes":23524,"meanBytes":28805,"heapDelta":1327928,"elapsedMs":168}
{"apiFormat":"openai-responses","i":1000,"common":111070,"previous":111144,"wire":111314,"toolBytes":23524,"meanBytes":67866,"heapDelta":12542928,"elapsedMs":2737}
{"apiFormat":"google-generative-ai","i":100,"common":33317,"previous":33392,"wire":33575,"toolBytes":22669,"meanBytes":28674,"heapDelta":-14021144,"elapsedMs":113}
{"apiFormat":"google-generative-ai","i":1000,"common":124215,"previous":124291,"wire":124476,"toolBytes":22669,"meanBytes":74035,"heapDelta":15378896,"elapsedMs":3391}
~~~

## P0-2 轮次事实

主聊与任务在 commitUserMessage 时只额外存 bunnyMinute（本地分钟、偏移和 ICU 区域名），原文与搜索、审批、派单参数不拼接。旧行没有字段就不补写。extractTurns、normalizeTurnMessages 传递该字段，planRequest 仅在发送副本中渲染。当前轮项目资料从执行器旧接口中的首条系统消息迁到当前请求尾部提醒。记忆、设备状态、审批和项目内容不进入时间字段。旧轮的动态提醒不重放，因此在旧轮正文之后仍会出现差异。当前设计不承诺清除用户或助手自己写进原文的同义表述。

保留原生探针接口和既有严格断言。首次测试发现执行器输入契约改变，已将投影下移到 coordinateTurn。ICU 可能返回 Katmandu 别名，用实际规范时区名精确校验，分钟与偏移固定。正文伪造保留标签只在模型副本转义。Node 107/107，通过时区切换、四协议撤销、历史、并发压缩与恢复检查。还需检查同轮能力变化、预算与原生传输。

## P0-3 开关矩阵

请求一旦交给 Provider 就不能撤回已发数据。表中“下次”指同一轮下个模型请求，“新轮”包含重启后按当前配置重建。执行阶段仍经过原审批、版本与宿主复查，不从旧消息授予能力。

| 配置 | 类型 | 下次 | 新轮及重启 |
|---|---|---|---|
| 图表、Skydive | 行为 | 重读，临时提示变化 | 读保存值 |
| PTC | Schema 与授权 | 关闭或代次改变回退 script，本轮不扩权 | 重建目录 |
| 内置浏览器 | 能力与授权 | 主聊和任务刷新状态，原位替换定义，撤销视觉则丢弃帧 | 查询宿主 |
| Phone Use | 能力与授权 | 活跃应用重查，切换目标移除工具和帧 | 重查应用和视觉能力 |
| MCP、设备连接器 | 能力与授权 | 与运行时列表取交集，执行仍验批准版本 | 重新发现 |
| Skills、插件、Ubuntu、MMX | 能力与执行权限 | 轮次快照，宿主拒绝失效授权，目录可能暂时陈旧 | 按宿主及插件清单重建，MMX 可用性仍由执行端决定 |
| 长期记忆、工作账本 | 数据与能力 | 重新读取，关闭记忆移除 remember，账本独立 | 读 SQLite |
| 子助手、复核、定时任务 | 调度与授权 | 已建轮次不扩权，复核与唤醒按调度时策略 | 按角色和配置建轮，Cron 保留独立边界 |
| 权限模式 | 安全 | 不改变已绑定批准目标，最终由执行端裁决 | 重新绑定 |
| 模型与思考 | 能力与预算 | 已开始的轮沿用选定模型，每请求重算 | 新模型预算 |

实际调用和 PTC 目录使用该请求广播的工具子集。四协议新增浏览器与 Phone Use 同时存在、原位刷新、切换应用和撤销测试。Node 227/227。Linux 主聊浏览器旧脚本缺少两次状态响应，新增精确六步序列校验后通过，审批、同租约和零派发断言保留。Phone Use 和 MCP 模拟桥通过。首次重建缺 WEBUI 目录参数，补上已固定的 78ff70e6 后成功。

## P0-4 发送前再准入

官方 agent-modules/context-manager/src/provider-budget.ts 以动态输出下限做硬准入，自动触发另算。移动端保留既有更保守的输出、思考预留、5% 安全量及 1 MiB 桥限制。对照 request-media.ts，在已解析附件跨模型重用时再次检查输入类型和协议，拒绝不支持的媒体；帧引用进入最终字节检查和 4800 Token 估算，真实视觉计费 UNKNOWN。

首次准备后若最终目录、临时状态、工具返回或媒体造成超限，按当前角色的实际请求尾部重新计算旧历史容量，交回原有串行压缩器。只允许收紧，换入更短的已完成历史，不改进行中的用户决定和工具对。摘要也预留传输空间。能力突然变化时先复查记忆版本与 PTC，重算一次，持续变化拒绝发送。单条用户消息或不可拆的回合超限、无法得到有效摘要时安全失败，不保证任意上下文都能塞进小窗口。

Node 122/122，含四协议 1M → 128K → 32K、思考、帧字节、摘要后重试、SQLite 保留原文、异步读取期间关闭记忆。P0-3 的七组 Linux Preview 最终均通过。剩余工作按工具披露、压缩协同、统计、独立复查顺序继续。

## P1-1 延迟加载

官方 packages/agent-tools/src/mcp-disclosure/tool-search.ts 区分 select:、关键词、直接调用和 mcp_invoke。移动端不假设四种协议都支持原生工具引用。保留已有按会话、服务版本和有效期绑定的 MCP tool_search → mcp_invoke；远端及插件的完整工具定义仍只在搜索结果中出现。服务枚举按固定顺序输出。

新增 discover_tools 兼容层，按名称或关键词发现低频文件夹管理、模型管理、项目更新、重排计划和 MCP 资源、提示工具。首次请求保留核心工具和可发现名称，命中后下一请求附上原始 Schema，调用继续走原审批。PTC 只看到已广播且可读的工具。最多 32 个运行中会话，仅缓存名称和定义摘要，变更权限模式、模型或目录重新校验，缺失的工具不能复活。重启冷加载。子助手、恢复白名单和直接处理限制优先。

Node 133/133，四协议真实序列化和复用、撤销、变更、不同任务隔离通过。1000 轮第一版测量显示每轮都重复相同分钟会扩大历史，下一阶段合并相邻相同分钟。MCP 原生延迟协议与在线费用 UNKNOWN。

## P1-2 压缩协同

同步远端 7f1be2b6，保留 ARM64 发布流程，未运行构建。七组 P1-1 Linux Preview 全部通过。

对照 packages/harness/src/compaction/automatic-context-compactor.ts、execution/checkpoint-shared-prefix.ts 与 algorithm/compact-context.ts。完成轮次的原始分钟仍存于每条用户消息，发往模型的相邻同分钟只注一次，压缩后首个保留轮次重新显示时间。后台失败按会话、模型、代次、摘要版本退避 2–60 秒，最多保留 64 项，硬上限和新版本不受此延时限制。继续使用原有单写者、五段摘要、账本增量、任务摘要、来源校验与 SQLite 检查点。未对复核、唤醒或返工增加配额。

仅在发送前紧急重算且首段消息可逐项对齐、无设备或外部授权目录等条件下复用系统、工具 Schema、投影历史，在末尾附检查点控制。摘要入口不派发动作，四协议若产生工具调用则丢弃该次文本，退回无工具独立请求。后台预压缩在最终目录生成之前启动，仍用独立形态。当前图片和附件沿用现有描述检索与受控引用，不将二进制、临时帧或授权作为长期事实。无法保证语义摘要还原全部附件细节。Node 164/164，含回退、撤销、恢复和摘要失败退避。下一项为内部指标与诊断导出。

## P1-3 诊断

同步 f4725696c、e5eeb1364 的 ARM64 相关改动。未修改发布链。P/bunny-chief-policy.mjs 在实际流池准入时开始计时，P/bunny-context-metrics.mjs 只保留最近 16 次计数及 32 个会话的进程内带密钥摘要。每次至多对比 2048 条投影消息，导出首个变化类别与消息下标，不导出摘要、标识或正文。Flutter 只在 BunnyClient 的 state 接收点和 BunnyLog 的导出白名单接线，不改业务界面。报告取最后一次状态同步的数据。

input、output、cacheRead、cacheCreation 取供应商事件。uncached 为输入减读取和单列创建量，Anthropic 缺创建量或缺缓存读取时不推断。estimated 系列为本地估算，count、before、after 为本进程已提交压缩次数及累计被压缩文本和摘要估算。firstTokenMs 为首个可见正文、思考或工具增量时间，elapsedMs 为流准入至结束时间。未返回数据为 null。没有用本地一致性推断真实缓存命中率。Node 98/98，Flutter 诊断 5/5（DSH_TEST_FONT_DIR 指向已有 Noto 字体）。

### 与 P0-1 比较

同一 1M 模拟窗口、合成短对话、相同的偏好交替；新版本带同一分钟的时间元数据，覆盖同一分钟高频发送的场景。工具选择固定，未执行低频发现。两版都只跑 planRequest 和序列化，不经过网络、诊断或摘要调用，压缩触发次数均为 0。负堆变化代表 GC，单次计时不能代表设备加速。下表字节均为本地 JSON，差异尾长为 previous 减 common，均值为重复发送的完整请求平均字节数。

|协议与轮次|首个差异位置|差异尾长|平均请求|工具定义|末次请求|堆变化|累计毫秒|
|---|---|---|---|---|---|---|---|
|anthropic-messages 100|31988 → 30972|73 → 59|28011 → 26981|22740 → 21641|32219 → 31189|2651376 → 3884096|183 → 112|
|anthropic-messages 1000|110286 → 109271|74 → 59|67072 → 66042|22740 → 21641|110520 → 109490|13351720 → 1667776|2960 → 2849|
|openai-completions 100|33442 → 32281|73 → 59|29502 → 28327|24161 → 22917|33710 → 32535|-12784624 → 3171040|173 → 90|
|openai-completions 1000|111740 → 110580|74 → 59|68563 → 67388|24161 → 22917|112011 → 110836|-10002392 → 3617224|2927 → 2725|
|openai-responses 100|32772 → 31676|73 → 59|28805 → 27695|23524 → 22345|33013 → 31903|1327928 → 9665656|168 → 113|
|openai-responses 1000|111070 → 109975|74 → 59|67866 → 66756|23524 → 22345|111314 → 110204|12542928 → -1427016|2737 → 2686|
|google-generative-ai 100|33317 → 32311|75 → 61|28674 → 27654|22669 → 21580|33575 → 32555|-14021144 → 11016976|113 → 107|
|google-generative-ai 1000|124215 → 123210|76 → 61|74035 → 73015|22669 → 21580|124476 → 123456|15378896 → 6174440|3391 → 3353|
