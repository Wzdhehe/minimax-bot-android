# V13 验收证据（脱敏副本）

本目录是 `/workspace/evidence-v13` 的脱敏副本，生成于 2026-12-29。仅包含合成/离线测试输出，不含账号、密钥、设备数据或 APK。

- `summary.json` / `SUMMARY.md`：`run_acceptance.py --label v13-baseline` 生成的汇总与总表。
- `fixture-summary.json`：基线夹具（pin、锁、构建链文件）SHA256 摘要，可用于 V14 的 `--baseline-fixtures` 对比。
- `chain-check.json`：Preview 构建/发布链 94 项静态检查。
- `guardrail-check.json`：31 项边界静态检查（仅存在性/文本检查，不是设备证据）。
- `apk-attribution-selftest.json`：APK 四层归因脚本的合成夹具自检及 5 次主机耗时。
- `logs/`：各主机测试套件的 stdout/stderr 末尾。
- `v12-reference/`：独立 overlay 中 V12 参考工具的 5 次重复运行摘要；不是产品代码的一部分。
- `SHA256SUMS`：本目录全部文件校验和（不含自身）。

脱敏处理：将沙箱 NAS 挂载前缀统一替换为 `/workspace/`；未包含 `GITHUB_PAT` 或任何凭据。`fixture-summary.json` 中工具版本记录的是当时 PATH 的 Node 22.19.0；实际 V13 联合/插件/V12 套件使用显式 Node 24.22.3，见 `summary.json` 的 `toolVersions.node` 与 `nodeUsed`。
