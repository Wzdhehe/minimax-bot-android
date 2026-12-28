# V12 独立联合验收摘要

基线 `59452f2481edf754c36920c1c72fb983bb91eed5`（`fix/v12-combined`），分支 `qa/v12-combined-final`。本轮只做独立验收、压力测试、故障注入与只读代码审查，未修改生产源码、依赖锁、CI、签名、上游 pin 或既有断言。

## 结论

- **主机侧可验证范围：PASS**。8 个范围中可在当前 Linux 沙箱执行的 Node/内存 SQLite/本地夹具部分全部通过，未确认新的 P0/P1/P2/P3 产品缺陷（详见 [03-DEFECTS.md](03-DEFECTS.md)）。
- **Android 真机 / Flutter / Kotlin / WebView / 原生 Ubuntu Guest：环境阻塞**，没有工具链与设备，不计入通过，已逐项列入 [05-DEVICE-CHECKLIST.md](05-DEVICE-CHECKLIST.md)。
- **未使用**真实付费模型、真实用户账号、真实凭据、外网服务或市场下载；所有夹具为合成 ZIP、内存/临时 SQLite、假传输与本机进程。
- Soak 内存不是零增长：heap 末四分位较首四分位 +30.7%、external/arrayBuffers 末值 21.3/18.0 MiB（首值 3.9/0.6 MiB），未超过 +200% 有界门槛但未进一步拆分增长来源；该结果仅为 Linux 主机 Node 宿主的夹具稳定性证据，不折算为 Android 进程/Flutter/WebView/原生 Guest 结果。

## 统计

| 项目 | 结果 |
| --- | --- |
| 独立测试 | 9 个文件 / 25 个用例 / 25 通过 / 0 失败 / 0 跳过（有界并行 4 worker，墙钟 11.3 秒） |
| 既有回归复跑 | 13 个文件 / 169 个用例 / 169 通过 / 0 失败 / 0 跳过 |
| 真实墙钟稳定性 soak | 实际 3,960.03 秒（66.0 分钟） / 35,736 轮 / 0 错误 / 263 次采样；RSS 首→末 87.5→159.5 MiB（首/末四分位 +20.4%），heapUsed 17.9→35.7 MiB（+30.7%）；最终 DB 72 KiB、permissions=37、plugins=2；夹具 `bounded=true`、`tempDirRemoved=true`。详见 [02-TEST-AND-SOAK.md](02-TEST-AND-SOAK.md) |
| 静态校验 | 服务端诊断 65 个错误码、49 个工具名、角色/阶段/模式全部被客户端 Dart 白名单接受；无脱敏标记泄漏 |
| 缺陷 | P0=0，P1=0，P2=0，P3=0（本轮新增确认缺陷；另有 1 条 V4 已记录的遗留观察） |
| 环境 | Linux x86_64，Node v22.19.0，Python 3.11.2；缺 java/javac/kotlinc/dart/flutter/certutil/sqlite3/adb/gradle 与 Android SDK |

## 8 个范围摘要

1. **插件账号隔离/迁移/损坏恢复**：独立测试 5 项通过；A/B 切换、重复登录、离线、重启、损坏行、坏回滚备份、V1 旧数据隔离与内置插件设备级开关迁移实测通过。
2. **Git/ZIP/市场安装更新回退，单技能切换隔离，MCP stale 重连与授权撤销**：独立测试 3 项通过；仓库安装两步确认、恶意坐标/坏 ZIP/假市场拒绝、更新/回退不复活 disabled 技能、MCP 批准一次性与插件禁用撤权实测通过。
3. **主聊/任务引用、定位、未读、Todo、历史分页、重启恢复、终态任务**：Node 侧历史分页 150/200 条、游标稳定、重启续读、task origins/taskRefs/composer 绑定与越权拒绝实测通过；既有 workbench-v12 6/6、history 12/12、task scheduler 45/45 回归通过；Flutter 未读/Todo/滚动 UI 仅静态审查，真机阻塞。
4. **完全访问/自动/普通权限矩阵与审批竞争**：18 组 mode×工具矩阵、权限卡绑定/一次性认领/过期/撤销/中断恢复、审批 FIFO/取消/过期跳过、多任务并行反向批准、重复/迟到/取消/执行失败独立测试全部通过。
5. **默认搜索路径/无 MMX 联网/WebFetch 与浏览器边界**：默认 schema 无 provider、SearXNG/外部 provider 精确同意绑定、闭集错误码、凭据/私网/非 HTTPS 拒绝、browser 参数规范化/敏感问题拒绝/策略闩锁独立测试通过。
6. **Ubuntu Guest 按需启动与空闲回收、Node/Flutter 后台静置及残留**：Node 侧 Ubuntu lease/plan/execute/deny/lost 与 staging unref 定时器、诊断采样器不阻止进程退出实测通过；原生 Guest 45s/30s 空闲回收与 Flutter 后台静置未执行，列真机清单。
7. **长历史/快速滚动/冷启动/页面反复进出**：200 条历史重复读/搜索、12 轮插件冷启动与页面进入退出状态一致实测通过；Flutter 快速滚动与页面进出未执行，列真机清单。
8. **诊断日志充分性与脱敏**：错误码/别名/未知值闭集映射、环形上限 96/24/32、序列递增、审批关联 32-bit HMAC、自由文本零保留独立测试通过；服务端→客户端白名单静态一致性通过。详见 [02-TEST-AND-SOAK.md](02-TEST-AND-SOAK.md) 与 [04-SOURCE-REVIEW.md](04-SOURCE-REVIEW.md)。
