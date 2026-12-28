# V11 Reference · 最小研究探针

这里仅放独立研究脚本，不修改产品、原有测试、依赖、构建或上游 pin。脚本从当前工作树的
`dsh-go/tooling/bunny-plugins/` 导入已按固定上游构建的生成物（`.gitignore` 忽略，不提交）：

- `official.generated.mjs`：固定官方 `83d6ef829e74471eef2ab0adfac9fad361c71967` 的读取器、archive 解析与摘要函数。
- `mobile.generated.mjs`：由 `mobile.mjs` 打包的 Android 移动插件管理器。

## 前置

1. 按 `docs/DEVELOPMENT.md` / `docs/qa/bunny-v10-plugin-store.md` 准备固定上游检出并设置
   `OFFICIAL`、`WEBUI` 绝对路径，然后在 `dsh-go/tooling/bunny-plugins` 执行 `node build.mjs`。
2. 该目录已有锁定依赖（`npm ci --ignore-scripts`）；探针通过其 `fflate` 生成合成 ZIP。
3. 无需任何真实账号、模型、网络或手机。临时目录由 `V11_TMP` 指定，建议放在空间充足的盘：

```powershell
$env:V11_TMP='<D 盘独立临时目录>/v11-reference/probe-tmp'
node dsh-go/tooling/bunny-reliability/v11-reference/probe-package-parity.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-skill-lifecycle.mjs
node dsh-go/tooling/bunny-reliability/v11-reference/probe-snapshot-runtime.mjs
```

在 POSIX 宿主上 `loadMobile()` 直接导入原始生成物；在 win32 宿主上，它读取原始生成物并在
`V11_TMP/mobile.win32-compat.mjs` 生成只用于宿主逻辑对照的副本，把三处技能根路径包含检查与
`skillRoot` 比较按 `/` 归一化。原因：memfs scratch 根是 POSIX 路径，而生成物使用了 win32
`path.sep`；未归一化时内置 `code-review` 初始化即 `INVALID_SKILL`。该副本不会写回仓库，
也不代表 Android/Linux 实际行为。

## 脚本

- `probe-lib.mjs`：合成 V1 包、ZIP、临时目录、固定生成物加载与 win32 宿主兼容辅助。
- `probe-package-parity.mjs`：同一组合成包分别交给官方 `readMiniMaxPluginPackage`（OFFICIAL /
  LOCAL_MINIMAX）、`parsePluginArchive` 与 Android `mobilePlugins`（含 `runtimeSnapshot`），
  对比接受、拒绝、降级与过滤结果。输出 JSON 与逐项对比表；13 个 case。
- `probe-skill-lifecycle.mjs`：Android Skills 目录/正文分离、单独加载回执、会话/角色隔离、
  逐技能禁用、加载中撤销、本地更新预览绑定、同版本拒绝、回退与市场校验。10 个步骤。
- `probe-snapshot-runtime.mjs`：合成含 Hook/App/MCP 的包经过 Android `runtimeSnapshot` →
  `androidMcp` → `bunny-tool-runtime-v2` 的真实同步、授权调用与禁用撤销路径；包含一个仅
  用于断言的合成 `model.stream`，不触网、不执行包内 Hook 或脚本。

探针不含真实凭据、私有会话、完整第三方源码或用户数据；测试标识与 API 形状均按基线代码生成。
