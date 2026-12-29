# V15 复测计划（收到 V15 SHA 后执行）

首轮基线已固定在 `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（`evidence/`）。
V15 集成 SHA 尚未收到；收到后在同一会话用同一运行器与夹具复测，结果放
`docs/research/v15-modes/v15/`，不覆盖基线目录。

## 1. 输入检查

1. 确认 V15 SHA 为完整 40 位提交且存在：
   ```bash
   git -C <V15_WORKTREE> rev-parse <V15_SHA>^{commit}
   git -C <V15_WORKTREE> rev-parse <V15_SHA>^{tree}
   ```
2. 若 V15 位于远端分支，先 fetch 到本地并建立独立工作树（不修改 `qa/v15-modes` 基线提交）：
   ```bash
   git fetch origin <V15_REF>
   git worktree add /workspace/v15/modes-v15 <V15_SHA>
   ```
3. 记录 V15 SHA、tree、Node 版本、工具链探测与 `git status --short`。
   若 V15 工作树含产品改动未提交，先记录并说明；环境用例会记录工作树状态。

## 2. 执行

```bash
# 运行器仍来自基线工作树，--root 指向 V15 独立工作树
cd /workspace/v15/modes
node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root /workspace/v15/modes-v15 \
  --official /workspace/v14/official-src \
  --expect-head <V15_SHA> \
  --out /workspace/v15/modes/docs/research/v15-modes/v15/results.json
```

说明：

- 运行器通过 `--root` 加载 V15 的真实产品模块（`bunny-actions.mjs`、`bunny-preview.mjs`、
  `bunny-permissions.mjs`、`bunny-task-scheduler.mjs`、`bunny-notes.mjs` 等）。
- `--expect-head` 校验 V15 HEAD 与传入 SHA 一致，避免测错提交。
- `env:baseline-commit` 会在 V15 工作树校验基线提交 `f411d72...` 仍可解析；若 V15 历史未包含
  基线，该用例会失败，应在报告中记录为“基线对照不可用”，而不是修改断言。
- 若 V15 改变了模块导出/签名导致运行器无法加载，先按差异最小化调整运行器（仅夹具/新逻辑，
  不放宽断言），并在 `v15/NOTES.md` 记录。

## 3. 留存目录

```
docs/research/v15-modes/
  evidence/          # 首轮 V14 基线（不动）
  v15/
    results.json     # V15 复测全量结果
    SUMMARY.md       # V15 摘要（由 `jq`/运行器生成）
    REPORT.md        # V15 中文复测报告（SHA、PASS/FAIL/BLOCKED/NOT_RUN、差异）
    SHA256SUMS       # 校验和
```

生成 V15 摘要与校验和：

```bash
cd /workspace/v15/modes/docs/research/v15-modes
jq '.summary, .meta' v15/results.json > v15/summary.json
sha256sum v15/results.json v15/REPORT.md > v15/SHA256SUMS
```

## 4. 对比与判定

1. 逐套件比较 `v15/results.json` 与 `evidence/results.json` 的 PASS/FAIL 变化；
   任何新增 FAIL 立即按 P0/P1 最短复现报告（先报告，再继续）。
2. 核对 `matrix` 26 行 × 7 模式是否与基线一致；若 V15 新增工具/模式，应补矩阵行并标注新增。
3. 核对 `androidStatic` 行的文件 SHA-256 是否变化；变化说明 Android 源码被修改，需重审行号与结论。
4. 若 V15 修改了权限/派工/浏览器/切号代码，重点复跑并人工核对：
   `coord:main:assignment-create:*`、`assignment_send/stop/cancel`、
   `live-downgrade/live-upgrade`、`child:no-gate-no-write`、
   `scheduler:*`、`controller:*`、`store:*`、`security:*`。
5. 若 V15 引入了切号夹具或账号隔离改动，将 `notrun:account-switch-runtime` 升级为动态用例
   （可在运行器新增 case，需保持 `--root` 支持与旧宿主回退）。
6. 真机/Flutter/Kotlin 仍不可用时继续标 BLOCKED，不用静态结果冒充 PASS。

## 5. 提交与推送（如需）

- 只暂存本组新增/修改文件：
  `docs/research/v15-modes/` 与 `dsh-go/tooling/bunny-reliability/v15-modes/`；
  不暂存依赖软链与其他组文件。
- 检查 `git diff --cached --stat` 与 `git diff --cached --check`。
- 提交信息带 `[skip ci]`；只非强推 `qa/v15-modes`；推送后 `git ls-remote` 核对完整 SHA。
- 推送受阻时按约定生成增量 ZIP：含 base/head/tree、可还原 Git bundle 与 patch、
  测试摘要、`SHA256SUMS`、干净工作树校验。