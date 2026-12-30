<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# CHECKPOINT 03 · Phase 3 真实墙钟压测、空对照与权限/缓存

- 基线与分支：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`；worktree `D:\Bunny-V17\MCode03\src`；分支 `qa/v17-runtime`。
- 本阶段新增/更新（未提交，仅两处交付目录）：`dsh-go/tooling/bunny-reliability/v17-runtime/{run.mjs,run-locked.ps1,README.md,lib/soak.mjs,lib/permission-cleanup.mjs}`；`docs/research/v17-runtime/{PHASE3.md,REPORT.md}`、`raw/{v17-soak.json,v17-idle.json,v17-cleanup.json,soak-mixed-samples.jsonl,soak-idle-samples.jsonl,soak-idle-minute-samples.jsonl}`。
- 实跑命令（全部经 `run-locked.ps1` 同步持 `Local\BunnyV17Bench`，等待子进程退出并检查退出码）：
  - 主 soak：`run-locked.ps1 -Root D:/Bunny-V17/MCode03/src -Phase soak -Seed 20261107 -Repeats 5 -Warmup 1 -SoakMs 1800000 -IdleMs 300000 -Out .../raw -Tmp D:/Bunny-V17/MCode03/tmp/p3` → exit 0，`soak completed true wallMs 2100390`（mixed 1800.206s + idle 300.184s）。
  - 独立逐分钟空对照：`run-locked.ps1 -Phase idle -Seed 20261107 -IdleMs 300000 ...` → exit 0，`actualMs=300190`，`samples=6`。
  - 清理回归：`run-locked.ps1 -Phase cleanup ...` → exit 0，`cleanup checks OK`，`raw/v17-cleanup.json` **17/17** 通过。
- 短基准（N=1000 permission create，同 seed/规模，预热 1 + 5 次）：每千次中位数 **6,280.788 ms**（范围 5,633.095–6,585.428）；DB 增量 **327,680 B**（5 次一致）；冷启动单列 9,633.135 ms；insert p50 5.514 / p95 7.240 / p99 9.898 ms（sampleN=5000）；notifications p50 0.0816 ms（sampleN=1000）；inbox p50 0.0877 ms（sampleN=500）。
- 30 分钟混合（1800.206s）：901 次权限创建、901 通知 poll、450 inbox poll、361 报告投递、100 调度创建/100 tick、121 fixture 文件创建/删除、60 cache 轮换；DB 192,512→974,848 B（2,009 行：permission 901、reports 361、notice_queue 256、msg 90、schedules/receipts/origins/cron_runs 各 100、runtime 1）；RSS 53.95–68.71 MB（首 68.33/末 56.50），heapUsed 10.96–14.76 MB（首 14.76/末 14.40），activeHandles=1、libuv=10 全程不变；win32 FD=N/A。
- 权限表：`permissionRowsDeleted=0`；58 次过期 claim 被拒只标 `completed/expired`；建议 SQL 只删 `status='pending' AND expires_at<=now`；独立一次性 DB 验证了过期 pending 删除、未过期可 claim、claimed 过期后仍可 `recoverInterrupted`、executed/denied/revoked 回执保留、撤权/拒绝迟到点击 `permission_closed`、调度表行数不变且清理后 `schedule-fires-once-after-prune`（reminder 恰好触发 1 次）、负对照按 `expires_at<=now` 删会丢 claimed/executed 4 行（事务回滚）。
- 缓存保留：60 次轮换、59 次旧 unpack 清理；rootfs 维持 1 文件 4,096 B + 当前 unpack 128 B，cache 恒定 4,224 B；不随权限增长。
- 空对照：主 soak 内 300.184s 全 0 流量（仅首尾 2 样本，旧 sampler）；独立 `--phase idle` 300.190s、6 个逐分钟样本，应用计数/cleanup 全 0、行数/文件/句柄不变。
- 边界：全部为 Windows 宿主机 Node 墙钟 + 真实 SQLite 文件 + 合成夹具；无 Android/JVM/Flutter/QEMU；Ubuntu cache 为合成文件模型；FD N/A；未调用网络/付费模型。`raw/v17-soak.json` 旧 notes 中“after the soak”措辞与实际执行顺序（短基准内、mixed 之前的一次性 DB）不符，源码/文档已更正，原始 JSON 保留不改。
- 下一步：写 `CHECKPOINT-04-delivery.md`，显式暂存两处新增目录，`git diff --cached --check`，`[skip ci]` 提交，非强推 `qa/v17-runtime`，`git ls-remote` 核对完整 SHA。
