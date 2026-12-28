# V12 独立验收测试工具与原始证据

对应文档：`docs/research/v12-combined-final/`。基线 `fix/v12-combined @ 59452f2481edf754c36920c1c72fb983bb91eed5`，分支 `qa/v12-combined-final`。所有脚本只读取产品源码，不修改产品代码/既有断言。

## 目录

| 路径 | 用途 |
| --- | --- |
| `lib/harness.mjs` | 独立夹具：临时目录、插件世界、内存 SQLite、ZIP 安装/技能加载辅助 |
| `lib/scheduler-world.mjs` | 复用既有 `bunny-task-scheduler.test.mjs` 的 `createWorld/permissionAsk` 内核（源码头部注明来源），用于 t09 独立并行/取消/迟到场景 |
| `tests/t01..t08` | 8 个范围独立测试（Node 内置 node:test） |
| `tests/t09-task-parallel-permissions.mjs` | 多任务并行审批竞争独立测试 |
| `soak/soak.mjs` | 有界稳定性 soak（默认 3900s，支持 `--duration`、`--tag`、`--out`） |
| `soak/analyze.mjs` | 读取 soak summary/jsonl 生成 `soak-analysis.json` |
| `run-all.mjs` | 以有界并行池运行 9 个独立测试（默认 `--concurrency=4`，文件内 `--test-concurrency=1`；可 `--concurrency=1` 串行）并归档 TAP 与 `test-summary.json` |
| `run-regression.mjs` | 只复跑 13 个既有参考套件并归档 |
| `verify.mjs` | 交付一致性/脱敏/soak 门槛/静态词表/允许目录校验，输出 `evidence/verification.json` |
| `evidence/` | 原始证据（环境、TAP、soak、验证结果）；详见 `docs/research/v12-combined-final/06-EVIDENCE-INDEX.md` |

## 快速运行

```bash
cd <repo>
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-all.mjs
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-regression.mjs
node dsh-go/tooling/bunny-reliability/v12-combined-final/verify.mjs
```

## 插件生成物前置（仅复跑部分既有套件/soak 需要）

独立测试 t01–t05/t07–t09 的 `mobilePlugins` 依赖 `bunny-plugins/mobile.generated.mjs` 与 `official.generated.mjs`，`soak` 同样依赖；本机通过预构建缓存建立临时符号链接，**未提交任何生成物或链接**。在干净 worktree 复跑时，按仓库既有构建流程生成这些文件，或按本机验收时的方式建立：

- 预置生成物：`mobile.generated.mjs`、`official.generated.mjs`、`account-core.generated.mjs`、`bunny-account.generated.mjs`、`bunny-plugins.generated.mjs`、`mobile-notices.generated.txt` 位于 `dsh-go/tooling/mobile-runtime-bundle/` 与 `dsh-go/tooling/bunny-plugins/`（以仓库构建脚本产出为准）；
- `dsh-go/tooling/bunny-plugins/node_modules` 与 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 指向预构建依赖缓存；
- 验收结束前已删除全部临时符号链接/生成物；提交仅包含本文档与工具两个目录。

## 说明与限制

- Node 要求 >= 22.19（本机 v22.19.0；本机使用内置 `node:sqlite`，会输出 ExperimentalWarning）。
- soak 不访问网络、不使用真实模型/账号；每 50 轮清理 completed 权限行、采样数组上限 480、临时目录结束时删除。不得把夹具清理后的行数当作产品自动清理策略；产品侧权限表保留情况见 `docs/research/v12-combined-final/03-DEFECTS.md` OBS-01。
- `verify.mjs` 在提交后的干净工作树即可运行（soak-summary 与 evidence 必须随分支提交）；若在没有构建生成物的干净树运行 `run-all.mjs`，需按上文补齐生成物。
- Android/Flutter/Kotlin/WebView/原生 Guest 项未执行，清单见 `docs/research/v12-combined-final/05-DEVICE-CHECKLIST.md`。
