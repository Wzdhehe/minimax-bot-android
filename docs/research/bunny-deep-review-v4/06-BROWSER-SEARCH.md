# 06 浏览器、搜索路由与关闭

## 1. C 组实现摘要（9c938a9）

- 策略源：`bunny-browser.mjs:201-234` `browserPolicy`，表 `preview_browser_route(owner PRIMARY KEY, route)`，默认 `data`；`allowed(id) = route('main')!=='deny' && route(id)==='interactive'`。
- 主聊入口：`/send` onStart 在 `!run.permission && (!body.askId || /浏览器|browser/i.test(body.text))` 时调用 `routes.user('main', body.text)`（`bunny-preview.mjs:1759-1764`）；deny 时遍历释放所有 browser lease；非 allow 时释放主浏览器 lease。
- 任务入口：创建任务继承主聊路由 `routes.inherit(created.sessionId,'main')`（`:1726-1727`）；追加引导在准入前 `onUserConstraint → routes.user(id,text)`（`:2096`），追加后 `!allowed` 即 release（`:2103`）。
- 工具收敛：`bunny-actions.mjs:1833-1837` 若 `browserAllowed()===false` 删除 browser 工具（主聊/任务）；每步 `run.refreshBrowser` 探测状态并原地替换工具（`:1838-1849`）；模型幻觉调用时 `:1885-1888` 直接回“本次未启用内置浏览器”。
- 关闭：工具 enum 新增 `close_tab`（`bunny-browser.mjs:10`），`browserQuestion(close_tab)= ''` 无需审批，但必须有 lease（`browserResult:137` `no_browser_lease`）；成功后 `run.onBrowserClosed` 删除 lease 并置 `run.browser=false`（`bunny-preview.mjs:1098-1101`）。主聊 onFinish 非 completed 或停止时 release（`:1789-1796`）。
- 搜索优先级：`toolGuidance`（bunny-actions）指示普通调研优先 `web_search`、给定链接优先 `web_fetch`、仅交互或明确要求时直接 browser，禁止绕过拒绝换工具/会话；`bunny-mmx.mjs` 不提供 MMX 搜索，只有媒体工具（与 V3 文档一致）。
- 页面内容与参数：`browserQuestion` 只允许白名单动作、长度≤72/80/100/320、拒绝控制字符、敏感值、带 token 查询串、localhost/非 HTTPS（`:68-122`，r03 第 4 项）。

## 2. 语言判定矩阵（r03 实测，EXECUTED）

| 输入（主聊） | 路由结果 | 期望 | 判定 |
|---|---|---|---|
| 用浏览器打开 example.com 点击登录 | interactive | interactive | ✓ |
| 打开浏览器看看这个网页 | interactive | interactive | ✓ |
| 不要用浏览器 / 禁止使用浏览器 / please never use the browser again | deny | deny | ✓ |
| 仅用 web_search 搜索就好 | deny | deny | ✓ |
| 帮我点击网页上的登录按钮 | interactive | interactive | ✓ |
| 帮我打开这个网页 https://… | data | data（交给 web_fetch） | ✓ |
| 不要打开网页，直接回答 | data（非 deny） | deny | ✗ 任务会话不撤销（DEF-V4-002 的一部分） |
| **我不希望使用浏览器** | **interactive** | deny | ✗ **拒绝变启用（DEF-V4-002，P1）** |
| 浏览器别用了 | data（非 deny） | deny | ✗ 同上 |
| 继续 | 保持 | 保持 | ✓ |

根因（`bunny-browser.mjs:210,216`）：deny 词表缺少“不希望/不想/别打开网页/浏览器别用了”等高频表达；explicit 的 `用…浏览器` 未排除“使用/不需使用/不希望使用”中的子串。此外非 deny 的降级仅写 main 为 data，不会更新既有 interactive 任务，也不会触发 `:1761-1763` 的租约释放。

## 3. 任务追加撤销授权（DEF-V4-003，P2）

`browserPolicy.user` 的兜底 `:220` 对任何“普通句子”写 `data`（仅裸 `继续/继续操作/continue/retry/重试` 豁免）。因此：
- 任务继承 interactive 后，用户追加“重点看价格那一栏”“好的，继续”等普通引导 → `allowed(task)=false`。
- `bunny-preview.mjs:2103` `releaseBrowser(body.sessionId)` → broker `browser:'release'` → 已打开页面关闭，后续步骤无法继续交互。
- r03 新增用例断言该行为（“ordinary guidance downgrades an inherited interactive route”）。建议：任务运行中的用户追加默认保留既有 interactive 路由（仅 deny 或明确切换改变），或者把“路由=每轮授权”与“会话租约”解耦，至少不要在普通引导时释放 lease。

## 4. 浏览器本身与旧反馈对应

| 旧反馈 | 最新代码 | 状态 |
|---|---|---|
| #7 成功率低/白屏/网络失败 | browserFailure/超时/错误码、C 组夹具（Chromium 自报 15 组）；本轮未跑 Chromium | 代码有改进，真机 UNVERIFIED |
| #8 地址变了画面未变 | WebView 状态机在 Kotlin BrowserPage/BunnyBrowser（本轮无法编译）；Flutter 订阅 revision | 真机 UNVERIFIED |
| #9 停止后操作未确认提示卡顿消失 | `/stop` 递增 approvalGeneration、cancel approvals、任务 stop 流程（bunny-preview.mjs:2143-2159） | 静态改善；真机 UNVERIFIED |
| #10 模型无法自行关闭浏览器 | `close_tab` 已注册 + 不需要审批 + r03 验证成功路径 | 服务端 FIXED（CONFIRMED）；真机 UNVERIFIED |
| #11 完全授权仍要授权 | `permissionRequired` 在 bypass 前对 browser 返回 highRisk（bunny-actions.mjs:416）；任务侧自动允许合规请求（bunny_browser.dart:450-487）；主聊自动路径未接 | 部分 DESIGN；真机 UNVERIFIED |
| #12 审批无法点击 | B 组面板重写（Flutter 测试仅文档自报） | 真机 UNVERIFIED |

**边界声明**：本轮只用本地替身验证 `browserPolicy/browserQuestion/browserResult` 与策略纯函数；没有启动真实 Chromium、没有 Android WebView、没有站点绕过测试。Chromium 结果也不能替代 Android WebView 验收。
