# V16 研究交付索引

- [SUMMARY.md](SUMMARY.md) — 一页结论、最小兼容方案与未覆盖清单
- [CALL_CHAIN.md](CALL_CHAIN.md) — Bunny 真实调用链、源码行号与 DSH 路径边界
- [UPSTREAM_COMPARE.md](UPSTREAM_COMPARE.md) — 上游固定提交、本仓保留路径、Bunny 三路对照
- [SCENARIOS.md](SCENARIOS.md) — 16 个场景指标表、口径与逐场景解释
- [HANDOFF.md](HANDOFF.md) — 给 Codex B 的优先修改建议、测试清单与复现方式
- [raw/v16-results.json](raw/v16-results.json) — 5 次重复原始结果（seed 20261230，warmup 1）

可运行夹具：`dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs`

```bash
cd /workspace/v16/dsh
node dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs \
  --root /workspace/v16/dsh --seed 20261230 --warmup 1 --repeats 5 \
  --out docs/research/v16-dsh/raw/v16-results.json
```
