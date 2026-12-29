# 06 · 宿主实测（Node.js；非 Android 设备）

> **口径**：本节所有时间为 Linux 沙箱（2 vCPU，Node v22.19.0）上的宿主墙钟，仅用于证明测试/工具本身可运行、结果稳定；**不是** Android 运行时、手机 CPU/电量、系统唤醒或真机 FPS。缺失依赖、跳过、红测均未计为通过。

## 1. 仓库自带手机流 Node 测试（5 次预热后测量）

命令（来自产品根目录）：

```bash
node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-phone.mjs
```

被测文件：`dsh-go/tooling/android-node-probe/test-bunny-phone.mjs`（配套 `bunny-phone.mjs`/`bunny-actions.mjs`/`bunny-permissions.mjs`），使用合成会话与替身 `stream`，验证 `phone_flow` 权限/审批/提示/多步步骤与拒绝路径，不触网、不接真账号；需要 `dsh-go/tooling/mobile-runtime-bundle/node_modules`（本会话已 `npm ci --ignore-scripts`，258 MB，gitignored）。

| 运行 | 结果 | 墙钟 | TAP duration_ms |
|---|---|---:|---:|
| 预热 1 次 | tests 29 / pass 29 / fail 0 | — | 299.53 |
| 采样 1 | tests 29 / pass 29 / fail 0 | 321.97 ms | 295.36 |
| 采样 2 | tests 29 / pass 29 / fail 0 | 339.68 ms | 307.24 |
| 采样 3 | tests 29 / pass 29 / fail 0 | 320.17 ms | 291.85 |
| 采样 4 | tests 29 / pass 29 / fail 0 | 327.26 ms | 300.75 |
| 采样 5 | tests 29 / pass 29 / fail 0 | 322.56 ms | 296.42 |
| **中位 / 范围** | **29 pass / 0 fail（每次）** | **322.56 ms（320.17–339.68 ms）** | — |

说明：`test-bunny-phone.mjs` 文件中有 25 个顶层 `test(...)` 调用，TAP 报告 29 项（存在子测试/重复断言），每次 `# fail 0`、退出码 0；无跳过、无预期红测。

## 2. 工具自测（合成夹具）

```bash
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs
```

- 11 tests / 11 pass / 0 fail / 0 skipped，duration 1.13 s（一次运行）。
- 覆盖：参数解析、守卫启发式正反例、`scanProduct` 结构与单次 status() 成本恒等式、模型确定性与 60/3600 s 视界、2 s tick 算术（30/1800）、SDK36 隐藏 Global、关闭窗口停/启模型、23 条负例结构与“合成修复事实 ALL_GREEN”自洽性、sha256 确定性。

## 3. 工具耗时（5 次，预热 1 次；同机同夹具）

| 工具 | 5 次样本（ms） | 中位（ms） | 范围（ms） |
|---|---|---:|---:|
| `scanProduct`（静态扫描 37 文件） | 107.664, 107.432, 104.430, 108.570, 102.437 | 107.432 | 102.437–108.570 |
| `modelReport`（19 场景 × 2 视界） | 62.055, 42.249, 34.902, 33.933, 31.879 | 34.902 | 31.879–62.055 |
| `evaluateNegatives`（23 条） | 26.067, 25.803, 25.789, 26.034, 25.731 | 25.803 | 25.731–26.067 |
| 仓库 Node 手机流测试（含 Node 启动） | 321.965, 339.675, 320.165, 327.256, 322.564 | 322.564 | 320.165–339.675 |

整轮 `bench.mjs --runs 5` 墙钟约 3.3 s；`run.mjs` 约 0.3 s。环境：Node v22.19.0、Linux x86_64、2 CPU（`os.cpus().length=2`）。原始结果：`evidence/host-measure.json`。

## 4. 明确未测（不计为通过）

- 未编译/运行 Kotlin、JVM 单测、Flutter/Dart 测试、Android APK、模拟器或真机。
- 未测 Android 真实线程调度、Binder/Settings 提供者耗时、通知渠道行为、无障碍绑定、Doze/后台限制、系统唤醒、耗电、帧率。
- 未接真实账号、真实手机、付费模型或网络服务。
- 宿主 CPU/定时器/耗时不能换算为手机耗电、系统唤醒或真机 FPS。
