# V14 传输层验收（V13 基线首轮）

- 分支：`qa/v14-transport`
- 固定基线：`origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 本轮被测：V13 基线离线首轮；V14 集成 SHA 尚未收到，收到后在同一工具链与夹具下复测对比。
- 范围：仅新增本目录与 `dsh-go/tooling/bunny-reliability/v14-transport/`，未修改产品源码、既有测试、断言、pin、签名、CI 或依赖锁。

## 产物索引

| 文件 | 说明 |
|---|---|
| `REPORT.md` | 中文验收报告（基线、结果、缺陷行号、隔离试验、主控接线、未测项） |
| `evidence/results.json` | 完整脱敏统计（逐场景/逐端点、真实模块、隔离试验、复现退出码） |
| `evidence/SUMMARY.md` | 自动生成的紧凑摘要 |
| `evidence/fd-concurrency.json` | 真实 FD 模块并发原始结果 |
| `dsh-go/tooling/bunny-reliability/v14-transport/run.mjs` | 可指定 `--product-root` / `--out` / `--runs` 的总运行器 |
| `dsh-go/tooling/bunny-reliability/v14-transport/report.py` | 从 `results.json` 生成中文报告 |
| `dsh-go/tooling/bunny-reliability/v14-transport/repro/` | 3 个最小失败复现（V13 基线上按预期退出码 1，不计为通过用例） |

## 关键结果

- 静态源码锚点 15/15；既有 Node 回归 77/77、`test-bunny-permission.mjs` PASS；跳过 0。
- 真实 FD 模块并发 1/4/8/16/32/64 均成功；并发 65 时 64 成功、1 个 `ConnectionResetError`，子进程入口 `bot_transport_unavailable`。
- 确认缺陷：
  - **DEF-V14T-01（P1）** 逐 token 触发全量 `/state`+inbox：`bunny_home.dart:1400-1402`、`:1114`、`:1305-1310`、`:1481`；行为镜像 120 token/60s 产生 state 121 次、inbox 120 次，总 407 请求、1,324,696 B 响应载荷。
  - **DEF-V14T-02（P2）** sweep 等待期间 busy 消耗整小时槽：`bunny-history.mjs:425-432`；控制组立即清理，缺陷组过一小时仍保留。
  - **DEF-V14T-03（P2）** 通知每次热轮询全任务扫描：`bunny-preview.mjs:2166-2168`、`bunny-task-scheduler.mjs:1218-1226`；64 任务 65 次 DB 调用、256 任务 257 次（冷启动 257/1025）。
- 协议缺口 OBS-V14T-01：`/notifications` 每次返回完整 `events`（0/16/64/256 条为 424/1,328/4,088/15,362 B），无 `revision`/`unchanged`。
- 隔离 revision/long-poll 设计试验 15/15 语义通过（不是产品实现）。

## 复跑

```bash
# 产品根目录下；输出只写 --out
node dsh-go/tooling/bunny-reliability/v14-transport/run.mjs \
  --product-root /path/to/minimax-bot-android \
  --out docs/research/v14-transport/evidence --runs 5

python3 dsh-go/tooling/bunny-reliability/v14-transport/report.py \
  --results docs/research/v14-transport/evidence/results.json \
  --out docs/research/v14-transport/REPORT.md

# 最小失败复现（V13 基线预期 exit 1）
for f in dsh-go/tooling/bunny-reliability/v14-transport/repro/*.mjs; do
  node "$f" --product-root "$PWD"; done
```

夹具摘要：合成消息 220 字符、state 30 条、旧历史 30 条、初始任务事件 3 条；载荷 progress=94 B、state=10,796 B、inbox=114/113 B、task=878/1,855 B、notifications=86/85 B。客户端镜像是按 Dart/Kotlin 源码建立的行为模型（模拟时间、种子 RTT），不是 Flutter 实测。

## 未测项

Flutter/Dart 实际执行、Android ARM64 构建/APK、WebView/原生通知服务、真机锁屏/Doze/耗电/唤醒/FPS、真实模型/账号/网络；主机定时器或 CPU 结果不代表手机耗电或真机 FPS。由于 NAS 挂载上 `git worktree add` 失败（`reset died of signal 7` / `Stale file handle`），本轮在固定基线的本地独立分支上作业，未建立真正独立 worktree。
