# 10 与官方 MiniMax Code 的差异口径

## 1. 版本锚点

| 对象 | 值 | 证据 |
|---|---|---|
| 移动端运行时 fork pin | `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628` | `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35` |
| 任务书官方参考 | `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967` | 任务书 / V3 审计 |
| Preview 钉住官方 | `MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2` | V3 审计记录（未在本轮重新拉取） |
| 官方 main（V3 记录） | `83d6ef82` | V3 `10-OFFICIAL-GAP` |
| 上一轮差异审计 | 47 项（C 19 / M 11 / X 17；DIFFERENT 26 / PARTIAL 12 / MISSING 9，全 STATIC） | `docs/research/bunny-deep-audit-v3/` |

本轮未重新下载官方源码做逐行 diff（沙箱对 GitHub raw 不稳定，且 9c938a9 相对 V4 起点仅 8 个提交，核心改动集中在移动端自有模块）。因此差异结论保持 **STATIC/UNKNOWN**，不新增虚假的“已核对官方”数字。

## 2. 自 V3 审计以来与官方对齐相关的改动

1. 浏览器 `close_tab` 动作：`bunny-browser.mjs:10` 动作枚举新增 `close_tab`；文件头声明为 `minimax-code@83d6ef82 desktop/builtin-browser-defs.ts` 的移动子集；关闭无需审批、需已有 lease（r03 验证）。这补上了旧反馈 #10（模型不能自行关闭）。
2. 浏览器引导文案：`browserGuide` 明确 “Never substitute web_fetch for browser interaction”，同时 toolGuidance 让普通调研优先 `web_search`、给定链接优先 `web_fetch`（D/C 提交 `67ea14f`），与官方“搜索/抓取/交互式浏览器分工”方向一致；移动端没有独立 mmx 搜索工具（`bunny-mmx.mjs` 仅媒体），因此“优先 mmx CLI”在移动端由 web_search/web_fetch 承担，口径需在 UI/提示中保持一致。
3. Phone Use：移动端特有（桌面无），最新 `8ac1c82/9c938a9` 增加长按、水平滚动、`seek/seek_up`（每计划 1 次、最多 6 步）与终态 `expect` 自动核验；不属于官方差距，按移动端合理适配处理。
4. Skydive 手机搜索上限与条件步骤终态断言（`9c938a9`）：通过既有 `test-bunny-phone` 29 项与 `test-bunny-dispatch-browser` 17 项（本轮宿主复跑通过），Kotlin/Flutter 侧未运行。

## 3. 仍存差异与边界（沿用 V3，未重新验证）

- 单 Bunny + 全局主聊 + 助手/工作模型自动派工是移动端产品定位（`docs/BUNNY-ROADMAP.md`），与桌面多 Agent/多会话形态不同，属于**DESIGN**而非缺陷；README/AGENTS 若仍有“多 Bot”旧措辞应清理（文档问题，P3）。
- 移动端无官方完整工作区文件树/终端/桌面浏览器；交付物、Ubuntu 工具、MCP、子代理均有移动端子集限制。
- 官方 TypeScript 源码在本轮沙箱无法编译/运行，官方侧断言保持 STATIC；任何“与官方一致”的结论都不能高于 STATIC。
