# V14-phone · Phone Use 关闭后的空闲开销独立验收（V13 基线首轮）

- 仓库：Wzdhehe/minimax-bot-android
- 分支：`qa/v14-phone`（独立 worktree）
- 固定起点/基线：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 首轮被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（与基线一致；V14 集成 SHA 尚未发布）
- 工具版本：`v14-phone/1.0.0`，模型版本 `v14-phone-tick-model/2`

## 文档索引

| 文件 | 内容 |
|---|---|
| [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md) | 结论、最重要数据、缺陷/观察一览、C 组红线、主控接线要求 |
| [01-METHOD-AND-BASELINE.md](01-METHOD-AND-BASELINE.md) | 基线/远端快照、工具版本、命令、证据分层、样本规模、脱敏口径 |
| [02-ENTRY-BUILD-AND-PLUGIN.md](02-ENTRY-BUILD-AND-PLUGIN.md) | Preview 实际入口、PhonePlugin 注册、构建重写、插件缓存、双路径区分 |
| [03-TICK-LIFECYCLE-AND-QUANT.md](03-TICK-LIFECYCLE-AND-QUANT.md) | PhoneControl 初始化与 tick 生命周期、场景量化、线程残留 |
| [04-A11Y-NOTIFY-VS-TICK.md](04-A11Y-NOTIFY-VS-TICK.md) | 2 秒检查 / 通知确认计时 / 真正无障碍服务的区分 |
| [05-C-GROUP-NEGATIVE-CASES.md](05-C-GROUP-NEGATIVE-CASES.md) | C 组修复必须通过的负面用例（10 must-fix + 13 guard） |
| [06-HOST-MEASUREMENTS.md](06-HOST-MEASUREMENTS.md) | 宿主实测（Node 29×5、自测 11、工具耗时）与宿主口径声明 |
| [07-DEFECTS-AND-RISKS.md](07-DEFECTS-AND-RISKS.md) | 缺陷定位/复现/期望/实测、剩余风险、未测项、V14 复测清单 |
| [evidence/](evidence/) | 脱敏 JSON 证据与 SHA256SUMS |
| [CHECKPOINT.json](CHECKPOINT.json) | 本轮检查点与下一轮动作 |

## 复跑

```bash
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <product-root> --expect baseline
node dsh-go/tooling/bunny-reliability/v14-phone/bench.mjs --product <product-root> --runs 5
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs
```
