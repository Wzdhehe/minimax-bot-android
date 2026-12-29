# 12 · V12 可用测试复跑与旧断言语义变化

**参考版本**：`qa/v12-combined-final @ e0d2a038d575e0e8ae8d1344b3553fdc27fc0918`（仅抽取工具到临时目录，未合入产品；测试运行后临时副本已删除）。被测产品：V14 `f411d72f`。Node v24.22.3。

## 1. 复跑结果

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| V12 `run-all.mjs`（9 个测试文件） | **25/25 通过，0 失败/取消/跳过**，墙钟 11,221 ms | 逐文件：t01 5、t02 3、t03 3、t04 3、t05 3、t06 2、t07 2、t08 2、t09 2；全部 exit 0。工具自己的 TAP 正则解析在 Node 24 的 spec reporter 下输出 `tests=0 pass=0`，但实际逐文件 TAP 中 `✔` 25 / `✖` 0；该 0 计数是解析器兼容问题，不是失败 |
| V12 `run-regression.mjs`（13 个回归套件） | **172/172 通过，0 失败** | 全部 exit 0；V12 分支自身记录 169 项，V14 仓库新增了 3 项测试（`bunny-history.test.mjs` 12→14、`bunny-task-scheduler.test.mjs` 45→46），故 172 = 169+3；各套件：scheduler 46、history 14、workbench 6、permission-decisions 1、runtime-diagnostics 4、search 24、composer 22、web 3、mcp 12、ubuntu tools 6、store-owner 6、store-v10 15、store-v11 13 |
| 既有专项（另见 02 B2/B3） | 86/86、608/608 | V14 更全面的既有回归结果，不计入 V12 复跑行 |

## 2. 旧断言语义变化识别（逐项核对）

1. **TAP 解析语义（工具层，不是产品）**：V12 工具用 `^# tests (\d+)$` 正则解析 TAP；Node 24 对管道输出使用 spec reporter（`✔`/`✖`），导致其计数为 0/0。本报告以逐文件 `✔` 计数与 exit code 判定为 25/25；不改 V12 工具、不改产品断言。
2. **V12 t06（Ubuntu idle residual）**：测试仍按 `sessions.connect` 在 mock available=true 时暴露 Ubuntu 工具/提示词并通过（2/2）；它**不检查** V14 新增的 Main 级 opt-out 开关与关闭态拦截，因此它的通过不代表 V14 禁用开关已覆盖。V14 禁用路径由 `dsh-go/runtime/bunny-ubuntu/test/tools.test.mjs` 与 Gate 覆盖（见 08）。语义上：旧断言只描述“启用的 Node runtime 正常暴露”，与 V14 新增的“Main 级默认允许、可关闭”并存，不冲突，但覆盖面不等价。
3. **V12 的 external/arrayBuffers 观察**：V12 66 分钟 soak 记录的 owner-switch 重开 store 增长，V14 仍复现（owner-switch 30 次 +720,936 B）；本轮已在 10 将其根因定位为 memfs 4.51.1 `rm/rmdir` 不释放 inode，而非审批历史或 SQLite 句柄；旧结论“每 25 轮切 owner 导致增长”在现象上保持，但归因已更新并被本轮明确证据替代。
4. **未覆盖的新行为**：V12 的 9 个用例不断言 V14 的 activity、`BunnyRefresh` 交互限时高刷、`PhoneTicker` 需求驱动、通知批量状态读取、sweep 同槽重试、`send_to_user` 分段 progress；这些问题由 04–10 的专项探针覆盖。V12 通过不代表这些改动通过。
5. **无旧断言失败**：未发现 V12 可用断言与 V14 行为直接冲突（不需要改写旧断言）；V12 回归中的 V14 新测试增量不影响旧用例语义。

## 3. 结论

V12 可用测试在 V14 目标上全部通过（25/25 + 172/172，0 修改产品与旧断言）。旧断言语义变化主要是**工具解析兼容**与**覆盖面不等价**两类，均已在上面单列；未发现需要回退 V14 改动的旧断言冲突。
