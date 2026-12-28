# V12 独立联合验收交付索引

- 仓库：`Wzdhehe/minimax-bot-android`
- 固定基线：`fix/v12-combined @ 59452f2481edf754c36920c1c72fb983bb91eed5`
- 独立验收分支：`qa/v12-combined-final`
- 验收范围：仅新增 `docs/research/v12-combined-final/` 与 `dsh-go/tooling/bunny-reliability/v12-combined-final/`；未修改产品源码、依赖锁、CI、签名、上游 pin 或既有断言。
- 测试工具根目录：`dsh-go/tooling/bunny-reliability/v12-combined-final/`

## 文档

| 文件 | 内容 |
| --- | --- |
| [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md) | 结论、测试统计、soak 摘要、缺陷概览、限制与阻塞 |
| [01-SCOPE-MATRIX.md](01-SCOPE-MATRIX.md) | 8 个验收范围逐项覆盖矩阵（实测 / 静态 / 阻塞 / 未验证） |
| [02-TEST-AND-SOAK.md](02-TEST-AND-SOAK.md) | 独立测试、既有回归复跑、66 分钟墙钟稳定性 soak 数据与复跑方法 |
| [03-DEFECTS.md](03-DEFECTS.md) | P0–P3 缺陷清单（本轮新增 0 项）、已知遗留观察、设计确认、环境阻塞 |
| [04-SOURCE-REVIEW.md](04-SOURCE-REVIEW.md) | 源码位置、静态确认点、诊断词表一致性校验 |
| [05-DEVICE-CHECKLIST.md](05-DEVICE-CHECKLIST.md) | Android 真机 / 模拟器验收清单及阻塞项 |
| [06-EVIDENCE-INDEX.md](06-EVIDENCE-INDEX.md) | 原始证据清单、脱敏检查、校验器结果与复跑入口 |

## 复跑入口

```bash
cd <repo>
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-all.mjs        # 9 个独立测试文件
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-regression.mjs # 13 个既有套件回归
node dsh-go/tooling/bunny-reliability/v12-combined-final/soak/soak.mjs --duration=3960 --tag=soak --out=dsh-go/tooling/bunny-reliability/v12-combined-final/evidence
node dsh-go/tooling/bunny-reliability/v12-combined-final/soak/analyze.mjs
node dsh-go/tooling/bunny-reliability/v12-combined-final/verify.mjs
```

前置条件与临时生成物处理见 `dsh-go/tooling/bunny-reliability/v12-combined-final/README.md`。
