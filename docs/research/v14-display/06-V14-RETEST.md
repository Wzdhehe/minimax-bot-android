# 06 · V14 集成后复测流程（等待提供 V14 SHA）

> 本轮按用户要求**先完成 V13 基线并立即交付，不等待 V14**。尚未收到 V14 集成 SHA，因此 V14 未复测。收到 SHA 后由同一对话按以下步骤继续；本文件现在只是执行清单。

## 1. 收到 V14 SHA 后的第一动作

1. 记录主控提供的 **完整 V14 集成 SHA**、分支名、时间与来源（不要只记短 SHA）。
2. 核验提交存在且可解析：
   ```bash
   cd <REPO_PARENT>
   git cat-file -t <V14_FULL_SHA>   # 期望 commit
   git show -s --format='%H %ad %s' --date=iso-strict <V14_FULL_SHA>
   git merge-base --is-ancestor 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff <V14_FULL_SHA> \
     && echo DESCENDS_FROM_V13 || echo DIVERGED_OR_UNRELATED
   ```
   - 如果远端前进（例如 `fix/v14-combined` 有新提交）只记录差异，**不自动改基线**；复测只针对主控给定的集成 SHA。
   - 如果 SHA 不存在或不是从 V13 基线派生，记录差异并请主控确认；不私自 rebase/合并。
3. 建独立 worktree，不覆盖首轮 V13 工作树；保留首轮 docs/tooling 内容（只新增目录）并在 V14 SHA 上复测：
   - 若首轮 commit 已推送并被主控接纳，应在 V14 SHA 独立 worktree 中保留 `docs/research/v14-display/` 与 `dsh-go/tooling/bunny-reliability/v14-display/`，新增 V14 证据与报告文件，不改产品源码。
   - 不在首轮提交上直接 reset/强推；按主控整合方式操作，遵守“只非强推自己的 `qa/v14-display`，不建 PR、不合并联合分支”。

## 2. 复测命令

```bash
cd <V14_PRODUCT_ROOT>

# 1) 源码事实+模型+行为+复现全部跑一遍；保留首轮 evidence，新输出到独立目录
node dsh-go/tooling/bunny-reliability/v14-display/run-all.mjs \
  --root <V14_PRODUCT_ROOT> \
  --out dsh-go/tooling/bunny-reliability/v14-display/evidence-v14 \
  --runs 5 --warmup 1 --seed 20261229

# 2) 如只需单独复核
PRODUCT_ROOT=<V14_PRODUCT_ROOT> node --test \
  dsh-go/tooling/bunny-reliability/v14-display/tests/behavior.test.mjs
for f in dsh-go/tooling/bunny-reliability/v14-display/tests/repro-*.test.mjs; do
  PRODUCT_ROOT=<V14_PRODUCT_ROOT> node --test "$f" || true
done
```

说明：
- `run-all` 默认退出 0 只要套件执行；加 `--gate` 会在任一测试失败（包括基线预期红测）时退出 1。复测时应看 `evidence-v14/test-summary.json` 的逐项结果，不只看退出码。
- 如果 V14 改了工具/报告结构，V14 证据目录名可按 `evidence-v14-<shortsha>` 命名，但必须在 `08-V14-RETEST.md` 写清路径、命令、样本量与时间。
- 复测提交时只显式暂存 `docs/research/v14-display/` 与 `dsh-go/tooling/bunny-reliability/v14-display/`，`git diff --cached --stat`/`--check`，提交消息带 `[skip ci]`。

## 3. 复测判定标准

### 3.1 源码/事实变化

1. 比较 `sourceDigest`、`files` SHA256、`constants`、`flags` 与首轮（`source-facts.json`）：
   - V14 是否真正修改了 `refresh_rate.dart` / `MainActivity.kt` / `bunny_motion.dart` / 新增活动源接线；
   - `idleAfter` 是否仍为 700ms；是否出现每帧 Timer 改单 Timer 的迹象；是否改变 `max/system`/权限/账号/诊断/后台边界。
2. 如果 V14 改动了模型依赖的语义，先更新源事实/模型再跑；不得只把复现测试期望改成通过而忽略模型偏差。

### 3.2 自动验收（必须不把阻塞/跳过算通过）

| 项目 | V13 首轮 | V14 复测通过标准 |
| --- | --- | --- |
| `behavior.test.mjs` | 12/12 通过 | 仍 12/12 通过；若产品有意改动滚动/系统模式语义，需记录差异并更新行为测试的合理期望（不得静默删除断言） |
| `repro-01-resume-inactive` | 失败（预期） | **必须通过**：`afterResume` ≤750ms，无帧不 pin |
| `repro-02-cursor-focus` | 失败（预期） | **必须通过**：`afterTapSettle` ≤50ms（光标仍闪） |
| `repro-03-mode-switch` | 失败（预期） | **必须通过**：`afterAuto` ≤750ms，原生 active false |
| `repro-04-thinking-idle` | 失败（预期） | **必须通过**：`thinkingAfterSend` ≤50ms（思考帧仍产生） |
| `repro-05-test-seam` | 失败（预期） | **必须通过**：生产 auto 路径被 Flutter 测试覆盖，`setFrameActive` 有断言 |
| 滚动高刷保留 | 通过 | `scroll-fling` scroll 窗口 ≥1950ms / 240 帧左右（模型）；`afterScrollRelease` ≤50ms；`fast-gestures` merged ≥2450ms、separate ≥1150ms、gap/after ≤50ms；不得出现滚动掉帧/会话抖动 |
| 其他场景 | 正常路径 | 静止阅读 idle ≤50ms；动画关闭 quiet 0 帧；出视口 0 ticker 帧；完整后台恢复 ≤850ms；模式切换有帧 ≤850ms；同模式不重复调用；system 不声明偏好 |
| 模式写入/闪烁 | 无异常（除缺陷窗口） | 光标窗口不得出现 27 会话/54 次写入这类 500ms 抖动；滚动/思绪 key 场景模式写入次数与基线同量级或更低 |
| Timer 分配 | 每帧新建 | 静态思考应用 Timer 从 4406 量级明显下降到个位/十位数；滚动 246 降到个位（以 V14 实际模型为准） |

- 任何 repro 仍失败：列为 V14 未修复/回归缺陷，附文件行号、复现、期望/实测；不得把失败/跳过/缺工具算通过。
- 若 V14 变更了“思考动画例外保留高刷”的产品策略，需要在复测报告中由主控给出明确策略依据，并相应更新验收口径；默认仍按节能目标判定。

### 3.3 工具链与真机（如 V14 提供）

- 若主控提供 Flutter/Dart/JDK/Android SDK 工具链或真机：
  - 运行真实 `flutter test`（含 `refresh_rate_test.dart` 与新增接缝测试）并记录版本/命令/用例数；
  - 构建 Android ARM64 Bunny Preview 并执行 instrumentation/无 ADB 人工清单（05）；APK 只由主控构建，不在本组修改签名/pin/依赖锁/CI；
  - 若仍无工具链/设备，保持 `BLOCKED/NOT_RUN` 标记，不用模型结果代替真机/FPS/功耗结论。
- 更新报告：新增 `docs/research/v14-display/08-V14-RETEST.md`，记录 V14 完整 SHA、基线 SHA、sourceDigest、证据目录、命令、样本量、墙钟/模拟时间、行为与复现结果、缺陷关闭/新增、剩余风险；保留首轮 V13 报告与证据，不覆盖历史。

## 4. 边界（复测同样适用）

- 只用合成数据/离线服务，不接真实账号/手机/付费模型；
- 只新增 `docs/research/v14-display/` 与 `dsh-go/tooling/bunny-reliability/v14-display/`，不改产品源码、老测试、断言、CI、上游 pin、签名、依赖锁或发布 APK；
- 主机 CPU、帧回调、Timer 次数不得写成手机耗电、系统唤醒或真机 FPS；
- 首轮交付完成即结束等待；本文件不表示已收到 V14 SHA。
