<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny arm64Release 验包

`verify-release-ci.sh` 是唯一验包入口。需要 Python 3.11+、Git、zstd、JDK 和可信 Android SDK 的 build-tools 36.0.0 与 cmdline-tools/latest。工作目录和 TMPDIR 需可用，Guest 校验会暂存最多 135 MiB 的压缩镜像，不挂载或执行镜像。命令不签名、不上传。

## B 组接线

在**不含签名秘密**的构建和复验作业使用受信任版本的工具。不要在持有 P12 的作业从 TARGET 导入验包器。保留 B 的分支保护、审批、最新运行、凭据和签名前复核。现有 Actions 未改。工具路径 VERIFIER 指向独立审核过的本目录，PRODUCT 是干净的产品 Git checkout，HEAD 等于 TARGET。不得在验包期间允许其他进程改写输入。

构建侧在 A 的 verify_bundle.py 和 B 的 staging.py 成功后，从本次 arm64Release 的合并 assets 根与最终剥离后的 arm64-v8a 库目录生成输入清单。ASSETS 下直接有 mbot、ubuntu、bunny-plugins 和 mlkit-google-ocr-models，LIBS 下直接有 libapp.so、libnode.so 等。目录取自当前 Gradle variant 的 merged_assets 和 stripped_native_libs 输出，不能用解包结果反推。将清单与其 SHA-256 通过独立受信任的构建记录传递，保留同次 unsigned.apk。不要向 B 规定的 incoming/ 或 signed/ 添加文件。

```bash
set -euo pipefail
python3 -I "$VERIFIER/record_inputs.py" --repo "$PRODUCT" --commit "$TARGET" \
  --assets "$ASSETS" --libs "$LIBS" > "$RUNNER_TEMP/inputs.json"
sha256sum "$RUNNER_TEMP/inputs.json"
python3 -I "$VERIFIER/audit_release_surfaces.py" --repo "$PRODUCT" \
  --out "$RUNNER_TEMP/release-surfaces.json"
```

验包侧使用原运行的 TARGET、EXPECTED（签前文件 SHA-256）、GITHUB_RUN_NUMBER、GITHUB_RUN_ID、GITHUB_SHA（控制提交）、VERSION_FLOOR（签名前值）及受保护的 CERT_SHA256（证书 DER 摘要）。INPUTS_SHA256 来自上述独立记录。所有十六进制参数均为小写无分隔符的完整值。离线复验必须恢复这些原始值，不能取当前重跑编号，也不能从待验收据复制信任根。

```bash
set -euo pipefail
test "$(sha256sum < "$INPUTS" | cut -d' ' -f1)" = "$INPUTS_SHA256"
common=(--sdk "$ANDROID_HOME" --repo "$PRODUCT" --commit "$TARGET"
        --inputs "$INPUTS" --unsigned-apk "$UNSIGNED" --unsigned-sha256 "$EXPECTED"
        --run-number "$GITHUB_RUN_NUMBER" --version-floor "$VERSION_FLOOR")
bash "$VERIFIER/verify-release-ci.sh" --mode unsigned "${common[@]}" > unsigned-report.json
bash "$VERIFIER/verify-release-ci.sh" --mode signed "${common[@]}" \
  --signed-dir "$SIGNED_DIR" --controller "$GITHUB_SHA" --run-id "$GITHUB_RUN_ID" \
  --cert-sha256 "$CERT_SHA256" > signed-report.json
```

每个模式只需一次调用。报告写到收据目录外。SIGNED_DIR 直接包含或在 signed/ 下包含唯一的 Bunny-arm64-版本号-提交前12位.apk、BUILD-INFO.json、SHA256SUMS.txt。签后必须拿到同次签前包。若只剩签后 APK，不具备签前后等价性的验证条件。

## 结果约定

* 标准输出单个 JSON，schema 为 bunny-release-v20.3-1。退出 0 表示所选模式通过，1 表示拒绝，2 表示命令、工具、执行环境或收据格式不满足要求。只允许 0 继续。解析 mode、passed、signatureVerified、failures[].code、metrics.apk.sha256，保留完整报告。unsigned 的 signatureVerified 永远为 false。
* 两种模式均核对包内结构、输入清单、Manifest、版本、对齐及来源。signed 额外核对收据、证书、签名范围、未签名原件和逐条内容。允许 ZIP 顺序、时间、压缩字节、对齐填充、签名块、单签名者 JAR 签名文件及 MANIFEST.MF 的合法变化。业务条目的路径集合、解压字节和压缩方式必须相同。
* 旧 --expect 与占位模板已退役。ICU、OCR、Guest 和三种签名方案不能通过配置关闭。源码审计独立运行，结果不能替代 APK 报告。测试与已知限制见 [V20.3 验收](../../../docs/qa/v20.3-release-verifier.md)。
