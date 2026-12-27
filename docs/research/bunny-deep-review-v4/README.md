# Bunny Deep Review V4 — 独立深度审查与可靠性测试

> 以下是 9c938a9 的历史审查。当前 r02、r03 和基准工具已随产品更新，浏览器检查改测回合状态，不再衡量文本匹配。历史 30 分钟数据不代表新版本。复跑时请从空 results 目录开始，详见 docs/HANDOFF.md。
- 审查对象：`Wzdhehe/minimax-bot-android` 分支 `feat/t-plugins`，基线 `9c938a968831e1a01bddbd646b7d60f0009005c0`（2026-12-26T16:57:25Z）。
- 本轮只新增 `docs/research/bunny-deep-review-v4/` 与 `dsh-go/tooling/bunny-reliability/v4/`；未修改产品源码、既有测试、CI、签名或上游 pin。
- 结论先行：**未发现 P0**；确认 1 项 P1（浏览器自然语言拒绝被解析成启用，DEF-V4-002）、2 项 P2（审批 FIFO 过期静默丢弃 DEF-V4-001；任务追加普通引导撤销浏览器路由并释放页面 DEF-V4-003）、2 项 P3（MMX 页面 15 秒定时器未暂停 DEF-V4-004；诊断导出请求记录为 other DEF-V4-005）。详见 `11-DEFECTS.md`。
- 测试：V4 独立套件 25/25 通过；V3 套件 33/33 通过；既有宿主探测脚本 15 个文件 153 项通过，3 个阻塞（原因见 `13-REGRESSION.md`）。Flutter / Kotlin / APK / 真机均未在本沙箱执行，全部只做静态审查并明确标为 BLOCKED / UNKNOWN。

## 目录

| 文件 | 内容 |
|---|---|
| 00-EXECUTIVE-SUMMARY.md | 执行摘要与立即处置建议 |
| 01-BASELINE.md | 基线、提交、环境与证据边界 |
| 02-ABCD-INTEGRATION.md | A/B/C/D/协调者联合行为与交叉缺陷 |
| 03-POWER-LIFECYCLE.md | 定时器/动画/轮询清单、状态表、A 组前后对比 |
| 04-MEMORY-STORAGE.md | 内存、SQLite、队列与日志容量 |
| 05-PERMISSIONS.md | 审批全链路与 16 项故障矩阵 |
| 06-BROWSER-SEARCH.md | 浏览器路由、租约、搜索优先级与语言判定 |
| 07-CHAT-AGENT.md | 聊天恢复、派工回执、任务引导 |
| 08-DIAGNOSTICS.md | 诊断日志能力矩阵与脱敏验证 |
| 09-APK-SIZE.md | 体积证据分级与瘦身建议 |
| 10-OFFICIAL-GAP.md | 与官方参考的差异口径 |
| 11-DEFECTS.md / defects.json | 缺陷清单（含调用链、复现、修复建议） |
| 12-BENCHMARK.md / benchmarks.json | 宿主机基准与 30 分钟 soak |
| 13-REGRESSION.md | 回归数字与阻塞统计 |
| 14-DEVELOPMENT-TASKS.md | 按 Codex 分组的开发任务书 |
| 15-DEVICE-ACCEPTANCE.md | 26 项旧反馈复核 + 小米 14 手动验收清单 |
| 16-ARCHITECTURE.md | 架构评估与改进方向 |
| stages/ | Stage 1–6 阶段成果 |
| CHECKPOINT.json | 断点与恢复信息 |

## 复现 V4 测试

```bash
# 仅测试依赖：官方 runtime bundle 需要 re2js（node_modules 已被 git 忽略，不进入补丁/ZIP）
cd dsh-go/tooling/mobile-runtime-bundle
npm install --no-save --no-audit --no-fund --ignore-scripts re2js@2.11.0
cd ../../tooling/bunny-reliability/v4
node run-v4.mjs                 # 全量，写 results/test-runs/
node run-v4.mjs --resume        # 跳过已通过文件，断点续跑
node run-v4.mjs --from=r03-browser.test.mjs   # 从指定文件继续
node bench/bench-v4.mjs         # 宿主机基准 → results/benchmarks-raw.json
node tools/inventory.mjs        # 静态定时器/观察者清单 → results/static-inventory.json
setsid nohup node soak/soak.mjs --minutes=30 --label=soak-30m >/dev/null 2>&1 &
```

测试只使用合成数据、内存 SQLite 与本地替身，不访问网络、不调用真实模型、不连接手机。Node 环境为 v22.19.0（任务书期望 24.22.3），差异已在 01-BASELINE 说明。
