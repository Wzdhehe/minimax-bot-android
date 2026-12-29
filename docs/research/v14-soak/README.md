# V14 独立长稳、审批历史与诊断隐私验收（V13 基线）

固定基线：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
独立分支：`qa/v14-soak`（仅新增本目录与 `dsh-go/tooling/bunny-reliability/v14-soak/`）。

| 文档 | 内容 |
| --- | --- |
| `00-EXECUTIVE-SUMMARY.md` | 结论、关键数字、剩余风险与主控接线要求 |
| `01-BASELINE-AND-SCOPE.md` | 基线核验、环境、Bunny Preview 入口边界、禁止项遵守 |
| `02-V13-TEST-RESULTS.md` | V13 宿主全套、既有专项、独立用例、5 次短基准 |
| `03-SOAK.md` | 92 分钟真实墙钟三臂 soak：样本、GC、RSS、fd、SQLite、审批状态 |
| `04-APPROVAL-HISTORY-AND-RETENTION.md` | 审批状态语义、保留期/限量/幂等/重启契约、V13 缺口 |
| `05-DIAGNOSTIC-PRIVACY.md` | 诊断/任务事件/receipt/stdout 合成敏感串注入结果与边界 |
| `06-V12-EXTERNAL-ARRAYBUFFERS-AND-FIXTURE.md` | V12 66 分钟外部内存增长复核与夹具影响分析 |
| `07-DEFECTS-RISKS-AND-BLOCKED.md` | DEF-V14SOAK-001、观察项、风险、未测项与真机清单 |
| `08-REPRODUCE-AND-EVIDENCE.md` | 可指定 `--root` 的复跑命令、证据索引、交付检查 |
| `09-HANDOFF-TO-MAIN.md` | V14 集成输入、审批清理 API 接线要求与复测清单 |
| `evidence/` | 脱敏 TAP/摘要/soak 分段与样本、`verification.json` |

> 边界：所有证据来自 Linux Node 宿主与合成 SQLite/假时钟/模拟依赖；没有 Android 设备、
> **Flutter/Dart、JDK/Kotlin、Gradle、Android SDK 或真实账号/模型/网络**。主机 Node 的堆、
CPU、定时器次数不能当作手机耗电、系统唤醒或真机 FPS；相关平台项在 07 中明确列为 BLOCKED/未测。
