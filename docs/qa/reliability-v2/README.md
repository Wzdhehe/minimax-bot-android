<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Mobile 自动化可靠性测试 V2（T-MCode-Reliability-V2）

> 合并说明：下文保留外部测试包在 7017a4b 上的原始结论。合并时已修复 DEF-V2-01，V2 现严格要求 `broker_cancelled`。V1 的两项断流测试改为等客户端收到首个事件后再断开。原始结果和补丁位于外部交付包。运行器将 `--seed` 传给子进程，要求每个场景有测试且全部通过。

- 仓库：`Wzdhehe/minimax-bot-android`（分支 `feat/t-plugins`）
- 基线提交：`7017a4b6ed7abbd4a568900c9792be33e70b8220`
- 唯一新增目录：`dsh-go/tooling/bunny-reliability/`（V2 子目录）与 `docs/qa/reliability-v2/`
- 未修改：产品源码、已有产品测试、Flutter / Kotlin / JNI / Gradle、AndroidManifest、CI、上游 pin、权限隔离策略、`docs/HANDOFF.md`、`docs/BUNNY-ROADMAP.md`
- 未推送任何分支；未调用真实收费模型；未使用真实用户数据或凭据。

> **边界声明**：本套件的所有可执行结果都来自 **Linux 宿主 Node.js v22.19.0 与本地无头 Chromium**，使用真实产品模块和真实 SQLite，只替换模型 Provider 传输（本地回环假 broker）、按需替换时钟与官方 Assignment 边界。**不是 Android 真机、模拟器、Flutter、Kotlin/JNI 或真实 Provider 验收**。Android 专属行为（WebView CSP、进程被杀、Doze、通知、真实定时唤醒）标为 BLOCKED / UNKNOWN。

## 1. 交付物

| 类别 | 文件 |
| --- | --- |
| 总览与复现 | [README.md](README.md)（本文件）、[TESTS.md](TESTS.md)、[ENVIRONMENT.md](ENVIRONMENT.md) |
| 缺陷与边界 | [DEFECTS.md](DEFECTS.md)、[defects.json](defects.json) |
| 官方差异审计 | [OFFICIAL-GAP.md](OFFICIAL-GAP.md)、[official-gap.json](official-gap.json) |
| 性能与资源 | [BENCHMARK.md](BENCHMARK.md) |
| 阶段说明 | [stages/V2.1.md](stages/V2.1.md) … [stages/V2.5.md](stages/V2.5.md) |
| 可执行测试 | `dsh-go/tooling/bunny-reliability/v2/`（7 个场景文件 44 个测试、1 个缺陷探针、soak 运行器与 3 个诊断脚本） |
| 结果 JSON | `qa-runs/results/`（v2-all、lifecycle-matrix、long-session-scale、crash-recovery、browser-fixtures、def-v2-01-cancel 等）、`qa-runs/soak/`（round-1/2/3.json、soak-summary.json） |
| 补丁 | `qa-runs/deliverables/patches/`：`01-v2.1.patch` … `05-v2.5.patch`、`06-docs.patch`、`full-v2.patch`（基线 → 最终） |
| 压缩包 | `qa-runs/deliverables/bunny-reliability-v2.1.zip` … `v2.5.zip`（阶段独立包）与 `bunny-reliability-v2-final.zip`（完整包）；校验见 `deliverables/SHA256SUMS` |

## 2. 结论摘要

- **7 个 V2 场景文件、44 个测试全部通过**（`run-v2.mjs` 串行执行，结果见 [TESTS.md](TESTS.md)）。
- **发现 1 个新缺陷：DEF-V2-01（MEDIUM，CONFIRMED）**——取消模型回合经 `streamSafely` 泄露 `DOMException AbortError`（`code=20`），丢失稳定的 `broker_cancelled` 错误码；最小复现 3/3 复现（exit=1）。详见 [DEFECTS.md](DEFECTS.md)。
- **旧缺陷 DEF-R1-01、DEF-R4-01 在基线已修复**，正式回归通过。
- **V1 基线重跑**：6 文件 44 测试，38 通过 / 3 失败（1 条 DEF-V2-01 + 2 条首事件前重试设计边界）/ 3 `skip(BLOCKED)`（R6）。
- **V2.4 soak**：连续轨道 15 分钟 13,797 迭代 / 81,055 检查 / 0 失败；分段轨道 15 分钟（每段新进程）+ 30 秒采样轮 5 分钟；RSS 增长定位为测试夹具临时 origin 的 undici 连接池保留（OBS-V2-01），非产品泄漏。详见 [BENCHMARK.md](BENCHMARK.md)。
- **V2.5 官方差异审计**：16 项（GAP-01…GAP-16）全部 `evidence=STATIC`；`DIFF` 4 项（流重试/取消、权限、记忆、工作状态账本）、`PARTIAL` 12 项、`ALIGNED`/`MISSING` 0 项。详见 [OFFICIAL-GAP.md](OFFICIAL-GAP.md)。

## 3. 快速开始

```bash
# 1) 安装运行时依赖（首次；不进入补丁或压缩包）
cd dsh-go/tooling/mobile-runtime-bundle
npm ci --ignore-scripts --no-audit --no-fund
cd -

# 2) 运行 V2 全部场景（7 文件 44 测试，串行）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/run-v2.mjs \
  --json-out=/workspace/qa-runs/results/v2-all.json

# 3) 运行 V1 既有场景（基线重跑）
node dsh-go/tooling/bunny-reliability/run-tests.mjs --json-out=/workspace/qa-runs/v1-rerun/v1-result-2.json

# 4) 复现 DEF-V2-01（exit=1 表示缺陷仍存在）
node dsh-go/tooling/bunny-reliability/v2/fixtures/def-v2-01-cancel-probe.mjs

# 5) 单场景示例
node --test --test-concurrency=1 --test-reporter=spec \
  dsh-go/tooling/bunny-reliability/v2/scenarios/v2-06-background-schedule.test.mjs

# 6) 浏览器 14 夹具（本地 Chromium + 生产 bunny-browser.js）
V2_RESULT_DIR=/workspace/qa-runs/results node --test --test-concurrency=1 \
  dsh-go/tooling/bunny-reliability/v2/scenarios/v2-07-browser-fixtures.test.mjs

# 7) soak 轨道（可 --resume）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs \
  --round=1 --mode=continuous --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs \
  --round=2 --mode=segmented --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak
```

全部选项、环境变量与用例明细见 [TESTS.md](TESTS.md)；环境与资源限制见 [ENVIRONMENT.md](ENVIRONMENT.md)。

## 4. 分阶段结果

| 阶段 | 内容 | 结果 | 证据 |
| --- | --- | --- | --- |
| V2.1 | 模型故障注入（26 类/组合）、任务生命周期并发 1/2/4/8 × 250 = 1000 任务 | 26/26 通过；1000 任务通过（35.1 s，stuck/lostReports/duplicate/error 全 0） | CONFIRMED |
| V2.2 | 长会话 100/1k/10k/50k/100k、四层区分、压缩取消、窗口缩小；8 阶段 × 26 = 208 次 SIGKILL 恢复 | 4/4 通过；208/208 注入 0 失败（120.4 s） | CONFIRMED |
| V2.3 | 权限与工具一致性、后台调度联合、浏览器 14 夹具 | 7/7 通过；4/4 通过；14/14 通过（约 8.2 s） | CONFIRMED（浏览器仅宿主 Chromium） |
| V2.4 | 稳定性与资源基线（连续 15 分钟 + 分段 15 分钟 + 30 秒采样 5 分钟）、保留量与存储诊断 | 三条 soak 全 0 失败；RSS 增长定位为夹具 origin 连接池保留（OBS-V2-01） | CONFIRMED |
| V2.5 | 官方实现差异审计 16 项（官方快照 `MiniMax-AI/minimax-code@787f87a`，移动端 pin `mcode-webui/minimax-code@97818b2`） | 16 项 STATIC；DIFF 4 / PARTIAL 12 | STATIC |

## 5. 缺陷、已修复项与设计边界

- **DEF-V2-01（MEDIUM，CONFIRMED）**：`bunny-stream-v3.mjs:55-57` 的 `stopped` Promise 以 `signal.reason` 拒绝，catch 路径只保留 `broker_cancelled`，随后第 92 行 `throwIfAborted()` 把 `DOMException AbortError(code 20)` 抛给 `coordinate()` 调用方（`bunny-actions.mjs:1451`）。直接 broker 客户端返回 `BrokerError('broker_cancelled')`。取消仍快速（约 28 ms）、1 个请求、迟到响应被跳过、无副作用。修复方向与修复后断言见 [DEFECTS.md](DEFECTS.md)。
- **已修复**：DEF-R1-01（重复完整 SSE function_call 不再启动两次工具）、DEF-R4-01（>10,000 条后近期原始消息可预览删除）。
- **设计边界（DESIGN，不计缺陷）**：首事件前断流最多重试 2 次（共 3 请求）；后台调度迟到 ≥60 秒标记 `missed` 且只通知一次、不补跑；浏览器资产不暴露 iframe/Shadow DOM、不发起下载、保护页交还人工。
- **OBS-V2-01（非缺陷）**：soak 连续轨道 RSS 增长来自测试夹具为每次探针新建随机端口 broker，触发 Node 全局 fetch（undici）按 origin 缓存连接池；强制 GC 与 origin 复用实验证实非产品泄漏。

## 6. 干净基线自检

- 在全新基线 worktree（`/workspace/clean-baseline`，`git worktree add --detach … 250a14782fa3a0e70b081a351b203e56c8a28b08`，对应上游 `feat/t-plugins @ 7017a4b6ed7abbd4a568900c9792be33e70b8220`）上按顺序执行 `git apply --check` + `git apply` 应用 `01-v2.1.patch` → `02-v2.2.patch` → `03-v2.3.patch` → `04-v2.4.patch` → `05-v2.5.patch` → `06-docs.patch`：全部应用成功；应用后新增的 34 个文件（21 个代码/测试/运行器文件 + 13 个文档与 JSON）与工作树内容 SHA-256 逐一一致；`patches/full-v2.patch` 在基线仓库 `git apply --check` 通过（一次应用等价）。
- 从干净树运行 `V2_RESULT_DIR=/workspace/qa-runs/results NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/run-v2.mjs --json-out=/workspace/qa-runs/results/v2-all.json`：**ok=true，7 个场景文件全部 PASS，44 个测试全部通过（0 失败、0 跳过、0 todo）**，合计约 180.2 秒（v2-01 3.7 s / v2-02 36.1 s / v2-03 8.5 s / v2-04 122.6 s / v2-05 0.3 s / v2-06 0.2 s / v2-07 8.8 s）；结果已刷新到 `results/v2-all.json`、`results/crash-recovery.json`、`results/long-session-scale.json`、`results/browser-fixtures.json` 与 `results/lifecycle-matrix.json`。
- 同一干净树中 DEF-V2-01 探针仍 3/3 复现（exit=1，缺陷未修复）；V1 既有场景在本基线重跑为 6 文件 44 测试：38 通过 / 3 失败（1 条 DEF-V2-01 + 2 条首事件前重试设计边界）/ 3 `skip(BLOCKED)`（R6）。
- 白名单自检：`git diff --name-status` 显示 34 个文件全部为 `A`（新增），无 `M` 或 `D`；既有的 V1 测试文件、产品源码、产品测试与所有受保护文件均未修改；未提交、未推送。

## 7. 证据边界与未验证项

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Linux 宿主 Node.js 测试（V2.1–V2.4、V1 重跑、探针） | CONFIRMED | 可重复执行，结果 JSON 在 `qa-runs/` |
| 本地无头 Chromium 浏览器夹具（V2-07） | CONFIRMED（宿主） | 生产 `bunny-browser.js`，仅 `https://fixture.example` 自建页面；**不替代** Android WebView / APK CSP |
| 官方与移动端源码差异（V2.5） | STATIC | 只读源码对照；未运行官方桌面运行时 |
| Android 真机 / 模拟器 / Flutter / Kotlin/JNI / Gradle / Manifest | BLOCKED | 无设备、无 SDK；未虚构结论 |
| Android WebView、通知、Doze、真实定时唤醒、真实 Provider | UNKNOWN / BLOCKED | 需要真机与真实服务 |
| 2h/6h 长期 soak | 未完成 | 已完成 15 分钟 × 2 轨道 + 5 分钟采样轮（累计 35 分钟）；`--resume` 可继续延长 |

## 8. 目录结构（V2 新增）

```text
dsh-go/tooling/bunny-reliability/v2/
├── run-v2.mjs                         # V2 场景入口（串行、JSON 汇总、V2BENCH 行）
├── helpers/
│   ├── model-world.mjs                # 真实 coordinate() 世界（只替换 Provider 传输）
│   ├── fault-cases.mjs                # SSE 故障样本与 UTF-8 拆帧工具
│   ├── lifecycle-runner.mjs           # 真实调度器并发矩阵驱动
│   ├── scale-history.mjs              # 小规模历史合成
│   ├── crash-runner.mjs               # SIGKILL 注入驱动
│   └── soak-probes.mjs                # soak 8 槽负载（lifecycle/fault/schedule/permission/catalog）
├── fixtures/
│   ├── def-v2-01-cancel-probe.mjs     # DEF-V2-01 最小复现（exit=1 表示复现）
│   └── crash-v2-child.mjs             # 崩溃/恢复子进程
├── scenarios/
│   ├── v2-01-model-faults.test.mjs            # 26 个测试
│   ├── v2-02-lifecycle-concurrency.test.mjs   # 1 个矩阵测试（1000 任务）
│   ├── v2-03-long-session.test.mjs            # 4 个测试
│   ├── v2-04-crash-recovery.test.mjs          # 1 个测试（208 次 SIGKILL）
│   ├── v2-05-permission-tool-consistency.test.mjs  # 7 个测试
│   ├── v2-06-background-schedule.test.mjs     # 4 个测试
│   ├── v2-07-browser-fixtures.test.mjs        # 1 个包装测试（14 个浏览器 case）
│   └── browser/v2-browser-fixtures.py         # Playwright + Chromium 夹具
└── soak/
    ├── run-soak.mjs                   # 连续/分段 soak 运行器（断点续跑、资源预算）
    ├── retention-probe.mjs            # 强制 GC 保留量诊断
    ├── retention-isolate.mjs          # 新 origin vs 复用 origin 隔离诊断
    └── storage-probe.mjs              # 文件型 SQLite DB/WAL/tmp 占用

docs/qa/reliability-v2/
├── README.md  TESTS.md  DEFECTS.md  OFFICIAL-GAP.md  BENCHMARK.md  ENVIRONMENT.md
├── defects.json  official-gap.json
└── stages/V2.1.md … V2.5.md
```

## 9. 交付包、补丁与校验

- **补丁顺序**（对基线 `7017a4b6ed7abbd4a568900c9792be33e70b8220` 依次 `git apply`）：`patches/01-v2.1.patch` → `02-v2.2.patch` → `03-v2.3.patch` → `04-v2.4.patch` → `05-v2.5.patch` → `06-docs.patch`；或一次应用 `patches/full-v2.patch`。全部补丁只新增 `dsh-go/tooling/bunny-reliability/v2/` 与 `docs/qa/reliability-v2/` 下的文件，不触碰任何已有文件。
- **阶段独立包**：`bunny-reliability-v2.1.zip` … `bunny-reliability-v2.5.zip`，每个包含累计至该阶段的源码/测试、阶段说明（复现步骤）、增量补丁与结果 JSON；`bunny-reliability-v2-final.zip` 为完整包（源码、测试、全部文档、补丁、结果 JSON 与 `MANIFEST.sha256`）。
- **校验**：`deliverables/SHA256SUMS` 覆盖 `deliverables/` 下所有文档副本、结果副本、补丁与压缩包（不含 `SHA256SUMS` 自身）。
- **不打包**：`node_modules`（运行时依赖，按 ENVIRONMENT.md 的 `npm ci` 重建）、大体积临时 DB、官方快照 tarball/解压树、无关日志。

## 10. 后续扩展建议

- 继续延长长期稳定性：按 [BENCHMARK.md](BENCHMARK.md) §12 的命令启动新轮次或对已有 `round-N.json` 使用 `--resume`；每段按原子写入持久化进度、种子、资源与失败，可随时中断恢复。
- 修复 DEF-V2-01 后：运行 `def-v2-01-cancel-probe.mjs` 应 exit=0，并把 `defects.json` 中该条移至 `fixedInBaseline` 记录。
- Android 侧验收（BLOCKED）：在真机/模拟器上重跑同样的脚本化模型流程与浏览器夹具，核对 WebView CSP、进程被杀与定时唤醒。
