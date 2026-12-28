# 原始证据与校验索引

所有证据位于 `dsh-go/tooling/bunny-reliability/v12-combined-final/evidence/`。

| 路径 | 内容 |
| --- | --- |
| `environment.txt` | 运行环境、Node/Python 版本、缺失工具链、基线 HEAD/分支/remote |
| `test-summary.json` | 9 个独立测试文件 / 25 用例统计与逐文件耗时 |
| `tap/*.tap` | 每个独立测试文件的原始 Node TAP 输出（未编辑） |
| `regression-summary.json` | 13 个既有套件 / 169 用例回归统计 |
| `regression/*.tap` | 既有套件原始 TAP |
| `soak-status.json` / `soak.log` / `soak.pid` | 66 分钟 soak 运行状态、标准输出/错误日志、进程记录 |
| `soak-samples.jsonl` | soak 约 15 秒周期采样（RSS/heap/external/iterations/errors），仅供脱敏数值分析 |
| `soak-summary.json` | soak 汇总（墙钟、迭代、错误、features、首末/峰值、最终 DB/行数、fixture 边界） |
| `soak-analysis.json` | 由 `soak/analyze.mjs` 计算的分位均值与速率 |
| `source-refs.json` | 基线源码位置行号索引（文件→符号→行号） |
| `verification.json` | `verify.mjs` 最终校验结果（测试/回归/soak/脱敏/词表/允许目录） |

## 脱敏与证据卫生

- 证据中不使用真实凭据、真实账号、真实付费模型输入；测试内合成敏感串仅用于断言脱敏，不出现在 evidence JSON/TAP/文档中（由 `verify.mjs` 扫描 `sk-*`、`Bearer <长串>`、`SECRET_*` 等模式；TAP 中不包含源码断言文本）。
- soak 临时 SQLite 目录 `evidence/.soak-*` 在进程结束时删除；夹具采样数组/权限行有界（见 02-TEST-AND-SOAK.md）。
- 未将任何产品生成物、临时 node_modules 符号链接、构建缓存提交到分支；仅提交两个允许目录。

## 校验结果

`verify.mjs` 最终输出：**`ok=true, failed=0, checks=21`**（结果文件 `evidence/verification.json`）。21 项检查全部通过：

- 独立测试：9 个文件 / 25 用例全过、0 失败/跳过/取消、每个文件 exit=0、9 份 TAP 齐全；
- 既有回归：13 个文件 / 169 用例全过、每个文件 exit=0；
- soak：真实墙钟 3960.03 秒（>3600）、0 错误且 errorList 空、`fixture.bounded=true` 与 `tempDirRemoved=true`、最终 permissions=37（<=100）、plugins=2（<=128）、`soak-analysis.json` 存在、heapUsed 末四分位相对首四分位 +30.7%（<+200% 门槛）；
- 脱敏扫描：evidence/docs 与 TAP 对凭据/SECRET 模式 0 命中；
- 静态词表：服务端诊断 65 个错误码被 Dart `_codes`（129）全部接受、49 个工具名被 Dart `_known`（50）全部接受，roles/stages/modes 均为 Dart 白名单子集；
- 范围检查：`git status` 仅含两个允许目录（无临时符号链接/生成物残留）。

校验器可随时复跑：

```bash
node dsh-go/tooling/bunny-reliability/v12-combined-final/verify.mjs
```

校验器检查：独立测试全过且 TAP 齐全；回归全过；soak 墙钟 >=3600s、0 错误、夹具标记有界、权限行 <=100、插件行 <=128、堆末四分位相对首四分位增长 <200%；证据/文档无敏感标记；服务端诊断词表被 Dart 白名单接受；`git status` 仅含两个允许目录。
