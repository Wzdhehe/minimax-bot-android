# V17 慢响应、状态同步与后台审批 · 独立离线复现

分支：`qa/v17-sync`（从 `origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af` 切出）
工作区：`D:\Bunny-V17\MCode01`
只新增两个目录：`docs/research/v17-sync/`、`dsh-go/tooling/bunny-reliability/v17-sync/`；未改产品源码、旧断言、`pubspec.lock`、l10n 生成物、上游 pin、CI、签名或联合分支。

## 产物索引

| 路径 | 内容 |
|---|---|
| `docs/research/v17-sync/CHECKPOINT-01.md` | 阶段 1 实测：真实 BunnyClient 慢服务矩阵 + BunnyHome/TaskDetail 虚拟时间 |
| `docs/research/v17-sync/CHECKPOINT-02.md` | 阶段 2 实测：审批/焦点/归属/切号反例/本地文件/`_progressPace` |
| `docs/research/v17-sync/CHECKPOINT-03.md` | 阶段 3 实测：Node 无变化读、字节、UI 成本、候选修复对比 |
| `docs/research/v17-sync/CODEX-A-MINIMAL-PROPOSAL.md` | 给 Codex A 的最小方案、回归反例与未验证边界 |
| `docs/research/v17-sync/HANDOFF.md` | 交接：已完成/未完成/复跑命令/限制 |
| `docs/research/v17-sync/raw/phase1-*.log` | 阶段 1 原始日志 |
| `docs/research/v17-sync/raw/phase2-*.log` | 阶段 2 原始日志（含 V17_JSON 计数） |
| `docs/research/v17-sync/raw/phase3-*.json` / `phase3-ui-cost.log` | 阶段 3 原始计数（预热 1 次 + 5 次重复）与 UI 成本日志 |
| `dsh-go/tooling/bunny-reliability/v17-sync/slow_server.mjs` | 仅绑定 `127.0.0.1` 的可配置慢服务（阶段 1） |
| `.../v17_support.dart` | 慢服务进程启动、`ControlledBunnyClient`、`V17_JSON` 输出 |
| `.../client_timeout_test.dart`、`home_timeout_test.dart`、`task_detail_timeout_test.dart` | 阶段 1 测试 |
| `.../phase2_support.dart`、`approval_sync_test.dart`、`approval_matrix_test.dart`、`local_progress_test.dart` | 阶段 2 测试 |
| `.../phase3_probe.mjs` | 阶段 3 Node 离线探针（支持 `--root/--variant/--repeats/--warmup/--seed/--out`） |
| `.../phase3_compare.mjs` | 基线/候选等价比对断言 |
| `.../phase3_ui_cost_test.dart` | 阶段 3 UI 重建/字节测试 |
| `.../candidate/` | 一次性候选副本 `bunny-task-reports.mjs`、`.patch`、`README.md` |
| `.../run.mjs`、`run-locked.ps1` | 统一复测入口（支持 `--root`）与持锁包装 |

## 一键复测（支持 `--root`）

`--root` 可指向 `dsh-go` 或包含 `dsh-go/` 的仓库根。

```powershell
# 推荐：由包装脚本获取本地命名互斥锁 Local\BunnyV17Bench 后运行
pwsh -NoProfile -File D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/run-locked.ps1 \
  -Root D:/Bunny-V17/MCode01/dsh-go -Out D:/Bunny-V17/tmp/v17-run -Phase all -Repeats 5 -Warmup 1 -Variant both

# 或直接运行 Node 入口（重基准/压测前请自行持锁）
node D:/Bunny-V17/MCode01/dsh-go/tooling/bunny-reliability/v17-sync/run.mjs \
  --root D:/Bunny-V17/MCode01/dsh-go --out D:/Bunny-V17/tmp/v17-run --phase 3 --repeats 5 --warmup 1 --variant both
```

Windows 环境变量（避免写 C 盘缓存）：`PUB_CACHE=D:/android-setup/pub-cache`、`DSH_TEST_FONT_DIR=D:/toolchains/test-fonts`、`TMP/TEMP=D:/Bunny-V17/tmp`。
`run.mjs` 会生成每步日志与 `run-summary.json`；`run-locked.ps1` 在锁忙时输出 `LOCK_BUSY` 并退出 2，不阻塞等待。

### 分阶段单独运行

```powershell
Set-Location D:/Bunny-V17/MCode01/dsh-go/app
flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  ../tooling/bunny-reliability/v17-sync/approval_sync_test.dart
# 阶段3 Node（锁内）：
node ../tooling/bunny-reliability/v17-sync/phase3_probe.mjs --root D:/Bunny-V17/MCode01/dsh-go \
  --repeats 5 --warmup 1 --seed 1717 --variant baseline --out D:/Bunny-V17/tmp/baseline.json
node ../tooling/bunny-reliability/v17-sync/phase3_probe.mjs --root D:/Bunny-V17/MCode01/dsh-go \
  --repeats 5 --warmup 1 --seed 1717 --variant candidate --out D:/Bunny-V17/tmp/candidate.json
node ../tooling/bunny-reliability/v17-sync/phase3_compare.mjs D:/Bunny-V17/tmp/baseline.json D:/Bunny-V17/tmp/candidate.json
```

阶段 1 真实时间测试需要 `BUNNY_V17_SERVER` 指向 `slow_server.mjs`，长响应集额外设置 `BUNNY_V17_LONG=1`（见 CHECKPOINT-01）。

## 口径与限制

- 阶段 1 的真实时间边界来自 Windows 宿主机回环；阶段 1/2/3 的 widget 测试是虚拟时钟/真实组件状态机；阶段 3 Node 计数来自 `node:sqlite` 内存库与真实运行时模块，`state` 路由为按源码行号重放的复刻层（完整 preview 在 Windows 无法加载 `re2js`/Android native descriptor），且 state 的 toolCatalog 等额外读未计入（下界）。
- 不把宿主机计数换算为真机帧率、时延或省电比例；未做 ARM64 设备验证、未调用付费模型或生产账号，全部合成数据与本地回环。
- 重基准、压测、soak、大编译统一持有 `Local\BunnyV17Bench`；轻量功能测试可并行。
