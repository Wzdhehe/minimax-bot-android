# V16 Telegram/timeline 联合复验工具（qa/v16-telegram-retest）

本目录是独立复验分支 `qa/v16-telegram-retest` 的研究夹具，不是产品代码。
被测提交固定为联合候选 `origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，
对照 V15 `2335517184bbb50ae05b49c20772f4c023c64792`，参考旧复验分支
`qa/v16-telegram @ 38ea8c4e64d1533ac29b2c55ca507e348037ae5a` 的原夹具与数据。
全部事件、任务、审批均为合成数据；不访问账号、模型、网络服务或设备。

## 运行

```bash
node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run.mjs \
  --root /workspace/v16-telegram-retest
```

只跑适配后的旧插桩探针（自动创建并清理一次性副本，校验补丁还原哈希）：

```bash
node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run-probe.mjs \
  --root /workspace/v16-telegram-retest
```

`run.mjs` 会先把被测提交归档到工作区内的临时目录（默认 `/workspace/.tmp-v16-retest`），
在副本里离线执行 `flutter pub get --offline` 与全部测试，结束后删除副本；被测工作树不落盘修改。

## 套件

1. `productRegression`：联合提交自带的 V16 产品测试（task / combined / main / ui / cost）。
2. `cleanRetest`：直接使用实际产品投影 `BunnyTaskProjection` 的复验。
   - oracle：5 个固定 seed、425 步随机序列逐步对比全量 `bunnyBuildTaskTimeline`，
     覆盖 late tool、跨页审批、更正回退（replace + rebuild）、live 首次出现与落盘、
     out-of-order/prepend、权限气泡跳过、默认 50 条事件窗口。
   - bench：固定 seed 20261230、warmup=2、reps=5（n=5），分开测量
     “默认打开 5 万事件库（只加载最新 50 条）”与“已加载 5 万条后追加 1/8/10 条”，
     并使用包装 Map 统计旧事件 Map 访问次数；同时验证 `TaskSequence.position` 锚点不漂移。
   - widget：真实 `BunnyTaskDetailPage` 的请求序列/行数（默认打开 5 万库、追加 1/8）、
     live 首次出现→文本变化→落盘替换（游标由 60 前进到 61）、加载 50 条后追加 10 条的读者锚点。
3. `productFixture`：运行产品自带 `test/bots/bunny_v16_fixture.py --probe`，在一次性副本生成
   oracle（实际产品投影 vs 独立 V15 reducer）、compare（1k/10k/50k + 1/8/10 的行位置/节点/旧 Map 读取）、
   widget contract 与 probe 测试并执行。
4. `retestPlan`：仅在夹具增强副本中运行的 50k 真实行计划检查：`_TaskRows` 行/writes 增量、
   marks/byEvent/byMessage/position 全量核对、焦点请求只隐藏一个秩、旧 Map 读取为 0、树节点复制上界。
5. `probe`：适配后的旧探针（一次性副本打补丁、运行旧断言 + `actualBatch` 新增断言、反向补丁并核对 sha256）。

## 输出

- `results/results-v16-retest.json`：总结果（套件状态、记录、日志路径与 sha256、环境、适配摘要）。
- `results/results-v16-retest-probe.json`：探针原始记录与补丁前后/还原哈希。
- `results/*.log`：各套件 Flutter 日志（含原始记录行）。
- `docs/research/v16-telegram-retest/00-REPORT.md`、`03-results.md`、`HANDOFF.md`：结论与复现说明。

## 边界

宿主 Flutter 测试 VM 的毫秒数、工作计数与行构建次数只代表合成宿主测量，
不能换算为 Android 手机帧率、功耗、系统唤醒或真实滚动手感；本项目未构建 APK、未连真机。
“默认打开 5 万库”只发 2 个 `task` 请求加载最新 50 条；“已加载 5 万后追加”是纯投影/行计划基准，
二者在结果中分开标注。完整适配变更见 `ADAPTATION.md`。
