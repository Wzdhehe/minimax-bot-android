# 环境、入口与可复制命令（V14 基线）

## 1. 本轮实际环境

| 项 | 值 | 说明 |
|---|---|---|
| 日期 | 2026-12-29（会话记录） | 基线首轮 |
| 沙箱 | Linux (Debian 12, amd64) | 非真机、非 Android 模拟器 |
| 工作树 | /workspace/qa-v15-fling/wt | 独立工作树，分支 qa/v15-fling |
| 固定 V14 对照 | f411d72ff246aa0153a8c7fa5c9ff3a6771451bf | origin/fix/v14-combined；git rev-parse 已核对 |
| Node | v22.19.0 | 运行 selftest、static-audit、instrument、run-v15-fling |
| Python | 3.11.2 | 仅环境信息，本组工具不依赖 |
| Flutter / Dart | 不存在 | command -v flutter 为空；文件系统搜索无 flutter/dart/.pub-cache |
| Android ARM64 真机 | 不存在 | 本轮无 FrameTiming、真实刷新率、FPS 或功耗采集 |
| 出网 | github.com TLS 连接被终止 | git ls-remote 无法核对远端；仅本地固定提交可验 |
| 字体 | 默认 /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc，有 Flutter 时由 harness 尝试加载 | 未加载时回退 Ahem 并在 rows.fonts 标记 |
| 目标 Dart SDK 约束 | dsh-go/app/pubspec.yaml:25-26 sdk ^3.13.5 | 需匹配的 Flutter SDK；本地无 |

敏感参数、网页正文、凭据、真实账号与推理均未写入交付物；测试数据完全合成，外链使用 example.invalid 或本地 bunny-file 拒绝样本，不发起网络请求。

## 2. 固定入口与运行模式

- 产品入口：dsh-go/app/lib/main.dart:36-40 当 BUNNY_PREVIEW=true 选择 BunnyHome。
- 应用包裹：dsh-go/app/lib/app.dart:69 仅 Bunny Preview 以 interactionOnly=true 启动 RefreshRateService；app.dart:165 使用 BunnyRefresh 包裹根 child。
- Android 目标：android/app/build.gradle.kts:20-29,70,94-96,110-112 提供 bunny preview 应用 id、arm64-v8a 与 bunny 清单/资源。
- 测试模式：--dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true；Flutter 命令使用 --no-version-check test --no-pub -r expanded --concurrency=2。
- 被测路径：主聊 BunnyHome -> BunnyChatList；任务页 BunnyTaskDetailPage（>100 行在有 pivot 时定位最新行）-> BunnyChatList；消息气泡 -> BunnyMarkdown / _HistoryThumbnail / ask 卡 -> _ChatRowCache；刷新 -> RefreshRateService + BunnyRefresh。

## 3. 本组文件

- docs/research/v15-fling/README.md：结论、状态、渲染器证据、口径与交接。
- docs/research/v15-fling/findings.md：6 条静态发现、最短复现、期望与边界。
- docs/research/v15-fling/static-audit.md：19 项静态审计证据表。
- docs/research/v15-fling/test-matrix.md：所有场景、消融、探针、高刷与预期红测矩阵。
- docs/research/v15-fling/environment.md：本文件。
- dsh-go/tooling/bunny-reliability/v15-fling/static-audit.mjs：只读审计真实源码事实/行号/哈希。
- .../selftest.mjs：统计与脱敏/提取/种子自检。
- .../metrics.mjs：脱敏、JSON 行提取、min/median/max、warmup 排除、探针/运行聚合。
- .../instrument.mjs：仅在临时副本注入 V15Probe 计数器并输出 diff。
- .../probe/v15_fling_probe.dart：被注入到临时副本 lib/bunny/v15_fling_probe.dart 的计数器实现。
- .../run-v15-fling.mjs：编排器（--root 指向独立被测工作树）。
- .../flutter/*.dart：夹具、harness、主/探针/刷新/复现测试；运行时拷入临时 app/test/bots/。
- .../.gitattributes：仅对该目录内 *.diff 关闭空白检查（probe.diff 的上下文空行以空格开头，保留补丁可应用性）。
- .../results/baseline-v14/：本轮基线产物（summary、environment、commands、metrics、static-audit、instrument-validation、probe.diff、logs）。

以上仅新增两个 QA 路径；产品源码、旧断言、依赖锁与其他组产物未改动。

## 4. 已实际运行的命令与结果

工作树准备（已核对）：

```bash
cd /workspace/qa-v15-fling/wt
git rev-parse HEAD   # f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
git branch --show-current  # qa/v15-fling
git status --short   # 仅本组两个新增未跟踪路径
```

Node 自检（PASS）：

```bash
cd /workspace/qa-v15-fling/wt
node dsh-go/tooling/bunny-reliability/v15-fling/selftest.mjs
```

静态审计（19/19 PASS）：

```bash
cd /workspace/qa-v15-fling/wt
node dsh-go/tooling/bunny-reliability/v15-fling/static-audit.mjs \
  --root /workspace/qa-v15-fling/wt \
  --out dsh-go/tooling/bunny-reliability/v15-fling/results/baseline-v14 \
  --label baseline-v14
```

基线编排（Flutter 缺失时退出码 3；PASS=3 selftest/static/scope，BLOCKED=3 target/metrics/probe，NOT_RUN=1 repro）：

```bash
cd /workspace/qa-v15-fling/wt
node dsh-go/tooling/bunny-reliability/v15-fling/run-v15-fling.mjs \
  --root /workspace/qa-v15-fling/wt \
  --label baseline-v14 \
  --out dsh-go/tooling/bunny-reliability/v15-fling/results/baseline-v14 \
  --expect-sha f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
```

临时副本插桩锚点校验（PASS；仅静态脚本校验，未编译/未运行，副本已删除）：

```bash
rm -rf /workspace/qa-v15-fling/probe-check-app
mkdir -p /workspace/qa-v15-fling/probe-check-app
cp -r /workspace/qa-v15-fling/wt/dsh-go/app/lib /workspace/qa-v15-fling/probe-check-app/lib
node /workspace/qa-v15-fling/wt/dsh-go/tooling/bunny-reliability/v15-fling/instrument.mjs \
  --app /workspace/qa-v15-fling/probe-check-app \
  --diff /workspace/qa-v15-fling/wt/dsh-go/tooling/bunny-reliability/v15-fling/results/baseline-v14/probe.diff
rm -rf /workspace/qa-v15-fling/probe-check-app
wc -l /workspace/qa-v15-fling/wt/dsh-go/tooling/bunny-reliability/v15-fling/results/baseline-v14/probe.diff
```

## 5. 有 Flutter 环境时的复跑命令

依赖准备（离线）：需要可用的 Flutter SDK（满足 pubspec sdk ^3.13.5）、已准备好的 PUB_CACHE，以及可加载的中文字体目录（NotoSansCJK-Regular.ttc / NotoSansCJK-Bold.ttc）。

```bash
cd /workspace/qa-v15-fling/wt
FLUTTER=/path/to/flutter
PUB_CACHE=/path/to/pub-cache
FONT_DIR=/path/to/cjk-fonts
node dsh-go/tooling/bunny-reliability/v15-fling/run-v15-fling.mjs \
  --root /workspace/qa-v15-fling/wt \
  --expect-sha f411d72ff246aa0153a8c7fa5c9ff3a6771451bf \
  --label baseline-v14-rerun \
  --out /workspace/qa-v15-fling/wt/dsh-go/tooling/bunny-reliability/v15-fling/results/baseline-v14-rerun \
  --flutter "$FLUTTER" \
  --pub-cache "$PUB_CACHE" \
  --font-dir "$FONT_DIR" \
  --scales 1000,10000,50000 \
  --repeat 5
```

说明：编排器先复制 dsh-go/app 与 dsh-go/packages/dsh_client、dsh-go/packages/dsh_remote、packages/mbot_settings 到临时目录；若临时副本没有 .dart_tool/package_config.json 则执行 --no-version-check pub get --offline，失败则把 Flutter 阶段标为 BLOCKED。可用 --skip-pub-get 跳过（需副本自带配置），--probe-scales 控制探针规模（默认 1000），--probe-repeat 控制探针重复（默认 1），--keep-temp 保留临时目录以排查。

V15 复测（收到主控给出 V15 SHA 后）：

```bash
cd /workspace/qa-v15-fling/wt
node dsh-go/tooling/bunny-reliability/v15-fling/run-v15-fling.mjs \
  --root <V15 独立工作树> \
  --expect-sha <V15 完整 40 位 SHA> \
  --label v15-<SHA 前 8 位> \
  --out /workspace/qa-v15-fling/wt/dsh-go/tooling/bunny-reliability/v15-fling/results/v15-<SHA 前 8 位> \
  --flutter "$FLUTTER" --pub-cache "$PUB_CACHE" --font-dir "$FONT_DIR" --repeat 5
```

结果目录固定为 results/v15-<短 SHA>，不覆盖 baseline-v14（也不覆盖 baseline-v14-rerun）；summary.json 记录被测 head/expectSha/baselineSha 与各 stage 状态。

## 6. 验收状态口径与缺口

- PASS 仅指实际执行并通过的 Node 自检、静态审计、scope/SHA 与临时副本插桩锚点校验。
- Flutter widget 测试、既有 3 个指定测试、1k/10k/50k 微基准、高刷接线、探针计数与内存/缓存测试：因无 Flutter/Dart SDK，全部 BLOCKED / NOT_RUN；commands.json 的 intendedOrBlocked 记录预期命令。
- 预期红测 V15F-01 / V15F-03：NOT_RUN；有 Flutter 时若如预期失败，应作为缺陷证据而非 PASS，并复核 findings。
- 真机 ARM64 数据（FrameTiming、实际刷新率、FPS、功耗/省电）未采集，且工具不输出这些换算；需要主控在真机上单独核对。
- GitHub 远端在基线环境不可达（TLS 连接被终止）；提交后需在有网环境用 git ls-remote 核对完整 SHA，推送被拒时只做非强推，并交付增量 ZIP 与可还原 bundle/patch。