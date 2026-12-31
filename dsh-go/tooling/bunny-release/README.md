# Bunny V20.2 Release 验包工具

本目录是独立的 Release 验包实现，位于 `dsh-go/tooling/bunny-release/`。它不修改、不替换也不放宽 `dsh-go/tooling/bunny-arm64/` 与 `dsh-go/tooling/android-node-probe/` 的 Debug 验包和断言；旧 Debug 入口与测试保持原样。

## 文件

| 文件 | 用途 |
|---|---|
| `verify_release.py` | fail-closed、只读的 Release APK 验包器，输出 JSON 报告，退出码 0/1/2 |
| `audit_release_surfaces.py` | 源码面只读审计：调试探针、WebView 调试、调试环境开关、性能采样默认与导出、调试端口、loopback 监听、日志告警 |
| `verify-release-ci.sh` | B 组 CI 单命令入口，串联 APK 验包与源码审计 |
| `release-expectations.template.json` | 显式期望文件模板；占位符必须由 B 组替换，未替换时验包器按 fail-closed 退出 2 |
| `test_release_verification.py` | 合成 APK/夹具与源码审计单元测试；不读取真实 APK，不产生真实 APK 通过结论 |

## 边界

- 验包器不签名、不改包、不上传、不安装、不发布，也不会生成或修改信任摘要。
- 缺少参数、期望文件无效、APK 不存在、缺少 `apksigner`/`apkanalyzer` 时退出 **2**；任一检查失败退出 **1**；全部通过才退出 **0**。
- `--expected-sha256` 与期望文件里的 `sha256` 同时存在且不一致时退出 **2**（`conflicting_sha256`），不会静默覆盖已固定摘要。
- 期望文件中 `sha256` 为 `null` 且未传 `--expected-sha256` 时，验包器只在报告中记录 `sha256_not_pinned` 警告并继续校验其他项；发布前必须固定摘要，不能把该警告当成通过依据。
- 调试签名证书（DN 含 `CN=Android Debug`）永远不能通过，即使它与期望文件里的指纹一致。
- 报告不含签名私料或凭据；APK 本身含有的证书指纹属于公开信息。

## 快速使用

B 组 CI 建议只调用单命令入口：

```bash
bash dsh-go/tooling/bunny-release/verify-release-ci.sh \
  --apk "$APK" \
  --expect "$EXPECTATIONS" \
  --sdk "$ANDROID_HOME" \
  --expected-sha256 "$EXPECTED_SHA256" \
  --out "$REPORT_DIR"
```

需要 Android SDK 中可用的 `build-tools/<ver>/apksigner` 与 `cmdline-tools/<ver>/bin/apkanalyzer`，或它们在 `PATH` 中。输出：

- `<out>/verification.json`：APK 验包报告（`schema: bunny-release-verification-v1`）。
- `<out>/release-surfaces.json`：源码审计报告（`schema: bunny-release-surface-audit-v1`）。

单独执行：

```bash
python3 -B dsh-go/tooling/bunny-release/verify_release.py \
  --apk "$APK" --expect "$EXPECTATIONS" --sdk "$ANDROID_HOME" \
  --out "$REPORT_DIR/verification.json"

python3 -B dsh-go/tooling/bunny-release/audit_release_surfaces.py \
  --repo "$PWD" --out "$REPORT_DIR/release-surfaces.json"
```

运行本目录测试：

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover \
  -s dsh-go/tooling/bunny-release -p 'test_*.py' -v
```

## 期望文件字段

字段与校验逻辑见 `verify_release.py` 的 `load_expectations`。顶层只接受以下键，未知键会退出 2：

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 固定为 `1` |
| `applicationId` | 是 | 目标包名，例如 `io.github.ccch1mneyyy.dsh_app.bunny.preview` 或 `io.github.ccch1mneyyy.dsh_app.mbot` |
| `versionName` | 是 | 精确匹配，当前 `pubspec.yaml` 为 `1.0.9` |
| `versionCode` / `minVersionCode` | 二选一至少一个 | 精确值或下限；实际值来自合并清单 |
| `sha256` | 否 | APK 的 64 位十六进制 SHA-256；`null` 会产生警告，发布前应固定 |
| `signerSha256` | 是 | 预期 Release 签名证书 SHA-256（64 位十六进制，可带冒号；不接受占位符） |
| `requiredSigningSchemes` | 否 | 默认 `["v2","v3"]`，可选 `v1`/`v2`/`v3` |
| `minSdk` / `targetSdk` | 否 | 默认 26 / 36 |
| `runtime.pinCommit` | 是 | 40 位十六进制 runtime pin；preview 为 `787f87af8420e55fb7f3c51e254db696e6eb3ab2`，普通产品为 `97818b2890b4acae1c6bd1200a226ff506680628` |
| `runtime.databaseLayout` | 是 | `primary` 或 `primary+bunny` |
| `runtime.nodeLibrarySha256` | 是 | 已审核的 `libnode.so` SHA-256；当前已审核值 `86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af` |
| `runtime.requireOcr` | 否 | 默认 `true`；要求 DEX 中 OCR（ML Kit 中文）类标记 |
| `runtime.requireUbuntu` | 否 | 默认 `true`；要求 Ubuntu 原生库、资产、WorkerService 与 DEX 标记 |
| `runtime.requireAccessibility` | 否 | 默认 `true`；要求默认禁用的无障碍服务与配置资源 |
| `runtime.requireOverlay` | 否 | 默认 `true`；要求 PetOverlayService 与对应权限模式 |
| `runtime.requireBrowser` | 否 | 默认 `true`；要求浏览器 DEX 标记与非空 `assets/bunny-browser.js` |
| `runtime.requireDuplex` | 否 | 默认 `true`；要求 Duplex/Skydive 类标记、麦克风前台服务与录音权限 |
| `runtime.overlayMode` | 否 | `accessibility`（默认）或 `system-alert-window`；前者禁止 `SYSTEM_ALERT_WINDOW` 且要求无障碍服务 |
| `forbiddenPermissions` | 否 | 追加禁止权限列表；默认已禁止 `WRITE_SECURE_SETTINGS`、`MANAGE_EXTERNAL_STORAGE`、`READ_PHONE_STATE`、`READ/WRITE_EXTERNAL_STORAGE`、Shizuku API 权限；accessibility 悬浮窗模式另禁 `SYSTEM_ALERT_WINDOW` |
| `requiredPermissions` | 否 | 追加必需权限列表；默认必需 INTERNET、RECEIVE_BOOT_COMPLETED、FOREGROUND_SERVICE、FOREGROUND_SERVICE_SPECIAL_USE、POST_NOTIFICATIONS、WAKE_LOCK；duplex 另需 FOREGROUND_SERVICE_MICROPHONE 与 RECORD_AUDIO |
| `maxBytes` | 否 | APK 体积上限；`null` 表示本轮不设预算，B 组应在真实 Release 构建后填写 |

`require*` 是验收声明，不是“通过开关”。只有该 Release 明确不交付某能力时才能填 `false`；若目标是具备 OCR/Ubuntu/无障碍/悬浮窗/浏览器/全双工能力的日常 Release，应保持 `true`，当前产品侧阻断由 B 组解决，不得靠填 `false` 绕过。

## 模板与变体

`release-expectations.template.json` 按 **Bunny Preview 完整能力** 给出示例：包名 `.bunny.preview`、pin `787f...`、数据库布局 `primary+bunny`、六个 `require*` 均为 `true`、`overlayMode: accessibility`。其中 `signerSha256` 是显式占位符，`sha256` 为 `null`，**直接使用必然失败**；B 组必须替换为真实 Release 证书指纹和摘要。

若 B 组选择普通产品变体（`BUNNY_PREVIEW` 未设置）：包名为 `.mbot`，`prepare-product.py` 的 pin 为 `97818b2890b4acae1c6bd1200a226ff506680628`，默认 `databaseLayout` 为 `primary`，OCR 源集为 `noBunnyOcr`（返回 `UNAVAILABLE`），`ubuntuBundle` 为 `null`。但须注意源码中 `MainActivity`/`BotSettingsPlugin`/`BotRuntimeExecution` 等按 `.bunny.preview` 包名门控浏览器、Skydive、Ubuntu、MCP/账号与插件接线；普通产品 Release 不能仅凭清单里的 service 声明就宣称这些能力已接通。期望文件必须按真实交付目标填写，不能用变体差异掩盖能力缺失。

## 校验内容

`verification.json` 的 `checks` 记录每项通过/失败，`failures` 给出稳定错误码。主要包括：

- ZIP：`testzip()` CRC、重复项、路径穿越、禁用后缀、APK 大小预算、文本类条目凭据模式扫描；`resources.arsc` 必须未压缩。
- ABI 与 Flutter AOT：只允许 `lib/arm64-v8a/`；必须存在 `libapp.so`、`libflutter.so`、`assets/flutter_assets/`；禁止 `kernel_blob.bin`、`vm_snapshot_data`、`isolate_snapshot_data`。
- 原生库：所有 `.so` 以 STORE 存储且 ZIP 数据起点 16 KiB 对齐；ELF64 AArch64、`ET_DYN`、PT_LOAD 16 KiB 对齐；核心库集合；禁止 `libmbot_node_probe.so`；统计 debug/`.symtab` 字节与 ICU 标记。
- Node 与 runtime 资产：`libnode.so` 摘要必须等于期望值，默认要求内嵌 `icudtNN_dat`；`product-manifest.json` 必须 schemaVersion=1、abi=arm64-v8a、pinCommit/databaseLayout 匹配；五个运行时文件逐项校验字节数与 SHA-256；许可证文件非空。
- Ubuntu：`assets/ubuntu/{boot.json,kernel.dat,root.dat}` 精确集合；boot.json 字段与文件长度/摘要；`root.dat` 头为 Zstandard 魔数 `28 b5 2f fd`；`kernel.dat` 为 gzip 且解压后长度与 SHA-256 与 boot.json 中 `Image` 一致；原生库 `libbunny-qemu.so`、`libbunny_vm_bridge.so` 及 `libuXX.so` 存在。
- 功能标记：按 `require*` 检查 DEX 中 OCR/Browser/Duplex/Accessibility/Overlay/Ubuntu 类标记；浏览器要求 `assets/bunny-browser.js` 非空。
- 签名：`apksigner verify --verbose --print-certs` 必须成功且仅一个 signer；证书 SHA-256 精确匹配 `signerSha256`；拒绝 `CN=Android Debug`；按 `requiredSigningSchemes` 检查 v1/v2/v3。
- 清单（`apkanalyzer manifest print`）：package、versionName、versionCode、minSdk/targetSdk；`debuggable` 与 `testOnly` 不得为 true；`extractNativeLibs=false`、`allowBackup=false`、不启用明文流量、存在 `networkSecurityConfig` 且对应 `res/xml/` 存在；必需/禁止权限；导出组件必须有权限或属于白名单；隔离服务 `runtime.IsolatedBotService`（`:mbot_runtime`）与 `isolation.SqliteBackupService`（`:sqlite_backup`）必须 isolated、非导出、未禁用；前台服务 microphone/specialUse 配置；无障碍服务默认 `enabled=false`、导出并带 `BIND_ACCESSIBILITY_SERVICE`、intent-filter、meta-data 与 `res/xml/` 文件；Ubuntu WorkerService 隔离非导出且启用；Duplex/SkydiveMic 麦克风前台服务；PetOverlayService specialUse 与悬浮窗模式一致。

## 源码审计内容

`audit_release_surfaces.py` 当前检查 7 项：调试探针（A11y/PetOverlay/NativeMedia/LauncherIcon）的 `FLAG_DEBUGGABLE` 门控与 MainActivity 不得注册探针；WebView `setWebContentsDebuggingEnabled(true)` 禁用；frame probe 必须 `!kReleaseMode && DSH_FRAME_PROBE` 且在创建 5 秒周期 timer 前提前返回；四个调试环境变量必须与 `!kReleaseMode` 同上下文；`BunnyPerformance` 构造不启动、手动 `start`/`stop`/`snapshot`/`bunnyLog.report` 导出、唯一 10 秒 active-only 周期 timer、生产采样器不得含测试开关、禁止其他 `performance.start` 调用；禁止 9222/9229/5037/5858/0.0.0.0/INADDR_ANY/remote-debugging-port/--inspect 等固定调试端口；`ServerSocket` 必须 loopback 且不得固定端口。另收集 Dart `debugPrint` 与 Android `Log.i/d/v` 插值告警（只报告，不阻断，不改源码）。

## B 组 CI 联合接线

本分支**没有修改 `.github/workflows/`**。B 组在自己的构建 job 生成 Release APK 后增加一个只读验收 step（示意）：

```yaml
- name: Bunny Release verification
  env:
    ANDROID_HOME: ${{ env.ANDROID_HOME }}
  run: |
    bash dsh-go/tooling/bunny-release/verify-release-ci.sh \
      --apk "${{ steps.bunny_build.outputs.apk }}" \
      --expect "${{ github.workspace }}/.ci/bunny-release-expectations.json" \
      --sdk "${ANDROID_HOME}" \
      --expected-sha256 "${{ steps.bunny_build.outputs.sha256 }}" \
      --out "${RUNNER_TEMP}/bunny-release-verify"

- name: Upload Bunny Release verification reports
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: bunny-release-verification
    path: ${{ runner.temp }}/bunny-release-verify/*.json
    if-no-files-found: error
```

接线要求：

1. `--apk` 必须指向本次构建产物；不要用历史 `arm64Debug` APK 或旧 Release 资产代替。
2. `--expect` 必须是 B 组评审过的真实期望文件（含真实包名/pin/证书指纹/摘要/体积预算），不要把模板占位符带进 CI。
3. 构建输出 SHA-256 与期望文件摘要必须一致；验包 step 失败时 job 必须失败，不要用 `continue-on-error`。
4. 发布前保留 `verification.json` 与 `release-surfaces.json` 作为验收记录，并人工确认 `failures` 为空、`passed=true`、无 `sha256_not_pinned` 警告。
5. 若真实 Release 因产品侧阻塞（见 `docs/qa/v20.2-release-risks.md`）无法构建或启动，应由 B 组另行决策产品修复，不要修改或绕过本验包器，也不要填 `require*=false` 制造通过。
6. 本工具不替代真机验收；小米 14 清单见 `docs/qa/v20.2-release-acceptance.md`。
