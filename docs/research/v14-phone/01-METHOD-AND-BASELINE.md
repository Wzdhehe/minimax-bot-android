# 01 · 方法、基线、工具与口径

## 基线与远端快照

| 项 | 值 |
|---|---|
| 仓库 | Wzdhehe/minimax-bot-android |
| 验收分支 | `qa/v14-phone`（自有分支，独立 worktree，未触碰其他会话目录） |
| 固定起点（已核对与基线相符） | `fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 首轮被测 SHA | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 远端 `qa/v14-phone` | 首轮开始时不存在；本轮按非强推推送自有分支并用 `ls-remote` 核对（见 CHECKPOINT） |
| V14 集成 SHA | 未发布（未收到）；不挂机等待 |

远端分支快照（`git ls-remote`）：

| ref | SHA | 备注 |
|---|---|---|
| `refs/heads/fix/v13-combined` | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` | 与固定起点一致，未前进 |
| `refs/heads/fix/v14-activity` | `4c57d65378691d42f53615860974d1e86977915c` | 并行组分支；未合并、未改基线 |
| `refs/heads/fix/v14-guest` | `3db012515621e8c73701912fb51b042ad2f81467` | 提交标题：Record V14 Guest deadlines, cancellation and QEMU recovery evidence [skip ci] |
| `refs/heads/fix/v14-settings` | `0d04e47d6250a221b681f1b7483b5058c6b8f50d` | 提交标题：Record CodexB settings mapping, measured calls and verification [skip ci] |
| `refs/heads/qa/v14-phone` | 首轮开始时无 | — |

`qa/v12-combined-final@e0d2a038d575e0e8ae8d1344b3553fdc27fc0918` 仅用 `git archive` 提取到产品树外的独立参考目录（`v12-combined-final` 工具与报告），未合入产品分支；仅参考其工具结构与证据习惯。

## 环境与工具版本

| 项 | 值 |
|---|---|
| Host | Linux x86_64（Debian 12 沙箱），2 CPU，约 5 GB 内存 |
| Node | v22.19.0 |
| npm | 10.9.3 |
| git | 2.39.5 |
| Python | 3.11.2 |
| 验收工具 | `v14-phone/1.0.0`；模型 `v14-phone-tick-model/2` |
| 缺失工具 | 无 `java`/`javac`/`kotlinc`、无 Flutter/Dart、无 Android SDK/`adb`、无真机/模拟器、无 `gh`；无法编译或运行 Kotlin/JVM/Flutter/APK，未构建 APK |

仅在宿主运行仓库自带 Node 手机流测试（`dsh-go/tooling/android-node-probe/test-bunny-phone.mjs`）时，在 `dsh-go/tooling/mobile-runtime-bundle` 执行了 `npm ci --ignore-scripts`（258 MB，`node_modules` 已在仓库 `.gitignore` 第 15 行，不进入暂存/提交/交付 ZIP）。

## 证据分层（严格区分）

| 层 | 内容 | 能说明什么 | 不能说明什么 |
|---|---|---|---|
| A 静态源码事实 | `lib/static-scan.mjs` 只读提取：入口、构建、清单、插件、tick 调用、A11y 读取守卫、线程/线程池、15 个计时器、单次 `status()` 调用点计数、工具源码行号 | 代码在给定 SHA 的实际路径、条件与调用点（带 `file:line`） | 实际运行耗时、真实线程/Binder 行为、电量 |
| B 虚拟时钟模型 | `lib/tick-model.mjs`：2 s 固定延迟、60 s / 3600 s 视界、19 个场景（关/开、无监听/sink、观察者增删、关闭-再开启、后台、任务空闲到期/停止、进程重启、引擎停止/就绪、系统 SDK 35/36、通知确认、Bunny 到期） | 由源码推导的操作次数（tick、查找、settings 读取、status 计算/推送、线程残留） | Android 运行时调度、Doze、真实耗电、系统唤醒、FPS |
| C 宿主实测 | `bench.mjs`：仓库 `test-bunny-phone.mjs` 预热 1 + 5 次（中位/范围、pass/fail），扫描/模型/负例各 5 次耗时；`tests/self.test.mjs` 11 项；运行时间与退出码 | 宿主机上的 Node 测试与工具耗时、工具正确性 | 手机端 CPU/电量/帧率、Kotlin/Android 行为 |
| D 未测 | 见下 | — | — |

**口径声明**：主机 CPU、帧回调、定时器次数不能当作手机耗电、系统唤醒或真机 FPS。本报告的 2 秒 tick 是进程内 `ScheduledExecutorService` 定时任务；它**不是** `AlarmManager`/`JobScheduler`/`WakeLock`，不会把休眠设备唤醒，仅在进程存活且 CPU 可运行时触发。所有场景数字都按“进程存活、CPU 可运行”的假设计；Android 实际调度、后台限制与 Doze 延迟未测。

## 可复跑命令（支持指定产品根目录）

```bash
# 基线首轮（must-fix 期望 FAIL、guards 期望 PASS；退出码 0 表示签名符合预期红绿）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs \
  --product <product-root> --expect baseline --label v13-baseline

# V14 集成 SHA 复测（must-fix 必须全部 PASS、guards 保持 PASS）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs \
  --product <product-root> --expect fixed --label v14-integrated

# 宿主实测（5 次，报告预热后中位与范围）
node dsh-go/tooling/bunny-reliability/v14-phone/bench.mjs --product <product-root> --runs 5

# 工具自测（合成夹具；不依赖当前基线红绿状态）
node --test --test-concurrency=1 \
  dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs
```

本轮在基线 worktree 实际执行的命令（均成功）：
- `run.mjs --product . --expect baseline --label v13-baseline` → exit 0；must-fix 0/10 PASS（10 FAIL），guards 13/13 PASS；`baselineSignature=EXPECTED_RED_GREEN`。
- `bench.mjs --product . --runs 5` → 见 [06-HOST-MEASUREMENTS.md](06-HOST-MEASUREMENTS.md)。
- `node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs` → 11/11 pass。
- 仓库自带 `node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-phone.mjs` → 29/29 pass（预热 1 + 5 次均为 29/29，中位 322.6 ms）。

## 样本规模、墙钟与模拟时间

| 项 | 规模/时间 |
|---|---|
| 静态扫描 | 1 次生成证据（`scanProduct` 5 次计时，中位 107.4 ms，范围 102.4–108.6 ms） |
| 虚拟时钟模型 | 19 场景 × 2 视界（60 s、3600 s）；`modelReport` 5 次中位 34.9 ms（范围 31.9–62.1 ms）；模拟时间总计 38 场景视界，最长 3600 虚拟秒/场景 |
| C 组负面用例 | 23 条（10 must-fix + 13 guard）；`evaluateNegatives` 5 次中位 25.8 ms（25.7–26.1 ms） |
| 工具自测 | 11 项，一次运行 1.13 s，11 pass / 0 fail / 0 skipped |
| 宿主仓库测试 | 1 文件 29 项；预热 1 次 + 5 次采样；每次 29 pass / 0 fail；墙钟中位 322.6 ms（范围 320.2–339.7 ms） |
| 整轮 bench 墙钟 | 约 3–4 s（工具运行）；`npm ci --ignore-scripts` 一次性依赖安装时间未计入测量 |
| 失败与未测 | 无自动化测试失败；Android/Kotlin/Flutter/真机/电量/Doze/FPS 未测（见 07） |

## 目录与证据

- 报告：`docs/research/v14-phone/`（本目录；新增，未改产品/老测试）。
- 工具：`dsh-go/tooling/bunny-reliability/v14-phone/`（新增；Node 脚本，无第三方依赖）。
- 脱敏证据：`docs/research/v14-phone/evidence/`：`static-scan.json`、`tick-model.json`、`negatives.json`、`run-summary.json`、`host-measure.json`、`SHA256SUMS`。证据中产品根目录写为 `<product>`；不含用户名、账号、设备标识、密钥或原始日志。`SHA256SUMS` 可用 `sha256sum -c SHA256SUMS` 校验。
- 脱敏与安全：未启用无障碍服务、未恢复权限、未调用真实账号/手机/付费模型/网络服务；未构建或发布 APK；未改上游 pin、签名、生产 CI、依赖锁。
