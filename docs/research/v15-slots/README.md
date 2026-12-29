# V15 Slots QA · 使用说明

本目录是 `Wzdhehe/minimax-bot-android` 的独立 QA 工作区（分支 `qa/v15-slots`），只新增本组目录，不改产品、旧断言或其他组产物。

## 目录结构

```text
docs/research/v15-slots/
  README.md                    本说明
  REPORT.md                    首轮 V14 基线 QA 报告（中文）
  CHECKPOINT.md                进度与 V15 复测待办
  evidence/v14-baseline/
    results.json               机器可读完整结果（22 场景 / 157 检查）
    SUMMARY.md                 自动生成的分场景证据摘要
dsh-go/tooling/bunny-reliability/v15-slots/
  run.mjs                      夹具入口（22 场景）
  lib/world.mjs                真实产品加载 + 合成调度世界/权限宿主/虚拟时钟/时间线
```

## 运行

要求 Node 22+（使用 `node:sqlite`）。`--root` 指向任意被测产品工作树，`--official-root` 可选，仅用于官方只读对照校验。

```bash
cd /workspace/v15/slots
node dsh-go/tooling/bunny-reliability/v15-slots/run.mjs \
  --root /workspace/v15/slots \
  --official-root /workspace/v14/official-src \
  --out docs/research/v15-slots/evidence/v14-baseline \
  --label v14-baseline
```

- 退出码：全部 PASS 为 0；有 FAIL 为 1。
- 输出：`<out>/results.json`、`<out>/SUMMARY.md`。
- 首轮（V14 基线）结果：22 场景 15 PASS / 7 FAIL；157 检查 148 PASS / 9 FAIL；`overLimitEvents=0`、`doubleRunEvents=0`。

## V15 复测流程（收到被测 SHA 后）

1. 从该 SHA 建独立工作树（例如 `/workspace/v15/combined`），核对 `git -C <worktree> rev-parse HEAD`。
2. 用同一夹具、只换 `--root` 与 `--out`：

```bash
node /workspace/v15/slots/dsh-go/tooling/bunny-reliability/v15-slots/run.mjs \
  --root <V15 worktree> \
  --official-root /workspace/v14/official-src \
  --out /workspace/v15/slots/docs/research/v15-slots/evidence/v15-<shortsha> \
  --label v15-<shortsha>
```

3. 期望：22/22 场景 PASS、157/157 检查 PASS；重点确认 GAP-01（6 个场景恢复优先）与 GAP-02（`async-question-nonblocking`）。
4. 若复测仍 FAIL，或发现新的超限/双跑/死锁/权限绕过，按 P0/P1 先给最短复现再继续；结果分目录留存，不覆盖 `evidence/v14-baseline`。

## 夹具原则

- 真实加载 `--root` 下的 `bunny-task-scheduler.mjs`、`bunny-workbench.mjs`、`bunny-task-events.mjs`；
- 仅 assignment/task repo、权限 host、ingress、executor、时钟为合成替身；并发/等待/恢复/请求状态机全部走产品代码；
- 所有数据合成，不使用真实账号、模型、外部消息或手机；
- 权限模型严格区分：模型文本不能授权，child-sourced 审批 fail-closed，父任务投影需真实 receipt 绑定。

## 已知限制

- 沙箱无 flutter/dart/adb/java/gradle/kotlinc 与 Android 设备：Android ARM64 真机 `BUNNY_PREVIEW=true` 运行、WebView、真实权限宿主/通知/后台唤醒均为 BLOCKED，仅有 Node 22 产品模块执行与静态接线核对。
- 官方源码只读参考（固定 SHA `83d6ef829e74471eef2ab0adfac9fad361c71967`），官方没有移动端内置浏览器/Android 调度器，不能等同 Android 实测。
