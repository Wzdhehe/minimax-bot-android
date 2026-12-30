<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# CHECKPOINT 01 · Phase 1 唤醒/轮询/通知

- 基线：`cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`（worktree `D:\Bunny-V17\MCode03\src`，分支 `qa/v17-runtime`）。
- 交付工具（未提交）：`dsh-go/tooling/bunny-reliability/v17-runtime/{run.mjs,lib/{stats,db,runtime-model,product-core,re2js-shim,wake-scenarios}.mjs}`。
- 运行命令：`node dsh-go/tooling/bunny-reliability/v17-runtime/run.mjs --root D:/Bunny-V17/MCode03/src --phase wake --seed 20261107 --repeats 5 --warmup 1 --out docs/research/v17-runtime/raw --tmp D:/Bunny-V17/MCode03/tmp/p1`（实跑 exit 0）。
- 结果：11 个虚拟场景 × (1 预热冷跑 + 5 重复) 全通过、5 次重复确定性一致；9 项签名探针全通过。
- 关键计数（每分，代表值）：空闲 2.4 通知 poll + 2.8 inbox poll、27 SQL 读、0 写、0 通知写；活动任务 12 + 15.2 poll、154.6 SQL 读；待审批 5s 轮询（deadline_order 12.3/min）；HTTP 失败固定 5s 重试（11 次/60s）；network 恢复各触发 1 次 clock/chiefWake/notifyIdle。
- 已核对：最近截止时间优先（任务 permission 60s vs 主聊天 permission 120s；列表按 createdAt 但计划取最小 expires）；`bunny_home.dart:1689` 签名覆盖 total/latestAtMs/replies，`reports.pending` 未进解析/渲染，未发现当前渲染字段遗漏。
- 证据：`docs/research/v17-runtime/raw/v17-wake.json`、`docs/research/v17-runtime/PHASE1.md`。
- 边界：Kotlin 为 Node 镜像、preview handlers 为镜像、无 Android 设备/真实定时器/Doze 验证；`re2js` 仅在缺少 ignored node_modules 时走兜底 shim（已报告，不改基线）。
- 下一阶段：Phase 2（Ubuntu/浏览器 lease、staging、隐藏/销毁、第一个可复现反例）。
