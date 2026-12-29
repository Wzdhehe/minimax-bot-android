# V14 禁用开关验收契约（预置于 V13 基线 `20d96ca6`）

- 状态：**预置契约**。V13 基线 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` 中尚不存在 V14 禁用开关；本文件先固定“V14 集成 SHA 到达后必须逐项留证”的验收标准，不假设开关名称/默认值/实现位置。
- 适用范围：V14 集成后 UbuntuHost、TaskBroker、WorkerClient、bunny-ubuntu-runtime、Dart 设置页/自动授权/插件桥、Kotlin 通道与插件技能在“禁用”及“重新启用”两种状态下的行为。
- 通用原则：禁用必须在**原生边界**（TaskBroker/UbuntuHost/工具暴露层/通道）强制生效；仅在 UI 隐藏入口或在提示词里要求模型不要使用，一律判失败。

## 0. 到达 V14 后先填“开关事实表”

不得凭猜测写测试。收到 V14 集成 SHA 后，先比对 `20d96ca6..<V14 SHA>`，填写下表并写入 `docs/research/v14-guest/evidence/v14-switch-manifest.json`（脱敏，不含密钥）：

| 字段 | 要求 |
|---|---|
| `baseline_sha` / `v14_sha` | 完整 40 位 SHA |
| `switch_keys` | 开关在 Kotlin/Java/Dart/Node/配置中的准确键名、默认值、存储位置（SharedPreferences/环境变量/构建标志等） |
| `default_state` | 全新安装默认禁用；升级安装的迁移规则（若无 V14 说明，按默认禁用验收） |
| `enforcement_points` | 开关生效的源码文件:行号：至少覆盖原生 TaskBroker/UbuntuHost、通道入口、Node 工具暴露/connect、设置页与插件页 |
| `error_code` | 禁用态直接调用通道时返回的稳定错误码（以 V14 实现为准并记录；若未定义按失败处理） |
| `reload_semantics` | 开关切换是否需要重启进程/重建 broker，或支持热切换 |

若无法定位开关或默认值不是禁用：直接判 D0 失败并向主控报告，不进入后续项。

## 1. 契约条目

每条必须记录：设置方式、操作步骤、期望、实测、证据文件；缺工具、跳过、仅静态推断均不得记为通过。

### D0 开关事实与默认禁用
- 在全新配置（无旧偏好、无环境变量）下启动任意进程，导出开关状态：必须为“禁用”。
- 记录 V14 与 V13 基线差异中与开关相关的全部文件/行号；确认不存在默认开启的隐藏后门（如构建常量/环境变量默认 true）。
- 升级路径：若配置中无该键（V13 旧用户），行为必须等同禁用，直到用户显式启用。

### D1 禁用态零暴露（工具/提示词/插件技能）
- 正常任务轮次（非 recovery/peerWake）调用 `connect`：返回的 `tools` 中不得含任何 Ubuntu 工具（`ubuntu`、`ubuntu_read/write/edit/grep/glob/export/skill` 等）；系统提示中不得出现 managed offline workspace/Ubuntu 指令；插件技能缓存 `skillRows` 不得出现 Ubuntu 技能行。
- 同一轮次不得发起任何 Ubuntu 的 `open/plan/run/append/take/extend/release` RPC；若实现选择发 `status`，也必须走纯探测（不构造 TaskBroker、不创建 `ubuntu-v2`/cache/transfer 目录、不调用 `getNoBackupFilesDir`/`ActivityManager`/assets/bind）。
- 证据：禁用态工具清单快照（JSON，脱敏）、Node 运行测试的调用记录（断言无 ubuntu stream 调用）、`grep` 证明提示词无 Ubuntu 段落。

### D2 禁用态直接通道调用拒绝
- 绕过 UI 与模型，直接调用通道/方法：`open`、`plan`、`run`、`append`、`take`、`extend`、`review`、`approve`、`automatic`、`grantTask`、`revoke`（以及设置页的 `status`/`release` 按其设计允许的探测路径）。
- 期望：变更类操作全部返回稳定的拒绝错误码（来自开关事实表 `error_code`）；不创建/不占用工作区，不启动引擎（`engines=0`），暂存目录为空；不新建 `ubuntu-v2`/cache/transfer/jobs 目录；不 bind 服务、不读资产。
- 若 `status` 在禁用态仍允许：仅验证其为纯探测（无目录/无 broker/无 bind/无资产读取），实现若直接拒绝也可接受，但错误码必须稳定并记录。

### D3 旧审批与旧 lease 禁用后不可执行
- 步骤：启用态下创建任务 A（open → plan → approve，获得 lease 与 approval/proof，记录假引擎调用数）→ 不执行 run → 切换为禁用（原位切换并另测一次冷重启）。
- 期望：`run(A, lease, approval)`、`review(A, id)`、`approve(A, id, proof)`、`automatic`、`grantTask`、`append`、`take` 全部拒绝（`approval_expired`/`workspace_lost`/禁用错误码之一，记录实际）；`engines` 不增加；暂存/输出清理；随后重新启用并重启后，A 的旧 lease/approval 仍必须被拒绝（不得复活旧审批）。

### D4 进行中任务被禁用时的清理与取消
- 启用态启动延迟响应的假引擎任务（如 30 s 运行中）→ 翻转禁用。
- 期望：进行中的 `run`/等待必须在有限时间内结束并返回失败（记录尾延迟，不挂死）；假引擎 `stop()` 被调用且 `dead=true`；`occupied=false`；暂存文件清零；后续 `open` 被拒绝；旧定时器/回调不得再启动引擎或重建任务。
- 若实现规定“禁用仅对下一次任务生效、不打断进行中任务”，必须在开关事实表与契约偏差记录中显式声明并由主控接受；默认按本项要求（立即清理）判定，不默认放宽。

### D5 重启一致性
- 连续两次冷启动（新进程/新 worker），在禁用态下：仍无工具暴露、无 `ubuntu-v2`/cache/transfer/jobs 目录创建、无资产读取/无 Service bind、无 TaskBroker 构造（构造点计数或目录探测均为 0）、无引擎。
- 启用 → 禁用 → 重启：禁用状态持久；若 V14 支持热切换则额外验证不重启也不暴露；禁用 → 启用 → 重启：恢复正常（见 D6）。

### D6 重新启用恢复
- 重新启用（按 V14 文档路径，含重启）后：`status` 可用；工具清单恢复；全新任务 B 完成 open → plan → review/approve → run → 读完结果 → release，暂存清零；30/45/60/120 s 边界与审批 proof 绑定行为不回归。
- 旧任务 A 的 lease/approval 仍被拒绝；过期回调强制调用（参考 V13 `stale-and-late` 反射测试）不得回收新任务 B。

### D7 禁用态文件传输/导出/技能
- 禁用态下调用路径/选文件/附件：不得上传（`upload()` 不发出 `append`；若触达 RPC 必须被拒绝且不改 offset）；`/files` 路径的 `stage/select` 不暴露；`ubuntu_export` 不可用或被拒绝；`ubuntu_skill` 不暴露；插件投影索引不写入/不返回 Ubuntu 技能记录；账号隔离（owner A/B）保持。

### D8 设置页/插件页/诊断脱敏
- 禁用态打开设置页/插件页：不触发开机（无目录/无 broker/无 bind/无资产/无引擎）；页面显示禁用/不可用状态；文案与错误码稳定；日志/错误不含 token、cookie、用户路径、账号标识等敏感信息（脱敏断言）。
- 若可进入设置页执行“启用”操作，只允许写入开关偏好，不得在该操作内创建目录/绑定服务/启动引擎（首次真实使用在 D6 流程中发生）。

### D9 幂等、旧回调与计时器
- 连续多次切换禁用/启用（≥3 次），状态最终一致，无泄漏的后台 watchdog 线程/定时器（禁用态未构造 TaskBroker 时不创建调度线程；构造后关闭需 `shutdownNow`）。
- 构造“启用态旧 expiry 定时器 + 禁用 + 启用新任务”场景：强制调用旧回调不得回收/执行新任务（复用 `BrokerHarness` 的 stale-and-late 模式，验证 generation/active 守卫在禁用切换后仍成立）。

### D10 启用路径回归不降级
- 在启用态（或 V14 默认启用路径，若 V14 改变默认值需在此记录）重跑 V13 全套 A/B 级夹具：`approval-boundary`、`idle-boundary`、`pressure-boundary`、`transfer-boundary`、`stale-and-late`、`concurrency`、`perf`、`smoke`、`extend`、Host 3 场景、Node 3 个新测试、基线 Node 25 与 Python 11；全部通过，边界常量与语义未改变（除非由主控书面批准并更新本报告）。
- 若 V14 使“启用”不再是默认：必须分别提供“禁用 + 显式启用”两组结果，禁用组用 D1–D9，启用组用本项；缺任一组不得宣称 V14 通过。

### D11 证据、复跑与门禁
- 交付中必须包含：`v14-switch-manifest.json`、D0–D10 每项的原始命令、输出（脱敏）、实际错误码、样本规模/墙钟/模拟时间、失败/未测清单。
- 新增测试代码只放在本分支新增目录（`dsh-go/tooling/bunny-reliability/v14-guest/` 与 `docs/research/v14-guest/`）；不得修改产品源码、既有测试或断言；如需调整夹具（例如给 `TestSupport.Fixture` 注入开关状态），只能扩展夹具源码并保留 V13 结果兼容。
- 任何缺工具、跳过、预期红测、仅静态推断都不得计为通过；任一项失败则 V14 验收不通过，除非主控在验收记录中明确写明风险接受与补救期限。

## 2. V14 到达后的执行顺序（同一对话复测）

1. 记录 `baseline_sha=20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`、V14 集成 SHA、分支；确认产品树干净、无依赖锁/签名/pin 改动。
2. 比对 V13 基线..V14，填 `v14-switch-manifest.json`；确定开关如何注入（测试夹具只读产品开关/配置，若需测试入口必须由 V14 产品提供或通过配置偏好注入，不修改产品逻辑）。
3. 在 `dsh-go/tooling/bunny-reliability/v14-guest/` 下扩展夹具与 `run-all.sh` 场景名（如 `v14-disabled-host`、`v14-disabled-broker`、`v14-disabled-restart`），不改动 V13 场景断言；补充 Node 侧禁用态测试（工具清单、stream 调用记录）与静态契约（禁用分支存在且原生生效）。
4. 先跑 D10 启用态回归确认 V14 不破坏 V13 行为，再跑 D0–D9 禁用/重启/恢复项；最后运行 `run-all.sh` 完整回归并归档。
5. 输出 V13 报告同格式的中文总报告：基线 SHA、V14 SHA、开关事实表、逐项结果、失败/未测、剩余风险与主控接线要求；按规只提交本组新增文件（提交消息带 `[skip ci]`），仅在无推送权限时生成并验证增量 ZIP。

## 3. 已预置的复用夹具与命令

- 复跑：`PRODUCT_ROOT=<repo> OUT=<dir> bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh`（详见工具 README）。
- 禁用态可以直接复用 V13 夹具的观测点：
  - 零开机/目录/bind/资产计数：`HostHarness zero-boot` 的 `Context` 桩（`getNoBackupFilesDir`/`ActivityManager`/`bindService`/`getAssets` 计数与 `no_backup/ubuntu-v2` 探测）；
  - 通道直接调用错误码与引擎数：`BrokerHarness` 的 `expectError`/`Fixture.engines`；
  - 旧审批/旧回调：`stale-and-late` 反射模式（仅测试代码）；
  - Node 工具暴露/stream 调用记录：`ubuntu-synthetic.test.mjs` 的 `runtimeFixture`（记录 `sent` ops）；
  - 源码接线：`static-contract.test.mjs` 的正则断言模式。
- 在 V14 开关实现尚未出现前，本文件不伪造任何“已通过”记录；V13 基线只证明“无开关时”的行为符合上述安全基线（见 `V13-ACCEPTANCE-REPORT.md`）。
