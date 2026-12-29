# V14-display：高刷与思考动效联合时序验收（V13 基线首轮）

- 仓库：`Wzdhehe/minimax-bot-android`
- 分支：`qa/v14-display`
- 固定基线：`fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 本轮被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（与基线相同；未改产品源码、老测试或断言、CI、上游 pin、签名、依赖锁、APK）
- 实际入口：Android ARM64 Bunny Preview（`BUNNY_PREVIEW=true` → `BunnyHome()`，包名 `io.github.ccch1mneyyy.dsh_app.bunny.preview`）
- 验收环境：云 MCode Linux 沙箱（无 Flutter/Dart/JDK/Android SDK/adb/真机）
- 状态：V13 首轮已完成并交付；V14 集成 SHA 尚未提供，收到后在同一对话复测（见 [06-V14-RETEST.md](06-V14-RETEST.md)）。

## 结论速览

1. 正常滚动高刷链路在 V13 基线中是保留的：`scroll-fling` 滚动窗口 1998.4ms 全部高刷、240 帧；松手 700ms 后释放，`afterScrollRelease` 0ms；`fast-gestures` 合并段 2491.7ms、分段 1191.7ms。
2. 但默认 `auto` 的“无帧 700ms 释放”与思考动效存在确定的时序冲突：静态思考 40s 窗口中 `thinkingAfterSend` 高刷 39000.0ms/4278 帧；聚焦输入框的 500ms 光标闪烁也在 `afterTapSettle` 保持 12000.0ms/24 帧。
3. 另外两条恢复路径会把 auto 锁在最快显示模式而没有新帧：仅 `inactive→resumed` 的恢复在 `afterResume` 保持 20000.0ms/0 帧；`max→auto` 且之后无帧在 `afterAuto` 保持 19000.0ms/0 帧。两者原生末尾均残留 `framesActive=true`、`preferredDisplayModeId=3`。
4. 缺陷共 5 项：4 项 P1 运行时缺陷（DEF-V14D-01..04）+ 1 项 P2 测试接缝/覆盖缺陷（DEF-V14D-05）；P0 = 0。
5. 建议的最小改法是 `activity-scoped`：只让真实活动脉冲驱动 auto，保持 `idleAfter=700ms` 不变，单 idle Timer，恢复和模式切换清理原生 `framesActive`。模型对比中滚动窗口仍为 1998.4ms（240 帧），而上述静止窗口全部降到 0ms 量级。该改法只在模型和文档中提出，**未应用到产品源码**。
6. 行为测试 12/12 通过；5 个最小失败用例（REPRO-01..04、AUDIT-01）在 V13 基线上按设计失败，不能计为通过。真实 Flutter widget test、Android instrumentation、APK 构建和真机验证未执行（BLOCKED/NOT_RUN）；小米 14 无 ADB 对照仅提供人工检查清单，未实测。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [00-EXECUTIVE-SUMMARY.md](00-EXECUTIVE-SUMMARY.md) | 结论、关键数字、剩余风险与主控接线要求摘要 |
| [01-METHOD-AND-ENVIRONMENT.md](01-METHOD-AND-ENVIRONMENT.md) | 入口核对、源码事实、工具版本、命令、样本规模、墙钟与模拟时间、边界 |
| [02-TIMING-RESULTS.md](02-TIMING-RESULTS.md) | 21 个场景完整结果、变体对比、Timer 分配与逐项解读 |
| [03-DEFECTS.md](03-DEFECTS.md) | 缺陷文件/行号、复现、期望、实测、观察项 |
| [04-MINIMAL-FIX.md](04-MINIMAL-FIX.md) | 保留滚动高刷的最小改法（activity-scoped）与主控接线要求 |
| [05-XIAOMI14-NO-ADB.md](05-XIAOMI14-NO-ADB.md) | 小米 14 无 ADB 人工对照清单（未实测） |
| [06-V14-RETEST.md](06-V14-RETEST.md) | 收到 V14 集成 SHA 后的复测步骤与判定 |
| [07-EVIDENCE-INDEX.md](07-EVIDENCE-INDEX.md) | 证据文件、哈希、校验与复跑入口 |

## 复跑入口（工具目录）

- 工具目录：`dsh-go/tooling/bunny-reliability/v14-display/`
- 工具目录说明：[dsh-go/tooling/bunny-reliability/v14-display/README.md](../../../dsh-go/tooling/bunny-reliability/v14-display/README.md)

```bash
cd <PRODUCT_ROOT>
node dsh-go/tooling/bunny-reliability/v14-display/run-all.mjs \
  --root <PRODUCT_ROOT> --runs 5 --warmup 1
```

> 说明：本目录所有时间均为宿主虚拟时钟上的“请求高刷时长/事件统计”，不是手机 FPS、系统唤醒或耗电测量。请先读 [01-METHOD-AND-ENVIRONMENT.md](01-METHOD-AND-ENVIRONMENT.md) 的边界说明。
