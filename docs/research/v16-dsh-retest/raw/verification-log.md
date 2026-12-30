# V16 复验验证日志摘录

以下摘录来自本次实际执行的临时日志（日志原件位于 `/workspace/.mcode03-tmp/`，不提交临时目录）；所有命令均未修改产品代码、锁文件或只读工作树。

## 1. 真实 Dart：优先三文件（24 项）

命令（仓库外临时副本）：

```bash
T=/workspace/.mcode03-tmp/v16-dsh-retest-flutter
cd "$T/dsh-go/app"
export PUB_CACHE=/workspace/.tools/pub-cache
export DSH_TEST_FONT_DIR=/workspace/.tools/fonts
/workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub \
  --concurrency=1 -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  test/bots/bunny_v16_main_test.dart \
  test/bots/bunny_v16_combined_test.dart \
  test/bots/bunny_v16_cost_test.dart
```

关键输出：

```text
00:15 +24: All tests passed!
```

关键用例输出（位于 `v16-flutter-17.log` 的 V16 cost 输出）：

```text
COST append=false round=0 states=5 progress=5 inbox=0 bytes=12500 builds=0 reused=5 replacedRows=0
COST append=false round=5 states=5 progress=5 inbox=0 bytes=12500 builds=0 reused=5 replacedRows=0
COST append=true round=0 states=5 progress=5 inbox=0 bytes=12500 builds=5 reused=5 replacedRows=0
COST append=true round=5 states=5 progress=5 inbox=0 bytes=12500 builds=5 reused=5 replacedRows=0
```

`bunny_v16_main_test.dart` 输出包含：

```text
v16 state=5 progress=5 inbox=0 bytes=30400 reused=true
```

## 2. 真实 Dart：Bunny 17 文件（167 项）

命令：

```bash
cd /workspace/.mcode03-tmp/v16-dsh-retest-flutter/dsh-go/app
export PUB_CACHE=/workspace/.tools/pub-cache
export DSH_TEST_FONT_DIR=/workspace/.tools/fonts
/workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub \
  --concurrency=1 -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  test/bots/bunny_{v16_main,v16_cost,history,history_hub,home,home_state,timeline,chat_interactions,scrolling,poll_policy,poll_wiring,v15_work,v9_idle,v9_render_idle,performance,v8_performance,permission_panel}_test.dart
```

输出末尾：

```text
01:42 +167: All tests passed!
```

## 3. 真实 Dart：V15 基线 cost 对照

将 `/workspace/v16/flutter-v15-baseline/dsh-go/app/lib/bunny`（只读 worktree 保持干净）复制到临时副本，运行单个 `test/bots/bunny_v16_cost_test.dart` 后恢复 V16 目录。关键输出：

```text
COST append=false round=0 states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=450
COST append=false round=5 states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=450
COST append=true round=0 states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=465
COST append=true round=5 states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=465
00:05 +12: All tests passed!
```

## 4. Linux Preview

临时环境位于 `/workspace/.mcode03-tmp/linux-preview`；真实插件生成物按仓库 `build.mjs` 逻辑由官方 `83d6ef` 源码构建后重建 runtime。

`test-bunny-v16-main-preview.py`：

```text
PASS: shared device timeline, scope and epoch, cursor echo, restart
EXIT=0 SCRIPT=v16-main
```

7 个 probe 专项 + 插件 owner（每条退出码 0，13 条 PASS）：

```text
PASS: shared device timeline, scope and epoch, cursor echo, restart
PASS: pending metadata, accepted, duplicate, durable receipt, wrong owner
PASS: task approval while main stream stays open, stale turn, replay, receipt
PASS: provider failure, progress replay, stop, confirmed dispatch, cold history
PASS: main chat direct skill, native approval, navigate, inspect, no assignments
PASS: old chat, real assignment receipt, one approval, simulated navigate and inspect
PASS: live steering
PASS: Chief steering
PASS: manual schedule reuse
PASS: controlled recovery
PASS: project and dependencies
PASS: todowrite, task list, stop, cold restore, workbench
PASS: dual profile, stale download, logout, ABA, invalid host, restart
```

完整 `test-bunny-preview.py`（按原脚本原断言，预期非零退出）：

```text
Traceback (most recent call last):
  File ".../dsh-go/tooling/android-node-probe/test-bunny-preview.py", line 908, in <module>
    wait_for('completed')
  File ".../dsh-go/tooling/android-node-probe/test-bunny-preview.py", line 262, in wait_for
    assert current.get('terminal') == status, current.get('terminal')
AssertionError: None
```

对应 step 1 首轮普通文本响应；QA 文档 `docs/qa/v16-main.md` 自报 V15 固定提交与本组均失败，后续阶段 NOT_RUN。

## 5. JS 离线镜像正式运行

```bash
cd /workspace/v16/dsh-retest
node dsh-go/tooling/bunny-reliability/v16-dsh-retest/run.mjs \
  --root /workspace/v16/dsh-retest-target \
  --seed 20261230 --warmup 1 --repeats 5 \
  --out docs/research/v16-dsh-retest/raw/v16-retest-results.json
```

关键输出：

```text
scenarios=24 repeats=5 warmup=1 seed=20261230
progress_only n=5 actionMs=2.628[2.587-4.009] loaded=90 db=1200 renderedVisible=12 det=yes
progress_growth_incremental n=5 actionMs=4.382[3.445-4.580] loaded=95 db=1205 renderedVisible=12 det=yes
all deterministic=true
```
