# V14-notify · 后台常驻、通知与到点唤醒（首轮 V13 基线验收）

本目录是 MCode 独立验收员对仓库 `Wzdhehe/minimax-bot-android` 的 V14 主题首轮验收报告。**首轮固定测试 `origin/fix/v13-combined` 的 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，不等待 V14 集成 SHA**；收到 V14 集成 SHA 后由同一对话使用同一工具复测。

## 结论速览

| 项 | 结果 |
|---|---|
| 工作分支 / 工作树 | `qa/v14-notify` / `/workspace/review/repo-v14`（独立 worktree，未改动其他工作树） |
| 基线 SHA（远端复核） | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`origin/fix/v13-combined`，`git ls-remote` 核对一致） |
| 被测 SHA | 同基线 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；**V14 集成 SHA 尚未提供，本轮不是 V14 集成验收** |
| 参考材料 | 仅从 `qa/v12-combined-final@e0d2a038d575e0e8ae8d1344b3553fdc27fc0918` 独立导出到 `/workspace/review/ref-v12` 阅读；未合并旧 QA 分支 |
| 既有未改测试 | Kotlin 纯逻辑 24/24；Node `bunny-schedules.test.mjs` 29/29、`schedule.test.mjs` 1/1、`test-bunny-continuity.mjs` 45/45，全部通过 |
| 新增 Node 夹具 | N01–N06：6/6 通过，71 断言，宿主墙钟约 0.8 s（含真实短定时器 0.6 s） |
| 新增 Android 夹具 | A01–A19：18 通过 + **A15 预期红测**，249 断言，单例墙钟合计约 13.9 s；全部与**未改产品源码**同编译单元编译 |
| 确认缺陷 | **DEF-V14-01（P2）**：通知已发出后、`SharedPreferences.apply()` 落盘前进程死亡，重启会重报同一事件（夹具已复现，真机窗口未测；V9 文档已列为残余窗口） |
| 观察项 | OBS-V14-01 双实例旧账本（模型级，当前单服务不可达）；OBS-V14-02 recheck 不是 due、恢复依赖常驻轮询或 15 分钟 recover；OBS-V14-03 Node 通知队列无 ack/仅启动时清 24h（放大 DEF-V14-01） |
| 未测/阻塞 | 无 Flutter/Dart、Android SDK/Gradle/android.jar、adb、真机/模拟器；锁屏解锁、系统通知渠道/权限弹窗、系统广播、AlarmManager/WorkManager 实际调度、Doze/省电、FGS 系统行为、真机功耗/唤醒/FPS、真实 SQLite Preview 端点均未执行，**不计为通过** |
| 是否通过 | 首轮基线功能夹具**除 A15 外通过**；V14 集成后需复测，且 A15 必须在修复或明确豁免后关闭 |

## 文件索引

- [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md)：最重要结果、剩余风险与主控接线要求摘要
- [01-BASELINE-AND-ENV.md](01-BASELINE-AND-ENV.md)：基线核验、工具版本、命令、样本规模、墙钟与模拟时间
- [02-RUNTIME-MAP.md](02-RUNTIME-MAP.md)：`BotRuntimeService` 与 `DshService` 路径、FGS/WakeLock/WorkManager/Alarm/Node 调度链路
- [03-STATE-SCHEDULE-TABLE.md](03-STATE-SCHEDULE-TABLE.md)：每种状态的调度表与不可移除查询/观测点
- [04-TEST-RESULTS.md](04-TEST-RESULTS.md)：用例矩阵、既有测试、基准中位/范围、失败与未测项
- [05-DEFECTS.md](05-DEFECTS.md)：DEF-V14-01 与 OBS 观察项（文件、行号、复现、期望、实测）
- [06-UNVERIFIED-AND-RISKS.md](06-UNVERIFIED-AND-RISKS.md)：未测项、阻塞原因与残余风险
- [07-WIRING-REQUIREMENTS.md](07-WIRING-REQUIREMENTS.md)：主控接线要求与 V14 集成复测门禁
- 机器可读：`defects.json`、`verification.json`
- 工具与脱敏结果：`dsh-go/tooling/bunny-reliability/v14-notify/{README.md,run-all.sh,results/}`

## 复跑

```bash
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --with-existing --bench --allow-known-red
```

不加 `--allow-known-red` 时 A15 会使脚本以非零退出；缺工具会直接报缺失并退出非零，不静默跳过。
