<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# CHECKPOINT 04 · 交付与提交前检查

- 基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`；worktree `D:\Bunny-V17\MCode03\src`；分支 `qa/v17-runtime`。
- 交付提交：本文件与全部交付物处于同一提交（`qa/v17-runtime` 分支的 `[skip ci]` 提交）。提交哈希包含本文件内容，无法内嵌自身 SHA；完整 SHA 以提交后 `git ls-remote origin refs/heads/qa/v17-runtime` 与最终汇报为准。
- 提交范围（显式暂存 `docs/research/v17-runtime/` 与 `dsh-go/tooling/bunny-reliability/v17-runtime/`，共 29 个文件）：
  - `docs/research/v17-runtime/`：`REPORT.md`、`PHASE1.md`–`PHASE3.md`、`CHECKPOINT-01-wake.md`–`CHECKPOINT-04-delivery.md`、`HANDOFF.md`、`raw/` 下 8 个证据文件。
  - `dsh-go/tooling/bunny-reliability/v17-runtime/`：`run.mjs`、`run-locked.ps1`、`README.md`、`lib/` 下 9 个模块。
- 提交前验证（全部在本 worktree 实跑）：
  - `node --check` 覆盖全部 `.mjs`：通过；PowerShell AST parser 解析 `run-locked.ps1`：通过。
  - SPDX 扫描 `.mjs`/`.ps1`/`.md`：无缺失；`raw/` JSON/JSONL 为纯数据文件无注释头。
  - Phase 1（`--phase wake`）与 Phase 2（`--phase lifecycle`）原始实跑 exit 0；Phase 3 `--phase soak` exit 0（`completed=true`，`wallMs=2100390`，混合 1800.206s + 空对照 300.184s）；`--phase idle` exit 0（`actualMs=300190`，`samples=6`）；`--phase cleanup` exit 0（`raw/v17-cleanup.json` 17/17 checks OK）。
  - `run-locked.ps1` 全程使用命名互斥锁 `Local\BunnyV17Bench`；重测/soak/清理回归均显式使用 `--root D:/Bunny-V17/MCode03/src`、`--out`/`--tmp` 在 D 盘。
  - `git diff --cached --check`：最终 exit 0（初次发现 5 行 Markdown 行尾双空格，已去除并重新暂存后通过）。
  - 提交前 `git status --short` 只包含两个交付目录；未改产品源码、旧断言、锁文件、pin、CI、签名、联合分支或 main/dev/integration。
- 提交与推送记录：
  - `git add docs/research/v17-runtime dsh-go/tooling/bunny-reliability/v17-runtime`
  - `git commit -m "test(qa): add Bunny V17 runtime audit [skip ci]"`
  - `git push -u origin qa/v17-runtime`（非强推）
  - `git ls-remote origin refs/heads/qa/v17-runtime` 与 `git rev-parse HEAD` 比对完整 SHA。
- 未测项：见 `REPORT.md` / `HANDOFF.md`（无 Android/JVM/Flutter 原生执行；宿主指标不能换算真机帧率或省电比例）。
