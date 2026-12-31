# V20.2 03-verify：独立签后验包工具

基线：\`fix/v20.2-combined @ afdcdae6df7b872ad50b36b1ad792d799f83bef6\`（工作树分支 \`qa/v20.2-03-verify\`）。
本目录只新增只读 QA 工具，不修改产品、C 组工具、旧断言、CI、仓库配置或签名材料；不包含 APK、密钥或任何二进制。

## 文件

| 文件 | 用途 |
|---|---|
| \`post_sign_verify.py\` | 独立、只读、fail-closed 的签后验包器：校验 B 组签名产出的 APK + \`BUILD-INFO.json\` + \`SHA256SUMS.txt\`，按 A/B 真实 preview 约定固定包名、versionCode 规则、v1+v2+v3 签名（\`--min-sdk-version 23\`）、运行时 pin、完整 OCR/Ubuntu 载荷、Ubuntu \`build_inputs\` 与清单精确权限 |
| \`verify-post-sign.sh\` | 单命令入口；无参数退出 2，透传参数给 Python 工具 |
| \`test_post_sign_verify.py\` | 合成夹具正反例 + 与 C 组 \`verify_release.py\` 的差分测试；**只产生合成结论，不是任何真实 APK 通过证据** |
| \`README.md\` | 本说明 |

## 签后验证命令（真实签名产物）

前置条件：真实签名机产物解压目录含 \`Bunny-arm64-<versionCode>-<commit12>.apk\`、\`BUILD-INFO.json\`、\`SHA256SUMS.txt\`（或父目录下 \`signed/\`）；Android SDK 含 \`build-tools/36.0.0/{apksigner,zipalign}\` 与 \`cmdline-tools/latest/bin/apkanalyzer\`；从受保护环境变量取得正式证书 DER SHA-256（公开值，不是私钥）。**不得把模板或合成包当作真实通过。**

\`\`\`bash
export SIGNED_DIR=/path/to/extracted/signed
export REPORT_DIR=/path/to/post-sign-report
export ANDROID_HOME=/path/to/android-sdk
export BUNNY_CERT_SHA256=<64-lowercase-hex-release-cert-sha256>

(cd "$SIGNED_DIR" && sha256sum -c SHA256SUMS.txt)

bash dsh-go/tooling/bunny-reliability/v20.2-03-verify/verify-post-sign.sh \
  --signed-dir "$SIGNED_DIR" \
  --cert-sha256 "$BUNNY_CERT_SHA256" \
  --sdk "$ANDROID_HOME" \
  --repo "$PWD" \
  --out "$REPORT_DIR/post-sign-verification.json"
\`\`\`

退出码：\`0\` 全部检查通过；\`1\` 验证失败（看 JSON \`failures\`）；\`2\` 参数/收据/证书参数/Android 工具缺失或输入布局非法。报告 \`passed=true\` 且 \`failures=[]\` 才是静态签后验包通过；仍需 A 侧 Ubuntu bundle/bridge 字节复核与真机验收，且真机/OTA/性能不在本工具范围。

独立交叉核验命令（与 B 组签名步骤一致）：

\`\`\`bash
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --min-sdk-version 23 --verbose --print-certs "$SIGNED_DIR"/*.apk
"$ANDROID_HOME/build-tools/36.0.0/zipalign" -c -P 16 4 "$SIGNED_DIR"/*.apk
\`\`\`

A 侧 Ubuntu 原始 bundle/bridge 字节复核（需要可信构建保留的 bootstrap/engine 与 bridge）：

\`\`\`bash
python3 -B dsh-go/runtime/bunny-ubuntu/verify_bundle.py \
  "$UBUNTU_BUNDLE/boot" "$UBUNTU_BUNDLE/engine" \
  --apk "$SIGNED_DIR"/*.apk \
  --bridge "$BRIDGE_SO"
\`\`\`

## 与 C 组工具的关系

C 的 \`dsh-go/tooling/bunny-release/verify_release.py\` 保留原样，未修改；其问题与证据见 \`docs/research/v20.2-03-verify/REPORT.md\`。主要缺口：默认只要求 v2/v3 且 apksigner 未传 \`--min-sdk-version 23\`（无法按 A/B 约定验证 v1）；不要求 B \`release.py\` 的 OCR 模型/pipeline 原生库/phone-use 资产；权限按 short name 匹配；Ubuntu \`build_inputs\` 只查非空；不校验 BUILD-INFO/SHA256SUMS/包名固定 preview/versionCode 公式；DEX 精确类标记受 R8 改名影响。故本工具是推荐的签后门禁，C 工具只能作为补充并须理解其盲区。

## 测试（合成）

\`\`\`bash
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover \
  -s dsh-go/tooling/bunny-reliability/v20.2-03-verify -p 'test_*.py' -v
\`\`\`

所有测试夹具在临时目录生成合成 ZIP/ELF/JSON 与假 Android 工具，不调用真实 \`apksigner\`/\`apkanalyzer\`/\`zipalign\`，不触发 Actions、不使用正式密钥或付费服务。合成测试通过不等于真实 Release APK 通过。
