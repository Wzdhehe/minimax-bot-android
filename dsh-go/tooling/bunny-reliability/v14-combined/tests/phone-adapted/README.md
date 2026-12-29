# V14-phone · Phone Use 关闭后的空闲开销验收工具

独立验收工具，只读产品源码，不修改产品、老测试或断言，也不调用真机、账号、无障碍服务或网络。

## 用法（产品根目录可指定）

```bash
# 1) 静态事实 + 虚拟时钟模型 + C 组负面用例（基线：期望 must-fix=FAIL / guards=PASS）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product . --expect baseline --label v13-baseline

# 2) 收到 V14 集成 SHA 后（要求 must-fix 全部 PASS、guards 全部 PASS）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product . --expect fixed --label v14-integrated

# 3) 宿主实测（Node 桥测试 5 次中位/范围 + 工具耗时；缺失依赖会记为 skipped，不算通过）
node dsh-go/tooling/bunny-reliability/v14-phone/bench.mjs --product . --runs 5

# 4) 工具自测（合成夹具，11 项）
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs
```

证据默认写到 `<product>/docs/research/v14-phone/evidence/`（可用 `--out` 指定）。

## 文件

| 文件 | 作用 |
|---|---|
| `run.mjs` | 入口；写 static-scan.json / tick-model.json / negatives.json / run-summary.json / SHA256SUMS；`--expect baseline|fixed|none` 决定退出码 |
| `bench.mjs` | 宿主侧测量；写 host-measure.json 并刷新 SHA256SUMS |
| `lib/source.mjs` | 参数、产品根解析、行号/守卫启发式（`markerGuard`）等 |
| `lib/static-scan.mjs` | 只读源码扫描：入口、构建、清单、插件、tick、A11y、线程、计时器、单次 status() 调用点成本；启发式守卫不是 Kotlin 解析器 |
| `lib/tick-model.mjs` | 基于静态事实的虚拟时钟模型（2 s tick、60/3600 s 视界、19 个场景）；不是 Android 运行时/耗电/唤醒/FPS 测量 |
| `lib/negatives.mjs` | C 组负面用例：10 条 must-fix + 13 条 guard |
| `tests/self.test.mjs` | 工具自测（合成数据；不依赖 V13/V14 具体状态） |

负面用例的迭代方式：在 V13 基线运行应得到 `EXPECTED_RED_GREEN`（must-fix 0/10 通过，guards 13/13 通过）；在
修复后的 SHA 运行 `--expect fixed` 应得到 `ALL_GREEN`。自测里有一条用“合成修复事实”验证 23 条可同时满足，
防止 guard 与 must-fix 互相矛盾。
