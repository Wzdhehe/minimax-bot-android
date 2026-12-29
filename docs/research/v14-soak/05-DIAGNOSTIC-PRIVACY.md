# 05 诊断、任务事件与日志脱敏（合成敏感串注入）

## 注入的合成敏感串

全部为明显合成占位，不含真实凭据，集中定义在 `dsh-go/tooling/bunny-reliability/v14-soak/lib/fixture.mjs`：

- `sk-SYNTH-MCODE-SECRET-0123456789abcdef`
- `Bearer SYNTH-BEARER-0123456789abcdef`
- `password=SYNTH-PASSWORD-0123456789`
- `api_key=SYNTH-APIKEY-0123456789`
- `-----BEGIN PRIVATE KEY-----…SYNTHPRIVATEKEY…-----END PRIVATE KEY-----`
- `https://synth-user:SYNTH-URLPASS-0123456789@example.invalid/private`
- `Cookie: session=SYNTH-COOKIE-0123456789`
- `token=SYNTH_RAW_SECRET_0123456789abcdef`

## 实现位置与规则（只读审查）

- `dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs:5-56`：生产端闭集错误码、
  别名映射、工具/结果白名单；`:58-145` 环形 events=96、failures=24、samples=32；
  `:79-81` 进程随机盐 HMAC-SHA256 取 32-bit approval ticket，不保存原始 requestId；
  `safeCode` 对任意未知错误/消息返回 `unknown`，不保留异常文本。snapshot 只复制环形数组。
  `bunny-preview.mjs:2406` 只有受 host/origin/token 校验的 `GET /bunny/diagnostics`。
- `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:55-145`：敏感键规范化集合
  （authorization/apiKey/token/secret/password/cookie/headers/thinking/system/raw/path 等）
  值直接 `[redacted]`；自由文本按规则去私钥块、Bearer、`sk-`、`key[:=]value`、
  URL 凭据、file://、Windows/UNC/常见 Unix 绝对路径；`:241-298` 落库前 sanitize 并限制
  payload 字节数，实测 `payload_json` 无敏感串。
- `bunny-permissions.mjs:244-255`：`permissionReceipt` 只返回
  `requestId/accepted/decision/outcome`（main 允许附加 claimedBy 的 `id`），明确不含参数、
  来源文本、原始结果或其它会话回执；`projectPermissionAsk` 用于审批 UI，会返回 params/source。
- `bunny-preview.mjs:133` `previewErrorCode` 与 `:2434` HTTP 409 仅返回白名单错误码。
- 本地审批表 `preview_permission_requests` 的 `params_json/result_json` 为执行/审计需要
  原样保存（`bunny-permissions.mjs:53-73`）；这不是日志/导出面，但意味着**本地数据库文件
  不是脱敏边界**，报告与诊断导出不得直接打包原始行。

## 本轮独立用例结果（`tests/t03-diagnostic-privacy.mjs`）

**PASS 4/4**（Node 24.22.3；Node 22.19 也通过）：

1. **runtime diagnostics**：140 轮注入全部合成串到 model retry/finish 错误消息、
   tool args/result、permission requestId（含 raw 串）、failure code/message 与模式/角色；
   `snapshot()` JSON 扫描 0 命中、无 raw 串；ring 上限 96/24/32 保持；错误码落在
   闭集/白名单（如 `provider_rate_limit`、`search_unavailable`、`unknown`）；
   approval ticket 为 32-bit 数字且进程内稳定、不等于原 requestId。
2. **任务事件**：`safeText` 对 8 类合成串全部去敏；敏感键（apiKey/authorization/headers/
   password/cookie）值为 `[redacted]`；append `message.user` 后从 SQLite 原始
   `payload_json` 与 `list()` 扫描 0 命中；`projectAskCard` 的 question/label/description
   注入后 0 命中。
3. **receipt 与诊断边界**：含 `api_key=` 的 params 与含 Bearer 的 result 写入审批表后，
   `permissionReceipt` 仅 4 个最小字段且 0 命中；diagnostics snapshot 0 命中；同时记录
   本地审批行确实保留 params 原文（执行需要），不以“本地 DB 无脱敏”误判为日志泄漏。
4. **子进程 stdout/stderr**：独立 Node 子进程注入全部合成串并输出 summary，
   捕获 stdout+stderr 扫描 0 命中；被测产品模块路径无 console 输出泄露。

## 边界与限制

- 脱敏是**模式 + 敏感键**规则，不是通用 DLP：任意无标签、无固定格式的高熵字符串放入
  自由文本时无法被识别（本用例的 raw 串使用 `token=...` 可识别形式，或置于敏感键下）。
  手机号、身份证号、地址等未在规则内，若进入自由文本可能原样保留；产品设计应避免把
  这类字段放入事件/诊断自由文本。
- 诊断只保留当前进程有界环，重启丢失；Flutter 端 `bunny_diagnostics.dart` 白名单与 Android
  原生导出未在本环境执行（无 Flutter/Dart/设备），仅保留 V12 静态词表结论，不计入本轮通过。
- 完整 Preview HTTP 进程、Android logcat、WebView 控制台未运行；本结论只覆盖已执行的
  Node 模块、SQLite 落库与子进程日志面。
