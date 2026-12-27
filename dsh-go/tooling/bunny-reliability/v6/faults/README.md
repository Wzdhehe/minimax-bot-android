# faults · Stage 4 故障注入清单

- 注入器：`../helpers/faults.mjs`（`runFault` / `faultNote`）；场景实现：`../tests/s4-*.test.mjs`。
- 清单：`scenarios.json`（30 个场景：id、名称、试验次数、所属测试文件、证据文件）。
- 复跑：`node ../run.mjs --stage=s4`（会先清空 `results/s4-faults.jsonl`，再依次跑 4 个测试文件）。
- 本轮结果：30 场景 / 5752 次试验全部通过；`faultNote` 记录 S4-18 真实子进程 SIGKILL 12 次、S4-20 8 次。
