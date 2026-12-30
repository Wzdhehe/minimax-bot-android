# V16 联合复验交接（qa/v16-telegram-retest）

## 状态

- 被测：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`（tree `2f9ebe3da74d157e5dc150112a2893ab0e296b6f`）；对照 V15 `2335517184...`；旧 `qa/v16-telegram @ 38ea8c4e` 与旧输出 ZIP 未覆盖。
- 分支：`qa/v16-telegram-retest`；只新增 `docs/research/v16-telegram-retest/` 与 `dsh-go/tooling/bunny-reliability/v16-telegram-retest/`。
- 复验结果：`results/results-v16-retest.json` 的 `ok=true`；productRegression 5/5、cleanRetest 3/3、productFixture 4/4、retestPlan、probe 全部 PASS；探针补丁反向还原哈希一致。

## 复现

```bash
cd /workspace/v16-telegram-retest
node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run.mjs --root /workspace/v16-telegram-retest
```

只跑探针：`node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run-probe.mjs --root /workspace/v16-telegram-retest`。
运行器会创建 `/workspace/.tmp-v16-retest` 临时归档副本，在副本离线 `pub get` 并执行全部套件，结束自动清理；工作树产品文件保持只读（`productTrackedStatus=''`）。

## 关键结果

- 实际产品 `BunnyTaskProjection` vs 全量 oracle：5 seeds / 425 步 / 0 差异 / 325 回退 / 279 次旧卡变化 / 135 丢弃；独立 V15 reducer 差分同结果。late tool、跨页审批、更正回退、live 落盘定向用例全过。
- 默认打开 5 万库：2 请求只取最新 50 条；widget itemCount 53，探针 1 次重建/行 50/itemBuilder 53；纯基准 0.601 [0.375,0.827] ms（n=5）。
- 已加载 5 万追加 1/8/10：旧 Map 操作 0 vs legacy 1,746,370/1,746,475/1,746,521；行计划 rows 33333→+k，writes/changed +k，节点 37/296/370；50k 行计划全量核对 + 焦点隐藏一个秩通过；锚点位置不变；widget 50 条后追加 10 条 offset/topLeft 保持。
- 空轮询 30 s 32 次、todo 15 s 17 次、live 流 30 s 108 次均 0 持久重建/0 页面重建；live 首次 1 次重建、文本 delta 仅局部通知；live 落盘行数不增、游标 60→61。
- 联合产品回归（task 4 / combined 2 / main 10 / ui 6 / cost 12 轮）全过；主聊 5 次进度递增 `v16 state=5 progress=5 inbox=0 bytes=30400 reused=true`，cost append=false builds=0/reused=5，append=true builds=5/reused=5/replacedRows=0。未发现任务时间线、主聊复用、浏览器审批/输入局部更新退化。

## 未覆盖与后续

- 无宿主阻断；宿主数据不能换算手机帧率/功耗。未构建 APK、未连 Android ARM64 真机、未测真实 WebView/IME/120Hz/低内存 GC/Doze/完整 App 套件；未在 widget 中强制加载全部 5 万条（需 1000 页），只做 50k 纯投影/行计划锚点与 50 条 widget 锚点；上游 Telegram 本轮未编译运行。
- 建议真机抽测：打开 5 万库后快速反向 fling、加载 50k 后连续追加、首条 live/流式思考、旧卡迟到文件、切换浏览器审批再返回、身份切换与长历史补页。
- 旧复验与原始证据保留在 `/workspace/v16-telegram` 及 `/workspace/output/bunny-v16-telegram/`；本分支新增工具说明见 `dsh-go/tooling/bunny-reliability/v16-telegram-retest/README.md`，适配见 `ADAPTATION.md`/`01-ADAPTATION.md`。
