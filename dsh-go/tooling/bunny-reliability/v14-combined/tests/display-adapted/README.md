# V14-display 独立验收工具（高刷与思考动效联合时序）

用于 V13 基线及后续 V14 集成 SHA 的**可重复、离线、脱敏**显示刷新率/思考动画联合时序实验。只读产品源码，不修改产品源码、测试、CI、依赖或 APK。

- 依赖：Node.js 22+（本报告环境 `v22.19.0`）；无需 `npm install`、网络或外部服务。
- 语言：ESM（`.mjs`）；测试用内置 `node --test` + TAP reporter。
- 产物：默认写入本目录 `evidence/`；绝对路径会脱敏为 `<PRODUCT_ROOT>`。
- 报告：`docs/research/v14-display/`（从 `00-EXECUTIVE-SUMMARY.md` 开始读）。

## 快速开始

在任意包含产品源码的目录（`<PRODUCT_ROOT>`，例如基线 worktree）执行：

```bash
cd <PRODUCT_ROOT>

# 全量：测量 + 行为测试 + 5 个最小复现 + 生成脱敏 evidence
node dsh-go/tooling/bunny-reliability/v14-display/run-all.mjs \
  --root <PRODUCT_ROOT> --runs 5 --warmup 1 --seed 20261229

# 可选：任一测试失败（含基线预期红测）时让 run-all 退出码为 1
node dsh-go/tooling/bunny-reliability/v14-display/run-all.mjs \
  --root <PRODUCT_ROOT> --runs 5 --warmup 1 --gate

# 单独测量并指定输出目录（V14 复测建议使用独立目录，保留首轮证据）
node dsh-go/tooling/bunny-reliability/v14-display/measure.mjs \
  --root <PRODUCT_ROOT> \
  --out dsh-go/tooling/bunny-reliability/v14-display/evidence-v14 \
  --runs 5 --warmup 1 --seed 20261229

# 单独跑某个测试（PRODUCT_ROOT 可指定任意产品根）
PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
  dsh-go/tooling/bunny-reliability/v14-display/tests/behavior.test.mjs
PRODUCT_ROOT=<PRODUCT_ROOT> node --test \
  dsh-go/tooling/bunny-reliability/v14-display/tests/repro-04-thinking-idle.test.mjs
```

### CLI 参数

```text
measure.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229]
run-all.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229] [--gate]
```

- `--root` 省略时默认取脚本所在仓库根；测试通过环境变量 `PRODUCT_ROOT` 读取根目录。
- `run-all.mjs` 不加 `--gate` 时只要套件成功执行就退出 0（**不代表测试全绿**）；加 `--gate` 时任何测试失败退出 1。复现用例在未修复的 V13 基线上按设计失败（`expectedOnV13Baseline: "fail"`），不计为通过。
- `--out` 默认 `<tooling>/evidence`；V14 复测建议 `evidence-v14` 并保留首轮。

## 文件布局

| 文件 | 作用 |
| --- | --- |
| `lib/source.mjs` | 从可指定产品根提取源码 SHA256、关键行、常量、语义标志、Flutter 测试名与断言覆盖；支持 `--root` / `PRODUCT_ROOT` |
| `lib/display-world.mjs` | 离散事件虚拟时钟（120Hz vsync）与 mock channel；复刻 `RefreshRateService`、`MainActivity.applyRefreshRate`、`BunnyThinkingDots`/`BunnyMotionVisibility`；实现 source/conservative/activity-scoped/idle-450 变体 |
| `lib/scenarios.mjs` | 21 个场景调度与分窗口统计；`executeScenario(id,{facts,variant,jitterUs,seed})` |
| `measure.mjs` | 对每组变体/场景做 1 预热 + N 测量（抖动）+ 1 canonical；输出中位数/范围、窗口统计、JSON |
| `run-all.mjs` | 运行测量、行为测试与 5 个复现测试，保存 TAP/日志/摘要并脱敏 |
| `fixtures/flutter-framework-facts.json` | 上游 Flutter stable 3.50.4 固定 commit 的 lifecycle/光标事实快照（不是产品源码，也不是真机测量） |
| `tests/behavior.test.mjs` | 12 个行为断言（滚动保留、快速手势、静止、出视口、动画关闭、后台恢复、模式切换等）；source 基线应为 12/12 通过 |
| `tests/repro-01..05-*.test.mjs` | 5 个最小失败用例（预期在 V13 基线失败，修复后应通过） |
| `evidence/` | 首轮 V13 脱敏证据（见下） |
| `README.md` | 本文件 |

## 夹具摘要

### 1. 源码事实（`lib/source.mjs`）

从产品根文件提取并写入 `evidence/source-facts.json`：

- `dsh-go/app/lib/main.dart`（`:38` `BUNNY_PREVIEW` 入口）
- `dsh-go/app/lib/app.dart`（`:68` `start()`、`:124` `setMode`）
- `dsh-go/app/lib/performance/refresh_rate.dart`（`700ms`、`:44` persistent frame、`:48` `FLUTTER_TEST`）
- `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt`（`:131-138` onResume、`:151-166` apply、`:199-210` channel、`:236-239` 默认值）
- `dsh-go/app/lib/bunny/bunny_motion.dart`（`1200/1320ms`）
- `dsh-go/app/lib/bunny/bunny_motion_visibility.dart`
- `dsh-go/app/lib/bunny/bunny_home.dart`、`bunny_task_detail.dart`（文件摘要，便于 V14 对比）
- `dsh-go/app/test/performance/refresh_rate_test.dart`（测试名与 `setFrameActive` 断言覆盖）

当前 V13 基线提取的常量/标志：`idleAfterMs=700`、`motionDurationMs=1200`、`motionCycleMs=1320`；`resumeForcesFramesActive=true`、`modeSwitchResetsFramesActive=false`、`defaultFramesActiveTrue=true`、`perFrameIdleTimer=true`、`persistentFrameCallback=true`、`testingSkipsPersistent=true`。V14 复测时若这些值变化，以新生成 `source-facts.json` 为准并复核模型假设。

### 2. Flutter 框架事实夹具

`fixtures/flutter-framework-facts.json`：

- Flutter `stable 3.50.4`，commit `fd84ba6db81a704a5cc59ea539c3ecc244c930b3`，Dart `3.14.4`；
- `scheduler/binding.dart` SHA256 `bb36e2e1424b352d4ddd7763764b6756b9e45d537ef59e943f0b3c49fa430a9c`（inactive 保持 framesEnabled=true；仅 paused/hidden 恢复时 scheduleFrame）；
- `widgets/editable_text.dart` SHA256 `d8e9c987f0d6cc5185df2a66b535655c373df8a57533dc3c9ca1c972ae43973a`（光标 500ms 周期导致重绘帧）；
- 文件本身 SHA256：`8a4912707b942d740c8bab20cf5d0833d05bcdd27919e26c78e2f1bf792d3367`；
- 限制：上游 stable 事实，不是产品移动端 pin 的精确证明；模拟器假设所有请求的 vsync 按 120Hz 到达，不模拟 GPU jank/OEM 策略/功耗。

### 3. 虚拟显示模式

`DISPLAY_MODES`（`lib/display-world.mjs`）：

| modeId | 分辨率 | 刷新率 |
| --- | --- | --- |
| 1 | 1080×2400 | 60Hz |
| 2 | 1080×2400 | 90Hz |
| 3 | 1080×2400 | 120Hz（最快，auto 活动目标） |
| 4 | 1220×2712 | 60Hz（不同分辨率，不参与 1080×2400 最快选择） |

`preferredDisplayModeId=0` 表示无偏好；`3` 表示最快。模型“高刷时长”按时间线中属性值为最快模式计算。

## 场景清单（21 个）

| 场景 | 视野 | 说明 |
| --- | ---: | --- |
| `static-reading` | 12s | 冷启动后 10s 完全静止阅读（无焦点/无思考） |
| `scroll-fling` | 10s | 静止后 2–4s 连续 120Hz 滚动/fling，随后停止 |
| `fast-gestures` | 12s | 三段间隔 300ms 的滚动手势（合并）+ 1.1s 后另一段（分段） |
| `typing-focused` | 15s | 聚焦输入框、打字 2s、停手但保持焦点；光标 500ms 闪烁 |
| `cursor-focused-static` | 15s | 点击聚焦输入框后不打字，光标闪烁 12.5s |
| `typing-then-unfocus` | 10s | 打字 2s，保持焦点到 6s 后失焦 |
| `static-thinking` | 60s | 思考点动画 2–42s（1200ms 控制器 + 1320ms 周期），随后移除 |
| `streaming-thinking` | 30s | 思考动画 + 2.5–20.25s 每 280ms 流式帧，思考到 26.2s |
| `streaming-thinking-anim-off` | 30s | 同上但动画关闭（无 ticker 帧） |
| `thinking-out-of-view` | 20s | 思考 2–15s，5s 滚出缓存视口，12s 滚回 |
| `animations-off` | 12s | 思考挂载 2–8s 但动画关闭，ticker 帧应为 0 |
| `animations-off-mid-thinking` | 12s | 思考 2s 开始动画，5s 关闭动画，8s 移除 |
| `scroll-while-thinking` | 10s | 思考动画中 4–5s 滚动，思考 8s 移除 |
| `resume-inactive-static` | 30s | 5s 仅 onPause（inactive，不停止），10s onResume，无新帧 |
| `resume-inactive-with-frame` | 15s | 同上，恢复后 5ms 一帧 |
| `resume-background-full` | 15s | 5s onPause+5.1s paused，10s 恢复（Flutter 调度 1 帧） |
| `mode-switch-max-auto-no-frame` | 25s | 3s 点击、3.2s 切 max、6s 切回 auto，之后无帧 |
| `mode-switch-with-frame` | 25s | 同上，6.005s 有一帧 |
| `mode-same-no-dup` | 5s | 启动后连续 10 次 setMode(auto)，不应重复调用 |
| `max-mode` | 12s | 2s 切 max，5–8s 完整后台，8s 恢复 |
| `system-mode` | 8s | 2s 切 system，3–4s 滚动 1s；不应声明偏好 |

### 变体

- `source`：按 V13 基线源码语义（persistent frame 每帧触发、每帧新建 idle Timer、onResume 强制 active、模式切换不清 active）。**默认基线判定用这个变体。**
- `conservative`：700ms + 单 idle Timer + onResume/模式切换清 active，但仍监听 persistent frames。
- `activity-scoped`：推荐最小改法模型（活动脉冲、单 Timer、700ms、清 active；详见 docs 04）。
- `idle-450`：仅 4 个场景（`cursor-focused-static`、`static-thinking`、`scroll-fling`、`fast-gestures`）用于验证缩短全局 idle 的反例，不用于全量结论。

## 测试含义

- `tests/behavior.test.mjs`：断言正常/应保持行为，V13 基线 12/12 通过。包含滚动高刷保留、快速手势合并、静止释放、出视口、动画关闭、完整后台恢复、有帧恢复、有帧模式切换、max/system 语义、流式动画关闭释放、思考中滚动。
- `tests/repro-01-resume-inactive.test.mjs`：期望仅 inactive 恢复无帧不 pin（V13 失败）。
- `tests/repro-02-cursor-focus.test.mjs`：期望聚焦光标闪烁不持续占用（V13 失败）。
- `tests/repro-03-mode-switch.test.mjs`：期望 max→auto 无帧清 active（V13 失败）。
- `tests/repro-04-thinking-idle.test.mjs`：期望静态思考不持续占用（V13 失败）。
- `tests/repro-05-test-seam.test.mjs`：期望生产 auto 路径被 Flutter 测试覆盖（V13 失败）。
- **红测不是通过**：V13 基线 5/5 复现失败是验收发现的缺陷证据；修复后（如 V14）应全部通过，否则仍记为缺陷/未修复。

## 证据与脱敏

`evidence/` 包含 `measurements.json`、`source-facts.json`、`test-summary.json`、`measure.stdout.log`、`measure.stderr.log`、`tap/*.tap` 与 `tap/*.stderr.log`，清单与 SHA256 见 `evidence/SHA256SUMS` 和 `docs/research/v14-display/07-EVIDENCE-INDEX.md`。

- `run-all.mjs` 会把输出日志和摘要中的产品根绝对路径替换为 `<PRODUCT_ROOT>`；`measure.mjs` 在 `source-facts.json` 中写入 `<PRODUCT_ROOT>`。不要手工把真实用户路径/密钥写入证据。
- `measurements.json` 顶层含 `environment`（宿主、源码摘要、文件 SHA256）、`frameworkFactsSha256`、样本参数、`results`（67 条）。每条结果含：
  - `stats`：5 次测量的 `{median,min,max,values}`（高刷时长、帧数、模式写入、channel 调用、应用/框架 Timer、motion 统计、tail、wallMs 等）；
  - `windows`：分窗口 `startMs/endMs` 与高刷/帧统计；
  - `canonical`：零抖动运行的完整事件、channel 调用、原生写入日志和最终状态（用于解释缺陷）。
- `test-summary.json` 记录环境、`sourceFlags`、`constants`、行为与 5 个 repro 的 TAP 解析、退出码和首错；`counts` 为 12 pass / 0 fail 行为、0 pass / 5 fail 复现。

## 已知边界

1. 这是主机虚拟时钟模型，不是 Flutter engine；未编译/运行 Dart/Kotlin、未构建 APK、未接真机、未测手机 FPS/耗电/系统唤醒。
2. 光标 500ms 和 lifecycle 事实来自 Flutter stable 3.50.4 固定 commit；产品移动端 pin 可能不同，V14 应在实际工具链/真机复核。
3. 模型假设每次请求的 vsync 按 120Hz 交付，不含 GPU jank、OEM 刷新率策略（HyperOS 等）、电池/温度状态、分屏/小窗/通知栏遮挡差异。
4. `source` 变体假定 `FLUTTER_TEST` 未设置（生产路径）；Flutter 测试分支跳过 persistent frame 的事实由源码审计单独判定（DEF-V14D-05），不能靠本模型替代真实 Flutter 测试。
5. 本工具只读产品源码；临时插桩、模拟依赖、构建产物均需在独立副本，不得修改产品、老测试、断言、CI、pin、签名、依赖锁或发布 APK。
