# Bunny V10 B · 插件市场、安装与 Skills

基线 fix/v9-combined @ 791224f554525fff338b983773f8dfc81bd44954。独立分支 fix/v10-plugin-store。第一阶段 ccb7002c8fedb537bf2e1da47eaac1fcff89a588。仅使用合成内容、模拟模型和本地数据库。

## 用户路径与上游

Flutter 的 bunny/plugin_compat/market_page.dart、plugins_page.dart 通过 mobile_bridge.dart 调用 Android AccountBroker 的 catalog、detail、download。前两者为公开目录，下载单独授权。桥接通过 plugins 请求 marketPage、versions、previewUpdate、install、repository、enable、skills、view、delete。android-node-probe/bunny-preview.mjs 的 /bunny/plugins 转到 mobile.generated.mjs 中的 mobilePlugins(main.rawDb, …)。主聊和任务从 turn 取目录与工具，bunny-actions.mjs 校验读取和运行前提。旧 index.mjs、market.mjs 的独立宿主市场没有接到此入口。列表有脚本时桥接查询 Ubuntu status，未调用启动。没有新增后台刷新或工具。

构建固定 MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967 和 WebUI 78ff70e617f6a778b799f2759d4b362de9fa512f。核对 schemas/plugins/marketplace-v1.schema.json、packages/local-runtime-v2/src/service/plugin-system/plugin/package/ 下 minimax-reader.ts、agent-plugin-reader.ts、archive-format.ts、package-contract.ts 以及 packages/shared/src/local-runtime-managed-skills.ts。继续使用官方校验器、读取器、树摘要和 ManagedSkillReceipts。未改 pin、生成物或共享产品入口。

## 复现与处理

- 基线 57 项通过。新增首批 6 项均先失败。重复启用原会重新发布并清掉加载记录，现相同开关直接返回。预览确认原来只绑定旧包，可将同版本候选换成另一份，现确认同时绑定旧修订、来源及目标字节。旧版无预览的兼容调用仍保留版本和来源校验。Git 安装只接受相同仓库路径更新，普通 ZIP 不能抹掉来源。同版本改内容拒绝。更新后默认停用。
- 公开目录缓存原来不失效且混用新旧分页。现在首页写入与清除旧页使用同一保存点，写入失败仍可离线读旧链，拒绝自循环游标。选用 7 天有效期，回拨到写入之前视为失效。最多 20 页、每页 50 项、256000 字节。只存白名单公开字段，不存下载授权、账号、可用性或安装决定。登录状态仍由桥接向宿主实时查询。不同数据库验证了隔离。同一设备数据库的安装记录和公开列表仍为本机共享，不能把独立数据库测试当作 Android 账号切换实测。
- 本地 ZIP 和 Git 插件仅保留一版备份，独立总上限 32000000 字节，超限更新失败并保留当前版本。保存点内原子替换，卸载一并清除。市场下载不额外留存。发布失败补偿恢复，写入中断模拟使用 SQLite ABORT，未模拟物理闪存损坏。回退校验当前修订、旧包校验和、同名及版本，再用官方读取器验证。恢复后停用，合并两版的禁用项，换新修订避免旧绑定复用。成功消耗备份，失败可重试。
- 主控和 A 可通过现有 plugins 路由请求 `{op:"previewRollback",id}` 展示版本与能力差异，确认后请求 `{op:"rollback",id,expectedRevision:plan.revision}`。无有效备份返回 CONFLICT。接口已在真实 Preview 路由验证，Flutter 尚无回退入口。未开放直接安装低版本。
- Git 目录浏览仅解压所需清单，独立 Skill 只在选择后解压对应正文。保留全包条数、路径、类型和大小检查，实际读取时检查 CRC。未选文件内容损坏可能在选择时才被发现。独立技能不携带同目录脚本。包上限 8 MiB、512 项、展开 16 MiB、单文件 4 MiB，独立技能 128 KiB。未放开链接和命令执行。

## 合成兼容矩阵

本轮没有新增包格式，新增本地上一版恢复。以下为模块或 Linux Preview 代理证据。

|包或场景|验证结果|
|---|---|
|独立 YAML SKILL.md、同名内置与角色覆盖|导入、默认停用、启用、查看、重启和删除通过。缺名称或描述拒绝|
|MiniMax V1 ZIP、Agent Plugins 1.0|读取与安装通过。Agent 包三进程 Preview 完成更新、换包拒绝、回退、卸载|
|参考文件、Unicode 回退索引|先单独成功读取 skill 后才可读文件，另一会话、另一角色、清除、停用、版本变化及进程重启不继承凭据|
|Python、Shell 及资源|校验脚本名、脚本与资源边界、会话和审批前提通过。仅检查内容和规划，未执行包内脚本|
|HTTPS MCP、混合 Skill 与 stdio|支持的服务声明保留，显式空工具列表保持空，stdio、静态头、不安全地址被过滤，未开放命令 Hooks。真实连接和 OAuth 属于 C|
|公开市场与 Git V1 索引|模拟摘要、过期、断网缓存、同名冲突、错误版本、损坏及写入失败通过。无真实授权服务器验证|

## 计数与边界

Node 24.22.3。每包 50 个技能，2 或 20 包，预先安装启用后做 10 轮 skills、list、versions 和 turn.prompt。统计 createHash、inflateRawSync、JSON.parse，预热之外单次 view 验证计数器各观察到一次解压与解析。

|清单|包摘要计算 前→后|技能正文展开 前→后|JSON 解析 前→后|
|---|---:|---:|---:|
|100|20→0|0→0|0→0|
|1000|200→0|0→0|0→0|

目录原本没有展开已安装正文。优化的是反复散列 ZIP 和重建模型目录。修订按状态弱引用缓存，角色目录至多两份，提交成功失效。另测 100 个独立技能的仓库 ZIP，实际 createInflateRaw 调用从浏览 100 次变成 0 次，选择 1 个为 1 次。1000 项清单不装入单个 ZIP。冷启动仍会读取并验证当前安装包，未把该成本算作热列表。未测手机耗时、功耗、实际内存或 FPS。

## 复跑

准备固定检出和各模块原有锁定依赖，OFFICIAL、WEBUI、PIN_SOURCE、SQLITE_SO、WRAPPER_CJS 均为绝对路径。PIN_SOURCE 使用仓库固定运行时源码。后两者为 Linux SQLite 探针和其 wrapper.cjs。在临时独立工作树根执行。

```bash
export OFFICIAL WEBUI
P=dsh-go/tooling/bunny-plugins
N=dsh-go/tooling/android-node-probe
(cd "$P" && node build.mjs && node --test mobile.test.mjs test.mjs store-v10.test.mjs && TEST_BUNDLE=1 node --test test.mjs)
out=$(mktemp -d)/preview
(cd "$N" && node test-bunny-store.mjs --preview "$out" "$PIN_SOURCE")
python3 "$P/test-store-preview.py" "$out" "$SQLITE_SO" "$WRAPPER_CJS"
git apply --check docs/qa/v10-plugin-store-wiring.patch
git apply docs/qa/v10-plugin-store-wiring.patch
python3 "$N/test-bunny-mcp-chain-preview.py" "$out" "$SQLITE_SO" "$WRAPPER_CJS"
```

通过 68/68，另打包版 26/26 为重复覆盖。独立三进程 Preview 通过。原 MCP 综合夹具在共同基线和本分支均在模拟回复等待超时，临时树仅将三个旧文本回复改为 send_to_user，保留所有断言后通过。wiring.patch 仅供主控修复该测试，不涉及产品。未运行真机、APK、真实市场、外部服务、模型或 Ubuntu。

## 小米 14 纯界面待验

1. Bunny Preview 打开插件市场，翻页，退出后断网再进入，检查离线提示和已装状态。换测试账号检查下载资格与连接器登录状态重新计算。
2. 从文件选择合成 SKILL.md 和带 references 的插件 ZIP。确认默认关闭，启用后在同一会话先加载再读参考文件。换会话和禁用后重试，核对不能沿用旧许可。浏览与查看列表时 Ubuntu 保持未启动。
3. 选择同版本异内容包应被拒绝，取消新版确认旧版仍可用。确认更高版本后应停用。重新启用、退出重进，再卸载检查列表和技能消失。Git 来源只显示原仓库检查更新。不要执行脚本或连接外部服务。
4. 手动回退按钮未接线，暂以三进程 Preview 作为凭据。真实断电恢复、跨账号及锁屏状态需设备补测。
