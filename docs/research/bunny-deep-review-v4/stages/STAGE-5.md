# Stage 5 — 长期压力测试与新旧对比

- 状态：完成 30 分钟真实时长 soak 与新旧对比；2h/6h 分段未执行（沙箱 30 分钟活动限制）。
- 30 min soak：真实时钟，单进程；每轮 50 权限转换 + 100 诊断回合 + 100 路由判定 + 40 派工判定，每 25 轮一次真实 scheduler stop→held→advance→complete；每 15 s 采样 RSS/heap/external/CPU/event-loop lag/资源。
- 结果：60,131 轮、0 错误，权限转换 3,006,550 / 诊断回合 6,013,100 / 路由判定 6,013,100 / 派工判定 2,405,240 / scheduler 周期 2,405；RSS 首/末/峰值 75.6/116.5/117.3 MiB（末四分位较首四分位 +2.4 MiB，平台期）、heapUsed 末四分位 19.7 MiB、maxLag 44 ms、activeResources 0–1（首末差 -1）、handles 0。详见 `12-BENCHMARK.md` 与 `results/soak-30m.json`。
- 新旧对比：权限/e0703ca→9c938a9 的轮询退避与可见性对比见 03；提交级新改动（8ac1c82、9c938a9）纳入静态与既有测试回归（test-bunny-phone 29、test-bunny-dispatch-browser 17）。
- 说明：不使用加速模拟时间；未做的长测在 14-T11 列出。

产出：`12-BENCHMARK.md`、`benchmarks.json`、`results/soak-30m.json`、`results/benchmarks-raw.json`。
