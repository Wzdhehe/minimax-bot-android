# 07 · 证据索引与校验

## 1. 证据文件

所有证据位于 `dsh-go/tooling/bunny-reliability/v14-display/evidence/`，由最终一次 `run-all.mjs --root <PRODUCT_ROOT> --runs 5 --warmup 1` 生成（UTC 2026-12-29T06:16:55Z 起；最终 `test-summary.json` 生成于 06:17:01Z）。

| 文件 | 内容 | SHA256 / 备注 |
| --- | --- | --- |
| `evidence/measurements.json` | 67 条结果（source/conservative/activity-scoped 全 21 场景 + idle-450 4 场景）；每条含 5 次统计`stats`、分窗口中位数`windows`、零抖动`canonical`；顶层含环境、源码事实、framework facts 哈希、seed/样本量/墙钟（紧凑 JSON 保存，内容与运行时生成一致） | `a275dc2d…`（完整值见文末 `SHA256SUMS`） |
| `evidence/source-facts.json` | 源码摘要、文件 SHA256/行数、常量与语义标志、关键行与引用；`root` 已脱敏为 `<PRODUCT_ROOT>` | `5bc680df…` |
| `evidence/test-summary.json` | 行为测试 12/12；5 个 repro 结果（exitCode=1、fail=1、firstError、expectedOnV13Baseline=fail）；产品根脱敏 | `ffd1d718…` |
| `evidence/measure.stdout.log` / `measure.stderr.log` | 测量运行日志；stderr 为空文件 | 脱敏；stderr 0 bytes |
| `evidence/tap/behavior.tap` / `behavior.stderr.log` | Node `--test --test-reporter=tap` 行为测试输出与 stderr | 脱敏；stderr 0 bytes |
| `evidence/tap/repro-01..05*.tap` / `*.stderr.log` | 5 个复现用例 TAP 输出与 stderr（均失败，按预期记录） | 脱敏；stderr 0 bytes |
| `fixtures/flutter-framework-facts.json` | 上游 Flutter stable 3.50.4 事实快照（commit、URL、SHA256、摘录与限制） | 文件 SHA256 `8a4912707b942d740c8bab20cf5d0833d05bcdd27919e26c78e2f1bf792d3367` |

> 证据目录所有文件已检查不含 `/workspace/`、`/run/csi/` 或真实用户路径；只包含合成场景统计与源码事实，不含密钥、账号或用户数据。

## 2. 如何查看与复核

```bash
cd <PRODUCT_ROOT>/dsh-go/tooling/bunny-reliability/v14-display

# 快速看测试状态
node -e 'const s=require("./evidence/test-summary.json"); console.log(JSON.stringify({counts:s.counts,behavior:s.behavior,repro:s.repro.map(r=>({file:r.file,status:r.status,firstError:r.firstError}))},null,2))'

# 列出所有场景的 source 中位数
node -e 'const m=require("./evidence/measurements.json"); for(const r of m.results.filter(x=>x.variant==="source")) console.log(r.scenario, r.stats.highRefreshMs.median, Object.fromEntries(Object.entries(r.windows).map(([k,v])=>[k,v.highRefreshMs.median])))'

# 复核脱敏（应无输出）
grep -R -n -E '/workspace/|/run/csi/' evidence || true
```

## 3. 当前关键哈希

最终证据文件（可用 `sha256sum -c evidence/SHA256SUMS` 复核）：

```text
a275dc2de38162c85226f45b84af3dc4db6ad0d97dfcbefb3ef7771b26299b05  evidence/measurements.json
5bc680df96925ffde566a5b004954d05fb55919daac861f333e7a8cbd44e474d  evidence/source-facts.json
ffd1d71880811ad1d33910f654382d68664b2a832e0b1773deef1dc1d134da21  evidence/test-summary.json
```

> 若之后重跑 `measure.mjs`/`run-all.mjs`，`measurements.json`（含 `wallMs` 与时间戳）和 `test-summary.json.generatedAt` 会变化、且默认写回缩进格式，请以新生成文件和 `evidence/SHA256SUMS` 为准，并更新本节哈希；`source-facts.json` 的源码摘要不应变化（除非产品源码/工具变化）。为控制连接器单次请求载荷，本提交中的 `measurements.json` 用紧凑 JSON 保存，数据与 `measure.mjs` 生成结果逐字段一致。

## 4. 版本与环境记录

- 被测基线/被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；分支 `qa/v14-display`
- 工具脚本：`measure.mjs` / `run-all.mjs` schema v1；`lib/display-world.mjs` / `lib/source.mjs` / `lib/scenarios.mjs`
- 环境：Node `v22.19.0`、Python `3.11.2`、git `2.39.5`、Linux x86_64（2 vCPU AMD EPYC / 5 GiB）
- 模拟时间合计：8,722s（约 2h25m22s，469 次执行）；measure 套件墙钟 `totalWallMs=602.1ms`；完整 `run-all` 约 6.9s（沙箱）
- 行为测试 12/12 通过；5 个最小复现用例失败（预期红测，不计通过）；Flutter/Android/真机未执行（BLOCKED/NOT_RUN）。
