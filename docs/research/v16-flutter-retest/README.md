# V16 联合复验（flutter-retest）

- 分支：`qa/v16-flutter-retest`，起点 `origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`。
- 对照：V15 `2335517184bbb50ae05b49c20772f4c023c64792`。
- 仅新增本目录与 `dsh-go/tooling/bunny-reliability/v16-flutter-retest/`；旧交付 `qa/v16-flutter @ c9efb254` 保持不变。

## 文档

- [00-REPORT.md](00-REPORT.md)：结论、V15/V16 中位与范围对照、验证点、退化/风险、未覆盖、真机建议、复现命令。
- [01-ADAPTATION.md](01-ADAPTATION.md)：旧夹具复制到独立目录的逐项适配与未改项（含完整性校验修正）。
- [02-ATTRIBUTION.md](02-ATTRIBUTION.md)：光标/轮询/动画/重建归因、焦点/覆盖/后台/销毁对照。
- [03-TESTS-EVIDENCE.md](03-TESTS-EVIDENCE.md)：定向产品测试 86 项、新增契约 2 项、后台提问 25 项与原夹具复验。
- [HANDOFF.md](HANDOFF.md)：交接摘要、复跑入口与剩余风险。

## 工具与证据

- 运行器：`dsh-go/tooling/bunny-reliability/v16-flutter-retest/{run.mjs,compare.mjs}`
- 夹具：`dsh-go/tooling/bunny-reliability/v16-flutter-retest/flutter/{v16_flutter_perf_test.dart,v16_background_questions_test.dart,v16_retest_contracts_test.dart,mcode08_reference_perf_test.dart}`
- 结果：`evidence/v16-combined/`、`evidence/v15-baseline/`、`evidence/comparison.{json,md}`、`evidence/tooling-adaptation.diff`
